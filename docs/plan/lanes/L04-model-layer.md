# L04. Model layer

| | |
|---|---|
| Phase | 1 |
| Size | M |
| Needs | E1, L01 |
| Unblocks | L05 |
| Branch | `lane/L04-model-layer` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Any bot can use any allowed model through one interface, and no other part of the daemon knows which vendor answers.
Work moves to the next allowed model when one is out of capacity, never to a provider that a contributing space does not
permit. Every request has a known worst-case cost before it is sent and an exact cost after. All later lanes test
against the scripted provider built here.

## Read first
Only these. Do not load the rest of the plan.

- `07-contracts.md` sections 1 and 9; section 2, the tables `usage`, `reservations`, `prices`, `breakers`,
  `policy_items`, `credits`; section 7, "models/" and `modules.ts`; section 4, `/models` and `/prices`; section 10,
  "Provider entry" and "Models of a starter bot"; section 11, the rows on output, tokens reserved and cost gates
- `08-rulings.md` rules R-023 (listed providers), R-029, R-070, R-073, R-074, R-101, R-114 (first half), R-117,
  R-139
- `02-architecture.md` sections 5 (steps 2 and 3) and 6; `03-decisions.md` entries D05, D06 (with the E1 result) to D08
- `04-security.md` section 3.12 with its table, SEC-047, SEC-100, SEC-117, SEC-119, tests ST-30, ST-42, ST-46, ST-82
- `06-verification.md` section 2 (scripted provider), 4.13 (the price list and the traces included) and 4.14
- `spike-results/E1.md` (library, contract cases, cache behaviour); "Interfaces" of L01: store API, `Redactor`, `Clock`

## In scope
- `ModelClient`, the canonical message and tool format, and adapters for Anthropic, OpenAI, Google and any
  OpenAI-compatible endpoint, on the library E1 chose, each loaded on first use and gated on its own.
- Capabilities per model, the catalogue, the fallback chain, provider policy filtering, capacity handling and cooling.
- Prices, also per unit, worst cases by the ratio of tokens to bytes, exact cost, `GET /prices` and `POST /prices`.
- `GET /models?provider=` with the suggested provider entry of rule 29.
- The scripted provider in two forms: in process, and as a local server speaking each vendor's wire format, with the
  three price classes of `evals/prices/normal-day.json` and a cache that ages on the fake clock.
- Redaction of every outgoing request. The contract suite of E1, on the fakes in CI and, in `live.yml`, on real ones.

## Out of scope
| Do not add | Owner |
|---|---|
| The agent loop, prompt layout, tool execution, labels of a context; writing `usage` and `reservations` rows; redaction patterns | L05; L03, joined to this lane in L05; L01 |
| Editing provider policy, showing its diff; the price screen | L06, L25a; L09b |
| A vendor's own search. The capability is listed here; the separate request is a `SearchProvider` | L16 |
| Vendor computer tools beyond passing `vendorTool` through; vendor runtimes on a subscription login | L29; L32 |
| Provider-side fetch, code execution or connectors; embeddings | off, no owner; none at launch (D09) |

## Interfaces
```ts
// Capability, ModelInfo, ToolSchema and ModelClient are as in contracts section 7
type DataClass = 'public' | 'personal' | 'work' | 'restricted';
interface ModelRef { provider: string; model: string;                  // provider is a slug from configuration
  profile?: string }                      // an accounts row of kind provider; missing: the first enabled one
interface ModelEntry extends ModelInfo { verified: boolean;            // inside models/ only
  structured: boolean;                                                 // holds an answer to a schema by itself
  cache?: { kind: 'explicit' | 'automatic'; maxMarks: number; minTokens: number } }

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; blob: string; mediaType: string }
  | { type: 'tool_call'; id: string; name: string; args: Json }
  | { type: 'tool_result'; callId: string; content: ContentBlock[]; isError: boolean }
  | { type: 'provider_state'; provider: string; model: string; data: string };      // opaque, never read by us
interface CanonicalMessage { role: 'user' | 'assistant'; content: ContentBlock[]; cacheMark?: true }
interface SystemBlock { text: string; cacheMark?: true }
// every space that contributed; the highest class; private: the label of anything in the context, derived text included
interface ContextPolicy { spaces: string[]; dataClass: DataClass; private: boolean }
interface ModelRequest {
  threadId: string;                                     // the conversation: what is withheld there goes out of it (1034)
  chain: ModelRef[];                                    // in order of preference
  policy: ContextPolicy;                                // set by code from labels (L05), never by a model
  tools: ToolSchema[]; system: SystemBlock[]; messages: CanonicalMessage[];
  maxOutputTokens: number; effort?: Effort; cacheTtl: 'short' | 'long';
  output?: JSONSchema;                                  // the answer must be data of this shape, rule 28
  attempts: AttemptGate;
  repeatsBroken?: () => boolean;                         // once more on the same model after a broken connection (entry 678)
}
type ModelEvent =
  | { type: 'text'; index: number; text: string; done: boolean }       // done closes the block at this index
  | { type: 'tool_call'; id: string; name: string; args: Json }        // sent once, when complete
  | { type: 'usage'; ref: ModelRef; usage: TokenUsage; costMicro: number; estimated: boolean }
  | { type: 'opaque'; block: ContentBlock }                             // a provider_state block, in its place
  | { type: 'stop'; ref: ModelRef; reason: 'end' | 'tool_calls' | 'length' | 'refused';
      skipped?: Skipped[] }                                             // those before it that did not answer
  | { type: 'error'; ref?: ModelRef; code: ErrorCode; retryable: boolean; hadOutput: boolean; detail: string;
      skipped?: Skipped[];                                              // contracts section 7; rule 9
      lost?: 'broke' | 'silent'; paid?: ModelRef[] };                   // no whole answer; who may bill for it: rule 8
type UnitName = 'search_call' | 'x_post' | 'image' | 'second';
interface TokenUsage { input: number; cachedRead: number; cacheWrite: number; output: number;
  units: Partial<Record<UnitName, number>>;
  unreported?: ('cachedRead' | 'cacheWrite')[] }        // counts the provider did not state; they stand at 0

function allowedChain(chain: ModelRef[], p: ContextPolicy): ModelRef[];   // the one filter; L05, L12, L14 and L32 use it
interface AttemptGate {                                 // L05 connects this to the L03 budget; before throws out_of_budget
  ratio(ref: ModelRef): number | null;                  // Budget.ratio of L03
  before(a: { ref: ModelRef; attempt: number; requestBytes: number; worstCaseMicro: number; priceVersion: number }):
    Promise<string>;                                    // requestBytes goes to usage.request_bytes
  after(ticket: string, r: { usage: TokenUsage; costMicro: number; estimated: boolean;
    assumedFreeMicro?: number } | null): Promise<void>;  // assumedFreeMicro: rule 20
                                                        // when it throws: rule 20
}
interface SecretSource { get(name: string): Promise<string> }              // L08 supplies the helper-backed one
interface Prices {                                      // L16 prices its paid services through this
  worstCase(ref: ModelRef, u: { requestBytes: number; ratio: number | null; images?: number; maxOutputTokens: number;
    units?: TokenUsage['units'] }): Cost;               // rule 18
  exact(ref: ModelRef, u: TokenUsage): Cost }
type Cost = { micro: number; priceVersion: number; estimated: boolean };   // both throw price_unknown
```
`TokenUsage.input` is fresh input only. Cache share is `cachedRead / (input + cachedRead + cacheWrite)`, and "unknown"
where the provider does not report cached tokens.

**Module** (R-101): `models`, not core. It provides `modelClient`, `prices`, `allowedChain` and `modelControl`,
and requires `secretSource` (L08; a file in development). It uses the port `audit` when there is one. `wire` mounts the routes; `work` fetches the catalogues. While it is off a
run ends with `provider_error`, and nothing else of the daemon stops.

**Provider configuration** (`config.provider` of an `accounts` row, one for each profile; no secrets): `{ slug, wire, baseUrl, auth: "api_key" | "none", keyName?, models?: [{
id, contextTokens, maxOutputTokens, capabilities }] }`. `wire` is `anthropic`, `openai`, `google` or
`openai_compatible`. No other `auth` value exists. `keyName` is a secret name,
`provider.<slug>.<account id>` when it is not stated. `allowance?` names a limit that this sign-in shares with others.
The owner's plan at a vendor is `{ slug, kind: "plan_login", runtime, models?, allowance? }`, with no address and no key:
only the vendor's own program uses it (L39).

**Provider policy entry** (`policy_items`, `kind = 'provider_entry'`, `key` = `<space>/<provider>`, `value`): the
provider entry of contracts section 10 (`slug`, `kind`, `dataClasses[]`, `trains`, `billing?`, `models[]` with `role?`),
with `retention` and `region` as text for SEC-110, and `chosen?` (L40). This lane takes the signed item. `trains` is `no`, `yes` or `unknown`, and `unknown` when it is not
stated. `no` counts only in an item in force that the owner signed; from a file or an import it is read as `unknown`.
Only entries of kind `model` count here.

**Script format** for the scripted provider, one JSON file per scenario:
```json
{ "models": [{ "provider": "fake", "model": "strong", "contextTokens": 200000, "capabilities": ["cache"] }],
  "turns": [{ "expect": { "model": "strong", "lastTextIncludes": "hello", "tools": ["files"] }, "events": [
    { "text": "Hi there", "chunks": 3 }, { "tool_call": { "name": "files", "args": { "op": "list" } } },
    { "raw_tool_call": { "name": "files", "args": "{broken" } }, { "stall_ms": 5000 }, { "cut": true },
    { "error": { "code": "provider_capacity", "retryAfterMs": 1000 } }, { "usage": "auto" }, { "stop": "tool_calls" } ] }] }
```
A turn is one model request. `expect` fields are optional; a mismatch or a missing turn fails the test and names the
turn. `"usage": "auto"` counts one token per 4 bytes, or `tokensPerByte` of the model, and models a cache: it reads back
the longest earlier marked prefix that is byte-identical, ends at a mark in this request and is still alive, and writes
the rest up to the last mark. An entry lives five minutes on the fake clock and each read renews it. `"usage": "omit"`
sends none. `stall_ms` uses the fake clock. The models `strong`, `main` and `background` of the provider `fake` take
their prices from `evals/prices/normal-day.json`, which this lane creates with the figures of `06-verification.md` 4.13.
A model with `"bindsHistory": true` refuses a request as row 1 of rule 27 says.

## Behaviour
1. **One seam.** Only files in `daemon/src/models/adapters/` import the provider library. Its types never leave that
   folder. If E1 chose no library, the adapters call the vendors' official SDKs and nothing else changes.
2. **Loading and start-up.** An adapter module loads on the first request that needs it. The fetch of the catalogues
   begins in `work` and holds nothing up; until it ends `catalogue()` returns the configured models. It runs in parallel
   with a 10-second limit. A failure marks that provider's models unverified and is retried after 1, 5, then every 30
   minutes. When a provider says that a model does not exist, that profile passes it over until a list fetched later has
   it. When no list can be read it is passed over for 15 minutes and `health` says so.
3. No third-party model id appears in source or tests that ship. Ids come from the catalogue or configuration. A
   configured id missing from a fetched catalogue gets the health state `retired` and is skipped in a chain, never
   replaced. The published models and prices of the vendors are data with a date, `daemon/data/vendor-models.json`.
4. **Capabilities.** Every route does text, tool calls and streaming; one that fails any of them is not offered. An
   optional capability is used only where the model lists it. A request with an image skips models without `images`, and
   answers `unsupported` when none is left. `effort` is sent only with `reasoning`; a level that the model lacks becomes
   the nearest below it. A `vendorTool` goes only to its own provider and is `unsupported` elsewhere. An adapter that
   fails its suite is taken off the reviewed list `RELEASED` in `adapters/index.ts`: its profiles are neither listed nor
   used, and the others stay.
5. **Filter first.** Before any byte is sent, the chain is cut to providers with an entry in force, in every space of
   the context, that lists the data class. With `private` set, or with any class but `public`, a provider without a
   signed `trains: no` in each of those spaces is cut as well. An entry of the chain for which no profile can be found
   is refused, and never asked about without one. A signed entry older than twelve months stays in force and is told in
   `health` (`outdated`). A signature or signer that is missing, empty or blank counts as unsigned. An empty chain gives `provider_not_allowed` naming the spaces, the class and the reason.
   `restricted` matches nothing. No entry means not allowed, for local models too. The question names the profile: an
   entry of the chain without one is asked about the profile that it means, and `profiles` of the provider entry
   (contracts section 10) answers. A refused profile is passed over with the reason `policy`.
6. `allowedChain` is the only filter and runs on every attempt, so a policy change takes effect on the next one. No path
   goes round it: a turn, fail-over, compaction and digests, child runs, embeddings when they come, and a vendor runtime
   before its session starts (L32). Text derived from private text keeps the label, also after the source is purged.
7. **Errors.**

   | From the provider | Code | Then |
   |---|---|---|
   | 429 | `provider_capacity` | cool the profile, next in chain |
   | 503, 529, "overloaded" | `provider_capacity` | cool the vendor, next in chain |
   | No connection | `provider_capacity` | once more at once; then cool the vendor, for 5 seconds the first time, next in chain |
   | A connection that broke before a byte of the answer, when the request had left | `provider_error` | once more at once if it cost nothing, else next in chain |
   | 402, credit or quota used up | `provider_quota` | cool the profile for 15 minutes or until the stated time, next in chain, health warning. A code for an empty account or a spending limit counts as this whatever short pause is named with it |
   | 401, 403, Google's 400 `API_KEY_INVALID` | `provider_auth` | next in chain, health warning |
   | Request longer than the window | `context_too_long` | stop; L05 compacts. Rule 9 finds most of them before the send |
   | 404 that names no model | `provider_error` | next in chain; health says that there is nothing at the address |
   | Any other 400 | `invalid_argument` | stop; another model is not tried |
   | Refusal | `stop` with reason `refused` | stop |
   | Other 5xx, broken stream, bad frame | `provider_error` | next in chain |
   | No first byte in 120 seconds, or 60 quiet seconds in a stream | `timeout` | next in chain |

   Outside this module only the known codes go, each with a fixed text of ours. What the vendor wrote is never passed
   on. A stated wait is read with its seconds, its fraction rounded up first, and is kept in full, however long, also over
   a restart.
8. **Moving on** happens inside one `stream()` call only while no text or tool call has been passed to the caller. After
   that the stream ends with an `error` whose `hadOutput` is true, and L05 decides at the step boundary. The error says
   whether the connection broke after the request had left, or nothing came in time (`lost`), and who may bill a request without a whole answer
   (`paid`): none of those is asked again unless the owner says so (L05 rule 12). The same model
   is retried once only when the provider gives a wait of 5 seconds or less, or when the connection broke as in rule 7;
   each try has a ticket of its own. When nobody has answered and an entry is back within 5 seconds, that is waited for
   once, and the entries that were held back have their turn again.
9. **Cooling.** A capacity error opens a `breakers` row until the provider's stated time, or 60 seconds doubling to 15
   minutes; one after which no connection came about has 5 seconds first, and is as any other from the second time on.
   Requests that find nobody at the same moment are one failure. It is written before the reader of the stream gets the next event. An outage, a limit, an empty account and
   a lost sign-in are four rows with four ends; a later failure never shortens a hold that still runs. A row is for one
   profile or, after an outage, for the vendor's address. An entry whose profile or vendor is cooling is skipped, so the
   same model with another profile can answer. A profile is back when its own row and that of its vendor are over. A
   good answer closes only what was open when its request began. When no entry is left, the error has a reason for each
   in `skipped`, and `detail` names the one that is back first and when. The code is that of the entry back first
   (`provider_capacity` or `provider_quota`), or of the last failure that holds nothing back.
   **Size.** Before the budget is asked, the request as it would be sent is measured by the plain estimate of its input
   tokens, pictures included, against the window of the model that is really asked. One that does not fit is skipped as
   `too_long` and nothing is reserved. When no entry answers and one was too small, the error is `context_too_long`,
   whatever failed before it, so that L05 compacts; the other failure stays in `detail`.
10. A chain never picks a provider or model that is not in it.
11. **Provider state** goes back unchanged, only within the run that produced it, and only to the same provider,
    endpoint, profile, key and model. For any other target the adapter drops it. It is stored in blobs, never logged or
    shown.
12. **Cache marks.** An adapter applies marks from the first to the last, up to `maxMarks`; when there are too many it
    drops system marks from the first onward and always keeps the last system mark and the message marks. Providers with
    automatic caching get none. Marks never change the text.
13. The same request renders to the same bytes every time: tools in the order given, sorted keys, no time or random id.
14. **Tool calls** are delivered only when complete. Arguments that are not valid JSON are delivered as `{ "invalid":
    "<raw text, at most 2,000 characters>" }`, which no schema accepts, so L05 returns an error to the model. Several
    calls in one answer keep their order and have distinct ids; a missing or repeated one is
    made anew, different from those of the history.
15. **Interruption.** On abort the network request is closed within 200 ms, no further event is delivered, and
    `attempts.after` still runs.
16. **Prices** come from `prices` rows: `source` `owner` first, then `catalogue` (what the provider's catalogue states,
    else the library's list). The row used is the newest whose `valid_from` has passed. A price that changes with the
    length of the context is read from `tiers`; the worst case uses the dearest tier that can apply. One slug has one
    base address: a profile with another address needs a slug of its own, and a catalogue's price counts only for the
    address it was stated for. An attempt is held and billed by one price, read once; when the price changes while the
    budget is asked, the hold is given back and asked for anew. The version of a price names the owner's row and the
    catalogue's row together, since its parts can come from both.
    **Age.** Each vendor's limits and prices in `vendor-models.json` have a date and their sources, and a catalogue
    price has `checked_at`, when it was seen last, changed or not: the one column of a price that is written again. After
    90 days `health` says so. After 180 days a shipped limit or price counts as unknown,
    until the owner states it or the catalogue gives a fresher one.
17. **No known price.** A model or unit without one answers `price_unknown` and nothing is sent, until the owner enters
    a price. In a chain it is skipped with a health warning. A catalogue's rate that is not a
    positive whole number is none. Zero is a price only in an `owner` row: a loopback address,
    `auth: "none"` or a zero in a catalogue never makes a model free. `GET /prices` lists prices with their source, and
    what lacks one. `POST /prices` writes a new `owner` row and an audit entry, and answers `conflict` where the
    catalogue has a price. It also takes the "up to about X" of a service billed by the item (`billing.acceptedMicro`)
    and credit loaded with a provider (`credits`). A service billed by the item with neither an enforced cap nor an
    accepted X is `price_unknown`; the cap or X is what is reserved.
18. **Worst case** = every input token as fresh or cache write, whichever is dearer, plus `maxOutputTokens` as output,
    plus the maximum count of each unit, rounded up. Input tokens are `requestBytes` times `AttemptGate.ratio`, the
    highest seen for that model (L03, rule 20); until there is one, 1.5 times the estimate of contracts section 1. Image
    data is not in `requestBytes`; each image adds a fixed count. The bytes are those of the request as it is sent,
    after redaction and with the tools and the schema of that vendor. The cache life that is sent is the one that is
    held and billed: a vendor without the long one is asked for, held and billed at the short one. A limit can thus be
    passed by at most the error of the calls in flight, and `GET /usage` says so.
19. **Exact cost** is computed per part (fresh, cached, cache write, output, each unit) in micro-dollars, each rounded
    up. A missing cache-write price counts as twice the input price. Where writes cost more than fresh input and the
    provider does not count them (Google from 2027-01-12), all fresh input is priced as written, `estimated`.
20. `attempts.before` runs for every attempt, a repeat and a fail-over included, after the filter and before sending,
    and `worstCaseMicro` is the price of that very request at the gate's own `ratio`, with the output limit (L05 and L38
    rely on it). From then on one object, `ticket.ts`, owns the ticket until it is settled: by success, failure,
    exception, abort, also when nobody reads the stream any more, or release. It holds the revision of the account, the
    wire, the address, the key and the settings of the model that the request was made with. Right before the send it
    looks once more whether the gate has failed, the policy, a hold or the price has changed, or one of those has; then
    the ticket is given back and the request is made anew. `after` runs exactly once for each: with `null` when nothing
    was sent; with the exact cost when the final counts came, whole and coherent, in the form of that wire (a count seen
    on the way is not final, and may grow; the final ones have to agree with each other and with what was said before; a
    side worked out from the total is held to the same; a
    negative or broken number, or a part above its whole, is no count but makes the bill an estimate); with no cost only where the vendor's own pages say
    that such an end is free (`unbilled` in `vendor-models.json`: at Google 4xx, 5xx and a blocked prompt, at Anthropic
    a refusal before any output in the categories it names); and else with the worst case, `estimated`. One group is
    taken as free although no vendor says so, because nothing was generated: a request refused with 401, 402, 403, 404,
    413 or 429 before any part of an answer. It costs 0, `estimated`, and `assumedFreeMicro` keeps what it would have
    cost, for the usage view and to hold against an invoice. 5xx, a timeout, a broken stream and an error inside a
    stream are never in it. The one list is `TAKEN_AS_FREE` in `vendor-list.ts`. When `after` throws, the hold stays for
    the next start, the stream ends in `accounting_failed`, and no request goes out through the same `AttemptGate`
    again. A line in the log comes after the settlement, and one that fails changes nothing.
21. **Redaction.** L01's redactor, place `provider`, runs over all system text, message text, tool arguments, tool
    results and tool descriptions just before sending. It is deterministic, so it does not break the cached prefix. Hits
    are counted in the audit log by kind, never with the value. If it throws, nothing is sent.
22. **Keys only.** A key is read by name from `SecretSource`, passed to the library as an explicit argument and kept in
    memory. The library's environment lookup, its own retries and its subscription-login options are off. A value shaped
    like a subscription token is refused with `invalid_argument` before any request.
23. **Transport.** `baseUrl` must be `https`, or `http` on loopback. Redirects are not followed. To `http` on loopback the
    caller's side has a port of our own choice (CHANGES 1027).
24. Logs hold provider, model, token counts, cost, duration, status code. Never request text, response text or headers.
25. Local model servers run outside the daemon. An unreachable one is `provider_capacity`; the daemon never starts it.
26. An answer that is refused, cut at `length` or empty is a normal end and is costed. Callers read `stop` first. The
    exception: reasoning is seen, in a piece of it or in its count, to have used up the output limit, and nothing else
    came. That is `provider_error` and may move on.
27. **What current vendor interfaces force.** E1 confirms each row per provider; one it disproves is dropped here.

    | # | Some current models | So the harness |
    |---|---|---|
    | 1 | bind a reasoning block to everything before it (system text, tools, messages), to the model and to the account, and refuse a request whose earlier part was edited | only appends within a run. What must rewrite history (compaction in a run, a purge, a removed secret) drops all provider state of that run in the same step, never one block from the middle |
    | 2 | refuse a forced choice of tool | has no such field. A call that must return data uses `output` (rule 28); a tool is asked for in words |
    | 3 | cannot switch reasoning off, and differ in the default depth | offers `effort` only, sends it always to a model with `reasoning`, keeps it the same for a whole session because a change empties the cache, and counts reasoning as output tokens |
    | 4 | refuse sampling settings and an answer begun by the caller | has neither field |
    | 5 | want all results of one answer's tool calls together | sends them in one message, in call order |
    | 6 | take at most four cache marks, ignore a prefix below a minimum length, and look back about 20 blocks for an earlier entry | keeps `maxMarks` and `minTokens` for each model, and L05 leaves at most 15 blocks between two marks |

28. **Structured output.** A schema that cannot be checked, an asynchronous one (`$async`) included, is
    `invalid_argument` before anything is reserved. With `output` the adapter uses the provider's own structured output
    where the schema is one that all vendors take, or states the schema after the last message. The answer is held back,
    parsed and checked by L01's validator, then sent as one `text` event. One that is refused, cut or fails the schema
    is discarded and costed; the same model is asked once more, then the next, then the stream ends in `provider_error`.
29. **A provider's first entry** (R-139). `GET /models?provider=&spaces=&profile=` fetches the catalogue of one profile,
    the one named or the first in use, at once with its stored key and answers it with `suggested[]`, `{ space, entry }`
    for each space asked for. Of the priced models that have tool calls, the dearest by output price is `writing`, the
    cheapest is `background` and the middle one is `primary`; with fewer than three, one model has several roles.
    `dataClasses` are `public` and the class of that space, never `restricted`; `trains` is `unknown`, so until the
    owner signs `no` the provider gets public data only (rule 5), and the set-up has to say that. For any space but
    Personal, `profiles` allows the profile that was asked for. Nothing is stored: the owner may change each field, and
    the entry counts only after `/policy/pending` and a signed `/policy/confirm`. A refused key answers `provider_error`
    and suggests nothing.

## Files
```
daemon/src/models/{types,client,catalogue,chain,policy-filter,breakers,errors,prices,secrets,ticket,quiet-log}.ts
daemon/src/models/{profiles,health,listing,vendor-list,transport,outbound,wire,schema,suggest,control,routes,module}.ts
daemon/src/models/adapters/{index,library,usage,anthropic,openai,google,openai-compatible}.ts
daemon/data/vendor-models.json      daemon/src/store/migrations/0006_provider_profiles.sql
daemon/test/models/      daemon/test/support/scripted-provider/{script,in-process,wire-server}.ts
daemon/test/scripts/*.json
evals/live/models/*.ts, started by contract.live.ts      spikes/E1/probe.ts
.github/workflows/live.yml (suite `models`)
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `contract.*` (streaming, parallel calls, interruption, usage, errors, catalogue; images, cache and reasoning where advertised) | integration | Every adapter passes the E1 cases against the wire server in all four formats; an unlisted capability is `unsupported` |
| `contract.round_trip`, `chain.switch_drops_state` | integration | A 10-turn conversation keeps canonical form; provider state is returned unchanged inside a run. The next provider, model or key gets the full canonical history, no opaque state and no lost or repeated tool call |
| `chain.capacity`, `chain.no_switch_after_output`, `chain.cooling` | integration | 429, 503, 529 and timeouts move on in order; 400 and refusal do not. After one text chunk or tool call, a cut stream ends in an error and no second request is made. A cooled provider gets no request until its time on the fake clock |
| `policy.no_request_leaves`, `policy.every_space`, `policy.changed_midway` | integration | ST-42: work data with only a public-class fallback, and a request with no entry: zero requests, `provider_not_allowed`. One of two contributing spaces forbids the provider: it is skipped, on fail-over too; rule 6 |
| `policy.profile` | integration | Rule 5: nothing said, allowed, refused, unsigned and changed while the budget is asked, for one space and for two; the next allowed profile takes over |
| `refusal.at_the_door`, `probe.at_the_door` | integration | Rule 20: each of the six statuses; not inside a stream; 100 refusals leave the day's budget as it was; the probe counts them apart |
| `policy.trains` | integration | ST-82, this lane's part: `yes`, `unknown`, not stated and an unsigned `no` each get no request for a `private` context nor for a class other than `public`, as first choice, on fail-over and with a policy change between two attempts; a signed `no` does. A public context that is not private reaches all of them |
| `models.suggested` | integration | Rule 29: three, two and one priced model, none priced (no role, and each model without a price is named), a refused key; nothing is in `policy_items` afterwards and `allowedChain` stays empty until the signed entry is in force |
| `cost.price_unknown`, `prices.routes`, `prices.zero_stated` | integration | ST-46, this lane's part: no request leaves for an unpriced model, a loopback server without a key and a catalogue price of zero included, and one does after `POST /prices`, zero stated; a priced one answers `conflict`. A per-item service with neither cap nor accepted X is refused; X is reserved |
| `cost.table`, `cost.units`, `cost.ratio`, `cost.worst_case_bounds_exact` | unit, property | Hand-computed costs for cached, written, tiered, per-unit and free cases. With no history 1.5 times the estimate is held; after a request at twice the estimate, that ratio. For any usage at or below the held ratio the exact cost never passes the worst case; above it the overrun is the difference and no more |
| `attempts.exactly_once`, `redaction.outbound` | integration | Success, error, abort, timeout and fail-over each settle every ticket once. ST-30, request part: 30 canaries in every field never reach the wire server; two runs give equal bytes |
| `profiles.*` | integration | The same model with two profiles: an empty or limited one is skipped and the other answers, an outage stops both; state never crosses; quota, credit and sign-in are told for each; the order hook never adds an entry; levels of effort, pictures and retired models as in rules 3 and 4 |
| `prices.one_endpoint`, `prices.owner_wins`, `prices.quote`, `prices.unusable`, `cache.write_uncounted` | integration, unit | Rules 16, 17 and 19: no price of another address, one price for hold and bill, the owner's stands |
| `settlement.*`, `usage.*`, `refusal.*`, `abort.*`, `length.empty`, `calls.ids`, `google.one_request` | integration | Rule 20 for each way an attempt can end; equal counts cost nothing or all by the vendor's rule; no event after an abort |
| `switch.*`, `order.*`, `models.denied`, `models.per_profile`, `adapters.allowed`, `control.state` | integration | Rule 9: the next allowed profile takes over, late answers end no newer limit, the first and the next answer name the same time |
| `ticket.*`, `attempts.priced_as_sent` | integration | Rule 20: one owner of each ticket; a log that fails and a rejection leave no one waiting; an abort that nobody reads, a gate that has failed, settings changed at every point before the send; two attempts are each priced by their own bytes |
| `usage.final`, `cost.version`, `cache.life_sent`, `window.fallback`, `structured.async`, `errors.*` | integration, unit | Only final counts are exact; the joined version; the life that is sent; a smaller fall-back is passed over; seconds in a stated time |
| `policy.no_profile`, `policy.outdated`, `policy.empty_proof`, `published.*`, `prices.age`, `prices.last_seen`, `prices.seen_health` | integration | Rules 5 and 16: no profile, no request; what is told after 90 days and after a year, and what counts no more after 180 |
| `probe.*`, `ledger.cap`, `cache.verdict` | integration, unit | Every case of the live suite can pass, fail and stop at the cap, on the fakes; four providers run at once; a run with a missing row, or one that was not sent, does not pass. An outage, a silence, a skipped case and an answer that says nothing are `incomplete`; each control has to show its own effect or be refused by its name, and that is asked again where a release is decided; cache counts that a wire does not state are `unknown`, never zero |
| `subscription_token.refused`, `keys.not_in_environment` | integration | With the library's token variables set in the environment and in configuration, no request is made with them. Key canaries are absent from environment, arguments, logs and errors |
| `adapters.lazy`, `render.stable_bytes`, `ids.none_in_source` | integration, unit | No adapter module is loaded at start; the gateway serves while every catalogue hangs. Rule 13 for each adapter, 100 repeats; no model id pattern in `daemon/src` |
| `fake.cache_life`, `fake.binds_history`, `structured.output` | integration | An entry read at 4:59 lives on and one left for 5:01 is written again, at the three price classes. An edited history is refused with provider state and accepted without. Rule 28: a valid answer, a refusal, a cut and two bad shapes |

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `pnpm test:area models` | Local | all pass, with no connection beyond loopback |
| `gh workflow run live.yml -f suite=models -f cap_dollars=5`, started by the owner | Protected branch | every baseline case passes on Anthropic, OpenAI, Google and one compatible endpoint, every optional one where advertised, under a 5 dollar cap; each row of rule 27 is confirmed or dropped for each provider. An adapter that fails is switched off and recorded |
| `rg -l "<library package>" daemon/src`; `pnpm check:licences && pnpm check:vulns` | Local | only files under `adapters/`; exit 0, with the library recorded in `dependencies.md` and install scripts still off |

## Security requirements
| Id | How |
|---|---|
| SEC-047; SEC-100, SEC-113 | Rule 22, which with `subscription_token.refused` also meets D07; the helper-backed source arrives in L08. Rule 21 |
| SEC-110, SEC-111, SEC-112 | Rules 5, 6 and 10, with ST-82; the entry's fields as in "Interfaces". The request carries class and `private`, and `restricted` goes nowhere; working them out per context is L05, then L11 |
| SEC-114; SEC-117; SEC-119 | Rule 14; full validation is in L05. Rule 24. Rules 16 to 20 |

## Audit notes
1. Look for a request that leaves before the policy filter. Only catalogue calls, which carry no owner data, may.
2. Read the chosen library for environment lookups, default headers, telemetry, built-in retries and login helpers.
3. Split a secret across two text blocks and across two stream chunks, and see what reaches the wire server.
4. Force usage to arrive after an abort, twice, or never. Compare the cost tests with a real invoice line.
5. Check the fake is not kinder than the real providers: same event order, same failure shapes as `E1.md`.

## Defaults for open points
| Point | Default |
|---|---|
| Library | The provider packages of the Vercel AI SDK (entry 21 of `CHANGES.md`), D06; the live run of E1 is still to come |
| Data class before L11; `cacheTtl`; `effort`; tokens held for one image | `personal` in the Personal space, `work` in the Work space, never `public`; `short`; `medium`, unless the bot's configuration states another; 5,000, until E1 gives a figure for each provider |
| Output limit of one answer | The published one. E1 has to show for each vendor that a single answer can reach it; if not, the limit offered is capped to what one answer gives. The guard of one request for one attempt (`google.one_request`) stays |
| A vendor's terms | Google's name professional and business use of the paid service: the set-up says so and leaves the choice to the owner |
| Catalogue between restarts; key source in development; live cap | Not stored; a 0600 file outside the repository, and `live.yml` passes its secrets only to the live test process; a running total in the test and the limit set at each provider |
