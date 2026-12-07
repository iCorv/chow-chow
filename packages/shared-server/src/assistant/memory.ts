/**
 * The household's Assistant memory: short, lasting food preferences that every member
 * sees and may delete. Every read and write is scoped to one household.
 */
import { and, asc, count, eq } from "drizzle-orm";

import { db } from "@norish/db";

import { assistantMemories } from "./schema";

export const MEMORY_MAX_ENTRIES = 50;
export const MEMORY_MAX_LENGTH = 300;

export interface AssistantMemory {
  id: string;
  text: string;
  createdAt: Date;
}

export async function listAssistantMemories(householdId: string): Promise<AssistantMemory[]> {
  return db
    .select({
      id: assistantMemories.id,
      text: assistantMemories.text,
      createdAt: assistantMemories.createdAt,
    })
    .from(assistantMemories)
    .where(eq(assistantMemories.householdId, householdId))
    .orderBy(asc(assistantMemories.createdAt));
}

/** Keep one preference; refused (null) when empty or the household's memory is full. */
export async function addAssistantMemory(
  householdId: string,
  userId: string,
  text: string
): Promise<AssistantMemory | null> {
  const trimmed = text.trim().replace(/\s+/g, " ").slice(0, MEMORY_MAX_LENGTH);

  if (!trimmed) return null;

  const [row] = await db
    .select({ n: count() })
    .from(assistantMemories)
    .where(eq(assistantMemories.householdId, householdId));

  if ((row?.n ?? 0) >= MEMORY_MAX_ENTRIES) return null;

  const [created] = await db
    .insert(assistantMemories)
    .values({ householdId, createdBy: userId, text: trimmed })
    .returning({
      id: assistantMemories.id,
      text: assistantMemories.text,
      createdAt: assistantMemories.createdAt,
    });

  return created ?? null;
}

/** Forget one preference of this household; false when it is not the household's. */
export async function deleteAssistantMemory(householdId: string, id: string): Promise<boolean> {
  const deleted = await db
    .delete(assistantMemories)
    .where(and(eq(assistantMemories.id, id), eq(assistantMemories.householdId, householdId)))
    .returning({ id: assistantMemories.id });

  return deleted.length > 0;
}
