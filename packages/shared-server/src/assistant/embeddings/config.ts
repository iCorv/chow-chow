/**
 * Which embedding model the Assistant uses, and with whose key. Embeddings are OpenAI's,
 * whatever model answers the chat: the key is `ASSISTANT_EMBEDDING_API_KEY`, else the
 * configured AI provider's own key when that provider is OpenAI. Without a key the
 * Assistant searches by words alone.
 */
import type { EmbeddingModel } from "ai";
import { createOpenAI } from "@ai-sdk/openai";

import { getAIConfig } from "../../config/server-config-loader";

/** The stored vectors' width: text-embedding-3 models shortened to 1,536 dimensions. */
export const EMBEDDING_DIMENSIONS = 1536;
const DEFAULT_MODEL = "text-embedding-3-large";

export interface EmbeddingSetup {
  model: EmbeddingModel;
  /** Stored with each vector: a vector of another model is redone, never compared. */
  modelId: string;
}

export async function embeddingSetup(): Promise<EmbeddingSetup | null> {
  if (process.env.ASSISTANT_EMBEDDINGS === "off") return null;

  const modelId = process.env.ASSISTANT_EMBEDDING_MODEL?.trim() || DEFAULT_MODEL;
  let apiKey = process.env.ASSISTANT_EMBEDDING_API_KEY?.trim();

  if (!apiKey) {
    const ai = await getAIConfig(true);

    if (ai?.enabled && ai.provider === "openai" && ai.apiKey) apiKey = ai.apiKey;
  }

  if (!apiKey) return null;

  return { model: createOpenAI({ apiKey }).embedding(modelId), modelId };
}
