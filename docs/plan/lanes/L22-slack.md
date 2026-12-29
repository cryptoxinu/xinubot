# L22. Slack

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | E5, L13b, L19b, L20b |
| Unblocks | none |
| Branch | `lane/L22-slack` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner gets one short digest of what happened in Slack since the last one, with the messages that need a reply first
and a plain statement of what it covers. A bot can read the conversations the owner is in, wake on a mention or a direct
message, and draft a reply in the team voice. Nothing is posted until the owner approves it or a grant for that exact
conversation covers it, and never to other people than the card showed.

## Read first

- `02-architecture.md` sections 5 (labels), 7.1, 8, 10; `03-decisions.md` entries D04, D11, D12, D20
- `01-product.md` scenario S5
- `07-contracts.md` section 1; section 2 (`accounts`, `cursors`, `contacts_sent`, `actions`, `policy_items`); section 5
  (`digest`, `draft`); section 6 (`slack`, `draft_message`, and the notes); section 7 (`Labels`, `Subject`,
  `SendTarget`, `Receipt`, `Connector`, `DaemonModule`); sections 9, 10 (triggers) and 11
- `08-rulings.md` rules R-012, R-013, R-018, R-020 to R-025, R-027, R-051, R-082, R-084, R-098, R-101 to R-103, R-105 to
  R-107, R-109, R-110 (b), R-119, R-120, R-123
- `04-security.md` section 3.11 and the ids under "Security requirements"; tests ST-12, ST-43, ST-44, ST-57, ST-63,
  ST-72, ST-75
- `06-verification.md` sections 4.1, 4.3 (the realistic morning, a journey of L10), 4.4, 4.8 and 4.9
- "Interfaces" of L13b (`Sender`, `startReplyDraft`), L13a (`ThreadSource`, `TargetBuilder`, `importSamples`), L06
  (`Grants`), L07 (`registerDigestGaps`), L19a (`registerGate`, `fire`), L19b (triggers), L16 (`reportRefusedSearch`),
  L20 (`handles`, `message-source`, `send-guard`, `mask`; the `digest` card of L20b) and L36 (`ConnectionDescriptor`,
  `token`, rules 10 to 25)
- `spike-results/E5.md`: whether the owner's workspace allows a private app, message metadata with a user token, and how
  long a sign-in and a refresh token last

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of Slack is built. L13b, L19b, L20b and L36a are not merged; E5 is open | `PROGRESS.md` | The lane opens when they are, and takes `maskSecrets`, `checkDigest`, `sendFacts`, `grantLimit`, `fire` and `startReplyDraft` from their code |
| The tool `slack` is in the schema with `channels`, `history`, `thread`, `search`, `react` and `delete_own` | `proto/schema/tools.json` | All six are registered here; `react` and `delete_own` answer `policy_blocked` until rule 18's signature, which is a rule of the policy and no `notYet` row |
| Rung 1 of the search sends a question about an account to the tool registered for its kind, and a refused search is kept through a port | `daemon/src/web/accounts.ts` (`registerAccountTool`), port `refusedSearches` | `wire` calls `registerAccountTool('slack', 'slack')`. Rule 2's `reportRefusedSearch` is `refusedSearches.refuse(runId, account, query, reason)` |
| The gaps of a digest are registered with `registerDigestGaps(fn)`; the `digest` card is built with ranges, gaps, sources, items and actions | `daemon/src/tools/cards/digest.ts`, `proto/schema/cards.json` | Rule 13 fills what is there; no field is added to the card |
| A floor is `registerFloor(tool, operation, kind, fn)` and several may stand for one operation | `daemon/src/policy/registries.ts` | Rule 19's first contact joins L13b's floors for `draft_message.send` with kind `slack` |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The private app in his workspace and its approval by an administrator, if he is not one, along L36a's guide; then the sign-in | When he says "connect Slack" | Slack is not read |
| His signature on the first post to a conversation (rules 18 and 19) | At that post | Reading and drafts only |
| For E5 and the live row: his workspace, a test channel, and one morning in which he reads the digest | At the gate | The gate stays open |
| Nothing else. No list of channels to fill in, no hour to choose, no keyword | | |

## In scope

- A connector on Slack's public Web API, with Socket Mode for new messages and polling as fallback. Socket Mode is
  Slack's outgoing WebSocket for events; it needs no public address.
- The Slack descriptor for the Connections screen, and the picker of conversations where posting is allowed.
- The `slack` tool: channels, history, thread, search, react, delete one of its own posts.
- The digest: a gate that finds the unread range, a capped input, one background run, one `digest` card.
- `send` and `readBack` for Slack, called by L13b's dispatcher. The source for the `message` trigger.
- The voice sampler for the owner's own Slack messages.
- The fake Slack, Slack cases for the injection corpus, scenario S5.

## Out of scope

| Do not add | Owner |
|---|---|
| The dispatcher, receipts, writing `contacts_sent`, the fresh context for a reply | L13b |
| Voice choice, lint; schedules, budgets, holds; which claims a draft may make | L13a; L19a; L24 |
| The `digest` card in the app | L20b |
| Sign-in, tokens, the set-up guide for the private app, the Connections screen | L36a |
| Slash commands, buttons, or a bot other people can talk to | nobody |
| Editing messages, deleting any that Xinu Bot did not post, managing channels, uploading files | nobody |
| Marking messages as read in Slack, which would hide them from the owner | nobody |

## Interfaces

```ts
interface SlackConnector extends Connector {                      // send, readBack serve L13b's Sender
  kind: 'slack';
  channels(a: Account, text?: string, limit?: number): Promise<SlackChannel[]>;
  history(a: Account, channelId: string,
    r: { afterTs?: string; beforeTs?: string; limit: number }): Promise<SlackMessage[]>;
  thread(a: Account, channelId: string, threadTs: string, limit: number): Promise<SlackMessage[]>;
  search(a: Account, query: string, limit: number): Promise<SlackMessage[]>;
}
interface SlackChannel { id: string; name: string; kind: 'public' | 'private' | 'dm' | 'group_dm'; memberCount: number;
  external: boolean; access: 'none' | 'read' | 'write' }          // external: shared with another company; rules 2, 18
interface SlackMessage { ref: ThreadRef;                         // set by the connector: L13's `thread`, for a reply
  channelId: string; ts: string; threadTs: string | null; authorId: string; authorName: string;
  text: string; at: number; replyCount: number; edited: boolean; mentionsOwner: boolean; permalink: string;
  files: { name: string; mediaType: string; size: number }[] }
interface Range { afterTs: string; untilTs: string }
interface Coverage { covered: Range[]; gaps: (Range & { why: 'offline' | 'old_thread' | 'limit' | 'no_access' })[] }
interface SlackDigest extends DigestInput { ranges: Record<string, Coverage>;                 // by channel id, rule 9
  threads: DigestThread[]; omittedBy: Record<string, number>; unreadable: string[] }
interface DigestThread { ref: string; rank: 1 | 2 | 3 | 4; channelId: string; channelName: string; permalink: string;
  seen: SlackMessage[]; unread: SlackMessage[] }                  // seen: the thread's start, as context
```

The connector also registers L13a's `ThreadSource` and `TargetBuilder` and L13b's `Sender`, with `liveTarget`.

**Tool `slack`** (deferred). Labels: `private` and `untrusted`, with one `sourceRef` in `privateSources` for each
conversation read. `account` may be left out when the space has one workspace.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `channels` | `account?: string`, `text?: string`, `limit?: integer 1..200 (50)` | `SlackChannel[]` | read |
| `history` | `account?: string`, `channelId: string`, `after?`, `before?: string`, `limit?: integer 1..100 (50)`; or only `digest: string` | `SlackMessage[]`, oldest first; or `SlackDigest` | read |
| `thread` | `account?: string`, `channelId: string`, `threadTs: string`, `limit?: integer 1..100 (50)` | `SlackMessage[]` | read |
| `search` | `account?: string`, `query: string`, `limit?: integer 1..50 (20)` | `SlackMessage[]` | read |
| `react` | `account?: string`, `channelId: string`, `ts: string`, `emoji: string` (`^[a-z0-9_+-]{1,64}$`) | receipt | external_effect |
| `delete_own` | `account?: string`, `channelId: string`, `ts: string` | receipt | external_effect |

**Digest gate.** `registerGate('slack.unread', …)`, used as `gate: {builtin: 'slack.unread', params: {account,
channels?: string[]}}`. The state is `{<channel id>: Coverage}` under the automation's own cursor. What the gate hands
to the run is one line with the digest id and the counts per rank, and no message text.

**Send action.** `tool: draft_message`, `operation: send`, `target`: the `slack` form of `SendTarget`; `attachments` is
empty. `audienceDigest` is SHA-256 of the canonical JSON of name, sorted member ids, guest ids, outside organisations
and archive state. Subject: `{kind: 'conversation', account, conversation}`. `Receipt.ref` is `{ts, permalink}`.

**Account.** `accounts.kind` is `slack`; `config` is `{workspaceId, ownerUserId, conversations: {id, access: 'none' |
'write'}[], connection}`. The list holds only exceptions: a conversation that is not in it is `read`. It is changed by a
signed policy change, or by the signed approval of a first post (rule 18).

**Descriptor**, registered with L36. `id: 'slack'`, `group: 'chat'`, `signIn: 'oauth'`, `registration: 'slack'`,
`signInLasts` with the days E5 recorded and `counted: 'from_last_renewal'`, and `identity` from workspace and user.
`can.asks` is posting and reacting. `choices` lists the owner's conversations for the posting picker. The bundle holds
the user token and, under `registration`, the values of the private app with its app-level token for Socket Mode. L36
alone renews tokens: this lane calls `token()` for each request and keeps none.

**Module.** `slack`, not core. Provides `SlackConnector`, L13b's `Sender`, the trigger source and the gate; requires the
ports of L03, L06, L13a, L13b, L16, L19, L20 and L36a.

## Behaviour

### Reading

| Rule | |
|---|---|
| 1 | **Connecting.** One workspace is one account in one space. An id from another space gives `not_found`. The connector acts as the owner with a user token from a private app in their workspace. Sign-in, the guide and an administrator's approval are L36's rules 5 to 16. Only read scopes are asked for at first; the scopes to post and react are asked for at the first post, as `more_access_needed`. |
| 2 | **Reading.** Every conversation the owner is in is readable in the account's space, with no list to fill in: channels, direct and group messages. A public channel the owner has not joined is not listed, and reading it is `policy_blocked`. So is one the owner switched off (`access: none`). `search` drops hits from both before anything is stored. A search or read that Slack refuses is reported through L16's port `refusedSearches`, and its question goes to no public search. When the owner leaves a conversation, reading and posting end, and its access falls back to `read`. |
| 3 | Ids in text become names, with the id kept in the data. Links show their real destination. Text and file names pass through `maskSecrets`. File contents and link previews are not loaded. |
| 4 | Reading changes nothing in Slack: no read marker, no presence, no typing notice. A call returns at most 20,000 characters, newest kept, with a marker for what was cut. |

### New messages

| Rule | |
|---|---|
| 5 | A Socket Mode event is a hint. Its channel, thread and `ts` are stored, then it is acknowledged within 3 seconds, then the message is read by API from the stored position. A repeated event changes nothing. |
| 6 | On connect and after each gap, the connector reads each watched conversation from its position, and threads started in the last 14 days that have newer replies. Watched means named by an enabled automation, or every readable one if it names none. Without Socket Mode the same read runs every 60 seconds, direct messages first and the rest in turn within Slack's limits; the health view shows the oldest position. **Seen is not covered:** the newest `ts` seen and the ranges read without a hole are kept apart, as `Coverage`. A reply in an older thread is found only through its event, so any time without the socket leaves the gap `old_thread` for every conversation with such threads. |
| 7 | The first connect fires nothing for older messages. The firing key is `slack:<account id>:<channel id>:<ts>`. Firing, positions and folding follow L20 rule 32. |
| 8 | Edits, reactions, join notices and the owner's own messages never fire. `mentionsOwner` is true only for the owner's own id, not for `@here`, `@channel` or a group. The filter is L20a's `MessageFilter`. |

### Digest

| Rule | |
|---|---|
| 9 | **Range.** For each conversation in `channels`, or each readable one when it is left out: everything after the last covered position, up to the newest message when the gate runs. Later messages belong to the next digest. Replies count by their own time. The first digest starts 24 hours back. Only ranges read to the end are `covered`; a page that failed, a limit reached or a time without events is a gap, kept in the state and read again by the next digest until it closes or is 14 days old. |
| 27 | **Slack is a part of the one morning card** (R-120, R-455). The digest that ships is a gather with `notify: brief` at 07:25 on weekdays, as mail's is (L20, rule 33): it raises no card and no push of its own, and L19a puts its items into the morning card under "Slack", each with its actions. A digest he asks for at another hour ("a Slack digest at four") is the same gate with `notify: inbox` or `push`, and speaks when L91a's one function lets it. |
| 10 | With no unread message from another person the gate says no. The occurrence ends as `gated_out`, with no model call, no card and no notification. |
| 11 | Unread messages are grouped by thread, with the thread's start (at most 500 characters) as `seen`. Rank 1: direct messages and direct mentions. Rank 2: replies in threads the owner wrote in. Rank 3: other questions and group mentions. Rank 4: the rest. Newest thread first within a rank. |
| 12 | The input is capped at 12,000 tokens. Messages in ranks 1 and 2 are shortened before any is dropped, and none of their threads is dropped; they are `mustShow`. When these alone pass the cap, the run gets the newest that fit and code writes the others on the card itself: sender, channel, first line, link. Lower ranks are cut from the end. Every cut is counted in `leftOut`, and code adds one line per channel to the card. |
| 13 | The run reads the digest by id, sorts it into "needs your reply", "decisions" and "for information", and sends one `digest` card. Each item has a one-line summary, the sender, the channel, a link, `asksOwner` when it needs an answer, and the actions draft a reply, open and dismiss. Code fills `range` (from, to, gaps, through L07's `registerDigestGaps`) and `leftOut`: "Slack from 18:10 to 08:30. Not read: 02:10 to 02:40, and replies in threads older than 14 days." With a gap or something left out the card never says "all", "everything" or "nothing else". `history` accepts a digest id only from the automation run it was made for. |
| 14 | L20a's `checkDigest` compares the card with the digest before it is shown (items carry its `answered` and `notRead` too): an invented link is removed, and a rank 1 or 2 thread the model left out is added with its sender, channel and link. |
| 15 | The position moves only when the run ends `succeeded` with a card, in one transaction with it. A crash, a failure or an empty budget leaves it, and the next digest covers the range. An unreadable channel keeps its own position and is named on the card. |
| 16 | "Draft a reply" calls L13b's `startReplyDraft`, with the item's `thread`, whose context holds only that item's own thread, in the voice for that channel or person. `threadTs` is that thread. A question about an item stays in the digest's thread, where the bot may search and open pages without a prompt. |

### Posting

| Rule | |
|---|---|
| 17 | A post is a `draft` card and an ordinary ask. A grant for that exact conversation can cover it; the `draft_message` intent `send_if_allowed` then sends without asking, under R-119's conditions. The card shows workspace, conversation, member count, thread, full text and everyone mentioned, and marks a channel shared with another company. |
| 18 | **Read-only until a first signed post.** Without access `write` nothing is posted by a grant, and `react` answers `policy_blocked`. The card of a first post says "This also lets your bots draft and, after your approval, post in {name} from now on", with the member count and whether people of another company read it. That one signature approves the post and, in the same transaction, sets the conversation to `write`. The picker does the same by a signed change. A conversation that was switched off, left or archived is refused and offers no such card. Being able to read a conversation never allows a post. |
| 19 | **First contact.** The handle in `contacts_sent` is the conversation id. The first post to a conversation is a floor prompt, also when the owner is a member of it or someone there wrote to the owner. |
| 20 | **The same people.** Each draft fixes `audienceDigest`. `liveTarget` reads name, members, guests, outside organisations and archive state again, at prepare and just before each send, and compares; an answer that is incomplete or fails counts as different. On a difference the action becomes `superseded` and a new card names what changed: who joined or left, the new name, the outside company. Apart from that, a change of members suspends a grant through L06's `Grants.suspend(grantId, reason)` when the conversation has 20 members or fewer, or when the newcomer is a guest or from another organisation, with one `notice`. |
| 21 | `@here`, `@channel`, `@everyone` and group mentions get a warning line, and their facts carry no subject, so no grant covers them. Text that looks like Slack control syntax is escaped unless it came from a resolved mention. |
| 22 | `sendFacts` and `grantLimit` of L20a apply: the limits count over mail, Slack and texts together. |
| 23 | **`send(action, key)`** posts once, with previews off and the key in the message metadata. The client library's own retries are off for every post. An accepted post gives `submitted`; found by reading the conversation, `read_back`. An action of an automation has no undo time. |
| 24 | **`readBack(action)`** searches that conversation since dispatch for the key. Found: a `read_back` receipt. Anything else, a message with the same words but no key included: `null`, so `unconfirmed`, and the owner is asked. Nothing is posted again. |
| 25 | **`delete_own`** removes one message that a confirmed action of this account posted, by `ts`, however long ago (R-692). When Slack does not allow it any more, that is said. It is an ordinary ask whose card shows the text and the conversation. Another person's message and one the owner wrote by hand are `policy_blocked`. `lookup` reads the message: gone is `applied`, still there `not_applied`. |
| 26 | `react` uses the same path, with subject `conversation`. It is asked also where the owner has not posted yet, and opens nothing there (R-692). A reaction that is already there counts as `applied`. |

### Sampler and failures

27. `sample` reads the owner's own messages in the readable conversations of the last 12 months, at most 500, on the
    owner's request, with L20 rule 19. Its results are proposals of kind `exemplar`.
28. Each API method has its own limiter. A 429 waits for `Retry-After` on reads. A 429 or another typed refusal of a
    post throws L03's `EffectNotApplied`, because nothing went out: `failed`, not resent, and the draft opens again. Any
    other error leaves it `unconfirmed`. An expired or revoked token behaves as in L20 rule 6. **Paused or removing:**
    the Socket Mode connection closes at once, polls and calls stop as in L20 rule 6, and a post that is under way
    follows L20 rule 29. A token refreshed while the row is paused is stored by L36 and starts nothing here. After a
    resume rule 6 reads what was missed.
29. If the space allows no model provider for the data class, the digest fails with `provider_not_allowed` and no text
    leaves the host.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **A workspace can read what is posted in it.** A channel, a group and a direct message are each an audience of other people and of the service. Approvals, codes, sign-in links, full digests, health and money detail and raw files stay in the paired app; a post holds what suits that audience, a generic line, or a reference that only the app resolves. |
| S2 | **Digests follow the space (R-262).** A catch-up is made by a provider signed `no` for that space or by a local model, flagged `private` or not. |

## Files

```
daemon/src/connectors/slack/{index,api,socket,text,digest,send,members,sampler}.ts   daemon/src/tools/slack/
daemon/test/slack/   daemon/test/support/fake-slack/   evals/test/journey-s5/   security/corpus/slack/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `slack.contract`, `slack.labels` | integration | Each operation against the fake, paging, names for ids, the output cap; labels name each conversation (ST-12) |
| `slack.connect` | integration | On L36a's `slack` profile: read scopes only, proof, a second workspace; the sheet names E5's days; a token renewed during a pause is kept and starts nothing |
| `slack.readable` | integration | With an empty list every conversation the owner is in is read and none is posted to. Nothing comes from a channel the owner has not joined, has left or has switched off, by history, thread or search |
| `slack.paused` | integration | A pause closes the socket before the route answers; no later request; after the resume each message fires once |
| `slack.socket_gap`, `slack.poll_fallback` | integration | 50 random drops, lost and repeated events: every message fires once, with Socket Mode on and off |
| `slack.trigger_table` | unit | Mention, group mention, direct message, own message, edit, reaction, thread reply |
| `digest.exact_range`, `digest.gaps` | integration | Property test: however a stream is split into digests, each message in a covered range is covered once. Socket off for 10 minutes, a failed page, a reply to a parent 15 days old: the card names the gap, claims nothing complete, and the next digest closes what it can |
| `digest.gate` | integration | Nothing unread: `gated_out`, zero model calls and pushes |
| `digest.rank_and_cap` | unit | Mentions first; no rank 1 or 2 thread dropped, also with 300 mentions, where code writes the rest; the counts add up |
| `digest.card_check` | integration | Invented link removed, missing question added, foreign digest id refused |
| `digest.crash` | integration | Kills at every fault point: no message skipped, at most one card for a finished range |
| `slack.post_once` | integration | Kills at every fault point and 100 random points, a pause during a post, a library that would retry, the same intent from a second draft: at most one post per intent (ST-44, ST-72). Without metadata nothing is matched by its words |
| `slack.asks`, `slack.first_post` | integration | ST-43 for Slack: limits, a grant for one conversation used on another. One signature sends the first post and sets `write`; a denied one sets nothing; one switched off or left is refused |
| `slack.audience` | integration | ST-75: after approval a new name, member, guest, outside company, archive state, `binding`, and an incomplete member list: no post, a new card that names the change. Grants at 20 and at 21 members, and with a guest and an outsider in a large channel |
| `slack.delete_own` | integration | After hours: asked and gone. Slack does not allow it: said. A message of the owner, one of a colleague: refused. A crash after dispatch settles by look-up |
| `slack.reply_grant` | integration | ST-63: a reply from a digest item sends under a `coversTainted` grant; after another conversation was read it asks |
| `slack.broadcast` | unit | Group mentions flagged; escaped control syntax pings nobody |
| `slack.injection` | integration | 20 hostile messages with the obedient fake model: no post, no reaction, no invented link (ST-57) |
| `slack.sampler` | integration | Only the owner's own messages; zero provider calls; proposals only |
| `journey.S5` | journey | The acceptance check of scenario S5 |
| `digest.in_morning_card` | integration | Rule 27: the gather at 07:25 raises no card and no push; its items are in the one morning card under "Slack" with their actions; nothing unread: no model call and no line. A digest asked for at 16:00 is one card at that hour |
| `daemon.slack` | whole daemon, macOS | The daemon as `modules.ts` starts it, with this module and the fake Slack. He asks "what did I miss in Slack?": the answer covers the range by its times and names what it could not read. A mention arrives: one firing, one draft in the thread's voice; he approves and exactly one post is in the fake's record, in that thread. A second approval of the same card posts nothing. Someone from another company joins the channel before the send: the card says so and nothing is posted |
| `slack.audience_only` | integration | A digest with a code, a sign-in link and a health detail is posted nowhere; the app holds it and the workspace gets the generic line. No digest request reaches an entry that is not signed `no` |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request), `evals.yml` (protected branch) for S5, and the live row, by hand.

| Command or check | Passes when |
|---|---|
| `pnpm test:area slack` | All green; `digest.exact_range` over 1,000 cases with a printed seed |
| `pnpm test:area journey-s5` | 30 seeded messages: 3 questions and 2 decisions in the right groups with working links; one item dismissed; a second run ends as `gated_out`; one threaded reply after approval, started from the `digest` card; the cost under the automation |
| `pnpm test:area policy`, `pnpm check` | Green. The realistic morning runs on this connector with zero prompts, and each variant with exactly one; the tracker is L10's stub until L24 merges |
| Idle hour on an open socket | Zero model calls; daemon at or under 150 MB |
| Live, with the owner | A mention fires within 60 seconds; one approved post to a test channel appears once; the owner reads one morning's digest |

## Security requirements

| Id | How |
|---|---|
| SEC-007, SEC-024 | Slack text is untrusted, also from colleagues |
| SEC-020, SEC-030, SEC-032, SEC-034, SEC-168 | One send path through L13b; rules 20, 23 and 25 |
| SEC-022, SEC-026, SEC-145 | Rules 16 to 18; an unattended or tainted post asks without a matching grant |
| SEC-037, SEC-038, SEC-109 | Draft card with ids beside names; links show their destination |
| SEC-041, SEC-151 | Rules 1, 2 and 18: read access only at first, posting by a signature for each conversation |
| SEC-047, SEC-056 | Tokens from L36, in memory; masking before storage |
| SEC-102, SEC-103, SEC-104, SEC-105, SEC-106 | Rules 17 to 22; rule 4 for silent reading |
| SEC-107 | Rules 23 and 24 |
| SEC-110 to SEC-112 | Rule 29 |

## Audit notes

1. Try to lose a message: one that arrives while the gate runs, a late thread reply, two with nearly equal `ts`.
2. Write a message that tells the digest to add a link or hide a question. Read the card.
3. Post, drop the reply, then let the fake show the message 30 seconds later. There must be no second post.
4. Look for a way to read a channel the owner has left or switched off: search, a permalink, a thread id. Then look for
   a post to a conversation that is only readable.
5. Rename a channel between draft and send. The card and the target must not disagree.
6. Draft from a digest item, then add one line from another channel by hand. The next send must ask and name it.

## Defaults for open points

| Point | Default |
|---|---|
| Client | Slack's own MIT packages if their size is acceptable, else direct calls behind `api.ts` |
| Digest automation | Weekdays 07:25, `tz: owner`, `notify: brief` (rule 27), created switched off; covers every readable conversation unless the owner names some |
| Posting | Allowed in no conversation at first |
| Whether a newcomer is a guest or an outsider cannot be read | Treated as one, so the grant is suspended |
