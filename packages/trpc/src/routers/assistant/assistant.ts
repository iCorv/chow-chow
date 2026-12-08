/**
 * The Assistant: a chat about this household's recipes, pantry and preferences.
 * One turn is one mutation (multipart, so it can carry photos); the conversation
 * itself stays on the client, only the household memory is stored.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type {
  AssistantChange,
  AssistantHistoryMessage,
  AssistantRemoval,
} from "@norish/shared-server/assistant/types";
import type { RecipeDashboardDTO } from "@norish/shared/contracts";
import { isAIEnabled } from "@norish/auth/permissions";
import { SERVER_CONFIG } from "@norish/config/env-config-server";
import { listDashboardRecipesByIds } from "@norish/db/repositories/recipes";
import { runAssistantTurn } from "@norish/shared-server/assistant/chat";
import {
  deleteAssistantMemory,
  listAssistantMemories,
} from "@norish/shared-server/assistant/memory";
import { trpcLogger as log } from "@norish/shared-server/logger";
import { ALLOWED_OCR_MIME_SET } from "@norish/shared/contracts";

import type { UploadedFile } from "../../form-data";
import { formDataInputSchema, getFormDataString, isUploadedFile } from "../../form-data";
import { authedProcedure } from "../../middleware";
import { router } from "../../trpc";
import { recipeAccess } from "../recipes/helpers";
import { applyRemovals } from "./actions";
import { assistantToolbox } from "./toolbox";

export const ASSISTANT_MAX_PHOTOS = 4;
export const ASSISTANT_MAX_MESSAGE = 4000;
export const ASSISTANT_MAX_HISTORY = 20;

const historySchema = z
  .array(
    z.object({
      role: z.enum(["user", "assistant"]),
      text: z.string().max(ASSISTANT_MAX_MESSAGE * 2),
    })
  )
  .max(100);

export interface AssistantReply {
  reply: string;
  recipes: { recipe: RecipeDashboardDTO; reason: string }[];
  memoryChanged: boolean;
  /** What the Assistant changed in the plan, the Pantry or the shopping list. */
  changes: AssistantChange[];
  /** Removals it proposes, for the member to confirm. */
  removals: AssistantRemoval[];
}

async function requireAI(): Promise<void> {
  if (!(await isAIEnabled())) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "AI features are disabled" });
  }
}

function parseHistory(raw: string | null): AssistantHistoryMessage[] {
  if (!raw) return [];
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Malformed history" });
  }
  const history = historySchema.safeParse(parsed);

  if (!history.success) throw new TRPCError({ code: "BAD_REQUEST", message: "Malformed history" });

  return history.data.slice(-ASSISTANT_MAX_HISTORY);
}

const chat = authedProcedure
  .input(formDataInputSchema)
  .mutation(async ({ ctx, input }): Promise<AssistantReply> => {
    await requireAI();

    const message = (getFormDataString(input, "message") ?? "").trim();
    const history = parseHistory(getFormDataString(input, "history"));
    const uploads: UploadedFile[] = [];

    input.forEach((value, key) => {
      if (key.startsWith("file") && isUploadedFile(value)) uploads.push(value);
    });

    if (!message && uploads.length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Empty message" });
    }
    if (message.length > ASSISTANT_MAX_MESSAGE) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Message too long" });
    }
    if (uploads.length > ASSISTANT_MAX_PHOTOS) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `At most ${ASSISTANT_MAX_PHOTOS} photos`,
      });
    }
    for (const file of uploads) {
      if (!ALLOWED_OCR_MIME_SET.has(file.type)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Unsupported photo type: ${file.type}`,
        });
      }
      if (file.size > SERVER_CONFIG.MAX_IMAGE_FILE_SIZE) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Photo too large" });
      }
    }

    const images = await Promise.all(
      uploads.map(async (file) => ({
        data: Buffer.from(await file.arrayBuffer()).toString("base64"),
        mimeType: file.type,
      }))
    );
    let turn;

    try {
      turn = await runAssistantTurn({
        history,
        message,
        images,
        memories: await listAssistantMemories(ctx.householdId),
        toolbox: assistantToolbox(ctx),
      });
    } catch (err) {
      log.warn({ err, userId: ctx.user.id }, "Assistant turn failed");
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "The assistant could not answer. Please try again.",
      });
    }

    // The picks came from the member's own searches; check them once more all the same.
    const ids = turn.picks.map((pick) => pick.recipeId);
    const viewable = await recipeAccess(ctx, ids, "view");
    const dashboards = new Map(
      (
        await listDashboardRecipesByIds(
          ids.filter((id) => viewable.has(id)),
          ctx
        )
      ).map((r) => [r.id, r])
    );

    return {
      reply: turn.reply,
      recipes: turn.picks.flatMap((pick) => {
        const recipe = dashboards.get(pick.recipeId);

        return recipe ? [{ recipe, reason: pick.reason }] : [];
      }),
      memoryChanged: turn.memoryChanged,
      changes: turn.changes,
      removals: turn.removals,
    };
  });

const memories = authedProcedure.query(async ({ ctx }) => {
  await requireAI();

  return (await listAssistantMemories(ctx.householdId)).map((m) => ({
    id: m.id,
    text: m.text,
    createdAt: m.createdAt.toISOString(),
  }));
});

const forgetMemory = authedProcedure
  .input(z.object({ id: z.uuid() }))
  .mutation(async ({ ctx, input }) => ({
    forgotten: await deleteAssistantMemory(ctx.householdId, input.id),
  }));

/** The removals the member confirmed under an answer, each as the app's own delete. */
const applyRemovalsProcedure = authedProcedure
  .input(
    z.object({
      removals: z
        .array(
          z.object({
            area: z.enum(["plan", "pantry", "shopping"]),
            id: z.uuid(),
            version: z.number().int().positive().nullable(),
          })
        )
        .min(1)
        .max(100),
    })
  )
  .mutation(async ({ ctx, input }) => applyRemovals(ctx, input.removals));

export const assistantRouter = router({
  chat,
  memories,
  forgetMemory,
  applyRemovals: applyRemovalsProcedure,
});
