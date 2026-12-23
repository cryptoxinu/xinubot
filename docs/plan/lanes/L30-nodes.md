# L30. Nodes

| | |
|---|---|
| Phase | L30a: 4. L30b: 5, after L29 |
| Size | L30a: M. L30b: S |
| Needs | L30a: L08, L35a. L30b: L29, L30a |
| Unblocks | L30a: L50a, L30b. L30b: L50c, the macOS guest tier of L31, L33 |
| Branch | `lane/L30a-nodes`, `lane/L30b-node-screen` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Amended by R-191: two slices

The owner's other Mac takes part from Phase 4, without its screen, so that app jobs can run where the owner's apps
are. The screen follows with L29.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L30a, the node | 4 | L08, L35a | 1 to 5, 7 to 15, 17 to 20, 23 to 27; in rule 16 the part on queued calls | all but those of L30b | all but those that name the screen or a desktop lease | the gate below without its desktop rows |
| L30b, the node's screen | 5 | L29, L30a | 6, 21, 22; in rule 16 the desktop lease and the cursor; registration with L29's `MachineDirectory` and of the node's screen as a source of the view (R-197) | the `desktop` routing and the screen grant | those that name the screen or a desktop lease | the desktop rows of the gate; node isolation tests |

In L30a the registry of machines is `NodeRegistry` alone; `MachineDirectory` is joined in L30b. The namespace `apps`
of L50a, which reaches only a job's own folder in the helper's container, joins what a node may offer; `files`, a
shell, Apple data, a browser and credentials stay in the "Never" column.


## Goal
The owner's other Mac is the machine on which desktop control runs, because the host is normally locked. A **node** is
Xinu Host, the same signed app, on that Mac, dialling in to `xinud` over the private network and lending its screen and
apps. The owner approves what each node offers, sees the machine's name on every approval and can revoke it at once. The
node checks every signature itself, against keys it holds.

## Read first
Only these. Do not load the rest of the plan.
- `02-architecture.md` sections 3.2 ("Namespaces", "The helper checks for itself") and, in section 10, "Desktop control"
  and "Nodes"; `03-decisions.md` D17, D22
- `04-security.md` SEC-001, SEC-003, SEC-004, SEC-005, SEC-009, SEC-010, SEC-013, SEC-041, SEC-059, SEC-062, SEC-063,
  SEC-107, SEC-147, SEC-158, SEC-159, SEC-160, SEC-172; ST-01, ST-02, ST-54, ST-69 and ST-80 (the node parts)
- `06-verification.md` section 4.2 (pairing, revocation, the `node` row) and the Phase 6 row of section 6
- `07-contracts.md` sections 2 (`devices`, `approval_keys`, `policy_items`, `actions`, `leases`), 3 (`device.changed`,
  `lease.changed`), 4 (`/pair/complete`, `/pair/status`, `WS /node`, `/policy/pending`, `/policy/confirm`,
  `/devices/{id}/revoke`), 7 (`Subject.app`, `SignedAuthority`, `PairingOffer`, `DaemonModule`, `Helper`), 8 (`system`,
  `desktop`, `node`), 9 (`node_offline`), 11 (pairing code, sockets of a revoked device, grant age)
- `08-rulings.md` R-012, R-016, R-027, R-033, R-043, R-068, R-080, R-095, R-097, R-101, R-105, R-111, R-126
- "Interfaces" of L02 (pairing, `mountSocket`, signed challenge, `onRevoked`), L06 (policy items, `TrustFeed`,
  `ProposedAction.apps`), L08 (operation handlers, `HelperCore` with `Enrol`, keys by id, `BlockedApps`, switches,
  signature checks), L09a (`Surface`, the parity registry), L34 (`LossList`), L29 (`MachineDirectory`, `desktop.*`,
  `CommitReader`, the act journal)

## In scope
- Node mode in Xinu Host: pair, dial in on `WS /node`, serve approved operations, show status, disconnect.
- Node pairing, the owner-approved list of namespaces, the separate screen grant, revocation.
- `node.hello` and `node.capabilities`, routing of a helper call to a named machine, and registration with L29's
  `MachineDirectory`.
- The host watch: a node raises a local notice when the host cannot be reached.
- Rules for a node that goes offline during an action.

## Out of scope
- A second daemon, a copy of the database, or any failover of `xinud` to a node.
- A shell, files, Apple data or a browser on a node, and credentials: rule 7 lists what is never offered.
- A phone as a node, and any camera, microphone or location: no node offers them at launch (SEC-063).
- Creating or running a guest: L31. Any new desktop operation: L29. The phone's own unreachable-host notice: L09b.

## Interfaces
**Transport.** `WS /v1/node`, for devices of `kind = node` only. It opens with the signed challenge of `/stream`: the
daemon sends `{challenge}`, the node answers `{epoch, after: 0, signature}`. After that it carries JSON-RPC 2.0 frames
and nothing else, never a conversation event. The daemon calls operations; the node calls only `node.hello`. The node
opens no port.

```ts
// node -> xinud, the first call
'node.hello': { params: { protocolVersion: number; appVersion: string; osVersion: string; platform: 'mac' };
                result: { epoch: number; approved: ApprovedNamespaces;
                  approvers: { deviceId: string; name: string; keyId: string; approvePub: string }[] } }   // rule 2
// xinud -> node, after hello and before each lease; the reply is stored in devices.capabilities
'node.capabilities': { params: {}; result: { namespaces: { name: string; operations: string[];
                switchOn: boolean; permission: 'ok' | 'missing' | 'not_needed' }[] } }
type ApprovedNamespaces = Record<string, { read: Setting; write: Setting }>;           // devices.namespaces
type Setting = 'allow' | 'always_ask' | 'block';
// every routed call wraps the ordinary helper operation; content, payload and authority stay inside params
interface NodeCall { id: string; method: HelperMethod; params: unknown; deadlineMs: number }
// daemon/src/nodes/
interface NodeInfo { id: string /* dev_ */; name: string; role: 'node' | 'vm'; online: boolean;
  session: 'unlocked' | 'locked' | 'unknown'; namespaces: string[]; lastSeenAt: number }
interface NodeRegistry {
  list(): NodeInfo[];
  helperFor(machine: Machine): Helper;                   // 'host' returns the local helper
  onOffline(fn: (deviceId: string) => void): void;
}
```

**What a node may offer**, a second Mac and a guest alike

| May be approved | Always served | Never |
|---|---|---|
| `desktop.*`; `system.health`, `session_state`, `keep_awake`, `notify` | `system.device_enrol`, `key_retired`, `device_revoked`, `grant_revoked`, served by L08's `HelperCore`: it checks the first itself, and the others only take trust away | `cred.*`, `files.*`, `apple.*`, `secret_get`, `secret_put`, `secret_store`, `local_auth` |

**Storage, no new tables or columns.** A node is a row in `devices` with `kind = node`. `namespaces` holds the
owner-approved list and `capabilities` the node's last report. The owner's choices are `policy_items` of kind
`thing_setting`, staged with `POST /policy/pending` and signed with `POST /policy/confirm`. The confirming transaction
also writes `devices.namespaces`.

| `key` | `value` | Default |
|---|---|---|
| `node:<deviceId>:role` | `"node"` or `"vm"`, chosen by the owner at pairing, never claimed by the device | `"node"` |
| `node:<deviceId>:ns:<namespace>` | `{ read: Setting, write: Setting }` | block |
| `node:<deviceId>:cap:screen` | `Setting` | block |

- **On the node:** its device key, the pinned daemon key and the approval keys by `keyId`, retired ones included, in its
  Keychain; the approved list, the epoch and L29's act journal in the helper's folder. All are `metadata`.
- **Screen** `node`, a `Surface` registered once for the iPhone and the Mac: a node's page with its state, the editor
  for namespaces and the screen grant, each approval key's fingerprint, and each enrolment the node refused with its
  reason.
- **Module** (R-101): `nodes`, not core. Provides `nodes` (`NodeRegistry`); requires `devices` (L02), `effects` (L03),
  `policy` and `trust` (L06) and `machines` (L29). Its `wire` mounts `/node`.
- **Errors.** `node_offline` (retryable), `device_revoked`, `permission_missing`, `policy_blocked`, `host_locked`,
  `stale_epoch`, `approval_mismatch`, `bad_signature`, `timeout`, `unsupported`, `outcome_unknown`.

## Behaviour
1. **Pairing.** A node pairs through the states of R-080 and R-111: a one-time code shown on the host, a six-digit value
   on both screens, and two answers, one at the host with local authentication and one at the node. Before both, no row,
   socket or key is active. The host also shows the pairing text, for a Mac that cannot scan. The node makes its own key
   in its Secure Enclave and pins the daemon's identity key. It enrols no approval key of its own.
2. **Trust by key.** At pairing the node shows a short fingerprint for each `active` approval key that was enrolled by
   QR code, and later for each key it could not take from the feed (rules 11 and 12). The owner compares it with that
   device and confirms with local authentication at the node, which stores the key under its `keyId` as the host helper
   does. Every other key comes only through `device_enrol`, checked by L08's `Enrol` against a key the node already
   holds. After a confirmation the node connects again, so that the trust feed starts over. The daemon alone can never
   add or replace a key.
3. Pairing grants nothing. The owner picks namespaces in either app and signs with an approval key. Until then every
   routed call returns `policy_blocked`.
4. A device of `kind = node` may use `WS /node` only. `/stream` and every other route refuse it.
5. **Three gates for every call.** A call runs only if the node reports the operation, the owner approved its namespace
   for that node, and the local switch on the node is on (SEC-059). The daemon checks the first two before sending. The
   node checks its own copy of the approved list and its switch again.
6. The screen needs its own grant beside the namespace: `desktop.observe` and `desktop.act` need both, and L29's app
   grant or approval on top. L29's rules 14, 15, 26 and 27 hold on a node. Its own helper reads the fields of a commit
   and reads them again just before the click; `ProposedAction.apps` comes from its observation; `BlockedApps.refuses`
   runs before every pointer and key event, whatever the daemon sends; and a click that needs the owner is made at that
   Mac, which the card names.
7. The daemon never routes, and a node never serves, an operation in the "Never" column, whatever either side claims.
   A namespace or operation that appears in a later version of the node's app starts as block and raises one `notice`.
8. **Routing.** `helperFor` sends a call to exactly the machine named. An unknown machine is `not_found`. It never tries
   another, and "node offline" never means "use the host".
9. `actions.machine` and the `nodeId` of an app grant hold the device id. The approval card, the progress line and the
   audit entry show the device's name as the owner set it, with "host" for the host Mac. Two devices cannot share a
   name.
10. An approval or an app grant for one machine is not valid on another: the machine is in the `ActionContent` and in
    the subject.
11. **Trust first.** After `node.hello` the daemon calls `TrustFeed.attach(deviceId, send)` (L06, rule 29). The feed
    first takes trust away, for keys, devices and grants of every epoch, then sends each `active` key's enrolment. Until
    `attach` resolves, the node is not `online` and gets no other operation, `node.capabilities` included. An enrolment
    that the node refuses counts as answered: the node's page shows it, and every authority by that key is refused until
    the owner confirms the key at the node by rule 2. Any other failure, `stale_epoch` included, rejects `send`: the
    node stays unserved until its next connection.
12. **A retired signer** (R-135). An enrolment whose signer is not `active` at the node is refused, because the node
    cannot tell when it was signed; the owner confirms that key by its fingerprint (rule 2). An enrolment the node took
    while the signer was active stays in force. A replacement works at the node only after the old key is retired there,
    and never both. The node verifies `content`, `payload` and `authority` itself, as the local helper does, with its
    own copy of the epoch.
13. A second connection from the same device replaces the first. The old socket is closed and its queued calls dropped.
14. Results from a node carry `untrusted`, whatever the operation, and are capped at 4 MB a call.
15. **Offline, sleep and lock.** The two ends exchange a ping every 15 seconds. After 30 seconds of silence the node is
    offline.
16. When the socket closes, the node stops its desktop lease, hides the cursor, and discards every call it has not
    started. A discarded call can never run later.
17. A call for a node that is offline fails as `node_offline` before dispatch, and its action is `superseded`. A read in
    flight when the node drops fails the same way. The run may ask again.
18. An action that is `dispatched` but whose call was not yet written to the socket goes to `failed`, since it did not
    happen.
19. An effect already sent becomes `unconfirmed` and the run `outcome_unknown`. When the node returns within 24 hours
    the daemon asks once with `lookupOnly: true`. A recorded result settles the action. No record leaves it
    `unconfirmed` and the owner is asked. Code never sends the act again, also after a restart of the node, whose
    journal is on disk.
20. A call carries a time limit in milliseconds, counted by the node from receipt. When it passes, the node stops and
    answers `timeout`. No clock comparison between machines is needed.
21. A locked node returns `host_locked`. The target order in L29 moves on only if no lease was taken yet.
22. A node on battery is not kept awake, except during a desktop lease.
23. **Epoch.** If the daemon's epoch differs from the node's, the node drops all queued calls and answers `stale_epoch`.
    It takes the new epoch only after local authentication at the node. Authorities of the old epoch are then refused;
    the keys stay, and the feed sends the retirements of every epoch, so none comes back. After a restore the daemon has
    a new identity key, so the node must pair again.
24. **Revocation.** Revoking a node closes its socket within 5 seconds, ends its leases, moves `proposed` and `approved`
    actions that name it to `superseded`, and revokes app grants whose subject names it. The revocation is written to
    the ledger through the hook L02 already uses. Its next connection gets `device_revoked`, signed by the daemon's
    identity key.
25. On that signed answer, and on no other, the node deletes its key, the approved list and the journal, and shows that
    it is no longer paired. It can return only by pairing again, as a new device id with every namespace blocked.
26. **Watching the host.** A node that is awake and on the private network and cannot reach the daemon shows one local
    notification: when the host was last seen, and that it may be off, offline or waiting for a login. It clears on
    contact.
27. If the node itself is off the private network it says that instead and does not blame the host. If something answers
    but fails the daemon's identity check, the notice says the host could not be verified, and the node sends nothing.

## Files
- `daemon/src/nodes/`: `registry.ts`, `router.ts`, `session.ts`, `policy-keys.ts`; tests in `daemon/test/nodes/`
- `apps/mac/` package `Node`: `NodeClient`, `NodePairingView`, `HostWatch`; reuses the helper's operation handlers
- `apps/shared/Packages/XinuFeatures/Sources/Nodes/`: the node page and the namespace editor, with one line in
  `Registry/Registrations.swift` for both platforms; nodes through L34's `LossList.source`, one `LossItem` for each
- A fake node in `daemon/test/nodes/fake-node.ts` that can drop, stall, replay and lie about its capabilities

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `node_pairing` | integration | The ST-01 cases for a node; no row or key is active after one answer of two; after pairing every call is blocked |
| `node_role_limits` | integration | A node key is refused on `/stream` and every other route in the inventory; a phone, Mac client or CLI key is refused on `/node` (ST-54) |
| `three_gates` | unit | All eight combinations of reported, approved and switched on; only one allows |
| `screen_grant` | unit | The `desktop` namespace does not imply the screen, nor the screen the namespace; camera, microphone and location are not in any list and answer `unsupported` |
| `namespace_needs_face_id` | integration | A namespace staged but not signed, or signed by a device key, stays blocked |
| `node_own_apps` | integration (Mac) | The node part of ST-69: L29's `own_apps_untouchable` passes there, and a daemon that asks for either app by name or by pixel is refused |
| `node_commit_fields` | integration (Mac) | L29's `commit_snapshot` and `owner_clicks` pass on the node with a daemon that reports stale fields: the node reads for itself and answers `approval_mismatch` |
| `trust_first` | integration | Nothing but the four trust operations reaches the node before `attach` resolves; a revocation made while it was offline is applied before the first call; a dropped feed leaves it unserved |
| `node_approval_keys` | integration | A key enrolled by a body the node can check is accepted; an unsigned one, one signed by an unknown key and one from a hostile daemon are not; a retired key stops at once, and a replacement works only after it |
| `fresh_node_trust` | integration | ST-80 on a node paired today: a key whose signer has been revoked is refused and shown, whether its offer was signed before or after that, and works once its fingerprint is confirmed at the node; a grant or approval of the revoked signer is refused for good; a node that took the key while the signer was active needs nothing |
| `wrong_machine` | integration | An approval or app grant for machine A is refused on machine B, by the daemon and by the node |
| `card_names_machine` | integration and UI | Every approval, progress line and audit entry carries the device's name |
| `drop_before_send`, `drop_after_send` | integration | `failed` in the first case, `unconfirmed` in the second; the fake counts at most one act |
| `offline_is_not_host` | integration | With the node offline a call answers `node_offline`; the host helper receives nothing |
| `reconnect_lookup` | integration | A journal hit settles the action; a miss asks the owner; 100 random drops give no repeat |
| `late_call` | integration (Mac) | A call queued before a drop does not run after it |
| `node_epoch` | integration | A new epoch alone changes nothing at the node; after it is taken an authority from the old one is refused, the keys still work, and one retired in an earlier epoch does not |
| `revocation` | integration | Socket closed within 5 s, open actions void, next connection refused, ledger entry written (ST-02, ST-54); an unsigned `device_revoked` wipes nothing |
| `never_offered` | integration | Every operation in the "Never" column is refused even if a hostile daemon or node offers it |
| `host_watch` | unit, fake clock | One notice after the limit, none while asleep or off the network, a different one for a failed identity check |
| `daemon.nodes` | integration | The built daemon starts, a fake node pairs, connects and answers `computer.apps`; with the module off the socket is refused and the daemon serves |

## Gate
| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area nodes` and `pnpm test:area gateway` | Local and pull request | All green |
| `mac.yml` | Pull request | `Node` package tests, the namespace editor on both platforms, the parity test and the machine name on cards pass |
| Two-Mac check with a signed test build, host locked | Local | L29's task gate passes on the node with the cursor visible, touching the node's mouse pauses it, and one real task of the owner is done there while they watch |
| Same setup: close the node's lid during an act, 10 times | Local | No repeated act; each outcome is right or `unconfirmed` |
| Same setup, chat app open on the node | Local | `node_own_apps`, `node_commit_fields` and `fresh_node_trust` pass |
| Same setup: revoke during a task | Local | Input stops, the socket closes within 5 seconds, reconnection is refused |
| Host script with one idle node | Local | Daemon at or under 150 MB; node helper at or under 60 MB |

## Security requirements
| Id | How |
|---|---|
| SEC-001, SEC-003, SEC-004, SEC-005 | The pairing and revocation path of a phone, with a key that cannot be exported. |
| SEC-009, SEC-010 | The socket opens by signing a fresh challenge; the node pins the daemon's key. |
| SEC-013 | The node dials out and listens on nothing; it counts as a paired device in the network rule. |
| SEC-024 | Results from a node are labelled in code, untrusted always. |
| SEC-030, SEC-033, SEC-034, SEC-035 | Machine in the digest and the subject; the node verifies; revocation is checked before dispatch. |
| SEC-041 | Approving a namespace or the screen is a policy change signed with an approval key. |
| SEC-057, SEC-059, SEC-060, SEC-062 | The same typed operations, local switches, refusals and takeover rules run on the node. |
| SEC-063 | Own key, owner-approved namespaces, `/node` only, a separate screen grant; no camera, microphone or location. |
| SEC-158 to SEC-160 | Rules 2, 6 and 11; a chat app beside a node counts as `hostInstalled`. |
| SEC-172 | Rules 2, 11, 12 and 23: keys by id, an unknown or retired signer never trusted, retired for good (ST-80). |
| SEC-107, SEC-108 | No retry after a drop; one result per action id. |
| SEC-147 | A node's revocation reaches the ledger. |

## Audit notes
1. Act as a hostile node: claim extra namespaces, another device's id, a `vm` role, huge results, results for calls
   that were never made.
2. Act as a faulty daemon: send a commit without an authority, an authority for another machine, a new approval key, a
   new epoch, an enrolment by a retired signer, or leave out a retirement.
3. Race a disconnect against dispatch. Look for any path where an act runs after the owner was told it did not.
4. Check that no code path treats "node offline" as "use the host".
5. Try every ordinary client route with a node key.
6. Check that a phone key cannot pair as a node, and that no setting makes a node offer a camera, microphone or
   location.

## Defaults for open points
| Point | Default |
|---|---|
| Nodes at the same time | 3 |
| Choosing between two ready nodes | The one with the most recent physical input; ties by name |
| Reconnect | Exponential, 1 second to 60 seconds, with jitter |
| Host watch | After 10 minutes without contact, at most one notice in 24 hours |
| Apple data on a node | Not offered: its accounts belong to the host, and only the `app` subject names a machine |
| Device names; journal size | At most 40 characters, invisible characters removed; 1,000 entries |
| Node app updates | The same owner-confirmed flow as the host, built in L33 |
