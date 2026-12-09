// @vitest-environment node
/**
 * What the Assistant changes for a member, through the app's own procedures against a real
 * database: the meal plan, the Pantry and the shopping list, and removals only once confirmed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { User } from "@norish/shared/contracts";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";

vi.mock("@norish/shared-server/realtime/groceries", () => import("../mocks/realtime/groceries"));
vi.mock("@norish/shared-server/realtime/stores", () => import("../mocks/realtime/stores"));
vi.mock("@norish/shared-server/realtime/pantry", () => import("../mocks/realtime/pantry"));
vi.mock("@norish/shared-server/realtime/calendar", () => import("../mocks/realtime/calendar"));
// No model in tests: the list gets the plain totals.
vi.mock("@norish/shared-server/assistant/background-model", () => ({
  backgroundModel: async () => null,
}));

describe("assistant actions", () => {
  const testBase = new RepositoryTestBase("test_assistant_actions");
  let helpers: typeof import("@norish/db/__tests__/helpers/db-test-helpers");
  let households: typeof import("@norish/db/repositories/households");
  let actions: typeof import("../../src/routers/assistant/actions");
  let member: User;
  let stranger: User;

  beforeAll(async () => {
    await testBase.setup();
    helpers = await import("@norish/db/__tests__/helpers/db-test-helpers");
    households = await import("@norish/db/repositories/households");
    actions = await import("../../src/routers/assistant/actions");
  });

  beforeEach(async () => {
    const [stored] = await testBase.beforeEachTest();

    member = { ...stored, isServerAdmin: false } as User;
    stranger = { ...(await helpers.createTestUser()), isServerAdmin: false } as User;
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  /** The chat turn's context. Its operation id must not leak into the calls it makes. */
  async function contextOf(user: User) {
    const household = (await households.getHouseholdForUser(user.id))!;

    return {
      user,
      household: {
        id: household.id,
        name: household.name,
        users: household.users.map(({ id, name }) => ({ id, name: name ?? "" })),
      },
      householdId: household.id,
      isServerAdmin: false,
      connectionId: null,
      operationId: crypto.randomUUID(),
    } as never;
  }

  const toolsOf = async (user: User) => actions.memberActions(await contextOf(user));

  async function recipeWith(
    name: string,
    servings: number,
    lines: Array<[string, string, string]>
  ) {
    const recipe = await helpers.createTestRecipe(member.id, { name, servings });
    const foods: Record<string, string> = {};

    for (const [food, amount, unit] of lines) {
      const { ingredientId } = await helpers.mintTestFood(helpers.testHouseholdOf(member.id), food);

      foods[food] = ingredientId;
      await helpers.createTestRecipeIngredients(recipe.id, ingredientId, "metric", {
        name: food,
        amount,
        unit,
      });
    }

    return { recipe, foods };
  }

  it("plans, lists and moves meals; removes them only when confirmed", async () => {
    const tools = await toolsOf(member);
    const { recipe } = await recipeWith("Lentil soup", 4, []);

    const soup = await tools.planMeal({ date: "2027-03-01", slot: "Dinner", recipeId: recipe.id });
    const out = await tools.planMeal({ date: "2027-03-02", slot: "Dinner", note: "Eating out" });

    expect(soup).toMatchObject({ ok: true, entry: { title: "Lentil soup", isNote: false } });
    expect(out).toMatchObject({ ok: true, entry: { title: "Eating out", isNote: true } });
    expect(
      await tools.planMeal({ date: "2027-03-03", slot: "Dinner", recipeId: crypto.randomUUID() })
    ).toMatchObject({ ok: false });

    const moved = await tools.movePlannedMeal({ id: soup.ok ? soup.entry.id : "", slot: "Lunch" });

    expect(moved).toMatchObject({ ok: true, entry: { slot: "Lunch", date: "2027-03-01" } });
    const plan = await tools.listMealPlan("2027-03-01", "2027-03-07");

    expect(plan.map((e) => [e.date, e.slot, e.title])).toEqual([
      ["2027-03-01", "Lunch", "Lentil soup"],
      ["2027-03-02", "Dinner", "Eating out"],
    ]);

    // Another household names no entry of ours.
    expect(await (await toolsOf(stranger)).proposeRemovals("plan", [plan[0]!.id])).toEqual([]);

    const proposed = await tools.proposeRemovals(
      "plan",
      plan.map((e) => e.id)
    );

    expect(proposed.map((r) => r.label)).toEqual([
      "2027-03-01 · Lunch · Lentil soup",
      "2027-03-02 · Dinner · Eating out",
    ]);
    // Proposing removes nothing.
    expect(await tools.listMealPlan("2027-03-01", "2027-03-07")).toHaveLength(2);

    // One changed after it was proposed: it stays.
    await tools.movePlannedMeal({ id: plan[1]!.id, date: "2027-03-04" });
    expect(await actions.applyRemovals(await contextOf(member), proposed)).toEqual({
      removed: 1,
      skipped: 1,
    });
    expect((await tools.listMealPlan("2027-03-01", "2027-03-07")).map((e) => e.title)).toEqual([
      "Eating out",
    ]);
  });

  it("fills the Pantry and removes from it when confirmed", async () => {
    const tools = await toolsOf(member);

    expect(await tools.addToPantry(["rice", "olive oil"])).toEqual({
      added: ["rice", "olive oil"],
      failed: [],
    });
    const pantry = await tools.listPantry();

    expect(pantry.map((f) => f.name).sort()).toEqual(["olive oil", "rice"]);
    const rice = pantry.filter((f) => f.name === "rice");
    const proposed = await tools.proposeRemovals(
      "pantry",
      rice.map((f) => f.id)
    );

    expect(await actions.applyRemovals(await contextOf(member), proposed)).toEqual({
      removed: 1,
      skipped: 0,
    });
    expect((await tools.listPantry()).map((f) => f.name)).toEqual(["olive oil"]);
  });

  it("puts several recipes on the list at once: each food once, metric, folded into the list", async () => {
    const tools = await toolsOf(member);
    const { recipe: pasta, foods } = await recipeWith("Spaghetti aglio e olio", 2, [
      ["spaghetti", "200", "g"],
      ["olive oil", "4", "tbsp"],
      ["parsley", "1", "bunch"],
    ]);
    // A second recipe with the same foods, one of them already on the list.
    const salad = await helpers.createTestRecipe(member.id, { name: "Pasta salad", servings: 4 });

    await helpers.createTestRecipeIngredients(salad.id, foods.spaghetti!, "metric", {
      name: "spaghetti, broken",
      amount: "100",
      unit: "g",
    });
    await helpers.createTestRecipeIngredients(salad.id, foods.parsley!, "metric", {
      name: "parsley, chopped",
      amount: "1",
      unit: "bunch",
    });
    // A recipe stored only in US measures comes out in grams.
    const stew = await helpers.createTestRecipe(member.id, { name: "Stew", servings: 2 });
    const { ingredientId: potatoes } = await helpers.mintTestFood(
      helpers.testHouseholdOf(member.id),
      "potatoes"
    );

    await helpers.createTestRecipeIngredients(stew.id, potatoes, "us", {
      name: "potatoes, peeled",
      amount: "2",
      unit: "pound",
    });
    await (await import("@norish/db")).setActiveSystemForRecipe(stew.id, "us");

    const pantry = await (
      await import("../../src/routers/pantry")
    ).pantryRouter.createCaller({ ...(await contextOf(member)), operationId: null } as never);

    await pantry.add({ id: crypto.randomUUID(), ingredientId: foods["olive oil"]! });
    await tools.addToShoppingList([{ name: "parsley", amount: 1, unit: "bunch" }]);

    const added = await tools.addRecipesToShoppingList({
      recipes: [{ recipeId: pasta.id, servings: 4 }, { recipeId: salad.id }, { recipeId: stew.id }],
    });

    expect(added).toMatchObject({
      ok: true,
      recipes: ["Spaghetti aglio e olio", "Pasta salad", "Stew"],
      inPantry: ["olive oil"],
    });
    const texts = (await tools.listShoppingList()).map((line) => line.text).sort();

    // 2 × 200 g for four servings plus 100 g; 2 lb is 907 g, rounded up; parsley from both
    // recipes (2 + 1) as one line, which the list's own merge folds into the bunch listed.
    expect(texts).toEqual(["4 bunch parsley", "500 gram spaghetti", "910 gram potatoes"]);

    // A recipe that is not there adds nothing.
    expect(
      await tools.addRecipesToShoppingList({ recipes: [{ recipeId: crypto.randomUUID() }] })
    ).toMatchObject({ ok: false });
  });

  it("adds, edits, ticks off and removes shopping lines", async () => {
    const tools = await toolsOf(member);

    expect(
      await tools.addToShoppingList([{ name: "milk", amount: 1, unit: "l" }, { name: "bread" }])
    ).toMatchObject({ ok: true, added: ["1 l milk", "bread"] });
    let list = await tools.listShoppingList();
    const milk = list.find((l) => l.text.includes("milk"))!;
    const bread = list.find((l) => l.text.includes("bread"))!;

    expect(await tools.editShoppingLine(milk.id, "2 l milk")).toMatchObject({ ok: true });
    expect(await tools.setShoppingLinesDone([bread.id], true)).toMatchObject({ ok: true });
    list = await tools.listShoppingList();
    expect(list.find((l) => l.id === milk.id)?.text).toMatch(/^2 l/);
    expect(list.find((l) => l.id === bread.id)?.done).toBe(true);

    // Another household cannot touch them.
    const theirs = await toolsOf(stranger);

    expect(await theirs.setShoppingLinesDone([milk.id], true)).toMatchObject({ ok: false });
    expect(await theirs.proposeRemovals("shopping", [milk.id])).toEqual([]);

    const proposed = await tools.proposeRemovals("shopping", [milk.id, bread.id]);

    expect(await actions.applyRemovals(await contextOf(member), proposed)).toEqual({
      removed: 2,
      skipped: 0,
    });
    expect(await tools.listShoppingList()).toEqual([]);
  });
});
