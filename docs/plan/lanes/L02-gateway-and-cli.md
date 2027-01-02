# L02. Gateway and CLI

| | |
|---|---|
| Phase | 1 |
| Size | M |
| Needs | L01 |
| Unblocks | L08, L09a, L10 |
| Branch | `lane/L02-gateway-and-cli` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Paired devices can talk to `xinud` over one authenticated HTTP and WebSocket surface on a socket of its own, and nothing else can.
A client that loses its connection catches up from a cursor with nothing lost and nothing repeated. The `xinu` command
line is the builders' test client and the owner's fallback when no app is at hand; it can never approve.

## Read first
Only these. Do not load the rest of the plan.

- `07-contracts.md` sections 1, 3, 4, 9; section 2, `spent_offers` in `meta` and the tables `devices`, `approval_keys`,
  `client_ops`, `push_tokens`, `audit_log`, `cards`, `owner_state`; section 7, `SignedAuthority` to `ProofBody`; section
  8, the `system` row and the calls from the helper; section 11, the rows on pairing, sync and unsent text
- `08-rulings.md` rules R-010, R-011, R-016, R-043, R-044 (clients after a restore), R-065, R-068, R-080, R-081, R-095
  to R-097, R-101, R-110 (c), R-111, R-112, R-122 (first sentence, stop words)
- `02-architecture.md` sections 3.4, 4.3; `03-decisions.md` entries D22 and, in D33, GAP-05, GAP-09, GAP-23, GAP-25
- `04-security.md` sections 3.1, 3.2 (without SEC-014, SEC-016 to SEC-018), SEC-037, SEC-041, SEC-108, SEC-116, SEC-117,
  SEC-127, SEC-158, SEC-159, SEC-162, SEC-171, SEC-172, and tests ST-01 to ST-06, ST-68, ST-70, ST-79, ST-80
- `06-verification.md` sections 2, 3 (reconnect, inbox, start-up), 4.2; `L01-protocol-and-store.md`, "Interfaces":
  signing library, store API, ports; `spike-results/E7.md`, "facts for L02"

## In scope
- The HTTP and WebSocket server, routing, limits, error mapping, `Host` and `Origin` checks.
- Pairing, enrolment of a Mac by another device, the daemon and device keys, request signatures, revocation.
- Owner state between devices: `/state`, `state.changed`, presence; "notify again" for a card.
- The check of `OwnerSigned` bodies, and the rule that a **K** route needs the approval key.
- `/sync`, `/snapshot`, `/stream`, delta coalescing, idempotent mutations, `/audit`; carrying a secret to the helper.
- The permission table per device kind, the mount point of later lanes, the `xinu` CLI and the scripted client fake.

## Out of scope
| Do not add | Owner |
|---|---|
| Showing the QR code, local authentication, the menu bar, storing the approval key in the helper | L08, behind `PairingHost` |
| Running, steering, cancelling work; the dispatch barrier | L03, behind `EngineControl` |
| What a new session is; prices; issuing and checking a `SignedAuthority`, policy, limits, grants, the audit chain | L05; L04; L06. Each mounts its own routes |
| Push delivery, the push hold; the forms and screens of the apps; the policy item `mac_approval_on_host` | L09b; L35a; L06 |
| The ledger file, `/sync/ledger`, everything a restore does | L34, behind `LedgerPort` |
| Webhooks; `WS /node`; `WS /computer`; the way from outside to the socket | L19b; L30; L17. Reserved here, answering `unsupported`; L88 (R-350) |

## Interfaces
**Keys.** ECDSA P-256 with SHA-256 for all, because the Secure Enclave supports it, in the encodings of L01. A key id
(`sign_key_id`, `key_id`, `keyId`) is base64url of the SHA-256 of the public key bytes.

**Signed request.** Headers `X-Xinu-Device`, `X-Xinu-Time` (UTC milliseconds), `X-Xinu-Nonce` (16 random bytes,
base64url), `X-Xinu-Body` (hex SHA-256 of the body, of the empty string when there is none), `X-Xinu-Epoch` (required on
mutations), `X-Xinu-Sig`. The signature covers these lines joined by `\n`: `XINU1`, method, path with query, body
digest, time, nonce, device id, epoch or empty. **Signed response.** Every answer to a verified request carries
`X-Xinu-Daemon-Sig`: the daemon key over `XINU1R`, the request nonce, the status and the response body digest. For a
streamed blob the digest is the blob's name. The refusal `device_revoked` is signed too, because a client wipes its data
only on a signed one. **Hello.** `POST /hello` takes `{ nonce, protocol: { min, max } }` and returns
`{ daemonPub, protocol, refused?, signature }`, the daemon key over the lines `XINU1HELLO`, nonce, `min` and `max` of the
daemon, and `refused` or empty. It reveals nothing else.

**Pairing.** The QR payload, built only in memory: `{ v: 1, link, daemonKeyHash, code }`, where `code` is 16 random
bytes, `daemonKeyHash` the SHA-256 of the daemon's public key bytes and `link` the host's link key and relays as L88 gives them
(`07-contracts.md`, 13.18). A development build without L88 carries `host` in place of `link`.
```ts
type PairingBody = { v: 1; kind: 'pairing'; code: string; daemonKeyHash: string; name: string; deviceKind: DeviceKind;
  signPub: string; linkPub?: string; approvePub?: string; approveKeyKind?: 'enclave' | 'software';
  rePair?: { deviceId: string; epoch: number } };
type PairingAnswer = { v: 1; kind: 'pairing_answer'; deviceId: string; daemonKeyHash: string; match: boolean };
interface SignedPairing { body: string; signature: string }  // canonical PairingBody or PairingAnswer, by signPub's key
interface Listener {                                         // the one seam for the way to the host, R-343
  readonly address: string; readonly names: readonly string[]; readonly port: number;   // names: allowed in `Host`
  open(take: (c: Duplex) => void, failed: (e: Error) => void): Promise<void>;  close(): void }
interface PairingHost {                                      // built in L08; confirm is true once its key is active
  confirm(p: { pairingId: string; request: SignedPairing; deviceId: string; daemonPub: string; sixDigits: string }): Promise<boolean>;
  cancel(pairingId: string): Promise<void>;                  // the attempt ended here: its window at the Mac closes
  enrol(p: { deviceId: string; keyId?: string; owner: OwnerSigned; offer: PairingOffer }): Promise<boolean>;
  forget(deviceId: string, keyIds: string[]): Promise<void>;
  retire(keyId: string, activates?: string): Promise<void> }   // activates: the replacement whose sign-in is complete
// pairingId names one attempt, by a code or an offer. A Mac that is known keeps its deviceId over several attempts.
interface PairingService { begin(): { pairingId: string; code: string; qr: string; expiresAt: number };
  cancel(pairingId: string): void;
  openOffer(o: PairingOffer): { pairingId: string; deviceId: string; daemonPub: string; sixDigits: string; expiresAt: number };
  // Both serve daemon.pairing_confirm: the first for a code, the second for an offer, where null means the owner declined.
  // 'active' only when the new device's own answer is yes as well; 'declined' on a no or when the time runs out.
  hostSaidYes(pairingId: string, keyId?: string): Promise<'active' | 'declined'>;
  confirmOffer(pairingId: string, hostTag: string | null): Promise<'active' | 'declined'> }
interface IdentityKey { publicKey(): string; sign(data: Uint8Array): Uint8Array }   // loaded at start
```
| State | Entered when | What the new device gets |
|---|---|---|
| code issued | `PairingService.begin()` on the Mac, or on a development build's local console | nothing |
| claimed | `POST /pair/complete` with a `SignedPairing` whose code, hash and signature are right | `{ deviceId, sixDigits, daemonPub }`, signed with the daemon key. The id is the one the device will have; it names no row until both answers are yes, and the `PairingAnswer` carries it |
| waiting for the match | at once after the claim: both screens show six digits, `PairingHost.confirm` is called with the whole signed body, and the new device sends its owner's answer as a `PairingAnswer` to `/pair/complete` | `GET /pair/status` answers `pairing_pending` |
| enrolled | both answers are yes, the one at the host with local authentication, or rule 28 or 29 passed; the `devices` and `approval_keys` rows are written | `GET /pair/status` answers `{ deviceId, epoch, daemonPub, hostTag? }`, signed with the daemon key |

The six digits are the first 8 bytes of SHA-256(`daemonPub` bytes, then `signPub` bytes) as an integer, modulo
1,000,000. `GET /pair/status` carries the signed-request headers, with the claimed key's id as `X-Xinu-Device`.

**Ports and mounting** (`daemon/src/gateway/ports.ts`). `mount`, `RouteHandler` and `CallContext` are L01's, so a lane
that does not need this one can fill in its routes. `mount` accepts only a route that `proto/` defines.
```ts
interface DecisionPort {                                 // L06; runs in the transaction of Store.runOp
  decide(t: Tx, d: { deviceId: string; actionId: string; decision: ApprovalBody['decision']; authority: SignedAuthority;
    grant?: SignedAuthority }): Action;
  deny(t: Tx, d: { deviceId: string; actionId: string }): Action }
interface SecretCarrier { put(name: string, value: string): Promise<void> }          // L08: system.secret_put
interface LedgerPort { pending(deviceId: string): boolean;                // L34; until then false, no-op, `unsupported`
  deviceRevoked(t: Tx, deviceId: string, keyIds: string[]): void;   revoked(deviceId: string, keyId: string): boolean;
  keyRetired(t: Tx, deviceId: string, keyId: string, why: 'dropped' | 'replaced'): void;
  hostApprovalOff(t: Tx, itemId: string): void;            // L06, when `mac_approval_on_host` goes out of force
  apply(t: Tx, deviceId: string, entries: ClientEntry[]): { applied: string[]; open: string[] };
  head(): number;                                          // the newest line's number, 0 without one; loads no line
  since(after: number, upTo: number, limit: number): MissedEntry[];   // in order, the first `limit`, and loads no more
  proof(id: string): Proof | null }
function signProof(b: ProofBody): Proof;                          // identity key; L34 calls it for each ledger line
interface DeviceService { list(): Device[]; revoke(deviceId: string, by: string): void;
  dropApproval(deviceId: string, keyId: string, by: string, hostInstalled?: true): void;
  // L06 voids approvals and suspends grants; L30 closes the node, unless approvalOnly
  onRevoked(fn: (t: Tx, deviceId: string, o: { approvalOnly: boolean; keyIds: string[] }) => void): void;
  spokeTo(r: Reader, runId: string): DeviceKind[] }        // L06 caps a run that holds `cli` at `ask` (SH-5)
interface PauseSwitch { begin(): void; write(t: Tx, on: boolean, by: string): void; after(): Promise<void> } // L03
interface TransientHandler<Q> { run(q: Q, c: CallContext): Promise<OpAnswer>;     // routes marked T, rule 24
  present(op: TransientOp, c: CallContext): OpAnswer }            // run keeps its state with Store.setOp
interface NextDelivery { at(): number | null }   interface HostApproval { allowed(): boolean }   // L19a; L06; null; false
interface Presence { active(): { deviceId: string; canApprove: boolean; since: number }[] }   // L09b reads it
interface NotifyPort { cardAgain(cardId: string, deliveryId: string): Promise<{ deviceId: string; at: number }[]> }   // L09b:
  // sends once for each deliveryId; a repeat, however late, returns the receivers and times of that first sending
interface SocketHandler { open(s: NodeSocket, c: CallContext): void }   // after the signed challenge; L30, L17
function mountSocket(route: '/node' | '/computer/{id}', h: SocketHandler): void;
function checkOwnerSigned<K extends OwnerBody['kind']>(t: Tx, s: OwnerSigned, kinds: K[], callerId?: string):
  Extract<OwnerBody, { kind: K }>;                         // the one check; also for a body that came on no route (L06)
// 'final' resolves the card (or that item of a digest); 'stays' leaves it open. fn throws conflict for a stale rev or id.
function onCardAnswer(kind: CardKind, fn: (t: Tx, card: Card, answer: Json, c: CallContext) =>
  'final' | { final: CardBody } | 'stays' | { stays: AnswerRef }): void;   // { final }: with the body as it is from now on
// An answer that hands content back. client_ops stores the reference alone; the first call and every repeat expand it.
type AnswerRef = { ref: string; id: string };              // ref: the registered name, such as `handoff`
function registerAnswerRef(ref: string, expand: (t: Tx, id: string, deviceId: string) => Json): void;   // in `wire`; reads
                                                           // only, and throws `not_found` when the thing has ended (R-144)
```
**Module** (R-101): `gateway`, core. Provides `devices`, `ownerSigned`, `presence`, `pairing`; requires `engine` and
`pauseSwitch` (L03's) and L06's and L08's ports above. `notify` (L09b), `nextDelivery` (L19a) and `ledgerPort` (L34) are
optional until their lanes: `/cards/{id}/notify` then answers `unsupported`, `nextExpectedAt` is null but for a pause that says when the Mac is back, and the ledger is
as stated above. `reconcile` settles rules 28 and 30 after a crash; it listens in step 7; `stop` is rule 26.

**Routes built here:** `/hello`, `/pair/complete`, `/pair/status`, `/snapshot`, `/sync`, `/stream`, `/threads`,
`/threads/{id}/events`, `/threads/{id}/messages`, `/runs/{id}/steer`, `/runs/{id}/cancel`, `/cards/{id}/answer` (kinds
`question` and `notice`), `/cards/{id}/seen`, `/cards/{id}/notify`, `/state`, `/state/{key}`, `/actions/{id}/decision`
(to `DecisionPort`), `/audit`, `/audit/head`, `/inbox`, `/usage`, `/health`, `/pause`, `/resume`, `/blobs`,
`/blobs/{sha}`, `/push/register` (stores the row, and `buildExpiresAt` in `devices.build_expires_at`),
`/secrets/{name}`, `/devices`, `/devices/enrol`, `/devices/{id}/revoke`, `/devices/{id}/drop-approval`. Every other
route of contracts section 4 is registered, authenticated and permission-checked, and answers `unsupported` until its
lane mounts it.

| Route | Answer |
|---|---|
| `GET /snapshot?ledger=` | `{ epoch, seq, stateSeq, ledgerN, missed[], nextExpectedAt, paused, threads[], messages[] (last 50 per thread), bots[], inbox, cards[], state[] }`, one read transaction; `seq` is the last event it includes, `stateSeq` the last state change; `missed` holds the signed entries of purges, revoked devices and retired keys after ledger line `ledger`, all of them without it; `seqs` comes from the stored `purge.applied`, and is left out when a restore lost that event. It comes in parts of about 1 MB; `next` leads to the following one with `?part=` |
| `GET /sync` | `{ epoch, events[], next, more, nextExpectedAt }`, at most 500 events and 1 MB, or one larger event alone; or `snapshot_required` with `{ epoch, seq }` |
| `POST /threads/{id}/messages` | `{ messageId, runId, seq }`, after the commit |
| `GET /state` | `{ stateSeq, entries[], more }`, at most 1 MB or one entry, each `{ key, rev, stateSeq, deviceId, at, value }`; a cleared value is listed as `null` |
| `PUT /state/{key}` | `{ rev, stateSeq, value, localOnly? }` as stored, `localOnly` when unsent text was not (R-313); or `conflict` with `rev` and `value` in `details` |
| `GET /devices` | for each device: id, name, kind, state, `revokedAt` for a revoked one, last contact, `canApprove`, the id of its active approval key, `hostInstalled`, presence |
| `POST /devices/enrol`; `POST /cards/{id}/notify` | takes `{ owner, hostTag, proof }`, returns `{ deviceId }`; `{ sent: [{ deviceId, at }] }` |

**Stream frames.** Daemon first: `{ challenge }`. Client first: `{ epoch, after, protocol: { min, max }, signature }`,
the device key over `XINU1WS`, `challenge`, `epoch`, `after`, `min` and `max`. Then a `ping`, which says that the stream is open, event frames, `message.delta` and `state.changed` frames without
`seq`, and `{ type: 'ping', at }`. After its first frame the client may send `{ presence: 'active' | 'idle', timeZone }`
and nothing else. `timeZone` is an IANA name and goes to `devices.time_zone`; another value is ignored.

**Device kinds.** Default is refuse. A route missing from this table is refused for every kind.

| Capability | phone, mac | cli | node |
|---|---|---|---|
| Read routes, `/audit`, blobs, `/sync`, `/stream` | yes | yes | no |
| Create or reset a thread, send a message, steer, cancel, report a card seen, answer a `question` or `notice` | yes | yes | no |
| Deny an action, revoke a grant, close a folder, pause, pause an account (`/accounts/{id}/pause`, L36a), revoke a device, end a device's approval key | yes | yes | no |
| `PUT /state/{key}`, `/cards/{id}/notify`, a presence frame | yes | no | no |
| **K** routes, `/devices/enrol` included | with the approval key | no | no |
| Every other mutation: other cards, prepare, stage policy, prices, a thread's model, edit files, archive or remove a bot, proposals, forget, cancel a task, trackers, accounts (but for a pause), automations, imports, secrets, push | yes | no | no |
| `/sync/ledger` | yes | an empty list only | no |
| `WS /node` | no | no | yes, once L30 mounts it |

**CLI.** `--json` prints one JSON object per line. Exit codes: 0 done, 1 refused or failed, 2 usage, 3 unreachable.
There is no approve, resume or policy command; asked for one, the CLI says "use the app". `answer` sends its words as
`{text}`. One program keeps the epoch it began with: when it meets a restored daemon it saves the new epoch, sends
nothing more and ends with 1. `chat` ends at the end of its input or at Ctrl-C, connected or not, and prints a finished
message once.

| Command | Does |
|---|---|
| `xinu pair` | reads the QR text from stdin, prints the six digits, asks yes or no at the terminal and sends that answer, waits for the match |
| `xinu threads`, `xinu new <bot> <space>`, `xinu read <thread>` | list, create, print messages |
| `xinu chat <thread>` | sends lines, prints streamed text, reconnects; Ctrl-C cancels the run |
| `xinu send <thread>`, `xinu inbox`, `xinu deny <action>`, `xinu answer <card>` | sends stdin as one message; what waits; a denial; an answer from stdin |
| `xinu cancel <run>`, `xinu pause`, `xinu stop` | stop one run; pause everything; run L08's fixed Stop command on this Mac, without the daemon |
| `xinu model [<thread>]` | which model answers by default or in one thread, why, and what each sign-in has used and has left (L40); it changes nothing (R-264) |
| `xinu agent <bot> [<change>]` | which agent a bot works with and which ones there are; `<change>` is the name or id of a plan to keep it to, `alone` (nobody stands in), `efficient` or `full` (R-736) |
| `xinu folders`, `xinu folders close <folder>` | the folders of this Mac that bots may use; takes one back, also from what is at work in it |
| `xinu devices`, `xinu revoke <device>`, `xinu devices stop <device>`, `xinu usage`, `xinu diagnose` | as named; `revoke` says what the device leaves at work, and `devices stop` stops that (R-578); `diagnose` prints health, devices, link state and the audit head |

**Scripted client** (`daemon/test/support/scripted-client.ts`): `pair(kind)`, `offer()` and `enrol(offer)`, `send()`,
`answer()`, `putState()`, `state()`, `presence()`, `drop()`, `resume(after?)`, `resend(clientOpId)`, `applied():
EventRow[]`, `frames()` with the time each arrived, `outbox()`. One seed drives any number of devices, each with its own
kind and keys, against one daemon.

## Behaviour
| # | Rule |
|---|---|
| 1 | The server takes connections from a `Listener` (R-343) and does not know which: in a release the Unix socket `run/gateway.sock`, mode 0600 in a folder of 0700, and no port (R-351); in a development build `127.0.0.1` too. `devices.link_pub` keeps `linkPub`, and `LinkAdmission` lists the keys of enrolled devices for L88. This lane fills the check of step 1: a socket somebody answers on, or a taken port, there or in step 7, stops the start with the reason `conflict`, which Xinu Host and the log show, and with an exit code of its own. It never picks another place. L08 tries again every 10 seconds and does not count it as a crash. `HostStatus.serving` gets the port once it is bound, and `null` as the first thing of a stop. |
| 2 | Checks run in this order, before any body byte is read: size of headers, `Host` on the configured list, `Origin` absent or on the fixed list, route known, device known, time, signature, nonce, device not revoked, permission. |
| 3 | A clock difference above 60 seconds, a nonce seen in the last five minutes, or a time before this process started is `unauthenticated`, with the daemon's time in `details`. |
| 4 | The body is hashed while it is read and compared with `X-Xinu-Body` before the handler runs. A mismatch is `bad_signature`. |
| 5 | Proxy identity headers are never read. |
| 6 | JSON bodies are at most 1 MB, blobs at most the L01 limit, a pairing body at most 4 KB. A stated length above it is refused before the body is read, with `invalid_argument` and `details.maxBytes`. Headers must arrive within 5 seconds. The body of a verified request is cut off after 60 seconds without a byte, and when the whole takes longer than 2 minutes, for a file 10 minutes and what 16 KB a second need for its size; an unauthenticated one must be complete within 10 seconds. |
| 7 | **Unauthenticated load.** Only `/pair/complete`, `/pair/status`, `/hello` and `/hooks/{hook}` work without a device key. At most 64 connections without a verified request; the oldest is dropped for a new one. A failure gets a short fixed answer and a closed connection, logged as one line per 10 seconds with counts. `/hello` signs at most 20 times a second. No limit makes a correctly signed request from a paired device fail. |
| 8 | Codes, keys and tokens never appear in an address, an argument, a log or an error. |
| 9 | **Pairing.** `/pair/complete` gives `not_found` when no pairing is in progress, and `/pair/status` gives `pairing_pending` to a key the daemon does not know, so it reveals nothing, and `not_found` to a key whose claim was declined or ran out. A code works once, for five minutes, and is lost in a restart. Wrong codes are answered at most 5 times a second and do not close the window. No route can begin a pairing. `begin` and `openOffer` give a `pairingId` for this one attempt; `cancel`, `hostSaidYes` and `confirmOffer` name it, and none of them touches another attempt of the same device. After a cancel nobody is asked at the Mac any more. Each state allows only the next. No row is written and no key is active before both answers are yes: a "no" on either side, a cancelled or lapsed pairing and a restart leave nothing, at the helper too. A `PairingAnswer` counts once, for a claim or an offer that waits, and only with the claimed key. The note of rule 28 is written to `meta` before the host is told `active` and cleared when the rows are written. An enrolled device that missed the answer can still ask `/pair/status` with its key. |
| 10 | Each pairing, failed pairing and revocation goes to `AuditSink` and to paired clients: `device.changed`, or `health.changed` with component `pairing` for a failure. A wrong code and a device that could not be saved stand in Health for a day or until a device was added; the owner who says no is no fault. Every enrolment also sends `device.enrolled` to each other device (R-333). If the audit entry cannot be saved, the pairing fails. Until the owner has answered the card about a device that another one let in, that device does nothing that the tap could not take back: `under-question.ts` says of every route whether it is taken back, named on the card or refused (R-530). No signature of it counts, wherever one is looked at (`requireTheirs` in `held.ts`, R-541). |
| 11 | **Approval keys.** Only the kinds `phone` and `mac` may register `approvePub`; a `mac` without one still pairs. `/pair/complete` refuses the kind `mac`, which pairs by rule 28 or 29 only. A development build accepts `approveKeyKind: 'software'`. A release build refuses it. A release build with no real `PairingHost` cannot pair, and the self-confirming host is absent from its bundle. |
| 12 | **Re-pairing.** `rePair` is accepted only when its epoch is older than the current one, and gives a new device id. `LedgerPort.revoked` refuses a device or key the ledger names. The device signing key may be the one it had; its approval key must be new (R-135). A device that pairs after a restore is `pending` until its own `/sync/ledger` call has succeeded, an empty list included. A `node` has no ledger and is never `pending`: its socket is held by the trust feed instead (L30 rule 11). Until then every other route answers it `conflict`, reads, `/state` and the upgrade to `/stream` among them, so it reads and sends nothing. Several may do so at different times. A `cli` hands in an empty list; one with entries is refused. The port applies only entries whose proof checks against the present or a former identity key (R-043); any other is answered in `open` and changes nothing. A proof is that key over the canonical JSON of a `ProofBody`, and the `device.changed` of a revocation or a retired key carries it. |
| 13 | **Approval key on K routes.** `routes.json` names the body kinds each K route takes. A missing one, or one of another kind, is refused before the handler. For an `OwnerSigned` body `checkOwnerSigned` checks form, `keyId` as the `active` row of the caller in `approval_keys` (with no caller, of an enrolled device), signature, device id, epoch, expiry, and a nonce not used before. It refuses the key of a `host_installed` device unless `HostApproval.allowed()`, and such a device counts as unable to approve everywhere. A `SignedAuthority` goes on to L06. |
| 14 | **Revocation** marks the row, retires every key of the device (`revoked`), calls `LedgerPort.deviceRevoked` and runs `onRevoked` in one transaction, closes the device's sockets with code 4401 within five seconds, and refuses its next request with `device_revoked`. The CLI may revoke itself. A revoke of a device that is revoked already, from a route or from the host, is answered as done and changes nothing, also after a restart. The hook gets the key ids: L06 voids that device's approvals and suspends the standing grants those keys signed. The helper gets `device_revoked` with them. |
| 15 | **Mutations.** Each carries `clientOpId` and runs in `Store.runOp`. The acknowledgement is sent only after the commit. A mutation whose epoch is not current is `stale_epoch` and changes nothing. |
| 16 | **Sync.** `/sync` returns events with `seq` greater than `after`. It answers `snapshot_required` when the epoch differs, when `after` is higher than the head, or when more than 5,000 events are missing. A client whose epoch differs discards its mirror first and keeps its outbox; it sends an older item only when the owner asks, and never a decision. Before it writes anything from a snapshot it applies each entry of `missed` as it would the live event and keeps it with its proof; all of that, the snapshot, `ledgerN` and the event cursor are one local transaction (R-133). Snapshot and sync carry `nextExpectedAt` from `NextDelivery`. A page ends at 500 events or 1 MB, whichever is first. A snapshot is one cut in parts, one for each device, until two minutes pass without a request. In memory it is only its numbers (head, state revision, newest row of each table) and the list of bots, at most 256 KB; each part is read from the store when it is asked for, the ledger a hundred lines at a time and up to the head of the cut. One item is at most 1 MB as sent and is refused with `details.maxBytes` where it is written, `purge.applied` excepted. **What a client may count as read is in contracts section 4, under that name.** |
| 16a | **Heavy reads.** `/snapshot`, `/sync`, `/state`, `/threads/{id}/events` and `/audit` take turns: four at a time, two of one device, until the answer has left. The others wait in line; one whose client is gone leaves it at once, and a read whose client went while a module started is not made. Nothing else ever waits there, so a pause, a stop and an answer go through at once. An answer that its client does not take within two minutes loses its connection. This also applies while an earlier answer is finishing on the same connection. The request has that connection even before its answer does. |
| 16b | **Other modules** (R-101). A route waits for the first try of the module whose port or function it uses. If that is off, a change answers `tool_failed` and says which module is switched off, and a read leaves the part out: no bots, no time of the next delivery, and `/health` names the module. It waits only for what the request uses: `ack`, `keep` and `open` on a notice need nobody. `nextExpectedAt` is L03's `expectedBackAt` while a planned stop stands, else L19a's next delivery. That and the probes of `/health` are best effort while a module starts: nothing waits for them, and they are null or absent until then. A module that did not start because of the pause does not stand in the way of a read. |
| 17 | **Stream.** After the client's first frame, due within 5 seconds, the server sends a `ping`, the gap, then live events, with no hole and no repeat at the join. The gap is read in pages of 256 KB as the client takes them, and its size never makes a client count as slow; changes of owner state that come meanwhile have the limit of rule 19. When the gap needs a snapshot it sends `snapshot_required` and closes with 4409. The upgrade request is signed like any other. A range that shares no version gets the error frame and the close code 4426. |
| 18 | **Deltas.** Text for one block is joined and sent at most every 50 ms or 1 KB. A delta is never stored. What was joined before a client connected is not sent to it: a client that connects mid-block sees text from that moment and the whole block in `message.block` when its answer counts. |
| 19 | **Slow client.** Over 1 MB queued, deltas are dropped. Over 4 MB once it is live, or over 4 MB of owner state while it reads its gap, the socket closes with code 4408 and the client resumes by cursor. One slow client never delays another or the engine. Several clients of the owner at once are normal: each gets every event but those of rule 34, and a card seen, answered or decided on one changes on all. |
| 20 | The server pings every 15 seconds. Both sides treat 45 quiet seconds as dead. Clients reconnect after 0.5, 1, 2, 4, 8, then every 15 seconds, with random spread; opening a connection has a time limit of its own, 45 seconds in the CLI. |
| 21 | **Card answers** (R-129). An answer counts only for an open card, and the function of `onCardAnswer` says whether it is final. The first final answer resolves the card, or that one item of a `digest`, with its words in the same `card.updated`; a second, different one is `conflict`. An answer that is not final (an edit, a switch, Undo, "Check again" on a `draft`) leaves the card open and is ordered by the `rev` or `actionId` it names. One that must hand something back, as a hand-off does, returns `{ stays: { ref, id } }`: `client_ops.response` keeps that reference and no content, and the gateway expands it with the function registered for `ref`, for the first answer and for each repeat, also after a restart. On an expired card only `reopen` (`draft`) and `ask_again` (`approval`) count, once, and each makes a fresh card. `conflict` on an answer, and on a decision route, carries `details.resolvedBy` and `details.resolvedAt` from the card, and every client gets `card.updated` with both. The first final answer wins, also in the same tick. Neither an answer nor any chat text is ever an approval. **Words:** `{text}` that equals an option of a `question`, or an action of a `notice`, chooses it, on the server; so a client that has only words sends the same bytes each time. |
| 22 | A message, a card answer, a `seen` report and a decision set `devices.last_owner_act_at`. A sync, a stream, a push, a state change or a presence frame does not. |
| 23 | `POST /resume` needs an `OwnerSigned` body of kind `resume`. `POST /pause` needs only a device signature and works when the engine is busy. While paused, reads work, messages are accepted and their runs stay `queued`. The switch, its audit row, its event and the stored answer are one transaction: `PauseSwitch.begin` raises the barrier before a pause, `write` runs inside, `after` follows the commit and each repeat and ends what runs. A resume has no `begin`: its barrier falls only after the commit. `after` takes no argument: it reads the switch as committed, since a repeat can be older than the last change. It also runs when the transaction failed. |
| 24 | **Secrets and transient routes.** `/secrets/{name}` hands the value to `SecretCarrier` and forgets it; its `client_ops` digest and answer cover the name only; with no helper it answers `unsupported`. A route marked **T** (SEC-171) takes a `TransientHandler` only, through `mountTransient(route, handler)`. The gateway commits `Store.claimOp`, then calls `run`; a repeat, at once, later or after a crash, calls `present` alone. For such a route the request log holds route, status and time: no query, body, body digest or answer, and an error names no value. |
| 25 | Error bodies use the codes in contracts section 9. An unknown fault is HTTP 500 with a request id and no internal text. |
| 26 | On shutdown the server stops accepting, finishes open commits for at most 2 seconds, and closes sockets with 1001. |
| 27 | **Clients check the daemon first.** On each new connection a client calls `POST /hello` and verifies the signature against the pinned key before it sends anything private. The CLI does this, checks every later answer too, and stops with exit code 1 on a mismatch. Its device key is a 0600 file in its own 0700 folder. This holds in every installation: the gateway takes connections from a `Listener`, of which `loopback.ts` is the only one, and proves its key on each. A greeting outside the range marks its connection: only what takes power away goes on there (contracts, section 4). |
| 28 | **Enrolment by another device** (SEC-158). `/devices/enrol` checks in this order: `checkOwnerSigned` for the kind `device`; the offer, whose kind is `phone` or `mac`, never `hostInstalled` for a phone, rebuilt from the body with its two times, against `proof` by `offerProofText`; `issuedAt` not in the future and at most 120 seconds ago, `expiresAt` not passed and at most 120 seconds after it; the offer id not in `spent_offers`; no device that the ledger names as revoked (a row that only a restore revoked is no hindrance, and its `signPub` may return under a new id), and no approval key id that `approval_keys` or the ledger already holds. With `hostInstalled` and an `approvePub` while `HostApproval.allowed()` is false the answer is `policy_blocked`. Then the offer is recorded as spent, `{deviceId, keyId, existed}` is noted in `meta`, where `existed` says that the device was enrolled before this offer, and `PairingHost.enrol` must answer true, since the helper checks the owner's signature itself. Then the rows are written, with rule 10, the approval key as `pending` with `owner` and `offer`, and the note is cleared. If the write fails, and at start for each note still there, what the helper stored is undone: `PairingHost.forget` for a new device, and for one that `existed` only `PairingHost.retire(keyId)`, so that a failed replacement never touches the device or its old key (R-135). `hostTag` waits in `devices.host_tag` and is cleared at the device's first normal request. |
| 29 | **Enrolment at Xinu Host.** `openOffer` makes the same checks of the offer, refuses one with an `approvePub` and one of a phone, which has the code there, and returns the six digits, from `daemonPub` and `signPub` as above. It is `conflict` when an enrolled device can approve. Both answers are needed, as in rule 9: the new device sends its `PairingAnswer` with the offered key, and the owner confirms with local authentication on the host, and `confirmOffer` brings the `hostTag` that Xinu Host worked out. An open offer is in memory only. Its id is recorded as spent when it is opened, whatever follows; an id stays in `spent_offers`, a restart included, until its `expiresAt` has passed. Neither path has a remote route that begins it. |
| 30 | **A new approval key** (SEC-172). A key that comes with an offer is `pending`, and signs nothing, until the device's first normal signed request, which it sends only after `hostTag` matched. That request's transaction makes it `active` and, when it `replaces` one, retires the old key as `replaced` with `LedgerPort.keyRetired`, `onRevoked` with `approvalOnly` and `device.changed`; after the commit the helper gets `retire(old, new)`, which alone makes the new key active there, again at each start until it has answered; it is sent also when the old key had been dropped meanwhile (R-142). An offer whose `signPub` belongs to an enrolled `mac` keeps the device id, its cursors and ledger entries. The old key works until the new one is active and never after. A key still `pending` after 5 minutes is retired as `dropped`: the device keeps its old key and is not forgotten; one enrolled for the first time is revoked. A key id is never used again and no row is deleted. |
| 31 | **Ending an approval key.** `/devices/{id}/drop-approval` takes `{keyId, hostInstalled?}` and needs the device key only. In one transaction it retires that key as `dropped`, calls `LedgerPort.keyRetired`, runs `onRevoked` with `approvalOnly`, and appends `device.changed` and an audit entry; the helper gets `retire(keyId)`, which ends that key and makes no other one active, a waiting replacement included. Approvals of that key are void and the standing grants it signed are `suspended`. The device stays paired and its sockets stay open. After a rollback L34 applies the ledger line in `reconcile`, before any signature is taken. `hostInstalled: true` sets `devices.host_installed`, is taken only from the device it names, and is never cleared by this route. A key id of another device is `not_found`; a repeat changes nothing. |
| 32 | **Owner state** (R-096, SEC-162). `PUT /state/{key}` takes the three key forms of contracts section 2, for a thread that exists, checks the value against its schema and runs in one transaction. A `read` mark takes the higher `seq`: a lower one is accepted and changes nothing, one above the head is `invalid_argument`. Any other key with a `baseRev` that is not the stored `rev` is `conflict` with the stored `value` and `rev`, unless the stored value is already the same in every field, which answers the stored `rev`. So it carries no `clientOpId` and leaves no `client_ops` row. A stale epoch is `stale_epoch`. No value appears in a log or an audit entry. |
| 33 | **Unsent text ends when it is sent** (R-112). `/threads/{id}/messages` passes `composerRev` to `acceptOwnerMessage`, which clears `unsent:<threadId>` only at that revision. A text that is newer, from either device, stays, and the message is taken all the same. The cleared row keeps `null` and a higher `rev`, and `state.changed` tells every device. **Stop words** (R-122): the route first asks `EngineControl.stopsRun`. When it names a run, the message is accepted with `stops`, so that run has read it, and the run is cancelled after the commit as `/runs/{id}/cancel` does; else it is an ordinary message. **Held for L89 (R-388):** a stored message keeps the id of the device that sent it, and each block its `inputKind` and `ranges` exactly as sent; no route merges, splits or rewrites blocks. Who may teach a bot is decided from these three and from nothing else. |
| 34 | **A private thread** (R-127). When `threads.private_to` is set, one class in the gateway decides, thread by thread and without a list of the hidden ones, what every other device, a `cli` included, is given: the thread, its messages, runs, cards, drafts, blobs, owner state and usage lines are absent from every read, list, count and snapshot, a request that names one is `not_found`, its events go out as `withheld` with their `seq`, its deltas are not sent, and `PushSender` is given that device alone. No other device may answer its cards. A child thread inherits the mark. The column is set by code when the thread is made, is in no route, and never changes; when that device is revoked the thread is reachable by none. |
| 34 | **`state.changed`** goes from `onState` to every open stream, the writer's included, with `at` as the daemon's time of acceptance. It is written ahead of any waiting `message.delta` and never waits for the 50 ms of rule 18. In a slow client's queue only the newest value of a key is kept, and it is dropped only with the socket. A client that missed one reads `GET /state?after=` from its last complete page, and does so after every reconnection; the frame itself never moves that cursor (contracts section 4). |
| 35 | **Presence** is `active` from a device's frame until its `idle` frame or the end of its last socket. It is in memory only, in no table, event or log, and empty after a restart. `GET /devices` and `Presence.active()` show it. |
| 36 | **Notify again.** `/cards/{id}/notify` takes an open card, else `conflict` as in rule 21. A second call for one card within 30 seconds, whichever device asks, sends nothing and answers with the devices and times of the first, also after a restart. The 30 seconds run from the delivery, or from the first claim while none is known, by `Clock.elapsed()`, so a clock that is set changes nothing. After a restart the stored time of day decides, and one that lies in the future counts as just now. The claim is written to the store before the call, with a delivery id and the operation that asked, in a transaction that checks once more that the card is open. An operation, which is a device and its `clientOpId`, reserves its delivery id in that transaction for the whole installation, with the digest of its request, until its answer is stored, however late it comes back. The same id with another request, as for another card, is `conflict` before anything is called, also when the first card has its answer by then; once the result is known the port is not called again. `NotifyPort` sends once for each id and returns the first receivers and times for a repeat. So an old operation that never went out may send within 30 seconds of a newer one. It hands the card to `NotifyPort`, which picks the devices that can answer it; until L09b it answers `unsupported`. |
| 37 | **Files are decided by the reference** (entry 121). `gateway/files.ts` answers for a device whether it may read a file and whether it may name it in a thread (contracts section 4, `/blobs`). An upload is remembered in `meta` for its device with the media type it was sent as, for as long as an unused file is kept. The media type a device gets is that of its own upload or of the attachment, else that of the host's own file. A lane whose table shows a file in a thread adds it to the list in that file, and until then no device reads it; a route that takes a file by its digest asks `mayName`. |

## Files
```
daemon/src/gateway/{server,router,mount,auth,owner-signed,nonces,permissions,pairing,devices,identity,ports}.ts
daemon/src/gateway/{stream,coalesce,sync,snapshot,errors,offers,state,presence}.ts   daemon/src/gateway/routes/*.ts
daemon/test/gateway/      daemon/test/support/scripted-client.ts
cli/src/{main,client,keys,commands/*}.ts                      cli/test/cli/
```
`PairingBody` and `PairingAnswer` join `proto/schema/signing.json`, with their cases in the vectors file of L01.

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `reconnect.thousand_drops`, `inbox.after_reconnect` | integration | The inbox is right within 2 seconds of reconnecting, with no push. 1,000 random disconnects with random resends across two clients: both logs equal the server's, no gap, no repeat |
| `auth.request_table`, `auth.before_body`, `headers.forged`, `auth.every_route` | integration | ST-06: unsigned, wrong key, changed method, path or body, 61-second shift, a nonce used twice within five minutes: all refused. An endless body on a refused request is not read; forged proxy headers, `Host` and `Origin` give nothing; every route of the inventory refuses an unsigned call, except the four of rule 7 |
| `permissions.table`, `approval_key.k_routes` | integration | ST-03: every route against every kind equals the table; a `node` is refused on `/stream`. Every K route refuses a device signature alone, another kind of body, an old epoch and a used nonce |
| `pairing.states`, `pairing.both_answers`, `ledger.pending` | integration | A client that knows only the documented answers goes from the QR code to `enrolled`. Each state allows only the next; `pairing_pending` until both answers; the host port receives the whole signed body. ST-01: a "no", a timeout, a restart or silence on either side, for a code and for an offer at the host, leaves no row and no key. Two clients re-pair at different times; each gets `conflict` from every route of the inventory, `/stream` too, until its own ledger call; a `cli` with entries is refused; an unproven entry is `open` and changes nothing |
| `pairing.attacks`, `pairing.release_bundle`, `revoke.open_socket` | integration | ST-01: reuse, 301 seconds, a restart, cancelled, declined, a normal route while pending, guessing at full speed. The release bundle refuses a software approval key and holds no self-confirming host. ST-02: socket closed within 5 seconds, next request refused with a signed answer, `onRevoked` ran |
| `flood.paired_still_served`, `port.taken` | integration | ST-04: 1,000 bad requests a second; the paired client's requests all succeed, memory grows under 20 MB. ST-05: a taken port stops the start by name and the next start works once it is free; a client refuses an impostor |
| `enrol.offer`, `enrol.attacks`, `enrol.at_host`, `offers.times_and_spent` | integration | A second device enrols a Mac, which gets `hostTag` once. ST-68, this lane's cases: a signer without an approval key, a changed field, a revoked key, `approvePub` with `hostInstalled` and the item off, a helper that refuses. An offer 121 seconds old, from the future, with a longer life, or used or declined before a restart is refused. A `mac` at `/pair/complete` is refused. A crash after the helper's yes leaves no key in force |
| `approval_key.drop`, `approval_key.replace` | integration | ST-80, this lane's part: the old key signs until the first normal request of the replaced device and never after; a replacement that stops half-way, a kill between the helper's yes and the daemon's row included, leaves the old key in force at both, the new key retired and the device paired; a crash at each write; a retired id is refused as a new key. After a drop the hook ran once with that key id; the device still reads and denies, and no **K** route takes its key; `hostInstalled` from another device is refused |
| `state.rules`, `state.composer_rev`, `message.stop_word` | integration | Two texts from one `rev`: one stored, the other gets `conflict` with it. A lower read mark changes nothing. A repeat after a lost answer is no conflict. An earlier epoch is `stale_epoch`. One device sends while the other types on: only the sent `rev` is cleared. A `cli` cannot write. No value in a log or an event. A stop word cancels the active run and starts none; "stop at the bakery" is a message |
| `state.changed_first`, `state.lost_frame`, `presence.memory_only`, `cards.notify` | integration | During a flood of deltas to a slow client the frame leaves before every waiting delta. With one frame dropped, `GET /state?after=` brings both clients to the same state, a deletion included. Idle after a socket ends and after a restart, and in no table. A resolved card and a missing port are refused; a second call in 30 seconds reaches no port |
| `files.reference` | integration | Bytes in a private thread of another device, in a card or a message, and bytes nobody has: the same answers to a read, a message, unsent text and an upload. Bytes of another space are named only after an upload, and neither the row nor a card takes labels over. An upload ends after a day |
| `thread.private_to` | integration | A thread private to a phone, with a Mac on `/stream`, a `cli` that reads and a second Mac that was offline and comes back between two cards: over every read route, the stream, `/sync`, a snapshot, the inbox, a blob address and a push, none gets the canary, each `seq` arrives as `withheld` with no hole, and an answer from any of them is `not_found` |
| `two_devices.one_card`, `two_devices.long_silence` | integration | ST-70 (a), (c), (d), the daemon's part: approve and approve, approve and deny, two answers to one question, all in one tick: one is taken, the other gets `resolvedBy` and `resolvedAt`. A device silent for 8 days syncs by cursor; one silent for 31 days, with no mirror, by snapshot; an expired decision is refused. A second device that pairs two days after a restore has its entries applied before its first snapshot |
| `ops.idempotent`, `ops.transient_routes`, `body.limits` | integration | Every mutation route except `/state` sent twice, twice at once, and after a restart with a lost answer, has one effect and one answer. ST-79 with a fixture handler: canaries in query, body and error are in no table, event, log or crash file, and `run` is called once. An upload of 5 minutes that keeps moving succeeds, a stalled one ends after 60 seconds, a too large one is refused unread |
| `stream.join_has_no_hole`, `stream.slow_client`, `sync.snapshot_cases`, `sync.epoch_change`, `snapshot.purged_ids`, `sync.next_expected` | integration | Events committed during replay arrive once; deltas drop first, then a clean close; each reason in rule 16; snapshot plus later events equals a full replay; the mirror goes, the outbox stays. A purge, a dropped key and a revoked device that a client missed by more than 5,000 events are in `missed` of its next snapshot with their proofs; both answers carry the port's time, or `null` |
| `cli.commands`, `secrets.pass_through` | integration | Each command against a real server; approve, resume and policy are not offered. A canary reaches the carrier and is in no table, log or answer |

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `pnpm test:area gateway`, `pnpm test:area cli`, `pnpm codegen:check` | Local | all pass, with the reconnect seed printed and `PairingBody` in the generated types |
| `XINU_SEEDS=10 pnpm --filter @xinu/daemon test -- reconnect` | Local | zero lost, zero repeated for each seed |
| `ci.yml` and `mac.yml`, the test `listener` among them | Pull request | one listener: the socket, and no port in a release build; first accepted request within 3 seconds of the start |
| ST-04 and ST-05 from a second account on a real Mac | Local | pass, recorded in the live tracker; may follow the merge, not the Phase 1 gate |

## Security requirements
| Id | How |
|---|---|
| SEC-001 to SEC-004 | Only public keys are stored; a separate approval key per device; rules 9 and 10; the six digits; local confirmation through `PairingHost` |
| SEC-005, SEC-006 | Rules 14 and 31; L34 fills the ledger, and at its first start reads earlier revocations from `devices`; the device-kind table |
| SEC-158, SEC-159; SEC-162; SEC-171; SEC-172 | Rules 28 to 31 and 13; the helper's own check is L08. Rules 32 to 34 and 21; L01 redacts. Rule 24, with ST-79; L36a owns the sign-in handlers. Rules 28 to 31, with ST-80; the ledger lines are L34, the trust feed and its history L06 |
| SEC-008, SEC-013; SEC-011, SEC-012 | The socket, no port; the four exceptions of rule 7; nothing secret in an address; a node is a paired device. Rules 2, 5 and 7 |
| SEC-009; SEC-010 | Signed requests, the 60-second window, five-minute nonces, the stream challenge. Daemon key pinned at pairing; `/hello` and signed responses; the socket in the installation's own folder |
| SEC-037, SEC-041, SEC-047; SEC-108, SEC-117; SEC-127 | Rules 21, 13 and 24. Rules 15, 7, 8 and 25; pause from any client; resume only with the approval key. Local resume at the Mac is L08 |

## Audit notes
1. Race revocation against an in-flight mutation and an open upgrade.
2. Look for a route reached before the permission check, above all the WebSocket upgrade and blob streaming.
3. Commit events in a tight loop during a replay and look for a hole or a repeat at the join.
4. Try to get a software approval key into a release bundle by any flag, file or variable.
5. Swap `approvePub` between claim and confirmation, and between offer and enrolment. The helper must notice.
6. Send two different bodies with one `clientOpId` at the same moment.
7. Replay a `PairingAnswer` for another claim, and answer for the new device from the host's side.
8. Look for a way a Mac beside Xinu Host keeps an approval key in force while the policy item is off.

## Defaults for open points
| Point | Default |
|---|---|
| Server; port; `Host` list; `Origin` list; pairing | `node:http` with a small router written here; `ws` (MIT) for WebSocket; development builds only: 47615, changed only in local configuration; the fixed name `xinu`, and in development `127.0.0.1:<port>` and `localhost:<port>`; empty. The owner has 5 minutes from the claim to confirm the match; pairing a `node` is `unsupported` until L30 |
| CLI key folder; Identity key storage | `~/Library/Application Support/XinuBotCLI` on macOS, the XDG configuration folder on Linux. Development: a 0600 file. Release: the Keychain through the helper (L08), and no start without it |
| Size of a state value; a key left `pending`; an unauthenticated body | Unsent text at most 100,000 characters, `roster` at most 64 KB; 5 minutes; 10 seconds |
