import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ generateText: vi.fn() }));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocked.generateText,
}));

const { combineNeeds, packShoppingLines, plainShoppingLines, lineName } =
  await import("../../src/assistant/shopping/plan");

const writer = { model: {}, modelId: "test", config: {} } as never;

describe("combineNeeds", () => {
  it("adds one food up across recipes, in grams and millilitres", () => {
    const combined = combineNeeds([
      {
        foodId: "oil",
        foodName: "Olivenöl",
        lineName: "olive oil",
        amount: 2,
        unit: "tablespoon",
        recipe: "A",
      },
      {
        foodId: "oil",
        foodName: "Olivenöl",
        lineName: "extra virgin olive oil",
        amount: 100,
        unit: "ml",
        recipe: "B",
      },
      {
        foodId: "rice",
        foodName: null,
        lineName: "Reis, gewaschen",
        amount: 0.5,
        unit: "kg",
        recipe: "A",
      },
      { foodId: "rice", foodName: null, lineName: "Reis", amount: 200, unit: "g", recipe: "B" },
      {
        foodId: "garlic",
        foodName: "Knoblauch",
        lineName: "Knoblauchzehen",
        amount: 3,
        unit: null,
        recipe: "A",
      },
      {
        foodId: "garlic",
        foodName: "Knoblauch",
        lineName: "Knoblauch",
        amount: 1,
        unit: "Knolle",
        recipe: "B",
      },
      {
        foodId: null,
        foodName: null,
        lineName: "Salz (grob)",
        amount: null,
        unit: null,
        recipe: "A",
      },
      {
        foodId: null,
        foodName: null,
        lineName: "salz, nach Geschmack",
        amount: null,
        unit: null,
        recipe: "B",
      },
    ]);

    expect(combined.map((need) => [need.name, need.measures, need.recipes])).toEqual([
      ["Olivenöl", [{ amount: 130, unit: "milliliter" }], ["A", "B"]],
      ["Reis", [{ amount: 700, unit: "gram" }], ["A", "B"]],
      [
        "Knoblauch",
        [
          { amount: 3, unit: null },
          { amount: 1, unit: "Knolle" },
        ],
        ["A", "B"],
      ],
      ["Salz (grob)", [{ amount: null, unit: null }], ["A", "B"]],
    ]);
  });

  it("writes plain totals in shop units when there is no model", () => {
    const lines = plainShoppingLines(
      combineNeeds([
        {
          foodId: "milk",
          foodName: "Milch",
          lineName: "milk",
          amount: 4.5,
          unit: "cup",
          recipe: "A",
        },
        {
          foodId: "flour",
          foodName: "Mehl",
          lineName: "flour",
          amount: 250,
          unit: "g",
          recipe: "A",
        },
      ])
    );

    expect(lines.map((line) => [line.name, line.amount, line.unit])).toEqual([
      ["Milch", 1.25, "l"],
      ["Mehl", 250, "g"],
    ]);
  });
});

describe("packShoppingLines", () => {
  const needs = combineNeeds([
    {
      foodId: "coco",
      foodName: "Kokosmilch",
      lineName: "coconut milk",
      amount: 250,
      unit: "ml",
      recipe: "A",
    },
    {
      foodId: "onion",
      foodName: "Zwiebel",
      lineName: "Zwiebel, gehackt",
      amount: 2,
      unit: null,
      recipe: "A",
    },
    { foodId: "lime", foodName: "Limette", lineName: "lime", amount: 1, unit: null, recipe: "B" },
  ]);

  it("keeps the model's shop-sized lines, folds only into lines it was shown, and adds what it missed", async () => {
    mocked.generateText.mockResolvedValueOnce({
      output: {
        lines: [
          {
            covers: [1],
            name: "Kokosmilch",
            amount: 1,
            unit: "Dose",
            need: "benötigt: 250 ml",
            mergeInto: null,
          },
          {
            covers: [2, 1],
            name: "Zwiebeln",
            amount: 3,
            unit: "Stück",
            need: null,
            mergeInto: "g-onion",
          },
          {
            covers: [9],
            name: "Erfunden",
            amount: 1,
            unit: null,
            need: null,
            mergeInto: "elsewhere",
          },
        ],
      },
    });

    const lines = await packShoppingLines(
      writer,
      needs,
      [{ id: "g-onion", text: "1 Zwiebel" }],
      "de"
    );

    expect(lines).toEqual([
      {
        name: "Kokosmilch",
        amount: 1,
        unit: "Dose",
        need: "benötigt: 250 ml",
        mergeInto: null,
        covers: [0],
      },
      { name: "Zwiebeln", amount: 3, unit: "Stück", need: null, mergeInto: "g-onion", covers: [1] },
      { name: "Limette", amount: 1, unit: null, need: null, mergeInto: null, covers: [2] },
    ]);
    expect(lineName(lines[0]!)).toBe("Kokosmilch (benötigt: 250 ml)");
  });

  it("falls back to the plain totals when the model fails", async () => {
    mocked.generateText.mockRejectedValueOnce(new Error("down"));

    const lines = await packShoppingLines(writer, needs, [], "de");

    expect(lines.map((line) => line.name)).toEqual(["Kokosmilch", "Zwiebel", "Limette"]);
  });
});
