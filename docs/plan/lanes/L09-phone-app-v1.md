# L09. Phone app, first version

| | |
|---|---|
| Phase | 1 |
| Size | L09a: L. L09b: M |
| Needs | L09a: E7, L02. L09b: E7, L03, L06, L08, L09a, L88a |
| Unblocks | L09a: L88a, L09b, L10, L13b, L17. L09b: L10, L19a, L25a, L35a, L36a, L89a |
| Branch | `lane/L09a-phone-chat-and-approvals`; `lane/L09b-phone-inbox-and-push` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by the vault (CHANGES 176)

Rule 35 stands for the named secrets of providers and connectors. A site's login and everything of the vault never
go to `POST /secrets/{name}`: they go to `POST /secrets/stage/{stageId}/{field}` (L18) or `POST /secrets/vault`
(L81), and the helper refuses `secret_put` for a name that begins with `site.` or `vault.`.

**L09b, from the vault's core (L80a, CHANGES 356 to 359).** The first two keep the owner's words from being lost:

1. **`localOnly` in the answer of `PUT /state/{key}`.** The daemon did not store the text, as a value stands in it. The phone
   takes only the `rev` of that answer. The text stays marked as not synced and is never replaced by what another device
   sends; that is offered beside it. As built in L09a, `OwnerState.putOnce` marks the text as synced, and the next text
   from the Mac replaces it without a word. A test types a value, answers `localOnly`, sends another device's text, and
   finds the owner's words still there.
2. **A file in a text that was not sent.** The daemon keeps an uploaded file that no message names for 24 hours. The phone
   keeps its own copy with a text that stays on the device, and uploads it again after that time, before it sends.
3. **The chip in the message.** `message.chips` and the ranges of kind `vault` say where one stands; it shows icon, title and
   hint, and its taps are "Undo save", "Don't keep that" and, on a message without one, "Save this" (R-311). The item's own
   page is L81a's.
4. **Lines about files.** `vault_moved` has `chips`, each with Undo; `vault_waits` and `vault_in_git` are plain lines. After ten
   minutes Undo answers `needs_device` with a sentence that is shown as it is.

## Added by section 28 (CHANGES 318)

**L09a,** in the shared packages, so that later lanes add to them without a change of the framework:

1. The seam for notices can schedule a notice of the device's own by a stable id, at a time or for a region, with
   a category and a level; replace it; withdraw it; and list what is pending. A pushed notice and a local one with
   the same id are one notice: the later replaces the earlier.
2. Notification categories come from a table that a module adds a row to: the actions, which of them need the
   device unlocked, and whether one takes typed text. An action taken with no network goes to the outbox like
   `deny`.
3. A module may register work for a background wake (a background push or the system's refresh); the app runs each
   for at most 5 seconds and logs no content.

No module uses any of the three in this slice beyond what it does without them.

**L09b:**

1. `PushOptions.urgent` becomes `level: 'passive' | 'active' | 'time_sensitive'`, mapped to the system's
   interruption levels; what needs the owner stays `time_sensitive`, as rule 38 has it.
2. `PushGate` returns a decision: `{ as: 'send', level } | { as: 'hold', until? } | { as: 'card' }`. The default is
   `send` at the level asked.
3. The category `reminder` gains an action that takes typed text, "Later...", which posts `snooze` with `words` to
   the state route. Until L91a the daemon answers `unsupported` for `words`, and the app then opens the card.
4. The module that holds reminders on the device is L91a's. This slice's own local notices use at most 16 of the
   system's 64 pending requests; the other 48 are kept for L91a, and this slice schedules none for a reminder.

## Goal
The owner pairs the iPhone, chats with a bot, watches it work, and approves or denies an action with Face ID from
anywhere, with no other app installed (R-350). A dropped connection loses and doubles nothing, and bot text cannot pass for an
approval. Every later surface, on either platform, is added on the card framework built here without changing it.

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L09a, chat and approvals | 1 | E7, L02 | 1 to 29 | "Files", L09a | rows marked a | rows marked a |
| L09b, "Set up", inbox, push and delivery | 1 | E7, L03, L06, L08, L09a, L88a | 30 to 50 | "Files", L09b | rows marked b | rows marked b |

## Read first
- `08-rulings.md`: L09a R-010, R-011, R-016, R-017, R-042 to R-044, R-080 to R-082, R-102, R-106 to R-109, R-111, R-112,
  R-120; L09b R-005, R-071, R-081, R-090, R-101, R-107, R-117, R-118, R-122, R-123.
- `07-contracts.md`: L09a sections 1, 2 (`owner_state`), 3, 4 (pairing, `/hello`, `/snapshot`, `/sync`, `/stream`,
  `/state`, threads, cards, drafts, actions, blobs), 5, 7 (`Labels`, `SendTarget`, `ActionContent`, `SignedAuthority`,
  `ApprovalBody`, `GrantBody`, `OwnerSigned`, `OwnerBody`, `ClientEntry`), 9. L09b sections 2 (`push_tokens`,
  `system_jobs`), 4 (`/setup`, `/threads/{id}/model`, `/inbox`, `/usage`, `/health`, `/audit`, `/models`, `/prices`,
  `/limits/raise`, `/policy`, `/pause`, `/resume`, `/secrets`, `/push/register`), 8.
- `04-security.md`: L09a sections 3.1, 3.2, 5.2, SEC-030 to SEC-038, SEC-108, SEC-109, SEC-126; ST-01, ST-02, ST-05,
  ST-06, ST-13, ST-14, ST-15. L09b SEC-041, SEC-047, SEC-100, SEC-116, SEC-118, SEC-120, SEC-127, SEC-133 to SEC-136,
  SEC-142, SEC-169; ST-30, ST-45, ST-51, ST-55, ST-76. Both SEC-172.
- `06-verification.md` sections 2, 3, 4.2 and 6 (journey S11). `03-decisions.md` D22, D23, D38. `02-architecture.md`
  section 3.4.
- `spike-results/E7.md`: push scheme, runner image, how each build's expiry is read, the disconnect test.
- "Interfaces" of L02 (requests, frames, pairing) and L35 (seams and registry, with R-095 to R-098); for L09b, L03
  (`registerSystemJob`), L06 (policy routes, audit head, `grant_renewal`) and L08 (`Helper`, health components,
  `Dates`).

## In scope
- **L09a:** the shared packages and the iOS seams; the app; pairing; keys; signed requests; sync, stream, outbox, owner
  state, local store; roster; thread view; the card framework; 13 of 14 card kinds; the signing sheet; lock and wipe.
- **L09b:** the screen "Set up" and `GET /setup`; what a draft card shows after Send; minimum inbox, usage, settings,
  secure entry of secrets, the audit head check; the daemon's push sender, the notification extension and the fake push
  server; the quiet-host notice; deep-link recovery; the build expiry; `testflight.yml` and the registered-device build.

## Out of scope
| Not here | Owner |
|---|---|
| The `digest` card; the Connections screen with account consent; opening Messages; the purge card; re-pairing after a restore | L20b; L36a, which places the form of rule 35; L23; L12; L34. Each uses the framework |
| Creating drafts; the Send control and the undo time itself; what a `grant_renewal` card holds | L13a; L13b; L06. L09a has the editor and the signing, L09b the display after Send |
| Live view; the form for site credentials. Full inbox, memory, rules and voice editors, audit search, revoking other devices; trackers, automations, tasks | L17; L18a. L25a; L25b |
| Speech; quiet hours and the daily notification cap; the phone as a node | L26; L19a; nobody at launch |
| The Mac app: target, windows, pairing offer, Touch ID signer, the macOS side of the seams | L35a |

## Interfaces
**Packages** in `apps/shared/Packages/`, built and tested for iOS 27 and macOS 27: `XinuProtocol` (generated),
`XinuPlatform` (the seams of L35 "Interfaces"; only its `Compat/` names a platform, UIKit or AppKit), `XinuSecurity`,
`XinuStore`, `XinuSync`, `XinuCards` (the framework), `XinuFeatures` (a folder for each surface, and `Registry/`). Swift
6 language mode, SwiftUI, GRDB. `apps/ios/` has the iPhone target and `Platform/`, the seams' iOS side.
```swift
protocol DeviceSigner: Sendable { var keyId: String { get }; func sign(_ bytes: Data) throws -> String }
protocol ApprovalSigner: Sendable { var keyId: String { get }     // one Face ID, or one touch on a Mac, for the list
  func sign(_ bodies: [SignedBody], reason: String) async throws -> [String] }
enum SignedBody: Sendable { case approval(ApprovalBody), grant(GrantBody), owner(OwnerBody) }
func canonicalJSON(_ v: JSONValue) throws -> Data                 // RFC 8785; runs proto/vectors/signing-v1.json
struct VerifiedApproval: Sendable { let actionId, digest: String; let content: ActionContent; let payload: Data
  let choices: [ApprovalDecision]; let grant: GrantBody?; let policyVersion: Int; let expiresAt: Date }
func verify(_ card: CardRecord) throws -> VerifiedApproval        // the only way to make one; throws on any mismatch
enum PairingReason { case first, newKeys, afterRestore }   // Pairing.begin(_:); afterRestore: rule 25a
actor SyncEngine { func start() async; func stop() async; var state: AsyncStream<LinkState> { get } }
enum LinkState { case live, connecting, offNetwork, hostSilent(Date), notVerified, daemonDown, paused, revoked }
protocol Outbox: Sendable { func enqueue(_ m: Mutation) async throws -> UUID; func observe() -> AsyncStream<[OutboxItem]> }
enum OutboxState: String, Codable, Sendable { case queued, sending, accepted, refused, expired, held }  // held: rule 5
enum StateKey: Hashable, Sendable { case read(thread: String), unsent(thread: String), roster }    // rules 7 and 11; an entry is a value and its rev
protocol OwnerStateStore: Sendable { func get(_ k: StateKey) async -> StateEntry?; func put(_ k: StateKey, _ v: JSONValue) async }
```
**The card framework** (`XinuCards`). A lane adds a kind, adds actions to a kind, or adds a screen, and registers it
once, for both apps, with one line in `Registry/Registrations.swift`. It changes no other file of L09a.
```swift
protocol CardModule { associatedtype Model: Sendable; associatedtype Row: View; associatedtype Detail: View
  static var kind: CardKind { get }                                         // exactly one module for each kind
  static func model(_ c: CardRecord) throws -> Model                        // a throw shows the fallback card
  static func actions(_ m: Model, _ s: CardStatus) -> [CardAction]          // pure; the framework draws them
  @MainActor static func row(_ m: Model, _ x: CardContext) -> Row           // in a thread and in the inbox
  @MainActor static func detail(_ m: Model, _ x: CardContext) -> Detail }   // full screen; what a deep link opens
protocol CardPart { static var id: String { get }; static var kind: CardKind { get }    // never approval, grant_renewal
  static func actions(_ c: CardRecord, _ s: CardStatus) -> [CardAction] }   // [] when it does not apply to this card
protocol Surface { associatedtype Screen: View; static var id: String { get }           // a screen that is no card
  @MainActor static func screen(_ p: [String: String], _ x: SurfaceContext) -> Screen }
struct CardStatus: Sendable { let state: CardState; let outbox: OutboxState?; let link: LinkState; let draft: DraftState?; let action: ActionState? }
struct CardAction: Sendable { let id: String; let title: LocalizedStringResource; let style: ActionStyle; let effect: ActionEffect }
enum ActionEffect: Sendable {
  case answer(CardAnswerBody)              // POST /cards/{id}/answer, through the outbox
  case queue(Mutation), now(Mutation)      // another route: through the outbox; or only on a live, verified link
  case sign(SigningRequest)                // the signing sheet, the only way to the approval key
  case open(surface: String, [String: String])
  case system(any SystemAction) }          // leaves the app; may return one follow-up effect
protocol SystemAction: Sendable { func run() async throws -> ActionEffect? }
enum SigningRequest: Sendable { case decision(VerifiedApproval, ApprovalDecision), renewal(CardRecord), owner(OwnerBody)
  case draft(draftId: String, target: SendTarget, text: String) }           // prepare, verify, sign, decide
```
| Lane | Adds | Through |
|---|---|---|
| L12 | the purge card | `Surface` `purge`; `SigningRequest.owner` with kind `purge` |
| L13b | Send on `draft` | `CardPart` with `SigningRequest.draft` |
| L17; L18a | live view, "Open live view"; the credential form | `Surface` `live-view`, parts on `challenge` and `sign_in`; `Surface` |
| L36a | "Sign in" for an account | part on `sign_in`: a `SystemAction` that shows the consent screen through `LinkOpener.consent` and returns `now` for `/oauth/finish` |
| L20b | the `digest` card and its item actions | `CardModule` for `digest`; one action for each item |
| L23 | "Open in Messages" on `draft` | part on `draft` for an `apple_messages` account: `answer` with `handoff` first, on a live link; then a `SystemAction` on L35's `LinkOpener.compose` with the participants and text that came back. Its `ComposeResult` is `.opened`, `.copied` or `.failed`; `.failed` answers `not_sent` |
| L34 | re-pairing after a restore | `Surface` `re-pair`, `Pairing.begin(.afterRestore)`, the `held` items; `Surface` `put-back` (L34 rule 41) |
| L25a, L25b | full screens | `Surface`; the modules here are reused as they are |

**Shared harness.** `CardHarness.run(Module.self, fixtures:)` tests a module or part on both platforms with short, long,
empty and hostile fixtures, in light and dark, at the largest text size and with VoiceOver. It includes the look-alike
check (rule 23). `DesignTokens.swift` names spacing, type, colour and motion, with the values of
`docs/design/DESIGN.md`, sections 2 to 6; views use no literal size or colour.

| Key on the phone (a Mac: L35) | Kind and place | Available |
|---|---|---|
| Device key | P-256 signing, Secure Enclave, this device only | After first unlock |
| Approval key | P-256 signing, Secure Enclave, `biometryCurrentSet` | Unlocked, with Face ID for the enrolled face |
| Push key (L09b) | P-256 agreement, in a Keychain group shared with the extension | After first unlock |
| Pinned daemon key, device id, epoch, last audit `n` and `hash` | Keychain, this device only | After first unlock |

**Local store** (`XinuStore`, under `MirrorVault`): the mirror (`threads`, `events`, `messages`, `cards`, `bots`,
`drafts`, `owner_state`), and four tables that outlive it: `outbox` (`clientOpId`, `epoch`, `kind`, `route`, `body`,
`state`, `createdAt`, `expiresAt?`, `lastError?`), `ledger` (a purge's id and `refs` or a revoked device's id, with the
daemon's `proof`), `composer` (this device's unsent text by thread) and `link` (`last_seq`, `state_seq`, the last ledger
line `ledger_n`). All content.

**Push (L09b).** `POST /push/register` sends `{kind: 'alert', token, environment, topic, pushKey}` with `clientOpId`.
`aps` holds a fixed title, "Open the app to see it", `mutable-content: 1` and, for something that needs the owner, the
time-sensitive level. The custom field `x` is `{v: 1, id, epk, nonce, box}`: HKDF-SHA256 of a P-256 agreement between a
fresh sender key and `pushKey`, salt `epk`, info `xinu-push-v1|<deviceId>`; `box` is AES-256-GCM with `id` as
authenticated data. If E7 recorded another scheme, E7 wins. The opened body is
`{kind, title, body, url, cardId?, actionId?, badge?}`, cut so that the whole push stays under 4 KB.
```ts
type PushOptions = { urgent: boolean; expiresAt: number; replaces?: string };
interface PushSender { send(deviceId: string, m: PushMessage, o: PushOptions): Promise<void> }
type PushGate = (m: PushMessage, now: number) => 'send' | 'hold';     // default: send; L19a installs its own
interface SetupRows { fill(row: SetupRow, read: () => { state: 'done' | 'next' | 'later'; reason?: string }): void }   // in `wire`
```
**Module** (R-101, L09b): `push`, not core. It provides the ports `push` (`PushSender`), `pushGate`, `setupRows` and
`notify` (L02's `NotifyPort`: `cardAgain` sends the card's message through `PushSender` to each device that can answer
it), and `GET /setup`; `work` starts the sender and the job `phone-build-expiry`.

**Test servers.** `scripted-server.ts` (L09a) plays a file of events, cards, state changes, drops and errors to one
client or two, with a real daemon key. `fake-push.ts` (L09b) speaks HTTP/2 as Apple's service does, records requests,
and can answer 410, 403, 429 and 5xx.

## Behaviour
### L09a
| # | Rule |
|---|---|
| 1 | **Pairing and link.** The app scans the QR code, makes both signing keys and its link key (`linkPub`, R-352) and claims the code only if the daemon's key matches its hash. It shows six digits with "They match" and "No", sends that answer to `POST /pair/complete` and polls `GET /pair/status`, which answers `pairing_pending` until the match is confirmed at the Mac too. No key is active before both answers (R-111). A "No", or any failure, removes the new keys. A code from a link, a picture or the clipboard is refused. |
| 2 | On each new connection the app calls `POST /hello` and checks the answer against the pinned key before it sends anything else. It checks the signature on every later answer. A mismatch gives `notVerified`: nothing is sent, the outbox is kept, and no "trust anyway" exists. |
| 3 | Requests are signed at the moment of sending, with a fresh time and nonce, also from the outbox. A clock error shows the difference and does not loop. |
| 4 | The stream follows L02: challenge, signed first frame, gap, live events. An event is applied once, in `seq` order, in one transaction with the cursor. A hole in `seq` closes the stream and syncs. `message.delta` changes only the view. An unknown event type is stored and skipped. |
| 5 | `snapshot_required` drops the mirror, calls `GET /snapshot?ledger=<n>` with the last ledger line it holds, and reads on from its `seq`. Each entry of `missed[]` is first handled as rule 6 handles the live event, deleted notifications and the stored proof included, in the transaction that writes the snapshot and moves both cursors (R-133). `outbox`, `ledger`, `composer` and the audit head otherwise stay. If the epoch changed, a queued decision becomes `expired` and is never sent again; every other queued item becomes `held`, is shown, and goes only when the owner taps it. Owner state answered `stale_epoch` is read again before it is put. |
| 6 | `purge.applied` deletes the content of its `refs` and `seqs` from the mirror, composer, outbox, caches and delivered notifications, and stores the tombstone id, the `refs` and the `proof` in `ledger`, in one transaction; a revoked device or key in `device.changed` is kept the same way. When a route answers `conflict` after a restore, the app first calls `POST /sync/ledger` with its entries, an empty list included, and reads and sends nothing else before the answer. An entry answered as `open` is listed under Health as "could not be checked", with "Purge it now" where the id still exists. |
| 7 | While open the app reconnects with L02's delays and sends `presence` (contracts section 3). In the background it closes the stream. On opening it syncs first, owner state included (`GET /state`). **Owner state** goes through `OwnerStateStore` alone: `PUT /state/{key}` with `baseRev`, the newest value only, never the outbox; `state.changed` applies when its `rev` is higher. A read mark is put when a thread's end was on an unlocked screen for one second and never moves back. The roster draws `roster` and offers Pin and Hide; on `conflict` it redraws and says so. The roster is one list, with no sections by space. Up to three pinned bots and their order are owner state under the key `roster`, which syncs. |
| 8 | The app tells the link states apart, each with its sentence from `04-security.md`, section 5.2. They come from `Transport`: "This phone is offline", "Your Mac cannot be reached from here", "Your Mac has been quiet since [time]" (R-359, point 5). They are a banner, and no button opens another app. Without a live link nothing is shown as running, and the time of the last contact is visible. Stop is the exception (CHANGES 348): while a run is known to go on it can be tapped in the composer in every link state. Without a connection the tap waits in the urgent lane of the outbox, and the thread says "Stops as soon as there is a connection". |
| 9 | **Outbox and composer.** A sent message appears at once as "Waiting to send" and becomes "Sent" only on the daemon's answer. Every try uses the same `clientOpId`. The list survives a restart. An item over its age becomes `expired`, with "Send again" and "Delete". |
| 10 | A signed decision waits in the outbox, labelled "Your answer is waiting to be sent". It is never signed again. If its approval expires first it is not sent, and the card says that nothing was done. |
| 11 | The composer always uses `POST /threads/{id}/messages`; the daemon adds the message to an active run. Typed text has `inputKind: typed`. Pasted and quoted spans are `ranges` of kind `pasted` and `quoted`; a photo or file is `attached`. A file over 50 MB is refused before upload: "Too large for Xinu Bot (50 MB). Share a link instead." The owner stops the active run with the button (`POST /runs/{id}/cancel`), which stays in reach the whole time: with something in the field it stands beside Send, 44 by 44 points and 12 apart (CHANGES 348), or with a message that is only a stop word, which the daemon handles and the app shows in the same way. After a run has gone on for one minute the composer offers "Ask in a new thread" with the same bot. Unsent text lives in `composer` and is put as `unsent:<threadId>` a second after typing stops; on `conflict` the app keeps its own and offers the other. An answer with `localOnly` means the text holds something for the vault: the app keeps it in `composer`, takes the `rev` of the answer for the next put, and says nothing (R-313). An empty field takes the other at once, without a question. A sent message carries `composerRev`: only that revision is cleared, and text typed since stays (R-112). |
| 12 | **Cards.** The framework draws the frame of every card: its ground, state and time left in words, the labels in words, outbox state and all actions. In a chat a card has no head with the bot's name; in "Needs you" the block carries the bot's avatar and name. A module draws content only. Card kinds have a fixed creator; a card from the wrong creator gets the fallback. A kind the app does not know is drawn as its fallback text and is never an error. One module may draw a card whose content is a list of nested parts: from L90a that is the kind `view`, created by `bot` or `engine`, whose content the kit draws inside the content box and nowhere else (`08-rulings.md`, R-415). No module can present a sheet. |
| 12a | **A bot's state.** A bot is shown in one of seven states, derived on the device: needs you, working, waiting, heard, done, asleep, idle (`docs/design/DESIGN.md` section 7). The state is also a word for VoiceOver. |
| 13 | The fallback shows the kind's name and "Update the app", and has no action. It covers unknown kinds, unregistered kinds and bodies that do not decode. |
| 14 | Actions are drawn only while the card is `open` and nothing for it waits in the outbox. `now` and `sign` are disabled without a live, verified link, with the reason; a decision already signed is queued. |
| 15 | A second module for a kind, two parts with one id, or a part on `approval` or `grant_renewal` fails at start in a test build. `XinuFeatures` cannot import the signers. |
| 16 | `POST /cards/{id}/seen` is sent once a card was on an unlocked screen for one second, never for a push alone. **The quiet line** (R-388): under a message the app can show one quiet line with at most one action. Its words, its Undo route and what it opens come from the event that made it, so "Noted" (`memory.kept`) and "Trip search changed · Undo" (`task.saved`) are one part, and a later lane adds a line without a change here. |
| 17 | A resolved, expired or superseded card is read-only on every device within one event, but for "Reopen" and "Ask again" on an expired one, each of which brings a fresh card. A `draft` card is not resolved by a signature: it stays live on both apps until its draft ends (R-129). A late second answer shows who answered first and when, from `resolvedBy` and `resolvedAt`. |

18. Modules built here:

    | Kind | Shows | Actions in this slice |
    |---|---|---|
    | `text`, `table`, `trip` | Markdown; a scrolling table; segments in local time | open full screen |
    | `question` | Prompt, options, a field when allowed | answer once |
    | `draft` | Account, recipients in full, subject, text, signature switch, attachments, voice and why, lint result, claims, each flag of contracts section 5 as one line | edit, `signature`, discard, `audience` (this person or this thread only), `join` ("Same person"), `reopen` when expired. With `you_replied` Send reads "Send anyway" |
    | `approval` | Rules 19 to 23; `earlier[]`, as "An earlier copy may have gone" | once, task, always, never, deny, as the card offers; "Check again" and "Send anyway" beside an earlier copy; "Ask again" for 24 hours after expiry |
    | `file` | Name, size, type | open in a viewer without network, save |
    | `progress` | Steps and states, `waiting` and `skipped` included, a step's note and its one button (R-388) | stop, after a confirmation; a step's own button |
    | `challenge` | Site, reason | "Finish this at your Mac"; give up; done at the Mac |
    | `sign_in` | The service or the sign-in of a model, reason | sign in again, which opens its sheet (`screens/L40-picker.md` for a model); not now |
    | `proposal` | The diff, its origin and source; as one line inside an answer when `oneLine` is set | keep, drop; signed for the kinds that need it, with `confirmReplace` as its own step |
    | `grant_renewal` | Every `GrantBody` in words | renew all, dismiss |
    | `notice` | Text by `code` | those in `actions[]`: acknowledge, undo, keep, raise, open |

| # | Rule |
|---|---|
| 19 | **Signing sheet.** The sheet opens for an `approval` card only when `createdBy` is `engine`, the card came over the verified link and `verify` succeeded. `verify` hashes the payload, inline or fetched by its digest, then `digestInput`, and compares both. The sheet draws from `VerifiedApproval`, never from the summary. On a mismatch, or when the payload cannot be shown in full, it offers only "Deny". |
| 20 | It shows, in this order: what will happen, from `tool` and `operation` through a table in the app; every recipient or the target; account; machine; bot; full text or diff; attachments with size and an open button; the rule that asked; the taint source; any disclosure, as what goes where; time left. Invisible and right-to-left characters are drawn as marks. A mixed-script domain gets a warning line. |
| 21 | Approve stays disabled until the end of the content was on screen. It builds an `ApprovalBody` with a fresh nonce; "Send anyway" names the earlier actions in `despite`. `task` and `always` are a second step of the same sheet, opened by a line under the main button that says what the permission would cover. The step repeats the act above the whole `GrantBody`, and one Face ID signs both for `/actions/{id}/decision`. Every word that is signed is on screen before Face ID. `deny` needs no Face ID. A cancelled Face ID changes nothing. Nothing approves two actions at once. |
| 22 | A grant is shown whole. `coversTainted` and `coversDisclosure` are two sentences, each with its own switch, both off at first, on the step for the permission, behind "Change the limits". The owner may turn on only one the daemon offered. For a floor card neither `task` nor `always` appears. |
| 23 | The sheet is the system's own, in a view that takes no Markdown. It rises where the composer was, and no content of a thread can be drawn in that place. Its head carries the app's mark and "Xinu Bot" in the seal colour; that mark and that colour exist nowhere else in the app, a bot has no symbol of its own, and no colour a bot can have is near it. Bot text cannot open it, link to it or lie over it. In a thread one card made by the app points to it: the mark, "Needs you", the question, the place, and a button that names the act; that button opens the sheet and signs nothing. `grant_renewal` and `OwnerBody` requests use the same sheet and state in words what is signed. A body with `automations` or `items` lists each automation by bot, name and version, and signs exactly those digests (R-120). |
| 24 | `SigningRequest.draft` posts text, target and `rev` to `/drafts/{id}/prepare`, checks the returned `ActionContent` against what the editor held, shows any difference, asks for Face ID once and posts the decision. An edit before dispatch starts again; after it, `conflict` shows the draft as sending. No Send control exists until L13b adds it. |
| 25 | If Face ID enrolment changed, the approval key is dead. The app says so, can still read, chat and deny, and offers to pair again. Pairing again is not an unpair: `outbox`, `ledger` and the audit head stay. |
| 25a | **After a restore** (R-135) the app keeps its device signing key, so that the daemon can tell that a message was already taken, and makes a **new approval key**: the restore retired the old one and no key id is used twice. It enrols under a new device id. The old approval key is deleted once the new device id is confirmed. The owner scans the code of the restored Mac; the app tells it from a stranger by its proof (`POST /pair/successor`, entry 703). Without the proof that Mac learns nothing, and the app says so. It pairs there only when the owner asks for it, as a new device, and keeps what was not sent to be copied (R-544). |
| 26 | **Protection.** The store folder has complete file protection and is excluded from backup. It closes when the phone locks. No content is in user defaults, logs or the app group. |
| 27 | The app covers itself when it becomes inactive, and needs Face ID after 5 minutes away, before any content is drawn. |
| 28 | Unpair, or a `device_revoked` answer signed by the pinned key, wipes store, keys, caches and notifications. An unsigned one only stops the link. |
| 29 | Markdown is drawn with images, HTML and previews off. A link shows its full real address, with look-alike characters marked, and opens after a confirmation in the system browser. The app has no web view. Pictures in a talk are never loaded from an address in a bot's text. A link card is a part made by the app from what the host fetched and checked: title, one picture, the site's name and icon; the phone loads nothing from the web by itself. The host's side of a card is L16 rule 24a. The picture of a bot's computer comes from the host (L17). "No web view" is proved by a test over the sources with a list of allowed files, which is empty; the one entry it may ever get is the free page of L90c, and only on a yes of spike E23 (R-421, SEC-399). |

### L09b
| # | Rule |
|---|---|
| 30 | **Inbox, usage and settings.** The inbox lists open cards from `GET /inbox`, drawn by their modules, in this order: approvals, challenges, sign-ins, questions, drafts, proposals, renewals, notices; what expires first comes first. Recently expired items are listed apart. The number of things that wait for the owner is one value: the roster's pill, the Mac's pill, "You", the widget and the app's badge show that value, and the inbox shows that many blocks. It is right within 2 seconds of reconnecting, with push switched off. |
| 31 | Usage, in "Models", draws `GET /usage`: money left under each limit, the unattended share, cost by day, bot, automation and provider, estimates marked, and each provider's quota and reset time where reported; where it is not, it says so. One line gives the pace ("At this week's pace: reached on the 19th"), one the possible overrun of the calls in flight, and one for each provider the credit left. The owner enters credit loaded (`POST /prices`); a `notice` comes at 20 percent. The rule that asked most often this week is named, with "Change this rule". |
| 32 | Limits are changed through `POST /limits/raise` with a signed `OwnerBody` of kind `limit`; "Set up" asks for the daily and monthly ones first, with the suggested values of contracts section 11. A model or unit that answered `price_unknown` is listed there with a field for its price (`/prices`, built by L04). |
| 33 | "Pause" works from the inbox and settings and shows "Paused" only on the daemon's answer. It is never queued. "Resume" signs an `OwnerBody` of kind `resume`. |
| 34 | "Waiting changes" lists what `GET /policy` holds as pending: provider entries, folders, rule edits from disk. It shows the daemon's diff and signs it for `/policy/confirm`. A folder can be staged here by path, label and access. |
| 35 | **Secrets.** A masked field posts to `/secrets/{name}` for `provider.<slug>` names; a later lane adds its own name kinds to one list (L28a adds `mcp.<server id>`, L36a `connector.<account id>` with `{entry, value}`). It needs a live link, is never queued, stored, logged or offered to autofill, and clears on success, after 2 minutes and in the background. When a message of the owner returns with a redaction placeholder, the app offers this form. |
| 36 | Health, in "This Mac", lists each component and permission with its sentence, and "Needs you at the Mac" where only that helps. A part that is off shows its one sentence and that the rest works. "Dates" lists `dates[]` in order of time, each with what to do. |
| 37 | **Audit head.** On every connection the app reads `GET /audit/head`, and the row at its stored `n`. A lower head in the same epoch, or another hash at the stored `n`, raises a security alert that stays until dismissed with Face ID. In a new epoch a lower head is accepted when the first row is `restore`, and the gap is shown. |
| 38 | **Push, links and notices.** The sender pushes to phones for approvals, questions, drafts, a run that waits with `needs: draft_review`, challenges, sign-ins, delivered results, safety notices, a new pairing or revocation, and a finished answer when no stream of that phone is live. One card has one collapse id. A push ends at the card's expiry. `PushGate` is asked first. While another device is `active` a push waits for the push hold of contracts section 11, an approval only if that device can approve, and is dropped if its card was seen or resolved by then. A card seen or resolved, or a thread read, on any device takes its notification away and sets the badge from the daemon's count: at once while the app runs, else by a background push, which may be late, and on opening. |
| 39 | The extension opens the box and replaces the text. On any failure, or with previews switched off, the generic text stays. It writes nothing to the store and logs no content. |
| 40 | "Deny" is the only action on a notification. It needs the phone unlocked and goes through the outbox. 410 removes the `push_tokens` row; 403 renews the provider token once; 429 and 5xx back off until expiry. A push failure never changes a run or a card. |
| 41 | A link `xinubot://thread/<id>/card/<id>` only opens a card. If the card is not in the mirror the app syncs, then reads older events of that thread. If it is still missing after the whole talk was read it says "This item is no longer here". When the Mac cannot be asked, or the talk is longer than one look reads, it says "Not found yet" with "Look again", and looks by itself when the Mac is back. |
| 42 | **Quiet host.** A local notice says "Your Mac has been quiet since [time]. It may be waiting for you to log in after a restart." It fires at the earlier of 26 hours after the last verified contact and 30 minutes after `nextExpectedAt`, and every verified contact moves it. The extension moves it too if E7 showed that it can. It needs no push and no network. |
| 43 | **Delivery.** `testflight.yml` runs only by manual dispatch on `main`, in the protected environment `testflight`, on the image E7 fixed: clean checkout, no cache, archive, sign in a temporary keychain that is deleted in an always-run step, upload, publish the digest and a provenance statement. It has no schedule and prints no identifier. |
| 44 | `pnpm ios:device-build` makes the build for the owner's registered devices, on the owner's Mac only. Profile, team and device ids come from an ignored local file. The script refuses to run in CI. |
| 45 | The app reads the expiry of its own build and reports it with its push registration, which gives the row "phone build" of L08's `Dates` and its one notice, 14 days ahead. The phone sets its own local notice for the same day, which works when the host is down. |
| 46 | A release build holds no software approval signer, test server address or scripted data. |
| 47 | **After Send.** Until `undoUntil` the draft card counts the seconds and offers "Undo" on every device; Undo reopens the draft, and after the end `conflict` shows it as sent or sending. After a crash or a pause in that time the card says "Not sent yet" with "Send now" and "Undo", and needs no new signature while the approval stands. "Undo", "Send now" and "Check again" carry the `actionId` the card shows; when the draft has another action by then the answer is `conflict` and the card is drawn again. An action in `unconfirmed` shows "An earlier copy may have gone" with "Check again". A draft in `handed_off` shows on which device it is open, and only "I sent it" and "Not sent" (R-107, R-108). An expired draft shows "Reopen". A card with `settles` shows no editor and only the two answers that settle it (R-144). |
| 48 | **"Set up"** (R-118) is one screen on both platforms, drawn from `GET /setup`: `pair`, `limits`, `model_key`, `ask`, `second_device`, `backup`, `accounts`, `voices`, each with its state and one button. It opens after pairing until `ask` is done, and stays in Settings. `ask` opens a thread and is done when an owner message has a finished answer; it needs no account. `second_device` is done when two enrolled devices hold an active approval key. It never holds up `ask`; `accounts` names it among its reasons. L35a's first part brings it. `accounts` is locked, with its reason and the button of `backup`, until a real account is allowed. The daemon derives every state at each call and stores none; this lane fills the first four rows, and L34, L36a and L13a fill `backup`, `accounts` and `voices` through `setupRows`. `model_key` is one sheet: provider, Work, Personal or both, the key, and the question whether the owner's contract says that the provider does not train on what it is sent (`trains` stays `unknown` without that tick, and such a provider gets nothing private). The key goes to `/secrets/{name}`; `GET /models` then gives the suggested entry, the sheet names the model for each role and lets the owner change it, `/policy/pending` stages one entry for each chosen space as the `items[]` of one change, and one signature confirms it (R-139). The row is `done` only when L04's `allowedChain` finds a model for `primary` in each chosen space. An unfilled row reads "Comes later". `health.changed` with the component `setup` redraws it. |
| 49 | From the first launch to the first answer the owner needs at most 20 own taps and 10 minutes, typing apart (S11). |
| 50 | The model of a thread stands under its header and opens the picker, which takes the place of the switch "Use the stronger model" (R-563, `screens/L40-picker.md`). |
| 51 | A Stop that waited for a connection ends only what its device knew of: `cancel` carries `knownSeq`, and a run that a newer question from another device joined goes on, and the thread says so (CHANGES 349: contract row, daemon and both apps). |

### L09b: from the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **"This Mac" comes first (R-267, SEC-300).** The row `host` is the first of "Set up". Until it is done the screen shows what the Mac is waiting for and no composer; the first message the app can send is accepted only after it. After pairing the app asks once, with Face ID, to confirm the list of the host's administrators (`host_admins`). |
| S2 | **Notices say nothing by default (R-275, SEC-118).** A push and a local notice show a generic line with no bot's name, a reminder the owner wrote included. The bot's name and words appear only with previews switched on. Previews are a switch for each device and start off. Nothing is copied to the general pasteboard except by the owner's own copy. |
| S3 | **Rehearsal on a locked phone (ST-189).** Before real data the private-copy checks run once on a real iPhone with synthetic data, and the result is recorded with the release. |

## Files
- **L09a:** in `apps/shared/Packages/`: `{XinuPlatform,XinuSecurity,XinuStore,XinuSync,XinuCards}/` and
  `XinuFeatures/Sources/{Registry,Pairing,Roster,Thread,Cards,Signing}/`; `apps/ios/{project.yml,App/,Platform/}`,
  `apps/ios/UITests/` with a file for each kind, `daemon/test/support/scripted-server.ts`.
- **L09b:** `apps/ios/NotificationService/`, `XinuFeatures/Sources/{SetUp,Inbox,Usage,Settings,Secrets,Health}/` in the
  shared packages, `apps/ios/Tools/device-build.sh`, `daemon/src/gateway/push/{sender,seal,apns,gate,expiry}.ts`,
  `daemon/src/gateway/setup.ts`, `daemon/test/push/`, `daemon/test/support/fake-push.ts`,
  `.github/workflows/testflight.yml`.

## Tests to write first
| Slice | Test | Level | Proves |
|---|---|---|---|
| a | `SyncProperty` | unit | Random drops, repeats and reordered frames give the server's log, once each; snapshot cut-over (R-011) |
| a | `OutboxTests`, `PurgeApplied`, `OwnerStateTests` | unit | One id for every try; expiry; restart; an epoch change holds messages and expires decisions. Rule 6: a canary is gone from mirror, cache and index; id, `refs` and `proof` are in `ledger`; after `conflict` the entries go first, an empty list included, and nothing else is read or sent; `missed[]` clears composer, outbox, caches and notifications before the snapshot is written, and a kill in between leaves the old cursors; a phone that skipped a purge and a dropped key by a snapshot then brings both, with proofs, to a daemon restored from a destination that lacks them, and both are applied. Rules 7 and 11 with two clients on the scripted server: a read mark never moves back; the newest value for a key wins; both change unsent text and neither is lost, also across a restart; a roster `conflict` redraws; none of it is in `outbox` or `events` |
| a | `SigningVectors`, `VerifyApproval` | unit | Canonical bytes, digests and signatures equal the shared file; a wrong kind is refused. Any changed field in content, payload or expiry blocks approval (ST-13) |
| a | `PairingUITests` | UI | Pending, confirmed, declined on either side, expired and wrong-key codes (ST-01); no key is active before both answers; pairing again keeps the outbox |
| a | `CardUITests`, one for each kind; `FrameworkContract` | UI; unit | `CardHarness` on all 13 modules and on an unknown kind; rule 15, with a sample kind, part and surface added from a test target alone |
| a | `GrantSheetUITests` | UI | Task and always sign the approval and the shown grant with one Face ID; both switches start off, and one the daemon did not offer cannot be turned on; a renewal card renews all at once; a sheet with automations names each digest (ST-14) |
| a | `SpoofUITests` | UI | Bot text, table, draft and question that copy the sheet stay visibly different; no Approve appears (ST-15) |
| a | `ReconnectUITests` | UI | E7's disconnect test on the scripted server: 200 cuts, nothing lost or doubled, and the owner's messages in the order in which they were written. A talk that cannot be read counts as lost (`DemoFactsTests`) |
| a | `ApprovalOffline`, `ImpostorHost`, `ReplayRefused` | UI | Approve, cut the link, deliver twice: one accepted answer; a server with another key gets no private byte (ST-05); every try has a fresh nonce (ST-06) |
| a | `DraftPrepare`, `ComposerUITests` | UI | Rule 24 against scripted answers, `conflict` and an altered `ActionContent` included; each draft flag is one line. Text typed after Send stays; a stop word stops; a 51 MB file uploads nothing; "Ask in a new thread" after one minute; the banner for each link state of rule 8 |
| a | `WipeTests`, `LockTests`, `NoRemoteLoad` | UI | Rules 26 to 29; signed and unsigned revocation (ST-02); image and link tricks cause no request |
| b | `InboxAfterReconnect` | UI | Changes made while offline are right within 2 seconds, with push off |
| b | `UsageAndLimits`, `PauseResume` | UI | Rules 31 to 33 and 50; the pace, credit and overrun lines; a limit or resume without the approval key changes nothing (ST-55, phone side) |
| b | `PolicyPending` | UI | The daemon's diff is what is signed; a stale one answers `conflict` and is shown again |
| b | `SecretForm` | UI | A canary is in no store, log, outbox, pasteboard or screenshot (ST-30) |
| b | `AuditHead` | UI | Lower head, changed hash, rewritten history with a higher head, new epoch with and without `restore` (ST-45) |
| b | `PushSeal`, `PushErrors`, `PushHold` | integration | Sealed in TypeScript, opened in Swift; no name, recipient or code in clear text; rule 40; a card seen on an active device within the hold is not pushed, an approval is held only for a device that can approve, and a card resolved elsewhere leaves the notifications and the badge |
| b | `SetupUITests`, `AfterSend` | UI; L35a repeats both on the Mac | Rules 48 and 49: from an empty policy and one key, taps counted from first launch to the first answer with no account connected; a key without an entry in force leaves the row at `next`; with Work and Personal chosen, one signature leaves a model for `primary` allowed in both; an account refused before `backup` is done; the rows equal those of `GET /setup`. Rule 47 on the scripted server: undo from either device, a restart and a pause inside the time, `handed_off` and both reports (ST-76, display) |
| b | `DeepLinkRecovery`, `QuietHost` | UI | Rule 41; rule 42 on a fake clock: 30 minutes after `nextExpectedAt`, 26 hours without one, moved by each contact |
| b | `BuildExpiry`; `testflight.workflow` | integration | One card 14 days before, none twice, for either kind of build; no schedule and no secret outside the environment (ST-51) |
| b | `SetupOrderTests`; `NoticeDefaultTests` | integration | No message leaves the app while `host` is not done; the administrators sheet appears once after pairing. With previews off every notice is the generic line; with them on only the encrypted form is used |

## Gate
| Slice | Command | Passes when |
|---|---|---|
| a | Pull request, `mac.yml`: `swift test` of every shared package for iOS and for macOS, and the UI tests, on the image E7 fixed | Green on both, a harness run for each of the 13 kinds on both; `FrameworkContract` green with no change to a file of `XinuCards` |
| a | Pull request: `ReconnectUITests` with three seeds | Zero lost, zero doubled, all in order |
| a | Local, on the phone, by the owner: pair, chat through a dropped connection on mobile data | Pass recorded in `PROGRESS.md` |
| b | Pull request: `mac.yml` as for slice a; `pnpm test:area push` | Green; `SetupUITests` at or under 20 taps; `InboxAfterReconnect` at or under 2 seconds in 20 of 20 runs; every changed head in `AuditHead` raises an alert |
| b | Protected branch: `testflight.yml` on `main`. Local: `pnpm ios:device-build` | A build from each route installs, pairs and syncs on the owner's phone and shows its expiry; a scan of it proves rule 46 |
| b | Local, on the phone: "Set up" from a fresh install to a first answer; approve one and deny one fixture action; pause, resume | Pass recorded, the first answer within 10 minutes; push delay recorded, not gated |

## Security requirements
| Ids | How |
|---|---|
| SEC-001 to SEC-004, SEC-172 (L09a) | The key table; rules 1, 6 and 25 |
| SEC-169 (L09b) | Rule 47 shows what L13b and L23 enforce |
| SEC-009, SEC-010, SEC-108; SEC-109, SEC-126; SEC-162 (L09a) | Rules 2, 3 and 9; rules 26 to 29; rules 7 and 11, with unsent text redacted like a message and read by no model |
| SEC-030, SEC-033, SEC-035 to SEC-038 (L09a) | Rules 12 to 15 and 19 to 24 |
| SEC-041, SEC-120, SEC-127; SEC-047, SEC-100; SEC-116, SEC-118; SEC-133 to SEC-136, SEC-142 (L09b) | Rules 32 to 34; rule 35; rules 37 to 40; rules 43, 44 and 46, with synthetic data in every screenshot and fixture |

## Audit notes
1. Act as a faulty daemon: a summary that differs from the payload, a wrong digest, a `GrantBody` wider than its words.
2. Draw the approval look from Markdown, a table, a draft, a card part, a deep link or a notification.
3. Add a module that hides the card's state or reaches a signer. The framework must stop it.
4. Lock the phone in the middle of a sync and of a denial. Check file protection on the journal files too.
5. Search binary, logs, workflow output and notification store for message text and identifiers.

## Defaults for open points
| Point | Default |
|---|---|
| `policyVersion` for `ApprovalBody` | Read from the `approval` card body and from the answer of `/drafts/{id}/prepare`, beside `expiresAt`. Without it only "Deny" is offered |
| Fields the phone sets in a `GrantBody` | `deviceId`, `nonce`, `issuedAt` (at the moment of signing, on the phone and in the shared signer on the Mac), and either switch the daemon offered. Everything else stays as the daemon minted it. A test signs after a review of 61 seconds |
| How the daemon learns the build's expiry | An optional `buildExpiresAt` on `/push/register`, kept in `devices.build_expires_at` |
| Outbox limits; Markdown; simulator signing | 50 items, 48 hours; a small permissive parser with its own SwiftUI renderer; a software signer in the test build only, accepted by a development daemon only |
| Two sheets of the design that need words from the daemon | They stay as they are here. That a payment names its act and its amount in the question, on the pill and in the inbox (pictures 6a, 6b and 7a) is owed by L83; that a change of the rules is said in words and not as a difference of files (picture 6r) is owed by L82 |
