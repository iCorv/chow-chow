/**
 * Pantry from photos. The AI Runtime is the one mocked seam; what is pinned here
 * is the request (its prompt and the photos) and how the model's names are
 * cleaned before a member reviews them.
 *
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ generateStructured: vi.fn() }));

vi.mock("@norish/shared-server/ai/runtime/runtime", () => ({
  generateStructured: mocked.generateStructured,
}));
vi.mock("@norish/shared-server/logger", () => ({
  aiLogger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { detectPantryFoods, pantryNamesFrom } from "../../src/ingredients/pantry-photos";

describe("pantryNamesFrom", () => {
  it("keeps each food once, however it was spelled across photos", () => {
    expect(
      pantryNamesFrom([{ name: "Milk" }, { name: " milk " }, { name: "red  onion" }, { name: "MILK" }])
    ).toEqual(["Milk", "red onion"]);
  });

  it("drops blank names and names longer than the Pantry takes", () => {
    expect(pantryNamesFrom([{ name: "  " }, { name: "x".repeat(101) }, { name: "egg" }])).toEqual([
      "egg",
    ]);
  });
});

describe("detectPantryFoods", () => {
  beforeEach(() => {
    mocked.generateStructured.mockReset();
  });

  it("asks the pantry-detection prompt about the photos and answers the cleaned names", async () => {
    mocked.generateStructured.mockResolvedValue({
      foods: [{ name: "egg" }, { name: "Egg" }, { name: "olive oil" }],
    });
    const images = [{ data: "aGk=", mimeType: "image/jpeg" }];

    await expect(detectPantryFoods(images)).resolves.toEqual(["egg", "olive oil"]);
    expect(mocked.generateStructured).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "pantry-detection", images })
    );
  });

  it("makes no request without photos", async () => {
    await expect(detectPantryFoods([])).resolves.toEqual([]);
    expect(mocked.generateStructured).not.toHaveBeenCalled();
  });

  it("lets an AI failure through to the caller", async () => {
    mocked.generateStructured.mockRejectedValue(new Error("provider down"));

    await expect(
      detectPantryFoods([{ data: "aGk=", mimeType: "image/png" }])
    ).rejects.toThrow("provider down");
  });
});
