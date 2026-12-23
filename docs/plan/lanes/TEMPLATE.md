# Lxx. Name

| | |
|---|---|
| Phase | n |
| Size | S, M or L |
| Needs | lanes, slices and spikes that must be `done` first; for a sliced lane, one entry per slice |
| Unblocks | lanes that wait on this one |
| Branch | `lane/Lxx-short-name`; for a slice, `lane/Lxxa-short-name` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Two or three sentences: what exists when this lane is done and why it matters to the owner.

## Slices

Optional: only for a lane that `05-build-plan.md`, section 6, builds in slices. Each slice is built, gated, audited and
merged on its own. Every behaviour rule, file and test below belongs to exactly one slice.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| Lxxa | n | ids | rule numbers | paths | test names | commands and passing result |

## Read first

Only these. Do not load the rest of the plan. Name exact sections and ids; "the whole file" is not an entry.

- `02-architecture.md` sections …
- `03-decisions.md` entries …
- `04-security.md` requirements …
- `07-contracts.md` sections …, with the names of the tables, events, routes, cards, tools and operations used
- `06-verification.md` sections … and the ids of the suites and journeys this lane must pass; the `ST-nn` ids of the
  security tests
- `08-rulings.md` rules …
- "Interfaces" of each lane or slice under "Needs", one by one, with the names used from it. That section only.
- `spike-results/Exx.md` for each spike under "Needs"

## In scope

A list of what this lane builds.

## Out of scope

What a builder might be tempted to add and must not, with the lane that owns it.

## Interfaces

The contract other lanes rely on. Exact names. A change here is a change request.

- Protocol messages and events (in `proto/`)
- Tables and columns, each new one marked `content` or `metadata` for the inventory, so that a purge covers it
- TypeScript or Swift interfaces
- Tool schemas (name, parameters, result, effect class: read, internal write, external effect)
- Files and formats on disk, marked in the same way
- For a daemon part, its entry in `daemon/src/modules.ts`: the ports it provides and requires (R-101)
- Phone surfaces this lane adds before Phase 5, on the card framework of L09a
- New signed bodies, with their case in `proto/vectors/`

## Behaviour

Numbered rules the code must follow, each one testable. Include every failure case: crash, timeout, permission
missing, Mac locked, over budget, stale data.

## Files

Where the code and tests go.

## Tests to write first

A table: test name, level (unit, integration, journey), what it proves.

## Gate

The commands to run and the result that counts as passing. Includes the budgets this lane can affect. For a sliced lane,
one list per slice.

## Security requirements

The `SEC-nn` ids from `04-security.md` that this lane must meet, each with one line on how.

## Audit notes

What the auditor should attack first in this lane.

## Defaults for open points

Choices the builder may make without asking, and the default for each. Anything not listed is a change request.
