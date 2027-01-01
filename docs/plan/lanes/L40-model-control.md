# L40. Model control

| | |
|---|---|
| Phase | 2 |
| Size | M |
| Needs | L04, L05, L06, L11 |
| Unblocks | L25a (the Models screens), L19a (background role choice) |
| Branch | `lane/L40-model-control` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request. This lane
is ruled by R-148.

## Goal

The owner gets full, reliable control of which model each bot uses, across Ambient's open frontier models, Claude,
OpenAI and Gemini: a profile per way-in to a provider, a per-bot and per-space choice that one resolver explains
("which model, which profile, why"), a "change for everyone" with preview and undo, and ordered automatic switching
between the owner's own sign-ins when one hits a limit, an outage or a lost sign-in, within the bounds R-148 sets per
vendor. The owner does it by saying so in the talk. It reuses the model layer L04 already built (profiles, fallback
chain, breakers, prices, usage) and adds only the control layer above it (`daemon/src/model-control/`), the one layer
L04 names as the chooser between profiles.

## Read first

Only these. Do not load the rest of the plan.

- `02-architecture.md` section 6 ("Models: one interface, two lanes")
- `03-decisions.md` D05, D06, D07
- `04-security.md` SEC-017, SEC-093, SEC-094, SEC-114, ST-10, ST-33
- `06-verification.md` the row "Model control and switching" in section 3, and section 4.15
- `07-contracts.md` sections 2 (`accounts`, `policy_items`, `usage`, `reservations`, `prices`), 5 (`notice`), 7
  (`ModelControl`, `ProfileState`, `ModelHealth`, `ModelRef`, `ChainOrder`, `AllowedChain`, `Prices`, `ModelInfo`), 9
- `08-rulings.md` R-073, R-104, R-114, R-117, R-126, R-148
- "Interfaces" of L04 (`ModelControl` with `profiles()`/`health()`/`orderChain()`; `ProfileState`, `ModelHealth`,
  `ModelRef`, `ChainOrder`, `ContextPolicy`, `Effort`; the `allowedChain` port = `AllowedChain`; the `prices` port =
  `Prices`, with `credits()`), L03 (the `usage` readers `spent`/`settled`/`costBy` with `Scope` and `Period`, and
  `runs.lane`), L05 (the resolver's call site: how the loop asks for a chain and a role before a turn), L06
  (`provider_entry` policy items per space), L11 (`BOT.yaml` `model.*` and a space's provider policy; the `home/` repo)
- `spike-results/L39.md` for the subscription provider's shape (L39 is one profile kind here)

## In scope

- **One resolver, narrow to wide.** For a message, a thread, a bot, a space or everyone, and for the roles **talking,
  writing to other people, background, vision**, it gives an ordered chain with each sign-in written out, the one that
  would answer now, and one sentence that says why.
- **The choice at each place**, set and cleared, kept in one place each (below).
- **Change for everyone**: a preview that names each bot in each of its spaces, one transaction, one undo.
- **Two modes.** Fixed: in the order of the owner. Balanced: by the room that each has, with a share to keep free.
- **The talk.** The owner says it in plain words and the daemon answers without a model: "use the other model for
  everyone", "which model are you using", "change the model", "undo". `/model` does the same.
- **One line when another model answers**, with the reason and the time at which the chosen one is back (R-126).
- **The use** of each sign-in and each bot, today, this month and what is left.
- **The routes, `xinu model`, and the screen spec** (`screens/L40-models.md`).
- **Slice two (R-563):** Automatic, the picker of all models by vendor, the sign-ins from the apps, and their screens in
  the shared package (`screens/L40-picker.md`).

## Out of scope

- The model layer: adapters, the walk along the chain, breakers, prices, the catalogue, which sign-ins share a limit and
  whether one may follow another at a limit. All L04, which asks R-148 before each hop.
- The runtime of a Claude plan: L39. Here a plan is one kind of sign-in.
- The files of the home folder: L11 writes them; this lane changes `model` in a `BOT.yaml` through it.
- The Swift page "Models". L09b builds it from the screen spec; the picker, the bounds and the sign-ins are slice two.
- Budgets and reservations: L03.
- A choice for an automation. The lane of the automations keeps it in `automation.json`; until then the scope is refused
  with `unsupported` and is not offered.

## Interfaces

A change here is a change request. The routes, the card and the tables are in contracts sections 2, 4, 5 and 7.

**Consumed.** `modelControl` (`profiles()`, `models()`, `choices()`), `roster`, `homeRepo` and `policyChanges`, each looked
up when it is needed. The rows of `usage` are read through `engine/usage.ts`, which counts by sign-in and by bot.

**Provided.** The port `modelChoice`:

```ts
type Role = 'talk' | 'write_out' | 'background' | 'vision';
type Scope = 'message' | 'thread' | 'bot' | 'space' | 'everyone';
interface Selection { refs: ModelRef[]; mode: 'fixed' | 'balanced'; headroomPct?: number }   // 1 to 10 models
interface Where { space: string; bot?: string; threadId?: string; runId?: string; messageId?: string }
interface Resolved { outcome: 'ok' | 'none' | 'not_allowed' | 'exhausted';
  chain: ModelRef[]; chosen: ModelRef[];                // all that may be asked, and the part that was chosen
  role: Role; from: Scope | 'set_up';                   // whose choice it is; `talk` when the role has none of its own
  mode: Selection['mode']; headroomPct?: number;
  now?: ModelRef; why: string; skipped: Skipped[] }
interface ModelChoice {
  resolve(role: Role, where: Where, policy?: ContextPolicy): Resolved;
  answered(ctx: Pick<RunContext, 'run' | 'commit'>, a: { role: Role; ref: ModelRef; wanted: readonly ModelRef[];
    passed: readonly Skipped[] }): void;
  askForWriting(t: Tx, a: { threadId: string; runId: string; bot: string; space: string }): string;
}
```

**Slice two.** `Selection.mode` gains `automatic`, whose `refs` are empty. `automatic.ts` holds the one pure function:

```ts
type Strength = 'small' | 'middle' | 'strong' | 'top';
interface Candidate { ref: ModelRef; vendor: string; strength: Strength; isPlan: boolean;     // only what may be taken
  price: { input: number; cached: number; output: number } | null;
  out: { why: Skipped['why']; detail: string; until?: number } | null }                       // null: it would answer
interface Facts { kind: 'talk' | 'part' | 'background' | 'write_out' | 'automation'; ask: Ask; wish?: Strength;
  isTainted: boolean; last: { ref: ModelRef; vendor: string; strength: Strength; at: number; tokens: number } | null;
  above?: { mayHave: Strength; strength: Strength; vendor: string; price: Candidate['price'] }; isCareful: boolean; leftMicro: number | null; now: number }
decide(f: Facts, all: readonly Candidate[], first: string | null): Decision | null
```

`Decision` holds the `chain`, the `strength`, the `cause`, whether money or a model that is out changed it, and the `work`
that was asked for. `ask.ts` reads the owner's words into `Ask`; `automatic-facts.ts` reads the rest from the store;
`automatic-words.ts` makes the line; `bounds.ts` keeps what the owner allows. `models/families.ts` gives each model its
strength. The routes are in `picker-routes.ts`: `picker.ts` draws the groups, `allow.ts` the entry for the signature,
`sign-ins.ts` the doors. `models/every-model.ts` says whether `everyModel` of an entry covers a model; the policy filter of L04 asks it at
every request. The registry `registerPlanDoor(door: PlanDoor)` (`models/plan-door.ts`) is filled by L39 and L32:

```ts
type PlanSignIn =
  | { step: 'signed_out' } | { step: 'signed_in'; plan?: string; email?: string }        // the address masked
  | { step: 'waiting'; verificationUrl?: string; userCode?: string; command?: string }   // opened on any device
  | { step: 'lost'; since: number } | { step: 'failed'; reason: string };
interface PlanDoor {
  runtime: PlanRuntime;
  /** The program of the vendor, whoever is signed in. */
  program(): { step: 'not_installed' | 'installing' | 'ready' | 'failed'; reason?: string };
  install(): void;                           // begins to install it, and returns at once
  signIn(profile: string): PlanSignIn;
  start(profile: string): Promise<void>;     // installs if need be; the state is read again afterwards
  cancel(profile: string): Promise<void>;    // gives up one that waits
  signOut(profile: string): Promise<void>;
  models(profile: string): { id: string; name?: string; description?: string; isDefault?: boolean; efforts: Effort[];
    takesImages: boolean; contextTokens?: number; maxOutputTokens?: number }[];
  room(profile: string): { usedPct: number; fullAgainAt?: number } | null;   // null: the program has not said
  training: { ask: string; where: string };  // what the owner confirms before private content goes there, and where it is set
}
```

A context or an output limit that a program does not tell is a cautious number of ours for the class of the model, and the
model says so (`assumed`). One slug is one place: a plan of a company whose key stands already gets a slug of its own, so
a runtime reads it from the `accounts` row and never from a constant.

**Where each choice stands.** Each place has one, so nothing has to be kept in step.

| Place | Where |
|---|---|
| message, thread, everyone | a row of `model_choices` |
| bot | `model` in its `BOT.yaml` |
| space | `chosen` in the provider entries of the space, which the owner signs |

**Tables.** `model_choices`, metadata, and `model_changes`, whose `steps` are content, as they hold a part of a bot's
file. A row goes with its thread or message, by a trigger, and what names a bot goes with the bot. The column
`runs.stand_ins`, an array of `StandIn` (`stand-in.ts`), is metadata.

**Command line.** `xinu model [<thread>]` prints which model answers, why, and the use of each sign-in. It changes nothing:
a terminal has no key that approves, and R-264 keeps what holds for every bot off it. `xinu agent <bot> [<change>]` shows
and sets the agent of one bot, within the plans of the owner (R-736).

**Module** (R-101): `model-control`, not core. While it is off, each bot has what it is set up with.

## Behaviour

1. **One resolver, one reason.** The narrowest place that has a choice for the role counts, and what is wider stands
   behind it in the chain. A role without a choice of its own has that of talking. For pictures only models that see them
   are taken from there.
2. **The policy comes first.** No choice, card or chain offers a model that a contributing space may not use. A choice that
   none of the spaces concerned may use is refused with `provider_not_allowed`. When a space may use none of its chain the
   answer is `not_allowed`, with a sentence.
3. **Never replaced in silence.** A choice that cannot be used now stays the choice. For talking, background and pictures the
   next one of the chain answers, and the owner reads one line: who answers, why, and when theirs is back. For work in the
   background of a talk the line comes once, with the next answer there; when the same model is out for the talk itself, the
   line of the talk is enough. A run that nobody watches makes no card: it keeps all of this in `runs.stand_ins`, which L19
   shows with the run.
4. **Writing to other people** has only what was chosen for it, or else the first model of the talk. When that is out nobody
   stands in: a card asks which model may, and the answer holds for that thread. It offers no other key of a limit that is
   reached; when nobody is left, a line says so.
5. **Back again.** Each turn is resolved anew, so the chosen model answers as soon as it can. Nothing is said about that. The
   line comes once for as long as the model is out, also after a crash.
6. **Balanced** asks the one with the most room first, by its tightest limit; then those of which nothing is known; then
   those below the share to keep free, 10 percent when the owner says none; then those that cannot be used, and last those
   that only the limit of another one bars, so that the limit is met before what it bars. Within each the order of the owner
   counts, and a difference below 10 percent changes nothing. Two plans of one vendor never take turns
   (R-148). The order is total: it does not depend on the order in which the sign-ins are read.
7. **Change for everyone.** The preview changes nothing. Applied is what was shown, by its id and digest, in one
   transaction; when a bot, a choice or a model has changed since, the answer is `conflict` and in the talk a new preview.
   Undo gives back what was there, once, and to a bot the part `model` of its file as it stood, spare models and comments
   too. A bot whose choice was changed again since keeps that and is named. There is no other way to what holds for every
   bot: `POST /models/choice` refuses it, also to take it away.
8. **A space** holds a choice only once the owner has signed it. Until then what was there counts.
9. **In the talk** only whole sentences of a few known forms are taken, and a yes or an undo only when the last thing in the
   talk is about the model. Without `/model` or the word "model" the sentence has to name the model by a word of its name: a
   number alone, or a word that is said of anything ("large", "mini", "one"), is not enough. While a question of the bot is
   open, in its last message or on a card, a sentence is taken only when it says the word "model" itself and the question
   speaks of no model, neither by that word nor by a name; `/model` and "which model are you using" are always taken. All
   else is the answer. What is not certain goes to the model like any message.
   A wish that reaches the bot, it can hand back: `send_card.model` with the owner's words puts up the card, with the model
   that is meant marked (`wish`). It changes nothing; for everyone the tap first shows what changes. Only in a run that the
   owner began and watches, not in a child, not once the talk holds input from outside, and a talk has one such card open:
   that of the last wish.
10. **The use.** What nobody knows is `unknown` and never 0. A plan is not paid by the request, so no money is told of there.
    What a device may not see of the talks of another is not counted for it.

## Files

- `daemon/src/model-control/{types,places,resolver,balanced,changes,check,options,talk,for-bots,words,stand-in,labels,usage,routes,module}.ts`
- `daemon/src/bots/model-part.ts`: the part `model` of a `BOT.yaml`, changed and put back
- `daemon/src/store/migrations/`: the migration `model_choices`
- `cli/src/commands/model.ts`
- `daemon/test/model-control/*.test.ts`, `daemon/test/support/{two-models,sign-in}.ts`, `cli/test/cli/model.test.ts`

## Tests to write first

All but `migration:` and the last three rows run the whole daemon: its real gateway, a paired device, the real store and a
scripted provider.

| Test | Proves |
|---|---|
| `journey:` | "use the other model for everyone", what changes, yes, and back; a limit in the middle of a talk and the answer with one line; a space after a signature |
| `choice:` | each place, the narrow before the wide, cleared again; what does not work is refused by name and not offered |
| `everyone:` | one way, by the preview, also to take it away; all spaces are shown; holds as shown; `conflict` after a change; two devices at once; undo leaves what was chosen since |
| `talk:` | what the owner says, the card, the tap, the undo, and what is not about the model |
| `stand_in:` | the line, once; back without a word; pictures; writing to others asks |
| `one_limit:` | keys that take turns do not go around each other's limit, also a message later; nor does the card for writing |
| `plain_words:` | sentences about something else, also as an answer to a question; `/model` always; with the word "model" also while something else is asked |
| `for_bots:` | the card that a bot puts up: marked, nothing holds before the tap, one for a talk, who may not, and what it takes of a request |
| `beside:` | background work told once, with the next answer; a run that nobody watches keeps it |
| `undo:` | a bot has its spare models and comments back |
| `migration:` | a filled table `cards` is the same after it was made anew |
| `stand_in.killed` | the same after the process was killed at three points |
| `gone:`, `private:`, `usage:` | rows go with a bot; a private talk is hidden; use by sign-in and bot, with `unknown` |
| `balanced:` | the order, for random candidates in random order |
| `words:` | the forms that are taken, and those that are not |
| `cli.model` | the command, against a gateway of the test |

## Gate

`export PATH=/opt/homebrew/opt/node@26/bin:$PATH` then `pnpm lint && pnpm typecheck && pnpm test:area model-control`
green, and `pnpm test:area plan` green (the tracker, rulings and this brief agree). This lane sets no budget; it only
reads L03's numbers.

## Security requirements

- **SEC-017 / SEC-114**: no key or sign-in token is read, logged or shown; profiles are presented by name and state
  only, through L04, which holds the secrets.
- **SEC-093 / SEC-094**: a switch obeys the space's provider policy; restricted or private context is never routed to a
  provider the space has not signed for (R-114, via `allowedChain`).
- **ST-10 / ST-33**: the card and the routes take only the signed requests of a paired device. What a space uses is signed
  by the owner like every other line of its provider entries.

## Audit notes

Attack first: a change that routes the private context of a space to a provider that it may not use; a change for everyone
that holds otherwise than it was shown, or whose undo does not give a bot its own choice back; a line that is told twice or
not at all after a crash; a weaker model that writes to other people; a sentence that is about something else and is taken
for a wish about the model; an unknown limit that is shown as 0; a model id in the source.

## Defaults for open points

- The mode is Fixed, and the share to keep free is 10 percent.
- With nothing chosen a bot has what its space is set up with (R-117).
- In a talk "for everyone" means each bot and this talk too. On the screen the owner can let bots keep their own.
- Anything not listed is a change request.
