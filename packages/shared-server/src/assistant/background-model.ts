/**
 * The model the Assistant's background work (profiles, tag concepts) writes with: the
 * configured AI model, or `ASSISTANT_PROFILE_MODEL` on the same provider for a cheaper one.
 * None while AI is off.
 */
import type { LanguageModel } from "ai";

import type { AIConfig } from "@norish/config/zod/server-config";

import { createModelsFromConfig } from "../ai/runtime/providers";
import { getAIConfig } from "../config/server-config-loader";

export interface BackgroundModel {
  model: LanguageModel;
  modelId: string;
  config: AIConfig;
}

export async function backgroundModel(): Promise<BackgroundModel | null> {
  const config = await getAIConfig(true);

  if (!config?.enabled) return null;
  const modelId = process.env.ASSISTANT_PROFILE_MODEL?.trim() || config.model;
  const { model } = createModelsFromConfig(
    { ...config, model: modelId },
    { structuredOutputs: true }
  );

  return { model, modelId, config };
}
