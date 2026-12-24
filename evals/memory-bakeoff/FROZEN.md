# Choices fixed before the held-out run (2026-12-23, 18:08)

Made on the tuning part only. The held-out part is run once with exactly these, whatever it says.

| Choice | Value | Why, on the tuning part |
|---|---|---|
| Full text | one index over facts and texts; full name AND any other word or synonym first, then the name, then OR; a date in the question filters | .81 against .69 within 6 at 50,000 rows |
| Header column, free synonyms, trigram | left out | no gain, a loss, and a slow query without a gain |
| Embedding model | Bekko A25M, 384 numbers, kind, month and heading before the text | .93 alone; bge-small .83 and Granite .90 at 10,000 rows, where Bekko has .97 |
| Fusion | by rank, k 60, weight 1; 60 full-text and 100 vector candidates | flat between .5 and 2 |
| Lean | 0.1 newer, 0.1 closer to the owner; the ledger's fact first; a closed value gives way | old value first .29 to .08 |
| Storage | whole numbers; the first 128 of 384 are scanned, 200 kept and compared in full | same as the exact scan; sign bits lose about 1 point |
| Reranker | none | no gain within 6; MiniLM harms, bge-m3 gains only at 1 |
| Threshold | nothing under cosine 0.40, the ledger's fact excepted | loses 2 points, silences 11 of 12 small-talk messages |
| Unit | one round of question and answer | LongMemEval .975 within 6 |
| Continuity design | K: the owner's words are rows of the space, ten items, five places for decisions, promises and preferences | .85 against .54 |
| Context limits | `context/rule.ts` as committed | |

Held-out runs: synthetic 50,000 and 10,000 rows with every model at hand, LongMemEval 80 questions, the threshold, the
descriptions, stories with seeds 101 and 102, limits with seeds 201 to 203.
