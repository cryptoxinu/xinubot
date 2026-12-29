# L36. Connections

| | |
|---|---|
| Phase | L36a: 2. L36b and L36c: 3 |
| Size | L36a: L. L36b: S. L36c: S |
| Needs | L36a: E5, L09b, L11, L35a. L36b: L28a, L36a. L36c: L07, L36a |
| Unblocks | L36a: L20a, L36b, L37, and every connector lane of Phase 3. L36b: L33 |
| Branch | `lane/L36a-connections`, `lane/L36b-directory`, `lane/L36c-cloud-files` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner connects mail, calendars, chat, files, Apple data, model providers and any other service from one screen,
**Connections**, in both apps: pick the service, pick Work or Personal, sign in on the service's own page, see
"Connected" with proof. Every connector registers one descriptor; the screen, the sign-in flow, renewal, health,
catch-up and removal are built once here and never again for each connector (R-098). L36b adds the shipped directory of
official MCP servers that were checked to work, so a service is found by name and never by address (R-099).

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L36a, connections | 2 | E5, L09b, L11, L35a | 1 to 30, 41 to 51 | group A | table A | list A |
| L36b, directory | 3 | L28a, L36a | 31 to 40 | group B | table B | list B |
| L36c, cloud files: read | 3 | L07, L36a | 52 to 56 | group C | table C | list C |
| L36d, from a sentence | 2 | L36a | 57 to 60 | group D | table D | list D |

## Read first
- `08-rulings.md` rules R-005, R-018, R-020 to R-029, R-061, R-065, R-095 to R-101, R-105, R-110, R-114, R-115, R-118,
  R-120, R-124, R-126.
- `07-contracts.md` section 2: `accounts`, `client_ops`, `cursors`, `policy_items`, `automations`; section 3:
  `connection.changed`, `health.changed`; section 4: "Transient routes", `GET /setup`, the `/accounts`, `/policy`,
  `/secrets` and `/cards` routes; section 5: `sign_in`, `notice`; section 7: `Connector`, `ConnectionView`,
  `DaemonModule`, `registerSystemJob`; section 8: the `secret_` operations, "Secret names"; sections 9, 11, 12.
- `04-security.md` SEC-041, SEC-047, SEC-075, SEC-086, SEC-088, SEC-090, SEC-110, SEC-125, SEC-142, SEC-145, SEC-149 to
  SEC-154, SEC-156, SEC-170, SEC-171; section 5.2, the row "Connector needs sign-in again"; tests ST-10, ST-30, ST-58,
  ST-61, ST-62, ST-65, ST-66, ST-77, ST-78, ST-79.
- `06-verification.md` sections 4.9 and 6, and S11. `03-decisions.md` D20, D25, D26, D32, D37.
- "Interfaces" of L09 (`CardModule`, `CardPart`, `SystemAction`, `CardHarness`, rule 35 for the secure form, the screen
  "Set up"), L11 (spaces, `bot_permission`), L35 (`KeyVault`, `LinkOpener.consent`, the parity test and its one listener
  file); for L36b, L28 (`stageServer`, `ToolsSheet`, a connector's `policy_items`, rules 4, 16 and 32) and L16
  (`EgressProxy`).
- `spike-results/E5.md`: the redirect each provider accepted, whether scopes and `iss` come back, and whether one
  registration serves several accounts.

## What is there already
Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This part is for L36b, L36c and L36d; L36a is in work on its own branch and is not merged.

| Fact | Where | What follows |
|---|---|---|
| L36a is not merged. Its branch holds the registry, the flow, the suites, the guides and the cards | `daemon/src/connections/` on the branch of L36a | The three slices start after its merge and read its code then. None copies a file of it, and none names a function of it that the merged code does not have |
| The card `sign_in` is built and names an account: `{ accountId, reason }` | `proto/schema/cards.json` | It cannot offer a service that has no row yet. The offer of rule 58 is a `notice` with the built action `open` |
| The tool `sign_in` of the schema is `sign_in(account)` for an account of a site that exists | `proto/schema/tools.json` (lane L17) | It starts no connection. The tool `connections` of rule 57 is another one and is added by L36d |
| A tool answers what it cannot do in a typed way: `Unsupported` with `needs_you`, `not_allowed`, `not_built`, `no_route` | `daemon/src/tools/types.ts`, `executor.ts` | A guard of rule 4 that would refuse is told by `offer` as `needs_you` with the guard's sentence, before any card |
| A question about an account is answered by the tool that reads its kind, and an account that waits says so | `daemon/src/web/accounts.ts` (`registerAccountTool`, `accountAnswer`) | `connections.state` reads the same rows and says the same words. It is not a second way to read what an account holds |
| A download enters a workspace only through `Workspace.place(runId, { quarantine }, name)`, with its record of origin and labels | `daemon/src/engine/workspace.ts` | Rule 55 is right as it stands. `CloudFiles.download` writes into the quarantine of the data root and nowhere else |
| Outside requests of the daemon go through the guarded dialer, and a page is asked whether it may be read | `daemon/src/web/` (`guardedDialer`, `fetchPage`, `robots`) | The probe at connect (rule 38) and the fetch of the published document (rule 37) use that dialer. Neither is a page read for its content, so `robots` is not asked |
| The MCP client is not merged (L28a) | no `daemon/src/mcp/` | L36b waits for `stageServer` and `ToolsSheet`. Until then a directory entry of kind `oauth` is listed and answers "not yet" with its lane (R-339) |

## What only the owner can give
| What | When | Without it |
|---|---|---|
| The names of the few services the directory starts with (rule 31) | When L36b starts. One sentence: "I use these" | The desk chooses, and each entry is marked as not tried (R-587) |
| A test account at each of them, for `pnpm directory:record`. A maintainer's own, never his real one | Before an entry is recorded | The entry has no tools and no day, and takes L28a's two signatures (R-587) |
| The public address where the project's client document is published (rule 37) | Before the first entry with `metadata_document` | Those entries use `dynamic` where the server offers it, otherwise they are `closed` with the reason |
| Google's review of the read scope for files, asked for by the one who owns the app registration (E5) | Before L36c is checked live | Rule 52's second way: only files he picked are searched, and the screen says so. Recommended as the start in any case: it needs no review and shows nothing he did not pick |
| L36d: nothing | | |

## In scope
- **L36a.** The descriptor registry and its build check; the `oauth` module and the account routes; the Connections
  screen and connect flow in `XinuFeatures`, for iPhone and Mac; the guide runner with the guides for both suites
  (R-146) and Slack; the roots of the suites; identity claim, proof, health, renewal, catch-up, pause, remove and
  revoke; the one "needs you" card; the row `accounts` of "Set up"; descriptors for model providers (key); the fake
  authorisation server.
- **L36b.** `directory.json` with its tools and probe, search by name, one-tap connect, the client metadata document.
- **L36c.** The part "Files" of both suites, read only: search, facts, who can open a file, download. L45c adds
  writing to sheets, and L47a searches through it.
- **L36d.** The tool `connections`: a bot that hears "connect my work mail" offers the service on a card, and
  answers "is my calendar connected?" from the rows. The taps, the guards and the sign-in stay those of L36a (R-521).

## Out of scope
| Not here | Owner |
|---|---|
| What a connector reads, sends or triggers on; its scopes; its descriptor's content | L20a, L20b, L21, L22, L23, L37 |
| The MCP client, tool rules, the two-signature flow for a pasted server, local servers | L28a |
| Site accounts and stored passwords (they register a descriptor with `signIn: 'live_view'`) | L17, L18 |
| The secure form, the card framework, the seams, the signer; the screen "Set up"; purging what a connection read | L09, L35; L09b; L12 |

## Interfaces
No table, event, route, card kind or signed body is added. What the routes of 07 section 4 carry is fixed here.
L36d adds the tool `connections` (`state`, `offer`) and the field `opens` of the `notice` card, with the place
`connection_sheet`, the service and the space (07 section 13.25).

```ts
// daemon/src/connections/registry.ts (L36a). A connector kind without a descriptor fails `pnpm check`.
interface ConnectionDescriptor {
  id: string; name: string; aliases?: string[]; suite?: string;     // 'google_mail', 'Mail'; suite: its Suite
  group: 'mail' | 'calendar' | 'chat' | 'files' | 'apple' | 'models' | 'other';  accountKind: string;
  route: 'built_in' | 'mcp' | 'plug_in' | 'browser';   // R-099, first that works
  signIn: 'oauth' | 'key' | 'code' | 'mac_permission' | 'live_view' | 'none';       // none: a server without sign-in
  redirect?: 'app_scheme' | 'loopback';  registration?: string;     // oauth only; id of the SetupGuide, 'google'
  can: { reads: string[]; asks: string[] };            // owner's words: 'Read and search mail', 'Send mail'
  signInLasts?: SignInLasts;  keyPage?: string;        // signIn 'key': the page that makes the key
  entries?: { name: string; label: string; secret: boolean; default?: string; optional?: boolean }[];   // 'key' fields
  oauth?(a: Account, use: 'read' | 'read_write'): OAuthRequest;
  granted?(a: Account, c: Credentials, scopes: string[] | null, use: 'read' | 'read_write'):          // rule 43. use:
    Promise<'yes' | 'no' | 'unknown'>;                 // what was asked for this part in this sign-in
  identity?(a: Account, c: Credentials): Promise<Identity | null>;     // null: the service names no account
  proof(a: Account, c: Credentials): Promise<Proof & { keep?(t: Tx): void }>;      // keep: rule 49
  health(a: Account, c: Credentials): Promise<ConnectionReason | null>;          // one cheap read; null is healthy
  catchUp?(a: Account): Promise<void>;                 // resume from `cursors`; called on every return to ok
  ownStep?(a: Account, c: Credentials, step: number): Promise<{ url?: string; missing?: string }>;      // L37a
  revoke?(a: Account, c: LastCredentials): Promise<void>;    // end the access at the service, by the refresh token
  stop?(a: Account, reason: string): Promise<void>;  forget?(a: Account): Promise<void>;     // before a pause answers;
                                                       // when the row goes. choices: chats the owner may list
  choices?(a: Account): Promise<{ id: string; title: string; kind: string }[]>;
  otherPerson?(t: Tx, a: Account): void;               // it may be another person's now: what was allowed for it alone ends
  removeBy?: string }                                  // words: where the owner ends the access by hand
// What is being tried, or what is in force. A descriptor never picks a bundle itself.
interface Credentials { token(): Promise<string>; entry(name: string): string | undefined;
  signal?: AbortSignal }                               // ends with a pause or a removal; goes with every request
interface LastCredentials extends Credentials { refresh(): string | undefined }     // an access token may have ended
type SignInLasts = { days: number; counted: 'from_sign_in' | 'from_last_renewal' };      // the second moves at rotation
// A suite ('google', 'microsoft'): one entry, one consent, one bundle, registered here (rule 50). A part's descriptor
// names it in `suite` and gives `oauth`, `granted`, `proof`, `health`; the rest is the suite's. L20a, L21: their parts.
interface Suite { id: string; name: string; aliases?: string[]; registration?: string;
  redirect: 'app_scheme' | 'loopback'; signInLasts?: SignInLasts; removeBy: string;
  identity(a: Account, c: Credentials): Promise<Identity>;  revoke?(a: Account, c: LastCredentials): Promise<void>;
  note?: string; workNote?: string }                   // said before the first account; before the first one at work
interface Identity { service: string; tenant?: string; principal: string;     // hashed into accounts.identity_key;
  shown: string; managed?: boolean; organisation?: string }      // key service: server and login. managed: if known
interface Proof { account: string; item: string }      // plain text for the owner; not stored, never sent to a model
interface SetupGuide { id: string; name: string; ownedBy: 'personal_account' | 'organisation'; minutes: number;
  place: string; steps: SetupStep[];                   // place: "Google's developer console"
  triesFirst?: true }                                  // its values are tried before each sign-in, too (Slack)
type SetupStep = { say: string } & (
  | { kind: 'open'; url: string }                      // a page of the service, in the system browser; url or run
  | { kind: 'copy'; value: string }                    // 'own': the descriptor's ownStep answers. copy: to paste there
  | { kind: 'enter'; entry: string; secret: boolean; fromFile?: 'google_client_json' }     // into the secure form
  | { kind: 'check'; run: 'registration' | 'reachable' | 'own' } | { kind: 'sign'; key: string }     // rule 14
  | { kind: 'admin'; request: string });               // a message to copy and send to an administrator
type SignInFailure = 'expired' | 'revoked' | 'denied_by_owner' | 'more_access_needed' | 'client_not_accepted'
  | 'issuer_changed' | 'server_unreachable' | 'key_missing' | 'key_rejected' | 'not_supported';      // L28a uses these
type ConnectionReason = SignInFailure | 'admin_must_approve' | 'already_connected' | 'setup_incomplete'
  | 'restore_not_proven' | 'drill_overdue' | 'host_permission';
function registerConnection(d: ConnectionDescriptor): void;  function registerSuite(s: Suite): void;   // in `wire`
function registerConnectionSource(kind: string, s: { list(): ConnectionDescriptor[];           // offered: the directory
  get(a: Account): Promise<ConnectionDescriptor | null> }): void;      // of a row that exists: L28a, rule 1
function registerGuide(g: SetupGuide): void;  function registerConnectGuard(name: string, g: ConnectGuard): void;
function reportFailure(accountId: string, reason: ConnectionReason, detail?: string, slot?: number): void;   // a connector's only way
// `siteConnections`, for the browser (L17, L18a). The last two write in the transaction of whoever calls, with the end of the
// sign-in and of its card, and wait for nothing. `signedIn`: `from` is the `binding` at the beginning; it writes only on that
// one and for its own person, and gives the one that stands after it (risen without a name), or null for an account that is
// another one since. `rejected` and `expired` both leave the row at `needs_sign_in`.
interface SiteConnections { owns(account: string, who: SiteIdentity): boolean | null;   // null: nobody signed in there yet
  signedIn(t: Tx, account: string, who: SiteIdentity | null, from: number): number | null;
  reportFailure(t: Tx, account: string, reason: 'expired' | 'rejected', detail?: string): void }
type ConnectGuard = (space: string, d: ConnectionDescriptor) => ConnectionReason | null;
// daemon/src/connections/oauth.ts
interface OAuthRequest { use?: 'read' | 'read_write'; scopes?: string[]; issuer?: string; resource?: string;
  issAdvertised?: boolean;                             // the server says that it sends `iss` (rule 7)
  client?: { kind: 'metadata_document'; url: string } | { kind: 'dynamic' } | { kind: 'own_app' } }  // else the guide's
type Redirect = { kind: 'app_scheme' } | { kind: 'loopback'; port: number };     // reserved by the app before `start`
interface OAuthStart { url: string; state: string; expiresAt: number; show: 'open' | 'code' }    // code: L37b
type Choice = 'move' | 'keep' | 'cancel';  type SignInAnswer = { status: 'connected'; proof: Proof } | {
  status: 'pending_identity'; choiceId: string; why: 'space' | 'other_account'; shown: string; until: number;
  choices: Choice[] };                                 // choiceId: 16 random bytes, rule 47
interface OAuth { start(accountId: string, q: OAuthRequest, r: Redirect): Promise<OAuthStart>;
  finish(accountId: string, r: { state: string; code: string; iss?: string } | { state: string; error: string }
    | { choiceId: string; choice: Choice }): Promise<SignInAnswer>;
  token(accountId: string): Promise<string>;  credentials(accountId: string): Promise<Credentials> }     // in force
// The bundle connector.<account id>, and the entry `oauth` of mcp.<server id>. Only the slot that the row names counts.
interface Bundle { registration?: Record<string, string>; entered?: Record<string, string>;   // entered: not tried yet
  slots: Record<number, { tokens?: JsonObject; entries?: Record<string, string> }> }
// accounts.config.connection (no secrets). State, pause flag, identity key, binding and generation are columns.
interface ConnectionState { service: string; inForce: number;       // number of the slot in force; 0: never connected
  reason?: ConnectionReason; shown?: string; guide?: string; setupStep?: number; since: number;
  deadlines: { kind: 'sign_in' | 'grant'; at: number }[]; lastSync?: number; lastCheck?: number;
  suite?: string;                                      // on a part's row: the id of its row of kind `suite`
  localOnly?: true;                                    // on a `removing` row: rule 24 without the service, R-141
  slotsUnknown?: true;                                 // set by a rollback without a note: no slot is cleaned, R-141
  left?: number }                                      // since when the service may list a sign-in that failed, rule 49
interface ServiceView { id: string; name: string; aliases: string[]; group: string; route: string;      // beside 07's
  setup: 'none' | 'once' | 'done'; minutes?: number; place?: string; signInLasts?: number;      // ConnectionView
  available: boolean; note?: string; workNote?: string }
// daemon/src/connections/directory.ts (L36b). directory.json is an array of these, shipped inside the signed build.
interface DirectoryEntry { id: string; name: string; aliases: string[]; group: string; origin: string; path: string;
  kind: 'oauth' | 'key' | 'closed'; issuer?: string; issAdvertised?: boolean;                    // issuer: oauth only
  registration?: 'metadata_document' | 'dynamic' | 'own_app'; guide?: SetupGuide; signInLasts?: SignInLasts;
  tools: { name: string; toolDigest: string; summary: string; description: string; schema: JSONSchema;   // our words
    effect: 'read' | 'external_effect'; readsPrivate: boolean }[];
  source: string; recorded: string; note?: string }    // source: the vendor's own page; recorded: a date
```

**Module** (R-101): `{ name: 'connections', core: false }`. It provides the port `connections` (`OAuth`, the views, the
row of "Set up"). It requires L08's helper client, L11's spaces, L06's policy engine and L03's action states; L19a's
holds and L09b's `setupRows` are optional until those lanes exist. `work` repairs rows first (rules 24, 26 and 49), then
renews, then checks health. L36b adds no module of its own.

| Route of 07 | Body and answer fixed here |
|---|---|
| `GET /accounts` | `{accounts: ConnectionView[], services: ServiceView[]}`. `services` is every descriptor and, from L36b, every directory entry. The apps search it locally. With `choices=<account id>` it adds that descriptor's `choices`, at most 200, as plain text for the owner only |
| `POST /accounts` | `{clientOpId, service, space, label?, parts?, suite?, definition?}`. `service` is a descriptor or a suite; `definition` is L28a's, for a server added by address or by a plug-in; `parts` are the parts switched on (all by default); `suite` is the id of an existing suite row, to add one part. Creates the rows as `needs_sign_in`; answers them and `next` as in `ConnectionView`. For a server added by address the first is `signature` (L28a's sheet) |
| `POST /accounts/{id}/oauth/start` | `{clientOpId, redirect: Redirect, use?}`; answers `OAuthStart`. A later start for the same account ends the earlier one |
| `/oauth/finish` | `{clientOpId, state}` with `code` and `iss?` or with `error`, or `{clientOpId, choiceId, choice}`; answers `SignInAnswer`, or an error with `details.reason` |
| `/reauth` | `{clientOpId, mode: 'check' \| 'sign_in', use?, redirect?}`. `check` tries values just entered (rule 12), else runs `health` and `proof` now; it answers `SignInAnswer`. `sign_in` answers `OAuthStart` |
| `POST /secrets/{name}` | For `connector.<account id>`: one entry of a guide or one key, as `{entry, value}`. It lands under `entered` and changes nothing else in the bundle. L36a adds the name kind to L09's list |
| `DELETE /accounts/{id}`; `POST /accounts/{id}/pause`; `POST /policy/pending`, `/policy/confirm` | Remove starts rule 24 and answers at once. Pause: `{clientOpId}`, for a suite, a part or any other row (rule 25), safe to repeat. Resume: `thing_setting` with key `connection.<account id>.paused` set to false. Which bots may use it: L11's `bot_permission` |

**The word on a row** is derived in code at each read, first match, and no phase is stored: `removing` from `state`;
`paused` from the flag of the row or of its suite; `working` when `state` is `ok` ("Catching up" while rule 23 runs);
`needs_you` when it is `needs_sign_in` and `inForce` is above 0; `not_finished` when `inForce` is 0.
A sign-in under way is an **attempt**: it lives in memory beside the row, for 10 minutes, and shows as `next` and as a
deadline. After a restore every account that was `ok`, a model provider's too, is `needs_sign_in`, since no secret is in
a backup (L34, rule 24): a finished sign-in or a new key sets it back to `ok`, and that route is this lane's.
A connection that works keeps its word and keeps working while its owner signs in again.

**Words the owner sees.** `{s}` is the service, `{a}` the account as shown. One sentence, and one button unless a choice
is asked. No code, address, scope name or file name appears in any of them.

| Step or reason | Sentence | Button |
|---|---|---|
| Service sheet; suite sheet | "Xinu Bot will read {reads}. It asks you before it {asks}." For example "your mail and calendar" and "sends mail or changes your calendar". On a connection that works: "Xinu Bot reads {reads}.", with the same second sentence. In a suite each part is a word to tap, on; the second sentence follows what is on | "Connect for Work", "Connect for Personal" |
| Sheet, before the first tap, when it applies | "{s} needs about {minutes} minutes of set-up once, in {place}. After that, connecting is one sign-in." "{s} asks you to sign in again about every {days} days." Before the first Google account: "Google will warn that it has not checked this app. That is expected, because the app is your own. Press “Advanced”, then “Go to Xinu Bot”." | "Start setup" |
| Before the first account at work, where the suite has a `workNote` | "For a work account your administrator will probably have to allow this first." | "Continue", "Copy request", "Cancel" |
| The window was closed and no answer came | "The sign-in was not finished." | "Try again", "My organisation did not allow it", "Not now" |
| Works | "{parts that work} work. Last looked at {time}." For example "Mail and calendar work." | "Check now" |
| A sign-in that failed may be left at the service (rule 49) | Beside the state: "An unfinished sign-in may still be listed at {s}. Ending it there can end this connection too." After the tap, in the place of the button: "{removeBy}." | "Where to find it", small |
| Guide step | "Step {n} of {m}. {say}", where {say} is first what the owner sees and then the one thing to press, with the names on the page in quotation marks, and, when checked, "Done". For an administrator: "Your administrator has to allow this. Send them this request." | "Open {s}", "Paste", "Choose file", "Check", "Copy request" |
| Part not allowed, or not certain | "{s} did not allow {part}. The rest works." On a repeat: "{s} did not allow {part} this time. Nothing was changed." "Xinu Bot could not tell whether {s} allows {part}. {part} stays off." | "Allow at {s}", "Check again" |
| A new part; a part removed | "{s} can do {part} too." "{part} removed. {s} still lists that access until you remove the whole connection." | "Add {part}"; none |
| Removed, where something was read | "Removed." "What your bots read at {s} is still here: in talks, notes and memory." For a part the sentence above stands first. The sheet to sign: "Delete everything read from {a}?" "What goes: Everything that was read through it, and what your bots made of that." "Stays: What you wrote yourself." | "Done"; "Also delete what it read" |
| Pause and resume | The row says "Paused" at once. "Resuming lets Xinu Bot read {s} again." | "Pause"; "Resume" (Face ID or Touch ID) |
| Choice of space (or the reverse) | "{a} looks like a work account. Where should it go?" Taken: "{a} is already connected in Personal. Moving it to Work ends that connection and what its bots may do." | "Move to Work", "Keep in Personal", "Cancel" |
| Choice: other account | "That was {b}. This connection is {a}, and it stays as it is." | "Add {b}", "Keep only {a}", "Use another account", "Cancel". Elsewhere: "Choose on your {device}." |
| `expired`, `revoked` | "{s} signed Xinu Bot out. Sign in to carry on." Ahead of time: "{s} will ask you to sign in again on {day}. Do it now to avoid a gap." `revoked`: "Access to {s} was removed at {s}. Sign in to connect again." | "Sign in" |
| `denied_by_owner`; `more_access_needed` | "You cancelled. Nothing was changed." "{s} needs one more permission before Xinu Bot {asks}." | "Try again"; "Allow at {s}" |
| `admin_must_approve` | "Your organisation has to allow Xinu Bot first. Waiting for your administrator." | "Copy request", "Try again", "Connect without {part}" |
| `already_connected`; `setup_incomplete` | "{a} is already connected here." "{s} only accepts that setup for {first}. This account needs its own, once." | "Show it"; "Start setup" |
| `client_not_accepted`; `not_supported`; `issuer_changed`; `server_unreachable` | "{s} did not accept Xinu Bot. Nothing was connected." "{s} cannot be connected from here yet." "{s} changed where it signs people in. Xinu Bot stopped until you have looked." "{s} has not answered since {time}. Xinu Bot keeps trying." | "See why"; none; "Review"; "Try now" |
| `key_missing`, `key_rejected` | "{s} needs a key.", or with `entries` "{s} needs your app password.", or "{s} did not accept that key." With `entries`: each label over its field, and "{s} did not accept these." When a key still works: "The old one stays in use." | "Paste key", "Get a key", "Connect" |
| `restore_not_proven`; `drill_overdue`; `host_permission` | "Finish the backup step first. Then connect your accounts." "Test your backup once, then add more accounts. Nothing on your Mac is replaced by the test." "Click Grant once in Xinu Host, at the Mac." | "Open Backup"; "Open Backup"; "Show me" |
| Connected; half-finished | "Connected. {a}. Latest: {item}." "Not finished. Nothing is connected yet." After the 10 minutes: "That took too long, so Xinu Bot did not use it." | "Done"; "Continue", "Remove" |
| Other device; no listener (rule 9); removing; many at once | "Finished on your {device}." "Another app on this phone is in the way of the answer from {s}. Close your other apps, then try again." "Removing. Ending access at {s}." then "Removed.", or "Xinu Bot has forgotten {s}. To end it at {s} too: {removeBy}." "{n} connections need you." | none; "Try again"; "Open {s}"; "Open" |

## Behaviour
**L36a**

| # | Rule |
|---|---|
| 1 | **Registry.** `registerConnection` is the only way a service reaches the screen. `pnpm check` fails when a registered `Connector` kind, an `accounts.kind` in use or a directory entry has no descriptor, or when a descriptor lacks `proof` or `health`, or lacks `identity` and `removeBy` without naming a suite that has them, or signs in by `oauth` without `granted`, whether it is a part or stands alone, or names in `extra` anything that the sign-in itself says in the address of the consent (scope, `state`, the PKCE method and the like; at run time such a name is left out). A part whose suite no lane registered, and a suite without a part, fail it too and stop the start by name at the end of `wire`. Ids are unique. An id that a source offers is `<kind>.<name>`, such as `mcp.wiki`, and a built-in one has no dot, so an entry from outside never leads to a service of ours. One without that form, a second one with the same id, and one of the group `models`, which only a built-in descriptor may have, are not shown and fail `pnpm check`. **Connections of kind `mcp`** have one fixed resolver, `registerConnectionSource('mcp', …)`, registered in `wire`: it answers a descriptor for a directory entry, and for a connected server from the pinned `definition` of its own row, which is read as data when asked and never at registration (R-101, R-137). |
| 2 | **The screen.** One list in both apps, built from `GET /accounts`: "Connected" (one row for each account: name, space, state in words, last sync), then services by group. A row opens: state, last sync, which bots may use it, what they may do (`can`), and "Check now", "Sign in again", "Pause" or "Resume", "Remove". Nothing else is offered. "Check now" is `/reauth` with `check`; pulling the list down, or the page's Refresh button on the Mac, does so for each row, one at a time for each service. A mail address goes on in the next line only after “@” or before a dot (`Text(address:)`), as half a word reads as another address. |
| 3 | **Three taps.** Service, then "Connect for Work" or "Connect for Personal", then at most one more of Xinu Bot's own controls (paste a key, a choice of rule 47, or the signed sheet of rule 34). The second tap creates the row and starts sign-in in one request pair. "Done" at the end is not counted here, and the first account at work of a suite with a `workNote` takes one tap more: its row is made by "Continue". A service with `setup: 'once'` says so on its sheet before anything starts. |
| 4 | **Guards.** Before a row is created every guard runs. `restore_not_proven` (SEC-124, SEC-150): until L34 (its part 5) registers the guard named `restore`, every connect that reaches a real outside account is refused outside a test build. That guard is L34's `mayConnect()`: it passes when one backup set exists, the owner has retyped part of the recovery key and the automatic light test has passed on that set, and it answers `drill_overdue` for a further account once 7 days have passed without a first drill (L34 rule 40). This lane holds no rule of its own on it. The guards run again inside the transaction of rule 49 whenever it would claim an identity that no row held, so an unfinished row and a switch of account cannot pass a date that has gone by; a refusal there drops the new access and answers `conflict` with the reason. Signing in again as the same identity, a Move (it replaces one) and adding a part are not a further account. A descriptor of group `models` is never held back. A refusal is `conflict` with `details.reason`, and nothing is stored. |
| 5 | **Start.** The app reserves its way back first: its callback scheme, or a listener that is already open (rule 9), and names it in `redirect`. `/oauth/start` checks it against the descriptor, builds the address with it, and creates the PKCE verifier (S256) and `state` in memory, valid 10 minutes, one use. A second start for the same account, from any device, ends the first. A start is refused while the row is `removing`. |
| 6 | **Consent.** The app opens the address with `LinkOpener.consent` on iPhone or Mac and never in an embedded web view. It reads only the code, `state`, `iss` or the error from the answer and posts them; it writes none of them to disk or a log. **A window that closes without an answer** is not a cancel: some errors stay on the service's own page. The app says that the sign-in was not finished, and the owner says whether the organisation refused (`error: 'admin_consent_required'`, rule 16) or leaves (`error: 'closed'`, which ends the attempt, gives no reason and is answered `conflict`). A sign-in that repairs names its account in `login_hint` and asks which account to use, so a browser that is signed in with another one does not answer for the owner. |
| 7 | **Finish.** A wrong, old or repeated `state` is refused and nothing is stored. When `iss` came back it must equal the pinned issuer exactly before the code is used; when it is missing, the answer is refused only if the server advertised that it sends one. `xinud` exchanges the code, then runs `identity`, `granted` and `proof` with the new credentials in memory, and only then rules 10 and 49. The first valid finish wins; a later one answers `conflict` and the app shows "Finished on your {device}". |
| 8 | **Proof.** `proof` reads the account's name and one item (the newest subject, event title or channel name), cut to 80 characters of plain text. It goes into the answer of the request only. It is in no row, event, log or prompt. When it fails, the new credentials are not put in force; "Connected" is never shown without it. |
| 9 | **Redirects.** `app_scheme`: the callback scheme of the app. `loopback`: a listener inside the app on `127.0.0.1`, on the first free of three fixed ports, opened before `start` and closed after one `GET` with the expected `state`, whose answer is a page that returns to the app, or with the consent session. If no port is free, or the platform refuses, no start is made and the owner reads that another app is in the way. A phone may put the app to sleep while the owner looks for a code elsewhere: the app asks for time in the background, and when it comes back it listens again on the same port, with the same `state`. No private-network address is ever a redirect. |
| 10 | **Identity claim.** `accounts.identity_key` is an HMAC over service, tenant and principal, or over server and login for a key service. It is unique over all rows and spaces, and is written in the transaction of rule 49, so of two sign-ins at once one wins. An existing connection never changes its principal: another tenant, person, server or login is another identity and goes to rule 47. One already connected in the same space answers `already_connected` and shows that row. `shown` is for display only and is read again at each check, so a renamed account or a changed address stays the same connection. When `identity` answers null, as an MCP server may, the connection itself is the identity and the sheet says "{s} does not say which account this is". Every later sign-in then raises `accounts.binding`, of a suite and of each part of it, as actions and grants stand under the part: in the same transaction `EngineSignals.bindingChanged(t, account)` makes its waiting actions `superseded` and `Grants.suspendAccount(t, account)` its grants `suspended`, its tools go back to ask (L28 rule 32), and its automations need approval again, because their digest names the binding. |
| 11 | **Space.** When `managed` is true and the space is Personal, or false and the space is Work, the first sign-in asks once (rule 47). When the service does not say, nothing is asked. After a connection has worked, its space never changes. What others share into the account (a work calendar shared with a personal account) belongs to the connection's space; the connector offers it through `choices`, so the owner can leave it out. |
| 12 | **Key services.** One screen with one submit: by default one masked field (rule 35 of L09) and a link to `keyPage`, where a paste submits. A descriptor that needs more declares `entries`, each with its label, whether it is secret and a default (IMAP: `address`, `password` and sometimes `server`); secret entries go to the bundle, the others to `config`. The app posts them and calls `/reauth` with `check`, which tries them from `entered`: identity, proof, then rules 10 and 49. Refused values are deleted, the reason is `key_rejected`, and a key that works stays in use. With `signIn: 'none'` there is no sign-in step: after L28a's signature the registry runs `health` and `proof` at once, and the last part of rule 10 applies. |
| 13 | **Set up once.** A guide belongs to the owner of a registration: one personal account or one organisation. Its entries go through the secure form into the bundle and, once checked, under `registration`. `xinud` reads them with `secret_get` and writes the whole bundle with `system.secret_store`. No entry is shown again, in any app. |
| 14 | **Guide steps.** Each step says what the owner sees and names one thing to press. An `open` step without an address goes on at the page of the step before, and its button is "Done". `check` steps run by themselves and turn the step to "Done" or to one sentence that says what is missing. A `sign` step stages the `thing_setting` that its `key` names, opens the signing sheet, and is done once that item is in force; `next` is then `signature`. `fromFile` reads the client file the provider offers, posts its two values and shows neither. The step reached is kept in `setupStep` and shown in `ConnectionView.step`, so a guide begun on one device goes on at the same step on the other. |
| 15 | **One registration for several accounts.** The first registration is made in the way E5 found to serve both a personal and a work account, where one exists: for Google, one project whose client the owner's other accounts may use too. A later account of the same service tries each stored registration of that guide first, newest first, copied inside `xinud` from the other account's bundle, and its sheet then says nothing of set-up. When the service answers that the registration is not for this account, the reason is `setup_incomplete` and the guide starts for it. The owner is never asked to pick a registration. |
| 16 | **Administrator.** A service's refusal that names an administrator or a policy is `admin_must_approve`. The sheet offers a request to copy: the app's name, what it reads in plain words, and the page where it is allowed. The row stays "Needs you" with no repeat push. When a provider refuses the whole consent because an administrator blocks one part's scope, the sheet also offers "Connect without {part}": it starts the consent again without that part, and the part's row shows `admin_must_approve`. "Try again" signs in once more, for only that shows whether the administrator has allowed it: a check looks with the access that is there. |
| 17 | **Safe defaults.** A new connection asks for read access only. It may be used by the bots of its space that L11 permits for its group, and by no bot of the other space. Everything in `can.asks` goes through L06 and asks. No permission is chosen while connecting. More access is asked for at the first action that needs it, as `more_access_needed`. |
| 18 | **Renewal.** One system job renews each token 10 minutes before it ends, single-flight for each bundle. A rotated refresh token is stored in the slot it came from before the new access token is used. If the Keychain does not take it, it stays in memory, is stored again each minute until it is, and nothing renews meanwhile. If the daemon dies between the two, the account becomes `needs_sign_in`; a lost token is never guessed. Lifetimes run on the monotonic clock while the daemon runs. A failure of a slot that is not in force any more is ignored. A token the service refuses as expired is renewed once at once, whatever the Mac's clock says, before rule 19 applies; a wrong clock therefore costs one request and never a card. No renewal begins while the suite or the row is paused. |
| 19 | **Retry, then one card.** A connector reports every failure with `reportFailure` and never sets a state or makes a card itself. Only reads and checks are tried again, never a send. A network error or a 5xx answer is retried after 1, 5 and 15 minutes and then every 15 minutes for one hour; the row stays "Working" with the last sync time. After that, or at once for a refused token, the account is `needs_sign_in`, runs wait with `needs: sign_in`, automations that use it get the hold `account:<id>` through L19a, and no other account is tried. A thing at home (`isOftenOff`, R-631) may be without power for days: its silence never comes to that, and it is asked again every 15 minutes. A refusal reported within a minute after a renewal may be about the token before it: then the service is asked once, and its answer counts. The same holds for what was met with an access that is not in force any more (`slot`), and for a refused key of which nobody says when it was used (CHANGES 785). |
| 20 | **One card.** At most one open `sign_in` card for each connection; a second cause updates it. At most one push for each connection in 24 hours. A paused connection has no card. When more than two connections need the owner at once (after a restore, for one), their cards are withdrawn and one `notice` says how many, and opens the screen. A card opened while the phone has no way to the host says why nothing is there; its repair begins by itself with the first list that has the connection, and once. A connection that is gone is said to be gone. |
| 21 | **Sign-in that ends.** With `signInLasts` the daemon computes the end as a time: `sign_in`, from the sign-in, or `grant`, from the day the refresh token in force was issued, moved at each rotation. It is in `deadlines` on both apps and goes to L08's `Dates.register`. Three days before, the same single card appears with the "ahead of time" sentence. |
| 22 | **Health.** `health` runs after sign-in, on "Refresh", and every 6 hours for an account that no poll has touched. Each change emits `health.changed` with component `connection:<account id>`. Its sentence says what was met: a service that is silent "does not answer", and "sign in again" comes only after a refusal, or when nobody can tell after a restore (CHANGES 1236). `lastSync` is written by the connector's poll, at most once a minute. |
| 23 | **Catch-up.** On every return to `ok`, and on a resume of a row that is `ok`, the registry calls `catchUp`, which resumes from `cursors`. It ends the hold `account:<id>` of that one row and no other hold: an automation that the owner stopped, that a restore stopped or that needs a second account stays stopped. Waiting runs continue. The row says "Catching up" until it returns, then the time. Nothing of this happens while the row or its suite is paused. |
| 24 | **Remove.** The row becomes `removing` and `generation` rises: polls stop and `token()` refuses every caller but `revoke`. A renewal in flight is waited for, up to 5 seconds, and its answer goes to this worker alone, which revokes with the newest token and never puts it in force or in the bundle; an answer after that is dropped. `revoke` is tried at once and then after 1, 5 and 15 minutes and hourly for 24 hours. While the helper does not answer, the worker waits and reads the bundle again. Then `forget` is called, also when `revoke` is missing or never succeeded, the bundle is deleted with `system.secret_delete`, the `cursors` rows and the account row are deleted, and the owner reads "Removed", or the "not ended at the service" sentence when `revoke` is missing or never succeeded. **Only here** (R-141): a row marked `localOnly`, a part whose suite stays, and any row whose identity another row holds, whatever its state or space, are removed without `revoke` and without `forget`: the service would end access that still works. The worker looks this up again before every try of `revoke`. Removing never deletes what was read; the last screen offers "Also forget what it read", which opens L12's purge with `from:<account id>` for the account and for each of its parts. A row that never worked has no such screen, for nothing was read. Where another connection signs in as the same program, and nothing says that it is of another person, the service is not asked, because it could end that one too: `stays` says so before the yes, and a notice after it says where to end the rest (entry 802). It says the same of a service that has no `revoke` (entry 823). |
| 25 | **Pause is free, resume is signed.** `accounts.paused` is one flag on a suite and one on each part or other row. `POST /accounts/{id}/pause` needs only the authenticated device, sets that row's flag, raises its `generation`, and answers when `stop` has returned and running calls are cancelled. That wait is the route's `after`, so a repeated or second request waits for the same thing and never says "Paused" early; after a restart nothing of a paused row runs, so it returns at once. "Check now" is such a call: a pause ends its request, and no token and no entry is handed out after it. A part that is paused while the whole is checked is not asked. While the row or its suite is paused there is no poll, no tool call, no renewal and no send, every dispatch included; automations that use it get the hold `account:<id>`; the bundle stays. A send that the owner had approved and that has not begun is held (`EngineSignals.accountPaused`) and goes only by "Send now", also when the pause ends inside its undo time. One exception: a text already running in the helper cannot be called back and keeps its result. A mail or Slack send that had started without an answer is `unconfirmed`. Only the signed resume of that row, staged and confirmed through the policy routes with the approval key, clears its flag; it clears no other flag and sends nothing again. A consent, a check, a renewal and a catch-up never clear it: a sign-in on a paused row is stored, and the row stays paused. A sign-in that ran out during a long pause shows as "Needs you" after the resume. `issuer_changed` sets the flag by itself. If the last approving device is lost, a paused connection stays paused until a new device is enrolled; there is no other way to resume. |
| 26 | **Half-finished.** An attempt older than 10 minutes ends as in rule 47's last line. A row that never worked shows under "Not finished". There is one for each service and space: whoever starts again goes on with it, with the parts asked for now. It is removed with its bundle 7 days after somebody last went on with it. |
| 27 | **App closed mid-way.** The app keeps nothing of a sign-in on disk. On return it reads `GET /accounts` and offers "Continue", which starts again. |
| 28 | **Two devices.** Every change of a row, its step, its `next` or a deadline raises `rev` and emits `connection.changed` in the same transaction; a change of an attempt does so too. The other app then reads `GET /accounts` and shows it within 1 second (R-096). An app that sees a gap in `rev` reads again. |
| 29 | **Restore.** After a restore every account that was working is `needs_sign_in`, `paused` stays as it was, and `generation` rises (07). Rule 20 gives one `notice`. The identity claim holds: another account is rule 47. |
| 30 | **Models never connect.** No tool creates, signs in, pauses, resumes or removes a connection or a part, and no tool result can start a flow (SEC-086). A model sees only `id`, `service`, `space`, `label` and the state word. |
| 46 | **Generations.** Every attempt, exchange, check, renewal, catch-up and callback carries the `generation` of its row, of its suite, and of each part it asks for. Its result is written in a transaction that compares them; when one has changed, the result is dropped and its new credentials end as in rule 47. Two exceptions: a refreshed token is stored when `inForce` is still the slot it came from and the row is not `removing`, and one that arrives within 5 seconds of a removal goes to rule 24's worker. A renewal that a pause overtook is therefore kept, and starts nothing. |
| 47 | **A choice before anything changes.** First the identity is looked up over all rows. One that is connected in the same space answers `already_connected`, for a first sign-in and for "Sign in again" on another row alike, and so does "Sign in again" that shows an identity connected in the other space, with the space in its sentence: the new access is dropped and nothing changes. Then `finish` and `check` answer `pending_identity` in three cases, of which (a) and the Move of (c) arise only for an identity that no row holds. (a) `space`: a first sign-in whose account looks like the other space's (rule 11). Move changes the space of the row and connects; Keep connects where the owner picked. (b) `space`: a first sign-in with an identity already connected in the other space. Move brings it here as a new connection, with no grant, position or bot list of the old, by the transfer of rule 49, so that at every moment one of the two works; Keep leaves the one that exists and drops the new row. (c) `other_account`: "Sign in again", or a changed server or login, shows another identity. Move makes the new account a connection of its own in the same space, under the guard of rule 4; Keep ends the new access; the old connection stays as it was in both. The new credentials stay in memory, bound to the attempt, the device that began it and the generations, for 10 minutes. The answer carries a new `choiceId`, bound to all of these, which works once and takes a choice and nothing else; the `state` of the redirect was spent by the exchange and stays refused (rule 7). A sign-in through a guide's check gets one in the same way. The owner chooses on that device through `finish` with `choiceId` and `choice`; the other device shows "Choose on your {device}". After Cancel, 10 minutes, a restart or a new start, nothing has changed, and the new access is revoked where the service allows and dropped. Only a restart cannot revoke it: the access was in memory alone, so it stays at the service until it runs out or the owner ends it there. Access that belongs to an identity which is connected and working is only dropped, because ending it at the service would end the working one too. |
| 48 | **Transient routes.** For `oauth/start`, `oauth/finish`, `/reauth` and a guide's check, `client_ops` holds only the operation's state, account id and generation, written before any outside call. Address, code, `state`, verifier, proof item and the names shown in a choice are in no table, event, log or crash file. A repeat of an operation never runs it again: it answers the present state. When the answer to a finish was lost and the row works, the app looks for the row for 20 seconds, every half second, and then calls `check` for a fresh proof; when the exchange was cut off, the row is as before and the owner signs in again. |
| 49 | **New beside old.** New credentials never replace working ones before they have passed. Order: exchange or read `entered`; identity, `granted` and proof in memory, where what the proof read of the service stays too (`keep`), such as the tools of a connector: the transaction below writes it, and access that comes to nothing or becomes a connection of its own leaves nothing of it in this row; `system.secret_store` with the new slot beside the one in force; one transaction that compares generations, claims the identity, sets `inForce`, `state` and `deadlines`, clears the reason and raises `generation`; then the old slot is taken out. Store and transaction are one turn at the bundle, so nothing tidies it in between; when the row is gone or changed, the new slot goes and the new access is ended at the service. A failure at any step leaves the old slot in force. **Transfer** (Move of rule 47 (b)): the new slot is stored under this row first; then one transaction compares the generations of both rows, takes the identity from the old row, sets that row to `removing` and `localOnly` with its waiting work `superseded` and its grants `suspended`, and puts this row in force with the identity. After it the old bundle and row are deleted without `revoke` or `forget`, since the service would end the new access too. A pause of the old row that came meanwhile raises its generation, so the transaction changes nothing and the owner is asked again. A new slot takes a number above every one in the bundle. At start a slot that no row names is taken out of the bundle, except while the row, or its suite, is marked `slotsUnknown`; the transaction that puts a new sign-in in force clears that mark, and then the other slots go. A sign-in that would take away a part which works now is not put in force: the owner reads "Nothing was changed". **Whose access it is** decides whether a failed sign-in may end it at the service, since many services end all that a person gave with one of it. An identity that another row holds: it is dropped and not ended. An identity that is not known, because the service did not say or the row had changed by then: it is not ended while any connection to the same service has a slot in force. Then the log has one line, without a secret, and the page of each of those connections says for 30 days what may still be listed at the service and where to end it; a sign-in that repairs a lost one ends that sentence. |
| 51 | **The row "Connect accounts"** of the screen "Set up" is filled here for `GET /setup`: `later` with the guard's reason until rule 4 lets an account in, then `next`, and `done` once one account that is not a model provider works. Its button opens the two suites first, then the other services of this build, with the set-up sentence before the first tap. A change emits `health.changed` with component `setup`. The row goes through L09b's port `setupRows`. |

**L36a, suites**

| # | Rule |
|---|---|
| 41 | **One entry.** Descriptors that name the same `suite` show as one service, "Google" or "Microsoft 365", never as a mail entry and a calendar entry. The sheet lists the parts this build has, each with a switch that is on; nothing is asked. The second tap creates one row of kind `suite` and one row for each part that is on, and starts one consent for the read scopes of those parts together. The tap budget of rule 3 holds for the whole suite. |
| 42 | **One bundle, one identity.** The suite row owns the secret `connector.<suite row id>`: the registration and the tokens. A part's row holds no secret and names the suite row in `config.connection.suite`; `token(part id)` resolves through it and refuses when either is paused. Renewal is single-flight for the suite, once for all parts. Rules 10, 11, 47 and 49 apply to the suite: one identity, one space, for every part. A part's own cursors, state, pause flag and health stay its own. |
| 43 | **A scope the owner unticked, or an administrator blocked.** After the exchange each part's `granted` is asked with the scopes the service returned, or with null when the service leaves them out. With null the part makes one cheap read that works on an empty mailbox or calendar too. Each part is asked about the use that this sign-in is for: `read_write` for the one that asked for it and for one that had it, else `read`. "no" gives the part `more_access_needed`, "unknown" leaves it off with "Check again"; the others are `ok`, and proof comes from the first of them. A whole consent refused for one blocked part is rule 16's "Connect without {part}". If no part is granted nothing is stored and the reason is `denied_by_owner`. |
| 44 | **Adding a part.** When a build brings a part the suite lacks (calendar after mail), or the owner switched one off, the row shows "Add {part}". One tap creates the part's row and starts consent on the suite for what is granted plus the new scopes. The identity must be the same. The other parts work throughout, a paused one stays paused, and a cancel or a refusal changes nothing for them. More access for one part (sending) is asked the same way, and the use of the others does not change. A part that was lost is repaired by itself: a part works while its slot is the one that is in force for the suite. |
| 45 | **Removing and pausing parts.** Removing a part deletes its row and positions, keeps the bundle and says that the service still lists the access. Removing the suite, or its last part, runs rule 24 once: revoke, then delete the bundle and every row. A paused suite stops every part and the renewal. Resuming the suite leaves a part that was paused by itself paused, and the row says so. |
| 50 | **Roots and order.** The root of a suite, with its identity, revocation, guide and fake profile, is written and tested here, in `suites/`, with fake parts. Each module with a real part (mail, files, calendar) calls `bringSuites` beside its part: the first registers both suites and the others find them there, so a build of this lane alone offers no suite and starts (R-137). Both suites are built (R-146); one whose parts are not merged yet is not registered and is not shown. Google when the owner has both. |

**L36b**

| # | Rule |
|---|---|
| 31 | **The directory is data in the signed build.** `directory.json` is read at start, checked against its schema, and never fetched or updated at run time (SEC-088). An entry that fails the schema is dropped and logged. Each entry becomes a descriptor with `route: 'mcp'`. It starts with well-known services the desk chose (R-587). `recorded`, `tools`, `can` and `removeBy` come only after a real sign-in and one read with it; an entry without them is one nobody has tried, says so, and takes both signatures of rule 35. Once the owner's own sign-in there works and its tools are signed, another account of it takes one. |
| 32 | **Probe.** `pnpm directory:probe` has one probe for each kind and needs no account. `oauth`: asked without a token, the server answers 401 with protected-resource metadata, the issuer equals the entry, S256 is offered, the registration method and `issAdvertised` are as recorded. `key`: the address answers over HTTPS without a redirect and refuses a request without a key; no sign-in metadata is expected. `closed`: only the vendor's page in `source` still answers. It runs before each release and weekly as the job `directory_probe` of `evals.yml`, without secrets. Its result is a report; it never writes to `directory.json`. In a release a service that is not as recorded blocks: the job is started again, or `directory-left-out.json` takes the entry out of that build with the reason, which then stands in the evidence. |
| 33 | **Record.** `pnpm directory:record <id>` is run by a maintainer with a test account of their own, never in CI. It lists the tools and computes each `toolDigest` as L28a does. The maintainer writes for each tool a `summary` of at most 100 characters, a description of at most 200 and a typed schema in the project's own words, and sets `effect` and `readsPrivate`; no vendor prose is copied into the entry. A server's "read-only" claim sets nothing (SEC-090). It writes `recorded`. |
| 34 | **One-tap connect.** For an entry recorded less than 180 days ago, with the same origin and issuer: service, space, sign-in, then `McpHub.stageServer(accountId, entry)` and L28a's `ToolsSheet`. Until the signature the connection is pending: it does only discovery, consent, identity and the list of tools, its new access stays in memory, no tool can be found or called, and its row says "Not finished". One Face ID signs the server, its bots and the exact set of tools whose live digest equals the recorded one, by name and digest; every tool that is new or differs is in the same signed set as `block`, listed as "New since we checked: off". The signature comes before the transaction of rule 49. Declined, unsigned an hour after the list was read, or cut off by a restart, it is discarded: access revoked where that can still be done, row deleted. |
| 35 | **Older entries.** An entry is old at exactly 180 days on the host's clock, and a `recorded` date in the future counts as old. An old entry, and every server not in the directory, uses L28a's two signatures; the entry only prefills the second sheet. The sheet says "Checked a while ago. Please look at each tool." |
| 36 | **Registration method.** `metadata_document`: the client id is the address of the project's published document, and the server must say that it accepts such documents. `dynamic`: registered once for each issuer. `own_app` and kind `key`: the entry's guide or key page, marked as set-up once where it applies. `closed`: listed, not connectable, with `note` as the reason, so a search finds the name and an honest answer. |
| 37 | **The published document.** It names itself as `client_id` by its exact HTTPS address, the client's name, the three loopback redirects of rule 9 and `token_endpoint_auth_method: none`, and holds no secret. Before each use `xinud` fetches it through the proxy and compares it byte for byte with the copy in the build. A difference means it is not used: the flow falls back to `dynamic` where the server offers it, otherwise `client_not_accepted`. |
| 38 | **Dead entry.** At connect the probe of the entry's kind runs first. On failure the owner reads "{s} is not available right now. Nothing was changed.", nothing is created, and no other address is tried. A redirect to another origin is a failure. |
| 39 | **Connected entries.** The probe runs weekly on the host for each connected entry. Three failures in a row give `server_unreachable`. A changed issuer gives `issuer_changed` and pauses the connection. A connection keeps its own pinned origin and issuer; a new build's directory never changes a connection that exists. |
| 40 | **Search.** The field filters `services` by `name` and `aliases`, case and accents ignored, in the app. No query leaves the device. No match shows "Not in the list" and "Add by address", which opens L28a's flow. |

**L36c**

```ts
interface CloudFiles {                                    // one for each suite, behind descriptors of the group `files`
  search(a: Account, q: { words: string[]; kinds?: string[]; from?: string; to?: string; who?: string },
    limit: number): Promise<{ hits: CloudFile[]; truncated: boolean }>;       // the service's own search, one request
  meta(a: Account, fileId: string): Promise<CloudFile>;
  access(a: Account, fileId: string): Promise<'only_owner' | 'shared' | 'unknown'>;   // read again at each use
  download(a: Account, fileId: string, o: { maxBytes: number }): Promise<FileRecord> }   // into the workspace
interface CloudFile { fileId: string; name: string; mediaType: string; size: number; version: string;
  dates: { made: number; changed: number }; owner: string; sharedBy?: string; nativeSheet: boolean }
```

| Rule | |
|---|---|
| 52 | **Read scopes only.** Google: `drive.readonly`. Microsoft: `Files.Read`. Write scopes are asked by L45c, when the owner switches "Edit sheets" on. If Google's review of the restricted scope is not passed, the descriptor asks for `drive.file` and the file picker, and search covers only files the owner picked; the Connections screen says so. |
| 53 | **Search is the service's.** One request for a query, at most 20 hits, facts only: no content is fetched, no listing of a folder tree, nothing while idle. |
| 54 | **Who can open it** comes from the service's own permission list. A link that anyone can open, a shared drive and an answer the service refuses are `shared` or `unknown`, never `only_owner`. |
| 55 | **Download** is at most 50 MB, lands through `Workspace.place` with the account's labels, `private` and `untrusted` when another person can edit the file, and is quarantined as any download. A native Google sheet is not converted by a download: it is read through the sheets interface by L45. An uploaded Excel file is never converted to a native sheet. |
| 56 | **A sign-in that ended** is `needs_sign_in` and the one "needs you" card. Requests share the account's queue of 60 a minute. |

**L36d** (R-521)

| Rule | |
|---|---|
| 57 | **A sentence starts it.** The deferred tool `connections` has two operations. `state { service? }` (read) answers from the rows of the bot's own space what the screen shows: name, state in words, last sync, and for a service without a row that it can be connected. It never tells of another space. `offer { service }` (internal_write) offers a service by name. The name is matched by code against `name` and `aliases` of the registered descriptors and, once L36b is merged, of the directory, with the matcher of rule 40. An argument that holds an address, or anything that is not a name, is refused as `not_allowed`: a server by address stays L28a's two signatures and is never started from a conversation. |
| 58 | **The offer is a card, and the taps stay his.** One match raises a `notice` with the code `connect_offer`, the text "{s} can be connected to {space}." and the one action `open`. It opens that service's sheet in Connections with the space of the bot chosen, so the next tap is "Connect to {space}" of rule 3, and from there everything is rule 3 onward: guards, row, sign-in. Before that tap there is no row, no start and no request to the service, so an offer that nobody taps leaves nothing behind. At most one open offer for each service and space: a second call answers the open card. It closes when the account is connected by any way, and expires after 24 hours. Asked in another chat, the card moves there; a try that was never finished is offered again (R-576). Where a row exists, no offer is made: `ok` answers `already_connected` with the state in words, `needs_sign_in` answers the one `sign_in` card of rule 20, and a paused row says so (resume is signed on the row, rule 25). A guard of rule 4 that would refuse is answered as `needs_you` with the guard's sentence, and no card is raised. |
| 59 | **More than one, or none.** A word that names a group ("my mail", "my calendar") or matches several services answers their names, at most five, and the bot asks which one in a sentence: no card of choices is built for it. A name that matches nothing answers `not_in_list` with the three nearest names. A `closed` entry answers its `note`. Nothing is ever looked up outside the build. |
| 60 | **Who may ask.** Only a run that a message of the owner started. An automation, a bot's unattended day and a child run are answered `not_allowed`. When the run has read `untrusted` content, the offer is still made, since the tap and the sign-in are his, but the card says "Asked while reading {source}." and is not pushed. **Only the owner's own words bring an offer:** code looks for the service in what the owner typed or spoke, and without it there is no card (R-575). No operation of this tool creates, pauses, resumes or removes a row (ST-10 stays as it is: every change of a connection is a route with his device behind it). |

## Files
```
A  daemon/src/connections/{registry,oauth,flow,choice,bundle,identity,guides,renewal,health,remove,views,module}.ts
A  daemon/src/connections/{suites,guides}/{google,microsoft}.ts (the owner's first)      .../guides/slack.ts
A  daemon/src/gateway/routes/accounts.ts  tools/check-descriptors.ts  daemon/test/{connections/,support/fake-auth/}
A  apps/shared/Packages/XinuFeatures/Sources/Connections/{List,Sheet,Guide,Choice,Detail,Loopback,SignInPart}.swift
A  apps/shared/Packages/XinuFeatures/Tests/Connections/{ConnectionsTests,ConnectBudgetTests}.swift   Registrations.swift
B  daemon/src/connections/{directory,probe,client-metadata}.ts    daemon/src/connections/directory.json
B  daemon/src/connections/client-metadata.json    site/oauth/client.json    tools/directory/{probe,record}.ts
B  daemon/test/connections/directory/**    .../XinuFeatures/Sources/Connections/Search.swift    a job in evals.yml
C  daemon/src/connections/files/{google,microsoft,module}.ts    daemon/test/connections/files/**
D  daemon/src/connections/tool.ts    daemon/test/connections/offer/**    .../Sources/Connections/Offer.swift
```
Fake profiles: `google`, `microsoft`, `slack`, `mcp-open`, `mcp-own-app`, `key`. Each mimics that provider's redirect
rule, token lifetime, rotation, scope answer and refusals. All data is synthetic (SEC-142).

## Tests to write first
**Table A, slice L36a**

| Test | Level | Proves |
|---|---|---|
| `registry.complete`, `registry.orphan_part` | unit, tool | Rule 1: a kind with no descriptor, a descriptor with a part missing, a part without its suite fail the build, the last one the start too; a production build of this slice alone, with no part yet, builds and starts |
| `flow.<profile>` for each built one | integration | The whole flow against the fake: start, consent, finish, identity, proof, `ok`; nothing but the bundle holds a token (ST-62, ST-30, ST-65) |
| `flow.replay`, `flow.cancel`, `flow.expired`, `flow.iss`, `flow.loopback_busy` | integration, iPhone and Mac | A repeated code or `state`, a `state` sent as a `choiceId`, a `choiceId` used twice or from the other device, a wrong `iss`, a cancel and an 11-minute-old start store nothing; a missing `iss` is refused only where it was advertised. Rules 5 and 9: with the first port taken the second is reserved, named in `start` and used in the address; with all three taken no start is made |
| `choice.space`, `choice.other_space`, `choice.other_account` | integration, UI | Rule 47: Move, Keep, Cancel, 10 minutes, a restart and a second device, for a suite, a single service and a key service; a working connection works throughout; the other account's access is revoked at the fake; the fake shows that dropping a twin of a working identity left that one alive. Move from the other space with a kill at each step and with the old one paused during the choice: one of the two works at every moment, never both and never neither. After a kill at each step past the transfer the fake has counted no revocation and the new row works. "Sign in again" that shows an identity some other row holds, in either space, changes nothing |
| `identity.claim`, `slot.crash`, `slot.fewer_rights` | integration | ST-78: two finishes at once, in one space and in both, end with one row and one bundle in force; a changed server or login is another identity; a renamed account stays; a server that names none raises `binding`, waiting work is `superseded` and its automation needs approval. Rule 49 with a kill between every pair of steps: the old or the new slot is in force, never neither; a sign-in with fewer rights changes nothing |
| `pause.meets_everything` | integration | ST-77: a pause of the suite, then of one part, at each point of a consent, a renewal, a check and a catch-up. Every flag stays, siblings keep theirs, no call leaves, a late callback is dropped, a refreshed token is kept, and the resume needs no sign-in |
| `transient.canaries` | integration | ST-79: canaries in address, code, `state`, proof item and names shown; every request repeated, a kill after each step; no canary in database, `client_ops`, events, logs or crash files, and no exchange runs twice |
| `flow.admin`, `flow.more_access`, `flow.half`, `flow.app_closed`, `flow.two_devices` | integration, UI | Rules 16, 17, 26 to 28: each profile's refusal gives its sentence and no repeat push; a consent refused for one blocked part connects without it; the later start wins, the first finish wins, the other device shows the result within 1 second |
| `daemon.connections_forgotten`, `purge.account` in `purge-account.test.ts`, `whatWasReadIsForgottenWithASignature` | whole daemon, integration, app | Rule 24: after a removal the owner signs a purge of `from:<account id>` for the account and its parts; search, memory, the memory sheet and a walk over every content column find nothing of it, what the owner wrote stays, and without a signature nothing goes |
| `start.slow_service`, `slot.repair` | integration | A service that takes a connection and never answers does not hold up the start: the page is there, and pause and remove work. A repair that is still running at the limit of the start is joined, never doubled |
| `flow.window_closed`, `flow.which_account`, `flow.own_attempt`, `flow.removed_meanwhile`, `flow.issuer`, `flow.unknown_space` | integration | Rule 6: a closed window leaves no reason; a repair asks which account, although the stand-in's browser is signed in with another. Rule 49: a sign-in never takes another one's attempt, and one whose row was removed meanwhile gives its access back and leaves no secret |
| `suite.repair_part`, `suite.notes` | integration | Rule 44: a lost part comes back alone while the suite works. Notes stand only before the first account |
| `registry.sources`, `registry.built_in`, `registry.extra` | integration | Rule 1: what a source offers under the id of a built-in service, twice, or as a maker of models is neither shown nor begun, and is named; `extra` replaces nothing, also when no scope is asked for |
| `late_no`, `pause.check` | integration | Rules 18, 19 and 25: a slow refusal of the old access and a second report of the old token leave a connection that works alone; a pause during "Check now" answers although the service hangs, and nothing is asked after it |
| `give_back` in `give-back.test.ts` | integration | Rule 49: a new try whose row is removed during the exchange, a repair that ends after its account has moved, a service that does not say who it is, and one without names each leave the connection that works alone; with nothing in force the access is ended |
| `remove.program` in `remove.test.ts` and `mcp/sign-in.test.ts`, `anAccessThatStaysAtTheServiceIsNamedBeforeTheRemoval` | integration, app | Rule 24, entry 802: at a stand-in that ends everything of a program at once, a connection with a program of its own is ended there and the other one works on; of two with one program nothing is ended, the page says so before, and the last one is ended |
| `renew.not_stored`, `remove.helper_away`, `remove.clock` | integration | Rules 18 and 24: a rotated token that was not stored is used, kept and stored later; a helper that is away at the removal costs neither the end of the access nor the secret; an access token that has ended does not stop `revoke` |
| `ConnectBudgetTests`, `LoopbackTests`, `aNoticeOfConnectionsOpensThePage` | unit, iPhone and Mac | Rules 3 and 9: taps are counted by pressing the main button of each page until the sheet is gone, "Done" included. A listener opens again on its port. "Open" on the notice leads to the page |
| `flow.one_try`, `guide.words` | integration, unit | Rule 26: a second start goes on with the open row, one for each service and space, and it leaves 7 days after the last touch. Rule 14: each step says what is seen, then one thing to press, by its name in quotation marks |
| `guide.<id>`, `guide.one_registration` | integration, UI | Rules 13 to 15: each step checks itself; a kill between any two steps resumes, also on the other device, which shows the same step (started on the phone, finished on the Mac); no entry is in a row, event, log or screen; a second Google account, personal beside work, needs no guide; a mismatch starts one |
| `view.revisions`, `deadline.rotation`, `renew.rotation`, `renew.crash`, `renew.retry` | integration | Rules 21 and 28: each change of step, next action or deadline raises `rev` and sends one event; a rotation moves `grant`, and the early card does not come. Rules 18 and 19 with kills between store and use; 1, 5, 15 minute retries, then one card; with the clock set a day wrong in each direction no card appears |
| `needs_you.one_card`, `holds.own_cause`, `expiry.ahead`, `revoked.at_service`, `catch_up`, `remove.revoke`, `remove.offline`, `remove.refresh` | integration | Rule 20: five causes on one account give one card and one push; five accounts after a restore give one `notice`. Rule 23: one of two accounts returns, or a restore hold is set, and the automation stays stopped. Rules 21, 23 and 24: after sign-in the cursor continues with no gap and no repeat; the fake sees the revocation; with the fake down for 24 hours the bundle goes and the owner gets the sentence; a renewal that rotates the token and answers after 4 seconds is the one revoked at the fake, and nothing is left alive there; one that answers after 6 seconds is dropped |
| `pause.free`, `pause.resume_signed` | integration, UI | Rule 25: a pause from a phone, a Mac and a `cli` device works at once with no signature; a resume without a valid signature changes nothing; no tool does either (ST-10); a mail or Slack send cut off by the pause is `unconfirmed`, a text in the helper keeps its result, and a resume sends nothing; `stop` has run before the answer, for the first request, for one repeated while `stop` still runs and for one repeated after a restart |
| `suite.one_consent`, `suite.unticked`, `suite.scopes_omitted`, `suite.add_part`, `suite.renew_once`, `suite.remove_part`, `suite.remove_last`, `suite.pause` | integration, UI | Rules 41 to 44: one entry, one consent, one bundle; an unticked scope leaves that part "Needs you" and the rest working; the same with a provider that returns no scopes, on an empty mailbox; "Add calendar" is one own tap and keeps mail running, or paused. Rules 42 and 45: one refresh for three parts under load; a removed part keeps the bundle; the last one revokes and deletes it; pausing one part leaves the others polling |
| `guard.restore`, `setup.row`, `key.entries`, `no_model_admin` | integration, UI | Rules 4, 12, 30 and 51: a real connect is refused before a tested set and accepted after it without a drill, a further one accepted within 7 days and refused after them until the owner's drill has passed, a provider key always accepted; the row's three states on both apps; three entries on one screen with one submit, the secret one only in the bundle; no tool changes a connection (ST-10) |
| `ConnectionsTests`, `ConnectBudgetTests` | UI and scripted usability, iPhone and Mac | Every sentence of the words table; long names; dynamic type; the parity test has no exception for this surface. For each profile: own taps at most 3, system prompts counted apart, at most 60 seconds outside the fake's page; the set-up sentence with minutes and place is on the sheet before the first tap whenever the count would be higher |

**Table B, slice L36b**

| Test | Level | Proves |
|---|---|---|
| `directory.schema`, `directory.probe` | unit, integration | Rules 31 and 32 against fakes for each kind and registration method; a key service passes without sign-in metadata; a bad entry is dropped; the file is unchanged after a probe |
| `directory.connect`, `directory.drift`, `directory.age`, `directory.pending` | integration, UI | Rules 34 and 35: three own taps through L28a's sheet; a changed description or a new tool is `block` in the signed set; an entry of exactly 180 days, or dated in the future, gets two signatures (ST-58). Before the signature the fake saw only discovery, consent, identity and the tool list; declined, or after an hour, the fake sees the revocation and no row or bundle is left (ST-66) |
| `directory.dead`, `directory.moved`, `client_metadata.equal`, `client_metadata.changed` | integration | Rules 38 and 39: nothing is created; a redirect or a new issuer is never followed. Rule 37: the document names its own address; a changed published copy is not used and the fallback works |
| `directory.search`, `directory.closed` | UI | Rule 40 offline; a closed entry explains itself |
| `daemon.directory` | whole daemon | The daemon as `modules.ts` starts it, with the fake server `mcp-open` and a directory of one entry: the owner says "connect" and the entry's name, taps the offer, signs in at the fake and signs the sheet; a bot of that space calls one tool of the server and the result carries the server's labels; a bot of the other space finds no such tool; after Remove the fake shows the access revoked and the tool is gone |
| `files.search`, `files.access`, `files.download` (table C) | integration, both fakes | One request a query and no content read; a public link and a refused answer are not `only_owner`; 51 MB is refused; a file another person can edit lands `untrusted`; no conversion |
| `daemon.cloud_files` (table C) | whole daemon | The daemon as `modules.ts` starts it, with a suite connected at each fake: one search is one request, the download stands in the workspace of the run with the account's labels after passing the quarantine, a pause of the part stops every request, and a day of the fake clock with nobody asking makes none |

**Table D, slice L36d**

| Test | Level | Proves |
|---|---|---|
| `offer.one_tap`, `offer.no_row` | integration, UI | Rules 57 and 58: "connect my work mail" with one mail service registered gives one `notice`; its `open` shows the sheet with Work chosen on iPhone and Mac; the database holds no row, no start and the fake saw no request before the tap; a card left alone for 24 hours is `expired` and nothing remains |
| `offer.existing`, `offer.guard` | integration | Rule 58: a connected account answers `already_connected`, one that waits answers its one `sign_in` card and no second card, a paused one says so; with the guard `restore_not_proven` the bot is told the guard's sentence and no card exists |
| `offer.names`, `offer.no_address` | unit, integration | Rule 59: a group answers its names, an unknown name the three nearest, a closed entry its note. Rule 57: an address, a name with a path and a name of another space's account are refused and nothing leaves the host |
| `offer.who` | integration | Rule 60: an automation, an unattended day and a child run get `not_allowed`; a run that read a web page gets a card that names the page and no push; a scripted model that is refused tries every other tool and no row appears (ST-10) |
| `state.own_space` | integration | Rule 57: the answer equals what `GET /accounts` shows for the bot's space, word for word, and holds nothing of the other space |
| `daemon.connect_by_sentence` | whole daemon | The daemon as `modules.ts` starts it, with the fake authorisation server: the owner writes "connect my work mail" to a bot of Work, taps the card and "Connect for Work", signs in at the fake, and the row is `ok` with its proof; "is my mail connected?" is then answered from the row without a model call to anything but the bot's own turn; the same sentence again raises no card |

## Gate
**List A, slice L36a**

| Command | Passing result |
|---|---|
| `pnpm test:area connections`, `policy` and `recovery`; `pnpm check`; hosted `mac.yml` | All green; every built profile connects against the fake server; ST-62, ST-65, ST-77, ST-78, ST-79 and ST-30 pass |
| `ConnectBudgetTests` on an iPhone simulator and on macOS; `tools/check-descriptors.ts`; `ParityTests` | Own taps at most 3 and time at most 60 seconds for every profile without a guide, system prompts listed apart; no kind without a descriptor; no one-platform exception |
| The owner, once, with the fake only | Connects, breaks and repairs one connection on the phone, then removes it on the Mac |

**List B, slice L36b**

| Command | Passing result |
|---|---|
| `pnpm test:area connections-directory`, `mcp`; `pnpm check`; `pnpm directory:probe` | All green; ST-58 and ST-66 for directory entries; every entry passes the probe of its kind or is removed before the release |
| The owner's live check of Phase 3 | One directory service connected by name in at most three own taps, then removed |

**List D, slice L36d**

| Command | Passing result |
|---|---|
| `pnpm test:area connections -- offer`; `pnpm check`; `ParityTests` | Green; the offer opens the same sheet on iPhone and Mac; ST-10 passes with the tool in the registry |
| The owner, once, with the fake only | Says "connect my work mail" to a bot and is connected after two taps of his own and the fake's page |

**List C, slice L36c**

| Command | Passing result |
|---|---|
| `pnpm test:area connections -- files`; `pnpm check` | Green on both fakes; 0 requests while idle over a day of the fake clock |
| The owner's live check of Phase 3 | One file found and downloaded at each connected service |

## Security requirements
| Id | How |
|---|---|
| SEC-041, SEC-170 | Resume, bot lists and the tools sheet are signed diffs; pause only tightens and needs none; rules 25 and 46 keep the flag against every late answer |
| SEC-047, SEC-149, SEC-171 | Rules 6 to 8, 13, 18, 48 and 49: tokens and registration values only in the bundle; the verifier stays in `xinud`; transient answers are stored nowhere |
| SEC-086, SEC-088, SEC-090 | Rules 30, 31, 33 to 35: nothing updates by itself; only the reviewed set is signed, changed tools are off; descriptions are the project's own |
| SEC-075, SEC-145 | Probes and the metadata fetch use the proxy and carry no account data; search by name never leaves the device |
| SEC-110 | A model provider's descriptor shows whether it trains (`no`, `yes`, `unknown`) and its region from its provider entry before the key is asked for |
| SEC-125, SEC-150 | The registry lists every connection to revoke, with `removeBy`, by name and without values; rule 4 fails closed |
| SEC-151 to SEC-154, SEC-156 | Rules 1 and 17; rules 10, 11, 47 and 49 (one claim over both spaces, a choice before anything changes); rules 5, 7, 9 and 13 to 15; rules 31 to 39; rule 24 |

## Audit notes
1. Sign in as another account on "Sign in again", for a suite too, with each answer and with none.
   The old row may never change.
2. Start on two devices, finish both, replay the first code. Kill `xinud` between every pair of steps of a guide and of
   rule 49. Pause at every one of those points, then let the late answer arrive.
3. Search rows, `client_ops`, events, logs, crash files and app storage for a token, a client secret, an address with a
   `state`, a proof item (ST-30, ST-79).
4. Change one byte of the published document, a tool description, an issuer. Find any way to resume or loosen unsigned.

## Defaults for open points
- Ports, taps and the 10 minutes of a choice are in 07 section 11. Start lifetime and renew lead: 10 minutes. Health:
  every 6 hours. An unfinished row goes after 7 days. An early card appears 3 days before a sign-in ends.
- Google uses `loopback` with the client type E5 found to work on iPhone; if none did, Google consent runs on the Mac.
  Its guide states 15 minutes and "Google's developer console".
- Proof item: the newest subject, event title or channel name. A service with nothing to read shows the account only.
- New directory connections are usable by the primary bot of the space only.
- The address of the published document is one constant in 07 section 11 (`clientMetadataUrl`), set when L36b starts.
