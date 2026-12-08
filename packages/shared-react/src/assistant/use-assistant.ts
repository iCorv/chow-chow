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

export interface AssistantChange {
  area: "plan" | "pantry" | "shopping";
  action: "planned" | "moved" | "added" | "edited" | "checked" | "unchecked";
  text: string;
}

export interface AssistantRemoval {
  area: "plan" | "pantry" | "shopping";
  id: string;
  version: number | null;
  label: string;
}

/** Where a proposed removal stands: waiting for the member, being removed, or settled. */
export type RemovalState =
  | { status: "proposed" }
  | { status: "removing" }
  | { status: "removed"; removed: number; skipped: number }
  | { status: "dismissed" };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Object URLs of the photos sent with a user message; this tab only. */
  photos?: string[];
  recipes?: AssistantRecipe[];
  /** What the assistant changed in this turn. */
  changes?: AssistantChange[];
  /** Removals it proposed, and what the member made of them. */
  removals?: AssistantRemoval[];
  removalState?: RemovalState;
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

const REMOVAL_NOTE: Record<RemovalState["status"], string> = {
  proposed: "proposed, not confirmed yet",
  removing: "being removed",
  removed: "removed after the member confirmed",
  dismissed: "the member chose to keep them",
};

/**
 * A message as the model reads it again: the cards it showed become names and ids, and what
 * it changed or proposed to remove is noted, so it knows what it did.
 */
function historyText(message: ChatMessage): string {
  const notes: string[] = [];

  if (message.recipes?.length) {
    notes.push(
      `[Shown recipes: ${message.recipes.map((r) => `${r.recipe.name} (id ${r.recipe.id})`).join("; ")}]`
    );
  }
  if (message.changes?.length) {
    notes.push(
      `[Done: ${message.changes.map((c) => `${c.area} ${c.action}: ${c.text}`).join("; ")}]`
    );
  }
  if (message.removals?.length) {
    const state = REMOVAL_NOTE[message.removalState?.status ?? "proposed"];

    notes.push(
      `[Removal ${state}: ${message.removals.map((r) => `${r.area}: ${r.label}`).join("; ")}]`
    );
  }

  return notes.length ? `${message.text}\n\n${notes.join("\n")}` : message.text;
}

/** The Assistant chat: only the household memory is stored on the server. */
export function useAssistantChat() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>(() => kept);
  const chat = useMutation(trpc.assistant.chat.mutationOptions());
  const removeMutation = useMutation(trpc.assistant.applyRemovals.mutationOptions());

  /** The plan, the Pantry and the list as the server has them now; the realtime echo is faster
   * when it arrives, this is the fallback. */
  const refreshChanged = (areas: ReadonlySet<AssistantChange["area"]>) =>
    Promise.all([
      areas.has("plan") && queryClient.invalidateQueries({ queryKey: trpc.calendar.pathKey() }),
      areas.has("pantry") && queryClient.invalidateQueries({ queryKey: trpc.pantry.pathKey() }),
      areas.has("shopping") &&
        queryClient.invalidateQueries({ queryKey: trpc.groceries.pathKey() }),
    ]);

  const setRemovalState = (messageId: string, removalState: RemovalState) =>
    setMessages((current) => current.map((m) => (m.id === messageId ? { ...m, removalState } : m)));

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
        {
          id: createClientId(),
          role: "assistant",
          text: answer.reply,
          recipes: answer.recipes,
          changes: answer.changes,
          removals: answer.removals,
          removalState: answer.removals.length ? { status: "proposed" } : undefined,
        },
      ]);
      if (answer.changes.length) {
        await refreshChanged(new Set(answer.changes.map((c) => c.area)));
      }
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

  /** The member confirmed the removals under an answer. */
  const confirmRemovals = async (messageId: string) => {
    const message = messages.find((m) => m.id === messageId);

    if (!message?.removals?.length || message.removalState?.status !== "proposed") return;
    setRemovalState(messageId, { status: "removing" });
    try {
      const result = await removeMutation.mutateAsync({
        removals: message.removals.map(({ area, id, version }) => ({ area, id, version })),
      });

      setRemovalState(messageId, { status: "removed", ...result });
      await refreshChanged(new Set(message.removals.map((r) => r.area)));
    } catch {
      setRemovalState(messageId, { status: "proposed" });
      throw new Error("Removal failed");
    }
  };

  const keepAll = (messageId: string) => setRemovalState(messageId, { status: "dismissed" });

  return { messages, send, clear, confirmRemovals, keepAll, isThinking: chat.isPending };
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
