// @vitest-environment node
/**
 * The Assistant's memory against a real database: its migrations run on their own
 * journal after Norish's, and every read and write stays within one household.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestUser, testHouseholdOf } from "@norish/db/__tests__/helpers/db-test-helpers";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";

import {
  addAssistantMemory,
  deleteAssistantMemory,
  listAssistantMemories,
  MEMORY_MAX_ENTRIES,
} from "../../src/assistant/memory";
import { runAssistantMigrations } from "../../src/assistant/migrate";

describe("the Assistant's memory", () => {
  const testBase = new RepositoryTestBase("test_assistant_memory");
  let userId: string;
  let household: string;
  let otherHousehold: string;

  beforeAll(async () => {
    await testBase.setup();
    await runAssistantMigrations();
    // A second start finds nothing to apply.
    await runAssistantMigrations();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();
    const other = await createTestUser();

    userId = user.id;
    household = testHouseholdOf(user.id);
    otherHousehold = testHouseholdOf(other.id);
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("keeps a preference for the household only, tidied", async () => {
    const kept = await addAssistantMemory(household, userId, "  Wir essen   keinen Koriander. ");

    expect(kept?.text).toBe("Wir essen keinen Koriander.");
    expect((await listAssistantMemories(household)).map((m) => m.text)).toEqual([
      "Wir essen keinen Koriander.",
    ]);
    expect(await listAssistantMemories(otherHousehold)).toEqual([]);
  });

  it("forgets only within the household", async () => {
    const kept = await addAssistantMemory(household, userId, "Zwei Erwachsene");

    expect(await deleteAssistantMemory(otherHousehold, kept!.id)).toBe(false);
    expect(await listAssistantMemories(household)).toHaveLength(1);
    expect(await deleteAssistantMemory(household, kept!.id)).toBe(true);
    expect(await listAssistantMemories(household)).toEqual([]);
  });

  it("refuses an empty preference and one past the cap", async () => {
    expect(await addAssistantMemory(household, userId, "   ")).toBeNull();

    for (let i = 0; i < MEMORY_MAX_ENTRIES; i++) {
      await addAssistantMemory(household, userId, `Vorliebe ${i}`);
    }

    expect(await addAssistantMemory(household, userId, "eine zu viel")).toBeNull();
    expect(await listAssistantMemories(household)).toHaveLength(MEMORY_MAX_ENTRIES);
  });
});
