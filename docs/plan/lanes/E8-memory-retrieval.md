# E8. Memory retrieval bake-off

| | |
|---|---|
| Phase | 2 (a study before L12 starts; not part of the Phase 0 gate) |
| Size | M |
| Needs | L00 |
| Unblocks | L12 (recall, digest), L05 (compaction), D09, D39 |
| Code, result | `evals/memory-bakeoff/`, `evals/test/memory-bakeoff/`; this brief, with the raw tables in `evals/memory-bakeoff/results/` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Verdict

**Build the hybrid from the start.** Full text with a better query, plus the vectors of one small local model, joined
by rank, finds the right item within six for 93 percent of the held-out questions at 50,000 rows. L12 as written finds
71 percent. The difference is 17 to 27 points, far outside the noise. Starting without vectors would have been a
mistake.

**What makes the assistant forget is mostly not the search.** With L12 as planned, half a year of chats has the right
decision, promise, preference or value in front of the model in 51 percent of the cases that need it. Two changes lift
that to 84 percent for 2 percent more money: what the owner says in their own words belongs to the space and not to
one bot, and recall keeps five places for decisions, promises and preferences.

**The compaction limits of 40,000 and 90,000 are right for large models** and need a rule only for the others.

| Our design | Judgement |
|---|---|
| D09, no vectors at launch | Wrong. The paraphrase mark in L12's gate is close to unreachable by words alone |
| L12 rule 14, all terms joined with OR | Too simple. A better query gains 10 points and costs nothing |
| L12 rule 16, the hand-weighted score | No better than plain `bm25` (71 against 70 percent) |
| L12 rule 17, a closed value gives way to the fact in force | Right, keep |
| L12 rule 20, an unmarked statement stays with one bot | Wrong. It is the largest single cause of forgetting |
| L05 rule 28, 40,000 and 90,000 | Good enough for every large cloud model |
| L05, one tool result, pictures, an owner's text longer than the window | Missing |
| D39, short sessions with a digest | Right on cost. The rewritten digest is the weak part |

## Goal

Compare designs for memory retrieval by measurement and name the one to build. Then study when recall runs, what is
always loaded, how the context limit follows the model, and how to test that nothing important is lost or
contradicted.

## Questions

| # | Question | Answer |
|---|---|---|
| Q1 | Is starting without hybrid search a mistake? | Yes: 71 against 93 percent within six at 50,000 rows |
| Q2 | Which embedding model, and at what size? | Bekko A25M, 384 numbers, of which the first 128 are kept in memory. Granite 97M is the fallback |
| Q3 | Does a reranker pay? | No. It adds at most 1 point within six |
| Q4 | Does a direct lookup in the ledger pay? | Not as a search: 0 points. The ledger pays by replacing old values |
| Q5 | Can it run on the host inside the limits? | Yes, if the model is a child process that starts on use and leaves |
| Q6 | Do descriptions written on arrival pay? | Not beside vectors |
| Q7 | When should recall run? | Always, except for a bare acknowledgement. Nearness decides whether anything is shown |
| Q8 | What should always be loaded? | Preferences and standing rules first, then the newest open promises and decisions |
| Q9 | Which limits for which model? | The table under "The context rule" |
| Q10 | What most reduces contradictions? | Places kept for decisions in recall, over rows that belong to the space |

## Read first

- `03-decisions.md`: D09, D10, D39
- `lanes/L12-memory.md`: rules 13 to 20 and 29, "Gate"; `lanes/L05-native-agent-loop.md`: rules 13, 28 to 32, 35
- `08-rulings.md`: R-116, R-117; `07-contracts.md`, section 11, the rows on sessions, compaction, prefix and recall
- `06-verification.md`: sections 3, 4.5 and 4.13; `04-security.md`: SEC-101, SEC-110, SEC-113

## In scope

- Seven families of retrieval on two sets, with accuracy, speed, memory, disk and faults.
- The recall gate, the always-loaded core, the context rule, the compaction and continuity tests.

## Out of scope

- The product's code, and any edit of L12, L05, the decisions or the rulings: the designer makes those.
- A paid model call, real data of anybody, a vector database, a cloud embedding.

## Method

**Two sets.** The synthetic one is written by a seed: 540 questions, 36 in each of 15 kinds, over 5,000 to 500,000
rows of facts, messages, mails, notes, journal lines and spreadsheet rows in two spaces. The kinds are direct,
nickname, paraphrase with a name, paraphrase without a shared word, exact identifier or amount, date, changed fact,
contradiction, look-alikes in two spaces, spreadsheet row, mail, dictated English, Spanish beside English,
near-duplicates, no answer. The public one is LongMemEval (cleaned, MIT): a sample of 120 questions, each with a
history of about 250 rounds.

**Tuning and held-out.** 12 questions of each kind tune, 24 are held out; of LongMemEval 40 tune and 80 are held out.
The choices were written into `FROZEN.md` and committed, then the held-out part was run once. **Every accuracy figure
below is held-out** unless it says otherwise. Of the 360 held-out questions 336 have an answer. Intervals are 95
percent, by resampling the questions; a difference is paired.

**Machines.** Accuracy does not depend on the machine. Speed and memory were measured on the host. "Load" is its
one-minute load at that moment.

## Results: finding the right item

Synthetic set, 50,000 rows, 336 questions, share with the right item within 1, 3, 6 and 10:

| # | Option | 1 | 3 | 6 (interval) | 10 | MRR | Old value first |
|---|---|---|---|---|---|---|---|
| 1 | L12 as written | 58 | 66 | 71 (66 to 76) | 76 | .63 | 10 |
| 2a | `bm25` alone | 55 | 64 | 70 (65 to 75) | 75 | .60 | 15 |
| 2b | Better query | 68 | 77 | 81 (77 to 85) | 84 | .73 | 38 |
| 3 | Vectors alone: bge-small (384) | 54 | 66 | 72 (68 to 77) | 77 | .61 | 27 |
| 3 | Vectors alone: Granite 97M (384) | 61 | 74 | 82 (78 to 86) | 86 | .69 | 29 |
| 3 | Vectors alone: Bekko A25M (384) | 69 | 83 | 90 (87 to 93) | 92 | .77 | 31 |
| 3 | Vectors alone: Bekko A25M (128) | 61 | 76 | 84 (80 to 88) | 88 | .70 | 31 |
| 4 | L12 and Bekko by rank | 64 | 78 | 88 (84 to 91) | 92 | .73 | 15 |
| 4 | Better query and Bekko by rank | 76 | 89 | 93 (90 to 96) | 95 | .82 | 40 |
| 6 | The same, leaned, ledger first | 75 | 89 | 93 (90 to 96) | 95 | .83 | 17 |
| **7** | **The same, 128 numbers scanned, 200 compared in full** | **74** | **89** | **93 (90 to 96)** | **96** | **.82** | **17** |
| 6 | As 6 with Granite 97M | 71 | 86 | 91 (88 to 94) | 93 | .79 | 21 |
| 6 | As 6 with bge-small | 71 | 82 | 88 (85 to 92) | 91 | .78 | 25 |

"Old value first" counts the 48 changed and contradicted cases in which an outdated item stood before the right one.
The fact is shown with its date, so this is a risk and not yet an error. **No option gave an item of the other
space**, in any run: the scope is a condition of the search and not a filter after it.

What stands out, for the winner against option 1: 22 points more within six (17 to 27), 16 more at the first place (10
to 21). Against the better query alone: 12 points (8 to 16). Against vectors alone: 3 points (0.3 to 6.5), mostly
nicknames, contradictions and rows of a sheet that vectors miss. Against the same with Granite: 2 points,
inside the noise.

By kind, within six, options 1, 2b and 7:

| Kind | L12 | Better query | Winner | Kind | L12 | Better query | Winner |
|---|---|---|---|---|---|---|---|
| Direct | 63 | 96 | 100 | Two spaces | 71 | 96 | 100 |
| Nickname | 67 | 92 | 92 | Spreadsheet row | 100 | 83 | 92 |
| Paraphrase with a name | 67 | 75 | 92 | Mail | 100 | 100 | 100 |
| Paraphrase, no shared word | 0 | 0 | 42 | Dictated | 88 | 83 | 92 |
| Exact identifier | 100 | 100 | 96 | Second language | 46 | 46 | 100 |
| Date | 75 | 100 | 100 | Near-duplicate | 100 | 100 | 100 |
| Changed | 58 | 79 | 100 | Contradiction | 58 | 83 | 100 |

**The weak spot.** Among 50,000 rows the winner finds 10 of 24 paraphrases that share no word; Bekko alone finds 16.
Full text fills places with rows that share an unimportant word. On a store of 408 items the figures are 20 and 22 of
24. Keeping two of the six places for the two nearest vectors is the likely cure. It did no harm on the tuning part
and no good there either, and it was thought of after the held-out run, so it is **not proven**. L12 should try it on
its own fixture.

**LongMemEval**, 80 questions, the marked turn within 1, 3, 6, 10, then all evidence sessions within six:

| Option, one round of question and answer as the unit | 1 | 3 | 6 (interval) | 10 | All sessions |
|---|---|---|---|---|---|
| L12 as written | 56 | 80 | 89 (81 to 95) | 90 | 74 |
| `bm25` alone | 54 | 83 | 90 (82 to 96) | 94 | 84 |
| Bekko alone | 55 | 78 | 88 (80 to 95) | 91 | 83 |
| Bekko and `bm25` by rank | 50 | 83 | 93 (86 to 97) | 98 | 85 |

Here the gain of 4 points is inside the noise. People repeat their own words in long chats, and plain words do well.
The hybrid does no harm, and it earns its place on paraphrases, a second language, nicknames and dictation.

**The unit.** The owner's message alone loses the bot's half: 81 percent. A round gives 93. A whole session of the
owner's messages gives 98, but it is up to twice as long, so it fills the block. Take the round, at most 1,200
characters. A header with kind, month and subject before the embedded text gained 2 points for Granite, inside the
noise, at no cost.

**Smaller questions, 10,000 rows.** Qwen3 Embedding 0.6B in the hybrid: 93 percent, against 95 with Bekko, for 4.6
times the memory. The reranker bge-reranker-v2-m3 gains 5 points at the first place (1 to 9) and 0.6 within six, puts
the old value first more often (29 against 8 percent), and needs 140 to 200 ms and a file of 438 MB. MiniLM makes the
order worse (85 percent). Apple's own embeddings, through the helper, find 29 and 17 percent alone and pull the hybrid
down to 77 and 59
percent. They need no download, and they are no option.

**No answer.** Retrieval cannot tell that an answer is missing. With a floor of 0.40 on nearness only 4 of 24 such
questions get an empty block, since other facts about the same person are near. The line in the block, "If they do not
answer the question, say so", has to do that work, and only a model can show whether it does. The floor is worth
having for another reason: 11 of 12 messages of small talk get nothing. It costs 2 points of right items (93 to 91).

**Descriptions written on arrival**, on a sample of 408 items, 72 questions, within six:

| Written by | Full text alone | Vectors alone | Hybrid |
|---|---|---|---|
| Nobody | 46 | 97 | 94 |
| macOS's on-device model, without sight of the questions | 67 | 99 | 90 |
| By hand, 36 items, by somebody who knew the questions: an upper bound | 86 | 100 | 97 |

They help full text and add nothing certain to vectors. At 200 tokens in and 60 out, 1,000 items cost about 0.05
dollars at 0.10 and 0.50 dollars a million (Claude Haiku 5.5, GPT-6 Luna); a chat digest of 1,000 tokens about 0.14.
The on-device model takes 1 second an item on the host (load 16 to 19), so 17 minutes for 1,000, in a process of macOS
that takes about 0.8 GB and gives it back within a minute. Pictures and scans are the exception: they have no text to
search, so a description is their only way in. Write one for those, and for nothing else.

## Results: time, memory, disk

Host, load 11 to 14, processes at `nice` 19. Milliseconds at the median and the 95th percentile, without embedding the
question:

| | 5,000 rows | 50,000 rows | 500,000 rows |
|---|---|---|---|
| L12 as written | 1.6 / 2.4 | 1.8 / 4.8 | 7.5 / 32 |
| Better query | 0.2 / 1.4 | 0.3 / 4.1 | 0.8 / 34 |
| 384 floating numbers, all compared | 0.7 / 0.8 | 6.4 / 7.3 | not run |
| 128 whole numbers, then 200 in full | 0.8 / 0.9 | 3.5 / 3.8 | 31 / 47 |
| **The winner, all of it** | **1.2 / 2.6** | **4.2 / 8.2** | **47 / 81** |
| Disk: rows, full text, vectors, MB | 0.8, 0.4, 2.8 | 7.8, 5.1, 27 | 79, 46, 273 |
| Memory of the short vectors, MB | 0.6 | 6.4 | 64 |
| Building full text, seconds | 0.02 | 0.17 | 2.1 |
| Reading the short vectors at start, ms | 3 | 28 | 418 |

Adding one message to the full text takes 0.06 ms, and 4 ms more for its vector. At 500,000 rows sign bits take 24 MB
instead of 64, and at 50,000 rows they were as accurate (94 percent).

| Embedding model, child process, processor only | Cold start | One question | Resident while awake | Asleep | 10,000 items, graphics processor |
|---|---|---|---|---|---|
| bge-small | 0.1 s | 5 / 20 ms | 124 MB | 0 | 12 s |
| **Bekko A25M** | **0.4 s** | **3.5 / 5 ms** | **267 MB** | **0** | **14 s** |
| Granite 97M | 0.6 to 0.7 s | 4 / 7 ms | 279 MB | 0 | 14 s |
| Qwen3 0.6B | 0.7 to 1.0 s | 28 / 40 ms | 1,223 MB | 0 | 118 s, laptop |

**A busier machine.** The host was not measured above load 19: another study had it. On the development laptop at a
load of about 100, Bekko started in 1.0 to 2.4 seconds and answered a question in 4.8 / 33 ms, still inside its 120
ms; bge-small needed up to 418 ms and Qwen3 431 ms at the 95th percentile, so some of their answers would have come
from words alone. L12's search as written took up to 93 ms there.

The very first start of the freshly copied program took 10 seconds, probably macOS checking it. The installer should
start it once.

**Fit with the daemon.** One process, 150 MB and no child while idle all hold, because the model is not there while
idle. It starts when a message begins to arrive (typing, or the push of a new message) and ends 5 minutes after its
last use. An awake server still used about 0.02 seconds of processor time in 3 idle seconds, which is why it must go.
The first message after a pause may find it starting: recall then answers from full text after at most 120 ms.

| Fault | What recall does, host |
|---|---|
| The model file is missing | Full text after 1 ms; health names it |
| The process was killed | Full text after 1 ms, and a restart |
| The process hangs | Full text after 121 ms |
| Vectors of a few new items are missing | Those items are found by words until the background job has caught up |
| Another model or version | Its vectors get another version number; the old ones serve until the new ones are complete |

## Results: forgetting and contradiction

Two scripted half-years of chats that were not used to work the designs out: three bots, ten threads, two spaces,
switches of model, 1,895 moments at which something said earlier is needed. In about a third nobody asks for it: the
owner says "write three lines on the lease renewal" and a decision on the lease applies. Values are invented words, so
code can tell whether the right one is in front of the model. A digest or log is replaced by a writer that keeps each
line with a chance of 0.9 each time. **This measures the design and not a model's behaviour.** The
last two rows were thought of after the choices were fixed; like the others they were tried on other stories first and
then played once here.

| Design | Right thing in front (interval) | Asked for | Not asked, elsewhere | Known to another bot | Promise | Old value only | Dollars a week |
|---|---|---|---|---|---|---|---|
| Digest only, no recall | 24 (22 to 26) | 24 | 0 | 0 | 21 | 3 | 5.65 |
| As planned | 51 (48 to 53) | 63 | 4 | 19 | 39 | 8 | 5.65 |
| As planned, digests written by code | 39 (37 to 41) | 40 | 28 | 28 | 22 | 7 | 5.75 |
| Hybrid recall instead of full text | 50 (48 to 53) | 63 | 3 | 19 | 38 | 7 | 5.65 |
| Register of the thread always shown | 52 (50 to 55) | 63 | 4 | 19 | 40 | 8 | 5.89 |
| Decisions, promises, preferences belong to the space | 60 (58 to 63) | 77 | 9 | 40 | 57 | 7 | 5.64 |
| All the owner's own words belong to the space | 67 (65 to 69) | 87 | 9 | 53 | 57 | 3 | 5.64 |
| The same, ten items | 69 (67 to 71) | 87 | 16 | 56 | 60 | 3 | 5.73 |
| **The same, five of the ten kept for decisions, promises, preferences** | **84 (83 to 86)** | **87** | **75** | **76** | **83** | **3** | **5.73** |
| The same with the register too | 85 (83 to 87) | 87 | 75 | 76 | 84 | 2 | 5.98 |
| The same with preferences always loaded | 86 (84 to 87) | 87 | 80 | 78 | 83 | 3 | 5.73 |
| The same with the newest of all kinds always loaded | 88 (87 to 89) | 89 | 86 | 81 | 90 | 2 | 5.73 |

- **The cheapest mechanism against contradiction is the kept places.** Without them talk about the same subject crowds
  the decision out. A register that is always shown adds a point for 4 percent of the money.
- **Hybrid recall changes nothing here**, because each question names something the statement also names. The first
  study is the one that measures wording.
- **The writer matters.** At a chance of 0.7 instead of 0.9 the best design with the register falls from 85 to 77.
- **Never rewrite a digest from a digest.** macOS's on-device model, asked four times in a row to rewrite its notes,
  held 35 percent of 112 planted statements after the first writing. Asked only for what is new, with the lines added
  as rows, it held 59 percent. Both are too few: a small local model must not write digests.
- **With a model that answers.** macOS's on-device model got exactly what would stand in front of it at 40 of these
  moments, the same for both designs. It used the right thing in 30 percent of them as planned and in 60 percent as
  proposed. Where the right thing was in front it used it in 80 percent of the cases, both times. It is a small model
  and 40 is a small number; a strong model is still to be asked.
- **A code check of the answer** against closed values holds back 99 percent of answers that state an old value as it
  is stored, 38 percent of those that shorten it, none that do not name the person, and none of 384 right answers. It
  is cheap and safe, and it covers only the plain case.

## The context rule

The lowest of four ceilings holds (`context/rule.ts`):

1. **What fits:** the window less the output, divided by 1.1, or by 1.5 while no request has shown the real ratio.
2. **The price step:** 90 percent of the length above which the provider charges the whole request more.
3. **What models of the class still use** (from published tests, below).
4. **What costs least:** the start of a session plus the square root of 2 x price of one compaction x tokens a request
   adds / price of carrying a token. Between turns the price of carrying includes the share of messages that come
   after the cache has expired.

| Model | Between turns | Within a run | Held by | After a compaction | One tool result |
|---|---|---|---|---|---|
| Claude Opus 5.6 (1M) | 45,000 | 71,000 | cost | 18,000 | 15,000 |
| Claude Sonnet 5.6 (1M) | 45,000 | 73,000 | cost | 18,000 | 16,000 |
| GPT-6.2 Sol (1.05M, dearer above 272K) | 49,000 | 73,000 | cost | 18,000 | 16,000 |
| Gemini 3.8 Flash (1M) | 38,000 | 57,000 | cost | 18,000 | 10,000 |
| Claude Haiku 5.5 (1M, dearer above 100K) | 32,000 | 48,000 | use | 14,500 | 8,000 |
| DeepSeek V4.1 Flash (1M) | 32,000 | 48,000 | use | 14,500 | 8,000 |
| Local, about 30B, 128K | 16,000 | 24,000 | use | 6,000 | 3,000 |
| Local, 4B to 12B, 32K | does not talk | background work, 12,000 a call | use | | |

Three scripted quarters, dollars a week, and the share of values from the same thread in front of the model:

| Model | By the rule | Fixed 40,000 and 90,000 | Nearly full window |
|---|---|---|---|
| Claude Opus 5.6 | 12.29, 71 % | 12.24, 67 % | 19.55, 74 % |
| Claude Sonnet 5.6 | 6.21, 70 % | 6.18, 67 % | 9.81, 74 % |
| GPT-6.2 Sol | 4.79, 69 % | 4.83, 67 % | 6.11, 74 % |
| Gemini 3.8 Flash | 4.73, 68 % | 4.86, 67 % | 8.09, 74 % |
| Claude Haiku 5.5 | 0.46, 63 % | 0.47, 67 % | 1.78, 74 % |
| DeepSeek V4.1 Flash | 0.38, 63 % | 0.37, 67 % | 0.34, 74 % |

- **For large models the fixed limits are as good as the rule.** The cost curve is flat between them. Keep them.
- **More context costs 27 to 290 percent more and brings 3 to 11 points**, and that counts what is in front of the
  model, not what it uses. Recall brings far more for less. The exception is a model whose cached input is nearly free
  (DeepSeek): there long context is not dearer, only less well used.
- **The rule earns its place below 128K** and where a provider has a price step.
- On a 32K window the fixed rule starts at up to 24,600 tokens with a limit of 22,900, so it compacts before almost
  every turn: 66 times a week.

The awkward cases (`run-faults-context.ts`), each with at most one refused request:

| Case | What code does |
|---|---|
| A smaller model takes over between turns or inside a run | Limits are worked out again for the new model before its first request; compact, then send |
| The estimate is half or a third of the truth | The factor 1.5 and the low limits absorb it; the real ratio is stored after the first answer |
| The provider says "too long" | Remember three quarters of that size as the model's window for 7 days, compact, try again; then another model |
| One result or file larger than the window | Keep it whole as a blob; give its beginning, its end and how to read the rest |
| Thirty large results in one run | Older results of the run shrink to their beginning and end; the newest stays |
| Many pictures | The oldest become one line with a reference, until the rest fit their share |
| The owner's own text is too long | Never cut; hand it to a model that takes it, or say so |

**Sources for the third ceiling.** LOCA-bench gives the accuracy of agents as their surroundings grow: Claude Opus 4.5
falls from 96 percent at 8K to 65 at 64K and 15 at 256K, Gemini 3 Flash from 64 to 36 at 32K
(https://arxiv.org/abs/2602.07962). NoLiMa, questions without shared words: GPT-4.1 96 percent at 1K and 65 at 128K,
Gemma 3 12B 75 and 27 at 8K (https://arxiv.org/abs/2502.05167). Chroma found all of 18 models worse on full histories
than on the relevant part (https://www.trychroma.com/research/context-rot). None covers the models of this month, so
the class values are settings, to be replaced by L10's own figures. Prices and windows: Anthropic's API reference of
2026-12-10, and on 2026-12-23 https://developers.openai.com/api/docs/pricing, https://aistudio.google.com/docs/pricing
and https://api-docs.deepseek.com.

## The smaller questions

**When recall runs.** Drop most of rule 13. A search costs 8 ms and no money, so skip it only for a bare
acknowledgement, an answer to an open card, or a run without a new input. Whether anything is shown follows from
nearness: 11 of 12 messages of small talk got nothing. That removes a word list that has to guess what a message is
about.

**Whether the model searches again.** Do not force it. Going from six to ten items brings 3 points, and
`session_search` reaches 1 percent more than what is in front already. Keep `memory.search` as a tool, let it return
ten, and add to the line in the block: "Search once with other words if you need more." One further search in a turn,
then the model says that it does not know.

**What the always-loaded core holds.** In this order, within the 550 and 650 tokens it has: standing rules and
preferences, then open promises, then the newest decisions. Preferences always loaded raise the ones in front from 83
to 97 percent. Facts do not belong there: recall finds them. A line leaves when it is closed or when newer ones need
the room, by code.

**How to test compaction.** `run-writer.ts` plants facts, decisions with reasons, promises, preferences and
identifiers, lets a model write the log again and again, and counts what is still there word for word. A gate for L05:
at least 95 percent of decisions, promises and identifiers after four compactions, and 0 old values.

## The scope study

Added by the designer after the spike, when the owner asked that bots share memory "like the reference product, smart
and dynamic", and that what matters be kept without being told to. It plays seeded statements, told to one of four
bots in one space and two in another, through three designs, and compares who can read each thing with who should
(`scope/`, results in `results/scope-held.txt` and `results/keep-held.txt`). Who should is the rule of R-291 to R-293
with a writer that never errs, so the first row is the yardstick and 100 by construction. Seeds 21 and 22 served to
work the rule out; 301 to 303 were played once. 720 statements, about 2,000 later moments, intervals by resampling.
**No model takes part:** the model's one answer, what a thing is about, is a writer that is right with a given chance.

| Design | A second bot knows when it should | Sensitive, in reach of a bot that should not | Other things, in reach of a bot that should not | Told on by a consulted bot | Given on a clear need | Corrections that hold |
|---|---|---|---|---|---|---|
| L12 as first written: a phrase shares, the rest stays with one bot | 31 (26 to 36) | 24 (15 to 32) | 16 (13 to 20) | 100 | 23 (10 to 40) | 61 (54 to 68) |
| E8 as proposed above: all the owner says is shared | 100 | 98 (95 to 100) | 91 (88 to 94) | 100 | 100 | 47 (40 to 54) |
| By what it is, writer right 9 times in 10 | 93 (90 to 96) | 2 (0 to 5) | 6 (3 to 8) | 6 (1 to 12) | 93 (83 to 100) | 97 (95 to 99) |
| By what it is, writer right 7 times in 10 | 82 (78 to 86) | 4 (1 to 8) | 17 (13 to 21) | 15 (7 to 24) | 87 (73 to 97) | 86 (81 to 90) |
| By what it is, no writer at all: code alone | 100 | 30 (21 to 39) | 82 (77 to 85) | 37 (27 to 49) | 100 | 100 |

No design read a row from the other space. Without a floor on nearness a search that takes every shared word put 9.6
of 10 unrelated rows in front of a bot in every design: who knows a thing and what is shown are two questions, and the
floor of the first study answers the second.

Kept without being told to, 1,440 things said, half of them chatter. The writer notes an expected thing with the given
chance at each reading and takes chatter for something lasting with a chance of 0.1 (0.2 in the fourth row, 0.3 in
the last):

| Design | Kept without being told to | Kept when told to | Questions for each 100 things said | Chatter among 100 rows | Changes that stand beside the old value, of 100 |
|---|---|---|---|---|---|
| L12 as first written, writer 0.9 | 45 (41 to 49) | 41 (33 to 49) | 28.1 | 1 | 32 |
| Kept by itself, writer 0.9 | 98 (97 to 99) | 99 (96 to 100) | 0.5 | 16 | 0 |
| Kept by itself, writer 0.8 | 95 (94 to 97) | 95 (91 to 98) | 0.5 | 16 | 0 |
| Kept by itself, writer 0.7 | 88 (85 to 90) | 93 (88 to 97) | 0.5 | 30 | 0 |
| Kept by itself, writer 0.9 that takes chatter 3 times in 10 | 98 (97 to 99) | 99 (96 to 100) | 0.5 | 34 | 0 |

What these tables carry: the order of the designs, and what a wrong answer of the writer costs in each. What they do
not: how often a real model is right about what a thing is, how much it notes, and the shares of the set itself, which
the designer chose (a quarter of the things about the person sensitive, half the statements naming subject and
predicate themselves, one conversation in ten having read outside text). The second reading at the end of a session
is counted as independent of the first, which flatters it. L12's gate asks the same questions of the model in use.

## Proposed changes

**Taken into the plan** by R-290 to R-305, D09, D39 and D95 to D97 (CHANGES 160 to 167), with these differences: what
the owner says is placed by what it is and not shared as a whole; the always-loaded core that code fills, the check of
each answer, the limits by class of model and the two places for the nearest vectors were not taken, each for the
reason its ruling gives. The table stays as the spike wrote it.

The designer decides and edits.

| Where | Change |
|---|---|
| D09 | New title: "Memory is Markdown plus SQLite, searched by words and by vectors". Decision: FTS5 and the vectors of one small local model, joined by rank. Vectors are whole numbers in a BLOB column, scanned in process; no vector database. The model is Bekko A25M (MIT, 137 MB, GGUF), Granite 97M (Apache 2.0) the fallback. It runs as a child process that starts on use and ends 5 minutes after. Without it recall works by words. Revisit when L12's paraphrase set is under 34 of 40, or the store passes 500,000 rows |
| L12, In scope, Interfaces | Remove "the vector experiment only if". `HybridRetriever` is the one retriever; it holds `Embedder { embed(texts, signal) }`. New tables `vec` (`n`, `model`, `v`) and its short form, marked `content`: a purge deletes them with their row, and a forgotten item is excluded in the same statement |
| L12 rule 13 | Recall is skipped only for an acknowledgement, an answer to a card, or no new input. Nearness under 0.40 shows nothing, a ledger fact excepted |
| L12 rule 14 | With a known name: first what holds the full name and any other word or a synonym of the predicate, then the name alone, then all terms with `OR`. A date in the question limits the candidates unless nothing is inside. Synonyms never search alone |
| L12 rule 15 | One index over facts and chunks. 60 candidates by words, 100 by vectors, the scope a condition of both |
| L12 rule 16 | Score: sum of 1 / (60 + rank) over the two lists, times up to 1.1 for newer items (half-life one year) and down to 0.92 for a less trusted origin. The ledger's fact for the asked subject and predicate comes first |
| L12 rule 18 | Vectors get 120 of the 150 ms; then the words alone answer. `<recall unavailable/>` only when both fail |
| L12 rule 20 | A statement of the owner that passes rule 6 is applied in the space, not in the bot's scope, unless "only you" was said. The digest job finds decisions (with the reason), promises of both sides and preferences as rows of their own kind, with a date and an open or closed state |
| L12, recall block; contracts section 11 | Ten items and 900 tokens instead of six; up to five of them current decisions, open promises and preferences, searched among themselves |
| L12 rule 29, R-117 (a), D39 | The digest is put together by code from those rows and the newest journal lines. A model adds rows for what is new and never rewrites an earlier digest. The quiet time and the 1,500 tokens stay |
| L12, Gate | Paraphrase: at least 34 of 40, of which at least 10 of the 15 without a shared word. New: 0 answers wait on the embedder; recall within 50 ms at 50,000 rows on the host. New: the continuity story, at least 80 percent of needed items in front and at most 3 percent with only the old value |
| L05 rule 28 | 40,000 and 90,000 stay for models with a window of 200,000 or more. For others the limits come from `limits(model, writer, seen)`, worked out again at every change of model. A model without room to talk is offered for background work only |
| L05, new rules after 28 | The table of awkward cases above: one result, pictures, the owner's long text, older results of the same run |
| L05 rule 13 | "Too long" also stores a smaller window for that model for 7 days; the second refusal goes to the next model of the chain |
| L05 rule 30 | The log is the open rows (decisions, promises, preferences, identifiers) set by code, then what the background model adds. Its input goes in parts of at most the writer's own limit. The start shrinks with the model: about a third of its room |
| L05 rule 31 | The code-written log takes the rows first and then the owner's messages |
| L05, new rule | Before an answer goes out, code compares it with the closed values of the people it names. On a hit the model gets the fact in force and one more try |
| Verification 3 and 4.5 | "Zero child processes" stays for the idle hour, 5 minutes after the last use. The host table gains the embedder: at most 300 MB awake, gone when idle |
| E6, `dependencies.md` | llama.cpp's server (MIT, about 50 MB with its libraries) and the model file, both pinned by digest, signed with the host app, listening on a Unix socket in `run/` with mode 0600 and never on a port |

A port is also the less reliable way: one long run in this study lost its connection when the machine had no free
local address. The socket was tried and works.

## Limits of this study

- One author wrote the questions, the synonyms and the query. The held-out half guards against tuning, not against the
  author's idea of what people ask. LongMemEval is the check from outside, and there the gain is small.
- The paraphrases without a shared word are 24 questions. Their 42 percent has an interval of 24 to 61.
- The continuity figures assume what a model writes down (0.9 a line) and say nothing of what it does with what it
  sees.
- Bekko A25M is new and has one publisher. Granite is within 2 points and can take its place.
- Class limits rest on tests of older models. Batteries, watts and pictures were not measured.

**Still needs a paid model**, ready to run with a key and a cap in dollars: `context/run-live.ts` (an answer for each
moment, scored as used, old value, asked again, unknown, invented) and `context/run-writer.ts` (what a cloud model
keeps). 200 questions cost about 1.50 dollars at 2 and 10 dollars a million.

## Files

```
evals/memory-bakeoff/README.md          how to run each part, models with their digests
evals/memory-bakeoff/{world,pairs,predicates}.ts, longmem.ts       the two sets
evals/memory-bakeoff/{store,vectors,recall,embed,bench}.ts         the searches
evals/memory-bakeoff/run-*.ts           one runner for each table
evals/memory-bakeoff/context/           the rule, the awkward cases, the story, the writer and live tests
evals/memory-bakeoff/apple/             macOS's own embeddings and language model
evals/memory-bakeoff/scope/             who knows what and what is kept unasked: the rule, the set, two runners
evals/memory-bakeoff/results/           raw output of the held-out run and of the host
evals/test/memory-bakeoff/              hermetic tests
```

## Gate

| Command | Passes when |
|---|---|
| `pnpm test:area memory-bakeoff` | The sets repeat from their seed, labels hold, scopes hold, faults fall back, contexts fit |
| `pnpm lint && pnpm typecheck && pnpm check:leaks` | No finding |
