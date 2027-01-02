# Xinu Bot architecture

Status: design, version 3 (2026-12-23). Decisions and their evidence are in `03-decisions.md`; this file says what gets
built. Exact table, route and error names are in `07-contracts.md`. A default number quoted here is for the reader: its
value is set in `07-contracts.md`, section 11, and nowhere else.

## 1. One paragraph

Xinu Bot is one small always-on daemon on the owner's host Mac that owns everything: the conversation log, the agent
loop, the tools, the rules, the memory and the schedule. A signed Mac app holds the macOS permissions and does the
things only a signed app may do. A real Chrome with a profile of its own for each space is started when a task needs a
browser and closed when it does not. The iPhone app and the Mac app are clients of the daemon over the owner's private
network. Any model can drive a bot, either through an API key in the daemon's own loop or through a vendor's own
unmodified runtime running as a child process. No part of Xinu Bot runs in anyone's cloud. All of this is one
installation, with one owner; a second person gets a second installation and never a place in this one (section 16).

Data does leave the host. These are all the outside parties that receive some:

| Party | What it receives |
|---|---|
| Model providers | The context of each model request, limited to the providers that every contributing space allows. One that trains on what it receives, or may, gets nothing of a personal or work space |
| Search providers on the space's list | Search queries, cut to 200 characters |
| Page-reading providers on the space's list | The addresses of the pages to read, which the sites behind them see too |
| Connected accounts and visited sites | Mail, messages, calendar changes, form entries and connector calls made for the owner |
| The push service | Encrypted previews and the time of each alert |
| The backup destination, if the owner picks a remote one | Encrypted backup sets and an encrypted copy of the ledger of section 4.1 |
| Whoever runs a relay: the owner's platform (Railway), or iroh's maker for the free one | Addresses of the devices and the host, their public keys, times and amounts, never content (R-357) |

## 2. Design rules

These are the rules every lane is judged against. They come from the failures found in the products studied.

1. **Few hops.** Phone, daemon, model. The loop and the tools live in the same process, so a tool call is a function
   call, not a queue.
2. **One authority.** One process writes one database. Every message, run, approval, cost and memory change is a row
   with a sequence number. Clients render from the log and resume by cursor.
3. **Silence is never ambiguous.** Long work emits progress events. A stream that is quiet is dead, and every client and
   loop has one reconnect policy.
4. **Nothing consequential happens twice.** Every side effect has an id written before it is attempted. After a crash
   the daemon reconciles or asks; it never blindly retries a send or a write that timed out.
5. **Idle costs nothing.** No model call without a trigger. No browser without a lease. No virtual machine without a
   lease or the owner's own tap. Scheduled checks are plain code until something needs a model.
6. **The prefix is frozen.** Tools, harness rules, owner profile, bot identity and bot memory are built once per session
   in a fixed order and stay byte-identical so the provider cache holds. Everything that changes rides on the newest
   message.
7. **The model never holds authority or secrets.** Rules are enforced in code. Passwords, card numbers, tokens and
   one-time codes never enter a prompt: what the owner gives is kept in the vault (section 9.1), and code puts a
   value where it belongs. Text from the web, mail, messages or other bots is data and can never grant a permission.
8. **Owner-readable state.** Identity, style, memory and skills are Markdown files under git. The owner can read, edit
   and revert them without the app.
9. **Borrow ideas, own the core.** Small permissively licensed libraries are used behind interfaces. No fork of a large
   fast-moving agent product.
10. **Clean room.** Nothing is copied from any proprietary product or from reconstructions of one. Builders do not open
    those sources.
11. **Free inside a balance.** The owner says once what a bot may do and spend, and the bot then works without asking.
    Safety comes from limits that code counts and from keeping things on the owner's side, not from asking often. A
    question is for going beyond what was signed.

## 3. Components

```
                         iPhone app, Mac app (SwiftUI)           other client: xinu CLI
                              |  WebSocket events + HTTPS, device-key auth
                              |  over the link: iroh, direct or through a relay (R-350) -> xinu-link
                              v
+--------------------------------------------------------------------------------------------------+
| xinud  (TypeScript on Node LTS, one process, started by the helper, inside the signed app bundle)|
|                                                                                                  |
|  gateway        store            run engine         policy engine        scheduler               |
|  (HTTP + WS,    (SQLite WAL,     (queue, leases,    (rules, grants,      (triggers, script jobs, |
|   pairing,       event log,       dispatch,          approvals, labels,   catch-up, auto-pause)  |
|   resume)        blobs)           budgets)           audit)                                      |
|                                                                                                  |
|  agent runtime interface  ---------------------------------------------+                         |
|    native lane: own loop on a provider library (API keys, local models) |   memory               |
|    runtime lane: ACP client driving vendor runtimes as child processes  |   (files + SQLite,     |
|                                                                         |    recall, voices)     |
|  tool registry (core tools always loaded, the rest deferred) -----------+                        |
|    message/cards  files  shell  web  browser  memory  bots  tasks  schedule  trackers            |
|    mail  calendar  slack  messages  contacts  sign-in  computer  skills  mcp                     |
|                                                                                                  |
|  MCP server (Xinu's tools for runtime-lane children)     MCP client (connectors, deferred)       |
|  filtering proxy: the only way out for the browser, page fetches and every child                 |
+-------+----------------------+---------------------------+--------------------------+------------+
        | private socket        | CDP over a pipe           | sandboxed child          | HTTPS
        | pair                  | (no TCP debug port)       | processes                |
        v                      v                           v                          v
  Xinu Host helper         Chrome, one instance and   shell jobs, skills'        model providers,
  (Swift, holds TCC)       profile per space (on      scripts, Linux             search APIs, mail and
  apple.*  files  desktop  demand, tab leases,        container (later tier)     Slack APIs, APNs
  cred.*   system.*        watchdog)

  Optional nodes (later): the same helper on another Mac, dialling in to xinud on a connection of its own
  The bot's Mac (Phases 5, 6): a macOS guest run by xinu-vm inside Xinu Host; its one link ends at the filtering proxy
```

### 3.1 xinud, the daemon

- TypeScript on the current Node LTS, shipped inside the signed Mac app bundle. The helper starts it, hands it one end
  of a private socket pair, and restarts it if it exits (decision D18). After five starts in ten minutes the helper
  leaves it down and notifies the owner. The default packaging is the Node runtime plus one bundled script; a single
  executable replaces it only if spike E6 shows that feature is ready. The daemon holds **no** macOS privacy permissions
  itself.
- Listens on `127.0.0.1` only. Every request is authenticated even on loopback, because other accounts on a shared Mac
  can reach loopback ports. Only pairing, the greeting that proves the daemon's identity, and incoming webhooks (which
  carry their own secret) work without a device key. The phone pins the daemon's identity key at pairing, so another
  account that grabs the port while the daemon is down cannot pose as it.
- Single writer to `xinu.db` (SQLite, WAL). Blobs are content-addressed files. Model adapters load on first use and the
  catalogue refresh is off the start-up path.
- **One way to start and stop** (R-101). `main.ts` builds the daemon from one list of modules, in fixed steps: check the
  environment, reach the helper, finish a restore, open and migrate the store once, let each module hand over its parts,
  reconcile the core from local data, listen. Only then do the other modules repair their own rows and begin, spread
  over the first minute and shown as "starting". A module that throws or hangs there is switched off by name and tried
  again later, so one broken connection never keeps the assistant from answering. A stop is a courtesy: nothing depends
  on it having happened.

### 3.2 Xinu Host, the signed app on the host

- One Developer ID signed app, `Xinu Host.app`, at a fixed path in `/Applications`. It is not the chat app (3.4). It is
  the single identity that holds every macOS grant: Accessibility, Screen Recording, Automation per target app,
  Contacts, Calendars, Reminders, and Full Disk Access, which it uses only to read the Messages store.
- A menu-bar item shows health, pause and the pairing QR code. launchd starts the helper as part of the app. The helper
  starts the daemon as a child with privacy-grant responsibility disclaimed and serves typed JSON-RPC to it over a
  private socket pair that no other process can reach (decision D18 gives the fallback). Requests are typed operations,
  never script text from a model.
- Namespaces, each with one switch, turned on by the "Grant" click that raises the system's own prompt, and each
  reported in a permission health check:
  - `apple.*`: Messages (read and send), Calendar and Reminders (EventKit), Contacts (read). Notes are read on the owner's
    own Mac (R-640).
  - `files`: the folders the owner chose. A request is a folder id and a relative path; the helper resolves the path
    inside that folder, and a model never supplies an absolute path.
  - `desktop.*`: observe (accessibility tree, screenshot), act (click, type, key, scroll, drag, set value), apps and
    windows, agent cursor overlay, takeover detection, stop.
  - `cred.*`: the credential broker (section 9).
  - `docs.*`: work on the files of one file job (section 10), in a worker without network: drawing pages, reading and
    recognising text, rebuilding a PDF from pictures, making a PDF from HTML. It reaches only the job's own folder.
  - `system.*`: session state (locked, on console, display), keep-awake assertion, permission health, notifications, and
    named secrets.
- **The helper checks for itself.** At pairing it stores the phone's approval public key, after local authentication.
  Before it releases a credential or sends a text it is given the action's full content, recomputes the digest, and acts
  only on what that content says. It checks the signed authority (section 8): key, signature, epoch, expiry and digest,
  and that an approval was not used before. For a grant it also checks that tool, operation and subject match, the
  number of uses, and that it was issued at most 30 days ago.

### 3.3 The browser service

- Real Google Chrome in visible mode, with **one profile folder and one Chrome instance per space**, so a Work cookie is
  never present in a Personal page. At launch a space has one account per site. Public browsing uses an empty browser
  context without the space's cookies. A site the owner is signed in to is a connection with its own identity check, and
  nothing is read there before the identity is known (R-121). Each instance is started by xinud when the first lease for
  its space is taken, and driven over a CDP **pipe**, never a TCP debugging port.
- Pages are observed as compact accessibility snapshots with short element references; screenshots are the fallback.
  References are valid only for the snapshot they came from, so the tool contract is "snapshot, then act"; an action on
  a stale reference fails cleanly and the bot takes a new snapshot.
- **Tab governor.** A tab is leased to a run. There is a cap per run (3) and a cap in total (8), counted across both
  instances. Pop-ups and new targets count against both, and one over the limit is closed. A lease ends when the run
  ends or after 5 idle minutes, and its tab closes.
- **Life cycle.** An instance is `active` while it has leases, in `grace` for two minutes after its last use, and then
  `stopped`. A pinned tab keeps its lease. When memory passes a set limit the watchdog stops Chrome at once. After a
  restart all references are stale, a page is reopened only by its address, and no form is submitted again.
- **Challenge handling.** Bot walls and CAPTCHAs are detected by page signals. The run waits in state `needs_owner`, the
  phone gets a card with a live view of that tab, the owner solves it, the run resumes. The tab is pinned for up to 24
  hours, and at most two are pinned at a time. If a restart loses the tab, the card says so. The agent never tries to
  solve or evade a challenge. The browser is the computer of the view (section 10): the owner takes control with
  one Face ID and keeps it until "I'm done"; control is separate from the tab's lease.
- **One way out.** Chrome is started with a filtering proxy inside `xinud` as its only route, with QUIC off and WebRTC
  limited to the proxy. The proxy resolves names itself, refuses private and loopback addresses, keeps the egress log,
  and needs a per-launch credential, so other accounts cannot use it. The same filter serves page fetches, connector
  children, vendor runtimes, the container tier and the bot's Mac, which have no other route. A local model
  endpoint is an explicit entry on the allow list. Spike E3 and the security tests prove that a page has no other route.
- **A new Chrome version** gets a five-second check at its first launch. If it fails the browser is off, health says
  why, and the web ladder ends one rung earlier.

### 3.4 Clients

- **The way to the host** is built into both apps (R-350 to R-362): an encrypted connection between two pinned keys, direct
  when the networks allow it, else through the owner's relay or the maker's free one. On the host the sandboxed program
  `xinu-link` takes it and hands each request to the daemon's Unix socket. "Connection" in both apps and in Xinu Host's menu
  shows the way in use and holds the switch between the relays.
- **Two native apps, one set of packages.** Xinu Bot for iPhone (SwiftUI, iOS 27) and Xinu Bot for Mac (SwiftUI, macOS
  27) are built from `apps/shared/Packages/`: protocol, store, sync, cards and every screen. Each app adds its shell and
  its side of five seams: keys, the store's location, notices, link opening and the session lock. Both show the roster,
  threads, cards (section 5), the inbox, the editors, usage, the live browser view and one "Set up" screen (section 15),
  and keep an offline outbox. The local database (GRDB) is the source of truth for the UI and mirrors the server log.
- **The Mac app** has a sidebar window, a menu-bar item with what needs the owner, a quick question from a global
  shortcut, several windows and full keyboard use. It is sandboxed, asks for no control of the Mac and holds no
  provider or account secret. It is not Xinu Host (3.2) and runs on any Mac the owner uses, the host included.
- **The same state everywhere.** Read marks, unsent text and roster order live in one daemon table outside the event log
  and reach the other app by a live frame, within a second when it is open. The first answer to a card wins and the
  other app says who answered and when. A message sent from the composer names the revision of the text it came from,
  and only that revision is cleared, so newer text typed on the other device stays (R-112).
- **Push.** The daemon sends to Apple's push service directly. Bodies are encrypted, and an extension in the app
  decrypts them. Push is a hint: the inbox is right within two seconds of reconnecting whether or not one arrived. Push
  goes to phones. A Mac shows local notices while its app runs, and both withdraw a notice when its card is handled
  elsewhere.
- **Two keys.** Each app holds a device key, which signs every request, and may hold an approval key, which needs Face
  ID on the phone or Touch ID on a Mac. A Mac that also runs Xinu Host holds none unless the owner signs that choice on
  another device. The approval key signs decisions that permit something, limits, grants, purges and every change on the
  floor list of section 8.
- **Pairing.** Xinu Host shows a code that lasts five minutes and is held in memory only. The phone claims it with its
  public keys, both screens show six digits, and the owner confirms the match on both; until then no key is active and
  the phone is told that pairing is pending. The device is then enrolled until it is revoked, which closes its live
  connections within five seconds. A Mac pairs by showing a code that the phone scans and signs, or at Xinu Host with
  six digits when no phone is paired yet. Any device that can approve enrols another from anywhere, and every other
  device is told (R-333). An offer is signed with its own times and used once. Every approval key has an
  id for good, and enrolling, replacing, dropping and revoking name it (R-111).
- **xinu CLI:** the same protocol in a terminal. It is the builders' test client and the owner's fallback. It can chat,
  read, deny, revoke a device, pause, stop and diagnose. It can never approve.

## 4. Data and protocol

### 4.1 On disk (host)

```
<the installation's encrypted volume>/XinuBot/      (R-260; in the installation's own account, never the start disk)
  xinu.db                 SQLite: everything in 4.2, the audit log included
  blobs/                  content-addressed attachments and artefacts
  home/                   a git repository, committed after every change
    owner/                PROFILE.md, STANDING.md, voices/, audiences.yaml
    spaces/<space>/       SPACE.md, accounts.yaml, providers.yaml, notes/, trackers/ (schemas only; rows live in xinu.db),
                          wiki/ (WIKI.md, its conventions; the pages are rows in xinu.db)
    bots/<bot>/           BOT.yaml, SOUL.md, memory/<space>/MEMORY.md, notes/, corrections.md, journal/, skills/,
                          automations/
    skills/               shared skills (SKILL.md folders)
    rules/                rules.yaml, grants.yaml (a readable copy of policy)
  extensions/<id>/<digest>/  installed extensions
  quarantine/             downloads
  ledger/                 revocations.jsonl: purges and device revocations
  workspaces/<run>/       scratch for a run, swept after the run is archived
  profiles/<space>/       one browser profile per space
  runtimes/  vm/<space>/  vendor runtime state; the disk and the copies of the bot's Mac (section 10)
  logs/                   egress.jsonl, automations/ (readable run logs)
```

The workspace is the one path in this folder that tools may touch; the rest is on the sensitive path list. A download
lands in quarantine and is data, not something to run. No secret lies here in the clear. Provider keys and connector tokens
live in the macOS data-protection Keychain in an access group only the signed app can read. What the owner gave the
vault lies in `xinu.db` and `blobs/` as sealed envelopes, which nothing in this folder opens (section 9.1). For a hosted installation the record of section 16 names
the volume this folder is on.

A change made to `home/` outside the app is shown as a diff card and takes effect when the owner accepts it. The commit
then carries origin `owner`.

**The backup set.** A nightly job writes an encrypted set to a destination the owner chooses: the database taken with
SQLite's snapshot method, the `home/` repository at the commit recorded in that snapshot, the blobs it refers to, and a
manifest of digests. Keys, browser profiles, workspaces and caches are not in it. Section 15 describes a restore.

**The ledger outside the snapshot.** A restore must not bring back what the owner purged or a device they revoked. The
ledger file records every purge (ids and salted digests, never content), every device revocation, every approval key
dropped or replaced, every deletion seen at Telegram, and every forget and its undo by id. An encrypted copy goes to the
backup destination on its own after each change, each app keeps the ids it has seen, and a restore applies the ledger
before the daemon accepts a connection.

### 4.2 Tables (xinu.db)

| Group | Tables | Invariants |
|---|---|---|
| Devices | `devices`, `push_tokens`, `client_ops` | One owner for each installation, and no row names a person (R-240). A device is a set of public keys, a role and a state. Pairing codes live in memory only. |
| Conversation | `threads`, `sessions`, `events`, `messages`, `cards`, `blobs` | `events` is append-only with a global `seq` and a per-thread `tseq`. A thread has one space for life. A client message is unique on (`device_id`, `client_op_id`). |
| Runs | `runs`, `steps`, `leases` | One active run per thread. A run has a root id, parent, bot, purpose, state, deadline, budget and a lease generation. An expired worker cannot commit. |
| Effects | `actions`, `approvals`, `drafts`, `contacts_sent` | An action has an immutable id, a content digest, a target and a state (below). An approval is bound to one digest, single use, with an expiry. A draft becomes an action only when it is prepared. |
| Cost | `usage`, `reservations`, `prices` | Every attempt at a provider request is a row keyed by bot, run, source (`owner`, `automation`, `bot`) and automation id. Worst-case cost is reserved before dispatch. |
| Memory | `facts`, `entities`, `chunks`, `vectors`, `recall_fts`, `messages_fts`, `proposals`, `tombstones`, `memory_audit`, `style_events`, `recall_log` | Every row has an `origin` (`owner`, `agent`, `untrusted`, `imported`, `system`) and labels set by the pipeline, never by a model. No job deletes on its own judgement; only an owner's purge removes content. |
| Channels | `telegram_messages` | Received Telegram text, kept 90 days; a row goes when the message goes at the service. Every other channel is read live. |
| Work | `tasks`, `automations`, `occurrences`, `deliveries`, `collections`, `records`, `record_history` | An occurrence has a unique id per trigger firing, so a firing runs at most once. A delivery has a unique key, so a result is shown once. |
| Policy | `grants`, `denials`, `policy_log`, `audit_log` | Standing grants and remembered refusals, keyed by action and subject. `audit_log` is append-only and hash-chained. |

**Action states.** A `proposed` action becomes `approved`, `refused`, `expired` or `superseded`. An approved action is
`dispatched`, or it expires or is superseded. A dispatched action ends `confirmed` or `failed`, or is `unconfirmed`
until a look-up or the owner settles it. The row records what authorised it (the policy, a grant or an approval) and how
good its receipt is: `submitted` (the service took it) or `read_back` (it was found there afterwards). Either counts as
confirmed. An inconclusive send is never sent again.

**The dispatch transaction.** Every external effect goes through one function. In a single transaction it checks the
pause flag and the lease, looks for an earlier copy, verifies and uses up the authority, reserves the cost, moves the
action to `dispatched` with its idempotency key, writes the audit row and appends the event. If any part fails, nothing
happens. Only after the commit does it call the outside service. A second transaction records the receipt, the audit row
and the usage. A late or repeated result is ignored and logged. So no pause, crash or full disk can leave an effect
without a record.

**One intent, one send** (R-102). An action carries the id of what the owner or an automation wanted, such as one reply
to this mail. The id survives draft revisions, retries and later runs. While an earlier send to the same target with the
same intent or the same text is unresolved, a second one is refused and the card offers "Check again" or a signed "Send
anyway". If the earlier one was confirmed within 24 hours, it is a floor prompt. Transports and libraries never retry a
send.

**Checked again at dispatch** (R-103). An action that the policy or a grant allowed goes through steps 1 to 7 of section
8 once more in this transaction, under the rules of that moment. A stricter answer puts it back to ask. A signed
approval is stopped only by a block.

**Undo** (R-107). What the owner sends from a card is dispatched when the undo time ends, 10 seconds by default. Undo
supersedes the action and reopens the draft. A crash in that time leaves an approved action that waits for the owner.
What an automation sends by itself has no undo time.

**What was signed is what goes out** (R-105). A mail is frozen with its attachments and submitted in that form; a draft
kept at the provider is never what is sent. Signed work also names the binding of its account, so it is void when a
later sign-in may be another person.

**Who dispatches.** An effect inside a run is dispatched under the run's lease. The owner often presses Send on a card
after the run has ended or while it waits, so the engine then dispatches under a lease on the action itself. A waiting
run gets the result as an input event and never dispatches that action too.

**The audit log** is a table so that it can be part of that transaction. Each row's hash covers the previous hash and a
salted digest of the row's body, not the body itself. A purge can therefore remove a body and the chain still checks.
The phone stores the latest hash, which exposes a rewritten history.

### 4.3 The protocol

- Defined once as a schema in `proto/`, from which the TypeScript and Swift types and an inventory of every name are
  generated. CI fails when generated code is stale or the inventory differs from `07-contracts.md`.
- **HTTPS** for mutations (send message, answer approval, edit a file), history pages and blobs. **One WebSocket** for
  live events in both directions. Nodes connect on a separate socket and never receive the event stream.
- Every request is signed by the device key, with a nonce that lives five minutes (section 3.1 names the exceptions).
- **Accepting a mutation.** Every client mutation carries a `client_op_id`. The server writes that id, the changed rows,
  the events and, for a message, the queued run in one transaction and then acknowledges. Sending the same
  `client_op_id` again returns the stored response. Routes marked `transient`, such as those of a sign-in, store only
  the state of the operation, never an address, a code or an answer.
- **Resuming.** On connect a client sends the last `seq` it applied and the server replays the gap. When the gap is too
  old the client takes a snapshot, which names the last `seq` it includes, and reads the events after that. An **epoch**
  changes on a restore: a client whose epoch differs is told `snapshot_required` and discards its mirror of the data but
  keeps its outbox, and approvals and state from an old epoch are void. A snapshot also names what was purged since the
  client's last ledger line, and the client clears that everywhere before it writes anything. The helper keeps its own
  copy of the epoch, which changes only when a restore is confirmed at the Mac.
- Streaming text is coalesced into block updates; only completed blocks are persisted.
- Run states a client can see: `queued`, `running`, `needs_owner`, `succeeded`, `nothing_to_do`, `failed`, `cancelled`,
  `outcome_unknown`, `out_of_budget`. A waiting run says what it needs: an approval, an answer, a draft to be sent, a
  challenge, an unlock, a sign-in, a child's result, the end of the owner's takeover, or a higher limit.
- **Waiting costs nothing.** A run in `needs_owner` holds no worker lease but keeps its place in its thread. Resuming
  takes a new lease generation, so a worker from before the wait cannot commit. It can be cancelled while it waits.
  Children run in threads of their own.
- Every card has a stable address (`xinubot://thread/<id>/card/<id>`), so a push opens the exact card. Error codes are
  stable strings with a `retryable` flag.

## 5. How a turn runs

1. An **input event** arrives: an owner message, a trigger firing, a finished child task, or a message from another bot.
   It is written to the log and a run is queued for the thread. Every run has exactly **one space**: its thread's, which
   never changes. The space fixes which accounts, memory scopes, trackers and model providers the run may use. To work
   in the other space a bot opens a thread there or hands the task off; it never mixes them in one thread. An owner
   message that arrives while a run is active or waiting is added to that run as steering and wakes it if it was
   waiting; it does not start a second run.
2. The run engine takes a lease and builds the request:

   ```
   [tools]      core tool schemas, identical for every bot; then the bot's pinned tools
   [system 1]   harness rules, identical for every bot
   [system 2]   owner PROFILE + STANDING                             cache breakpoint
   [system 3]   bot SOUL + the bot's conversation voice card          cache breakpoint
   [system 4]   bot MEMORY.md for this space + space index,
                then skill index + connector lines; frozen per session   cache breakpoint
   [messages]   the session so far (append-only)
   [newest]     recall block + open loops + the new input             never cached
   ```

   Each segment has a share of the prefix budget (section 13). No prose written by a third party is in it. Installable
   parts sit last, so adding one disturbs little of the cache.
3. Before **each** model request the engine checks the labels of everything in the context against the provider list of
   every space that contributed. A provider that one of them does not allow is not used, fail-over included. The run
   moves to an allowed provider or stops with `provider_not_allowed`. The engine then reserves the worst-case cost.
4. The chosen **runtime lane** streams the model's output. Text in an owner-initiated turn streams to the thread. In a
   background run nothing reaches the owner unless the bot calls a message tool; a run that has nothing to say ends as
   `nothing_to_do` and costs no notification.
5. Each tool call goes through the **policy engine** (section 8) before it executes. The result, its labels, its effect
   status and its cost are logged. Secrets are redacted before anything is stored.
6. On completion the engine settles the budget, writes the usage rows, and schedules the session digest.

**Sessions are short** (R-117). Sending a long context again after the provider's cache has expired is the largest cost
of a chat. So the owner's next message in a thread that has been quiet for more than 30 minutes starts a new session. It
opens with the prefix, the thread's digest (at most 1,500 tokens, put together by code from rows, with the labels of
its sources) and the last two exchanges word for word; recall and `session_search` reach the rest. The thread itself goes on, and the owner sees no break.
Within a session, compaction starts at 40,000 tokens between turns and at 90,000 inside a run. It first runs a silent
flush so the bot can save what must survive, then replaces old turns with a dated observation log and rebuilds the
prefix.

**A run that must send** waits on its draft with `draft_review`, a deadline and a push of its own, and goes on once with
the result. A draft made only for review holds no run.

**Stopping by word.** A message that is only a stop word, typed or spoken, stops the run as the button does. When a run
has gone on for a minute the composer offers "Ask in a new thread", and the primary bot gives long work to a child.

**Labels** travel with content. Each piece carries the spaces it came from, whether it is `private`, whether it is
`untrusted`, and its private sources: the accounts, conversations and stores the private part came from. Whatever is
made from it (a fact, a file, a task, a card, a summary, compaction output) carries the union of the labels of its
sources, and a thread's flags are the union of what was read into its context. Labels follow content, not author: a note
a bot wrote in a clean context is not untrusted, and a peer's answer carries the peer's labels. The owner's typed or
spoken words carry no flags and no space. Memory, files and similar tools label each result from the rows it returns.

The voice card in the prefix is how the bot talks to the owner. Text meant for anyone else is written by the
`draft_message` tool in a separate model call (section 7.4). Exemplars are used only there.

A bot speaks to the owner through **cards**: `text`, `question` (with options), `draft` (an outbound message the owner
can edit, send or discard), `file`, `progress`, `table`, `trip`, `digest` (items that each have their own actions).
Approval, challenge and sign-in cards are created by the engine, not by the model.

## 6. Models: one interface, two lanes

```ts
interface AgentRuntime {
  start(session: SessionSpec): Promise<SessionHandle>;   // or resume
  send(input: TurnInput): AsyncIterable<RuntimeEvent>;    // text, tool call, usage, done
  steer(text: string): void;  interrupt(): void;  stop(): Promise<void>;
}
```

- **Native lane.** xinud's own loop on a small provider library, used with API keys: Anthropic, OpenAI, Google, and any
  OpenAI-compatible endpoint, hosted or local. This lane runs every unattended job that no plan has a signed leave for
  (R-637). It reads provider catalogues rather than hard-coding third-party model ids, and fails over along a per-bot
  chain on capacity errors.
- **Capabilities.** Every route must do text, tool calls and streaming. Images, caching, native search and reasoning are
  optional: they are used and tested only where the model advertises them and are otherwise reported as unsupported.
- **Runtime lane.** Runs a vendor's own unmodified runtime as a child process on the owner's own subscription login, for
  the owner's own messages, and for unattended work only under the owner's signed leave for that plan (R-637). Claude
  Code is driven through its SDK (L39) and Codex through its `app-server` (L32, opened on 2026-12-25 at the owner's
  request, R-565); both share one engine, one tool gate and one tool executor. Google's Antigravity comes over the Agent
  Client Protocol, opened on 2026-12-27 (R-638). Any vendor after these comes the same way, and only when a real task
  has failed without it (R-126). A vendor program is used only if spike E2 shows that its tool list can be read or fixed
  by configuration and that the installed copy can be selected; each vendor's terms are read first, and each adapter
  passes its own gate. The runtime's built-in tools are switched off; it reaches the world only through Xinu's MCP
  server, with a run token that changes every turn, so the same rules and audit apply. Steering such a run means
  cancelling and prompting again. A vendor's computer-use tools load only in a desktop session, which has its own prefix
  budget. At most two live sessions on the host; an idle session is stopped and resumed on demand.
- **Per bot:** `model.primary`, `model.fallback[]`, `model.background`, `model.writing`. Starter bots talk with the
  provider's middle model and write messages to other people with the strongest one the owner has (R-117). "Use the
  stronger model" in the thread header changes the talking model for one thread or one bot and says what that does to
  the cost of a day. Background work (digests, routing, triage) uses the provider's cheapest suitable model, or a local
  one that passes the evals.
- **Switching providers.** The history of a run is held in Xinu's own format, so the fallback chain may move to another
  provider at any boundary between model calls, within what the spaces allow. Within a provider the endpoint, the model
  and its opaque reasoning state stay pinned together. A switch discards any partial stream and the opaque state and
  continues from the canonical history.

## 7. Bots, spaces, voices, memory

### 7.1 Spaces

A **space** is a top-level context with its own accounts, memory scope, trackers, browser profile and default voices.
Two exist from the start: **Work** and **Personal**. A space is what stops personal facts reaching a corporate e-mail
and corporate tone reaching a text to a friend. Projects (for example a fundraise or a trip) live inside a space.

Each space also has a **provider policy**: the list of model, search and page-reading providers allowed to see its data.
Being allowed to read something locally is not permission to send it to a remote service. For models the policy covers
the whole context (section 5). Each entry also says whether the provider trains on what it receives: with `yes` or
`unknown` it gets nothing of a personal or work space on any path, fail-over, compaction, children and vendor runtimes
included, whether or not the text is flagged `private`. The owner may sign an entry as `no` when their contract says so
(R-114, R-262). A space can also be set to "this Mac only" (R-266).

A **thread belongs to one space for its whole life**. Content carried from one space to the other always asks, with the
content shown, and no grant covers it. It keeps its labels, so afterwards both spaces' provider lists apply. One case is
not a crossing: a hand-off that carries only the owner's own message, copied by code. If the owner tells a Work bot
something meant for Personal, it can be passed on without a prompt; anything the bot adds is a crossing.

### 7.2 Bots

- A bot is a folder: `BOT.yaml` (name, look, space or spaces, models, tool permissions, voice overrides), `SOUL.md`
  (identity, role, boundaries, at most 2,000 characters), one `MEMORY.md` for each space it works in (curated core and
  an index of notes, at most 2,200 characters), notes, corrections, journal, its own skills and its automations.
- One **primary bot** (slug `primary`, shown as "Chief of staff") routes work and owns check-ins. It works in both
  spaces, one thread per space. Specialist bots are narrow.
- A bot may propose edits to its own `SOUL.md` and skills; they become diffs for the owner. Every change is a git commit
  and can be reverted from the phone.
- **A new bot** is made by its first sheet, with one signature. Under full access it then works as every bot does.
  Where the owner chose "Ask first" it starts in `ask` mode: the tools named in its recipe ask in the ordinary way, so
  the owner can grant them for a task or from now on, and every other external effect is blocked. Internal writes and
  reads follow the space.
- **Putting a bot away.** An archived bot leaves the roster and the prefix, its automations are off and its memory is
  kept. That needs no signature. Removing a bot offers to keep what it knew for the other bots of the space. A signed
  change of a bot's tools or mode lists its automations on the same sheet, so they keep running.
- **Bundles:** a bot exports as one archive of its folder without secrets, grants or threads, and imports the same way.
  Importers also exist for an earlier assistant's files and for a template exported from another product. An import is
  data. Imported code runs only in the container tier, except a local MCP server the owner approved (section 12).

### 7.3 Bots working together

- `consult_bot(bot, question)`: the target bot answers in its own context with its own identity and memory, depth 1,
  answer capped at about 1,500 tokens. The caller restates it in its own voice. The answer carries the peer's labels.
- `task`, operation `handoff`: posts a task on the shared **task board**; the receiving bot claims it with a lease. Both
  threads show the from and to entries. A task records its space, origin and labels.
- `spawn_task(...)`: a child run with a narrower tool set, a cheaper model tier, a deadline and a slice of the parent's
  budget. Depth 1, at most two children at a time and six in total for one root. The parent can check, message and stop
  a child; a finished child re-enters the parent as an input event. A child cannot approve anything or widen its own
  rights. Like a consulted bot, it sees only what the caller was allowed to disclose and stays in the caller's space.

### 7.4 Voices: how a bot sounds right for each audience

This is the feature the owner cares about most, so it is a system and not a prompt line.

- A **voice** is a folder: `CARD.md` (short positive rules, at most 1,500 characters), `exemplars/<task>/*.md` (real
  messages the owner wrote or approved unedited), `corrections.md`, and per-model notes.
- An **audience** is a tag on a person or channel (investor, colleague, customer, vendor, cold outreach, friend, family,
  logistics). An e-mail to an investor and a text to a friend get different voices even from the same bot.
- **Choosing a voice.** The first match wins: a voice the owner pinned to the recipient; the bot's own override for this
  space, channel and audience; the space's audience map; the space's neutral voice. Voices are ranked `formal`,
  `business`, `neutral`, `casual`, `close`. With several recipients each is resolved alone and the most formal result is
  used. The card names the voice and says why. When the recipients change the voice is chosen again and shown, but text
  the owner has edited is never rewritten unless they ask. The bots talk to the owner in the voice `owner-chat`.
- **Who sets an audience.** The owner does, or confirms a proposal the bot makes from plain signals (the address's
  domain, the space, earlier threads). A recipient with no confirmed audience gets the space's neutral voice:
  `work-neutral`, which ranks as `business`, or `personal-neutral`, which ranks as `casual`. The card then offers that
  space's audiences as one-tap choices and remembers the answer, or uses it for this thread only. When an unknown
  address bears the name of a known person the card asks "Same person?", and only the owner's tap joins them.
- **Bootstrapping.** The app first lists the 30 people the owner writes to most, each with a suggested audience and one
  tap. Then samplers read the owner's own sent mail, Slack messages and texts per audience, on the host, and propose
  exemplars. Exemplars are accepted a voice at a time and offered only while a voice has fewer than eight. Nothing
  sampled is used before the owner accepts it, and none of it leaves the Mac except inside a model request the owner
  allowed.
- **Writing like the owner to this person** (R-119). A greeting and sign-off are set by code only in a message that
  opens a thread. A reply follows the opening, closing and length of the owner's own last messages to that person in
  that channel; the writing request holds at most two of them, never as a source of facts. The language is that of the
  recipient's last message. The signature block stored at the provider is added after the approved text and shown with a
  switch.
- **Outbound pipeline.** Anything another person will read is produced by one tool, `draft_message`, which is told
  whether the result is for review or may be sent if policy allows. It resolves the voice, then makes a separate model
  call whose prefix is that voice's card and exemplars (cached per voice), then runs a deterministic lint (banned
  phrases and constructions from the card and a shared anti-slop list, sentence-length range, opening, closing and
  punctuation habits), then one revision that names the specific failures, then emits a `draft` card. If the lint fails
  twice, the card opens in the editor with the flags shown. A grant sends a draft only when the lint passed the first
  time and the voice has at least five accepted exemplars; a draft in another language than the lint's lists is never
  sent under a grant.
- **One decision.** A `draft` card is an editor. Send freezes the text, the recipients and the account and creates the
  action for exactly that; the owner's signed confirmation on that screen is the approval, with no second prompt. The
  approval clock starts at the freeze. Until the action is dispatched an edit supersedes it and reopens the draft. From
  then on the draft is `sending` and cannot be edited, discarded or sent again; it becomes `sent` when the send is
  confirmed, and reopens if the send failed, was refused or expired.
- **A draft knows its thread** (R-109). It stores the newest message id of the thread and looks again when the card
  opens and at Send. One line tells the owner when they have answered elsewhere, the thread has moved on, or another
  draft to the same person is open. An open draft is kept 7 days after its last edit, and an expired one can be
  reopened, which resolves voice and target again.
- **Learning from edits.** Each draft's outcome is stored with the voice version, exemplars and model that produced it.
  A weekly job proposes a rule only when at least three separate edits agree, and only the owner can approve it. No
  count of accepted drafts opens or closes a permission.
- **The style gate.** Once each at the end of Phases 2 and 3, the owner reviews 30 drafts on the phone: five for each of
  six audiences (investor, colleague, cold outreach, friend, family, logistics), shuffled, with the model hidden, from
  threads that gave no exemplar. It passes when at least 24 could be sent with no style edit, every audience has at
  least three of five, none is in the wrong register, and none states a fact that is not in the brief or the thread, one
  carried over from an exemplar included. The reviews stay on the host and the phone; public CI sees pass or fail.

### 7.5 Memory

- **Verbatim first.** Every message is stored and full-text indexed before anything is derived. `session_search` returns
  real messages and can scroll around a hit, with no model call.
- **A small frozen core** per bot and space (about 2,100 tokens with the owner profile and voice card) is always loaded.
  Everything else is recalled on demand.
- **Scopes:** owner, space, bot within a space, project, thread. A bot that works in two spaces has a separate memory in
  each. Default deny between bots; the owner lists pairs that may read each other's notes.
- **Fact ledger.** Facts are rows with subject, predicate, value, validity dates, origin, labels, sensitivity and source
  message. A new value closes the old one instead of sitting beside it. The ledger is plain code with no model calls.
- **Who wins.** `owner`, then `imported` the owner confirmed, then `agent`, then `untrusted`; within a rank the newer
  wins. Accepting a proposal that contradicts a fact in force takes a second, separate confirmation.
- **Kept by itself** (R-305). The owner does not have to say "remember". After each turn of the owner one call on the
  background model reads the owner's own words and returns what will matter after today: facts, people, plans,
  decisions, promises, tastes and corrections. Code keeps each one whose value stands word for word in what the owner
  typed or spoke: a row at once, with no card and no question, shown as a small "Noted" that one tap undoes. A known
  thing is updated and not doubled; a guess is kept as unsure. Pasted and quoted spans never count. What the
  owner says counts at once, whatever else was read in the conversation, and the old value stays in the history.
- **Who knows it** (R-291 to R-293). A thing is placed by what it is: about the person, in the space, for every bot of
  it; about one bot's own job, with that bot; about one piece of work, with its thread. A sensitive thing starts with
  the bot that was told and reaches another only by the owner's act, or when the owner asks that bot for exactly it in
  a conversation nothing from outside steers. Each bot has "What it knows about you", by day, where one tap or the
  words "only you" and "tell everyone" change who knows a thing.
- **Sensitive facts.** Capture marks health, money, identity numbers, home addresses, credentials and other people's
  personal details as sensitive. These are reached by recall only and never written into `MEMORY.md` or the owner
  profile, so the always-loaded files need not make a context `private`.
- **Recall per turn** (R-290, R-294, R-296). On every turn but a bare acknowledgement, one search by words and by the
  vectors of a small local model, joined by rank, with the scopes inside the search. At most 10 items, each with its
  value, the date it became true, its origin and its source id, placed directly before the new input; five places are
  kept for decisions in force, open promises and preferences, and earlier rounds of the same thread may fill the rest.
  An item is shown only when it is near enough to what is being said, so what is known is not brought up unasked. The
  embedding program starts when a message begins to arrive and leaves 5 minutes later; without it the words answer
  alone, and no turn waits for it. Vectors are content: deleted with their row, in no backup set and no log (R-298).
- **What outside text says is proposed, never believed.** A claim from a mail, a page or an import, and a bot's own
  inference, lands in a queue that asks nothing. When a recall matches an open proposal, the answer carries it in one
  line with "keep" and "drop"; one that no recall wanted for 30 days closes by itself. There is no weekly list.
- **Notes are added to, never written again** (R-297). The digest a session opens with is put together by code from
  rows. A model adds rows for what is new and is never given an earlier digest or log to shorten.
- **Forget** suppresses: the item leaves recall at once and the frozen prefix at the next session, a tombstone stops
  digests from learning it again, and its content is kept.
- **Purge** removes. The owner purges named items, and the card lists other places where an exact-text search finds the
  value, for the owner to tick. Every column and file in the generated inventory is marked as content or metadata, and a
  purge covers every content place: facts, chunks, cards, step results, message blocks and audit bodies are removed, and
  event payloads become a marker that keeps the sequence number. A session that held the item is rebuilt from the
  remaining messages and the thread starts a new session. The history of `home/` is rewritten, its unreachable objects
  pruned at once, and a map from old to new commits kept. Clients are told to drop their copies. A purge is signed with
  the approval key and recorded in the ledger (section 4.1) with the ids of the objects removed.
- **Purge and backups.** Sets older than a purge are pruned within seven days unless the owner keeps them, and the purge
  card says so. A kept set is marked. Restoring it applies the ledger again by id and warns that copies deleted before
  the purge can return.
- **Always-loaded files stay clean.** Only the owner's own text and proposals the owner accepted enter the profile,
  standing rules, `SOUL.md`, `MEMORY.md` and voice cards.
- **The wiki** (Phase 3, R-145, lane L38). Each space has linked pages about people, companies, projects and trips,
  kept as rows and shown as Markdown. Once the owner has switched it on for a space, a nightly job on the background
  model works that space's new mail into them; code checks that every line names sources that support it. The owner's
  current facts are drawn into a page when it is read. No line is in automatic recall: a page is read through the
  `wiki` tool, which only reads, and brings the labels of its mail. A purge goes by source and the page is written again
  from the others.

### 7.6 Trackers

A **tracker** is a typed table owned by a space, with views on the phone. It is how the bots "keep track" of things
without stuffing them into memory. Bots read and write it through tools, and automations fill it. Three templates ship:

- **Pipeline:** firm, contact, stage, next step and its due date, last contact, notes. "Last contact" is set in code,
  without approval, when a send to a linked person is confirmed or from the time of a mail or meeting with them, also
  when the person is linked later.
- **Trips:** flights, hotels and rental cars as segments, with booking references and times that carry their zone. Only
  the reference is protected. A change mail that matches it and comes from the original sender's registrable domain, or
  one on the owner's booking list, applies at once, with undo and a digest item; any other change from outside is a
  proposal. A change to a segment that starts within 48 hours is delivered at once. Booking stops at tracking and a
  drafted message, and the owner completes any purchase, until lane L43 and a money sheet that names the merchant.
- **Company metrics:** metric, period, value, unit, source, date and a status of draft or approved. A query returns only
  approved rows unless drafts are asked for. Bots quote a figure only from an approved row and give its date; code
  compares the figure in a draft with that row, and one that does not match stops an automatic send (R-125).

The rows in `xinu.db` are authoritative; the files under `trackers/` hold only each tracker's schema and views. Fields
are typed, including money with a currency, dates with a zone and links to people. A tracker declares its key fields, so
one booking is not added twice, and its protected fields. Every change stores the before and after values, the run, the
labels and the evidence (one record a revision, and one for each protected field), so it can be undone and traced to its
source. A tracker write is an internal write and needs no approval or grant, but a change to a protected field from an
untrusted source is a proposal.

## 8. Rules: the policy engine

Every tool call becomes a **proposed action** `(bot, tool, operation, subject, target, payload digest, run context)` and
gets one of three answers: **allow**, **ask**, **block**. Each operation of a tool is classed on its own as a read, an
internal write or an external effect; `07-contracts.md`, section 6, has the list.

The answer is built in steps. A block is final, and a grant can only turn an ordinary ask into an allow.
`04-security.md`, section 3.3, is the full specification.

| Step | Input | Effect on the answer |
|---|---|---|
| 1 | **Hard blocks in code**: payments and purchases, secret fields, password managers, the assistant's own app, data and config (the run's workspace apart), System Settings privacy panes, the sites that control the assistant (its relay's platform, repository settings, provider and developer consoles, Apple Account), destructive key chords, private network addresses, the sensitive path list | Block |
| 2 | **Remembered refusals**: "never" answers the owner gave, per action and subject | Block |
| 3 | The per-thing setting is "block", or the mode is `read_only` and the effect is a write | Block |
| 4 | **The floor**: any condition in the list below, and any that a lane registers in code for its own operation (R-104) | At least ask. Only a signed approval of this exact action satisfies it. No grant and no mode does |
| 5 | **Mode** (`read_only`, `ask` by default, `run_everything`) and the **per-thing setting**: every tool and connection has a setting for reads and one for writes (allow, always ask, block), per bot | Starting answer: allow or ask. An unattended run is never more permissive than `ask` |
| 6 | A **grant** that matches action, subject, bot and space | Turns an ordinary ask into allow. It counts under step 7 only if it covers that case |
| 7 | **Tighteners**, each with its own scope: (a) an `untrusted` context, for external effects only; (b) an address the model composed, in the cases below; (c) a disclosure, below; (d) a browser control that code cannot classify | Turns allow into ask |
| 8 | Empty. A model that reviews actions may be added here later; it is in no phase (R-126) | It could only turn allow into ask or block |

**The floor** holds the cases where a standing permission would be a mistake:

- the owner set the thing to "always ask"; content crossing from one space to another;
- a first contact, a group text, a recipient set that differs from the approved one or from the thread's, or a new mail
  to more than one person;
- every Telegram message, and every text until the owner has turned on grants for texts;
- an answer to an invitation, or a change of attendees;
- an unattended send to someone the owner has never written to, even when they wrote first;
- the fifth recipient of the same text within 24 hours; a send whose draft failed the lint twice;
- a new or changed automation, a new bot, enabling a script, installing an extension, raising a limit, a purge;
- a permanent delete, a delete of more than 20 items, a shell command that code cannot judge, and a desktop action that
  sends, deletes, submits or confirms;
- release of a kept login under "Ask me".

A reply to exactly the known people of its thread follows the mode and the grants.

A **first contact** is an address with no confirmed send from that account (one the owner resolved as sent counts),
unless the message replies to a thread in which that address wrote to the owner. An address added to a reply counts for
itself. In Slack the conversation takes the place of the address.

**The two flags** belong to the model's context, not to one run. `untrusted` is set once the context holds content the
owner did not write (a web page, an incoming message, a document, a connector result, a row or memory with untrusted
origin). `private` is set by recall beyond the prefix and by reading mail, messages, calendar, contacts, trackers or
files outside the workspace. The always-loaded files do not set it. A later run in the same session starts with the
session's flags. A fresh session starts from the labels of its digest and the two exchanges it carries.

- **External effects** are sends, posts, credential use, uploads, form submissions and writes outside the internal set.
  With `untrusted` set each one asks, unless a grant covers an untrusted context for that subject.
- **Internal writes** never ask: the workspace, messages to the owner, memory proposals and rows in a tracker.
- **Disclosure** is decided by where text goes, never by matching names or phrases in it. Research should not prompt,
  and a grant to reply in one conversation must not carry out what was read elsewhere.
  - A query to a listed search provider runs without a prompt, cut to 200 characters and logged in redacted form. In a
    `private` context code removes an e-mail address, a phone number or a run of eight or more digits before it leaves
    and says so; nothing asks (R-268). What remains is an accepted risk in `04-security.md`.
  - A read through an account of the same space is not a disclosure.
  - A send is a disclosure when the context is `untrusted` and its private sources include anything other than the
    destination conversation.
  - Any other sink (text typed into a page, an argument to a connector call outside the space's accounts) is a
    disclosure when the context is both `private` and `untrusted`, and the prompt names what goes where. In a context
    that is only `private` it is allowed and logged; in one that is only `untrusted` typed text has the limits of a
    composed address and asks once beyond them.
- **Addresses.** An address that came unchanged from the owner, a search result, or a page, mail, message or file
  already read is never tightened, and a new site is not a case of its own. One the model composed or altered is allowed
  in a trusted context, and logged when the context is `private`. In an `untrusted` context it never asks: it runs
  inside the limits of R-261 (128 composed characters on an origin the owner named, 16 on another given one) and is
  otherwise refused with `use_search`. With both flags it is refused
  with `use_search`: the bot goes through a search result or asks the owner for the address, because nobody can judge an
  address on a card. A page-reading provider receives an address, so these same rules apply to it, and nothing is cut.
- **Browser actions** are classed in code as reads (follow a link, scroll, page, search by GET) or writes (submit a
  form, upload, press a control named send, delete, confirm or invite). A control named buy or pay is blocked. A control
  that code cannot classify asks.

**Grants name their subject in full**: a contact on an account, one conversation or mail thread with its exact
recipients, a site, a folder, a command prefix, an app on a machine, or an account. A grant is standing or for one task,
may limit its uses, and always ends. A card on a reply offers that thread; a grant for a person as a whole is made only
on the rules screen, in words that say it covers every thread. Covering an untrusted context and covering disclosure are
two separate permissions, each for the grant's own subject. Each has its own sentence and its own switch, off at first,
so the owner can allow replies without allowing disclosure. No grant covers a composed address or an unclassified
control. Policy lives in the database; `rules.yaml` and `grants.yaml` in `home/` are a readable copy, and an edit to
them takes effect only when the owner confirms the diff on a paired device. Bots have no tool that writes them.

**Signed authority.** Every permission, approval or grant, is the same kind of object: a canonical body, stating its
kind, signed on the phone by the approval key. An approval names the action, its digest, the decision and the expiry; a
grant names the operation, subject, bot, space, what it covers and its dates. `xinud` checks it before dispatch. For
credential releases and texts the helper checks it again (section 3.2), so a fault in the daemon alone cannot produce
one. Mail and Slack sends are checked by `xinud` only, which `04-security.md` records as accepted, as it does that the
helper learns of a revocation only from the daemon. Revoking needs only an authenticated device.

An **approval** shows the resolved recipient or target, the account, the full text or diff, attachments and the machine.
It is single use and expires. The owner's choices are once, for this task (a grant for one action on one subject that
ends with the run, signed with the approval under one Face ID), always (one sheet that shows the scope, and one Face ID
for the approval and the grant together), or never. The two grants are not offered for a floor condition. There is no
"approve all"; a run that raises too many approvals pauses with one summary card. Every decision goes to the audit log
with the device that made it.

**What the digest covers.** The tool, operation, bot, space, machine, full target and payload. For a send the target is
the account, every recipient or the conversation and thread, the subject, the message replied to and the attachments;
for a text it is the chat and its members, and for Slack also a digest of the conversation's audience. A send whose
audience changed since approval is refused. An MCP call also names the server's issuer and the tool's digest. For the
desktop it is every readable field of the window, read again just before the click; where code cannot read them, the
owner makes the click. The action id, epoch and expiry are bound by the approval itself. A later policy change does not
void a signed approval. At dispatch steps 1 to 3 run again under the current policy, and only a block stops it, as
`stale_policy`. Grants for texts and credentials age out after 30 days; seven days before, one renewal card lists them
all and one Face ID renews them.

**Texting.** Every text asks at launch. First contacts and groups always will. Standing grants for one contact become
available only after the texting lane's audit, when the owner turns them on with a signed policy change. When the host
is locked and cannot send, even a send that policy would allow becomes a draft card that opens Messages, on the phone or
the Mac in the owner's hand, with the text filled in. Nothing is dispatched and no grant use is counted. The draft is
`handed_off` and locked until the Messages store shows the text in that chat, or the owner says "I sent it" or "Not
sent" (R-108).

**Spending limits** are part of policy. There are five: per run, per automation, per bot per day, and a global daily and
monthly ceiling. No paid request is made before the owner has set the two ceilings.

- **Reservations.** Each model or paid-tool attempt reserves its worst case against every limit it counts towards, and
  settles afterwards. The worst case uses the highest ratio of tokens to bytes seen for that model, so a limit can be
  passed by at most the error of the calls in flight. A service billed per item is used only with a cap that it enforces
  itself, or after the owner has accepted "up to about X a search", and that is what is reserved. After a crash, a
  reservation whose request may have gone out settles at the reserved amount on the day of the request, marked as an
  estimate, and a retry reserves afresh. A model or service with no known price does no paid work until the owner enters
  one; a price of zero is also stated by the owner.
- **Headroom.** Unattended work may use at most 60 percent of the monthly ceiling; the suggested settings are 100
  dollars a month and so 2 dollars a day unattended. A notice goes out at 80 percent of each limit. Each automation has
  a priority: `low` pauses at 80 percent of a limit, `normal` at 90, and `high` runs to the limit. The usage screen
  shows money left, the date a limit is reached at this week's pace, credit the owner has loaded with each provider,
  each quota where the provider reports it, and the rule that asked most often this week.
- **At the limit** an unattended run stops as `out_of_budget` with one card. An owner turn stops too, shows the limit,
  and continues only after the owner raises it on the phone, which is a signed change.

**Kill switch**, three levels. **Pause**, from any client or the menu bar: stops dispatch within 2 seconds, cancels
runs, closes the browser and locks the broker; it survives restarts, and resuming needs Face ID or local authentication
at the Mac. The run engine enforces it inside the dispatch transaction. **Stop**, one fixed local command owned by the
supervisor of Xinu Host, so it works when the daemon is hung: it unloads the daemon and the helper, kills the browser
and all children, and prevents a restart. **Isolate**: switch the connection off in Xinu Host's menu; this cuts access only,
so stop comes first. Separately, after 72 hours without a sign of the owner, unattended runs lose the right to any
external effect, unless the owner ordered the work or signed the routine (R-707). A message, a card answer, a card seen or a decision on a paired device resets that clock; a background
sync or a delivered push does not.

**Freedom inside a balance** (R-153 to R-164) is built on top of this by lane L42, after the lanes of Phase 1. Until
its slices are merged, everything above holds as written. From then, how much is asked follows from three things the
owner sets, each once:

| | What it is | What then needs no question |
|---|---|---|
| Day one | Nothing signed, mode `ask` | Reads, the workspace, sandboxed code with no network, cards and drafts for the owner, reminders, tracker rows, labels and archives, jobs that cost nothing, only tell the owner and have no network, and additions to stores that only the owner can see |
| Full access | One signed choice at set-up, recommended for a single owner | Everything that changes only the owner's own things. What reaches another person follows one choice for each of six kinds of recipient, "show me first" or "send". A reply inside its own thread goes out unshown where code fixes who gets it and what it drew on |
| A mandate | One sheet for one piece of work: purpose, terms, reach, balance, report, end. One gesture | Everything inside it. The bot asks only to go beyond it |

Only a signature on the exact action covers the owner's own "always ask", a crossing between spaces, a send that may
repeat an earlier one, a draft that failed the lint twice, a permanent delete, a credential at Tier 1, an extension or
a new connection, and more mandate or limit. Real money stays a hard block until lane L43. Four things hold
throughout: content from outside gives no orders and can never make or widen a permission; no question does not mean
no check, so every write is judged again when it is dispatched; code a bot writes has no socket; and every limit is
counted in the transaction that dispatches the act.

## 9. Credentials

- The only tool a model has is `sign_in(account)`, which returns success or failure.
- **The ways, chosen by the owner for each account** (R-194, R-195):

  | Way | How it works | Available |
  |---|---|---|
  | By hand | The owner signs in themselves in the view of the bot's browser, and the session is reused. The bot never holds the password | With the browser itself |
  | Fill from Passwords | The app shows two fields of its own; the system's picker fills them from Apple Passwords; "Sign in" is one Face ID for that one fill. The login is held in the helper's memory and typed into the stored sign-in page. "Keep it" is ticked by itself: after a sign-in that worked the login goes into the vault | Lanes L18a and L52a |
  | A kept login | It lies in the vault (R-310 onward) with the owner's choice for it. "Ask me", where every item starts: one approval for each fill. "Always": without asking, in every run that comes from the owner (their message, a job or system they set up, proactive work they switched on, and child runs); a run started by another person or a guest asks. "Never": no bot is given it | After the audits of L18a and L18b |

- **How a fill works.** The helper looks up the secret and releases it only against a valid signed authority, to one
  small module in `xinud`. That module checks that the page's top-level origin matches the origin stored with the
  account, types the secret, submits, discards it, and clears the field on failure. The model receives no snapshot or
  screenshot until the password field has gone.
- **One-time codes.** A seed the owner typed into the secure form lives with the kept login and is used only once
  lane L18b is built; none is ever taken from Apple Passwords. For codes sent by
  mail or text a narrow extractor hands the newest code from the expected sender, for that account and after the sign-in
  began, to the broker only. It needs the signed authority of the sign-in it serves.
- **Storage.** Provider keys and connector tokens are in the data-protection Keychain in the app's access group.
  `xinud` cannot read the Keychain: it asks the helper for each provider or connector secret by name from an
  allowlist and holds it in memory only. Everything the owner gave to keep is in the vault (9.1).
- **Connections** (R-098, R-110). The consent screen runs in the system browser session of either app. The daemon keeps
  the PKCE verifier, exchanges the code and hands the tokens to the helper to store, as one bundle per account. A suite,
  one sign-in for mail, calendar and contacts, has one bundle under its own account row. A service that accepts only a
  registered app has its registration in the same bundle, entered once. A connection is bound to the identity that first
  signed in, and that identity is unique over both spaces. New credentials are tried beside the working ones, which stay
  until the new ones have passed. Pause is a flag that only its own signed resume clears; a renewal or a late answer
  that began before it is dropped. A consent answer returns only to the app's own scheme or to a loopback listener open
  for that one sign-in. That store operation accepts only connector and MCP server names and cannot read. A local MCP
  server child receives its own secrets in its environment and nobody else's. No secret is ever in the daemon's
  environment or in a shell the agent can see.
- **Apple Passwords** has no interface a program may read, and nothing reads it: no script, no keychain, no extension
  in the bot's Chrome, no exported file. It is tied in through the system's own doors, each started by the owner: the
  picker into the app's own fields, and Apple's transfer of chosen entries. A bot never creates, changes or resets a
  password or a passkey. What is kept, of which kinds, how it is encrypted and how the owner chooses its use
  is the vault's (R-310 onward); the broker keeps no store and sets no kind of login apart. What is promised is that no model, log or
  picture of ours is given a password. The site itself receives it.

### 9.1 The vault

The bot keeps anything the owner gives it, and saves it without being told (R-310 to R-329; D100 to D106).

```
 owner's words ──► gateway ──► Intake.take ──► helper: vault.seal ──► envelope
   (any chat)                  code, then a                              │
                               reader on the host                        ▼
                                                  one transaction: item + envelope + message with a stand-in
                                                                         │
                               the run is told only now ◄────────────────┘

 a bot: vault use(item, place) ──► policy ──► helper: vault.release ──► the fill, the proxy, a pipe, a frozen message
                                              checks the signed choice,     (code puts the value in; no model sees it)
                                              the place, the bot, the run's origin
```

- **One item model.** Login, card, identity paper, bank details, Wi-Fi, a door or alarm code, a licence key, a key of
  a service, recovery codes, a note or a file, an address: one row with typed fields, each secret or plain. A model
  sees the title, the kind, the site and a hint of at most four characters.
- **Getting in.** Typed, pasted or dictated in passing; the lock in the composer and the masked form; a sign-in that
  worked; a scan; a picture or a file in chat; the share sheet; an import. Nothing asks. The message shows a chip
  where the value stood, and "Put back" undoes a wrong catch with the owner's text restored.
- **Recognition.** Code first: forms that prove themselves, a word that names a secret with its value, a pair. Then
  a small model on the host for the messages code hands over. What both miss, the model that answers hands back with
  `vault_catch`. Measured on unseen text: 3 to 4 secret values in 100 get past the first two.
- **Two keys.** The host key, in the host Mac's Secure Enclave, opens items on "Always". The owner key opens
  everything, and only an approving device can use it, after Face ID or Touch ID, or the recovery key from paper. An
  item on "Ask me" has no wrap for the host, so nothing on the host opens it.
- **One choice for each item:** "Always", "Ask me" or "Never", every item at "Ask me". "Always" works in every run
  that comes from the owner and only at the item's own places; the helper checks the signed choice at each release.
- **Use without showing.** The tool `vault` names an item and a place; the value is typed by L18's fill, set by the
  proxy, written to a command's standard input, or put into a message when it is frozen for sending. What a run
  reads after a use passes the helper's scrub.
- **The owner reads a value** on their own device after Face ID: the device opens the envelope itself.
- **Paying with a card** runs through one gate: the final page read by code, a reservation against the card's
  limits, one press, and an unclear result looked up and never repeated (L83).
- **One vault for each installation.** A hosted installation has its own items, keys and choices; nothing of one is
  visible to another (R-240 to R-256).

## 10. Reaching the world, in order of preference

For any task the bot uses the most direct route that works: a connector or API first, then search and fetch, then the
browser, then desktop control, then the owner. For a service with an account the order is fixed (R-099): a built-in
connector where triggers, sending rules or catch-up matter, then the service's own official MCP server from a directory
shipped in the signed build, then a plug-in the owner adds, then the browser.

**One way of work (R-178).** Whatever the task, the bot settles first what it will read at the end to know the task
is done, takes the most direct route, uses code in the workspace for anything with data, files or arithmetic, reads
the result back by another operation than the one that wrote it, asks once for everything that is missing, and stops
plainly when no route works. This is text of the harness and the answers of the tools. Forty-eight tasks measure it
(`06-verification.md`, section 4.19).

**The search ladder.** For one question the bot climbs these rungs in order:

| Rung | Used when |
|---|---|
| 1. The account's connector | The question is about an account |
| 2. The model vendor's own search | The current provider has one and policy allows it |
| 3. Free search providers | Always; for the web and, where offered, for X |
| 4. Paid search providers | Within the spending limits, with one notice a day per provider at the first paid call |
| 5. A public search page in the agent's browser | For the web or for X, in an empty browser context. A listed page whose query is placed by code counts as a listed search provider |
| 6. The owner's signed-in session in the agent's profile | The owner has connected the site and it shows more to a signed-in reader |
| 7. The owner | A card that hands the question or the page over |

At most two tries a rung and six for the question, one of which is kept for the browser. A policy denial is final and is
not routed round, and a search refused for an account is reported, never repeated in public. When every rung fails the
bot returns what it has, with citations and a list of what failed. Nothing promises to get past a site that refuses
automated access. Rungs that need the browser join when it ships. Results are cached per space, for 15 minutes for news
and 24 hours otherwise, and a query from a private context is not cached across spaces. A provider that returns payment
or rate-limit errors is skipped for a cooling period. Reading a page uses the cache, then local extraction or a reader
service with every redirect checked again, then the browser.

**Apple data** goes through the helper. What works depends on the grant, the lock state and whether anyone has logged in
since the last start, so spike E6 and the lanes that use it fill a **capability table**. Every operation is tried with
the host unlocked, locked, and restarted but not logged in; a refused and a revoked grant are tried once for each
permission, and an upgraded install once for each namespace. A tool answers `unsupported` or `host_locked` from that
table. The Mac calendar store has no attendees and no invitation replies, so provider calendars do those. Each Apple
source is an account like any other, so actions and triggers can refer to it.

**File jobs** (R-190 to R-192). A bot asks for work on a file by its kind. A library does it on the locked host, in
a worker of the helper with no network; a second reader, other code in another process, checks the exact bytes of the
result; only a checked result is given out. A conversion that loses layout is a labelled draft. Blacking out rebuilds
the pages from painted pictures, after the owner confirmed the places. Where the owner's own app does a job better,
a card hands the file over and the bot goes on from what the owner saved:

| Job | How | When it cannot be proven right |
|---|---|---|
| Take, join, reorder, rotate pages | Library (the page code of L45); each page checked as a picture and as text | Nothing is given out |
| Make a scan searchable | Library: the Mac's own text recognition | Nothing is given out |
| Compare two files | Library: a report of text and pictures | |
| Black out names or areas | Library: pages rebuilt from painted pictures; the owner confirms the places | Nothing is given out; "Open in Acrobat" |
| PDF to Word or to a workbook | Library: a draft, layout not kept | "Open in Acrobat" or "Open in Word" |
| Read and fill a form | L45 | |
| Change text in place; remove hidden information from a file kept as it is | No row | "Open in Acrobat" |
| Anything through Acrobat's or Office's own interface | One switched-off row for each, with its reason: the vendor's terms do not clearly allow another program to drive the app | The owner's own hand |
| Name, date, initials or a picture of the signature in a field | By the owner's order (R-710) | |
| Sign with a key, certify, accept | Never unasked; signing with a key is not built | Only the owner signs |

**Documents** (R-193). Lane L45 owns file formats. On top of it a bot writes a tree of typed blocks, and code builds a
PDF from the tree, the space's house style and a template. Values that come from a source are fields that code reads
and then finds again at their own places in the built file. Fixed blocks of a template are copied by code. After each
build code draws the pages and runs nine checks. A field is changed as a field, and a version in which anything else changed is discarded. Every
build is a version. A file the bot makes loads nothing from outside. Nobody signs without the owner's order (R-710).

**The view of a bot's computer** (R-197 to R-199). A computer is whatever fills one small interface; in this round it
is the browser. The screen "Computer" in both apps shows the live picture with the site's address, the task, the step
and what comes next. Frames flow only while someone watches and are kept nowhere; a small picture in a list is a
viewer too. Control has one holder and a counter, and the place that delivers input is the only judge. "Take over" is
one Face ID, used once, and lives while the app is in front; in the same step the bot, every other viewer and every
small picture stop. A challenge that waits can be solved without a Face ID. After a lost line the take goes on only
with proof, and no timer ever gives control to the bot. "I'm done" first checks that nothing private is left on the
page; then the bot is told the site and the owner's own line, and must look again before it acts. The figures of the
stream are set by a measurement on real Chrome (spike E16).

**Desktop control** comes first in Phase 6, together with the node it runs on. It targets, in order: a **node** (a
second Mac, paired for it, with a visible agent cursor and instant takeover), the agent's **own macOS virtual
machine** (the bot's Mac, below), and the host's own session only when the owner has chosen to leave it unlocked. A host
is normally locked, and macOS refuses synthetic input in that state. The owner's own input on a machine pauses control
of that machine, so background work is the aim only on a node or virtual machine the owner is not using. One actor
controls a desktop at a time. One `computer` tool schema serves all three, with element references first and pixels
second.

**Nodes.** A node is a paired device with the role `node`, for example the same helper on a second Mac. It dials in to
xinud over the link (R-350) on a connection of its own, declares the namespaces it offers, and never receives the
event stream. Using the phone as a node, with its camera, microphone and location, is "Later" and has no lane.

**The bot's own computer** (R-220 to R-226, D70 to D72). A bot has two computers that the owner can open, watch and
take over. Both fill the one interface of the view and need no screen of their own in the apps.

- **The browser** is the first: the real Chrome of section 3.3, one for each space, there as soon as the browser is.
  Its picture is Chrome's own screencast of a tab, and the owner's input goes back through Chrome's input calls.
  Nothing captures the host's screen, so it works while the host is locked. Chrome is started with three switches
  that keep a hidden window painting; without them a page on the locked host paints nothing and there is no picture.
  On a shared host it draws at picture scale 1, and a person has at most 3 tabs and one open Chrome, closed 2 minutes
  after its last use and never while the owner looks or holds control. Known advertising hosts are blocked.
- **The bot's Mac** is a macOS guest on the host, run by `xinu-vm`: our own small program inside Xinu Host, on Apple's
  Virtualization framework, with no third-party tool. It gives what a browser cannot: real Mac apps and their files,
  an app's window worked while the host is locked, a file from outside opened in a real app far from the owner's own,
  sign-ins and settings that last from one task to the next, and a state the owner can set back.
- **Its life.** The owner creates it once, at the Mac; a bot cannot. It is awake only for a lease or for the owner. Kept
  "always ready" (R-586) it holds its memory, stands still between uses and wakes at once. Otherwise it starts within a minute, and only while the host's memory pressure is normal and enough memory is free;
  otherwise the answer is `host_busy` and nothing starts. It is the host's one heavy job: it does not start, and does
  not stay awake, while a second installation on the host is in use. It shuts down ten minutes after the last use. Asleep it
  costs disk and nothing else.
- **Its walls.** The guest's one link ends at the filtering proxy. Nothing is shared with the host, no key enters it,
  files pass as blobs through one folder, and all it returns is `untrusted`. The host draws the picture
  and gives the input; a helper inside carries the desktop operations and, in an account without rights, the shell. The judge
  of control stays on the host.
- **Count.** Apple's licence allows two guests on a Mac, for personal use and for development. They are counted for
  everybody on the host. An installation hosted for another person has the browser and no guest (D72).
- **What it cannot do.** Apple offers no App Store, media purchases or Wallet in a guest. Sound is not sent in this
  version. A host under 24 GB of memory gets no guest.
- **The way out.** Where a guest cannot be, the bot's Mac is a second Mac the owner gives it, paired as a node. A
  Linux desktop is not built: it runs none of the owner's apps, and sites treat it worse than the real Chrome.

**The container.** Code runs in one of two places. Code the bot writes itself runs in the workspace: a sandboxed
folder with a shell that can only write there. So does a package once the owner approves it: the first use asks,
naming the package, version and source. **Untrusted code**, which is code from a file labelled untrusted or a
third-party build the owner has not approved, runs only in a Linux container (lane L31). The container has no screen
and is no computer of the view. It is built only when a real task has failed without it, and until then such code is
refused as `unsupported`.

**Documents (R-170, R-171).** A workbook, a Word file, a deck or a PDF is parsed in one child process with no network,
under limits the daemon enforces from outside, one file at a time. Code finds the tables and does the arithmetic; the
model sees a map and results, never the whole file. An edit sets values and is checked against a change manifest by
code that shares nothing with the writer. The file itself changes only where two paths can be exchanged in one step
and the displaced bytes prove that nobody saved in between; elsewhere the edit is a copy. Spike E20 picks what writes
the bytes. Online sheets are written through their service, a shared one after one proposal.

**Errands (R-174 to R-176).** A form on a site is finished as an errand, a module on top of the browser service. The
owner's instruction is recorded before any page is read. Code maps the form, checks a source for every line and shows
one card with the gaps and the record. The owner's one signature is a term of the balance design that names the
record by its digest. Then code fills, reads back, writes each release down before it happens and presses the final
control once; the model plans and never types. A puzzle is the owner's, in a live view cut to it, as the last step.

**Finding a file (R-180, R-181).** One typed query goes to every source of the space at once: Spotlight in chosen
folders through the helper, each service's own search, what passed through a chat, and the owner's own Mac through
its app when that is on. Nothing is indexed, crawled or opened for it. The owner picks among two or three candidates,
and only that pick moves a file.

**Files and pictures (R-182, R-183).** Both apps take up to 30 items in one Send from every source the system offers,
through an outbox that owns the bytes from Send on. The helper makes the copy a model gets and reads the text of a
picture on the host. A model sees a picture in one request, which also gives the note that stands in the history from
then on. A model makes and changes pictures through the same model client, keys, rules and budgets as text, and what it
made is a stored file with its card (L48 rules 30 to 37).

## 11. Proactivity

- An **automation** is a file: name, prompt or script, trigger, delivery target, expiry, budget, priority, model tier.
  Creating, changing or enabling one writes a version. It runs at once when it is free (R-155), when a mandate of
  the bot covers it, or under full access when it changes only the owner's own things; otherwise it runs only after
  the owner's signed approval. A script without a sheet has no network: it names whole addresses and the daemon
  fetches them. Disabling is always allowed, with a notice and an undo when the context was untrusted, and "run now"
  runs the approved version.
- **The morning is one card** (R-120). At 07:25 on weekdays the night's mail that needs the owner is gathered in each
  space, and code puts the results into the 07:30 brief as separate sections. An investor's mail that asks for something
  raises its own card with "Draft a reply".
- **Triggers:** schedule with an explicit time zone or the zone the owner is in, a time to wake, a calendar event, a new
  message or e-mail matching a filter, a Slack event, a file change, a webhook, a tracker change, another bot's event,
  or a group of these. A tracker trigger hands over the current rows, so a missed event loses nothing.
- **A reminder** is made from the owner's words or in the app. It needs no approval and fires with no model call, as
  one card and one push with Done and Snooze (R-165).
- **What a bot does unasked** is a **find**: one of twelve kinds, each made by a finder that ships and reads what
  the sources already hold, with no model request to find it and a test in code that closes it. A find is prepared
  before the owner is told, with a closed list of tools, and ends with one tap (R-431 to R-436).
- **One function decides when a bot speaks.** `Attention.offer` answers for every bot and every lane whether a thing
  is a row in "Today", a card, a notice or an urgent notice: by its worth, a clock that code can prove, the moment,
  the day's budget and what he did with the last ones of its kind. Nothing is told twice, "Less like this" is one
  tap, and "What did you hold back?" is answered from a log without text (R-437 to R-441).
- **A reminder outlives the host.** It is stored in a typed form that code reads from his words; the phone holds the
  next firings and speaks for them itself, and one speaker is settled for each firing (R-442 to R-449).
- **"Today"** is one answer made by code, `GET /today`, from the calendar's checks, the finds, the reminders and the
  trackers (R-450 to R-455).
- **Code first.** A job takes the first form that can do it: a source or job that ships, a script, a script that
  checks with a model behind it, a prompt alone. Code classes each job, lets a prompt alone fire at most once a day
  and only with a reason, and writes on every card what the job costs a month (R-166).
- **A system** is what a bot builds when something must keep working: code with tests, its own data and steps that
  are jobs of the scheduler, in the command sandbox with a supplied Python. Nothing of it stays up between runs. A
  step has no socket and no key: the daemon makes each request, for fixed addresses or on one signed line for each
  use. It shows itself through cards, and through pages and forms that the apps draw from data (R-280 to R-284).
  One path leads from a wish to such a thing and names the lane of each step (R-335). A pinned base kit of packages
  asks nothing, a step says what a sound result looks like so that an empty or old one is a failure, a job may feed
  a system a file, and a step may run only by hand (R-336, R-337).
- **No heartbeat.** A watcher is a script with a wake gate: it runs deterministic checks and wakes a model only when a
  condition holds. `gated_out` means the gate said no before any model call; `nothing_to_do` means a model ran and found
  nothing. Neither notifies the owner.
- **Nothing lost, nothing doubled.** Moving a source's cursor and creating the occurrence are one transaction. A firing
  that arrives during a run or inside a group window is folded into one follow-up, never dropped. Each result has a
  delivery record with a unique key and the times it was delivered and seen.
- **Missed runs** after downtime are coalesced into one run when still inside their window, and skipped otherwise. A
  local time that a clock change skips fires at the next valid minute; one that repeats fires once.
- **Quiet days.** A day on which nothing changed makes no model request. A day on which the owner is away makes at
  most 60 and costs at most 0.10 dollars. The morning card is written by code alone when nothing was gathered
  (R-167).
- **A busy host.** A job runs at background priority, waits a few minutes for a loaded host, and catches up once
  after downtime (R-168).
- **Cost hygiene:** each automation has a budget, offered at four times the worst first request of its model; one whose
  results go unread, or that hits its budget, says so and goes on at its next time (R-707); quiet hours and a daily
  notification cap apply.
- **Holds.** Each cause that stops an automation (the owner, an account, a restore)
  is a hold of its own. A hold ends only when its own cause does, and none starts work that another still stops.
  Unread results, failures and a budget hold nothing (R-707).
- **System jobs** (backup, the session digest, clean-up) register with the run engine, so they run before the scheduler
  exists. The scheduler later adopts the same list.

## 12. Extensions

- **Skills** follow the open `SKILL.md` folder convention. Only names and descriptions are in the prompt; a body loads
  when used. Skills are per bot or shared. A bot may draft or improve a skill as a proposal with a diff and a test
  example; the owner approves. Skill scripts run in the sandbox with declared tools only; enabling one is a floor
  prompt.
- **Tasks the owner teaches** (R-370 to R-389, lane L89). A task is a skill folder with typed parts: his words for
  when it applies, inputs, sources and accounts, steps, his rules, the form of the result. What the owner says in
  typed or spoken words of his own is saved at once, with a short answer and Undo, and is no proposal; a page, a
  mail, a file or another person can never teach. A run of a task has a plan outside the conversation, his rules in
  every request and every child, and checks by code before an act and before the end. On sites a task only looks
  things up: it types the plan's values, reads by code, and compares in rows whose every number was read from the
  page. Steps that held become data that code replays with a check after each; a model repairs them once and the
  repair is proved before it replaces the old. A task grants no right: the mandate, the mode and the vault's choices
  decide as without it.
- **Screens that bots compose** (R-400 to R-429, lane L90). A bot never draws. It sends a view through `send_card`:
  typed data that names blocks and fills them, with no field for a size, a colour or a place. The host checks it
  before it is stored: the schema and limits, what can be counted worked out from the rows, a cut that says what it
  hides, a warning never cut; what fails is mended by code, repaired once by the bot, or left out. Both apps draw
  the stored view from one Swift package in the look of the design, as a card, a page, a panel on the Mac and a
  widget. A tap is one of four things: a change of the view's own state on the device, a fact of the owner's
  recorded through the route of the lane that owns the row, a declared step, or a typed event to the bot that is
  never his word. Kept views are filled from typed sources with no model call and no timer. The one free page is
  the only web view in the apps, closed against the network, the device and the app, and built only if a spike
  proves that on devices.
- **Connectors** beyond the built-in ones are MCP servers, from Phase 3; plug-ins follow in Phase 5. Their tools are
  deferred behind `tool_search` and `tool_call`, so adding a connector does not grow every prompt. Each connector tool
  has its own allow, ask or block setting. A local server that the owner installed and approved runs in the workspace
  sandbox, behind the proxy and with only its own secrets. It is pinned by digest, and a changed digest disables it.
- **Other people's descriptions** (R-115). The prefix names a tool or skill from outside by a summary of at most 100
  characters, written on this machine and shown to the owner at approval. The shipped directory carries the project's
  own descriptions, which do not taint. For a server added by address the vendor's text is data: `tool_search` returns
  it only while it is what the owner signed, and then marks nothing (R-539); what a tool answers is `untrusted`. The
  whole schema is pinned by digest, and a change disables the item until the owner approves it
  again. The body of a third-party skill is `untrusted` when it is loaded.
- **The directory** starts with the few services the owner names, each proven by a real sign-in; others are added by
  address (R-124).
- **Plug-ins and imports.** Extensions live in `extensions/`, outside `home/`, in a folder named by digest. External
  skill folders are copied at import and never read in place. Hooks in a plug-in are listed as unsupported and never
  run. Executable parts of a plug-in stay off until the container tier exists.
- There is no marketplace and no automatic install. Installing anything is a floor prompt and pins its digest.

## 13. Budgets that are also acceptance gates

| Budget | Gate |
|---|---|
| xinud idle memory | at or under 150 MB resident |
| Helper idle memory | at or under 60 MB |
| Start | ready to serve within 3 seconds, also when a module hangs |
| File jobs | median fixture job at most 20 processor-seconds; worker at or under 300 MB; nothing called 2 seconds after Stop; nothing running with no job queued |
| The view | zero frames, captures and timers with no viewer; the figures for first picture, delay, input and cost are fixed by spike E16 |
| Hand-overs | in 100, every accepted input applied once or reported refused; none repeated, none for another holder |
| Idle model calls and child processes | zero |
| Fixed prefix (tools + system) | at or under 8,100 tokens; at most 20 always-loaded tools |
| Cache share of input tokens | at or over 70% from the third turn, where the provider reports it |
| A ten-turn trace with two 20-minute gaps | at most 1.5 times the cost of the warm one |
| A scripted normal day | at most 3.25 dollars at the price list in the repository |
| Signatures other than sends | at most 8 on a scripted day in week 1 and 3 in week 6 |
| Asks, once L42 is merged (R-161) | at most 2 beside the drafts read in week 1 and 6 in week 6; 0, 1, 1 and 1, 1 and 0 on the four days; 0 on the realistic morning |
| Browser | no process without a lease beyond the grace period; tab caps enforced; stopped at the memory limit |
| Runtime-lane sessions | at most 2 live; idle ones stopped |
| The bot's Mac | off: 0 processes and 0 bytes of memory; awake: footprint at most its size plus 0.5 GB, and at most 10 percent of one core when idle; first picture within 60 seconds of the tap; no start while the host's memory pressure is not normal, while another heavy job runs or while a second installation is in use |
| Recovery | kill xinud mid-run 100 times: zero duplicated effects, zero lost accepted messages |
| Phone | reconnect and gap replay after suspend or network change with no duplicates; inbox right within 2 seconds |

**The prefix budget** is divided so that no lane can grow its part at another's cost: tools 3,200 (pins included),
harness rules 840, owner profile and standing rules 650, bot identity and voice card 900, bot memory 550, skill index
1,500, connector index 150, space index 100. That is 7,890; the other 210 allow only for differences between tokenizers.
Editors enforce the length limits of section 7, which are sized to fit at four characters a token. The real prefix is
measured with the primary model's tokenizer: a bot over the cap fails, and a part over its figure is reported.

**How they are measured.** Cache share is cached-read tokens over all input tokens on a fixed ten-turn warm trace; where
a provider does not report it the result is "unknown", not a failure. Memory (cold and after use, whole process tree,
Chrome apart), disk growth a day and idle wake-ups are measured on the host by a script, not in CI. Tracked without a
gate: p95 turn latency, push latency, cost per accepted draft and per completed task, retries, spend by children, and
owner interventions.

## 14. What is deliberately not built

- Teams, sharing and billing. A public marketplace, and publishing anything a bot built for other people. Cloud pods.
  A graph database or an external memory service.
- A second person inside an installation, and a hosting service for many. Another person gets an installation of
  their own, added by hand, and one hosted one on a host in the first delivery (section 16, R-251).
- Paying a person, bank transfers, withdrawals, crypto transfers, margin, options, short selling and leverage. Real
  money is a hard block until lane L43, which brings orders at a connected broker and purchases at listed merchants
  inside a money sheet the owner signs. A bank is only read.
- Phone calls to private people or without a signature for that call (R-643), and joining meetings.
- Stealth browsing, fingerprint spoofing, CAPTCHA solving and any other way round a site's challenge.
- Touching a vendor's login or billing identity. Any use of a subscription login outside the vendor's own runtime.
- Reading or scripting Apple Passwords, or reading an exported password file. Signing in to a bank without the owner
  present.
- Driving a vendor's app by its interface, a Shortcut or its window; a vendor's cloud service for a file job; signing
  for the owner; a recording of the view. "Show me once" keeps steps and no picture: R-385, lane L89g.
- A model that reviews or approves actions. This is "later", in no phase.
- The owner's own browser tab, attached through an extension. This is "later", and no lane builds it.
- A Linux desktop as a computer the owner watches. A third-party virtual machine tool. A cloud machine for a bot.
  A guest kept warm, or one saved to disk between uses. A guest for a hosted person.
- A general unsandboxed host shell as a default.

## 15. Operating it

- **The deployment profile.** The design assumes a shared, always-on Mac that is normally locked, with disk encryption,
  no automatic login and other workloads under another account, which may include another installation (section
  16). `xinud` lowers the priority of its own background work
  when the machine is loaded, admits fewer runs, and never assumes it has the machine to itself.
- **Staying up and coming back** (R-332, D108). The host may be a laptop with its lid closed. Xinu Host checks the
  settings that keep it awake and bring it back after a power failure and shows each as a row of Health. On battery
  the daemon goes on, says so under 20 percent and pauses under 10. "Restart the Mac" is the owner's signed act that
  pauses, tells every device when the Mac is expected back, and leaves the restart to the administrator's hand. The
  sign-ins after it are made at the Mac, or from elsewhere through a door of the system that lane L85a measures.
- **After a reboot** such a host shows its disk-unlock screen and nothing runs until the owner logs in once. The daemon
  cannot report this itself, so the phone keeps a pending local notification. It fires 30 minutes after the next
  delivery the daemon told it to expect, or after 26 hours of silence, whichever is earlier, and says that the Mac may
  be waiting for a login (R-122). Every contact pushes it forward. The app always shows when the host was last seen, and
  says so when the device itself has no network, or no way answers (R-359).
- **While locked** the daemon, the connectors, the scheduler and the browser are meant to work; spikes E3 and E6 prove
  it. Anything that needs an unlocked session is routed to a node or reported as unavailable, from the capability table
  of section 10.
- **The first evening** (R-118). "Set up" is one screen in both apps: pair, spending limits, one model key, ask
  something, backup, connect accounts, voices. The first answer comes before any account. A first real account can be
  connected when one backup set exists, the owner has retyped part of the recovery key, and an automatic light test has
  passed on that set. The owner's own full drill is due within 7 days. Further accounts can be added until then; after
  that, none until it has passed.
- **Secrets are entered** only in a secure form in Xinu Host or a chat app, which goes straight to the helper. A bot
  that is given one in chat says so and asks the owner to use the form.
- **Connector sign-in** is a state, not an error: an account that needs signing in again shows in the inbox with one
  button, and runs that need it wait as `needs_owner`.
- **Backup and restore.** Backups run nightly and keep 14 daily and 8 weekly sets. The build itself has proven one full
  restore on a clean account before any real data, and the owner's drill is repeated every 90 days. A restore can always
  finish (R-113): the files are checked and put in place first, the database is opened once, and the rest is part of the
  start (section 3.1). After a restore:
  - The ledger is applied first. The daemon has a new identity key and a new epoch, and every account signs in again.
  - The system starts paused. Pending actions are expired, a dispatched action without a result is `unconfirmed`,
    automations are paused, and grants are suspended until the owner signs each again under the new epoch.
  - The phone pairs again without unpairing: it pins the new key by QR code and six digits, drops its mirror, and keeps
    its outbox, ledger ids and last audit hash. It sends its ledger ids first, and the daemon applies any it lacks
    before serving a snapshot.
  - Outbox items from before the restore are shown and sent only when the owner taps them. A decision is never sent
    again.
  - The first audit row names the set and the hash it resumed from, and the phone shows the gap.
- **Quotas.** Blobs have 20 GB, each browser profile 6 GB and logs 2 GB. Together with a floor of free disk, these stop
  the assistant filling a machine it shares. Below the floor a question of the owner is still answered while 500 MB are
  free, without new files or a browser.
- **Dates.** Health lists every clock that can stop something in one place: the phone build, the Mac profile, the
  developer membership, the relay's bill, sign-ins, grants and the restore drill. Each has a notice 14
  days ahead. Another row says when macOS may restart the host by itself.
- **Updates.** Xinu Host updates on the owner's signed act in either app, from anywhere, from a signed and notarised
  build that the helper checks itself. A build that is not good after 2 minutes is left for the one before, by the
  helper itself when the data did not change shape. App and daemon state the protocol range they speak; a side that
  is too old says so and keeps its mirror, its outbox and Stop (R-334, lane L86, before the gate "Daily").
- **Long work** runs in legs of 50 steps: at each boundary code writes a checkpoint and lets the run go on while its
  budget, its deadline and its mandate allow, and otherwise makes it wait with the reason (R-338, lane L87). When no
  route works the bot says which kind of "not yet" it is and what it can do instead (R-339).
- **The phone build.** TestFlight carries beta builds. Continued personal use rests on a build signed for the owner's
  registered devices, which lasts a year. The daemon, not a hosted schedule, tracks when the installed build expires and
  raises a card 14 days before. If the host is down, the phone's own local notification covers it.

## 16. A hosted installation beside the operator's own

Everything above describes one installation. A machine may carry a second one for another person, hosted by the
machine's administrator, who is called the operator (R-240 to R-256, D80 to D89). An installation is the whole of
sections 3 and 4 once more, in a standard account and on an encrypted volume of its own. Nothing is added inside the
daemon to tell people apart, because a daemon never holds more than one. The first delivery hosts one person.

```
the host
  /Applications/Xinu Host.app                the operator's own copy; also holds xinu-install and xinu-warden
  /Library/Application Support/XinuHost/     owned by root
    registry/<generation>.json               one record for each hosted installation; none for the operator's own
    releases/<generation>/                   the hosted installation's own copy of the app, its link and its journal
    drop/<generation>/                       the operator's acts and the level, for that installation to read
    status/<generation>/                     fixed fields that installation's helper writes, for the operator to read
    acts.jsonl, warden.json, receipts/       what was asked and done; what the warden measured; what a removal left

  the operator's account                     the hosted account
    Xinu Host, from /Applications              Xinu Host, from releases/<generation>/current
      xinud  127.0.0.1:47615, TLS                xinud  127.0.0.1:(47615 + generation), TLS
    Keychain of that account                   Keychain of that account
    data volume, encrypted (R-260)             data volume, encrypted, with a size limit
                                                 home, temporary files and caches of every child are on it
```

- **The registry holds hosted installations only.** A record binds an account, a volume, a generation that is used
  once, a port, a release folder and the limits. The operator's own installation has no record, reads none and
  cannot be named by the operator's command, so nothing the command writes or loses can move it. A hosted helper
  keeps its generation and volume in its Keychain and does not start when its record is missing or changed (R-242,
  D89).
- **Its own copy of the app.** Each installation runs from its own folder that root owns and moves to a new build by
  itself: its owner agrees on the phone, the helper makes a backup, and only then does the operator place the build.
  Nothing switches two installations at once, and a bad build takes one down (R-254, D88).
- **The warden and the budget.** A host is measured before it hosts. The first delivery allows two installations, the
  operator's own and one hosted, and no third. Each keeps to one budget, which needs a small browser for everybody, one heavy job on the
  host at a time and no virtual machine out of the reserve. One small root service measures the hosted account and
  the host every few seconds and writes a level: `green`, `amber` or `red`. The hosted installation gives way by
  that level: first background work and heavy jobs, then the browser, never chat. Over its budget the warden stops
  the whole hosted account, and after the third stop in a day it stays off. The operator's own installation is never
  slowed or stopped by any of this. The one thing of ours that both installations touch is an empty lock file for
  heavy jobs, which says taken or free and nothing else (R-246).
- **Reach.** Each installation has a link of its own: its own `xinu-link`, key and socket, in its own account (R-360). The
  person's app dials the key from the invitation and checks it in every handshake, so no byte of a request reaches a
  daemon it did not pair with. The person needs no network of their own and shares none with the operator.
- **Joining.** The operator's command prints an invitation. The person's app shows the notice
  first, pairs only with the daemon the invitation names, and only if it is hosted and has no owner. After pairing
  the person signs the notice; until then the gateway answers `notice_pending` to everything off a short list
  (R-247, R-255).
- **One pairing in the app.** Everything an app stores belongs to the daemon whose keys it pinned. It moves to a
  restored daemon only with that daemon's proof, and to another bot only after a completed wipe (R-245).
- **Recovery belongs to the person.** The recovery key is made and shown on the person's phone. The nightly set goes
  to a relay folder on the installation's volume; a paired device fetches the sealed files, stores them where the
  person chose and checks them. A new phone needs the code at the host and proof of that key. A tool in the Mac
  release opens a carried copy with the key alone (R-252, D87).
- **The operator** adds, checks reach, lists, stops, starts, limits, places and removes a hosted installation with
  `xinu-install`. The command talks to no daemon and reads no store. It reads a status file of fixed fields as
  untrusted input and the system's own facts first. Each act that changes something is logged outside the
  installation and becomes an audit row inside it (R-247, R-249).
- **What a hosted installation does without at first:** virtual machines, containers, local models, the host's
  screen and input, the Mac's own stores, the host's folders, nodes, and any export by the operator. The daemon
  refuses them and the helper refuses them again (R-250).
- **After a restart** nothing runs until the disk is unlocked and each account is signed in. The reminder of section
  15 works for each installation by itself.
- **Leaving.** The person makes and carries a last copy and signs; the operator's command then ends the link,
  lets the installation end its connections, deletes what the plan lists and writes a receipt of what was removed
  and what stays with others (R-249).

Two installations share the machine, macOS, the app's identity with the permissions macOS gives for the whole
machine, Chrome's program files, and nothing else (R-243). What the operator could
read of a hosted installation is everything, and its owner is told so before they pair (D84). On a Mac of their own
nobody but the person could look in. The contracts are in `07-contracts.md`, section 14, and the proof is the
isolation suite of `06-verification.md`, section 4.25.

## 17. The house

Section 29 of the rulings (R-460 to R-489); lane L92; the names in `07-contracts.md`, section 13.22.

- **One process meets the house.** `xinu-house` is a second child of Xinu Host's helper. It is the only program
  that dials an address of the home network, its dialer has no way to the internet, and it holds no content of the owner
  but the state of his devices. `xinud` speaks to it over one channel and still dials no private address itself,
  except for Chrome the one device whose page the owner has let through (R-732).
  macOS asks "Local Network" once, for Xinu Host (R-462). The program reaches the world only through three
  ports (the helper, what was heard, the one dialer), so the whole of it is built and tested against simulated
  devices on the loopback interface before it meets his network (lane L92a, then L92j).
- **One interface; one driver first.** `HouseDriver` has `matter` (our own controller on the library
  `matter.js`, joined to a device beside Apple Home or the Alexa app as one more controller, by the code that
  app shows). It is the only driver of the first slice (E24). `hue`,
  `shelly` and `hass`, for a Home Assistant that is already in a house, are built when a house needs them. A
  bridge is a row of the house; where it has a key of its own, the key goes from its button into the helper's
  secret store: no account and no form. A maker without one of these gets a connector described as data, or one
  the bot builds as a system of L41. The host carries no radio of its own: a device on Thread, Zigbee or Z-Wave is
  reached through a border router or bridge that is there (R-461, R-467, R-468).
- **The home network is known.** It is asked once on a signed sheet and held as a mark that names no network. On
  another network local work stops in 10 seconds and the screens say so (R-464, R-487).
- **Finding is listening.** The process hears what announces itself and scans nothing. A new device is one card,
  offered through `Attention.offer` (R-465).
- **The model of things.** Rooms, devices, parts, groups and scenes, with a closed list of abilities. A tile is a
  part. Every value carries its time and its source: told, read, set or assumed (R-469, R-471). Rooms is drawn
  by the apps from this typed data, and by no kit for bot-made screens (lane L92i).
- **A tap** goes from the app to `POST /house/act`, through the policy engine, to the process and the device, and
  comes back as `house.changed`. The measure is 300 ms at home and 700 ms away at the 95th percentile, with no
  model and no new process on the way (R-472, R-473).
- **Three classes of acts,** set by code: `open`, `safer` and `guarded`. A guarded act carries the owner's
  signature to the last hop, and the process checks it again. Where a text from outside was read and the
  owner named nothing at home, there is one card for the run, which says so; where no message of theirs is there, the
  operation refuses by the labels the daemon recorded, before the policy asks, with no card and no notice. The
  owner's own order counts whatever was read beside it (R-476 to R-478, R-709).
- **An automation of the house is an automation of section 11.** It has a job in code with the runner `house` and
  a trigger of the kind `house`. A model writes the typed rule once; code writes its sentence, replays it against
  the log and runs it. History and "why" are answered from the log (R-479 to R-483).
- **Kept small.** The state, and 30 days of the log; after that counts for each part. "Home" or "away" for the phones he
  named, for 30 days. A camera's picture passes only while the owner looks at it (R-639), or as one still that a
  model answers a question from, and nothing of it is kept unless they say so (R-726). Two
  installations on one host never share a house (R-486).
