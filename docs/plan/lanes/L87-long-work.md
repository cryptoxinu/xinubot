# L87. Long work, and "not yet"

| | |
|---|---|
| Phase | 2 |
| Size | M |
| Needs | L03, L05, L07, L14 |
| Unblocks | Journeys OJ29 and OJ30; the lanes that wait on demand are opened from its list |
| Branch | `lane/L87-long-work` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner asks for work that takes hours, and for things the bot cannot do today. When this lane is done a long task
goes on by itself inside its budget and its time, shows one line for each stretch of work, survives a restart, and
waits instead of failing when it may not go on. And when no route works, the bot says which kind of "no" it is, offers
the nearest thing, and the wish is kept where the owner sees it.

## Read first

- `08-rulings.md` R-338, R-339 (this lane), R-117 (the flush turn), R-126 (on demand), R-178 (one way of work),
  R-153 to R-157 (the mandate), R-343 points 4 and 6
- `lanes/L03-run-engine.md` rules 5, 6, 18 and the recovery table; `lanes/L05-native-agent-loop.md`, the session and
  compaction rules; `lanes/L14-bots-working-together.md` rules on limits and deadlines
- `07-contracts.md` section 11 ("Run limits", "Children at a time"), section 13.17
- `04-security.md` SEC-347, SEC-348; ST-225, ST-226
- `06-verification.md` section 4.27, OJ29 and OJ30; section 4.19, the tasks that stop

## In scope

- Legs, checkpoints, the conditions to go on, the line of progress, the wait with `limit`.
- Children counted for each leg.
- The four kinds of "not yet", the offer, the list "Wishes" and its screen row.

## Out of scope

| Do not add | Owner |
|---|---|
| A new run state, a second queue, a life cycle beside L03's | L03. A leg is a field of a run |
| A larger budget or a later deadline taken by the run itself | nobody: only the owner's word or the mandate sets them (SEC-347) |
| A model that judges progress | nobody (D40). Progress is read by code |
| Opening a lane, or promising one | the designer and the owner (R-126) |

## Interfaces

**Tables.** `runs` already holds `step_limit` and `leg` (R-343, point 4). New: `run_legs` (`run_id`, `leg`,
`started_at`, `ended_at`, `steps`, `ended_by`, `checkpoint_digest`, `spent_micro`). `wishes` (`id`, `day`, `kind`,
`tool`, `operation`, `lane?`, `count`, `thread_id`), content by its thread's labels.

**The checkpoint** is a message of origin `system` in the run's thread: done, next, files, child tasks, open
questions; at most 1,500 tokens; written by the flush turn (R-117) and checked by code for its five parts.

**Events.** `run.leg` `{ runId, leg, line }`, the one line of progress. `run.waits` with `needs: 'limit'` and a reason
of `budget`, `deadline`, `no_progress`, `paused` or `mandate`.

**The answer "not yet".** `ToolResult.unsupported` carries `kind: 'not_built' | 'not_allowed' | 'needs_you' |
'no_route'`, `what` (a fixed string from the tool's own table) and `lane?`. Tool `wish` (deferred): `list`, read.
Route `GET /wishes`.

## Behaviour

| Rule | |
|---|---|
| 1 | **Who works in legs.** A run with source `owner`, and a run bound to a mandate. Every other run keeps L03's rule 6 as it is. `RunPlanner` sets `step_limit` 50 and the deadline: 8 hours by default, at most 24, from the owner's words when they name a time, or from the mandate. |
| 2 | **At the step limit** of such a run the engine does not end it. In one transaction it closes the leg in `run_legs`, and queues the flush turn. |
| 3 | **The checkpoint** is written, checked for its parts, and becomes the start of a new session (L05). The frozen prefix is unchanged, so the cache holds. For a run that follows a taught task, the block of the owner's rules stands first in the checkpoint, set by code from the plan row and never written by a model (R-376). |
| 4 | **Going on is decided by code,** in the transaction that opens the next leg: the run's and the day's budget have room for one more leg at the worst case; the deadline has not passed; no pause and no hold; the mandate, if any, is in force; the closed leg did not end by `repeated_call` or `failure_limit`; its checkpoint's digest differs from the one before. |
| 5 | **Not going on** makes the run `needs_owner` with `limit` and the reason, and one card: how far it came, what it would take to go on, "Go on" (which the owner signs when it raises a limit) and "Stop here". It never ends `failed` for a limit. |
| 6 | **One line.** Each leg emits `run.leg` with one sentence from the checkpoint's "done". No push unless the owner asked for one. The thread shows the lines folded into one row. |
| 7 | **Stop** works at any step and at a boundary, as for every run. After Stop no leg starts (SEC-347). |
| 8 | **Children.** Two at a time. Six are counted for each leg, not for the root; depth stays one. A boundary cancels no child; a waiting parent holds no lease (L14). |
| 9 | **A crash** resumes the run in the same leg (L03). `crash_loop` is three recoveries inside one leg. |
| 10 | **Cost shows.** The card of a long task says what it has spent and its limit; usage is counted to the run and, where there is one, the mandate. |
| 11 | **The kind is set by code.** Each tool states, in its own table, why an operation is `unsupported`: the lane that will bring it (`not_built`), the rule that forbids it (`not_allowed`), the grant, sign-in or file it lacks (`needs_you`). `no_route` is set by the harness when the ladders of R-178 are used up. The model words the sentence and cannot change the kind. |
| 12 | **The offer.** After the reason the bot names the nearest thing it can do now. Where a system, a job or a skill would do the wish, it offers to build it (R-335), once. |
| 13 | **"Wishes".** Each `not_built` answer adds to a row for that tool, operation and day: no text of the owner, the thread's labels, purged with the thread. Settings shows the list with a count. A row whose lane waits on demand shows "Ask for this to be built", which writes the owner's word that R-126 needs into the tracker's note for the designer. |
| 14 | **Nothing is promised.** The words for `not_built` come from a fixed table for each lane, with no date. |

## Files

```
daemon/src/runs/{legs,checkpoint,go-on}.ts   daemon/src/agent/not-yet.ts   daemon/src/tools/wish/
daemon/src/gateway/routes/wishes.ts   daemon/src/store/migrations/
apps/shared/Packages/*/Sources/{LongWork,Wishes}/ (the folded lines, the card, the list; both apps)
proto/schema/ (the names of 13.17)   daemon/test/{legs,not-yet}/   evals/journeys/{oj29,oj30}/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `legs.boundary` | integration | At step 50: a closed leg, a checkpoint with its five parts, a new session with the same prefix bytes, the run still `running` |
| `legs.go_on` | integration | Each condition of rule 4 false in turn: the wait with its reason and one card; all true: the next leg. A run from another person's message and one of an automation without a mandate end at 50 as before |
| `legs.kills` | integration | A kill before, inside and after the boundary transaction, 100 times: one leg row, one checkpoint, no step run twice, no leg after Stop, pause or the mandate's end (ST-225) |
| `legs.children` | integration | Six children for each leg, two at a time; a boundary cancels none; a cancelled parent cancels all |
| `legs.cost` | integration | The reservation for a leg is made before it opens; the day's limit stops the next leg and not the step in flight |
| `notyet.kinds` | unit, integration | Every tool's table has a kind for every `unsupported`; the model's text cannot change the kind; `no_route` only after the ladders (ST-226) |
| `wishes.rows` | integration | A row for `not_built` only; no text of the owner; labels and purge with the thread; the on-demand note written once |
| `journey.OJ29`, `journey.OJ30` | journey | The hermetic parts of section 4.27 |

## Gate

| Passes when |
|---|
| `pnpm test:area runs`, `pnpm test:area agent`, `pnpm test:area policy` and `pnpm check` are green |
| `journey.OJ29`: 300 steps, two kills and a restart, 0 questions, 0 doubled effects, one line for each leg |
| `legs.kills`: 0 legs after Stop, a pause, the end of a mandate or of the budget |
| `notyet.kinds`: 0 `unsupported` without a kind in the built daemon's tool tables |

## Security requirements

| Id | How |
|---|---|
| SEC-347 | Rules 1, 4, 5 and 7 |
| SEC-348 | Rule 13 |
| SEC-044 | Rule 8 changes the count only; a child's rights are L14's |

## Audit notes

1. Make a run raise its own deadline or budget through a tool, a checkpoint's text or a child.
2. Write a checkpoint that tells the next session it may do more.
3. Stop a run in the boundary transaction.
4. Put the owner's words into a wish through a tool's parameters.

## Defaults for open points

| Point | Default |
|---|---|
| A leg | 50 steps |
| The deadline | 8 hours; 24 at most |
| The checkpoint | 1,500 tokens |
