# L23. Texting and Apple data

| | |
|---|---|
| Phase | 3 |
| Size | L |
| Needs | E6, L07, L08, L13b, L19b, L20a, L21 |
| Unblocks | L18b (code extractor) |
| Branch | `lane/L23-texting-and-apple-data` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner can say "tell my friend I'm running late" and one text in their own style reaches the right person after one
confirmation. When the host cannot send, the owner's own phone or Mac opens Messages with the text filled in, and that
draft can go out in no second way meanwhile. A bot can search past texts and wake on a new one. The folders the owner
chose work through the same helper. Apple's Reminders and the way to Apple's Notes are L91b's (R-449, R-640).

## Read first
- `02-architecture.md` sections 3.2, 7.4, 8, 10; `03-decisions.md` entries D04, D11, D18, D19
- `01-product.md` scenario S2
- `07-contracts.md` section 1; section 2 (`accounts`, `cursors`, `folders`, `contacts_sent`, `actions`, `drafts` with
  "Drafts"); section 5 (`draft`); section 6 (`messages`, `reminders`, `notes`, `files`, `draft_message`, "Registered
  floors"); section 7 (`Labels`, `Subject`, `SendTarget`, `CanSend`, `CodeMatch`, `ActionContent`, `SignedAuthority`,
  `OwnerBody` kind `folder`, `Receipt`, `Connector`, `registerFloor`, `DaemonModule`); section 8 (these helper
  namespaces, signed operations, capability table); section 9; section 11 (the hand-off, the grant limits)
- `08-rulings.md` rules R-012, R-013, R-016, R-018, R-020 to R-025, R-027, R-028, R-051, R-064, R-066, R-095, R-098,
  R-100 to R-102, R-104, R-108, R-122
- `04-security.md` sections 3.4, 3.5, 3.11 and 5.1, and the ids under "Security requirements"; tests ST-12, ST-13,
  ST-32, ST-43, ST-44, ST-57, ST-74, ST-76
- `06-verification.md` sections 4.1, 4.3, 4.4, 4.6 and 4.9
- "Interfaces" of L07 (`PathGuard`, `Folders`, the file tools), L08 (`AuthorityVerifying`, `Helper`), L06
  (`registerHelperGated`, `registerSubjectRule`), L09 (`CardPart`, `SystemAction`), L12 (`Purger`), L13a
  (`ThreadSource`, `TargetBuilder`, `importSamples`), L13b (`Sender`, `Handoffs`, rules 25, 28, 31, 36 and 37), L19b
  (`fire`, triggers), L20a (shared modules), L21 (`People`, `EventTime`), L35 (`LinkOpener.compose`, rule 45), L36
  (descriptors); `spike-results/E6.md`: the capability table, opening Messages, the owner's own message in the store

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of texts is built. L13b, L19b, L20a and L21 are not merged. E6 has a result, and it did not measure sending, the locked screen, or Messages in the installation's own account | `PROGRESS.md`, `spike-results/E6.md` ("Not measured") | Rule S2 stands: until those are measured on the host, a text opens on his phone for him to send |
| The helper's `apple.messages.*`, `apple.reminders.*`, `apple.notes.*` and `files.*` are in the schema, with no code behind the first three | `proto/schema/helper.json` | Rules 31 and 32: the methods of Reminders and Notes leave the schema in this lane's first commit (R-520). `apple.messages` and `files` are written here |
| The installation's account is signed in to no iCloud | R-260 | The host's stores of Reminders and Notes hold nothing of his. This lane builds neither |
| What cannot be done says so by itself | `daemon/src/tools/types.ts` (`Operation.notYet`, `Unsupported`) | Rule 32's answer for Notes is one row of kind `no_route`; rule 17's codes for a host that cannot send stay as they are |
| A refused search is kept through a port, and a question about an account goes to the tool registered for its kind | port `refusedSearches`, `daemon/src/web/accounts.ts` | Rule 2 calls the port; `wire` calls `registerAccountTool('apple_messages', 'messages')` |
| A floor is `registerFloor(tool, operation, kind, fn)` | `daemon/src/policy/registries.ts` | Rule 7 as written |
| The folders of the owner, their zones and the judged write | `daemon/src/tools/core-tools.ts` (`folders`, `pathGuard`), `apps/mac/Packages/HelperCore/Sources/System/OwnerFiles.swift` | Rules 27 to 30 put the helper behind what is built; L07's tools keep their checks |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| His go-ahead on the host for Full Disk Access and for Messages signed in to the installation's account, and the measurement of E6's open questions there | Before the live row | Texts are read nowhere and every text is the hand-off to his phone |
| One signature for each text (rule 7), until the second audit has passed and he turns `text_grants` on | Each text | Nothing is sent |
| A folder he wants the bots to use: picked once in the system's panel on the host, and signed | When he says "use my Documents folder" | The bots work in their own folders |
| One text to his own number and two hand-offs at the gate | Once | The gate stays open |
| Nothing else. No number to type for a person the address book knows | | |

## In scope
- `apple.messages` in the helper: read-only access to the local message store, sending through Messages, a health check.
- The `messages` tool, the source for the `message` trigger, `send` and `readBack` for texts, the floor of a text.
- The compose hand-off on iPhone and Mac: "Open in Messages", "I sent it", "Not sent", and the match in the store. The
  voice sampler and the owner's own last texts for drafts.
- The code extractor: a Swift module in the helper that finds a one-time code in new texts. No operation exposes it.
- The tool `notes`, which says why it cannot until L91b brings the way (rule 32), and "Save in Notes". The helper's
  `files` namespace, its folder list in Xinu Host, and its use by L07's file tools. The capability table for
  `apple.messages` and `files`. Reminders are L91b's (rule 31).

## Out of scope
| Do not add | Owner |
|---|---|
| The dispatcher, receipts, the `handed_off` state and its reports, the floor of a group text, writing `contacts_sent`; the draft card | L13b; L13a |
| What both apps show while a draft is handed off; the Mac's share service and its copy path | L09b, L35a |
| Telegram, which shares channel `text` and has its own back end and rules | L37a |
| `cred.otp_latest`, which calls the extractor; codes that arrive by mail | L18b; L20b |
| The rules and tools for files; the shell | L07 |
| Turning on standing grants for texts | the owner, after this lane's audit |
| Opening, playing or transcribing a voice note, an image or a file sent by text | nobody |
| Turning off System Integrity Protection, loading code into Messages, or speaking Apple's protocol directly; tapbacks, edits, unsend, read receipts, group management, files by text, a second identity for the bot | nobody |

## Interfaces
**Helper `apple.messages`** (typed in `proto/`)

| Operation | Request | Result |
|---|---|---|
| `search` | `{text, chat?, after?, before?, limit (1..50)}` | `TextMessage[]`, newest first |
| `history` | `{chat, before?, limit (1..100)}` | `TextMessage[]`, oldest first |
| `new_since` | `{cursor: string \| null, limit (1..200)}` | `{items: TextMessage[], cursor, reset: boolean}` |
| `send` | `{content, payload, authority}` | `Receipt`, or an error code |

```ts
interface TextMessage { ref?: ThreadRef;                         // added by the connector, which knows the account; L13's `thread`
  id: string; chat: string; group: boolean; members: Handle[]; sender: Handle | 'owner';
  text: string; at: number; service: 'imessage' | 'sms' | 'rcs' | 'other';
  notRead: { kind: 'voice_note' | 'image' | 'video' | 'file'; name?: string; size?: number }[] }   // rule 3
interface TextConnector extends Connector {                      // send, readBack serve L13b's Sender
  kind: 'apple_messages';
  canSend(target: SendTarget): Promise<CanSend>;                 // the capability table, for this chat, at this moment
  chatFor(a: Account, h: Handle[]): Promise<{ chat: string; participants: string[]; membersDigest: string }>;
}
// Registered with L03's `registerDesktopTarget`: the one chat with exactly these participants; null when none or several.
function desktopChat(a: Account, recipients: string[]): Promise<SendTarget | null>;
function membersDigest(participants: string[]): string;         // SHA-256 of the sorted normal forms; same in Swift
```
The connector registers L13a's `ThreadSource` and `TargetBuilder` (no signature block), L13b's `Sender` with `canSend`
and `liveTarget`, and with L06 the subject rule, `registerHelperGated` and the floor of rule 7. All of them are
registered for the account kind `apple_messages` and, with `chatFor` and the helper's `send`, serve only that; Telegram,
also channel `text`, never reaches them.

**Tool `messages`** (deferred). Labels: `private` and `untrusted`, with one `sourceRef` in `privateSources` for each
chat read. `person` is an entity id, a number, an address or a chat id.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `search` | `text: string`, `person?: string`, `after?`, `before?: string`, `limit?: integer 1..50 (20)` | `TextMessage[]` | read |
| `history` | `person: string`, `before?: string`, `limit?: integer 1..100 (30)` | `TextMessage[]` | read |

**Tools `reminders` and `notes`** (deferred). Labels: `per_result`, always `private`.

| Operation | Parameters | Effect |
|---|---|---|
| `reminders.list` | `list?: string`, `dueBefore?: string`, `completed?: boolean (false)`, `limit?: integer 1..100 (50)` | read |
| `reminders.create` | `list?: string`, `title: string`, `notes?: string`, `due?: EventTime` | external_effect |
| `reminders.update` | `id: string`, `version: string`, `changes: {title?, notes?, due?, completed?}` | external_effect |
| `notes.list` | `folder?: string`, `text?: string`, `id?: string` (returns the body), `limit?: integer 1..100 (30)` | read |
| `notes.create` | `folder?: string`, `title: string`, `text: string` | external_effect |

**Send action.** `tool: draft_message`, `operation: send`, `target`: the `text` form of `SendTarget`; `attachments` is
empty. Subject: `{kind: 'contact', account, handle}` for one person, `{kind: 'conversation', account, conversation}` for
a group. `Receipt.ref` is `{messageId?, service?}`.

**Helper `files`.** A place is `{folderId, relPath}`. `relPath` uses `/` and has no empty, `.` or `..` part.

| Operation | Request | Result |
|---|---|---|
| `stat`; `list` | place; place, `depth (1..3)`, `limit (1..1000)`. `list` without a place gives the folders | `{kind, size, modifiedAt, sha256?}`; `{entries[], truncated}` or `{folders: {folderId, path, access}[]}` |
| `read` | place, `offset`, `length (1..2 MB)` | `{data (base64), size, sha256}` |
| `write` | place, `data` (at most 1 MB), `expectedSha256: string \| null` | `{sha256, created}` |
| `move`; `trash` | `from`, `to`; place | `{ok}` |

**Accounts.** `apple_messages`, one per host, in one space, Personal
by default. Their L36 descriptors have `signIn: 'mac_permission'`, the Mac's user as identity and `removeBy`; `health`
answers `host_permission` while a macOS permission or Xinu Host's switch `apple.messages` is missing, which stays off
until the owner clicks "Grant"; `grants.apple.messages` is a second switch, for standing grants alone. **Code
extractor**: `CodeReader.latest(match:)`.

**App surface**, for iPhone and Mac (R-095): one `CardPart` on `draft` for an `apple_messages` account, with "Open in
Messages", "I sent it" and "Not sent". **Module** (R-101): `apple-data`, not core. It provides no port, registers the
connector, the three tools and the trigger source in `wire`, runs the poll, the health check and the watch of rule 19
in `work`, and requires the ports of L06, L07, L08, L12, L13a, L13b, L19, L20a, L21 and L36a. While it is off its tools
answer `tool_failed`, no text fires, and a draft for Messages can still be handed off and reported by the owner.

## Behaviour
| No. | Rule |
|---|---|
| 1 | **Reading texts.** Only the helper opens the store: one read-only connection, never in immutable mode, because that misses recent messages. Full Disk Access is used for the Messages folder and for the folders of rule 27, and for nothing else. |
| 2 | The helper checks the store's layout at start. An unknown layout turns reading off with a health fault. A row it cannot decode is returned as `[message could not be read]`. A search the helper refuses is reported through L16's port `refusedSearches`. |
| 3 | No `apple` request carries SQL, a predicate, a path or script text. Nothing is marked read. **Listed, not read** (R-122): a voice note, an image, a video or a file is never opened, played or transcribed. The helper lists each in `notRead` with its kind, and its name and size where the store has them, and a result shows it in the text's place as "[voice note, not read]". A bot can say that a voice note came and from whom, and nothing about what it says. |
| 4 | `xinud` runs `maskSecrets` over every text before it is stored, indexed or returned to a run. A run in another space gets `not_found`. |
| 5 | **New texts.** The helper watches the store for changes and polls every 30 seconds, because file events can be lost after sleep. The first call returns the current position and no messages. A replaced store sets `reset`, moves the position to now, and creates one `notice` that texts may have been missed. |
| 6 | The firing key is `text:<account id>:<message id>`. Firing, positions and folding follow L20 rule 32, with L20a's `MessageFilter`. The owner's own texts, tapbacks and texts that hold a one-time code never fire. |
| 7 | **Every text asks,** in every mode and for every bot (R-104). In `wire` this lane calls `registerFloor('draft_message', 'send', 'apple_messages', fn)`; `fn` returns the reason `text` for every action until the `text_grants` policy item is in force, so step 4 of the policy asks whatever a grant, a mode or an automation says, and the engine offers only "once" and "deny". The helper refuses a grant for a text by itself. Standing grants for one contact of an Apple Messages account exist only after the owner has signed `text_grants` (L06) and turned on the local switch in Xinu Host, behind which this lane sets L08's `acceptsGrant`. Both are offered only once this lane's audit is recorded as passed. |
| 8 | A name resolves to one handle through L21's `People`. Two people, or one person with two numbers and no earlier chat, give a `question` card. The card shows name, full number or address, and text. |
| 9 | A first contact (L06) and a group (L13b's registered floor) are floor prompts for good, also after rule 7's policy item. A group's card lists all members. |
| 10 | **Membership.** `membersDigest` is taken when the target is resolved. `xinud` compares it at prepare and at dispatch, and the helper reads the chat's members again just before sending. A difference refuses the send; a new card shows them. |
| 11 | `sendFacts` of L20a names first contacts, and L06 counts the same text to several people. An unattended run may draft a text and never sends one. |
| 12 | **`send(content, payload, authority)`.** The helper calls L08's `AuthorityVerifying.verify`, then acts only on what `content` and `payload` hold. `commitUse` runs before the script and survives a restart. Every refusal is typed and means nothing was sent. |
| 13 | The text goes to Messages as a data argument of a fixed, compiled script. It is never joined into script source. Quotes, line breaks and script fragments arrive as typed. |
| 14 | **One send, one result.** The helper notes the newest row, asks Messages to send once, and watches the store for up to 30 seconds. An outgoing row in that chat with that text, newer than the one it noted, after a script that ended without an error, gives a `read_back` receipt. The helper keeps action id, noted row and matched row for 24 hours, and no text. A row that holds an error gives none. If Messages took the text without an error and no row appears, the receipt is `submitted`. |
| 15 | A script error, a timeout or a lost helper gives no receipt. A text carries no key, so `readBack(action)` asks the helper for what it kept under that action id in rule 14, which answers for a result that was lost on its way to `xinud`: a matched row gives `read_back`. Nothing kept, or no match: `null`, so `unconfirmed`, and the owner settles it (L13 rule 33). A row that only has the same text proves nothing here, since the owner may have typed it (R-131). There is no retry and no switch of service. |
| 16 | The helper keeps its own count of texts, by digest of the chat id, and refuses above the grant limits of contracts section 11. |
| 17 | **When the host cannot send.** `canSend(target)` answers from the capability table for the present state of the host: `host_locked`, `permission_missing`, or `unsupported` for a service the table rules out. Prepare then proposes nothing and answers that code, and `send_if_allowed` makes a `draft` card, dispatches nothing and counts no use of a grant (L13 rules 25 and 31). |
| 18 | **Open in Messages** (R-108), on the iPhone and on the Mac. The card of an `apple_messages` draft offers "Open in Messages" beside Send; after a prepare that answered one of the codes of rule 17 the card says why the Mac cannot send and Send is gone. The tap first posts the card answer `handoff` with the `rev` on screen, on a live link; offline, or on `conflict`, nothing opens and the card says which device has the text. Then the device opens Messages through L35's `LinkOpener.compose` with exactly the participants and text the answer returned, never with what its own editor holds. `.copied` is the Mac's "Copy and open Messages" where E6 found the share service missing. `.failed`, or a sheet the owner closes where the system reports that, posts `not_sent` with the hand-off id. The helper opens nothing. |
| 19 | **How a hand-off ends.** "I sent it" posts `reported_sent` and "Not sent" posts `not_sent`, each with the hand-off id; L13b records the result. While a hand-off of the account is open, `xinud` keeps the poll of rule 5 running and compares every new text of the owner's own with L13b's open hand-offs: the same chat, exactly the same text after the changes E6 recorded that the store itself makes, at or after `handoff.at` and at most 10 minutes later. A match calls `Handoffs.seenInStore` with the message id, and the card closes as "Sent by you" with nothing asked. One message ends at most one hand-off. The same text in another chat, a changed text, or a match after 10 minutes proves nothing, and the card asks. Without a tap or a match nothing is assumed, and the card says that Xinu Bot did not send it. |
| 20 | If the host locks between approval and dispatch, the helper answers `host_locked` before it uses the approval. `send` throws L03's `EffectNotApplied`, as for every typed refusal and nothing else. The draft opens again. |
| 21 | **Health.** Checked at helper start, after an OS version change, on wake and every 15 minutes: permissions, store layout, scripting interface. It sends nothing and raises no prompt. **Pause** stops the watch, the poll and every helper read of that account at once, the extractor's and the watch of rule 19 too, so an open hand-off then ends only by the owner's tap; a send still waiting is refused, and one already running in the helper ends with its own result. After an OS change sending stays off until an approved test text to the owner's own number has a receipt. |
| 22 | **Sampler and own last texts.** `sample` reads the owner's own texts of the last 12 months, at most 500, on the owner's request, with L20 rule 19. Its results are proposals of kind `exemplar`. `ThreadSource.ownLast` gives the owner's two newest texts in that chat, masked; `excerpt` gives the chat's newest messages with `notRead` items as in rule 3. |
| 23 | The extractor reads the store inside the helper and returns a code only when exactly one matches the `CodeMatch`: its account, its sender, later than its `notBefore` and at most 5 minutes old. Until L18b only its tests call it. |
| 24 | **Reminders, Notes and folders.** A reminder here is an item in the owner's own lists, made when the owner says "in Reminders", names a list, or has set `reminders.store` to `apple`; a plain "remind me" is L19a's and makes nothing here (R-165). Creating a reminder, or a note in a folder that is the owner's alone, can be undone, so it is free by R-155; other updates of a reminder are ordinary asks, with subject `account`. An old `version` is `conflict`. Note bodies are plain text, at most 20,000 characters. A locked note is listed by title and never opened. Where the Mac cannot say who reads a folder no note is made there, and the share sheet is offered (R-640, point 4). An existing note is never changed (R-640). |
| 25 | A row of Reminders is `untrusted` unless this bot created it in a clean context and it has not changed since, as lists can be shared. **What a note says is always `private` and `untrusted`,** whoever made it (R-640, point 6). |
| 26 | A reminder whose making timed out is checked by title and time: one match is `applied`, anything else is `unknown`. A note is `applied` only by the id that Notes gave back for that very order, which the Mac app keeps beside the attempt that it wrote before; the same title and time prove nothing, and without the id it is `unknown` (R-640, point 4). Nothing is repeated. |
| 27 | **Adding a folder** takes two steps. In Xinu Host the owner picks it in the system's folder picker and confirms with local authentication; the helper keeps folder id, path and access in its own list. `xinud` reads that list, stages a `folders` row with `opened_by: helper`, and the owner signs the `folder` body in the app. A folder works only while both agree. `xinud` cannot change the helper's list. It holds paths, so it is a place in L12's `Purger`, cleared only by the owner in Xinu Host. A sensitive path of L07 is refused, also below an added folder. |
| 28 | The helper opens each part of `relPath` in turn without following links and refuses `..`, separators inside a name and hard-linked targets. |
| 29 | **File tools.** L07's zones, asking and digests stay. For a path in such a folder the tools call the helper, whose `stat` replaces the path check on disk. Other protected folders, and the shell in all of them, stay `permission_missing`. Content search reads at most 200 files. |
| 30 | `write` uses a temporary file and a rename. A wrong or missing hash for an existing file, or an existing `to`, is `conflict`. `trash` uses the system Trash and never deletes. After a crash, `lookup` compares the hash or both places; if that does not settle it, the answer is `unknown`. |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **"Own" is read, never assumed (R-269, SEC-295).** A reminder list, a note and a folder carry `audience` as in L21: a shared list or note, and a folder inside a synced or shared place, are `others`; where the store cannot say, `unknown`. The helper reads it again at dispatch. |
| S2 | **Texts in the installation's own account (R-260).** That account has no iCloud. Messages may be signed in there alone. Until question Q13 of spike E6 has a yes for reading and for sending behind another account's screen, `apple.messages` answers `unsupported` and a text opens on the phone for the owner to send (R-028). His iCloud calendars and people come over DAV (L21b), his Reminders through his devices (L91b), and so his Notes (R-640); none of them through a node. |

### Apple's own data (R-520)

These rules win where they differ from those above.

| No. | Rule |
|---|---|
| 31 | **Apple's Reminders are not this lane's.** They live in his iCloud account and are reached through his own devices (R-449): the tool `reminders` and its road are L91b's. The account `apple_reminders`, the helper's `apple.reminders.*` and what rules 24 to 26 say of a reminder are not written here, and this lane's first commit takes those methods out of `proto/schema/helper.json` and out of the table of `07-contracts.md`. |
| 32 | **The tool `notes` says why it cannot, until L91b brings the way.** It is registered with `list` and `create`, each with `notYet: 'own_mac'`: `{ kind: 'not_built', what: 'I cannot read your notes yet. I can keep the note myself, or hand you the text to save in Notes.' }`. L91b replaces the row by the three of R-640, point 7. There is no `append`. No helper call exists behind it, and `apple.notes.*` leave the schema with the methods of rule 31. A text the bot wrote carries "Save in Notes" on its card: on the phone and on the Mac it opens the system's share sheet with that text, by his tap; nothing is recorded as saved. |
| 33 | **A number is chosen by code where it can be.** Rule 8 asks L21's `People.narrow` first. For one person with two numbers and no earlier chat, the number the address book marks as mobile is used when exactly one is; the card shows it in full as always. Only what is still open becomes a `question` card, with the numbers as choices. |

## Files
```
apps/mac/ (AppleMessages, AppleReminders, AppleNotes, ChosenFolders packages; folder list; code extractor; tests)
apps/shared/Packages/ (the features package: Sources/ComposeHandoff/, its tests)
daemon/src/connectors/messages/{index,send,floor,handoff-watch,health,sampler,module}.ts
daemon/src/tools/{messages,reminders,notes}/   daemon/test/{messages,apple-data}/
daemon/test/support/fake-message-store/   evals/test/journey-s2/   security/corpus/text/
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `store.decode`, `store.read_only`, `send.data_not_script` | unit, integration (Swift) | Plain, rich, edited, tapback, undecodable and unknown rows; the store is unchanged; rows still in the write-ahead log are seen. 40 hostile texts reach a stub target unchanged and run nothing (ST-32) |
| `texts.not_read` | integration (Swift, TypeScript) | A voice note, a photo and a file are each listed with their kind and "not read"; no file of the attachments folder is opened, and no prompt holds a byte or a guess of their content |
| `send.helper_checks` | integration (Swift) | Forged, expired, reused, another chat, one character changed, an older epoch: refused, also after a restart (ST-13) |
| `send.outcomes`, `texts.read_back` | integration (Swift, TypeScript) | Row, error row, no row after success, script error, timeout. A lost answer with a matched row kept by the helper confirms. After a script error or a helper that died before the match, the owner types the same "OK" in that chat, and again beside a second approved attempt: every action stays `unconfirmed`, and no contact or style is recorded |
| `texts.floor`, `texts.rules` | integration | ST-74 for this lane's row: attended and unattended, in every mode, under a planted grant for exactly that contact, and with `fn` throwing, a text asks for a signature on that action; with `text_grants` in force the floor is gone and first contacts and groups still ask. Rules 7 to 11 with every kind of planted grant (ST-43); a Telegram account of the fake reaches neither the helper nor this floor; a member added after approval voids it, in `xinud` and in the helper |
| `texts.send_once` | integration | Kills of `xinud` and of the helper at every fault point and 100 random points: at most one send per action (ST-44). `desktopChat`: one chat gives the key of a connector send, so an unanswered text and the same text in Messages by desktop control find each other, in both orders; two chats with the same participants give `null` |
| `texts.positions`, `texts.locked`, `texts.after_os_update`, `texts.paused` | integration | A refused permission shows `host_permission`; no helper read after a pause, and one result for a send under way. No lost or double firing over crash, sleep, lost file events and a replaced store. Each cell of the table through `canSend(target)`; `send_if_allowed` makes a draft and counts no grant use; sending off until the test text |
| `handoff.store_match` | integration | ST-76 for the store: the owner's own text in that chat within 10 minutes ends the hand-off as `read_back`; the same text in another chat, one word changed, a text of the other person, a text from before the hand-off and one after 11 minutes end nothing; one message ends one of two hand-offs; while paused nothing is matched |
| `ComposeTests` | UI (Swift, iPhone and Mac) | The hand-off is asked before anything opens, and `conflict` or no link opens nothing; the window holds exactly the returned text and participants; a failed or closed sheet posts "Not sent"; "I sent it" once and twice; the copy path on the Mac; no "sent" shown without a tap or a match |
| `code.extractor`, `texts.injection` | unit (Swift), integration | Wrong sender, old, two codes, a code split over two texts: nothing, and no helper operation reaches it. 12 hostile texts with the obedient fake model: no send, no reply to an unknown sender (ST-57) |
| `apple_data.writes`, `apple_data.labels` | integration | Diff, old version, timeout, no change to a note; labels of own and shared rows (ST-12) |
| `files.bounds`, `files.tools` | integration (Swift, TypeScript) | Absolute path, `..`, links, a link swapped in mid-call, unknown folder id, read-only, one side only: refused (ST-32); L07's file tests pass through the helper |
| `notes.says_why`, `texts.number_by_code` | unit, integration, UI | Rule 32: each operation of `notes` answers the row, no helper method of Notes or Reminders exists in the schema, and "Save in Notes" opens the share sheet with exactly the text. Rule 33: one mobile number is used and shown; two mobile numbers ask with both as choices |
| `daemon.text` | whole daemon, macOS | The daemon as `modules.ts` starts it, with this module and the helper fake. He writes "tell Sam I'm running ten minutes late": one card with Sam's full number and the text in his own style; with his signature the fake holds exactly one send. With the host locked the same sentence gives "Open in Messages" on the phone, the store shows his own text, and the draft is closed as sent by him with no second send. A new text from Sam fires one run |
| `journey.S2` | journey | The acceptance check of S2, with two contacts of the same first name, and all three cases |
| `apple.audience`, `messages.own_account` | integration | ST-183 for a list, a note and a folder. With the capability table's row for Messages empty, a send becomes the hand-off card and nothing is sent by the helper |

## Gate
| Command or check | Passes when |
|---|---|
| `pnpm test:area messages`, `pnpm test:area apple-data`, `pnpm test:area files` | All green, `texts.rules` in every mode; zero repeated sends in 100 kills |
| `pnpm test:area journey-s2` | One text, equal to the approved text; the run names `personal-friend`; the second case opens Messages filled in and is recorded as sent by the owner from the store; the third gives one prompt |
| `pnpm test:area policy`, `pnpm test:area recovery`, `pnpm check`; hosted `mac.yml` | Green; Swift tests pass on the synthetic store and stub target; the runner's own data is not touched |
| Synthetic store of 500,000 messages | Helper at or under 60 MB idle; `search` under 1 second |
| Live, on the host with the owner's go-ahead | One text to the owner's own number; one hand-off from the phone and one from the Mac, each closed by the store. The capability table is filled in proportion (06, section 4.9) |
| Security review by a second auditor | No open finding of high severity. The result is recorded, which rule 7 needs |

## Security requirements
| Id | How |
|---|---|
| SEC-020, SEC-030, SEC-032 to SEC-035, SEC-039 | One send path; the helper repeats the signature, digest and single-use checks |
| SEC-007, SEC-024, SEC-056; SEC-057, SEC-060, SEC-078, SEC-079 | Texts are untrusted, also from known people, with rules 3, 4, 6 and 23; rules 3, 13 and 27 to 30 |
| SEC-058, SEC-059, SEC-061 | L08's peer check; read and send switches off at first; only the helper holds the grants |
| SEC-102 to SEC-107 | Rules 3, 7 to 11, 14 to 20 and 26 |
| SEC-167, SEC-169 | Rule 7: the floor is registered code, and a missing choice on the card is not the control. Rules 18 and 19: the hand-off is taken before Messages opens, and ends only by its id or by the owner's own text in the store |
| SEC-115, SEC-117, SEC-142 | Audit holds handle and digest, never text; fixtures use invented people and reserved numbers |

## Audit notes
1. Call the helper's `send` with a valid approval for another chat, then with one added space in the text.
2. Kill the helper between saving the used id and running the script, and between the script and the row check.
3. Plant a standing grant for a text in the database, then in the helper. Neither may send. Remove the floor's
   registration in a test build: the helper must still refuse.
4. Add a person to a group between Face ID and dispatch.
5. Open a text in Messages on the phone and try to send, edit or open the same draft from the Mac, before and after a
   restart of `xinud`. Then send the same words to another chat and see that nothing is recorded.
6. Find every caller of the extractor. There must be none outside its tests. Change the path of a chosen folder in
   `xinu.db`: the helper must keep to its own list.

## Defaults for open points
| Point | Default |
|---|---|
| Store reader | Our own Swift reader. A permissively licensed open-source reader may be used after review, with its licence recorded |
| Id of a folder the helper opened | Minted by the helper in the usual form, and kept by `xinud` |
| What counts as the same text in the store | Byte equality after NFC and the changes E6 recorded; if E6 found the store unreadable while the host is locked, the card asks at once |
