import fs from "node:fs";
import path from "node:path";
import type { ModelSummary, RunArtifact } from "./runner.js";

const RESULTS_DIR = path.resolve("results");
const LEADERBOARD_PATH = path.join(RESULTS_DIR, "leaderboard.md");

function formatCost(costPer1k: number): string {
  return costPer1k === 0 ? "$0.00 (local)" : `$${costPer1k.toFixed(2)}`;
}

function formatLatency(ms: number): string {
  return `${ms.toLocaleString("en-US")} ms`;
}

function generateLeaderboard(): void {
  if (!fs.existsSync(RESULTS_DIR)) {
    throw new Error("results/ directory does not exist. Run an evaluation first.");
  }

  const runFiles = fs
    .readdirSync(RESULTS_DIR)
    .filter((f) => f.startsWith("run_") && f.endsWith(".json"))
    .sort();

  if (runFiles.length === 0) {
    throw new Error("No run_*.json files found in results/.");
  }

  // Keep the latest run for each (model, promptVersion, dataset)
  const latestMap = new Map<string, ModelSummary>();
  const pairwiseRuns: Array<{ promptVersion: string; pairwise: NonNullable<RunArtifact["pairwise"]> }> = [];

  for (const file of runFiles) {
    const artifact = JSON.parse(
      fs.readFileSync(path.join(RESULTS_DIR, file), "utf8")
    ) as RunArtifact;

    for (const summary of artifact.summaries) {
      const key = `${summary.model}::${summary.promptVersion}::${summary.dataset}`;
      latestMap.set(key, summary);
    }

    if (artifact.pairwise) {
      pairwiseRuns.push({
        promptVersion: artifact.promptVersion,
        pairwise: artifact.pairwise,
      });
    }
  }

  const rows = [...latestMap.values()].sort((a, b) => {
    if (b.executionAccuracyPct !== a.executionAccuracyPct) {
      return b.executionAccuracyPct - a.executionAccuracyPct;
    }
    return b.meanJudgeScore - a.meanJudgeScore;
  });

  const lines: string[] = [
    "# NL-to-SQL Eval Harness — Leaderboard",
    "",
    `_Auto-generated on ${new Date().toISOString()} from ${runFiles.length} run log(s)._`,
    "",
    "| Model | Prompt | Dataset | Schema Pass % | Field Acc % | Exec Acc % | Avg Judge (1–5) | P95 Latency | Est. Cost / 1k Reqs |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const r of rows) {
    lines.push(
      `| \`${r.model}\` | \`${r.promptVersion}\` | \`${r.dataset}\` | ${r.schemaPassRatePct}% | ${r.fieldAccuracyPct}% | ${r.executionAccuracyPct}% | ${r.meanJudgeScore} | ${formatLatency(r.p95LatencyMs)} | ${formatCost(r.costPer1kReqsUsd)} |`
    );
  }

  if (pairwiseRuns.length > 0) {
    lines.push(
      "",
      "## Pairwise Position-Bias Check",
      "",
      "| Prompt | Model A | Model B | A Wins | B Wins | Ties | Inconsistent Ties | Position Consistency Rate |",
      "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |"
    );
    for (const { promptVersion, pairwise: p } of pairwiseRuns) {
      lines.push(
        `| \`${promptVersion}\` | \`${p.modelA}\` | \`${p.modelB}\` | ${p.winsA} | ${p.winsB} | ${p.ties} | ${p.inconsistentTies} | ${p.positionConsistencyRatePct}% |`
      );
    }
  }

  lines.push("");
  fs.writeFileSync(LEADERBOARD_PATH, lines.join("\n"));
  console.log(`Generated ${LEADERBOARD_PATH} with ${rows.length} row(s).`);
}

generateLeaderboard();
