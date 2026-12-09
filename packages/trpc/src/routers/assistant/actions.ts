/**
 * What the Assistant may change for one signed-in member: the household's meal plan, Pantry
 * and shopping list. Every write goes through the app's own procedures, called on the member's
 * behalf, so permissions, validation, merging and the realtime echo to the household's other
 * devices are exactly those of a tap in the app. Removals are only proposed here; the member
 * confirms them (`applyRemovals`).
 */
import { TRPCError } from "@trpc/server";

import type { ShoppingNeed } from "@norish/shared-server/assistant/shopping/plan";
import type {
  AssistantArea,
  AssistantRemoval,
  AssistantToolbox,
  PantryFood,
  PlannedEntry,
  PlanSlot,
  ShoppingLine,
} from "@norish/shared-server/assistant/types";
import type { FullRecipeDTO, GroceryDto, MeasurementSystem } from "@norish/shared/contracts";
import type { GroceryIngredient } from "@norish/shared/lib/grocery-lines";
import { getGroceriesByIds } from "@norish/db/repositories/groceries";
import { findLocaleNames } from "@norish/db/repositories/ingredient-aliases";
import { listPantryIngredientsByHousehold } from "@norish/db/repositories/pantry";
import {
  getPlannedItemWithRecipeById,
  ownPlannedItemExists,
} from "@norish/db/repositories/planned-items";
import { getUserPreferences } from "@norish/db/repositories/users";
import { backgroundModel } from "@norish/shared-server/assistant/background-model";
import {
  combineNeeds,
  packShoppingLines,
  lineName as shoppingLineName,
} from "@norish/shared-server/assistant/shopping/plan";
import { lineReadingsOf } from "@norish/shared-server/ingredients/line-readings";
import { trpcLogger as log } from "@norish/shared-server/logger";
import { convertRecipeMeasurements } from "@norish/shared-server/recipes/measurement-conversion";
import { isGroceryIngredient } from "@norish/shared/lib/grocery-lines";
import { foodsToBuy, linesAsRead } from "@norish/shared/lib/line-foods";
import { pantryIngredientFor } from "@norish/shared/lib/pantry";
import { measurementSystemTarget } from "@norish/shared/lib/user-preferences";

import type { Context } from "../../context";
import type { AuthedProcedureContext } from "../../middleware";
import { createCallerFactory, router } from "../../trpc";
import { calendarRouter } from "../calendar";
import { groceriesRouter } from "../groceries";
import { pantryRouter } from "../pantry";
import { findRecipeForViewer } from "../recipes/helpers";

/** The app's own routers, under the paths the app calls them by. */
const memberRouter = router({
  calendar: calendarRouter,
  pantry: pantryRouter,
  groceries: groceriesRouter,
});
const callerOf = createCallerFactory(memberRouter);

export type MemberActions = Pick<
  AssistantToolbox,
  | "listMealPlan"
  | "planMeal"
  | "movePlannedMeal"
  | "listPantry"
  | "addToPantry"
  | "listShoppingList"
  | "addToShoppingList"
  | "addRecipesToShoppingList"
  | "editShoppingLine"
  | "setShoppingLinesDone"
  | "proposeRemovals"
>;

/** How far one plan read may reach, so the model cannot pull years at once. */
const MAX_PLAN_DAYS = 62;
const MAX_LINES = 150;

/**
 * The member's own caller. Each call is a fresh operation: the chat turn's `operationId` would
 * make every call after the first answer with the first one's stored response (ADR-0002).
 */
function memberCaller(ctx: AuthedProcedureContext) {
  return callerOf({
    user: ctx.user,
    household: ctx.household as Context["household"],
    connectionId: null,
    operationId: null,
    writeHousehold: null,
    clientIp: ctx.clientIp ?? null,
  });
}

function failure(err: unknown): { ok: false; error: string } {
  if (err instanceof TRPCError) {
    return { ok: false, error: err.code === "NOT_FOUND" ? "Not found" : err.message };
  }
  log.warn({ err }, "Assistant action failed");

  return { ok: false, error: "That did not work; nothing was changed" };
}

function entryOf(item: {
  id: string;
  date: string;
  slot: string;
  itemType: string;
  recipeId: string | null;
  recipeName: string | null;
  title: string | null;
}): PlannedEntry {
  const isNote = item.itemType === "note";

  return {
    id: item.id,
    date: item.date,
    slot: item.slot as PlanSlot,
    recipeId: isNote ? null : item.recipeId,
    title: (isNote ? item.title : item.recipeName) ?? item.title ?? "(a recipe out of view)",
    isNote,
  };
}

function formatAmount(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || amount === "") return "";
  const value = Number(amount);

  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : String(amount);
}

function lineText(line: {
  amount?: number | string | null;
  unit?: string | null;
  name?: string | null;
}) {
  return [formatAmount(line.amount), line.unit ?? "", line.name ?? ""].filter(Boolean).join(" ");
}

/** The lines of the recipe's own measurement system, as the recipe page shows them. */
function linesOfSystem<T extends { systemUsed: string }>(lines: T[], system: string | null): T[] {
  for (const candidate of [system, lines[0]?.systemUsed]) {
    if (!candidate) continue;
    const matches = lines.filter((line) => line.systemUsed === candidate);

    if (matches.length) return matches;
  }

  return [];
}

/**
 * A recipe's lines in the member's measurement system: its stored copy in that system, else its
 * own lines converted on the spot without AI (nothing is written; the background conversion
 * stores the real copy).
 */
async function linesInSystem(
  recipe: FullRecipeDTO,
  target: MeasurementSystem,
  householdId: string
): Promise<GroceryIngredient[]> {
  const all = recipe.recipeIngredients as unknown as GroceryIngredient[];
  const stored = all.filter((line) => line.systemUsed === target);

  if (stored.length) return stored;
  const original = recipe.originalSystem ?? recipe.systemUsed;
  const own = linesOfSystem(all, original);

  if (!own.length || original === target) return own;
  const converted = await convertRecipeMeasurements(
    {
      recipeIngredients: recipe.recipeIngredients.filter((line) => line.systemUsed === original),
      steps: [],
    },
    target,
    { householdId }
  ).catch(() => null);

  if (!converted) return own;
  const byOrder = new Map(converted.ingredients.map((line) => [line.order, line]));

  // Same lines, same ids and foods: only the amount and unit change.
  return own.map((line) => {
    const into = byOrder.get(line.order);

    return into
      ? { ...line, amount: into.amount, amountMax: into.amountMax, unit: into.unit }
      : line;
  });
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

export function memberActions(ctx: AuthedProcedureContext): MemberActions {
  const call = () => memberCaller(ctx);
  const householdId = ctx.householdId;

  async function plannedEntry(id: string): Promise<(PlannedEntry & { version: number }) | null> {
    // Another household's entry refuses the check: to the Assistant it is simply not there.
    const own = await ownPlannedItemExists(householdId, id).catch(() => false);

    if (!own) return null;
    const item = await getPlannedItemWithRecipeById(id, householdId);

    return item ? { ...entryOf(item), version: item.version } : null;
  }

  async function ownGroceries(ids: readonly string[]): Promise<GroceryDto[]> {
    return ids.length ? getGroceriesByIds([...new Set(ids)], householdId) : [];
  }

  return {
    async listMealPlan(from, to) {
      if (!(daysBetween(from, to) >= 0)) return [];
      const end =
        daysBetween(from, to) > MAX_PLAN_DAYS
          ? new Date(Date.parse(from) + MAX_PLAN_DAYS * 86_400_000).toISOString().slice(0, 10)
          : to;
      const items = await call().calendar.listItems({ startISO: from, endISO: end });

      return items
        .filter((item) => item.householdId === householdId)
        .map(entryOf)
        .sort((a, b) => a.date.localeCompare(b.date));
    },

    async planMeal({ date, slot, recipeId, note }) {
      if (!recipeId && !note?.trim()) return { ok: false, error: "Give a recipeId or a note" };
      try {
        const { item } = await call().calendar.createItem({
          id: crypto.randomUUID(),
          date,
          slot,
          itemType: recipeId ? "recipe" : "note",
          recipeId,
          title: recipeId ? undefined : note!.trim(),
        });

        return { ok: true, entry: entryOf(item) };
      } catch (err) {
        return failure(err);
      }
    },

    async movePlannedMeal({ id, date, slot }) {
      const entry = await plannedEntry(id);

      if (!entry) return { ok: false, error: "No such entry in the plan" };
      try {
        const result = await call().calendar.editItem({
          itemId: id,
          version: entry.version,
          date,
          slot,
        });

        if (result.stale) return { ok: false, error: "It changed meanwhile; list the plan again" };

        return {
          ok: true,
          entry: { ...entry, date: date ?? entry.date, slot: slot ?? entry.slot },
        };
      } catch (err) {
        return failure(err);
      }
    },

    async listPantry(): Promise<PantryFood[]> {
      return (await listPantryIngredientsByHousehold(householdId)).map((item) => ({
        id: item.id,
        name: item.name,
      }));
    },

    async addToPantry(names) {
      const added: string[] = [];
      const failed: string[] = [];

      for (const name of names) {
        try {
          await call().pantry.add({ id: crypto.randomUUID(), name });
          added.push(name);
        } catch (err) {
          log.debug({ err, name }, "Assistant pantry add refused");
          failed.push(name);
        }
      }

      return { added, failed };
    },

    async listShoppingList(): Promise<ShoppingLine[]> {
      const { groceries, recipeMap } = await call().groceries.list();

      return groceries.slice(0, MAX_LINES).map((grocery) => ({
        id: grocery.id,
        text: lineText(grocery),
        done: grocery.isDone,
        recipe: grocery.recipeIngredientId
          ? (recipeMap[grocery.recipeIngredientId]?.recipeName ?? null)
          : null,
      }));
    },

    async addToShoppingList(items) {
      try {
        await call().groceries.create(
          items.map((item) => ({
            id: crypto.randomUUID(),
            name: item.name,
            amount: item.amount ?? null,
            unit: item.unit ?? null,
            isDone: false,
          }))
        );

        return { ok: true, added: items.map(lineText) };
      } catch (err) {
        return failure(err);
      }
    },

    async addRecipesToShoppingList({ recipes: wanted, includePantryFoods }) {
      const preferences = await getUserPreferences(ctx.user.id);
      const target =
        measurementSystemTarget(preferences.measurementSystem ?? "off")?.system ?? "metric";
      const language = (preferences.locale ?? "de").split("-")[0] || "de";
      const pantry = includePantryFoods ? [] : await listPantryIngredientsByHousehold(householdId);
      const needs: Array<Omit<ShoppingNeed, "foodName">> = [];
      const inPantry = new Set<string>();
      const missing: string[] = [];
      const names: string[] = [];

      for (const { recipeId, servings } of wanted) {
        const recipe = await findRecipeForViewer({ householdId }, recipeId).catch(() => null);

        if (!recipe) {
          missing.push(recipeId);
          continue;
        }
        names.push(recipe.name);
        const lines = (await linesInSystem(recipe, target, householdId)).filter((line) =>
          isGroceryIngredient(line)
        );
        const readings = await lineReadingsOf(householdId, { of: "recipes", ids: [recipe.id] });
        const from = recipe.servings && recipe.servings > 0 ? recipe.servings : 1;
        const to = servings && servings > 0 ? servings : from;

        for (const food of foodsToBuy(linesAsRead(lines, readings))) {
          if (pantry.length && pantryIngredientFor(pantry, food)) {
            inPantry.add(food.ingredientName);
            continue;
          }
          // A range buys its upper amount, so there is enough, as the recipe page does.
          const raw = (food as { amountMax?: number | null }).amountMax ?? food.amount;
          const base = raw === null || raw === undefined ? NaN : Number(raw);

          needs.push({
            foodId: food.ingredientId ?? null,
            lineName: food.ingredientName,
            amount: Number.isFinite(base) && base > 0 ? (base / from) * to : null,
            unit: food.unit ?? null,
            recipe: recipe.name,
          });
        }
      }

      if (!names.length) return { ok: false, error: "None of those recipes is in the library" };
      const localeNames = await findLocaleNames(
        householdId,
        needs.flatMap((need) => need.foodId ?? [])
      );
      const combined = combineNeeds(
        needs.map((need) => {
          const spelled = need.foodId ? localeNames.get(need.foodId) : undefined;

          return { ...need, foodName: spelled?.[language] ?? null };
        })
      );
      const open = (await call().groceries.list()).groceries
        .filter((grocery) => !grocery.isDone)
        .slice(0, MAX_LINES)
        .map((grocery) => ({ id: grocery.id, text: lineText(grocery) }));
      const packed = await packShoppingLines(await backgroundModel(), combined, open, language);
      const added: string[] = [];
      const merged: string[] = [];

      try {
        const fresh = packed.filter((line) => !line.mergeInto);

        if (fresh.length) {
          await call().groceries.create(
            fresh.map((line) => ({
              id: crypto.randomUUID(),
              name: shoppingLineName(line),
              amount: line.amount,
              unit: line.unit,
              isDone: false,
            }))
          );
          added.push(...fresh.map((line) => lineText({ ...line, name: shoppingLineName(line) })));
        }
        const intoOpen = packed.filter((line) => line.mergeInto);
        const current = await ownGroceries(intoOpen.map((line) => line.mergeInto!));

        for (const line of intoOpen) {
          const grocery = current.find((candidate) => candidate.id === line.mergeInto);
          const text = lineText({ ...line, name: shoppingLineName(line) });
          const result = grocery
            ? await call().groceries.update({
                groceryId: grocery.id,
                raw: text,
                version: grocery.version,
              })
            : null;

          if (result && !result.stale) {
            merged.push(text);
          } else {
            // The line went meanwhile: the food goes on as a line of its own.
            await call().groceries.create([
              {
                id: crypto.randomUUID(),
                name: shoppingLineName(line),
                amount: line.amount,
                unit: line.unit,
                isDone: false,
              },
            ]);
            added.push(text);
          }
        }

        return {
          ok: true,
          recipes: names,
          added,
          merged,
          inPantry: [...inPantry],
          ...(missing.length ? { notFound: missing } : {}),
        };
      } catch (err) {
        return failure(err);
      }
    },

    async editShoppingLine(id, text) {
      const [line] = await ownGroceries([id]);

      if (!line) return { ok: false, error: "No such line on the list" };
      try {
        const result = await call().groceries.update({
          groceryId: id,
          raw: text,
          version: line.version,
        });

        return result.stale
          ? { ok: false, error: "It changed meanwhile; list it again" }
          : { ok: true, line: text };
      } catch (err) {
        return failure(err);
      }
    },

    async setShoppingLinesDone(ids, done) {
      const lines = await ownGroceries(ids);

      if (!lines.length) return { ok: false, error: "None of those lines is on the list" };
      try {
        await call().groceries.toggle({
          groceries: lines.map((line) => ({ id: line.id, version: line.version })),
          isDone: done,
        });

        return { ok: true, lines: lines.map(lineText) };
      } catch (err) {
        return failure(err);
      }
    },

    async proposeRemovals(area, ids): Promise<AssistantRemoval[]> {
      const unique = [...new Set(ids)];

      if (area === "plan") {
        const entries = await Promise.all(unique.map((id) => plannedEntry(id)));

        return entries.flatMap((entry) =>
          entry
            ? [
                {
                  area,
                  id: entry.id,
                  version: entry.version,
                  label: `${entry.date} · ${entry.slot} · ${entry.title}`,
                },
              ]
            : []
        );
      }
      if (area === "pantry") {
        const pantry = await listPantryIngredientsByHousehold(householdId);

        return pantry
          .filter((item) => unique.includes(item.id))
          .map((item) => ({ area, id: item.id, version: null, label: item.name }));
      }

      return (await ownGroceries(unique)).map((line) => ({
        area,
        id: line.id,
        version: line.version,
        label: lineText(line),
      }));
    },
  };
}

/**
 * The removals the member confirmed, each as the app's own delete. One that changed since it
 * was proposed is left as it is: the member sees it in the count of those not removed.
 */
export async function applyRemovals(
  ctx: AuthedProcedureContext,
  removals: ReadonlyArray<{ area: AssistantArea; id: string; version: number | null }>
): Promise<{ removed: number; skipped: number }> {
  const call = memberCaller(ctx);
  let removed = 0;
  let skipped = 0;
  const groceryLines = removals.filter((r) => r.area === "shopping" && r.version !== null);

  for (const removal of removals) {
    try {
      if (removal.area === "plan" && removal.version !== null) {
        const result = await call.calendar.deleteItem({
          itemId: removal.id,
          version: removal.version,
        });

        if (result.stale) skipped++;
        else removed++;
      } else if (removal.area === "pantry") {
        await call.pantry.remove({ id: removal.id });
        removed++;
      } else if (removal.area !== "shopping") {
        skipped++;
      }
    } catch (err) {
      log.debug({ err, removal }, "Assistant removal refused");
      skipped++;
    }
  }

  if (groceryLines.length) {
    const present = new Set(
      (
        await getGroceriesByIds(
          groceryLines.map((r) => r.id),
          ctx.householdId
        )
      ).map((g) => `${g.id}:${g.version}`)
    );
    const current = groceryLines.filter((r) => present.has(`${r.id}:${r.version}`));

    skipped += groceryLines.length - current.length;
    if (current.length) {
      try {
        await call.groceries.delete({
          groceries: current.map((r) => ({ id: r.id, version: r.version! })),
        });
        removed += current.length;
      } catch (err) {
        log.debug({ err }, "Assistant grocery removal refused");
        skipped += current.length;
      }
    }
  }

  return { removed, skipped };
}
