import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import { evaluateDeterministic } from "./deterministic.js";
import { scoreWithJudge } from "./judge.js";
import type { RunArtifact } from "./runner.js";
import { DatasetCaseSchema, type DatasetCase } from "./types.js";

export interface CalibrationItem {
  id: string;
  model: string;
  input: string;
  expected_sql: string;
  reference_notes: string;
  model_output: string;
  execution_match: boolean;
  human_score: number | null;
}

const DEFAULT_CALIBRATION_PATH = path.resolve(
  "dataset",
  "human_calibration.jsonl"
);
const GOLDEN_PATH = path.resolve("dataset", "golden_eval.jsonl");

function loadGoldenMap(): Map<string, DatasetCase> {
  const raw = fs.readFileSync(GOLDEN_PATH, "utf8");
  const map = new Map<string, DatasetCase>();
  for (const line of raw.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const parsed = DatasetCaseSchema.parse(JSON.parse(line));
    map.set(parsed.id, parsed);
  }
  return map;
}

function createSampleFromRun(runPath: string, outPath: string, countPerBucket = 4): void {
  const artifact = JSON.parse(
    fs.readFileSync(path.resolve(runPath), "utf8")
  ) as RunArtifact;
  const goldenMap = loadGoldenMap();
  const samples: CalibrationItem[] = [];

  for (const [model, records] of Object.entries(artifact.details)) {
    const passes = records.filter((r) => r.deterministic.executionMatch);
    const fails = records.filter((r) => !r.deterministic.executionMatch);

    const picked = [
      ...passes.slice(0, countPerBucket),
      ...fails.slice(0, countPerBucket),
    ];

    for (const rec of picked) {
      const golden = goldenMap.get(rec.caseId);
      if (!golden) continue;
      samples.push({
        id: rec.caseId,
        model,
        input: rec.input,
        expected_sql: golden.expected_sql,
        reference_notes: golden.reference_notes,
        model_output: rec.modelResponse.outputText,
        execution_match: rec.deterministic.executionMatch,
        human_score: null,
      });
    }
  }

  fs.writeFileSync(
    outPath,
    samples.map((s) => JSON.stringify(s)).join("\n") + "\n"
  );
  console.log(
    `Wrote ${samples.length} balanced calibration cases to ${outPath}.`
  );
  console.log(
    `Next: open ${outPath} and replace "human_score": null with your 1-5 score for each line.`
  );
}

async function runCalibration(
  calibrationPath: string,
  judgeModel: string,
  useCache: boolean
): Promise<void> {
  const raw = fs.readFileSync(calibrationPath, "utf8");
  const items = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as CalibrationItem);

  const scored = items.filter(
    (item): item is CalibrationItem & { human_score: number } =>
      typeof item.human_score === "number" &&
      item.human_score >= 1 &&
      item.human_score <= 5
  );

  if (scored.length === 0) {
    throw new Error(
      `No items in ${calibrationPath} have a numeric human_score (1-5). Score them by hand first!`
    );
  }

  // 5x5 confusion matrix: matrix[human - 1][judge - 1]
  const matrix: number[][] = Array.from({ length: 5 }, () =>
    Array.from({ length: 5 }, () => 0)
  );

  let exactMatches = 0;
  let withinOneMatches = 0;
  let judgeErrors = 0;

  console.log(
    `Running ${judgeModel} on ${scored.length} human-scored calibration cases...`
  );

  for (const item of scored) {
    const mockCase: DatasetCase = {
      id: item.id,
      input: item.input,
      expected_sql: item.expected_sql,
      expected_json: { tables_used: [], query_type: "select" },
      reference_notes: item.reference_notes,
    };

    const det = evaluateDeterministic(item.model_output, mockCase);
    const res = await scoreWithJudge(
      judgeModel,
      mockCase,
      item.model_output,
      useCache,
      {
        sqlExecutable: det.sqlExecutable,
        executionMatch: det.executionMatch,
        error: det.error,
      }
    );

    if (res.score === null || res.parseError) {
      judgeErrors++;
      console.log(
        `  [${item.id} | ${item.model}] human=${item.human_score} | judge=ERR`
      );
      continue;
    }

    const diff = Math.abs(item.human_score - res.score);
    if (diff === 0) exactMatches++;
    if (diff <= 1) withinOneMatches++;

    matrix[item.human_score - 1]![res.score - 1]!++;
    console.log(
      `  [${item.id} | ${item.model}] human=${item.human_score} | judge=${res.score} | diff=${diff}`
    );
  }

  const validCount = scored.length - judgeErrors;
  if (validCount === 0) {
    throw new Error("All judge calls failed to parse.");
  }

  const exactPct = Math.round((exactMatches / validCount) * 1000) / 10;
  const withinOnePct = Math.round((withinOneMatches / validCount) * 1000) / 10;

  console.log("\n=== Judge Calibration Results ===");
  console.log(`Valid comparisons: ${validCount}/${scored.length} (judge errors: ${judgeErrors})`);
  console.log(`Exact Agreement:   ${exactMatches}/${validCount} (${exactPct}%)`);
  console.log(`Within +-1 Point:  ${withinOneMatches}/${validCount} (${withinOnePct}%)`);

  console.log("\nConfusion Matrix (rows = Human 1..5, cols = Judge 1..5):");
  const table: Record<string, Record<string, number>> = {};
  for (let h = 0; h < 5; h++) {
    table[`Human ${h + 1}`] = {
      "Judge 1": matrix[h]![0]!,
      "Judge 2": matrix[h]![1]!,
      "Judge 3": matrix[h]![2]!,
      "Judge 4": matrix[h]![3]!,
      "Judge 5": matrix[h]![4]!,
    };
  }
  console.table(table);
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .option("--sample <runJson>", "Extract balanced cases from a run log into human_calibration.jsonl")
    .option("--file <path>", "Path to calibration .jsonl", DEFAULT_CALIBRATION_PATH)
    .option("--judge <model>", "Judge model spec", "ollama/mistral:7b")
    .option("--no-cache", "Bypass cache reads")
    .parse(process.argv);

  const opts = program.opts<{
    sample?: string;
    file: string;
    judge: string;
    cache: boolean;
  }>();

  if (opts.sample) {
    createSampleFromRun(opts.sample, path.resolve(opts.file));
    return;
  }

  await runCalibration(path.resolve(opts.file), opts.judge, opts.cache);
}

main().catch((err) => {
  console.error("Calibration failed:", err);
  process.exit(1);
});
