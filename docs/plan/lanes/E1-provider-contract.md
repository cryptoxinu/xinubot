# E1. Provider contract test

| | |
|---|---|
| Phase | 0 (part of the Phase 0 gate) |
| Size | S |
| Needs | L00 |
| Unblocks | L04 (model layer) |
| Branch, code, result | `spike/E1-provider-contract`, `spikes/E1/`, `docs/plan/spike-results/E1.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**Narrowed on 2026-12-23** (entry 11 of `CHANGES.md`). One candidate is enough: the Vercel provider packages, named in
D06. Pi AI is not built, so every "both libraries", `--library` and the tie-break below no longer apply. L04 built the
suite in `evals/live/models/` and `spikes/E1/probe.ts`, and it passes on the fake providers. **Still open:** the live run
against the four providers and with it `spike-results/E1.md`; it waits for the owner's keys. The run also compares the
refusals that are taken as free (rule 20 of L04) with the invoice.

## Goal

Run one contract suite against two provider libraries and four providers, and name the library that sits behind
`ModelClient`. Record how each provider caches prompts and reports usage, so that lane L04 starts from facts.

## What needs the owner

Collect all of this before the live run. The fake-server work needs none of it.

- The choice of the OpenAI-compatible endpoint (see "Defaults for open points").
- One API key for each provider, made for this project, each with a spending limit set at the provider.
- Typing each key into the macOS Keychain prompt: `security add-generic-password -s xinu-spike-e1 -a <provider> -w`. The
  harness reads it into memory. A key never goes into chat, a file, an argument or a test.
- Agreement to spend at most 5 dollars in total, and a look at each provider's usage page after the run.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Which library passes every baseline case on all four providers? | B01 to B10 |
| Q2 | Which optional capabilities does each route advertise, and do they work through that library? | O01 to O04 |
| Q3 | Can that library be stopped from ever using a subscription login? | T01, T02 |
| Q4 | What cache share does each provider reach, how long does an entry live, and where can breakpoints go? | O02 and the cache study |
| Q5 | Does each provider take a history that only ever grows, and one rebuilt without provider state? | H01 to H03 |
| Q6 | What do a forced tool choice and the controls of thinking do on each model? | K01, K02 |
| Q7 | Does the library work with all three classes of model of each provider? | B01 to B10 on `background`, the short set on `main` and `writing` |

The native lane runs every unattended job, so a gap here becomes a wrong bill or a broken run in every later lane.

## Read first

- `08-rulings.md`: R-070, R-072, R-073, R-074, R-092, R-117
- `07-contracts.md`: section 1 (Tokens, Errors); section 2, tables `usage` and `prices`; section 7, `ModelClient`,
  `ModelInfo`, `Capability`, `ToolSchema` and `SearchProvider`; section 9; section 10, "Provider entry" (`models[]` and
  `role`); section 11, rows "Prefix budget", "Cache-share gate", "Tokens reserved for each byte of a request" and
  "Compaction starts"
- `03-decisions.md`: D05 to D08
- `02-architecture.md`: section 5 (the prompt layout) and section 6
- `04-security.md`: SEC-110, SEC-113, SEC-114, SEC-117, SEC-119, SEC-137, SEC-142
- `06-verification.md`: sections 4.13 and 4.14
- `05-build-plan.md`: section 5, row E1
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands

## In scope

- One adapter for each candidate library behind `ModelClient`, a fake HTTP server, a cost ledger and one contract suite.
- Live runs of both candidates against Anthropic, OpenAI, Google and one OpenAI-compatible endpoint.
- The cache study, the history and control cases, and the subscription-token check.

| Candidate | Package | Version to start from | Licence |
|---|---|---|---|
| A | `@earendil-works/pi-ai` | 1.11.0 | MIT |
| B | Vercel AI SDK: `ai` with its Anthropic, OpenAI, Google and OpenAI-compatible provider packages | 7.1.18 | Apache-2.0 |

## Out of scope

- The product's adapters, fail-over chain, price table and scripted fake provider (L04). The agent loop and prompt
  assembly (L05).
- Any subscription login (E2 and L32). Any prompt that is not synthetic.

## Interfaces

**Taken from the contracts.** `catalogue()` returns `ModelInfo[]`. `stream(req, signal)` yields events of kind `text`,
`tool_call`, `usage`, `stop`, `error` and `opaque`. `opaque` is provider state: it is sent back unchanged and kept only
within one run on the same provider. Capabilities are `images`, `cache`, `native_search` and `reasoning`. Usage columns
are `input` (uncached only), `cached_read`, `cache_write`, `output` and `units`.

**Handed on.**

- To L04: the pick, the suite and the fake server, which L04 ports; the usage mapping; the cache behaviour of each
  provider; the setting that disables subscription tokens; for each model, which tool choices and thinking levels it
  takes and what it answers to the others; the highest ratio of tokens to bytes seen.
- To L05: which breakpoints of the prompt layout can be placed, the smallest prefix each provider caches, and what each
  provider does with a changed or rebuilt history.
- `docs/plan/spike-results/E1.md`, one page: the answer to Q1 to Q7, versions and date, the case matrix as pass, fail or
  `unsupported`, cache share for each provider, the usage mapping, the token check, total cost, the proposed text for
  D06, and surprises for L04.

## Behaviour

1. Use TypeScript on the Node version that L00 pins. Pin exact package versions, commit the lock file and keep install
   scripts off. Read both libraries' current documentation before writing an adapter.
2. Write `ModelClient` as in contracts section 7 and one adapter for each library. Tests import only `ModelClient`.
3. Write the cost ledger first. It reserves the worst-case cost before each request, settles it from reported usage, and
   refuses a request that would pass the cap. A model or a search call with no known price is refused with
   `price_unknown`. Prices come from a dated table copied from the vendors' price pages.
4. Write the cases as one parameterised suite. Run it against the fake server first, then live.
5. For each provider, read the live catalogue and choose one model for each role of the provider entry: `background`,
   the cheapest that does text, tool calls and streaming; `main`, the middle one; `writing`, the strongest. The whole
   suite runs on `background`. The short set, B01, B02, B05, B07, O04, H01, K01 and K02, runs once on the other two. If
   `background` lacks an optional capability that another model advertises, use the cheapest such model for that one
   case. Model ids go in the run configuration, never in an adapter.
6. Baseline cases run on every route. Optional cases run only where the route advertises the capability. Elsewhere the
   adapter reports `unsupported`, and a request that needs the capability is refused, not sent with the part dropped.
7. Repeat a failed live case at most twice and record every attempt. A case that passes only sometimes counts as failed.
8. The cache study uses the fixed ten-turn warm trace: a synthetic prefix that fills the parts of the prefix budget,
   laid out as tools and four system blocks with the three breakpoints of architecture section 5, then turns that only
   append. Cache share is cached-read tokens over all input tokens. Afterwards change one byte in system block 3, send
   two more turns and record the recovery. Then wait 4 quiet minutes and send a turn, wait 10 and send another, and
   record what was still cached.
9. The token check uses fake values only. Set each documented subscription-token variable and any stored credential to a
   fake value, configure an API key and send one request to the fake server.
10. Never sign in with a subscription and never read a vendor program's stored login. Save no request header and no key.
    Tools in the suite have no side effects.
11. Warn at 4 dollars and stop at 5. The cap covers both libraries together. The `writing` cases run last, so a stop at
    the cap costs the least; what was not run is listed.
12. **History.** H01 sends six turns with tool calls in which every earlier message goes back byte for byte, `opaque`
    included. H02 changes one earlier message, then removes the `opaque` of one step, and records the answer: accepted,
    refused with which code, or accepted without its cache. H03 starts a new request from a digest and the last two
    exchanges with no `opaque` at all, as after compaction or in a new session, and it must be accepted.
13. **Controls.** K01 asks for each tool choice: automatic, none, any, one named tool; with reasoning off and on. K02
    sets each thinking level the model offers and off, changes the level between two turns, and sets an output limit of
    200 tokens with reasoning on. Record refusals with their code, the effect on the cache, whether a limited answer
    came back empty, and where reasoning tokens stand in usage. An adapter never sends a control its model refused here:
    L04 answers `unsupported` before the request.

### Error mapping

The fake server produces every row. The bad-key row is also confirmed live with an invented key.

| Condition | Code | Retryable |
|---|---|---|
| 429, 503 or 529 for rate or capacity | `provider_capacity` | yes |
| 401 or 403 for a bad or disabled key | `provider_auth` | no |
| 402, or any status whose body says that credit or quota is used up | `provider_quota` | no |
| The context is longer than the model allows | `context_too_long` | no |
| 400 for any other malformed request | `invalid_argument`, cause in `details` | no |
| Other 5xx, or a cut connection | `provider_error` | yes |
| No bytes for the configured time | `timeout` | yes |

### Measurements

One table for each library, one row for each provider and model.

| Measurement | Unit |
|---|---|
| Cases passed, failed and `unsupported` | ids |
| Computed cost against the provider's usage page | dollars and % |
| Time to first text event; time from abort to the end of the iterator | ms, median of 5 |
| Raw usage fields and the column each maps to; whether raw input includes cached tokens | text |
| Cached read and cache write per turn; cached share from turn 3 | tokens; %, or "unknown" |
| Breakpoints the library can place; smallest prefix the provider caches | count and position; tokens |
| Turns until the cache recovers after the one-byte change; share after 4 and after 10 quiet minutes | turns; % |
| Input tokens for each byte of the request, median and highest, English text and JSON apart | ratio |
| Each tool choice and thinking level by model | works, refused with its code, ignored |
| Installed size; packages; memory added by loading one adapter | MB; count; MB |

## Files

```
spikes/E1/package.json  pnpm-lock.yaml        scripts: test, live, cache, tokens
spikes/E1/src/{client,ledger,prices}.ts       ModelClient types, cost ledger, dated prices
spikes/E1/src/adapters/{pi,aisdk}.ts          one for each candidate
spikes/E1/src/fake-server.ts                  streams, errors, cuts, usage in all four wire formats
spikes/E1/test/{baseline,optional,history,controls,ledger,tokens}.test.ts
docs/plan/spike-results/E1.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `ledger.cap`, `ledger.no_price` | unit | A request that would pass the cap, or has no price, is never sent |
| B01 streamed text | integration, live | At least two `text` events arrive before `stop`; the joined text equals the final text |
| B02 one tool call | integration, live | Name and arguments parse and match the schema; the result is accepted on the next turn |
| B03 parallel tool calls | integration, live | Two calls in one turn keep separate ids; results sent in reverse order are matched correctly |
| B04 tool-call streaming | integration, live | Whether arguments arrive in fragments or whole, the adapter emits one complete `tool_call` |
| B05 interruption | integration, live | Abort after the third text event: the iterator ends within 1 second, no later event arrives and the next request is accepted |
| B06 no hidden retry | integration | One `stream()` call makes exactly one HTTP request |
| B07 usage | integration, live | Reported numbers map to the usage columns with no token counted twice; billable extras go to `units` |
| B08 error mapping | integration | Every row of the error table gives its code and `retryable` flag |
| B09 broken stream | integration | A connection cut by the server ends in `error`, never in a normal `stop` |
| B10 catalogue | integration, live | `catalogue()` returns live ids with `capabilities` and `priced`, not only a list shipped in the library |
| O01 `images` | live | A generated picture with a three-digit number is read correctly |
| O02 `cache` | live | Cache share is at or over the gate in contracts section 11 from turn 3. "Unknown" where the provider does not report it, which is not a failure |
| O03 `native_search` | live | A separate small request that holds only the query returns results with their addresses; the main request never carries a provider-side search tool |
| O04 `reasoning` | live | A tool loop of 5 steps gives no error, and `opaque` state goes back unchanged |
| H01 growing history; H03 rebuilt history | integration, live | Six turns accepted with earlier messages unchanged and `opaque` sent back; a request without any `opaque` accepted |
| H02 changed history; K01 tool choice; K02 thinking | live | Rules 12 and 13. The answer is recorded for each model; no answer is a failure except a hang, or an error the adapter does not map |
| T01 only the key is sent | integration | With a fake subscription token in the environment and in a stored credential, the recorded request holds only the API key |
| T02 no key | integration | With the same fake token and no API key, the adapter refuses to start and sends nothing |

## Gate

The criteria are fixed now and are not changed after a run.

| Command | Passes when |
|---|---|
| `pnpm --dir spikes/E1 test` | Every baseline, ledger and token test passes on the fake server for at least one library |
| `pnpm --dir spikes/E1 live --library <a or b>` | One library passes every baseline case, H01 and H03 on all four providers, every optional case that a route advertises, and the short set on `main` and `writing` |
| `pnpm --dir spikes/E1 cache --library <a or b>` | A share for every provider that reports it, "unknown" for the others |
| `pnpm --dir spikes/E1 tokens` | T01 and T02 pass for that library |
| `pnpm check:secrets && pnpm check:leaks` | No hit, the result file included |

**Tie-break.** If both pass, take the one that can place the three breakpoints of the prompt layout. If both can, take
the one with fewer packages and the smaller installed size.

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md`.

| Outcome | What the plan does |
|---|---|
| One library passes, or both do | D06 names the pick, its version and the date. L04 opens |
| Neither passes on all four | L04 waits for a ruling. The proposal is adapters of our own over the vendors' official SDKs behind the same `ModelClient` |
| One provider fails with both libraries | Each adapter is gated on its own (R-074). The designer rules whether L04 opens with three; the fourth stays out until its adapter passes |
| A provider refuses a forced tool choice, or refuses it with reasoning on | L04 marks it for that model, and L05 asks in words and checks the call in code |
| A provider refuses H01 or H03 | It stays out until its adapter passes: sessions and compaction rest on both |
| Cache share is under the gate where the provider reports it | The designer rules on the prompt layout for that provider before L05 opens |
| A subscription token cannot be disabled | That library is out, whatever else it passes |
| A contract cannot be met as written | A change request names the type and the reason |

### Clean-up

Delete the Keychain items. Ask the owner to revoke the keys, or to keep them if L04 will use them. Delete recordings.
Keep the suite and the fake server in `spikes/E1/` until L04 has ported them, then delete the folder.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-110 | Every provider sees synthetic text only; the compatible endpoint is treated as logging every prompt |
| SEC-114 | B02 to B04 check tool calls against the schema |
| SEC-117 | No header, key or prompt is written to a log |
| SEC-119 | The ledger reserves before each request and refuses one with no price |
| SEC-137 | Exact versions, a lock file, no install scripts |
| SEC-142 | The result holds pass, fail and aggregates |

SEC-113 (redaction of outgoing requests) is L04's, with L01's library. The spike sends nothing that would need it.

## Audit notes

Spikes are not audited. The designer checks first: whether a case was marked `unsupported` although the catalogue
advertises the capability; whether usage counts cached tokens twice; whether every repeat and every model of the three
roles is in the matrix; whether the token check covered stored credentials and not only the environment.

## Defaults for open points

| Point | Default |
|---|---|
| The fourth provider | Ambient; another hosted OpenAI-compatible endpoint if the owner has no key for it |
| Time without bytes before `timeout` | 60 seconds live, 1 second on the fake server |
| Picture for O01 | 256 by 256 PNG, generated in the test |
| Detailed evidence | The private research folder, never the repository |
