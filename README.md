# NL-to-SQL AI-as-a-Judge Eval Harness

A local-first, zero-API-key **TypeScript evaluation harness** for benchmarking Natural Language to SQLite (`NL2SQL`) models using deterministic execution checks, Zod schema validation, and an LLM-as-a-Judge.

Built with **Node.js**, **TypeScript**, **Ollama**, **better-sqlite3**, and **Zod**.

---

## Leaderboard

> Measured locally on Ollama (`$0.00` API cost, `temperature = 0`, `concurrency = 1`) using `ollama/mistral:7b` as the AI Judge. See [`results/leaderboard.md`](results/leaderboard.md) for the auto-generated table.

| Model | Prompt | Dataset | Schema Pass % | Field Acc % | Exec Acc % | Avg Judge (1–5) | P95 Latency | Est. Cost / 1k Reqs |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ollama/llama3.2:3b` | `v2_few_shot` | `dataset/dev_micro.jsonl` | 100% | 70% | **100%** | 4.60 | 5,957 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v2_few_shot` | `dataset/golden_eval.jsonl` | 100% | 58% | **86%** | 4.42 | **5,357 ms** | $0.00 (local) |
| `ollama/mistral:7b` | `v2_few_shot` | `dataset/golden_eval.jsonl` | 100% | 72% | 82% | 4.24 | 19,463 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v2_few_shot` | `dataset/dev_micro.jsonl` | 100% | 60% | 80% | 4.33 | 13,580 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v1_zero_shot` | `dataset/dev_micro.jsonl` | 80% | 50% | 70% | 3.10 | 77,518 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v1_zero_shot` | `dataset/golden_eval.jsonl` | 80% | 54% | 60% | 3.51 | 29,688 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v1_zero_shot` | `dataset/dev_micro.jsonl` | 10% | 10% | 10% | 1.40 | 20,877 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v1_zero_shot` | `dataset/golden_eval.jsonl` | 8% | 4% | 4% | 1.20 | 5,319 ms | $0.00 (local) |

---

## Key Features

- **Deterministic + Execution Evaluators First:** Parses raw & fence-stripped JSON, validates strict structure via **Zod** (`SqlOutputSchema`), checks `query_type` and `tables_used`, and executes generated SQL against a seeded in-memory SQLite database locked with `PRAGMA query_only = ON`.
- **Gated AI-as-a-Judge:** Outputs failing deterministic schema validation are automatically scored `1/5` without wasting a judge call. Valid outputs are scored 1–5 with `reasoning` required *before* `score` (`JudgeScoreSchema`).
- **Pairwise Position-Bias Check:** Optional `--pairwise` mode compares two models side-by-side in both `(A, B)` and `(B, A)` order to detect position bias and measure **Position Consistency Rate %**.
- **SHA-256 SQLite Response Cache:** Caches model and judge responses in `.cache/responses.sqlite` keyed on `(model, promptVersion, temperature, renderedPrompt)` so prompt or schema edits auto-invalidate stale entries.

---

## Architecture

```text
dataset/*.jsonl + prompts/*.txt + dataset/schema.sql
        │
        ▼
  src/runner.ts (CLI + p-limit concurrency)
        ├──▶ src/cache.ts (.cache/responses.sqlite)
        │         └── miss ──▶ src/providers.ts (Ollama OpenAI-compatible API)
        ├──▶ src/deterministic.ts (JSON → Zod → fields → in-memory SQLite execution)
        ├──▶ src/judge.ts (pointwise 1–5 rubric + optional (A,B)/(B,A) pairwise)
        └──▶ results/run_<prompt>_<timestamp>.json
                  │
                  ▼
            src/report.ts ──▶ results/leaderboard.md
```

---

## Quick Start

### 1. Pull local models in Ollama
```bash
ollama pull llama3.2:3b
ollama pull mistral:7b
```

### 2. Install dependencies
```bash
pnpm install
```
*(If `pnpm` blocks native build scripts for `better-sqlite3`, run `pnpm approve-builds` and approve `better-sqlite3`.)*

### 3. Run the 10-case dev benchmark
```bash
pnpm exec tsx src/runner.ts \
  --dataset dataset/dev_micro.jsonl \
  --prompt prompts/v2_few_shot.txt \
  --models ollama/llama3.2:3b,ollama/mistral:7b \
  --judge ollama/mistral:7b \
  --concurrency 1

pnpm exec tsx src/report.ts
```

---

## CLI Reference

| Flag | Description | Default |
| :--- | :--- | :--- |
| `--dataset <path>` | Path to `.jsonl` evaluation dataset | *(required)* |
| `--prompt <path>` | Path to prompt template (`{{SCHEMA}}`, `{{QUESTION}}`) | *(required)* |
| `--models <list>` | Comma-separated Ollama model names | *(required)* |
| `--judge <model>` | Judge model name | *(required)* |
| `--concurrency <n>` | Max concurrent requests (`1` recommended for local Ollama) | `1` |
| `--no-cache` | Bypass SQLite cache reads for fresh generation | `false` |
| `--pairwise` | Run `(A, B)` / `(B, A)` position-bias check on first 2 models | `false` |

---

## Project Structure

```text
├── dataset/
│   ├── schema.sql              # 4-table SQLite e-commerce schema
│   ├── dev_micro.jsonl         # 10 tricky dev cases (joins, NULLs, subquery, injection)
│   ├── golden_eval.jsonl       # 50-case evaluation suite across 5 query types
│   └── human_calibration.jsonl # 16 hand-scored cases for judge calibration
├── prompts/
│   ├── v1_zero_shot.txt        # Direct zero-shot baseline
│   ├── v2_few_shot.txt         # 3-shot prompt + single-line JSON formatting rules
│   └── judge_rubric.txt        # Schema + execution-aware 1–5 scoring rubric
├── src/
│   ├── types.ts                # Zod schemas & TypeScript interfaces
│   ├── providers.ts            # Local Ollama client (OpenAI-compatible endpoint)
│   ├── cache.ts                # SHA-256 SQLite response cache
│   ├── deterministic.ts        # JSON, Zod, field-accuracy & SQLite execution checks
│   ├── judge.ts                # Pointwise & pairwise AI-as-a-Judge evaluators
│   ├── runner.ts               # CLI benchmark runner & metrics aggregator
│   ├── calibrate.ts            # Human-vs-judge agreement & confusion matrix script
│   └── report.ts               # Markdown leaderboard generator
├── results/
│   └── leaderboard.md          # Auto-generated benchmark table
├── package.json
└── tsconfig.json
```

---

## Production Tradeoff Analysis

**Which model would I deploy in production for this NL-to-SQL task?**

- **Winner: `ollama/llama3.2:3b` with `prompts/v2_few_shot.txt`**
  1. **Higher accuracy on the 50-case suite:** `llama3.2:3b` achieved **86% Execution Accuracy** vs. `mistral:7b`'s **82%**, with **100% Schema Pass Rate** on both.
  2. **3.6x lower tail latency:** `llama3.2:3b` ran at **5,357 ms** $P_{95}$ vs. **19,463 ms** $P_{95}$ for `mistral:7b` — a decisive gap for interactive user-facing queries.
  3. **Prompting beat model size:** Moving from `v1_zero_shot` to `v2_few_shot` boosted `llama3.2:3b` from **4% → 86%** Execution Accuracy, proving that 3 targeted few-shot examples + single-line JSON rules matter far more than jumping from 3B to 7B parameters.
  4. **Metadata vs. SQL gap:** `mistral:7b` had higher `Field Acc %` (`72%` vs. `58%` on `tables_used`/`query_type` classification), so if strict query-type tagging is critical, a lightweight post-parser from the SQL AST is safer than trusting model self-reports.

---

## Judge Calibration & Position-Bias Findings

- **Deterministic Gating:** Early un-gated runs showed `mistral:7b` giving `llama3.2:3b` a **4.2/5** average score despite an **80% JSON parse failure rate**, because the judge graded the SQL text inside broken JSON. Gating `scoreWithJudge` behind `deterministic.schemaValid` fixed this distortion.
- **Pairwise Position-Bias Check (`0%` Consistency):** Across both `dev_micro` (10 cases) and `golden_eval` (50 cases), `ollama/mistral:7b` recorded **0% Position Consistency Rate** (`inconsistentTies: 10/10` and `50/50`) when swapping `(A, B)` to `(B, A)`. This demonstrates that a local 7B model is unreliable for side-by-side pairwise judging without stronger judge models or human calibration.
- **Human-vs-Judge Pointwise Calibration (`37.5% → 81.3%` Exact):** Calibrated `ollama/mistral:7b` against 16 balanced hand-scored outputs in [`dataset/human_calibration.jsonl`](dataset/human_calibration.jsonl) (`pnpm exec tsx src/calibrate.ts --judge ollama/mistral:7b`):
  1. **Baseline rubric (`judge_rubric_v1`):** `37.5%` exact (`6/16`) and `62.5%` within $\pm 1$ (`10/16`)—the judge gave `4–5/5` to broken queries referencing nonexistent columns because it lacked `schema.sql` and SQLite execution status.
  2. **Schema + execution-gated rubric (`judge_rubric_v2`):** Passing [`dataset/schema.sql`](dataset/schema.sql) and deterministic execution results pushed parsed agreement to `63.6%` exact (`7/11`) and `100%` within $\pm 1$ (`11/11`), while `5/16` responses failed `JSON.parse` due to raw literal newlines inside `"reasoning"`.
  3. **Newline-hardened judge (`parseJudgeJson` + single-line rule):** Reached **81.3% exact (`13/16`)** and **100% within $\pm 1$ (`16/16`)** with **0/16 parse errors**.

---

## Failure Mode Teardown

Real failures observed in the `golden_eval.jsonl` and `dev_micro.jsonl` run logs:

1. **Zero-shot JSON syntax collapse (`v1_zero_shot`, `llama3.2:3b`):**
   - `llama3.2:3b` omitted the closing `}` on 8/10 `dev_micro` cases (and 46/50 `golden_eval` cases), while `mistral:7b` embedded raw literal newlines inside `"sql"` strings (`Bad control character in string literal`). Fixed to **100% Schema Pass Rate** in `v2_few_shot`.
2. **SQL dialect hallucination (`gold_023`, both models):**
   - *Question:* `"How many orders were placed in each month (YYYY-MM)?"`
   - *Failure:* Both `llama3.2:3b` and `mistral:7b` generated Postgres/MySQL syntax (`SELECT EXTRACT(MONTH FROM ordered_at) ...`) instead of SQLite's `strftime('%Y-%m', ordered_at)`.
3. **Schema relationship hallucination (`gold_038`, `llama3.2:3b`):**
   - *Question:* `"List the distinct names of customers who have ordered a 'Mechanical Keyboard'."`
   - *Failure:* Skipped the `orders` join table and wrote `JOIN order_items oi ON c.id = oi.customer_id` (`no such column: oi.customer_id`).
4. **Over-engineered self-join (`gold_005`, `mistral:7b`):**
   - *Question:* `"What are the top 2 most expensive products?"`
   - *Failure:* Instead of `ORDER BY price DESC LIMIT 2`, `mistral:7b` wrote a nested subquery referencing a non-existent `product_id` column on `products`.
