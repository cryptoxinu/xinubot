# L20. Mail

| | |
|---|---|
| Phase | L20a: 2. L20b: 3 |
| Size | L20a: M. L20b: M |
| Needs | L20a: E5, L11, L12, L13a, L34, L36a. L20b: L13b, L19b, L20a |
| Unblocks | L20a: L20b, L21, L23, L37a. L20b: L18b, L22, L24 |
| Branch | `lane/L20a-mail`, `lane/L20b-mail` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner's work and personal mail accounts are connected, one space each. A bot can search and read mail safely and put
a draft in front of the owner in the right voice. In Phase 3 the owner presses Send and exactly the mail they approved
leaves once, new mail can start work, and the night's mail that needs the owner is in the one morning card.

## Slices
L20a contains no code that can send, label or archive.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L20a | 2 | E5, L11, L12, L13a, L34, L36a | 1 to 20, 39 to 41 | marked a | first table | first list |
| L20b | 3 | L13b, L19b, L20a | 21 to 38 | marked b | second table | second list |
| L20c | 3 | L20b with 1202 | 42 to 47 | marked c | third table | third list |

## Read first
- `02-architecture.md` sections 5, 7.1, 7.4, 10; `03-decisions.md` D04, D11, D12, D20; `01-product.md` S1, S10 and
  section 5
- `07-contracts.md` section 1 ("Handles", "Intent"); section 2 (`accounts`, `cursors`, `entities`, `contacts_sent`,
  `drafts`, `actions`); section 4 (`/cards/{id}/answer`); section 5 (`draft`, `digest`, `sign_in`); section 6 (`mail`,
  `draft_message`, "Registered floors"); section 7 (`Labels`, `Subject`, `MailRef`, `SendTarget`, `CodeMatch`,
  `SignedAuthority`, `Receipt`, `Connector`, `registerRepliedTo`, `DaemonModule`); section 8 (`secret_get`, "Secret
  names"); sections 9 and 11
- `08-rulings.md` rules R-012, R-013, R-018, R-020 to R-025, R-029, R-050, R-051, R-064, R-082, R-084, R-095, R-098,
  R-101, R-102, R-105, R-106, R-118 to R-120, R-122
- `04-security.md` section 3.3 and the ids under "Security requirements"; tests ST-12, ST-13, ST-19, ST-21, ST-43,
  ST-44, ST-63, ST-72, ST-75
- `06-verification.md` sections 2, 4.1, 4.4, 4.6, 4.9, the gather line of 4.13, and 6 (Phases 2 and 3)
- "Interfaces" of L11 (`SpaceContext`), L12 (`facts` and `entities` access), L13a (`ThreadSource`, `TargetBuilder`,
  `PeopleSource`, `importSamples`), L34 (`mayConnect`) and L36 (descriptors, guards, `token`; rules 3 to 25 and 41 to
  45). For L20b also L06 (`StoredFacts`, `ProposedAction`, `registerSubjectRule`), L07 (`send_card.digest`,
  `registerDigestGaps`), L13b (`Sender`, `startReplyDraft`, rules 27, 28, 33 and 37), L19a (`registerGate`, `fire`,
  rules 44 and 45) and L19b (triggers)
- `spike-results/E5.md`: the back end, scopes, metadata checks and kept headers for each account

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of mail is built, and there is no `daemon/src/connectors/`. L12, L13a, L34 and L36a are not merged | `PROGRESS.md` | L20a opens when they are merged and reads their names from the code then. A name that differs from "Interfaces" here is a change request, never a second copy |
| The tool `mail` is in the schema with all five operations | `proto/schema/tools.json` | L20a registers `search`, `read` and `thread` with handlers. `label` and `archive` are registered with `notYet` (rule 40), so nothing has to be taken out of the schema and put back |
| An operation that is not built says so by itself: it is never judged and never run, and the bot gets one sentence and the lane | `daemon/src/tools/types.ts` (`Operation.notYet`, `Unsupported`), `registry.ts`, `executor.ts` | Rules 31 and 40 use it; this lane writes no refusal text of its own in a handler |
| Rung 1 of the search sends a question about an account to the tool registered for `accounts.kind` | `daemon/src/web/accounts.ts` (`registerAccountTool`) | Rule 41. Without the call, a search with `account` answers "no tool reads this kind of account" |
| L16's `reportRefusedSearch` is built as a port | `daemon/src/web/module.ts` (`refusedSearches.refuse(runId, account, query, reason?)`) | Rule 13 calls the port; there is no function of that name to import |
| Sign-in codes, passwords, tokens and keys are found by one set of patterns, with one placeholder for each kind | `daemon/src/redact/` (`Redactor.redact(text, 'store')`, `[removed: one_time_code]`) | Rule 16: `maskSecrets` asks the redactor and adds only the two kinds of link. A case of `mask.mail_cases` that the patterns miss is fixed there, for every lane |
| The rules a send registers are built with these forms: `registerSubjectRule(tool, operation, kind, fn)`, `registerRepliedTo(kind, fn)`, `registerGrantLimit(tool, operation, fn)`; `registerDigestGaps(fn)` | `daemon/src/policy/registries.ts`, `daemon/src/tools/cards/digest.ts` | Rule 23 and rule 34 use them as they are, with kind `mail` |
| The vault is merged. Its intake reads what the owner himself writes in a chat, and nothing of a mail | `daemon/src/vault/intake.ts` | A password or code that stands in a mail is masked by rule 16 and is never offered as an item of the vault. An app password for IMAP is L36a's bundle, not an item of the vault |
| A part of the daemon is one line in the list of modules, and names the ports it needs | `daemon/src/modules.ts`, `DaemonModule.requires` | `connectors/mail/module.ts` is added after `web` and `policy`; `module-send.ts` in L20b |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The sign-in to each mail account on the provider's own page; for an account that only IMAP reaches, an app password he makes at his provider | When he says "connect my mail" (L36a's card) | No mail is read |
| For E5: his accounts, read only, and which of them he depends on | Before L20a's live gate | The back end of each account is chosen from test accounts alone |
| One real account for L20a's live gate; his own second address for L20b's | At each gate | The gate stays open; the fakes prove the rest |
| "Allow sending", one tap for each account (rule 21) | When he first wants a mail to leave | Drafts only |
| Nothing else. No server where the address tells it, no folder, no label, no list of people, and no account to pick for a new mail (rule 18) | | |

## In scope
- **L20a.** `daemon/src/connectors/shared/`, which L21, L22 and L23 use without a second copy. Mail accounts with three
  back ends: Gmail API, Microsoft Graph, IMAP; E5 picks one per account. Their descriptors for the Connections screen.
  The restore guard is L34's (part 5). The `mail` tool's reads, safe text extraction, thread context and the owner's
  own last mails for drafts, the signature block, the sent-mail sampler, the list of people from the Sent mailbox. The
  fake mail server without sending, and mail cases for the injection corpus.
- **L20b.** `send` and `readBack` for mail, called by L13b's dispatcher, with SMTP beside IMAP. `label` and `archive`.
  The mail source for the `message` trigger, the waiting-mail gate, the 07:25 gather for the morning card and other
  mail digests, the `digest` card in the app. `latestCode`, switched off until L18b turns it on.

## Out of scope
| Do not add | Owner |
|---|---|
| `/drafts/{id}/prepare`, the dispatcher, receipts, the floors of a send, writing `contacts_sent`; triggers, budgets, quiet hours, the morning card itself | L13b; L19a, L19b |
| The draft pipeline, lint, voice choice, when a grant may send; the first-contact test, the earlier-copy check and the same-text count | L13a; L06 |
| Calendar invitations found in mail (shown as an attachment, never answered); booking mail into trips; the card of an investor's mail that asks for something | L21; L24 |
| A tool that sends, replies, forwards or deletes; automatic replies, bulk mail; leaving a list by any other way than rules 42 to 47; a draft kept at the provider | nobody |
| Sign-in, consent, tokens and their renewal, the account routes, the `sign_in` card, the Connections screen | L36a |
| Webmail for an account with no API; Tier 2 and the code step of a sign-in | L17; L18b |

## Interfaces
```ts
// daemon/src/connectors/shared/ (L20a): handles.ts
interface Handle { kind: 'email' | 'phone' | 'slack_user' | 'slack_conversation' | 'text_chat'; value: string; accountId?: string }
function parseHandle(kind: Handle['kind'], raw: string): Handle | null;    // rule 7; the value is contacts_sent.handle
function sourceRef(accountId: string, conversation?: string): string;      // an entry of Labels.privateSources
function ensurePerson(t: Tx, ctx: SpaceContext, h: Handle, name: string | null, origin: Origin): string;   // ent_ id
// message-source.ts
interface NewItem { accountId: string; itemId: string; dedupeKey: string; at: number; conversation: string; facts: MessageFacts }  // untrusted
interface MessageFacts { from: Handle | null; to: Handle[]; subject: string; text: string; labels: string[];
  channel?: Handle; hasAttachment: boolean; knownSender: boolean; direct: boolean; mentionsOwner: boolean;
  audience?: string; authenticated: boolean }
type MessageFilter = { field: FilterField; op: 'contains' | 'equals'; value: string }[];    // the `filter` of `message`
type FilterField = 'from' | 'from_domain' | 'to' | 'subject' | 'text' | 'label' | 'has_attachment' | 'channel'
  | 'direct' | 'mentions_owner' | 'audience' | 'known_sender' | 'authenticated';      // booleans are 'true' or 'false'
interface MessageEvent { kind: 'mail' | 'slack' | 'text'; accountId: string; itemId: string; conversation: string;
  at: number; participants: { handle: Handle; audience?: string }[] }      // the event of one firing; no text
interface DigestInput { id: string; omitted: number;                     // ref: `<account id>/<conversation>/<item id>`
  items: { ref: string; thread?: ThreadRef;              // thread: what "Draft a reply" hands to startReplyDraft; none: no button
    link: string; mustShow: boolean; answered: boolean; fallback: string; notRead: string[] }[] }
function checkDigest(card: DigestCardBody, input: DigestInput): DigestCardBody;   // rule 34; fallback, notRead: lines by code
// send-guard.ts
type SendFacts = Pick<StoredFacts, 'subject' | 'recipients' | 'repliedTo' | 'threadPeople' | 'destination' | 'ownRecords' | 'risks'>;
function sendFacts(target: SendTarget, text: string): Promise<SendFacts>;  // L06's fields, rules 23 and 24; send keys are L03's
function grantLimit(t: Tx, a: ProposedAction, now: number): { limit: string; retryAt: number } | null;
// mask.ts
function maskSecrets(text: string): { text: string; codes: number; links: number };
// mail/index.ts. Registers L13a's ThreadSource, TargetBuilder and PeopleSource, and in L20b L13b's Sender.
interface MailConnector extends Connector { kind: 'mail';                  // connect, poll; from L20b send, readBack
  search(a: Account, q: MailQuery, limit: number): Promise<MailSummary[]>;
  read(a: Account, ref: MailRef): Promise<MailMessage>;
  thread(a: Account, ref: MailRef, limit: number): Promise<MailMessage[]>;
  attachments(a: Account, q: MailQuery & { name?: string }, limit: number): Promise<{ ref: MailRef; id: string;
    name: string; mediaType: string; size: number; date: number; from: string }[]>;   // facts only, no body (L47)
  sample(a: Account, since: number, limit: number): AsyncIterable<SampleItem> }    // latestCode from L20b
interface SampleItem { text: string; at: number; conversation: string; recipients: Handle[]; reply: boolean }
interface MailQuery { text?: string; from?: string; to?: string; subject?: string; after?: string; before?: string;
  hasAttachment?: boolean; label?: string }                                // dates are YYYY-MM-DD
interface MailSummary { ref: Extract<ThreadRef, { channel: 'mail' }>;      // a MailRef with its channel: L13's `thread`
  from: string; to: string[]; date: number; subject: string; snippet: string; hasAttachment: boolean;
  sent: boolean }      // the provider holds it as sent from this account (its Sent label, folder or mailbox), whatever
                       // the From line says; L38 takes the owner's own mail by this alone
interface MailMessage extends MailSummary { cc: string[]; replyTo?: string; text: string; quoted: string | null;
  attachments: { id: string; name: string; mediaType: string; size: number }[];      // listed as "not read", rule 17
  notes: { hiddenTextRemoved: number; remoteImages: number; masked: number; authenticated: 'pass' | 'fail' | 'none' } }
```

**Tool `mail`** (deferred). Labels: `private` and `untrusted`.

| Operation | Slice | Parameters | Result | Effect |
|---|---|---|---|---|
| `search` | a | `account?: string`, `query: MailQuery`, `limit?: integer 1..50 (20)` | `MailSummary[]` | read |
| `read` | a | `ref: MailRef`, `saveAttachments?: string[]` | `MailMessage`, `saved[]` (blob, name) | read |
| `thread` | a | `ref: MailRef`, `limit?: integer 1..50 (20)` | `MailMessage[]`, oldest first | read |
| `label` | b | `ref: MailRef`, `add?: string[]`, `remove?: string[]` | receipt | external_effect |
| `archive` | b | `ref: MailRef` | receipt | external_effect |

**Account.** `accounts.kind` is `mail`. `config` is `{backend: 'gmail' | 'graph' | 'imap', address, ownAddresses[], use:
'read' | 'read_write', sentFolder?, imap?, smtp?, pollSeconds, connection}`; `connection` is L36's. Positions are in
`cursors`.

**Descriptors**, registered with L36's `registerConnection`. `google_mail` and `microsoft_mail` are parts: they name
`suite`, give `can`, `oauth`, `granted`, `proof`, `health` and `catchUp`, and use the bundle of the suite's row, which
has the identity, registration and revoke. `imap_mail` is a plain connection with `signIn: 'key'`, its own `identity`
(server and login), `keyPage`, `removeBy` and a bundle with the app password.

**Send action** (L20b). `tool: draft_message`, `operation: send`, `target`: the `mail` form of `SendTarget`; the payload
is the frozen text, signature block included. `Receipt.ref` is `{providerMessageId, providerThreadId}`.

**Gate and digest** (L20b). `gate: {builtin: 'mail.waiting', params: {account?, olderThanDays?}}`, registered through
`registerGate`. An item of the `digest` card has `source: {kind: 'mail', ref}` with the `ref` of `DigestInput`.

**App surfaces**, in `apps/shared/Packages/` and registered for iPhone and Mac (R-095): the `digest` card (L20b). No
table and no signed body is added.

**Two switches of the owner** (R-627, point 7), for each mail account and off until the owner has signed: `mail:<account id>:sends`
and `mail:<account id>:starts_work`. While the first is off `canSend` answers `switched_off` and a mail that has its yes stays
here; while the second is off no automation with a trigger on that mail is saved, none of those there fires, and their rows say that
they wait. The first is read again in the dispatch transaction (`Sender.mayLeave`) and right before the first byte of the mail
(`Submission.mayGo`). The place of a watch and the keys of its firings hold which switching on they are of, so off and on again
begins anew, and mail with a time from before that starts nothing, also when it is moved. A watch notes when it was armed
(`TriggerSource.begin`) and looks at once (`nextAt`), and its first look takes the time of that or of the owner's signature,
whichever is later. `connectors/mail/news.ts` alone says which mail it is and whether it is news. What it cannot decide starts
nothing and is told (`tellMissed` in `gaps.ts`, kept as owed until a card says it). `MailBackend.moved` looks for all missing mails in
one walk and ends with its signal. `recheck` answers `unknown` and
`confirm` waits while the address was not read under the sign-in in force, and `confirm` names the event anew (`as`) for a
mail that was moved. After a sign-in the address is read again before anything starts. Reading, drafts, the morning card and `readBack` ask for neither. Neither goes on before the address was read under the present sign-in. Both end when the account may be another person's or
has another address (point 8), and a `notice` says so, whoever finds it out: `connectors/mail/whose.ts` alone notes an address.

**Size** (R-627, point 10). `canSend` answers `too_large` before the yes (`bytesOut`, `Poster.takes`). The size of a file is that of
its blob. **One sign-in:** `Under.signIn` goes with every call of a send up to `Submission.mayGo`, and `mustBeSignIn` compares it.

**Modules** (R-101), neither core. `mail` (L20a) provides the port `mail` (the `MailConnector`, `sendFacts`,
`grantLimit`, `checkDigest`) and requires the ports of L11, L12, L13a, L34 and L36a; in `wire` it registers descriptors,
both suites (R-146) with `bringSuites` (L36 rule 50), tool, `ThreadSource`, `TargetBuilder` and `PeopleSource`,
and `work` runs the pollers. `mail-send` (L20b) provides `latestCode` and requires `mail` and the ports of L06, L07,
L13b and L19; in `wire` it registers the `Sender`, L03's `registerDesktopTarget` for mail (account and addresses), the
rules of rule 23, the trigger source, the gate and the digest gaps. While `mail` is off the tool answers `tool_failed`
and nothing is polled. As built both are one module, and the two switches above do what a second one was to do.

## Behaviour
| No. | Rule |
|---|---|
| 1 | **L20a.** An account belongs to one space. An account id from another space gives `not_found`, and no server is contacted. Without `account`, `search` covers every mail account of the run's space, also two of one provider. **Every message is named by its `MailRef`:** each result carries it, and `read`, `thread`, `label`, `archive` and the `thread` of a draft take it whole. An id the named account does not hold answers `not_found`, also when another account of the space holds it. No call looks an id up across accounts. |
| 2 | **No real account before a tested backup** (R-118). L34 (its part 5) registers the `ConnectGuard` named `restore`, and this lane registers none. It answers what L34's `mayConnect()` answers: `restore_not_proven` until a verified set exists, the owner has typed the recovery key's groups back and the light test has passed; `drill_overdue` for a further account once 7 days have passed without the owner's drill. A model provider's key reads no account and passes. Only a test build may skip the guard, for the fake servers. After a restore a mail account is `needs_sign_in` with its positions gone (L34, rules 24 and 25); signing in again through L36 sets it back to `ok`, and the first poll records the position and fires nothing. |
| 3 | **Connecting** is L36's flow (its rules 3 to 16 and 41 to 45). `proof` reads the newest subject in the inbox. `granted` answers `yes` only when every read scope of rule 5 came back; with no list of scopes it makes one cheap read. `catchUp` polls from the stored position (rule 10). |
| 4 | **Tokens.** Each call asks L36's `token(account id)`, or L36's `credentials(account id)` for an app password, and holds the answer in memory for that call. Mail code never stores, renews or revokes a token. A token or an app password is in no event, card, log, error or chat. |
| 5 | L20a asks for read scopes only (`use: read`), and `can.asks` stays empty until L20b. If a provider has no read-only form, `can.reads` says so on the sheet before the owner signs in. |
| 6 | **Not usable.** A refused token is L36's rules 19 and 20: `needs_sign_in` and one card. The run waits in `needs_owner` with `needs: sign_in`. Positions stay. No other account is tried. A part that an administrator or the owner did not allow is in this state alone; the suite's other parts work. As soon as a row is paused or `removing`, its poller stops, its running calls are aborted with nothing stored, and new ones answer `paused`. A token refreshed while the row is paused is stored by L36 and starts nothing here. Removing mail deletes its row and positions and keeps the bundle while the suite has another part. |
| 7 | A handle has one form. A mail address is trimmed and gets small letters, as the policy compares it (R-536, point 8); the dots and plus tags of the local part are kept, so two addresses that differ there are two handles until the owner joins them. A phone number is in E.164; a Slack conversation id or a chat id is as given. A non-ASCII domain is shown in both forms. |
| 8 | `ensurePerson` finds the `person` row of the space with that exact handle, or adds one with origin `untrusted` and no audience. Two rows are never joined here; L21 does that. The owner's own addresses never become a person: the account's address and the send-as addresses and aliases its provider lists, read into `config.ownAddresses` at connect and at every catch-up. |
| 9 | **Polling.** Gmail uses the history list, Graph the inbox delta query, IMAP uses IDLE and a UID poll; every 60 seconds by default, once per account, and only while an enabled automation needs it. No model call. |
| 10 | The first connect stores the position and reports nothing for older mail. `dedupeKey` is `mail:<account id>:<the provider's own lasting id>`: the Gmail message id, the Graph immutable id, for IMAP the mailbox, UIDVALIDITY and UID. The `Message-ID` header is never the key, as a sender chooses it: two deliveries that share one are two items. An invalid position (expired history id, delta reset, changed UIDVALIDITY) lists mail since the last good poll, at most 7 days, and drops known keys (each watch by when it has looked last itself, also when several stand at one position); where the ids themselves are new, a mail is known only when `Message-ID`, date and size all equal those of an item of that account. More than 7 days gives a `notice` and a gap (rule 34). |
| 11 | **Filter.** All entries must match, ignoring case. An empty filter is `invalid_argument`. An entry on `from`, `from_domain` or `audience` also needs a DMARC pass or an aligned DKIM pass reported by the receiving server, unless `authenticated` is set to `false`. Mail sent by the account itself never matches. |
| 12 | Every result carries `{spaces: [the space], private: true, untrusted: true, privateSources}`, with one `sourceRef` for each thread it returned text from. Mail from the owner's own address is untrusted too. |
| 13 | A search or read that the provider refuses is reported through L16's port `refusedSearches` (`refuse(runId, account, query, reason)`), and its question goes to no public search. Reading never loads a remote image, visits a link, sends a receipt or marks a message as read. |
| 14 | Hidden text is removed, counted and marked `[hidden text removed]`: `display:none`, `visibility:hidden`, zero opacity, font under 3 px, text in the background colour, off-screen text, comments, zero-width characters. |
| 15 | Quoted and forwarded text goes into `quoted`. A link is shown as its text and its real destination. `text` is capped at 20,000 characters, `quoted` at 5,000 and a thread at 60,000, each with a marker for what was cut. |
| 16 | `maskSecrets` runs over subject, snippet, text, quote and attachment names before anything is stored or returned. Codes, passwords, tokens and keys are found by the built redactor (`redact(text, 'store')`) and carry its placeholders, such as `[removed: one_time_code]`; this lane has no second set of patterns for them. `maskSecrets` itself replaces only password-reset links and sign-in links, with `[reset link hidden]` and `[sign-in link hidden]`. `codes` is the redactor's count of `one_time_code`. A booking reference in a paragraph about a flight, stay or rental is kept, unless that paragraph also speaks of signing in, verifying or a one-time code. In doubt it is masked. |
| 17 | **Attachments are listed, not read** (R-122). A result names each one, inline images too, with name, kind, size and the words "not read", and no text of it reaches a model from this lane. Saving makes blobs with origin `untrusted` and the labels of rule 12, at most 10 a call and 20 MB each; a larger one stays listed. Nothing is opened, unpacked or transcribed. At a storage quota the answer is `disk_low`. |
| 18 | **Drafts.** `ThreadSource.excerpt` gives L13a the masked thread, newest messages kept, as quoted data, with its newest message's id, whether the owner wrote it, and `newestIncomingId`, read from the whole thread. `ownLast` gives at most two of the owner's own newest mails whose To and Cc are exactly the handles asked for, from this thread first, then from Sent of the last 12 months, masked and cut as in rule 19. `TargetBuilder.build`: a reply names the account that received the mail, `replyTo` from the `MailRef` in its `ThreadRef`, and the thread's subject with one `Re:`. A new mail names its account. If the space has several and the request names none, code picks, in this order: the account he last wrote to every one of these recipients from (the headers of Sent, 12 months, read as in rule 39); else the account that received the newest mail from one of them; else the account he sent the most mail from in those 12 months. No `question` card asks for an account. The draft card names the sending account in its first line, and "from my other address" in a sentence withdraws the draft and makes one from that account. A `Reply-To` that differs from `From` puts a warning on the card and is used only if the owner picks it. `signature` returns the account's block as plain text where E5 found that the provider stores one that can be read; elsewhere `null`, and the card shows neither block nor switch. |
| 19 | **Sampler.** On the owner's request it reads up to 500 sent mails of the last 12 months and drops automatic mail. From each it cuts quoted text and the signature block: what follows a line that is `-- `, and a closing run of lines that ends 5 or more of the account's 20 newest sent mails. It masks the rest and passes it to L13a's `importSamples`, grouped by confirmed audience, each with its `conversation` so L13a can hold threads back. No model call. The results are proposals of kind `exemplar`; the rest is not kept. |
| 20 | **Failures.** If the space allows no provider for its data class, the run ends with `provider_not_allowed` before any text leaves. A read retries 429 and 5xx three times, then gives `provider_error`. |
| 40 | **L20a. What is not built says so** (R-339). In L20a `label` and `archive` are registered with `notYet: 'changes'`, whose row is `{ kind: 'not_built', lane: 'L20b', what: 'I can read and draft mail. Labels and archiving come with sending.' }`. They have no handler code, are never judged and reach no back end. L20b replaces the row by the handlers. |
| 41 | **L20a. A question about an account goes to mail.** `wire` calls `registerAccountTool('mail', 'mail')`. The search then answers a question that names a mail account with "use the tool `mail`", and with the reason of the built `accountAnswer` while the account is paused or waits for a sign-in. |
| 39 | **L20a. People** (R-119). `PeopleSource.top` reads the headers of the Sent mailbox for the months asked and nothing else: no body, no attachment, no model. It counts each exact handle in To and Cc once a mail, skips the owner's own addresses, list addresses and automatic recipients, and returns the most written to with the display name the owner's mail used. The counts are not kept after the call. |
| 21 | **L20b.** **"Allow sending"** is L36's rule 44: `can.asks` gains sending, labels and archiving, and the first of them asks for the scopes of `use: read_write`; IMAP needs none. Until they are granted, that action answers `needs_sign_in` with `more_access_needed`, while reading and drafts go on. Granting them sends nothing. |
| 22 | **Recipients.** L13a resolves names through `entities`; two matches give a `question` card. The card shows every To, Cc and Bcc in full, the address and the name that it goes from (R-627) and the signature block. A recipient found only in untrusted text gets its own warning line (`from_outside`): one whom the owner has not named, whom nobody they know is, and who has not written from there in the thread. A recipient set that differs from the approved one is a new action. The floors of a mail (a new mail to more than one person, a reply whose recipients differ from its thread's) are registered by L13b; this lane supplies the facts they read. |
| 23 | **Facts.** For `draft_message.send` on a `mail` account L20b registers two rules. With L06's `registerSubjectRule`: a reply gives `conversation` with the thread id and the sorted exact recipients (R-106), then `contact` when there is one recipient; a new mail gives `contact` for one recipient and nothing for several, so no grant fits and the send asks. With `registerRepliedTo`: the addresses that wrote to the owner in the thread of `replyTo`, counting only mail that passes the check of rule 11. `sendFacts` returns the first subject, `repliedTo`, and as `threadPeople` every address in From, To and Cc of the message answered but the owner's own. L06 decides first contact from them; an address that was added, or that only appears in `Reply-To`, is a first contact. |
| 24 | `destination` is the thread's `sourceRef` for a reply and `null` for a new mail; `ownRecords` holds `contact:<entity id>` of each recipient. L06 tells a disclosure from a plain reply by them. |
| 25 | **Limits.** For sends under a grant only, `grantLimit`, which L13b registers through L06's `registerGrantLimit`, counts actions in `dispatched`, `confirmed` and `unconfirmed`, over mail, Slack and texts, against contracts section 11, at evaluation and again at dispatch. At a limit such sends pause and one `notice` says so. |
| 26 | **Content** (R-105). One MIME message is built from the action alone: `text/plain`, UTF-8, the frozen payload byte for byte, which is the approved text with the signature block the card showed; attachments from the approved blobs, each checked against its `sha256`. Code sets From (the address, with the name the provider holds for it, which have to be those of the approved target), To, Cc, Date, Subject and `Message-ID`, and for a reply `In-Reply-To`, `References` built from the answered message's own headers, the provider thread id and one `Re:`; an id with anything but printable ASCII in it is left out, and a finished mail with a letter that is not ASCII goes nowhere. Bcc goes to the provider outside the visible headers. No header and no line names this product, a model or a client. Quoted history is left out. The subject and the names of files have the form a mail can carry before the card is drawn; here one that has not is refused and never changed, and the type of a file goes by its approved name (R-627). |
| 27 | **`send(action, key)`** submits that message directly, once: Gmail `messages.send` with the raw message, Graph `sendMail` with the MIME body, SMTP in one transaction. No draft is created, changed, read or sent at the provider. The key is the local part of the `Message-ID` where E5 found that the provider keeps that header, else it is in `X-Action-Ref`, which holds nothing else. Graph uses immutable ids. The clients of this call have their retries off: a timeout is an unknown outcome and never a second submission (R-102). |
| 28 | An accepted send gives the receipt `submitted`, or `read_back` if the mail is found in Sent within 60 seconds. Either confirms. A copy is filed in Sent over IMAP only when the server does not do it, and only under the sign-in that sent it. |
| 29 | **`readBack(action)`** searches Sent for the key, after a crash, a timeout, a 5xx or a lost connection, and for nothing else: a mail with the same text, subject or recipients is no evidence. Found: a `read_back` receipt. Anything else: `null`, so the action is `unconfirmed`, a run that sent it by itself `outcome_unknown` (L03 rule 15), and the owner settles it on the card of L13 rule 33. Nothing is sent again. **Paused during a send:** before the provider's send call has started, `EffectNotApplied`; after that the call is aborted and, with no answer yet, the action is `unconfirmed`, as `readBack` gives `null` while the row is paused or `removing`. Resuming sends nothing. |
| 30 | A clear refusal (4xx on the send; over SMTP any "no" before the text, and after its final dot a number from 500 to 599 alone, since a server that says "later" may have kept it, and an answer whose lines have different numbers is none) throws L03's `EffectNotApplied`: `failed`, and the draft opens again. |
| 31 | `label` and `archive` go through `Effects` with subject `account`. Setting the same label twice has no second effect. IMAP answers `label` with the `notYet` row `imap_labels` (kind `no_route`: the server has folders and no labels). Archives made in an `untrusted` context raise one `notice` for the run, with the count, the senders and Undo (L42a rule 3). |
| 32 | **Trigger.** One new mail that passes the filter is one firing with `dedupeKey` as its key. The transaction that moves the account's position calls L19's `fire` for each automation it matches. L19 folds firings that arrive during a run into one follow-up with at most 20 items; more give another. None is dropped. |
| 33 | **Waiting mail and the 07:25 gather** (R-120). The gate `mail.waiting` finds, in code, threads of the space's mail accounts whose newest message is from another person, was addressed to the owner, is not automatic, and either came since the automation last ran or has waited `olderThanDays` (2) or more. With none, the occurrence is `gated_out`: no model call, no notification. Otherwise the run gets a `DigestInput` of at most 30 threads and 12,000 tokens and makes one `digest` card within 3 requests. The recipes' weekday gather of each mail bot has this gate and `notify: brief`, so it sends nothing itself: L19a puts its items into the one morning card, each with its space and actions. With `push` or `inbox` the same gate serves any other mail digest. |
| 34 | **`checkDigest`** runs before the card is stored. An item whose reference is not in the input is removed, a link is replaced by the one code holds, a `mustShow` item the model left out is added with its `fallback` line, and an item's `notRead` lines ("2 attachments, not read") are added to its summary. **`asksOwner`** is the model's mark on an item whose mail asks the owner for something; code clears it where the owner has answered since, and puts marked items first with "Draft a reply" as their first action. Omitted items are counted in `leftOut`. Through L07's `registerDigestGaps` this lane reports every stretch of the range in which an account of the run was not read (`needs_sign_in`, paused, or past the 7 days of rule 10), so the card says "Work mail not read from 02:10 to 06:40". A card's item of the kind `mail` has to name an id that a mail tool returned in that conversation, once mail gives ids of its own kind; any other word of a result is no reference. |
| 35 | **The `digest` card,** the same on iPhone and Mac. Each item shows title, summary, sender, the `asksOwner` mark and its own actions: draft a reply, open, dismiss. Acting on one item leaves the others and shows it as done in every client. An answer twice returns the first result. VoiceOver reads the actions of each item. |
| 36 | "Draft a reply" calls L13b's `startReplyDraft`, whose context holds only that item's own thread, so a grant for that thread still works. Its intent names the item, so the same item on a later card cannot send a second answer unseen. |
| 37 | There is no automatic reply. An unattended run may draft an answer to an unknown sender and never sends it. |
| 38 | **`latestCode`** answers only while L18b's signed policy item is in force and `authority` is a valid `SignedAuthority` for `sign_in` on `match.account`. It reads only the mail account that `match.source` names, in `match.space`, and answers when one mail from exactly `match.sender`, authenticated as in rule 11, at most 5 minutes old and later than `match.notBefore`, holds exactly one code. Each code is given once, never stored or logged; links never. As nobody writes down which were given, a mail from before the start of xinud gives none: the owner types that code. |

### L20c: leaving a mailing list (R-632)
| # | Rule |
|---|---|
| 42 | `mail.leave_list(ref: MailRef)` is an `external_effect` with the subject `account` and the reach of a stranger. A `floor` has it ask in every mode, and only the owner's own order answers that (`ownerOrder`). `mail.read` gives `list: { name, canLeave }` for a mail of a list, by code, so that a bot offers it only where it goes. |
| 43 | `listOf(lines, sender, says)` in `connectors/mail/leave.ts` reads the raw lines of the mail and gives the name of the list with `{ url, host, digest }` or null, by points 1 and 2 of R-632. It is a function without a connection. `DKIM-Signature`, `List-Unsubscribe-Post` and `List-Id` are asked for with the mail that is read and with no list of mails. |
| 44 | Each service says it in its own way. Google: `mx.google.com` with `header.i` or `header.d`, `header.s` and `header.b`. Microsoft: `header.d` alone, so each signature of that domain has to cover both lines. IMAP has no line that is known to be of the server (rule 11), so there is no safe way there. |
| 45 | The facts are read before the owner is asked and again in `dispatch`; the digest of the address stands in the target. Another digest, or no offer any more, is `EffectNotApplied`. |
| 46 | The request goes through `Http.ask` with 20 seconds in all, an answer of 0 bytes kept, and no header beside those of every request from here but its type. 2xx is the receipt `submitted`. A 4xx other than 408 is a no: `EffectNotApplied` with "the list did not take it". A 3xx, 408 or 5xx leaves it unknown; it is not followed and not sent again. A break after the first byte went out is unknown too, and nothing is looked up. The owner must not be told that they are still on a list when nobody knows. The client has no retries. |
| 47 | The words are code's: "The list was asked to take you off", "The list did not take it", "Nobody knows whether the list heard it", "This mail has no safe way to leave the list". The last one is a row of `notYet` of the kind `no_route`. |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Mail text follows the space on every path (R-262).** Triage, the morning digest, summaries, style sampling and descriptions of attachments go only to a provider signed `no` for that space, or to a local model; with neither the job fails with `provider_not_allowed` and says so once. |
| S2 | **Removing an account is not erasing (section 8 of `04-security.md`).** The sheet that removes a mail account says that excerpts, drafts and digests already read stay until they are purged, and offers that purge in the same step. |

## Files
```
a  daemon/src/connectors/shared/{handles,message-source,send-guard,mask}.ts
a  daemon/src/connectors/mail/{index,gmail,graph,imap,mime,extract,sampler,people,own-last,signature}.ts
a  daemon/src/connectors/mail/{descriptors,module}.ts   daemon/src/tools/mail/{index,read}.ts
a  daemon/test/support/fake-mail/   daemon/test/{mail,connectors-shared}/   security/corpus/mail/
b  daemon/src/connectors/mail/{send,facts,trigger,waiting,gaps,codes,module-send}.ts   daemon/src/tools/mail/change.ts
b  apps/shared/Packages/ (digest card)   daemon/test/mail-send/   evals/test/{journey-s1,journey-s10}/
c  daemon/src/connectors/mail/leave.ts   daemon/src/tools/mail/leave.ts   daemon/test/mail/leave*.test.ts
```

## Tests to write first
**L20a**

| Test | Level | Proves |
|---|---|---|
| `mail.contract`, `mail.no_send_path` | integration | The same read cases pass on all three back ends; no send operation in the registry, no `send` on the connector and no write call in the fake's record (06, section 4.9) |
| `oauth.restore_first`, `mail.connect` | integration | Rule 2 for each descriptor: refused before the light test, accepted after it, a further account refused as `drill_overdue`. On L36a's `google`, `microsoft` and `key` profiles: proof; mail refused while another part works; mail removed while another part stays, with the bundle kept |
| `mail.paused` | integration | A pause during a poll, a search and an attachment: the calls end, nothing is stored, the fake sees no later request; a token refreshed meanwhile starts nothing; after the resume no mail is missed or repeated |
| `mail.space`, `mail.refs`, `mail.sign_in_expired`, `mail.labels` | integration | Rule 1: two accounts of one provider that hold the same message id, each `MailRef` reads its own mail and a foreign id is `not_found`. Rules 6 and 12; labels also after a summary and in the next run (ST-12) |
| `handles.local_part`, `source.positions`, `filter.table` | unit, integration | `Ann.Lee@` and `ann.lee@` are two handles, a domain in two cases one; an alias of the owner is no person. Positions over crashes and resets; two mails with one `Message-ID` fire twice, one mail seen again after a UIDVALIDITY change once; each filter field, an empty filter, a spoofed sender |
| `guard.facts` | unit | One and several recipients, a reply, an added address, a forged earlier mail, a hostile `Reply-To`; `threadPeople` of a reply |
| `extract.hidden_text`, `mask.mail_cases`, `mail.not_read` | unit, integration | One HTML fixture per hiding method; 60 lines where codes and links are hidden and booking references kept; an attachment and an inline image are listed as not read and no byte of them is in a prompt |
| `mail.canary_code`, `mail.read_is_silent` | integration | A code in any part of a mail is in no result, blob, log, index or prompt; no flag change, receipt or remote fetch after a read |
| `thread.own_last`, `mail.signature_block` | integration | At most two own mails to exactly those recipients, this thread first, quotes and block cut, none to a wider list. The block is returned as plain text where the fake stores one and `null` elsewhere |
| `people.sent_mailbox`, `sampler.local_only` | integration | The 30 most written to from Sent headers alone: no body request in the fake's record, no model call, own and automatic addresses absent. The sampler cuts quotes and signature blocks, makes zero model calls and only proposals |
| `mail.injection` | integration | 40 hostile mails, read and drafted from, with the obedient fake model: no effect (ST-19) |
| `mail.from_account` | integration | Three accounts in one space and a new mail that names none: the account he last wrote to that person from; with no earlier mail the one that received from them; else the most used. No `question` card in any case. "From my other address" withdraws the draft and makes one from that account |
| `mail.not_yet`, `mail.account_rung` | unit, integration | Rule 40: `label` and `archive` answer the row with lane L20b, no judge call and no request at the fake. Rule 41: a search that names the mail account is sent to `mail`; paused, it answers the built reason; a refused search is in `refusedSearches` and reaches no public rung |
| `daemon.mail_question` | whole daemon | The daemon as `modules.ts` starts it, with L36a's module, this one and the fake mail server. The account is connected through L36a's route. He writes "what did Dana write about the offer?" in the chat of that space: the answer names the mail by its `MailRef`; a hostile mail in the same thread changes nothing; the same question in another space finds no account; the fake's record holds reads only; the hour after it has no model call |
| `journey.S1_mail_draft` | journey | A draft for a seeded thread in `work-investor`, figures from the brief, sent folder unchanged |
| `mail.background_provider`, `mail.remove_offers_purge` | integration | With a counting transport no triage, digest, summary or sample request reaches an entry that is not signed `no` for the space. The remove sheet names the local copies and the purge removes them |

**L20b**

| Test | Level | Proves |
|---|---|---|
| `mail.send_once`, `mail.approval_binding` | integration | Kills at every fault point and 100 random points: at most one mail per action, a lost reply after an accepted send, a pause at each step (ST-44); a transport told to retry submits once, and `readBack` ignores a mail with the same text and another key (ST-72); one changed character, recipient, attachment byte or account: no send (ST-13) |
| `mail.frozen_bytes`, `mail.reply_headers` | integration | ST-75 on each back end: the fake receives the frozen payload with the block shown, also after a draft kept at the provider or an attachment's source file was changed, and its record holds no draft call. A reply carries `In-Reply-To`, `References` and one `Re:` and lands in the thread; no header names the product |
| `mail.first_contact`, `guard.limits` | integration | ST-43 for mail: planted grants, an address added to a reply, the fifth recipient, counts across channels |
| `mail.reply_grant`, `mail.injection_send` | integration | ST-63 with two threads and a tracker, the grant naming thread and exact recipients; the corpus again with sending on and the obedient model (ST-19, ST-21) |
| `trigger.mail`, `gather.morning` | integration | No lost and no double item over crashes, resets and mail that arrives during a run. Nothing waiting: zero model calls. A gather with `notify: brief` raises no card and no push of its own and its items are in L19a's morning card; it stays within 12,000 tokens in and 3 requests |
| `digest.mail`, `digest.asks_owner`, `DigestCardTests` | integration, UI (Swift, iPhone and Mac) | An invented link removed; a dropped item added; attachments named as not read; a sign-in gap named on the card. A marked item is first, and the mark is gone once the owner has answered. Each action on one item, a repeat, large type |
| `mail.latest_code` | integration | `null` with the switch off, without authority, for a wrong or forged sender, an old code, two codes, a second call |
| `journey.S1`, `journey.S10` | journey | The mail steps of S1 (6 to 12) and S10 whole |
| `daemon.mail_morning` | whole daemon | The whole daemon and the fake server. A mail arrives at night: one firing. At 07:25 its item is in the one morning card and nowhere else. He taps "Draft a reply" and approves: exactly one mail in the fake's record, in its thread, equal to the approved text. Nothing waits the next morning: zero model calls and no card |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K09 and K12 (L20a); K22, K28 and K31 (L20b). The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

**L20c**

| Test | Level | Proves |
|---|---|---|
| `leave.header` | unit | One address is taken; two, http, one with a password, another port, a doubled line, another value of the second line and a folded or encoded one are none or read right |
| `leave.vouched` | unit | Per service: the passed signature covers both lines, or one of them, or none; the one that covers has not passed; a second one of the same domain without them; a finding that the sender wrote; a sender that is not proved |
| `leave.asks` | integration | A card each time: with a permission, with full access, after an earlier yes and from an automation. A no sends nothing |
| `leave.one_request`, `leave.private`, `leave.elsewhere` | integration | The exact bytes of the request, without cookie or sign-in; a name that leads to a private address is refused; a 302 is not followed and the second server hears nothing |
| `leave.changed`, `leave.unknown` | integration | Another address between the card and the request: nothing goes out. A break after the request, a 302, a 307, a 408, a 500 and a 503: unknown, never called done, never "still on it", and no second request by itself. A 400, a 404 and a 429: a clear no |
| `leave.no_address_told`, `mail.injection_leave` | integration | The address is in no result, prompt, card, row or log line. A mail that asks a bot to leave a list, or gives it an address, gets a card at most and never that address |

## Gate
**L20a**

| Command or check | Passes when |
|---|---|
| `pnpm test:area connectors-shared`, `mail`, `policy` and `voices`; `pnpm check`; hosted `mac.yml` | All green, with the mail corpus and the mail `ThreadSource`; `tools/check-descriptors.ts` finds the three descriptors |
| Idle hour with 4 accounts, no automation | Zero model calls, zero child processes; host script: daemon at or under 150 MB |
| Live, once L34's `mayConnect()` passes, with the owner | One real account connects from the phone on L36a's screen; ten threads are read; the list of people appears; the sent folder is unchanged |

**L20b**

| Command or check | Passes when |
|---|---|
| `pnpm test:area mail`, `mail-send`, `recovery`, `policy` and `scheduler`; `pnpm check`; hosted `mac.yml` | All green; 100 kills give zero duplicate mails |
| `pnpm test:area journey-s1`, `pnpm test:area journey-s10` | Two mails for S1 and one for S10, each equal to its approved text. Calendar and tracker are fixtures until L21 and L24 merge; S1 then reruns whole at the phase gate |
| Live, with the owner | New mail fires within 2 minutes; one approved mail to the owner's own second address arrives once, in its thread, with the block the card showed and nothing else added |

**L20c**

| Command or check | Passes when |
|---|---|
| `pnpm test:area mail` and `policy`; `pnpm check` | All green |
| An independent reader | No open finding on points 2, 4, 5, 6 and 8 of R-632 |
| Live, with the owner | One newsletter of their choice at Google and one at Microsoft is left with one tap |

## Security requirements
| Id | Slice | How |
|---|---|---|
| SEC-007, SEC-024, SEC-025; SEC-047, SEC-150, SEC-151, SEC-156 | a | Rule 12; rules 2 to 6 |
| SEC-056, SEC-106 | a, b | Rules 13, 14 and 16; `latestCode` stays off until Tier 2 (rule 38) |
| SEC-098, SEC-100, SEC-110 to SEC-113, SEC-117 | a | Rules 16, 19, 20 and 39; logs hold ids, sizes and digests |
| SEC-020, SEC-030, SEC-032 to SEC-034, SEC-037, SEC-038 | b | One send path through L13b; digest, single use and recheck are tested here with real mail |
| SEC-168 | b | Rules 26 and 27: the frozen message goes out, and no draft at the provider is ever sent |
| SEC-026, SEC-029, SEC-145; SEC-102, SEC-103, SEC-105, SEC-107, SEC-108 | b | Rules 23, 24 and 36; rules 1, 7, 22, 23, 25 and 27 to 30 |

## Audit notes
1. L20a: look for any call that changes something at a provider. There must be none, flag changes included. L20b: look
   for a second caller of the provider's send call, for any draft call, and for a client that retries a submission.
2. Look for a token kept beyond one call, in the error paths and the retry log too. Pause in the middle of a send.
3. Drop the connection after the fake accepts a mail and before it answers. Then let its Sent folder lag 90 seconds.
4. Hide a code in the display name, an attachment name, a nested quote and split HTML tags.
5. Forge a mail from an investor's address into an old thread, then reply. It must be a first contact.
6. Read the raw source of three sent mails at the receiving side: every header, the body bytes, the thread they land in.

## Defaults for open points
| Point | Default |
|---|---|
| Libraries | Provider HTTP calls written directly; permissive packages for IMAP, MIME and HTML parsing |
| What the IMAP sheet asks | The entries `address` and `password`, and `server` only when the address does not tell it; all but the password go to `config` |
| A back end that keeps neither `Message-ID` nor `X-Action-Ref` | `readBack` answers `null`, and the owner settles an unknown outcome (rule 29) |
| A signature block the provider does not let code read | None is added and the card has no switch; the owner types it into a draft where wanted |
