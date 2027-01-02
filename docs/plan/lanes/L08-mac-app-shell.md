# L08. Mac app shell

| | |
|---|---|
| Phase | 1 |
| Size | L |
| Needs | E6, L02 |
| Unblocks | L09b, L10, L17, L21, L23, L29, L34, L35a |
| Branch | `lane/L08-mac-app-shell` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Xinu Host is the signed program on the always-on Mac: it starts and supervises the daemon, keeps the secrets, holds the
macOS permissions, confirms pairing, and gives the owner pause, Stop and an honest health view. It checks every signed
permission itself, with keys and an epoch the daemon cannot change, so a faulty daemon cannot make it send a text or
release a credential. No other program can use it to reach the Mac.

## Read first
Only these. Do not load the rest of the plan.
- `spike-results/E6.md`: the start-up arrangement and the packaging that passed, and its sentence on texting.
  `spike-results/E7.md`: how the dates are read. `03-decisions.md`: D02, D18.
- `08-rulings.md`: R-016, R-044, R-065, R-066, R-080, R-086, R-095, R-097, R-101, R-107, R-108, R-111, R-113, R-118,
  R-122.
- `07-contracts.md`: section 2, `approval_keys`; section 4, `GET /health` and the routes `/devices/enrol` and
  `/devices/{id}/drop-approval`; section 7, `DaemonModule`, `Host`, `SignedAuthority`, `ApprovalBody`, `GrantBody`,
  `ActionContent`, `Subject`, `OwnerSigned`, `OwnerBody` (kind `device`), `PairingOffer`, `Helper`; section 8, all of
  it; section 9; section 11, the rows for the supervisor limit and the grant age; section 12, the rows `run/` and
  `desktop/act-journal.jsonl`.
- `02-architecture.md`: sections 3.1, 3.2, 8 ("Kill switch"), 9, 15.
- `04-security.md`: sections 3.1, 3.2, 3.5, 3.16 and 5.2; SEC-002 to SEC-005, SEC-010, SEC-013 to SEC-018, SEC-033,
  SEC-047, SEC-057 to SEC-059, SEC-061, SEC-117, SEC-127 to SEC-129, SEC-133, SEC-144, SEC-149, SEC-158 to SEC-160,
  SEC-164, SEC-172, SEC-176; accepted risks 15, 17 and 20; tests ST-07, ST-08, ST-09, ST-14, ST-30, ST-31, ST-33, ST-55,
  ST-56, ST-68, ST-69, ST-80.
- `06-verification.md`: section 2 (fake helper); section 3 (idle memory); section 6, the Phase 1 row.
- "Interfaces" of L00 (the `XinuHost` commands, `mac.yml`, the job `host_app` of `release-mac.yml`), L01
  (`EngineControl`, the product `XinuSigning` of the package `XinuProtocol`, `offerProofText`, the vectors), L02
  (`PairingHost`, `PairingService`, `PairingBody`, `IdentityKey`, `SecretCarrier`, `DeviceService`, rules 28 to 31), L04
  (`SecretSource`), L06 (`TrustChange`, the port `hostTrust`), L35 (rules 2 to 5, the offer).

## In scope
- Xinu Host (`Xinu Host.app`, sources in `apps/mac/`): the menu-bar item, windows for pairing, for the offer of the chat
  app on this Mac, for health, switches and secrets, registration with launchd, the start and supervision of the daemon.
- The helper channel, its schema checks, every `system` operation, the calls from the helper to the daemon, the daemon's
  client and the fake helper.
- The helper's own check of a `SignedAuthority` and of a signed enrolment, as a module L18a, L18b, L23 and L30 call.
- Keychain storage, the secure form, pause and Stop at the Mac, permission health, posture, switches and "Dates".
- The release and install checks for both Mac apps; the first notarised Xinu Host, by the job `host_app`.

## Out of scope
| Do not add | Owner |
|---|---|
| The operations of `cred` (L18a, L18b), `apple.*` (L21, L23), `files` (L23), `desktop` (L29), `node` (L30), `backup` (L34) | Their switches exist here and their calls answer `unsupported` |
| The chat app Xinu Bot on the Mac, its menu-bar item and its windows | L35a, L35b: a separate, sandboxed bundle with no permissions. L35a also builds the app's end of the offer and fills in the job `mac_client` |
| The dispatch barrier, recovery and the list of actions that may have taken effect | L03. Until the Phase 1 composition gate this lane tests against L03's typed `fake-engine` |
| The daemon's check of a `SignedAuthority`; hard blocks | L06 |
| `daemon.loss_list` and the restore flow; the print window of the loss list, updates and roll-back | L34; L33, which reuses the verification script |
| The program `xinu-link`, the page "Connection" and the relay | L88. This lane supervises it as a second child when it lands: its own restart limit, its key through a pipe, the switch "Isolate" in the menu |

A fallback that starts the daemon without the helper, and a prompt that accepts a changed signature, must not exist.

## Interfaces
**Processes.** Menu bar and helper are one process, so there is one permission identity. launchd starts it through
`SMAppService` with `KeepAlive`. The daemon's signing identifier differs from the app's; it has no Keychain access group
and only the entitlements E6 listed. Xcode project and scheme are `XinuHost`.

| | Default | Fallback, only if E6 requires it |
|---|---|---|
| Who starts the daemon | The helper, as a child, with privacy responsibility disclaimed | launchd, as a second LaunchAgent |
| Channel | One end of an anonymous socket pair, inherited as descriptor 3 | `run/helper.sock` in a 0700 folder of the data folder |
| Proof of the other side | The helper checks the signature and the sealed digest manifest of the daemon's files before each start | Both ends check the peer's code signature from the connection's audit token |

**Channel.** JSON-RPC 2.0, one JSON object per line, UTF-8, at most 4 MB a line, both directions. The first call is
`system.health`; a different major `schemaVersion` closes the channel.

| `system` operation | Request | Result |
|---|---|---|
| `health` | `schemaVersion` | `schemaVersion`, `appVersion`, `macosBuild`, `bootTime`, `epoch`, `namespaces[]`, `posture[]`, `dates[]` (those only the Mac can read), `loadPerCore`, `freeDiskBytes` |
| `session_state` | none | `loggedIn`, `onConsole`, `locked`, `displayOn`, `lidClosed?` |
| `keep_awake` | `on`, `reason` (`service`, `run`), `ttlSeconds` (at most 3600) | `active` |
| `notify` | `code`, `text` (at most 200) | `shown` |
| `secret_get` | `name` | `value`, or `not_found`, `policy_blocked`, `host_locked` |
| `secret_put` | `name`, `value` | `stored`. Any name form of 07 section 8 except `daemon.identity`. For `connector.<account id>` the value is `{entry, value}`: it is written under `entered` and the rest of the bundle stays |
| `secret_store` | `name`, `value` (one JSON bundle, at most 64 KB) | `stored`. Only `connector.<account id>` and `mcp.<server id>`; there is no way to read through it |
| `secret_delete` | `name` | `deleted`, also when it was absent. Never `daemon.identity`, `backup.key` or `errands.key` |
| `local_auth` | `purpose`: `{kind: 'pair', pairingId, request, deviceId, daemonPub}`, `{kind: 'resume'}`, `{kind: 'start'}`, and L34's `{kind: 'restore', set}` and `{kind: 'backup_keep', set}`. No other purpose exists | `{ ok }`: false when the owner declined; or `timeout`, `host_locked` |
| `pairing_cancel` | `{pairingId}`: the daemon has ended this one attempt, so its window closes and nothing of it stays stored. Any other id changes nothing | `{ ok }` |
| `device_revoked` | `deviceId`, `keyIds` | `removed`: the device is forgotten and each key named is `retired` |
| `key_retired` | `keyId`, `activates?` | `retired`: the key was dropped or replaced; the device stays. Only `activates` makes a `pending` key active, and only one stored for the same device |
| `device_enrol` | `deviceId`, `keyId`, `owner` (an `OwnerSigned` of kind `device`), `offer` (a `PairingOffer`) | `stored`, or a refusal of rule 15 with nothing stored |
| `grant_revoked` | `grantId` | `recorded`: the helper refuses that grant from now on |

`namespaces[]` is `{name, switchOn, permission: 'ok' | 'missing' | 'not_asked' | 'not_needed'}`. `posture[]` is
`{check, state: 'ok' | 'fault' | 'unknown', critical}`. `dates[]` is `{kind, name, at, action}`, as in `GET /health`.

| Helper to daemon | Does |
|---|---|
| `daemon.status` | serving state, port, `paused`, `epoch`, counts of what needs the owner, as `inbox.changed` tells them to every client; `components`: each module, and `disk`, `link`, `update`, `backup`, `ledger`, `restore_test` and `restore` |
| `daemon.pairing_begin` | `{pairingId, code, qr, expiresAt}` of L02. The `pairingId` is new for every code and every offer |
| `daemon.pairing_cancel` | `{pairingId}`: ends that one attempt. Any other id changes nothing, as two offers of one Mac share a device id |
| `daemon.pairing_confirm` | `{pairingId, keyId?, hostTag?}`. For a QR pairing it calls L02's `PairingService.hostSaidYes(pairingId, keyId)`. For an offer it is `PairingService.confirmOffer`: without `hostTag` the owner declined. It answers `active` only after the new device's own answer to the six digits, or `declined`; it may take 120 seconds |
| `daemon.pairing_offer` | `{offer}`: `PairingService.openOffer`. Returns `{pairingId, deviceId, daemonPub, sixDigits, expiresAt}`, or `conflict` while an enrolled device can approve |
| `daemon.pairing_answer` | `{answer}`: `PairingService.answer` with the signed `PairingAnswer` of the chat app on this Mac, which reaches no route before it is paired. Only a signature of the offered key counts |
| `daemon.oauth_start`, `daemon.oauth_finish` | the consent screen in Xinu Host (R-065); the handlers are L36a's and answer `unsupported` until then |
| `daemon.pause`, `daemon.resume` | `EngineControl.pause` and `resume`; `pause` may carry `expectedBackAt`, when the Mac is expected back after a planned stop (R-343); the helper calls `resume` only after local authentication |
| `daemon.device_list`, `daemon.device_revoke` | `DeviceService`; the helper also retires the device's keys at once |
| `daemon.shutdown` | an orderly exit before an update or a Stop from the menu: 10 seconds, then a terminate signal, then a kill signal 3 seconds later |

None carries content from threads or cards. `daemon.loss_list` is registered and answers `unsupported` until L34.

```ts
interface HelperTransport { open(): Promise<Duplex>; onClose(fn: (why: 'exit' | 'rejected' | 'version') => void): void }
interface Helper { call<M extends HelperMethod>(m: M, p: Params<M>): Promise<Result<M>>; }          // 07 section 7
interface Dates { register(source: string, read: () => DateRow[]): void }     // in `wire` only; DateRow: a row of dates[]
function startFakeHelper(o: { fixtures: FixtureMap; switches?: SwitchMap; permissions?: PermissionMap;
  session?: Partial<SessionState>; secrets?: Record<string, string>; delayMs?: number }): Promise<FakeHelper>;
```
**Module** (R-101): `helper`, core. It fills step `helper`, where it reads `daemon.identity` once, so that
`IdentityKey.sign` is synchronous. It provides `Helper`, L02's `IdentityKey`, `PairingHost` and `SecretCarrier`, L04's
`SecretSource`, L03's `HostProbe`, L06's `hostTrust` and `Dates`; it calls `EngineControl` (L03), `pairing` and
`devices` (L02). `FakeHelper` speaks the same lines over a stream, records every call, and can drop, delay, hang or
answer any contract error; daemon tests on Linux use it.

**Helper checks** (R-016), in `Packages/HelperCore/Sources/Authority/`:
```swift
struct AuthorityRequest { let content: ActionContent; let payload: Data; let authority: SignedAuthority }
struct ExpectedOperation { let tool: String; let operation: String
  let acceptsGrant: Bool                               // false until the lane that owns the operation sets it
  let subject: (ActionContent, Data) -> Subject? }     // the same rule the daemon registered with L06
protocol AuthorityVerifying {                          // L18a, L18b and L23 call this first in every signed operation
  func verify(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws -> VerifiedAuthority
  func commitUse(_ v: VerifiedAuthority) throws        // before the effect starts; a second call for it throws
  func followUp(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws -> VerifiedAuthority  // rule 17
}
```
| Check | Daemon (`verifyAndConsume`, L06) | Helper (this lane) |
|---|---|---|
| Key | The row of `approval_keys` with the body's `keyId`, state `active`, of an enrolled device | Its own record with that `keyId`, state `active`, for a device of kind `phone` or `mac`: stored at a pairing confirmed with local authentication, or from a `device` body signed by a key it already held (rule 15) |
| Epoch | `meta.epoch` | Its own copy: set at the first confirmed pairing and when the owner accepts a restore report with local authentication, never on the daemon's word |
| Hashes | From the stored row and blob | `payloadSha256` from `payload` and the digest from `content`, as passed; it acts only on what they hold |
| Used before | `approvals.consumed_at` | Its own set of `(keyId, nonce)`, written by `commitUse`, kept until `expiresAt` |
| Approval | Expiry, digest, decision offered | Expiry, digest equal to the recomputed one, `decision` not `never`, body kind `approval` |
| Grant | State, uses, limits, age for helper-gated ones | `acceptsGrant`; `issuedAt` within the grant age of 07 section 11; `notAfter`; tool, operation, binding and subject equal the content's; its own use count against `maxUses`; not in its revoked list |
| Operation and machine | Steps 1 to 3 of the policy again; pause | `content.tool` and `.operation` equal the operation called; `content.machine` is this machine; its switch is on |
| Revocation | Database state | Only what `device_revoked`, `key_retired` and `grant_revoked` told it (accepted risk 17), and what the owner revoked in Xinu Host. `policy_known` gives all of it back, and the daemon ends in its database what has ended here. A rule that went without a signature, a closed folder and a "Never" come with `policy_closed`, at most 2,000 of each; more are refused, and the daemon keeps them alone |

Refusals are typed: `bad_signature`, `approval_mismatch`, `approval_expired`, `stale_epoch`, `device_revoked`,
`conflict` (used before), `policy_blocked` (grant not accepted or revoked), `permission_missing`, `host_locked`. Each
means that nothing was done. Mail and Slack sends never reach the helper (accepted risk 15).
`BlockedApps.refuses(target:pointerOwner:keyWindow:)` holds the bundle ids of Xinu Host and of the Xinu Bot chat app and
is true when any of the three is one of them (SEC-160). L29 calls it before every pointer and key event, on the host and
on a node, and leaves their windows out of what it observes.

**Helper state.** One Keychain item of the app holds the epoch, the enrolled devices, every approval key as
`{keyId, deviceId, pub, state}` with state `pending`, `active` or `retired`, the switches, the used approvals, the grant
counters and the revoked grants. The helper's own folder, mode 0700, is `~/Library/Application Support/XinuHost/`; it
holds `desktop/` for L29's act journal and nothing else from this lane.

**Stop command:** `/Applications/Xinu Host.app/Contents/MacOS/xinu-stop`, no arguments. Exit 0 only when
everything of this account was seen to have ended; 1 when something is left or not known, or when Xinu Bot runs in
another account only. It ends what is recorded, wherever that copy of Xinu Host was started from, and turns off the login
job of that copy. A copy without a record is named with its folder and never signalled. `xinu stop` runs the command of
the copy that is recorded and alive, and the one in the usual place when there is none. What was stopped goes to the output, a warning to the error output, also beside a 0. **Release verification:** `scripts/verify-release.sh <app or disk image>`, for Xinu Host or the Mac chat app, exit
0 only when every check of rule 27 passes.

## Behaviour
| No. | Rule |
|---|---|
| 1 | **Start.** The app runs only from its fixed path in `/Applications`, or from one folder right below it when root owns the folder and the app and no other account can change either, and only with a valid signature; elsewhere it explains and quits. Programs are started by absolute path, never by a `PATH` search. |
| 2 | Before each start of the daemon the helper checks the bundle's signature against the pinned team and identifiers, and the daemon's files against the digest manifest sealed in the bundle. A failure means no start, health `helper_signature` critical, and no prompt to accept it. |
| 3 | The daemon gets an environment built from nothing (`HOME`, `TMPDIR`, `XDG_CACHE_HOME`, `LANG`, a `PATH` of system folders), one fixed script with fixed arguments (`--port`, `--name`, `--data`), and only the channel descriptor. `NODE_OPTIONS`, `NODE_PATH`, `DYLD_*` and the caller's folder never reach it. Inspector and debugger entry are off, by the settings E6 recorded. One type, `LaunchPlan`, makes this configuration; home (`runtimes/home`), temporary files (`tmp`) and caches (`runtimes/cache`) lie under the data folder. Nothing runs in the system's background class. |
| 4 | **Supervision.** A daemon that exits is started again after 1, 2, 4 and 8 seconds. The supervisor limit of 07 section 11 applies: the fifth start within ten minutes is the last. Then it stays down, `notify` tells the owner, and the menu bar gives the reason and "Try again". A start that fails before `serve` names its step and module, and the menu bar shows both. A taken port, or a data folder that another Xinu Bot writes to, stops the start with exit code 75 and its own `reason`: it is not counted as a crash, the menu bar names the conflict, the start is tried again every 10 seconds, and no other port is used. |
| 5 | If the helper exits, the daemon closes the channel, marks every helper operation unavailable and, in the default arrangement, exits too. No daemon is left without a helper that could check it. |
| 6 | In the fallback a peer that is unsigned, of another team, or of our team with another identifier (the CLI and the chat app included) is dropped before a byte is read, and logged. The daemon applies the same check to the helper. |
| 7 | **Operations.** Requests are checked against the generated schema: unknown methods, extra fields and oversized values are refused. No operation takes script text, a shell command, a predicate or an absolute path. A call times out after 10 seconds, `local_auth` and `daemon.pairing_confirm` after 120. A read that times out is `timeout`; a write is `outcome_unknown` and the client never repeats it. Which is which stands at each method in `proto/schema/helper.json`, for both ends. At most 64 requests are open at once. |
| 8 | **Secrets.** `secret_get` answers for `daemon.identity`, `push.apns`, `backup.key`, `errands.key` and `provider.`, `hook.`, `connector.` and `mcp.` names, never for `site.` names, and logs the name only. `secret_put` refuses `site.` and `vault.` names with `policy_blocked`: only an operation that the owner signed writes those. The daemon keeps values in memory, never in the environment, arguments, files, logs or errors. The helper creates `daemon.identity` itself, once; no operation replaces it. `secret_store` writes only its two name forms and returns nothing but `stored`. `secret_delete` removes one item when its account, server, hook or provider is removed. |
| 9 | Items use the data-protection Keychain: this device only, readable after first unlock, not synchronised, in the app's access group. Before first unlock the answer is `host_locked` and the daemon waits; it never starts with a blank key. |
| 10 | The secure form is a window with masked input. It clears itself after saving, after 2 minutes and when it loses focus, and lists what each stored key is for with its date, never a value. It uses the words of the app (`daemon.secret_labels`); a key that nobody knows is “A key of a connection, saved” and its day. The name in the Keychain stands in no window. `SecretCarrier.put` carries a value typed on another device to `secret_put` and keeps nothing. A key of a model is typed for a company or for a sign-in that is there, never under a free name. The daemon is told the name and makes the sign-in; the window says that “Allow” is tapped on the phone. One that was typed while no daemon ran is found at its next start. |
| 11 | `notify` shows a fixed title chosen by `code` and plain text. `keep_awake` prevents idle sleep only and ends with its time limit or the channel. |
| 12 | **Pairing.** Only the app opens pairing, and only while the Mac is unlocked. It shows the QR code for the code's lifetime; the window is left out of screen capture, and the code is held in memory only. The window follows the attempt: when the code is claimed the picture goes, and a lock, the end of its time or of the daemon ends it. A new code cancels the attempt before it. By this path a `phone` may carry an approval key, and a `cli` or a `node` never does; a `mac` is refused here (L02) and comes only by rule 13 or 15. |
| 13 | **Offer window** (R-080, SEC-158), for the chat app on this Mac when no device can approve. Xinu Host takes a `PairingOffer` and its secret over one connection only: a service in the application group that the two apps share, where each side checks the other's team, identifier and path from the audit token: the chat app lies beside the copy of Xinu Host that runs. A link, a file, the pasteboard, an Apple event and the helper channel carry no offer. The helper checks `proof` with `XinuSigning`, refuses an offer that is not of kind `mac` or that carries an `approvePub`, and calls `daemon.pairing_offer`. It refuses a `daemonPub` that is not the identity key it holds, works the six digits out itself from `daemonPub` and `signPub`, tells the app which key and which device id the daemon named, and shows name, kind and digits in a window left out of screen capture until `expiresAt`, one offer at a time; a newer offer of the same app closes the window of its older one, and so do a lock of the Mac, `pairing_cancel` and the end of the app, up to the answer `active`. An offer whose `issuedAt` is more than 120 seconds old, that lives longer than that, or that was used before opens no window. "Confirm" needs local authentication, as in rule 14. Then the helper works `hostTag` out from the secret, calls `daemon.pairing_confirm` with it and, only on `active`, notes the device id with no approval key and returns to the app what `GET /pair/status` would say: `hostTag`, the device id, the epoch, the daemon's key and the place of this host on the link. The app's own "They match" comes over the same connection, signed by the key of the offer, and goes on as `daemon.pairing_answer`. A host that has no place on the link opens no window, since the app could not call it. Decline, timeout, a locked Mac or a closed window store nothing: `daemon.pairing_confirm` goes without `hostTag` and the app is told `refused`. |
| 14 | `PairingHost.confirm` sends `local_auth` with the whole signed pairing body. The helper checks the signature over that body with L01's `XinuSigning`, works the six digits out itself from both public keys, and shows name, kind and digits. "Confirm" needs local authentication (Touch ID, Apple Watch or the account password). On success it stores the device id and its approval key as `pending` and calls `daemon.pairing_confirm`. The key becomes `active` only on the answer `active`, which means that the owner also said "They match" on the new device (R-111). The request must name the `pairingId` of the open code. A decline on either side, a timeout, a locked Mac, wrong digits, a cancel from either end, a newer code or the end of the daemon close the window and remove what was pending; the answer is `ok: false` or a refusal, which resolves `confirm` with false. The lock counts until the pairing is final, also while the phone is waited for. No answer at all is `outcome_unknown`, never a no. A release build refuses an approval key whose kind is not `enclave`. |
| 15 | **Further devices** (SEC-158, SEC-159). Nothing but rule 14 and `device_enrol` adds an approval key. `PairingHost.enrol` calls `device_enrol` and answers true only on `stored`; `forget` calls `device_revoked` and `retire` calls `key_retired`. The helper stores the device and its `approvePub` under `keyId` only when all of this holds: `owner.keyId` is an `active` approval key of another device; the signature checks with `XinuSigning`; the body is of kind `device` and of the helper's epoch; it equals the offer in `offerId`, name, kind, `signPub`, `approvePub` and `hostInstalled`; the offer's `proof` checks by `offerProofText`; neither the offer nor `keyId` names a revoked device or a key ever used before. The times of body and offer are the daemon's to check, so that a node that was away can still take the enrolment. Otherwise the answer is `bad_signature`, `approval_mismatch`, `stale_epoch` or `device_revoked` and nothing is stored (ST-68). An offer confirmed by rule 13 answers `stored` and adds no key. After a true answer `enrol` hands the same values to `TrustFeed.enrolled` of L06. `device_enrol`, `device_revoked`, `key_retired` and `grant_revoked` answer the same when repeated, because L06 sends them again at each start (its rule 29); the same code serves them on a node (L30). |
| 16 | **Epoch.** The helper takes its epoch at the first confirmed pairing, by a code or an offer. Without one no signed action runs. After that it changes in one place: when the owner accepts a restore report in Xinu Host with local authentication (L34), the helper takes the epoch of that report. L34's restore retires the approval keys before the daemon starts; a rollback of an update (L33) keeps the records as they are. A daemon that reports another epoch in `daemon.status` changes nothing: signed operations answer `stale_epoch`, and health shows `epoch`, `mismatch`. A daemon that has not named its epoch yet is asked before the first of them. |
| 17 | **Signed operations.** `verify` runs the helper column of the table in full before anything else. `commitUse` records the approval or adds one grant use before the effect starts, so a crash cannot leave a second use. An operation whose `acceptsGrant` is false refuses every grant: all of `cred` does until L18b turns it on for Tier 2, and `apple.messages.send` while the switch `grants.apple.messages` is off. That extra switch is built here, is off at first and always needs local authentication; L23 offers it only after its audit. `host_locked` is answered before `commitUse`, so the approval stays unused. The `VerifiedAuthority` of a used approval is kept until its `expiresAt` for one later call, `followUp`: `cred.otp_latest` (L18b) with the authority of the sign-in that `release_for_fill` has just used, for the same action, account and match, once. Every other second use is refused. |
| 18 | **Pause.** "Pause" calls `daemon.pause` and shows "Paused" only on its answer. With no answer in 2 seconds the menu offers "Stop". A pause holds across restarts. A send still inside its undo time is not sent by a pause, a Stop or a crash: its card waits with "Send now" (R-107). "Resume" needs local authentication here, or the approval key from a paired device. |
| 19 | **Stop.** `xinu-stop` does not talk to the daemon. It writes the marker `incomplete`, disables and unloads our launchd jobs, sends the daemon, the helper, the agent's Chrome, containers and recorded child groups a terminate signal, and a kill signal after 3 seconds. It matches by recorded process id and start time, so an unrelated process is never killed. Every process, record and job is gone, there or not known. Only when all are gone does the marker say stopped, and the menu too; otherwise both say "Stop incomplete", and a record stays until its group is empty. A record that cannot be removed is not an end. A group whose leader is gone is ours only in the start of the Mac that its record names; without that nobody is signalled and the record stays. |
| 20 | After a Stop nothing starts at login. Opening the app shows "Stopped", or "Stop incomplete", and says that the list of actions that may have taken effect appears after a start. Starting needs `local_auth` with `start`; the daemon comes back paused, and L03's recovery fills the list in the menu-bar window and the inbox. |
| 21 | **Isolate.** `docs/operations/stop-and-isolate.md` gives the steps, with Stop before isolate, and says that isolating cuts access only. |
| 22 | **Health.** A row of the daemon that this app does not know is drawn with its title, its state and one sentence (R-343). The check runs at start, after an update, after a macOS version change, on wake and every 15 minutes. It uses status calls only and never causes a permission prompt; a prompt appears only after the owner clicks "Grant" beside a feature. "Running" needs a fresh answer of the present daemon with `serving: true`; until then it is "Starting". What could not be read is unknown and never shown as good. Every state of security section 5.2 has a row in the table below, a sentence for the owner and a test. The row of `apple.messages` shows E6's one sentence on what texting is on this host and whether the button of the chat app here is "Open in Messages" or "Copy and open Messages". |
| 23 | **Posture.** FileVault, System Integrity Protection, firewall, screen lock, automatic login off, Remote Login limits (this account and the administrators), any other program of ours that listens beyond loopback; mode, owner and access list of the data folder, the socket folders and the home folder (0700). The installation runs in a standard account of its own (SH-1), so this account being an administrator is a fault. **Administrators:** the effective ones, with nested groups followed; a list that cannot be read whole is unknown. Accounts of macOS itself, whose names begin with `_`, are left out. The owner confirms the list once in Setup with local authentication; it is kept in the helper state, and from then on only a new name is a fault (SH-6). Our programs belong to root or to this account and nobody else may write to them. Chrome belongs to root or to this account; the copy in the `Applications` folder of the home folder goes first. Automatic macOS restarts, never critical: "macOS may restart this Mac for an update. Xinu Bot then waits for your login." A check that needs rights we lack is `unknown` and shown as such. A critical fault pauses credentials and unattended writes. |
| 24 | **Switches** (R-118). Every namespace except `system`, `vault` and `cred` (R-493) has one switch, off at first, for reading and writing together. "Grant" beside it turns it on and raises the system's own prompt or folder chooser in the same click; if the owner refuses there, the switch goes back. "Texts without asking each time", which has no system prompt, asks for local authentication instead. Turning a switch off needs nothing. The state is in the helper state, so another program cannot flip it. A switched-off operation answers `permission_missing` with `details.reason: 'switched_off'`, and macOS is never asked. |
| 25 | Only the helper holds privacy grants. The daemon and its children are started with responsibility disclaimed, and E6's no-inheritance test is repeated on this build. |
| 26 | **Tests without a host.** Supervisor, Stop tool and verifier take the launchd calls, the process table and the clock as protocols, and run in `mac.yml` against a stub daemon executable, unsigned. |
| 27 | **Release.** `release-mac.yml` runs by hand on a protected tag, in the `release` environment. This lane fills in two jobs: `host_app_build` builds and tests without any secret and hands over the unsigned app; `host_app`, alone in the `release` environment, signs it with the Developer ID, notarises, staples, and publishes the digest and the build provenance. The job `mac_client` stays L00's stub until L35a, and either can fail without the other. `release.json` holds one manifest for each app, under `host` and `clientMac`; a missing app has no entry. `verify-release.sh` takes either app: it reads the bundle id, refuses any but those two, and checks the Developer ID team, the notarisation ticket, the digest against that app's manifest and the provenance, and prints which check failed. `scripts/install-mac.sh` takes either app too, installs it at its own fixed path or with `--folder <name>` in that folder of `/Applications`, and runs the check before anything is replaced, for an install, a reinstall and an update made by hand. The old and the new app change places in one step; one install runs at a time; an app that is open, or may be, is not replaced. With `--account <name>` it also installs `xinu-place`, the program of root that puts later builds in place for that account (L86). |
| 28 | **Keys by id** (R-111, SEC-172). A key that `device_enrol` stores is `active` at once, unless its device still has an active key: then it is a replacement and stays `pending` until its sign-in is complete, when `key_retired` for the old one names it in `activates` and makes it `active` in the same write. `key_retired` without that name only takes trust away (R-142): when another device drops the old key first, the device has no active key until the sign-in. A device never has two active keys, and `key_retired` for a `pending` one drops it. A `retired` key verifies nothing, not even an enrolment it signed earlier: one already stored stays, and one that comes later is refused. Its record is kept, so an old body, an old offer or a rollback never brings it back. A key or device revoked in Xinu Host is retired at once, one revoked elsewhere on the daemon's call. |
| 29 | **Dates** (R-122). One list holds every clock that can stop something: phone build, Mac profile, developer membership, the relay's bill, sign-ins, grants and the restore drill. The helper reads the profile of the installed app. The owner types the date of the membership unless E7 found a way to read it; L88b hands in the relay's bill. Other lanes hand in theirs through `Dates.register`. One system job a day raises one `notice` for each kind and date, 14 days ahead, with what to do; a date that moves starts afresh. A source that throws shows "not known" and hides no other. |
| 30 | **Setup.** A window lists the conditions of a safe installation with what to do in plain words: the standard account, the private home folder, the confirmed administrators, who can change Xinu Host and Chrome, the login item, the address for the phone, and that Xinu Bot runs. "All Set" needs every one of them verified. It changes no account itself. Nothing takes the account of Xinu Bot for the one at the screen, and nothing but the installer writes to `/Applications`: an administrator runs `install-mac.sh`, which leaves the app to root. The private-network client may belong to another account; the owner then types the name of the Mac. `xinu-stop` ends the installation of its own account only and says so when Xinu Bot runs in another one. |

| State | Component, value | Detected by |
|---|---|---|
| Host restarted | `host`, `restarted` | Boot time differs from the stored one |
| Daemon down, or stopped at the supervisor limit; stopped by the owner | `daemon`, `down`; `daemon`, `stopped` | The helper; shown in the menu bar |
| Permission missing or withdrawn; lost after an update | `permission.<namespace>`, `missing` or `lost_after_update` | Status call; comparison with the last good record |
| Mac locked | `session`, `locked` | `session_state`; operations answer `host_locked` |
| Another account at the screen | `session`, `behind` | `session_state`; a notice, no fault |
| Helper signature changed; epoch differs | `helper_signature`, `mismatch`; `epoch`, `mismatch` | Rules 2 and 6; rule 16. Signed operations stop |
| Host exposure fault | `posture.<check>`, `fault` | Rule 23 |
| A daemon part starting, or switched off after a fault (R-101) | `module.<name>`, `starting` or `degraded` | L01's module list: name and one sentence |
| A date within 14 days | `dates`, `near` | Rule 29 |
| Disk nearly full; audit chain broken; a job failing | `disk`, `low`; `audit`, `broken`; `job.<name>` | L03; L06; shown here |
| No backup, a late or failed one, a full or missing disk of the backups; the list of what was deleted; the last test; a restore | `backup`, `ledger`, `restore_test`, `restore` | L34, through `daemon.status`. `permission.backup` says only that the folder may be used |
| Browser, accounts, approvals waiting, outcome unknown | reported by L17, L18a, L20a to L23, L03 and L06 | The same screen, under "Needs you" |

## Files
```
apps/mac/project.yml                 apps/mac/App/{MenuBar,Windows,PairOffer}/          apps/mac/StopTool/
apps/mac/Packages/HelperCore/Sources/{Channel,Schema,System,Keychain,State,Authority,Enrol,Switches,Health,Posture}/
apps/mac/Packages/DaemonHost/Sources/{Supervisor,Launch,Transport}/      apps/mac/Packages/*/Tests/
daemon/src/helper/{client,transport,host-ports}.ts     daemon/test/support/fake-helper.ts     daemon/test/helper/
scripts/{verify-release.sh,install-mac.sh}     .github/workflows/release-mac.yml     docs/operations/stop-and-isolate.md
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `schema-fuzz` | unit, Swift | Random and hostile lines never crash the helper or reach a handler; script fragments in text fields stay text |
| `channel-closed` | integration, macOS | Default: no other process of the same user can find or use the socket pair. Fallback, if it ships: unsigned, other team, the CLI, a reused process id and an impostor helper are refused (ST-31) |
| `clean-start`, `planted-binary` | integration, macOS | Runtime options, another script, other arguments, an injected library and every signal leave no foreign code and no inspector (ST-07). A fake program earlier on the path or in a group-writable folder is not run (ST-08) |
| `supervision` | integration, `mac.yml` | Four restarts with back-off, the fifth start within ten minutes is the last, a notice, "Try again"; a failed step is named with its module; a taken port stops the start, is not counted and uses no other port; helper death (ST-55) |
| `fake-parity` | integration | The fake and the real helper give the same answers to one recorded script. `update-parity.json` does the same for whose word an update, its install and the way back take (L86) |
| `pairing-confirm` | integration | Decline, timeout, a locked Mac, wrong digits and a body whose signature fails leave nothing. After "Confirm" at the host alone the key is `pending` and verifies nothing; the new device's answer makes it `active`, and its "no", or silence for 120 seconds, removes it. A body of kind `mac`, and an approval key on a `cli`, store nothing; a daemon that names another key changes nothing |
| `pairing-offer` | integration, macOS | An offer by link, file, pasteboard or Apple event, from a peer of another team, identifier or path, with an `approvePub`, with a bad `proof`, 121 seconds old, longer-lived, used before, or answered with a `daemonPub` that is not the identity key: no window. Confirm with local authentication returns `hostTag` once and stores no approval key; decline, timeout, a locked Mac and a closed window return `refused` and send `daemon.pairing_confirm` without it (ST-68 (c), (d), (e)) |
| `device-enrol`, `key-ids` | unit, Swift | A body signed by an active approval key stores the new key. An unknown signer, a device key, the new device's own key, a changed field, a bad `proof`, another epoch, a revoked device, a used `keyId`: refused, and nothing is stored (ST-68 (b), (f)). A repeat answers `stored`. A replacement works only once `activates` names it, and never both; with the old key dropped between storing and sign-in, over a timeout and a restart of helper and daemon, it verifies nothing, and both sides hold the same state; an `activates` for a key of another device changes nothing; a retired key signs nothing new, and an old body or a rolled-back daemon brings nothing back; `history` activates nothing (ST-80, helper half) |
| `blocked-apps` | unit, Swift | Either bundle id as target, as owner of the window under the pointer or as key window is refused, also with another app named as target (ST-69, helper half; L29 repeats it with real events) |
| `secrets` | integration | The allowlist, the `site.` refusal, the identity made once; `secret_store` refuses other names and cannot read (ST-62, helper half); a canary is in no log, error, argument or environment (ST-30) |
| `keychain-isolation`, `privacy-grants` | host check | The daemon and a shell job cannot read an item. The daemon, a shell job and their children cannot read the Messages store or capture the screen (ST-33) |
| `authority-vectors` | unit, Swift | Every case of `proto/vectors/signing-v1.json` gives the listed canonical text, digest and verdict |
| `authority-refusals` | unit, Swift | A key the helper did not enrol, a device key, a changed payload byte, a changed target, another operation, another machine, an expired approval, one used before, two uses at once, a `never`, a grant of 31 days, of an earlier epoch, past `notAfter`, over `maxUses`, with another subject, revoked, or sent to an operation that accepts none: each refused with its code and nothing recorded as done (ST-14). The follow-up of rule 17 works once for the same action and account, and not for another operation, another account, a second time or after expiry |
| `epoch-local` | integration | A daemon that reports a new epoch changes nothing. Only an accepted restore report with local authentication moves the epoch |
| `pause-2s`, `stop-hung` | integration, `mac.yml` | Pause stops three busy runs of the fake engine in 2 seconds and survives a restart. Stop works with the daemon suspended by a signal, kills only recorded processes, and nothing returns at login (ST-55) |
| `install-check` | integration, macOS | For each of the two apps: an unsigned, other-team, un-notarised, altered and unproven build is each refused by name before anything is replaced; a good one installs. A third bundle id is refused (ST-56) |
| `health-states`, `posture` | unit | Each row of the health table from stubbed probes, and no probe can prompt. Each protection off in turn, and a new administrator, is named within one cycle (ST-09). With the membership of the real server, two people, an account of macOS and root, a confirmed list is no fault |
| `switches-default-off`, `dates` | unit | All off after install; "Grant" turns one on and a refused system prompt turns it back; texts without asking ask for local authentication; an off switch is checked before permission and before any signed check. Each kind of date gives one notice at 14 days and none again; a failing source hides no other |

## Gate
| Command or check | Passes when |
|---|---|
| Local and pull request (`mac.yml`): `pnpm xcode:generate`, then `xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS'` | green |
| Local and pull request: `pnpm check`; `pnpm test:area helper` | green on Linux with the fake, and on macOS |
| Local: `channel-closed`, `keychain-isolation`, `privacy-grants`, on a signed build, with a second standard account | every attempt refused; recorded outside the repository |
| Local: `pause-2s`, 20 times | no dispatch later than 2 seconds after the click |
| Protected branch: `release-mac.yml` once on a test tag, then `scripts/verify-release.sh` on the artefact of `host_app` and on the five bad builds | exit 0 for the real build only |
| Local: idle memory, 5 minutes of waiting, then 5 of sampling | helper at or under 60 MB, daemon at or under 150 MB |

Host steps need the owner's go-ahead. `mac.yml` signs nothing.

## Security requirements
| Id | How |
|---|---|
| SEC-003, SEC-004, SEC-005 | Rules 12 to 15: the code in memory, the fixed states, local confirmation, a revocation that removes the key |
| SEC-010, SEC-013 to SEC-018 | Rules 1 to 5, 8 and 23: the identity key, the checked start, modes, absolute paths, posture |
| SEC-033 | "Helper checks" and rules 16 and 17: own keys, own epoch, both hashes, single use, grant age |
| SEC-047, SEC-149 | Rules 8 to 10; `secret_store` |
| SEC-057, SEC-058, SEC-059, SEC-061 | Rules 6, 7, 24 and 25; the default channel |
| SEC-117; SEC-127, SEC-128, SEC-129 | Names only in logs; rules 18 to 21 |
| SEC-133, SEC-144, SEC-164 | Rule 27; the script and the install check take the chat app too |
| SEC-158, SEC-159 | Rules 13, 15 and 28: the helper checks the enrolling signature itself; digits and local authentication at the offer window; beside Xinu Host an approval key comes only from a body signed on another device |
| SEC-160 | `BlockedApps`, which L29 and L30 call |
| SEC-172 | Rules 14 to 16 and 28: keys by id, `pending` until both answers or the end of the sign-in, retired for good |
| SEC-176 | Rule 4, the module `helper` and the rows `module.<name>` |

## Audit notes
1. As the same user, try to reach a helper operation or the identity key without being the daemon the helper started.
2. Pair with a daemon that lies about the approval key, the name, the digits or the new device's answer.
3. Give the verifier a valid approval for another operation, machine or payload, and the same approval twice at once.
4. Make the daemon announce a new epoch, key, retirement or grant, and look for anything the helper takes on its word.
5. Look for a path that shows a permission prompt without a click, or treats `unknown` as healthy.
6. Suspend the daemon, then pause, Stop and log in again. Install an altered build by hand.
7. Hand the helper an enrolment the owner did not sign, an old body for a retired key, and an offer by another way.

## Defaults for open points
| Point | Default |
|---|---|
| Peer check on the daemon side, fallback only | A small signed Swift tool given the open socket as a descriptor, unless E6 proved another way |
| How the offer reaches Xinu Host | One XPC service named in the shared application group, both peers checked by audit token. L35a builds the app's end and may propose another carrier that checks both signatures and can return `hostTag`; never a link, a file or the pasteboard |
| An approval key for the chat app beside Xinu Host | The helper cannot read the policy item. It takes such a key only from a `device` body signed on another device, which names `hostInstalled`, and never from the offer window |
| A helper-gated grant for texts or Tier 2 | For texts refused until `grants.apple.messages` is on. For Tier 2 refused until L18b ships; from then on the owner's signed grant decides |
| Appearance; launchd labels and bundle ids | Standard menu and system windows. A prefix read from an ignored local file; the repository holds a placeholder |
