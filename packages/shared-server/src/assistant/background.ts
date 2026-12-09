/**
 * The Assistant's background work, once a minute: tag concepts, descriptions for recipes
 * that came without one, then recipe profiles (which read the descriptions), then
 * embeddings (which read the profiles), then recipes still waiting for their household's
 * measurement system (last: each takes an AI request of its own). Each step is a no-op when its feature is off,
 * and a failing step leaves the others to run; the next minute retries.
 */
import { aiLogger } from "../logger";
import { sweepRecipeDescriptions } from "./descriptions/sweeper";
import { sweepRecipeEmbeddings } from "./embeddings/sweeper";
import { sweepRecipeConversions } from "./measurements/sweeper";
import { sweepRecipeProfiles } from "./profiles/sweeper";
import { sweepTagConcepts } from "./tags/concepts";

const EVERY_MS = 60_000;
const FIRST_AFTER_MS = 30_000;

async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const done = await run();

    if (done && (typeof done !== "object" || Object.values(done).some(Boolean))) {
      aiLogger.info({ step: name, done }, "Assistant background step done");
    }
  } catch (err) {
    aiLogger.warn({ err, step: name }, "Assistant background step failed; the next run retries");
  }
}

let timer: NodeJS.Timeout | null = null;

export function startAssistantBackground(): void {
  if (timer) return;
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await step("tag concepts", sweepTagConcepts);
      await step("recipe descriptions", () => sweepRecipeDescriptions());
      await step("recipe profiles", () => sweepRecipeProfiles());
      await step("embeddings", () => sweepRecipeEmbeddings());
      await step("measurement conversions", () => sweepRecipeConversions());
    } finally {
      running = false;
    }
  };

  setTimeout(() => void tick(), FIRST_AFTER_MS).unref();
  timer = setInterval(() => void tick(), EVERY_MS);
  timer.unref();
}
