// @vitest-environment node
/**
 * The Assistant's procedures. The turn itself is mocked; what is pinned here is what the
 * procedure refuses, and that a recipe the member may not view never reaches them.
 */
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { assistantRouter } from "../../src/routers/assistant/assistant";
import {
  createMockAuthedContext,
  createMockCallerContext,
  createMockHousehold,
  createMockUser,
} from "../calendar/test-utils";
import { isAIEnabled } from "../mocks/permissions";

const mocked = vi.hoisted(() => ({
  runAssistantTurn: vi.fn(),
  listAssistantMemories: vi.fn(),
  deleteAssistantMemory: vi.fn(),
  recipeAccess: vi.fn(),
  listDashboardRecipesByIds: vi.fn(),
}));

vi.mock("@norish/shared-server/assistant/chat", () => ({
  runAssistantTurn: mocked.runAssistantTurn,
}));
vi.mock("@norish/shared-server/assistant/memory", () => ({
  listAssistantMemories: mocked.listAssistantMemories,
  deleteAssistantMemory: mocked.deleteAssistantMemory,
}));
vi.mock("../../src/routers/assistant/toolbox", () => ({ assistantToolbox: () => ({}) }));
vi.mock("../../src/routers/recipes/helpers", () => ({ recipeAccess: mocked.recipeAccess }));
vi.mock("@norish/db/repositories/recipes", () => ({
  listDashboardRecipesByIds: mocked.listDashboardRecipesByIds,
}));
vi.mock("@norish/config/env-config-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@norish/config/env-config-server")>();

  return { ...actual, SERVER_CONFIG: { ...actual.SERVER_CONFIG, MAX_IMAGE_FILE_SIZE: 1024 } };
});
vi.mock("@norish/auth/permissions", () => import("../mocks/permissions"));
vi.mock("@norish/shared-server/logger", () => ({
  trpcLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const form = (fields: Record<string, string | File>) => {
  const data = new FormData();

  Object.entries(fields).forEach(([key, value]) => data.append(key, value));

  return data;
};
const photo = (type = "image/jpeg", bytes = 3) => new File(["h".repeat(bytes)], "p.jpg", { type });

describe("the Assistant", () => {
  const ctx = createMockAuthedContext(createMockUser(), createMockHousehold());
  const caller = assistantRouter.createCaller(createMockCallerContext(ctx));

  beforeEach(() => {
    vi.mocked(isAIEnabled).mockResolvedValue(true);
    mocked.runAssistantTurn.mockReset().mockResolvedValue({
      reply: "Zwei Ideen:",
      picks: [
        { recipeId: "visible", reason: "passt" },
        { recipeId: "hidden", reason: "nicht erlaubt" },
      ],
      memoryChanged: false,
    });
    mocked.listAssistantMemories.mockResolvedValue([]);
    mocked.recipeAccess.mockResolvedValue(new Map([["visible", true]]));
    mocked.listDashboardRecipesByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({ id, name: id }))
    );
  });

  it("answers with only the picked recipes the member may view", async () => {
    const answer = await caller.chat(form({ message: "Salat?", history: "[]" }));

    expect(mocked.listDashboardRecipesByIds).toHaveBeenCalledWith(["visible"], expect.anything());
    expect(answer).toEqual({
      reply: "Zwei Ideen:",
      recipes: [{ recipe: { id: "visible", name: "visible" }, reason: "passt" }],
      memoryChanged: false,
    });
  });

  it("passes photos and the latest history to the turn", async () => {
    const history = Array.from({ length: 30 }, (_, i) => ({ role: "user", text: `m${i}` }));

    await caller.chat(form({ message: "", history: JSON.stringify(history), file0: photo() }));

    const turn = mocked.runAssistantTurn.mock.calls[0]![0];

    expect(turn.images).toEqual([
      { data: Buffer.from("hhh").toString("base64"), mimeType: "image/jpeg" },
    ]);
    expect(turn.history).toHaveLength(20);
    expect(turn.history[0].text).toBe("m10");
  });

  it.each([
    ["an empty message", () => form({ message: "  " })],
    ["a message that is too long", () => form({ message: "x".repeat(4001) })],
    [
      "too many photos",
      () =>
        form({
          message: "hi",
          ...Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`file${i}`, photo()])),
        }),
    ],
    ["an unsupported photo", () => form({ message: "hi", file0: photo("image/gif") })],
    [
      "a photo over the size limit",
      () => form({ message: "hi", file0: photo("image/jpeg", 2048) }),
    ],
    ["a malformed history", () => form({ message: "hi", history: "{nope" })],
  ])("refuses %s", async (_label, input) => {
    await expect(caller.chat(input())).rejects.toBeInstanceOf(TRPCError);
    expect(mocked.runAssistantTurn).not.toHaveBeenCalled();
  });

  it("refuses while AI is off", async () => {
    vi.mocked(isAIEnabled).mockResolvedValue(false);

    await expect(caller.chat(form({ message: "hi" }))).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });

  it("reports a failed turn as one the member can retry", async () => {
    mocked.runAssistantTurn.mockRejectedValue(new Error("provider down"));

    await expect(caller.chat(form({ message: "hi" }))).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("forgets only within the member's household", async () => {
    mocked.deleteAssistantMemory.mockResolvedValue(true);
    const id = "11111111-1111-4111-8111-111111111111";

    await expect(caller.forgetMemory({ id })).resolves.toEqual({ forgotten: true });
    expect(mocked.deleteAssistantMemory).toHaveBeenCalledWith(ctx.householdId, id);
  });
});
