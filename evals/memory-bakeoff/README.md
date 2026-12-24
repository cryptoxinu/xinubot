# Memory bake-off

The measurements behind `docs/plan/lanes/E8-memory-retrieval.md`: which design finds a remembered thing, how much
context each model should get, and whether anything important is lost over half a year. All data is made up by a seed or
public. Nothing here ships.

`pnpm test:area memory-bakeoff` runs the hermetic part. The rest needs Node 26, `llama-server` (llama.cpp build 10090) on
the path and a folder of about 2 GB, called `<folder>` below, with `dl/` and `run/` in it. Nothing goes over the network
once the files are there.

| File in `dl/` | From Hugging Face | Licence | SHA-256 begins |
|---|---|---|---|
| `bekko.gguf` | `hotchpotch/bekko-embedding-v1-a25m-GGUF`, Q8_0 | MIT | `f905325002c0ac60` |
| `granite.gguf` | `mykor/granite-embedding-97m-multilingual-r2-GGUF`, Q8_0 | Apache 2.0 | `25155b89638e501a` |
| `bge-small.gguf` | `CompendiumLabs/bge-small-en-v1.5-gguf`, f16 | MIT | `f0b2fef971e83664` |
| `qwen3.gguf` | `Qwen/Qwen3-Embedding-0.6B-GGUF`, Q8_0 | Apache 2.0 | `06507c7b42688469` |
| `rr-minilm.gguf` | `sinjab/ms-marco-MiniLM-L6-v2-Q8_0-GGUF` | Apache 2.0 | `abd9981017b211e9` |
| `rr-bge.gguf` | `gpustack/bge-reranker-v2-m3-GGUF`, Q4_K_M | Apache 2.0 | `e186a244ed455b4a` |
| `lme_s.json` | dataset `xiaowu0162/longmemeval-cleaned`, S | MIT | `d6f21ea9d60a0d56` |

| Command, in this folder | Gives |
|---|---|
| `node embed-world.ts <folder> bekko-a25m header 50000` | Vectors of the synthetic set |
| `node run-rerank.ts <folder> 10000 bekko-a25m bge-m3` | Scores of a reranker |
| `node run-synthetic.ts <folder> 50000 held bekko-a25m` | The main table; `CATS=1` adds each kind of question |
| `node run-longmem.ts <folder> embed bekko-a25m round 120`, then `... score held 120 round` | LongMemEval |
| `node run-abstain.ts <folder> 50000 held bekko-a25m 0.40 1.01` | Empty blocks: no answer, small talk |
| `node run-describe.ts <folder> write`, then `... score held` | Descriptions written on arrival |
| `node run-scale.ts <folder> 50000`; `node run-faults.ts <folder> bekko-a25m 0` | Time, memory, disk; the embedder and its faults |
| `node context/run-limits.ts held`; `node context/run-faults-context.ts` | Limits for each model with their cost; the awkward cases |
| `node context/run-continuity.ts <folder> "" held` | Half a year, scored on what stands in front of the model |
| `node context/run-check.ts` | The code check of an answer |
| `node context/run-writer.ts <program> 6 4 together` | What a model keeps when it writes notes again and again |
| `node context/run-live.ts <program> 40 proposed` | The same half year with a model that answers |

`<program>` is `apple/write.swift`, built with `swiftc -O -o write write.swift`: macOS's own on-device model. The last two
ask a cloud model instead when `E8_URL`, `E8_MODEL`, `E8_KEY` and `E8_CAP` (dollars) are set, with `E8_INPUT` and
`E8_OUTPUT` as its prices for a million tokens. They stop before the call that could pass the cap.

`FROZEN.md` lists the choices as they stood before the held-out run. `results/` holds the output of that run.
