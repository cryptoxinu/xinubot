# L25. Phone app, full

| | |
|---|---|
| Phase | 5 |
| Size | L25a: M. L25b: M. L25c: S |
| Needs | L25a: L09b, L12, L13a, L19a. L25b: L14, L17, L19b, L93, L25a. L25c: L24, L25a |
| Unblocks | L25a: L25b, L25c, L26. L25b: L35b. All: L33 |
| Branch | `lane/L25a-inbox-and-editors`; `lane/L25b-work-views`; `lane/L25c-optional-surfaces` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner can run the whole assistant from the phone or the Mac: act on everything that waits, correct what the bots
know and how they sound, change rules, see cost, read trackers and take over a browser tab. Every screen is built once
for both apps, works in light and dark, with large text and VoiceOver, and says plainly when the host cannot be reached.

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L25a, inbox and editors | 5 | L09b, L12, L13a, L19a | 1 to 28, 54 | group A | table A | list A |
| L25b, work views | 5 | L14, L17, L19b, L93, L25a | 29 to 43 | group B | table B | list B |
| L25c, optional surfaces | 5 | L24, L25a | 44 to 53 | group C | table C | list C |
| L25d, the real alarm; L25e, four health numbers; L25f, the phone's place for one question | 5 | `05-build-plan.md` | R-641; R-642; R-589 | `W18-plans-to-calls.md`, sections 3, 4 and 2 | in those rulings | in that brief |

L25c is built as every other slice (R-523): it is no longer left to a later wish, since L84a's share sheet is its
share extension and nothing of the plan is skipped. Its share extension is built first. Rules 1 to 5 describe all
screens; L25a builds them and L25b uses them. In L25a and L25b "the phone" and "Face ID" mean either app and its
sensor (R-095); L25c is the iPhone's alone.

## Read first
- `08-rulings.md`: all slices R-095, R-096, R-098, R-115 and R-126, with the registry and exceptions in "Interfaces" of
  L35. L25a R-005, R-016, R-020 to R-023, R-040 to R-043, R-050 to R-052, R-070, R-071, R-081, R-082, R-106, R-109,
  R-116, R-117, R-119, R-122, R-123. L25b R-015, R-053, R-054, R-062, R-084, R-120, R-125. L25c R-081 and the row "app
  group contents" of the table in section 11.
- `07-contracts.md`: L25a section 2 (`proposals`, `grants`, `policy_items`, `entities`), section 3, section 4 (`/inbox`,
  `/proposals`, `/policy`, `/grants`, `/memory`, `/entities`, `/home`, `/bots`, `/usage`, `/prices`, `/limits/raise`,
  `/audit`, `/health`), section 5, section 7 (`GrantBody`, `OwnerBody`), section 9 (error codes), section 10 (voices,
  audiences, `BOT.yaml`), section 11. L25b section 4 (`/trackers`, `/records`, `/tasks`, `/automations`, `/live`),
  section 10 (`automation.json`, trackers). L25c section 1 (message blocks), section 4 (`/push/register`, `/blobs`).
- `02-architecture.md` sections 3.4, 4.3, 7.4 to 7.6 and 11; `03-decisions.md` D22, D23, D33, D38.
- `04-security.md`: the SEC ids below and section 5.2 (link states). ST: L25a ST-15, ST-17, ST-45; L25b ST-26; L25c
  ST-02, ST-30. `06-verification.md` sections 1, 2 and 6 (row 5).
- "Interfaces" of L09 (card framework, `Surface`, `SigningRequest`, `Outbox`, `LinkState`, store, push). L25a: L11 (home
  routes, archive, removal, changed rights), L12, L13a, L06 (policy routes). L25b: L14 (`GET /tasks`), L17 ("Live
  view"), L19, L24 (routes, views, the approval of metrics, the list of changes).

## What is there already
Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| The shared packages of the apps are built: cards, features, kit, platform, protocol, security, store and sync. The phone's first app is built on them | `apps/shared/Packages/` | Every screen of this lane is a part of `XinuFeatures` drawn with `XinuKit`. No screen brings a control of its own |
| Bot-made screens are merged: a view is typed data, checked by code, and its live rows come from a source with a name out of a closed list | `daemon/src/views/`, `proto/schema/views.json` (R-401, R-411) | What a screen of this lane shows can also be asked for in the chat once its rows are a source. Rule 54 adds three: `usage`, `health`, `waiting` |
| A change of a rule is judged by code as stricter or looser, and a proposal of kind `rule` is built | `daemon/src/policy/loosens.ts`, `daemon/src/bots/proposals.ts` | A change asked for in the chat is that proposal: stricter is one tap, looser is the signed sheet of rules 14 and 15. The editor is the second way, not the only one |
| The staged change, its diff and the signed confirmation are built routes of the policy | `daemon/src/policy/routes.ts` | Rules 14 and 15 draw what those routes answer and hold no copy of a rule |
| The tools `weather` and `places` ask the phone where it is through the port `ownerPlace`: the way there and back is L25c's, the signature and the rounding are L25f's (R-589) | `daemon/src/gateway/place.ts`, `daemon/src/lookups/parts.ts` | Null means that the phone does not say, and the bot asks the owner near which place |
| The scheduler (L19a, L19b), memory (L12), voices (L13a), trackers (L24, L93), budgets (L14) and the browser (L17) are not merged | | The slices open after them, as the build plan says, and read their code then |

## What only the owner can give
| What | When | Without it |
|---|---|---|
| A real iPhone for the matrix of list C and for the VoiceOver pass | Gates of L25a and L25c | The gates are run on the simulator and say what was not checked |
| Whether a widget of a kept view may show the view's lead while previews are on (`CHANGES.md`, entry 297) | Before L25c | It shows the title and the avatar only. Recommended to leave it so: a lead can hold a sum or a name |
| Nothing else. No screen of this lane needs an account or a key | | |

## In scope
- **L25a.** Design tokens and screen states; the full inbox; memory review and search; people records; rules and grants,
  opened at one rule by "Change this rule"; voices with edit history; usage, pace, credit and limits; the bot editor
  with archive and removal; audit search; the full health screen with "Dates".
- **In the first version (R-589):** the owner's own picture for a bot (R-340), in a circle; its state is
  said by the ring around it and the word.
- **L25b.** Tracker tables and trip view; the full metrics table and its drafts; the automation editor; the task board;
  live-view polish and the list of open tabs. The tracker table, the trip view and the task board are drawn with the
  kit of `08-rulings.md`, section 27 (`table`, `timeline`, `board` of `XinuKit`, L90); this slice adds their own
  actions (edit with `rev`, Undo, "Changes", "Approve") and no drawing of its own.
- **L25c.** Live Activity for a running task, the next-trip widget, the small widget "who needs you", the widget of
  a kept view (R-420; drawn by L90b's `KitWidget`), the share extension, quick capture.

## Out of scope
| Not here | Owner |
|---|---|
| Pairing, roster, thread view, card framework, signing sheet, outbox, owner state, push sender and extension, `testflight.yml`, build expiry. The Mac's sidebar, windows, menus and menu-bar item | L09a, L09b: reuse, do not rebuild. L35, which places these screens and builds none |
| Card modules: digest, purge card, compose hand-off, re-pairing after a restore | L20b, L12, L23, L34 |
| The Connections screen: services, accounts, provider keys and consent. The signature sheets of a connector; trust screen; skill files; speech; the phone as a node | L36a. L28a; L28b; L27; L26; nobody |
| The memory sheet; the import sheet; the form for prices, the lines for pace and credit and the list "Dates" in plain form; the approval of metrics and the list of a record's changes | L12; L15; L09b; L24. This lane restyles or opens them and builds none again |
| Any daemon rule or route. The app shows and signs; the daemon decides | L06, L11 to L14, L17, L19, L24 |
| Watch, CarPlay, iPad layout; a medium widget but the one of a kept view (R-420); the surfaces of L25c on a Mac (exception `optional-surfaces` of L35) | not built |
| A task the owner taught: its screens (`docs/design/screens.html`, section 17 and Mac windows M7 and M8; `DESIGN.md` section 9, "A taught task"), reached from "Can do" on a bot's page, from "What it can do" in the chat and from the task's name in the line under the message that taught or changed it | the lane of branch `t3/taught-tasks`, which writes its rules |

## Interfaces
### Screens and their data
Every screen is a `Surface` of L09a in the shared packages, registered once for both apps with its `presentation`, and
uses no platform API outside the seams. It reads the local store, which L09a fills from events and these routes. No view
calls the network. No screen adds a route, a table or a signed body, and the lane has no daemon part.

| Screen | Slice | Read from | Kept fresh by | Changes through |
|---|---|---|---|---|
| Inbox | a | `GET /inbox` | `inbox.changed`, `card.*`, `approval.*` | the card's own actions |
| Memory review | a | `GET /proposals` | `proposal.created`, `proposal.resolved` | `POST /proposals/{id}/resolve` |
| Memory search | a | `GET /memory/search` (online only) | none | L12's memory sheet, restyled here: `POST /memory/forget`, its `undo`, and the `purge` surface |
| People | a | `GET /entities?space=&q=` | refetch on open | `POST /entities/{id}/merge`, `/split`, `/voice` |
| Rules and grants | a | `GET /policy` | `grant.changed`, `approval.resolved`, refetch on open | `POST /policy/pending`, then `/policy/confirm` (signed, also with a `GrantBody`); `POST /grants/{id}/revoke`. Provider entries and accounts are listed and open Connections (L36a), which alone changes them; this lane has no accounts screen |
| Roster order | a | the `roster` value of L09a's `OwnerStateStore` | `state.changed` | `PUT /state/{key}` with its revision: pinned bots and their order, and hidden bots. The roster is one list with no sections by space; a bot's space is said on its page and is a filter in search. On `conflict` it redraws from the stored value and says so |
| Voices | a | `GET /home/file`, `GET /home/history` under `owner/voices/` | `home.changed` | `POST /home/file`, `POST /home/revert` |
| Bot editor | a | `GET /bots/{slug}`, `GET /home/history` | `bot.changed`, `home.changed` | `POST /bots/{slug}/files`, `POST /home/revert`; `POST /bots/{slug}/archive`, `DELETE /bots/{slug}` |
| Usage and limits | a | `GET /usage` | `usage.recorded`, `budget.warning`, `budget.reached` | `POST /limits/raise` (signed); `POST /prices` (a price, credit loaded) |
| Audit; health | a | `GET /audit?after=&q=` (online only); `GET /health` | none; `health.changed`, `system.*`, `device.changed` | none; `POST /pause`, `POST /resume` (signed), `POST /devices/{id}/revoke` |
| Trackers | b | `GET /trackers/{space}/{slug}`, `GET /records/{id}/history` | `record.changed` | `POST /trackers/{space}/{slug}/records`, `POST /records/{id}/undo` |
| Automations | b | `GET /automations` | `automation.changed` | `PUT /automations/{bot}/{slug}`, `/state` (pause, disable), `/run`; `POST /automations/enable` (signed) |
| Task board | b | `GET /tasks` | `task.changed`, `run.state` | `POST /tasks/{id}/cancel` |
| Live view | b | `WS /computer/{id}` | `lease.changed` | the view of L54 |

**Where each screen is.** "You" has the eight places of `docs/design/DESIGN.md` section 10 and no others.

| Screen | Is found |
|---|---|
| People, voices, memory review and search, the import sheet | "Memory", from a bot's page or "…" in its chat |
| Standing rules, grants, what a bot may do | "May use" on the bot's page; for items, "Vault" |
| Automations and the task board | "Routines" |
| Trackers and the trip view | on the bot that keeps them, and in search |
| Audit search, health with "Dates" | "This Mac" |
| Usage, pace, credit and limits | "Models" |
| The bot editor with archive and removal | the bot's page, which also says its space |

### Swift types
```swift
enum ScreenState<Value: Sendable>: Sendable {       // offline: stored data, host not reachable
  case loading, ready(Value, asOf: Date), offline(Value, lastSeen: Date), empty(asOf: Date)
  case failed(XinuError, stored: Value?) }
struct PendingPolicyChange: Sendable { let pendingId, diffDigest: String; let diff: PolicyDiff; let policyVersion: Int }
protocol PolicyEditing: Sendable { func stage(_ change: PolicyChange) async throws -> PendingPolicyChange
  func confirm(_ pending: PendingPolicyChange) async throws }        // SigningRequest.owner, kind policy
// L25c
struct TaskActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable { var state: String; var stepsDone: Int; var stepsTotal: Int?; var asOf: Date }
  let runId, threadId, title: String }                               // set on the phone, never sent through a push
struct ShareEnvelope: Codable, Sendable { let id: UUID; let comment: String; let items: [SharedItem]
  let createdAt: Date }
enum SharedItem: Codable, Sendable { case text(String), link(URL), file(name: String, type: String, path: String) }
struct AskBotIntent: AppIntent { var bot: BotEntity?; var text: String? }     // requires an unlocked phone
```

**App group (L25c).** It holds only what the ruling on app group contents allows. Unpairing deletes all of it.

| Item | Written by | Protection | Content |
|---|---|---|---|
| Push key (Keychain group of L09b) | app | after first unlock | the agreement key; its public half seals envelopes |
| `share-outbox/<id>` | share extension | complete unless open | one sealed `ShareEnvelope`; the extension can write but the plain text is never on disk |
| `next-trip.json`, off by default | app | complete | the next segment: kind, start time and zone, place |
| `needs-you.json`, off by default | app | complete | for each thing that waits: the bot's name and look, and the kind of thing |

### Design tokens (`DesignTokens.swift`, extended here; no literal sizes or colours elsewhere)
The tokens are those of `docs/design/DESIGN.md`, sections 2 to 6. There is no accent colour. A state has a pose of the
avatar and a word.

## Behaviour
### L25a: all screens
1. A screen draws stored data within 300 ms of opening, then refreshes. It is never blank while data exists.
2. Offline shows stored data, the time the host was last heard from, and which state of `04-security.md` section 5.2
   applies. Controls that need the host are disabled with the reason beside them.
3. An edit carries a `clientOpId`; a repeat has one effect. `conflict` shows both versions and keeps the owner's text.
   Other errors show the plain message for their code. Retry appears only when `retryable` is true.
4. App lock, blank picture, link handling and "no remote content" are L09a's rules and hold on every new screen.
5. All signing goes through `SigningRequest`. A signed `policy`, `limit` or `automation` request is `now`, never queued.

### L25a: inbox and memory
| # | Rule |
|---|---|
| 6 | One list in this order of kinds: approvals, challenges, sign-ins, questions, drafts, digests, proposals, renewals, notices. Inside a kind what expires first comes first; there are no section heads. A block shows the bot with its avatar, the time left, the question and one line; the question says the kind. Automations on hold, budget notices and dates are `notice` cards that open the related screen. |
| 7 | A row offers only actions that need no reading: the first two options of a `question` with at most two, "Discard" on a draft, "Undo" on one inside its undo time, "Give up" on a challenge, "Dismiss" on a digest item, "Acknowledge" and "Undo" on a notice. Approvals and renewals open in full. Nothing answers more than one item. A swipe to the left answers "Not now" for that item on this device and leaves one line with "Undo" until the list is left. |
| 8 | Expired items move to "Recently expired". A draft offers "Reopen", which resolves target and voice again; an approval offers "Ask again" for 24 hours, which gives a new card. Both need a new signature: an old approval is never revived. Anything else opens the thread with a prepared request in the composer. A challenge in state `lost` says that the page is gone. |
| 9 | A proposal shows its target, line diff, source with date and origin. When `tainted` is true it says "Drawn from content you did not write" and names the source. The origin of a `home_edit` reads "Changed on disk". The most wanted come first, and one that lapsed after 30 days without use is gone from the list. |
| 10 | Accept and reject act on one item and are sent after a 10-second Undo. If the app closes first, the item stays open. What contracts section 4 marks **K** is signed instead and has no Undo: also a `skill` or `home_edit` that holds a script, and a `home_edit` that changes a rule, automation, bot or extension. A proposal with `contradicts`, edited or not, shows the fact in force beside it and asks "Replace it?" as a step of its own, which sets `confirmReplace`. A `fact` can be accepted for this bot or for its space. |
| 11 | The memory screen is L12's sheet with this lane's styling, opened from a bot's page and the chat's "…": origin, date, source, scope, a mark for sensitive facts, forget with undo, and the purge card. "Import" in "Memory" opens L15's sheet. |
| 12 | People: merge shows both records side by side, split lists the handles, and both name what will change. A voice can be pinned to a person or cleared. |

### L25a: rules and grants
The screens of rules 13 to 27 are built from the parts of `docs/design/DESIGN.md` section 9: a state is a card that
says it in words, a choice is a sentence with pills or three pills, a change is asked for in the chat where that
works. No screen is a list of labels with switches.

| # | Rule |
|---|---|
| 13 | The editor lists settings of things, text rules, bot modes (`read_only`, `ask`, `run_everything`), remembered refusals, grants, limits, provider entries, folders and accounts, each with its effect in words. The floor is listed and cannot be edited. **"Change this rule"**, on the usage screen, an approval card and a notice, opens the editor at the one rule the daemon named, with its present effect and the choices that exist for it; for a floor rule it says why there are none. Opening it changes nothing. |
| 14 | An edit is staged with `POST /policy/pending`. The app draws the diff the daemon returned, with old and new effect, never its own copy. A change that loosens a rule shows a symbol and the word "Loosens". Changes staged from disk appear here too. |
| 15 | Confirming signs `OwnerBody` of kind `policy`; a standing grant also needs its `GrantBody`, signed with the same Face ID on the same sheet. Without Face ID nothing is in force. If policy moved, the daemon answers `conflict` or `stale_policy`; the app fetches the new diff and asks again. A signature is never reused. |
| 16 | A grant shows tool, operation, subject, bot, space, uses left and end, with one sentence for `coversTainted` and another for `coversDisclosure`. **Only here** can the owner add a grant for a person as a whole, a site or a container host (R-106): one subject at a time, in words that state its reach ("covers every thread with this person"), both switches off at first. Revoking needs the device key only and is offered on every grant. Grants that are `suspended` or near their end are listed apart and go to the one `grant_renewal` sheet, with a tick for each and one signature. |

### L25a: voices and bots
| # | Rule |
|---|---|
| 17 | The card editor counts characters and blocks saving over the cap of contracts section 10. Features have their own fields. `audiences.yaml` is edited as a list and a map, never as raw text. |
| 18 | An exemplar is typed by the owner (`source: owner_written`) or accepted from an `exemplar` proposal. Pasted text asks "Did you write this?" and is not saved on "No". |
| 19 | Each voice shows how many exemplars the owner accepted, against the number of contracts section 11, and says what is still missing before a grant may send in that voice. While it has fewer than the number up to which more are offered, it opens the open `exemplar` batch, one voice at a time, where single texts can be dropped. |
| 20 | History lists commits with date, author (owner, or accepted proposal) and diff. Revert makes a new commit and shows its diff first. The same view serves voices, bots, profile and standing rules. |
| 21 | The bot editor shows counts against the caps for `SOUL.md` and for the `MEMORY.md` of each space. A save sends `baseCommit`. **Archive** needs no signature: it says that the bot leaves the list, its automations stop and its memory stays, and an "Archived" section offers "Bring back". **Remove** shows the counts of L11's rule 32 and "Keep what it knew for the other bots of this space", which starts on. The primary bot offers neither. "Use the stronger model" sets `model.primary` and first says what a day will cost. One line, "What it may send you by itself: rows, cards, notices", writes `attention.most`. Approvals and reminders the owner asked for always come. Saying so in the chat does the same. |
| 22 | A permission field of `BOT.yaml` follows rules 14 and 15 and is never a plain save. A change of `tools` or `mode` lists each automation of the bot with its new digest on the same sheet, ticked, and one signature covers those left ticked (L11, rule 33). One left out says that it will not run until it is approved. `primary` moves in one change. |

### L25a: usage, audit and health
| # | Rule |
|---|---|
| 23 | Usage shows money left under each limit, today and this month, split by bot, automation and provider, and the unattended share against its own ceiling. Integer micro-dollars are formatted at display time. Estimated rows say so. Each chart has a text table with the same numbers. The rule that asked most often this week is named with its count and "Change this rule". |
| 24 | Limits are marked from the notice level of contracts section 11. Beside each stands the pace, "At this week's pace: reached on the 19th", or "Not reached this month", and by how much calls in flight can pass it. The screen says which automations pause there: `low` at 80 percent, `normal` at 90, `high` at the limit. A changed limit shows old and new and signs kind `limit`. |
| 25 | Each provider shows its quota and reset time, or "Not reported"; the credit left, from what the owner entered as loaded, marked under 20 percent; or "No credit entered". A space whose bots have only one provider says so. A model or unit without a price is named, with a link to L09b's price form. Zero is a price the owner states. |
| 26 | Audit search reads pages from the daemon and stores none. A row shows time, kind, bot, target, rule and result. A purged row says "Content removed". The head check of L09b runs unchanged. |
| 27 | Health lists components and permissions with state, effect and next step, the row for automatic macOS restarts, and the paired devices with "Revoke". "This Mac" offers the setting "Connection" of R-353 by its three names, in words: "Automatic", "Our relay only" and "iroh's free relay only"; the line under the head names the way in use now, as in "Direct, 38 ms" or "Through our relay". Pause asks once; resume is signed. **"Dates"** draws `dates[]` in order of time: name, date, what stops on that day, and one button that opens the place to renew it. A date within 14 days is marked and stands first on the screen. |
| 28 | An empty screen says what will appear there and what makes it appear. It is never a blank page or a sample. |
| 54 | **Asked for, not looked for.** What these screens show can be asked of a bot. This slice registers three sources of R-411 over the daemon's own way of reading: `usage` (money by day, bot of the view's space and provider, with the limits and the pace of rule 24), `health` (the components with state and next step, in words) and `waiting` (how many things wait for him in the space, by kind and bot, never a body). "What did I spend this week" is then a `view` card that code fills and keeps current with no model request after it was composed. A wish to change something ("ask me before every mail", "set the month to 50 dollars") changes nothing by itself: it is a proposal of kind `rule` where L42 has one, and otherwise a `notice` whose action `open` opens the editor at that one rule, limit or grant, as "Change this rule" does. No bot has a tool that writes a rule, a limit or a grant. |

### L25b: trackers
29. The table pins its first column and sorts, filters and applies saved views to stored rows, also offline. Rows of
    `untrusted` or `imported` origin are labelled. Column types follow the schema.
30. An edit carries the row's `rev`. A stale one is refused with `conflict`: the app shows both values for each field
    and nothing is overwritten. "Changes" on a row opens L24's read-only list (its rule 33): time, who, field, before,
    after and the evidence, with Undo as its only action.
31. Undo restores the previous revision through `POST /records/{id}/undo` with `rev`. A `tracker_field` proposal opens
    from the row and shows its quote. **Company metrics:** this slice adds the full table, filtered by period and state,
    and the owner's adding and editing of rows in `draft`. "Approve" opens L24's card (its rule 32). A row that is
    `approved` is never edited in place: a correction is a new draft.
32. The trip view groups segments by trip in start order, each time in the segment's own zone with the zone's name. It
    marks gaps and lists cancelled segments last.

### L25b: automations and tasks
33. The list shows trigger in words, next time, last result, cost and priority. An automation on hold names every hold
    with its cause and what ends it: you (start it again), an account (its connection), budget, restore, failures (your
    signature), unread results (open it). A changed digest reads "Needs your approval".
34. The editor is the automation's own sentence with a pill for each field that is set (DESIGN.md section 9), as
    the screens of rules 13 to 27 are, and never a form of every field. "Change it in words" opens the bot's thread
    with the automation named, and what the bot answers is a new version by L19's `Automations.propose`.
    It covers every trigger, the gate script, delivery, tools, budget, priority, `missed`, `stopAfterResults`,
    end date and `tz`, where "wherever I am" writes `owner`. The budget starts from the offer of contracts section 11
    and shows how it was reached. Saving writes a new version with `PUT`, which does not run; the approved one goes on.
35. Enabling shows prompt or script in full, tools, trigger and budget. One sheet can hold several, such as those of a
    new bot or those a budget stopped, each with a tick; one `OwnerBody` of kind `automation` names the version and
    digest of each. A changed digest needs a new signature. Pausing needs none.
36. "Run now" appears only for an approved version without a hold. "Test the gate" is asked of the bot in its thread;
    the test runs without network on recorded input until the script is approved, and the result says so.
37. The task board groups by state and shows sender, receiver, title, lease and cost. It is read-only apart from "Stop",
    which cancels the task and its run after a confirmation. A child run opens its parent's thread.

### L25b: live view
38. L17's screen stays the base. This slice adds zoom and pan, a keyboard with the special keys of the protocol, a list
    of open tabs from `lease.changed`, and a countdown.
39. "Take control" sends `take_control`; `input` is sent only after a `control` message names the owner as holder. Two
    minutes before the end the app offers "Keep control", which sends `renew_control`. "Hand back" sends
    `release_control`.
40. Leaving the foreground covers the view and stops input at once. The session ends at its time unless the phone comes
    back; the app says so.
41. Frames and keystrokes stay in memory. Nothing of them is stored, logged or in a screenshot of the app switcher.
42. While frames are held back for a sign-in the view says "Hidden while signing in". A lost lease closes it, and a
    `challenge_lost` card explains that the page did not survive.
43. A tap made on a frame whose size differs from the newest one is dropped on the phone, not sent.

### L25c: optional surfaces
44. A surface is on from the moment he uses it, and there is no switch for it in settings: placing a widget, tapping
    "Follow", sharing to Xinu Bot. Before that the app group holds nothing of it but the public key that the share
    page seals to (`CHANGES.md`, entry 1346). Taking the widget away, "Stop
    following", and "Delete" or "Delete all" at what was shared, delete its data; the app asks the system which widgets are placed at
    each start and deletes the files of one that is gone.
45. A Live Activity starts on the phone when the owner taps "Follow" on a running task, never by push, so the title does
    not pass through Apple. The app registers its token with `kind: live_activity` and `runId`. L09b's sender pushes
    only `ContentState`: codes and numbers.
46. It updates on `needs_owner`, on a finished step (at most every 30 seconds) and at the end. It shows no message text,
    recipient or site and has no approve button; a tap opens the card. It is stale after 15 minutes and ends before the
    system's limit. The run does not depend on it.
47. The trip widget is privacy sensitive and shows a placeholder while the phone is locked. It says "as of" when its
    file is older than 6 hours. The small widget shows the bots that need the owner, or "Nothing needs you". A widget
    never shows content, only names and the kind of thing that waits: no count, no draft, no question, no sum.
    **The widget of a kept view** (R-420, kinds `view.small` and `view.medium`) is the one that is placed by the
    owner for one view, which got "Show in Widgets" in the menu of the view first: it shows the view's title and its bot's avatar, and nothing else while the phone is locked
    or previews are off for this device. Whether it may show the view's lead with previews on is the owner's to
    rule (`CHANGES.md`, entry 297); until then it does not. A tick on it is the owner's `record` (R-413).
48. The share extension never talks to the host, holds no signing key and cannot read the store. It seals one envelope
    to the push key's public half, says "Saved. Open the app to send it", and ends.
49. On the next unlock the app opens each envelope, shows it, and asks for bot and space. Nothing is sent without that
    tap. The message goes through the outbox with the envelope's id as `clientOpId`, so a crash gives one message.
50. The owner's comment is `typed`. Shared text, links and files are `attached`, so they are untrusted and the
    "remember" matcher skips them. The phone opens no link. Files over 50 MB are refused.
51. Envelopes expire after 48 hours with a notice in the app. At most 20 wait.
52. Quick capture opens the composer with bot and space always shown: the primary bot unless the owner names one, and
    that bot's default space. Neither is taken from another window or thread. The text waits there for the owner's tap.
53. Unpairing or a signed revocation deletes the app group's files, waiting envelopes, widgets and activities.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Screens for the new choices.** The space screen has the switch "This Mac only" with one sentence on what it turns off (R-266). A provider entry shows the date its terms were checked and a reminder after 12 months (R-262). Health shows the row "This Mac": account, volume, administrators (R-260). |
| S2 | **Words about deletion (R-267).** A purge confirmation lists what was removed here and what a purge cannot reach. No screen, notice or message says "deleted everywhere". |
| S3 | **Notices and the pasteboard (R-275).** Previews are a switch for each device and start off. The share extension, widgets and activities show the generic line while the phone is locked. The locked-device rehearsal ST-189 is repeated for the screens this lane adds. |

## Files
```
A  apps/shared/Packages/XinuDesign/ (tokens, state views, diff view)
   apps/shared/Packages/XinuFeatures/Sources/{Inbox,Roster,Memory,People,Policy,Voices,Bots,Usage,Audit,Health}/
B  apps/shared/Packages/XinuFeatures/Sources/{Trackers,Automations,Tasks,LiveView}/
C  apps/ios/{Widgets,ShareExtension}/   apps/ios/Packages/XinuShared/ (iPhone only)   evals/live/phone-matrix.md
All: apps/ios/UITests/, one file a screen, on L09a's scripted server; one line each in Registry/Registrations.swift
```

## Tests to write first
### Table A, slice L25a
| Test | Level | Proves |
|---|---|---|
| `InboxTests` | unit, UI | rule 6 order and expiry; each card kind appears, acts once and leaves the list; "Reopen" and "Ask again" give a new card and make no signed request by themselves |
| `PolicyConfirmTests` | UI | the signed digest is the daemon's; cancel, stale digest and expiry put nothing in force; never queued offline (ST-17, phone side) |
| `GrantListTests`, `ChangeThisRuleTests` | UI | both coverage sentences, off at first; a grant for a person, a site or a host is staged one at a time and its reach is stated; revoke without Face ID; a suspended grant cannot be used until signed. From usage, a card and a notice the editor opens at the named rule; a floor rule has no switch |
| `BotPermissionEditTests`, `BotArchiveTests` | UI | a permission edit stages a change and alters nothing in force; an automation left without a tick is not in the signed body. Archive and back without a signature; removal sends `keepKnowledge` as shown; neither for the primary bot |
| `ProposalDiffTests`, `VoiceHistoryTests` | UI | a tainted proposal names its source; Undo sends nothing; whatever is marked K is signed, a `home_edit` with a script included; an edited proposal with `contradicts` still asks; edit then revert is byte-identical |
| `EditConflictTests`, `RosterOrderTests` | UI | an old `baseCommit` shows both texts and loses neither; a roster change is drawn by a second client within a second, and two changes at once end with one order on both and a message on the loser |
| `UsageFormatTests`, `DatesTests` | unit, UI | micro-dollar sums; table equals chart; pause levels for each priority; pace, overrun, credit under 20 percent, none entered; dates in order, each with its button, one marked 14 days ahead |
| `AuditSearchTests` | UI | paging and search; nothing stored; a purged row; the head check still alerts (ST-45) |
| `LookAlikeTests` | UI | hostile bot, proposal, rule and tracker text never looks like the signing sheet (ST-15) |
| `ScreenStateSnapshotTests`, `AccessibilityAuditTests` | UI | every screen in all five states, light and dark, default and largest text, on iOS and through the harness on macOS; the system audit passes, also for the controls that lie on a bar of glass; every control has a label and a target of 44 points for touch, 24 for a pointer |
| `LocalOnlyTests`, `PurgeWordingTests`, `LockedSurfaceTests` | UI | The switch sends the unsigned on and the signed off; the purge sheet shows both lists and no forbidden sentence in any language; widgets, activities and the share sheet show nothing private on a locked device |
| `AskedForTests`, `sources.own_space` | UI, integration | Rule 54: each of the three sources answers what its screen shows, for the view's space only, and a row that changes sends one `view.changed`; a sentence that asks to loosen a rule gives the signed sheet, one that tightens it one tap, and one about a limit opens the editor at that limit; a scripted model finds no tool that writes any of them |
| `daemon.phone_full` | whole daemon | The daemon as `modules.ts` starts it, with seeded state and the client package of the apps as the caller: every route in "Screens and their data" answers data that fits the schema; an edit sent twice with one `clientOpId` has one effect; a staged change of a rule is in force only after the signed confirmation, and a stale one answers `conflict`; "what did I spend this week" gives a `view` whose numbers equal the usage screen's |

### Table B, slice L25b
| Test | Level | Proves |
|---|---|---|
| `TrackerEditTests`, `MetricTests` | UI | a stale `rev` is refused and shown; undo; the list of changes; a labelled untrusted row; sort and filter offline. A draft metric can be added and edited, an approved one cannot, and approval happens only in L24's form |
| `TripZoneTests` | unit | segments in two zones and across a clock change; gaps |
| `AutomationEditTests`, `HoldTests` | UI | saving runs nothing; enabling signs the daemon's digests, two automations with one signature; a version changed after display needs a new one. Two holds are both named, the end of one leaves the other, and no "Run now" is offered |
| `TaskBoardTests` | UI | states follow events; the board sends nothing but a cancel |
| `LiveViewTests` | UI | no input before the grant, after hand back, in the background or after the limit; renewal; a typed canary is stored nowhere; `challenge_lost` (ST-26, phone side) |
| `WorkViewStateTests` | UI | the state and accessibility checks of table A on the four new screens, on both platforms |
| `AutomationSentenceTests` | UI | Rule 34: the editor shows the sentence and one pill for each field that is set, on both platforms; a field nobody set is not drawn; "Change it in words" opens the thread with the automation named |
| `daemon.work_views` | whole daemon | The daemon as `modules.ts` starts it, with the client package as the caller: a tracker row edited with a stale `rev` is refused and both values come back; two automations are enabled with one signature and a third, changed after it was shown, is not; "Stop" on the board cancels the task and its run; a live view takes no input before the grant |

### Table C, slice L25c
| Test | Level | Proves |
|---|---|---|
| `ShareEnvelopeTests` | UI | the extension killed at each step gives one envelope or none; no plain text on disk (ST-30); nothing is sent before the tap; one message after a crash |
| `ActivityPayloadTests` | unit | an activity push holds only `ContentState` fields |
| `AppGroupTests` | UI | the container holds only the items of the table, and only for a surface in use: nothing before the first widget is placed, nothing after it was taken away; rule 53 by listing it (ST-02) |
| `daemon.share` | whole daemon | The daemon as `modules.ts` starts it: an envelope that the extension sealed is opened by the app, and one message arrives with the shared text as `attached` and `untrusted`; sent twice it is one message; an envelope 49 hours old is never sent |

## Gate
### List A, slice L25a
| Command or check | Where | Passes when |
|---|---|---|
| `mac.yml` | Pull request | table A and the UI tests of L09 green on the iOS 27 simulator; `swift test` of the shared packages and the harness green on macOS; every new registration is for both platforms; zero accessibility audit issues |
| Manual VoiceOver pass: inbox, approval, rules, voices | Local | every action can be completed without sight; result recorded |

### List B, slice L25b
| Command or check | Where | Passes when |
|---|---|---|
| `mac.yml` | Pull request | tables A and B green on both platforms as in list A, zero accessibility audit issues |
| On the phone: renew control once in a live view, edit one tracker row, enable two automations with one signature | Local | pass recorded |

### List C, slice L25c
`mac.yml` (pull request) green with table C, and this matrix on a real phone (local), with each kind of push:

| Host reachable by | App state | Passes when |
|---|---|---|
| Wi-Fi, then mobile data | foreground, background, force-quit, locked, Low Power Mode, Focus | the alert is delivered unless the system holds it, and its delay is recorded, not gated; a tap opens the exact card after Face ID; no duplicate |
| No network; host quiet past the expected time (test clock) | locked; background | opening shows "This phone is offline" or "Your Mac has been quiet since [time]" (R-359); one local notice, removed on next contact |

### List D, slice L25d

On the owner's own iPhone, with the signed app, a second device of the same owner beside it, and notices allowed. No test can
show these: only iOS itself sounds an alarm. Each step has its own reminder a few minutes ahead, made in a talk.

1. **The question.** Say "Remind me to drink water in 5 minutes, with a real alarm". The iPhone asks once whether Xinu Bot may
   set alarms, and allowing it makes the page "This iPhone" name the alarm as set. A reminder without that word asks nothing.
2. **Silent mode.** Lock the iPhone, switch silent mode and a Focus on. The alarm sounds at the minute that was shown, over
   the locked screen. The second device shows the reminder without a sound.
3. **The buttons.** On one alarm press Stop: the sound ends, and nothing follows a minute later. On another press "In 10
   minutes": it comes again after ten. On a third press neither and say "Done" on the second device while it sounds: note
   whether the sound ends by itself and after how long, as Apple promises no time for that push.
4. **The permission taken back.** Set one, close the app, and switch alarms off for Xinu Bot in the Settings of the iPhone.
   At the time the usual reminder comes on both devices or, at the latest a minute after, on this one. Never nothing.
5. **The app gone.** Set one and swipe the app away: the alarm sounds all the same. Set another, swipe the app away, and move
   the reminder on the second device by ten minutes: note whether the old alarm still sounds, and that the new time does.

A step is passed only when something sounded each time that a reminder was due. What was noted in 3 and 5 decides whether the
line under an alarm has to say more about opening the app.

## Security requirements
| Id | Slice | How |
|---|---|---|
| SEC-002, SEC-033, SEC-035, SEC-041 | a, b | Show the daemon's diff, then sign with the approval key and Face ID, or Touch ID on a Mac; grant scope in full |
| SEC-005, SEC-126, SEC-162 | a, c | Revoke from the health screen; protected store; the wipe covers the app group; roster order goes only through `OwnerStateStore` |
| SEC-036 to SEC-039 | a, c | Approvals only on L09a's sheet; no bulk approve; none in an activity, widget or notification |
| SEC-045, SEC-048, SEC-071, SEC-120, SEC-175 | a, b | Full text before enabling, each digest signed; every hold with its cause; limits signed, pauses explained; live-view limits, renewal, no recording, owner-only input |
| SEC-178 | a | The rule that asked most often, with "Change this rule" |
| SEC-091, SEC-097 to SEC-099 | a, c | Tainted proposals named; exemplars only from owner text; shared content marked `attached` |
| SEC-109, SEC-115, SEC-116, SEC-118, SEC-142 | a, c | No remote content; activity pushes hold codes and numbers only; audit search is read-only and the head check stays; synthetic fixtures and screenshots |

## Audit notes
1. Put a policy change in force without a fresh signature: replay, stale digest, disk edit, bot editor, automation save.
2. Look for private text outside the protected store: widget, activity, envelope, logs, previews.
3. Hold live-view control, then background the app, revoke the device and let the time run out. Kill the app between
   opening an envelope and the outbox write. Edit one row, file and automation from two devices at once.

## Defaults for open points
| Point | Default |
|---|---|
| Home on the iPhone (the Mac's sidebar is L35's) | The roster, with the sheet "You" for everything else and no tab bar |
| Charts; icons; diff view; sealing of envelopes | Swift Charts, daily bars for 30 days; SF Symbols; by line with word highlights, 500 lines, then "Open full text"; the scheme of L09b's push body, with its own `info` string |
