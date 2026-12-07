import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { RecipeDashboardDTO } from "@norish/shared/contracts";
import { createClientId } from "@norish/shared/lib/operation-helpers";
import { uploadForm } from "@norish/shared/lib/upload-form";

import { useTRPC } from "../trpc";

export interface AssistantRecipe {
  recipe: RecipeDashboardDTO;
  reason: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Object URLs of the photos sent with a user message; this tab only. */
  photos?: string[];
  recipes?: AssistantRecipe[];
  failed?: boolean;
}

/** What the server gets back of the conversation: the latest turns, as text. */
const HISTORY_SENT = 20;

/**
 * The conversation outlives the page while the app stays open, so opening a suggested
 * recipe and coming back keeps it; a reload starts a new chat. Module state, not
 * storage: the first render is the same on the server and in the browser.
 */
let kept: ChatMessage[] = [];

/** A message as the model reads it again: the cards it showed become names and ids. */
function historyText(message: ChatMessage): string {
  if (!message.recipes?.length) return message.text;
  const shown = message.recipes.map((r) => `${r.recipe.name} (id ${r.recipe.id})`).join("; ");

  return `${message.text}\n\n[Shown recipes: ${shown}]`;
}

/** The Assistant chat: only the household memory is stored on the server. */
export function useAssistantChat() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>(() => kept);
  const chat = useMutation(trpc.assistant.chat.mutationOptions());

  useEffect(() => {
    kept = messages;
  }, [messages]);

  const send = async (text: string, photos: File[]) => {
    const history = messages
      .filter((m) => !m.failed)
      .slice(-HISTORY_SENT)
      .map((m) => ({ role: m.role, text: historyText(m) }));
    const userMessage: ChatMessage = {
      id: createClientId(),
      role: "user",
      text,
      photos: photos.map((photo) => URL.createObjectURL(photo)),
    };

    setMessages((current) => [...current, userMessage]);

    try {
      const answer = await chat.mutateAsync(
        uploadForm({
          message: text,
          history: JSON.stringify(history),
          ...Object.fromEntries(photos.map((photo, i) => [`file${i}`, photo])),
        })
      );

      setMessages((current) => [
        ...current,
        { id: createClientId(), role: "assistant", text: answer.reply, recipes: answer.recipes },
      ]);
      if (answer.memoryChanged) {
        await queryClient.invalidateQueries({ queryKey: trpc.assistant.memories.queryKey() });
      }
    } catch {
      setMessages((current) =>
        current.map((m) => (m.id === userMessage.id ? { ...m, failed: true } : m))
      );
    }
  };

  const clear = () => {
    messages.forEach((m) => m.photos?.forEach((url) => URL.revokeObjectURL(url)));
    setMessages([]);
  };

  return { messages, send, clear, isThinking: chat.isPending };
}

export function useAssistantMemory(enabled: boolean) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const memories = useQuery({ ...trpc.assistant.memories.queryOptions(), enabled });
  const forget = useMutation(
    trpc.assistant.forgetMemory.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: trpc.assistant.memories.queryKey() }),
    })
  );

  return {
    memories: memories.data ?? [],
    isLoading: memories.isLoading,
    forget: (id: string) => forget.mutate({ id }),
  };
}
