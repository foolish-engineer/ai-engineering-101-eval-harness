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
} from "./types.js";

const RUBRIC_PATH = path.resolve("prompts", "judge_rubric.txt");
const SCHEMA_PATH = path.resolve("dataset", "schema.sql");

export interface JudgeExecutionContext {
  sqlExecutable: boolean;
  executionMatch: boolean;
  error: string | null;
}

export interface JudgeEvalResult {
  reasoning: string;
  score: number | null;
  parseError: boolean;
}

export interface PairwiseResult {
  winner: "A" | "B" | "tie" | "tie (inconsistent)" | "judge_error";
  consistent: boolean;
  forwardReasoning: string;
  reverseReasoning: string;
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return match?.[1] ? match[1].trim() : trimmed;
}

function escapeControlCharsInStrings(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (const ch of text) {
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      if (inString) escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Parses judge JSON while tolerating raw newlines/tabs emitted inside string values by small local models.
 */
function parseJudgeJson(raw: string): unknown {
  const cleaned = stripFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    return JSON.parse(escapeControlCharsInStrings(cleaned));
  }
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

function formatExecutionStatus(ctx?: JudgeExecutionContext): string {
  if (!ctx) return "(not provided)";
  if (ctx.executionMatch) {
    return "PASS (SQL executed cleanly in SQLite and matched expected output)";
  }
  if (!ctx.sqlExecutable) {
    return `FAIL (SQL failed to execute in SQLite: ${ctx.error ?? "syntax/schema error"})`;
  }
  return `FAIL (SQL executed in SQLite, but result did NOT match expected output: ${ctx.error ?? "result mismatch"})`;
}

/**
 * Pointwise 1-5 rubric scoring using the AI Judge.
 * Returns `score: null` and `parseError: true` if the judge itself fails to return valid JSON/schema.
 */
export async function scoreWithJudge(
  judgeModel: string,
  testCase: DatasetCase,
  modelOutput: string,
  useCache = true,
  executionContext?: JudgeExecutionContext
): Promise<JudgeEvalResult> {
  const template = fs.readFileSync(RUBRIC_PATH, "utf8");
  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf8").trim();
  const prompt = template
    .replaceAll("{{SCHEMA}}", () => schemaSql)
    .replaceAll("{{QUESTION}}", () => testCase.input)
    .replaceAll("{{EXPECTED_SQL}}", () => testCase.expected_sql || "(none - unsupported)")
    .replaceAll("{{REFERENCE_NOTES}}", () => testCase.reference_notes)
    .replaceAll("{{EXECUTION_STATUS}}", () => formatExecutionStatus(executionContext))
    .replaceAll("{{MODEL_OUTPUT}}", () => modelOutput);

  const raw = await callWithOptionalCache(
    judgeModel,
    "judge_rubric_v2",
    prompt,
    useCache
  );

  try {
    const parsed = parseJudgeJson(raw);
    const result = JudgeScoreSchema.safeParse(parsed);
    if (result.success) {
      return {
        reasoning: result.data.reasoning,
        score: result.data.score,
        parseError: false,
      };
    }
    return {
      reasoning: `Judge schema validation failed: ${result.error.issues[0]?.message ?? "unknown"}`,
      score: null,
      parseError: true,
    };
  } catch (err) {
    return {
      reasoning: `Judge returned invalid JSON: ${(err as Error).message}`,
      score: null,
      parseError: true,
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

function parsePairwise(
  raw: string
): { reasoning: string; winner: "A" | "B" | "tie"; parseError: boolean } {
  try {
    const parsed = parseJudgeJson(raw);
    const result = PairwiseJudgeSchema.safeParse(parsed);
    if (result.success) {
      return { ...result.data, parseError: false };
    }
  } catch {
    // fall through to judge error
  }
  return {
    reasoning: "Failed to parse pairwise judge output",
    winner: "tie",
    parseError: true,
  };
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

  if (forward.parseError || reverse.parseError) {
    return {
      winner: "judge_error",
      consistent: false,
      forwardReasoning: forward.reasoning,
      reverseReasoning: reverse.reasoning,
    };
  }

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
