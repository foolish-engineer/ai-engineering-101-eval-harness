# Project 1: Open-Source "AI-as-a-Judge" Eval Harness — Step-by-Step Build Guide (TypeScript)

This guide walks you through building **Project 1** from scratch in **TypeScript (Node.js)** as you read **Chapters 2, 3, 4, and 5** of *AI Engineering* by Chip Huyen.

By the end of this build, you will have a public GitHub repository containing a working CLI evaluation framework, a curated domain dataset, deterministic + LLM-as-a-Judge evaluators, and an auto-generated Markdown leaderboard comparing models on accuracy, latency, and cost.

* **Estimated Time:** 7–10 days (1–2 hours/day)
* **Hardware:** Any standard laptop (8GB–16GB+ RAM recommended for Ollama)
* **Estimated Cost:** \$0 (Ollama-only; cloud API keys are completely optional)

## Phase 0: Setup & Architecture

### Step 1: Set Up Ollama (Zero API Keys Required) & TypeScript Stack

You can build and run the entire project locally using **Ollama** with zero API keys. Because Ollama exposes an OpenAI-compatible endpoint (`http://localhost:11434/v1`), the exact same TypeScript code works seamlessly if you decide to add cloud providers later.

1. **Install Ollama & pull 2–3 local models:**
   * Install [Ollama](https://ollama.com/) and pull models that fit your laptop's RAM:
     * **8GB RAM:** `llama3.2:1b`, `llama3.2:3b`, `qwen2.5:3b`
     * **16GB+ RAM:** `llama3.2:3b`, `qwen2.5:7b`, `mistral:7b` (use the 7B model as your AI Judge)
   * *(Optional)* Add a free API key from **Google AI Studio**, **Groq**, or **OpenRouter** later if you want to compare local models against a cloud frontier model.

2. **Initialize your Node.js + TypeScript project:**
   * **Runtime:** Node.js 20+
   * **Core packages:**
     * `openai` — unified client (works with Ollama via `baseURL`, plus Groq/OpenRouter/OpenAI)
     * `zod` — strict runtime schema validation for model outputs and judge responses
     * `commander` — clean CLI argument parsing
     * `p-limit` — concurrency control (`1` for local Ollama, `5` for cloud APIs)
     * `better-sqlite3` (or a simple local JSON file) — local response cache
   * **Dev packages:** `typescript`, `tsx` (run `.ts` files directly without a manual build step), `@types/node`, `@types/better-sqlite3`, `dotenv`.

   ```bash
   mkdir llm-eval-harness && cd llm-eval-harness
   npm init -y
   npm install openai zod commander p-limit better-sqlite3 dotenv
   npm install -D typescript tsx @types/node @types/better-sqlite3
   npx tsc --init
   ```

### Step 2: Initialize the Repository Structure

Keep the architecture modular so it is easy to read and extend:

```text
llm-eval-harness/
├── dataset/
│   ├── dev_micro.jsonl        # 10 cases for fast debugging
│   ├── golden_eval.jsonl      # 50–100 cases for final benchmarks
│   └── human_calibration.jsonl # 15–20 hand-scored cases for judge validation
├── prompts/
│   ├── v1_zero_shot.txt       # Baseline prompt
│   ├── v2_few_shot.txt        # Prompt with examples (Ch 5)
│   └── judge_rubric.txt       # System prompt for the AI Judge
├── src/
│   ├── types.ts               # Shared TypeScript interfaces & Zod schemas
│   ├── providers.ts           # Unified OpenAI-compatible client (Ollama + optional cloud)
│   ├── cache.ts               # Local SQLite/JSON response cache
│   ├── deterministic.ts       # JSON parsing, Zod schema, and field-accuracy checks
│   ├── judge.ts               # Rubric & pairwise AI-as-a-Judge + bias checks
│   ├── runner.ts              # CLI benchmark runner & metrics aggregator
│   └── report.ts              # Markdown leaderboard generator
├── results/
│   └── leaderboard.md         # Auto-generated benchmark output
├── .env.example
├── package.json
├── tsconfig.json
└── README.md
```

## Phase 1: Dataset & Model Runner (Chapters 2 & 5)

### Step 3: Pick a Concrete Domain & Build Your Golden Dataset

Avoid generic "trivia" prompts. Pick a realistic engineering task where **both** structured correctness and reasoning quality matter:

* **Option A (Recommended):** *Customer Support Ticket Triage* — Convert messy user messages into strict JSON (`category`, `priority`, `requires_escalation`, `draft_reply`).
* **Option B:** *Natural Language to SQL* — Generate valid SQLite queries from plain English questions given a fixed table schema.
* **Option C:** *Code Review Triage* — Identify bugs/security issues in short TypeScript snippets and output structured JSON feedback.

**Action Items:**

1. Define your dataset schema in `.jsonl` (one JSON object per line):

   ```json
   {
     "id": "case_001",
     "input": "I was charged twice for my pro plan and my API key stopped working!",
     "expected_json": { "category": "billing_and_auth", "priority": "high", "requires_escalation": true },
     "reference_notes": "Must acknowledge both the double charge and the broken API key without promising an instant refund."
   }
   ```

2. Start by writing **10 tricky test cases** in `dataset/dev_micro.jsonl` (include edge cases: ambiguous phrasing, missing info, angry tone, prompt-injection attempts).
3. Once your pipeline works end-to-end, expand to **50–100 cases** in `dataset/golden_eval.jsonl`.

### Step 4: Build the Unified Model Provider & Local Dev Cache

In `src/providers.ts`, create a single TypeScript client using the `openai` SDK that defaults to Ollama (`baseURL: "http://localhost:11434/v1"`, `apiKey: "ollama"`), while allowing optional cloud providers via environment variables.

Return a strongly typed `ModelResponse` interface containing:

* `outputText: string`
* `latencyMs: number` (measured with `performance.now()`)
* `promptTokens: number` and `completionTokens: number`
* `estimatedCostUsd: number` (`0` for local Ollama models; calculated from a pricing map if using cloud APIs)

**Critical Time & Cost Saver (`src/cache.ts`):**

* Hash `(modelName, promptVersion, temperature, inputText)` using Node's built-in `crypto.createHash("sha256")`.
* Store responses in a local SQLite table (`better-sqlite3`) or JSON file.
* Add a `--no-cache` CLI flag for fresh runs, but keep caching **ON by default** while developing so you don't wait for Ollama to re-generate identical outputs while debugging your parsing or reporting code.

## Phase 2: Evaluators & AI-as-a-Judge (Chapters 3 & 4)

### Step 5: Implement Deterministic Evaluators First

Always run fast, objective checks before calling an LLM judge. In `src/deterministic.ts`, use **Zod** to implement:

1. **Valid JSON Check:** Strip accidental markdown code fences (or track raw JSON compliance separately) and verify `JSON.parse()` succeeds.
2. **Strict Schema Validation:** Run `TicketOutputSchema.safeParse(parsed)` to validate required fields, data types, and allowed enum values.
3. **Exact / Field-Level Accuracy:** Compare deterministic fields (e.g., `priority === expected.priority`, `requires_escalation === expected.requires_escalation`).

Log both the **Schema Pass Rate** and **Field Accuracy** for every model.

### Step 6: Build the "AI-as-a-Judge" Evaluator

For open-ended fields (like `draft_reply` or code-review explanations), deterministic checks aren't enough. In `src/judge.ts`, implement two evaluation modes from Chip Huyen's book (using your strongest available model—e.g., local `qwen2.5:7b` or an optional cloud model):

1. **Pointwise Rubric Scoring (1–5 scale):**
   * Give the judge model the `input`, `reference_notes`, `model_output`, and an explicit 1–5 scoring rubric (defining exactly what a 1, 3, and 5 look like).
   * **Important (Ch 5):** Validate the judge's response with a Zod schema that requires `reasoning: z.string()` *before* `score: z.number().int().min(1).max(5)` so it reasons step-by-step before committing to a number.

2. **Pairwise Comparison with Position-Bias Mitigation:**
   * Compare Model A vs. Model B side-by-side (`winner: z.enum(["A", "B", "tie"])`).
   * **Mitigate Position Bias:** Run every comparison **twice**—once as `(A, B)` and once swapped as `(B, A)`.
   * If the judge picks the first position both times (inconsistent), mark the result as `"tie (inconsistent)"` and track the **Position Consistency Rate** as a metric!

### Step 7: Meta-Evaluate Your Judge (High-Signal Step!)

Most people blindly trust their AI Judge—especially when using a smaller local model. Proving you *validated* your judge makes your project stand out immediately.

1. Randomly sample **15–20 outputs** from your test runs.
2. Score them **by hand** yourself using your own rubric (store in `dataset/human_calibration.jsonl`).
3. Run your AI Judge on those same 15–20 outputs and calculate:
   * **Exact Agreement %** (and agreement within $\pm 1$ point on a 1–5 scale).
   * **Correlation / Confusion Matrix** between your scores and the judge's scores.
4. Iterate on `prompts/judge_rubric.txt` until human–judge agreement is $\ge 80\%$. Document this calibration (including any limitations of a local judge model) in your README!

## Phase 3: Runner, Prompt Experiments & Leaderboard (Chapters 4 & 5)

### Step 8: Build the CLI Runner & Metrics Aggregator

In `src/runner.ts`, wire everything together with `commander` into a clean CLI command:

```bash
npx tsx src/runner.ts \
  --dataset dataset/golden_eval.jsonl \
  --prompt prompts/v1_zero_shot.txt \
  --models ollama/llama3.2:3b,ollama/qwen2.5:3b,ollama/qwen2.5:7b \
  --judge ollama/qwen2.5:7b \
  --concurrency 1
```

* Use `p-limit` to control concurrency (`--concurrency 1` for local Ollama so models don't contend for RAM/GPU; `--concurrency 5` if running against cloud APIs with exponential backoff on HTTP 429).
* For each model, compute:
  * **Schema Pass Rate (%)**
  * **Deterministic Field Accuracy (%)**
  * **Mean Judge Score (1–5)**
  * **Latency:** $P_{50}$ (median) and $P_{95}$ latency in milliseconds
  * **Cost per 1,000 Requests** (for cloud models, or `$0.00 (local)` for Ollama):

    $$
    \text{Cost}_{1k} = \frac{\text{Total Cost (USD)}}{\text{Num Test Cases}} \times 1000
    $$

### Step 9: Run a Prompt Engineering Experiment (Chapter 5)

Before finalizing your leaderboard, test at least **two prompt versions** on the exact same dataset and models:

* `v1_zero_shot.txt`: Direct instruction only.
* `v2_few_shot.txt`: Instruction + 3 carefully chosen few-shot examples + explicit edge-case rules.

Compare the results to prove quantitatively whether few-shot prompting actually improves accuracy enough to justify the extra prompt tokens and latency.

### Step 10: Auto-Generate the Markdown Leaderboard

In `src/report.ts`, write a script that reads the raw JSON run logs and outputs a clean Markdown table to `results/leaderboard.md` (and embeds it at the top of your `README.md`):

| Model | Prompt | Schema Pass % | Field Acc % | Avg Judge (1–5) | $P_{95}$ Latency | Est. Cost / 1k Reqs |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ollama/qwen2.5:7b` | `v2_few_shot` | 98% | 88% | 4.4 | 3,420 ms | \$0.00 (local) |
| `ollama/qwen2.5:3b` | `v2_few_shot` | 92% | 79% | 3.9 | 1,640 ms | \$0.00 (local) |
| `ollama/llama3.2:3b` | `v1_zero_shot` | 82% | 71% | 3.4 | 1,410 ms | \$0.00 (local) |

*(Example format — replace with your actual measured numbers.)*

## Phase 4: Polish & Publish

### Pre-Publish Checklist

Before sharing your repository publicly, make sure it includes:

* [ ] **Leaderboard at the very top of `README.md`** (numbers first, explanation second).
* [ ] **Judge Calibration Section:** Show your human-vs-AI-judge agreement rate and position-bias consistency rate.
* [ ] **Tradeoff Analysis (3–5 bullet points):** Answer *"Which model would I actually deploy in production for this task, and why?"* (e.g., accuracy vs. $P_{95}$ latency vs. hardware/cost).
* [ ] **Failure Mode Teardown:** Show 2–3 real examples where models failed (e.g., hallucinated enum values, malformed JSON, or missed escalations).
* [ ] **Reproducibility:** Clear 3-step setup instructions (`npm install`, `ollama pull ...`, and one `npx tsx` command to run on `dev_micro.jsonl`).

### Optional Stretch Goals (Only After Core MVP Is Shipped)

* **Cloud vs. Local Comparison:** Add one free cloud model (e.g., Gemini via Google AI Studio or Llama via Groq) to your leaderboard to quantify the exact quality/latency gap between local and hosted models.
* **GitHub Actions Eval Gate:** Run `dev_micro.jsonl` automatically on pull requests whenever a file in `prompts/` changes, failing the build if Schema Pass Rate drops below 95%.
* **Self-Bias Test:** Check whether a judge model (e.g., `qwen2.5:7b`) rates outputs from its *own* model family (`qwen2.5:3b`) higher than outputs from another family (`llama3.2:3b`).