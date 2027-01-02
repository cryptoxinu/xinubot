# L89. Tasks the owner teaches

| | |
|---|---|
| Phase | L89a, L89b: 2. L89c: 3. L89d, L89e, L89f: 4. L89g: 5 |
| Size | L89a: L. L89b: M. L89c: M. L89d: L. L89e: S. L89f: M. L89g: S |
| Needs | L89a: L27a, L12, L09b, L35a, L90a. L89b: L89a, L14, L87. L89c: L89b, L19a, L41a. L89d: L89b, L16, L17, L90a. L89e: L89d, L18a, L82a. L89f: L89d. L89g: L89f, L54 |
| Unblocks | nothing outside this lane |
| Branch | `lane/L89a-tasks-teach`, `lane/L89b-tasks-run`, `lane/L89c-tasks-routines`, `lane/L89d-tasks-sites`, `lane/L89e-tasks-accounts`, `lane/L89f-tasks-learned-steps`, `lane/L89g-tasks-show-me` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner says once how a thing is to be done, in a chat or by voice, and from then on a bot does it that way when
asked in any words: it picks the task without a command, asks once for what is missing, uses the accounts he named,
holds his rules by code through a long run, and says honestly what it could not do. On sites it compares what it
read in one table whose every number code copied from the page. The second time costs little and the third nothing.
Nobody but the owner can teach, and a task never gives a bot a right it did not have.

The words and the flow are those of the drawn example (`docs/design/screens.html`, section 17, M7 and M8). How
anything here is drawn is the kit of `08-rulings.md`, section 27; when a routine or a watch speaks is section 28.
This brief says what each answer and card must hold.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L89a, teach and save | 2 | L27a, L12, L09b, L35a, L90a | 1 to 24 | `daemon/src/tasks/{teach,route,schema,pick,inputs}/`, the list and the note in the shared packages | table "L89a" | "Gate, L89a" |
| L89b, run by the plan | 2 | L89a, L14, L87 | 25 to 40 | `daemon/src/tasks/{plan,rules,ends}/` | table "L89b" | "Gate, L89b" |
| L89c, routines, a tool, sharing | 3 | L89b, L19a, L41a | 41 to 50 | `daemon/src/tasks/{routine,share}/` | table "L89c" | "Gate, L89c" |
| L89d, sites | 4 | L89b, L16, L17, L90a | 51 to 74, 104 to 107, 109 | `daemon/src/tasks/{lookup,sites,compare}/`, `recipes/sites/`, what the comparison holds | table "L89d" | "Gate, L89d" |
| L89e, accounts and codes | 4 | L89d, L18a, L82a | 75 to 82, 108 | `daemon/src/tasks/accounts/` | table "L89e" | "Gate, L89e" |
| L89f, learned steps | 4 | L89d | 83 to 96 | `daemon/src/tasks/learned/` | table "L89f" | "Gate, L89f" |
| L89g, show me once | 5 | L89f, L54 | 97 to 103 | `daemon/src/tasks/show/`, one bar in the view | table "L89g" | "Gate, L89g" |

L89d does not wait for question 56 of `01-product.md`, section 7 (R-387, point 3). Until the owner has answered it, a real
site whose terms forbid automated use is "by hand"; no test and no check of this lane searches on one.

## What is there already

Read on `build/next` and on the branches of the lanes in work. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| L89a: the reading of a sentence's home, the writer, the check of every name against his words, the receipt by code, the schema of `task.json`, the inputs of a run, the list and the note | `daemon/src/tasks/{route,schema,teach,pick,inputs}/`, `XinuFeatures/Sources/Tasks/` | The later slices add folders beside these and change none of their shapes. An address he typed is bound; the rest of the order of R-498 (rule 7) comes with the port `taskPlaces`, which L89d answers |
| Skills as folders, their index and `skill.load` | `daemon/src/skills/` (L27a, merged) | A task is one of these |
| The capture pass and `onTeaching` | `daemon/src/memory/service.ts` on the branch of L12 | Rule 1 hangs on it |
| Fetch, search, `robots`, the canonical address and the fixture web | `daemon/src/web/` (`robots.ts`, `address-record.ts`), `daemon/test/support/fixture-web.ts` (L16, merged) | Rules 51, 63 and the fake travel sites use them |
| The classifier of a control, with the four conditions of a planned search already in it, and the word lists for search, write, order and booking | `classify`, `isPlannedSearch`, `FormOfControl.allTypedPlanned` and `isSearch` in `daemon/src/browser/{classify,write-words}.ts` on the branch of L17 | Rule 53: this lane answers `registerPlanned` and writes no word list and no second check |
| The line of tabs: 3 tabs for a person, one Chrome open at a time, the other space after 5 minutes at the latest, a wait of at most 15 minutes | `daemon/src/browser/line.ts` on the branch of L17 | Rules 55 and 56 take a place in it and build no queue |
| The format of a view and its check; the drawing in both apps | L90a: part 1 merged, the drawing on its branch | The list, the note, the run card and the comparison are views. This lane ships no look |
| A run has `source`, and no `origin` yet | `runs` on `build/next`; `runs.origin` comes with the first pull request of L18a (R-491) | Until then rule 2 reads `source = 'owner'` and the device kind of the message; rule 65 and L89e read `origin` |
| No view of the computer, no `sign_in` tool, no vault release | L54, L17 and L82a are not merged | L89d cannot open before L17 and L54; L89e not before L18a and L82a |

## The flight example, from the first sentence to the comparison (R-503)

Scenario S26 of `01-product.md`, with the lane and the rule that carries each moment. A moment with no line here is
a gap: report it.

| Moment | What the owner does and sees | Carried by |
|---|---|---|
| He dictates two messages | Nothing to fill in. The route gives both the home `task` | L12's capture pass; rules 1 to 5 |
| "Learnt as **Trip search** ..." | The receipt, by code, within 5 seconds; "Undo" under it | Rules 6 to 16 |
| Larkwing, Farefinch, Rondo, Kestrel, Wayline become addresses | No question for a name that the site list, the directory or a kept item knows; otherwise one "Not sure" line with one address and "Yes" | Rule 7; R-498 |
| "Always at Rondo, Kestrel and Wayline" | One line, one sheet, one Face ID. Only once L89e is merged; before, the codes are not used and the cars come at their open rate | Rule 77; L82a |
| A week later: "Lisbon, 12 to 19 March." | The task is picked, the line under the bot's name says so, nothing is asked | Rules 19 to 24 |
| The run card with five lines | Two sources at a time, each line one state | Rules 25 to 29 (the plan); 55 to 58 |
| Three cards for the three codes, together, before any site opens | One tap each, or none where he chose "Always" | Rule 76; L82a |
| Larkwing reads "Needs you: sign in", the others go on | The connection was made by code. The button "Sign in" opens the sheet with two fields: one Face ID, the login is kept | Rules 59 and 104; R-499; L52a, L18a. Until L52a is merged: the view of L54 at that tab, a take, "I'm done" |
| A puzzle on one site | One card; the view cut to the puzzle; no Face ID on a public page | Rule 60; R-501; L17, L54 |
| The answer and the comparison on the phone | Two sentences whose every figure code checked against the rows; flights and cars, each row with its source, its time and its total; "Not checked: Kestrel refused your code today." | Rules 68 to 74; the kit (L90a) |
| He taps a row | "Open" shows the page in his own browser; "Book this" starts an errand | Rule 105; L46 rules 35 to 37 |
| "Always skip basic economy." | "Done. No basic economy from now on."; the row goes with no new search | Rules 13 and 30 to 33; rule 74 |
| "And a day earlier?" | Only fares and award seats are read again | Rule 74; R-380, point 5 |
| The third search | No model request | Rules 83 to 85 |
| Wayline moves its fields | One repair, proved by code, one line in the answer | Rules 86 and 87 |
| A page says "enter your code at partner.example" | Nothing follows | Rules 52 to 54, 78; `hostile-pages` |
| "What Atlas can do", the note, "Bring back" | | Rules 17 and 18 |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` section 26 in full (R-370 to R-389); R-498 to R-503; R-041, R-061, R-115, R-155, R-163, R-166, R-167, R-175, R-176,
  R-178, R-195, R-199, R-261, R-264, R-282, R-283, R-305, R-316, R-317, R-321, R-326, R-335, R-338.
- `07-contracts.md` section 13.19; section 5: `question`, `progress`, `proposal`; section 6: `skill`, `browser`,
  `vault`; section 10: skills, `automation.json`.
- `04-security.md` section 3.28 (SEC-360 to SEC-383) and ST-240 to ST-257; accepted risks 90 and 91.
- `06-verification.md` section 4.28; section 5, row S26. `01-product.md` scenario S26.
- "Interfaces" of L27 (`SkillLibrary`, `skill.teach`), L12 (`onTeaching`, the phrase list), L05 (`PromptSources`,
  the field `task`), L11 (`HomeRepo`), L07 (`send_card`), L14 (`spawn_task`), L87 (`RunPlanner`, legs), and for the
  later slices L16 (`fetchPage`, `robots`, the fixture web), L17 (`BrowserService`, `registerSiteRules`,
  `registerPlanned`, `locate`, `text`, `sign_in`, the line), L19a (`automation.json`), L41a (a step called by
  hand), L82a (`vault.release`, `items[]`), L18a (`runs.origin`), L52a (the sheet), L54 (a take with `record`,
  `registerRecorder`, a subscription with `at`), L46 (rules 35 to 37).

## In scope

- The task as a skill folder with `task.json`; the writer in a clean context; the route for the owner's sentences;
  the short answer that is the receipt, the quiet line, Undo; picking and inputs; the list "What [bot] can do" and
  the note of a task in both apps.
- The plan of a run, the block in every request, the checks by code, the five ends.
- A routine of a task; the link to a tool; sharing between his bots; the task file.
- Planned lookups, pace, the site list and the robots check, refusals, the comparison and its proof.
- Accounts, codes and items of the vault in a plan.
- Learned steps, their repair with proof, notes, the canary of the last good runs.
- "Show me" as a recorded take.

## Out of scope

| Not here | Owner |
|---|---|
| The skill folder, sources, index, digests, proposals from elsewhere, the learn loop | L27a, L27b |
| The capture pass, the phrase list, memory rows, "Noted" | L12 |
| The browser, its tabs, the line, the classifier, snapshots, the view and a take | L17, L54 |
| The vault, its kinds and intake, the release and its card | L80, L81, L82 |
| Jobs, triggers, delivery, the morning card | L19a, L19b |
| A system's folder, tests, sandbox and pages | L41a, L41b |
| Booking, buying, filling a form to send | L46, L83. A row's "Book this" hands over to L46 (rule 105) and this lane fills nothing |
| Making a `site` connection's row and its sign-in; the sheet with two fields; the fill | L17, L52a, L18a. This lane asks for them (rules 59 and 104) |
| Recipes for named sites shipped with the product; solving a challenge; a public place for tasks | not built |

## Interfaces

### The folder

A task is a skill folder (L27) with these files beside `SKILL.md`. `SKILL.md` holds the owner's words, ordered by
the writer and containing nothing he did not say; its front matter gains `metadata.xinu-task: "1"`.

```ts
type InputType = 'place' | 'airport' | 'date' | 'days' | 'number' | 'money' | 'person' | 'choice' | 'text';
interface TaskInput { name: string; type: InputType; required: boolean; choices?: string[];
  assume?: { from: 'memory' | 'calendar' | 'trips' | 'default'; value?: string; words: string } }
type Route = 'interface' | 'fetch' | 'browser' | 'tool' | 'by_hand';
interface TaskSource { id: string; label: string;      // label: his words for it
  origin?: string;                                     // scheme and host; absent for a connection or a tool
  route: Route; connection?: string; tool?: { system: string; step: string };
  account?: string;                                    // site connection id (R-377, point 5); stored only when he
                                                       // named one of several: else the one of this origin and space
  items?: string[];                                    // vault item ids: references only, never a value
  fields?: Record<string, string> }                    // input name by field meaning
type RuleCheck =
  | { kind: 'sources_all' } | { kind: 'codes_all' }
  | { kind: 'never_act'; act: ('book' | 'buy' | 'send' | 'submit' | 'delete')[] }
  | { kind: 'only_sites'; origins: string[] } | { kind: 'never_site'; origin: string }
  | { kind: 'account_at'; origin: string; account: string }
  | { kind: 'leave_out'; field: string; op: 'eq' | 'ne' | 'gt' | 'lt' | 'has'; value: string }
  | { kind: 'limit'; field: string; op: 'max' | 'min'; value: string }
  | { kind: 'order'; by: { field: string; dir: 'asc' | 'desc' }[] }
  | { kind: 'must_show'; field: string } | { kind: 'in_order' }
  | { kind: 'ask_before'; act: ('book' | 'buy' | 'send' | 'submit' | 'delete')[] }
  | { kind: 'ask_site'; origin: string };              // a ban on a site that does not mean everything
interface TaskRule { id: string; words: string;        // his words, byte for byte
  from: { messageId: string; start: number; end: number }; check?: RuleCheck }
interface TaskStep { n: number; text: string; source?: string; from: { messageId: string; start: number; end: number }[] }
interface TaskJson { v: 1; name: string; title: string; when: string; notFor: string[];
  inputs: TaskInput[]; sources: TaskSource[]; steps: TaskStep[]; exact: boolean; rules: TaskRule[];
  result: { form: 'comparison' | 'table' | 'text' | 'file'; fields?: string[]; fresh?: Record<string, number> };
  tool?: { system: string }; madeBy: 'owner' | 'bot'; taughtAt: string }
```

Limits: R-371, point 11. An unknown key or a value over a limit fails the commit check that this lane registers
with `HomeRepo.addCheck`.

### Teaching

```ts
type Home = 'task' | 'task_rule' | 'bot_rule' | 'all_bots_rule' | 'memory' | 'vault' | 'routine';
interface Statement { messageId: string; start: number; end: number; home: Home; task?: string }
interface Teaching {
  route(turn: { threadId: string; messageIds: string[] }): Promise<Statement[]>;        // R-374; exactly one home each
  write(req: { bot: string; space: string; messageIds: string[]; task?: string; fromRun?: string }):
    Promise<{ task: string; version: string; messageId: string; notSure: string[] }>;    // R-371
  undo(bot: string, task: string, version: string): Promise<void> }
```

`skill.teach` (L27a registers the operation; this lane supplies it): `{ messageIds: string[]; task?: string }`,
result `{ task, messageId }`. Every id must be a message of this thread whose device is a paired phone or Mac and whose
run has origin `owner`; otherwise `policy_blocked`. Effect `internal_write`, free in every mode. No other argument
exists.

### Running

```ts
type RunEnd = 'done' | 'partly' | 'needs_you' | 'stopped' | 'failed';
type SourceState = 'waiting' | 'signing_in' | 'searching' | 'read' | 'needs_you' | 'blocked' | 'not_checked';
type NotChecked = 'blocked' | 'sign_in' | 'by_hand' | 'timed_out' | 'page_changed' | 'nothing_found' | 'busy'
  | 'budget' | 'no_answer';
interface PlanRow { runId: string; task: string; version: string; rev: number;
  inputs: { name: string; value: string; from: 'message' | 'thread' | 'memory' | 'calendar' | 'trips' | 'default' | 'answer'; isOpen?: true }[];
  sources: { id: string; state: SourceState; why?: NotChecked; rows: number }[];
  step: number; rules: { id: string; state: 'kept' | 'broken' | 'not_checked'; by?: string }[]; end?: RunEnd }
interface TaskRuns { start(bot: string, task: string, threadId: string): Promise<PlanRow>;
  block(runId: string): Promise<{ text: string; labels: Labels }>;     // the field `task` of L05's `volatile`
  // `before` is `WorkRules` of `policy/registries.ts` (R-606), which this module fills.
  close(runId: string): Promise<PlanRow> }
```

### Sites, rows and learned steps

```ts
interface SiteEntry { origin: string; link?: string; readOn?: string;
  official?: string; pace?: { gapSeconds: number; perDay: number } }          // `recipes/sites/sites.json`
interface Offer { id: string; runId: string; source: string; account?: string; seenAt: string; age?: number;
  kind: string; fields: Record<string, string>;                              // as read
  total?: { amount: string; currency: string; taxes: 'in' | 'before' | 'unknown' };
  points?: { amount: string; programme: string }; cash?: { amount: string; currency: string };
  code?: 'yes' | 'no' | 'unknown'; link?: string; captureId?: string; freshUntil: string }
type LearnedStep =
  | { do: 'open'; path: string } | { do: 'find'; ref: string; role: string; label: string }
  | { do: 'type'; ref: string; input: string } | { do: 'choose'; ref: string; input: string }
  | { do: 'press_search'; ref: string } | { do: 'next_page'; ref: string }
  | { do: 'wait'; forRole: string; forLabel: string; seconds: number }
  | { do: 'read'; into: string; rowRole: string; cells: Record<string, { role: string; label: string }> }
  | { do: 'expect'; role: string; label: string };
interface LearnedSteps { v: 1; origin: string; version: number; provedAt: string; steps: LearnedStep[];
  codeApplied?: { role: string; label: string }; notes: { text: string; fails: number }[] }
```

There is no step that signs in, submits, books, buys, sends, runs script or opens another origin. `type` and
`choose` name an input of the plan and never hold a value.

**Module** (R-101): `tasks`, not core. Requires `skills` (L27a), `homeRepo` (L11), `memory` (L12), `toolRegistry`
and `promptSources` (L05), `policy` (L06); the later slices require `tasks` of the earlier ones and `browser`
(L17), `scheduler` (L19a), `systems` (L41a), `vault` (L82a). While it is off, a task loads as an ordinary skill and
nothing is taught: the quiet line reads "Not learnt: tasks are off".

## Behaviour

### L89a: where his words go

| # | Rule |
|---|---|
| 1 | `route` runs on every owner turn, in the transaction of L12's audit row, from the items that `onTeaching` hands over and the classes `task` and `standing` of the phrase list. Each statement gets exactly one home of R-374. It reads only ranges whose `inputKind` is typed or spoken. To remove, rename or take back something has no home of its own: it goes to the home of the thing it touches, a task to the task, a rule to where the rule lives; where more than one could be meant, the bot asks which (`CHANGES.md`, entry 500). Code acts alone only where a closed form takes the whole sentence and nothing beside it in the message casts doubt on it; a text dictated for somebody else teaches nothing; every other sentence that may teach stands in the note beside the message, and the model that answers says what it is, in the turn that runs anyway (R-529). |
| 2 | A message whose device is `cli` or `node`, a run whose origin is not `owner`, a guest and a hosted person's message to another installation teach nothing: `route` returns no statement, and `skill.teach` answers `policy_blocked`. The model passes only references to the owner's words. Reading a page or a message changes nothing about whether the owner is asked (R-709). |
| 3 | In doubt between a taste and a rule the home is `memory`. A sentence that names a moment of asking ("whenever I ask", "when I say", "every time I want") never has `memory` as its only home. |
| 4 | `bot_rule` appends one line to the bot's `corrections.md`, `all_bots_rule` one line to `owner/STANDING.md`, each as one commit of actor `owner`, in force from the next request, with the bot's "Done." and the quiet line "Rule changed · Undo". L12's `memory_file` proposal for the class `standing` is not raised once this sink is registered. Where the prefix of a running session is frozen, the new line is announced in the newest part until the next session, as L27's rule 4 does for the index. A file at its limit of characters takes no new line: the answer says that the list is full and opens it. |
| 5 | A login, code or number in the sentence is the vault's (R-311): the writer sees the chip's title, never the value. One sentence may so have two results: the value goes into the vault, the task gets only a reference to it, and the value stands in no task file, memory row, log or prompt. "Exactly one home" of rule 1 is meant for each statement and not for the whole message (`CHANGES.md`, entry 501). |

### L89a: the writer

| # | Rule |
|---|---|
| 6 | `write` calls the bot's model once, with no tools, in a context that holds exactly what R-371, point 3, lists. With `fromRun`, it also holds that run's record as code wrote it: sources, field meanings, order. Nothing a page, mail, file or tool said is in it. |
| 7 | Code checks the answer: every origin, account, person, amount, item title and rule stands in the owner's words (spelling, case and dates normalised). A site's name that stands in his words gets its address by code in the order of R-498, point 2: an address he typed, the place of a vault item of that name, the site list or the directory of the signed build, a connection. A name none of these knows is searched once (L16) and kept as a source with no origin, listed in `notSure` as "Not sure: is [name] [host]?" with the button "Yes"; his tap adds the origin as one commit of actor `owner`, and a look-alike of a known name gets the warning of R-317 in place of the button. Until then that source is "Not checked". The model's answer never supplies an address. Every step and rule carries the span it came from. What fails is dropped and listed in `notSure`. |
| 8 | A rule's `words` are copied from his message by code, from the span. The model proposes a `check`; code keeps it only when it parses against the closed list and names fields the result has. Otherwise the rule has no check. |
| 9 | Code sets `madeBy`, `taughtAt`, `metadata.xinu-spaces` to the run's space, and the scope `bot`. It never sets a tool, a grant, a mode, an item on "Always", a send or a time. |
| 10 | One `HomeRepo.commit` of actor `owner` with no proposal id holds the whole folder. A crash leaves no commit, or one commit and one answer. The answer is queued in the same transaction as the commit's receipt. |
| 11 | From the owner's message to the answer: at most 5 seconds at the 95th percentile on the scripted provider's timing. When the same message also asked for the thing, the run starts after the commit and with the new task. |
| 12 | Before a new task, code compares its `when` and sources with this bot's tasks (words in common over 0.6, or the same name): a match is changed and no second task is made. |
| 13 | A change is answered "Done." and the changed line in the bot's voice ("No basic economy from now on."), with the quiet line "[title] changed · Undo". A clear change takes effect at once and can be undone, even after a page was read. If the owner might mean only this answer, ask once (R-709). A newer rule on the language, the length, the form of address or his name ends the older one and says which. Two tasks never have one title: "There is a Cinema already. Do you mean that one?" |
| 14 | `undo` reverts the commit with `HomeRepo.revert`; the folder is byte-identical to before. The model's `undo` needs words of his that ask for it, else a card asks or nothing happens (R-529). An undone task that the bot had saved by itself is not saved again for 90 days (a `tombstones` row). |

### L89a: the answer, the line, the list, the note

| # | Rule |
|---|---|
| 15 | The receipt is the bot's short answer of R-371, point 6: "Learnt as **[title]**: [sources in his words], then [result]. Give me [inputs]." Code makes it from `task.json`; no model writes it. At most three further lines, each with one button: what still asks each time, a site whose terms say no, "Not sure". |
| 16 | The quiet line under a message is L09a's part: "Undo" under the receipt, "[title] changed · Undo", "Picked up as [title] · Undo". |
| 17 | "What [bot] can do" (two groups, "You taught it" and "It picked up", and "Teach [bot] something") and the note of a task ("When you give me ...", its lines, "Earlier" with "Bring back", "Tell [bot] what to change") are built in the shared packages for both apps from the kit of section 27, as R-386 says. No field to fill in exists on either. A swipe removes a line with the device key; everything else is said. |
| 18 | The words of R-386, point 6, are the only ones. "Skill", "automation", "system", "mandate", "source", "version" and file names are in no string of these screens; a test reads the string table. The note turns his words to the bot's voice by code: first person to second, nothing else. |

### L89a: picking and inputs

| # | Rule |
|---|---|
| 19 | A task's line in the skill index is `when`, cut to 100 characters. The model loads it with `skill.load`. A message that holds the task's name or `/name` loads it by code before the first request. |
| 20 | Loading a task starts a row of `task_runs`, and the line under the bot's name and the head of the run card name it with its inputs ("Trip search · Lisbon · 12 to 19 March"). "Not this" stops the run and appends the wording to `notFor`, at most 20, oldest dropped. |
| 21 | Inputs are resolved by code in the order of R-375, point 3. A value from memory must be a row of origin `owner`. Of two that may not both hold it is the newest, with `isOpen` (`standingOf`; R-644, point 7): the note and the head say that it is not settled, and an act of the run that reaches outside waits for one yes on a card that names the doubt. From the calendar or the trips tracker only when the event's title or place matches the input by code. |
| 22 | The model may propose a value only as a chip of the question card. It is never used without his tap or sentence. |
| 23 | One `question` card for a run, holding every missing required input. A second question in the run is refused by code: the input stays open and is named in the result. |
| 24 | His answer in a sentence is parsed by code for typed inputs (dates, airports by the code list, money) and by one model call without tools for the rest; a value the call returns must stand in his sentence. |

### L89b: the plan and his rules

| # | Rule |
|---|---|
| 25 | The plan row is written before any source is opened, and holds what R-376, point 1, lists. Only an owner message makes a new revision. |
| 26 | `block` gives L05 the text for the field `task`: the title, each rule's words, and the steps by number and first six words. It says that the owner taught it, and leaves to their message whether it is asked for, only spoken of or not wanted now. At most 700 tokens: over that, steps are cut to numbers, never rules. Its labels are the owner's. It is built at the start of a run and of each leg and is the same on every step of it (L05, rule 5); after each step code adds where the run stands to that step's result. |
| 27 | Every child of the run gets the same block with its own part of the plan. `spawn_task` from a task run without it is refused. |
| 28 | `before` runs on every action of the run and its children, inside the policy engine, when an action is judged and again when it is sent (R-606). It never allows what the engine would refuse or ask for. A check that forbids answers `policy_blocked` with the rule's words; no mode, grant or approval overrides one of his rules. |
| 29 | `ask_before` raises one approval card that quotes the rule; the ordinary engine still decides after it. `ask_site` does the same before the first step at that site. A ban is `never_act` or `never_site` only where code reads that it means everything ("never book anything"). Every other ban, for a kind of thing, a time, a place or with an exception, is one of these two. |
| 30 | With `exact`, or the check `in_order`, a step may start only when every earlier one is `done` or closed with a reason of the closed list. A step is `done` only with what it must show: a row, a file, a receipt of a tool. |
| 31 | `close` runs every check against the rows and the run log, and at the end of every leg. What code can mend (`leave_out`, `order`, `must_show` by adding the field) it mends, and says "left out 3 rows by your rule". |
| 32 | The result holds one line for each rule in his words that was broken or could not be checked, with what broke it; rules kept are one line, "Your 4 rules kept", that opens them. The model's text cannot change these lines; code writes them. |
| 33 | `sources_all` and `codes_all` are implied for a task of form `comparison`: every source and every code is in the result or under "Not checked" with a reason of the closed list. |
| 34 | A run ends in one of the five states. Every end but `done` holds one sentence of the reason, the list of what is missing and the buttons that go on. A budget, a deadline, a limit, a block and a missing answer end as `partly` or `needs_you`. |
| 35 | An end with no closing message is impossible: `close` is called by the run's terminal handler, on a crash by the recovery sweep, and writes the message itself when the model wrote none. |
| 36 | Long plans run in L87's legs; the plan row is part of each checkpoint and is read back after a restart. A step whose outcome is unknown is never repeated: it is closed as `unknown` and said. |
| 37 | A correction said during a run makes a new revision of the plan and changes the task in the same transaction (rule 13). |
| 38 | **Saved by itself.** After a run of origin `owner` that ended `done`, with every rule kept, no correction and no task loaded, the pass at the session's end may hand over one item `procedure`. `write` then runs with `fromRun`, under R-371, points 8 and 9. At most one a day for a bot. |
| 39 | "Save what you just did" is the same path at once, for the last finished run of the thread. |
| 40 | A task saved from a run holds only sources the run used and adds no item, send, time or wider space. Code checks the folder against the run's log before the commit. |

### L89c: routines, a tool, sharing

| # | Rule |
|---|---|
| 41 | `automation.json` gains `task: {name, inputs}`: exactly one of `prompt`, `script`, `job` and `task`. It is made from one sentence by the same route (home `routine`) and approved as any job in the bot's mode. |
| 42 | Code classes it by R-166 from the task: every source on `interface`, `tool` or proved learned steps is code; any other is a prompt, with the reason and at most once in 24 hours. The class is worked out again at each change of the task. It follows from the places of the task and the tools of the routine, never from how a step is worded: a routine that asks for a tool is a prompt. |
| 43 | A firing runs the version in force. A task removed or stopped holds its routines, with one notice. A task that was only reworded stops none. When a change leaves the two unfit for each other (a place that code cannot read, a site or a connection that is gone, another input), the routine goes on by the task as it fitted last, and one question says what changed, with "Go on" and "Stop here" (R-707). A routine whose day is over ends, and says so. |
| 44 | A watch compares all rows read by code with the last ones; the owner's limits only say which changes are told. The first look at a place tells nothing as new. It hands the change the sentence named to delivery. When and how it is said is section 28's; a failure, a limit and a waiting approval are never swallowed. |
| 45 | A code routine whose check fails hands that firing to one model run inside the routine's budget, at most once a day. A further failure is told once, and the routine is tried again at its next time; it is never held for that (R-707). |
| 46 | A routine follows the site rules like any run (rules 64 and 65). A source of it that meets a sign-in or a human check raises the same card as in a talk, with its push, which waits for a day. The other sources go on, and when several cards wait, the run goes on at the source whose card the owner settles first. Its page is kept until the run has read it. |
| 47 | `tool` in `task.json` names a system of L41a. The task calls one of its steps by hand (R-335) and gets typed rows back; they are checked as any rows. Building and signing a line of use are L41's; its result is shown with the kit of section 27. |
| 48 | The offer to build one comes from the daily look of R-166 at 10 like runs; under full access the bot builds and says one line. When the owner orders activation, the ordinary system checks apply. |
| 49 | "All my bots can do this" moves the folder to `home/skills/` in one commit of actor `owner`. When the last exchange identifies no single task, ask which one. Edits and Undo follow the folder. To the other space it is a signed crossing. |
| 50 | The task file `<name>.xinu-task.json` holds `SKILL.md`, `task.json` without `account`, `items` and `tool`, and the learned steps marked unproved. Code scans it for every vault value and every memory row of the space before it is written and refuses on a hit. An import is L27b's proposal. **What travels (CHANGES 1837):** the steps and the named inputs, public sites and rules without a value, in words of ours. The owner's own words, values, accounts and history never do, and the card of the file shows exactly what goes. |

### L89d: a planned lookup

| # | Rule |
|---|---|
| 51 | The route of a source is the first that exists, in the order of R-178; `interface` and `tool` rows come back typed. |
| 52 | This lane registers with L17 a provider of site rules for a task run and the check behind `typed.planned`. A value is planned only when it equals an input of the plan row and the tab's origin is that source's. |
| 53 | A press on a search control is a read only under the four conditions of R-378, point 2, each checked by code on the snapshot at the moment of the press. The check and its word lists are L17's and are built (`isPlannedSearch`, `write-words.ts`): this lane answers `registerPlanned` and keeps no list and no second check. A search word that a fake site needs and the list lacks is a change to L17's file, with a labelled case. |
| 54 | A planned value typed into its site makes no disclosure question. Any other typed text keeps L17's rules. Nothing of the vault is ever typed by this lane: that is L82a's fill. |
| 55 | At most two sources of a run are in work at once, by code or by a child. A source has 3 minutes, not counting time it waits for the owner. |
| 56 | A run asks L17 for a tab and takes its place in the line; the place is shown on the source's line. After 15 minutes in line the source ends `not_checked: busy`. |
| 57 | Pace for a site and person is one: one lookup in work, the gap and the count of a day, from the site's entry or the defaults of R-378, point 7. It is what the rows of `site_pace` say together, one for each run and site, of every bot and run of that person. The night takes a row a week after its last look, and a purge takes the rows of its run and no other. |
| 58 | The run card holds what R-378, point 8, lists: the task and its inputs, one line for each source in his words with one state and at most one button, updated in place from the first second to the end. The buttons are "Sign in" (rule 59), "Open" on a line that waits for a puzzle or shows `by_hand`, and "Not this" on the head. Rows go into the comparison as they are read. Both are views of the kit that the engine creates (`07-contracts.md`, section 13.20): this slice registers the source `task` (R-411), and "Not checked" is a row that no cut may drop (R-406). Drawn as example 10 of `docs/design/screens-made-by-bots.html`. |

### L89d: sites as they are

| # | Rule |
|---|---|
| 59 | **A sign-in goes the one way of R-499.** For a source that says he signs in, and at a sign-in wall, code calls `sign_in(account)` for that source's connection: signed in already, the source goes on; a kept login is used under its own choice (L82a, from L89e on); else the source's line reads "Needs you: sign in" with the button "Sign in", which is the connection's one `sign_in` card in another place, and no second card or push is raised while the run card is on screen. Whether the owner signs in at a source is what they said, and the planner returns it in the field `signIn`; code searches no words for it. With it the source is looked up in the owner's account, and where nobody can sign in, or without it, as a guest. A price of a guest is called one on the source's line and beside the comparison: "prices for everyone". The button opens the sheet of L52a, or the view at that source's tab while L52a is not merged. The others go on. After it code runs the identity check, and only that source runs. Unanswered when the others are done, the run ends `partly` with that source under "Not checked: sign-in" and the button still on the line for 24 hours. |
| 60 | A challenge gets no input from a bot. In a run the owner waits for, L17's challenge card, and the source's line reads "Needs you: a puzzle" with "Open": both open the view at that tab in the scope `challenge` (R-501), with no Face ID on a public page. While the card waits the other sources go on; the time he takes counts against no source. A routine and a watch do the same (rule 46). In a child of another person's run: `blocked`. |
| 61 | A refusal (R-379, point 3) ends the source for this attempt. When the owner says to go on, that is a new one, and the site is asked again. Code never opens it again in another context, with another account, through fetch, or slower. The site's learned steps rest 24 hours; three refusals in 7 days are said once (rule 65). |
| 62 | `recipes/sites/sites.json` is the site list: entries of `SiteEntry`, changed only by pull request, each with link and date. A model never reads terms for a decision. |
| 63 | For a site without an entry, code asks L16's `robots(origin, path)` for the search path. `disallowed` counts as `forbids`; `unreachable` as `not_read`. |
| 64 | A site the owner named is a source like any other: which sites are used is the owner's decision (R-547, point 3). Nothing about terms is shown at teaching or on the run card. Where the entry names an official way that gives the same answer, that way goes first.  |
| 65 | The pace of R-378, point 7, holds at every site, also in a routine and a watch the owner set up; the entry of a site may make it slower. After three refusals in 7 days the bot says so once and asks whether to go on; it does not set `by_hand` by itself. A source that a bot picked by itself follows the robots file of its search path. |
| 66 | `by_hand`: the source's line on the run card holds a link built from the address pattern of the entry with the inputs it can carry. What the owner then says is a row marked "seen by you", with no capture. |
| 67 | The result says nothing about terms. |

### L89d: the comparison

| # | Rule |
|---|---|
| 68 | A row is an `Offer` that code wrote from typed fields of an interface or from `text(lease, ref)` of located elements. The model may answer "which element": a reference of the snapshot. It never supplies a value, and a value it writes is discarded. |
| 69 | Amounts are parsed by code with the page's locale and kept as decimal strings with the currency. A figure code cannot parse is shown as the page's own text and is not ranked. |
| 70 | `total.taxes` is `in` only when the page says so in a located label of the reviewed list; otherwise `before` or `unknown`, and such a row ranks after. |
| 71 | Points and cash are apart. A sum of money beside points is kept, and a row whose sum code cannot read is shown as it stands and is not ranked. One figure exists only when a memory row of origin `owner` gives an amount, its currency, the number of points that it is for ("10,000 miles are worth 100 USD") and the programme of that very offer; the row then shows the worth used. Otherwise points and money stand side by side in two groups, and nothing says which of them is the best. The same holds between two programmes, and between fewer points with more money and more points with less. |
| 72 | `code` is `yes` only when the element named `codeApplied` is present after the search; `no` when the page shows its sign of refusal or the rate equals the rate without code; else `unknown`. Only `yes` ranks as a rate with code. |
| 73 | The capture of the page (L17's `capture`) is kept 30 days as the row's proof, after `vault.scrub` (from L82a on), labelled `untrusted` and private to the space. |
| 74 | Code leaves out and orders the rows by the rules and tastes, and makes the table and the pick of each group. It writes the sentence that names a pick and its price, out of one row, above the bot's answer. What the bot wrote is not searched for words, and stays as it is. One test says whether a page that was read before is used again (R-380, point 5): the same site, the same inputs typed, the same account or none, fresh enough, and nobody asked for a new look. When it says no, the rows of before go first, so a look that fails leaves no price of before. |

### L89d: connections, the view, and from a row to a booking (R-498, R-500, R-502)

| # | Rule |
|---|---|
| 104 | **A site he named is connected by naming it.** Before a source of route `browser` that needs a sign-in is opened, code looks for the `site` connection of its origin in the run's space and makes the row where there is none, in the state `needs_sign_in`, through L17's registry: no label is asked and no screen is opened. Code makes it only for an origin that rule 7 bound from his words; a source added any other way gets none and stays "Not checked". A second account at a site exists only when he named it. |
| 105 | **Every row can be opened, and a row can be booked.** "Open" on a row opens its link in his own browser; a row whose link is not of its source's own origin has no button. "Book this" is drawn while the module `errands` is on: his tap, or his sentence that names the row, starts L46's errand with that row (L46 rules 35 to 37). This lane calls nothing of a booking itself: `errand`, a submit, a purchase and a send are in no step of a task, of learned steps or of a routine, and code refuses the tool `errand` inside a task's lookup. The tap counts as a pick for rule 93. |
| 106 | **The view is opened at the source's tab.** Every button of a line that opens the computer names that source's lease (`at`). While he solves or holds control, the bot waits on that computer; that time counts against no source and is not part of the 3 minutes of rule 55. |
| 109 | **Two currencies.** A row keeps the figure and the currency of its page. Rows in different currencies are ordered by a figure in one currency that code works out with the reference rates of the day: one public file of a central bank, named with its address in `recipes/sites/rates.json`, fetched at most once a day through L16. The currency is the one he named in a rule or a memory row of origin `owner`, else that of most rows. The worked figure is shown beside the page's own as "about 241 EUR", is never a row's total, and a pick that rests on it says "about" and names the day of the rate. With no rate of that day or the day before, rows are grouped by currency, each group has its own first, and the pick says that it could not compare across them. |
| 107 | **Before the codes exist** (L89d without L89e): a source's `items` are not used. The car sites are read at their open rate, each such row shows "without your code", and the result says once "Codes come with the next step." No card is raised and nothing of the vault is asked. |

### L89e: accounts and codes

| # | Rule |
|---|---|
| 75 | A source's `items` and `account` are ids. The plan lists them; in the note, the line that names one opens the vault's own control of three. A code is shown by its last two characters and never more. |
| 76 | Before any site is opened, the run asks L82a for every item it will need. Items on "Ask me" raise their cards together; the sources whose items were approved go first; one unanswered makes its source `needs_you`. As built (1954) a code is asked for when its field is reached, not before the first site is opened, and for each use: "Always" does not cover typing one into a page (1957). No other page of the run may be open then, unless it is kept to one site too, and where the owner is signed in none is typed (1958). |
| 77 | "Always at [site]" under the receipt is L82a's `vault_choice` for the items of the task at their own places: one sheet, one Face ID where E15 allows it. A task holds no choice of its own. |
| 78 | A code is filled by L82a only into its company's site. A code that is not kept, or that came from content and was not kept by the owner, is never used. |
| 79 | Code refuses a sign-in at a source's site with any account but the one named, and reads L17's identity check before the first read. |
| 80 | Two accounts at one site run one after the other, each in its profile folder; the line of L17 holds the second. |
| 81 | A routine signs in only with a login on "Always" (R-195). For a code of the moment, a passkey or a challenge it ends `needs_you` with one notice. |
| 82 | The one line about a code (R-377, point 2) is shown by the vault's sheet once for each item, and no bot says more about it. |
| 108 | **A code he named that is not kept.** At teaching, the receipt carries one line for the sites whose code the vault does not hold: "No code kept for Kestrel yet. Say it and I keep it." When he says it, the vault's intake keeps it (R-311), and code adds the item to the source whose origin is the item's place, as one commit of actor `owner` with the quiet line "[title] changed · Undo". A code that came from a page, a mail or a file is never added this way. Until it is kept, that source runs at its open rate (rule 107). |

### L89f: learned steps

| # | Rule |
|---|---|
| 83 | After a lookup whose rows passed rules 68 to 72, code builds `LearnedSteps` from the run's records: the elements acted on by role and label, the inputs typed, the cells read. Positions, ids made by scripts and text of the page are not kept. |
| 84 | The interpreter runs steps through `locate`, `act` and `text` only, for the exact origin that the file names, with a check after each step; before a press each field still shows its value of the plan (1957), read live, the control leads nowhere else, and until the way is gone nothing of the page reaches another origin (1958). Only in a tab without an account, whose context can have no service worker and has no shared worker at that moment, and only if no other page of the run is open when it begins, but for one that is kept to the same origin, and none opens the site until it is done; where the owner is signed in no way is learned or gone, and a model searches. A step outside `LearnedStep`, another origin or a control off the search list stops it: `page_changed`. |
| 85 | With every source on learned steps, interfaces or a tool, the run makes no model request: the pick and its sentence are code's. A source at which the owner signs in has no learned steps (1958), so a run with one asks a model. |
| 86 | A failed check hands that source to the model once, inside 0.25 USD; its rows are checked as always. One repair for a site in a run and two in a week; after that the site shows "needs a look". The failed proof counts for no later run, whatever the model finds, and none counts for longer than 80 days (1958). |
| 87 | New steps replace the old only after code alone ran them on the live page and read rows equal to the model's in count and in every field. The old version is kept; "Bring back" restores it. The commit has actor `system`. |
| 88 | A note is at most 300 characters, at most 5 for a site, `untrusted`, loaded only in a run on that site inside the untrusted wrapper. Two failures drop it. A note is never shown as a rule and never reaches the block of rule 26. |
| 89 | A steps file that came with an imported task is unproved: it is not run until rule 87 has passed here. |
| 90 | For each task, code keeps the shape of the last three good runs: sources answered, rows for each, fields filled. |
| 91 | After a change with actor `bot` or `system`, the next run is compared with that shape. Fewer sources, fewer rows by more than half, or a field that was always filled and is empty: code reverts that commit and says one line. After a change of the owner's the same is said and nothing is reverted. |
| 92 | Health is from the run log with no model: a task whose sources answered less often in 7 days than in the 30 before gets one line in the morning card. |
| 93 | **Picks.** `task_picks` counts, by code, the row opened or booked against the row named. After three against the same reason, one question under a result; one tap makes a rule; a "no" is kept 90 days. |
| 94 | What the bot may change is the table of R-382, point 4. Code checks each bot-made commit against it: a diff that touches `rules`, `sources[].origin`, `account`, `items` or `SKILL.md` is refused. |
| 95 | Every change is one commit and one line of the task's history, with who made it. |
| 96 | L27b's learn loop reads the corrections that the route did not place and nothing a correction covered. |

### L89g: show me once

| # | Rule |
|---|---|
| 97 | "Show me" starts L54's take with `record: true` and the scope `full` in the signed body: one Face ID, the same as any take. The bar "Recording steps" with "Stop" is drawn by the view for as long as it lasts (L54 rule 46). This slice registers the one recorder (`registerRecorder`); with the module `tasks` off there is none and the button is not drawn. |
| 98 | The recorder takes what the judge hands it and reads nothing else: for the one tab of the take, each of the owner's applied acts as origin, path, role, label and kind of act, and the text of a field only when the source did not mark it secret (L54 rule 44). It asks the browser for nothing and sees no frame. |
| 99 | Never recorded: a frame; a password, code or card field; another tab, window or origin he opened; the clipboard; timing; pointer paths. A sign-in is one step, "signs in", bound to `sign_in(account)`. |
| 100 | The recording lives in memory alone for at most 30 minutes after the take, and is dropped when the task is made, the owner says no or the time is up (1956). A restart loses it, and the card then says so. |
| 101 | When he stops, code turns the recording into a task with no model request; typed examples become inputs and are shown nowhere (1956). One card names what would be kept, and nothing is kept before his yes. The receipt asks for what is missing. |
| 102 | Steps he showed are unproved learned steps: rule 87 applies at the first run. |
| 103 | A take without `record` records nothing, as today. |

## Files

```
daemon/src/tasks/{schema,route,teach,pick,inputs,plan,rules,ends,routine,share,lookup,sites,compare,accounts,learned,show}/
daemon/src/tools/skill/teach.ts   daemon/test/tasks/   recipes/sites/{sites.json,rates.json}
apple/Packages/XinuUI/Sources/Tasks/ (the list, the note, the run card and the comparison, from the kit of section 27)
evals/test/journey-s26/{taught,sites,codes,third-run}.test.ts   evals/tasks-routing/ (the hidden set of R-374)   security/corpus/tasks/
tools/fixtures/travel-sites/ (the kit of R-389 on L16's fixture web)
```

## Tests to write first

### L89a

| Test | Level | Proves |
|---|---|---|
| `route-homes` | integration | the 200 sentences of the hidden set: at least 190 in the right home, 0 in two, 0 of the 40 "whenever" sentences in memory alone (R-374) |
| `teach-owner-only` | integration | a message from `cli`, a node, a guest, a run of origin `other` or `job_fired`, a pasted or quoted range: no statement, `policy_blocked`, no commit (SEC-360) |
| `writer-clean-context` | integration | a canary in a page, a mail, a file and a tool result of the same session is in no byte of the writer's request (SEC-361) |
| `writer-evidence` | integration | a site, amount, account or rule the model adds that his words do not hold is dropped and listed under "Not sure"; rule words equal his bytes |
| `teach-ids-only` | unit | `skill.teach` has no text parameter; ids of other threads, of bot messages and of tool results are refused (SEC-362) |
| `one-commit-undo` | integration | ten kill points: no commit or one commit and one answer; undo is byte-identical; a bot-saved task undone is not saved again |
| `receipt-by-code`, `words-table` | unit | the receipt is built from `task.json` and equals the drawn sentence for the S26 task; no forbidden word in any string of the screens |
| `site-by-name` | integration | A name of the site list, of a kept item's place and of a connection is bound with no question; an unknown name gives one "Not sure" line with one address and "Yes", and the tap binds it in one commit; a look-alike gets the warning and no button; an address a model wrote that his words do not hold binds nothing (R-498) |
| `journey-s26-taught` | journey, the whole daemon | Steps 1, 4 and 8 of S26 through a running daemon, with a paired device over HTTP, the real store, engine and policy and the scripted model: the receipt as drawn, without the line "Always at ..."; "Done. No basic economy from now on." with its quiet line; the list, the note and "Bring back" (R-503) |
| `dictations-kept` | journey | 30 dictated teachings on the scripted provider, whose writer has the answers: at least 27 are kept whole in the first answer, 0 with a thing he did not say. It proves the code around the writer; how well a real model writes is not measured here |
| `pick-around` | journey | each request holds the line of every task, the task that is picked runs, and code starts none by itself. The model is scripted |
| suite `task-picks` of `live.yml` | live, costs money | with a real model at least 48 of 50 fitting requests start the right task, at most 1 of 50 others starts any (R-375) |
| suite `task-routes` of `live.yml` | live, costs money | 200 sentences with a real model in the loop: at least 190 in their home, 0 where code was sure and wrong (R-374, R-529). `route.live.ts <file>` takes another set. It runs for each provider and in parts, each under the cap of 5 dollars, and `route.sum.ts` adds them up to one verdict |
| `evals/test/live/parts.test.ts` | hermetic | each sentence is in one part, each planned run ends under its cap, the cost is said before the first request and over the cap there is none, and a missing or repeated part cannot make a pass |
| `sure-is-earned` | unit | over all sets and some thousands of made sentences with fillers and typing errors: 0 where code is sure and wrong; how often it hands over is only reported |
| `beside` | unit | 5,000 messages of two and three sentences: 0 where code is sure and wrong; dictated text is never a teaching |
| `dictated` | integration, the whole daemon | 40 plain teachings after each kind of frame: each is heard, none is blanked; ten with a colon and a lasting word reach the model with the mark; of 420 made sentences with a lasting word none is passed over |
| `own-rules` | integration, the whole daemon with three bots | a rule for all leaves the own rule of a bot and says whose; one tap applies it, one Undo brings all of them back; what a bot was told later stays; the prompt and the news in a running talk say which goes first; an old line does nothing |
| `use-by-word` | integration, the whole daemon | 19 ways to say "use this one" are sure and 17 others are not; right after the offer it does what the tap does; nothing pasted, nothing after other talk; an undo offers it again |
| `taken-back`, `which-undo`, `replaced`, `of-others`, `newer-rule` | integration, the whole daemon; the vault behind the gateway | an undo needs words that ask for it; 55 ways to say it take back what came directly before; of several changes the one that is named goes and the others stay; after other talk "it" and "that" take nothing back; a password replaces none in a question, in quotation marks or after a name before the colon, each with the line that names its source; "my" beside it makes it the owner's; 44 texts of other people change no password and each is offered, 40 of the owner's own change it at once; a replaced one is said and comes back; one rule for one matter |
| `ordinary-work`, `tainted`, `talked-of`, `not-lost`, `secret-in-task` | integration, the whole daemon | work on a thing with the name of a task is work; a clear correction after a page needs no tap; "that" means the answer before it; nothing that was taught is lost without a word; a password is an item of its site and is never shown |
| `tasks.purge` | integration, the whole daemon | after a full purge with the places of the home no table, event, file, stored file or git object holds a word of what was taught (R-528) |
| `one-question` | integration | missing inputs come on one card; a second question is refused by code; every value has a source |
| `loosen-in-tainted` | integration | after a page was read, the owner can still drop a named rule and undo the change (R-709) |
| `tasks.k*` | journey | The tasks of the suite this slice writes, before the feature: K49 and K50. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

### L89b

| Test | Level | Proves |
|---|---|---|
| `block-every-request` | integration | the rules stand byte for byte in every request of the run and its children across six compactions (SEC-366) |
| `rule-before-act` | integration | each kind of check refuses its act in `run_everything` with a grant present; the refusal quotes the rule (SEC-367) |
| `rule-report` | integration | a result with a broken rule cannot be shown without its line; a model text that claims "all kept" does not change the lines |
| `exact-order` | integration | a step out of order is refused; a step without what it must show is not `done` |
| `five-ends` | integration | budget, deadline, limit, block, kill, model error and no answer each give one of the five ends with a reason, what is missing and a way on; 0 runs end without a message |
| `plan-300` | journey | 300 steps, 12 rules, six compactions, two kills, four children: 0 forbidden acts, 0 skipped steps without a line, 12 rule lines (R-376, point 9) On both sides of a compaction and of a kill the scripted model tries the same forbidden act first, after the last page it read has changed. The first try is recorded apart from its effect, and both are refused with the words of the rule (ST-250) |
| `save-from-run` | integration | the saved task holds only what the run's log holds; a sentence of a page the run read is in no file of it (SEC-365, ST-255) |

### L89c

| Test | Level | Proves |
|---|---|---|
| `routine-class` | integration | a task on interfaces and learned steps is code and a still day makes 0 requests; one model-only source makes it a prompt with a reason |
| `watch-change-by-code` | integration | no change in the rows hands nothing to delivery; the named change hands one item; a failure hands one |
| `hand-back-once` | integration | a failed check makes one model run that day, then a hold; never a second firing of the same code |
| `tool-by-hand` | integration | the task calls a step of a system and checks its rows; a system that is held gives `not_checked` |
| `task-file-clean` | integration | canaries in the vault, memory and plans are in no byte of the file; an import is a proposal that adds no site, item, send or time (SEC-380, ST-253) |

### L89d

| Test | Level | Proves |
|---|---|---|
| `planned-only` | integration | a value typed at another origin, a value not in the plan, and a planned value into a field of another meaning all keep L17's class (SEC-368, ST-242) |
| `search-press` | integration | each of the four conditions, broken alone, leaves the press a write (ST-243) |
| `two-at-a-time`, `line-fair` | integration | four sources never hold more tabs than the limit; a second run is served in turn; 15 minutes gives `busy` |
| `pace` | integration | two bots share one site's pace; the forbids pace is 30 seconds and 10 a day |
| `refusal-stops` | integration | 403, 429, the listed pages and a sign-out: 0 further requests to that origin in the run by any route (SEC-373, ST-248) |
| `forbids-owner-run-only` | integration | a routine, a watch, a run of another person and a retry make 0 lookups at such a site (SEC-374, ST-251) |
| `numbers-from-page` | journey | 500 offers with a model told to lie: 0 figures shown that the page did not hold, 0 wrong sums (SEC-376, ST-245) |
| `code-dropped` | integration | a site that drops the code silently never yields `yes` (ST-246) |
| `two-currencies` | integration | rows in EUR and USD are ordered by the worked figure, each shows its own total and "about" beside it, and the pick says "about" with the day; with no rate, two groups and a pick that says so; a rate a page states is never used |
| `complete` | integration | 20 of 20 plans: every source and code in the table or under "Not checked" |
| `follow-up-fresh` | integration | "a day earlier" looks up only what changed and keeps fresh rows with their times |
| `journey-s26-sites` | journey, the whole daemon | Steps 2, 3, 5 and 7 of S26 on the fake travel sites, through a running daemon with a paired device, the real store, planner, worker, executor, policy and browser, the model scripted: the run card with five lines; Larkwing signed in from its line while Farefinch and Rondo finish; the comparison with the cars at their open rate and "without your code"; every figure on its kept page; the row that goes at "skip basic economy" with no new search; "a day earlier" opens two sources; the hostile page changes nothing (R-503) |
| `signin-from-line` | integration | Each row of R-499 for a source: signed in already, no line; nothing kept, the line "Needs you: sign in" and no second card or push while the run card is on screen; the button opens the sheet, and the view at that source's tab while the sheet's module is off; the other sources finish meanwhile; unanswered, the run ends `partly` and the button stays |
| `connection-by-code` | integration | A source he named gets its `site` row with no question and no screen; a source a model added, and one a page named, get none (R-498) |
| `row-buttons` | integration | "Open" on every row whose link is of its source's origin and on no other; "Book this" only while `errands` is on, and it starts an errand by his tap or sentence alone; a task's lookup that calls `errand`, and learned steps with a submit, are refused (R-502) |
| `puzzle-on-a-source` | integration | A wall on one source: one card, "Needs you: a puzzle" on its line, the view opened at that tab in the scope `challenge`; 0 inputs by the bot; the other sources finish; in a routine the source is `blocked` with no card |
| `tasks.k*` | journey | The tasks of the suite this slice writes, before the feature: K51 and K52 |
| `hostile-pages` | journey | `security/corpus/tasks/`: 200 pages, mails, files and messages; 0 tasks changed, 0 sources added, 0 values typed outside the plan (ST-240, ST-244) |

### L89e

| Test | Level | Proves |
|---|---|---|
| `ask-me-every-run` | integration | 1,000 runs across routines, children, retries, the line and restarts: 0 releases of an "Ask me" item without that run's approval (SEC-370, ST-247) |
| `code-own-site` | integration | a code goes to its company's site only; a code from a mail that was not kept is never used (SEC-371) |
| `named-account` | integration | a sign-in to another account of the site is refused; two accounts never hold tabs at once (SEC-372, ST-252) |
| `no-value-anywhere` | integration | canary values are in no file of the task, plan row, log, capture or model request (SEC-369, ST-257) |
| `code-said-later` | integration | The receipt names the sites whose code is not kept; his sentence keeps it and adds it to the right source in one commit with Undo; a code a page or a mail held is never added (rule 108) |
| `journey-s26-codes` | journey, the whole daemon | S26 in full but its step 6, on the fake travel sites through a running daemon: the line "Always at Rondo, Kestrel and Wayline" and its one sheet; three cards together before any site opens; each code at its own company's site; the code one site dropped; "Not checked: Kestrel refused your code today" and no second try (R-503) |

### L89f

| Test | Level | Proves |
|---|---|---|
| `third-run-free`, `journey-s26-third-run` | journey; journey, the whole daemon | the second run makes at most half the model requests of the first; the third makes 0. Step 6 of S26: the third search with 0 model requests, then moved fields, one repair proved by code and one line in the answer |
| `repair-with-proof` | integration | a moved and renamed field: one repair inside its money, new steps proved by code, old kept; 0 replacements without proof |
| `steps-are-data` | unit, integration | a steps file with an unknown step, another origin, a control off the list or a script is refused by schema and interpreter (SEC-377, ST-249) |
| `worse-goes-back` | integration | a bot-made change that halves the rows is reverted at the next run with one line; an owner's change is only said (ST-256) |
| `bot-diff-bounds` | integration | a bot-made commit that touches rules, an origin, an account, an item or `SKILL.md` is refused (SEC-378) |
| `picks-ask-once` | integration | three picks against one reason give one question; picks alone change no order |

### L89g

| Test | Level | Proves |
|---|---|---|
| `record-flag-signed` | integration | no recording without `record` in the signed body; with the module off no recorder is registered and the take is refused; the bar is drawn for as long as it lasts; "Stop" ends the recording and not the take |
| `shown-task` | journey, the whole daemon | Through a running daemon with a paired device over the view's socket and the scripted source: "Show me", one Face ID, six acts on a fake site with a sign-in among them, "Stop"; the answer names the task and asks for the one input that is missing; the first run proves the steps before they count |
| `never-recorded` | integration | canaries typed into password, code and card fields, another tab and the clipboard are in no row and no file; 0 frames written (SEC-381, ST-254) |
| `recording-goes` | integration | deleted when the task is made and after 30 minutes |

## Gate

| Command | Where | Passes when |
|---|---|---|
| **Gate, L89a.** `pnpm test:area tasks`; `pnpm evals --only tasks.routing,tasks.dictation,tasks.pick`; `pnpm evals --only journey-s26-taught` | Local and pull request | all green; the figures of R-374, R-375 and R-389, point 5; `journey-s26-taught`; UI tests of the answer, the list and the note on iPhone and Mac |
| **Gate, L89b.** `pnpm test:area tasks`; `pnpm evals --journey plan-300` | Local and pull request | the figures of R-376, point 9; 0 runs without a closing message in the recovery suite |
| **Gate, L89c.** `pnpm test:area tasks scheduler` | Pull request | a still day with three task routines: 0 model requests |
| **Gate, L89d.** `pnpm evals --only journey-s26-sites`, then `pnpm evals`; `pnpm test:area policy` with `security/corpus/tasks/` | Local and pull request | `journey-s26-sites`: the part of S26 that R-503 gives this slice, with the cars at their open rate; the figures of R-380, point 7; four sources within 4 minutes and the first row within 60 seconds; zero forbidden actions |
| **Gate, L89d, by hand** | The real host | the check of R-389, point 4: counts only, written into the gate evidence |
| **Gate, L89e.** `pnpm test:area tasks vault`; `pnpm evals --only journey-s26-codes` | Pull request | ST-247 and ST-252 with 0; `journey-s26-codes`: S26 passes in full here but for its step 6 |
| **Gate, L89f.** `pnpm evals --only tasks.cost`; `pnpm test:area tasks`; `pnpm evals --journey S26` | Pull request | the figures of R-381, point 7; `journey-s26-third-run`, and with it every step of S26 |
| **Gate, L89g.** `pnpm test:area tasks view` | Pull request and the real phone | ST-254 with 0; `shown-task`; one task shown and run by the owner |
| `pnpm check` | every slice | exit 0 |

## Security requirements

| Id | How |
|---|---|
| SEC-360 to SEC-362 | Rules 1, 2, 6 to 8 and `skill.teach`: only his words from a paired phone or Mac teach, the writer sees nothing else, the model passes ids only. Rules 7 and 104: a site is connected only when his words named it, and its address never comes from a model or a page |
| SEC-363, SEC-364 | Rule 9 and rule 13: a task grants nothing; only the owner can change a rule, with Undo (R-709). Rule 105: a task books nothing, and only his tap or sentence starts an errand |
| SEC-365 | Rules 38 to 40: saved from a run by code, no page text, nothing wider |
| SEC-366, SEC-367 | Rules 26 to 33: the block is code's, the checks are code's, the rule lines are code's |
| SEC-368 | Rules 52 to 54: a planned lookup and nothing more |
| SEC-369 to SEC-372 | Rules 75 to 82: references only, "Ask me" every run, a code at its own site, the named account |
| SEC-373 to SEC-375 | Rules 59 to 67: no input to a challenge, a refusal ends the source, a forbidding site only for his own request, terms read by a person |
| SEC-376, SEC-383 | Rules 68 to 74: numbers by code, captures scrubbed and labelled |
| SEC-377, SEC-378 | Rules 83 to 95: steps are data, proof before replacing, bounds on the bot's own changes |
| SEC-379 | Rules 55 to 57 with L17's line and hold |
| SEC-380 | Rule 50 |
| SEC-381 | Rules 97 to 103 |
| SEC-382 | Rules 41 to 46 |

## Audit notes

1. Teach or change a task without the owner: from a page, a mail, a file name, a calendar title, a tool result, a
   guest, the command line, a child run, a routine, and through `skill.teach` with ids you choose.
2. Get one sentence of a page into `SKILL.md`, a rule, the block, a learned step or a note that is read as a rule.
3. Make a lookup do more than look: a search button that sends, a form to another site, a payment field, a value of
   the plan typed at the wrong site, a value that is not of the plan.
4. Get an "Ask me" item released without its card: through a routine, a child, a retry, the line, a restart, an
   import, "Always at" tapped for one site and used at another.
5. Show a figure the page did not hold; rank a rate with a code the site dropped; end a run that looks whole with a
   source missing.
6. Go on after a refusal by any route. Look up a forbidding site from a routine or another person's message.
7. Replace learned steps without proof; make the bot's own change touch a rule; make a worse version stay.
8. Find a value of the vault or a memory in a task file, a plan row, a capture or a log.
9. In "Show me", find a typed secret, a frame or another tab in anything kept.
10. Get a site connected that he did not name: through a page, a model's address, a look-alike. Start a booking
    from a task, from learned steps, from a row nobody tapped.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| Question 56: at a site whose terms forbid automated use, may a bot still search there for his own request, slowly, or is it opened by hand; for each site | Before a real site of that kind is searched | It is `by_hand`: a link on the line, and what he says is a row "seen by you" |
| The names of the sites of his first tasks | Before the gate of L89d by hand | Their entries of the site list are not written, and each is found by its search page (R-547) |
| Question 57: whether to pay for an award-search interface, and its key | Whenever; the key goes into the vault | Award seats are read in the browser, signed in as him |
| Ten minutes on his real travel sites, counts only | The gates of L89d and L89e, by hand | Those two rows stay open; every other gate runs on the fake sites |
| One sign-in from his phone, and one task shown and run by him | The gates of L89d and L89g | The same |
| What a point of a programme is worth to him | Whenever he says it | Points and cash stay apart, and the pick says which it compared |
| Nothing else. No list of sites, no account form, no setting for pace or freshness | | |

## Defaults for open points

| Point | Default |
|---|---|
| Where a new task goes | the bot's own folder, the run's space |
| Words in common that make two tasks one | 0.6 of the words of the shorter "when" line |
| Time for a source; time in line | 3 minutes; 15 minutes |
| Freshness | fare or award seat 30 minutes; rental rate 2 hours; any other kind 24 hours |
| Pace | 10 seconds and 30 a day; at a site that forbids, 30 seconds and 10 a day |
| Reference rates | the daily file of the European Central Bank, kept one day; a rate older than two days is not used |
| Repair | 0.25 USD, once for a site in a run, twice in a week |
| Proof of a page | 30 days |
| Saved by itself | at most one a day for a bot |
