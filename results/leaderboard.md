# NL-to-SQL Eval Harness — Leaderboard

_Auto-generated on 2026-12-02T17:56:52.372Z from 5 run log(s)._

| Model | Prompt | Dataset | Schema Pass % | Field Acc % | Exec Acc % | Avg Judge (1–5) | P95 Latency | Est. Cost / 1k Reqs |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ollama/llama3.2:3b` | `v2_few_shot` | `dataset/dev_micro.jsonl` | 100% | 70% | 100% | 4.6 | 5,957 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v2_few_shot` | `dataset/golden_eval.jsonl` | 100% | 58% | 86% | 4.42 | 5,357 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v2_few_shot` | `dataset/golden_eval.jsonl` | 100% | 72% | 82% | 4.24 | 19,463 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v2_few_shot` | `dataset/dev_micro.jsonl` | 100% | 60% | 80% | 4.33 | 13,580 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v1_zero_shot` | `dataset/dev_micro.jsonl` | 80% | 50% | 70% | 3.1 | 77,518 ms | $0.00 (local) |
| `ollama/mistral:7b` | `v1_zero_shot` | `dataset/golden_eval.jsonl` | 80% | 54% | 60% | 3.51 | 29,688 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v1_zero_shot` | `dataset/dev_micro.jsonl` | 10% | 10% | 10% | 1.4 | 20,877 ms | $0.00 (local) |
| `ollama/llama3.2:3b` | `v1_zero_shot` | `dataset/golden_eval.jsonl` | 8% | 4% | 4% | 1.2 | 5,319 ms | $0.00 (local) |

## Pairwise Position-Bias Check

| Prompt | Model A | Model B | A Wins | B Wins | Ties | Inconsistent Ties | Position Consistency Rate |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `v2_few_shot` | `ollama/llama3.2:3b` | `ollama/mistral:7b` | 0 | 0 | 0 | 10 | 0% |
| `v2_few_shot` | `ollama/llama3.2:3b` | `ollama/mistral:7b` | 0 | 0 | 0 | 50 | 0% |
