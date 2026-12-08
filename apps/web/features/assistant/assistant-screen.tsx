"use client";

import { useEffect, useRef, useState } from "react";
import NextLink from "next/link";
import {
  ArrowPathIcon,
  BookmarkIcon,
  CheckIcon,
  PaperAirplaneIcon,
  PhotoIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/16/solid";
import { Button, Modal, toast } from "@heroui/react";
import ReactMarkdown from "react-markdown";

import type { AssistantChange, AssistantRecipe, ChatMessage } from "@norish/shared-react/assistant";
import { useAssistantChat, useAssistantMemory } from "@norish/shared-react/assistant";
import { useUploadLimitsQuery } from "@norish/shared-react/config";
import { usePermissions } from "@norish/shared-react/reader";
import { ALLOWED_OCR_MIME_TYPES } from "@norish/shared/contracts";
import { addBasePath } from "@norish/shared/lib/base-path";
import { refuseOcrImage } from "@norish/shared/lib/ocr-images";

import { useAssistantStrings } from "./strings";

const MAX_PHOTOS = 4;
const PHOTO_ACCEPT = ALLOWED_OCR_MIME_TYPES.join(",");

interface Pending {
  file: File;
  preview: string;
}

function RecipeCard({ item }: { item: AssistantRecipe }) {
  const s = useAssistantStrings();
  const { recipe, reason } = item;
  const facts = [
    recipe.totalMinutes ? `${recipe.totalMinutes} ${s.minutes}` : null,
    recipe.calories ? `${recipe.calories} ${s.kcal}` : null,
  ].filter(Boolean);

  return (
    <NextLink
      className="bg-surface hover:bg-surface-secondary flex min-w-0 items-start gap-3 rounded-xl p-2 transition-colors"
      data-testid="assistant-recipe"
      href={`/recipes/${recipe.id}`}
    >
      <div className="bg-surface-tertiary relative h-16 w-16 shrink-0 overflow-hidden rounded-lg">
        {recipe.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- recipe images are served as is
          <img
            alt={recipe.name}
            className="h-full w-full object-cover"
            src={addBasePath(recipe.image)}
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-2 font-medium">{recipe.name}</span>
        {reason ? <span className="text-muted line-clamp-2 text-sm">{reason}</span> : null}
        {facts.length ? <span className="text-muted text-xs">{facts.join(" · ")}</span> : null}
      </div>
    </NextLink>
  );
}

/** What the assistant changed in a turn, by area. */
function ChangeList({ changes }: { changes: AssistantChange[] }) {
  const s = useAssistantStrings();
  const areas = [...new Set(changes.map((c) => c.area))];

  return (
    <div
      className="bg-surface flex max-w-[95%] min-w-0 flex-col gap-2 rounded-xl px-3 py-2 text-sm"
      data-testid="assistant-changes"
    >
      {areas.map((area) => (
        <div key={area} className="flex min-w-0 flex-col gap-0.5">
          <span className="text-muted text-xs font-medium">{s.areas[area]}</span>
          {[
            ...new Map(
              changes.filter((c) => c.area === area).map((c) => [`${c.action}:${c.text}`, c])
            ),
          ].map(([key, c]) => (
            <span key={key} className="flex min-w-0 items-start gap-1.5">
              <CheckIcon className="text-success mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">
                <span className="text-muted">{s.actions[c.action]}: </span>
                {c.text}
              </span>
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Removals the assistant proposed: nothing goes until the member taps Remove. */
function RemovalCard({
  message,
  onConfirm,
  onKeep,
}: {
  message: ChatMessage;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  const s = useAssistantStrings();
  const state = message.removalState ?? { status: "proposed" };
  const removals = message.removals ?? [];
  const settled = state.status === "removed" || state.status === "dismissed";

  return (
    <div
      className={`border-danger/40 flex max-w-[95%] min-w-0 flex-col gap-2 rounded-xl border px-3 py-2 text-sm ${settled ? "opacity-70" : ""}`}
      data-testid="assistant-removals"
    >
      <span className="font-medium">{s.removeTitle}</span>
      <ul className="flex min-w-0 flex-col gap-0.5">
        {removals.map((r) => (
          <li key={`${r.area}-${r.id}`} className="flex min-w-0 items-start gap-1.5">
            <TrashIcon className="text-danger mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">
              <span className="text-muted">{s.areas[r.area]}: </span>
              <span className={state.status === "removed" ? "line-through" : undefined}>
                {r.label}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {state.status === "removed" ? (
        <span className="text-muted text-xs">{s.removed(state.removed, state.skipped)}</span>
      ) : state.status === "dismissed" ? (
        <span className="text-muted text-xs">{s.kept}</span>
      ) : (
        <div className="flex justify-end gap-2">
          <Button
            isDisabled={state.status === "removing"}
            size="sm"
            variant="ghost"
            onPress={onKeep}
          >
            {s.removeKeep}
          </Button>
          <Button
            data-testid="assistant-remove-confirm"
            isPending={state.status === "removing"}
            size="sm"
            variant="danger"
            onPress={onConfirm}
          >
            {state.status === "removing" ? s.removing : s.removeConfirm}
          </Button>
        </div>
      )}
    </div>
  );
}

function MessageBubble({
  message,
  onConfirmRemovals,
  onKeepAll,
}: {
  message: ChatMessage;
  onConfirmRemovals: () => void;
  onKeepAll: () => void;
}) {
  const s = useAssistantStrings();

  if (message.role === "user") {
    return (
      <div className="flex min-w-0 flex-col items-end gap-1">
        {message.photos?.length ? (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
            {message.photos.map((url) => (
              // eslint-disable-next-line @next/next/no-img-element -- a local object URL
              <img key={url} alt="" className="h-16 w-16 rounded-lg object-cover" src={url} />
            ))}
          </div>
        ) : null}
        <div
          className={`bg-accent text-accent-foreground max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 break-words whitespace-pre-wrap ${message.failed ? "opacity-60" : ""}`}
        >
          {message.text || s.photosOnly}
        </div>
        {message.failed ? <span className="text-danger text-xs">{s.failed}</span> : null}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="assistant-reply">
      <div className="prose prose-sm dark:prose-invert bg-surface-secondary max-w-[95%] min-w-0 rounded-2xl rounded-bl-sm px-3 py-2 break-words">
        <ReactMarkdown>{message.text}</ReactMarkdown>
      </div>
      {message.recipes?.length ? (
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          {message.recipes.map((item) => (
            <RecipeCard key={item.recipe.id} item={item} />
          ))}
        </div>
      ) : null}
      {message.changes?.length ? <ChangeList changes={message.changes} /> : null}
      {message.removals?.length ? (
        <RemovalCard message={message} onConfirm={onConfirmRemovals} onKeep={onKeepAll} />
      ) : null}
    </div>
  );
}

function MemoryDialog({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const s = useAssistantStrings();
  const { memories, isLoading, forget } = useAssistantMemory(isOpen);

  return (
    <Modal.Backdrop className="z-[1099]" isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container className="z-[1100]" size="md">
        <Modal.Dialog>
          {() => (
            <>
              <Modal.CloseTrigger />
              <Modal.Header>{s.memoryTitle}</Modal.Header>
              <Modal.Body className="flex flex-col gap-3">
                <p className="text-muted text-sm">{s.memoryIntro}</p>
                {!isLoading && memories.length === 0 ? (
                  <p className="text-muted text-sm">{s.memoryEmpty}</p>
                ) : null}
                <ul className="flex flex-col gap-2" data-testid="assistant-memories">
                  {memories.map((m) => (
                    <li
                      key={m.id}
                      className="bg-surface-secondary flex items-center gap-2 rounded-lg px-3 py-2"
                    >
                      <span className="flex-1 text-sm">{m.text}</span>
                      <Button
                        isIconOnly
                        aria-label={s.forget}
                        size="sm"
                        variant="ghost"
                        onPress={() => forget(m.id)}
                      >
                        <XMarkIcon className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </Modal.Body>
              <Modal.Footer>
                <Button variant="secondary" onPress={() => onOpenChange(false)}>
                  {s.close}
                </Button>
              </Modal.Footer>
            </>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/**
 * The Assistant tab: a chat about this household's recipes. It suggests recipes from the
 * library by description, by what is at home, or from photos of food, and remembers the
 * household's lasting preferences.
 */
export function AssistantScreen() {
  const s = useAssistantStrings();
  const isAIEnabled = usePermissions((p) => p.isAIEnabled);
  const { limits } = useUploadLimitsQuery();
  const { messages, send, clear, confirmRemovals, keepAll, isThinking } = useAssistantChat();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, isThinking]);

  if (!isAIEnabled) {
    return (
      <div className="mx-auto w-full max-w-2xl py-6">
        <h1 className="mb-2 text-2xl font-semibold">{s.title}</h1>
        <p className="text-muted">{s.aiOff}</p>
      </div>
    );
  }

  const addPhotos = (files: FileList | null) => {
    if (!files) return;
    const fresh: Pending[] = [];

    for (const file of Array.from(files)) {
      if (refuseOcrImage(file, limits.maxImageSize)) {
        toast(s.invalidPhoto, { variant: "danger" });
        continue;
      }
      fresh.push({ file, preview: URL.createObjectURL(file) });
    }
    setPending((current) => {
      const next = [...current, ...fresh];

      if (next.length > MAX_PHOTOS) {
        toast(s.tooManyPhotos, { variant: "warning" });
        next.slice(MAX_PHOTOS).forEach((p) => URL.revokeObjectURL(p.preview));
      }

      return next.slice(0, MAX_PHOTOS);
    });
  };

  const submit = (text = draft) => {
    const trimmed = text.trim();

    if ((!trimmed && pending.length === 0) || isThinking) return;
    void send(
      trimmed,
      pending.map((p) => p.file)
    );
    // The bubble keeps its own object URLs; these previews are done.
    pending.forEach((p) => URL.revokeObjectURL(p.preview));
    setPending([]);
    setDraft("");
  };

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-8rem)] w-full max-w-2xl min-w-0 flex-col gap-4 pt-4 pb-40">
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-2xl font-semibold">{s.title}</h1>
        <Button aria-label={s.memory} size="sm" variant="ghost" onPress={() => setMemoryOpen(true)}>
          <BookmarkIcon className="size-4" />
          <span className="hidden sm:inline">{s.memory}</span>
        </Button>
        {messages.length ? (
          <Button aria-label={s.newChat} size="sm" variant="ghost" onPress={clear}>
            <ArrowPathIcon className="size-4" />
            <span className="hidden sm:inline">{s.newChat}</span>
          </Button>
        ) : null}
      </div>

      {messages.length === 0 ? (
        <div className="flex flex-col gap-3">
          <p className="text-muted">{s.intro}</p>
          <div className="flex flex-wrap gap-2">
            {s.examples.map((example) => (
              <Button key={example} size="sm" variant="secondary" onPress={() => submit(example)}>
                {example}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-4" data-testid="assistant-messages">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            onConfirmRemovals={() =>
              void confirmRemovals(message.id).catch(() =>
                toast(s.removeFailed, { variant: "danger" })
              )
            }
            onKeepAll={() => keepAll(message.id)}
          />
        ))}
        {isThinking ? <p className="text-muted animate-pulse text-sm">{s.thinking}</p> : null}
        <div ref={endRef} />
      </div>

      <div className="bg-background/95 fixed inset-x-0 bottom-20 z-30 border-t px-4 py-3 backdrop-blur md:bottom-0">
        <div className="mx-auto flex max-w-2xl flex-col gap-2">
          {pending.length ? (
            <div className="flex gap-2">
              {pending.map((p) => (
                <div key={p.preview} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL */}
                  <img alt="" className="h-14 w-14 rounded-lg object-cover" src={p.preview} />
                  <button
                    aria-label={s.removePhoto}
                    className="bg-danger absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-white"
                    type="button"
                    onClick={() => {
                      URL.revokeObjectURL(p.preview);
                      setPending((current) => current.filter((x) => x !== p));
                    }}
                  >
                    <XMarkIcon className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex min-w-0 items-end gap-2">
            <input
              ref={fileInputRef}
              hidden
              multiple
              accept={PHOTO_ACCEPT}
              data-testid="assistant-photos-input"
              type="file"
              onChange={(event) => {
                addPhotos(event.target.files);
                event.target.value = "";
              }}
            />
            <Button
              isIconOnly
              aria-label={s.addPhotos}
              isDisabled={isThinking || pending.length >= MAX_PHOTOS}
              variant="ghost"
              onPress={() => fileInputRef.current?.click()}
            >
              <PhotoIcon className="size-5" />
            </Button>
            <textarea
              className="bg-surface-secondary max-h-40 min-h-10 min-w-0 flex-1 resize-none rounded-xl px-3 py-2 text-base outline-none"
              data-testid="assistant-input"
              maxLength={4000}
              placeholder={s.placeholder}
              rows={1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <Button
              isIconOnly
              aria-label={s.send}
              data-testid="assistant-send"
              isDisabled={isThinking || (!draft.trim() && pending.length === 0)}
              variant="primary"
              onPress={() => submit()}
            >
              <PaperAirplaneIcon className="size-5" />
            </Button>
          </div>
        </div>
      </div>

      <MemoryDialog isOpen={memoryOpen} onOpenChange={setMemoryOpen} />
    </div>
  );
}
