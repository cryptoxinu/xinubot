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
vendor. It reuses the model layer L04 already built (profiles, fallback chain, breakers, prices, usage) and adds only
the control layer above it (`daemon/src/model-control/`), the one layer L04 names as the chooser between profiles.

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

- **Profiles, read through L04.** A profile is one way in to a provider: an API key, an official plan sign-in (Claude via
  L39, "Sign in with ChatGPT" where its terms allow), or a custom OpenAI-compatible address (Ambient, a local server).
  L04 already reads these from `accounts` of kind `provider` and exposes their live state through `ModelControl`. This
  lane does not re-read or re-model profiles; it presents them and chooses between them.
- **One resolver, narrow to wide.** For a message, thread, automation, bot, space or everyone, and for the roles
  **talking, writing to other people, background, vision**, resolve to an ordered `ModelRef[]` chain and a reason that
  says which model, which profile, and why that one. The provider policy filter (`allowedChain`, R-114) is applied
  first, so a space never offers a provider it forbids.
- **Change for everyone.** One transaction that sets the everyone-level default, with a preview of exactly which bots
  change (and which keep a per-bot choice), the option to keep or clear per-bot choices, and a single undo.
- **Switching modes**, as a `ChainOrder` registered with `modelControl.orderChain`: **Fixed** (stay on the first choice,
  move only on a failure) and **Balanced** (the profile with the most room left, move before a limit at a set headroom).
  Triggers: plan limit, rate limit, spending limit, sign-in lost, outage, model retired. Return to the first choice when
  its reset time passes, without flapping. A per-vendor matrix (R-148) decides where switching between the owner's own
  sign-ins is automatic and where it is a one-tap card. A visible notice states every change and why.
- **Usage per profile**: what is left and when it resets (from L04's `ProfileState.quota` and `creditLeftMicro`),
  reported-versus-estimated, and cost today and this month per provider (from L03's `usage` readers). See the interface
  note on the missing `usage.profile` column.
- **Surfaces**: the routes, the `xinu models` CLI, the `/model` chat command with a picker card, and the exact screen
  spec for the phone and Mac Models screen (profiles, defaults, per bot, switching order, usage).

## Out of scope

- The model layer itself: adapters, the fallback chain, breakers, the price table, the catalogue, redaction of outbound
  requests, `trains`, capabilities, effort clamping, the image-capability and context-size checks. All L04. This lane
  calls them; it never re-implements them.
- The subscription runtime: L39. Here a Claude plan login is just one profile kind.
- Writing `BOT.yaml` or a space's provider policy: L11 owns the files; this lane reads them and writes only the
  everyone-level default and the thread/automation overrides it owns.
- The Swift screens themselves: a later Swift builder builds them from the screen spec here.
- Budgets, reservations and the undo window: L03. Spending-limit switching reads L03's numbers; it does not set them.

## Interfaces

A change here is a change request.

**Consumed (owned elsewhere; faked in `daemon/test/support/` until merged).** From L04 (`daemon/src/models/`, real on
`t3/multi-provider-model-layer`): the port `modelControl: ModelControl` (`profiles(): ProfileState[]`,
`health(): ModelHealth[]`, `orderChain(fn: ChainOrder)`); the types `ProfileState`, `ModelHealth`, `ModelRef`,
`ChainOrder`, `ContextPolicy`, `Effort`, `ModelInfo`; the port `allowedChain: AllowedChain`
(`(chain, policy) => ModelRef[]`); the port `prices: Prices` with `credits()`. From L03
(`t3/reliable-action-effects`): the `usage` readers `spent`/`settled`/`costBy` with `Scope`/`Period`, and `runs.lane`.
From L11: `BOT.yaml` `model.*` and a space's provider policy (the bot-, space- and everyone-level defaults).

**Change request L40-CR:** until L04/L05/L06/L11 are merged into this branch, this lane states the subset it consumes in
`daemon/src/model-control/contracts.ts`, a marked temporary stand-in copied field-for-field from L04's real
`daemon/src/models/types.ts`; when those lanes land the file is deleted and the imports repoint to `daemon/src/models/`.
No shared interface is re-defined: `ModelRef`, `ProfileState`, `ModelHealth`, `ChainOrder` are L04's.

**Missing interface, flagged not worked around (L40-CR-1).** The `usage` table (L03 migration
`0002_runs_and_effects.sql`) records `provider`, `model`, `bot`, `space`, `source`, `automation`, but **no `profile`**.
So per-profile cost today/month is not derivable from the ledger. This lane shows per-profile what-is-left and reset
(from `ProfileState`) and per-provider cost (from L03's `costBy`), and reports per-profile cost as "not available".
The fix is a `profile` column on `usage` plus its write in L04's client; named here as a change request for L04, not
added by this lane.

**Provided (this lane owns).** In `daemon/src/model-control/`:

```ts
export type Role = 'talk' | 'write_out' | 'background' | 'vision';
export type ScopeKind = 'message' | 'thread' | 'automation' | 'bot' | 'space' | 'everyone';
/** A choice at one scope: an ordered list of refs and the switching mode for that list. */
export interface Choice { refs: ModelRef[]; mode: 'fixed' | 'balanced'; headroomPct?: number }
/** Where choices live. bot/space/everyone come from L11 config; thread/automation/message from this lane's table. */
export interface SelectionStore {
  read(scope: { kind: ScopeKind; id?: string; role: Role }): Choice | null;
  everyone(role: Role, choice: Choice): void;         // the one cross-bot default (change for everyone)
  override(scope: { kind: 'thread' | 'automation' | 'message'; id: string; role: Role }, choice: Choice | null): void;
}
/** Resolves a role at the narrowest scope that has a choice, applies the policy filter, and explains the result. */
export interface Resolved { chain: ModelRef[]; mode: Choice['mode']; from: ScopeKind; why: string }
export function resolve(a: { role: Role; scopes: { kind: ScopeKind; id?: string }[]; policy: ContextPolicy },
  deps: { store: SelectionStore; allowed: AllowedChain }): Resolved;
/** The two switching modes, as a ChainOrder over the live profile state; registered with modelControl.orderChain. */
export function fixedOrder(state: () => ProfileState[]): ChainOrder;
export function balancedOrder(state: () => ProfileState[], headroomPct: number): ChainOrder;
/** Change for everyone: preview the bots that change, then apply as one transaction, with undo. */
export interface EveryonePlan { role: Role; choice: Choice; changes: { bot: string; from: ModelRef | null }[] }
export function previewEveryone(role: Role, choice: Choice, deps: { bots: () => string[]; store: SelectionStore }): EveryonePlan;
export function applyEveryone(plan: EveryonePlan, o: { keepPerBot: boolean }, deps: { store: SelectionStore }): { undo: () => void };
/** The per-profile usage view (per-profile cost is 'unavailable' until usage.profile exists; see L40-CR-1). */
export function usageView(deps: { control: ModelControl; prices: Prices; usage: UsageReader; now: number }): ProfileUsage[];
```

**Table, one new, metadata (purgeable).** `model_choices` (`scope_kind`, `scope_id`, `role`, `choice` JSON, `updated_at`)
holds only the thread-, automation- and message-level overrides this lane owns; bot/space/everyone defaults stay in
`home/` (L11). Every column is `metadata`; a purge of a thread removes its rows. Migration owned by this lane.

**Routes** (L02): `GET /models/choice` (the resolved choice and why, for a scope), `POST /models/choice` (set an
override), `POST /models/everyone/preview`, `POST /models/everyone/apply`, `POST /models/everyone/undo`,
`GET /models/usage`. They reuse L04's existing `GET /models` and `GET /prices`.

**CLI** `xinu models`: `list` (profiles and state), `show <scope>` (resolved choice and why), `set <scope> <ref> [--mode]`,
`everyone <ref> [--keep-per-bot]`, `order <role> <refs...>`, `usage`.

**Chat** `/model`: a picker card listing the profiles allowed in this space, the current choice and why, with set and
"change for everyone" actions; answers through the ordinary approval path.

**Module** (R-101): `model-control`, **not core**. `requires: ['modelControl', 'allowedChain', 'prices']`. It provides
the port `modelChoice` (the resolver the loop calls) and registers its switching `ChainOrder` with
`modelControl.orderChain`. While any required port is absent the module is **off**; the loop then uses L04's own chain
order, so the daemon stays healthy.

## Behaviour

1. **One resolver, one reason.** Every bot and thread can answer "which model, which profile, and why". The resolver
   picks the narrowest scope that has a choice for the role, applies `allowedChain` first, and returns the chain, the
   mode and a one-line reason naming the winning scope.
2. **The policy filter is first.** No resolved chain, and no switch, ever offers a provider a contributing space forbids
   (R-114). A chain emptied by the filter answers `provider_not_allowed` with the filter's reason, never a silent drop.
3. **Fixed** stays on the first allowed, healthy profile and moves only when it fails or is cooling, quota, sign-in-lost
   or retired. **Balanced** orders by the most room left (quota then credit), and moves before a limit when the first is
   within `headroomPct` of its limit.
4. **Triggers** are plan limit, rate limit, spending limit, sign-in lost, outage and model retired; each maps to the
   documented result from `ProfileState`/`ModelHealth`. A second attempt is never sent to the same exhausted profile in
   the same turn.
5. **Return without flapping.** When a cooled or quota'd profile's reset time passes, the next resolve returns to the
   first choice; a profile that just failed is not chosen again until its `until` passes, so it cannot flap.
6. **Per-vendor matrix (R-148).** Automatic switching between the owner's own sign-ins runs only where the matrix allows
   (API keys, Ambient, plan-to-API, plan-to-other). Claude plan-to-plan, OpenAI SIWC-to-SIWC and Antigravity are a
   one-tap card, never automatic. The switching order is editable for everyone and per bot.
7. **A visible notice** states every switch and why (`notice`, R-126). A message to other people is never dropped to a
   weaker model silently unless the owner allowed it for that role.
8. **Change for everyone** is one transaction: preview the bots that change, apply, and a single undo restores the prior
   everyone default and the per-bot choices exactly. `--keep-per-bot` leaves per-bot choices in place; without it they
   are cleared to the new default.
9. **Background role.** A pinned background choice is honored; a trigger may switch it only within the matrix, and never
   below the role's floor. A pin is scoped exactly to where it was set and is not inherited by a sub-profile.
10. **Usage** shows what is left and the reset per profile, reported-versus-estimated, and per-provider cost today and
    this month; per-profile cost reads "not available" until L40-CR-1 is resolved.
11. **Module off.** With L04's ports absent, the module is off and the loop falls back to L04's chain order; the daemon
    stays healthy and the other providers keep working.

## Files

- `daemon/src/model-control/{contracts.ts,scopes.ts,resolver.ts,switching.ts,everyone.ts,usage-view.ts,store.ts,routes.ts,cli.ts,model-command.ts,module.ts,index.ts}`
- `daemon/src/store/migrations/00xx_model_choices.sql` (this lane's one table)
- `daemon/test/model-control/*.test.ts`; fakes in `daemon/test/support/fake-model-control.ts`
- the Models screen spec: `docs/plan/screens/L40-models.md`

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `model-control.resolve.scope` | unit | the narrowest scope with a choice wins; the reason names it |
| `model-control.resolve.policy` | unit | the policy filter runs first; a forbidden provider is never offered |
| `model-control.switching.fixed` | unit | Fixed stays until a failure; then the next allowed, healthy profile |
| `model-control.switching.balanced` | unit | Balanced picks the most room left and moves at the headroom |
| `model-control.switching.no-second-hop` | unit | no second attempt to the same exhausted profile in one turn |
| `model-control.switching.return` | unit | returns to the first choice after reset, with no flapping |
| `model-control.matrix` | unit | plan-to-plan, SIWC-to-SIWC and Antigravity are one-tap, others automatic (R-148) |
| `model-control.everyone` | unit | preview lists the right bots; apply is one transaction; undo restores exactly |
| `model-control.usage` | unit | per-profile left/reset and per-provider cost; per-profile cost is "not available" |
| `model-control.module` | unit | off when a required port is absent; the loop falls back to L04's order |

## Gate

`export PATH=/opt/homebrew/opt/node@26/bin:$PATH` then `pnpm lint && pnpm typecheck && pnpm test:area model-control`
green, and `pnpm test:area plan` green (the tracker, rulings and this brief agree). This lane sets no budget; it only
reads L03's numbers.

## Security requirements

- **SEC-017 / SEC-114**: no key or sign-in token is read, logged or shown; profiles are presented by name and state
  only, through L04, which holds the secrets.
- **SEC-093 / SEC-094**: a switch obeys the space's provider policy; restricted or private context is never routed to a
  provider the space has not signed for (R-114, via `allowedChain`).
- **ST-10 / ST-33**: the `/model` card and the routes go through the ordinary signed request and approval path; no
  state-changing route is unauthenticated.

## Audit notes

Attack first: a switch that routes a space's private context to a forbidden provider; a second hop to an exhausted
profile; flapping between two profiles across a reset boundary; a "change for everyone" whose undo does not restore a
per-bot choice; a background pin silently overridden; any per-profile cost claimed as real when `usage.profile` does not
exist; a model id copied or hard-coded instead of read from L04's catalogue.

## Defaults for open points

- Default mode is **Fixed**; default `headroomPct` for Balanced is **10**.
- The default everyone choice is the provider's first enabled profile for each role (L04's `ModelRef` with no
  `profile`).
- The vision role falls back to the talk role's choice filtered to image-capable models (L04 marks capability).
- Anything not listed is a change request.
