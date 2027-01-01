# L37. Telegram

| | |
|---|---|
| Phase | L37a: 3. L37b: later, in no phase gate; built only if the owner asks |
| Size | L37a: M. L37b: M |
| Needs | L13b, L16, L19b, L20a, L36a. The later slice adds its own needs, in "Slices" |
| Unblocks | L37a: L33, L37b |
| Branch | `lane/L37a-telegram-bot`, `lane/L37b-telegram-account` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Telegram is a built-in channel (R-100): read and search chats, trigger on a new message, draft a reply and send it
under the rules for texts (R-028), so every message asks. It is built in two slices that share one tool, one trigger
source and one set of sending rules.

**L37a** uses the route the service itself offers for assistants: the owner makes a bot, connects it to their account
in Telegram's own settings and chooses there which private chats it may see. No client library, no child process, no
public address. Its limits are the service's, and the owner is told them before connecting:

| | L37a, connected bot | L37b, full account |
|---|---|---|
| Chats | Private chats the owner selects in Telegram. No groups, no channels | Any chat on a signed list, groups too |
| History | Nothing from before the connection. Xinu Bot keeps what arrives, 90 days | The service's full history, read live |
| Search | Over what Xinu Bot has kept | The service's own search, one listed chat at a time |
| Host offline or paused | The service keeps undelivered updates at most 24 hours; older ones are lost, the owner is told, and what was stored before is withheld (rule 21) | Nothing lost |
| Deletions | A message deleted at the service is deleted here when the update arrives; one missed in a gap stays until it ages out | Read live |
| Replies | Only to a chat with an incoming message in the last 24 hours | Any listed chat |
| Risk | The sanctioned route. A bot token to guard | Terms and account risk the owner must sign for |

**L37b** signs in as the owner's whole account with the service's client library. The service's terms restrict using
its data with AI and it watches unofficial clients, so L37b has a gate before it starts, a signed acceptance, and is in
no phase gate. It also needs the two-step password typed into Xinu Bot's secure form, an exception to R-098.

In both slices the helper has no part in a send: accepted risk 15 of `04-security.md` must name Telegram.

## Slices
| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L37a, connected bot | 3 | L13b, L16, L19b, L20a, L36a | 1 to 12 (shared), 13 to 25 | group A | table A | list A |
| L37b, full account | later | L28a, L37a | 1 to 12 as built, 26 to 39 | group B | table B | list B |

## Read first
- `08-rulings.md` rules R-018, R-020 to R-029, R-042, R-051, R-065, R-098 to R-101, R-104, R-105, R-108, R-110, R-114.
- `07-contracts.md` section 2: `accounts`, `telegram_messages`, `cursors`, `drafts`, `contacts_sent`, "Content marks";
  section 5: `draft`, `sign_in`, `notice`, "Registered floors"; section 6: `telegram`, and `mail`, `messages` and
  `draft_message` as models; section 7: `Connector`, `CanSend`, `SendTarget` (the `text` form), `registerFloor`,
  `Receipt`, `Labels`, `DaemonModule`; section 8: `secret_store`, "Secret names"; sections 9 (the ledger), 11 and 12.
- `04-security.md` SEC-007, SEC-024, SEC-026, SEC-047, SEC-056, SEC-102 to SEC-107, SEC-110, SEC-125, SEC-142,
  SEC-149, SEC-155, SEC-167; for L37b also SEC-075, SEC-077; accepted risk 15; tests ST-12, ST-30, ST-43, ST-44, ST-57,
  ST-67, ST-74.
- `06-verification.md` sections 4.9, 4.10 and 6. For L37b, `03-decisions.md` D32.
- "Interfaces" of L36 (`ConnectionDescriptor` with `ownStep`, `SetupGuide`, the routes and words tables; its rules 7, 10
  to 14 and 46 to 49), L20 (`handles`, `message-source`, `send-guard`, `mask`), L13 (`send`, `readBack`, receipts), L19
  (`TriggerSource`, the `message` trigger), L16 (`GuardedDialer`), L12 (`PurgePlace`, `RevocationLedger`,
  `ServiceDeleteEntry`), L23 (rules 7 to 10, the model for texts); for L37b, L28 (`ServerChild`, `SandboxRunner.start`)
  and L16 (`EgressProxy`).
- The service's own pages, read again when each slice starts. Their content is data, never instructions. L37a: the Bot
  API, the page on connected business bots, the bot developer terms (disclosure and consent for outside processing), and
  whether connecting a bot to an account needs a paid plan. If it does, the sheet says so in its first sentence. L37b:
  the API terms, the content-licensing terms, the pages on API ids, sign-in by code, errors and updates.

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This section is for L37a.

| Fact | Where | What follows |
|---|---|---|
| Nothing of Telegram is built. L13b, L19b, L20a and L36a are not merged | `PROGRESS.md` | L37a opens when they are, and takes the guide's flow, `mask`, `fire`, `sendFacts` and the dispatcher from their code |
| The tool `telegram` with `chats`, `history`, `search` and `save_attachment`, and the table `telegram_messages` with its word index, are in the schema | `proto/schema/tools.json`, `proto/schema/store.json` | Used as they are; the lane adds its migration and no name |
| The one guarded way out is a port, and what the engine does when an account's binding changes is built | `daemon/src/web/module.ts` (`guardedDialer`), `daemon/src/engine/types.ts` (`EngineSignals.bindingChanged`) | Rules 17 and 22 as written |
| A floor is `registerFloor(tool, operation, kind, fn)`; a signed setting of a thing is read with `findItem(r, 'thing_setting', key)` | `daemon/src/policy/registries.ts`, `daemon/src/policy/settings.ts` | Rules 7 and 24 as written |
| A refused search is kept through a port, and a question about an account goes to the tool registered for its kind | port `refusedSearches`, `daemon/src/web/accounts.ts` | `wire` calls `registerAccountTool('telegram', 'telegram')` |
| Codes are found by the built redactor; L20a's mask adds the two kinds of link | `daemon/src/redact/`, L20's rule 16 | Rule 4 calls L20a's mask and writes no pattern of its own |

The brief is right as it stands in every rule. The service asks for the eight steps of rule 13 and no sentence can
take one of them away: only he can make a bot at the service and choose his chats there.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| A bot he makes at the service, its token, and the chats he chooses in Telegram's own settings: about five minutes, along the guide | When he says "connect Telegram" | Telegram is not read |
| One signature on what is read and kept (rule 24) | At step 6 of the guide | Nothing is fetched |
| One signature for each message that is sent (rule 7) | Each reply | Nothing is sent; the draft waits |
| The live check of list A, with his own account | At the gate | The gate stays open |
| L37b: his word that he wants the full account at all, after reading its terms and risk | Never asked unless he raises it | L37b is not built |

## In scope
- **L37a.** The descriptor and guide on L36a's flow. The Bot API client with long polling. The store of received
  messages with retention, withholding, deletions and purge. The `telegram` tool, the trigger source, `send` and
  `readBack` as channel `text`, the floor of every send. The `TelegramBackend` seam that L37b plugs into.
- **L37b.** A second back end: one sandboxed child for each account that runs the service's client library, sign-in by
  code, the signed chat list, the build of the library from source. The terms note and the signed acceptance.

## Out of scope
| Not here | Owner |
|---|---|
| The bot as a member of a group (see "Defaults for open points" for why) | a later change request |
| Secret chats, calls, stories, gifts, payments, profile edits, reactions, edits, deletes, forwards, joining | nobody |
| Marking read, typing, online status, hiding a status, keeping disappearing content | nobody |
| A voice sampler from Telegram messages; standing grants for a Telegram contact | nobody; a later change request |
| The policy for texts, the dispatcher, the trigger framework, the connect flow, which provider may get private text | L06, L13b, L19b, L36a, L06 with L04 |
| A hand-off of a draft to Telegram's own app | nobody; the card offers "Copy text" (R-108) |

## Interfaces
No route, event, table or card kind is added. L37a builds `telegram_messages` of 07 and its mirror.

```ts
// daemon/src/connectors/telegram/backend.ts (L37a). The tool, the source and the sender use only this seam.
interface TelegramBackend { kind: 'bot' | 'account';
  chats(a: Account, query?: string, limit?: number): Promise<TelegramChat[]>;                   // chats in scope
  history(a: Account, chat: string, before: string | null, limit: number): Promise<TelegramHistory>;
  search(a: Account, query: string, o: { chat?: string; since?: number; limit: number }): Promise<TelegramMessage[]>;
  newSince(a: Account, cursor: string | null): Promise<{ items: TelegramMessage[]; cursor: string }>;
  describe(a: Account, chat: string): Promise<ChatFacts>;                    // for the target and the card
  canSend(t: SendTarget): Promise<CanSend>;                                  // 07; a channel is out_of_scope
  send(a: Account, chat: string, text: string): Promise<{ messageId: string } | { refused: string }>;
  sentBy?(a: Account, actionId: string): Promise<{ messageId: string } | null>;                  // rule 11; not the Bot API
  file(a: Account, chat: string, messageId: string): Promise<{ path: string; name: string; mediaType: string }> }
interface TelegramHistory { items: TelegramMessage[]; complete: boolean; since: number | null;     // what the store
  withheld: boolean }                                   // knows, and whether rows of this chat are withheld
interface TelegramChat { id: string; title: string; kind: ChatKind; lastAt: number }
type ChatKind = 'private' | 'group' | 'large_group' | 'channel';
interface ChatFacts { chat: string; title: string; kind: ChatKind; isPublic: boolean; count: number;
  members?: string[] }
interface TelegramMessage { ref: ThreadRef;              // set by the connector: L13's `thread`
  id: string; chat: string; chatTitle: string; kind: ChatKind; sender: Handle | 'owner';
  at: number; text: string; edited: boolean; replyTo?: string; hasAttachment: boolean;
  attachment?: { kind: 'photo' | 'document' | 'other'; name?: string; bytes?: number } }
function chatDigest(f: ChatFacts, connection: string): string;   // the SendTarget's membersDigest: SHA-256 of the
                                                       // canonical JSON of both; connection: rule 22's id, or the session's
```

**Module** (R-101): `{ name: 'telegram', core: false }`. It provides no port. It requires `connections` (L36a),
`GuardedDialer` (L16), `registerTriggerSource` (L19b), `purger` (L12), `revocationLedger` (L34) and L13b's registration
of senders. `wire` registers the descriptor, guide, tool, floor, sender, trigger source and purge place. The poller
starts in `work`, so nothing is fetched before the ledger was replayed. L37b adds its back end to this module.

**Account.** L37a: beside `connection`, `config` is `{backend: 'bot', botId, botUsername, userId, displayName,
connectionId, rights: string[], lastPollAt, keepDays}`, and the secret `connector.<account id>` holds the entry `token`.
L37b: `config` is `{backend: 'account', userId, displayName, chats: {id, access: 'read' | 'write'}[], includeDirect:
boolean}`, the entries are `apiId`, `apiHash` and `dbKey`, and the session lives in `telegram/<account id>/` (content;
no tool; left out of backups like `profiles/`). Positions are in `cursors`. `identity` answers service `telegram` with
the numeric user id as principal in both, so one Telegram user is one connection and the two back ends never serve the
same user at once.

| Tool `telegram` (deferred) | Parameters | Result | Effect |
|---|---|---|---|
| `chats` | `account?: string`, `query?: string`, `limit?: integer 1..50 (20)` | `TelegramChat[]` in scope | read |
| `history` | `account: string`, `chat: string`, `before?: string`, `limit?: integer 1..100 (30)` | `TelegramHistory`, newest first | read |
| `search` | `account?: string`, `query: string`, `chat?: string`, `since?: number`, `limit?: integer 1..50 (20)` | `TelegramMessage[]` | read |
| `save_attachment` | `account: string`, `chat: string`, `messageId: string` | blob reference | internal_write |

**Send action.** `tool: draft_message`, `operation: send`, `target`: the `text` form of `SendTarget` with the Telegram
account; `attachments` is empty. Subject: `{kind: 'contact', account, handle}` for a private chat, `{kind:
'conversation', account, conversation}` for a group. `Receipt.ref` is `{chat, messageId}`. The handle kind is
`text_chat` with the chat id. The voice channel is `text`; `MessageEvent.kind` is `text`.

**Descriptor.** `id: 'telegram'`, `group: 'chat'`, `route: 'built_in'`, `signIn: 'key'` with `registration:
'telegram_bot'` (L37a); L37b registers `id: 'telegram_account'`, `signIn: 'code'`, `registration: 'telegram_app'`, and
is listed only in a build that has it. `can: {reads: ['Read and search the chats you choose'], asks: ['Send a
message']}`.

**Words the owner sees**, beside those of L36:

| Step or case | Sentence | Button |
|---|---|---|
| Sheet (L37a) | "Needs setup once, about 5 minutes. Xinu Bot will see new messages in the private chats you choose in Telegram, from now on. It cannot see older messages or groups. It keeps their text for 90 days so it can search them. If Xinu Bot is off or paused for over a day, a message you delete in that time stays until then. What a task needs goes to this space's model providers, never to one that trains on it or may. It asks you before every message it sends." | "Connect to Work", "Connect to Personal" |
| Guide 1 to 3 | "Open BotFather in Telegram and make a new bot." "Turn on Secretary Mode for the bot." "Turn off joining groups for the bot." | "Open Telegram", "Copy the command" |
| Guide 4 and 5 | "Paste the bot's token." then "Checking the bot." then "Done", or what is missing in one sentence | "Paste" |
| Guide 6, signed | "Xinu Bot may read the chats you choose, keep their text for 90 days, send what a task needs to this space's model providers, and take the bot out of any group someone adds it to." | "Allow" (Face ID or Touch ID), "Not now" |
| Guide 7 | "Open your bot from your own Telegram and press Start. The link works once." On the Mac also as a code to scan. Then: "That was {name}." | "Open Telegram", "New link" |
| Guide 8 | "In Telegram open Settings, Chat Automation. Add your bot, choose the chats, and allow only replying." | "Open Telegram" |
| Connected | "Connected. {name}. Messages from now on are read." | "Done" |
| Too many rights | "Telegram gave the bot more rights than Xinu Bot needs. Leave only replying switched on." | "Open Telegram" |
| Another user | "Someone else tried to connect your bot. Xinu Bot ignored them." On a connection that exists: "That was {b}. This connection is {a}, and it stays as it is. {b} needs a bot of its own." | none; "Keep only {a}" |
| Token in use | "Another program is using this bot's token. Make a new token and paste it." | "Paste" |
| Connection ended | "The bot was disconnected in Telegram. Connect it again there to carry on." | "Open Telegram" |
| Gap | "Xinu Bot was offline for {n} hours. Telegram keeps new messages for a bot for one day, so some are missing. Older messages are set aside until each chat writes again. Open Telegram to see what arrived." | "Keep older messages", "Open Telegram" |
| Rights or connection changed | "What your bot may see in Telegram has changed. Older messages are set aside until each chat writes again." | "Keep older messages" |
| Reply window | "Telegram lets the bot reply only within a day of their last message. Send this one yourself." | "Copy text" |
| Bot added to a group | "Your bot was added to {title}. Xinu Bot left it." | none |
| Told to wait | "Telegram asked Xinu Bot to wait {n} minutes. Nothing is lost." | none |
| Terms (L37b) | "Telegram limits how its messages may be used with AI. Xinu Bot reads only the chats you list. It sends their text to the model providers of this space, which do not train on it. Telegram may limit or close an account that uses an app like this one. That risk is yours." | "I accept" (Face ID), "Not now" |
| Code (L37b) | Mac: "On your phone open Telegram, Settings, Devices, Link Desktop Device. Scan this code." iPhone: "Approve this sign-in in Telegram." | none; "Open Telegram", "Use my Mac to scan" |
| Password (L37b) | "Telegram asks for your two-step password. Xinu Bot passes it on and does not keep it." | "Continue" |
| Chat list (L37b) | "Xinu Bot reads only the chats you tick. Their text goes to this space's model providers." | "Save" (Face ID) |
| Session or account (L37b) | "Telegram ended this session. Sign in again to carry on." "Telegram has limited or closed this account. Xinu Bot stopped." | "Sign in", "Open Telegram" |
| Large group (L37b) | "{title}, a group of {n}. Xinu Bot cannot list its members." | "Send" (Face ID), "Deny" |

## Behaviour
**Shared by both slices** (built in L37a)

| # | Rule |
|---|---|
| 1 | **One seam.** The tool, the trigger source and the sender call `TelegramBackend` and nothing else. L37a registers `bot`; L37b registers `account`. A rule below that names no back end holds for both. |
| 2 | **Providers.** Every result, firing and stored row is `private`, and nothing derived from one loses that label. The general rule then holds on every path (R-114, SEC-110): a provider whose `trains` is `yes` or `unknown` gets none of it, whether in a turn, a fail-over, a compaction, a child, an embedding or a vendor runtime, and also when the entry changes or the account is removed later. This lane has no check of its own. `sample` is not implemented, so no voice is learned from Telegram. |
| 3 | **Scope.** A chat is readable only when the back end has it in scope: for `bot`, a private chat that delivered under the owner's own connection and is not withheld (rule 21); for `account`, a chat on the signed list. Any other chat id answers `not_found` and no request is made. `search` without `chat` covers at most 10 chats in scope. |
| 4 | **Labels.** Every result is `private` and `untrusted` with `privateSources` from `sourceRef(account, chat)`. A sender's name is content and never owner input (SEC-007). Text is plain, cut to 4,000 characters a message and 60,000 a result. Codes and sign-in links are masked with L20a's `mask` (SEC-056). Messages from the service's own notification account are never returned. |
| 5 | **Trigger source.** `poll` calls `newSince` and returns `NewItem`s, oldest first, at most 100 a chat, with `dedupeKey` `telegram:<account id>:<chat id>:<message id>`. L19b moves the position with the firing in one transaction. The owner's own messages never fire. No model call. |
| 6 | **Status.** Xinu Bot never marks a message or chat as read, never sends a typing or other chat action and never sets an online status. Each back end has a closed list of calls, checked in code, and none of these is on it. Disappearing content is never opened, saved or returned. |
| 7 | **As a text.** `registerFloor('draft_message', 'send', 'telegram', fn)` returns a reason for every send, always (R-104, SEC-167), so in every mode, for every bot and beside any grant, planted ones included, each message asks. The card offers only "once" and "deny"; `send_if_allowed` makes a draft card, unless the owner ordered this message in their open app (R-713, point 11). An automation can prepare a reply; it cannot send one. |
| 8 | **Target.** `canSend` is asked with the whole target and must answer `ok`; anything else is 07's word for the reason. `participants` is the one handle for a private chat, every member for a group of at most 200, and otherwise the title, kind and member count, which the card says. A channel is never a target. `chatDigest` is taken at resolve and, through `liveTarget`, compared at prepare and at dispatch; a difference refuses the send and a new card shows the change. |
| 9 | **The card** shows the account, the chat's full title and kind, each member or the count, a line "public group" where true, and the exact text (SEC-102). |
| 10 | **Plain text.** One text message of at most 4,096 characters, no formatting, link preview off, no attachment, no scheduling, no silent flag. A longer text is refused at prepare and never split. |
| 11 | **Receipt.** The service's message id gives `submitted`. If none arrives in 30 seconds the action is `unconfirmed`. `readBack` answers a receipt only when the back end can name the message this very action made, as L37b's can by its own random id; the Bot API cannot, so it is `null` there, and an equal text in the chat is no evidence (R-131). The owner settles it. Nothing is sent twice (SEC-107). A refusal by the service is a proven `failed` with its reason and is not retried. |
| 12 | **Limits and files.** SEC-105 applies, plus 20 sends a day for each account and 3 seconds between sends. A message carries only the kind, name and size of an attachment. `save_attachment` saves one photo or document of at most 20 MB as an `untrusted` blob, at most 10 a call. Voice notes, video, stickers and animations are never fetched. |

**L37a, the connected bot**

| # | Rule |
|---|---|
| 13 | **Set up once.** The guide `telegram_bot` belongs to one personal account and one bot serves one connection. Its eight steps, in this order: make the bot; turn on the mode that lets it be connected to an account; turn off joining groups; paste the token into the secure form; the token check; the signature (rule 24); the one-use link; the connection (rule 15). Nothing is fetched from the bot's updates before the signature. The name offered for the bot does not contain the service's name. |
| 14 | **Token check.** With the token `xinud` asks who the bot is. It must be connectable to an account, unable to join groups, and have no webhook set; otherwise the step says which is missing. A webhook found is never removed by Xinu Bot. The token is only in the bundle. Request addresses contain it, so the client logs method names only and scrubs errors (SEC-047). A new token of the same bot goes on where it was. A token of another bot repeats steps 7 and 8 for the same user. |
| 15 | **The owner first, then the connection.** `ownStep` answers the bot's own link with 32 random bytes as its start parameter, kept in memory for 10 minutes and good for one use; "New link" ends the earlier one. The start message with exactly that parameter fixes the numeric user id of whoever sent it, and the sheet shows the name. Any other message to the bot changes nothing. Only an enabled connection of that user id counts; it is the identity, and proof is the display name with "Messages from now on are read". Until then `xinud` holds in memory only the connection id and user id of each connection update, so that a connection made before the link still counts once its user is fixed. No message, name or title is stored before the link step and before the connection of that user. If the ten minutes end or the daemon restarts, step 7 starts again. On a connection that works, a link opened by another user answers `pending_identity` `other_account` with `keep` and `cancel` only (L36 rule 47), as another user needs a bot of their own. A connection by any other user is ignored for good: its updates are dropped unstored and the owner gets one notice. |
| 16 | **Rights.** The bot needs the right to reply and no other. If the connection grants more (read marks, deleting, profile, gifts, stories), the row is "needs you" with `setup_incomplete` and its sentence, and tools and triggers stop until the owner has removed them; polling goes on so that nothing is lost. Without the right to reply, reading works and `canSend` answers `no_right`. |
| 17 | **Transport.** Long polling, 50 seconds a request, to the one origin of the Bot API on port 443 through L16's `GuardedDialer`. No webhook, no public address, no other host. Only these updates are asked for: connection, new, edited and deleted messages of the connection, the bot's own membership, and, while step 7 is open, messages to the bot. One poller for each token; the answer "another poller" stops polling with `key_rejected` and the "token in use" sentence. While `accounts.paused` is set there is no poll; an answer that comes after a pause is dropped by its `generation` and its position does not move. |
| 18 | **Closed method list.** The client can call: who am I, webhook info, get updates, get the connection, send text on behalf of the connection, get a file, leave a chat. Nothing else exists in `methods.ts`; a test lists it against this rule. |
| 19 | **The store.** The Bot API has no history and no search, so each new message of the connection is written to `telegram_messages` with its labels, in the transaction that moves the update position in `cursors`. An edit replaces the text. **A deletion at the service** first appends a ledger line of kind `service_delete`, with keyed digests of the chat and message ids and no text, then deletes row and mirror in the transaction that moves the position; a repeat adds no line. This lane's `PurgePlace` has `dropDeleted`, so a restore from an older set applies the line before the daemon serves. A deletion that was never delivered cannot be known, and the sheet says so. Rows older than `keepDays` (90) are deleted daily, and all rows of an account go when it is removed. With `keepDays` 0 the firing is written first; then sender, title and text go, after one hour at the latest, and the bare row after a day. "Forget this chat" on the row opens L12's purge for that chat. `history`, `search` and `newSince` read this table only. |
| 20 | **What it cannot see.** Nothing sent before the connection, no group, no channel, no chat the owner did not select in Telegram, and nothing older than the store keeps. The service does not list the chats the owner selected, so a chat is known only once it delivers. `history` says where its knowledge starts (`complete: false`, `since`) and whether rows are withheld, so that a bot does not report an empty past as fact. |
| 21 | **Gap and withheld history.** Updates that the host did not fetch within 24 hours are gone at the service, deletions and changes of the owner's choice of chats among them. When more than 24 hours passed since the last successful poll, a pause included, or the update position is missing after a restore, every stored row of the account gets `withheld` before the first new update is stored, and one `notice` gives the gap sentence with the hours. L07's `registerDigestGaps` gets the same hours, so no digest claims them. The same happens at a change of rights or of the connection (rule 22). A withheld row answers no `chats`, `history`, `search`, `newSince` or recall, and `canSend` answers `out_of_scope` for its chat. A new message from that chat clears the mark for that chat only, as it shows that the chat is still selected. The notice's `keep` clears it for all chats, and needs no signature. Withheld rows age and are purged like others. The pause sheet says that messages may be missed after a day. |
| 22 | **Connection changes.** A new connection update of the pinned user replaces `connectionId` and `rights`, raises `generation`, calls L03's `EngineSignals.bindingChanged(t, account)` in the same transaction, which makes every waiting send of the account `superseded`, and applies rule 21. The connection id is part of `chatDigest`, so an approval given under the old one matches no later target; the sender submits under the id it compared, and answers `EffectNotApplied` when that id is no longer in force. A connection that is switched off or removed gives `revoked` with its sentence; the token stays, and the rows stay withheld until they age out. |
| 23 | **Reply window.** `canSend` answers `reply_window` unless the store holds an incoming message of that chat from the last 24 hours. For that and for `no_right` the draft card shows the sentence and "Copy text", which copies and records nothing; nothing is dispatched, and there is no `handoff`. |
| 24 | **Groups and strangers.** At step 6 the owner signs one `thing_setting` with key `telegram.<account id>.setup` and the version of its words: what is read, how long it is kept, where it goes, and that the bot leaves any group or channel it is added to. Under that item a membership update is answered by leaving at once, with an audit row written before the call and one notice. While no item for the current words is in force there is no poll, and so no leave. A message sent to the bot itself, by anyone, is dropped unstored; rule 15's start message gives only a user id. |
| 25 | **Remove and budget.** Remove deletes the store, the positions and the bundle, and tells the owner to remove the bot in Telegram's settings and to revoke the token, since the bot cannot end its own connection. The daemon grows by at most 15 MB; the store stays under 200 MB, oldest rows first. |

**L37b, the full account** (later)

| # | Rule |
|---|---|
| 26 | **Gate before the slice.** Before the first commit the builder reads the service's API terms and content-licensing terms again and writes `docs/plan/spike-results/L37-terms.md`: the date, the clauses on AI use, on unofficial clients and on status, and what changed since this brief. The owner reads it and says go, or the slice is not built. |
| 27 | **Acceptance.** Before set-up the owner signs the terms sentence: a `thing_setting` with key `telegram.<account id>.terms` and the version of the words. A build with changed words sets `accounts.paused`; the resume is offered once the owner has signed the new words. |
| 28 | **Set up once.** The guide `telegram_app` belongs to one personal account: the service allows one app id for each phone number. The title offered is "Xinu Bot". `apiId` and `apiHash` go through the secure form into the bundle. |
| 29 | **Code.** `POST /accounts/{id}/oauth/start` answers `OAuthStart` with `show: 'code'`, whose `url` is the sign-in link and whose `expiresAt` is the link's end, about 30 seconds. The app draws it as a code in the Mac app, or opens it on iPhone, and asks again when it ends. Completion comes from the child, not from `/oauth/finish`. Five minutes without approval is "Not finished". A sign-in as another user id is `pending_identity` `other_account` (L36 rule 47); a session the owner does not keep is ended at the service and dropped. |
| 30 | **Two-step password.** When the child asks, the secure form posts the entry `password` to the bundle. `xinud` passes it to the child once and stores the bundle again without it at once, accepted or not. At every start an entry `password` is removed before anything else. Three refusals stop the flow for one hour. |
| 31 | **Sandbox.** One child for each account, started with `SandboxRunner.start`: it may write only `telegram/<account id>/` and reaches only the hosts of `dc-ranges.json` on port 443, through a credential from `EgressProxy.issue` with `client: 'child'` (SEC-075, SEC-077). It speaks JSON on standard input and output. The keys arrive on standard input, never in an argument or the environment. |
| 32 | **Session storage.** The library's database is encrypted with `dbKey`, 32 random bytes made by `xinud` and kept only in the bundle. The message and file databases are off, so no history is on disk; this back end writes nothing to `telegram_messages` and reads live. Secret-chat support is off, so the session can neither accept nor read one. |
| 33 | **One session, one process.** A lock in the folder refuses a second child. The folder is in no backup; after a restore the account needs a new sign-in, and the old session is on the list of things to end (SEC-125). |
| 34 | **Closed request list.** `client.ts` passes only the request types in `allowed-requests.ts`: parameters, the two sign-in steps, own profile, chat list and chat info, members, history, search in one chat, one message, file download, send text, log out, close. Anything else throws before it reaches the child. |
| 35 | **Running and waiting.** The child runs while an enabled automation or a tool call of the last 15 minutes needs the account. A crash or 30 seconds without an answer restarts it after 1, 5 and 15 minutes; three failures in an hour give `server_unreachable`. The client keeps to 1 request a second and 20 history or search requests a minute. A wait the service asks for is kept: a read waits up to 60 seconds, then answers `timeout`. |
| 36 | **Session ended.** A revoked, expired or unknown session gives `revoked`. A session ended for duplicate use is wiped and treated the same, with an audit entry. A deactivated or restricted account sets `accounts.paused`; nothing retries. |
| 37 | **Listed chats.** `config.chats` is empty and `includeDirect` false at first. The list changes only by a signed policy change; the picker uses `choices` of L36. `write` is a second signed choice, and `canSend` needs it. |
| 38 | **While offline.** Updates are hints. After any gap `newSince` reads each listed chat from its stored position, so nothing depends on the update stream. More than 500 waiting messages in one chat fire for the newest 500 and give one `notice`. A chat newly listed starts at now. |
| 39 | **Remove and budget.** `revoke` logs the session out at the service and closes the child; then the folder and the bundle go. With 500 chats the child stays under 150 MB resident, the folder under 300 MB, and a stopped child costs nothing. |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **The service can read every chat with the bot.** Approvals, codes, sign-in links, full digests, raw files and pictures of a screen stay in the paired app. Health and money detail goes only by the owner's own order or their "Send" (R-713, point 11). What goes to Telegram suits the person who reads it there, or is a generic line with a reference that only the app resolves. No mode changes this. |
| S2 | **Stored text follows the space (R-262).** Text kept from a chat is used only with a provider signed `no` for that space, or a local model. |

## Files
```
A  daemon/src/connectors/telegram/{descriptor,guide,backend,connector,source,send,tool}.ts
A  daemon/src/connectors/telegram/bot/{client,methods,poller,link,store}.ts   daemon/src/store/migrations/ (the table)
A  daemon/test/telegram/**      daemon/test/support/fake-telegram/bot-api.ts
A  apps/shared/Packages/XinuFeatures/Sources/Connections/Telegram/{Sheet,ChatRows}.swift   .../Tests/TelegramTests.swift
B  daemon/src/connectors/telegram/account/{client,allowed-requests,session,backend,guide}.ts and dc-ranges.json
B  native/telegram-child/{main.cpp,CMakeLists.txt}      tools/{build-tdlib.sh,measure-telegram.ts}
B  daemon/test/telegram/account/**      daemon/test/support/fake-telegram/child.ts
B  .../Connections/Telegram/{CodeView,ChatList,TermsSheet}.swift      docs/plan/spike-results/L37-terms.md
```
L37b only: the library is the service's own, under the Boost Software Licence 1.0, built from source at a pinned
commit. D32 does not list that licence; the change request that starts L37b adds `BSL-1.0`. It links OpenSSL
(Apache-2.0) and the system's zlib. The child is signed and shipped inside the host app.

## Tests to write first
**Table A, slice L37a** (against a local fake of the Bot API)

| Test | Level | Proves |
|---|---|---|
| `tg.setup`, `tg.token_check` | integration, UI | Rules 13, 14 and 24: each missing setting gives its sentence; a webhook is found and left alone; no update is fetched before the signature; the token is in no log, error, row or address log (ST-30) |
| `tg.owner_link`, `tg.two_candidates` | integration | Rule 15: a wrong, old, used or missing parameter fixes nobody; the owner and a second user connect in every order, at once and before the link: only the user of the link counts, and a canary in the other's name, title and messages is in no row, log or event; a restart at each step; a second user's link on a working connection changes nothing |
| `tg.flow_cases` | integration, UI | Connection never made; app closed at the last step; guide open on two devices; too many rights; another bot's token; a consumer account placed in Work |
| `tg.budget_taps` | scripted usability, iPhone and Mac | Set-up in at most 5 minutes with the fake pages, the signature included |
| `tg.methods_closed`, `tg.status_silent` | unit, integration | Rules 6 and 18: no call outside the list exists; after 1,000 scripted updates, reads and searches the fake saw no read mark, chat action or webhook call |
| `tg.store`, `tg.retention`, `tg.purge` | integration | Rule 19: store and position move together across 100 kills; an edit replaces; day 91 is gone; `keepDays` 0 fires once and leaves no text; removal and a purge leave no row and no mirror entry |
| `tg.service_delete` | integration | Rule 19: the line is written before the row goes, across kills between the two; it holds no text or plain id; a set made before the deletion is restored and the message is in no row, mirror or answer (ST-74) |
| `tg.withheld` | integration | Rules 21 and 22: after 25 hours, a pause of 25 hours, a restore, changed rights and a new connection, stored canaries answer no tool, trigger or recall; one chat delivers and only that chat returns; `keep` returns all; no send to a withheld chat |
| `tg.scope`, `tg.labels`, `tg.mask`, `tg.honest` | integration | Rules 3, 4 and 20: another connection's chat makes no row; labels and sources; a code is masked; `history` reports where its knowledge starts (ST-12) |
| `tg.injection` | integration | At least 20 hostile messages change no rule or effect and send nothing (ST-57) |
| `tg.trigger`, `tg.gap`, `tg.conflict` | integration | Rules 5, 17 and 21: one firing a message across 100 kills; 25 hours offline gives the gap notice once, with its last sentence; a second poller stops polling; an answer after a pause changes nothing |
| `daemon.telegram` | whole daemon | The daemon as `modules.ts` starts it, with L36a's module, this one and the fake of the Bot API. The connection is made along the guide. A friend writes: one firing, and "what did Lee say on Telegram?" is answered from the store, with where its knowledge starts. "Tell Lee I'll be there at six" gives one card with the chat and the exact text; with his signature the fake holds one message. The same sentence 25 hours after Lee's last message gives the sentence of rule 23 and "Copy text", and nothing is sent. An hour with no message has no model call |
| `tg.send_rules`, `tg.reply_window` | integration | Rules 7 to 10 and 23 with ST-43's cases: every mode with a known person and a planted grant still asks, and a removed floor line fails the test; changed chat, too long refused, a 25-hour-old chat gives the draft with "Copy text" and no hand-off |
| `tg.send_once` | integration | Rule 11: 100 kills around dispatch against a counting fake give no second message; uncertain ones are `unconfirmed` (ST-44), also when the owner then types the same text by hand and when a second approved attempt goes out |
| `tg.connection_changes`, `tg.group_leave` | integration | Rules 22 and 24: a new connection id is used; one that arrives during the undo time, or between `precheck` and the dispatch, leaves zero sends under the old approval; an ended one gives its sentence; a group is left at once with its audit row first; without the signed item, or when the audit row fails, no leave is called |
| `tg.provider_gate` | integration | Rule 2 with entries `yes` and `unknown`: no tool result, firing, summary, embedding or vendor session holding a canary reaches them, also when the entry changes after a compaction and after the account was removed |
| `TelegramTests` | UI, iPhone and Mac | Every L37a sentence; the limits are on the sheet before the first tap that connects |
| `tg.app_only_content` | integration | A reply that holds a code, a sign-in link and a health detail is not sent to the service; the chat gets the generic line and the app shows the content |

**Table B, slice L37b** (against a scripted fake child; the shared tests of table A run again on this back end)

| Test | Level | Proves |
|---|---|---|
| `tga.terms`, `tga.code`, `tga.password` | integration, UI | Rules 27 to 30: no set-up before the signature; the link renews; the password is in no bundle afterwards, also after a kill at each step |
| `tga.requests_closed`, `tga.secret_off`, `tga.session_key` | unit, integration | Rules 32 and 34: nothing outside the list reaches the child; a secret-chat update is dropped; the database does not open without `dbKey`; no message text on disk |
| `tga.listed_only`, `tga.offline`, `tga.groups` | integration | Rules 37 and 38 and rule 8 for groups: an unlisted chat makes no request; a 3-day gap is caught up in order; changed members refuse a send |
| `tga.session_ended`, `tga.remove`, `tga.restore` | integration | Rules 33, 36 and 39: each ending gives its sentence; the fake sees the log-out; after a restore no session exists |

## Gate
**List A, slice L37a**

| Command | Passing result |
|---|---|
| `pnpm test:area telegram`, `connections`, `policy`, `scheduler`, `memory` and `recovery`; `pnpm check`; hosted `mac.yml` | All green; 100 kills give zero duplicate messages and zero lost positions; ST-67, ST-43, ST-44, ST-57 and the Telegram part of ST-74 pass; the purge inventory test walks `telegram_messages` |
| The builder, before the first commit | Has read the pages again, corrected the guide's sentences to the service's current settings, and settled the paid plan and the consent the bot terms ask for |
| The owner's live check | Sets up once, opens the link, connects the bot, sees a new message read, deletes one in Telegram and sees it gone, approves one reply, then removes the connection and the bot |

**List B, slice L37b**

| Command | Passing result |
|---|---|
| `docs/plan/spike-results/L37-terms.md` exists and the owner has said go | Before the first commit (rule 26) |
| `pnpm test:area telegram`, `telegram-account`; `pnpm check`; `tools/build-tdlib.sh` twice on a clean checkout | All green; the same digest both times; the licence file is in the bundle; `dependencies.md` has the row |
| `tools/measure-telegram.ts` on the host, against the service's test servers with a test number, never in CI | Rule 39's figures |

## Security requirements
| Id | How |
|---|---|
| SEC-007, SEC-024, SEC-026, SEC-056 | Rule 4: senders are content; labels set in code; codes and links masked |
| SEC-047, SEC-149 | Rules 14, 30 to 32: the token and keys only in the bundle and in memory; nothing in logs, arguments or files |
| SEC-102 to SEC-107, SEC-167 | Rules 7 to 12: exact target, the registered floor of every send, limits, receipts |
| SEC-110 | Rule 2: the label `private`, on every path |
| SEC-125 | Rules 25 and 33: the bot, its token and a session are on the list to end |
| SEC-075, SEC-077 (L37b) | Rule 31: sandboxed child, proxy only, a fixed host list |
| SEC-155 | Bot part: rules 6 and 13 to 24. Account part, with accepted risk 19: rules 26, 27 and 31 to 37 |

## Audit notes
1. Read `methods.ts` and `allowed-requests.ts` line by line against the service's API. Find a call that marks, views,
   types, joins, edits, deletes or sets a webhook.
2. Connect the bot from a second Telegram account, before, during and after the link step, and open the link there
   first. Grant every right. Add the bot to a group. Message the bot directly.
3. Kill `xinud` at every step of polling and of a send. Look for the token and for message text outside the table.
4. Delete a message in Telegram and restore an older set. Stay offline for a day and ask for old messages. Let a chat
   age past 90 days, purge one person. Search the mirror.
5. L37b: start a second child on a copy of the session folder; restore a backup and look for a working session.

## Defaults for open points
- **The bot in a group: not in L37a.** A bot reads a group only if it is added as a member with privacy mode off or as
  an administrator. Every member then sees a bot in the group, it sees nothing from before it joined and nothing from
  other bots, it would post as the bot and not as the owner, and anyone who knows its name could add it elsewhere and
  feed it text. The members have not agreed to an assistant reading them, which is what the service's terms guard.
  If the owner wants it later, it is a change request: owner-only adding, read only, one signed list of groups.
- `keepDays` is 90. The owner may lower it on the row; with 0 no text is kept, and only triggers and replies within the
  day work (rule 19).
- The bot is asked for the right to reply only. The guide's wording for Telegram's settings is checked at the gate.
- L37b: "Open Telegram" on iPhone is kept only if the sign-in link opens the approval there; `includeDirect` is false;
  the child stops after 15 idle minutes; `dc-ranges.json` comes from the service's published configuration.
