# Memory bake-off: results so far (unfinished)

Tuning part or development machine only. Nothing here is a held-out result, and no figure is from the host yet.
"@k" is the share of questions whose answer stands within the first k items; n is 168 questions, 40 for LongMemEval.

## Synthetic set, 50,000 rows, tuning part

| Option | @1 | @3 | @6 | @10 | MRR |
|---|---|---|---|---|---|
| L12 as written | .583 | .661 | .690 | .744 | .631 |
| bm25 alone | .571 | .637 | .738 | .768 | .624 |
| Better query | .702 | .756 | .810 | .851 | .743 |
| Better query, leaned, ledger first | .613 | .762 | .827 | .863 | .697 |
| Granite 97M vectors alone | .595 | .708 | .810 | .863 | .675 |
| Granite + L12 by rank | .661 | .774 | .875 | .905 | .734 |
| Granite + better query by rank, weight 1 | .768 | .863 | .911 | .946 | .824 |
| The same, leaned 0.1/0.1, ledger first | .750 | .881 | .923 | .940 | .818 |
| The same by sign bits, 500 kept | .726 | .827 | .887 | .923 | .790 |

Against L12 at 6 the leaned hybrid gains 17 to 30 points (95 percent interval, paired). No leak across a space in any run.
L12 finds 0 of the paraphrases that share no word with their evidence.

## Synthetic set, 10,000 rows, tuning part, at 6 items (at 1)

| Option | Result |
|---|---|
| L12 as written | .804 (.625) |
| Better query | .893 (.786) |
| Vectors alone: bge-small, Granite 97M, Bekko A25M, Bekko at 128 numbers | .833, .905, .970, .929 |
| Hybrid, leaned, ledger first: bge-small | .940 (.810) |
| Granite 97M | .952 (.792) |
| Bekko A25M | .976 (.821), MRR .891 |
| Bekko A25M at 128 numbers | .970 (.810) |
| Bekko by sign bits, 200 or 500 kept | .970 |

## LongMemEval sample, tuning part, full text only, the marked turn within 6

Round .925 (L12 and bm25 alike), user message only .775/.825, single message .750/.875, round with title .850/.925,
session .925/.975 (L12/bm25).

## Development machine, busy

- 50,000 rows, processor ms p50/p95: L12 2.8/6.8, better query 0.5/6.1, float scan 6.0/7.6, sign bits and 200 exact
  1.4/2.3, hybrid without the embedding 2.7/8.7. Full text about 5 MB on disk, trigram 14 MB, sign bits 2.4 MB in memory.
- Embedder as a child process, processor only: cold start 0.35 to 3.5 s for the small models, one question 4 to 8 ms at
  the median, resident 128 MB (bge-small), 285 MB (Granite), 270 MB (Bekko), 1,229 MB (Qwen3 0.6B). Hung, killed or
  missing: the text result comes after at most 121 ms.
- 10,000 items: 9 to 14 s for the small models on the graphics processor; Apple sentence 102 s, Apple contextual 135 s.
- Apple's on-device language model wrote one item description in 2.2 s (one try).

## First output of the context rule (`context/rule.ts`), not yet judged

| Model | Between turns | Within a run | Held by |
|---|---|---|---|
| Claude Opus 5.6 | 45,000 | 71,000 | cost |
| Claude Sonnet 5.6 | 45,000 | 73,000 | cost |
| Claude Haiku 5.5 | 32,000 | 48,000 | use |
| GPT-6.2 Sol | 49,000 | 73,000 | cost |
| Gemini 3.8 Flash | 38,000 | 57,000 | cost |
| DeepSeek V4.1 Flash | 32,000 | 48,000 | use |
| Local, about 30B, 128K | 16,000 | 24,000 | use; the rule calls it too small to talk, to be checked |
| Local, 4B to 12B, 32K | 8,000 | 12,000 | use; too small to talk |

## Next

1. Embed 50,000 rows with Bekko and bge-small, 10,000 with Qwen3, and the LongMemEval sample; run both rerankers; choose
   sign bits or whole numbers; set the no-answer threshold; add the descriptions written on arrival.
2. Freeze the choices, then one held-out run. Every table of the report comes from it.
3. Context rule: check the local models, simulate cost and kept information, write the continuity test and its runner.
4. Host figures under its rules. Then tests, `evals/tsconfig.json`, the brief E8, all checks, clean-up.
