/**
 * One Assistant turn. The language model is replaced by a script that calls the tools the
 * way a model would; what is pinned is that tools reach the toolbox, that only recipes a
 * tool returned can be shown, and how photos and memory reach the request.
 *
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AssistantToolbox } from "../../src/assistant/types";
import { runAssistantTurn } from "../../src/assistant/chat";

const mocked = vi.hoisted(() => ({
  generateText: vi.fn(),
  getAIConfig: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocked.generateText,
}));
vi.mock("@norish/shared-server/config/server-config-loader", () => ({
  getAIConfig: mocked.getAIConfig,
}));
vi.mock("../../src/config/server-config-loader", () => ({ getAIConfig: mocked.getAIConfig }));
vi.mock("../../src/ai/runtime/providers", () => ({
  createModelsFromConfig: () => ({
    model: "text-model",
    visionModel: "vision-model",
    providerName: "openai",
  }),
}));
vi.mock("../../src/logger", () => ({
  aiLogger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

type Tools = Record<string, { execute: (args: unknown, options: unknown) => Promise<unknown> }>;

function toolbox(): AssistantToolbox {
  return {
    searchRecipes: vi.fn(async () => ({
      recipes: [
        {
          id: "r-salad",
          name: "Spargelsalat",
          description: null,
          totalMinutes: 20,
          caloriesPerServing: 320,
          tags: [],
          categories: [],
        },
      ],
      unknownIngredients: [],
      droppedUnknownCalories: 0,
    })),
    getRecipe: vi.fn(async () => null),
    listPantry: vi.fn(async () => [{ id: "p-egg", name: "Ei" }]),
    listVocabulary: vi.fn(async () => ({ tags: [], categories: [] })),
    remember: vi.fn(async (text: string) => ({ id: "m-1", text })),
    forget: vi.fn(async () => true),
    listMealPlan: vi.fn(async () => []),
    planMeal: vi.fn(async (entry) =>
      entry.recipeId === "gone"
        ? { ok: false as const, error: "Not found" }
        : {
            ok: true as const,
            entry: {
              id: "e-1",
              date: entry.date,
              slot: entry.slot,
              recipeId: entry.recipeId ?? null,
              title: entry.note ?? "Spargelsalat",
              isNote: !entry.recipeId,
            },
          }
    ),
    movePlannedMeal: vi.fn(async () => ({ ok: false as const, error: "Not found" })),
    addToPantry: vi.fn(async (names: readonly string[]) => ({ added: [...names], failed: [] })),
    listShoppingList: vi.fn(async () => []),
    addToShoppingList: vi.fn(async () => ({ ok: true as const, added: ["1 l Milch"] })),
    addRecipesToShoppingList: vi.fn(async () => ({
      ok: true as const,
      recipes: ["Spargelsalat"],
      added: ["500 gram Spargel"],
      merged: ["1 Bund Petersilie"],
      inPantry: ["Ei"],
    })),
    editShoppingLine: vi.fn(async () => ({ ok: true as const, line: "2 l Milch" })),
    setShoppingLinesDone: vi.fn(async () => ({ ok: true as const, lines: ["Brot"] })),
    proposeRemovals: vi.fn(async (area, ids: readonly string[]) =>
      ids
        .filter((id) => id !== "foreign")
        .map((id) => ({ area, id, version: 1, label: `label of ${id}` }))
    ),
  };
}

const run = (tools: Tools, name: string, args: unknown) =>
  tools[name]!.execute(args, { toolCallId: name, messages: [] });

describe("runAssistantTurn", () => {
  beforeEach(() => {
    mocked.generateText.mockReset();
    mocked.getAIConfig.mockResolvedValue({
      enabled: true,
      temperature: 0.2,
      maxTokens: 2000,
      timeoutMs: 60_000,
    });
  });

  it("shows only recipes a tool returned, in the model's order", async () => {
    const box = toolbox();

    mocked.generateText.mockImplementation(async ({ tools }: { tools: Tools }) => {
      await run(tools, "searchRecipes", { text: "Salat", maxCalories: 500 });
      await run(tools, "showRecipes", {
        picks: [
          { id: "invented", reason: "not from a search" },
          { id: "r-salad", reason: "Frühling, 320 kcal" },
        ],
      });

      return { text: " Hier ist ein Vorschlag. ", steps: [], totalUsage: {} };
    });

    const result = await runAssistantTurn({
      history: [],
      message: "Saisonaler Salat unter 500 kcal",
      images: [],
      memories: [],
      toolbox: box,
    });

    expect(box.searchRecipes).toHaveBeenCalledWith({ text: "Salat", maxCalories: 500 });
    expect(result).toEqual({
      reply: "Hier ist ein Vorschlag.",
      picks: [{ recipeId: "r-salad", reason: "Frühling, 320 kcal" }],
      memoryChanged: false,
      changes: [],
      removals: [],
    });
  });

  it("lists what it changed, and only proposes removals", async () => {
    const box = toolbox();

    mocked.generateText.mockImplementation(async ({ tools }: { tools: Tools }) => {
      await run(tools, "planMeals", {
        meals: [
          { date: "2027-03-01", slot: "Dinner", recipeId: "r-salad" },
          { date: "2027-03-02", slot: "Dinner", recipeId: "gone" },
          { date: "2027-03-03", slot: "Dinner", note: "Essen gehen" },
        ],
      });
      await run(tools, "addRecipesToShoppingList", {
        recipes: [{ recipeId: "r-salad", servings: 4 }],
      });
      await run(tools, "addToPantry", { names: ["Reis"] });
      await run(tools, "proposeRemoval", { area: "shopping", ids: ["g-1", "foreign"] });
      await run(tools, "proposeRemoval", { area: "shopping", ids: ["g-1"] });

      return { text: "Erledigt.", steps: [], usage: {} };
    });

    const result = await runAssistantTurn({
      history: [],
      message: "Plane die Woche",
      images: [],
      memories: [],
      toolbox: box,
    });

    expect(result.changes).toEqual([
      { area: "plan", action: "planned", text: "2027-03-01 · Dinner · Spargelsalat" },
      { area: "plan", action: "planned", text: "2027-03-03 · Dinner · Essen gehen" },
      { area: "shopping", action: "added", text: "500 gram Spargel" },
      { area: "shopping", action: "edited", text: "1 Bund Petersilie" },
      { area: "pantry", action: "added", text: "Reis" },
    ]);
    // Proposed once, and the id another household holds is not proposed at all.
    expect(result.removals).toEqual([
      { area: "shopping", id: "g-1", version: 1, label: "label of g-1" },
    ]);
    expect(box.addRecipesToShoppingList).toHaveBeenCalledWith({
      recipes: [{ recipeId: "r-salad", servings: 4 }],
    });
  });

  it("sends photos to the vision model with the message", async () => {
    mocked.generateText.mockResolvedValue({ text: "ok", steps: [], totalUsage: {} });

    await runAssistantTurn({
      history: [{ role: "assistant", text: "Hallo" }],
      message: "Was kann ich damit kochen?",
      images: [{ data: "aGk=", mimeType: "image/jpeg" }],
      memories: [],
      toolbox: toolbox(),
    });

    const request = mocked.generateText.mock.calls[0]![0];

    expect(request.model).toBe("vision-model");
    expect(request.messages).toEqual([
      { role: "assistant", content: "Hallo" },
      {
        role: "user",
        content: [
          { type: "text", text: "Was kann ich damit kochen?" },
          { type: "file", data: "aGk=", mediaType: "image/jpeg" },
        ],
      },
    ]);
  });

  it("puts the household memory into the instructions and reports a change to it", async () => {
    const box = toolbox();

    mocked.generateText.mockImplementation(async ({ tools }: { tools: Tools }) => {
      await run(tools, "remember", { text: "Wir essen keinen Koriander." });

      return { text: "Gemerkt.", steps: [], totalUsage: {} };
    });

    const result = await runAssistantTurn({
      history: [],
      message: "Merk dir: kein Koriander",
      images: [],
      memories: [{ id: "m-0", text: "Zwei Erwachsene, ein Kind.", createdAt: new Date() }],
      toolbox: box,
      now: new Date("2027-05-01T12:00:00Z"),
    });
    const instructions = mocked.generateText.mock.calls[0]![0].instructions as string;

    expect(instructions).toContain("[m-0] Zwei Erwachsene, ein Kind.");
    expect(instructions).toContain("Today is Saturday, 2027-05-01");
    expect(box.remember).toHaveBeenCalledWith("Wir essen keinen Koriander.");
    expect(result.memoryChanged).toBe(true);
  });

  it("refuses when AI is turned off", async () => {
    mocked.getAIConfig.mockResolvedValue({ enabled: false });

    await expect(
      runAssistantTurn({ history: [], message: "hi", images: [], memories: [], toolbox: toolbox() })
    ).rejects.toThrow();
    expect(mocked.generateText).not.toHaveBeenCalled();
  });
});
