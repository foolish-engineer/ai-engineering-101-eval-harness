import "dotenv/config";
import OpenAI from "openai";
import type { ModelResponse } from "./types.js";

const OLLAMA_BASE_URL =
  process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1";

const ollamaClient = new OpenAI({
  baseURL: OLLAMA_BASE_URL,
  apiKey: "ollama", // Required by the SDK, ignored by local Ollama
});

/**
 * Strips an optional "ollama/" prefix (e.g. "ollama/llama3.2:3b" -> "llama3.2:3b").
 */
function normalizeModelName(modelSpec: string): string {
  return modelSpec.startsWith("ollama/")
    ? modelSpec.slice("ollama/".length)
    : modelSpec;
}

/**
 * Calls a local Ollama model via its OpenAI-compatible endpoint.
 * Requires no API keys ($0 local execution).
 */
export async function callModel(
  modelSpec: string,
  prompt: string,
  temperature = 0
): Promise<ModelResponse> {
  const modelName = normalizeModelName(modelSpec);

  const start = performance.now();

  // this makes an LLM call with message and parameters
  const completion = await ollamaClient.chat.completions.create({
    model: modelName,
    temperature,
    messages: [{ role: "user", content: prompt }],
  });
  const latencyMs = Math.round(performance.now() - start);

  const outputText = completion.choices[0]?.message?.content ?? "";
  const promptTokens = completion.usage?.prompt_tokens ?? 0;
  const completionTokens = completion.usage?.completion_tokens ?? 0;

  return {
    outputText,
    latencyMs,
    promptTokens,
    completionTokens,
    estimatedCostUsd: 0,
  };
}
