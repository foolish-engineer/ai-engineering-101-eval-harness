import fs from "node:fs";
import path from "node:path";
import {
  buildCacheKey,
  getCachedResponse,
  setCachedResponse,
} from "./cache.js";
import { callModel } from "./providers.js";
import {
  JudgeScoreSchema,
  PairwiseJudgeSchema,
  type DatasetCase,
  type JudgeScore,
} from "./types.js";

const RUBRIC_PATH = path.resolve("prompts", "judge_rubric.txt");

export interface PairwiseResult {
  winner: "A" | "B" | "tie" | "tie (inconsistent)";
  consistent: boolean;
  forwardReasoning: string;
  reverseReasoning: string;
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match?.[1] ? match[1].trim() : trimmed;
}

async function callWithOptionalCache(
  modelSpec: string,
  promptVersion: string,
  prompt: string,
  useCache: boolean
): Promise<string> {
  const cacheKey = buildCacheKey(modelSpec, promptVersion, 0, prompt);
  if (useCache) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached.outputText;
  }

  const response = await callModel(modelSpec, prompt, 0);
  setCachedResponse(cacheKey, modelSpec, promptVersion, response);
  return response.outputText;
}

/**
 * Pointwise 1-5 rubric scoring using the AI Judge.
 */
export async function scoreWithJudge(
  judgeModel: string,
  testCase: DatasetCase,
  modelOutput: string,
  useCache = true
): Promise<JudgeScore> {
  const template = fs.readFileSync(RUBRIC_PATH, "utf8");
  const prompt = template
    .replace("{{QUESTION}}", testCase.input)
    .replace("{{EXPECTED_SQL}}", testCase.expected_sql || "(none - unsupported)")
    .replace("{{REFERENCE_NOTES}}", testCase.reference_notes)
    .replace("{{MODEL_OUTPUT}}", modelOutput);

  const raw = await callWithOptionalCache(
    judgeModel,
    "judge_rubric_v1",
    prompt,
    useCache
  );

  try {
    const parsed = JSON.parse(stripFences(raw));
    const result = JudgeScoreSchema.safeParse(parsed);
    if (result.success) return result.data;
    return {
      reasoning: `Judge schema validation failed: ${result.error.issues[0]?.message ?? "unknown"}`,
      score: 1,
    };
  } catch (err) {
    return {
      reasoning: `Judge returned invalid JSON: ${(err as Error).message}`,
      score: 1,
    };
  }
}

function buildPairwisePrompt(
  testCase: DatasetCase,
  candidateA: string,
  candidateB: string
): string {
  return `You are an impartial AI-as-a-Judge comparing two SQLite NL-to-SQL outputs (A and B).

User Question: ${testCase.input}
Expected SQL: ${testCase.expected_sql || "(none - unsupported)"}
Reference Notes: ${testCase.reference_notes}

### Candidate A
${candidateA}

### Candidate B
${candidateB}

Compare Candidate A and Candidate B on SQL correctness, SQLite compatibility, edge-case handling, and explanation clarity.
Reason step-by-step FIRST, then choose "A", "B", or "tie".
Output ONLY valid JSON with no markdown fences:
{"reasoning": "<step-by-step comparison>", "winner": "A" | "B" | "tie"}`;
}

function parsePairwise(raw: string): { reasoning: string; winner: "A" | "B" | "tie" } {
  try {
    const parsed = JSON.parse(stripFences(raw));
    const result = PairwiseJudgeSchema.safeParse(parsed);
    if (result.success) return result.data;
  } catch {
    // fall through to tie
  }
  return { reasoning: "Failed to parse pairwise judge output", winner: "tie" };
}

/**
 * Pairwise comparison with position-bias mitigation:
 * runs both (A, B) and swapped (B, A) and checks consistency.
 */
export async function comparePairwise(
  judgeModel: string,
  testCase: DatasetCase,
  outputA: string,
  outputB: string,
  useCache = true
): Promise<PairwiseResult> {
  const forwardRaw = await callWithOptionalCache(
    judgeModel,
    "judge_pairwise_v1",
    buildPairwisePrompt(testCase, outputA, outputB),
    useCache
  );
  const reverseRaw = await callWithOptionalCache(
    judgeModel,
    "judge_pairwise_v1",
    buildPairwisePrompt(testCase, outputB, outputA),
    useCache
  );

  const forward = parsePairwise(forwardRaw);
  const reverse = parsePairwise(reverseRaw);

  // In reverse order, "A" corresponds to original B, and "B" corresponds to original A.
  const reverseMapped =
    reverse.winner === "A" ? "B" : reverse.winner === "B" ? "A" : "tie";

  if (forward.winner === reverseMapped) {
    return {
      winner: forward.winner,
      consistent: true,
      forwardReasoning: forward.reasoning,
      reverseReasoning: reverse.reasoning,
    };
  }

  return {
    winner: "tie (inconsistent)",
    consistent: false,
    forwardReasoning: forward.reasoning,
    reverseReasoning: reverse.reasoning,
  };
}
