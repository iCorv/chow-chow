import { describe, expect, it } from "vitest";

import type { RecipeProfile } from "../../src/assistant/profiles/profile";
import {
  profileHash,
  profileInput,
  profileLine,
  tidyProfile,
} from "../../src/assistant/profiles/profile";

const profile: RecipeProfile = {
  course: "main",
  heaviness: "light",
  effort: "easy",
  served: "warm",
  seasons: ["summer", "summer"],
  occasions: ["Weeknight", " guests ", "party", "picnic", "brunch"],
  suits: ["vegetarian"],
  makeAhead: true,
  usesUp: ["rice"],
  summary: "  A bright courgette and lemon pasta.  ",
  checks: {
    lowGluten: { verdict: "adaptable", swap: " gluten-free pasta " },
    garlicOil: { verdict: "fits", swap: "ignored" },
    withoutOnion: { verdict: "no", swap: "" },
  },
};

describe("recipe profiles", () => {
  it("are tidied to a few lowercase items and one short sentence", () => {
    const tidy = tidyProfile(profile);

    expect(tidy.seasons).toEqual(["summer"]);
    expect(tidy.occasions).toEqual(["weeknight", "guests", "party", "picnic"]);
    expect(tidy.summary).toBe("A bright courgette and lemon pasta.");
    expect(tidy.checks.lowGluten.swap).toBe("gluten-free pasta");
    // A swap only means something when the recipe needs one.
    expect(tidy.checks.garlicOil.swap).toBe("");
  });

  it("read as one line, leaving out what says nothing", () => {
    expect(profileLine(tidyProfile(profile))).toBe(
      "main · light · easy · warm · summer · for weeknight, guests, party, picnic · suits vegetarian · make-ahead · uses up rice · low-gluten: gluten-free pasta · garlic oil instead of garlic ✓ · without onion ✗ — A bright courgette and lemon pasta."
    );
    expect(
      profileLine({
        ...tidyProfile(profile),
        served: "either",
        seasons: ["all year"],
        occasions: [],
        suits: [],
        makeAhead: false,
        usesUp: [],
      })
    ).toBe(
      "main · light · easy · low-gluten: gluten-free pasta · garlic oil instead of garlic ✓ · without onion ✗ — A bright courgette and lemon pasta."
    );
  });

  it("are written from the recipe's text, and redone only when it changes", () => {
    const source = {
      name: "Pasta",
      description: null,
      tags: ["quick"],
      ingredients: ["pasta", "courgette"],
      steps: ["Boil.", "Toss."],
      totalMinutes: 20,
      servings: 2,
    };
    const input = profileInput(source);

    expect(input).toContain("Method: Boil. Toss.");
    expect(profileHash(input)).toBe(profileHash(profileInput({ ...source })));
    expect(profileHash(input)).not.toBe(profileHash(profileInput({ ...source, steps: ["Bake."] })));
  });
});
