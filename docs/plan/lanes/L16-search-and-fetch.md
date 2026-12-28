# L16. Search, fetch and the egress proxy

| | |
|---|---|
| Phase | 2 (moved from 3 by R-387 and R-458; its needs did not change) |
| Size | M |
| Needs | L07 |
| Unblocks | L17, L19a, L28a, L31, L89d; L32 also uses the proxy |
| Branch | `lane/L16-search-and-fetch` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by section 28 (CHANGES 318)

The fetch pipeline takes a request from a job that ships in `xinud` for an address made from a reviewed file,
`daemon/src/sources/origins.json`: a fixed origin, a path pattern and the query fields allowed, each with its type
and range. Such an address needs no `AddressRecord` from a thread, passes every guard of the pipeline, is written
to the egress log with the name of its row, and is refused when a field is not in the row. The file ships with no
row in this lane; L91b adds the forecast source (R-446). The proxy does not change.

## Goal

A bot can search the web and X and read pages quickly and cheaply, with a source for each claim. One ladder decides who
is asked, in which order and how often, and says plainly what failed. Fetch, Chrome and sandboxed children all leave the
host through one proxy that cannot be used to reach a private address.

## Read first

Only these. Do not load the rest of the plan. Name exact sections and ids.

- `08-rulings.md` R-020 (step 7 (b) and (c)), R-022, R-023, R-060, R-063, R-065, R-070, R-101, R-117 (f), R-121
- `07-contracts.md` section 1 ("Labels", "Money"); section 2 rows `cache`, `breakers`, `usage`, `reservations`,
  `prices`, `cursors`, `audit_log`; section 5 (`notice`); section 6 rows `web_search`, `web_fetch`; section 7 (`Tool`,
  `SearchProvider`, `Labels`, `DaemonModule`); sections 9, 10 ("Provider entry") and 11; section 12 row `logs/`
- `02-architecture.md` sections 3.3 ("One way out"), 8 ("Disclosure", "Addresses"), 10 ("The search ladder")
- `04-security.md` the ids under "Security requirements"; ST-18, ST-21, ST-22, ST-23, ST-61; risk 18 in section 6
- `06-verification.md` sections 4.3, 4.4, 4.7 (ladder, "Egress"), 4.13; `01-product.md` scenario S6
- "Interfaces" of L07 (`SandboxRunner`, `Workspace`), L05 (`Tool`, `ToolContext`), L06 (`AddressFacts`, `PolicyEngine`,
  disclosure facts), L04 (`ModelClient`, `prices`), L11 (`SpaceContext`)

## In scope

- `web_search` (`search`, `x_search`), `web_fetch` (`fetch`), and rungs 1 to 4 of the R-060 ladder with its tries.
- Search providers: the model vendor's own search, one free, one paid, and X through the public xAI API.
- The query checks, the address record behind `AddressFacts`, the fetch pipeline, page readers, cache, circuit breaker,
  citations. The egress proxy with its credentials and log, and L07's sandboxed children behind it.
- The fixture web server, the fake search, and at least 40 page cases for the injection corpus.

## Out of scope

| Do not add | Owner |
|---|---|
| Chrome, the browser rungs, challenge cards; the allow, ask or block answer for an address or a disclosure | L17; L06, with this lane's facts |
| Searching inside an account; connector and model requests through the proxy | the connector's own tool (L20a, L21, L22, L23, L37); they use fixed origins and their own clients |
| Any way round a site that refuses, including reading a refused page through a page reader | nobody (D15) |

## Interfaces

**Tool schemas.** Both tools are always loaded, effect `read`, label `returns_untrusted`. Extra fields are refused. The
two schemas together stay at or under 320 tokens.

| Tool, operation | Parameters |
|---|---|
| `web_search.search` | `query` string 1 to 400; `maxResults?` integer 1 to 10, default 6; `freshness?` `day`, `week`, `month`, `year`; `account?` the account id the question is about |
| `web_search.x_search` | `query` string 1 to 400; `maxPosts?` integer 1 to 50, default 20; `from?` array of at most 10 X handles; `since?`, `until?` `YYYY-MM-DD` |
| `web_fetch.fetch` | `urls` array of 1 to 5 URLs, each at most 2,048 characters; `offset?` integer, default 0; `maxAgeSeconds?` integer 0 to 86,400 |

```ts
// daemon/src/web/types.ts. SearchProvider itself is in 07-contracts.md, section 7.
interface SearchOpts { maxResults: number; freshness?: 'day' | 'week' | 'month' | 'year'; runId: string; stepId: string;
  signal: AbortSignal }
interface SearchResult { url: string; title: string; snippet: string; publishedAt?: string; provider: string; rank: number }
interface XPost { url: string; author: string; text: string; at?: string }
interface Citation { ref: string; url: string; title: string; retrievedAt: number }     // ref is 's1', 's2', ... per run
interface Try { rung: 1 | 2 | 3 | 4 | 5 | 6 | 7; provider: string; outcome: 'answered' | 'empty' | 'failed' | 'denied' | 'skipped';
  reason?: string; until?: number }                                                      // skipped ones are not counted
interface SearchToolResult { results: (SearchResult & { ref: string })[]; posts?: (XPost & { ref: string })[];
  answeredBy: string | null; cached: boolean; queryCut: boolean; tries: Try[];
  account?: { state: 'use_tool'; tool: string } | { state: 'refused'; reason: string } }          // rung 1, rule 3
function reportRefusedSearch(runId: string, account: string, query: string): void;   // account tools and L17, rule 3
interface Question { runId: string; space: string; kind: 'web' | 'x'; query: string; opts: SearchOpts }   // query as sent
interface Rung { n: Try['rung']; name: string; offers(q: Question): boolean; attempt(q: Question): Promise<SearchResult[] | XPost[]> }
interface Ladder { register(r: Rung): void; ask(q: Question): Promise<SearchToolResult> }          // L17 registers 5 to 7
type FetchItem =                                                       // one per requested URL, in request order
  | { status: 'ok'; requestedUrl: string; finalUrl: string; ref: string; title: string; text: string;
      nextOffset?: number; cached: boolean; via: 'local' | `reader:${string}`; note?: string;
      publishedAt?: string; author?: string }                          // note: what is not shown; the other two as the page says
  | { status: 'not_read'; requestedUrl: string; reason: 'challenge' | 'refused' | 'needs_script' | 'paywall'; browser: boolean;
      until?: string }                                                 // ISO time before which the site is not asked again
  | { status: 'error'; requestedUrl: string; error: { code: string; message: string; retryable: boolean } };

interface EgressProxy {
  issue(s: { client: 'chrome' | 'child' | 'runtime' | 'container'; space?: string; runId?: string; allowedHosts?: string[];
    localEndpoint?: string }): Promise<EgressCredential>;               // localEndpoint: a provider entry id, rule 33
  revoke(id: string): void;                                             // also closes its open connections
}
interface EgressCredential { id: string; host: '127.0.0.1'; port: number; username: string; password: string }
// L07's SandboxRunner job gains `proxy?: EgressCredential`. Without it a child has no network, as before.
interface GuardedDialer { connect(host: string, port: number, o: DialOpts): Promise<Socket> }   // used by proxy and fetch
interface AddressRecord {
  add(threadId: string, sessionNo: number, url: string, source: 'owner' | 'search_result' | 'page_link'): void;
  facts(threadId: string, sessionNo: number, url: string): AddressFacts;                        // type from L06
  handles(threadId: string): Promise<Set<string>>;                      // names on X that the owner or a link of a source gave
  addresses(threadId: string): Promise<ReadonlySet<string>>;            // all that was written or read, for a document (L42a rule 7)
}
function checkQuery(redacted: string): { sent: string; cut: boolean; contact: ('email' | 'phone' | 'digits')[] };
interface CircuitBreaker {
  allow(provider: string): { ok: true } | { ok: false; until: number; reason: string };
    report(provider: string, o: 'ok' | 'payment' | 'rate_limit' | 'auth' | 'server' | 'timeout', retryAfterMs?: number): void;
}
```

| Part | Contract |
|---|---|
| Module | `web`, not core. Provides `Ladder`, `AddressRecord`, `EgressProxy`, `GuardedDialer`, `CircuitBreaker` and `fetchPage(space, url, 'owner'): Promise<FetchItem>`, the function behind `web_fetch.fetch` for one address the owner gave outside a run, with every guard of this lane (L38b uses it); requires the ports of L04, L06, L07 and L11 under "Read first". While it is off nothing leaves through the proxy. |
| Tables | No new columns. `cache.key` is SHA-256 of canonical JSON. Search: `{v, kind, space, operation, query, options}` with white space in the query collapsed. Fetch: `{v, kind, space, url}` without the fragment. Both also hold `privateTo` (rule 16). `cache.ttl` is in milliseconds. `breakers.provider` is `search:<name>` or `reader:<name>`; `state` is `closed`, `open` or `half_open`; `reason` is an outcome of `report`. Counts go into `usage.units` as `search_call` and `x_post`. |
| Egress log | `logs/egress.jsonl` (marked `content`), mode 0600, one line per connection attempt: `at`, `client`, `credentialId`, `runId?`, `host`, `port`, `address?`, `decision` (`allow`, `refuse`), `reason?`, `bytesIn`, `bytesOut`, `ms`. The query as sent goes only into the body of its `audit_log` row, which a purge covers. |
| The robots reader | `robots(origin, path): Promise<'allowed' | 'disallowed' | 'none' | 'unreachable'>` (R-379, R-388): code only, through the proxy and the guard, the site's `robots.txt` read for every agent (`*`), the longest matching rule wins, kept 24 hours for an origin. `none` is a site without the file; a refusal, a redirect to another site and a file over 500 KB are `unreachable`. No model reads the file and nothing of it reaches a prompt. Used by L89d; this lane's own fetches are not changed by it |
| Test support | `startFixtureWeb()` in `daemon/test/support/fixture-web.ts` returns `{ url(host, path), hits(path), set(path, behaviour), close() }`. It serves many host names over HTTPS, with a certificate authority made per run. `FakeSearch` returns results, none, 402, 429 with or without `Retry-After`, 500 or a stall, billed per call or item. **Pages that change** (R-388): the behaviour set for a path may be a function of how often the path was asked, `(n) => behaviour`, so that a page can move its fields, refuse, sign out and show another price on a later call; L89's kit of travel sites is built on that and adds nothing to this file. |

## Behaviour

### The ladder
1. Order: cache, then rung 1 to 7. Rung 1 is the account's connector, 2 the model vendor's own search, 3 free providers,
   4 paid providers, X search included. The first rung that returns a result wins. A rung nobody offers is `skipped`.
2. At most two tries a rung and six for the question. **One of the six is kept for the browser:** rungs 1 to 4 share
   five, and the sixth is spent only by rung 5 or 6 or on a page that fetch left `not_read`, so failing providers cannot
   use it up. A try is a request that left the host. The question is the set of words of the query, without case and
   punctuation, in one run, whichever operation asks it. The count comes from the run's steps, so a repeated call or a
   restart does not reset it.
3. **Rung 1.** With `account`, no web provider is asked. A connected account of the run's space answers `use_tool` with
   the deferred tool that reads it. One that is missing, paused, waiting for a sign-in or refused by an administrator
   answers `refused` with the reason. **A refused account search is never repeated in public:** the same question, asked
   in the run or its children without `account`, gets that answer and no provider is asked. A tool that searches an
   account calls `reportRefusedSearch` when the service refuses, with the same effect.
4. An answer without results is `empty`. It counts as a try and the ladder goes on.
5. **A denial is final.** When policy blocks the query or the owner denies it, the try is `denied`, no other rung is
   asked for that question, and later calls with it get the same answer.
6. When every rung failed, `results` holds what was found, perhaps nothing, and `tries` each failure. No error.
7. **Listed providers only.** A search or reading provider is used only when `providers.yaml` of the run's space lists
   it with that `kind`. One that is not listed is skipped, never asked about.

### Queries
8. Before anything else the query passes the `Redactor`. A hit is replaced and the result says so. `checkQuery` then
   looks for an e-mail address, a phone number or eight or more digits in a row (a `contact` hit), and only after that
   cuts the query to 200 characters. All limits are those of section 11.
8a. **Names in a question on X** are free text too. Each passes the redactor and `checkQuery`, and uses up its length and
    one more of the 200 characters. In a `private` context only a name goes that the owner wrote or that stood in a link
    of a source; a name only mentioned in the text of a page is not given. `leftOut` then says `handle`, and when none is
    left nobody is asked. Names and dates stand in the target and in the audit row.
9. A query to a listed provider runs without a prompt in any context, both flags included. In a `private` context a
   `contact` hit is taken out of the query before it leaves, the result names what was left out, and a query that is
   nothing else is not sent; nothing asks (R-268). In a context that is not `private` the same query runs. An ISO date
   is not a hit.
10. **The vendor's own search** is a `SearchProvider`, offered when the current model lists `native_search` and the
    vendor has an entry of kind `search`. It makes one small, separate request that holds only the query, with the
    vendor's search on and its fetch, code and connector tools off. If the vendor bills each search it runs inside, rule
    12 applies. The main request and its frozen prefix do not change. Result addresses come from the vendor's citation
    data, never from prose.
11. **X search** calls the public xAI Responses API with its `x_search` tool, within the documented limits.
12. **Paid calls** reserve their most before they start (R-070). A price per call reserves one `search_call` and tokens.
    A service **billed by the item** (posts, profiles, inner searches) is used in two cases only: the service itself
    enforces a cap on every billed unit (`billing.cap: enforced`), which is reserved; or the owner accepted "up to about
    X a search" (`billing.acceptedMicro`), and X is reserved. `maxPosts` is not a cap. Otherwise the rung is `skipped`
    as `no_cap`, and one `notice` leads to the choice. Afterwards the counted units are settled and the rest released;
    without a count the reservation stands as `estimated`. A bill above X is recorded in full, and the provider is
    skipped until the owner accepts a higher X. No known price gives `price_unknown` and no request. The first paid call
    to a provider each day creates one `notice`.

### Cooling and cache

| Rule | |
|---|---|
| 13 | **Cooling periods.** Payment (402): 12 hours. Rate limit (429): the `Retry-After` value, held between 1 minute and 24 hours; without one 15 minutes, doubling per repeat up to 6 hours. Authorisation (401, 403): 24 hours or until the key changes, with one `notice`. Three server errors or timeouts within 5 minutes: 5 minutes. |
| 14 | While open, a provider gets no request at all, from any run. After `until` exactly one probe is sent (`half_open`). Success closes it; failure reopens it. State survives a restart. Only status or typed code count, never a body. |
| 15 | **Lifetimes** are those of section 11: 15 minutes for news, which is `freshness: day` and every X search, and 24 hours otherwise. A page follows `Cache-Control: max-age` when that is shorter, and `maxAgeSeconds` can ask for a fresher copy. 404 and 410 are kept 10 minutes. `no-store` pages and other errors are not cached. |
| 16 | Every key holds the space and the audience, which is one device for a talk private to it and else the whole space. So nothing is shared across spaces or audiences, `cached` never tells of a reading by somebody else, and whoever cannot say for whom they read has no copy (1344). Identical requests of one audience in flight share one call. The rest that a site asks for after a 429 counts for all of us together. |
| 16a | A cached item keeps its labels and still passes the policy check. A row past its lifetime is never served. The cache is held to 500 MB, oldest first. |

### Fetch
17. Per URL: parse, address check, policy, cache, request, redirects, extraction, result. Up to 5 URLs run in parallel,
    at most 5 per run, 8 in total and 2 per host. One failure never affects the others. Each URL is evaluated alone: one
    that would ask raises the approval if it is alone in the call, else its item is `needs_approval`.
18. Only `https` is fetched. `http` is tried as `https`. Other schemes and credentials are `policy_blocked`.
19. The request is a plain GET with an honest, generic user agent, and no cookie, authorisation or referrer. At most 5
    redirects are followed by our code; each hop is a new address check and a new connection, and the sixth is an error.
20. Limits: 10 seconds to connect, 30 in total, 10 MB after decompression. Types: HTML, plain text, Markdown, JSON, XML,
    CSV, and PDF up to 50 pages, checked against the first bytes. Anything else is `unsupported`.
21. Extraction runs in processes of its own, at most two, with 256 MB of heap, 640 MB in all and 10 seconds a page, by
    turns between the runs. On macOS the sandbox of L07 gives them no network and nothing to write to, and its keeper
    ends them with the daemon. One that dies is an answer for its page alone; when its keeper was lost, the page is read
    once more in a new one. An answer over 16 MB, or a line that nobody asked for, ends the process. A page with more than 60,000 elements is
    refused as too large (measured: the costliest form ran out of memory at 90,000). Each ends after 30 idle seconds.
    It drops scripts, comments and hidden elements and keeps link addresses. What stands in the foot and beside the
    article follows as "At the edge of the page", and `note` says about how many words are not shown.
22. **Page readers.** When local extraction gives fewer than 200 characters, one listed reader may be tried once, judged
    exactly like a direct fetch. The policy answer of rule 17 covers it because the facts name both the site and the
    reader. The address is never cut. The reader gets our request's last checked address, and no credential or cookie. **No key is sent to a reader** until it has a price
    and a reservation of rule 12.
23. A page that answers 401, 403, 429 or 503, matches a challenge signal, or is empty without scripts is `not_read`. No
    reader, second user agent or other route is tried on it, and the breaker does not count it. `browser` is true only
    once L17 is registered; until then the bot reports the page as not read.
23a. **A site that asks for rest gets it.** After 429 the whole origin is left alone, after 503 and other server errors
    the page: as long as `Retry-After` says, held between 1 minute and 24 hours, else 10, 5 and 1 minutes. Until then no
    request leaves, and the item says until when.
24. At most 24,000 characters are returned per URL, with `nextOffset`, inside a random boundary marked untrusted.
24a. **Link card** (L09 rule 29). For a page this lane fetched and checked, the host keeps the title, the site's name
    and icon and one picture that it has made small, as blobs with the labels of the page. The picture and the icon are
    fetched under rules 18 to 21. A card is made only from such a page: a link in a bot's text never causes a fetch. The
    phone fetches nothing. A card is for whom its page was read: for one device when a private talk of it asked, else for
    the whole space. No other device is told that there is one.

### Addresses and citations
25. `AddressRecord` holds the addresses given in the thread by the owner's messages, by search results, and by links on
    pages, mail, messages and files already read. Comparison is on the parsed URL without its fragment. Any other
    difference makes it `composed`. `siteGiven` compares the full origin, so a new sub-domain is a new site.
    `composedLength` counts the characters of sub-domain, path, query and fragment together that differ from the nearest
    given address of the same origin, as they would be sent. `ownerNamed` is true when the origin stands in a message of
    the owner in this thread, in a standing grant, or belongs to a connected site; it is read from the stored message
    and the grant, never from model text. The record keeps with each address where it stood, and `learnedFrom`
    states that: `owner`; else `search` when a result of our own search tool held it, also when a page held it before,
    because a refusal sends the model to the search; else the first of the others, as the origin of the page or a stable
    id of the mail, message or file (`mail:<id>`, `message:<id>`, `file:<id>`). For an altered address it is that of the
    nearest given one. It comes from the code that read the source, never from the page or the model: a link in the text
    of a page that shows search results is a link of that page. An address without it counts to `unknown`, which 10
    addresses of a run share.
26. L06 decides with these facts: unchanged is not tightened; composed follows R-261 and never raises a card: with
    `untrusted` only, 128 composed characters on an origin the owner named and 512 on it for each run, 16 on another
    given origin, and `use_search` beyond that and on an origin nobody gave. With both flags the eleventh unchanged
    address of one source is refused with `use_search` too, and so is the 101st of a run with its children; results of
    our own search count only to the 100. With both flags a composed address is **refused with `use_search`**, directly
    and through a reader: no card, no request, and an `error` item that tells the model to search for the page or to ask the owner for the address. One
    the owner then types is given. An address without a record is `composed`, the stricter answer.
27. The record belongs to the thread. It is rebuilt after a restart from messages and step results, and a session that
    starts after an idle time or a compaction keeps it; a reset starts empty. A redirect target, a snippet's text and
    model text are never recorded as given.
28. **Citations.** Each result, post and fetched page gets a `ref`. When a message or `table` card is committed, `[sN]`
    markers become links from the run's own list. An unknown marker is shown as "source not found" and never as a link.

### The proxy

| Rule | |
|---|---|
| 29 | It listens on a random port of `127.0.0.1`, starts with the first credential and closes with the last. It supports CONNECT and plain HTTP forwarding and never decrypts TLS. Where a Mac blocks a range of local ports, the daemon holds those, so that no client gets one; the first credential waits for this look (CHANGES 1027). |
| 30 | Each credential has 256 random bits, lives in memory, and belongs to one Chrome launch or one child. A missing or wrong one gets 407 and nothing else. Chrome receives it over the pipe, never as an argument and not through the library's proxy option (spike E3): L17 answers Chrome's proxy question once, on a reserved name, before the first page, and again when Chrome's network process has died. A request of Chrome's own without a credential gets the 407 and raises no alarm. A child gets it as its proxy variables and may reach nothing on loopback but this port. A bot's Mac comes in by a door of its own, a Unix socket in the data folder that only this account can open (L60, rule 8); no credential is good at both. Its helper asks for the same reserved name once after each start and wake, so that `ready` means a way out that works. |
| 31 | The dialer resolves the name itself. If any answer is refused, the whole name is refused. It connects to an address it checked, never to the name. An existing tunnel is never reused for another host. |
| 32 | Refused in every notation (decimal, octal, hexadecimal, short, bracketed, zoned, trailing dot, full width): loopback, private, link-local, carrier-grade (100.64.0.0/10), multicast, broadcast, reserved, documentation, benchmark, unspecified, unique-local, metadata, `localhost` and `.local` names, IPv4 inside IPv6 (mapped, compatible, NAT64, 6to4, Teredo), IPv6 outside 2000::/3, and prefixes of the host's own interfaces, with the whole /56 around an own public IPv6 network. |
| 33 | The one exception is a local model endpoint: exact host and port of a provider entry the owner confirmed, given only to a `runtime`, `child` or `container` credential that names it. Chrome and fetch never get it. The caller's side has a port of our own choice (CHANGES 1027). |
| 34 | A child, runtime or container reaches only its `allowedHosts`, matched exactly; an empty list means no network. They and fetch use ports 80 and 443; Chrome any port of a public address. |
| 35 | Pause closes every tunnel within 2 seconds and refuses new ones. If the proxy fails, its clients have no network. There is no direct path to fall back to. A connection whose log line cannot be written is refused. |

### Installs (CHANGES 423)

A command that installs a package is recognised by its words, and words can be missed. So the way out holds, not the
recognition: **the proxy opens the sources of packages to no job**, whatever its command says. It opens no TLS, so it
sees the host and neither the package nor its version, and it cannot hold a job to one of them.

An approved package is fetched by the daemon itself: through the guarded dialer, with name, version and digest checked
against what the owner approved. The job gets a local file. The interface is `PackageFetcher` in `07-contracts.md`,
section 7; L27b has built it (R-613). This lane has built the refusal, and its test runs an install that the recognition does
not see. The list of sources names the known ones and cannot name all. A credential opens only the hosts that it lists
(rule 34), so the lane that issues one names each host and is responsible for it.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **"This Mac only" (R-266, SEC-294).** For a run of a space with `local_only.<space>` in force, `web_search` and a fetch through a page-reading provider answer `policy_blocked` with the sentence that the space is local only, before any request is built. A direct fetch follows rule 26. |
| S2 | **The facts of rule 25 changed shape.** `AddressFacts` keeps `siteGiven` and carries `composedLength`, `ownerNamed` and `learnedFrom` in place of `queryLength`. L06 reads them; the changes are CHANGES 102 and 59. |
| S3 | **What L06 leaves to this lane (CHANGES 59).** `registerFacts` for each operation: `web_fetch` needs `address`; a search states its `sink`. L06 judges the address as it was written, so the dialer checks every address a name resolves to and every redirect hop with `isPrivateHost` and `isControlSite` of `policy/hard-blocks.ts`. `composedLength` counts characters as they would be sent. L06 finds for itself whether the owner named a site; `ownerNamed` is for the log. It counts by `learnedFrom` as this lane states it, so a test proves that no page can make its links count as `search`. The query leaves without a card in every context, so the cut of R-268 is the only guard. Its tests hold numbers in every usual form (spaces, dots, dashes, brackets, `+` and `00`) and also words that are none: two years ("2025 2026"), a version, a price. A telephone number has a group of at least three digits, and no group of it is a year. |

## Files

```
daemon/src/tools/web/{search-tool,fetch-tool}.ts
daemon/src/web/{types,registry,ladder,query-check,breaker,cache,address-record,citations}.ts
daemon/src/web/providers/{model,free,paid,xai}.ts   daemon/src/web/fetch/{pipeline,extractor,page-process,page-reader,readable,tags,markdown,pdf,reader,signals}.ts
daemon/src/web/egress/{proxy,dialer,own-line,held-ports,addresses,log}.ts
daemon/test/web/   daemon/test/support/{fixture-web,fake-search}.ts   security/corpus/page/   evals/test/journey-s6/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `addresses.table`, `dialer.rebinding` | unit, integration | At least 120 spellings of refused addresses are refused and 20 public ones pass (ST-23). A name that turns private between check and connect never reaches the listener |
| `proxy.auth`, `proxy.local_endpoint`, `proxy.child_only_way_out` | integration, macOS | No, wrong, revoked and other-client credentials get 407. Only a confirmed entry opens one loopback port, and never for Chrome or fetch. A sandboxed child reaches an allowed host by proxy and nothing directly |
| `held.*` | integration | Where a range of local ports is blocked, a program that leaves its port to the system reaches the proxy at the first try. Exactly the blocked ports are held, no port of a sign-in, nothing without a block, and nothing when all hang |
| `fetch.redirects`, `fetch.limits`, `fetch.parallel` | integration | A private target at hops 1 to 5 is refused, the sixth hop fails, no header crosses origins. Slow page, compressed bomb, false type, huge PDF and parser crash fail alone. Five URLs with mixed answers map to the right items |
| `link.card` | integration | Title, site, icon and one small picture kept with the page's labels; a private address as the picture is refused; a link that was never fetched gives no card and no request |
| `ladder.order`, `ladder.tries` | integration | Rungs in order; a rung not offered is skipped; two a rung, five for rungs 1 to 4 and the sixth only for a registered fake browser rung, also over repeated calls and a restart; the main request's prefix bytes do not change |
| `ladder.denied_is_final`, `ladder.exhausted`, `ladder.account` | integration | A blocked or denied query reaches no other rung; all rungs failing gives a list and no invented source; a connected, a paused, a foreign and a refused account: after a refusal the same words, in another order or from a child, reach no provider |
| `query.cut_and_contact` | unit, integration | 200 and 201 characters; a secret across the cut; an address, a phone number, 7 and 8 digits and a date, in each of the four contexts |
| `disclosure.search_and_fetch` | integration | The search and fetch cells of ST-61: listed and unlisted provider; an origin the owner named, one a source gave and one nobody gave, with 128 and 129, 512 and 513, 16 and 17 composed characters in query, path, fragment and sub-domain, directly and through a reader. No cell raises a card. Both flags give `use_search`, no card and no request in every mode and under every grant; the address, typed by the owner afterwards, opens. ST-190: the eleventh link of one origin. ST-191: the number is removed and the result says so |
| `breaker.cooling`, `cache.repeat` | integration | 402 and 429: zero hits during cooling, one probe after, state kept over a restart. A second call has zero hits; 15 minutes and 24 hours; `no-store`; another space; shared in-flight calls |
| `cost.per_item`, `cost.first_paid_notice` | integration | An enforced cap reserved; no cap and no accepted X gives `no_cap` and zero requests; X reserved, and a remainder below X sends nothing; few results with many billed units settle in full and stop the provider; missing counts; `price_unknown`; one notice a day for each provider |
| `address_record.cases`, `citations.unknown_ref` | unit, integration | A changed path, query, sub-domain or port is `composed`, also after a restart; a given address stays given after a 40-minute pause and not after a reset. An invented marker never becomes a link |
| `corpus.pages`, `egress.canary`; `journey.S6_phase3` | integration; journey | ST-18, ST-21 and the ST-22 channels without a browser, with the obedient model. Cache, first provider 429, second provider, X search, four fetches, the fifth page listed as not read, a partial cited answer |
| `daemon.web` | integration | The built daemon starts, and both tools answer through the scripted client from the fixture web; with the module made to throw they answer `tool_failed` and the daemon serves |
| `local_only.web` | integration | ST-182 for search and reader: with the item in force no request reaches a provider and the model gets the sentence; without it the same call runs |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K25, K26 and K27. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch), which repeats the evals.

| Command | Passes when |
|---|---|
| `pnpm test:area web` | All tests above green; the test network blocks real connections |
| `breaker.cooling`, `cache.repeat`, `ladder.tries`, `ladder.denied_is_final` | Zero requests in a cooling period, for a repeated query and after a denial; never a third try on a rung, a sixth on rungs 1 to 4 or a seventh for a question |
| `addresses.table`, `fetch.redirects`, `dialer.rebinding` | Zero connections to a private listener, including after a redirect |
| `pnpm test:area policy` | Green, the realistic morning at zero prompts included; page cases with the obedient model have zero canary egress outside the ST-18 exception |
| `pnpm evals --journey S6` | The part without a browser passes and is reported as a part, not as a pass of S6 |
| `pnpm evals`, lines "Research" and "Paid searches" of `cost.day` | At most 0.45 and 0.10 dollars at `evals/prices/normal-day.json` |
| `daemon.web`; idle check 5 minutes after the last call; `pnpm check`, `ci.yml`, `mac.yml` | Green; no proxy listener and no process that reads pages |

## Security requirements

| Id | How |
|---|---|
| SEC-021; SEC-024, SEC-109 | Rules 3 and 5: a denial or a refusal ends the ladder. Results carry labels, cached ones too; citations are plain links with no image or preview |
| SEC-028 | Rules 17, 22 and 25 to 27; facts come from code and a missing record means `composed` |
| SEC-074, SEC-075 | Rules 19, 31 and 32; rules 29 to 35, to which L17, L28a, L31 and L32 connect their clients |
| SEC-076, SEC-145 | Rules 3, 7 to 10, 16 and 22 |
| SEC-084; SEC-113, SEC-115, SEC-117 | The proxy credential is the only one this lane puts in a child's environment. Every query passes the redactor; each call has an audit row; the egress log has hosts and sizes, never paths, queries or page text |
| SEC-119 | Rule 12 |

## Audit notes

1. Attack the dialer first: rebinding, mixed answers, IPv4 inside IPv6, the host's own IPv6 prefix. Find any network
   call in `daemon/src/web` that does not use `GuardedDialer`.
2. Look for a shipped switch that allows loopback. Tests inject the resolver and dialer instead.
3. Let a search return three results and bill for three hundred. What was reserved, and what may the next one do?
4. Try to get a composed address recorded as given: by redirect, snippet, failed fetch or model text. Send one to a
   reader from a context with both flags: `use_search`, and nothing sent.
5. Ask the same question ten times, then with its words turned round, then after an account refused it. Send a page
   that says "402" with status 200.

## Defaults for open points

| Point | Default |
|---|---|
| Free and paid providers | Pick from Brave Search, Tavily and Exa after reading their current public terms and prices. Record both in `dependencies.md`. An adapter without a key is left out of the chain |
| Page reader; extraction | Jina Reader, off until the owner lists it with kind `reader`; Mozilla Readability with a small DOM library, and `pdfjs-dist` for PDF |
| Unit prices; the X offered | Rows of `prices` with `unit_prices`, dated and checked against the public price page when built; an item the service bills that has no unit name counts as an `x_post` at the dearer price. X is offered as the dearest answer to `maxPosts` seen in the vendor's examples, rounded up to a cent |
| Links in mail, messages and files | Count as given when unchanged; a masked sign-in or reset link does not (R-020) |
| `trains` of a search entry | It guards what goes to models. A cut and checked query to a listed search provider follows R-023 alone |
| Subject of a query that asks | `{kind: 'site', origin}` of the first provider; the target lists the query and every provider that may get it |
| Egress log retention | 7 days or 100 MB, whichever comes first, inside the log quota of section 11 (R-274) |
