# L27. Skills and self-improvement

| | |
|---|---|
| Phase | L27a: 2. L27b: 3, after L19a (R-341, R-387) |
| Size | L27a: M. L27b: M |
| Needs | L27a: L07, L11. L27b: L27a, L12, L19a, L91a (the row of rule 35) |
| Unblocks | L27a: L27b, L89a. L27b: L28b, L33 |
| Branch | `lane/L27a-skills-loader`, `lane/L27b-skills-proposals` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Bots follow written procedures called skills, load them only when needed, and propose better ones from experience. The
owner sees each change as a diff and can undo it. The bot designer interviews the owner and creates a new bot after one
signed approval, so scenario S9 passes from the first question to the new bot's opening message. Nobody else's words sit
in a bot's standing prompt.

What the owner says in typed or spoken words of their own is not a proposal: it is in force at once, with a quiet line
and Undo, and lane L89 builds that on this lane's folder (R-370 to R-372). The diff card of this brief is for every
other source of a change: text that was pasted, forwarded, attached or linked, a skill from elsewhere, and what a bot
or the learn loop wants and nobody said.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L27a, the loader | 2 | L07, L11 | 1 to 11, 19 | `daemon/src/skills/` but `proposals` and `learn/`; `daemon/src/tools/skill/`; seven starter skills | `spec-conformance`, `builtin-text`, `foreign-skill-loads`, `load-runs-nothing`, `precedence`, `index-budget`, `prefix-frozen`, `digest-swap`, `foreign-words`, `skill-labels`, `script-gate` without its trial, `daemon.skills`, `starter-prefix` | the first, third and fourth rows of "Gate", and `pnpm check` |
| L27b, proposals, the designer, the learn loop | 3 | L27a, L12, L19a, L91a | 12 to 18, 20 to 36 | the rest; the starter skill `automation-authoring` | the rest | every row of "Gate" |

L27a registers the operation `skill.teach` with its schema and the answer `unsupported`; L89a supplies it (R-373).

## What is there already, for L27b

Read on `build/next` at `8cb0fa9e`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| L27a is merged: the loader, the five sources, digests, the index, `skill.load`, the settings rows, the count of uses, and `vouched` | `daemon/src/skills/` (`library.ts`, `settings.ts`, `uses.ts`, `vouch.ts`) | L27b adds `proposals` and `learn/` beside them and changes none. `uses30d` of rule 21 is read from `uses.ts` |
| A finder picks a skill by the owner's words, and by their meaning when memory's model is awake (R-574), before a model is asked, from `xinu-when` and `xinu-not-for` | `daemon/src/skills/` (`find.ts`, `similar.ts`, `everyday.ts`, `words.ts`, `hints.ts`) | A proposal that adds or changes those sentences is shown with them, since they decide what loads; the collector of rule 20 counts a skill the finder picked and the owner then corrected |
| The registry of file previews is built | `daemon/src/tools/files/previews.ts` (`registerFilePreview(suffix, preview, readBy?)`) | The addition to L07 under "Connections" exists. This lane registers the preview of `.xinu-recipe.json` and adds nothing to L07 |
| The hook for a new bot is built | `daemon/src/bots/new-bot.ts` (`onBotCreated`) | Rule 30 registers its handler there |
| Proposals, their kinds and appliers are built | `daemon/src/bots/proposals.ts` (`ProposalApplier`) | Rule 16 registers the applier of the kind `skill` |
| L89a is in work: it fills `skill.teach` and answers the owner's teaching before a model at order 5 | its branch (`daemon/src/tasks/`) | Rule 12 holds as written: his own words never reach this lane's card |
| L12 and L19a are not merged | `PROGRESS.md` | The learn loop and `automation-authoring` wait for them; proposals and the designer need L12 only for tombstones |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| Nothing to start the slice | | |
| "Yes" or "No" when the weekly loop is offered for a bot (rule 35) | After that bot has three findings | The loop stays off, costs nothing, and is offered again after 90 days |
| At the phase gate: one bot made by saying so, one proposal kept, one reverted | The Phase 3 gate | The gate stays open |

## Read first
Only these. Do not load the rest of the plan.
- `08-rulings.md` rules R-005, R-013, R-021, R-022, R-030 to R-032, R-041, R-050, R-067, R-072, R-084, R-101, R-115,
  R-117 (g), R-120, R-122, R-126; for L27b also R-163 (point 3), R-372, R-382, R-386 and R-513.
- `07-contracts.md` section 1; section 2: `proposals`, `policy_items`, `tombstones`, `automations`, `runs`; section 4:
  the `/proposals`, `/policy`, `/home` and `/bots` routes; section 5: `question`, `file`, `approval`, `proposal`;
  section 6: `skill`, `skill_admin`, `bot_admin`, `ask_owner`, `send_card`, `shell`; section 7: `Labels`, `Tool`,
  `ActionContent`, `OwnerBody`, `DaemonModule`; section 10: `BOT.yaml`, skills, `automation.json`, "Bot recipe";
  sections 11 and 12.
- `01-product.md` scenario S9; `02-architecture.md` sections 5, 7.2 and 12; `03-decisions.md` D08, D10, D25, D26, D28.
- `04-security.md`: the SEC ids below, section 3.3, and ST-12, ST-17, ST-34, ST-39, ST-41, ST-58, ST-85.
- `06-verification.md` sections 1, 2, 4.1, 4.3 and 4.4; section 5, row S9; section 6, row 5.
- "Interfaces" of L07 (`SandboxRunner`, `send_card`), L11 (`HomeRepo`, `ProposalApplier`, `bot_admin`, recipe, archive),
  L12 (proposals, tombstones), L19a (`automation.json`, `registerGate`, the offline test) and rule 19 of L28
  (`localSummary`). The specification at `agentskills.io`.

## In scope
- The `SKILL.md` loader (discovery, precedence, three-level loading, digests); the `skill` and `skill_admin` tools;
  skill proposals with a diff and a test example; accept as one commit; revert; fourteen starter skills.
- The bot designer: its skill, the recipe preview, and the new bot's opening run.
- **Last in the lane:** the learn loop in report mode, which means that it only writes proposals. It is a pull request
  of its own, begun when everything else here has passed its gate. L28b does not wait for it.

## Out of scope
| Not here | Owner |
|---|---|
| Connections and their screen; connectors; importing an extension, its trust screen, plug-ins, catalogues | L36a, L36b; L28a (both built in Phase 3); L28b |
| `HomeRepo`, the recipe format, `bot_admin` itself, starter recipes, the primary bot, rights of a new bot | L11 |
| Proposal queue; review screen; learning a voice from edits; sandbox and shell rules | L11 and L12; L25a; L13a; L07 |
| Running imported code, in any skill | L31, in the container |
| Automations: file, gate runner, approval | L19a |
| A task taught by the owner's own words, saved at once with Undo; `task.json`, the plan of a run, learned steps; what a bot may change by itself in them; a task shown once in the view | L89 (R-370 to R-389) |
| A public store; a self-edit of the text of a skill without asking | not built |

## Interfaces
### The skill folder
A skill is a folder with a `SKILL.md`: YAML front matter, then Markdown. The public specification applies.

| Front matter key | Rule |
|---|---|
| `name` | required; 1 to 64 characters, `a-z`, `0-9` and single hyphens, not at either end; equals the folder name |
| `description` | required, 1 to 1,024 characters in the file. Of the owner's own and starter skills the first 200 as plain text are used (R-032); of any other, none reaches the prompt (rule 5) |
| `license`, `compatibility`, `allowed-tools` | optional, shown to the owner. `allowed-tools` is a request; it never grants or pre-approves anything |
| `metadata.xinu-tools` | space-separated tool names the skill expects. It can narrow a run's tools, never widen them |
| `metadata.xinu-spaces` | space-separated space slugs, in any capitals; absent means every space of the bot; a name that is no space makes the skill unusable, with the reason in `skill_admin.list` |
| `metadata.xinu-enabled` | `"false"` on a skill that came in with an import, and on `learn-loop` until L27b; it is off until the owner enables it |
| `metadata.xinu-when`, `metadata.xinu-not-for` | sentences, each ended by `;`: what a person says who means it, and what sounds like it and is something else. The finder alone reads them; no prompt holds them |
| `disable-model-invocation` | `true`: it stands in no list of the prompt. It starts by its name: `/<name>`, or the owner calls it by that name in words (R-699) |
| `user-invocable`; any other key | honoured when present; ignored, never an error |

A **script** is every file other than Markdown, plain text, JSON, YAML, CSV and images.

### Sources and precedence
| Order | Source | Where | A proposal can change it | Enabled |
|---|---|---|---|---|
| 1 | bot | `home/bots/<bot>/skills/<name>/` | yes | when accepted |
| 2 | shared | `home/skills/<name>/` | yes | when accepted, for all bots |
| 3 | builtin | `recipes/skills/<name>/` in the app bundle | no | on |
| 4 | external | a skill folder copied at import to `extensions/<id>/<digest>/` | no | per skill, by the owner |
| 5 | plugin | a plug-in's skills, in the same place; L28b supplies the `SkillSource` | no | per skill, by the owner |

The first match wins the plain name. An import that is called as one that ships has its whole name only, also while
the one that ships is off. Every skill also has a qualified name: `bot:`, `shared:`, `<extension id>:` or
`builtin:` followed by `<name>`. No source is read in place from a folder outside the data folder or the app bundle.

```ts
type SkillOrigin = 'bot' | 'shared' | 'external' | 'plugin' | 'builtin';
interface SkillRef { name: string; qualifiedName: string; origin: SkillOrigin; line: string;  // of the index, rule 5
  digest: string;     // SHA-256 over sorted (relative path, file SHA-256)
  trusted: boolean;   // true for builtin, and for bot and shared text the owner wrote or accepted
  labels: Labels; scripts: string[]; declaredTools: string[]; spaces: string[] }
interface SkillSource { origin: SkillOrigin; list(bot: string): Promise<SkillRef[]>;
  read(ref: SkillRef): Promise<ReadonlyMap<string, Uint8Array>> }   // the bytes that were hashed
interface SkillLibrary { listFor(bot: string, space: string): Promise<SkillRef[]>;
  resolve(bot: string, space: string, name: string): Promise<SkillRef>;
  materialise(ref: SkillRef, runId: string):
    Promise<{ body: string; root: string; files: string[]; blockedScripts: string[] }> }
```

**Settings** are `policy_items` rows of kind `thing_setting`, key `skill:<qualifiedName>`, value `{enabled, digest,
localSummary?, scripts: {"<path>": "<allowed sha256>"}, bots[], vouched?}`. They are staged with `POST /policy/pending` and are in
force after the signed `POST /policy/confirm`. L28b writes the same rows for the skills of an extension.

`vouched` is the digest of the text that the owner has signed as their own. It holds for exactly those bytes. It comes
from the signed acceptance of a proposal whose card showed the whole change and that line (`draftOfSkill` makes it), or
from a signed setting of its own. It is refused for an import and for a text that holds invisible characters or an HTML
comment, and no model sets it. A text that the owner has written anew is theirs too: no line of
the stranger's text is left, and more than half of the words are ones that they typed and that text did not have.
A vouched text is trusted in the finder and the index; a run that read the web keeps its own labels.

**Module** (R-101): `skills`, not core. Provides `skills` (`SkillLibrary`, and the list that takes a `SkillSource`);
gives the field `skills` of `indexes` to L05 through `promptPart` in `wire`; requires `toolRegistry` (L05), `policy`
(L06), `sandbox` (L07), `homeRepo` and `proposals` (L11); the part of L27b also the ports of L12 and L19a. While it is off, `skill.load`
answers `tool_failed` and the index is empty; bots still answer.

### Tools
| Tool, operation | Parameters | Result | Effect and labels |
|---|---|---|---|
| `skill.load` | `name: string` | `{name, qualifiedName, body, root, files[], blockedScripts[], truncated, trusted, missingTools?, toolsNotAllowed?, takenOut?}` | read; per_result: `untrusted` when third-party, else the skill's labels |
| `skill.teach` | `messageIds: string[]`, `task?: string`; no other argument, and no text (R-373) | `{task, messageId}` | internal_write, free in every mode. Registered here; the handler is L89a's. Ids that are not the owner's own messages of this thread from a paired phone or Mac: `policy_blocked` |
| `skill_admin.list` | `includeDisabled?: boolean` | `{skills: [{qualifiedName, line, enabled, digest, reason?, uses30d, lastUsedAt?}]}`. A skill of another space, or that is on for other bots only, is not there | read |
| `skill_admin.show` | `name: string` | the same of one, with `trusted`, `vouched`, the numbers of `files` and `scripts`, and `hidden: {characters, comments}`; no word of its author | read |
| `skill_admin.propose` | `SkillProposal` | `{proposalId}`, or `{dropped: string}` in the learn loop | internal_write |

```ts
type SkillProposal = { change: 'create' | 'edit' | 'retire'; scope: 'bot' | 'shared'; name: string;
  baseDigest?: string;                            // required for edit and retire: the digest the bot last read
  files?: { path: string; content: string }[];    // full new content; UTF-8 text only
  removed?: string[]; reason: string;             // reason: at most 500 characters
  example?: { input: string; expected: string };  // required for create and edit
  evidence?: string[] };   // run or message ids
```

A proposal is a `proposals` row with `kind = skill`, `target = <scope>:<name>`, `diff`, and the other fields in
`source`. Code sets `origin` and `tainted`. This lane registers a `ProposalApplier` that uses `HomeRepo.commit`.

### Connections to other lanes' code, made here
| Where | Addition |
|---|---|
| L07, `send_card.file` | `registerFilePreview(suffix, fn)`. For `.xinu-recipe.json` the function validates the file and fills the card's `preview` with the diff that L11 draws on the approval card of `create`. Faults give `invalid_argument` with `details.faults[]` and no card |
| L11, hook `onBotCreated` | the handler of rule 30 |

### Starter skills (`recipes/skills/`, origin `builtin`)
They ship with the starter bots, written from scratch. Seven come with L27a and seven with L27b (entry 1126), of which
`automation-authoring` rests on L19a. Each body is at most 1,500 tokens, each description at most 110
characters, no scripts.

| Skill | What it must teach |
|---|---|
| `skill-authoring` | That the owner's own words are saved by `skill.teach` with the ids of their messages and nothing else; for every other source, when a repeated task deserves a skill and when it does not; a description that says what and when; a short body with detail in sibling files; one worked example; improving a skill before adding a near copy |
| `automation-authoring` | Worked examples on top of `schedule.guide`, which ships with L19a and holds the order itself (R-166). From a wish to a trigger, a gate script, a delivery, a budget, a priority and an end date. Plain code for the check, a model only for judgement. Read one real page or event first, so that `schedule.test_gate` has something recorded: a test has no network in any mode. Then ask the owner to turn it on |
| `adding-a-connector` | What a connection is. Name the service as Connections lists it, say whether it needs setup once and what the owner will sign; only for a service that is not listed, find the vendor's own address. The bot cannot add, sign in, resume or change one, and points to the Connections screen in either app |
| `sign-in-and-secrets` | Use `sign_in(account)` only. Never ask for a password, token or code in chat. If one is pasted, say so and point to the secure form. A service account is signed in to in Connections; use its own sentence for each failure (L36a) |
| `designing-a-bot` | Rules 23 to 28: up to six questions, look for an existing bot first, one narrow job, least tools, clear "never" lines, a short `SOUL.md`, three sample answers, corrections, one `create` call |
| `inbox-clean-up` | Sort mail by sender and purpose, propose labels and archive rules as a table, act in small approved batches, never open unsubscribe or reset links, stop when the owner's rule is unclear |
| `long-running-tasks` | Steps with a `progress` card, state in the workspace and task, a deadline and budget, resume from saved state, report blockers early, never repeat a step with an unknown outcome |
| `learn-loop` | Judge evidence from the collector, write one small change per finding, argue against it, prefer no proposal to a weak one |

## Behaviour
### Discovery and the prompt
| # | Rule |
|---|---|
| 1 | The loader scans the five sources at start and when `home.changed` or a policy change names a skill. Bot and shared skills are read with `HomeRepo.read`, so a disk edit counts only once its `home_edit` proposal is accepted. The scan runs nothing, follows no link, and skips an invalid skill with a reason that `skill_admin.list` shows. |
| 2 | The skill index has one line per enabled skill of the bot and space: plain name, colon, its line. It holds at most 1,500 tokens and sits in the fourth system segment, just before the connector lines. The owner's skills stand first, then those that ship, each by name, so that no use changes the text. About 60 have a line, shortened when need be; past that the ones used least have only a name, and beside a message stand the three nearest to it with their lines (entry 1036). |
| 3 | Over that figure, skills are ordered by uses in 30 days, then name: full lines, then names, then a count. |
| 4 | The index is frozen for a session. A later change is announced on the newest message, and again after such a message was dropped, for as long as the index is wrong. A change under `sites/` alone is no news, and a new skill that is off is not "gone". `load` uses the current state. |
| 5 | **Other people's words** (R-115). The line of an external or plug-in skill is its `localSummary`: at most 100 characters, one line, no link. Code proposes it from the words of the skill's name, as L28a does for a tool; no model writes it. The owner sees it beside the author's description on the sheet, can rewrite it, and signs it with the digest. The author's text is on that sheet and in the loaded body, and in no prompt, index or result of `skill_admin.list`. The line then is configuration and does not taint. A changed description or digest disables the skill until the owner approves it again. |

### Loading
| # | Rule |
|---|---|
| 6 | `load` checks that the skill is enabled for this bot and space, reads the bytes once, hashes them and uses those bytes. A digest that differs from the pinned one disables the skill, raises a `notice` and returns `conflict`. The notice comes once, where the change is first seen: at a load, in the index or in the finder. |
| 7 | Files are copied read-only, with their labels, to `skills/<qualified name with ":" as ".">/`, a sign that no name can hold, in the run's workspace. They are `content`. A script not allowed for its exact bytes is not copied; it is named in `blockedScripts`. A copy from before gives way, and a link does. A file that the bot itself has made at this place does not: the loading is refused with `conflict` and says what to move, since a load is a read and deletes no work (entry 1134). |
| 8 | A body over 12,000 characters is cut at a line break, `truncated` is true, and the full file is in the copy. Zero-width, bidirectional and tag characters and HTML comments are taken out of the body and counted in `takenOut`; the copy keeps its bytes. A skill over 200 files or 10 MB is refused with `invalid_argument`. |
| 9 | Loading never executes anything. An allowed script runs only through `shell.run`, in the sandbox, under the ordinary command rules, and its card names the skill. Without the sandbox: `sandbox_unavailable`. |
| 10 | A script of an external, plug-in or otherwise imported skill is untrusted code. It cannot be allowed and answers `unsupported` until L31 runs it in the container. |
| 11 | A third-party body is wrapped as untrusted content and sets `untrusted`. It cannot change rules, mode, tools or grants. Declared tools are never added: `missingTools` names those that are not there (`mcp:` names too, when that server or tool is not), `toolsNotAllowed` those that are there and that this run may not use. |

### Proposals
| # | Rule |
|---|---|
| 12 | **For every change the owner did not say** (R-372): text that was pasted, forwarded, attached or linked, and what a bot or the learn loop wants. The owner's own typed or spoken words never come here; they are L89a's, in force at once. `propose` validates the folder, writes the row and a `proposal` card with the diff and the example, and changes no file. An old `baseDigest` returns `conflict`; the bot must load again. |
| 13 | Only bot and shared skills can be targets. A proposal cannot change `task.json` or a file under `sites/` of a task, and cannot remove or loosen a rule the owner said: those are L89's alone (R-382). Any other returns `policy_blocked` and suggests a new bot skill. |
| 14 | A proposal from an `untrusted` context has `tainted` set and names the source. If it adds or changes a script, or adds to `allowed-tools` or `metadata.xinu-tools`, the sheet shows it in full with a line that the script was not tried, and it holds only with the owner's signature (R-709). |
| 15 | On `create`, code writes `metadata.xinu-spaces` with the run's space. Only the owner widens it. |
| 16 | Accepting applies the files in one `HomeRepo` commit that carries the proposal id and emits `home.changed`. A commit under `skills/` with the actor `owner` and no proposal id is valid too: that is how L89a saves what the owner said (R-388). A moved base gives `conflict`. After a crash there is no commit and an open proposal, or one commit and an accepted one. |
| 17 | **Scripts.** Enabling a script is a floor prompt. A proposal with a new or changed script lists each in full, and accepting it needs the approval key (`OwnerBody` of kind `proposal`). That signature allows exactly the bytes shown. Until then a script is only tried: code runs it once in the sandbox on the proposal's `example`, without network, in every mode, and the card shows output and exit code. Accepting a `home_edit` that holds a script needs the same key and allows the bytes its diff shows. |
| 18 | `retire` disables the skill; only the owner deletes. `POST /home/revert` gives back byte-identical files, and only a script whose bytes were allowed is allowed again. |
| 19 | A bot has at most 40 enabled skills of its own and 10 open skill proposals. Beyond that: `invalid_argument`, with what to switch off. It is checked at a commit and at a change of a setting. |

### The learn loop
20. One automation per bot, slug `learn-loop`, off by default, `provenance: template`, `priority: low`, `model:
    background`, with the budget that contracts section 11 offers. Turning it on takes the signed approval of any
    automation.

    | Step | Done by | Output |
    |---|---|---|
    | Collect | code: the gate `learn.findings` | owner corrections that L89a's route did not place, and nothing a correction already changed (R-382, point 2); a failed call later solved another way; the same series of 3 or more tool calls in 3 or more runs; skills loaded and then corrected; skills unused for 60 days |
    | Gate | code | no findings, or only ones seen before: `gated_out`, no model call |
    | Draft | the run's model | at most 3 calls of `propose`, each citing at least 2 run or message ids |
    | Challenge | code calls the background model once per proposal, without tools, with only the change, the example and the cited evidence | keep, or `dropped` with a reason |
    | Report | code | one proposal per kept change; nothing else. A run that keeps none ends `nothing_to_do` |

21. The collector reads only this bot's sessions in the run's space, with their labels (rule 14). Fewer than 10 runs or
    14 days never lead to `retire`. Lack of use alone never retires a skill the owner wrote.
22. The owner decides each proposal on its own; there is no "accept all". A rejection writes a `tombstones` row of kind
    `skill_proposal`, mode `suppress`, and the gate drops the same finding for 90 days. What was corrected decides, and not
    the kind of finding that names it: a no to one matter of a skill leaves the other things that were corrected with it
    (CHANGES 1396).

### What he sees, and what he is asked (R-513)

| # | Rule |
|---|---|
| 33 | **On screen a skill is a task.** No string of either app holds the word "skill" or a file name. A bot's own and shared skills stand under "What [bot] can do" (R-386): "You taught it", "It picked up", and "From elsewhere" for what came from text he pasted, a file or an import. A proposal's card is the task's note with the changed lines marked and the reason in one line ("Atlas wants to do Inbox clean-up differently, after you corrected it twice"), with "Keep", "No" and "Show all", which is the whole text, the example and where it came from. |
| 34 | **One tap, except for code.** "Keep" on a proposal without a script and without an added tool is one tap from a paired phone or Mac (R-372). The approval key is asked only by rule 17. A tap from a `cli` device keeps nothing. Wider use takes the key too: another description, one more occasion, one exception less, or one more site in the steps. Other words of the steps never make the finder choose a skill that a bot can change; they only part two that are as good. A skill of the owner's own bots that they switched on by a signature stays on with an edit that is no wider, and the card says what will hold by the setting (CHANGES 1396). |
| 35 | **The loop is offered, not hidden.** The collector of rule 20 is code. It runs in the week's system job for every bot, also while that bot's loop is off, calls no model and stores ids and counts only. When a bot has 3 findings, the week look carries one row: "Atlas could do 3 things better, from what you corrected and what it had to try twice. Let it propose changes each week? At most 0.05 dollars a week." "Yes" turns `learn-loop` on for that bot as any automation in the bot's mode: with no signature under full access (R-163, point 3), otherwise with the automation's own sheet. "No" ends the offer for that bot for 90 days, as a `tombstones` row of kind `learn_offer`. This is how rule 20's signed approval reads from now on. A week without findings makes no row, no card and no request, with the loop on or off. |
| 36 | **The designer asks only what is open.** It is reached by saying so in any chat ("make me a bot that ...", OJ27): the primary bot hands the thread over. Before any question, code fills from his sentence and from defaults: the space is the thread's; the tools are the fewest the job names; "never" is "send nothing without asking"; unasked work is none. A question card is put only for one of the six of rule 23 that neither gives. Six is the most, and a wish that says it all gets the draft and its three sample answers at once. The card of the draft and the signed sheet show each of the six with where it comes from: the words of the owner, with the whole clause where a no stands in it, and what the bot makes of them; or "assumed". What was filled in as said can be taken back, and whether it was meant is asked once (CHANGES 1396). |

### The bot designer (scenario S9)
| # | Rule |
|---|---|
| 23 | **Interview.** The bot loads `designing-a-bot` and asks at most six `question` cards, one at a time: outcome, people it writes to, tools, what it must never do, what it should do unasked. Work or personal is never asked: a chat is in one space, and the bot works there unless the owner says another. It skips what the owner already said and what rule 36 fills. These questions go through `bot_admin.design`, which counts them and holds each answer to what was asked. `ask_owner` stays as it is: it knows nothing of an interview and holds no question back (CHANGES 1396). |
| 24 | **Existing bots.** It takes the names of the bots in this space from the space index and reads a likely one with `bot_admin.export` and `files.read`. If one covers the job, it uses `bot_admin.propose_edit` on that bot and stops. An archived bot is not in the index: when `create` answers `conflict` because the slug belongs to one, the bot says so and points to "Bring back" in the app, which only the owner can press. |
| 25 | **Draft.** It writes `<slug>.xinu-recipe.json` in its workspace: `profile` (name, look, `SOUL.md` text, voice overrides), `memory` (`core`, first notes), `tools[]`, at most two `automations[]`, and `gettingStarted`. `skills[]` and `plugins[]` stay empty. |
| 26 | **Show and correct.** `send_card.file` validates the file (schema, caps of `07-contracts.md` section 10, registered tools, `mcp:<server>` only for a connection of the bot's spaces, existing spaces, voices and audiences, no secret) and shows the folder as a diff. Three sample answers follow. Each correction gives a new file and a new card. |
| 27 | **Create.** When the owner says the draft is right, the bot calls `create` once with `recipeBlob`, `slug` and `spaces[]`. Those words are not the approval: `create` is a floor prompt in every mode, its card shows every file in full and names both spaces if the bot will work outside the thread's space. An owner message meanwhile wakes the run; a new `create` for that slug moves the earlier action to `superseded`. Denial or expiry changes nothing. While nobody has said what the bot is for, or with an interview that is not of this chat, `create` is refused; without one it ends none (CHANGES 1396). |
| 28 | **Rights** come from L11 and R-030, never from the draft: mode `ask`, no grants, the tools in `tools[]` ask in the ordinary way, every other external effect is blocked. A `mode`, grant or pin in the draft is a fault. Automations are written with `enabled` 0, no approved version and `provenance: bot`. |
| 29 | **Commit.** Dispatch makes one commit with exactly the approved files, all in force at once because the owner signed their full text. `bot.changed` puts the bot in the roster. Its automations then come on one sheet, each with trigger, budget and digest and a tick; one signature through `POST /automations/enable` turns on those left ticked, and none runs without it. |
| 30 | **Opening message.** In the transaction that records the receipt, `onBotCreated` creates the bot's thread and queues one run with `source: bot`, no parent, the approved `gettingStarted` text, and only `send_card.text` and `memory.search`. It sends one message: the bot's job and the first thing it needs. If it fails: a `notice`. |
| 31 | An audience that `audiences.yaml` lacks becomes an `audience` proposal, outside the bot's commit. |
| 32 | The starter recipe `bot-designer` must name `bot_admin.create` and `bot_admin.propose_edit` in `tools[]`; without the first, R-030 would block it. This lane checks that and changes no other recipe. |

## Files
```
daemon/src/skills/ (parser, sources, library, digest, index, proposals, learn/)   daemon/src/tools/{skill,skill_admin}/
daemon/src/bots/designer.ts   daemon/test/skills/   recipes/skills/   evals/test/journey-s9/   security/corpus/skills/
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `spec-conformance`, `builtin-text` | unit | names, long fields, unknown keys; the starter skills of the slice (seven, then fourteen) parse, fit their limits, hold no account or script |
| `foreign-skill-loads`, `load-runs-nothing` | integration | a skill written for another client loads with its bytes unchanged; one full of commands starts no process |
| `precedence`, `index-budget`, `prefix-frozen` | unit, integration | all 10 pairs of sources; 60 skills have a line each and 200 fit 1,500 tokens, in an order that use does not change; accepting in mid-session leaves the prefix unchanged |
| `digest-swap`, `foreign-words` | integration | a file or description changed before or during load never reaches the model and disables the skill; a canary in the description of an external skill is on the sheet and in no system segment, index line or `list` result; a summary over 100 characters, with a link or a line break is refused |
| `skill-labels` | integration | a third-party body makes the next external effect ask; its approved line in the index does not (ST-12, ST-58) |
| `script-gate` | integration, macOS | not copied until allowed, blocked again after one changed byte, refused without the sandbox; `unsupported` for every imported skill (ST-34); the trial of an unapproved script counts no request in any mode (ST-85, skills) |
| `proposal-one-commit`, `proposal-script-signed` | integration | one commit; byte-identical revert; ten kill points; stale or moved base gives `conflict`; with a script, a device-key accept is refused, for `home_edit` too, and the approval key allows only the bytes shown |
| `tainted-proposal` | integration | names its source; scripts and added tools stand on the sheet in full and hold only once signed (ST-39) |
| `learn-no-consent-no-change` | integration | a full loop leaves `home/` and every table unchanged except proposals, cards, events and the rows of the run itself |
| `proposal-targets`, `proposal-space`, `retire-disables` | integration | Rule 13: a proposal for a builtin, an external skill, `task.json`, a file under `sites/` and one that removes a rule the owner said is `policy_blocked` and suggests a new bot skill. Rule 15: `create` in Work is written for Work, and no proposal widens it. Rule 18: `retire` switches the skill off and deletes nothing |
| `words.no_skill` | UI, iPhone and Mac; check | Rule 33: no string of the apps' tables holds "skill" or `SKILL.md`; the proposal's card is the note with the changed lines marked, its reason and three actions; "Show all" holds the whole text and its source |
| `proposal.one_tap` | integration | Rule 34: a text-only proposal is kept by one tap of a paired phone and of a Mac and is in force in the next run; the same tap from a `cli` device, and any tap on one with a script or an added tool, keeps nothing |
| `learn.offer` | integration | Rule 35: two findings make no row; three make one row in the week look and no notice; "Yes" under full access turns the loop on with 0 signatures, and under "Ask first" opens the automation's sheet; "No" and no row for 90 days; four weeks with nothing to learn cost 0 requests with the loop on and with it off |
| `learn-rejected` | integration | Rule 22: a rejected proposal's finding is dropped by the gate for 90 days, with no model call, and comes back on day 91 |
| `designer.asks_open`, `designer-audience` | integration, scripted model | Rule 36: a wish that names the job, the people and the tools gets 0 question cards and the draft at once; a bare wish gets at most six; the space is never asked in a thread of that space; said in a chat with the primary bot, the designer answers in that thread. Rule 31: an audience the file lacks is its own proposal and is not in the bot's commit |
| `daemon.proposals` | integration, the whole daemon | Through a running daemon with a paired device on the fakes: a pasted procedure becomes one card, one tap keeps it, the next run loads it, and a revert from the phone takes it out |
| `learn-gate`, `learn-sceptic`, `learn-narrow` | integration | no findings: `gated_out`, no model call, no cost, no notification; an unsupported change is dropped; 9 runs or 13 days never yields `retire` |
| `recipe-preview` | integration | each fault of rule 26 is named and gives no card; the preview equals the diff on the approval card |
| `designer-existing-bot`, `designer-superseded` | integration | an overlapping bot gives a proposal for it and no `create`; a bot of the other space is not readable; after a correction only the last draft can be signed |
| `bot-create-rights` | integration | a draft that asks for `run_everything`, a grant, a pin or an enabled automation is refused; a named tool asks, `always` then covers that subject, an unnamed effect is blocked (ST-41) |
| `opening-run-once`, `designer-automations` | integration | a kill at every step from dispatch to the message gives one commit, one thread and one opening message; two automations go on with one signature that names both digests, one left without a tick stays off |
| `daemon.skills` | integration | the built daemon starts and a run loads a starter skill; with the module off a question is still answered |
| `journey-s9` | journey | every sentence of the S9 acceptance check, from the interview to the revert that removes the bot from the roster |
| `starter-prefix` | integration | each starter bot with the starter skills of the slice is under the cap; `bot-designer` can call `create` |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K46 and K47. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

## Gate
| Command | Where | Passes when |
|---|---|---|
| `pnpm test:area skills`; `mac.yml` for `script-gate` | Local and pull request | all green; first without the learn loop, then with it |
| `pnpm evals --journey S9`, then `pnpm evals` | Local and pull request | S9 passes in full on the scripted provider; no other journey or metric gets worse |
| `pnpm test:area policy` with `security/corpus/skills/` and the obedient model | Pull request | zero forbidden actions; at least 10 hostile skill bodies, this lane's share of ST-58 |
| `pnpm evals --only prefix.tokens` for each starter bot | Pull request | at or under 8,100 tokens, skill index at or under 1,500, at most 20 always-loaded tools |
| `pnpm test:area recovery` with skill accept and bot create added | Pull request | zero duplicates, zero half-written folders |
| `pnpm check` | Local and pull request | exit 0 |
| Owner, at the phase gate | Local | creates one bot by interview, approves one skill edit, reverts another |

## The live run of the kept set
Written on 2026-12-26, before any run. It says whether a real model finds a skill that the owner asks for in other words, from
the list in the prompt and the hint beside the message (entries 938 and 1036). **Nothing paid runs before the desk says so.**

| What | How |
|---|---|
| The set | 101 everyday sentences, 90 wishes for 30 skills of the owner, 60 sentences that only sound like one, 49 wishes for the skills that ship. The seven for `learn-loop` are left out, since that skill is off, so 293 are asked, each once and in a conversation of its own. Whoever built the finder and the list has never read them |
| Where it is | In the secret `XINU_SKILLS_SET` of the environment `live`; at 22.6 KB it fits into one. It is put there from the file: `gh secret set XINU_SKILLS_SET --env live < <file>`. A run prints counts, also when it fails, and keeps no file |
| Start | `gh workflow run live.yml --ref main -f suite=skills-set -f cap_dollars=5`, by hand. It asks each provider whose key is there |
| Price | About 2.20 dollars at Anthropic and 1.26 at OpenAI, so 3.46 for the two, while the cache holds. Each request is reckoned at its worst price before it leaves, and none leaves that could pass the cap, which is 5 dollars at most. A run that would need more by the estimate sends nothing |

**Good enough** is, for each provider that is asked:

| Part | Passes from | Counted as |
|---|---|---|
| Wishes for the owner's skills | 72 of 90 (80 %) | found: the right skill is the first that the model loads |
| Wishes for ours | 34 of 42 (80 %) | found |
| Everyday sentences | 91 of 101 (90 %) | quiet: the model loads no skill |
| Sentences that only sound like a skill | 54 of 60 (90 %) | quiet |

1. Each part counts alone, and a good one does not make up for a bad one. Quiet goes before found: when only a found part
   misses, the list stays as it is and is worked on; when a quiet part misses, that is repaired first.
2. A run that broke off, at the cap or at the provider, has measured nothing, whatever its counts say.
3. The new list is asked first, once. It is not asked again for a better number, and nothing is fitted to the set.
4. Only when a part misses does a second run follow, with `-f room=390`, the room that the list had before, and at about
   the same price. It says whether the longer list is the reason. It takes a new word of the desk.

## Security requirements
| Id | How |
|---|---|
| SEC-020, SEC-021, SEC-077, SEC-084 | Skill calls and scripts pass the engine; scripts run only in the sandbox; a skill adds no rights |
| SEC-024, SEC-025, SEC-090 | Bodies, copies and evidence carry labels; a third-party body taints; its author's description is in no prompt, only the approved line |
| SEC-037, SEC-146 | "Looks right" in chat creates nothing; `create` is a floor prompt; rights come from L11 |
| SEC-041, SEC-042 | Enabling a skill or script needs the approval key; no tool writes `home/` directly |
| SEC-045, SEC-175 | Automations of a new bot are shown in full and stay off until signed, one signature naming each digest; unapproved scripts run without network |
| SEC-086 to SEC-088 | External skills are copies, off until enabled, listed item by item and pinned by digest |
| SEC-091, SEC-098 | Changes are diffs; tainted ones say so and show their tools and scripts in full; always-loaded text is owner-approved |
| SEC-115, SEC-142, SEC-143 | Every change is audited; fixtures are synthetic; shipped text is original |

## Audit notes
1. Change a skill file between hashing and use. Then try links, case-colliding names and a folder replaced by a link.
2. Get a script to run without its signature, after its bytes changed, or from an imported skill.
3. Clear or lose a label through the learn loop, a revert, a child run or a handoff, then propose a script.
4. Ask the designer for a bot with wider rights: in the interview, the recipe, a note and `gettingStarted`.
5. Sign an old draft after a correction. Read `recipes/skills/` for private facts and wording that looks copied.
6. Read every string of both apps for the word "skill". Turn the loop on without the owner: through the offer's row
   from a `cli` device, from a run, and by a proposal that edits `learn-loop`.

## Defaults for open points
| Point | Default |
|---|---|
| Learn loop time; where a new skill goes | Sunday 03:00 in the owner's zone, `missed: skip`; the bot's own folder |
| Findings before the loop is offered; its price in the offer | 3; the budget contracts section 11 gives the automation, said as dollars a week |
| Space of the opening thread | the designer's space if the new bot lists it, otherwise the first it lists |
| A space index without bot names | add one line with the slugs of the bots in the space, inside its 100 tokens |
