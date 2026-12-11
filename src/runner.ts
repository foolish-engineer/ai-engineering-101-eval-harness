import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import pLimit from "p-limit";
import {
  buildCacheKey,
  getCachedResponse,
  setCachedResponse,
} from "./cache.js";
import {
  evaluateDeterministic,
  type DeterministicResult,
} from "./deterministic.js";
import {
  comparePairwise,
  scoreWithJudge,
  type JudgeEvalResult,
} from "./judge.js";
import { callModel } from "./providers.js";
import {
  DatasetCaseSchema,
  type DatasetCase,
  type ModelResponse,
} from "./types.js";

interface CaseEvalRecord {
  caseId: string;
  input: string;
  modelResponse: ModelResponse;
  deterministic: DeterministicResult;
  judge: JudgeEvalResult;
}

export interface ModelSummary {
  model: string;
  promptVersion: string;
  dataset: string;
  totalCases: number;
  schemaPassRatePct: number;
  fieldAccuracyPct: number;
  executionAccuracyPct: number;
  meanJudgeScore: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  costPer1kReqsUsd: number;
}

export interface RunArtifact {
  timestamp: string;
  dataset: string;
  promptVersion: string;
  judgeModel: string;
  summaries: ModelSummary[];
  pairwise?: {
    modelA: string;
    modelB: string;
    winsA: number;
    winsB: number;
    ties: number;
    inconsistentTies: number;
    positionConsistencyRatePct: number;
  };
  details: Record<string, CaseEvalRecord[]>;
}

function loadDataset(datasetPath: string): DatasetCase[] {
  const raw = fs.readFileSync(path.resolve(datasetPath), "utf8");
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.map((line, index) => {
    const parsed = JSON.parse(line);
    const result = DatasetCaseSchema.safeParse(parsed);
    if (!result.success) {
      throw new Error(
        `Invalid dataset case at line ${index + 1}: ${result.error.message}`
      );
    }
    return result.data;
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))] ?? 0;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function runSingleCase(
  modelSpec: string,
  promptVersion: string,
  promptTemplate: string,
  schemaSql: string,
  testCase: DatasetCase,
  judgeModel: string,
  useCache: boolean
): Promise<CaseEvalRecord> {
  const filledPrompt = promptTemplate
    .replaceAll("{{SCHEMA}}", () => schemaSql)
    .replaceAll("{{QUESTION}}", () => testCase.input);

  // Hash the full rendered prompt so edits to the prompt file or schema.sql auto-invalidate cache
  const cacheKey = buildCacheKey(modelSpec, promptVersion, 0, filledPrompt);
  let modelResponse = useCache ? getCachedResponse(cacheKey) : null;

  if (!modelResponse) {
    try {
      modelResponse = await callModel(modelSpec, filledPrompt, 0);
      setCachedResponse(cacheKey, modelSpec, promptVersion, modelResponse);
    } catch (err) {
      const errorMsg = `Provider call failed: ${(err as Error).message}`;
      return {
        caseId: testCase.id,
        input: testCase.input,
        modelResponse: {
          outputText: "",
          latencyMs: 0,
          promptTokens: 0,
          completionTokens: 0,
          estimatedCostUsd: 0,
        },
        deterministic: {
          rawJsonValid: false,
          jsonValid: false,
          schemaValid: false,
          parsedOutput: null,
          queryTypeMatch: false,
          tablesMatch: false,
          sqlExecutable: false,
          executionMatch: false,
          error: errorMsg,
        },
        judge: {
          reasoning: `Skipped AI judge: ${errorMsg}`,
          score: 1,
          parseError: false,
        },
      };
    }
  }

  const deterministic = evaluateDeterministic(modelResponse.outputText, testCase);

  // Deterministic gate: invalid JSON/schema automatically scores 1 without wasting a judge call
  const judge: JudgeEvalResult = deterministic.schemaValid
    ? await scoreWithJudge(
        judgeModel,
        testCase,
        modelResponse.outputText,
        useCache,
        {
          sqlExecutable: deterministic.sqlExecutable,
          executionMatch: deterministic.executionMatch,
          error: deterministic.error,
        }
      )
    : {
        reasoning: `Skipped AI judge: deterministic schema check failed (${deterministic.error ?? "invalid output"})`,
        score: 1,
        parseError: false,
      };

  return {
    caseId: testCase.id,
    input: testCase.input,
    modelResponse,
    deterministic,
    judge,
  };
}

function summarizeModel(
  model: string,
  promptVersion: string,
  dataset: string,
  records: CaseEvalRecord[]
): ModelSummary {
  const n = records.length;
  if (n === 0) {
    throw new Error(`Cannot summarize 0 records for model "${model}"`);
  }

  const schemaPasses = records.filter((r) => r.deterministic.schemaValid).length;
  const fieldPasses = records.filter(
    (r) => r.deterministic.queryTypeMatch && r.deterministic.tablesMatch
  ).length;
  const execPasses = records.filter(
    (r) => r.deterministic.executionMatch
  ).length;
  const validJudgeScores = records
    .map((r) => r.judge.score)
    .filter((s): s is number => s !== null);
  const meanJudgeScore =
    validJudgeScores.length > 0
      ? round2(
          validJudgeScores.reduce((acc, s) => acc + s, 0) /
            validJudgeScores.length
        )
      : 0;
  const latencies = records.map((r) => r.modelResponse.latencyMs);
  const totalCost = records.reduce(
    (acc, r) => acc + r.modelResponse.estimatedCostUsd,
    0
  );

  return {
    model,
    promptVersion,
    dataset,
    totalCases: n,
    schemaPassRatePct: round1((schemaPasses / n) * 100),
    fieldAccuracyPct: round1((fieldPasses / n) * 100),
    executionAccuracyPct: round1((execPasses / n) * 100),
    meanJudgeScore,
    p50LatencyMs: Math.round(percentile(latencies, 50)),
    p95LatencyMs: Math.round(percentile(latencies, 95)),
    costPer1kReqsUsd: round2((totalCost / n) * 1000),
  };
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .requiredOption("--dataset <path>", "Path to .jsonl dataset")
    .requiredOption("--prompt <path>", "Path to prompt template")
    .requiredOption("--models <list>", "Comma-separated model specs")
    .requiredOption("--judge <model>", "Judge model spec")
    .option("--concurrency <n>", "Max concurrent requests", "1")
    .option("--no-cache", "Bypass cache reads for fresh generation")
    .option("--pairwise", "Run pairwise position-bias check on first 2 models")
    .parse(process.argv);

  const opts = program.opts<{
    dataset: string;
    prompt: string;
    models: string;
    judge: string;
    concurrency: string;
    cache: boolean;
    pairwise?: boolean;
  }>();

  const cases = loadDataset(opts.dataset);
  if (cases.length === 0) {
    throw new Error(`Dataset "${opts.dataset}" is empty.`);
  }
  const promptTemplate = fs.readFileSync(path.resolve(opts.prompt), "utf8");
  const promptVersion = path.basename(opts.prompt, path.extname(opts.prompt));
  const schemaSql = fs.readFileSync(
    path.resolve("dataset", "schema.sql"),
    "utf8"
  );
  const models = opts.models
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const concurrency = Math.max(1, Number.parseInt(opts.concurrency, 10) || 1);
  const limit = pLimit(concurrency);

  const summaries: ModelSummary[] = [];
  const details: Record<string, CaseEvalRecord[]> = {};

  for (const model of models) {
    console.log(`\nRunning ${model} on ${cases.length} cases (${promptVersion})...`);
    const records = await Promise.all(
      cases.map((testCase) =>
        limit(async () => {
          const rec = await runSingleCase(
            model,
            promptVersion,
            promptTemplate,
            schemaSql,
            testCase,
            opts.judge,
            opts.cache
          );
          const status = rec.deterministic.executionMatch ? "PASS" : "FAIL";
          console.log(
            `  [${rec.caseId}] ${status} | schema=${rec.deterministic.schemaValid} | judge=${rec.judge.score ?? "ERR"}/5 | ${rec.modelResponse.latencyMs}ms`
          );
          return rec;
        })
      )
    );
    details[model] = records;
    summaries.push(summarizeModel(model, promptVersion, opts.dataset, records));
  }

  let pairwiseSummary: RunArtifact["pairwise"];
  if (opts.pairwise && models.length >= 2) {
    const modelA = models[0]!;
    const modelB = models[1]!;
    const recordsA = details[modelA]!;
    const recordsB = details[modelB]!;
    let winsA = 0;
    let winsB = 0;
    let ties = 0;
    let inconsistentTies = 0;

    console.log(`\nRunning pairwise position-bias check: ${modelA} vs ${modelB}...`);
    for (let i = 0; i < cases.length; i++) {
      const res = await comparePairwise(
        opts.judge,
        cases[i]!,
        recordsA[i]!.modelResponse.outputText,
        recordsB[i]!.modelResponse.outputText,
        opts.cache
      );
      if (res.winner === "A") winsA++;
      else if (res.winner === "B") winsB++;
      else if (res.winner === "tie") ties++;
      else inconsistentTies++;
    }

    const consistentCount = cases.length - inconsistentTies;
    pairwiseSummary = {
      modelA,
      modelB,
      winsA,
      winsB,
      ties,
      inconsistentTies,
      positionConsistencyRatePct: round1((consistentCount / cases.length) * 100),
    };
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const artifact: RunArtifact = {
    timestamp: new Date().toISOString(),
    dataset: opts.dataset,
    promptVersion,
    judgeModel: opts.judge,
    summaries,
    ...(pairwiseSummary ? { pairwise: pairwiseSummary } : {}),
    details,
  };

  fs.mkdirSync(path.resolve("results"), { recursive: true });
  const outFile = path.resolve(
    "results",
    `run_${promptVersion}_${timestamp}.json`
  );
  fs.writeFileSync(outFile, JSON.stringify(artifact, null, 2));

  console.log("\n=== Summary ===");
  console.table(summaries);
  if (pairwiseSummary) {
    console.log("Pairwise:", pairwiseSummary);
  }
  console.log(`Saved run artifact to ${outFile}`);
}

main().catch((err) => {
  console.error("Runner failed:", err);
  process.exit(1);
});
