import { describe, expect, it } from "vitest";

import {
  fuseRankings,
  MAX_PLAUSIBLE_CALORIES,
  plausibleCalories,
  searchWords,
} from "../../src/assistant/ranking";

describe("searchWords", () => {
  it("keeps the food words of a question", () => {
    expect(searchWords("Something cosy for a rainy evening with lentils?")).toBe(
      "cosy rainy evening lentils"
    );
    expect(searchWords("Ich will etwas mit Kürbis und Feta")).toBe("Kürbis Feta");
  });

  it("keeps words that narrow a search, such as quick", () => {
    expect(searchWords("a quick easy dinner")).toBe("quick easy dinner");
  });

  it("leaves nothing when nothing is about food", () => {
    expect(searchWords("what can I make tonight")).toBe("");
  });
});

describe("fuseRankings", () => {
  it("puts what both lists rank well above what one list tops", () => {
    expect(fuseRankings({ ids: ["a", "b", "c"] }, { ids: ["b", "d", "a"] })).toEqual([
      "b",
      "a",
      "d",
      "c",
    ]);
  });

  it("keeps a single list's order", () => {
    expect(fuseRankings({ ids: ["x", "y", "z"] }, { ids: [] })).toEqual(["x", "y", "z"]);
  });

  it("lets a lighter list lift shared ids without outvoting the other's top", () => {
    const words = { ids: ["w", "both"], weight: 0.5 };
    const meaning = { ids: ["m1", "m2", "both"] };

    expect(fuseRankings(meaning, words)).toEqual(["both", "m1", "m2", "w"]);
  });
});

describe("plausibleCalories", () => {
  it("rounds a believable portion", () => {
    expect(plausibleCalories(512.4)).toBe(512);
  });

  it("treats a whole-recipe figure or nonsense as unknown", () => {
    expect(plausibleCalories(MAX_PLAUSIBLE_CALORIES + 1)).toBeNull();
    expect(plausibleCalories(0)).toBeNull();
    expect(plausibleCalories(Number.NaN)).toBeNull();
    expect(plausibleCalories(null)).toBeNull();
  });
});
