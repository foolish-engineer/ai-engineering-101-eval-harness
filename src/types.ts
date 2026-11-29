import { z } from "zod";

// zod validates objects at runtime which ts doesn't do, ts works at compile time only
// infer types for ts without writing extra code.
// zod is used by top libraries for validations
export const QueryTypeSchema = z.enum([
  "select",
  "aggregation",
  "join",
  "subquery",
  "unsupported",
]);

export type QueryType = z.infer<typeof QueryTypeSchema>;

/**
 * Strict output schema expected from every evaluated model.
 */
export const SqlOutputSchema = z.object({
  sql: z.string(),
  tables_used: z.array(z.string()),
  query_type: QueryTypeSchema,
  explanation: z.string().min(1),
});

export type SqlOutput = z.infer<typeof SqlOutputSchema>;

/**
 * Schema for each line in dataset/*.jsonl.
 */
export const DatasetCaseSchema = z.object({
  id: z.string().min(1),
  input: z.string().min(1),
  expected_sql: z.string(),
  expected_json: z.object({
    tables_used: z.array(z.string()),
    query_type: QueryTypeSchema,
  }),
  reference_notes: z.string().min(1),
});

export type DatasetCase = z.infer<typeof DatasetCaseSchema>;

/**
 * Unified response returned by the model provider.
 */
export interface ModelResponse {
  outputText: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}

/**
 * Pointwise AI-as-a-Judge response schema.
 * `reasoning` is required BEFORE `score` so the judge reasons step-by-step first.
 */
export const JudgeScoreSchema = z.object({
  reasoning: z.string().min(1),
  score: z.number().int().min(1).max(5),
});

export type JudgeScore = z.infer<typeof JudgeScoreSchema>;

/**
 * Pairwise AI-as-a-Judge response schema (used for position-bias mitigation).
 */
export const PairwiseJudgeSchema = z.object({
  reasoning: z.string().min(1),
  winner: z.enum(["A", "B", "tie"]),
});

export type PairwiseJudge = z.infer<typeof PairwiseJudgeSchema>;
