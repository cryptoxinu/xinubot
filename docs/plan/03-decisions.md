# Decisions

Status: version 4 (2026-12-23), in line with `08-rulings.md` (rules R-001 to R-146). Each decision is fixed for the
build unless its "revisit when" condition is met. A builder who wants to change one stops, writes the reason in
`docs/plan/CHANGES.md`, and the designer rules on it.

Two independent research tracks fed this record. **Track F** was a set of research lanes run by Claude Fable sub-agents.
**Track A** was the same questions researched separately by GPT Astra. Where they agreed the entry says so. Where they
disagreed the entry gives both positions and the verdict. Track A then audited revision 1 of the plan. An **Audit
position** line gives its view where it took one on a decision. The underlying research notes are kept privately by the
owner and are referred to here by id only (R1 to R4: the reference product; W1 to W6: other products and techniques; A1
to A8: Track A, of which A8 is the audit; H1: the host survey; V1: web fact-checks of 2026-12-23). Research ids have one
digit; rule numbers such as R-001 have three and refer to `08-rulings.md`.

**Deployment profile.** Xinu Bot is designed for a shared, always-on Mac that is normally locked, with disk encryption,
no automatic login and other workloads under another account. Where an entry says "the host", it means that profile.

| # | Decision | Tracks |
|---|---|---|
| D01 | Build a small core of our own; fork nothing | agreed |
| D02 | TypeScript daemon on Node LTS; Swift for the Mac helper and the phone | agreed |
| D03 | One process, one SQLite writer, an append-only event log | agreed |
| D04 | At most one automatic dispatch per side effect; unknown outcomes are surfaced | agreed |
| D05 | One runtime interface, two lanes: own loop on API keys, vendor runtimes over ACP | disagreed |
| D06 | A provider library behind our own model interface, chosen by a contract test | agreed in part |
| D07 | No subscription token outside a vendor's own runtime | agreed |
| D08 | A frozen, cached prompt prefix; everything volatile on the newest message | agreed |
| D09 | Memory is Markdown files plus SQLite full-text search; no vectors at launch | disagreed |
| D10 | Memory jobs propose, the owner disposes; every row carries an origin | agreed |
| D11 | Voices and audiences are a subsystem with a lint, exemplars and edit learning | Track F, extended |
| D12 | Spaces (Work, Personal) are a hard scope boundary, including which providers see what | new |
| D13 | Rules are enforced in code in a fixed order; a model can only make a decision stricter | agreed |
| D14 | Real Chrome, visible, one profile per space, driven in process over a pipe | disagreed |
| D15 | The owner solves challenges through a live view; no solving, no evasion | agreed |
| D16 | A fixed ladder for reaching the web, with a cache and a circuit breaker | agreed |
| D17 | Desktop control runs on a node or a virtual machine, not the locked host; engine by bake-off | disagreed |
| D18 | The helper speaks typed JSON-RPC on a unix socket and proves who is at the other end | disagreed |
| D19 | Texting: read the local message store, send through the Messages app, every text asks at launch | disagreed, amended after the audit |
| D20 | Mail, calendar and Slack are first-party connectors on official APIs; the rest is MCP | new |
| D21 | A credential broker in stages; Apple Passwords is never automated | agreed |
| D22 | Private network plus device pairing; direct push with encrypted bodies; no relay | agreed in part |
| D23 | SwiftUI phone app; TestFlight for betas, a registered-device build for continued use | agreed in part, amended after the audit |
| D24 | No heartbeat; triggers, script wake gates, one occurrence per firing | agreed |
| D25 | Bots are git-versioned folders in open formats | agreed |
| D26 | Extensions are off until trusted item by item, pinned, sandboxed, never auto-updated | agreed |
| D27 | Bots consult, hand off and spawn at depth one | agreed |
| D28 | Clean room; Opus builds, Astra audits, gates are written tests | owner's instruction |
| D29 | Coexist with an earlier assistant on the same host; import from it; do not touch it | new |
| D30 | Optimise by measurement: fixed journeys, an eval suite, one change at a time | owner's instruction |
| D31 | The agent's own computer is a workspace, then a container, then an optional VM | disagreed |
| D32 | MIT licence; permissive dependencies only | new |
| D33 | Rulings on the 30 gaps found by the security review | new |
| D34 | Every finding has a ruling, in one list | new |
| D35 | Design changes made while the briefs were written | new |
| D36 | The rulings were stress-tested | new |
| D37 | Connections, the directory and Telegram | new |
| D38 | A native Mac app from the same packages as the iPhone app | new |
| D39 | Short sessions with a digest, not one long cached context | new |
| D40 | No model that reviews actions | new |
| D41 | What was signed is what goes out | new |
| D42 | A wiki the bots keep, beside facts and messages | new |
| D80 | One owner for each installation; a second person gets an installation, never a place in a daemon | new |
| D81 | The boundary of a hosted installation is the account and volume of D90, with a size limit | new |
| D82 | A hosted person reaches one port of one shared machine, from a private network of their own | new |
| D83 | One app for everybody, paired to one bot; each installation sends its own pushes | new |
| D84 | The operator can read a hosted installation, and the person is told so first | new |
| D85 | Every sign-in is in the person's own name; who pays is a separate choice | new |
| D86 | On a shared host each daemon ends TLS itself under a key its apps pinned | new |
| D87 | A hosted person's recovery key is made on their phone, and their own device carries the copy off the host | new |
| D88 | Each installation has its own copy of the app and its own release | new |
| D89 | Only hosted installations are registered; a root service keeps the host's limits | new |

---

## D01. Build a small core of our own; fork nothing

**Decision.** Write a purpose-built daemon of a few thousand lines per subsystem. Borrow designs from the open agent
products. Use small libraries behind interfaces. Do not fork a large agent product.

**Why.** Both tracks read the two leading open assistants in source and reached the same view: each is large and
changes weekly, each mixes concerns we want separated (policy, memory, loop), and neither has the phone experience,
the voice system or the rule model this product needs. A customised copy of a fast-moving product also makes every
upgrade a merge, and the usual end is a frozen copy that no longer gets fixes.

**Borrowed designs.** From one: the gateway with device pairing, the node concept, the scheduler with isolated runs.
From the other: cache discipline with a frozen prefix, a small bounded memory file, cron jobs that are plain scripts
until a model is needed, the skill-from-experience loop. From the reference product: the bot roster, typed cards,
automations with a "nothing to do" result, per-tool allow, ask and block, payload-bound approvals, remembered refusals.

**What the study of the reference product shows.** R1 to R4 and A1 record what was observed in a client. A2 records a
static read of part of a public repository that claims to reconstruct the product. The static read found no malicious
behaviour in the part that was read. Neither kind of review certifies safety or shows how the vendor's servers behave.
Statements about the reference product in this file have that limit.

**Rejected.** Track A proposed running a stock copy of one open assistant through the same owner journey before
committing. Not adopted: the comparison costs days and would not change the reasons above.

**Audit position.** Skipping the stock trial to save time is acceptable. Experience with one open assistant says nothing
measured about the other. **Answer.** Agreed. This entry rests on size, rate of change and missing features, and makes
no claim about how either product performs.

**Revisit when.** Never for the core. Individual libraries are revisited under their own decisions.

## D02. TypeScript daemon on Node LTS; Swift for the Mac helper and the phone

**Decision.** `xinud` is TypeScript on the current Node LTS, shipped inside the signed Mac app as the Node runtime
plus one bundled script. The Mac helper and the iPhone app are Swift 6. The database is reached through one module so
the SQLite binding can be swapped.

**Checked 2026-12-23 (V1).** Node's single-executable feature is still under active development and its built-in
SQLite module is a release candidate, with full-text search compiled in. So a single executable is optional, decided
by spike E6 (D18), and the Node minor version is pinned. A signed build needs the just-in-time compilation entitlement.

**Why.** The provider SDKs, the MCP SDK, the ACP SDK and the browser automation library are all TypeScript first, so
the daemon uses them in process with no bridge. Swift is the only sound choice for code that holds macOS permissions
and for the phone. One protocol schema generates types for both.

**Rejected.** Python: a heavier idle footprint, and packaging and upgrades are harder inside a signed app. Rust or Go:
no first-party SDKs for the pieces above. Bun: attractive single-file builds, but the browser library's support there is
not something to bet the core on.

**Revisit when.** Idle memory cannot be held at or under 150 MB, or neither start-up arrangement of D18 passes spike E6.

## D03. One process, one SQLite writer, an append-only event log

**Decision.** All durable state is in one SQLite database in WAL mode, written by one process. Every state change is an
event with a sequence number. Clients and recovery both read the log. The audit log is a table in the same database,
append-only and hash-chained, so an audit row commits in the same transaction as the act it records. The chain covers a
digest of each entry's body, so a purge can remove the body and the chain still checks. There is no separate export
(R-014).

**Why.** Both tracks. What was observed in the reference product's client points to many hops and several sources of
truth as the cause of its reliability problems (R2, A1). One writer removes whole classes of ordering bugs and lets one
snapshot capture a consistent state.

**Backup (amended, R-044).** A backup set is the database taken with SQLite's snapshot method, the `home/` repository at
the commit recorded in that snapshot, the referenced blobs and a manifest of digests. Keys and caches are not in it.
Fourteen daily and eight weekly sets are kept, and the last verified set is never removed without the owner. A restore
only checks files and puts them in place; the database is opened and migrated once, as part of the ordinary start
(R-101, R-113). A restore on a clean account gives the daemon a new identity key, so every device pairs again and every
account signs in again. A phone that pairs again keeps its outbox, but sends nothing from before the restore until the
owner taps it. A grant returns to force only when the owner signs it again.

**Rejected.** A workflow engine, a message queue, Postgres: more moving parts than one owner needs.

**Revisit when.** Write contention shows up in measurements. The first response is a worker thread, not a new store.

## D04. At most one automatic dispatch per side effect

**Decision.** Before any external effect the daemon writes an action row with an immutable id and a payload digest. One
transaction checks the pause flag and the run's lease, looks for an unresolved earlier copy, verifies and consumes the
permission, reserves the cost, marks the action `dispatched` and writes the audit row. The effect is called only after
that commit; if any part fails, nothing is sent (R-013). After a crash or a timeout the daemon looks the outcome up, by
the idempotency key where the service can answer for it or by reading back; it does not send again. If neither exists
the action is marked `unconfirmed`, the run becomes `outcome_unknown`, and the owner is asked. Nothing consequential is
retried blindly.

**One intent, one send (R-102).** The action names the intent it serves, so a second draft, a retried step or a later
run cannot send the same thing again while the first is unresolved. An action allowed by policy or a grant is judged
again in the dispatch transaction (R-103).

**After the run has ended.** An action the owner sends from a card is dispatched by the engine under a lease on the
action itself, whether its run has ended or is waiting. A waiting run receives the result and never dispatches that
action (R-013).

**Receipts.** A receipt is `submitted` (the service took it) or `read_back` (it was found there afterwards). The action
is `confirmed` at either. Anything else is `unconfirmed` (R-012, R-018).

**Why.** Both tracks. A duplicated e-mail to an investor costs more than a delayed one.

## D05. One runtime interface, two lanes

**Decision.** `AgentRuntime` is defined in Phase 1. The **native lane** (our loop, API keys, local models) is built
first and runs everything unattended. The **runtime lane** (an ACP client running a vendor's unmodified runtime as a
child process on the owner's subscription login) is for owner-initiated turns only. It is opened in Phase 6 when a real
task has failed without it, and after spike E2 proves it (R-126).

**Positions.** Track A: native lane only, API keys only, keep the option of an intact official worker. Track F (W4):
two lanes from the start, because flat-rate subscriptions stretch the usage an owner already pays for.

**Audit position.** Accepts native first with the second lane staged. E2 must check each vendor's current terms and tool
controls before anything is used. A wrapper and the vendor's official program need separate assessment. An adapter that
fails is left out.

**Verdict (amended, R-068, R-074).** Both tracks are right about different things. The interface exists from the first
commit so nothing is re-architected. The second lane waits because each vendor runtime costs about 1 GB of memory per
session on a shared host, and because the terms that allow it are narrow (D07). The audit's conditions are adopted:

- A person reads each vendor's current terms before spike E2 starts.
- Each adapter passes or fails its own gate. One vendor's result says nothing about another's.
- A vendor program is used only if E2 shows that its tool list can be read or fixed by configuration, and that the
  installed copy can be selected.

Until then the answer to cost is model tiering: a cheap model for background work, a middle one for talking with the
owner, and the strongest only for messages to other people.

**Checked 2026-12-23 (V1).** The vendors describe running their own unmodified program under the owner's login. That is
not a general permission: for two of the three vendors the wording on driving it from another program or unattended is
unclear and steers automation to API keys. Adapters that speak ACP exist for two vendors and the third speaks it
natively. One subscription tier includes a monthly API credit, which the native lane can use.

**Revisit when.** The terms or spike E2 make the runtime lane not worth it. Then it is dropped and nothing else changes.

## D06. A provider library behind our own model interface

**Decision.** `xinud` owns a canonical message and tool format and a `ModelClient` interface. A small permissively
licensed provider library sits behind it. The two candidates are Pi AI (`@earendil-works/pi-ai`, MIT) and the Vercel AI
SDK (`ai`, Apache-2.0). Spike E1 runs the same contract suite against both and against real providers, and the winner is
recorded here.

**The contract (amended, R-074).** Every route must do text, tool calls and streaming. Images, caching, a provider's own
search and reasoning are optional: each is tested only where the route advertises it and is otherwise reported as
`unsupported`. The suite also covers interruption, usage accounting and error mapping. Endpoint, model and
provider-specific continuation state are pinned within a provider. A switch drops that state and continues from the
canonical history.

**Why.** Both tracks named the same first candidate; Track F named a fallback. Owning the canonical format means the
library can be swapped in a day.

**Audit position.** Name both candidates in the public specification of the experiment. **Answer.** Done above.

**Rule.** Model ids for third-party providers are read from the provider's catalogue at start-up and from config,
never hard-coded. The catalogue refresh does not hold up start-up (R-073).

## D07. No subscription token outside a vendor's own runtime

**Decision.** The native lane uses API keys only. A subscription login is used only by the vendor's own unmodified
program, started by the daemon as a child. No proxy that makes a subscription look like an API. No rewriting of
billing headers. A vendor program is used only under the conditions of D05: terms read before E2, a gate of its own, a
tool list that can be read or fixed, and an installed copy that can be selected (R-068, R-074).

**Why.** Both tracks: the vendors' terms restrict it and at least two enforce that. An account ban would take the
owner's main tools with it.

**Audit position.** This is a conservative project choice, not the only lawful reading. One vendor documents an optional
route for local apps that is different from reusing another product's login. The first version does not need it.
**Verdict.** The conservative choice stands and that route is not built. Adding it later is a change request.

**Consequence.** Unattended jobs always run on API keys or local models, so each has a budget (D24). The provider
library's own option to accept a subscription token is disabled in configuration and covered by a test.

## D08. A frozen, cached prompt prefix

**Decision.** The request is laid out as tools, harness rules, owner profile, bot identity and voice card, bot memory,
the skill and connector indexes, then the session, then a volatile block on the newest message. The prefix is rebuilt
only at session start and after compaction. It holds no prose written by a third party (R-115). Recall results,
exemplars and open loops go in the volatile block, and exemplars only in the drafting call. Compaction first runs a
silent flush turn, then replaces old turns with a dated observation log.

**Why.** Both tracks. Cache reads cost about a tenth of fresh input. In the client that was studied, changing context
appears early in the prompt, which defeats caching (R2). The persona is re-sent on every turn, including scheduled ones,
because personality drift on scheduled runs is a known failure.

**Gate (amended, R-072, R-073).** The prefix cap is 7,000 tokens and its parts sum to 6,600; the 400 between allow for
tokenizer differences. Editors enforce character limits: 2,000 for `SOUL.md`, 1,500 for the voice card, 2,200 for
`MEMORY.md`, 1,500 for the owner profile and 1,000 for the standing rules. The prefix is measured with the primary
model's tokenizer, and a bot over the cap fails. Cached-read tokens are at least 70 percent of input tokens from the
third turn of a fixed ten-turn warm trace, where the provider reports them. Where it does not, the result is "unknown",
not a failure. The same trace with two 20-minute gaps costs at most 1.5 times the warm one (R-117). How long a session
lasts is D39.

## D09. Memory is Markdown plus SQLite full-text search; no vectors at launch

**Decision.** Curated memory is Markdown under git. Messages, facts and note chunks are indexed with FTS5. Retrieval
is lexical with scope filters and recency. A `Retriever` interface allows a vector index later. Memory is kept per bot
and space (D12).

**Positions.** Track F (W5): hybrid lexical and vector search from the start, to catch paraphrases. Track A: lexical
first, add vectors only against measured misses.

**Audit position.** Accepts lexical first. Keep the paraphrase mark at 34 of 40, measure retrieval apart from answers,
and schedule the fallback experiment in L12 if the mark is missed.

**Verdict.** Track A, with the audit's conditions. Evidence: one vendor's command-line tool shipped embeddings in its
first memory system and removed them in the second, as seen in the shipped client (R4); and the regression suite will
show paraphrase misses if they matter. Retrieval is scored on its own, before any answer is judged. If fewer than 34 of
40 paraphrase questions find their item within the first 6 results, the vector experiment is scheduled in lane L12. If
vectors are added they are float arrays in a BLOB column scanned in process, with a small local embedding model. No
vector database and no stale extension.

**Revisit when.** The paraphrase set scores under 34 of 40 (85 percent) at 6 items.

## D10. Memory jobs propose, the owner disposes

**Decision.** Every memory row has an origin set by the pipeline: `owner`, `agent`, `untrusted`, `imported` or `system`.
A fact applies at once only when the owner affirmed it in their own words and the words support its subject, value and
scope; it then supersedes an agent inference. A question, a denial or a guess is a proposal (R-116). Untrusted text
supersedes nothing. Background consolidation writes proposals, and a standing rule always needs the owner's confirmation
(R-041). A proposal is shown where it is wanted: in the answer whose recall it matches, and at most ten on Monday.
Nothing is deleted by a job.

**Forget and purge (amended, R-042, R-043).** **Forget** takes an item out of recall at once and out of the frozen
prefix at the next session, keeps its content, and writes a tombstone so the next consolidation does not bring the fact
back. **Purge** removes the content from every place the inventory marks as content: tables, event payloads, audit
bodies, session blobs and the history of the `home/` repository. The owner purges named items, and the card lists other
places where the same text was found for the owner to tick. It is signed with the approval key. Each purge is also
recorded, without content, in a ledger outside the database snapshot. A restore applies the ledger before anything
connects. Backup sets older than a purge are pruned within seven days unless the owner keeps them; restoring a kept set
warns that copies deleted before the purge can return.

**Sensitivity.** Health, money, identity numbers, home addresses, credentials and other people's personal details are
marked sensitive. Sensitive facts never enter the always-loaded files; only recall reaches them (R-025).

**Why.** Both tracks. The most damaging memory failure is silent: a wrong fact written by a summariser, or a fact
planted by a web page.

## D11. Voices and audiences are a subsystem

**Decision.** As specified in the architecture, section 7.4: voice folders with a card, real exemplars and corrections;
an audience map from (space, channel, audience) to a voice; a deterministic lint with one targeted revision; rule
proposals from at least three agreeing owner edits; a style gate per voice and model revision; an optional pinned
writing model. A voice is chosen in this order: one the owner pinned to the recipient, the bot's own override, the
space's audience map, the space's neutral voice. With several recipients each is resolved alone and the most formal
result is used. A recipient with no confirmed audience gets the space's neutral voice, and the card offers that space's
audiences as one-tap choices, also for this thread only. In a reply the opening, closing and length follow the owner's
own last messages to that person, and the language is the recipient's (R-119). Text the owner has edited is not
rewritten unless the owner asks. The draft card says which voice was used and why (R-050). Samplers only propose
exemplars; nothing sampled is used before the owner accepts it (R-051).

**Why.** Messages that sound right are the product's first purpose. The common failures are work messages that read as
machine-written and personal ones that read as corporate. Research (W5) found that description-only style prompts fail
and that real examples plus a negative list plus correction capture work. Track A reached the same mechanism from the
other side (style per audience, learned from approved draft edits, activated after review). The audience map and the
per-model gate are additions made here.

**Gate (amended, R-051, R-052).** One owner review replaces the scored suites. At the Phase 2 and Phase 3 gates the
owner reviews 30 drafts on the phone, five for each of six audiences, from held-out threads, shuffled and with the model
hidden. The gate passes when at least 24 can be sent with no style edit, no audience has fewer than three of five, none
is in the wrong register, and none states a fact that is not in the brief or the thread.

After that no count of accepted drafts decides anything. The voice screen shows how many exemplars each voice has, and
the owner judges. A grant sends a draft by itself only when the lint passed the first time and the voice has at least
five accepted exemplars (R-119). After a second lint failure the card opens in the editor and no grant can send it. Lint
enforcement is tested in CI; reviews of real drafts stay on the host and the phone.

## D12. Spaces are a hard scope boundary

**Decision.** Work and Personal are separate spaces with their own accounts, memory scope, trackers, default voices and
**provider policy**: each space lists the model, search and page-reading providers allowed to see its data. Permission
to read something locally is not permission to send it to a remote model. Cross-space reads need an explicit owner grant
per bot. A thread has one space for its whole life, and memory is kept per bot and space (R-040).

**Why.** One assistant serves both work and private life, and content from one must not surface in the other. Track A's
rule that disclosure and effect are authorised separately is adopted here as a per-space provider list and a disclosure
check.

**Audit position.** Disclosure checks must cover the whole context, not only the newest item.

**Verdict (amended, R-022, R-023, R-029).** Adopted, with three mechanisms:

- **Labels.** Content carries the spaces it came from, whether it is private or untrusted, and which private sources it
  came from. Anything made from it carries the union.
- **Provider policy over the whole context.** Before each model request the labels of everything in the context are
  checked against the provider list of every space that contributed. A provider that one space does not allow is not
  used, not even on fail-over. The run moves to an allowed provider or stops.
- **Classes of destination.** Code classes outward text by where it goes, using the labels of the whole context. It does
  not match names or phrases.

| Destination | Rule |
|---|---|
| A page-reading provider on the space's list | Receives an address, so it follows the rule for composed addresses (D13), exactly like a direct fetch |
| A search provider on the space's list | Runs without a prompt in any context, cut to 200 characters and logged in redacted form. In a private context code removes an e-mail address, a phone number or a run of eight or more digits before the query leaves (R-268). The remaining exposure is an accepted risk. |
| A read through an account of the same space | Not a disclosure |
| The body of a send | A disclosure when the context is untrusted and holds private content from anywhere other than the destination conversation |
| Anything else, such as text typed into a page or an argument to an outside connector | A disclosure when the context is both private and untrusted; allowed and logged when it is private only |

A disclosure asks, unless a grant says in words that it covers disclosure for that subject. Composed addresses follow
D13, step 7.

## D13. Rules are enforced in code, in a fixed order

**Decision (amended, R-020, R-021).** The engine builds each answer in steps. Three answers exist: allow, ask, block. A
block is final.

| Step | Input | Effect |
|---|---|---|
| 1 | Hard blocks in code | Block |
| 2 | Remembered refusals | Block |
| 3 | A per-thing "block", or a write in `read_only` mode | Block |
| 4 | The floor | At least ask; only a signed approval of this exact action satisfies it |
| 5 | Mode and the per-thing setting | Starting answer |
| 6 | A matching grant | Turns an ordinary ask into allow |
| 7 | Tighteners, each with its scope: (a) an untrusted context, for external effects only; (b) an address the model composed or altered, as set out below, which it refuses when the context is untrusted and private; (c) a disclosure (D12); (d) a browser control that code cannot classify | Turns allow into ask |
| 8 | Empty (D40) | None |

The floor holds the cases no grant and no mode may skip. Among them are a first contact, a group text, new mail to more
than one person, a changed set of recipients, an answer to an invitation, a permanent delete, content crossing from one
space to another, release of a stored credential at Tier 1, a new or changed automation, a purge and a raised limit.
R-021 has the full list, and a lane registers further conditions for its own operations in code (R-104). A reply to
exactly the known people of its thread is not on it.

**Addresses.** An address taken unchanged from the owner, a search result, or a page, mail, message or file already read
is never tightened, and a new site is not a case of its own. In an untrusted context that is not private, a composed
address never asks: it runs inside the limits of R-261 and is otherwise refused with `use_search` (D93). When the
context is both
untrusted and private it is refused with `use_search`, because an owner cannot judge an address on a card: the bot takes
a search result or asks the owner for the address. Without untrusted content it is allowed, and logged if the context is
private.

**Two separate permissions.** A grant may cover an untrusted context (a) or disclosure (c) for its own subject. They are
separate sentences with switches that start off, so the owner can allow replies without allowing disclosure. Nothing
covers (b) or (d). A card on a reply offers a grant for that thread; one for a person as a whole is made on the rules
screen (R-106). "Always" is one sheet and one Face ID.

There are three modes: `read_only`, `ask` and `run_everything`. Approvals are bound to a digest of the action's content,
single use, with an expiry, and are created by the engine, never by a model. A later policy change does not void a
signed approval, but the blocks of steps 1 to 3 run again at dispatch (R-016).

**Why.** Both tracks. The reference product's rule model is worth keeping; its weakness, as observed in the client, is
that review is partly a model's judgement. Here the model has no authority to loosen anything.

## D14. Real Chrome, visible, one profile per space, driven in process over a pipe

**Decision (amended, R-061 to R-063).** The browser is the installed Google Chrome, started with a visible window and
controlled by the automation library (Playwright) inside `xinud` over a CDP pipe. Pages are read as accessibility
snapshots with element references produced by our own thin layer. Each space has one persistent profile folder and one
Chrome instance, both owned by the agent. An instance starts on demand and stops ten minutes after its last lease. The
tab limits are global across both. At launch a site has one account per space.

**Positions.** Track F (W3): use a separate agent-browser command-line tool for its compact snapshots. Track A and
lane R3: drive the automation library directly.

**Audit position.** Accepts driving the library directly, on conditions: rendering while the host is locked is still
E3's to prove, signed-in profiles are kept apart, and only the instances in use stay alive.

**Verdict.** Direct, with the audit's conditions built in as above. It needs no extra daemon and no TCP debugging port,
and a TCP port is unacceptable on a host with other accounts. The compact reference-snapshot idea is kept. A visible
real browser with a long-lived profile also behaves as an ordinary browser does. It does not promise to get past a site
that refuses automated access.

**One way out.** Chrome starts with the daemon's filtering proxy as its only route, with QUIC off and WebRTC limited to
the proxy. Spike E3 and the security tests prove that a page cannot reach the network any other way.

**Checked 2026-12-23 (V1).** The automation library drives a persistent Chrome profile over a pipe, and its
accessibility snapshot gives element references that are valid for that snapshot.

**Revisit when.** Spike E3 shows that the pipe transport, locked rendering or the egress proof does not hold on the
host. There is no fallback to a TCP debugging port; that case is a change request.

## D15. The owner solves challenges

**Decision.** When a page shows a CAPTCHA or a bot wall the run pauses as `needs_owner` and the phone shows a live
view of that tab. No solving services, no fingerprint spoofing, no stealth patches. At most two tabs are pinned for a
challenge, for up to 24 hours. A live-view control session lasts 15 minutes and can be renewed. After a restart a pinned
challenge is reported as lost, and no form is submitted again (R-062).

**Why.** Both tracks. Evasion breaks site terms, is an arms race, and fails unpredictably. A real browser, a real
profile, a home connection and a human for the rare challenge is the reliable design.

## D16. A fixed ladder for reaching the web

**Decision (amended, R-060).** Connector or API, then search, then fetch, then the agent's browser, then desktop
control, then the owner. The owner's own tab is left for later and has no lane. A search question climbs its own ladder:
the account's connector when the question is about an account, the model vendor's own search, free providers, paid
providers under the limits, a public search page in the agent's browser, the owner's signed-in session in the agent's
profile, and last the owner. At most two tries a rung and six for the question, one of them kept for the browser. A
policy denial is final and is not routed round, and a refused search of an account is never repeated in public (R-121).
When every rung fails the bot returns what it has, with citations and a list of what failed.

Results are cached by URL and query, per space. A query to a listed search provider runs without a
prompt, cut to 200 characters (D12, R-023). A query from a private context is not cached across spaces. A provider that
returns a payment or rate-limit error is skipped for a cooling period. Fetches run in parallel with a cap. In Phase 3
the ladder has the rungs that need no browser; the browser rungs arrive in Phase 4.

**Why.** Both tracks. Web research in agents commonly fails in four ways: no cache, repeated calls to a provider that
has already refused, paid providers tried first, and pages read one at a time. The ladder answers each.

## D17. Desktop control runs on a node or a virtual machine; engine by bake-off

**Decision (amended, R-033).** The `computer` tool targets, in order: a node (a Mac paired for the purpose), the agent's
own macOS virtual machine if it exists (D31), and the host's session only when the owner leaves it unlocked. The owner's
own input on a machine pauses control of that machine. Working in the background is the aim only on a node or virtual
machine the owner is not using. One actor controls a desktop at a time. Desktop control and the node come first in Phase
6 (R-126). The engine sits behind a `DesktopDriver` protocol in the helper. Spike E4 compares the two open candidates on
fixed tasks and picks one.

**Positions.** Track A: one engine first, the other as fallback. Track F (W3): the reverse order.

**Audit position.** Accepts a measured choice. Both engines are compared on identical app versions, and no published
description proves that background control works.

**Verdict.** Neither on argument; measure. Criteria: works on a background window without taking focus, quality of
element references, failure behaviour on a stale target, time to yield to the owner, permissions needed, memory, binary
size, licence, release cadence. The mark is 8 of 10 tasks, with no false success and no diverted input. L29 uses the
same task set and the same mark. An engine that misses it is not picked.

**Why not the host.** The deployment profile is a Mac that is normally locked, and macOS refuses synthetic input and
screen capture in that state (V1). So the things that must work unattended (mail, calendar, Slack, the browser, texting)
are built on APIs and the browser. Spikes E3 and E6 establish which of them work while locked. Desktop control is for
attended or isolated use.

## D18. The helper speaks typed JSON-RPC on a unix socket

**Decision.** The helper and the daemon speak typed JSON-RPC over a unix-domain socket. There are two start-up
arrangements:

- **Preferred: an inherited socket pair.** launchd starts the helper as part of the app; the helper checks the signature
  of the daemon's files, then starts the daemon as a child with a clean environment, fixed arguments, one end of an
  anonymous socket pair, and responsibility for privacy grants disclaimed. No other process can reach that channel, so
  no signature check of a connecting peer is needed and a same-user process that runs the signed runtime with its own
  script gains nothing. The helper restarts the daemon if it exits.
- **Fallback: a named socket.** It sits in a directory only the owner's account can read. Both ends check the other's
  signature from the connection's audit token, and the daemon is a single executable started by launchd.

**Positions.** Track A: XPC services. Lane R3: unix socket, as the reference product's helper was also observed to be
reached without XPC.

**Audit position.** Accepts the inherited socket pair if E6 proves the caller's identity and the separation of grants.
Reserves judgement on the fallback, which needs native verification on both sides. A unix socket is not equal to XPC by
default.

**Verdict (amended, finding F-18).** Unix socket. A Node process cannot speak XPC without a native add-on. The helper is
never a child of the daemon, so macOS attributes permissions to the app. Spike E6 and lane L08 test each arrangement
apart, and a pass for one is not evidence for the other. The fallback is used only if the preferred form fails and the
fallback passes its own tests. If neither passes, every feature gated by the helper stays off.

## D19. Texting

**Decision (amended, R-016, R-018, R-028).** Read the local message store read-only for history and triggers. Send
through the Messages app's scripting interface from the helper. The rules:

- Every text asks at launch.
- First contacts and group chats are floor prompts for good. No grant and no mode skips them.
- A standing grant for one contact becomes available only after the L23 audit, when the owner turns it on as a signed
  policy item. The helper refuses a grant issued more than 30 days ago. Seven days before that, one renewal card lists
  all such grants and one Face ID renews them. A grant to reply does not cover private content read elsewhere unless it
  says so (D12).
- Before it sends, the helper is given the action's content, recomputes its digest, and checks the signed approval or
  grant and the chat's membership. A text whose membership changed since the approval is refused.
- A receipt is `submitted` or `read_back`. Anything else is `unconfirmed` and is never sent again.
- Caps on sends under a grant, a prompt at the fifth recipient of the same text within 24 hours, and no automatic
  replies to unknown senders. `07-contracts.md`, section 11, has the numbers.
- The compose fallback opens on the device in the owner's hand, phone or Mac: a card action opens Messages there with
  the text filled in. It does not open on the host, which is normally locked. The draft is then `handed_off` and locked
  until the message store shows the text or the owner says what happened (R-108). Where sending does not work on a
  locked host, the bot makes a draft card with this action, and nothing is dispatched.

**Positions.** Track A: hand the owner a filled-in compose window, or send only on explicit approval, because there
is no supported API. Track F (W6, R3): scripted sending was observed in the reference product's client.

**Audit position.** Partly disagrees with revision 1. Scripted submission was observed, but history, confirmation and
sending while locked are separate questions. Keep explicit approval and the compose fallback at first, gate reading on
schema and permission checks, put off standing grants, confirm group texts each time and report submission accurately.

**Verdict.** Scripted sending stays, because texting is a core need of the product. The audit changed how it starts:
revision 1 let the owner grant a contact from the first day, and that now waits for the L23 audit and a signed policy
item. Reading is gated by the capability table of spike E6 and lane L23, which tests each operation with the host
unlocked, locked and after a reboot, and each permission refused and revoked (R-066). An operation the table does not
support answers `unsupported` or `host_locked`. The risk that an OS update breaks the path is handled by a health check
and by falling back to the compose action.

## D20. Mail, calendar and Slack are first-party connectors

**Decision.** Mail (Gmail API, Microsoft Graph, IMAP as fallback), calendar (the same providers, plus the Mac's
calendar store through the helper) and Slack (Slack API) are built into `xinud` as typed tools with first-class
triggers. Every other integration is an MCP server. Reading mail and drafting arrive in Phase 2 (L20a). Sending mail,
calendar and Slack arrive in Phase 3 (R-001).

**Apple data (amended, R-066).** Spike E6 and lanes L21 and L23 fill a capability table. It is tested in proportion:
host state (unlocked, locked, after a reboot before login) for each operation, a refused and a revoked grant once for
each permission, and an upgraded signed install once for each namespace. Tools answer from that table. The Mac calendar
store offers no attendees and no replies to invitations; the provider calendars do those. The notes tool only creates
and appends.

**Why.** These three carry the product's main jobs: work mail, outreach and follow-ups, Slack catch-up, personal mail
and bookings. They need reliable triggers ("new mail matching a filter"), drafts as cards, thread-aware context and
tracker updates, which generic MCP servers do not give uniformly. Each account belongs to one space. The connectors for
both suites, Google and Microsoft 365, are built, so that an account at either can be connected (R-146). A mail is
submitted as the frozen message, never through a draft kept at the provider (D41).

**Risk.** Work accounts may need an administrator to approve the OAuth client or the Slack app. A Google OAuth client
left in testing status issues refresh tokens that expire after seven days, so the client is created as internal for a
company workspace and published for personal accounts, or the account uses IMAP with an app password. Spike E5 checks
this against real accounts with read-only scopes, writes no message body to disk, and revokes the authorisation when it
ends. Its send checks use test accounts. The fallback for an account that cannot be connected is the browser rung. If
the owner depends on such an account, lane L17 moves into Phase 3 (R-001).

## D21. A credential broker

**Decision (amended, R-002, R-064).** As specified in the architecture, section 9. The model's only tool is
`sign_in(account)`. The broker fills fields itself after checking the origin, and the model receives no snapshot or
screenshot until the password field has gone. Secrets live in the data-protection Keychain or one dedicated vault of a
password manager. It arrives in stages:

| Stage | What it does | Opens when |
|---|---|---|
| Tier 0 | The owner signs in through live view; the bot never holds the password | With the browser, L17 |
| Tier 1 | A stored credential is filled after a signed approval for each use | The L18a audit passes and the owner signs acceptance of accepted risk 14 (`04-security.md`, section 6). It is accepted once |
| Tier 2 | A standing grant for one account, and codes read from mail or texts | L18b passes its own audit and the owner turns it on with its own signed policy item |

Apple Passwords has no verified general interface for unattended use and is not read by any program. The owner copies
chosen logins into the agent's vault once.

**Why.** Both tracks. The brief asked for access to saved Apple passwords. Scripting the Passwords app would put every
credential the owner has behind one prompt injection. The broker gives the outcome (the bot can sign in) without that
exposure.

## D22. Private network plus device pairing

**Decision (amended, R-080).** `xinud` binds to loopback and is published to the owner's devices with Tailscale Serve.
On top of that each device pairs once with a QR code, and the owner confirms a six-digit match on both screens (R-111).
The device holds keys in the Secure Enclave and every request is signed. Approvals, grants, limits and purges are signed
by a separate approval key behind Face ID. A revocation closes that device's connections within five seconds. Push goes
straight from the daemon to Apple with a provider token. There is no relay server and no public endpoint.

**Positions.** Track A: generic alert text only, never an approval inside a push. Track F (W6): encrypted bodies with
approve and deny actions.

**Audit position.** Accepts generic fallback text, optional encrypted previews and approval only in the foreground.

**Verdict.** As the audit states it. The visible fallback text of every push is generic. The preview is encrypted and
decrypted on the phone, and the owner can turn it off. Denying can be done from the notification. Approving needs the
app open and Face ID.

## D23. SwiftUI phone app; TestFlight for betas, a registered-device build for continued use

**Decision (amended, R-090).** iOS 27, SwiftUI, Swift 6, GRDB for the local store. TestFlight is used for beta builds.
Continued personal use rests on a build signed for the owner's registered devices, which lasts a year. Spike E7
rehearses both. All CI builds run on GitHub-hosted macOS runners in the public repository. The host Mac is never a
runner for this repository.

**Positions.** Track A warned that TestFlight is meant for apps heading to the store and builds expire after 90 days.
Track F (W6) preferred TestFlight, as did the brief.

**Audit position.** Disagrees with revision 1 if TestFlight is a permanent promise of distribution.

**Verdict.** Changed as the audit asked. Revision 1 relied on TestFlight alone, renewed by a scheduled CI upload. That
upload is no longer what keeps the app alive. The daemon tracks the expiry of the installed build and raises a card 14
days before. The phone's own local notification covers a host that is down (R-122).

**Checked 2026-12-23 (V1).** Standard hosted runners are free for public repositories, macOS included. The default
macOS label does not carry the iOS 27 SDK; lane L00 selects the image and Xcode version explicitly and records them.

## D24. No heartbeat

**Decision.** Nothing wakes a model on a timer to ask whether there is work. Triggers create occurrences with unique
ids. A watcher is a script whose wake gate decides whether a model runs. Occurrences missed while the host was down are
coalesced or skipped by a per-automation rule. A firing that arrives during a run is folded into one follow-up
occurrence, never dropped (R-084). Each automation has a budget and pauses itself when its results go unread. Each cause
that stops it is a hold of its own, and opening the results ends the hold for unread ones without a signature (R-120).

**Spending (amended, R-070, R-071).** Unattended work may use at most 60 percent of the monthly ceiling. The suggested
limits are 2 dollars a day unattended and 100 a month in total. Each automation has a priority: `low` pauses at 80
percent of a limit, `normal` at 90, and `high` runs to the limit. Each attempt reserves its cost first, at the highest
ratio of tokens to bytes seen for its model (R-117). If the daemon crashes after a request may have gone out, the
reservation is settled at the reserved amount at restart and marked as an estimate; nothing is left pending.

**Why.** Both tracks. Heartbeats are the largest idle cost in the open assistants studied (W1, W2), and idle cost is
usage the owner pays for and does not see.

## D25. Bots are git-versioned folders in open formats

**Decision.** A bot is a folder under one git repository in the data directory. Skills follow the Agent Skills
`SKILL.md` convention. Connectors use the common `mcpServers` shape. Plug-in folders in the common layout can be
imported. A bot exports and imports as a recipe with six parts (profile, memory, skills, automations, plug-in
references, getting-started skill). A change made to these files outside the app is shown as a diff card and takes
effect when the owner accepts it (R-031).

**Why.** Both tracks and lane R4. Open formats mean existing skills load unchanged and nothing is locked in. Git gives
history, authorship and rollback for identity, skills and automations with one mechanism.

## D26. Extensions are off until trusted

**Decision (amended, R-032, R-067).** Installed plug-ins are disabled. Enabling shows each thing it brings. Skills may
be enabled without the rest. Plug-in hooks are listed as unsupported and are not run at launch. A local MCP server that
the owner installed and approved, pinned by digest, runs in the workspace sandbox, behind the proxy and with only its
own secrets; a changed digest disables it. The executable parts of a plug-in need the container tier and stay off until
lane L31 exists (R-003). A bot's prefix names a third-party tool or skill by a summary of at most 100 characters,
written on this machine and approved by the owner; the vendor's own text is untrusted data. The schema is pinned by
digest, and a change disables the item until the owner approves it again (R-115). External folders are copied at import,
not read in place. Remote sources are pinned to a commit. Updates happen on request with a diff. A model cannot install
anything.

**Why.** Both tracks. An extension is code and instructions running next to the owner's mail and money.

## D27. Bots consult, hand off and spawn at depth one

**Decision.** `consult_bot` (answer in the other bot's own context), `task.handoff` (a task on the shared board) and
`spawn_task` (a narrower child run). Depth one. A root has at most two children at a time and six in total (R-086). A
child or a consulted bot cannot approve anything, cannot widen its rights, and cannot see outside the scope the caller
was allowed to disclose. Its answer carries the labels of what it read (R-022). A hand-off to the other space that
carries only the owner's own message, copied by code, is not a crossing; anything the bot adds is, and asks (R-040).

**Why.** Both tracks agreed on the limits. Deeper trees multiply cost and make approvals unattributable.

## D28. Clean room; Opus builds, Astra audits

**Decision.** Builders work only from `docs/plan/`. They do not open any proprietary product's code or any
reconstruction of one. Each lane or slice ends at a gate made of written tests. Opus builds it; Astra audits the diff
against the lane brief and writes the findings to its own file; findings are fixed before the next lane that depends on
it starts. The live tracker and the audit files are kept in `docs/build/`, which git ignores. `docs/plan/PROGRESS.md` is
the public copy and changes with each merged lane (R-093).

**Why.** The owner's instruction, and an independent audit is worth more when it does not share the builder's
assumptions. The public reconstruction of the reference product was reviewed only by the static read described in D01.
Its code is not used (G1, A2).

## D29. Coexist with an earlier assistant on the same host

**Decision.** A host may already run an earlier assistant. Xinu Bot installs beside it, uses different ports, folders
and browser profiles, and does not change it. On the owner's command an importer reads chosen identity files, memory,
skills and schedules and copies them into Xinu Bot bots. Imports are data; imported code never runs outside the
container tier (R-005). Retiring the old system is the owner's call after a soak period.

**Why.** A replacement should prove itself before anything is switched off, and a shared host leaves limited room, so
nothing is duplicated without need.

## D30. Optimise by measurement

**Decision.** A fixed set of owner journeys and an eval suite are built in Phase 1 and run on every release. Any
change made for speed, cost or quality is one change, measured against the last run, and logged in
`docs/plan/optimisation-log.md` whether it helped or not. Memory, disk growth and idle wake-ups are measured on the host
by a script, not in CI (R-073). The public log holds aggregates only (R-092).

**Why.** The owner asked for heavy, continuing optimisation. The discipline that makes that real is to look at the
data, hold a baseline, and change one thing at a time.

## D31. The agent's own computer: workspace, container, optional virtual machine

**Decision (amended, R-067).** Three layers. The first is a workspace folder with a shell that can write only there. The
second is a Linux container. The third is a macOS virtual machine, built only if the host has the disk and memory and
its network traffic can be filtered. The second and the third are each opened only when a real task has failed without
them (R-126).

Untrusted code runs only in the container tier. Code is untrusted when it comes from a file labelled untrusted or is a
third-party build the owner has not approved. Until lane L31 delivers the container tier, such code is refused as
`unsupported`. The sandboxed workspace runs code the bot writes itself, packages the owner has approved, and approved
pinned local MCP servers (D26). A package the bot has not used before asks, naming the package, version and source.

**Positions.** Track A: a macOS guest is the foundation for all shell, browser and GUI work. Track F (W3): layers,
with the guest optional.

**Audit position.** Accepts the layers on conditions. Host capacity justifies putting the guest off, but a folder and a
browser profile do not replace isolation by an operating system. Unsupported execution stays disabled, and host input is
never substituted for a missing guest.

**Verdict.** Layers, with those conditions. The host is shared, and a guest image needs tens of gigabytes of disk and
several of memory. The workspace is not claimed to be a boundary for untrusted code, which is why such code is refused
until the container tier exists. A missing guest is never silently replaced by the host. Without network filtering the
guest tier is not offered.

**Revisit when.** There is demand for the guest, and the host has the room or Xinu Bot moves to a dedicated Mac.

## D32. Licence and dependencies

**Decision.** The repository is MIT. Dependencies must be MIT, MIT-0, Apache-2.0, BSD, 0BSD, ISC or BlueOak-1.0.0. Each
new dependency is recorded in `docs/plan/dependencies.md` with version, licence and the interface it sits behind. Lock
files are committed. Tools used only in development and shipped in no artefact may carry another open-source licence,
recorded with the reason.

## D33. Rulings on the gaps found by the security review

The security document was drafted against the first version of the architecture and listed 30 gaps (`04-security.md`,
section 7.1). The rulings below include the changes made after the audit and the stress test:

| Gap | Ruling |
|---|---|
| GAP-01 evaluation order | Accepted, amended. The table of D13 replaces "first decisive rule wins" (R-020). |
| GAP-02 taint per context | Accepted. Taint belongs to the session context and travels with derived text, as labels (R-022). |
| GAP-03 scratch writes | Accepted, widened: workspace, messages to the owner, memory proposals and tracker rows are internal writes. Without this a watcher that fills a tracker from mail would ask for every row. A protected tracker field changed from an untrusted source is still a proposal; R-054 sets the one exception, a booking change that matches its reference and sender. |
| GAP-04 leaking reads | Accepted with a change, amended. An address the model composed never asks: in a context that is untrusted and not private it runs inside the limits of R-261 and is otherwise refused with `use_search`. With both flags it is refused with `use_search`. Without untrusted content it is allowed, and logged when the context is private (R-020, step 7(b)). Clients load no remote content. |
| GAP-05 signed approvals | Accepted. A Face ID key on the phone signs approvals and grants; the helper re-checks for credentials and texts. Mail and Slack sends are checked by the daemon only, an accepted risk (R-016, R-018). |
| GAP-06 "for this task" | Accepted as a temporary grant for one subject and one run. It is never offered for a floor condition (R-021, R-027). |
| GAP-07 draft and approval | Accepted with a change: the draft card's Send control freezes the text and target, creates the action and asks for its approval in one owner decision. A later edit supersedes that action until it is dispatched; after that, edits are refused (R-017). |
| GAP-08 files and tables | Accepted. The database is in force; file edits are pending changes shown as a diff card (R-031). |
| GAP-09 port squatting | Accepted. Daemon identity key pinned at pairing. |
| GAP-10 runtime options | Accepted. Spike E6 must show that a same-user process cannot make the signed runtime run other code and pass the helper's check. This is why the fallback of D18 needs a single executable. |
| GAP-11 key delivery | Accepted. Keys by name through the helper. |
| GAP-12 password path | Rejected, and still rejected after the audit. Relaying the browser pipe through the helper would need a second listener or a custom transport in the automation library. The secret instead passes through one small module in the daemon, released only against a signed approval or grant. Recorded as accepted risk 14. The tiers are staged instead (R-064): Tier 0 first; Tier 1 after the L18a audit and the owner's signed acceptance of accepted risk 14, given once; Tier 2 and code reading in L18b, after its own audit and its own signed policy item. |
| GAP-13 grant inheritance | Accepted. Tested in E6, for each start-up arrangement apart. |
| GAP-14 host checklist | Accepted. The health check reports violations; the owner fixes the host. |
| GAP-15 one way out | Accepted. A filtering proxy in the daemon for the browser, fetch, connector children, vendor runtimes and the container tier, built in lane L16 (R-063). |
| GAP-16 browser effects | Accepted with a change: a classification rule in code, tuned on a labelled set, instead of "every button is a write". A control the code cannot classify asks (R-020). |
| GAP-17 control sites | Accepted. |
| GAP-18 provider search | Accepted with a change, amended. It is a separate request that holds only the query. The provider must be on the space's list. The query then runs without a prompt in any context, cut to 200 characters and logged in redacted form; in a private context an e-mail address, a phone number or a run of eight or more digits is removed before it leaves (R-023, R-029, R-268). |
| GAP-19 provider data rule | Accepted. It covers the whole context, fail-over included. See D12. |
| GAP-20 primary bot and spaces | Accepted, together with one space per thread for its whole life (R-040). |
| GAP-21 always-loaded files | Accepted. Sensitive facts are kept out as well (R-025). |
| GAP-22 vendor runtime state | Accepted. Lane L32. |
| GAP-23 terminal client | Accepted. It can deny, pause, stop and diagnose, never approve (R-080). Development builds accept software approval keys for tests; release builds refuse them. |
| GAP-24 purge | Accepted. Forget hides; purge removes and is signed. The audit chain still checks after a purge (R-014, R-042). |
| GAP-25 restore epoch | Accepted. A ledger outside the snapshot is applied before the daemon accepts a connection (R-043, R-044). |
| GAP-26 kill switch | Accepted. Its parts have named owners from Phase 1 (R-005). |
| GAP-27 webhooks | Accepted. Private network only. |
| GAP-28 owner-tab channel | Accepted. Native messaging, if the owner's tab is ever built. It has no lane (R-005). |
| GAP-29 updates | Accepted. Signature checks at install are Phase 1; the in-app update check is Phase 6 (R-091). |
| GAP-30 leak prevention | Accepted. A local pre-push hook plus the CI scan. |

## D34. Every finding has a ruling, in one list

**Decision.** Revision 1 was audited by the second track, which made 39 findings: 10 that had to be fixed, 26 that
should be, and 3 notes. The sessions that wrote the lane briefs raised about 110 more issues. A stress test of the first
version of the rulings then made 20 findings (D36). A later review walked ordinary days, failures, attacks and cost
through the finished plan. Every finding has a ruling in `08-rulings.md`. All 39 audit findings were accepted, F-19 with
a change: the credential tiers are staged, but the relay design of GAP-12 stays rejected.

The changes that alter the design most:

| Change | What it means | Rules |
|---|---|---|
| Order of work | Real mail and voices come before the browser, because messages that sound right are the first purpose. No real account is connected until the build has proven a restore, and the owner's own set has passed a light test. | R-001 to R-003, R-118 |
| Dispatch and audit | One transaction checks permission, reserves cost, marks the action and writes the audit row before any effect. The audit log is a table so that it can be part of that transaction, and a purge does not break its chain. | R-013, R-014 |
| Signed authority and prepared drafts | Every approval and grant is one signed type. The helper checks it for itself before it releases a credential or sends a text. Sending freezes the draft first, so the owner signs exactly what goes out. | R-016, R-017 |
| Policy floor | Some actions always need a signed approval, whatever the mode or grants. | R-020, R-021, R-104 |
| Labels and disclosure | Content carries its spaces, its private and untrusted flags and its private sources into everything made from it. Private data leaving through free text is judged in code by where it goes. | R-022, R-023 |
| Memory per bot and space | A bot that works in two spaces has a separate memory in each. A thread never changes space. | R-040 |
| Forget and purge | Forget hides and purge removes. A ledger kept outside the snapshot stops an old backup from undoing a purge or a device revocation. | R-042, R-043 |
| Browser profiles | One profile and one Chrome instance per space, so signed-in sessions do not mix. | R-061 |
| Staged credential tiers | The owner signs in by hand first. Stored credentials and standing grants open later, each behind its own audit and signed policy item. | R-064 |
| Reservations per attempt | Each model or paid-tool attempt reserves its cost first. A crash settles it at the reserved amount, so spending is never undercounted. | R-070 |
| Phone distribution | TestFlight carries betas, and a registered-device build carries continued use. | R-090 |

**Why.** One ruling for each finding, in one numbered list, gives every builder the same answer. Where another document
disagrees with a rule, the rule wins.

## D35. Design changes made while the briefs were written

**Decision.** Writing the briefs tested the design at the level of code. These changes came out of it:

- **The helper starts the daemon over an inherited socket pair.** No other process can reach the channel, so a same-user
  process gains nothing by running the signed runtime. D18 has the detail and the fallback.
- **A `sessions` table in place of step blobs.** The frozen prefix and the compaction point belong to a session, not to
  one step. Storing them once lets a restarted run rebuild the same prompt and keeps the cache valid.
- **One payload digest shared by the run engine and the policy engine.** L03 computes it when the action is proposed,
  and the approval the owner signs carries it. Two separate calculations could disagree about what the owner approved.
  D36 says what it covers.
- **Fail-over at any step boundary.** A provider can fail in the middle of a long run. The canonical history is complete
  after each step, so the run continues on another allowed provider and does not start again.
- **System jobs registered with the run engine before the scheduler exists.** Memory, voices and backup need regular
  jobs in Phase 2, and the scheduler arrives in Phase 3. They register with L03, and L19a adopts that registry (R-005).
- **Tasks owned by one lane.** L14 holds all task code and L07 has none, so the task board has one writer and one set of
  rules (R-005).
- **Lane L34 for backup and restore in Phase 2.** Restore must be proven before the first real account is connected, so
  it could not wait for the hardening lane (R-001, R-003).

## D36. The rulings were stress-tested

**Decision.** The first version of the rulings was tested against ordinary days of use and against failures. That made
20 findings, V-01 to V-20. All were accepted, V-02 with a change: covering an untrusted context and covering disclosure
are two separate permissions, not one.

The four that mattered most:

- **Research no longer prompts.** The first version compared outward text with markers taken from private content, which
  would have asked during ordinary research. Text is now classed by where it goes, and listed providers get short
  queries without a prompt (R-023).
- **A standing permission does not carry private content from elsewhere.** A grant to reply in one conversation does not
  cover what was read in another account or conversation, unless it says so in words (R-020, R-023).
- **Drafts have a dispatcher and clear states after a run ends.** The owner can send from a card hours later. The engine
  dispatches under a lease on the action, and a draft that is on its way can no longer be edited (R-013, R-017).
- **What the digest covers is written down.** It covers the tool, operation, bot, space, machine, target and payload.
  The action id, epoch, policy version and expiry are bound by the signed approval. The helper recomputes the digest
  from the content it is about to act on (R-016).

Simplifications made to avoid building too much:

- Classes of destination replace the collection and matching of markers (R-023).
- The audit log has no monthly export (R-014).
- Reservations have no pending state and no later reconciliation (R-070).
- One owner review replaces the scored suites and blind pairs (R-052).
- The Apple capability table is tested in proportion, not in every combination (R-066).
- Tracker evidence is one record a revision, and one a field only for protected fields (R-053).

**Why.** A rule that asks too often teaches the owner to approve without reading. A rule with a gap is found by a
builder in the middle of a lane, when it costs most to change.

## D37. Connections, the directory and Telegram

**Decision.** One Connections screen and one descriptor registry serve every outside service (R-098). Google and
Microsoft 365 are suites: one entry, one consent and one bundle for mail, calendar and contacts. Pause is free and
resume is signed. The route is the first that works: a built-in connector, the service's official MCP server from a
shipped directory, a plug-in, the browser (R-099). The directory is data in the signed build. It starts with the few
services the owner names, each proven by a real sign-in and recorded with its tools by a maintainer; one signature
enables a recorded entry, and anything else is added by address (R-124). The project publishes a client metadata
document for a public client with loopback redirects and trusts it only when it equals the copy in the build. Telegram
uses the service's own route for assistants, a bot the owner connects to their account, and keeps what it receives for
90 days because that route has no history (R-100). Signing in as the whole account is a later, optional slice behind a
terms gate and a signed acceptance; only then does D32's list gain BSL-1.0.

**Rejected.** The official Google and Slack MCP servers for mail and chat (no triggers, and the owner's own client is
still needed). A hosted relay or a shared client secret (a third party in the path). The full Telegram account as the
default (the terms restrict AI use and the account is at risk). The bot as a group member (other members have not
agreed, and anyone could add it). Fetching the directory at run time (SEC-088).

## D38. A native Mac app from the same packages as the iPhone app

**Decision.** The Mac gets its own native app, Xinu Bot, built with SwiftUI from the packages the iPhone app uses.
Protocol, store, sync, cards and screens are written once. Each app adds its shell and its side of five seams: keys,
the store's location, notices, link opening and the session lock. One registry lists every card and screen for both,
and a test fails on a difference that is not a named exception. It is a separate program from Xinu Host, sandboxed,
and may approve with Touch ID (R-095 to R-097).

**Why.** The approval key must live in the Secure Enclave behind a finger, which needs a signed native app. One state
on both devices is cheapest when both run the same sync and store code. A Mac deserves a sidebar, windows, menus and
the keyboard.

**Rejected.**
- **A web client served by the daemon.** No Secure Enclave key bound to a finger, no pinned daemon key, and a page
  origin that any browser extension can read. It would also add a web server to the daemon's attack surface.
- **Electron.** A second code base in another language, a bundled browser engine to patch, hundreds of megabytes of
  memory for a chat list, and the approval sheet inside a web view, which D23 forbids.
- **Tauri.** Smaller, but still a web view for the sheet and a third language. The protocol, store and card code
  would be written twice.
- **Catalyst.** One target, but an iPad app in a Mac window: weaker menus, windows, menu-bar item and global
  shortcut, and UIKit idioms where AppKit ones are wanted.
- **The iPhone app run on a Mac.** No Mac interface at all, no Developer ID distribution, no menu-bar item, and the
  same touch layout the owner asked not to have.

## D39. Short sessions with a digest, not one long cached context

**Decision.** The owner's next message in a thread that has been quiet for more than 30 minutes starts a new session. It
carries the prefix, a digest of at most 1,500 tokens and the last two exchanges word for word; the rest is reached by
search. Inside a session, compaction starts at 40,000 tokens between turns and at 90,000 within a run (R-117).

**Why.** A provider keeps a cached context for minutes. When it has expired, the whole history is paid for again at the
price of new input, once for every message that follows a pause. An owner writes in short bursts all day, so that case
is the normal one. The scripted normal day of `06-verification.md`, section 4.13, holds the result to 3.25 dollars.

**Rejected.**
- **Compact only near the model's limit.** The best recall within a thread and the simplest code, but each return to a
  long thread costs as much as many short turns.
- **Pay for a longer cache life.** It costs more to write, not every provider offers it, and it still ends before the
  next morning.
- **Always talk with the strongest model.** It makes a day cost about three quarters more. The middle model talks, the
  strongest writes what other people read, and the owner can switch one thread or one bot to the stronger one.
- **Always talk with the cheapest model.** The owner judges the assistant by its answers.

**Cost accepted.** A detail that is in neither the digest nor the last two exchanges takes one search. The thread on the
screen is unbroken either way.

**Revisit when.** The memory suite shows misses that come from the change of session, or cache lives grow to hours.

## D40. No model that reviews actions

**Decision.** Step 8 of the policy engine is empty, and there is no `auto_review` mode. It is "later", in no phase
(R-126).

**Why.** Such a model could only have made an answer stricter. It would add a call, a delay of seconds and a failure
mode to each external effect, and it can be talked round by the same text it is meant to judge. Rules in code, grants
with a narrow subject and the floor give the owner the same control and can be tested.

**Rejected.** A bounded call without tools whose answers are cached. It was designed and then cut: no owner journey
needed it.

**Revisit when.** The usage screen shows many prompts that the owner always answers in the same way and that no grant
can express.

## D41. What was signed is what goes out

**Decision.** The message is built and frozen before the owner signs, with its attachments, recipients and headers, and
that object is submitted (R-105). The approval also names the binding of the account and, for Slack, the audience of the
conversation. For a desktop action it covers every readable field of the window, read again before the click.

**Why.** Anything that can change between the signature and the send makes the signature worthless. A draft kept at the
provider can be edited there by the owner's other programs, or by the provider.

**Rejected.**
- **Send a draft kept at the provider.** Convenient, because the owner sees it in their mail program, but its content is
  outside our control once it exists.
- **Read the provider's draft again just before sending.** Smaller risk, but still a gap, and a provider may rewrite
  headers so that an honest draft fails the comparison.

**Consequence.** A bot's draft shows in the owner's own mail program only if the owner copies it there. Spike E5 proves
direct submission for each provider.

## D42. A wiki the bots keep, beside facts and messages

**Decision.** Each space gets a small wiki: pages about people, companies, projects and trips that a model writes from
the mail of that space and code checks (R-145, lane L38). It follows the "LLM wiki" note by Andrej Karpathy
(`gist.github.com/karpathy/442a6bf555914893e9891c11519de94f`), which the owner named: sources that never change, pages
the model maintains, a file of conventions, an index, and the steps ingest and query.

**Why.** Stored messages and dated facts answer "what did they say" and "what is their title". They do not answer
"where do we stand with them", which today would be worked out anew from many messages at each question. A page is
worked out once, at night on the cheap model, and then read.

**What is different here.** The note is written for one person who reads along. This system reads mail from strangers
and acts, so these things differ:

- Every line names its sources and code checks it. Facts stay in the ledger and are drawn into the page when it is read.
- Pages are rows in the database, shown as Markdown and exported as Markdown on request. They are not files in `home/`.
  A page is derived text, and a row can be deleted for good; a file in git would have to be cut out of every earlier
  version, in words that no search can find.
- A page is read on request and brings the labels of its mail. No line enters automatic recall.
- A purge goes by source and empties every page the source was worked into, the owner's corrections on it too, which
  the purge card lists first; the page is then written again from the other sources. This is blunt and it is provable.
  A forget hides in place and its undo returns everything.
- The tool only reads, and the owner switches the wiki on for each space.

**Rejected.**
- **Let the pages replace the fact ledger.** A model would then be able to rewrite what the owner said.
- **Show the wiki's index in every prompt.** It would change often, break the cache and carry other people's words.
- **Build it in Phase 2 with memory.** Its sources are mail, which is fully there in Phase 3.
- **Pages as Markdown files in `home/`, with history and undo.** The first brief did this. Its audit showed that purge,
  restore, an owner edit and a crash each needed machinery of their own in L11 and L12.
- **Lines that rest on nothing `untrusted` in automatic recall.** All mail is `untrusted`, so only what the owner said
  in a thread would qualify, and L12 recalls that already. Which lines are clean would rest on what a model cites.
- **Let a bot add a file or an address, or file an answer as a page.** Each is a write that SEC-027 does not list, and
  the second lets a model write a page that no source ties down. The owner adds sources; a model never does.

**The owner's part** is the second slice, L38b: files and web pages the owner adds by hand, what the owner says in
chats of the space, and a line the owner corrects. Without it this would be a digest of mail and not the note's wiki,
which its owner feeds and corrects.

**Left for later**, each by a change request once the lane is used: what a bot wrote, calendar and trackers as sources;
PDF and office files; pages on topics; undo; a weekly check by a model; mail older than 30 days; a correction that
outlives a purge of its page, since code cannot tell which correction rests on the purged source; and an export of the
pages as files, which would be a copy that forget and purge cannot reach.

**Revisit when.** The lane's own comparison shows no gain over plain recall. Then it is not merged.

## D80. One owner for each installation; a second person gets an installation, never a place in a daemon

**Decision.** The owner may host a bot for another person. That person gets a whole installation of their own on the
host: account, helper, daemon, store, keys, browser, backups, model accounts, budget, bots and audit log (R-240). The
plan stays a plan for one owner; it is now one owner for each installation. The person who administers the machine is
the operator (R-241).

**Why.** Every safety property of this plan rests on there being one owner: one key that approves, one policy, one
ledger, one purge, one backup. A second person inside the daemon would put a person's name into every one of those,
and one missed check would mix two lives. A second installation needs no change to any of them, and the operating
system, not our code, keeps the two apart.

**Rejected.**
- **A user column.** Every table, index, cache, log, backup and model request would need it, and every lane would need
  to be right about it for ever.
- **A space for each person.** A space separates one owner's work from their private life. It shares the owner's
  keys, voices, primary bot and backup, which is exactly what two people must not share.
- **One daemon with two databases.** The process, its memory, its proxy, its browser and its keys would still be one.

**Revisit when.** Never for people who are not one household. A shared bot for two people who want to share is another
product and would need its own design.

## D81. The boundary of a hosted installation is the account and volume of D90, with a size limit

**Decision.** On a shared host each installation runs in a standard macOS account of its own, with nothing else in
it, a home folder of 0700 and an encrypted data volume with a size limit (R-243, R-246). This is the same boundary the
owner's own installation has under D90 and R-260, so a hosted one is not a special case. The owner decided that the
first hosted person runs on the host that exists. On a Mac of their own the person would be the only one who could
look in; that sentence is in the notice (R-247) and is not the path of this plan.

**The comparison.** "Reaches" means: what could be read or changed of the other person's data.

| | macOS account for each person | Virtual Mac for each person | Linux virtual machine for each person | A small Mac of their own, run by the operator | A rented server |
|---|---|---|---|---|---|
| A fault in our daemon reaches | Nothing in the other account's files, keys or screen. It can try listeners on loopback and anything a host leaves open to every account, and can list processes | Nothing on the host, once the guest's network path is filtered | The same | Nothing: the other data is not on that machine | Nothing |
| A hostile page in the hosted bot reaches | The same, after it has broken our sandbox and proxy | The same, after it has also broken out of the guest | The same | Nothing | Nothing |
| The hosted person reaches | Their own port. They have no login | The same | The same | The same | The same |
| The hosted bot with full access reaches | No more than the row above: full access widens what a bot may do with its owner's things, not the rights of its account | Its whole guest | Its whole guest | Its whole machine | Its whole server |
| The owner's bot, or a page in it, reaches of the hosted person | Nothing, by the same means in the other direction | Nothing | Nothing | Nothing | Nothing |
| The operator reaches of the hosted person | Everything (D84) | Everything: disk image, memory, screen | Everything | Everything | The operator and the hosting company |
| After a restart | The account is signed in once by the operator; then helper, Keychain and browser work behind the lock. The Keychain we use exists only in a user's session, so no start before sign-in | The guest signs itself in; the account that runs it is signed in once | No helper, Keychain, texts or Mac screen at all | As the owner's own | As a guest or as a Mac |
| Apple's limits | No limit on accounts that we know of. What the licence says about sharing a desktop and about use as a service is not judged here; no desktop is shared | The licence describes two further copies for named purposes, and the system is reported to enforce a limit for Mac guests. Whether a guest that another person steers is covered is not settled, so guests stay off for a hosted installation. No container machine inside a macOS guest | No fixed limit for Linux guests | None | The provider's terms |
| Memory, disk and load on the sizing profile | 1.7 GB at rest and 3.5 GB with every part at its limit, 30 GB of disk, by the measurement of the first host | 8 GB and 4 cores at all times, 60 to 80 GB of disk | 2 to 4 GB, 20 GB | None on the host; a machine to buy once | A fee each month |
| What must be built | The registry, one command and a small root service (L70) | That, and the image tools of the bot's own computer | A second platform: secrets, signature checks, browser | Nothing | A second platform, or nothing |

**Why the account.** It is enforced by the system, it is light enough for a host that shares its memory with heavy
builds, it has no limit of two, and it needs no new platform. The shared-host security review reached the same
boundary for the owner's own installation, so both follow one rule. A virtual Mac is the right home for a bot's
*desktop* (the design of the bot's own computer), which runs only while a task needs it; as the home of a whole
installation it would hold 8 GB at all times.

**What the account does not give.** Loopback, the list of processes and the load are shared by every account of a
machine (R-243, accepted risks 12 and 30). A flaw in macOS that gives administrator rights ends all separation. The
operator reads everything (D84).

**How many fit.** Two installations on the first host, the operator's own and one hosted, and no third (R-251). The
host was measured: a reserve of 8 GB holds both at their limits and one heavy job, under three conditions that are
now rules of R-246. The browser is small for everybody: pictures at scale 1, three tabs, one open Chrome for each
installation, closed after two minutes. One heavy job runs on the host at a time. Neither installation runs a
virtual machine out of the reserve. An account reserves no memory, and a figure written in a file sets none aside,
so the hosted installation is still admitted only on a measurement, and it is the one that gives way when the host
is short (D89). One figure is an estimate until spike E13 measures it: what a second signed-in session costs.

**Sources, read 2026-12-23.** Apple's technical note on Mac keychains (the data-protection keychain exists only in a
user's login session); the Apple developer forum thread on the macOS 27 licence and the limit of two guests, with an
Apple engineer's answer that the framework enforces it for Mac guests and has no fixed limit for Linux guests.

**Revisit when.** E13 or E14 says no (R-256). Then nobody is hosted on this host until the cause is removed.

## D82. A hosted person reaches one port of one shared machine, from a private network of their own

**Decision.** The hosted person makes a private network of their own, which is free for personal use. The operator
shares the host with them as one machine, and a rule in the operator's network lets that person's devices reach their
installation's published port there and nothing else (R-244). The port is a plain forward to the daemon, which ends TLS
itself (D86).

**Why.** The person's devices never become members of the operator's network: they see one machine and no other. The
rule is the operator's and is enforced by the operator's network, not by anything the hosted installation runs. The
client and its published ports already exist on the host.

**Rejected.**
- **Add the person to the operator's network as a user.** Their devices would be inside it, and every rule there
  would have to be right about them.
- **A private-network client of its own for each installation, in the person's network.** A client that runs without
  system rights hands each incoming connection to the same port on loopback, by the vendor's own description. On a
  shared host that opens every loopback listener of the machine to the person's network. It is the right answer for an
  installation on a machine of its own.
- **A public address or tunnel.** SEC-013 forbids it for every installation.
- **A relay of ours.** The design has no server anywhere, and a relay would be the first thing two installations
  share.

**What it costs.** The person learns the host's name on the private network. The operator may see the person's
sign-in address there and when their devices connect. A person accepts a share only as an owner or administrator of a
network, which is why they make their own. An invitation can be accepted with another account than the one it was
sent to, both networks' rules apply, and the vendor's group for shared machines holds every person a machine was
shared with. So the rule names the one person, the command checks the forward before an invitation exists, and the
person's own app tries every port of the host at joining (R-244): what is open is found by trying, not by reading a
rule.

**Sources, read 2026-12-23.** The vendor's pages on sharing a machine (a shared machine is seen by its recipient
alone, cannot start connections to them, and obeys the sharer's access rules; the rule that names invited users and
limits their ports), on its free personal plan, on forwarding plain TCP from a port of the network to a local port
(any port may be used, and the configuration can be read as JSON), and its answer on the client without system
rights.

**Revisit when.** The vendor changes sharing or its free plan. Then E13's reach test is run again before anyone is
added.

## D83. One app for everybody, paired to one bot; each installation sends its own pushes

**Decision.** There is one build of each app with nothing of any owner in it. Pairing binds an app installation to one
installation's address and key, and to no second one while it is paired (R-245). A hosted person gets the iPhone app
as an external tester of a real beta, by e-mail. Each installation sends its own pushes under the same developer team
and topic, each with a key of its own that stays on the host. A hosted installation sends none until a device address
is tied to one pairing and its key has been checked.

**Why.** The app already takes its address and the daemon's key from the QR code and holds no default. One store, one
set of keys and one push key in the app mean that two bots cannot mix on a phone, because there is never a second.
Sending pushes from each installation keeps the plan's rule that there is no server of ours, and keeps device
addresses inside the installation they belong to. A device address names an app on a device and not a pairing, and
one topic serves every user of the app. So separate keys are no boundary between two people: the boundary is that a
body is sealed for one pairing, that a registration ends with its pairing, and that an app shows nothing it cannot
open. The client itself keeps the pairing single: its stores belong to one pinned key, and it moves to a new key only
when the new daemon proves it holds the pairing's secret (R-245).

**Rejected.**
- **A build for each person.** A second bundle id needs its own review, its own push topic and its own updates.
- **Several bots in one app.** Wanted later by an operator who helps a friend. It needs a store, keys and a push key
  for each pairing and a switch nobody can misread. Until that is designed, a second code is refused.
- **One push sender for the whole host.** It would be a service that every installation talks to, and it would see
  every device address.
- **The same push key in every installation.** A fault in a hosted installation could then cost the operator's own
  pushes when the key has to be replaced.
- **Internal testers.** They are members of the developer's team with access to its builds.
- **A public test link.** Anyone who has the link could install the app.

**What Apple asks, read 2026-12-23.** External testers are invited by e-mail or by a public link, up to 10,000 for an
app. The first build for a group of external testers is reviewed against the App Review Guidelines, with test
information that names a contact; later builds of the same version usually are not. A build stops working for testers
after 90 days. A team may have two team-wide push keys for each environment and up to 200 keys limited to named
topics. What the push service and the developer account see is the device address, the topic, the time and sealed
bytes (SEC-118).

**What it means for the hosted person.** Their app carries the operator's developer team, which sees their tester
e-mail address, their sessions and the crash reports they share. A build stops opening 90 days after its upload. The
app warns 14 days before; the bot goes on working on the host; with the next build the app opens again and nothing is
lost. Uploading by day 60 is this project's own target and renews no installed copy, so time for review and for the
person to install is inside the 30 days left. A test programme is meant for testing: the person is a tester of a
beta, the review build carries an invented demo, and what comes after the beta is the owner's open decision
(`01-product.md`, question 32). A friend's phone is not one of the owner's registered devices, so the build of R-090
is not their route. The Mac app does not expire.

**Revisit when.** The app goes to the App Store, or the operator wants two bots in one app.

## D84. The operator can read a hosted installation, and the person is told so first

**Decision.** The plan promises a hosted person three things and no more: the operator's command prints no content and
has no act that reads any; an act through it is written to the person's audit log where the installation still runs,
and to a receipt where it does not; and the person reads before pairing, and signs before the first word, what an
administrator could do (R-247). "No content" limits what the command prints. It limits no administrator.

**Why.** It is true. An administrator can read the files of a running installation, its memory and its unlocked
keys, and can replace its programs. A promise that code cannot keep would be worse than none.

**What encryption changes.** It keeps other accounts, a stolen disk and a copied backup out. A backup set is sealed
for a recovery key, so a copy of the set alone tells nothing. It changes nothing against the administrator of the
running machine, because the bot holds its keys in order to work at night: the running host can open its own backup
sets, and the notice says so.

**In the other direction.** The hosted person is no administrator, has no login, does not unlock the disk and reaches
one port. Their bot runs in an account with no rights over the owner's. What they can learn is that the owner's
installation exists and when it is busy (accepted risk 30).

**Rejected.**
- **End-to-end encryption with the key on the person's phone.** The bot could not read mail or run a job while the
  phone is away.
- **A guest with a disk password only the person knows.** The person would have to be present at every restart, and
  the administrator still reads the memory.
- **Saying nothing.** The person would find out later.

**Revisit when.** Macs offer a guest whose memory the host cannot read and whose state the person can check from their
phone.

## D85. Every sign-in is in the person's own name; who pays is a separate choice

**Decision.** Inside a hosted installation every model key, plan and connection is signed in as its owner (R-248).
The operator may pay: for a plan or seat in the hosted person's name, or for an API key in a workspace or project of
its own with a ceiling at the provider. The hosted person gets the same vendor runtime as the operator, installed once
more inside their own installation. "Paid by the person who runs this computer" is an ordinary choice in "Set up".

**Why.** The owner pays for the first hosted person. Paying and signing in are two things. The providers' consumer
terms forbid sharing an account or making it available to anyone else, and one provider's policy names routing other
people's requests through a consumer plan. So the operator's own login is never the hosted person's: a block for
breaking those terms would stop both bots, and both people's text would lie in one account that one of them reads.
A registration that belongs to the operator would let the operator end the person's access and see how much they use
it.

**What a registration of the operator would mean, had we used one.**

| Service | Who can register | What the registrant sees and can do | Limits without verification |
|---|---|---|---|
| Google | Anyone with an account, in the developer console | Counts of calls and errors, the list of test users; can end access for all. Not the mail | In testing: listed test users only, and a sign-in lasts seven days. In production without verification: a warning screen and at most 100 users for the life of the project |
| Microsoft 365 | Anyone with a directory | The same kind of counts; can end access | Users of work accounts usually cannot consent to an unverified publisher's app without their administrator |
| Slack | A member of the workspace, for an app inside it | The app's settings and tokens | An app passed to other workspaces outside the marketplace reads history at about one call a minute; an app made inside its own workspace keeps the normal rate |
| Telegram | Each person makes their own bot | Nothing is shared | None |

So each hosted person follows the same "set up once" guide as every owner, and the question does not arise.

**What paying means.** The payer sees amounts, models and times in the provider's console; where the provider keeps
requests for the account holder, the text too. The notice says which. A ceiling at a provider depends on the kind of
workspace or project, can act late and can be passed, so the plan promises no cut-off: the installation's own spending
limits are the nearer brake, and the payer ends a key by revoking it. The set-up shows the account that the service
reports, where it reports one, and the person confirms it before first use and after each new sign-in. A guide cannot
prove whose key was pasted; the confirmation is a person's act.

**Sources, read 2026-12-23.** The consumer terms of Anthropic and OpenAI on sharing an account; Anthropic's usage
policy and its page on plan credentials in other products; Anthropic's pages on workspaces and their spend limits;
Google's pages on app audience, unverified apps and the user cap; Microsoft's page on publisher verification; Slack's
notice on rate limits for apps outside its marketplace.

**Revisit when.** A provider offers a plan that may be shared, or the operator's registration is verified.

## D86. On a shared host each daemon ends TLS itself under a key its apps pinned

**Decision.** On a host that carries a hosted installation, the private network forwards plain TCP from each
installation's published port to its loopback port, and the daemon ends TLS with a key of its own. An app pins that
key at pairing and accepts no other in the handshake of any connection (R-244). This replaces D91 on such a host; an
installation alone on its host may keep D91.

**Why.** The audit's case: an app greets the right daemon, the forward is changed or a port is given to another
installation, and a later request on a new connection carries its body to the wrong daemon. A signed greeting and a
refused signature do not stop bytes that were already sent. A check in the handshake of every connection does: the
wrong daemon cannot finish it, so nothing is sent. Both installations use it, since the case runs in both directions.

**Rejected.**
- **A sealed channel above HTTP:** a session key from a signed greeting, every body, stream frame and upload sealed
  under it. It holds through reconnects as well, at the price of a protocol of our own in two languages, with its
  own replay and nonce rules, in every path that carries a body. It is the fallback if E13 shows that the apps cannot
  pin on real devices; then nobody is hosted until it is designed.
- **A greeting before each request.** A connection pool opens a new connection whenever it likes, so the greeting
  and the body need not share one.
- **A private-network client for each installation.** D82.
- **Keep the shared name and trust the forward.** The forward is the operator's to change, by hand.

**What it costs.** D91 named it: a certificate path in both apps, in streaming and in pairing, proven on real
devices. The operator's own apps move over without a new pairing: the daemon they already pinned gives them the hash
in a signed answer. The name of the host no longer needs a public certificate. **Revisit** never while a host is
shared.

## D87. A hosted person's recovery key is made on their phone, and their own device carries the copy off the host

**Decision.** In a hosted installation the recovery key is made and shown in the person's app. The nightly set goes
to a relay folder on the installation's own volume; a paired device of the person fetches the sealed files, saves them
in a place the person picked on that device and checks them (R-252). A public tool in the Mac release opens such a copy
with the key and nothing else.

**Why.** The first design showed the key at the host's window, where only the operator sits, and kept the only copy
on a disk the person cannot reach. Then a person could not leave, or recover, without the operator. With the key on
their phone and the copy in a place of their own, they need nobody: not the operator, not the developer team, not the
network and not a running bot.

**Rejected.**
- **A client for remote storage** in the daemon, with the person's storage credentials on the host. A second network
  path and one more secret on a machine they do not run. It may come later for large stores.
- **The person's cloud drive through their connected account.** The first real account waits for the backup, so the
  backup cannot wait for an account.
- **A copy the operator keeps for them.** That is the state the audit found.
- **Keeping the key on the phone.** A key beside the copy opens it for whoever takes the phone.

**What it costs.** A copy leaves the host only when a device of the person is in use, so Health shows its age and
warns after three days. A large store takes time over a phone. The running host can still open its own sets.
**Revisit** when a store no longer fits a phone.

## D88. Each installation has its own copy of the app and its own release

**Decision.** Each installation runs its own copy of the app from a release folder of its own that root owns, and
moves to a new build by itself: its owner's signature, its own backup and snapshot, its own way back (R-254). There is
no joint switch.

**Why.** The first design replaced one shared copy while every installation was stopped. It had no safe point: the
helper that must take the snapshot was already stopped, a migrated store could not go back with the old program
alone, and one copy cannot run an older build for one installation. With a copy each, an update is the single-owner
update of the release lane, done once for each installation, and a failure stays where it happened.

**Rejected.**
- **One shared copy, updated in order.** As above.
- **A copy that the installation's own account can write.** A fault in that account could put an older genuine build
  in its place. Root keeps the folder, so placing a build needs an administrator: the operator, as D90 already keeps
  it for the owner's own.
- **A daemon released apart from the app.** The helper starts only the daemon whose digest is sealed in its own
  bundle (SEC-144), which is worth more than this.

**What stays shared, exactly.** The app's identity, and with it the permissions macOS gives an app for the whole
machine; macOS; Chrome's program files; the private-network client. The phone app is one build for every tester, so a
daemon serves the build before as well. **Revisit when** E13 finds that two copies cannot start side by side, each in
its own account: then nobody is hosted until that is solved.

## D89. Only hosted installations are registered; a root service keeps the host's limits

**Decision.** The registry holds hosted installations only. The operator's own installation is never adopted into it,
never reads it, and cannot be named by the operator's command (R-242). A small root service, `xinu-warden`, measures
each hosted account and the host, publishes a level, and stops a hosted account that stays over its budget (R-246).

**Why.** The audit asked that the existing installation be adopted under a lock, so that adding a record could not
strand it and losing all records could not bring defaults back. Not registering it at all is smaller and covers the
same cases: nothing the command writes or loses can move an installation that reads none of it, and a hosted one
remembers in its own Keychain that it is hosted. For limits, macOS offers no memory limit for an account, and an
installation that polices itself fails exactly when it is the fault. A watcher outside it, with no network and no
input from any installation, is the least that can stop a whole account.

**Rejected.**
- **A registry for all, with adoption.** More states, and each one a way to touch the owner's own bot.
- **Limits kept by the hosted daemon and helper alone.** The audit's case: a looping child, a restart storm.
- **A hard limit by the system.** None exists for an account.
- **Reserving memory by a figure in a file.** It sets nothing aside.

**What it costs.** One more program that runs as root, kept small on purpose: it reads the process table and writes
three files. **Revisit when** a second hosted person is wanted: admission then counts both peaks.

## D90. An account and an encrypted volume of its own for each installation

**Decision.** An installation runs under a standard macOS account that runs nothing else, and keeps everything it writes
on one separate encrypted APFS volume which its signed helper unlocks after that account's sign-in (R-260, SEC-290).
Spike E14 proves the unlock path first. If it fails, the account stays and the data lies in its home under FileVault.

**Why.** The design protected secrets, by the Keychain group, and the helper's channel, by a socket pair without a name.
It did not protect the data at rest from another program of the same user, and file modes cannot. On a host that is
shared with other work this is the ordinary state, not an attack. A separate account is enforced by the system, costs no
daily question, and keeps other work out of the files, the keys and the browser. The volume adds what the account
cannot: a file copied from a running host's start disk is plain, while the volume is closed whenever the account is
signed out, and it gives one place to keep out of indexing, system backups and sync.

**Rejected.**

- **Stay in a shared account and encrypt the store.** The key must be in reach of a process that other programs of the
  same user can drive, start or replace.
- **An encrypted database library.** It needs another native integration, packaging, signing, migration and backup
  tests, and leaves blobs, the git history, profiles and guest images outside.
- **Encrypting single fields.** It breaks full-text search and needs its own answer for every derived text.
- **The whole assistant in a virtual Mac.** Memory on a shared host is short, the number of guests is limited, and
  Messages and the Secure Enclave become harder. It remains right for the bot's own desktop.
- **A machine of its own.** The only answer against an administrator of the host. Not needed for the profile of this
  plan; it is what accepted risk 1 points to.

**What it costs.** Two sign-ins after a restart. An administrator's password for each update, which is kept on purpose.
Apple-only data and texts are not in that account: Messages may be signed in there alone, and until spikes E3 and E6
show that capture, a visible Chrome, the Keychain and Messages work behind another account's screen, a text opens on the
phone. **Revisit** when E14, E3 or E6 gives a no.

## D91. No second TLS up to the daemon, for now

**Decision.** The private network's client ends HTTPS on the host and hands requests to the daemon on loopback in clear.
This stays. Every request, reply and stream is signed and bound to a fresh challenge, so the last hop cannot be forged
or changed, and reading it takes an administrator of the host, against whom no control in this plan helps. It is
accepted risk 40.

**Rejected for now.** Forwarding raw TCP to a TLS endpoint that Xinu Host owns and the clients pin. It would hide the
content of that hop from other administrators' tools, at the price of a second certificate path in both apps, in
streaming and in pairing, each to be proven on real devices. **Revisit** when a host is shared with an administrator the
owner does not trust, which is the case that needs a machine of its own anyway.

## D92. The owner signs each release with the approval key

**Decision.** An update is installed only when it carries an `OwnerBody` of kind `release`, signed with an enrolled
approval key and checked by the helper itself (R-263). **Why.** Signing, notarisation, digest and provenance are all
true for a build that somebody with access to the repository and its release workflow ordered. The approval key lives in
the phone's secure hardware and needs a finger, so it is the one thing such access does not give. **Rejected:** a second
reviewer at the code host, since a single owner has none; trusting the owner's click at the Mac, since every check
behind it would be true. It costs one Face ID for each release.

## D93. Limits in code where a question could not be judged

**Decision.** Four questions to the owner are removed and replaced by rules in code (R-261, R-268, R-260). A composed
address no longer asks: it runs inside a length limit or is refused with `use_search`. A search that holds a number no
longer asks: the number is removed. Another administrator on the host is no longer a standing critical fault: the owner
confirms the list once and only a change alarms. Typed text beyond the limit asks one thing the owner can answer,
whether this site is meant for this task.

**Why.** The owner cannot tell from a card whether a long address is harmless, and the old limit counted only the query
while the path was free. A fault that is always on gets switched off. A rule earns its place when it protects something
named and adds no question; a question earns its place when the owner knows the answer.
