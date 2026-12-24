# Models screen (L40)

The exact screen spec a Swift builder follows to build the Models screen on the phone and the Mac, on the card and
navigation framework of L09a/L35a. It shows and edits what L40 owns; it reads the model layer through L40's routes and
never holds a key or a login token. No em or en dashes anywhere in this file (plan prose rule).

> **State (round-A audit, L40-A9/A11; Part 2 landed).** This is a **specification of the intended screen, not a built
> surface.** The backing now exists daemon-side: the `model_picker` card kind and the per-action schemas are in the proto
> contract (`cards.json`, `routes.json`), the durable selection store is migration 0009 (`model_choices`), and the
> `model-control` module mounts the Models routes (`GET`/`POST /models/choice`, `/models/everyone/preview|apply|undo`,
> `GET /models/usage`) and installs the resolver order. The routes, resolver, switching order, store, card and module are
> covered by daemon tests (`test/model-control/*`, `test/runtime/resolve-models.test.ts`). What is **still (Part 2-plus)**
> is the live wiring that needs L04/L05/L06/L11: real profiles/usage behind `/models/usage`, a bot actually re-resolving
> its chain end to end, and the Swift screen itself. Where a field or action below has no live caller today it is marked
> **(Part 2)**. Nothing here is proven by a running screen.

## Where it lives

- Phone: a row "Models" in Settings, below "Usage". Mac: a "Models" tab in the main window sidebar.
- One screen, five sections in this order: Profiles, Defaults, Per bot, Switching order, Usage.

## Data it reads and writes

All through L40 and L04 routes; every field below names its source.

- Profiles: `GET /models` (L04) for the models a provider lists, and L40's profile state (provider, profile id, state,
  what is left, reset time). A profile is shown by provider and profile id only; no key, token or address secret.
- Defaults and per bot: `GET /models/choice` for the resolved choice and the one-line reason; `POST /models/choice`
  to set an override at a scope.
- Change for everyone: `POST /models/everyone/preview` then `apply`, with `undo`.
- Switching order: part of a choice (`Choice.refs` in order, `Choice.mode`, `Choice.headroomPct`).
- Usage: `GET /models/usage` (L40's usage view).

## Section 1: Profiles

- A list, grouped by provider (Ambient, Claude, OpenAI, Gemini, and any custom OpenAI-compatible address).
- Each row: provider and profile id, a state chip (ok, cooling, out of quota, signed out, paused), what is left
  (tokens or credit) and the reset time when there is one.
- A row opens a detail sheet: the models this profile offers (from `GET /models`), its spaces, an on and off switch,
  and "Sign in again" when the state is signed out. Adding a profile is a connect flow owned by L36a, linked from here.
- Claude on the owner's subscription (L39) appears here as one profile of kind "plan"; it shows the same state and
  usage rows as any other profile.

## Section 2: Defaults (everyone)

- One card per role: Talking, Writing to other people, Background, Vision.
- Each card shows the current everyone default (model and profile) and the one-line reason, with a "Change" button
  that opens the picker.
- "Change for everyone" opens a preview sheet listing exactly the bots that change and what they change from, a toggle
  "Keep each bot's own choice", an "Apply" button, and after applying, a single "Undo" that stays for the session.

## Section 3: Per bot

- A list of bots. A bot opens a card per role showing its resolved choice, the scope the choice comes from (its own,
  its space, or everyone) and the reason, with "Change" to set a per-bot override and "Clear" to fall back to the
  wider scope.

## Section 4: Switching order

- Per role, an editable ordered list of profiles (drag to reorder), and the mode: Fixed (stay, move only on a failure)
  or Balanced (most room first, move before a limit at a set percent, with a percent stepper for Balanced).
- A note states, per vendor, where automatic switching between the owner's own sign-ins is allowed and where it is a
  one-tap card (from L40's matrix, R-148). A one-tap vendor shows a card at the moment of the hop, not a silent switch.
- A banner shows the last switch and why, when there was one (from the switch notice, R-126).

## Section 5: Usage

- Per profile: what is left and the reset time (reported or estimated, labelled as which), and the provider's cost
  today and this month.
- Per-profile cost reads "not available" with a short note that it needs a change to the usage ledger (L40-CR-1);
  the screen does not guess a per-profile figure.

## States to handle

- No profiles yet: an empty state with a link to the connect flow.
- A provider policy that forbids a provider in a space: that provider is absent from the picker for that space, with a
  line saying the space does not allow it.
- Offline or a route error: the last known values with a "could not refresh" note; no edit is lost.
- A choice that resolves to nothing allowed: the reason line states it and offers the picker filtered to what is
  allowed.
