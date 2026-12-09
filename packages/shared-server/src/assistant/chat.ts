/**
 * One Assistant turn: the member's message (and photos) with the conversation so far,
 * answered by the configured language model calling the household's tools.
 *
 * Nothing here reads the database directly: every tool goes through the toolbox the
 * caller built for the signed-in member.
 */
import type { ModelMessage } from "ai";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";

import type { AIImage } from "../ai/runtime/runtime";
import type { AssistantMemory } from "./memory";
import type { ProfileCheck } from "./profiles/profile";
import type {
  AssistantArea,
  AssistantChange,
  AssistantChangeAction,
  AssistantHistoryMessage,
  AssistantPick,
  AssistantRemoval,
  AssistantToolbox,
  AssistantTurnResult,
  PlannedEntry,
} from "./types";
import { AIDisabledError } from "../ai/runtime/errors";
import { createModelsFromConfig } from "../ai/runtime/providers";
import { getAIConfig } from "../config/server-config-loader";
import { aiLogger } from "../logger";
import { PROFILE_CHECK_KEYS, PROFILE_COURSES } from "./profiles/profile";
import { assistantInstructions } from "./prompt";
import { PLAN_SLOTS } from "./types";

/** How many model steps (tool rounds) one turn may take: planning a week searches several times. */
const MAX_STEPS = 16;
const MAX_PICKS = 6;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => !Number.isNaN(Date.parse(value)), "Not a date")
  .describe("YYYY-MM-DD");
const slot = z.enum(PLAN_SLOTS);
const id = z.string().max(64);

function planText(entry: PlannedEntry): string {
  return `${entry.date} · ${entry.slot} · ${entry.title}`;
}

const searchInput = z.object({
  text: z
    .string()
    .max(200)
    .optional()
    .describe(
      "What the member is after, in plain words: a dish, a food, or a mood such as 'cosy winter dinner'. Matched by words and by meaning"
    ),
  ingredients: z
    .array(z.string().max(80))
    .max(12)
    .optional()
    .describe("Foods the recipe should use"),
  ingredientMode: z.enum(["all", "any"]).optional(),
  tags: z
    .array(z.string().max(60))
    .max(8)
    .optional()
    .describe("Tags in any language or spelling; each also finds its synonyms and translations"),
  categories: z.array(z.string().max(60)).max(8).optional(),
  maxMinutes: z.number().int().positive().max(1440).optional(),
  maxCalories: z.number().int().positive().max(5000).optional().describe("Per serving"),
  pantryOnly: z.boolean().optional().describe("Only recipes the household's pantry covers"),
  profile: z
    .object({
      course: z.array(z.enum(PROFILE_COURSES)).max(6).optional(),
      heaviness: z
        .array(z.enum(["light", "medium", "hearty"]))
        .max(3)
        .optional(),
      effort: z
        .array(z.enum(["minimal", "easy", "moderate", "involved"]))
        .max(4)
        .optional(),
      served: z.enum(["warm", "cold"]).optional(),
      occasion: z.string().max(40).optional().describe("One, e.g. guests, weeknight, meal prep"),
      suits: z.string().max(40).optional().describe("One diet or eater, e.g. vegetarian, kids"),
      makeAhead: z.boolean().optional(),
      workable: z
        .array(z.enum(PROFILE_CHECK_KEYS as [ProfileCheck, ...ProfileCheck[]]))
        .max(PROFILE_CHECK_KEYS.length)
        .optional()
        .describe(
          "Must work this way, as written or with a swap: lowGluten, garlicOil (garlic-infused oil instead of garlic), withoutOnion"
        ),
    })
    .optional()
    .describe("Filters on the recipes' profiles, for what recipe text rarely says"),
  limit: z.number().int().min(1).max(40).optional(),
});

export interface AssistantTurnInput {
  history: readonly AssistantHistoryMessage[];
  message: string;
  images: readonly AIImage[];
  memories: readonly AssistantMemory[];
  toolbox: AssistantToolbox;
  now?: Date;
}

export async function runAssistantTurn(input: AssistantTurnInput): Promise<AssistantTurnResult> {
  const config = await getAIConfig(true);

  if (!config?.enabled) throw new AIDisabledError();

  const { model, visionModel, providerName } = createModelsFromConfig(config);
  const { toolbox } = input;
  // Ids a tool returned this turn: the only ones showRecipes accepts.
  const seen = new Set<string>();
  const picks: AssistantPick[] = [];
  let memoryChanged = false;
  const changes: AssistantChange[] = [];
  const removals = new Map<string, AssistantRemoval>();
  const changed = (
    area: AssistantArea,
    action: AssistantChangeAction,
    texts: readonly string[]
  ) => {
    for (const text of texts) changes.push({ area, action, text });
  };

  const tools = {
    searchRecipes: tool({
      description:
        "Search the household's recipe library by words and by meaning. Returns up to `limit` compact cards (default 30), best first: time, calories per serving, tags, and a profile line (course, heaviness, effort, served warm or cold, season, occasions, who it suits, make-ahead, what it uses up).",
      inputSchema: searchInput,
      execute: async (args) => {
        const result = await toolbox.searchRecipes(args);

        for (const r of result.recipes) seen.add(r.id);

        return result;
      },
    }),
    getRecipe: tool({
      description:
        "Read one recipe of the library in detail: servings, ingredient lines, calories.",
      inputSchema: z.object({ id: z.string().max(64) }),
      execute: async ({ id }) => {
        const recipe = await toolbox.getRecipe(id);

        if (recipe) seen.add(recipe.id);

        return recipe ?? { error: "No such recipe" };
      },
    }),
    listPantry: tool({
      description: "The foods the household keeps at home (its Pantry), with their ids.",
      inputSchema: z.object({}),
      execute: async () => ({ foods: await toolbox.listPantry() }),
    }),
    addToPantry: tool({
      description:
        "Put foods in the household's Pantry (Vorratskammer), one plain food name each, e.g. 'rice', 'olive oil'. Foods already there are kept once.",
      inputSchema: z.object({ names: z.array(z.string().min(1).max(80)).min(1).max(30) }),
      execute: async ({ names }) => {
        const result = await toolbox.addToPantry(names);

        changed("pantry", "added", result.added);

        return result;
      },
    }),
    listMealPlan: tool({
      description:
        "The household's meal plan between two dates (inclusive, at most about two months): each entry's id, date, slot (Breakfast, Lunch, Dinner, Snack) and recipe or note.",
      inputSchema: z.object({ from: isoDate, to: isoDate }),
      execute: async ({ from, to }) => {
        const entries = await toolbox.listMealPlan(from, to);

        for (const entry of entries) if (entry.recipeId) seen.add(entry.recipeId);

        return { entries };
      },
    }),
    planMeals: tool({
      description:
        "Add entries to the household's meal plan: each a recipe of the library (its id) or a short note such as 'Leftovers' or 'Eating out'. Several entries may share a day and slot.",
      inputSchema: z.object({
        meals: z
          .array(
            z.object({
              date: isoDate,
              slot,
              recipeId: id.optional(),
              note: z.string().max(120).optional().describe("Instead of a recipe"),
            })
          )
          .min(1)
          .max(21),
      }),
      execute: async ({ meals }) => {
        const results: Array<
          | { ok: true; entry: PlannedEntry }
          | { ok: false; error: string; meal: (typeof meals)[number] }
        > = [];

        for (const meal of meals) {
          const result = await toolbox.planMeal(meal);

          if (result.ok) changed("plan", "planned", [planText(result.entry)]);
          results.push(result.ok ? { ok: true, entry: result.entry } : { ...result, meal });
        }

        return { results };
      },
    }),
    movePlannedMeal: tool({
      description:
        "Move one meal-plan entry to another date and/or slot, by its id from listMealPlan.",
      inputSchema: z.object({ id, date: isoDate.optional(), slot: slot.optional() }),
      execute: async (change) => {
        const result = await toolbox.movePlannedMeal(change);

        if (result.ok) changed("plan", "moved", [planText(result.entry)]);

        return result;
      },
    }),
    listShoppingList: tool({
      description:
        "The household's shopping list: each line's id, text (amount, unit, food), whether it is checked off, and the recipe it came from.",
      inputSchema: z.object({}),
      execute: async () => ({ lines: await toolbox.listShoppingList() }),
    }),
    addToShoppingList: tool({
      description:
        "Add items to the shopping list. A food already on it is merged into its line. For recipes' ingredients use addRecipesToShoppingList instead.",
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              name: z.string().min(1).max(80).describe("The food, e.g. 'milk'"),
              amount: z.number().positive().max(100000).nullable().optional(),
              unit: z.string().max(30).nullable().optional().describe("e.g. g, kg, ml, l, pieces"),
            })
          )
          .min(1)
          .max(50),
      }),
      execute: async ({ items }) => {
        const result = await toolbox.addToShoppingList(items);

        if (result.ok) changed("shopping", "added", result.added);

        return result;
      },
    }),
    addRecipesToShoppingList: tool({
      description:
        "Put the ingredients of one or more library recipes on the shopping list in one call: every recipe of the plan together, so a food several recipes use becomes one line. Amounts are scaled to each recipe's `servings` (default: its own), converted to the member's units and rounded up to shop sizes; a food already on the list is folded into its line. Foods the Pantry holds are left off unless includePantryFoods; the answer names them.",
      inputSchema: z.object({
        recipes: z
          .array(z.object({ recipeId: id, servings: z.number().int().min(1).max(100).optional() }))
          .min(1)
          .max(21),
        includePantryFoods: z.boolean().optional(),
      }),
      execute: async (input) => {
        const result = await toolbox.addRecipesToShoppingList(input);

        if (result.ok) {
          changed("shopping", "added", result.added);
          if (result.merged.length) changed("shopping", "edited", result.merged);
        }

        return result;
      },
    }),
    editShoppingLine: tool({
      description:
        "Rewrite one shopping-list line by its id, as the member would type it, e.g. '500 g spaghetti'.",
      inputSchema: z.object({ id, text: z.string().min(1).max(120) }),
      execute: async ({ id: lineId, text }) => {
        const result = await toolbox.editShoppingLine(lineId, text);

        if (result.ok) changed("shopping", "edited", [result.line]);

        return result;
      },
    }),
    checkOffShoppingLines: tool({
      description: "Check shopping-list lines off as bought (done true), or back on (done false).",
      inputSchema: z.object({ ids: z.array(id).min(1).max(100), done: z.boolean() }),
      execute: async ({ ids, done }) => {
        const result = await toolbox.setShoppingLinesDone(ids, done);

        if (result.ok) changed("shopping", done ? "checked" : "unchecked", result.lines);

        return result;
      },
    }),
    proposeRemoval: tool({
      description:
        "Propose removing meal-plan entries, Pantry foods or shopping-list lines, by their ids from the list tools. Nothing is removed now: the member sees them under your answer and confirms with one tap. Say so in your answer.",
      inputSchema: z.object({
        area: z.enum(["plan", "pantry", "shopping"]),
        ids: z.array(id).min(1).max(50),
      }),
      execute: async ({ area, ids }) => {
        const proposed = await toolbox.proposeRemovals(area, ids);

        for (const removal of proposed) removals.set(`${removal.area}:${removal.id}`, removal);

        return {
          proposed: proposed.map((removal) => removal.label),
          unknownIds: ids.length - proposed.length,
        };
      },
    }),
    listVocabulary: tool({
      description: "The tag and category names used in the household's library.",
      inputSchema: z.object({}),
      execute: async () => toolbox.listVocabulary(),
    }),
    showRecipes: tool({
      description:
        "Present your recommended recipes to the member as cards, best first. Call once per answer.",
      inputSchema: z.object({
        picks: z
          .array(z.object({ id: z.string().max(64), reason: z.string().max(200) }))
          .max(MAX_PICKS),
      }),
      execute: async ({ picks: chosen }) => {
        const accepted = chosen.filter((p) => seen.has(p.id));

        picks.splice(
          0,
          picks.length,
          ...accepted.map((p) => ({ recipeId: p.id, reason: p.reason }))
        );

        return {
          shown: accepted.length,
          rejected: chosen.length - accepted.length,
          note:
            accepted.length < chosen.length
              ? "Only ids returned by a search can be shown."
              : undefined,
        };
      },
    }),
    remember: tool({
      description: "Keep one lasting food preference of the household, as one short sentence.",
      inputSchema: z.object({ text: z.string().min(3).max(300) }),
      execute: async ({ text }) => {
        const kept = await toolbox.remember(text);

        if (kept) memoryChanged = true;

        return kept ? { kept: kept.id } : { error: "Memory is full or the text is empty" };
      },
    }),
    forget: tool({
      description: "Forget one item of the household memory, by its id.",
      inputSchema: z.object({ id: z.string().max(64) }),
      execute: async ({ id }) => {
        const forgotten = await toolbox.forget(id);

        if (forgotten) memoryChanged = true;

        return { forgotten };
      },
    }),
  };

  const messages: ModelMessage[] = [
    ...input.history.map((m): ModelMessage =>
      m.role === "user" ? { role: "user", content: m.text } : { role: "assistant", content: m.text }
    ),
    {
      role: "user",
      content: [
        { type: "text", text: input.message || "(photos only)" },
        ...input.images.map((image) => ({
          type: "file" as const,
          data: image.data,
          mediaType: image.mimeType,
        })),
      ],
    },
  ];
  const useVision = input.images.length > 0;
  const started = Date.now();

  const result = await generateText({
    model: useVision ? visionModel : model,
    instructions: assistantInstructions({
      memories: input.memories,
      today: input.now ?? new Date(),
    }),
    messages,
    tools,
    stopWhen: stepCountIs(MAX_STEPS),
    temperature: config.temperature,
    maxOutputTokens: config.maxTokens,
    abortSignal: AbortSignal.timeout(config.timeoutMs),
  });

  aiLogger.info(
    {
      feature: "assistant",
      provider: providerName,
      steps: result.steps.length,
      toolCalls: result.steps.reduce((n, step) => n + step.toolCalls.length, 0),
      picks: picks.length,
      changes: changes.length,
      removals: removals.size,
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      ms: Date.now() - started,
    },
    "Assistant turn completed"
  );

  return {
    reply: result.text.trim(),
    picks,
    memoryChanged,
    changes,
    removals: [...removals.values()],
  };
}
