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

## What is there already

Read on `build/next` and on the branch of L14, which is in work. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| `runs.step_limit`, `runs.leg` and `steps.leg` exist; the limits of a run count the rows of the present leg; `RunPlan.inLegs` says that a limit ends a leg and not the run | `daemon/src/engine/{limits,lease,types}.ts` | Rule 1 sets `inLegs`; no column is added for it |
| `EngineSignals.nextLeg(t, runId)` raises the leg and starts the counters of steps and recoveries afresh. It throws during a pause and for a run that is being cancelled | `daemon/src/engine/signals.ts` | Rule 4 calls it in its own transaction and builds no second counter |
| At the limit the worker throws `LegEnded`, and the engine ends the run `failed` with that reason | `daemon/src/engine/lease.ts` | This is the one place that changes: rule 2 |
| The flush turn before a conversation is shortened, with its own limits | `daemon/src/runtime/compaction.ts` | The checkpoint is asked for in the same way, with other words |
| The owner's subscription as a second way of running, which is handed the conversation once as a record when a session opens | `daemon/src/runtime/claude-plan/` (L39) | Rule 3 holds for both (R-506) |
| The usual limit of a run is 1.00 dollar, or the owner's own limit for a run; what is left of the day holds at each request | `daemon/src/runtime/planner.ts` | Rule 15 |
| Every tool has a table `notYet` whose rows hold `kind`, `what` and `lane`; the executor puts the words of the row in the result | `daemon/src/tools/{types,outcome,registry}.ts` | Rule 11 is built but for `no_route`. `notyet.kinds` reads the tables that exist |
| Runs that other runs begin, with their limits and what they may spend | the branch of L14 | Rule 8 counts for a leg what L14 counts for a root |
| No `run_legs`, no checkpoint, no `run.leg` event, no `wishes` | `build/next` | The rest of this lane |

## Read first

- `08-rulings.md` R-338, R-339 (this lane), R-506, R-117 (the flush turn), R-126 (on demand), R-178 (one way of work),
  R-153 to R-157 (the mandate), R-343 points 4 and 6
- `lanes/L03-run-engine.md` rules 5, 6, 18 and the recovery table; `lanes/L05-native-agent-loop.md`, the session and
  compaction rules; `lanes/L14-bots-working-together.md` rules on limits and deadlines
- `07-contracts.md` section 11 ("Run limits", "Children at a time"), section 13.17
- `04-security.md` SEC-347, SEC-348; ST-225, ST-226
- `06-verification.md` section 4.27, OJ29 and OJ30; section 4.19, the tasks that stop

## In scope

- Legs, checkpoints, the conditions to go on, the line of progress, the wait with `limit`.
- Children counted over all legs.
- The four kinds of "not yet", the offer, the list "Wishes" and its screen row.

## Out of scope

| Do not add | Owner |
|---|---|
| A new run state, a second queue, a life cycle beside L03's | L03. A leg is a field of a run |
| A larger budget or a later deadline taken by the run itself | nobody: only the owner's word or the mandate sets them (SEC-347) |
| A model that judges progress | nobody (D40). Progress is read by code |
| Opening a lane, or promising one | the designer and the owner (R-126) |
| A way from the installation to the builders' tracker | nobody. A row of "Wishes" is shared by the owner (rule 13) |
| A long run of a child | nobody: a child is one leg (rule 8) |

## Interfaces

**Tables.** `runs` already holds `step_limit` and `leg` (R-343, point 4). New: `run_legs` (`run_id`, `leg`,
`started_at`, `ended_at`, `steps`, `ended_by`, `checkpoint_digest`, `spent_micro`). `wishes` (`id`, `day`, `kind`,
`tool`, `operation`, `lane?`, `count`, `thread_id`), content by its thread's labels.

**The checkpoint** is a message of origin `system` in the run's thread: done, next, files, child tasks, open
questions; at most 1,500 tokens; written by the flush turn (R-117) and checked by code for its five parts. A line is
kept whole or left out, never cut, and only after the whole text was read for secrets.

**Events.** `run.leg` `{ runId, leg, line, spentMicro, limitMicro, deadlineAt }`, the one line of progress and
the head of its row. `run.waits` with `needs: 'limit'` and a reason
of `budget` (something is left, too little for the next step), `budget_spent` (nothing is), `budget_closed` (the amount is
not why), `deadline`, `no_progress`, `paused` or `mandate`. The row waits for `budget` in all three.

**The answer "not yet".** `ToolResult.unsupported` carries `kind: 'not_built' | 'not_allowed' | 'needs_you' |
'no_route'`, `what` (a fixed string from the tool's own table) and `lane?`. Tool `wish` (deferred): `list`, read.
Route `GET /wishes`.

## Behaviour

| Rule | |
|---|---|
| 1 | **Who works in legs.** A run with source `owner`, and a run bound to a mandate: `RunPlanner` sets `inLegs` for these and for no other. Every other run, a child included, keeps L03's rule 6 as it is. `RunPlanner` sets `step_limit` 50 and the deadline: 8 hours by default, at most 24, from the owner's words when they name a time (rule 15), or from the mandate. |
| 2 | **At the step limit** of such a run the engine does not end it: `LegEnded` no longer makes the run `failed`. In one transaction it closes the leg in `run_legs`, and queues the flush turn. |
| 3 | **The checkpoint** is written, checked for its parts, and becomes the start of a new session, on the native loop (L05) and on the owner's subscription (L39) alike: the new session is handed the checkpoint as a record, by code. The frozen prefix is unchanged, so the cache holds. For a run that follows a taught task, the block of the owner's rules stands first in the checkpoint, set by code from the plan row and never written by a model (R-376). |
| 4 | **Going on is decided by code,** in the transaction that opens the next leg: the run's and the day's budget have room for one more leg at the worst case; the deadline has not passed; no pause and no hold; the mandate, if any, is in force; the closed leg did not end by `repeated_call` or `failure_limit`; its checkpoint's digest differs from the one before. **What a leg keeps** belongs to one day and one month: at the start of another one, and at each start of the daemon, all claims are let go and given anew in one transaction, in the order in which the legs were opened, whichever run began first. Whoever gets none waits for money at its next request, or at a start at once. How much a leg keeps is written nowhere: it is what the dearest leg before it has cost, less what its own requests have cost and what is held for them in this day and month. What a leg has cost is worked out from the bills of its requests, that for its checkpoint among them; an amount that is held counts while it is held and not after its bill. A request counts where it was reserved, and its bill never gives a later leg or day more. A run that waits for money, or whose computer the owner has, keeps nothing and takes it again in the transaction in which it goes on; one that waits for an approval keeps it. A leg that has none, from before there were reservations, gets it when a start takes the run up. Work whose money is there and which lacks only a free worker says so, and its card offers no raise. |
| 5 | **Not going on** makes the run `needs_owner` with `limit` and the reason, and one card, whose figures are drawn anew when one of them changes, with a free worker or without: how far it came, what it would take to go on, "Go on" (which the owner signs when it raises a limit) and "End the job". It never ends `failed` for a limit. The card names each limit that stands in the way, that of the task, the day and the month, and offers a raise only where one tap frees the work; that tap signs all of them, and the word to go on with them where one is missing too. Where a tap cannot do it, the card names the second step. A tap on a card never lowers a limit: when the one in force is as high or higher, nothing is signed and the work is looked at again. |
| 6 | **One line, one row.** Each leg emits `run.leg` with one sentence from the checkpoint's "done". No push for a line unless the owner asked for one. The thread shows the lines folded into one row whose head code writes: the task in the words of his request, cut to 60 characters, the leg, the time since the start, what was spent of what, and Stop. No other card exists while the work goes on. |
| 7 | **Stop** works at any step and at a boundary, as for every run. After Stop no leg starts (SEC-347). |
| 8 | **Children.** Two at a time. Six are counted for the root, over all of its legs (R-736); depth stays one. A boundary cancels no child; a waiting parent holds no lease (L14). A child is one leg: it ends at its step limit as L03's rule 6 says, and what it did not finish is in its result for the parent (R-506, point 5). |
| 9 | **A crash** resumes the run in the same leg (L03). `crash_loop` is three recoveries inside one leg. |
| 10 | **Cost shows.** The head of the row (rule 6) and the card of rule 5 say what the run has spent and its limit; usage is counted to the run and, where there is one, the mandate. |
| 11 | **The kind is set by code.** Each tool states, in its own table, why an operation is `unsupported`: the lane that will bring it (`not_built`), the rule that forbids it (`not_allowed`), the grant, sign-in or file it lacks (`needs_you`). `no_route` is set by the harness when the ladders of R-178 are used up. The model words the sentence and cannot change the kind. |
| 12 | **The offer.** After the reason the bot names the nearest thing it can do now. Where a system, a job or a skill would do the wish, it offers to build it (R-335), once. |
| 13 | **"Wishes".** Each `not_built` answer adds to a row for that tool, operation and day: no text of the owner, the thread's labels, purged with the thread. Settings shows the list with a count. Every row, and the list as a whole, offers "Share": the system's own sheet with the rows as plain text, the kind, the tool, the operation and the count, so that the owner can send it to whoever builds. That is the owner's word R-126 needs; the installation itself writes to no tracker of the builders (R-506, point 6). |
| 14 | **Nothing is promised.** The words for `not_built` come from a fixed table for each lane, with no date. |
| 15 | **What long work may spend** (R-506, point 2). The limit of a run in legs is the owner's limit for a run where one is set; otherwise five times the usual limit of a run. That limit is stored as it was signed or said. What the day has left is worked out at each request and wherever the limit is shown, and is never stored: a run that began beside another one, or late in the day, gets its room back by itself and needs no new signature. An amount of money or an hour in the owner's own message of this run ("take up to 5 dollars", "until six") sets the limit or the deadline. Of a signature for this run and such words the latest one counts, up or down, by the numbers of the events and never by a time, and a new signature is a raise or not by that one, also where Xinu Host is not heard and where a device is disowned: code parses it, the figure must stand in his words, a model's argument sets neither. No request passes the day's limit, whatever the amount says, and no deadline passes 24 hours. The first `run.leg` says the limit and the deadline. |
| 16 | **The end reaches him.** The answer of a run that worked in more than one leg, and the card of rule 5, are delivered with a push through the one place that decides when anything speaks (R-437), as an answer to his own request: only quiet hours hold it, and then it stands first in the morning card. |
| 17 | **A build is long work.** A bot that builds a system (L41) works in the legs of the owner's run; its children do bounded parts, such as writing the tests or resolving the packages. |

## Files

```
daemon/src/engine/{legs,go-on,said-limits}.ts   daemon/src/runtime/{checkpoint,not-yet}.ts   daemon/src/tools/wish/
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
| `legs.children` | integration | Six children over all legs, the seventh refused in a later leg too, two at a time; a boundary cancels none; a cancelled parent cancels all |
| `legs.cost` | integration | The reservation for a leg is made before it opens; the day's limit stops the next leg and not the step in flight; the head of the row and the wait card show the same spent and limit as the usage rows |
| `legs.both_lanes` | integration | The same boundary on the native loop and on the scripted subscription runtime: one checkpoint, a new session that holds it as a record, the run still `running`, no step twice |
| `legs.said_limits` | unit, integration | "take up to 5 dollars", "until six", "bis 18 Uhr" set the limit and the deadline; a figure that only a page, a tool result or a model's argument holds sets nothing; an amount over what the day has left is shown cut to it, is stored whole, and the first line says so; with no word the limit is five times the usual run |
| `legs.row` | integration, UI on iPhone and Mac | Five legs are one row with five lines; the head is code's and names task, leg, time, spent of limit, and Stop; no second card while the run works |
| `legs.end_push` | integration | A run of three legs ends: one push with the answer; in quiet hours none, and the answer stands first in the morning card. A run of one leg sends no push of this rule |
| `legs.child_one_leg` | integration | A child at its step limit ends with what it has; the parent goes on; a build of a system of 120 steps runs in the root's legs |
| `notyet.kinds` | unit, integration | Every tool's table has a kind for every `unsupported`; the model's text cannot change the kind; `no_route` only after the ladders (ST-226) |
| `notyet.offer`, `notyet.words` | integration, unit | After each kind the answer names one nearest thing, and offers to build once where a system, a job or a skill would do it; no row of any `notYet` table holds a date, a month or "soon" |
| `wishes.rows` | integration | A row for `not_built` only; no text of the owner; labels and purge with the thread; "Share" gives the rows as text with no word of his, and no request leaves the host for it |
| `journey.OJ29`, `journey.OJ30` | journey, the whole daemon | The hermetic parts of section 4.27, through a running daemon with a paired device over HTTP, the real store, planner, worker, executor and policy, and the scripted provider: a task of 300 steps with children, two kills and a restart, the row and its lines on the device, the push at the end; and one request for each kind of "not yet" with its offer |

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
| SEC-347 | Rules 1, 4, 5, 7 and 15: a limit comes from the owner's own words or the mandate, read by code |
| SEC-348 | Rule 13 |
| SEC-044 | Rule 8 changes the count only; a child's rights are L14's |

## Audit notes

1. Make a run raise its own deadline or budget through a tool, a checkpoint's text or a child.
2. Write a checkpoint that tells the next session it may do more.
3. Stop a run in the boundary transaction.
4. Put the owner's words into a wish through a tool's parameters.
5. Raise the limit of a run with a figure that the owner did not write: in a page, a file name, a checkpoint.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| How much a long task may spend without asking | Any time, in Settings or by saying it for one task | Five times the usual run, 5.00 dollars today; no request takes more than is left of his day |
| One real task of several hours, away from the Mac (OJ29) | At the gate of Phase 2 | That row of the gate stays open |
| His word to whoever builds, for a row of "Wishes" | When he wants a thing built | Nothing is opened, and nothing was promised |

## Defaults for open points

| Point | Default |
|---|---|
| A leg | 50 steps |
| The deadline | 8 hours; 24 at most |
| The limit of a run in legs | the owner's limit for a run, else 5 times the usual run; what is left of the day holds at each request |
| The checkpoint | 1,500 tokens |
