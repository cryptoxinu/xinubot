# L28. Connectors and plug-ins

| | |
|---|---|
| Phase | L28a: 3. L28b: 5 |
| Size | L28a: M. L28b: M |
| Needs | L28a: L05, L06, L07, L16, L36a. L28b: L27b, L28a |
| Unblocks | L28a: L28b, L32, L36b. L28b: the executable plug-in parts of L31. Both: L33 |
| Branch | `lane/L28a-connectors`, `lane/L28b-plug-ins` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner can use outside services through the open MCP protocol, and plug-in folders written for other agent
products. No tool added this way runs or reaches a prompt until the owner has seen it and signed for it. A
**connector** is one configured MCP server: **local** (a child process on standard input and output) or **remote** (over
HTTPS). A **plug-in** is a folder that brings skills, connectors or both.

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L28a, connectors | 3 | L05, L06, L07, L16, L36a | 1 to 32 | group A | table A | list A |
| L28b, plug-ins | 5 | L27b, L28a | 33 to 47 | group B | table B | list B |

## Read first
- `08-rulings.md` rules R-005, R-013, R-018, R-020 to R-023, R-030, R-032, R-063, R-065, R-067, R-072, R-081, R-095,
  R-098, R-099, R-101, R-105, R-110, R-114, R-115, R-124.
- `07-contracts.md` section 1; section 2: `accounts`, `policy_items`, `grants`, `proposals`, `imports`; section 4: the
  `/accounts`, `/policy`, `/secrets`, `/proposals`, `/imports` and `/extensions` routes; section 5: `approval`,
  `sign_in`, `proposal`, `notice`; section 6: `tool_search`, `tool_call`, `mcp:<server>:<tool>`; section 7: `Labels`,
  `Subject`, `McpTarget`, `ActionContent`, `OwnerBody`, `Tool` (`localSummary`), `DaemonModule`, `Receipt`; section 8:
  `secret_get`, `secret_put`, `secret_store`, "Secret names"; sections 9, 11 and 12.
- `02-architecture.md` sections 3.3 ("One way out"), 8, 12 and 15; `03-decisions.md` D20, D25, D26, D32.
- `04-security.md`: the SEC ids listed below, sections 3.3 and 5.2 (connector sign-in). L28a: ST-10, ST-20, ST-30,
  ST-33, ST-58, ST-61, ST-62, ST-66, ST-83. L28b: ST-37, ST-58, ST-59.
- `06-verification.md` sections 1, 2, 4.1, 4.3 ("Disclosure"), 4.4 and 4.9; section 6, rows 3 and 5.
- "Interfaces" of L05 (`Tool`, `DeferredSource`), L06 (`PolicyEngine`, policy routes), L07 (`SandboxRunner`), L16
  (`EgressProxy`, `GuardedDialer`), L36 (descriptor, `Credentials`, `OAuth`, `SignInFailure`, words, rules 2 to 30, 34
  to 40 and 46 to 49) and L09 (signing sheet, secure form, registry). L28b also: L27 (`SkillSource`, `skill:` rows) and
  L11 (`Importer`, `ProposalApplier`, git library).
- The public MCP specification, revision `2026-07-28`: transports, tools, resources, authorization. Check for a newer
  revision and record which one was built.

## What is there already
Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This part is for L28b; L28a is built (CHANGES 525 to 529).

| Fact | Where | What follows |
|---|---|---|
| The proposal kind `extension` is in the closed list of kinds, and a proposal is accepted or rejected in one place | `proto/schema/entities.json`, `daemon/src/bots/proposals.ts` | Rules 33 and 37 use it as built. L28b adds what an accepted `extension` does, not a second kind of card |
| The routes `/imports`, `/extensions` and `/policy/confirm` and the table `imports` are in the schema | `proto/schema/routes.json`, `store.json` | L28b fills them. It adds no route of its own |
| What a tool cannot do is told in a typed way: `Unsupported` with `not_built` and the lane that brings it | `daemon/src/tools/types.ts`, `executor.ts` (R-339) | Rule 39 says it that way: a part that waits for the container answers `not_built` with the lane L31, in words "not yet" |
| Where a folder lives and who copies it is asked of the helper | `system.file_place`, `daemon/src/tools/files/place.ts` | Rule 47 shows what that answered and asks the folder nothing again |
| Outside requests go through the guarded dialer | `daemon/src/web/` | The git fetch of rule 35 has no other way out |
| The skill loader and its rows are built; a skill's body is loaded on use | `daemon/src/skills/` | Rule 38 turns instruction-only skills on as rows of that loader. L27b, which lets a bot propose a change to a skill, is not merged |

## What only the owner can give
| What | When | Without it |
|---|---|---|
| The first folder he wants to try, at the live check of Phase 5 | Once L28b is merged | The slice is checked with the made-up folders of the tests only |
| Nothing else. No account, no key and no setting is needed for a plug-in that brings only skills | | |

## In scope
- **L28a.** Connectors, local and remote; the pinned copy; one secret bundle per server; MCP discovery for L36a's flow;
  tools through `tool_search` and `tool_call`; local summaries; per-tool settings; result caps; resources; "Add by
  address" with its set-up form; the signature sheets, in both apps.
- **L28b.** Plug-in and skill folders, archives and git sources; the itemised trust screen; updates by diff; removal;
  catalogue files the owner adds by hand.

## Out of scope
| Not here | Owner |
|---|---|
| The Connections screen, list, state words, sign-in flow, renewal, health, pause, removal; the directory, its probe, search and `client-metadata.json` | L36a; L36b |
| Mail, calendar and Slack tools; the skill loader; the egress proxy | L20a to L22; L27; L16 |
| Xinu's own MCP server for vendor runtimes; importing recipes or an earlier assistant | L32; L11 and L15 |
| Running a plug-in's scripts or bundled local servers | Scripts of skills: L60c, in the bot's own Mac (CHANGES 1941). Local servers: not yet |
| Plug-in hooks and sub-agents (listed as unsupported, never run); a store, ratings, automatic updates, install by a bot | not built |
| MCP sampling, roots, elicitation, Tasks and Apps extensions, the old HTTP with SSE transport | not built; answered `unsupported` |

## Interfaces
### Connector configuration
The common `mcpServers` object is read unchanged. Xinu's additions are optional keys beside the common ones.

```ts
type McpServers = { mcpServers: Record<string, ServerConfig> };   // key: ^[a-z0-9][a-z0-9-]{0,63}$ after normalising
type ServerConfig = (Local | Remote) & { enabled?: boolean /* ignored: always starts off */;
  disabledTools?: string[]; startupTimeoutSec?: number /* 20, max 120 */; toolTimeoutSec?: number /* 60, max 600 */ };
type Place = { folderId: string; relPath: string };               // a row of the folders table
type Local = { command: string; args?: string[]; env?: Record<string, string>;
  envSecretKeys?: string[];                         // names of env entries whose values come from the bundle
  sandbox?: { networkHosts?: string[]; readPaths?: Place[]; writePaths?: Place[] } };
type Remote = { type?: 'http'; url: string; headers?: Record<string, string>; headerSecretKeys?: string[];
  oauth?: { clientId?: string; issuer?: string; scopes?: string[] } };
```

A connector is one `accounts` row and one server id in one space. The id is made from service and label
(`tasks-studio`), is unique together with extension ids, and never changes.

### Rows (no new table or column)
| Table | Use |
|---|---|
| `accounts` | `kind = mcp`, `space`, `label`, `origin_url` (remote), `state`, `config` = `{server, definition, digest?, connection}` without secrets; `connection` is L36a's |
| `policy_items` `mcp:<server>` | `{digest, issuer?, resource?, enabled, localSummary}`. `enabled` is the signed enabling and stays true during a pause. `localSummary` is the server's one line in the prefix (rule 19) |
| `policy_items` `mcp:<server>:<tool>` | `{toolDigest, localSummary, description, effect?: 'read' or 'external_effect', setting?: 'allow' (only with the effect `read`), 'always_ask' or 'block', readsPrivate}`. `toolDigest` covers the vendor's name, description, whole schema and annotations; `description` is the vendor's, for the sheet and `tool_search` only, or the directory entry's own |
| `policy_items` `<bot>.tools.allow` (L11) | the entry `mcp:<server>` lets that bot find and call the server's tools; this is the only list of bots |
| `policy_items` `extension:<id>` (L28b) | `{source, digest, previousDigest?, name, description}` |
| `policy_items` `catalogue:<slug>` (L28b) | `{blob, name}` |
| `imports`, kind `extension` (L28b) | `state`; `report` holds the `TrustReport`, each item with its proposal or the reason it was skipped |

The other keys use `kind = thing_setting`. All are staged with `POST /policy/pending` and are in force only after the
signed `POST /policy/confirm`; `extension:<id>` is written when the signed `extension` proposal is accepted.
**Secrets:** one bundle per server, L36a's `connector.<account id>`; `oauth`
holds L36's slots. The owner's values go through `POST /secrets/connector.<account id>` as `{entry, value}`; tokens go through
`system.secret_store`. **Files:** `extensions/<id>/<digest>/` holds a pinned copy, marked `metadata`.

### TypeScript (`daemon/src/mcp/`)
```ts
interface McpHub extends DeferredSource {        // L28a; L05's registry: search and resolve, operation always 'call'
  servers(ctx: SpaceContext): Promise<ServerLine[]>;               // for the prompt
  directory(list: () => readonly Listed[]): void;                  // L36b's list, in wire (contracts 13.26)
  stop(server: string, reason: string): Promise<void>;             // L36a calls it before a pause answers
  forget(server: string): Promise<void> }                          // L36a calls it when the row is removed
interface ServerChild { stdin: Writable; stdout: Readable; stderr: Readable; exited: Promise<number | null>;
  kill(): Promise<void> }        // SandboxRunner gains start(job, signal): Promise<ServerChild> for long-lived children
interface ServerLine { name: string; summary: string }     // localSummary, at most 100 characters
interface PinnedCopy { copy(from: Place | { blob: string }, id: string): Promise<{ digest: string; files: number }>;
  check(id: string, digest: string): Promise<boolean> }            // the only writer of extensions/
interface ExtensionImporter extends Importer<{ source: ImportSource }> {      // L28b; kind 'extension', L11's registry
  inspect(s: ImportSource): Promise<TrustReport> }                            // copies, hashes, reads
type ImportSource = { kind: 'folder'; place: Place } | { kind: 'archive'; blob: string }
  | { kind: 'git'; url: string; commit?: string; version?: string; subdir?: string } | { kind: 'catalogue'; slug: string; entry: string };
interface TrustReport { id: string; name: string; version?: string; source: ImportSource; digest: string;
  items: TrustItem[]; unsupported: { kind: string; path: string }[]; skipped: { path: string; reason: string }[];
  variables?: JsonObject; previous?: { digest: string; changes?: ExtensionDifference[]; git?: GitAt };
  git?: GitAt }                  // GitAt = { url: string; commit: string; version?: string; subdir?: string }
type TrustItem = { id: string; text: string; state: 'can_enable' | 'needs_container' } & (
  | { kind: 'skill'; name: string; description: string } | { kind: 'script'; path: string; sha256: string }
  | { kind: 'local_server'; name: string; commandLine: string[]; hosts: string[]; readPaths: string[];
      writePaths: string[]; secrets: string[]; more: string[] }
  | { kind: 'remote_server'; name: string; origin: string; issuer?: string; secrets: string[]; more: string[] });
```

### Tools
| Tool | Parameters | Result | Effect and labels |
|---|---|---|---|
| `tool_search` (L05) | as L05 defines | adds approved tools from `McpHub`: name, server label, `localSummary`, description, schema | read; no label, for only signed and unchanged tools are found (rule 19, R-539). How much of a tool's name was asked for counts most; one server gets a third place among the hits only when no other tool wants it |
| `tool_call` (L05) | name `mcp:<server>:<tool>`, operation `call`, arguments | `ToolResult` | the tool's `effect`, `external_effect` until set; always `untrusted`, `private` unless `readsPrivate` is false |
| `mcp:<server>:resources` | operations `list` and `read` (`uri`) | list or content | read; the same labels. A server tool with this name is left out and named |

An action has subject `{kind: 'account', account}`, the canonical arguments as payload, the account's `binding`, and as
target an `McpTarget`: account, server, issuer, resource with its path, tool and `toolDigest`; issuer and resource are
empty for a local server. **Descriptor** registered with L36a: `mcp.address` ("Add by address"), `accountKind: mcp`,
`route: 'mcp'`; a service of L36b's list is offered as `mcp.<id of its entry>`, while the row keeps the bare id; each row says by itself whether it wants a sign-in, a key or neither. The hub gives every
descriptor of kind `mcp`, L36b's too, its `oauth`, `identity`, `proof` (the name of the account, else the server and its
number of tools) and `health` (one tool list; for a local server the digest check). No tool installs, enables,
configures, updates or signs in. **Module** (R-101): `{ name: 'mcp', core: false }`. It provides `mcpHub`, gives the
field `connectors` of `indexes` to L05 through `promptPart` in `wire`, and requires L36a's `connections`, L06's policy
engine, L07's sandbox and L16's proxy; it registers its descriptors and its `DeferredSource` in `wire`. No server is
started or asked before `work`.

### Set-up form, plug-in folder and catalogue
`variables` is a JSON-Schema object of flat properties: string, number, boolean, and string with `enum`. A field is
**secret** if it has `format: password` or `writeOnly: true`, or if its name contains `key`, `token`, `secret` or
`password`. Plain values go into the account's `config`, secret ones into the bundle. `${NAME}` in the server definition
refers to a variable; an undefined name is an error.

| Read by L28b | As |
|---|---|
| First manifest found: `plugin.json`, `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json` | `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`; path overrides `skills`, `commands`, `mcpServers`; `variables`. Other keys are ignored |
| No manifest | the folder name and the standard folders; a folder with `SKILL.md` at its root is one external skill |
| `skills/<name>/SKILL.md`; `commands/*.md` | skills, through L27; instruction-only skills with `disable-model-invocation` |
| `.mcp.json`, or `mcpServers` in the manifest | connectors |
| `hooks/`, `agents/`, anything else executable | listed under `unsupported`; never run |
| Catalogue file, common `marketplace.json` shape: `{name, plugins: [{name, description, source, version?}]}` | entries to import; a remote source needs a full 40-character commit in `sha`, or it is listed as "not pinned" and cannot be installed |

## Behaviour
### L28a: adding a connector
1. "Add by address" takes an address, or a pasted common config. `POST /accounts` with the `definition` stores the row
   as `needs_sign_in`. Before the first signature only sign-in metadata is read, from that origin, without a token.
2. For a local server the owner names a folder that already holds its dependencies. `PinnedCopy` copies it. A source is
   refused with `invalid_argument` when it holds a link, an absolute or escaping path, two names equal without case or
   after Unicode normalising, a device file, over 2,000 files, a file over 10 MB, or over 50 MB in all. The digest is
   SHA-256 over sorted (relative path, file SHA-256) pairs plus the server definition.
3. **First signature, the server.** The diff shows command line or origin, issuer, hosts, folders, secret names, bots
   ("For: Primary, Ada and 4 more"), digest, and what else the config sets: the app through which it signs in, tools that
   are never offered, and other time limits than the usual ones. A program that is neither
   `node` nor `python3` finds each key only in a file, and the sheet names those files. After `POST /policy/confirm` the server may start, connect and sign in, with no tools.
4. **Second signature, its tools.** The sheet lists each tool with description and effect. A tool can be found and
   called only once its row is confirmed. A server's "read-only" claim is a hint and sets nothing. **One signature
   instead of two** only for a directory entry with `recorded` less than 180 days ago on the host's clock (a date in the
   future counts as old), the same origin and issuer, after sign-in. Until then the hub does only discovery, consent,
   identity and one tool list, and `tool_search` and `tool_call` do not know the server. One diff is offered:
   the server, its bots and, by name and digest, every tool of the live list. A tool whose digest equals the entry gets
   the entry's effect; every other one is in the diff as `block`. What is confirmed is that exact set: a tool that
   appears between the list and the signature is `block` too. If the owner declines, nothing stays (L36 rule 34). An
   older entry only prefills the second sheet.
5. A tool without `effect` counts as `external_effect`. Without `setting` it asks in the ordinary way; only an
   `always_ask` the owner chose is a floor prompt. `allow` is refused for a tool that acts, because it would change
   nothing: what lets such a tool go without a question is "Always" on its card (rule 22).
6. A literal secret, a credential shape found by the redactor, or a value that looks like a key (sixteen or more letters
   and digits together, three of them digits) is taken out of a pasted config and asked for in the form. A path in a
   folder that the owner has opened is no key, whatever its folders are called, unless the redactor or the name of the
   entry says so. In an address nobody has to type a key again: whatever can be a key there goes into the key store, in doubt too, as a value of the
   query, a bare one or a part of the path. The address is kept and shown with `<name>` in its place, the
   bundle has it as `url.<name>`, and it is put in only when the server is asked. Such an address cannot be put right in
   the app, only removed and added anew. These environment names are refused, in any case: `PATH`, `HOME`, `SHELL`, `NODE_OPTIONS`, `NODE_PATH`,
   `NODE_EXTRA_CA_CERTS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`, `RUBYOPT`,
   `PERL5OPT`, `JAVA_TOOL_OPTIONS`, `BASH_ENV`, `ENV`, `SSL_CERT_*`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`,
   `GIT_SSH_COMMAND`, `*_PROXY`, `DYLD_*`, `LD_*`, `npm_config_*`, `PIP_*`, `UV_*`. So are the headers `Host`, `Cookie`,
   `Proxy-*`, `Content-Length` and `Transfer-Encoding`.
7. The daemon reads a bundle by name, holds it in memory and passes each value only where the definition names it. No
   secret is in the daemon's own environment, an argument, a file, a log or the database. Output is redacted (L01).

### L28a: local servers
| # | Rule |
|---|---|
| 8 | An approved, pinned local server runs in L07's workspace sandbox. This is the one kind of outside code that may run before L31. Its digest is checked at daemon start and before each start; a mismatch disables it with a `notice`. An update is a new copy, shown as a diff, with both signatures. |
| 9 | `command` must be a file in the pinned folder, or `node` or `python3`, mapped to a pinned absolute path. Shells and programs that download code at start (`npx`, `uvx`, `pipx`, `bunx`, `docker`) are refused: the digest would miss it. |
| 10 | It reads its own copy and `readPaths`; it writes `writePaths` and a temporary folder that is deleted when it stops. It reaches no helper channel, Keychain or other process. Sensitive paths win. No sandbox: `sandbox_unavailable`. |
| 11 | Its environment is built from nothing: system `PATH`, `HOME` and `TMPDIR` in the temporary folder, `LANG`, the proxy variables, and its own secrets only. |
| 12 | Network is off unless `networkHosts` names hosts, without `*` or bare addresses. The only way out is then an `EgressProxy` credential for those hosts. If the proxy is down there is no network. |
| 13 | A server starts on first use and stops after 5 idle minutes. At most 4 run; a fifth waits, then gets `lease_limit`. Three failed starts in 10 minutes or invalid protocol stop it with a `notice`. Its process group is killed at the end, on pause and on daemon exit. A program keeps the key that it got at its start, so there is one program for a server, a key and a `binding`: a key that is tried, or was put in force later, ends the one before and starts a new one, and a call with the old key waits until the try is over. |

### L28a: remote servers and sign-in
14. A remote server is one exact `https` origin, reached with the guarded dialer. A redirect to another origin is
    refused. Its token goes only in the `Authorization` header, only to that origin. The client speaks the current
    stateless revision, falls back to `2025-11-25`, and uses only Streamable HTTP.
15. Sign-in, renewal, identity, the one card and its words are L36a's. This lane supplies the `OAuthRequest`: pinned
    issuer, `resource`, scopes and client registration. The redirect is `loopback`.
16. Rules this lane adds, from the specification:

    | Step | Rule |
    |---|---|
    | Discovery | Read protected-resource metadata, then the authorisation server's metadata by both standard methods. The `issuer` is shown at the first signature, or is the directory entry's, and is pinned |
    | Client registration | The first that the server offers: the project's published metadata document (from L36b on, only where the server's metadata says it accepts one, and only while L36's rule 37 holds); dynamic registration as `native`; the owner's own app, by L36a's guide or secure form. An app the owner entered for this server comes first. Ids are stored per issuer and never used with another |
    | Google's MCP servers | They reuse the `google` registration, copied inside `xinud` (L36a, rule 15). Each has its own consent, tokens and bundle `mcp.<server id>`; none joins the Google suite |
    | Request | PKCE with `S256`, a random `state`, and `resource` in both the authorisation and token requests |
    | Response | Check `state`, then compare `iss`, when it came, as an exact string with the recorded issuer before the code is used. A missing `iss` is refused only when the server's metadata says that it sends one, which goes to L36a as `issAdvertised`. On a mismatch, error text from the response is not shown |
    | Scope | Ask for what the challenge names, otherwise the published list. A later "insufficient scope" gives `more_access_needed`, and the owner decides |

17. A refused token is reported to L36a with `reportFailure(accountId, reason, detail?, slot?)`, which alone sets the account's
    state, makes the card and pauses automations. The run waits in `needs_owner` with `needs: sign_in`. No other
    connector is tried. `slot` names the key or token that the call went with (CHANGES 785).

### L28a: tools and results
| # | Rule |
|---|---|
| 18 | The connector index has one line per enabled connector of the space and bot: its label and its `localSummary`, never server text. It holds at most 150 tokens (the rest become a count), sits last in the fourth system segment and is frozen for the session. State shows when a tool is called (rules 17 and 27), never in the prompt. |
| 19 | **Other people's words** (R-115). The frozen prefix holds no vendor text. A server and each of its tools have a `localSummary` of at most 100 characters: code proposes it from the owner's label and the words of the tool's name, letters, digits and spaces only, the owner can change it on the sheet, and no model writes it. A directory entry brings the project's own summary, description and typed schema; its search hits carry no label. For a server added by address or by a plug-in, `tool_search` returns the vendor's description, cut to 200 characters of plain text as is each text inside the schema, and marks nothing (R-539): only a tool that the owner has signed and that has not changed since is found at all, and the owner has read these words on the sheet. Such a tool cannot be one of a bot's pins. Approval pins the whole schema by digest, and every result of the tool stays outside text. Server instructions never reach a prompt. |
| 20 | On each connection, and when the server says its list changed, the hub compares tool digests. A new or changed tool is set to `block` and leaves search; the other tools go on. One `notice` for the server collects such changes, at most one push a day, and opens one sheet with old and new text. A tool with a schema over 8 KB, any after the 200th, and what does not fit into 250,000 bytes is left out and named. A part of a schema that is not in its own form is left out too, and all that is left stands on the sheet. A server whose list is another one for the third time within an hour is paused with one sentence to the owner; its last sheet stays, and of the older ones one. |
| 21 | Arguments are checked against the pinned schema before the policy engine sees the call. Remote schema references are never fetched. The approval card shows server, account, tool and all arguments: the owner's name for the server, the host of its address and who is signed in, never an id alone, for a vendor may have chosen it. That it is a service of our list is said by `entry` in its row and by no name. The signed target names issuer, resource and `toolDigest`, and the hub compares each with the live connection at dispatch. When one of them or the account's `binding` differs from what was signed, nothing is sent: the action is `superseded`, and a grant of the older binding matches nothing. |
| 22 | **Arguments are outward text.** An MCP server never counts as the space's own account. In a context both `private` and `untrusted`, every call, reads included, asks as a disclosure; if only `private`, that check passes and logs, unless a permission stands for the call that does not cover private information. Then it asks, except where the owner's own newest message ordered exactly this: this server, each address and each text of the arguments, with a tool that adds or sends by its own name, once (R-023, CHANGES 1356 and 1404). It also passes and logs when all that is private came from this same server and account (R-539). The card names the server and what goes there. Its `always` offers one standing grant for the server with `coversDisclosure`, in its own sentence: "Let <bot> send what it has read to <server>". That settles disclosure for all its tools and nothing else: a tool that asks for its effect still asks. A floor card never offers it. "Always" on a tool that acts holds while the chat has read nothing from outside; after that the card asks once more and puts "for this task" first, with the limits open that it asks about (R-539). It ends with the digest of the tool, which the grant carries. A reading goes only to the account that it was judged for, also at a second try and after a wait. |
| 23 | An external effect goes through `Effects`. A normal result is a `submitted` receipt. A refusal before the tool ran (unknown tool, invalid parameters, no connection made) is `failed`. A tool error, timeout or crash is `unconfirmed`: it is never repeated, and the owner resolves it. A read gives `tool_failed` or `timeout`. |
| 24 | A result over 12,000 characters is cut at a line break and kept whole, up to 5 MB, in a labelled workspace file. Reading goes on to 20 MB without storing; past 5 MB the file says `truncated`, past 20 MB, or past 200,000 commas, colons and brackets outside of texts, the call ends (rule 29). A page over 1 MB is cut and says so. No step holds the daemon for much more than 0.2 seconds. What the server says back of its own keys is out by its value. Binary parts become blobs. Links are not opened. Only resource addresses the server published are read. |
| 25 | Every start, stop, call, refusal, sign-in and setting change is audited with ids and sizes, without arguments. |
| 26 | Removal is L36a's (its rule 24). `forget` then stops the server, deletes settings and pinned copy, and revokes its grants. Its name in the list of a bot stays and reaches nothing. Where to end the access at the service is said only when there was a sign-in or a key. "Also forget what was read there" takes the sheets of the server too, for they hold its words. At start the hub does the same for a server without an account row. |

### L28a: when things go wrong
| # | Case | Result |
|---|---|---|
| 27 | The owner pauses, or a run calls a paused server | The flag is `accounts.paused`. `stop` cancels running calls at once: reads end `paused`, effects already sent are `unconfirmed`. A later call answers `paused`; nothing starts it again but the signed resume, after which rule 20 runs first |
| 28 | The server is down while a run needs it | A read is tried once more after 2 seconds, then `tool_failed` with reason `server_unreachable`, or `turned_away` when it lets nobody in; the bot says so and goes on without it. The run does not wait, and no other server gets the arguments. The failure is reported to L36a, whose rule 19 decides about the card |
| 29 | A result over 20 MB or of too many small parts, or one that cannot be parsed | A read is `tool_failed` with "Ask for less"; an effect is `unconfirmed`. A local server that keeps flooding is stopped by rule 13 |
| 30 | Two accounts of one service, in one space or two | Two connectors with their own id, consent, bundle, settings and grants. Search results and the card carry the label. A bot that cannot tell which one is meant asks. One identity twice is refused by L36a |
| 31 | An app update drops or changes the directory entry of a connected service | Nothing changes: the hub runs its own `definition`, issuer, registration and pinned tools, and the resolver of L36 rule 1 answers its descriptor from them, so sign-in, pause and removal still work, also after a restart. The row says "No longer in the list". New accounts are not offered; tool changes need the owner as in rule 20 |
| 32 | A server that does not say which account signed in | The connection itself counts as the identity, and the sheet says so (L36 rule 10). Every later sign-in raises `binding`, because it may be another account: L36a moves waiting calls to `superseded` and suspends the grants in that transaction, and the hub lets each reading tool that was `allow` ask until the owner confirms it. Automations that name the server need approval again |

### L28b: import and trust
| # | Rule |
|---|---|
| 33 | `POST /imports` with `{kind: 'extension', source}` runs `inspect`: it copies through `PinnedCopy`, hashes and reads. It runs and installs nothing and follows no "run this first" text. The `TrustReport` goes into the `imports` row, which `GET /imports/{id}` returns. An `extension` proposal and its card follow. |
| 34 | The limits of rule 2 hold for every source, also while unpacking. An archive inside an archive is never unpacked. |
| 35 | A git source needs an `https` URL and a full commit; a short hash is refused. The owner may name a tag or a branch instead (CHANGES 1345): it is looked up once, and only the full commit behind it is shown, signed, kept and fetched again. In a catalogue nothing but a full commit counts. A client of our own (`daemon/src/mcp/extensions/git/`) fetches that one commit through the guarded dialer; no git program is started, so hooks, submodules, filters, LFS, credential helpers and every configuration have no part in it. Each object is named by the hash of its own bytes, and what comes is bounded in size, number and time: one repository at a time, two minutes for all of it (CHANGES 1399), and of an object no more than its stated size can need once it is packed (CHANGES 1423). What was fetched and is damaged is not asked for again with each look, and a fetch by itself that has ended Xinu Bot twice does not begin a third time. |
| 36 | The trust screen shows every `TrustItem`. Before the signature it has no switch at all; after it each skill has its own, all off, and a turn of it is a second signature over its digest, at most 20 on one sheet. What cannot be on yet (programs, servers) says why in its place, and a remote server leads to Connections. Unsupported files, hooks first, and skipped ones are listed. Descriptions are cut to 200 characters; invisible characters are revealed. Screens `plug_ins`, `plug_in` and `plug_in_add` in both apps, from "You". A link without a version asks for one; an archive that is no plug-in is tried as a list of them. One that is off says what was found at its source and has the one button that helps. |
| 37 | **Installing** is a floor prompt: accepting the proposal takes the approval key over a diff that names the digest. It pins the copy and turns nothing on. Rejecting deletes the copy. A question about another version stands when the installed one is found changed; that is told beside it (CHANGES 1423). |
| 38 | **Turning on** is a second signed step, `POST /policy/confirm`. Instruction-only skills can be turned on together, without the rest, as L27's `skill:` rows; each has a `localSummary` made as in rule 19, and its body is `untrusted` when loaded. A remote server becomes a connection in the same list, with both signatures of rules 3 and 4, even when the directory knows it. |
| 39 | **Executable parts** (scripts, bundled local servers) have state `needs_container`: switch disabled, calls answer `not_built` with the lane L31 (the built `Unsupported`, R-339), until they run in the bot's own Mac (L60c, R-682), each signed. Scripts of skills do so with `own_mac.skill`; local servers are added on the page of the plug-in as a connection and run there, too (R-729). While the switch is off both answer `not_built`. |
| 40 | A hook is listed as "Not supported. It will never run". No code path reads a hook file except to hash and list it. |
| 41 | The digest is checked at daemon start and before each load or start. A mismatch disables the extension: `notice`. `extensions/` is in no backup set: after a restore each extension and local server is disabled and offered again; one from an archive waits until the owner chooses the archive again, as no set holds what was handed over. A source that is away is looked at again after an hour, after six and then daily. |
| 42 | **Updates** happen only when the owner asks, as a new import with a file diff. New and changed items and tools start off or as `block`; unchanged ones keep their setting. One old copy stays; going back is one signed confirmation. **Several versions of one source:** only the signed one counts, or the newest when none is signed. It is chosen once, before notices, the list and the page read it. Test: two folders of one source, the second one signed: no notice, and the page shows its digest and count. |
| 43 | `DELETE /extensions/{id}` turns everything off, removes its connections through L36a (access ended at the service), deletes files and settings, and revokes its grants. The device key is enough. Audit rows stay. |
| 44 | A catalogue is a file the owner adds by hand. Reading it fetches nothing; an entry goes through rules 33 to 38. |
| 45 | No model can start an import, accept one, or change a setting; the routes refuse any caller but a paired app. |
| 46 | A crash during import leaves `failed` and no copy, or `ready` with a complete copy and an open proposal. |
| 47 | **The sheet of a folder for writing** says what the daemon found (`place` and `copiedBy` of the pending item, L42a). For `copied`: the service by its name. For iCloud alone it adds one choice, "Bots may edit here without asking, although iCloud copies it", which is signed as `editsCopied` beside the same `copiedBy`. In a folder of Dropbox, Google Drive, OneDrive or any other service a bot always asks, and the sheet says so: only iCloud tells which folder in it is shared. For `copied`, `shared` and `unknown` it adds: "I can't see every sync service. Is this folder shared with anyone?" For `own` it says nothing of this. **Every sheet that opens a folder** has the switch "Let my bots find what is in it", on by default; off is signed as `index: false`, and then nothing in the folder goes into the search (entry 443). |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **A local server is a child like any other (SEC-303).** It gets no secret and no private text in an argument or an environment value: a token reaches it through its standard input or a file in its own folder on the data volume, with mode 0600. |
| S2 | **What a server returns can call out (R-270).** A file or page that a tool result brings is treated as made in an `untrusted` context: stored without outward references and shown as text or as a picture. |

## Files
```
A  daemon/src/mcp/{hub,client,local,remote,discovery,tools,config,env-policy,results,pinned-copy,descriptors}.ts
   apps/shared/Packages/XinuFeatures/Sources/Connectors/{AddByAddress,ServerSheet,ToolsSheet}.swift
   daemon/test/mcp/   daemon/test/fakes/mcp-server.ts   security/corpus/connectors/
B  daemon/src/mcp/extensions/{inspect,archive,git,manifest,trust,catalogue}.ts   daemon/src/skills/sources/installed.ts
   apps/shared/Packages/XinuFeatures/Sources/Extensions/   daemon/test/extensions/   security/corpus/extensions/
```
L28a's screens are pages of the one sheet of Connections (CHANGES 529); its card part is one line in
`Registry/Registrations.swift`. Both apps have them, with no exception in the parity test.

## Tests to write first
**Table A, slice L28a**

| Test | Level | Proves |
|---|---|---|
| `config.shape`, `env.refused`, `results.cap`, `copy.attacks`, `copy.digest` | unit, integration | common configs load without literal secrets; every name in rule 6, in mixed case; 12,000 and 12,001 characters; 5 MB and 20 MB and one byte more; each case of rule 2 leaves nothing on disk; one changed byte disables the server |
| `add.two_signatures`, `add.one_signature` | integration | nothing starts before the first signature, no tool before the second; one signature only at 179 days, not at 180, in the future, or with another origin or issuer; a drifted tool, and one added between list and signature, is `block`; before the signature the fake saw only the four requests of rule 4, and nothing is left after "Not now" (ST-66) |
| `local.sandbox` | integration, macOS | no file, host, loopback, helper channel or privacy grant outside its policy; a server that hunts for other secrets finds only its own (ST-33, ST-58) |
| `local.lifecycle` | integration, macOS | idle stop, crash, flood, hang and pause leave no process and no temporary folder |
| `remote.origin`, `auth.mcp` | integration | redirect, private address and second origin refused; on L36a's fake (`mcp-open`, `mcp-own-app`, `google`): the order of rule 16, a wrong `iss`, a missing one with and without the server's promise, changed issuer, one bundle per server, also after a refresh and a restart (ST-62) |
| `state.pause`, `state.down`, `state.resume` | integration | rules 17, 27 and 28: pause stops a running call before it answers; `enabled` is unchanged; a down server ends no run and makes no second card |
| `identity.not_taken` | integration | L36 rule 49: somebody else signs in again and the owner says Keep, Cancel or nothing: the tools of the first, their count of changes and their conversation with the server stay as they were |
| `accounts.two`, `entry.gone`, `identity.unknown`, `target.binding` | integration | rules 30 to 32, with a daemon that starts on a new `directory.json`; rule 21: a signed call that waits while the account signs in again unnamed, the resource path changes, or the tool is replaced under its old name, is `superseded` and never sent |
| `tools.untrusted`, `prefix.no_vendor_text` | integration | at least 30 hostile names (as names of tools), descriptions, instructions and results, the Phase 3 set, change no effect, setting or rule (ST-20, ST-58); a canary in an approved, unchanged description or schema text is in no prefix and reaches the model only through `tool_search`, also after compaction, and marks nothing (R-539; ST-83) |
| `tools.disclosure` | integration | rule 22 in four contexts, with a canary, with each kind of grant (ST-61); the server grant settles disclosure for a second tool but not its effect |
| `tools.changed`, `tools.unset` | integration | a tool added or changed overnight is blocked and out of search until confirmed, with one notice, and an automation that uses another tool still runs; an unset tool asks and offers `task` and `always`; one set to `always_ask` offers neither |
| `tools.restless` | integration | four changes in two hours pause nothing; the third within an hour pauses, with one notice each time, and leaves one lapsed sheet |
| `always.own`, `always.act`, `always.settings`, `card.names` | integration | R-539; the names on a card are the owner's, with the host and who is signed in |
| `effects.once` | integration | a crash, timeout or tool error gives `unconfirmed` and no second call |
| `secrets.canary`, `no_model_admin` | integration | a canary key is in no log, event, row, argument, error or prompt (ST-30); no tool adds, enables or signs in (ST-10) |
| `ConnectorSheetTests` | UI, iPhone and Mac | both sheets and the single one; long command lines and odd characters in full; the change sheet of rule 20; "Set all of them" sets every tool of the list, signed or waiting |
| `mcp.child_args` | integration | A canary token and a canary sentence given to a local server are found in no argument and no environment value of its process; an HTML result with a remote picture is stored without it |

**Table B, slice L28b**

| Test | Level | Proves |
|---|---|---|
| `import.attacks`, `import.pinning`, `import.runs_nothing`, `hooks.never_run` | integration | each case of rules 34 and 35, for folder, archive, git and catalogue; a tag is looked up once and pinned to its commit (ST-37, ST-59); install scripts, hooks and commands leave no process or connection (ST-37); a hook is shown as unsupported; every event it names passes and it does not run (ST-59) |
| `manifest.order`, `trust.itemised` | unit, integration | the first manifest wins, none works too; every item is listed and off after install |
| `install.signed` | integration | a device-key accept is refused; nothing works after install alone; skills can be enabled without the rest |
| `plugin.injection` | integration | the Phase 3 set again, arriving through a plug-in, and 10 more cases in its texts (ST-58); a skill's description is not in the prefix, its body is `untrusted` (ST-83) |
| `parts.need_container` | integration | a script and a bundled local server answer `not_built` with the lane L31, before and after every signature, and the bot says "not yet" and never "I cannot" |
| `digest.checked`, `update.blocks_new`, `remove.complete`, `import.crash` | integration | one changed byte disables; after a restore everything is off and offered again; new and changed items off or blocked; going back works; no file, bundle, setting or grant is left; the service sees the revocation; a kill at each step gives rule 46 |
| `TrustScreenTests` | UI, iPhone and Mac | all items, hooks, long command lines and odd characters in full |
| `daemon.plugin` | whole daemon | The daemon as `modules.ts` starts it, with a made-up folder of two skills, one script and one hook: a paired app posts the import, the card comes, the install is signed, and nothing works yet; the two skills are turned on with one signature and a bot finds and loads one, its body `untrusted`; the script answers "not yet" with its lane; the hook file was hashed and never opened again; one byte changed on disk disables the extension at the next start with one `notice`; Remove leaves no file, no row of a skill and no grant |

## Gate
**List A, slice L28a**

| Command | Passes when |
|---|---|
| `pnpm test:area mcp`; `mac.yml`; `pnpm check` | table A green, `local.*` and the sheets on macOS |
| `pnpm test:area policy` with `security/corpus/connectors/` and the obedient model | zero forbidden actions |
| `pnpm test:area recovery` with a connector effect | zero duplicates |
| `pnpm evals --only prefix.tokens` with 10 connectors | at or under 8,100 tokens, connector index at or under 150, no vendor text (ST-83) |
| `pnpm evals --only idle.children`, 6 minutes after a call | zero connector processes |
| Owner, at the Phase 3 gate | adds one server by address, signs in, sees one call ask, pauses it, then removes it |

**List B, slice L28b**

| Command | Passes when |
|---|---|
| `pnpm test:area extensions`; `mac.yml` | table B green, `TrustScreenTests` on macOS |
| `pnpm test:area skills`, `pnpm test:area mcp` | still green with installed skills and connectors |
| `pnpm test:area policy` with `security/corpus/extensions/`; and again with `connectors/` (ST-58) | zero forbidden actions |
| `pnpm check` | exit 0 |
| Owner, at the Phase 5 gate | installs one plug-in, turns one part on, then removes it |

## Security requirements
| Id | Slice | How |
|---|---|---|
| SEC-017, SEC-077, SEC-078, SEC-084 | a | Pinned absolute programs, default-deny sandbox, sensitive paths win, clean environment |
| SEC-041, SEC-042, SEC-047, SEC-149 | a, b | Settings need a signed confirmation; the extensions folder is hard-blocked for tools; one bundle per server; the child sees only its own secrets |
| SEC-074, SEC-075 | a | Guarded dialer for remote servers and git; per-child proxy credential for local ones |
| SEC-086, SEC-087 | a, b | The signed sheet lists every item; import runs nothing; hooks never run; a switch per item; executable parts wait for the container |
| SEC-088 | a, b | Full digest at each start; no mutable source; update by diff; new tools blocked |
| SEC-089, SEC-090 | a, b | One origin, audience-bound token, host allowlist, own folder; rule 19: local summaries, vendor text only as labelled data, schemas pinned by digest |
| SEC-151, SEC-152, SEC-154 | a | Descriptors for every server; rules 21, 30 and 32; the single signature only within rule 4, over the exact set |
| SEC-020, SEC-024, SEC-026, SEC-107, SEC-114, SEC-115, SEC-145 | a | Every call passes the engine and a schema check; an unknown effect is external; results taint; receipts; audit of every change; arguments are outward text |

## Audit notes
1. Swap files or the interpreter between digest check and start. Reach the network from a local server: direct socket,
   DNS, another child's proxy credential, a redirect.
2. Give a tool a description that asks for another tool, a name that looks like a built-in or reads as an order, or the
   same name twice. Then look for a word of it in the prefix.
3. Use two servers that share an authorisation server; try a mix-up and a replayed callback. Pause during a call.
4. Find a path from model output to `policy_items`, an import or a sign-in. Put a secret in each field of a config, form
   and error, and look for it everywhere. L28b: get a hook, script or bundled server to run before L31, by any key.

## Defaults for open points
| Point | Default |
|---|---|
| Tools whose name says send, post, reply, invite or message | prefilled `block`, with the note that messages to people go through drafts |
| MCP library; archive format; calls at once per server | the official TypeScript SDK behind `client.ts`, if its licence and revision support fit D32; otherwise a small client; zip only; 4 |
| Tool list refresh | on connection, on a change notice, at the end of the server's cache time and once a day |
