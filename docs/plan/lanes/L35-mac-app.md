# L35. Mac app

| | |
|---|---|
| Phase | L35a: 2. L35b: 5 |
| Size | L35a: L. L35b: M |
| Needs | L35a: L08, L09b. L35b: L25b, L35a |
| Unblocks | L35a: L35b, L89a. Both: L33 |
| Branch | `lane/L35a-mac-app`; `lane/L35b-mac-desktop` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
A native Mac app that is the equal of the iPhone app: the same bots, threads, cards, inbox and settings, from the same
packages, in step with the phone within a second. A Mac with Touch ID can approve. L35b adds what a Mac does better: a
menu-bar item, a quick question from anywhere, several windows, the keyboard, drag and drop.

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L35a, the Mac app | 2 | L08, L09b | 1 to 31, 43 to 45 | group A | table A | list A |
| L35b, what a Mac does better | 5 | L25b, L35a | 32 to 42 | group B | table B | list B |

**L35a joins in two pull requests** (R-581). The first holds pairing, the approval key, approve and deny, revoking a device, the
row `second_device` of "Set up" with the line "Only one device can approve" in Health, and their tests. It comes before the
first real account (R-333). The second holds the rest.

## Read first
- `docs/design/DESIGN.md` sections 2 to 6, 10 and 11, and the Mac windows of `docs/design/screens.html`: the look.
- `08-rulings.md` R-350 to R-356 (the link) and R-519 (a further Mac finds the host without an address).
- `08-rulings.md` R-095 to R-098, R-010, R-011, R-016, R-043, R-044, R-080, R-106 to R-109, R-111, R-112, R-118, R-122,
  R-126.
- `07-contracts.md` section 2 (`devices`, `approval_keys`, `drafts`, `cards`, `owner_state`; "Undo" and "Drafts"),
  section 3 (`state.changed`, `draft.changed`, `card.updated`, `card.seen`, `inbox.changed`, `device.changed`, the
  `presence` frame), section 4 (`POST /devices/enrol`, `GET /pair/status`, `POST /hello`, `GET /setup`, `GET /snapshot`,
  `GET /state`, `PUT /state/{key}`, `POST /cards/{id}/notify`, `POST /cards/{id}/answer`, `POST /sync/ledger`), section
  5 (`draft`, `approval`), section 7 (`OwnerBody` of kind `device`, `PairingOffer`, `ClientEntry`), section 8
  (`system.device_enrol`, `daemon.pairing_offer`), section 11 (undo time, hand-off, push hold, device offline limit,
  unsent text, sync between two apps, offer of a Mac).
- `04-security.md` sections 3.1, 3.2 and 5.2; SEC-001 to SEC-005, SEC-009, SEC-010, SEC-036 to SEC-038, SEC-042,
  SEC-060, SEC-109, SEC-126, SEC-133, SEC-144, SEC-157 to SEC-164, SEC-169, SEC-172; accepted risks 2 and 20; ST-02,
  ST-05, ST-13, ST-15, ST-30, ST-56, ST-68, ST-69 (its Phase 2 part), ST-70, ST-71, ST-76 (display).
- `06-verification.md` sections 2, 3 (the Mac client rows) and 4.2 (the two-device cases). `03-decisions.md` D22, D23,
  D38. `02-architecture.md` sections 3.2 and 3.4.
- "Interfaces" of L09 (packages, signers, `SyncEngine`, `Outbox`, `OwnerStateStore`, the card framework, `CardHarness`,
  the scripted server; rules 47 and 48, "After Send" and "Set up"), L02 (`PairingAnswer`), L08 (pairing confirmation,
  `local_auth`, the fixed path of Xinu Host) and, for L35b, L25 (`ScreenState`, design tokens, the screens of L25a and
  L25b).
- Apple's documentation for each system call this brief names. Check names and availability there before writing code.

Two later lanes add parts to this app through the shared packages and change no rule here: L47b (the switch "Let my
bots find files on this Mac" and the answer to a search, R-181) and L48a (pickers, paste, drop and the
viewer for what a bot sends, R-182).

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| The eight shared packages are built for both platforms, with the names this brief uses: `MirrorVault`, `KeyVault`, `LinkOpener`, `VerifiedApproval`, `CardPart`, `PairingOffer`, the two-engine test support | `apps/shared/Packages/` (`XinuSync`, `XinuPlatform`, `XinuCards`, `XinuProtocol`, `XinuSecurity`, `XinuStore`, `XinuKit`, `XinuFeatures`) | L35a writes the app target and the macOS side of the seams, and no second copy of anything in them |
| The Mac app itself is a folder with one sentence | `apps/mac-client/README.md` | Everything of group A is new |
| The routes of rules 3, 7 and 23 and the policy item of rule 5 are built | `proto/schema/routes.json` (`/devices/enrol`, `/pair/status`, `/sync/ledger`, `/cards/{id}/notify`), `daemon/src/policy/signed-items.ts` (`mac_approval_on_host`) | Used as they are |
| The built pairing reads a host address out of the scanned code, and `PairingOffer` names no place at all | `XinuSync/Sources/XinuSync/Pairing.swift` (`PairingCode.host`), `XinuProtocol` (`PairingOffer`) | L88a puts `link: { id, relays }` in place of the address (R-352). Rules 2 and 3 are written for that: this app never asks for an address (R-519) |
| L09b and L88a are not merged | `PROGRESS.md` | L35a opens after both. "Set up", the inbox and the draft card after Send are L09b's views, placed here |
| The look is drawn and written down, for Mac windows too | `docs/design/DESIGN.md` sections 2 to 6, 10 ("Mac") and 11; `docs/design/screens.html` | Rule 15 says what the window holds; every size, colour and distance is the design file's, and where the two differ in a number the design file is right |
| For L35b: a `quoted` and an `attached` range are in the protocol, and the daemon keeps what is not the owner's own words out of "remember" and marks it | `proto/schema/common.json` (`InputKind`), `daemon/src/runtime/input.ts` | Rules 36 and 39 send those kinds and add nothing to the daemon |
| For L35b: a card is denied with the device's key and approved only with a signature | `daemon/src/gateway/`, `daemon/src/policy/routes.ts` | Rule 32 offers Deny in the menu-bar panel and never Approve, and that is the daemon's rule as well as the panel's |
| For L35b: the screens it places on the Mac (L25a, L25b) and kept views in windows (L90b) are not merged | | L35b opens after L25b, as the build plan says. Its rules 32 to 42 are right as they stand but for the one question of rule 33 |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| A real Mac with Touch ID, his phone, and his go-ahead for each step on it | At list A's two rows on a real Mac | Those rows stay open; the hosted runner proves the rest |
| The signing identity and the notarisation of the release, in the repository's protected secrets | Before `release-mac.yml` runs on a protected tag | No release build; test builds are signed with a throwaway identity |
| One scan with the phone and "They match" | When he first opens the app on a Mac | The app shows its code and waits |
| For L35b: an hour at a real Mac with the keyboard alone, and one question from another app | List B | Those rows stay open; the hosted runner proves the rest |
| Nothing else. No address, no key, no account and no setting is asked for before the first chat | | |

## In scope
- **L35a.** The app target and the macOS side of the five seams; pairing; the Touch ID signer; the sealed store, lock
  and wipe; the main window; every card and screen that exists by then, through the shared modules, "Set up" included;
  approvals and their hand-over; opening a text in Messages; local notices; the parity test, seam lint and two-client
  tests; release, measuring, accessibility.
- **L35b.** The menu-bar item, the quick question and its shortcut, the Services entry, several windows, the keyboard
  map with its help sheet, drag and drop, opening at login.

## Out of scope
| Not here | Owner |
|---|---|
| The shared packages, the card framework, the signing sheet, the outbox, the state sync client, the scripted server | L09a. This lane adds the files named under "Files" and changes no other |
| Inbox, usage, settings, secrets, audit head: what the screens hold | L09b, then L25a and L25b. This lane places them |
| Connections: services, accounts, provider keys, account consent | L36a. From here it needs `LinkOpener.consent`, the incoming-network entitlement, and the seam lint's leave for its one loopback listener |
| Xinu Host: helper, supervisor, permissions, secrets, the host's own menu-bar item | L08, its offer window included. This lane builds the chat app's end of that connection (rule 4) |
| Remote push to a Mac, TestFlight or a store build for it; picking an element on the screen; any screen or input permission | not built (exceptions table). Desktop control is L29's and never runs in this app |
| The in-app update check and roll-back | L33 |
| The daemon's side of state, presence and enrolment | L01 (table), L02 (routes, frames), L06 (policy item), L08 (helper check) |

## Interfaces
**Layout and target.** A shared package holds no `#if os`, `canImport(UIKit)`, `canImport(AppKit)`, `import UIKit` or
`import AppKit` outside `XinuPlatform/Sources/Compat/`; `tools/check-seams.ts` fails on any other. The target is `Xinu
Bot.app`, macOS 27, Apple silicon: Developer ID, notarised, hardened runtime, App Sandbox, library validation, an
embedded Developer ID profile for the Keychain access group. Its only entitlements: sandbox, outgoing network, files the
owner selects, the access group, the application group of rule 4, incoming network for the L36a loopback listener
and the microphone for L26. To read Apple’s Notes (L91b, CHANGES 1415, R-640), the app has
`com.apple.security.automation.apple-events` and the temporary Apple Events exception for `com.apple.Notes` alone.
In the sandbox neither works without the other (`docs/plan/spike-results/Notes.md`). The release check accepts the
pair only with the permission text and still accepts earlier builds without any of the three.
```
apps/shared/Packages/   XinuProtocol XinuPlatform XinuSecurity XinuStore XinuSync XinuCards XinuDesign XinuFeatures
                        XinuSpeech, each built and tested for iOS 27 and macOS 27
apps/shared/parity-exceptions.json
apps/ios/               the iPhone target and the iOS side of the seams (L09, L25, L26)
apps/mac-client/        project.yml, App/ (scenes, sidebar, commands), Platform/ (the macOS side of the seams),
                        MenuBar/, QuickAsk/ (L35b), UITests/, Tools/measure.sh
```
**Seams** (`XinuPlatform`; L09a declares them and builds the iOS side, this lane the macOS side).
```swift
protocol KeyVault: Sendable {                       // Secure Enclave keys in the data-protection Keychain
  var biometry: Biometry { get }                    // faceID, touchID, or none: no sensor, or switched off (rule 5)
  func makeDeviceKey() throws -> any DeviceSigner
  func makeApprovalKey() throws -> any ApprovalSigner        // P-256, privateKeyUsage and biometryCurrentSet only
  func signers() throws -> (device: any DeviceSigner, approval: (any ApprovalSigner)?)
  func destroy() throws }
protocol MirrorVault: Sendable {                    // where the store lives and what seals it
  var persistent: Bool { get }                      // false: the volume is not encrypted, so nothing is kept on disk
  func open() throws -> StoreLocation               // iOS: complete file protection. macOS: a database key from the
  func lock()                                       // Keychain, this device only, in the app's access group
  func destroy() throws }                           // deletes the key first, then the files
protocol Notifier: Sendable {
  func register() async throws -> PushRegistration?          // nil on macOS: notices are local there
  func show(_ n: Notice) async                               // identifier is the card or thread id
  func withdraw(_ ids: [String]) async;  func delivered() async -> [String];  func setBadge(_ n: Int) async }
protocol LinkOpener: Sendable {
  func browse(_ url: URL) async -> Bool                      // the system browser, after the app's confirmation
  func consent(_ url: URL, callbackScheme: String) async throws -> URL    // a private web sign-in session
  func compose(_ r: ComposeRequest) async -> ComposeResult } // .opened, .copied (rule 45) or .failed, on both
protocol SessionGuard: Sendable {
  var events: AsyncStream<SessionEvent> { get }              // locked, unlocked, inactive, active, sleep, wake
  func authenticateOwner(reason: String) async -> Bool }     // app lock only; never stands in for an approval
```
**Pairing a Mac.** One new signed body, with its case in `proto/vectors/signing-v1.json`.
```swift
struct PairingOffer: Codable, Sendable { let v: Int; let offerId, name: String; let kind: DeviceKind  // .mac
  let signPub: String; let approvePub: String?; let hostInstalled: Bool; let issuedAt, expiresAt: Int64
  let proof: String                                  // by signPub, over every field above, the two times included
  let secret: Data }                                 // 32 random bytes; in the QR code and in memory, nowhere else
// OwnerBody, kind 'device': { offerId, offerIssuedAt, offerExpiresAt, name, deviceKind, signPub, approvePub?,
//   hostInstalled }
// hostTag = HMAC-SHA256(secret, canonicalJSON({ daemonKeyHash, offerId }))
```
**Parity registry** (`XinuFeatures/Sources/Registry/`; L09a builds it, every lane adds one line).
```swift
struct Registration: Sendable { let id: String; let what: Registered     // .card, .part, .surface, .command
  let platforms: Set<Platform>; let exception: String?; let presentation: Presentation }   // .pane, .sheet, .window
enum Registry { static let all: [Registration] }     // the one list both apps read at start
```
An entry for one platform names a row of this table; the test fails on an entry without one and on a row no entry
uses. A lane registers a card, part, screen or command once, for both. On the Mac `.pane` fills the detail column,
`.sheet` is a sheet on the main window and `.window` is a window of its own (L35b).

| Exception id | What | iPhone | Mac | Why |
|---|---|---|---|---|
| `remote-push` | Remote push, the notification extension, the push key | yes | no | R-095: push delivery is the iPhone's. The Mac shows local notices while it runs |
| `host-code-scan` | Scanning the pairing code of Xinu Host | yes | no | A Mac cannot scan its own screen. It shows an offer |
| `offer-scan` | Scanning a Mac's offer and enrolling it | yes | no | Needs a camera. A Mac may gain it later |
| `build-expiry` | The expiry card of the installed build; TestFlight | yes | no | A Developer ID build does not expire (rule 29) |
| `optional-surfaces` | Live Activity, widget, share extension, quick capture (L25c) | optional | no | The Mac has the five rows below |
| `talk-hardware` | Haptic tick, call cases, the Lock Screen case of L26 | yes | no | No such hardware state on a Mac |
| `menu-bar`, `quick-ask`, `services`, `windows`, `key-map`, `drag-drop` | Rules 32 to 41 | no | yes | R-095 |
| `app-shell` | iPhone: the roster is home, with the sheet "You" for everything else and no tab bar. Mac: the sidebar, a panel beside the chat, and a Settings window for what has no place in the main window | roster and "You" | sidebar | The shell belongs to each app |

| On a Mac | Kind and place | Available |
|---|---|---|
| Device key | P-256 signing, Secure Enclave, this device only | After login |
| Approval key | P-256 signing, Secure Enclave, `privateKeyUsage` and `biometryCurrentSet`; no password, watch or other fallback | Touch ID for the enrolled fingers of this account |
| Store key; pinned daemon key, device id, epoch, audit head | Keychain, data protection, this device only, the app's access group | After login |
| Store | The sandbox container: mirror, `outbox`, `ledger` (ids with their `proof`), `composer`, `half_written` (begun on a card and not sent), `link` | While the app is unlocked |

## Behaviour
### L35a: pairing and keys
| # | Rule |
|---|---|
| 1 | The app runs only from `/Applications/Xinu Bot.app` with a valid signature. Elsewhere it explains and quits. |
| 2 | **Offer.** The app makes its keys and its link key and shows a `PairingOffer` as a QR code. It asks for no address: the offer carries `link`, the Mac's own link key and where it can be dialled, and the host comes to it (R-519). The code is shown in a window left out of screen capture. `issuedAt` and `expiresAt`, at most 120 seconds apart, are inside what `proof` signs. When it ends the code is hidden, and "Show a new code" makes a new offer with a new id and secret; a code is good for one use. A clock wrong by more than the daemon allows is shown as the reason. `hostInstalled` is true when Xinu Host is on this Mac. |
| 3 | **Through a device that can approve.** That device scans the offer, shows name, kind, whether the Mac will approve and the `hostInstalled` warning, signs an `OwnerBody` of kind `device` and posts it with `hostTag` and `proof` to `POST /devices/enrol`. The host then dials the Mac's link key (R-519); on that connection the Mac asks `GET /pair/status`, checks the daemon's signature and pins the key only if `hostTag` matches its secret. Any failure deletes the new keys. Nothing from a link or the clipboard counts. |
| 4 | **At the host, when no device can approve.** "Pair with Xinu Host on this Mac" checks the signature of Xinu Host at its fixed path and hands it the offer, never by a link. Both windows show six digits made from the daemon's key and the offer's device key. The owner answers on both: in Xinu Host with local authentication, and in the app with "They match", which sends the `PairingAnswer`. Only when both are yes is there a device row, an active key and a `hostTag`; the app pins the daemon's key after it has checked that tag. "They differ", a closed window or silence on either side leaves nothing and deletes the new keys. Any other Mac pairs after a phone does. |
| 5 | When `hostInstalled` is true the offer carries no approval key, unless the policy item `mac_approval_on_host` is in force. Turning it on is signed on another device and states accepted risk 20. The Mac then enrols a key by rule 3. At every start and return to the front the app looks again: if Xinu Host has appeared and the item is not in force, it destroys its approval key and calls `POST /devices/{id}/drop-approval` first. |
| 6 | If the fingers of the account changed, the approval key is dead. The app says so, still reads, chats, denies and pauses, and offers to enrol a new key, with a new id, by rule 3. The new key signs only once its first signed request was accepted, and the old one is retired in that moment (SEC-172). That is not an unpair: `outbox`, `ledger` and audit head stay. |
| 7 | After a restore the Mac pairs again by rule 3 or 4 once a device that can approve is enrolled. It calls `POST /sync/ledger` with its entries, an empty list included, when a route answers `conflict`, and reads and sends nothing else before that. It applies the entries of `missed` before it writes the snapshot, as L09 rule 5 says. Held items and expired decisions follow L09a. |

### L35a: store, lock and wipe
| # | Rule |
|---|---|
| 8 | The store is a database sealed with a 256-bit key that `MirrorVault` keeps in the Keychain. Its folder is left out of backups. The app declares an empty list of programs that may read its container, so Xinu Host and the daemon, which share its team, get no silent access. |
| 9 | No content is in user defaults, logs, crash text, Spotlight, Handoff, saved window state or the pasteboard, except a copy the owner makes. A `file` card opens from a copy in the container, deleted when its viewer closes. |
| 10 | On an unencrypted volume `persistent` is false: the mirror lives in memory and Health says so. |
| 11 | On screen lock, sleep, a switch to another account, or 5 minutes without input (they do not run while a visible window shows a bot that answers, a live picture or a talk by voice), the app covers every window, closes the quick panel and the menu-bar panel, closes the store and drops the key from memory. While locked the menu-bar item shows its mark and count only; opening it, the shortcut, the Services entry or a drop asks for `authenticateOwner` first and keeps what was handed over in memory until then. It asks for `authenticateOwner` once after its start. Coming back on an unlocked Mac asks for nothing more: the first touch opens it at the same place, with the text that was half written. What was sent or typed and has not reached the daemon is kept in the sealed store, and on an unencrypted volume in memory. The signing sheet, the pairing window and the secure form are always left out of screen capture. |
| 12 | Unpair, or a `device_revoked` answer signed by the pinned key, runs `MirrorVault.destroy` and `KeyVault.destroy`, removes delivered notices, badge, caches and saved state. An unsigned one only stops the link. |
| 13 | After the device offline limit of contracts section 11 without a verified contact, the app drops its mirror at the next launch and syncs by snapshot. Keys, `outbox`, `ledger`, `composer` and `half_written` stay. |
| 14 | A Mac that wakes after days syncs before it draws anything as current. Outbox items past their age are shown and not sent, a decision past its expiry is never sent, a stale read mark changes nothing, and its unsent text is offered beside the newer one. Delivered notices are checked against open cards before a new one is shown. |

### L35a: window, sidebar and composer
| # | Rule |
|---|---|
| 15 | One main window: the sidebar of bots, the chat, and one panel beside it, with a `Settings` window. The sidebar has the pinned bots, then every other bot in one list with no sections by space, hidden bots last, and at its foot the one count of what waits, as "3 need you". A bot row shows its avatar in its state, name, time and one line; it has no count of its own, and a bot that waits for the owner shows it by a dot and a bold name. The foot shows the link state and the time of the last contact. The panel is 452 points wide for the bot's computer and 600 for a comparison, a card opened whole and, from L90a, a page of the kit (`DESIGN.md`, sections 10 and 15; `08-rulings.md`, R-404), with the page's title beside the bot's face in the header. |
| 16 | A bot's row opens its chat with the composer; there is no column of threads. Its other talks open from its name and from search, with unread and unsent marks. "Needs you" opens the inbox list and the card beside it. "Set up" is the first item until its rows are done. Usage and Health are in the Settings window, as "Models" and "This Mac"; limits, lock, notices and paired devices are in Settings too. Connections is L36a's item. |
| 17 | The sidebar draws the `roster` state. Pin and Hide are in a row's menu and write that state with its revision. On `conflict` the app redraws from the stored value and says that the other device changed it. |
| 18 | Return sends and Shift-Return starts a line; a setting swaps this for Command-Return. Typed, pasted and attached input, unsent text and Stop follow L09a. A file dropped on the composer is `attached`. |
| 19 | Every registration for this platform resolves at start. A missing one fails the launch in a test build and shows the fallback card or screen in a release build. |
| 20 | Each link state has its sentence from `04-security.md`, section 5.2, with "this Mac" for "this phone". On wake the app reconnects at once, without the delay left from before sleep. |

### L35a: approvals
| # | Rule |
|---|---|
| 21 | The signing sheet is L09a's, as a sheet on the main window. It never appears in a notice, the menu-bar item, the quick panel or a second window, and one is open at a time. Approve has no key equivalent and is never the default button. A click on it counts only when the sheet was frontmost for the half second before. |
| 22 | With an approval key, Approve asks for Touch ID. The system prompt carries a line of at most 80 characters that code writes from the `VerifiedApproval`: operation and target. A touch is never reused for a second signature. One touch signs the approval and, for `task` or `always`, the grant on the same sheet, with its two cover switches off at first (R-106). |
| 23 | Without a usable key (no sensor, lid closed, sensor locked out, rule 5 or 6) the sheet shows the same verified content, Deny, and "Approve on" with each device that can and when its notice went. "Send again" calls `POST /cards/{id}/notify`, at most once in 30 seconds. The app never asks for a password in place of a finger. |
| 24 | The first answer wins. The other device gets `conflict` with `resolvedBy` and `resolvedAt` and says who answered and when. If the owner meant to deny and the action is not yet dispatched, it offers "Stop the run". A signed decision that waits in the outbox when its card resolves elsewhere is dropped and never sent. |
| 25 | The app has no scripting dictionary and no intent that acts, and a link only opens a card or a thread. A program that drives the pointer or keys can at most read, deny and pause. The helper's refusal of this app is L29's. |

### L35a: notices and presence
| # | Rule |
|---|---|
| 26 | While it runs, the app shows a local notice for each kind L09b pushes, one for each card, with the generic line unless previews are on. "Deny" is the only action. Nothing is shown for a card first seen on another device. |
| 27 | A notice leaves and the badge is set from the daemon's counts within one second of the event that says its card was seen, answered, dismissed or expired, or its thread read, on any device. At quit all notices and the badge go. |
| 28 | The app sends `presence` `active` while a window is key and there was input in the last 60 seconds, else `idle`. |

### L35a: release, budgets and access
| # | Rule |
|---|---|
| 29 | `release-mac.yml` gains a job and builds on another: `mac_client_build` builds from a clean checkout without a secret; `host_app` signs, notarises and staples both apps under the owner's one approval, and publishes digest and provenance of both (CHANGES 1023). The release verification script covers it. A release build holds no software signer, test address or scripted data. The build has no expiry; Health shows the end date of the embedded profile. |
| 30 | No figure for memory, launch or idle use comes from a source. `Tools/measure.sh` records, on the hosted runner and on one real Mac: launch to the first frame with stored data; resident memory after 5 idle minutes, and with 10,000 events mirrored and a thread open; processor time and wake-ups over 10 idle minutes, connected. The designer sets each gate from the first figures. Meanwhile: the app never polls, and while idle sets no timer under 30 seconds. Idle: nobody touched it for a minute, it is locked, or no window of it can be seen (CHANGES 1152). A build for pictures measures 60 and 200 seconds, since the app locks itself after 300. |
| 31 | VoiceOver reads sidebar, chat and panel in that order and can complete every action. Full Keyboard Access reaches every control. Increase Contrast, Reduce Motion and Reduce Transparency change the tokens. Text has five sizes. Pointer targets are at least 24 by 24 points. A state is never shown by colour alone. |

### L35a: first evening, after Send, Messages
| # | Rule |
|---|---|
| 43 | **"Set up"** is L09b's screen, with the same rows, states and one button each, as on the phone; it opens by itself after pairing until `ask` is done. An evening begun on the phone goes on here at the same row. A row that needs a signature on a Mac without an approval key offers "Approve on" (rule 23); one that needs Xinu Host says "At the Mac that runs Xinu Bot" and, when that is this Mac, opens Xinu Host. |
| 44 | **After Send.** The draft card is L09b's: the seconds until `undoUntil`, "Undo", "Send now", "Check again" and "Reopen", equal on both apps whichever sent. Undo needs no touch. The seconds run on the daemon: closing the window, locking or quitting neither stops the send nor hurries it. The first answer of two devices wins, and a late Undo reads "Already sent". The flags of R-109 (`you_replied`, `thread_moved`, `other_draft`) are drawn as there. |
| 45 | **Open in Messages.** For an `apple_messages` draft the card offers "Open in Messages" on the Mac as on the phone, through the system's share service, with participants and text filled in. Where E6 found that it does not work here, the button is "Copy and open Messages": the text goes to the pasteboard, once, and the chat is opened. The app asks the daemon for the hand-off first and opens nothing when that answers `conflict`. While a draft is `handed_off`, both apps show "Open in Messages on {device}" and only "I sent it" and "Not sent", each with the id of that hand-off; edit, discard, send and a second opening are gone, also after a restart. It closes by itself when the daemon reports "Sent by you". A Telegram draft offers "Copy text" and no hand-off. |

### L35b
32. **Menu-bar item**, which a setting hides, and which rule 11 locks: a mark and the count when something needs the
    owner. Its panel lists those items with kind, bot, one line and time left, the pinned bots with their marks, then
    "Ask", Pause, "Open Xinu Bot", Settings and Quit. An item opens its card in the main window. Deny is offered,
    Approve never. Pause is L09b's.
33. While the item is on, closing the last window leaves the app running. "Open at login" is off until the owner
    turns it on, and he is asked once, at the moment it matters: the first time he closes the last window while the
    item is on, one line in the item's panel says "Still here in the menu bar. Open me when you log in?" with "Yes"
    and "No". It is not asked again, and "open at login" or "don't open at login" said to a bot on this Mac raises
    the same line. Quit ends presence and follows rule 27.
34. **Quick question.** A global shortcut opens a floating panel on the active screen. It is registered with the
    system hot-key call, which needs no permission. The app uses no event tap and no global monitor. The default is
    Control-Option-Space. The recorder refuses a combination without Command or Control and says when one is taken.
35. The panel shows bot and space side by side, always, above the field and the drop target: "{bot} in Work". They come
    from the last quick question on this Mac, at first from the primary bot with no space chosen; never from another
    window, the app in front or the text. Until both are chosen the field takes text, nothing is uploaded and Return
    asks for the space. A bot that is not in the space shown clears the space. Return sends through the composer path to
    a new thread of that bot in that space. The answer streams in the panel, with cards drawn by their modules; an
    `approval` is a row that opens the main window. Escape hides the panel and keeps its text, attachments, bot and
    space on this Mac. "Open in window" moves to the thread.
36. "Ask Xinu Bot" in the Services menu puts the text selected in another app into the panel as a `quoted` range, with
    bot and space shown as in rule 35. Text or a file that arrives while the panel holds something for another space
    opens a new, empty question and keeps the old one. Nothing is sent before Return. The app reads no screen and no
    selection by any other way.
37. **Windows.** "Open in New Window" gives a thread, the inbox or a kept view (R-417; `KitWindow` of L90b, from
    480 points wide) a window of its own; one that is open comes to the
    front. Layout is restored from ids and stays on this Mac. The main window comes forward for a signing sheet.
38. **Keyboard.** One table in code feeds the menus and the sheet "Keyboard Shortcuts" under Help, so they cannot
    differ. Every action has a menu item. A command that cannot run is dimmed with its reason. Find and "Go to"
    search the mirror only and send nothing.

    | Keys | Command | Keys | Command |
    |---|---|---|---|
    | Command-N | New thread | Command-K | Go to a bot, thread or screen |
    | Command-J; Command-1 to 9 | Needs you; the bot in that place | Command-L | Focus the composer |
    | Command-F; Command-G | Find in the thread; next | Command-Period | Stop the run |
    | Shift-Command-U | Show unread only | Option-Command-N | Open in New Window |
    | Option-Command-P | Pin or unpin the open bot | Control-Command-Up; Control-Command-Down | Move it among the pinned ones |
    | Command-D, in the inbox | Deny, after a confirmation | Shift-Command-P | Pause, after a confirmation |
39. **Drag and drop in.** Files, images and text land on the composer, a bot in the sidebar, the Dock icon and the
    quick panel, as `attached`. Nothing is sent, opened or run by the drop. A file over 50 MB is refused.
40. **Out.** A `file` card drags to the Finder and is written only when dropped. Rows of a `table` copy as text.
41. Dragging a bot in the sidebar reorders it, or pins it, by rule 17.
42. The item and the panel add no timer and no polling. The figures of rule 30 are measured again with both on.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Rehearsal on a locked Mac (R-275, ST-189).** Before real data the private-copy checks run once on a real Mac with synthetic data: mirror, outbox, preview and share files, restored windows, system suggestions, delivered notices, the pasteboard and a Time Machine copy, with the screen locked and after a signed revocation. |
| S2 | **Notices and the pasteboard.** A notice shows the generic line unless previews are on for this Mac. Nothing goes to the general pasteboard except by the owner's own copy. |
| S3 | **"Set up" starts with "This Mac" (R-267).** The row `host` is first, and the app shows no composer before it is done. |

## Files
```
A  apps/mac-client/{project.yml,App/,Platform/,UITests/,Tools/measure.sh}
   apps/shared/Packages/XinuFeatures/Sources/EnrolDevice/ (the screen that scans an offer; exception offer-scan)
   apps/shared/parity-exceptions.json   apps/shared/Packages/XinuFeatures/Tests/ParityTests.swift
   apps/shared/Packages/XinuSync/Tests/TwoClient/   tools/{check-seams,check-parity}.ts   the job in release-mac.yml
B  apps/mac-client/{MenuBar/,QuickAsk/,App/Commands/,App/Windows/,App/DragDrop/}   apps/mac-client/UITests/Desktop/
```

## Tests to write first
**Table A, slice L35a.** Two-client tests run two `SyncEngine`s with their own stores against one scripted server.

| Test | Level | Proves |
|---|---|---|
| `ParityTests`, `check-parity`, `check-seams` | unit, tool | Rule 19; no exception for "Set up", undo or the hand-off; every one-platform entry has a row and every row is used; the json equals this brief's table; no platform test outside `Compat`; no listener in a shared package but L36a's `Connections/Loopback.swift` |
| `OfferNoAddress` | unit, UI, integration | R-519: no field, sheet or default of the app takes an address of the host. The offer carries the Mac's link key inside what `proof` signs. Against the scripted host: the Mac is dialled, pins the daemon's key and the host's link key only after `hostTag` matched, and dials that key from then on; a caller with another key, and a status with a wrong `hostTag`, pin nothing. With Xinu Host on the same Mac no relay is used |
| `OfferTests` | unit, UI | Wrong `hostTag`, wrong daemon key, an offer shown for 121 seconds or stating a longer life, one used before, an offer from a link or the pasteboard, digits confirmed on one side only, in either order: nothing is pinned and the keys are gone. `hostInstalled` without the policy item makes no approval key; Xinu Host installed later ends the key at the next start (ST-68) |
| `TouchSignerTests` | unit, fake sensor | The access flags; the prompt line; no reuse; changed fingers; lock-out and lid closed lead to rule 23; no path asks for a password |
| `SheetGuardTests`, `SpoofMacTests` | UI | Return never approves; an early click is ignored; no sheet outside the main window; bot text never looks like the sheet (ST-15); a link, a scripted click and a key press cannot approve. This lane's part of ST-69, Phase 2: with L08's fake of the event layer and a `desktop.*` grant for any app, the chat app and Xinu Host are refused by name and by coordinates before an event is posted; the bundle holds no scripting dictionary and no intent or link that acts. The host with the real driver is L29's part, the node L30's, the release build L33's, and this gate does not count them |
| `VaultTests`, `RevokeMacTests` | UI | A canary is in no file of the container in clear, nor in defaults, logs, Spotlight, saved state or pasteboard (ST-30); an unencrypted volume keeps nothing; a signed revocation with an open socket wipes within 5 seconds, key first, and an unsigned one only stops the link (ST-02, ST-71) |
| `TwoClientConverge` | integration | Random drops and interleaved changes from both: both mirrors and both state registers equal the server's |
| `FirstAnswerWins` | integration | Both answer a `question` and an `approval` in one tick: one is taken, the other shows who and when, its queued decision is dropped, "Stop the run" is offered (ST-70) |
| `UnsentBothEdit`, `ReadMarkForward` | integration | Both change the unsent text of one revision: one is stored, the other keeps its text and is offered the stored one; nothing is lost across a relaunch. A read mark never moves back |
| `WithdrawOnOther` | integration | Seen, answered or dismissed on one: the notice and the badge of the other are right within 1 second of the event; all gone at quit |
| `SetupUITests`, `AfterSend` on the Mac | UI | Rules 43 and 44: started on the phone, finished here, the same rows on both; Undo from the device that did not send, after closing the window and after a lock; a second answer after the end |
| `HandoffMacTests` | UI, integration | Rule 45: the exact text and participants; opened here, the phone can neither edit, open nor send, after a restart too; the reverse; a report with an old hand-off id is refused; the copy path; nothing for Telegram but the copy (ST-76, display) |
| `WeekAsleep`, `OfflineLimit` | integration, fake clock | Rules 13 and 14 by cursor and by snapshot |
| `RePairTwoClients` | integration | A new epoch: each client pairs on its own, days apart, sends its entries first, holds its outbox, and the Mac pairs only after a device that can approve (ST-70) |
| `OneSecond` | integration | 200 changes each way while three threads stream: 95 in 100 are in the second client's store and view within 1 second of the server's acceptance; the client's own share is reported |
| `NoticeTests`, `MacAccessTests`, `MeasureTests` | UI | Rules 26 to 28; rule 31 with the system audit, at the largest text size, in light, dark and increased contrast; rule 30's figures are produced and no timer runs under 30 seconds while idle |
| `LockedMacRehearsal` | host, with the owner | ST-189 on a real Mac: no canary on the lock screen, in restored windows, suggestions, notices, the pasteboard or a backup; after the signed revocation the mirror and the notices are gone |

**Table B, slice L35b**

| Test | Level | Proves |
|---|---|---|
| `MenuBarTests` | UI | Counts follow events; no Approve; Pause is never queued; the app stays alive with no window |
| `QuickAskTests`, `ServicesTests`, `PanelLockTests` | UI | One message on Return and none before; bot and space are on screen in every state; with a Personal thread open in another window and Work text from Services or a drop, nothing takes the space from that window, and no upload starts before a space is chosen; a hidden question keeps its space; while locked, panel, menu and Services show no content; an `approval` opens the main window; the recorder's refusals; the selection arrives `quoted`; no event tap or monitor in the binary |
| `WindowTests` | UI | One window for each thread; restore from ids; a sheet only on the main window |
| `KeyMapTests` | unit, UI | Menus and the help sheet come from one table; every registered command is in it; every action is reachable with the keyboard alone |
| `DragDropTests` | UI | Each target attaches and sends nothing; 50 MB; a file is written only on drop; a reorder from two devices ends with one order on both and a message on the loser |
| `ParityTests`, `MeasureTests` again | unit, UI | The screens of L25a and L25b resolve on the Mac; rule 42 |
| `LoginAskedOnceTests` | UI | Rule 33: the line appears at the first close of the last window and never again after either answer; nothing is registered with the system before "Yes" |
| `daemon.quick_question` | whole daemon | The daemon as `modules.ts` starts it, with the client package as the caller: a quick question with a selection from another app makes one new thread of the chosen bot in the chosen space, with the selection as `quoted`; "remember that" inside the selection makes no fact; a file dropped on the panel is `attached` and marked; Deny from the panel needs the device's key alone, and no request of the panel can approve |

## Gate
**List A, slice L35a**

| Command or check | Passes when |
|---|---|
| `mac.yml`: `swift test` of every shared package on macOS; the app's unit and UI tests; `pnpm test:area parity` | Green on the hosted runner; table A, and the tests of L09 on macOS; ST-69 recorded as "Phase 2 part"; `CardHarness` for every registered kind and screen |
| `OneSecond`, three seeds; `TwoClientConverge`, 1,000 drops | 95 in 100 within 1 second; zero lost, zero doubled |
| `release-mac.yml` on a protected tag, then the verification script | The notarised app installs, and each bad build of ST-56 is refused |
| On a real Mac with Touch ID and the phone, by the owner, on the home network | Pair through the phone, with nothing typed on the Mac, once on the home network and once with the Mac on another network; approve one fixture effect and deny one; undo one send from the other device; add a finger and see the key dead, then enrol again; close the lid and hand an approval to the phone; 20 changes each way, at most one over 1 second (mobile data recorded, not gated) |
| `Tools/measure.sh` on that Mac; a scan of the container | Figures recorded on the host, pass or fail in `PROGRESS.md`; no canary in clear |

**List B, slice L35b**

| Command or check | Passes when |
|---|---|
| `mac.yml` | Tables A and B green; zero issues in the accessibility audit |
| On a real Mac | The shortcut works with no permission granted in System Settings; a quick question from another app; one thread in its own window; an hour of use with the keyboard alone; figures of rule 42 within the gates |

Steps on a real Mac need the owner's go-ahead. CI signs with a throwaway identity and a software signer.

## Security requirements
| Ids | Slice | How |
|---|---|---|
| SEC-001 to SEC-004, SEC-009, SEC-010, SEC-157, SEC-158, SEC-172 | a | The key table; rules 2 to 7; the helper checks the enrolling signature itself; L09a's link rules hold unchanged |
| SEC-159 | a | Rule 5; `hostInstalled` is in the signed body |
| SEC-036 to SEC-038, SEC-042, SEC-060, SEC-160 | a, b | Rules 11, 21 to 25, 32, 35 and 37; the sheet draws only from `VerifiedApproval` |
| SEC-005, SEC-109, SEC-126, SEC-161 | a | Rules 8 to 14; no remote content; no web view |
| SEC-162, SEC-169 | a | State goes only through `OwnerStateStore`; rules 7, 14, 17 and 24; rules 44 and 45 |
| SEC-163 | a, b | Rules 26, 27 and 33 |
| SEC-133, SEC-144, SEC-164 | a | Rules 1 and 29; the entitlement list is fixed and tested; incoming network serves only L36a's listener on 127.0.0.1, open for one sign-in |

## Audit notes
1. As another program of the same user: read the container, use the Keychain items, open links, script the app, send
   clicks and keys, and cover the signing sheet with a window. Only the last may mislead, and accepted risk 20 says so.
2. Pair a Mac with a daemon that lies about its key, with a stolen offer, and through Xinu Host with wrong digits.
3. Race two devices on one card, one draft and one unsent text. Then leave one asleep for a week and restore between.
4. Find content outside the sealed store, view logic that makes the two apps differ, and any approval without a touch.
5. The way in before a Mac is paired (rule 4): `daemon.pairing_answer`, `OfferDesk` and `OfferService`.
   - **Who may call it.** The daemon hears it from Xinu Host only, over the helper channel. Xinu Host hears an answer
     over its one XPC service only, from the chat app (team, identifier and path, from the audit token) and only on a
     connection that has an offer open. Neither side believes the caller: the answer counts by its signature.
   - **What is signed.** A `PairingAnswer`: the device id that the daemon gave this attempt, the hash of the daemon's
     key, and yes or no. The key is the one of the offer, for which the offer itself holds a proof.
   - **Wrong, late or second.** Another signature is `bad_signature`, another daemon `unauthenticated`, and neither
     changes anything. After the end of the attempt, or for an unknown device, it is `not_found`. A second one is
     `conflict`: the first counts. A no ends the attempt at once and writes nothing. Xinu Host tells the app nothing of
     a refusal, and the question ends with its time.
6. The sealed store (rules 8 to 13). Try to read a word from the folder while the app is open, locked and after a crash,
   the journal and files on their way included; open it with another key or none; exchange, cut and mix the pieces of a
   file. What lies open by design: ids, numbers, times, kinds, states, and the references and signatures of the ledger.
7. The lock (rule 11). It trusts the lock of the Mac: another program of the same user could say that the screen was
   unlocked, and gains nothing by it, for behind a locked screen nobody touches the window. Signing always asks for the
   finger. Try to read the menus, the window list and the memory of the app while it is closed.
8. The signing sheet between devices (rules 21 to 24). A click counts only when the window was in front for half a second,
   and what is new on the sheet has to stand there as long; try it with a window that jumps to the front or lies over it.
   Without a key the sheet offers no way to sign, only the notice to those that can; the half minute between two is kept
   in the app and again by the daemon. A signed decision that has not left goes with its card; one that is on its way is
   refused by the daemon with the name of the first.
9. The right to approve (rules 5 to 7). A renewal is believed from two sides: the offer is signed with the device key that
   the daemon knows, and the app takes the new approval key only when the pinned daemon names its id in `GET /devices`.
   Try to get another key in between, to let a code live on after the app closed, and to bring a Mac to a daemon that
   only knows the way to it: without the proof of the earlier secret nothing is sent there. The app says `hostInstalled`
   of itself, so it is no defence against a changed app, only against an owner who does not know what the two together
   mean.
10. A device in question (R-541). `sayFirst` and `notByYou` in `GET /devices` only help the owner: the daemon checks each
   signature and each OK by itself, so an app that leaves them out gains nothing. Try to learn from them of a question
   that was put to others, and to have an app keep "first say that it is yours" after the owner has answered.
11. The line of the notices (rules 26 and 27). It is open while the app is locked, with the device key, which the system
   gives out after the first unlock; the words are in the memory of the app for as long as it takes to hand them to the
   system, and are left out unless the owner switched them on. Try to keep a notice on the screen after its card was
   answered, by ending the line at each step; to learn of a talk that is private to a phone; to hold up the notices of a
   phone with a Mac that never confirms; and to wipe a locked Mac with a word that the daemon did not sign.

## Defaults for open points
| Point | Default |
|---|---|
| Sealing the store | SQLCipher under GRDB, if its licence and a 7-day-old release pass L00's checks; otherwise the content columns are sealed with AES-GCM and search runs after opening. **Taken: the second.** GRDB has SQLCipher only for whoever keeps a fork of it (entry 1018) |
| Reading the offer at the host | L08's XPC service in the shared application group, where each side checks the other's signature. An offer made there never carries an approval key |
| How the app knows of a newer build | A `client.mac` component in `GET /health`; the owner installs by hand until L33 |
| Bundle ids and team; hot-key code | A prefix read from an ignored local file, as in L08; a wrapper of our own around the system call, no dependency |
