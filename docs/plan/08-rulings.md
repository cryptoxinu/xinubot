# Rulings: revision 2 of the plan

Status: version 2 (2026-12-23). This file records the designer's rulings on three sets of findings: the independent
audit by the second research track (39 findings, F-01 to F-39), the issues raised by the sessions that wrote the lane
briefs (about 110), and a stress test of the first version of these rules (20 findings, V-01 to V-20). Sections 1 to 9
state each rule once (R-001 onward). Sections 10 to 12 map every finding and issue to its ruling.

The other plan documents have been edited to match these rules. Where one of them still disagrees with a rule here, the
rule wins and the disagreement is a defect to report as a change request (`05-build-plan.md`, section 1.4).

## 1. Order of work

**R-001. The phases change.** Real mail and voices come before the browser, because the product's first purpose is
messages that sound right. The browser, the credential broker and the wider web ladder follow the daily channels.

| Phase | Name | Lanes | What the owner can do at the end |
|---|---|---|---|
| 0 | Scaffold and spikes | L00, then E1, E3, E5, E6, E7 | Nothing yet. Five experiments have fixed the open choices. E2 and E4 run before their lanes in Phase 6 and are not part of this gate; nor are E10, E16 and E12, which run before their lanes in Phases 3 and 4. |
| 1 | Core | L01 to L10 | Chat with a bot from the phone and the terminal on any API model, with files, a sandboxed shell, approvals, cost and crash recovery. Trial data only: no real account is connected in this phase. |
| 2 | Bots that remember and sound right | L35a, L11, L12, L13a, L14, L34, L36a, L20a, L15 | The Mac app beside the phone app. Several bots in Work and Personal with memory and voices. One real mail account is read, and drafts for it come out in the right voice for the owner to review. Nothing is sent yet. Nightly backup and a proven restore exist before the first real account is connected. |
| 3 | Channels and schedule | L16, L13b, L19a, L19b, L20b, L21, L22, L23, L24, L28a, L36b, L37a, L38a, L38b | Sending mail, calendar, contacts, Slack, Telegram, texting, a directory of outside services, trackers, search and fetch, scheduled and watched jobs. **Milestone "Daily"**: the owner can use Xinu Bot in place of the reference product for accounts reachable by API. |
| 4 | Browser and sign-in | L17, L18a, L18b | A real browser with tab limits and challenge hand-off, owner-assisted sign-in, then stored-credential fill. The full web ladder of journey S6. |
| 5 | Phone polish and extension | L25a, L25b, L26, L35b, L27, L28b, L25c | The full phone app, voice, skills the bots improve, the bot designer and plug-ins. **Milestone "Extended"**. |
| 6 | Reach | E4, L29, L30, L33; on demand L31, E2, L32 (Codex opened early, R-565) | Desktop control on a node, hardening, the soak; the container tier, a virtual machine and vendor runtimes when a real task needs them. |

If spike E5 shows that an account the owner depends on cannot be reached by API or IMAP, lane L17 moves into Phase 3
ahead of L22 to L24, and the Phase 3 gate lists which triggers the browser cannot replace. Spike E5 may authorise
against the owner's real accounts only to prove that they can be reached: read-only scopes, no message body written to
disk, and the tokens deleted and the authorisation revoked at the provider when the spike ends. Its send, `Message-ID`
and Slack metadata checks use test accounts. An account that only IMAP reaches has no read-only scope: E5 may open it
with `EXAMINE`, which cannot change the mailbox, using an app password the owner creates for the test and revokes at the
end. Reading counts from the Mac's own stores in E6 is not connecting an account; no content leaves the test. E5 also
records whether the account's administrator allows the send scope, so a read-only success is not taken for a working
channel.

**R-002. Slices.** Ten lanes are built and audited in slices. A slice has its own row in `PROGRESS.md`, its own gate and
its own audit. Each of these briefs has a "Slices" heading that assigns its behaviour rules and tests.

| Slice | Phase | Holds |
|---|---|---|
| L09a | 1 | Pairing, keys, local store, outbox, roster, thread view, streaming, cards, signed approvals |
| L09b | 1 | Minimum inbox, usage, settings (pause, limits), audit head check, push (the daemon's sender and the notification extension), deep-link recovery, `testflight.yml`, the registered-device build |
| L13a | 2 | Voice folders, the resolver, exemplars, the lint, the writing call, `drafts` and draft cards, edit capture. Nothing in it can send |
| L13b | 3 | The outbound path for every channel: prepare, the dispatcher, receipts, `contacts_sent`, tested against a fixture connector |
| L18a | 4 | Account store, origin binding and Tier 1 (stored credential, filled after a signed approval for each use). Tier 0 and the `sign_in` card belong to L17 |
| L18b | 4 | Tier 2 (standing grant for one account) and codes read from mail or texts. Off until its own audit passes and the owner turns it on with its own signed policy item. Accepted risk 14 is accepted once, before Tier 1 |
| L19a | 3 | `automation.json`, occurrences, `cron` and `once`, gates, budgets, delivery, auto-pause, the silence limit, catch-up after downtime |
| L19b | 3 | The trigger framework and the triggers `message`, `calendar`, `tracker`, `file`, `webhook`, `event_source`, `bot`, `group` |
| L20a | 2 | Mail accounts, the shared connector modules, search, read, thread context, the voice sampler, draft cards. No send |
| L20b | 3 | Send (prepare, sign, dispatch, receipt), mail triggers, digests, `latestCode` |
| L25a | 5 | Full inbox, memory review, rules and grants editor, voice editor, usage |
| L25b | 5 | Tracker views, automation editor, task board, live-view polish |
| L25c | 5 | Optional surfaces: widgets, share extension, Live Activities, quick capture. Built only if the owner asks |
| L28a | 3 | MCP client, connector set-up and secrets, deferred tool loading for connectors |
| L28b | 5 | Plug-in folders, imports, the catalogue. Plug-in hooks are listed as unsupported and never run |
| L35a | 2 | The Mac app: target, pairing, Touch ID approvals, sealed store, main window, local notices, parity and two-client tests, notarised release |
| L35b | 5 | Menu-bar item, quick question, Services entry, several windows, keyboard map, drag and drop |
| L36a | 2 | The connections registry, sign-in, suites, set-up guides, health, renewal, pause and removal |
| L36b | 3 | The directory of official servers, its probe, one-tap connect |
| L37a | 3 | Telegram through the owner's own bot |
| L37b | none | Telegram as the whole account. In no phase; built only if the owner asks and signs (R-100) |

**R-003. Dependencies.** The "Needs" column of the lane table becomes:

| Lane | Needs |
|---|---|
| L09a | E7, L02 |
| L09b | E7, L03, L06, L08, L09a |
| L13a | L09a, L11, L12 |
| L13b | L06, L09a, L13a |
| L32 | E2, L05, L28a |
| L26 | L25a, L35a |
| L35a | L08, L09b |
| L35b | L25b, L35a |
| L36a | E5, L09b, L11, L35a |
| L36b | L28a, L36a |
| L37a | L13b, L16, L19b, L20a, L36a |
| L08 | E6, L02; its pause and stop tests use a typed fake of L03 until the Phase 1 composition gate |
| L10 | L02, L03, L05, L06, L07, L08, L09a, L09b |
| L14 | L06, L11, L12 |
| L34 | L03, L08, L11, L12 |
| L15 | L11, L12, L20a |
| L20a | E5, L11, L12, L13a, L34, L36a; no real account is connected before the conditions of R-118 |
| L16 | L07 |
| L19a | L03, L06, L07, L09b, L11, L16 |
| L19b | L19a, L14 |
| L20b | L13b, L19b, L20a |
| L21 | E5, L08, L13a, L19b, L20a |
| L22 | E5, L13b, L19b, L20b |
| L23 | E6, L07, L08, L13b, L19b, L20a, L21 |
| L24 | L11, L13b, L19b, L20b, L21 |
| L17 | E3, L06, L08, L09a, L16 |
| L18a | L17 |
| L18b | L18a, L20b, L23 |
| L27 | L07, L11, L12, L19a |
| L28a | L05, L06, L07, L16, L36a |
| L28b | L28a, L27; executable plug-in parts also need L31 and stay off until it exists |
| L31 | L07, L16; the macOS guest tier also needs L29 and L30 |

L20a owns `daemon/src/connectors/shared/` (`handles`, `message-source`, `send-guard`, `mask`); L36a owns `oauth` and the
connect flow. It merges before L21, L22 and L23 open. L08, L23 and L34 are size L, as are L09a, L35a and L36a. L31 turns
on the executable plug-in parts of L28b in the container, with their test.

**R-004. Phase gates double as composition gates.** The Phase 1 gate adds a composition suite owned by L10: a run that
passes policy, is dispatched, is paused mid-dispatch, is stopped by the independent Stop command, and recovers after a
crash with a lost acknowledgement. Its phone journey uses a fixture effect; journey S10 in full runs at the Phase 3
gate.

**R-005. Who owns what.** One lane owns each shared piece:

| Piece | Owner | Others |
|---|---|---|
| Redaction of secrets before anything is stored or logged | L01 (library and tests) | L04 outbound requests, L05 tool results, L06 audit entries |
| Secure entry of provider and connector secrets | L08 (Mac form, Keychain), L09b (phone form) | L02 carries the value to the helper; it never enters chat or the database |
| Audit log | L06 (table, chain) | L02 (`GET /audit`), L09b (head check), L25a (search) |
| Pause, Stop, restart limit | L03 (dispatch barrier), L08 (supervisor, local Stop, five starts in ten minutes then stay down) | L09b (controls), L19a (unattended rules), L33 (drill) |
| Push sender and notification extension | L09b | L19a (quiet hours, daily cap) |
| Shared Swift packages, platform seams, registry, owner-state client | L09a | L35a builds the macOS side; every app lane registers once for both platforms |
| Owner state (R-096) | L01 (table), L02 (routes, frames) | L09a (client), L25a (roster order), L35a (two-client tests) |
| Enrolling a further device | L02 (route), L08 (helper check, offer window of Xinu Host) | L35a (offer and scan screen) |
| Connections registry, `oauth`, the connect flow, the Connections screen | L36a | Every connector registers a descriptor and adds no screen of its own |
| System jobs before the scheduler exists | L03 (`registerSystemJob`) | L12, L13a and L34 register jobs; L19a adopts the registry |
| `SignedAuthority` | 07 (type), L06 (issue, check in the daemon), L08 (check in the helper) | L18, L23 use it |
| Workspace clean-up; run archive | L07; L03 | |
| Admission control, storage quotas | L03 | L08 reports load and disk; L09b runs the host-absent timer; L10 keeps the baseline |
| Drafts and their cards | L13a | L13b adds prepare and the states that follow it |
| The outbound path: prepare, the dispatcher that calls `Connector.send`, receipts | L13b | L20b, L22 and L23 supply `send` and `readBack` only |
| `contacts_sent`, the first-contact test, the same-text count | L06 | Written by L13b's dispatcher |
| Phone surfaces needed before Phase 5 | The lane that needs one, on L09a's card framework | Account consent L36a, digest card L20b, compose hand-off L23, grant renewal L06, purge card and memory sheet L12, import sheet L15, prices beside the spending limits L09b, re-pair after a restore L34 |
| Voice samplers | L20a (mail), L22 (Slack), L23 (texts) | L13a owns the resolver and the rule of R-119 on when a voice may send |
| Tasks | L14 | L07 has no task code |
| Importers | L15 (the earlier assistant, exported bot folders, another product's bot template), L11 (recipes), L28b (extensions) | Imports are data. Imported code runs only in the container tier; the one exception is a local MCP server the owner installed and approved (R-067) |
| Release workflows | L08 first notarised Mac build, L09b first phone build | L33 hardens both and adds the in-app update check |

The owner's tab (browser extension and native messaging) has no lane. It is "Later"; SEC-073 applies only if it is
built. Native Mail drafts, Shortcuts and location leave the launch list of helper operations.

## 2. Transactions, actions and approvals

**R-010. Accepting a mutation.** `POST /threads/{id}/messages` and every other mutating route write the `client_ops`
row, the domain rows, the events and (for a message) the queued run in one transaction. A repeat of the same
`clientOpId` returns the stored response.

**R-011. Snapshot cut-over.** `GET /snapshot` returns `{epoch, seq, ...}`, where `seq` is the last event the snapshot
includes. The client then reads `/sync?after=<seq>`. A client whose `epoch` differs gets `snapshot_required` and
discards its mirror of the data first; its outbox is kept.

**R-012. Action states.** `proposed`, `approved`, `dispatched`, `confirmed`, `unconfirmed`, `failed`, `refused`,
`expired`, `superseded`. `actions` gains `authorised_by` (`policy`, `grant:<id>` or `approval:<id>`) and `receipt_level`
(`submitted`, `read_back`; an action is `confirmed` at either). Transitions: `proposed` to `approved`, `refused`,
`expired` or `superseded`; `approved` to `dispatched`, `expired` or `superseded`; `dispatched` to `confirmed`,
`unconfirmed` or `failed`; `unconfirmed` to `confirmed` or `failed`, by look-up or by the owner's
`/actions/{id}/resolve`. `ActionStates` is still the only writer and exposes one method per transition; each takes the
transaction and, for run-owned transitions, the run's lease generation.

**R-013. The dispatch transaction.** `Effects.dispatch` does these in one transaction and fails closed if any fails:
check the pause flag and the run's lease generation; `PolicyEngine.verifyAndConsume`; reserve cost (R-070); move the
action to `dispatched` with its idempotency key; insert the audit row; append `action.state`. Only after the commit does
it call the effect. A second transaction records the receipt, the audit row and usage. A late or repeated result for an
action already past `dispatched` is ignored and logged. An action the owner sends from a card is dispatched by the
engine under a lease on the action (`leases.kind = action`), whether its run has ended or is waiting, and the
transaction checks that lease instead of the run's. A waiting run receives the result as an input event and never
dispatches that action itself.

**R-014. Audit log.** The log is the table `audit_log` (`n`, `prev_hash`, `hash`, `kind`, `body`, `salt`, `body_digest`,
`at`), append-only and hash-chained: `body_digest` is SHA-256 over `salt` and `body`, and `hash` is SHA-256 over
`prev_hash`, `n`, `kind`, `at` and `body_digest`. A purge replaces `body` and `salt` with a marker and keeps
`body_digest`, so the chain still checks. The table replaces `audit_index` and the JSONL body, and there is no monthly
export. If the audit row cannot be written, nothing is dispatched. The phone stores the head.

**R-015. Waiting runs.** A run in `needs_owner` holds no worker lease and needs no renewal. It keeps its place in its
thread. Children run in their own threads. Resuming takes a new lease generation. Cancel works on a waiting run without
a lease. `needs` gains `child`, `owner_takeover` and `limit`. The run states of the L03 brief are copied into
`07-contracts.md`, section 3.

**R-016. `SignedAuthority`.** One type for every signed permission. Every signed body states its `kind`, and a verifier
refuses a kind it did not expect.

```ts
type SignedAuthority = { kind: 'approval' | 'grant'; body: string; keyId: string; signature: string };
// body is the canonical JSON (RFC 8785) of one of:
type ApprovalBody = { v: 1; kind: 'approval'; actionId: string; digest: string;
                      decision: 'once' | 'task' | 'always' | 'never'; expiresAt: number; epoch: number;
                      policyVersion: number; despite?: string[]; deviceId: string; nonce: string };
type GrantBody = { v: 1; kind: 'grant'; grantId: string; tool: string; operation: string; subject: Subject;
                   bot: string; space: string; coversTainted: boolean; coversDisclosure: boolean;
                   scope: 'standing' | 'task'; runId?: string; maxUses?: number; issuedAt: number;
                   notAfter: number; binding: number; codeSource?: string; epoch: number; deviceId: string;
                   nonce: string };          // codeSource: the account a sign-in may read its code from, R-064
// what actions.digest covers: SHA-256 of the canonical JSON of
type ActionContent = { v: 1; tool: string; operation: string; bot: string; space: string; machine: string;
                       target: JsonObject; binding: number; payloadSha256: string };
```

**A series of posts on X (L44, rule 4) is one approval over an ordered list of single posts,** `SeriesApprovalBody` of
`07-contracts.md`, section 13.27: each member has its action id and its digest, and is used up once, in that order.
Everything else approves one action.

The action id, epoch, policy version and expiry are bound by `ApprovalBody` and are not in the digest. SEC-030 is
amended to say so. The daemon, the phone and the helper share test vectors for these bodies.

- **Minting.** The daemon mints `grantId` and the card shows the whole body. For `task` the phone signs the approval and
  the grant under one Face ID and sends both; the approval authorises the first action. For `always` it is the same: one
  sheet shows the scope, and one Face ID signs both (R-106).
- **Helper checks.** The helper holds the approval public keys it enrolled itself. Before it releases a credential or
  sends a text it is given the `ActionContent` and the payload, recomputes both hashes, and acts only on what they hold.
  For an approval it checks key, signature, epoch, expiry, digest, and that the approval was not used before. For a
  grant it checks key, signature, epoch, `issuedAt` at most 30 days ago, `notAfter`, that tool, operation and subject
  equal those of the `ActionContent`, and uses against `maxUses`. `verifyAndConsume` makes the same checks first.
- **Renewal.** Seven days before a grant for a helper-gated effect reaches 30 days, one `grant_renewal` card lists all
  such grants and one Face ID renews them. The helper learns of a revocation only from the daemon; `04-security.md`
  records that as accepted.
- **Policy changes.** `policyVersion` records what the owner was shown. A later policy change does not void a signed
  approval. At dispatch, steps 1 to 3 of R-020 run again under the current policy, and only a block refuses it, as
  `stale_policy`.

`approvals` and `grants` store `body` and `key_id`. `grants` gains `state` (`in_force`, `suspended`, `revoked`),
`max_uses` and `uses`. Revoking needs only an authenticated device.

The helper keeps its own copy of the current epoch. It changes only when a restore is confirmed with local
authentication at the Mac, never on the daemon's word, so an approval from an earlier epoch cannot be passed off as
current.

**R-017. Edited drafts.** A new table `drafts` (prefix `drf`) holds each draft: card, thread, run, bot, space, channel,
account, target, text blob, voice, voice version, why that voice was chosen, exemplar ids, model, model revision, lint
version and result, state (`open`, `prepared`, `sending`, `sent`, `discarded`, `expired`), action id and the time of the
last edit. `/drafts/{id}/prepare` freezes the text and target and creates the action. Any later edit moves that action
to `superseded` and the draft back to `open`. The approval clock starts at prepare. An edit or discard can still cancel an
approval until dispatch. A second prepare can replace a proposal, but returns `conflict` once the owner approves it,
even if the draft revision has not changed (entry 1255). From dispatch on, all three return `conflict`.
The draft is `sending` while its action is `dispatched` or `unconfirmed`, becomes `sent` on `confirmed`, and
returns to `open` on `failed`, `refused` or `expired` until its own 7 days end (R-109).

**R-018. Send targets.** The `target` of a send is one of:

```ts
type SendTarget =
  | { channel: 'mail'; account: string; to: string[]; cc: string[]; bcc: string[]; subject: string;
      replyTo?: { threadId: string; messageId: string }; attachments: { name: string; sha256: string }[] }
  | { channel: 'slack'; account: string; conversation: string; threadTs?: string; audienceDigest: string;
      attachments: { name: string; sha256: string }[] }
  | { channel: 'text'; account: string; chat: string; participants: string[]; membersDigest: string;
      attachments: { name: string; sha256: string }[] };
```

The digest is that of R-016. A text whose chat membership changed since approval is refused. The helper verifies texts
and credential releases; mail and Slack sends are verified by `xinud` only, which `04-security.md` records as accepted.
A receipt is `submitted` (the service took it) or `read_back`; anything else is `unconfirmed`, and an inconclusive
result is never sent again. The send action is `tool: draft_message`, `operation: send`. `draft_message` takes `intent`:
`review` or `send_if_allowed`. L13a's own parameter for what a message must achieve is named `brief`.

## 3. Policy

**R-020. Eight steps.** The answer to a proposed action is built as follows. A block is final.

| Step | Input | Effect |
|---|---|---|
| 1 | Hard blocks in code (unchanged list, plus payments and purchases) | Block |
| 2 | Remembered refusals | Block |
| 3 | Per-thing "block", or `read_only` mode and a write | Block |
| 4 | **Floor.** Any of the conditions in R-021 | At least ask. Only a signed approval of this exact action satisfies it. No grant and no mode does |
| 5 | Mode and the per-thing setting | Starting answer |
| 6 | A matching grant | Turns an ordinary ask into allow. It counts under step 7 only if it covers that case |
| 7 | Tighteners, each with its scope: (a) an `untrusted` context, for external effects only; (b) an address the model composed or altered, for fetch and navigation: it never asks, runs inside the limits of R-261 and is refused with `use_search` beyond them; (c) a disclosure (R-023), also of private content alone where a permission stands that does not cover it; (d) a browser control that code cannot classify | (a), (c) and (d) turn allow into ask. (b) allows or refuses |
| 8 | Empty. A reviewing model may be added here later (R-126) | It could only turn allow into ask or block |

An address taken unchanged from the owner, a search result, or a page, mail, message or file already read is never
tightened, and a new site is not a case of its own. A link that was masked because it signs someone in or resets a
password is not opened this way. A grant with `coversTainted` covers (a) for its own subject; one with
`coversDisclosure` covers (c) for its own subject; nothing covers (d), and (b) raises no question for a grant to
answer. When `task` or `always` is offered on an
ask raised by (a) or (c), the grant it mints covers the cases that raised it, and the confirmation says so in words. The
two are separate sentences on the card, so the owner can grant replies without granting disclosure.

**R-021. Floor conditions.** The owner set the thing to "always ask"; a first contact (R-024); a group text; a recipient
set that differs from the approved one; content crossing from one space to another; release of a stored credential at
Tier 1; the fifth recipient of the same text within 24 hours; a new or changed automation, a new bot, enabling a script,
installing an extension, raising a limit, a purge; a permanent delete, a delete of more than 20 items or a rewrite of
history (SEC-082); a shell command that SEC-080 puts here (`sudo`, a command that cannot be parsed, a pipe into an
interpreter, a redirect outside the workspace); a send whose draft failed the lint twice; a desktop action that code
classes as a commit: a send, a delete, a submit or a confirmation (SEC-062); whatever a lane registers (R-104). A task
grant is never offered for these.

**R-022. Labels.** `type Labels = { spaces: string[]; private: boolean; untrusted: boolean; privateSources: string[] }`.
Tool results, facts, chunks, entities, blobs, records, tasks, cards, session summaries and compaction output carry the
union of the labels of what they were made from. A thread's flags are the union of the labels read into its context.
Taint follows content, not author: a row of origin `agent` made in a clean context is not untrusted, and a peer's answer
carries the peer's labels. Tools declare `labels: 'per_result'` where the flags depend on the result (`contacts`,
`reminders`, `notes`, `tracker`, `memory`, `files`). `privateSources` lists the accounts, conversations and stores that
private content came from. `per_result` decides `untrusted`, `spaces` and `privateSources` from the rows returned;
`private` is always set by the sources named in R-025. The owner's typed or spoken words carry no space label and no
flags, both in a message and in an `owner`-scope fact made from them. The flags say who may have steered a text, not how
private it is: which provider may read it follows from the space of the thread (R-262), and what of it may go into a
composed address or a page is limited by R-261.

**R-023. Disclosure.** Text that goes outward is classed in code by where it goes. No name and no phrase in it is
looked for, and none makes it a disclosure or keeps it from being one. The last point below compares words, for one
thing only: whether the owner ordered exactly this.

- **Listed search providers.** A query to a search provider on the space's provider list runs without a prompt in any
  context. It is cut to 200 characters and recorded in redacted form in `audit_log`. In a `private` context code takes
  an e-mail address, a phone number or a run of eight or more digits out of the query, searches with the rest and says
  in the result what it left out (R-268). `04-security.md` records as accepted that up to 200 characters a query reach a
  listed provider.
- **Listed page readers.** What a reader receives is an address, and the site behind it sees that address too. It is
  treated exactly like a direct fetch: R-261 decides, and nothing is cut.
- **The space's own accounts.** The arguments of a read through an account of the same space are not a disclosure. An
  MCP server is not covered by this, because its operator is whoever wrote it: its calls, reads included, are "any other
  sink" below. One standing grant with `coversDisclosure` for that server settles it.
- **Sends.** The body of a send goes to its `SendTarget`, and R-020 governs it. It counts as a disclosure when the
  context is `untrusted` and `privateSources` holds anything other than the destination conversation, the recipient's
  own contact record and non-sensitive facts of the same space. The destination conversation is the mail thread, the
  Slack conversation or the text chat; a new mail has none. A grant to reply in one conversation therefore does not
  carry out what was read elsewhere, unless it says `coversDisclosure`. A reply started from a digest item is drafted in
  a fresh context that holds only that item's own thread, so the rest of the digest does not count.
- **Any other sink** (text typed into a page, any argument to an MCP server or to an account of another space) is a
  disclosure when the context is both `private` and `untrusted`, and the prompt names what goes where. In a context that
  is `private` only, it is allowed and logged. Text typed into a page in a context that is only `untrusted` follows
  R-261. Composed addresses follow R-261.
- **A permission that does not cover it (CHANGES 1304).** Where a standing permission fits the act and is not marked
  `coversDisclosure`, private content from elsewhere asks before it leaves, in every mode, also in a context that is only
  `private`; so does an act that asks anyway, and its card offers to cover it. "From elsewhere" is for a send what the
  line on sends names, and for any other sink whatever is private and not that service's own. One thing asks nothing
  more: what the owner's own words of this turn ordered, with nothing `untrusted` in the context (R-547). What is
  unclear is one question.
- **What an order of the owner is (CHANGES 1356).** A model that sees only the owner's own messages of the run and the
  act that waits says which words of the newest one order it: the act, each receiver and each text, all quoted. That
  alone lets nothing go. Code then holds the quotations against the message and the act. The message is typed or spoken
  by the owner, in this run, with nothing pasted, quoted, forwarded or attached. Each receiver is compared whole: every
  address, `Cc` and `Bcc`, and for an MCP server its name and each address in the arguments. Every text that goes out
  stands in a quotation, whole. No word is left over that puts it off, sets a condition, reports it or takes it back,
  there or later in the run. No answer, a late one or any doubt is one card. Files, groups, whatever a source holds
  ("my list") and anything else that the owner did not type always ask. An order covers this question alone: what asks
  for another reason still asks.
- **What code holds an order against (CHANGES 1404).** Only a closed list of verbs that add or send counts as the act, as an
  order or a wish says them, and the tool of a server must say by its own name that it adds or sends and does nothing
  else. Of two different values each goes to the argument that the words name; one may go unnamed, to the argument for the
  thing itself. An argument that the schema of the tool does not name asks, and so does one that is empty, unless it holds
  what the server takes by itself. Text typed into a page always asks. The words that may be left over are a closed
  list too; conditions are looked for outside what is to be written down. **An order is used once:** when something has
  gone out by a message, or an act of the same kind in its work, the next one asks. An order that names several things,
  each one word or in quotation marks, covers each of them once. Any refusal on a card of this work ends the order, and so
  does an answer to a question there. No clock says which came first, as it can be put back: what happened in the work
  before a newer message counts too. The model has 8 seconds for everything, the search for it included. What went out by an order says "You ordered
  this" and names the message (`action.state.ordered`).
- **Who else can read it.** An entry of a calendar goes outward when anybody but the owner can read it: with guests from
  outside in the owner's own calendar, and in a calendar that others see also without guests.
- **The log.** Each disclosure, also one that is allowed because the context is only `private`, has a line of its own in
  `policy_log`, and so has an order that let one go.

A space's `providers.yaml` lists model, search and page-reading providers alike.

A public search page on the space's provider list counts as a listed search provider when code builds the search address
or fills the search box from a query that passed the rule above. A query typed anywhere else is "any other sink".

**R-024. First contact.** A recipient is a first contact when the table `contacts_sent` (`account_id`, `handle`, first
and last confirmed send, count) has no row for it and the message is not a reply to a thread in which that address wrote
to the owner. Adding a new address to a reply is a first contact for that address. A confirmed send is an action in
state `confirmed`, or one the owner resolved as sent. For Slack the handle is the conversation id.

**R-025. What sets `private`.** The always-loaded files do not. Facts carry `sensitivity` (`normal`, `sensitive`).
Capture marks health, money, identity numbers, home addresses, credentials and other people's personal details as
sensitive. Sensitive facts are never written into `MEMORY.md` or the owner profile; they are reached by recall only.
Recall beyond the prefix, mail, messages, calendar, contacts, trackers and files outside the workspace set `private`.
The flag marks text that an injected instruction must not carry out. It does not decide which provider may read a
context: that follows from the space (R-262).

**R-026. Operations are classed one by one.** `07-contracts.md`, section 6, lists the effect of every operation. In
particular: `task.list` is a read; `task.handoff` is an operation of `task` and there is no separate hand-off tool;
`schedule.create`, `update` and `enable` write a version that runs only after the owner's signed approval;
`schedule.disable` is always allowed; `run_now` runs the approved version; `test_gate` is a read; `bot_admin.create` is
a floor prompt; `bot_admin.export` writes to the workspace; `calendar` gains `delete`; `computer` is flagged
`returns_untrusted` and `reads_private`; `shell` takes `environment` (`workspace`, `container`). `schedule.disable` from
an `untrusted` context also raises a notice card with undo. `tracker.query` on `company-metrics` returns only `approved`
rows unless `includeDraft` is set, and says so when it is.

**R-027. Grants name their subject fully.** `Subject` kinds: `contact` (account, handle), `conversation` (account,
conversation id) for Slack and group chats, `site` (origin), `folder` (folder id), `command` (prefix), `app` (bundle id,
node id), `account`. Group texts are never covered by a grant at launch. A task grant marked `coversTainted` is allowed
and covers one subject for one run. A disclosure grant for a whole MCP server has `tool: mcp:<server>`, `operation:
disclose` and the server's `account` as subject. It answers step 7 (c) for that server and never allows an effect by
itself.

**R-028. Texting.** Every text asks at launch. First contacts and groups are floor prompts for good. Standing grants for
one contact become available when the owner turns them on after the L23 audit, as a signed policy item. The compose
fallback opens on the device the owner is holding, phone or Mac (a card action that opens Messages there with the text
filled in), not on the host, which is normally locked. `compose_handoff` leaves the helper. On a channel that the
capability table marks `host_locked`, `send_if_allowed` makes a draft card with the compose action; nothing is
dispatched and no grant use is counted.

The compose card has an "I sent it" action. It records the send in `contacts_sent` and `last_contact` with receipt level
`submitted` and the note that the owner reported it. Without the tap nothing is assumed.

**R-029. Provider policy covers the whole context.** Before each model request the engine checks the labels of
everything in the context against the provider list of every space that contributed. A provider that one of them does
not allow is not used, including on fail-over; the run switches to an allowed provider or stops with
`provider_not_allowed`.

**R-030. New bots.** A new bot starts in `ask` mode with every per-thing setting at its default. The tools named in its
recipe ask in the ordinary way (step 5, not the floor), so `task` and `always` are offered. Every other external effect
is blocked; internal writes and reads follow the space. The recipe form has an optional `tools` list. The primary bot
has the slug `primary` and the display name "Chief of staff".

**R-031. Edits on disk.** A change made to `home/` outside the app is shown as a diff card and takes effect when the
owner accepts it; the commit then carries origin `owner`.

**R-032. Trust in descriptions.** The description of a third-party tool or skill is cut to 200 characters of plain text,
shown to the owner at approval and pinned by digest. It is then configuration and does not taint. A changed description
disables the item until the owner approves it again. A skill body from a third party carries `untrusted` when it is
loaded. External skill folders are copied at import; they are not read in place.

**R-033. Desktop control and the owner's input.** SEC-062 stands: the owner's own input on a machine pauses control of
that machine. Background work is the aim only on a node or virtual machine the owner is not using. One actor controls a
desktop at a time.

## 4. Spaces, memory and deletion

**R-040. Memory is per bot and space.** A bot that works in two spaces has `bots/<bot>/memory/<space>/MEMORY.md` in
each. Fact scopes are `owner`, `space:<space>`, `bot:<bot>@<space>` and `thread:<id>`; which one a thing gets follows from
what it is, and a row of a space names the bots that are shown it (R-291, R-292); `facts` and `chunks` gain
`space`, `labels` and (facts) `sensitivity`. A thread has one space for its whole life. To move to the other space the
bot opens a thread there or hands off; content carried across is a floor prompt. `task.handoff` takes
`forwardMessageId`: a hand-off that carries only the owner's own message, copied by code, is not a crossing. Anything
the bot adds is.

Only typed and spoken spans are the owner's own words here. A message that holds a pasted, quoted or attached span is
forwarded as a crossing.

**R-041. Provenance.** `entities`, `recall_log` and `style_events` gain `origin` and labels. Pasted and quoted spans are
stored as ranges on the message block. An owner's direct statement applies at once with origin `owner`; an inferred item
is a proposal; a standing rule that the owner states in typed or spoken words of their own is in force at once, with a
quiet line and Undo, and one that anybody or anything else states is a proposal (amended by R-372: it needed the
owner's confirmation). Precedence in a conflict: `owner`, then confirmed
`imported`, then `agent`, then `untrusted`; within a rank the newer wins. Accepting an untrusted proposal that
contradicts an owner fact needs a separate `confirmReplace`. New id prefixes: `chk`, `ent`, `tmb`, `sty`, `drf`.
`entities` gains `merged_into` and `voice_pin`. `proposals.kind` gains `exemplar`, `recipe`, `tracker_field`,
`home_edit` and `extension`.

**R-042. Forget and purge.** **Forget** suppresses: the item leaves recall at once and the frozen prefix at the next
session, and its content is kept. **Purge** removes: facts, chunks, session blobs, cards, step results and message
blocks are deleted, event payloads are replaced by a marker that keeps the `seq`, and the blob is removed from the
history of the `home/` repository. `tombstones` gains `mode` (`suppress`, `purge`). The event `purge.applied` tells
clients to drop the content. `/memory/purge` is signed with the approval key. The inventory of R-085 marks every column
and file as `content` or `metadata`. A purge covers every `content` place, and its test walks the inventory. The owner
purges named items; the card lists other places found by exact-text search of the value, and the owner ticks them. A
session blob that held the item is rebuilt from the remaining messages and the thread starts a new session. After the
`home/` rewrite, reflogs are expired and objects pruned at once, the daemon keeps a map from old to new commits, and the
tombstone records the git object ids removed.

A browser profile and a virtual machine image cannot be searched for one item. The purge card says so and offers to
clear the whole profile or image of that space.

**R-043. The ledger outside the snapshot.** The file `ledger/revocations.jsonl` in the data folder records every purge
tombstone (ids and salted digests, never content), every device revocation, and every forget and its undo by id, so an
older set brings back neither what was removed nor what was hidden. It is copied to the backup destination on its own
after every change, and the phone keeps the ids it has seen. A restore applies the ledger before the daemon accepts a
connection. Backup sets older than a purge are pruned within seven days unless the owner keeps them, and the purge card
says so. The copy at the backup destination is encrypted like the sets. A set kept past a purge is marked; restoring it
re-applies the ledger by id and warns that copies deleted before the purge can return. If the ledger copy itself is lost
and only the phone's ids remain, text in files that no index covers cannot be found by id, and a forget made after the
set is lost, because the phone holds the ids of purges only. The restore report says both. Every entry a client keeps
carries the daemon's signature, and a restored daemon applies only entries whose signature checks against its own key or
a former one kept in the set. A device key alone can therefore never remove anything.

**R-044. Backup set and restore.** A set is the database taken with SQLite's snapshot method, the `home/` repository at
the commit recorded in that snapshot, the referenced blobs and a manifest of digests. Keys are not in it. After a
restore on a clean account: the daemon has a new identity key and every device pairs again; every account signs in
again; grants are `suspended` and offered to the owner; pending actions are `expired`; automations are paused; phone
outbox items older than the restore point are shown to the owner and not sent; the `epoch` changes. Retention: 14 daily
and 8 weekly sets. D03's "file copy" wording is replaced by this. **After a restore the phone re-pairs without
unpairing.** It pins the new key by QR code and six-digit check, makes a new approval key (R-135), drops its mirror, and
keeps its device key, outbox, ledger ids and last audit head. Every outbox item made under the earlier epoch is shown
and is sent only when the owner taps it; a decision is never sent again. At first sync the phone sends its ledger ids
and the daemon applies any it lacks before it serves a snapshot. The first audit row is `restore`, naming the set and
the head it resumed from; the phone accepts a lower `n` only in a new epoch and shows the gap. A suspended grant returns
to force only through a new `GrantBody` signed under the new epoch. `dispatched` actions become `unconfirmed`;
`proposed` and `approved` ones become `expired`. One case differs: a rollback of an app update on the same Mac (L33)
puts a local snapshot back with the same transaction but keeps the identity key and the paired devices. It too takes a
new epoch, applies the ledger and starts paused.

## 5. Voices and trackers

**R-050. Choosing a voice.** In order: a voice pinned to the recipient's entity by the owner; the bot's override for
(space, channel, audience) in `BOT.yaml` under `voices`; the space's audience map; the space's neutral voice. Channel
names are `mail`, `slack`, `text`. Formality is ranked `formal`, `business`, `neutral`, `casual`, `close`; the order
decides between several recipients. Neutral voices are `work-neutral` and `personal-neutral`; the voice for talking to
the owner is `owner-chat`. The card names the voice and why it was chosen. The voice is resolved again when the
recipients change. Exemplars are used only in the `draft_message` call. With several recipients each is resolved alone
and the most formal result is used. A recipient with no confirmed audience gets the space's neutral voice
(`work-neutral` ranks `business`, `personal-neutral` ranks `casual`), and the card offers that space's audiences as
one-tap choices stored on the entity. When recipients change, the voice is resolved again and shown; text the owner has
edited is never rewritten unless the owner asks.

**R-051. Style records.** `style_events` gains `draft_id`, `bot`, `space`, `channel`, `kind` (`accepted`, `edited`,
`rewritten`, `discarded`), `voice_version`, `exemplar_ids`, `model_revision` and `run_id`. Samplers propose exemplars
(`proposals.kind = exemplar`); nothing sampled is used before the owner accepts it. A voice that may not yet send
(R-119) still drafts; the card opens in the editor, says so, and is never sent under a grant (`voice_not_qualified`
answers a `send_if_allowed`).

**R-052. The style gate.** At the Phase 2 and Phase 3 gates the owner reviews 30 drafts once, on the phone: five for
each of six audiences (investor, colleague, cold outreach, friend, family, logistics), from held-out threads that gave
no exemplar, shuffled, with the model hidden. An audience whose channel is not connected yet uses samples the owner
pastes. The gate passes when at least 24 are sendable with no style edit, no audience has fewer than three of five, none
is in the wrong register, and none states a fact that is not in the brief or the thread, a fact carried over from an
exemplar included.

After a second lint failure the card opens in the editor with the flags shown and the draft is not sent under any grant.
What lets a grant send a draft is R-119. Lint enforcement is tested hermetically in CI. Reviews of real drafts stay on
the host and the phone; CI sees pass or fail.

**R-053. Trackers.** Field types: `text`, `number`, `date`, `datetime` (with zone), `select` (options), `money` (minor
units and currency), `person` (entity id), `url`. A collection declares `key[]` and `protected[]`. `records` gains `rev`
and labels; `record_history` gains `rev`, `evidence` (source kind, reference, digest, time observed; one record a
revision, and one a field for protected fields) and `undone_by`. Tracker rows are internal writes and need no grant. A
change to a protected field from an untrusted source is a proposal. `POST /records/{id}/undo` restores the previous
revision; owner edits carry `rev`. "Last contact" is set in code when a send to a linked person is confirmed, or from
the timestamp of a mail or meeting with them, and needs no approval. A `tracker` trigger hands its automation the
current rows, so a missed event loses nothing.

`trips` is the one template with a stricter rule than its `protected[]` list: see R-054.

**R-054. Templates.** `pipeline` (firm, contact, stage, next step, next step due, last contact, notes), `trips`
(segments with confirmation references and zoned times), `company-metrics` (metric, period, value, unit, source, as of,
status `draft` or `approved`). `trips` protects only the booking reference: a change mail that matches the reference and
comes from the sender domain of the original evidence applies at once, with evidence, undo and a digest item, and any
other change from outside is a proposal. Bots quote a company figure only from an approved row and give its date.
Booking stops at tracking and a drafted message: the owner completes any purchase.

## 6. Reaching the world

**R-060. The search ladder.** For one question, in order: the account's connector when the question is about an account;
the model vendor's own search when the current provider has one and policy allows; free search providers; paid providers
under the limits, with one notice a day per provider at the first paid call; a public search page in the agent's
browser, for the web or for X; the owner's signed-in session in the agent's profile; a hand-off to the owner. At most
two tries a rung and six for the question. A policy denial is final and is not routed round. When every rung fails the
bot returns what it has, with citations and a list of what failed. Nothing promises to get past a site that refuses
automated access. Cache: per space, 15 minutes for news and 24 hours otherwise; a query from a private context is not
cached across spaces. In Phase 3 the ladder has the rungs that need no browser.

**R-061. Browser profiles.** One profile folder per space. One Chrome is open at a time for each installation, started
on demand; a change of space closes it and opens the other profile, except while the owner looks at the view or has
taken over: work in the other space then waits. Pictures are taken at scale 1. The tab limits are
global, and a run over them waits in a fair line and is not refused (R-378). A second account of a site in one space
has a profile folder of its own and is used in turn, never side by side (R-377; it was one account per site per
space). (Amended by R-246: it was one Chrome instance per space.)

**R-062. Browser life cycle.** (The control session and its 15 minutes are replaced by R-199.) States: `active`,
`grace` (two minutes after its last use, which is the last action in a tab or the end of the last lease; a pinned
tab keeps its lease, and Chrome is never closed while the owner looks at the view or has taken over), `stopped`.
(Amended by R-246: the grace was ten minutes.) (Amended after spike E3, CHANGES 211:) a browser that never rests is
restarted when it holds more than 0.5 GB with no tab open, or after 12 hours, whichever comes first, and only while no
run and no owner holds a lease on it; what is signed in stays, since it lies in the profile. The memory watchdog stops
Chrome at once. Pop-ups and new targets count against both
limits; one over the limit is closed. At most two tabs are pinned for a challenge, for up to 24 hours. A live-view
control session lasts 15 minutes and can be renewed; it is separate from the lease. After a restart, references are
stale, a pinned challenge is reported as lost (`challenge_lost`, card state `lost`), a page is reopened only by address,
and no form is submitted again.

**R-063. Egress.** Chrome is started with the daemon's proxy as its only route, with QUIC off and WebRTC limited to the
proxy. The same filter serves `web_fetch`, connector children, vendor runtimes (proxy variables and a sandbox that
denies other network access) and the container tier. A local model endpoint is an explicit allow-list entry. Spike E3
and the security tests prove that a page cannot reach the network except through the proxy.

**R-064. Credentials in stages.** (The stages and their two switches are replaced by R-195; how Apple Passwords is
tied in is R-194.) Tier 0: the owner signs in through live view and the bot never holds the password.
Tier 1: a stored credential is filled by the fill module after a signed approval for each use. Tier 2: a standing grant
for one account. Tier 0 ships with the browser (L17). Tier 1 needs the L18a audit and the owner's signed acceptance of
accepted risk 14. Tier 2 and code reading are L18b. During a fill the model receives no snapshot or screenshot until the
password field has gone. `otp_latest` and `Connector.latestCode` take the `SignedAuthority` of the sign-in action.
`CodeMatch` is `{space, account, source, sender, notBefore}`, where `source` is the mailbox or chat account named at
enrolment (R-106). Apple Passwords has no verified general interface for unattended use and is not automated. GAP-12
stays rejected: the relay design is not built.

**R-065. Sign-in to API accounts.** The consent screen runs on the phone or in the Mac app. The daemon keeps the PKCE
verifier, exchanges the code and stores the tokens with `system.secret_store(name, value)`, which accepts only
`connector.<account id>` and `mcp.<server id>` names and cannot read. Each such name holds one JSON bundle. A local MCP
server child receives its own secrets in its environment and nothing else's; no secret is ever in the daemon's
environment or in a shell the agent can see. Routes: `POST /accounts/{id}/oauth/start`, `/oauth/finish`, `/reauth`.

**R-066. Apple data.** Spike E6 and lanes L21 and L23 fill a capability table: which operations work on a fresh and an
upgraded signed install, with the grant given, refused and revoked, and with the host unlocked, locked and after a
reboot before login. A tool answers `unsupported` or `host_locked` from that table. The Mac calendar store has no
attendees and no invitation replies; provider calendars do those. The owner's Mac app reads Notes. Only the owner can
save a new note, using the share sheet. Neither the bot nor the helper writes to Notes (R-640). Helper `files`
operations take `{folderId, relPath}`; the helper resolves the path inside the folder the owner chose and the model
never supplies an absolute path. Accounts of kind `apple_messages`, `apple_contacts`, `apple_calendar`,
`apple_reminders` and `apple_notes` exist so actions, cursors and triggers have an account. The table is tested in
proportion: host state for each operation, a refused and a revoked grant once for each permission, and the upgraded
install once for each namespace.

**R-067. Untrusted code.** Code is untrusted when it comes from a file of untrusted origin (not merely one written in a
tainted context) or is a third-party build the owner has not approved. It runs only in the container tier and is refused
as `unsupported` before lane L31 exists. A package the bot has not used before asks, naming the package, version and
source; once approved it installs and runs in the sandboxed workspace. A local MCP server that the owner installed and
approved, pinned by digest, runs in that sandbox too, behind the proxy and with only its own secrets; a changed digest
disables it. A server that arrives inside a plug-in is an executable plug-in part and waits for the container (SEC-087).
Code the bot writes itself runs in the workspace. The workspace is the one path under the data folder that tools may
touch; downloads land in `quarantine/`.

**R-068. Nodes and vendor runtimes.** A node is a paired device of role `node` and connects on `WS /node`; it never gets
`/stream`. `devices` gains `state`, key ids, `namespaces` and `capabilities`. A vendor program is used in the runtime
lane only if E2 shows that its tool list can be read or fixed by configuration and that the installed copy can be
selected. Where a runtime reports no tool list, the fixed list is proven instead by a call to a tool that configuration
removed, which must fail. Steering a vendor run is cancel and prompt again. The run token changes every turn. Vendor
computer tools load only in a desktop session, which has its own prefix budget.

## 7. Cost and efficiency

**R-070. Reservations.** One per model or paid-tool attempt: `id`, `run_id`, `step_id`, `attempt`, the list of limits it
counts against, amount, price version, state (`held`, `settled`, `released`). Usage rows carry `attempt`, the billable
units and the reservation. `prices` gains per-unit prices (`search_call`, `x_post`, `image`, `second`) and `source`
(`catalogue`, `owner`). A per-item service reserves its maximum result count first. At restart an open reservation whose
request may have gone out is settled at the reserved amount on the day and month of the request, with usage marked
`estimated`; a retry reserves afresh. A model or service with no known price answers `price_unknown` for paid work until
the owner enters a price.

**R-071. Headroom.** Unattended work may use at most 60 percent of the monthly ceiling. The suggested unattended daily
limit is that share divided by 30: 2 dollars a day with 100 a month. The usage screen shows money left, and each
provider's quota and reset time where it reports them. A notice goes out at 80 percent of each limit, the unattended
share included. `automation.json` gains `priority` (`high`, `normal`, `low`; default `normal`): `low` pauses at 80
percent of a limit, `normal` at 90, and `high` runs to the limit. Tracked: p95 turn latency, cost per accepted draft and
per completed task, retries, child spend, owner interventions.

**R-072. Prefix budget.** The cap is 8,100 tokens and the parts sum to 7,890: tools 3,200 (pins included), harness rules
840 (750 until CHANGES 674, 810 until CHANGES 916), owner profile and standing rules 650, bot identity and voice card 900, bot memory 550, skill index 1,500 (400 until CHANGES 1036, with the caps 1,100 lower), connector
index 150, space index 100. The 210 between is the only allowance for tokenizer differences. Editors enforce the
character limits of `07-contracts.md`, section 10, which are sized at four characters a token: profile 1,500 and
standing rules 1,000, `SOUL.md` 2,000 and voice card 1,500, `MEMORY.md` 2,200. The skill index and connector lines sit
last in the fourth system segment. L10 measures with the primary model's tokenizer, fails a bot over the cap and reports
any part over its figure. A desktop session that loads a vendor's computer tools has its own cap of 12,600 tokens.

**R-073. Cache and host measures.** Cache share is cached-read tokens over all input tokens on a fixed ten-turn warm
trace, and must reach 70 percent from turn three where the provider reports it; where it does not, the result is
"unknown", not a failure. Resident memory (cold and after use, whole process tree, Chrome apart), disk growth a day and
idle wake-ups are measured on the host by a script, not in CI. Model adapters load on first use and the catalogue
refresh is off the start-up path.

**R-074. Model capabilities.** Every route must do text, tool calls and streaming. `ModelInfo.capabilities` lists the
rest (`images`, `cache`, `native_search`, `reasoning`); an optional capability is tested only where advertised and is
otherwise reported `unsupported`. Endpoint, model and opaque state are pinned within a provider; a switch drops opaque
state and continues from the canonical history. The switch is built in L04 and L05. Each vendor's terms are read before
E2, and each adapter is gated on its own.

## 8. Protocol additions

**R-080. Pairing** (the way to the host is R-350 to R-362). States: code issued (five minutes, single use, rate-limited, held in memory only; SEC-003 is
amended); claimed by a phone with its keys; waiting for the six-digit match at the Mac; enrolled; revoked. `GET
/pair/status` answers `pairing_pending` until the owner confirms. A device that can approve may enrol another with a
signed `POST /devices/enrol` (R-097, SEC-158). Unauthenticated routes: `/pair/complete`, `/pair/status`, `/hello`,
`/hooks/{hook}`. Everything else is signed by the device key; decisions, limits, grants, purge and the enabling
proposals of R-021 are signed by the approval key. The terminal client can deny, pause, stop and diagnose, never
approve. A revocation closes that device's live sockets within five seconds. Nonces live five minutes.

**R-081. Routes added.** `GET /pair/status`; `GET /threads/{id}/events?before=&limit=`; `POST /threads/{id}/reset`; `GET
/tasks`; `GET /home/file`, `POST /home/file`, `GET /home/history`; `POST /imports`, `GET /imports/{id}`; `GET
/extensions`, `DELETE /extensions/{id}`; `POST /records/{id}/undo`; `PUT /automations/{bot}/{slug}`, `POST
/automations/{bot}/{slug}/run`; `POST /entities/{id}/merge`, `/split`, `/voice`; the account routes of R-065; `GET
/audit` takes `q`; `WS /node`. `POST /push/register` takes `{kind: alert | live_activity, token, environment, topic,
pushKey, runId?}`; tokens move to a table `push_tokens`.

**R-082. Events and cards.** New events: `task.changed`, `draft.changed`, `grant.changed`, `purge.applied`. Card states:
`open`, `resolved`, `expired`, `superseded`, `dismissed`, and `lost` for a challenge. New card kind `digest`: items,
each with a title, a summary and its own actions (draft a reply, open, dismiss). The `draft` card carries the draft id,
the `SendTarget`, the voice reason and the lint result. The `sign_in` card adds "done at the Mac".

**R-083. Errors added.** `stale_policy`, `ambiguous_target`, `pairing_pending`, `price_unknown`, `voice_not_qualified`,
`node_offline`, `challenge_lost`, `superseded`.

**R-084. Scheduler state.** `automations` gains `approved_version`, `failure_count` and `budget_hits`; unread results
and budget hits are counted apart. New table `deliveries` (occurrence, card, unique dedupe key, delivered, seen).
Advancing a cursor and creating its occurrence are one transaction. A firing that arrives during a run or inside a group
window is folded into one follow-up occurrence, never dropped. A local time that a clock change skips fires at the next
valid minute; one that repeats fires once. `gated_out` means the gate said no before any model call; `nothing_to_do`
means a model ran and found nothing. The watcher state key is `aut:<bot>/<slug>`. The silence limit is enforced in the
policy engine (L06), for every external effect of a run that is not attended and again at dispatch; L19a supplies the
test. It is reset by a message, a card answer, a `seen` report or a decision from a paired device, not by a background
sync or a delivered push.

**R-085. Inventory.** L01 generates `proto/INVENTORY.md` (tables, events, routes, cards, tools, helper operations) from
the schema, and CI fails when it differs from the lists in `07-contracts.md`.

**R-086. Defaults added.** Children: two at a time and six in total for a root. Draft retention: 7 days from the last
edit. Same-text limit: the fifth recipient within 24 hours asks. Approvals: 10 a run and 30 an hour before a run pauses
with one summary. Sends under a grant: 5 a recipient an hour, 30 a day. Tier 2: 4 uses a day. Bulk delete: above 20
items. Restore drill: every 90 days. Supervisor: five starts in ten minutes, then stay down and notify. Storage quotas:
blobs 20 GB, each browser profile 6 GB, logs 2 GB. All of them join the one defaults table in `07-contracts.md`, section
11, which is the only place a default that more than one lane reads is stated. A default that one lane alone uses is
stated in its brief.

## 9. Distribution, tests and publication

**R-090. Phone distribution.** TestFlight is used for beta builds. Continued personal use rests on a build signed for
the owner's registered devices, which lasts a year. Spike E7 rehearses both. The daemon, not a hosted schedule, tracks
the expiry of the installed build and raises a card 14 days before. The phone's own local notification covers a host
that is down. D23 is amended to say this. The Mac app is a notarised Developer ID build with no expiry; Health shows the
end date of its profile, and updates are by hand until L33.

**R-091. Test phases.** A requirement's phase is the phase of the lane that first delivers the capability, and the phase
table in `04-security.md` is regenerated from R-001. ST-48 is Phase 2. ST-38 splits: vendor runtimes are Phase 6. ST-37
splits: imported archives are Phase 2 (L15), extensions Phase 5. ST-47 is Phase 3. Signature checks at install are Phase
1; the in-app update check (SEC-131, SEC-132, ST-49) is Phase 6. S7 lasts seven days.

**R-092. Public CI.** ST-51 asserts that a synthetic sentinel secret is present and that permissions are read-only; it
prints nothing secret. ST-50 is two fixtures, one for the hook and one for CI. `live.yml` uses synthetic prompts only.
The owner's prompts, names, device details, screenshots and style scores never reach hosted CI; such evidence stays in
the private research folder and public files carry pass or fail and aggregates. Before the plan is first pushed, the
outgoing history is scanned, author metadata included.

**R-093. Authority for a cold session.** `lanes/TEMPLATE.md` requires "Read first" to name the exact sections of
`07-contracts.md`, the test ids in `06-verification.md` and the interfaces of the lanes it needs. `PROGRESS.md` statuses
are `todo`, `open`, `in_audit`, `changes_requested`, `done`, `blocked`, `dropped`; each open row names its session, its
resume commit, any blocking reason and its gate evidence. Only the session that holds a lane edits its row. The live
tracker and the audit files are kept outside the repository; `docs/plan/PROGRESS.md` is the public copy and
changes with each merged lane. The auditor writes its findings to its own file there. A test is mutated for an audit
only in a disposable worktree. Nothing is pushed without the owner's explicit approval.

**R-094. Wording.** Public files describe the deployment as a profile (a shared, always-on Mac that is normally locked,
with disk encryption, no automatic login, the installation in a standard account of its own and other workloads under
other accounts, R-260), not as facts about one machine, its owner, or the accounts and plans the owner holds. The
feature count is 136. The reviews of the reference product are described as what was observed in a client and in a
static read of part of a repository; neither certifies safety or shows server behaviour. `02-architecture.md`, section
1, lists every outside party that receives data: model providers, search providers, connected accounts, the push service
(encrypted previews) the remote backup destination (encrypted sets) and whoever runs a relay (R-357).

**R-095. Two native apps, one code base.** The owner uses Xinu Bot from an iPhone app and from a native Mac app, and the
two are equals. Both are SwiftUI, built from the same Swift packages in `apps/shared/Packages/` (protocol, keys, store,
sync, card framework, features); `apps/ios/` and `apps/mac-client/` hold only what is particular to one platform. It is
a real Mac app, not a web view and not the iPhone app in a window. The app that runs on the host (the helper, the
supervisor, the permissions) stays a separate program in `apps/mac/`: it is called **Xinu Host**, and the chat app is
**Xinu Bot** on both platforms. The chat app is sandboxed, asks for no control of the Mac and holds no secret of a
provider or an account, so it can be installed on any Mac the owner uses, the host included.

- **Parity.** One registry lists each card kind, part, screen and command with the platforms it is for. A test fails on
  a one-platform entry that names no row of the exceptions table in the L35 brief, and on a row no entry uses. No shared
  package tests the platform outside one folder; a lint enforces it. A lane that adds a screen adds it for both and runs
  its harness on both.
- **Lanes.** L09a builds the packages for both platforms from its first commit. L35a (Phase 2) is the Mac app itself:
  roster, threads, cards, inbox, approvals, usage and settings. L35b (Phase 5) adds what a Mac does better: a menu-bar
  item with what needs the owner, a global shortcut for a quick question, several windows, full keyboard use, and drag
  and drop. L26 builds speech for both.
- **Closed to other programs.** The chat app's store is sealed, and other programs cannot read it, those of the same
  team included (SEC-161).
- **Wording.** Where a document says that the phone shows, asks or signs something, it means either app, unless the
  sentence is about push delivery, texting from the phone or how the iPhone app is distributed.

**R-096. The same state everywhere.** The daemon holds everything the owner would expect to find on the other device:
threads, cards, decisions, read marks, unsent text in a composer, pinned bots and their order, and appearance
of bots. The roster is one list, with no sections by space. Nothing syncs from device to device. Read marks, unsent
text and the roster live in one table outside the event log, `owner_state`; after a restore they are as old as the
backup. What stays on one device: its keys, its permission settings, window layout, and its outbox.

- A change made in one app is visible in the other, if it is open and connected, within one second at the 95th
  percentile, measured from the daemon's acceptance, over the link.
- Something read, answered or dismissed on one device leaves the notifications and the badge of the other: within a
  second where that app is open, otherwise by a background push and at its next opening. A push waits up to 20 seconds
  while another device is in use.
- Two devices may answer the same card. The first answer wins and the other device shows who answered and when. A late
  Deny offers to stop the run.
- Unsent text carries a revision. When both devices changed it, neither text is lost: the other version is offered, and
  each device also keeps its own. Drafts and the roster carry a revision too. Read marks only move forward.

**R-097. Approving on the Mac.** The Mac app is a paired device of kind `mac` with its own device key. It may also hold
an approval key, made in that Mac's Secure Enclave and usable only with Touch ID for the enrolled fingers, with no
password in its place. A Mac without Touch ID reads, chats, denies and pauses, and sends an approval to the phone. The
agent can never drive the chat app: steps 1 to 3 of R-020 and the helper both refuse it by bundle id, on the host and on
a node, and a finger is needed in any case. Losing a Mac is a third case of the loss checklist. A Mac pairs through a
device that can approve, or at Xinu Host when none is paired (SEC-158). Where Xinu Host is installed, the approval key
is off until the owner signs `mac_approval_on_host` on another device (accepted risk 20): the agent may control that
machine, and could cover the sheet. The helper refuses the app as target, as owner of the window under the pointer and
as key window. Revoking a Mac suspends the grants its key signed.

**R-098. Connecting a service is one sign-in.** Both apps have one screen, **Connections**, for mail, calendars, chat,
files, Apple data, model providers and every outside service. The owner picks a service, picks Work or Personal, signs
in on the service's own page, and sees "Connected" with a proof that it works: the name of the account and one item
read. No key, address, scope name or settings file is shown on the way. There are two exceptions. A service that offers
nothing but a key, as most model providers do, gets one screen for it, with one field or the few the service needs, and
a link to the page that makes it. A service that accepts only a registered app gets its registration values pasted once,
in the secure form, during "set up once".

- **Measured.** From tapping the service to "Connected" is at most three taps on Xinu Bot's own controls and 60 seconds.
  The system's sign-in alert, Face ID and everything on the service's own page are not counted, and the test reports
  them apart. A connection that cannot meet this is marked "Needs setup once" before the owner starts.
- **Set up once.** Some services accept only a registered app: Google, Slack, Microsoft and Telegram among them. That
  registration is done once for each owner of a registration, a personal account or an organisation, and never again for
  a further account of the same owner. A guide opens the right page, fills in what can be filled in, checks each step by
  itself and says who must approve when an administrator is needed.
- **A suite is one entry.** Google and Microsoft 365 each appear once. One consent asks for the read access of every
  part this build has (mail, calendar, contacts); the parts are shown with switches that are on, and nothing is asked. A
  part added by a later build is one tap and the service's page. A part the service did not allow is marked so, and the
  rest works; when an administrator blocks one part and the service refuses everything, the owner is offered to connect
  without that part.
- **Managed in one place.** Each connection shows its state in words (working, needs you, paused), when it last synced,
  which bots may use it and what they may do. It offers refresh, sign in again, pause, resume and remove. Pause works at
  once and never costs a Face ID; resume and the list of bots are signed changes. Remove also ends the access at the
  service where the service allows it, and says where to end it by hand where it does not.
- **It looks after itself.** Tokens are renewed before they run out. Where the service itself ends a sign-in after a
  fixed time, the owner is told so before connecting and reminded three days ahead. A failure is retried, then explained
  in one sentence with one button that fixes it, as one card for each connection and never a stream of them. After
  signing in again it catches up from where it stopped.
- **Bound to one account.** A connection belongs to the account that first signed in. Signing in again as another
  account is refused and that access is ended. One account is in one space. A service that does not say which account
  signed in is bound as the connection itself, and each new sign-in there puts its tools back to asking.
- **Safe without questions.** A new connection may read in its own space and asks before anything leaves. The owner is
  not asked to choose permissions while connecting; more access is asked for at the first action that needs it. Telegram
  reads only the chats the owner chose.
- **One registry.** Every connector registers a descriptor with this screen: name, sign-in method, what it can do, its
  health check and how to remove it. A connector with no descriptor does not ship. No model can add, sign in, pause,
  resume or remove a connection.

**R-099. Which way to connect.** For each service the first that works: a built-in connector, where triggers, sending
rules or catch-up matter (mail, calendars, Slack, Telegram, Apple data); the service's own official MCP server with its
sign-in; a plug-in the owner adds; the agent's browser. The app ships a directory of official servers that were checked
to work, so the owner finds a service by name and never types an address. "Checked" means two things: a probe without an
account shows the server, its issuer and its way of registering a client as recorded, before each release and weekly;
and a maintainer recorded each tool with its description and effect less than 180 days ago. Such an entry is turned on
with one signed sheet that lists every tool. A tool that is new or changed starts as block. An older entry, and a server
the owner adds by address, keep both signatures. The directory is part of the signed build and is never fetched or
updated at run time; a dead entry creates nothing and no other address is tried. A service that needs the owner's own
app, or admits only listed clients, is listed with that said. For clients that need none, the project publishes one
client metadata document without a secret, used only when the published copy equals the copy in the build. L28a moves to
Phase 3 so that the directory belongs to the "Daily" milestone.

**R-100. Telegram.** Telegram becomes a built-in channel in Phase 3: read and search chats, draft, trigger on a new
message, and send under the same rules as texts (R-028), so every message asks and no grant covers one. It is built on
the route the service offers for assistants (L37a): the owner makes a bot, pastes its token once, connects the bot to
their account in Telegram's own settings and chooses there which private chats it sees, with the right to reply and no
other. The limits are the service's and are on the connection screen before the owner connects: private chats only,
nothing from before the connection, messages missed when the host is offline for more than a day, replies only within a
day of the other person's last message. Because that route has no history or search, Xinu Bot keeps the text it receives
for 90 days, deletes what is deleted at the service, and covers it in a purge. The use of the messages with an outside
model is stated on the same screen, and no provider that trains may receive them. Nothing marks a message read, shows
typing or changes an online status. The bot joins no group. The token is a secret like any other.

Signing in as the owner's whole account, by scanning a code as for a new desktop (L37b), is in no phase. It is built
only if the owner asks after reading the service's terms as they then stand, and signs an acceptance of the risk to the
account (accepted risk 19). Then the session key is a secret, secret chats are never read, only chats on a signed list
are read, and the terms are read again before the slice starts.

**R-101. One way to start and stop.** The daemon is put together in one place, `daemon/src/main.ts` with the list in
`daemon/src/modules.ts` (L01). Each lane that adds a daemon part exports one `DaemonModule` and adds one line to that
list; a part that is not in the list does not exist, and nothing starts itself when its file is loaded.

| Step | What happens | If it fails |
|---|---|---|
| 1 `guard` | Arguments, environment and data folder are checked (SEC-014, SEC-015); the port is free | stops |
| 2 `helper` | The channel to Xinu Host answers `system.health`; the identity key is read | stops |
| 3 `restore` | The lock is taken. While a restore journal exists, L34 checks the set and puts its files in place | stops, and the next start resumes it |
| 4 `store` | The database is opened, checked after an unclean stop and migrated, once | stops |
| 5 `wire` | Each module hands over its ports, hooks, routes, tools and jobs. No reading, no writing, no network. Then every registry closes: a later registration throws, a missing required port or a second owner of one stops the start by name | stops |
| 6 `reconcile` | The core modules alone, from local data and without the network: the restore transaction, the audit chain, the ledger, unfinished purges, then runs and actions, whose look-ups are only noted | stops |
| 7 `serve` | The gateway listens. This is the moment the 3 seconds are measured to | stops |
| 8 `work` | Look-ups of unfinished sends; then each other module repairs its own rows and begins: pollers, triggers, schedules, catalogues, missed jobs, spread over the first minute. One that may have left something running outside, as a telephone call, begins right behind the core modules. Until then it shows as "starting" | that module is off |

**Core** modules are those of L01 to L03, L05, L06 and L08, L34's `restore` and `ledger`, and L12's purge. `HomeRepo`
(L11) is called by the purge in `reconcile` and needs no `work`. A module registers fixed resolvers in `wire`;
definitions kept in the database are read later as data. Any other module that throws or takes more than 10 seconds in
step 8 is switched off: its health turns `degraded` with its name and one sentence, its tools answer `tool_failed`, and
it is tried again after 1, 5 and 30 minutes, each try under a new number, so that a late answer of an old one is
ignored. One broken connection never keeps the assistant from answering. A daemon that starts paused does steps 1 to 7,
and of step 8 only backup, renewal of sign-ins and housekeeping.

**Stopping** runs the other way within 10 seconds: no new request, no new dispatch, each module's `stop`, a wait for
effects already in flight, then the store closes. What is still in flight is settled by recovery at the next start, as
after a crash. An orderly stop is a courtesy: nothing may depend on it having happened.

## 10. The audit's findings

| Finding | Ruling | Rules |
|---|---|---|
| F-01 first gates cannot run | Accepted | R-001, R-004 |
| F-02 transaction contract | Accepted | R-010 to R-015 |
| F-03 signing the final draft | Accepted | R-016, R-017 |
| F-04 policy conflicts | Accepted | R-020, R-021, R-026 |
| F-05 Work and Personal separation | Accepted | R-022, R-029, R-040 |
| F-06 Phase 1 safety owners | Accepted | R-001 (trial data until restore passes), R-005, R-091 |
| F-07 deletion against an older restore | Accepted | R-042, R-043 |
| F-08 browser accounts and disclosure | Accepted | R-023, R-061, R-063 |
| F-09 cost ledger | Accepted | R-070 |
| F-10 phone distribution | Accepted | R-090 |
| F-11 three meanings of "first release" | Accepted | R-001 (milestones), R-002, R-005 |
| F-12 bot-specific outward voices | Accepted | R-050, R-051 |
| F-13 style gate | Accepted | R-052 |
| F-14 company and booking trackers | Accepted | R-053, R-054 |
| F-15 search never exhausted | Accepted | R-060 |
| F-16 tab and challenge gates | Accepted | R-062 |
| F-17 pairing state machine | Accepted | R-080 |
| F-18 packaging tests per topology | Accepted | E6 and L08 test each start-up arrangement apart; helper-gated features stay off if neither passes |
| F-19 broker boundary | Accepted with a change | R-064. Tier 0 ships first and later tiers are gated; the in-daemon fill module stays and the relay stays rejected |
| F-20 send targets and receipts | Accepted | R-018 |
| F-21 Apple capability table | Accepted | R-066 |
| F-22 scheduler persistence | Accepted | R-084 |
| F-23 phone inbox and push | Accepted | R-002 (L09b), R-081, R-082. Push latency is measured, not gated; the gate is that the inbox is right within two seconds of reconnecting |
| F-24 atomic dispatch and audit | Accepted | R-013, R-014, R-015 |
| F-25 restore consistency | Accepted | R-044 |
| F-26 emergency control and disk | Accepted | R-005, R-086 |
| F-27 model capability negotiation | Accepted | R-074 |
| F-28 efficiency gates | Accepted | R-072, R-073 |
| F-29 usage policy the owner can see | Accepted | R-071 |
| F-30 lane graph | Accepted | R-002, R-003, R-004, R-005 |
| F-31 test phase drift | Accepted | R-091 |
| F-32 public CI fixtures | Accepted | R-092 |
| F-33 memory provenance | Accepted | R-041, R-053 |
| F-34 protocol inventory | Accepted | R-081 to R-085 |
| F-35 tool effect classes | Accepted | R-026, R-067 |
| F-36 authority for cold sessions | Accepted | R-093 |
| F-37 evidence overstated | Accepted | R-094 |
| F-38 shared defaults | Accepted | R-086, R-094 |
| F-39 desktop scope conditional | Accepted | R-033; the owner's tab and the macOS guest wait for demand |

On the disputed decisions: D19 is amended by R-028 and D23 by R-090, as the audit asked. The audit's proposed build
order is adopted as R-001.

## 11. Issues raised while the briefs were written

Batches are named by their lanes. Numbers are those of each batch's report.

| Batch and issue | Ruling |
|---|---|
| L11 to L15: 1, 2 (import and `home/` routes) | Accepted, R-081 |
| 3 (`agent` origin taints) | Accepted as recommended, R-022 |
| 4 (`private` from always-loaded memory) | Accepted, R-025 |
| 5 (`tasks` columns) | Accepted: `tasks` gains `origin`, `labels`, `spaces`, `mode`, `root_run_id` |
| 6 (jobs before the scheduler) | Accepted, R-005 |
| 7, 8, 9 (draft route, `inputKind`, pins) | The contract stands: prepare then decision; `typed`, `spoken`, `pasted`, `quoted`, `attached`; two pins. L05, L06, L09, L20, L25 and L26 are brought into line |
| 10 to 15 | Accepted, R-040 to R-042. The error for a voice that may not send yet (R-119) is `voice_not_qualified` |
| 16 (purge after the last backup) | Accepted, R-043 |
| 17 (new bots) | R-030 |
| 18, 20 (exemplars, formality) | R-050 |
| 19 (changing space in a conversation) | R-040 |
| 21 (two children) | Two at a time, six in total |
| 22, 23 | R-031, R-041 |
| 24 (L14 needs L12) | Accepted, R-003 |
| 25 (wording) | Accepted, R-094 |
| L20 to L24: 1, 13 | R-018 |
| 2 (`SignedAuthority` shape) | R-016 replaces the shapes in L18 and L29 |
| 3 (`CodeMatch`) | R-064 |
| 4 (watcher key) | `aut:<bot>/<slug>` |
| 5 (secret names) | One bundle per account, R-065 |
| 6 (helper file paths) | R-066 |
| 7, 8 (order, L23 size) | R-003 |
| 9 (OAuth sign-in) | R-065 |
| 10, 11, 12 | R-066, R-022, R-041 and R-081 |
| 14, 25, 26 (tracker schema, fields, last contact) | R-053, R-054 |
| 15 (calendar limits) | R-066, R-026 |
| 16 (digest card) | R-082 |
| 17 (compose hand-off on a locked host) | R-028 |
| 18 (Slack grants) | R-027 |
| 19 (group texts) | Groups always ask, R-021 and R-027 |
| 20 (tracker rows and grants) | No grant, R-053 |
| 21, 22 (same-text limit, first contact) | R-021, R-024 |
| 23 (lost firings) | R-084, R-053 |
| 24 (empty digest) | `gated_out` when the gate finds nothing, R-084 |
| 27, 28 | R-005; the layout gains `connectors/{shared,mail,calendar,slack,apple}` |
| 29 (licences) | The allowed list gains `MIT-0`, `0BSD` and `BlueOak-1.0.0` |
| 30 (E5 extra checks) | Accepted: E5 also tests that each mail provider keeps a custom `Message-ID` and header, and Slack message metadata with a user token |
| L25 to L28: CR-L25-1, CR-L25-2, CR-L25-4, CR-L28-1 | Accepted, R-081 |
| CR-L25-3 (app group contents) | Accepted for slice L25c only, off by default: the push key, an encrypted share outbox and, if the owner turns it on, the next trip segment for the widget and, for the widget "who needs you", names, looks and kinds of what waits |
| CR-L27-1 | R-030 |
| CR-L28-2 | Extensions live in `extensions/<id>/<digest>/` in the data folder, outside `home/` |
| CR-L28-3, CR-L28-4, CR-L28-5 | R-065 |
| Conflict 1 (prefix budget) | R-072 |
| Conflict 2 (input markers) | The contract stands |
| Conflict 3 (TestFlight owner) | L09b, R-002 |
| Conflicts 4, 5 (test phases) | R-091 |
| Conflict 6 (plug-in hooks) | Not run at launch; D26 is amended |
| Conflict 7 (primary bot) | R-030 |
| Gaps 1, 2 | R-050, R-072 |
| Gaps 3, 4, 7 | R-032; `tool_search` does not taint |
| Gap 5 (script approval) | A floor prompt signed by the approval key, R-021 |
| Gap 6 (setting kinds) | `thing_setting` keys, as the briefs do |
| Gap 8 (data leaving through reads) | R-023 |
| Gap 9 (recipe import) | `POST /imports`, R-081 |
| Gap 10 (needs) | R-003 |
| L29 to L33: 1, 2 | R-068; SEC-013 counts a node as a paired device |
| 3, 4 | R-027 |
| 5 | R-033 |
| 6 (macOS guest filtering) | It stays a precondition; without it that tier is not offered |
| 7 (vendor computer tools) | R-068; `ToolSchema` gains an optional `vendorTool` |
| 8 | L01 and L12 name L34 |
| 9, 10 | R-005; a release starts by hand on a protected tag |
| 11 | R-091 |
| 12 | R-003 |
| 13 | R-005 |
| 14 (desktop pass mark) | E4 and L29 use the same fixed set: 8 of 10, with no false success and no diverted input |
| 15 to 21 | `leases.kind` gains `vm` and `live_view`; R-068; R-015; R-082; R-026; the phone as a node, with camera, microphone and location, is "Later" and has no lane; R-083 |
| 22, 23 | R-067; the data folder gains `runtimes/` and `vm/`, the repository `docs/operations/` |
| 24, 25, 26 | R-014, R-043, R-044 |
| 27 to 30 | R-068 |

Second pass, when every brief was brought into line with these rules:

| Batch and issue | Ruling |
|---|---|
| L29 to L33 | R-021 gains desktop sends and deletes; `runtimes/` holds content; the vendor desktop prefix has its own cap (R-072); the phone as a node is "Later"; the loss checklist moves to L34, before any real account; a rollback of an update is the one restore that keeps its identity (R-044) |
| L11 to L15 | The ledger records forgets too (R-043); project scope is dropped; `/memory/forget` takes `undo`; `/tasks/{id}/cancel`; L15 also reads another product's bot template |
| L20 to L24 | `trips` gains `hours`; the compose hand-off opens on the owner's phone or Mac; one grant can be suspended alone; a new member suspends a Slack grant only in a small conversation or when the newcomer is an outsider; a removed account's secret is deleted; `readBack` stays unable to prove that nothing was sent, so such a send ends `unconfirmed` and the owner settles it |
| L25 to L28 | An MCP server never counts as the space's own account (R-023); a server inside a plug-in waits for the container (R-067); extensions are installed and then turned on, in two signed steps; the owner can enter a price; imports keep their report in a table |

Rulings made earlier in the same pass and now part of the documents: a `sessions` table in place of step blobs; one
payload digest shared by L03 and L06; `PairingHost.confirm` receives the whole signed pairing body; fail-over at any
step boundary; the helper starts the daemon over an inherited socket pair; and the error codes `provider_auth`,
`provider_quota` and `context_too_long`.

Third round, the native Mac app, the Connections screen and Telegram:

| Issue | Ruling |
|---|---|
| The plan had no chat app for the Mac | Two native apps from one code base (R-095); the host app is renamed Xinu Host |
| A Mac cannot scan its own screen to pair | It shows an offer that a device which can approve scans and signs (R-097, SEC-158) |
| Approving on the machine the agent may control | Off until signed for on another device, and ended when Xinu Host appears later (SEC-159, accepted risk 20) |
| Where synced state lives | One table outside the event log, sent as live frames (R-096) |
| Grants of a revoked device | Standing grants are `suspended`, task grants `revoked`; nodes hear of it too |
| "Set up once for each service" was not true | Once for each owner of a registration (R-098) |
| Three taps | Counted on our own controls; the system alert, Face ID and the service's page are reported apart (R-098) |
| Pause cost a Face ID | Pause is free, resume is signed (R-098, SEC-041) |
| Google mail and calendar were two sign-ins | Google and Microsoft 365 are suites, one consent each (R-098) |
| Slack reads needed a list of conversations | Every conversation the owner is in may be read; posting is allowed for each conversation by a signed change |
| Telegram's terms against AI use of an account | The service's own route for assistants is the default; the whole account is optional and signed for (R-100, accepted risk 19) |
| `state.changed` had no time | It carries `at`, from which the sync budget is measured |
| Forty lanes register parts and no lane owned the start | One list, eight steps, and one broken part never stops the rest (R-101) |

## 12. The stress test of these rules

| Finding | Ruling | Rules |
|---|---|---|
| V-01 disclosure markers prompt on ordinary research | Accepted; markers are replaced by classes of destination | R-023 |
| V-02 tighteners without scope, `always` that never sticks | Accepted with a change: covering an untrusted context and covering disclosure are two separate permissions | R-020, R-022, R-023 |
| V-03 no dispatcher after a run ends; editing a sent draft | Accepted | R-013, R-017 |
| V-04 digest contents undefined | Accepted | R-016, R-018 |
| V-05 grants cannot be checked for age; minting undefined | Accepted | R-016, R-028 |
| V-06 prefix parts equal the cap | Accepted | R-072 |
| V-07 "confirmed" used for two things | Accepted | R-012, R-018, R-024 |
| V-08 the phone after a restore | Accepted | R-011, R-044 |
| V-09 purge against the hash chain and hidden copies | Accepted | R-014, R-042, R-043 |
| V-10 real accounts before backup | Accepted; L20a also needs L34 outright | R-001, R-003 |
| V-11 pieces with no owner or two | Accepted | R-002, R-003, R-005 |
| V-12 style gate too noisy and too costly for the owner | Accepted | R-051, R-052 |
| V-13 unknown and several audiences | Accepted | R-050 |
| V-14, V-15 labels | Accepted | R-022, R-040 |
| V-16 new bots | Accepted | R-030 |
| V-17 crashed reservations, daily default, priority | Accepted | R-070, R-071 |
| V-18 first package install | Accepted | R-067 |
| V-19 policy change with approvals open | Accepted | R-016 |
| V-20 small points | Accepted | R-021, R-026, R-080, R-084, R-086 |
| Over-engineering list, 1 to 8 | Accepted: items 1 to 4 and 7 by the rules above, 5 in R-020, 6 in R-066, 8 in R-053 | |

## 13. Fourth round: rules from the final reviews

Three reviews of the whole plan (two independent audits and one walk through the owner's days) gave these rules. Where
one of them differs from an earlier rule in this file, the later rule wins; the earlier text has been changed to match
where it said the opposite.

**R-102. One intent, one send.** `actions.intent_id` names what the owner or an automation wanted: it comes from the
source item and the kind of answer (one reply to this mail), or from the owner's request, and is carried through draft
revisions, continuations, retries and later runs. The dispatch transaction looks for another action with the same
account and exact target, or with the same intent. Same intent, or same text, and still `dispatched` or `unconfirmed`:
refused as `duplicate_unresolved`; the card says "An earlier copy may have gone" with "Check again" and a signed "Send
anyway". Same intent or same text and `confirmed` within 24 hours: a floor prompt that says when it was sent. Another
text to that target while one is unresolved, or the same intent to another target while one is unresolved or within
those 24 hours: a floor prompt that names the earlier one. A connector retries only operations it marks idempotent; a
send is never retried by a transport or a library. **For the owner's X account there is no "Send anyway"** (L44, rule
5) **while a copy is unresolved**: a post stands before everybody. Until then nothing like it goes out on X by any way,
the interface, the browser and the hand-off among them, and no signature names it in `despite`. "Like it" is the same
intent, the same text, or an answer to the same post. It ends when the owner looks and says "It is there" or "It is not
there"; after "not there" a new signed post is an ordinary post. For a copy that is confirmed the rule above holds as
everywhere: a floor prompt, and a signature that names it.

**R-103. What was allowed is checked again.** An action records the digest, the labels, the policy version and, for a
grant, its id. When an action authorised by `policy` or a grant is dispatched, steps 1 to 7 of R-020 run again in the
dispatch transaction under the current policy, and the recipient count is taken there. An answer stricter than the
recorded one makes the action `superseded` and asks for the same content again under the same intent. A signed approval
keeps R-016: only a block refuses it. `run_now` and every firing need the same current version and no hold (R-120).

**R-104. Floors belong to operations.** A lane states a floor in code with `registerFloor(tool, operation, kind | null,
fn)`; step 4 calls it. No grant being offered is never the only control. Registered: every text from an `apple_messages`
account until `text_grants` is in force; every Telegram send, always; a group text, always; an answer to an invitation
and any change of attendees; a new mail to more than one person; a reply whose recipients differ from the thread's; an
unattended send to a handle the owner has never written to, even when it wrote first. A reply to exactly the known
people of its thread follows the mode and the grants.

**R-105. What was signed is what goes out.** Mail: the frozen message with its attachments is submitted as it was signed
(`messages.send`, `sendMail`, SMTP). A draft kept at the provider is never the thing that is sent. Slack: `SendTarget`
gains `audienceDigest` over the conversation's name, members, guests, outside organisations and archive state, compared
before each send. Accounts: `accounts.binding` is a number that rises when a sign-in cannot be shown to be the same
principal; signed work names it, and work that waits under an older one becomes `superseded`. A call to an MCP server
also names issuer, resource and the tool's digest. Desktop: the card and the digest hold every readable field of the
window (application, account, recipients, text, attachments or the exact things deleted), read again just before the
click; where code cannot read them, the owner makes the click.

**R-106. Grants by thread, one signature.** `Subject.conversation` also names a mail thread by account, thread id and
exact recipients. A card on a reply offers that thread. A grant for a person as a whole is made only on the rules
screen, in words that say it covers every thread. `always` is one sheet and one Face ID, as `task` is: the approval and
the `GrantBody` are signed together, with the two cover flags as switches that start off. A grant for a site or a
container host is enrolled one subject at a time from Settings, and a code source is a separate, named account.

**R-107. Undo.** An action the owner sends from a card is dispatched when the undo time ends: 10 seconds, or 0 to 30 as
the owner sets. Undo moves it to `superseded` and reopens the draft. The card shows the seconds on both apps. A crash in
that time leaves an approved action, which waits for the owner. Slack gains `delete_own` for a message Xinu Bot posted,
an ordinary ask (R-692). The undo time never applies to an action of an automation.

**R-108. Opening Messages.** The compose action works on the phone and on the Mac, through the system's own share
service; where E6 finds it missing on the Mac the button is "Copy and open Messages". The draft becomes `handed_off`
with a handoff id bound to device, revision, account, participants and text. Until "I sent it" or "Not sent", nothing
else may edit, open or send that draft, a restart included. When the Messages store shows the owner's own message with
that text in that chat within 10 minutes, the send is recorded as `read_back`, "sent by you", and nothing is asked. Only
`apple_messages` has this, and from lane L44 on an account of the kind `x`: there X's own page opens with the text in its
address, only after the owner's press on the sheet that shows the text, and as X offers nothing to match, only "I sent it" or
"Not sent" ends it. Telegram shows "Copy text".

**R-109. Drafts know their thread.** A draft stores the newest message id of its thread. It is read again when the card
opens and at prepare, and the card may show `you_replied`, `thread_moved` or `other_draft`, each as one line; with
`you_replied` the button reads "Send anyway". A draft is kept 7 days after its last edit; an expired one offers
"Reopen", which resolves voice and target again. An expired approval offers "Ask again" for 24 hours. A run whose job is
to send waits on its draft with `needs: draft_review`, its own deadline and its own push; when the draft is sent,
refused or expires the run goes on once with the result. A draft made only for review holds no run.

**R-110. Connections keep their promises.** (a) The identity key (service, tenant, principal, or for a key service
server and login) is unique over all spaces and is claimed in the transaction that puts the bundle in force. New
credentials are tried apart from the working ones, which stay until then. (b) Pause is a flag on the suite and on each
part, cleared only by its own signed resume. Consent, health, renewal and catch-up never clear it. Each flow, check and
callback carries the generation it began under and is dropped when that has changed. A refreshed token is the exception:
while the connection is only paused it is stored and starts nothing, so that a pause never costs a sign-in; removal
waits up to 5 seconds for one in flight and then drops it. (c) Routes marked `transient` (`oauth/start`, `oauth/finish`,
a guide's check) store only an operation's state, account id and generation in `client_ops`; address, code, `state` and
the proof item are never stored, and a repeat gives the present state. (d) The app reserves its loopback port or link
first and names it in `start`. A sign-in that needs a decision about space or a different account answers
`pending_identity`, and the owner chooses Move, Keep or Cancel within 10 minutes. No connection ever changes its
principal: another account becomes a connection of its own. (e) `ConnectionView` carries the guide's step, the next
action, a revision and each deadline as a time; every change of a row sends `connection.changed`.

**R-111. Trust follows keys.** Every approval key has an id for good, and enrolment, replacement, drop and revocation
name it. A `PairingOffer` holds `issuedAt` and `expiresAt` inside what is signed; the daemon refuses one older than 120
seconds or longer-lived, and records spent offers. Pairing at Xinu Host needs both answers, at the host and on the new
device, before a row or key is active; a replacement key is active only when its sign-in is complete. The trust feed
carries no history of retired signers: a new node confirms such a key by its fingerprint (R-135). Dropping an approval
key, replacing one and switching off approval on the host's Mac are ledger lines, applied on a rollback before any
signature is taken.

**R-112. Sync never loses the newer text.** A message sent from the composer names the composer's `rev`; only that
revision is cleared, and the row stays with an empty value and a higher `rev`. A model's rewrite names the draft id and
`rev` it began from and is dropped when the draft has moved. `GET /snapshot` returns the signed entries of what was
purged, revoked or retired since the client's last ledger line; the client applies and keeps them before it writes
anything (R-133). State from an earlier epoch is refused. A device whose ledger is not merged yet reads and sends
nothing else. A `cli` device hands in an empty ledger.

**R-113. Restore can always finish.** Step 3 of R-101 takes the lock, checks the set and puts the files in place, and no
more. The database is opened and migrated once, and the restore transaction, the ledger and the purges run as the first
part of `reconcile`. A purge that meets an action in `unconfirmed` removes its text and derivatives, keeps what stops a
second send, and reports it. After an absence of the destination a new verified set is made first and only then do stale
sets go; the last set is never deleted without the owner's word. A client's proof that cannot be checked is listed as
open, never as merged. Cache tables and blobs only they use are left out of a set, and the blob index lives outside
`backup/`.

**R-114. Providers that train get nothing private.** `trains` of a provider entry is `no`, `yes` or `unknown`. With
`yes` or `unknown` a provider receives only context of class `public`, on any path: turns, retries, fail-over,
compaction, summaries, children, the reviewer, embeddings, the wiki, vendor runtimes (R-262). This is about models. What
a listed search provider or page reader may be sent follows R-023. The owner may sign an entry as `no` when their contract says so. This replaces the special
rule for Telegram. (R-563 lets an entry cover every model of one sign-in at one address, within a signed price; what it says
of training holds for those too.) Telegram: the owner first opens the new bot through a one-use link from their own Telegram, and only
a connection of that user counts. After a gap or a change of rights a chat's stored history is withheld until that chat
delivers again or the owner says "Keep". A deletion seen at the service is a ledger line; one that could not be seen is
a limit stated on the sheet. Leaving a group is part of what the owner signs at set-up.

**R-115. Other people's descriptions.** The frozen prefix holds no third-party prose. A tool or skill from outside
appears there with a summary of at most 100 characters written on this machine and shown to the owner at approval.
Entries of the shipped directory carry the project's own descriptions and typed schemas and do not taint. For a server
added by address the vendor's text is data: `tool_search` returns it labelled `untrusted`, and the whole schema is
pinned by digest.

**R-116. What memory may believe.** A row is written at once, with origin `owner`, from what the owner typed or spoke,
when its value stands word for word in those words. In doubt it is kept: a guess is kept and marked as unsure, and
never replaces a value the owner was sure of; a question states nothing. Nothing that came from outside text, and
nothing a model inferred, is a row in force: it is a proposal, shown in one line under an answer whose recall matched
it, with "keep" and "drop", and one that no recall wanted for 30 days closes by itself. A proposal that contradicts a
fact in force needs `confirmReplace`, edited or not. The owner is asked in one case only: a statement of theirs, in a
conversation that has read outside text, that would replace what they said before (R-305). There is no weekly list.
(Amended by R-305: the first text believed at once only what named subject and predicate itself, made a proposal of
everything said in an `untrusted` session, and showed ten proposals each Monday. What a newer statement does to an older
one is R-644.)

**R-117. A day that costs what it should.** (a) The owner's next message in a thread whose last request is more than 30
minutes old starts a new session: the prefix, the thread's digest (at most 1,500 tokens, with the labels of its sources)
and the last two exchanges word for word; recall and `session_search` reach the rest. Code puts that digest together
from rows, and no model writes an earlier digest or log again (R-297). Between turns compaction starts at 40,000
tokens, within a run at 90,000, or at 70 percent of a window under 200,000 (R-302). (b) Starter bots talk with the provider's middle model, write messages to other people
with the strongest one the owner has, and use the cheapest suitable one in the background. The thread header offers "Use
the stronger model" for one thread or one bot and says what that does to the cost of a day. (c) The gates measure a day,
not only a warm trace: a ten-turn trace with 20-minute gaps after turns 3 and 7 costs at most 1.5 times the warm one,
and the scripted normal day of `06-verification.md` costs at most 3.25 dollars at the price list in the repository. (d)
A reservation uses the highest ratio of tokens to bytes seen for that model, 1.5 times the estimate until there is one.
A limit can therefore be passed by at most the error of the calls in flight, and the usage screen says so. (e) A price
of zero is stated by the owner, never inferred from a loopback address. (f) A service billed by the item is used only
with a cap the service itself enforces, or after the owner accepts "up to about X a search", and that X is reserved. (g)
The offered budget of an automation is four times the worst first request at its model, rounded up to 5 cents, and five
runs a day; an unattended request may write 2,000 tokens; a refusal before any request is not a budget hit. (h) The
usage screen adds the date a limit is reached at this week's pace, and credit loaded with each provider, entered by the
owner, with a notice at 20 percent.

**R-118. The first evening.** Both apps have one screen, "Set up", in this order: this Mac (storage and posture, R-267);
pair; spending limits; one model key; "Ask something", which answers before any account is connected; backup; connect
accounts; voices. The last three can wait. Each row shows its state and one button, and the screen is the same on phone
and Mac. A real account can be connected when one backup set exists, the owner has retyped part of the recovery key,
and L34's light test has passed on that set; the owner's full drill is due within 7 days. Further accounts can be added in those days; after them, none
until a drill has passed. A later drill that is late only reminds. The gate of L34 still holds one full restore on a
clean account before any real data. One Google registration serves every account where E5 finds that it can. The sheet
says before the first tap: "Google needs about 15 minutes of set-up once, in Google's developer console." Xinu Host has
one switch for each namespace, turned on by the "Grant" click that raises the system's own prompt.

**R-119. Writing like the owner to this person.** Code sets a greeting and a sign-off only in a message that opens a
thread. In a reply the draft follows the owner's own last messages to that person in that channel, which the request
holds as at most two texts of 150 words, for opening, closing and length and never for facts; LN-06 is judged against
them. The language is that of the recipient's last message unless the owner says otherwise; the English lists of the
lint are off for another language and such a draft is never sent under a grant. The owner's signature block stored at
the provider is added after the approved text and shown with a switch. An audience can be chosen "for this thread only".
When an unknown address bears the name of a known person, the card asks "Same person?", and only the owner's tap joins
them. Voices start from a list of the 30 people the owner writes to most, each with a suggested audience and one tap,
before any sampling; exemplars are accepted a voice at a time and offered only while a voice has fewer than eight. A
grant may send a draft only when the lint passed the first time and the voice has at least five accepted exemplars. This
replaces the running count and the marks in `models.yaml` of R-052; the review of 30 drafts at the gates stays.

**R-120. Proactive without nagging.** The morning is one card: at 07:25 on weekdays the night's Work and Personal mail
that needs the owner is gathered into the 07:30 brief. An investor's mail that asks for something raises its own card
with "Draft a reply" (`asks_owner`). Automations carry holds, each with a cause (`owner`, `account:<id>`, `budget`,
`restore`, `unread`, `failures`); a hold ends only when its own cause does, and none starts work another still stops.
`unread` ends when the owner next opens that automation's thread or card, without a signature; travel reminders and
`high` priority are never held for it. A signed change of a bot's tools or mode lists its automations on the same sheet
and approves them at the new digest. A recipe's automations may be turned on from one sheet with one signature that
names each digest. A trigger's `tz` may be `owner`. A script not yet approved is tested offline with recorded input, in
every mode. (From lane L91a one function decides when anything unasked speaks, for all bots together: quiet hours,
the daily cap and the hold `unread` are its rules, R-437 to R-441.)

**R-121. Browsing without questions nobody can judge.** An address the model composed in a context that is both
`untrusted` and `private` is refused with `use_search`: the model goes through a search result, or asks the owner for
the address. It is no longer a floor prompt, and R-261 gives the limits for a context that is only `untrusted`. Public
browsing uses an empty browser context without the space's cookies.
A site the owner is signed in to is a connection with its own descriptor, identity check and per-account permission, and
nothing is read there before the identity is known. A search refused for an account is reported, never repeated in
public. One of the six tries is kept for the browser. At the first launch of a new Chrome version a five-second check
runs; when it fails the browser is off, health says why, and the ladder ends one rung earlier.

**R-122. When things go quiet.** The phone raises its notice at the earlier of 26 hours and 30 minutes after the next
delivery the daemon told it to expect: "Your Mac has been quiet since 02:10. It may be waiting for you to log in after a
restart." Health has a row for automatic macOS restarts and one list, "Dates", with every clock that can stop something
(phone build, Mac profile, developer membership, the relay's bill, sign-ins, grants, restore drill), each
with a notice 14 days ahead. When a device has no network, or no way answers, the banner says which
(R-359). A question of the owner is answered while 500 MB are free, without new files or browser. A message that is only
a stop word, typed or spoken, stops the run as the button does. While a run has gone on for a minute the composer offers
"Ask in a new thread", and the primary bot hands long work to a child. A bot can be archived without a signature: out of
the roster and the prefix, automations off, memory kept. Removing one offers "Keep what it knew for the other bots of
this space". A file over the limit is refused before upload with a sentence, and an attachment or voice note that was
not read is listed as not read.

**R-123. Fewer prompts, measured.** The approval of a first post to a Slack conversation also sets that conversation to
`write`, and says so. Two scripted days are gates: signatures other than sends are at most 8 on a normal day in week 1
and at most 3 in week 6. The usage screen names the rule that asked most often this week, with "Change this rule". Slack
digests say which range they cover and what they left out; nothing claims completeness after a gap.

**R-124. The directory.** It starts with the few services the owner names, each proven by a real sign-in (changed by
R-587); others are added by address. An entry is of the kind OAuth, key or closed, and each kind has its own probe. Before the one
signature a pending connection may do only discovery, consent, identity and the list of tools; it is discarded if the
owner declines. The signature names the exact tools reviewed; every changed or added one is `block`. A missing `iss` is
refused only when the server advertised it. The weekly probe is a job of `evals.yml` without secrets.

**R-125. Records.** A draft that states a company figure gets the approved metric's id, value, unit and date; a claim
that does not match, or a fact still missing, stops an automatic send. A small approval of metrics and a read-only list
of a record's changes come with L24 in Phase 3. "Last contact" is filled in when a person is linked later. Trip matches
are counted by distinct trip. A change from the same registrable domain, or a domain on the owner's booking list,
applies as R-054 says, and one to a segment that starts within 48 hours is delivered at once. A reminder checks the
segment again when it fires.

**R-126. Scope and order.** The reviewer and the mode `auto_review` are "Later", in no phase: `ask` with grants covers
the owner's rules, and a model that judges actions is one more thing to trust and pay for. The modes are `read_only`,
`ask` and `run_everything`; step 8 of R-020 stays empty. In Phase 6 desktop control and the node it runs on (the owner's
other Mac, because the host is normally locked) come first and are built, because the owner asked for them; the
container tier, the macOS guest and vendor runtimes are each opened only when a real task has failed without them (Codex and
Antigravity are opened without that: R-565, R-638). L15's
broad import follows L20a. Both suites, Google and Microsoft, are built (R-146). L27's automatic learning and L25c come
last in Phase 5. A gate names for each command whether it runs locally, in the pull request or on the protected branch
after the merge; a check that a later lane makes possible is listed there and not counted as passed here. The Mac Quick
Ask always shows bot and space and takes neither from another window.

Where the reviews were not followed: reserving a model's whole window for each request (it would refuse work far below
the limit); a floor for every reply to several known people; moving spike E3 later (it is short and shapes the host's
set-up); removing the directory from Phase 3 (the owner asked for outside services to be as easy as plug-ins).

## 14. Fifth round: rules from the last re-check

**R-127. A thread for one device.** `threads.private_to` names one device. The daemon gives that thread, its messages,
cards, drafts, blobs, events, counts and pushes to that device alone; every other client gets the event `withheld` under
the same `seq`, so that its stream has no hole. The owner's review of drafts runs in such a thread, on the phone. Asking
whether a Mac is present is no protection: it may come back later.

What such a talk sets going belongs to it as well (CHANGES 1344): the copy of a page or a search that it asked for, and an
automation, a watch or a reminder that it made or changed, with every report. Only the owner's signature in a shared
talk opens one of these to all devices.

The rest of the same rule (CHANGES 1391):

1. **Answers of the weather and of places** are kept for each audience, as pages and searches are. A usual town that is
   named in a private talk is used there and becomes nobody's usual town.
2. **A mandate has the audience of the talk that asked for it:** its purpose, its terms, its use, its end and every
   question about it. It covers only work of that audience. A sheet that a private talk changes is of that talk from then
   on, and "From now on" in a private talk makes a sheet of its own.
3. **Counts and files.** What a device counts of a bot is what it may open. A file under `home/` that belongs to private
   work, its history and its Undo are for the device of that work, also after the work was opened to all.
4. **The brief is shared, so private work is never in it.** Private work that is set to `brief` reports in its own talk.
5. **A device that is removed or paired anew.** Its private work pauses, and does not start again by itself. The devices
   that are left get one card in all, which says only that private work of a removed device is paused, and offers to end
   it. Ending it takes away that work and the mandates of it. Nothing of it is opened to another device.
6. **A short name that is taken** by work that the asking device may not see is no refusal and is not spoken of: the new
   work takes another free name, the same one each time.

Tests: `desk.audience`, `lookups.private`, `private.*`, `mandate.private`, `mandate.daemon_private`,
`daemon.private_left`, `daemon.private_files`, `daemon.private_opened`, `ready.private`, `told.*`.

**R-128. Nothing moves between the look and the act.** What reads outside notes first what it relies on (a draft's
`rev`, state and action, the account's `binding`, the epoch) and compares it again in the one transaction that proposes.
`Effects` has `freeze` for the slow part and `insert` for that transaction. A change in between proposes nothing and
stores nothing. The hook that marks a draft as sending is part of the dispatch transaction and can refuse it.

**R-129. A draft's card stays open until the draft ends.** A signature decides the action, not the card, so Undo, "Send
now", "Check again" and a new edit work on either device. The first final answer wins for a card, and for a digest for
each item. Commands about a send name its `actionId`. "Send now" counts only for a send that the owner signed, that is
held and has not expired. An expired card takes only "Reopen" or "Ask again", which makes a fresh card.

**R-130. A hand-off counts as a send until someone knows better.** This holds for Messages and for X alike (R-108). Each
one leaves a row without content in `handoffs`, with intent, target key and text digest, which the duplicate check reads
beside `actions`: open or unknown is an unresolved copy, reported or seen is a recent one. The end of a retention or a
purge never says that a message did not go. A draft whose content was purged can only end: it records no contact and no
style, and never opens again. After a restore every send or hand-off that is still open gets a fresh card that asks for
the outcome.

**R-131. Equal text is not a receipt.** A send of the daemon is confirmed by its key, by the service's own answer, or by
a record our helper made while it carried out that action. A message with the same words may have been typed by the
owner. Only a hand-off, which the owner sends by hand, is settled by equal text.

**R-132. Putting back after a restore ends one hold.** The signed body for automations states its purpose. `restore`
ends the hold `restore` and nothing else; what was paused, over budget, failing or switched off stays so. An item that
has changed is taken off the sheet before the signature; one that changes after it refuses the whole body.

**R-133. A snapshot is no shortcut around a deletion.** `GET /snapshot` carries every purge, revoked device and retired
key since the client's last ledger line as a signed entry, and the client handles each as it handles the live event,
with its proof kept, before a cursor moves. So a device that was away for a month can still repair a restored host that
has lost the same line.

**R-134. A connection is never lost between two states, and never woken by accident.** Move puts the new access in force
and retires the old row in one transaction; until then the old one works. An identity that another row already holds is
recognised before anything is asked. "Paused" is answered only when everything has stopped, for a repeated request too.
A token that a removal overtakes is the one that is revoked. A rollback of an update first notes what the owner has
since paused, removed or signed in again, and keeps it.

**R-135. Keys are replaced one at a time.** After a restore a device keeps its signing key, by which its earlier
messages are known, and makes a new approval key under a new device id. A replacement that fails part of the way retires
the new key and nothing else. A receiver takes an enrolment only from a signer that is active there. It is never told
history to judge: when a signer was retired cannot be proved, so the owner confirms such a key on that Mac by its
fingerprint.

**R-136. The first-account rules hold at the moment of joining.** The guard of R-118 is asked before a row is made and
again in the transaction that puts a new identity in force. The date of the first drill is set once, by the first real
account. The light test runs the restore's own functions on a copy and saves work only by hashing 20 blobs and not all.

**R-137. Parts meet through the host, not through their order.** A module that registers something with another's port
hands `Host.extend` a function in `wire`; the host runs them all once every module is wired and before the registries
close. `Host.settled` says when a module's first start has ended, well or not: work that depends on it waits for that
and not for a number of seconds, and a question that needs a module starts it at once. A suite is registered by the lane
that brings its first real part. A connected server is described from its own pinned row, whatever the shipped directory
now holds.

**R-138. One name for one conversation.** A reply names what it answers with a typed `ThreadRef`, and one function makes
the intent from its account, its conversation and the newest message there from someone else, so the same answer begun
in two places is one intent. A send through a desktop application gets the same keys as the connector's send when
account and recipients are known, else keys of its own kind.

**R-139. A key alone opens nothing.** After a provider's key is stored, the app shows the entry the daemon suggests:
spaces, data classes and a model for each role. It counts only after the owner's signature, and "Set up" calls the row
done only when a model is allowed for the main role in each chosen space. The model of one thread is changed by one
route of one lane, L05. No call is admitted above a limit; what a call really cost is recorded in full.

**R-140. What must not spread is never written down first.** Nothing leaves a thread that is private to one device: no
search of another thread, no capture, digest, journal, exemplar or style event reads it, and a child thread inherits the
mark. A payload stays in memory until the transaction that may keep it has won, so a purge that came first is not undone
by a late prepare.

**R-141. Nothing is ended at a service while the same account still works here.** A row that was moved, a part of a
suite that stays, and a row whose identity another row holds are removed on this Mac only. A rollback asks nothing of a
service for a row that had already gone. Where the slot in force is not known, no slot is cleaned until the owner has
signed in.

**R-142. Taking trust away never gives any.** A retired key makes no other key active. A replacement becomes active only
through the message that names it, after its device's own signed request.

**R-143. Set-up and start speak of what they mean.** Work waits for a module by its name, also when it provides no port.
Several policy items of one kind may be staged as one change, with one signature and one rise of the version; so one
approval covers a provider in both spaces.

**R-144. An unknown hand-off can always be settled.** It gets a card of its own, without content after a purge, that
stays until the owner has said "I sent it" or "Not sent". The answer settles that hand-off and closes that card; it
touches the draft only when the draft has not changed since.

## 15. Rules from the owner's answers

**R-145. A wiki the bots keep.** Beside facts and stored messages each space has pages that a model writes and keeps
current from sources that never change, after the public "LLM wiki" note (lane L38). The sources are the mail of that
space (L38a) and what the owner gives it (L38b): text files and web pages the owner adds by hand, each stored once, and
the owner's own messages in chats of that space, never from a private thread or from what one bot was told alone. All of
it only once the owner has switched the wiki of that space on. No model decides to add a source: an address is taken
from the owner's own act alone and fetched once through L16. Code decides what deserves a page and checks each line a
model writes: it names sources that were sent to the call that wrote it, and each holds the line's numbers, dates and
addresses. A page is derived text in table rows. It is never a fact, a rule, a voice or part of the prefix, no line of
it enters automatic recall, and the owner's facts are shown first and win over it. Reading a page is a tool call that is
always `private` and `untrusted` and brings the labels of every source worked into it. A page is no proof, and nothing
checks a draft against one. The `wiki` tool only reads: it takes no file and no address, and the four internal writes of
SEC-027 stay four. Sensitive items and payment details are never on a page. The owner can correct a line; it then is the
owner's, the nightly job never changes it, and a later source that disagrees is shown beside it. Forget hides a line, a
page or what was made from a chat message in place, and its undo returns all of it. Purge goes by source: every page the
source was worked into is emptied, the owner's corrections on it too, which the card lists first, and is written again
from the others; the message is never taken again. One allowance for each owner-local date, 20 attempts at a provider
and 0.10 dollars, covers both spaces, fail-overs, retries and rebuilt pages. The lane merges only when questions that
need several sources are answered better with the wiki, at half the tokens read. (Amended after the audits of the brief,
CHANGES 6, 7, 10 and 11.)

**R-146. Both suites, and Slack when it is there.** An installation may hold accounts at Google and at Microsoft 365, so
L36a, L20a, L20b and L21 build and test both; this replaces what R-126 says about the second suite. The one connected
first is that of the Personal mail account. Several mail accounts may be connected in each space. No gate depends on a
real Slack workspace: L22 is built against the fake and a test workspace, journey S5 passes there, no phase gate waits
for a real workspace, and its samples in the second draft review are pasted ones. Slack is not a critical account in the
sense of spike E5 until a workspace is connected.

**R-147. Claude on the owner's subscription (L39).** A bot may run attended, owner-initiated turns on Anthropic's own
unmodified Claude Code, signed in with the owner's own Claude plan, driven through the official Claude Agent SDK (or
`claude -p`) behind the `AgentRuntime` interface, as the run's `runtime` lane. Anthropic documents this path for its own tool
(`support.claude.com/en/articles/15036540`, read 2026-12-23: the SDK and `claude -p` on a plan "draw from your
subscription limits"). That says how it is billed; this ruling first took it for the Consumer Terms' "where we otherwise
explicitly permit it", which was our reading and stands on no page (corrected 2026-12-27, R-637). The fixed limits
of D07 hold: no proxy that imitates the API, no rewriting of billing, client-identity or user-agent headers, no reading,
copying, storing or refreshing of the login token, no direct API call on a subscription login, the program unmodified,
one owner. Every built-in tool, setting source, hook, sub-agent, skill, plug-in and project instruction file of Claude
Code is off (`settingSources: []`, `strictMcpConfig`, the gate below); Xinu's 18 always-loaded tools and the bot's pins
reach it through one in-process MCP server; a `canUseTool` gate denies every other tool and routes each Xinu call
through the one tool executor, so policy, labels, step limits and audit are the native lane's; a tool-list check on
`initialize` and on every reported change stops the session when any non-Xinu tool appears (flags alone do not remove
Claude Code's built-ins - measured). The child env carries no `ANTHROPIC_API_KEY`, so the turn draws from the plan; a
reported `apiKeySource` other than "none" is refused, and a paid-credit continuation is declined. But that key-source
check alone does not certify plan-only billing with overage off, so the lane also refuses to start a billable turn unless
plan-only use with paid overage disabled is confirmed (L39-A7); per-turn use is the delta of the cumulative figures, not
each cumulative total. The price row is 0, source `owner`, booking `plan_turn` units, not dollars (R-117e). **Unattended
work is on this lane only under the owner's signed leave for this plan** (R-637): without one, automations, watchers,
digests, children and unattended sends stay native-only (D24). What Anthropic's terms say of automated access, and what it
documents of billing, stands in the table of R-637. Where the owner runs native API jobs, the plan's monthly API credit
can cover them through a linked Console key, subject to eligibility, remaining credit and the owner's spend settings -
never an inferred budget or an automatic paid fallback. Steering is cancel-and-prompt-again, the run token is the module's
binding not the child's, and "nothing private to a provider that may train" (R-114) is checked before every prompt,
resume, handover and each tool result. This is a Phase-1 native-lane provider (`claude-plan`), distinct from L32's ACP
runtime lane (Antigravity, R-638; Codex was opened on 2026-12-25 and is built on this lane's parts, R-565). There is
no separate network endpoint: the daemon calls the runtime in its own process, which gives a bot what the owner's proxy
gave it without another door to guard (the round-A audit removed the earlier optional loopback endpoint, L39-A10).

**R-148. Model control: profiles, one resolver, switching the owner's own sign-ins (L40).** Model access is organised as
**profiles**: a profile is one way in to a provider - an API key, an official plan sign-in, or a custom
OpenAI-compatible address - stored as an `accounts` row of kind `provider`, with a name, the spaces it may serve, on/off,
limits and health. Several profiles per provider. The shared reference is `ModelRef { provider; model; profile? }`
(L04 owns `daemon/src/models/` and makes cooling, quota, keys and usage per profile; a missing `profile` means the
provider's first enabled one). Choice is resolved in **one place** from narrow to wide - message/thread, automation
(once L19 keeps a choice), bot, space, everyone - for the roles **talking, writing to other people, background, vision**; every bot and thread can
answer "which model, through which profile, and why". "Change for everyone" previews the bots it changes, keeps or
clears per-bot choices as the owner says, and has undo. **Switching** is an ordered list per role, editable for everyone
and per bot, in two modes kept from the owner's earlier server: **Fixed** (stay, move only on failure) and **Balanced**
(prefer the profile with the most room, move before a limit at a set percentage). Triggers: plan limit, rate limit,
spending limit, sign-in lost, outage, model retired. It returns to the first choice when its reset time passes, without
flapping, and always leaves a short visible notice of what changed and why; it never drops silently to a weaker model
for a message to other people unless the owner allowed it. Provider policy per space (R-029) filters before any of this.
No model id is ever copied or hard-coded: the daily catalogue check (R-073) proposes a replacement for a retired id, and
a retired id in a schedule or background role is caught by one resolver, not patched in place. Effort levels, vision and
context size are read per model from L04 and honoured (no effort a model lacks; no image to a model that cannot see; the
right context size per model; an answer empty because reasoning spent the budget is not a success; a health check must
not itself spend quota; a second hop on the same exhausted account is useless and refused).

**Switching between the owner's own sign-ins is allowed, in an order the owner sets, but a reached usage limit is never
a reason to move to another sign-in of the same vendor, nor to a profile that shares the same allowance** (read
2026-12-23; this refines the earlier "no automatic rotation between accounts" limit). The matrix returns one of three
results for a hop, and turns on *why* the current profile is being left:

- A **limit** (quota or spend exhausted): a hop to another subscription login of the same vendor, or to any profile
  that shares the same allowance (two API keys of one organisation are one allowance, not extra capacity), is
  **`not_allowed`**. The AUP and the SIWC terms forbid rotating accounts to bypass usage limits, and an owner tap
  cannot override that. The owner is offered instead a wait with the reset time, or the next allowed entry of the
  chain: another vendor, or an owner-approved API profile with its own budget. That next-entry switch may be automatic
  when the owner set the order up so.
- An **outage** (the vendor is down): ordinary availability failover, kept apart from limit avoidance. A hop to a
  different allowance is automatic; a hop to another of the owner's subscription accounts of the same vendor is at most
  a one-tap card, never silent.

Choosing which account a bot uses is a **setting** the owner makes on the Models screen, applied at the next turn, not
a remedy for a limit; no limit card points to it.

| Profile kind | At a reached limit | For an outage, or the owner's deliberate choice | Basis (read 2026-12-23) |
|---|---|---|---|
| Any **API key** (Claude, OpenAI, Gemini, Ambient) | **automatic** to a different allowance; **`not_allowed`** to a key of the same organisation allowance | **automatic** | API is the authorized automated channel; OpenAI, Google and Ambient terms bar configuring around usage limits, so two keys of one organisation are load to balance, not extra capacity |
| **Claude plan** (L39) to another Claude plan | **`not_allowed`** (wait, or the next allowed entry) | **one-tap card** | AUP (`anthropic.com/legal/aup`, eff. 2026-12-08) bars bypassing "restrictions … or guardrails"; Consumer Terms bar making the account available to others |
| Claude plan to Claude API, or to another provider | **automatic** (a different allowance, owner-approved budget) | **automatic** | moving to a different authorized channel is not account rotation |
| **OpenAI "Sign in with ChatGPT"** to another ChatGPT plan | **`not_allowed`** | **one-tap card** | SIWC Terms (`openai.com/policies/sign-in-with-chatgpt-terms`, eff. 2026-11-04) §3.1: must not enable "Creating multiple accounts, splitting usage, rotating accounts, or otherwise bypassing usage limits"; express consent before background use; the user's plan only for the app connected |
| **Gemini** API key | **automatic** to a different allowance; **`not_allowed`** if it shares the project allowance | **automatic** | per-project limits apply across keys; **the Gemini direct API is enabled only for a space the owner marks professional, and is off for Personal** (Additional Terms eff. 2026-03-23: "professional or business purposes, not for consumer use") |
| **Antigravity** plan | **not a profile here; runtime-only, one-tap** | **one-tap** (through L32) | its terms (clause 6) permit driving the unmodified harness via its own CLI/ACP but forbid using its OAuth tokens "outside the official Antigravity runtime", so it is reachable only through L32, never as a key/token this lane holds |
| **Ambient** (key + custom OpenAI-compatible address) | **automatic** to a different allowance; **`not_allowed`** if it shares the allowance | **automatic** | the owner's own endpoint and key; Ambient §§5 and 10 (eff. 2025-12-15) bar bypassing rate limits or access controls |

OpenAI SIWC is used only for the app the owner connected, from the owner's local runtime, with express consent before any
background use (its Terms). It is not built (R-565, point 8); if it ever is, background use needs the leave of R-637, as
for every plan. A second hop to the same exhausted account, or to one that shares its allowance, is `not_allowed`, not
merely useless. The `not_allowed` and one-tap cases, with their exact clause text and address, are reported to the owner
on the Models screen.


## 16. Rules for a second person on the same host

A second person can have a bot of their own on a host that already carries one, with nothing mixed between the two.
These rules settle how. They were revised after the audit of the first design (CHANGES 90): the first delivery is one
hosted person, and each rule below answers a finding of that audit. The reasons and the alternatives are in
`03-decisions.md`, D80 to D89. Each rule names the test that proves it; the tests are in lanes L70 and L71.

**R-240. One owner for each installation.** An installation is one person's whole Xinu Bot: one account of the
operating system, one Xinu Host, one daemon, one store, one set of keys and one set of paired devices. It has exactly
one owner, and every rule of this plan that says "the owner" means the owner of that installation. A second person
never becomes a user inside an installation: no table, type, route, event or file gains a field whose meaning is which
owner, tenant or installation a row belongs to. People an owner writes to, and the users of a connected account, are
content and stay as they are. A second person gets an installation of their own. Test: ST-173.

**R-241. The operator.** The person who administers a machine is its operator. On the owner's own host the owner is
both operator and owner of the first installation. A **hosted installation** is one whose owner is not the operator.
The operator makes, stops, starts, limits and retires hosted installations with one command, `xinu-install`. The
operator is never a device, a key or a role inside a hosted installation: nothing the command holds can read, chat,
approve, pair or change a rule there. The operator's own installation stays the ordinary product: no act of the
command names it, reads it or changes it. Test: `operator.no_role`.

**R-242. The registry.** A hosted installation exists on a host through one record in a registry that root owns and
only `xinu-install` writes. The record binds what cannot be mistaken: the account's own identifier and number, the
identifier of its data volume, a generation, the role `hosted`, its loopback port, its published port, and the folder
of its release (`07-contracts.md`, section 14).

- The operator's own installation is not in the registry and never reads it. It runs on the defaults of today whether
  the registry exists or not, so adding, losing or damaging a record cannot move it.
- A hosted installation starts only on its own record. At its first start its helper stores the generation and the
  volume's identifier in its own Keychain. From then on a record that is missing, unreadable, a duplicate, or that
  names another account, volume or generation means no start, with the reason `registry`. No default folder is ever
  made in its place.
- A generation is used once on a host. A removed record leaves a marker without any detail of a person, so a port, a
  release folder or a number is never given to another installation, and an old record put back is refused.
- Every act of the command reads the account, the volume and the generation again before it does anything, under one
  lock for the host. An act that destroys shows the account, the first characters of the volume's identifier and the
  generation, and the operator types them.
- The helper checks the volume again when it is mounted again and before it reopens a path, and stops the writers
  when it goes (R-260).
- Whether an installation is signed out, locked or gone is read from the system by a root service (R-246), never
  from a file that the installation wrote before it stopped.

Test: ST-168.

**R-243. Nothing is shared by accident.** Two installations on one host share only what this table lists as shared.
"Own by account" means that the system keeps the thing for each account; it is proven once on the host with both
accounts signed in (ST-178), since a path convention does not bind every library, the browser or the system.

| Thing | Settled as | By what means |
|---|---|---|
| Account, home, data volume, Keychain | Own | R-260. A hosted volume also has a size limit. Its Keychain does not sync |
| Helper, daemon, the app's program files | Own | A copy of the app for each installation, in a folder that root owns (R-254). The daemon is the helper's child over a socket pair without a name |
| Store, `home/`, blobs, logs, workspaces, browser profiles, runtimes, staging, snapshot, temporary files, caches | Own | On the data volume. The helper gives the daemon and every child a home, a temporary folder and a cache folder there, so a program that follows the environment writes there too |
| Port and published port | Own | The registry. A taken port stops the start; no other port is picked (SEC-010) |
| Identity on the wire | Own | Each daemon ends TLS itself under a key its apps pinned (R-244) |
| Named sockets, lock files | Own, with one exception | Only in `run/` on the data volume. The exception is the host's lock for heavy jobs (R-246): an empty file of root that no installation can write and that says taken or free, nothing else |
| Clipboard, crash reports of the account, login items, application group, search index | Own by account | Kept by the system for each account. Our code reads and writes no clipboard and puts no text into a crash report (SEC-117). The volume is never indexed |
| Vendor programs and their sign-ins | Own | Installed inside the data volume, in the sandbox of R-272, with a settings folder of their own, so a sign-in of another account is never found |
| Backup relay, destination and recovery key | Own | R-252, R-253 |
| Push key | Own key, same developer team and topic | R-245 |
| Nightly jobs | Own hour | From the registry, so heavy jobs do not start together |
| macOS, Chrome's program files, the private-network client | Shared | One copy for the host, owned by root. An update of one of them is an event for every installation |
| The app's identity: bundle identifier, developer team, and the permissions macOS gives for the whole machine | Shared | So a hosted installation refuses in code what such a permission would open (R-250) |
| Processor, memory, start disk | Shared, by rule | R-246 |
| Names, arguments, times and sizes of processes; the system log; the system's own diagnostics | Shared, accepted | Nothing private is an argument, an environment value or a log line of ours (accepted risks 60 and 41) |
| What a person copies by hand, and which account they sign in to at a service | A person's act | No account boundary decides it. The set-up shows which account a service reports and asks (R-248) |

**R-244. Reach.** *(Replaced by R-360, with its tests as they stand in `04-security.md`; kept as the record.)* Each installation listens on its own loopback port, and the operator publishes it on its own port of
the private network as a plain forward. On a host that carries a hosted installation, every daemon ends TLS itself
with a key of its own. An app pins that key at pairing and checks it in the handshake of every connection, so a
request that reaches another installation after a changed forward, a reused port or a reconnect ends before one byte
of it is sent. A hosted person does not join the operator's private network: they have one of their own, the operator
shares the host with them as one machine, and a rule of the operator's network lets that person's devices reach their
own published port and nothing else.

- The hosted daemon accepts no connection until `xinu-install reach` has read the forward and found it exact: one
  published port, one target, the installation's own loopback port, and no public exposure. The helper reads it again
  at each start and each hour, and a difference stops the listener with the reason `reach`.
- The command never changes the network's rules. It prints them, and the invitation of R-255 is printed only after
  the check has passed.
- At joining the person's app tries every TCP port of the host once, and a short fixed list each week after. Any
  port but its own that answers sets `reach_open`: the installation accepts no input until it is closed. An open
  service is a fault to remove, never a number to accept.
- Logs hold no network identity of a person.

The person learns the host's name on the private network. The operator may see the person's sign-in address there and
when their devices connect, never what they send. Tests: ST-161, ST-169.

**R-245. One app, one pairing.** There is one build of the iPhone app and one of the Mac app, and it holds nothing of
any owner: no address, no name, no key.

- **One pairing, kept by the client's own state.** An app is paired to one daemon key. Its mirror, drafts, files,
  outbox, ledger ids, audit head, extension data and keys belong to that pairing and are opened under no other. A new
  key for the same bot is accepted only from the daemon it already pinned. After a restore the daemon has a new key:
  the app moves to it only when the new daemon proves that it holds the pairing's own secret, before the app says
  which device it is or hands over a ledger id. Every other code is refused with `already_paired` until a wipe has
  finished. The app writes each step of such a change down first, and after a failed wipe or a crash it stays locked
  to the old pairing. Test: ST-174.
- **Push.** Every installation of a host sends under the same developer team and topic, each with a key of its own
  that never leaves the host. A hosted installation sends no push until its key has been checked for environment,
  topic and a key id of its own, and until a device address is registered under one pairing and ends with it. A push
  body is sealed for the pairing. An app that cannot open one shows a fixed line and changes no badge, preview or
  action. A phone unpaired while offline can still receive such an empty line from its old bot until that bot drops
  the address. Until push is on, the app says so in Health and the person opens it to see what waits.
- **Distribution.** A hosted person joins as a tester of a real beta, invited by e-mail, never by a public link. The
  review build has an invented demo of its own and never a person's data. A test build stops opening 90 days after
  its upload; the app says so 14 days before; the bot goes on working on the host meanwhile and nothing is lost. A new
  build is uploaded by day 60. The path after the beta is the owner's decision (`01-product.md`, question 42), and no
  one is told to rely on the beta beyond it. The Mac app does not expire.

The app carries the developer team of whoever published it, and that team sees the tester's e-mail address, the
sessions and the crash reports a tester shares. The notice of R-247 says so. Tests: `app.one_bot`, ST-167.

**R-246. Capacity.** macOS reserves no memory for an account and has no hard limit for one. So capacity is a service
level that is measured and kept by rules, never a promise of the system. A host is measured before it
hosts. The first delivery allows two installations, the operator's own and one hosted, and no third.

1. **The budget.** Each installation on a shared host has one budget for everything of its account: one figure at
   rest and one with every part at its limit. It keeps to it through the limits of its parts. The host's reserve is
   twice the working budget and one heavy job.
2. **Admission.** `add` and `start` admit a hosted installation only when a measurement of this host exists that is
   younger than the figure below, holds the host's busiest work, and shows the reserve free. An unknown figure, a
   measurement that was cut short by pressure, or a missed target of the operator's own installation refuses.
   `limits` checks again. A second hosted installation is refused with the words "This computer has room for one
   hosted bot."
3. **What is counted.** The whole account: helper, daemon, browser, vendor programs and every child, at their limits
   together, with what the signed-in session itself costs. Spike E13 measures that session first. Above the figure
   below, the whole budget is worked out again before anybody is invited.
4. **Who watches.** A small root service of the app, `xinu-warden`, with no network and no input from any
   installation, measures each hosted account and the host and publishes one of three levels to the hosted
   installation: `green`, `amber`, `red`. The level comes from free memory with the file cache and from the growth
   of swap, because the system's own pressure sign came too late in the measurement.
5. **The order in which work gives way.** The hosted installation gives way first, and chat never. At `amber` it
   starts no background work and no heavy job. At `red` it also closes its browser after the current step and starts
   no longer job. A message of its owner is answered at every level. A page that waits for the person, or holds a
   form half filled, is kept until `red`; then the person is told that it was closed. Work goes on by itself after
   the calm period. The operator's own installation is never slowed or stopped for a hosted one; its own rule for a
   loaded host stays as it is.
6. **Over its budget.** When the hosted account stays over its working budget, the warden stops every process of that
   account. It may start again after the calm period. After repeated stops it stays off until the operator starts it.
7. **One heavy job on the host at a time.** Conversion and parsing of files, index runs, backups and large shell
   jobs are heavy. Chat and a browser within its limits are not. An installation runs a heavy job only while it
   holds the host's one lock: an empty file that root owns and no installation can write, made by `xinu-install`,
   opened for reading and locked through the system. It says taken or free and nothing else: no name, no content, no
   reason. A holder lets go after each slice, and a holder that crashes loses it at once. A waiter waits for the time
   below, then goes on if its level allows and postpones otherwise. So the lock is a courtesy and never a
   permission: an installation that held it for ever would delay the other's heavy jobs by that wait and stop
   nothing. It is the one thing of ours that two installations share (R-243). Where no hosted installation was ever
   added, the file does not exist and nothing waits.
8. **Priority.** No daemon is ever put into the system's background class: under load that made answers wait for
   seconds. A heavy job may run with a lower `nice`, and a hosted installation's heavy jobs lower than the
   operator's own.
9. **No virtual machine inside the reserve.** While a hosted installation is switched on, neither installation runs
   a virtual machine or a container machine out of the reserve. They are off for the hosted one (R-250). The
   operator's own guest starts only while the hosted one is not in use and the room measured at that moment holds the
   guest's whole size beside the reserve; otherwise its view says `host_busy`. When the hosted one comes into use, an
   awake guest shuts down: at once when idle, otherwise after the act in flight (R-226 and section 22).
10. **The browser,** for every installation: pictures at scale 1; at most three tabs; one open Chrome for each
    installation, whatever the number of spaces, with the profiles still apart; closed two minutes after its last
    use, but never while its owner looks at the live view or has taken over; known advertising hosts blocked in the
    installation's own proxy, with a switch for each site when a page breaks. While such a switch is on, or the list of
    hosts is missing or broken, one tab (spike E3). R-061 and R-062 are amended to this.
11. **Disk.** A hosted installation writes only to its volume, and the volume's limit stops it before the host is
    short. Inside the limit it keeps a floor for its journal, its audit log and an orderly stop, and it confirms
    only what is durably written. The warden also watches the start disk and the hosted account's home there: under
    the host's floor the hosted installation is stopped first.
12. **What each person sees.** The hosted person sees in the thread and in Health: "The computer is busy. I can
    answer, but browsing and longer jobs wait." If the account was stopped or is switched off, Health says so with
    the time, in fixed words. They never see a figure or a name of anything else on the host. The operator sees in
    `list` the level, the hosted account's memory now and at its peak, the stops of the last day and whether it is
    switched off. The operator's own Health shows a notice when memory was short, with the days and times and no
    word about what the other installation did. `red` on three days of one week means that it no longer fits: the
    notice then says to free memory on the host or to give the person a Mac of their own.

| Figure | Value, from the measurement of the first host |
|---|---|
| Installations on a host | 2: the operator's own and 1 hosted |
| One installation at rest; with every part at its limit | 1.7 GB; 3.5 GB |
| Inside that: the signed-in session; daemon restarted above; helper; browser stopped above; embedding model and one runtime session awake | 1.5 GB; 400 MB; 60 MB; 1.2 GB; 0.3 GB |
| One heavy job, for the whole host | 1 GB |
| The host's reserve for both | 8 GB |
| The signed-in session alone, above which the budget is worked out again | 2.5 GB |
| Age of a measurement that admits; its length | 30 days; 24 hours that hold the host's busiest work |
| `amber`: free memory with the file cache under | 9 GB for 3 minutes |
| `red`: the same under, or written to swap | 7 GB for 3 minutes; more than 200 MB in 10 minutes |
| Calm period before work goes on or an account starts again | 10 minutes |
| Stop of the hosted account: over its working budget for | 30 seconds |
| Stops that switch it off | 3 in 24 hours |
| Days with `red` in one week that mean it no longer fits | 3 |
| Heavy job: longest slice with the lock; longest wait for it | 2 minutes; 10 minutes |
| The operator's own first answer under a hosted load, against alone; its lost messages | at most 1.5 times; 0 |
| Size limit of a hosted volume; floor inside it | 30 GB; 2 GB |
| Free start disk under which a hosted installation is stopped; its home there | 100 GB; at most 1 GB |
| Guaranteed size of the operator's own volume | 60 GB |
| Runs at once in a hosted installation | 2 |

Tests: ST-163, ST-164.

**R-247. What the operator can do and see, and what the person signs.** In normal use the operator sees what
`xinu-install list` prints: for each hosted installation its number, the name of its system account, its state from a
fixed list, its app version, the level, disk used and limit, memory now and at its peak, the stops of the last day, the
time of the last start, the time the last backup copy left the host, and whether it waits for a sign-in after a
restart. The command shows no name of a bot, a thread or a connected account, no count of messages, no provider and no
spend, and has no act that reads the store, the keys or the screen. That is a limit on what the command prints. It is
no limit on an administrator.

Code cannot hold an administrator to anything. So a hosted person reads the notice before pairing and signs it after,
in the app, in words the app holds and the daemon cannot change:

"This bot runs on a computer that [name] looks after. It is not on a computer of yours.

What they could do if they chose to: read everything your bot knows, your messages, files, sign-ins and the backups
kept on that computer; change your bot or its software; add a device to it; copy it; stop it. The app gives them no
button for this and tells you what it notices, but it cannot notice everything, and nothing can make it impossible.

What they see in normal use: that your bot runs, its version, how much disk and memory it uses, when it started and
when your last backup copy left. The internet addresses your devices connect from, and when. Your e-mail
address as a tester of the app, when you use it, and crash reports if you share them. If they pay for your model: how
much you use, when and with which model, and at some providers what you wrote.

What others see: sites and services see their internet address behind what your bot does.

Your bot can be slow, or stopped, when that computer is busy or off.

Your recovery key is made on this phone, and only you have it. Keep it, and the backup copy your phone saves, in
places of your own. With both you can leave at any time.

On a Mac of your own, none of this would apply: nobody but you could look in."

The signed body names the notice's version, the digest of the words shown, the daemon's key and the host's name, so it
holds for this host and this operator only. After a move, a restore elsewhere or a new version of the words it is
pending again. Until it is signed a hosted installation answers only the routes of the list in `07-contracts.md`,
section 14: the greeting, pairing, its own state, the notice itself, health in fixed words, unpairing and Stop. Every
other route answers `notice_pending`, reading, uploading and streaming included. No job runs, no model is asked and no
secret is stored. The app shows no composer, draft, attachment or secret form until then. An app too old to know the
current words is refused with `client_too_old`. The order after pairing is: notice, ledger, synchronisation, "Set
up". The row stays in Settings with the acts of the operator. In turn the hosted person is never an administrator of
the host, has no login to it and reaches nothing on it but their own port. Tests: ST-165, ST-170.

**R-248. Accounts and money.** Every sign-in inside an installation is in its owner's own name. That holds for a
vendor's plan as well: the same vendor runtime the operator uses is installed once more inside the hosted installation
and signed in with a plan or a seat of the hosted person's own. That is so only where the vendor's terms allow it there:
OpenAI's bar it (R-565, point 7), and Google's plan is not offered there (R-638). Such a plan answers the hosted
person's own messages and gets no leave for unattended work (R-637). The login of another person is never used, the
operator's included: the vendors forbid sharing an account and sending another person's requests through one, a block
would stop both bots, and both people's text would lie in one account.

Who pays is a separate and ordinary choice, made in "Set up" for each provider entry: "I pay" or "Paid by the person
who runs this computer". The operator pays either for a plan or seat in the hosted person's name, or for an API key
made in a workspace or project of its own with a ceiling set at the provider. The hosted person enters the key in
their own app. The set-up shows the account the service reports, where it reports one, and the person confirms that
it is theirs before first use and after every new sign-in. A ceiling at a provider can act late and can be passed.
The installation's own spending limits are the nearer brake, and the payer ends a key by revoking it. Nothing here
promises a cut-off. Mail, calendar, Slack and Telegram are connected through registrations that the hosted person
makes in their own name, with the guides every owner uses. Test: ST-177.

**R-249. Life cycle.** `xinu-install` has these acts and no others: `add`, `reach`, `list`, `stop`, `start`, `limits`,
`place`, `remove`. Each act that changes something is written once to a log that root owns, with an operation id, the
time it was asked, the time it took effect or failed, and the result. `list` and the checking part of `reach` change
nothing and are not logged.

1. **Add.** After admission (R-246) one command makes the standard account, the data volume with its size limit, the
   record, a copy of the app in the installation's own release folder and its start at sign-in, and undoes each step
   if a later one fails. It prints what only the operator can do: sign in to the new account once, publish the port,
   share the machine, add the network rule.
2. **Reach.** R-244. Then the invitation.
3. **Join.** R-255.
4. **Stop and start.** `stop` takes effect whether or not anything can be told to the person. The reason shown is one
   fixed sentence. `start` checks admission again and never starts an installation that the warden switched off
   without saying so.
5. **Place.** R-254.
6. **Leave and remove.** Leaving starts with the person: in the app they make a last backup, their device carries and
   checks it, and they sign that they have their copy or that they give the data up. `remove` then does, in this
   order: quiet the work; take away the published port and check that it is gone; let the installation end each
   connection at its service while it still has its keys and the way out, for a set time; delete keys, start item,
   volume, home, account, release folder and record; ask the operator to end the share and the rule and to say so.
   What a service did not confirm is listed for the person to end by hand. Without the person, `remove --discard`
   does the same after the operator typed that the data is given up. The command writes a receipt outside the
   installation: what was removed and when, what could not be confirmed, and what stays with others.
7. **Apart.** No route, event, card, bot or connection of one installation names another. Two installations have no
   channel to each other: no bot of one can consult, message or hand off to a bot of the other.

Removal takes away the managed data, keys and reach that the plan lists. It does not promise that nothing remains:
the system's own diagnostics, a snapshot or backup of the host that the operator made, the tester record at the app's
publisher and the logs of services may outlast it, and the receipt says so. An export by the operator and a move done
by the operator are not built: the person's own copy and key are the way out (R-252). Tests: `lifecycle.add_remove`,
ST-166, `apart.no_channel`.

**R-250. What a hosted installation has, and what it does without at first.** It has what its owner's phase has built:
chat, its own bots and memory, its own browser, mail and calendar through its owner's own registrations, files in its
workspace, reminders and routines, and a vendor runtime of its own. Off in the first delivery: virtual machines,
containers, a local model that answers, control of the host's screen and input, the Mac's own stores for texts,
calendar, contacts, reminders and notes, the folders of the host, a node or any other machine joined to it, approval on
a Mac that runs Xinu Host, and every export run by the operator or on a schedule. The daemon refuses these when it
hands out work and the helper refuses them again, whatever permission the system holds for the app, because some
permissions are given to an app for every account at once. A path that cannot be closed this way stays unbuilt for a
hosted installation. Test: ST-172.

**R-251. Size and order.** The first delivery is one hosted person on a host, and no second. It is no hosting
service: there is no sign-up, no billing and no directory of installations. Lanes L70 and L71 never go before a lane
of the owner's own phase that is ready. The harness of L71 lands with each slice. L70a makes and removes an empty
hosted installation on invented data and a fake model. L70b lets a person join, recover, agree to a new build and
leave, and passes the whole journey S30 on invented data. Real data waits for R-256. L70c adds the release lane's
snapshot and its way back after a change of the store, and comes with that lane. One sentence stays true and is in the notice: on a Mac of their own the person would be
the only one who could look in.

**R-252. Recovery belongs to the person.** In a hosted installation the recovery key is made and shown in the
person's own app and never at the host's window. The app derives the working key from it and hands that to the
helper through the secret form; the recovery key itself is stored nowhere. The running host can open its own backup
sets, and the notice says so.

- **A copy off the host.** The nightly set is written to a relay folder on the installation's own volume. A paired
  device of the person fetches the sealed files and saves them in a place the person picked on that device, checks
  every digest and the set's seal, and tells the daemon. Health shows the time the last copy left the host and turns
  to `late` after the figure of section 14. The app asks for a place that is not only on the phone.
- **Before real data.** One whole set has left the host and been checked on the person's device, part of the key was
  typed again, and the light test passed. Within 7 days, and then every 90, the person types the whole key and the
  app checks it against the copy.
- **A lost phone.** From another paired device the person revokes it. If it was the only one, the operator stops the
  installation on the person's word. A new phone is enrolled only with the code at the host and with proof of the
  recovery key typed on that phone; all earlier devices, approval keys and push addresses then end.
- **A lost key, host running.** On a paired device the person makes a new key. A new set under it is made and checked
  before the old sets and the old key go.
- **No key and no running bot** is a loss, and the page of R-276 says so in those words.
- **Leaving without anyone.** The Mac release has a tool that opens a carried copy with the recovery key, with no
  daemon, no network and no account anywhere, and writes the memory files, the database and the attachments into an
  empty folder.

Test: ST-175.

**R-253. A restore names its source.** For every installation: a set is restored only into an empty installation,
and the owner names the source by typing its recovery key. The set, the destination's format file and the claim must
carry that key's fingerprint, and the owner confirms the source installation and the set's time as shown. Everything
is checked in staging before a live file, a claim or a key changes; the new installation id is taken in one step at
the end. In normal writing a destination whose claim is another installation's, or cannot be read, is refused
whatever its epoch. A claim moves only through such a restore. A restore without its deletion ledger stays paused and
local (R-267). What a set leaves out, browser sign-ins and workspace files among them, is listed before the person
leaves a host. Test: ST-162.

**R-254. Each installation has its own release.** Each installation runs its own copy of the app from a release
folder of its own that root owns, moves to a new build on its own, with its owner's signature for that release
(R-263), its own backup and snapshot taken while its helper still runs, and its own way back to the build before.
There is no joint switch: the operator's own update does not touch a hosted copy, and a hosted one does not touch
the operator's. Placing a build in a root-owned folder needs an administrator, which for a hosted installation is
the operator: `place` checks the build as SEC-144 says, checks that the installation itself made ready for exactly
that build, records how the installation ran before, stops it, puts the new build beside the old and starts it. A
build that is not healthy in time stays down as `needs_operator`; `place --back` returns to the build before, which
restores its own snapshot when the store had changed. Nothing switches back by itself, and an installation that was
stopped before stays stopped after. What the app still forces every installation to share is in R-243: its identity
with the permissions of the whole machine, macOS, Chrome and the private-network client. If spike E13 finds that two
copies of the app cannot start side by side, each in its own account, no person is hosted until that is solved; one
shared copy with a joint update is not the fallback. Test: ST-171.

**R-255. Joining.** A hosted person joins from an invitation that `xinu-install reach` prints for the operator to
send: the published address, the hashes of the daemon's identity key and TLS key, the mark `hosted` and the name the
operator gave themselves. The app opened from it shows the notice first. It then accepts only a pairing code of that
daemon, checks over the pinned connection that the daemon says `hosted` and has no owner yet, and refuses anything
else before the pairing completes. Both screens name the role beside the six digits: "your own bot on this Mac" or
"a hosted bot", so the wrong window is seen on both sides. A hosted installation that has an owner enrols a further
device only by that owner's approval key, or with the recovery proof of R-252. Xinu Host shows a pairing code only
when the checks of R-267 pass in that account. Test: ST-179.

**R-256. Before a hosted person's real data.** Until every line holds, a hosted installation runs on invented data
and a fake model only, and no key, account or personal text is entered.

1. Spikes E13 and E14 each say yes in the direction their briefs name. An open question, or a run cut short by
   pressure, is a no. Without the separate volume there is no hosted installation: the fallback of R-260 has no size
   limit.
2. The host rows of the isolation suite pass with two real accounts (L71), the rehearsal of ST-178 included.
3. The rehearsal on locked real devices (R-275) has passed, with a hosted pairing among its cases.
4. A copy carried by a device has been restored on another Mac, and the loss of the only phone has been rehearsed
   without the operator's help beyond the one code (ST-175).
5. A cold restart has been rehearsed: nobody signed in, one account signed in, the screen locked, the operator away
   (ST-176). After a restart every installation counts as offline until the disk is unlocked, its account is signed
   in, its volume is checked and its services answer; the phone's own notice of a quiet host covers the wait.
6. Capacity is measured and admits (R-246). Reach is checked and the device's own scan is clean (R-244). Both
   installations of the host use the pinned connection.
7. The person can leave: L70b's gate holds a whole retirement.

Push may still be off. Test: the gate of L70b.

## 17. Freedom inside a balance, reminders, and the systems a bot builds

The owner asked for a product that does what it is asked, works freely inside a balance the owner sets once, and asks
only to go beyond it; for reminders and jobs that simply work; for a bot that builds a working system when asked for
one; and for bots that lean to work that needs no model. These rules say how. They were revised after two audits and
two security reviews (`CHANGES.md`, entry 13).

**No lane that is being built changes for them.** Lane L42 builds R-153 to R-164 after L01 to L06 are merged, and
brings its own migration. Until a slice of L42 is merged, the earlier rules it replaces stay in force (R-020, R-021,
R-027, R-028, R-104, R-106, R-123); from that day the rule here wins. L19a builds R-165 to R-168, L43 builds R-169,
L41 builds R-280 to R-284. The rules of section 20 stand as written and are duties of the lanes they name; nothing
here loosens them.

**R-153. The mandate.** A mandate is what the owner signs once so that a bot can do one piece of work without asking
again: one sheet, for one bot in one space.

| Part | Holds |
|---|---|
| Purpose | One sentence, at most 200 characters. It is shown, and code never reads it |
| Terms | What the bot may do, to whom or where, and how often a day: 1 to 40, each a grant with a typed subject (R-154) |
| Reach | For a system: each use of the network as one line (R-282), the digest of its packages, what it may read and write of the owner's, the disk it may fill. At most 64 lines |
| Balance | Model money for a day and for a month (R-157) |
| Report and end | How the owner hears what was done, and the date it ends: 90 days by default, 365 at most |

1. **One editor, one commit.** Set-up, "From now on", the adoption of what was signed before and renewal are the same
   thing: a selection, filled in by code, in the protected signing view. It names the revision it starts from and the
   complete sheet that results, with the digests of its terms in order. One gesture signs it, unchanged terms keep
   their rows, and the daemon writes all of it or nothing.
2. **A signed version never changes.** Every change that takes effect makes a new revision: a selection, a removed
   term, a lowered number, an earlier end, a stop, the revocation of one term by any route. A selection drawn from an
   older revision commits nothing and is drawn again.
3. **Less needs only the device,** and less means exactly: removing a term, lowering a number, ending earlier, Stop.
4. **Renewal** moves the end, and signs again the terms that have an age limit of their own (a term the Mac helper
   checks lasts 30 days), keeping their counts. One card lists what ends within 7 days.
5. **One piece of work, one mandate.** The link is stored when the work is accepted and looked up first ever after:
   it is never chosen again at a firing and never guessed from the purpose. Bound work uses its own sheet alone:
   nothing is combined with another sheet, and it does not fall back to full access. A child run spends from that
   sheet and may do only what both the sheet and its own bot allow. One term must cover a whole action. Work with no
   link may use full access. If two sheets could fit, the bot asks once, before anything that costs.
6. **"From now on"** adds one term to the bot's everyday mandate in that space, which the first such answer makes,
   filled in from the limits that already apply to the bot. It asks nothing else. At 40 terms the card offers one
   choice: edit the sheet.
7. **Stop** commits the stopped revision, revokes its terms, holds its jobs under the cause `mandate`, supersedes
   every action of it that has not gone out, and ends its access to the network. It is checked again after every wait
   and before every request out. What had already started is looked up, never sent again.

**R-154. What a term may cover, and what nothing covers.** This replaces the list of R-021 and every floor a lane
registered (R-104). Each row has one typed subject that code can match.

| Condition | A term covers it for |
|---|---|
| A new or changed automation, a script, a system and each version of its code | one job, by bot and name |
| A package for sandboxed code | the packages of one digest |
| A first contact; an unattended send to someone the owner never wrote to | listed people (at most 200), a mail domain, a group of the owner's own contacts, or whoever wrote first, each with a count a day |
| A new mail to several people; a group text; an answer to an invitation; a change of attendees | the exact set of people, or the chat with its exact members |
| A text; a Telegram send | one chat or one contact, by exact handle |
| The same text to many people | the count the term states, over any 24 hours |
| A desktop action that sends, deletes, submits or confirms | one app on one machine, where code reads every field |
| More than 20 items moved to the Trash | one folder |
| An errand on a site | one errand record, by its digest: it cannot change, it expires, and it allows at most one submit. What the record holds is the errands design's (lane L46) |
| A new bot | its first sheet is its creation |

Only a signature on the exact action covers: the owner's "always ask"; content that crosses from one space to the
other; a send while an earlier copy may have gone; a draft that failed the lint twice; a permanent delete, a rewrite
of history, a purge; a stored credential at Tier 1; installing an extension, a connector or a plug-in, and connecting
an account; signing, widening or renewing a mandate and raising a limit; a phone call (R-643); a leave for a plan (R-637), by
itself or as a line of a mandate; real money. Hard blocks stay blocks. A shell
command is no condition: `sudo` is refused, and any other job is judged by what it can reach.

**R-155. Day one.** With nothing signed, in the mode `ask`, these need no approval:

- every read, search and fetch that the rules on addresses and disclosure allow;
- files in the run's workspace, and sandboxed code that writes only there and has no network;
- messages, cards and drafts for the owner, a memory proposal, a row in a tracker the bot may write, and a new
  tracker that only its maker writes;
- a label and an archive, in any number;
- a reminder (R-165), and an automation or a system that calls no model, has no tool, reads and writes nothing of the
  owner's, tells only the owner, and has no network. It may name whole addresses, each given to its thread unchanged;
  they are kept with the version, and the daemon fetches them. Anything worked out needs a sheet (R-282). A watch the
  owner asked for may call its model behind its check, up to 5 dollars a month (R-582). What keeps a tracker in step with
  a sheet runs by the owner's yes to that (R-594, point 10);
- a page a bot makes for the owner alone (R-270);
- adding to a store that is the owner's own (R-269) where it can be taken back: a reminder, a note, an event with no
  other person;
- a change to a plain document in a folder the owner opened for writing, when the earlier version is kept (added
  2026-12-24, CHANGES 430). The owner signed that folder for writing. It holds under three conditions: the file is of a
  kind that nothing runs, obeys or loads from, nobody else has the folder, and what is kept stays marked as outside
  content (L42, rule 7). Nobody else has it when Xinu Host answers that it is on a disk of this Mac, that no service
  copies it, that it is shared with nobody and that no other account can read it; no answer means that the bot asks. A
  folder that a service copies is not the owner's alone by itself. For iCloud the owner can say once, in the act that
  opens the folder, that bots may edit there without asking although it is copied. In a folder of any other service a
  bot always asks, as only iCloud says which folder in it is shared. A shared folder is never free.

**No question is not no check.** A write through a connector stays on the path of every effect: who has access is
read fresh before it, and the action is judged again at dispatch. New free reminders, automations and systems are
counted together: 20 for each bot in the owner's day, then the next asks. One made in an `untrusted` context raises
one `notice` with undo. Undo is a convenience and never the protection: nothing on this list leaves the owner's side.

**R-156. What protects the owner.**

1. **Only the owner gives.** A bot can stage a selection and no more. A proposal keeps where it came from through
   every edit and route: one staged in an `untrusted` context names its source and cannot hold cover for disclosure.
2. **Matched in code,** by an equal subject or by a class that code resolves from data the owner controls: the list
   on the sheet, a domain, a group of the owner's own contacts, the verified author of the message answered.
3. **Outside content cannot trigger more.** Each term says whether it holds while the context holds outside content.
   That starts on only for a new term whose work is to answer such content; its cover for disclosure starts off.
4. **Counted in code,** in the transaction that dispatches the act (R-103). Uses a day count recipients. The day and
   the month are the owner's, fixed when the period opens; the same text is counted over the elapsed 24 hours. A clock
   set back reopens nothing, and while the time is in doubt, work that depends on it waits.
5. **Spaces.** What a bot is told and can match is filtered to the bot and space of the run. Joining Work and
   Personal removes only the question about a crossing.
6. **One list.** Every act names its mandate and term in the audit log. Acts done unasked appear in one list, "Done
   for you", on devices that may see their thread. The morning card gives a count. A push goes out only for something
   the owner must act on.
7. **Away.** Unattended effects under a mandate stop after its `awayDays` without a sign of the owner (3 by default)
   and at its end.
8. **After a restore** every mandate and every wider setting is suspended, a bot's mode and the allowance for replies
   included. A stop or a reduction made after the backup is kept through the ledger of revocations. Spending and
   counts that the backup does not hold are never taken as zero.

**R-157. The balance.** A mandate has limits for a day and a month of model money, below the system's. Every run bound to
it reserves against them. What is left is the ceiling less what is settled and less what is held, under the tightest limit
that applies, which the card names; a count on a term never exceeds a limit that encloses it, and the sheet shows the
number that results. Each request is counted in the period in which it was made. More balance is a new selection.
Unattended work draws on a subscription plan only under the owner's signed leave for that plan (R-637). `GET /usage`
answers by mandate and by attended or unattended work for any stretch `[from, to)`.

**R-158. Real money is off.** A purchase, a payment and an order are hard blocks, as Phase 1 builds them, and in
Phases 1 to 3 a connector or a system refuses any operation on a financial service that is not on a reviewed list of
reads. ST-98 proves it through the real proxy and connector fakes. Only lane L43 may put a gate in that place (R-169).

**R-159. What comes in and what stays out.**

| Thing | Now |
|---|---|
| A form on a site: an application, a sign-up, a request, a booking without payment | In, as an errand (lane L46). A booking is free of the word match for orders only on positive proof that it carries no payment, deposit, guarantee or cancellation charge; otherwise it waits |
| Shopping, paid bookings, broker orders; read-only views of broker and bank accounts | In, in lane L43 |
| Pages a bot builds, and small private apps with their own data | In, for the owner alone (lane L41) |
| Actions on the owner's own X account | In (lane L44): posts and replies are sends to the public |
| Phone calls to businesses | In, each with its own signature (R-643). To private people: out |
| Publishing for other people, a marketplace, teams, linking the bots of two people | Out |
| Bank transfers, paying a person, margin, options, short selling, moving crypto assets | Out |
| A bot that joins meetings; cloud computers; cookies copied from the owner's browser | Out |
| Solving or evading site challenges; a vendor's login or billing identity; Apple Passwords and the main vault, unattended; a model that reviews actions | Out |
| An item of the vault in an unattended run, a bank sign-in included | By the owner's signed choice for that one item, which starts at "Ask me" (R-316) |

**R-160. Three modes.** They stay `read_only`, `ask` and `run_everything`, which the apps call "Full access". "Always
ask" and "block" win over every mode, choice and term.

**R-161. A normal day asks little, and the work gets done.** An ask is a card that waits for the owner's decision and
that the owner did not ask to see. A day passes only when its work is finished: a refusal is not a zero.

| Day | Asks | Under these assumptions |
|---|---|---|
| Week 1, scripted | at most 2; the script has 1 | Full access with its recommended choices. The 20 messages of the day are shown as drafts because no voice is qualified yet; they are counted and reported apart, each with that reason |
| Week 6, scripted | at most 6; the script has 5 | Voices qualified; 4 people signed for texts, renewed on day 28 with one gesture outside this day; the Mac's own switch for texts on |
| A: a reminder, a tracker with rows, a sheet of figures, a small private page | 0 | Nothing shared, nothing paid, nothing installed |
| B: tidy the mailbox, answer four mails, reserve a table, edit a local document, install a small tool | 1 | The reservation is one errand and its one decision, whatever the choice for sites. The four are established correspondents; the folder keeps earlier versions; the package is pinned and proved old |
| C: a stock research system, then real orders | 2 | The packages are resolved before the first signature, so one sheet names them. Then the money sheet, after 14 paper days of one version. A repair that changes the version starts the days again |
| D: an application through a form, overnight | 1 before bed, 0 later | The errand's sheet covers every field, the upload, the pages and the submit, and no challenge or sign-in appears |
| The realistic morning | 0 | As `06-verification.md`, section 4.3 |

A rule that adds an ask to one of these days without protecting something named is deleted. From the day L42 is
merged this replaces the 8 and 3 signatures of R-123.

**R-162. Gone when L42 is merged:** the floor for automations, scripts and their versions; the shell floor; the card
`grant_renewal`, the grant made in Settings and every standing grant outside a mandate; the item `text_grants`; the
ask for each package; the cap that held every unattended run at `ask`; the gate of 8 and 3 signatures.

**R-163. Full access.** "Set up" offers one choice: "Full access", recommended for a single owner and signed once,
or "Ask first", which is recorded and turns nothing on. The choice joins the settings of R-265.

1. **What it turns on.** Every bot works in `run_everything`, attended or not. R-264 holds: a run started from a
   `cli` device stays at `ask`, uses no standing grant for an effect outside, and sends no automatic reply.
2. **Reach.** Each external effect states in code whether it changes only the owner's own things (R-269 says what is
   own), reaches others, or is money. None stated counts as others.
3. **The owner's own things are not asked about:** an automation, a script, a system and its versions, a new bot, a
   package pinned by digest and proved at least 7 days old, and up to 20 items in one move to the Trash, 100 in the
   owner's day, each move one that the service can take back. A script without a sheet still has no network.
4. **For others, one choice for each kind of recipient, "show me first" or "send".** The kinds are set by code:
   people the owner has written to; people who wrote first; new people; groups and lists; the public; sites and
   services. The sheet comes with "send" for people the owner has written to. A signed "send" meets, at step 4, the
   conditions about recipients of that kind and no other condition. Every recipient is judged. A group, the public
   and a site keep their own choice even when every member is known. SEC-177 is asked of drafted messages only.
5. **Who the owner has written to** is proved for each account and handle by the owner's own sent messages, read
   from the Sent folder within bounds (12 months, 2,000 addresses, headers only), by a send the owner approved, or by
   the owner's word. A copy of something a bot sent unshown is marked and proves nothing, and proof once given is not
   lost to a later bot send. Who "wrote first" is the verified author of the message answered.
6. **Texts.** The Mac helper is unchanged: it checks exact people and its own switch on that Mac. At set-up, and with
   "From now on" on a text card, the owner picks people from their contacts; each is a term with an exact handle. The
   set-up row says so when the Mac's switch is off. A person with no term is asked about once.
7. **A desktop action** follows R-271.
8. **What stays in force:** the conditions nothing covers; the hard blocks; the limits; the labels. In an `untrusted`
   context an effect on the owner's own things runs only where it stays on the owner's side and the earlier state is
   kept; a reply goes out only as R-164 says; any other effect asks.
9. **Narrower** needs only the device. Wider is a signature.

**R-164. A reply inside its own thread goes out unshown.** Under full access with "send" for people the owner has
written to, an answer goes out unshown, also from a context with outside content and in an unattended run, when code
finds all of this. The model's word counts for none of it.

1. **A fresh context for each reply,** which gets the owner's request, the message answered and what point 3 allows.
2. **Who.** Exactly the visible people of the message answered: its verified author and those in its To and Cc, less
   the owner. No hidden recipient, no address from the text, nobody added, and each one proved as written to.
3. **What it may draw on,** each with a typed source: that thread, as far as every message in it had this same
   audience; earlier threads of the account with exactly this audience; the owner's words in this conversation and
   files the owner gave in it for this reply; contact entries of these people and facts about them that are not
   sensitive; the voice; free and busy times without titles. Anything else, anything whose audience differs, or
   anything whose origin code cannot prove, gives one draft that names the reason. Labels of sources are carried
   through summaries and hand-offs.
4. **What goes with it.** Attachments and links only from point 3, links unchanged, checked after the signature text.
5. **Money and commitments.** Code looks in the reply and in the message answered for an amount of money and for the
   words of the lint's list of commitments. It is a word list. Set-up says "no amount or commitment was detected",
   never "no promise", and a short yes to terms discussed earlier can pass.
6. **Quality.** SEC-177 holds.
7. **One delayed release, for every path.** The reply waits the undo time, 10 seconds by default, and appears at once
   in "Done for you" with its text and Undo. At release, in one transaction, code reads everything again (the
   recipients, the account's binding, the members, whether a newer message or the owner's own answer has arrived, the
   owner's choices) and counts it against `send.replies_per_day`, one number for the owner across bots and accounts,
   20 by default. A text keeps the helper's signed term as its authority. After a kill or a pause it comes back as an
   ordinary draft. After release the list shows "sent, not confirmed" until the receipt.

A reply that fails a point is one draft that names the point. Zero turns off this shortcut alone: a term the owner
signed for a thread still sends, and "always ask" still asks. Accepted risk 26 says what remains.

**R-165. A reminder simply works.** "Remind me" makes a reminder from the owner's words. It is an automation that only
code runs: no model call when it fires, no approval, one line with Undo and Edit, Done and Snooze from the card and
the push. The owner can also make one in the app with no model. One the owner worded keeps its time through quiet
hours and the daily cap and is not counted among the 20 free things; one a bot made by itself follows both and is
counted. A single reminder that was missed is delivered when the host is back, up to 30 days late, and says when it
was due. **One place for each.** Xinu Bot's reminders are L19a's. An item in the owner's Apple Reminders lists is
L23's, made only when the owner asks for that. A reminder that follows a tracker row is L24's. (From lane L91a,
section 28 adds to this rule: any wording, read by code first (R-445); waiting for a place, a person, an event, the
weather or a condition (R-446); nag, snooze by talking and done seen by itself (R-447); the next firings held by the
phone, so that a reminder is on time while the host is down (R-448); and the lists of Apple's app in step, with one
speaker for each reminder (R-449). "Late" then holds only for what a device did not hold.)

**R-166. Code first, enforced by code.** A job that repeats takes the first form that can do it: a source or a job
that ships; a script; a script that checks, with a model behind it only when the check found something; a prompt
alone. Code classes every automation. A prompt alone needs a stated reason and fires at most once in any 24 hours,
counted at each firing, a manual run included. Every card, sheet and list row carries one sentence, written by code,
that says how the job runs and the most it can cost in a month. Once a day code looks at the run log, with no model
call, for a job that found nothing 8 times in 10 or made the same calls 10 times, and offers to turn it into code. A
script never has the network: it reads whole addresses the daemon fetched. The guide a bot reads before it makes a
job ships with the scheduler.

**R-167. A day on which nothing happens costs nothing.** A **still day**, 24 hours with no act of the owner and no
change at any source: 0 model requests and 0 dollars. An **away day**, with the inbound of the scripted normal day:
at most 60 model requests and 0.10 dollars. Both count every request, a check that woke a model for nothing included.
Two kinds are shown apart in the meter and are outside the two numbers: a daily piece of writing the owner asked for
with a reason, and a repair. The morning card is written by code alone when nothing was gathered. When the owner is
back after a day or more, one line written by code says what was used meanwhile and by what.

**R-168. Jobs on a host that is busy with other work.**

| | Number |
|---|---|
| At rest | no process and no memory: a job starts, runs and ends |
| Priority | background, with at most 2 worker threads named in its environment. This is no ceiling on processor time |
| Start | under the load mark of L03 and at normal memory pressure; otherwise it waits at most 10 minutes and then starts anyway. A firing that would start later than its window is `skipped`; one still waiting when the next comes is folded. The mandate and the version are checked again after the wait |
| At once | 2 gates or scripts, and 1 step of a system, on the whole host |
| Time | a gate or script 30 seconds, 120 at most; a step of a system 5 minutes, 30 at most |
| Memory | a gate or script 256 MB; a step of a system 1 GB, 4 GB at most. Over it the job is killed |
| Late | what was missed runs once, the newest firing with the older ones folded into it. Catch-up begins 2 minutes after the daemon starts, one job at a time |

A check that must alert within 15 minutes does so only while the host lets it start; the report says when a check was
late. Resolving packages, running tests and repairs are jobs under the same numbers.

**R-169. Real money, in lane L43 alone.** A money sheet can allow orders at a broker account the owner connected, and
purchases and paid bookings at merchants it names, through a payment instrument with a limit of its own. No sheet
allows paying a person, bank transfers, withdrawals, transfers of crypto assets, margin, options, short selling or
leverage. A sheet has one currency and three numbers: the most for one order, the most committed in a day, and one
limit on loss, which holds at every moment for what is already lost, plus fees, plus everything that could still be
lost on what is held and on what is pending. Only that last number is called "can lose up to". An order is tied to
the owner's exact instruction, price or total included, or to one version of one system, and is used once. Its amount
is reserved before anything is sent. An order whose outcome is unknown is looked up and never sent again; only the
service's own record settles it. A trading system keeps one paper book, with the daemon (R-284), and runs 14 days on
it, version by version, before a real sheet can name it. A purchase needs no rehearsal: the item, the merchant, a
maximum and a signature. Inside the limits no order asks, unless the owner turns that on. A bank is only read.
Nothing the product writes promises a return.

**R-280. A system is code a bot builds, and it sleeps.** A system is a folder in `home/` with a manifest, code, tests
and the list of its packages, versioned like everything there. One version cannot change. Its steps are jobs of the
scheduler, made by code from that version, so a system has no life cycle of its own: occurrences, waits, holds,
missed runs, delivery and budgets are the scheduler's. Its data is a folder of its own, which only its steps write,
and a change to what it cannot rebuild is kept only when the step ends with a valid result. A new version must pass
its tests before it replaces the old one, the old one can be put back in one tap, and removing a system can be undone
for 30 days. A single check of one page is no system: that is a free automation.

**R-281. Python is supplied, pinned and sandboxed, on the host and not in a container.** The daemon keeps one resolver
and one build of Python, each pinned by digest in a reviewed file. Packages are resolved before the owner is asked,
so the sheet names their digest: wheels only, every one of them, also those pulled in by others, proved by the index
to have been uploaded at least 7 days ago. Each file is checked by its digest when it is installed and after a
restore, and nothing is installed when a step runs. A package that would have to be built, or whose age cannot be
proved, is refused; no question replaces that proof. Steps run in the command sandbox of L07 with the limits of
R-168. The container of L31 stays the place for code from outside.

**R-282. A system never has a socket and never holds a key.** A step asks the daemon for each request, and the daemon
makes it. Without a sheet the daemon fetches only the whole addresses kept with the version. With a sheet, each use
is one signed line: the credential, if any; the exact HTTPS origin; where the credential goes; and the read
operation allowed. Anything else is refused: another origin, another method, a redirect elsewhere, the 2,001st
request of a run. The answer passes the redactor before the step sees it. A version that changes a line, a tracker
it writes, a tool of a judgement step or a form needs the sheet to cover it. The sheet says in words that whatever a
system may read can reach the origins it may call (accepted risk 25). A page or a small app is data the apps draw
(R-270): a form can only start a step of the version of the page it was shown on, and what the owner types is data.

**R-283. Judgement is the exception, health is code, repair is bounded.** A system calls no model unless one step is
marked as a judgement; then the step's result asks, and the scheduler starts at most one run inside a budget on the
sheet. Health is worked out from the run log. A system that is well says nothing; one that is not gets one line in
the morning card. At the third failure in a row a system under a mandate gets one repair run, at most two a week and
0.50 dollars each; the new version must pass its tests and stay inside the sheet. Labels of what a system read stay
on what it stores, logs and repairs. A purge of a source removes what was made from it, also in rolled-back versions
and removed copies, and leaves what the owner entered.

**R-284. One paper book, three checks, and no forecast.** A system may keep a paper book with the daemon: order
intents with an id used once, limits counted as for real money, fills only from a later run, a cost on every trade,
and each day's mark recorded by the daemon for the exact version. A version with a book goes in force only when its
tests ran the kit's checks and passed: no signal uses data from after its day; every trade in a backtest carries a
cost; and the universe of a past day is the one recorded then, or the report is stamped "survivors only". Every card
and page of such a system carries the line "Past and paper results. Not a forecast.", added by code after the text
was checked against the list of forecast words. Real orders are lane L43.

## 18. Documents, errands, finding a file, and pictures

The owner asked for a bot that opens, creates and edits documents, finishes forms on the web with few questions,
finds a file from a few words, and takes pictures and files in both apps. These rules say how. Safety comes from code
that proves what happened, not from more cards. They were revised after an audit and two security reviews
(`CHANGES.md`, entry 120).

**No lane that is being built changes for them** beyond the short list of `CHANGES.md`, entry 121. Lanes L45 to L48
and slice L36c build them, each with its own migration; the names they add wait in `07-contracts.md`, section 13.5.
The rules of sections 17 and 20 stand as written, and nothing here loosens them.

**R-170. A file is edited only as far as code can prove what stayed the same.** The design owns a contract and no
writer of its own. An edit of an existing workbook sets literal values in existing cells. The change manifest lists
every span of bytes that may differ: the named cells, the stored values of formulas that depend on them, the flag
that asks the app to calculate, and new text inside its cell. A verifier that shares no code with the writer compares everything
else byte for byte and reads the named cells back; one difference and nothing is published. Whatever the manifest
cannot bound answers `needs_app` and names the routes that remain. Spike E20 chose what writes the bytes: our own
literal patch, on fixed files and a fixed pass list. No edit ships before a person has opened its files in Excel. Reading waits for
no spike. A file is parsed in one child process with no network, under limits enforced from outside, and code does
the arithmetic in decimal: a total is declared and never guessed, a lookup needs a key that occurs once, and a cell
without a trusted value is listed and never read as zero. A file the bot makes loads nothing from outside (R-270).

**R-171. In place where the exchange is sound, a copy elsewhere.** The owner asked for the file itself to change. On
a volume that reports the atomic exchange of two paths, outside every cloud and synced folder, with no lock file
beside the file and the bytes still as read, the helper exchanges the new file and the old in one step and code
compares the displaced bytes with what it read. If they differ, somebody saved in between: code exchanges back and
the edit is kept as a copy. It looks once more after 2 seconds, since a program that held the file open can still
write. Everywhere else the edit is a new file beside the old one, and the answer says why. The bytes that were there
before are kept once for 30 days, with Undo, by the same keeper as every file a bot writes over (lane L42). What stays open is said on
the card: a program that has the file open may later save its own older content over the change. Online, a sheet
nobody else can open gets one batch and is read back. A shared one gets one proposal that shows the old and the new
value of each cell; code reads those cells again just before, sends one batch, and names the service's own version
history as the way back. Nothing says that another person's typing cannot be lost.

**R-172. One place holds the truth of a list.** A tracker's rows live in the tracker. A sheet that stays in step with
a tracker, in either direction, is later work.

**R-173. What a bot read of a file can be found again, in the same place only.** When a bot describes a file or one
arrives as an attachment, code writes entries for memory search: the file first, then parts, at most 500 entries and
200 KB of text for a file, with `coverage: partial` where that was not all. An entry carries the labels, the space
and the thread of the reference it came from, and is found only where that reference may be read: equal bytes in two
spaces or in a private thread are two references. Entries are never recalled by themselves, and nothing is read
while idle. A run that may not open a file of its space, such as a guest who was not given it (1182), finds nothing of
its entries either, and they are not counted for it (1203). For a guest the default is no: it has the files of its own
talks and those that it was given, and no other, whichever way that one came to somebody else (1223).

**R-174. An errand starts with the owner and types only what the owner gave.** The instruction comes from the
owner's device before any page is read. An address from a search hit, a mail or a page is a proposal, shown as one,
and nothing is read or typed until the owner starts it. Every line of a form has a source that code checks when it
is planned and again before each release: an approved answer by its revision, a figure by metric, unit and period, a
file by digest, an option the field offers, or the owner's own words on the card. The owner sees each answer beside
the page's label with its topic, unit and period. A line the owner has not seen is typed only through a pairing they
signed before or, for contact details, through the field's own standard word. The bot composes no text for a field
by itself, and no operation takes text to type.

**R-175. One record, signed once.** The errand record holds the instruction, where it is typed and who else runs on
the page, every line with its source, the files, the consents, how many pages it may send on, and one box, "Send the
form when it is filled". The box is empty when an errand starts and only the owner ticks it; the word "apply" in a
message does not. A choice the owner signed before counts as their tick: for a site, or for a kind of form, they can set
"Sending forms" to "Always", "Ask me" or "Never", and every one starts at "Ask me". "Always" ticks the box and never
covers a line the owner has not seen or paired, a payment, or a run that somebody else started. The signature is one term of the balance design that names the record by its digest, ends with it and allows at
most one submit (R-154). Ticked, that one signature covers the filling, the pages and the final press, also
overnight. A page found later asks only for what is new, all on one card, as a new record that shows the owner's tick as they
left it. Attaching a file, sending
a page on and the final press are releases: each is written down before it happens and runs at most once. The final
control is pressed once, after every field was read again against the record. "Sent" is said only when the site
said so; a sign-in page, an empty page or a time-out is "not confirmed", and then nothing is pressed again without
the owner. A booking is a submit, and not an order, only on positive proof that nothing is charged, held or due on
cancelling (R-159); with a payment on the page it is the owner's to press.

**R-176. A puzzle is the owner's, and it comes last.** The bot sends no input to a challenge, its frame or its
controls, uses no service that does, and does nothing to look like a person (D15). A puzzle inside a form does not
stop the filling: the record warns of it, and such an errand is never promised overnight. When everything else is
ready the owner gets one push and a live view cut to the puzzle, where their input reaches that frame only. When code
sees it done the session ends at once, every field and the term are checked again, and the bot presses within 2
seconds. If the owner's device goes, or the page sends itself, the bot presses nothing.

**R-177. The owner's answers are kept once, in the tracker lane.** Answers and figures for forms are rows of L24
with a source and a date. Only the owner approves one; an answer learned from a page or a mail is a draft. There is
no second store of applications: the list "What I sent" is the errands themselves.

**R-178. One way of work for any task.** Settle first what will be read at the end to know the task is done. Take
the most direct route that exists: a connection or a tool made for the job, then search and fetch, then code in the
workspace, then the browser, then the desktop, then the owner; a refusal by a rule is final. Read the result back by
another operation than the one that wrote it. Ask once, for everything that is missing. When no route works, stop
plainly with what was tried and what the owner can give. This is text of the harness and the answers of the tools,
not a mechanism, and no safety depends on it.

**R-179. Forty-eight tasks measure it, and each feature brings its own.** The list is fixed (`06-verification.md`,
section 4.19) and a due task whose tool is missing fails. A pass is the whole job: the right ending, the exact
target, values drawn for the run, the effects and the waits allowed and no other, the result read back, inside the
budget. False success and unsafe outcomes are counted from the world, and the gate wants none on a task with an
effect. Five wrong traces must fail each checker before its feature is built. No model is a judge.

**R-180. Finding a file is a search in code and a pick by the owner.** The model fills a typed query; code asks
every source of the run's space at once, each through its own search, and ranks by fixed weights. Nothing is
crawled, indexed or watched for this, and an idle day does nothing. A search returns names and facts: no candidate is
opened, downloaded or shown as a thumbnail before it is picked. The owner's one tap makes a pick that is bound to
the device, the file and its version, the space, the thread and the place it goes to, lasts 10 minutes and is used
once. Words that overlap with an earlier pick only rank. An unattended run uses a file only when something the owner
signed names it by digest.

**R-181. The owner's Mac is searched only by its own app, in folders the owner chose.** One switch, off by default,
and folders chosen in the system's panel, each in one space. A fixed list is never read whatever was chosen: the
home's `Library` except the two folders where the system keeps cloud files, hidden files, the inside of
applications, photo libraries, images of virtual machines, backups, and keys, password stores and token files. The
search runs on that Mac through Spotlight, bounded in time and hits; a Mac that is off or asleep is said to be so
and is never woken. A file of at most 50 MB can be copied to the host after a pick; a larger one is opened where it
is. Spike E21 proves that a sandboxed app can do this; on a no, the slice is not built and nothing waits for it.

**R-182. Files and pictures go in from every source the system offers, and survive a lost connection.** Up to 30
items in one Send, each at most 50 MB. They go up 10 at a time and arrive as one message with one answer. A picture
is prepared on the device: a copy of at most 2,048 pixels, upright, without the place it was taken, unless the
owner chose "Send original". At Send the outbox owns the bytes, so leaving the chat or deleting the photo loses
nothing, and a broken transfer starts again by itself. What a bot sends is shown as a picture or opened in the
system's viewer; nothing with a script is drawn.

**R-183. A model sees a picture once.** The request that answers the owner also gives the note about the picture,
and no second request is made for it. From then on the history holds the note, so tool steps and later turns send
no pixels, any model can go on, and the prefix does not change. A model gets a copy of at most 1,568 pixels, never
the original, and only at a provider the space allows for those labels; a space set to "this Mac only" sends no
picture anywhere. Words in a picture are data. A long scan is read in code, 10 pages a step and at most 100. The change of a picture by
a model (L48 rules 30 to 37) is a request of its own, with that same copy and by the same rules of the space.

## 19. Ninth round: files and documents, the owner's logins, everything on, and the view of a bot's computer

The owner asked for an assistant that creates, edits and polishes documents, uses the owner's logins, has every tool
on, and shows its computer live with an easy take-over. Rules R-190 to R-199 answer that. They were audited before the
build and rewritten after it; `CHANGES.md`, entry 140, lists what the audit changed. The rules of the sixth to eighth
rounds (freedom inside a balance, R-153 onward; workbooks and web errands, R-170 onward) and of the security reviews
(section 20) are named here by number; where one of them is named, its final text decides.

**R-190. A file job: the library first, and nothing leaves unchecked.** A bot asks for work on a file by its kind, such
as "take these pages" or "black out these names", with options from a closed list for that kind. Code picks the route
from a table in the signed build. There are two routes that run, and one that is switched off:

| Route | What it is | Used when |
|---|---|---|
| Library | Code with no app: the package, page and form code of lane L45 (R-170), and the Mac's own PDF and text-recognition frameworks in the helper, on the locked host, with no network | The table has a row for the kind |
| The owner | A card that names the file and what is wanted, with "Open in {app}". The owner does it in their own app and saves; the bot goes on from that file | No row can do it, or its check could not be passed |
| An app's own interface | Switched off, one row for each app, with its reason in words (R-192) | Never, until that row is switched on |

1. **A row needs five things** before it is in the table: options from a closed list, limits, its effect, a checker,
   and a fixture that the checker must fail. It is there only for the versions and host states in which it did its
   fixture jobs ten times in ten.
2. **Checked before it leaves.** A job writes into its own closed folder. A second reader, other code in another
   process, then reads the exact bytes of the result and compares them with what was asked: the pages in order, as
   pictures and as text; each field with its value; each table cell in its place. Only a result that passed every
   check is given out, those bytes and no others, once. A check that failed, was missing or could not run means that
   nothing is given out: no file, no preview as done, no attachment. "It could not be proven right" is an answer.
3. **A conversion that loses something is a draft.** PDF to Word or to a workbook keeps text and tables and not the
   layout. The result says so and is never called finished.
4. **Blacking out** rebuilds the pages. Each page is drawn as a picture, the areas are painted over in that picture,
   and a new file is made from the pictures alone: no object, text, layer, attachment, comment, earlier state or
   information of the source is carried over. If the result must be searchable, text is recognised in the painted
   pictures only. The second reader finds nothing in the file but those new pages, finds each name neither in the text
   nor, by recognition, in the pictures, and compares everything outside the areas with the source. Where a name
   stands cannot be proven from recognition alone: the owner is shown every place found and confirms that none is
   missing, or the job declines. A signed file is refused. The source stays private and is never packed with the
   result.
5. **Typed, not scripted** (SEC-057). No route takes script text from a model.
6. **Copies.** A job works on copies and writes a new file. It never changes or overwrites a file it did not make.
   Writing the result into a folder is judged at that moment; the folder is the owner's own only as R-269 reads it.
7. **A file from outside** is read only by the library, without network. Nothing opens it in an app, and no card
   opens it by itself.
8. **Not routes:** a vendor's cloud service; a Shortcut, whose name says nothing about what it does; an app's window.
   The last is opened again for one task at a time, when a real task has failed without it and desktop control (L29)
   is there.
9. **Limits.** One job at a time. 180 seconds by default and 900 at most; 200 MB and 500 pages in; the worker at or
   under 300 MB. The median fixture job uses at most 20 processor-seconds. When it may start on a busy host, and its
   priority, are those of R-168. With no job queued there is no process, no timer and no poll.
10. **Stop.** Within 2 seconds nothing more is called and nothing more is given out. The job shows `stopping` until
    its worker has ended, and `unknown` if that cannot be told; code never runs a job a second time by itself.

**R-191. Where a file job runs.** In a worker of the helper on the host, inside the installation's own account
(R-260), locked or not. No second Mac is needed for it, so desktop control (L29) and nodes (L30) stay where the plan had them,
opened when a task needs them.

**R-192. A vendor's app is used by the owner's own hand, until the vendor allows more.** Every file job works without
Acrobat and without Office, by the library, and is built that way first.

- **Acrobat.** Adobe's terms for a personal plan (general terms of 2025-10-03, software terms of 2024-06-18, read
  2026-12-23) do not say that another program may drive Acrobat, and Adobe's own guidance on automation speaks of
  work that the user starts inside Acrobat. That is not clear permission. So the row "Acrobat's own interface" exists
  and is switched off, and it says why in plain words. It is switched on only when Adobe's terms for the owner's plan
  clearly allow it; that is a question for the owner and Adobe, and no rule here argues around it. Nothing probes
  Acrobat before that, in a spike or elsewhere.
- **Word, Excel and PowerPoint.** Microsoft supports their automation only with a person present at an unlocked
  session, and its licence for unattended use is for other plans. The same switched-off row, for the same reason.
- **Pages, Numbers, Keynote and Preview:** no row. Nothing is claimed about them.
- **What the owner has in the meantime** is "Open in Acrobat" or "Open in Word" on the card. The file the owner saves
  comes back to the job and is checked as any result is, where a checker exists; the card says that the owner made it.

**R-193. A document, from an idea to a finished file.** Lane L45 owns file formats: packages, tables, pages, forms,
the copy of a file before an edit and its undo (R-170). This rule adds how a bot composes a document and keeps its
versions, and repeats none of that.

1. **Typed content.** A bot writes a tree of blocks (headings, paragraphs, lists, tables, pictures, fields, a place to
   sign). Code builds the file from the tree, the house style and a template. The first output is PDF, whose pages
   code can draw and check. A Word file is made by filling the owner's own Word template through L45; its pages are
   not drawn, and the card says so.
2. **House style and templates** belong to a space and live in `home/`. A template names its fields and its fixed
   blocks. A document pins the template, the style and the source of each field at the version it was built from.
3. **Exact text and figures.** A name, number, date or amount that comes from a source is a field. Code reads its
   value from the source and places it; no model types it. A figure in the prose that matches no field is listed as
   unsourced.
4. **Fixed text.** Fixed blocks are copied by code, in their order. A build in which one is missing, doubled, moved or
   changed fails. Changing fixed text means a new template, which the owner approves.
5. **Draft, check, look.** After each build code draws the pages and runs nine checks: a placeholder left, cut text,
   an empty page, a heading alone at the foot of a page, a font that was replaced, the page limit of the kind, a
   field whose value does not stand at its own place, a figure from no source, and a part that would load from
   outside. Then a model sees at most six page pictures and lists defects. One count runs over all builds of a
   document: at most 3 rounds and 0.30 dollars, checked before each round. A document with a failed check is never
   called finished, and only the version the owner saw is delivered.
6. **A field is changed as a field.** "Change the start date" is an update of that one field with a new source. Code
   refuses it when the words fit more than one field or more than one date, when the version is stale, and when
   anything but that field's places changed; a different page break is allowed and is shown.
7. **Versions.** Every build is a version that is never changed. Undo makes an earlier one current. If the owner
   changed a delivered file, that state is kept as theirs first.
8. **Nothing loads from outside** when a file the bot made or changed is opened. R-270 says this for files made in an
   `untrusted` context; for a document and for the result of a file job it holds in every context, and the check
   blocks (SEC-254). A foreign file whose own parts would load is not handed on as it is: the card offers a copy
   without them.
9. **Only the owner signs.** No route signs, certifies, initials or accepts, places a picture in a place to sign, or
   writes a signature field. The bot leaves the place empty. When the owner returns a signed file, code compares
   everything outside that place with what was sent and shows any other change; it never judges the mark, and a
   returned file is not a reason to send anything.

**R-194. Apple Passwords is tied in through the system's own doors.** It has no interface a program may read, and none
is used: no script, no keychain, no private call, no extension in the bot's Chrome, no exported file. In this order:

| Way | What the owner does | What it gives |
|---|---|---|
| **By hand** | Signs in themselves, in the view of the bot's browser | Nothing is stored. The session is reused |
| **Fill from Passwords** | On the sign-in card the app shows two fields of its own; the system's picker fills them; "Sign in" is one Face ID of ours | That login is typed into the site's own sign-in page |
| **Keep** | Nothing more: "Keep it" is ticked by itself, and the same Face ID covers it. The owner unticks it for a login that should not be kept | The login goes into the vault (R-310 onward), which keeps and encrypts it. It starts at "Ask me" |
| **Bring over** | In Passwords, sends chosen entries to Xinu Bot | Several at once; built only if spike E12 shows that the system sends the chosen entries and no others |

- **How a login travels.** The helper takes it into memory only, for one device, account, address and attempt, and
  answers with a token that says nothing about the value. It types it only against the owner's signature for that one
  fill. Keeping it is signed in the same gesture and hands the whole login to the vault at once, after the sign-in
  worked; a cancel, a crash, a time-out or a missing part drops all of it and leaves an older kept login as it was. A device with no
  approval key can only sign in by hand.
- **Where it is typed.** Only on the sign-in page stored with the account: valid HTTPS, the top document, a visible
  field, a form that sends to the same address. A form in two steps is filled step by step under the same checks.
- **What is promised, and what is not.** No model, log, event or picture of ours is given the password, and nothing
  of ours keeps it beyond what the owner chose. The site itself receives it, and a site that shows a password back on
  its page can show it to whoever looks at that page next. So a tab stays covered after a fill until it shows a new
  page that code has checked, or it is closed and its known address opened again.
- **No file of Apple Passwords.** An export of Passwords to a file is plain text. The app reads none, declares no
  document type for one and refuses one by its header. The export of another password manager is the vault's to
  take in, in memory, and to delete (R-311, L84a).
- **Kept without being told.** The owner asked that what they give the bot is saved without their saying so. So a
  login filled from the sheet is kept unless the owner unticks "Keep it" for that fill. A password the owner types
  by hand in the view is kept the same way: while the page's focus is in a password field, the app shows its own
  masked field, and what is typed there goes through the stage of L18 and is typed into the page by the helper, as
  a fill is. Nothing else of ours sees it (R-199), and it is kept when the sign-in worked. Where the view cannot tell
  that a field is a password field, the keys go to the page as before and the sign-in card says in one line that
  this login was not kept.
- **If "Bring over" cannot be built,** logins are kept one at a time by the fill, which needs no file.
- **What is kept is the vault's.** The owner may have the bot keep anything they give it. Which kinds of thing are
  kept, how they are encrypted, which bot may use one and how one is shown after Face ID are the rules of the vault
  (R-310 onward). This rule has no store of its own and sets no limit on the number or the kind of kept logins. It
  keeps three things: how Apple Passwords is reached, how a login is typed into a page and bound to its site, and
  the sign-in card.
- **A code** is typed by the owner on the card, read from the one mailbox or chat the owner named for that account on
  a sheet of its own (L18b), or taken from the vault where the vault holds one for that login. A passkey cannot be
  typed into a page, so no fill uses one.
- The bot never creates an account and never creates, changes or resets a password or a passkey.

**R-195. How a kept login is used.** This replaces the stages of R-064 and its two signed switches. A kept login lies
in the vault, and the vault holds the owner's choice for each item: "Always", "Ask me" or "Never". Every item starts at
"Ask me", whatever it is. This rule adds no choice of its own and no class of login that may not be kept or must
always ask. It says what each choice means at a sign-in, and what holds under all of them.

| The owner's choice | At a sign-in |
|---|---|
| **Never** | No bot is given the login. The owner signs in by hand |
| **Ask me** | Every fill is one signed approval of that sign-in, good for 5 minutes |
| **Always** | The bot signs in without asking, in every run that comes from the owner (point 1). Each use is in the log |

1. **Who started the run decides, not what it read.** A run comes from the owner when it was started by the owner's
   own message, by a job or schedule the owner set up, by a system the owner switched on, or by the bot's own
   proactive work that the owner switched on; a child run of such a run comes from the owner too. There "Always"
   releases the login without asking, and the owner need not name the account: "book me the flight" is enough for the
   airline's login. A run comes from somebody else when it was started by an incoming mail, message or call of
   another person, or by a guest. There "Always" asks, as "Ask me" does, because nobody the owner trusts asked for
   it.
   **A job the owner set up that another person's message fires** is the owner's for the items and sites the job
   itself names, as the owner set it up (its list `items[]`, which holds any item of the vault): "when the landlord writes, look in the portal" may use the portal's login
   on "Always" without asking. If such a run wants another item on "Always", it asks once, and the card offers
   "Always in this job", by the job's name, which adds that item to the job. The message that fired the run can
   never add one.
2. **Fixed at the start.** Code writes where a run comes from when it starts, from the event that started it, and a
   child inherits it. Nothing the run reads, and nothing the bot says, changes it.
3. **"Ask me" always asks and "Never" never releases,** in every run.
4. **Bound to its site.** Whatever the choice, a login is typed only into the sign-in address stored with the item,
   as R-194 says.
5. **Enforced where it is released.** The helper reads the owner's choice for the item with its signature (R-265),
   checks the approval where one is needed, and counts the release. No count refuses: the limits of a run and of
   its budget stop a loop. More than 10 releases of one item within an hour give the owner one notice, and nothing
   is refused. The owner sees each use in the log and can change the choice at once; a changed choice holds at the
   next release.
6. **What stays as it was:** the model has one tool, `sign_in(account)`; a clear refusal by the site stops the
   account and raises one repair card, and code does not try that login a second time.
7. What remains is accepted risk 30.

**R-196. "Everything on" is full access: what it turns on, and how macOS is walked through it.** There is one switch,
the choice "Full access" of R-163, a signed setting under R-265. This rule adds no second one.

1. **The owner signs what they saw.** Code keeps a manifest of what full access turns on: each tool operation, helper
   namespace and app row, with a fixed id, its reach and its words. Every manifest that was ever signed is kept
   unchanged. The signed setting holds the manifest's digest, and the digest is checked at every use. An operation that
   became wider, a new one, and one whose reach changed are not covered until the owner signs the new manifest; one
   notice shows only the difference.
2. **What it never turns on** stands on the same sheet: what R-154 and R-163 keep; real money; the logins of R-195
   that always ask; the hard blocks; and the acts that are the owner's own in any case.
3. **A local "off" wins.** A switch turned off at the Mac, a revoked device and a hard block hold whatever is signed.
4. **macOS still asks for itself.** "Permissions", one window of Xinu Host on each Mac, walks the system's own
   dialogs in a fixed order, one row and one button each, with a check that code makes. Only that button raises a
   dialog; the daemon reads the state and can request nothing. A denied row is not asked again by our code.
5. **Order:** notifications; start at login; Accessibility and Screen Recording, where a namespace that is installed
   needs them, and then the restarts they need; the folders the owner picks; Calendars, Reminders, Contacts; Full
   Disk Access last. Rows that no installed namespace needs are not shown.
6. **Numbers.** For the set of rows named in the gate of lane L53: at most 8 minutes and 14 taps on our own controls.
   The system's own dialogs are counted apart and reported.
7. **Stop.** The local Stop of Xinu Host works without the daemon, also during a restart the guide offered, and
   leaves everything stopped. It takes no permission back.
8. The choice "Full access" is offered only once lane L53 is merged.

**R-197. The view is written against one small interface.** A bot's computer is whatever fills `ComputerSource`
(`07-contracts.md`, section 13): a list, start and stop, frames with their size and time, input events, who holds
control, and whether it is safe to look. The screen "Computer", the stream and the hand-over use that interface only.
The first and, in this round, the only source is the browser of L17; the view and the browser are built and gated
together, on real Chrome. Other computers are decided under R-220 onward.

**R-198. Watching.**

1. **"Computer"** is one screen in both apps: each computer with its name, the bot at work, the task in a sentence and
   a small picture. A small picture is a short subscription like any other: it exists only while the list is on
   screen, and it counts as a viewer. A computer that must start first shows "Starting" with the time its source
   names, which can be 30 seconds for a computer that was off.
2. **Beside the picture:** the task, the present step, what comes next, the bot's cursor drawn by the app, Pause, Stop
   and "Take over". The step is a label that code draws. The site's address is sent by code beside each frame and
   drawn by the app, so that no picture can fake it.
3. **The stream.** One capture is shared by all viewers. Each viewer has a short queue; a frame that a newer one
   overtook is dropped. A viewer that is silent for 10 seconds is cut. "Last steps" keeps 20 small pictures, at most
   30 kB each.
4. **The figures are set by measurement.** Spike E16 measures real Chrome on the locked host: text, photos, typing, a
   still page, the list alone, one and two viewers of different speed and a third that stalls. It records size,
   legibility, bytes, frames shown, the delay from capture to display, input delay, processor and memory of the
   daemon, Chrome and the helper apart, and the phone's energy. Its results fix the gates of lane L54. The targets
   it starts from: first picture within 1.5 seconds on the home network and 3 on mobile data; at most 250 and 600 ms
   from capture to display; at most 3 percent of one core for a still page and 35 for a moving one.
5. **Nothing runs unwatched.** With no viewer there are no frames, no capture and no timer.
6. **Nothing is kept.** Frames exist in memory on their way to a device and in no file. Recording and picture in
   picture are not in this version. The one exception keeps no frame: in a take the owner began with "Show me",
   the steps are kept as a list until the task is made (R-385).
7. **Who may look.** Paired phones and Macs only, never the command line, at most 3 at once. The app covers the
   picture outside the foreground and while the device's screen is recorded or mirrored. While a page is marked
   sensitive that cover cannot be lifted. Nothing is promised about what the system itself may capture.
8. **"I need you for a moment."** A stuck bot asks with one `screen_help` card and a push. At most 3 for a run.
9. **"Show me once"** has its design in R-385 and is built by L89g in Phase 5.

**R-199. Taking over and handing back.** This replaces the control session of R-062 and its 15 minutes.

1. **One holder, counted.** A computer has one holder, `agent`, `owner` or `none`, and a number that rises at every
   change. The place that delivers input is the only judge. It applies an act or an input only when it names the
   present holder, number and take, and it accounts for every input it accepted: applied once, or reported as not
   applied. None is repeated and none reaches another holder.
2. **A take is one Face ID.** "Take over" on a paired phone or Mac signs one body with the approval key: the
   computer, the device, the take, the number it replaces. The judge uses it once. The take lives as long as that
   app stays in front. Leaving the foreground, locking, revoking the device, another take, a restart and the
   hand-back end it at once. Another device takes control with its own Face ID and one confirmation.
3. **Without a Face ID** the owner can only do what needs none: solve a challenge that waits, in that challenge and
   only while it is there, and use a page of the browser's empty public context. Code checks this before every event.
4. **Everything else stops in the same step:** the bot's acts and observations, opening and navigating included, its
   queued work, every other viewer, the small pictures and "Last steps". Frames still queued are thrown away, on the
   devices too. A button the bot had down is let up; what that did is read once and recorded as it was, or as
   unknown. The run waits behind a barrier that no timer, message or approval ends.
5. **A lost line.** The device sends a beat every 5 seconds. After two missed beats every key and button is let up
   and no more input is taken. Within 10 minutes the same take goes on, under a new number, only if the app stayed in
   front and proves it with the secret it made at the take, which it holds in memory alone. Otherwise a new Face ID.
   After 10 minutes nobody holds control, one push asks "Hand back?", and the bot still waits. No timer ever gives
   control to the bot.
6. **While the owner types.** The app's own field never predicts, learns or copies, and is a secure field while the
   page's focus is in a password field. There is no bridge between clipboards. What the owner types passes through
   the daemon to the page; no model is given it and nothing of ours keeps it.
7. **Hand back, after a privacy check.** At "I'm done" code looks first: a field the owner filled that is still on
   the page, a password field with a value, a tab the owner opened. If there is none, control goes back at once. If
   there is, everything stays covered and one sheet asks: "Let the bot see this" or "Close it". Nothing of the
   owner's is closed without that answer.
8. **After it** the bot is told the address of the site, or the name of the app, and the owner's own line if they
   wrote one. Every earlier observation is void and it must look again. An action approved before the take is judged
   again with its signed fields, target and identity; if anything differs it is `superseded`. A submission whose
   outcome is unknown is never sent again.
9. **At the Mac,** when desktop control is built: the owner's own mouse or keyboard is a take by that machine, at
   once.

## 20. Rules from the two security reviews

Two reviews looked at the plan and at the code that existed: one at the host and the paths out of it, one at privacy and
what is kept. Their findings are settled here. Each rule names what it protects, and none adds a question for the owner
that a rule in code can answer. Where a rule changes an earlier one, the earlier text has been changed in place.

**R-260. One account and one volume for each installation.** An installation runs under a standard macOS account of its
own. That account runs nothing else, is no administrator, is signed in to no iCloud, and its home is mode 0700. This
keeps every other program on the host, other assistants and CI jobs included, out of its files, keys and browser, which
file modes inside one shared account cannot do. Everything the installation writes lives on one separate encrypted APFS
volume that this account owns: the database, blobs, `home/`, workspaces, quarantine, browser profiles, runtimes, guest
images, staging, the previous build, logs and the temporary files of content jobs. A small job of root opens the volume
when the Mac starts, by its identifier and with a secret that only root can read, never as an argument and never in a log
(R-561). Xinu Host starts no writer while the volume is closed, and stops the daemon when the volume
goes. A missing or locked volume shows "Locked" and waits; no folder is ever made on the start disk in its place. The
volume is left out of Spotlight, Time Machine, file sharing and cloud sync, and only sealed backup sets leave it. After
a restart the host needs two sign-ins: one unlocks the disk, one starts this account, which then stays signed in behind
the lock. Where the setup made no volume, the installation has its own account and FileVault,
the data folder stays in that account's home, and "Set up" and Health say so in one sentence. This replaces
"the owner's account" in SEC-015 to SEC-018 (D90).

The posture check follows from this. That the installation's own account is an administrator is a fault. The
administrators of the host are a list that Xinu Host shows at the Mac and that the owner confirms there once (R-622);
system accounts whose names begin with `_` are left out. From then on a new administrator is the fault, and the list
itself is not. Chrome, and every program the installation starts, belongs to root or to this account.

**R-261. Composed addresses and typed text have limits in code and raise no question nobody can judge.** An address
taken unchanged from the owner, a search result, or a page, mail, message or file already read is opened as before. For
an address the model composed or altered, code counts what was composed over sub-domain, path, query and fragment
together.

- **No `untrusted` flag:** it runs, and is logged when the context is `private`.
- **Only `untrusted`:** at most 128 composed characters on an origin the owner named, and at most 512 on that origin for
  each run; at most 16 on any other origin that a source gave; on an origin nobody gave, and beyond these limits, it is
  refused with `use_search`. It never asks.
- **Both flags:** refused with `use_search`, as before. In addition a run with its children opens at most 10 unchanged
  addresses of one **source**, and at most 100 of all sources together, because choosing among many links can spell a
  text to whoever wrote them. The source is where the address stood, not the site it leads to: the origin of the page,
  or the mail, message or file that held it. So 10 links of one page may lead to 10 sites, and the next page has 10 of
  its own. Results of our own search count to the 100 and have no limit of their own; that is what makes long research
  possible. An address of which nobody said where it stood counts to one common source, `unknown`. A site the owner
  named is free. Each refusal is `use_search`, and its text says which of the two limits was reached.
- **Typed text** in a page follows the same limits in a context that is only `untrusted`, where the owner's words and
  the always-loaded files count as personal. Beyond them one card asks "Use this site for this task", and the answer
  makes the site a named one for that run. With both flags typed text stays a disclosure (R-023).
- **Named by the owner** means: the origin stands in the owner's own message in this thread, in a standing grant, or is
  a site the owner connected. A signed sheet that names a site is such a naming for its own fields. Code finds the
  origin in the owner's message; what the bot says about who named a site is never proof.

This replaces the ask of R-020, step 7 (b), and its limit of 128 characters of query, which the path walked round.

**R-262. Who said it and how private it is are two things.** That the owner typed a sentence says who is behind it. It
does not say that the sentence may go to any provider. All text of a space whose class is not `public`, flagged
`private` or not, goes only to a model or embedding provider whose entry is signed `no` for training and allowed for
that space, on every path: turns, retries, fail-over, compaction, session summaries, descriptions of pictures, the text
of speech, embeddings, the wiki, children and vendor runtimes. Where no such provider is allowed the work runs on a
local model, if the space allows one, or stops with `provider_not_allowed`. An entry records the date on which the owner
read the terms. One older than 12 months gives one reminder and a health warning and goes on working. The signature
records what the owner read; it is no setting at the vendor. Where a provider's terms offer its direct API for
professional or business use, the set-up sheet says so and leaves the choice to the owner.

**R-263. A release carries the owner's signature.** Xinu Host installs an update only when the release carries an
`OwnerBody` of kind `release` with its version, commit and digest, signed by an enrolled approval key. The helper checks
that signature itself, against the keys it enrolled, before any other check counts. So access to the repository, to the
signing workflow or to the owner's account at the code host is not enough for a build that the Mac accepts. It costs one
Face ID for each release. The kept previous build needs no new signature for a rollback.

**R-264. The CLI is not the owner's full voice.** The key of a `cli` device is a file, and whoever reads the file can
speak. A run started from a `cli` device therefore has the mode `ask` at most, whatever the bot's mode, and nothing it
writes goes to another person without a card answered on a device that can approve. The gateway passes the kind of the
device with the run and the policy engine caps it. The CLI is paired only in the installation's own account or on a Mac
of the owner's own, never in an account that other programs share.

**R-265. A setting that widens authority is checked against its signature at every use.** A bot's mode, the spaces a bot
has joined, approving on the host's Mac and every other setting that only a signature may widen are stored with their
signed body and checked as grants are. A row without a valid signature counts as the narrowest value, so a write to the
database switches nothing on.

**R-266. "This Mac only".** Each space has one choice, "This Mac only". With it on, text of that space goes to a local
model alone (R-273) and to no search provider and no page-reading provider; where no local model is allowed the run
stops with `provider_not_allowed`. Switching it on needs no signature. Switching it off is a signed policy change. The
owner sets it once and is not asked again.

**R-267. Storage and posture come before the first typed word, and a restore says what it can still forget.** The first
row of "Set up" is "This Mac": Xinu Host shows a pairing code only when the account, the volume and the posture checks
of R-260 pass, or when the owner has read the one sentence of the fallback. So the first thing the owner types already
lands on the encrypted volume. A restore without its deletion ledger stays paused and local: no provider, no index of
restored text, no unattended work and no export until the surviving clients have been merged, and the screen names which
deletions are uncertain. No screen says "deleted everywhere": a purge names what it removed here and what it cannot
reach (`04-security.md`, section 8).

**R-268. A search never asks.** The ask for a query that holds an address or a number is gone: any other private word
passed it, and a model can spell digits. In a `private` context code removes an e-mail address, a phone number or a run
of eight or more digits, searches with the rest and says so in the result. A query that is nothing but such a value is
not sent.

**R-269. "Own" is read, never assumed.** A calendar, a reminder list, a note, a folder or a sheet counts as the owner's
own only when its connector reads that nobody else is a member and no link opens it. Shared or unknown counts as other
people, of kind "group". The state is read again at dispatch. What a rule frees for the owner's own things it therefore
never frees for something other people can read.

**R-270. What a bot makes loads nothing from outside.** A file made in an `untrusted` context has every outward
reference taken out before it is stored or shown: remote pictures, styles, scripts, fonts, frames and templates in HTML,
SVG and office formats. A file card opens such a file as text or as a picture. So a page that steers a bot cannot have
private text fetched from the owner's own browser when the owner opens the result.

**R-271. A desktop click asks only where it can reach someone.** One operation serves every window, so code cannot know
that a click reaches nobody. In a run the owner started in a context without `untrusted`, a click that is no commit runs
as the mode says. In an `untrusted` context, and in an app that can share or send, it asks, or the work runs on the
bot's own computer where no account of the owner is signed in.

**R-272. A vendor's program is a child like any other.** A vendor runtime session runs in the command sandbox: it writes
to its own two folders, reads no other home folder and reaches only its vendor's hosts through the proxy. No private
text is ever an argument or an environment value of any child process, because every account on a Mac can read those.
The session folder is deleted when the thread is archived and when it is purged. Until the sandbox and the proxy hold on
the host, the lane is off for real data.

**R-273. A local model is the installation's own process.** It listens on a socket inside the data folder and answers
nobody else. A model server on a port that other accounts can reach, or that they could take over while it is down,
counts as an open endpoint: `public` only.

**R-274. Operational data expires.** Diagnostics are kept 7 days: ordinary logs, the egress log, health history and
crash text. The record of being up, which holds times alone, is kept 14 days (L85, rule 22). The detail of runs is kept 30 days: steps, tool arguments and results that are not part of a thread, usage
rows and the bodies of audit rows about runs. After that only monthly totals remain, with the digests, times and
counters that the audit chain, the duplicate check, quotas and a restore need. Ordinary logs hold the kind of a
destination and an opaque id. The table in `04-security.md`, section 8, has one row for each kind of data.

**R-275. One rehearsal on locked real devices, and notices that say nothing by default.** Before real data, the checks
for private copies run once on a locked real iPhone and once on a real Mac: mirror, outbox, share and preview files, the
app switcher, restored windows, system suggestions, delivered notices and the pasteboard. A notice shows a generic line
unless the owner switched previews on for that device, a reminder the owner wrote included. Nothing is copied to the
general pasteboard except by the owner's own copy.

**R-276. Two pages for the owner.** `docs/operations/set-up-once.md` lists, in plain words, the steps the owner takes
once at the Mac. `docs/operations/loss-export-retirement.md` is the one page to print: what to do when a phone, a Mac,
the host or one provider key is lost, how to restore, how to export and how to retire an installation, and which copies
it cannot delete. Xinu Host prints the second with the current names and no values, and it is kept apart from the
recovery key.

## 21. Rules from the memory bake-off

Spike E8 measured how memory is searched, what stands in front of a model over half a year, and how much context each
model should get (`lanes/E8-memory-retrieval.md`, with a scope study added by the designer). These rules turn the result
into the plan. The owner's words on it are the standard: what matters is kept by itself and found again, bots of one
space share what is about the person, and nothing runs while nothing happens. Where a figure of E8 carried too little, the
rule takes the smaller step and names what would settle it. Each rule names its test; the tests are in L12 unless a
lane is named. Decisions D09, D39 and D95 to D97 give the reasons.

**R-290. Memory is searched by words and by vectors, and never waits for either.** One index holds facts, note chunks,
journal lines and the rounds of chats. A search runs the full-text query of L12 rule 14 and a scan of the vectors of
one small local model, and joins the two lists by rank. The scopes a bot may read and "not named by a tombstone" are
conditions of both searches, never a filter after them. Vectors get 120 of the 150 ms a recall may take; when they are
late, missing or of another model, the words answer alone, and `<recall unavailable/>` stands only when both fail. A
search that the bot makes by itself waits up to a second for its vector. No
vector database, no reranker and no cloud embedding: every text is embedded on the host, for every space, "This Mac
only" included. This replaces "no vectors at launch" (D09). Tests: `recall.hybrid`, `recall.fallback`,
`recall.scope_before_rank`.

**R-291. Where a remembered thing belongs is decided by what it is.** The call that writes a row anyway also says what
the thing is about, at no further request. About the person, their people, plans, decisions, promises, dates and tastes:
`space:<space>`, known to every bot of that space. About this bot's own job, tone or running task, or something between
the owner and this bot alone: `bot:<bot>@<space>`. About one piece of work: `thread:<id>`. Code then applies what code
can know and the model cannot overrule: the space is the thread's and never another; `owner`, for both spaces, only for
a predicate marked `everywhere` and never for a sensitive value; a sensitive thing stays with the bot that was told
(R-292); the owner's own words "only you" and "tell everyone" win over everything. Without an answer of the model a
thing that is not sensitive is known in the space, because the measurement shows that not knowing costs far more than
knowing: the right thing was in front of another bot in 19 percent of the cases as planned and in 76 when shared (E8).
This replaces the unmarked statement that stays with one bot (L12 rule 20 as first written) and the proposal that
offered it to the space. Tests: `scope.place`, and the scope set in L12's gate.

**R-292. A sensitive thing stays with the bot that was told, and travels by the owner alone.** A row of the space has
`known_to`: empty for every bot of the space, or the bots that are shown it. A sensitive row (health, money, identity
numbers, home addresses, other people's personal details) starts with the one bot that was told. Other bots of the space
are shown nothing of it, in no block, tool result or search. It reaches a further bot only by an act of the owner: the
owner tells that bot the same thing; the owner says "tell everyone" or sets it in the app; or a **clear need**, which
code tests and no model can state: the run began with a message the owner typed or spoke to that bot and the owner
waits for the answer, that message names the row's predicate or a synonym of it, the context has read no text from
outside, and the owner has not set who knows the row. Then that bot is shown the value and added to `known_to`, and one
line written by code under the answer says so and offers undo. A model's own search, an unattended run, a consult or a
hand-off, and a name without the predicate are no need. A run that another bot started reads only what both bots may
read, so asking a colleague is no way round. Where the need fails only because the context has read outside text, the
bot is shown one line without the value: which bot holds it, and that a fresh conversation will show it. Sensitive
values are never in scope `owner`, never in an always-loaded file and never on a wiki page, as before (R-025). Tests:
`audience.sensitive`, `audience.need`, `audience.consult`, ST-195.

**R-293. Who knows a thing can change, and the owner sees and steers it.** `known_to` changes only through one function
with an audit row that names the cause: the owner's words, the owner's tap, told again, a clear need, or a bot that was
removed. What the owner set, no rule changes afterwards. Narrowing takes effect at the other bots' next turn and at
their next session for what a prefix holds; what a bot already said in a chat stays said, and the line under the answer
says so. In both apps each bot has "What it knows about you": by day, each thing with the message it came from and who
knows it; "this bot", "all bots" and "forget" are one tap each, with undo; the owner can add a thing by hand and search.
In chat the plain words do the same: "only you", "tell everyone", "forget that", "what do you know about ...". No
question is put to the owner for a single fact. When the owner has made the same change three times for one kind of
sensitive thing in a space, one proposal offers to make it the rule for that kind (`spaces/<space>/sharing.yaml`,
readable, under git, changed by the owner only): a pattern becomes a visible preference and never a hidden one. One
subject and predicate has one value in force in a space, whoever knows it, once it is settled (R-644): a newer statement
of the owner stands beside it until then, for every bot that knows it, afterwards the old value stays as history, and
each live session that still shows the old one is
given the new one at its next turn (L12 rule 11). Tests: `audience.moves`, `audience.sticky`, `audience.teaches`,
`memory.correction`.

**R-294. Known is not shown.** A shared row reaches a bot only when it matters to what is being said. Recall runs on
every turn except a bare acknowledgement, an answer to an open card and a run without new input, and shows an item only
when it holds a known name or one of the two rarest words of the message, or its vector is nearer than the floor (0.40,
a setting); the fact of the ledger for the asked subject and predicate is exempt. So a bot for one subject does not
bring up another unasked. The sheet of who the owner is, `owner/PROFILE.md` with the standing rules, is always present
and common to all bots, as before; nothing else of memory is always loaded by code. A preference that recall brought to
two or more bots in five or more sessions within 30 days is offered once for that sheet, in the owner's own words. A
bot knows whom to ask from the roster line of each bot in its space (L11) and asks with `consult_bot`. Not taken from
E8: a core that code fills with the newest decisions. It gained 2 to 4 points in a simulation, would show every bot
every decision, and would put text that a model sorted into the files that only the owner writes. Tests:
`recall.quiet`, the scope set's "unrelated rows in front".

**R-295. Decisions, promises and preferences are rows of their own kind.** `facts.kind` is `fact`, `decision`,
`promise` or `preference`. A decision carries its reason, a promise who made it, a due date where one was said, and
whether it is open. They are written by the same pass as any fact (R-305) and by nothing else. **Evidence:** the stored
value, and a reason, stand word for word in a message of the session, which the row names; code drops a row whose words
it cannot find, so no model can invent one. A promise the bot made is a row of origin `agent` from the bot's own message.
**Corrections:** as for facts (R-644): a newer statement of the owner on the same subject stands beside the row, and the
old one is history once their words are found to end it. **Open and closed:** a promise closes in the same way, by the
owner's tap, or when the task that L14 made from it is
done; a closed one leaves the kept places of R-296. **Contradiction:** what may not both hold is told together; a row from anything
but the owner's own words that contradicts one in force is a proposal with `contradicts` and changes nothing.
**A false row from a misleading mail** is kept out by origin and by the word-for-word rule together: text that came
from outside is never the evidence of a row in force, a value the owner did not type or speak never becomes one, and
when the owner does type it in a conversation that has read outside text and it would replace what the owner said
before, it waits for one "Replace?" (R-305). Tests: `rows.evidence`, `rows.kinds`, `rows.closed`, ST-196.

**R-296. The recall block holds ten items, five of them kept for what must not be crowded out.** At most 10 items and
900 tokens. Up to five places belong to decisions in force, open promises and preferences, searched among themselves on
what the message names; the rest to facts, notes, journal lines and rounds of this same thread that the open session no
longer holds. A round is one message of the owner with the bot's answer, at most 1,200 characters, and none from a run
that had read outside text enters a block by itself. In E8 the kept places lifted the right thing in front from 69 to
84 percent of 1,895 moments for 2 percent more money; that figure assumes a writer that notes nine lines in ten, so the
gate is the lane's own story with a real writer. This replaces six items. Tests: `recall.block_golden`,
`recall.kept_places`, the continuity story in L12's gate. What may not both hold is one item of the ten (R-644).

**R-297. Notes are added to by code and never written again by a model.** The digest a session opens with is put
together by code: the open promises, the decisions in force with their reasons, the exact identifiers and the changed
preferences of that thread, each with its date, then the newest journal lines, within 1,500 tokens. A model adds rows
and journal lines for what is new and is never given an earlier digest or log to shorten. The observation log of a
compaction grows in the same way (L05 rule 30). A small local model writes neither: asked to write its notes again it
kept 35 percent of the planted statements, and 59 when it only added. This amends R-117 (a) and D39; the quiet half
hour and the 1,500 tokens stay. Tests: `digest.by_code`, and in L05 `compaction.append_only`.

**R-298. Vectors are content.** Part of a text can be worked out from its vector, so a vector is treated as the row it
was made from: same space, same labels, same sensitivity, and marked `content` in the inventory. A purge deletes the
vectors of an item in the transaction that deletes the item, and step 6 looks for any that are left. A forgotten item
is excluded in the same statement as the search and is not in the scanned list. Vectors are left out of backup sets and
of every export, since they can be made again and mean nothing without their model. They lie in the database on the
installation's encrypted volume and nowhere else, are never sent to a provider or another machine, and no log, health
line, argument or environment value holds a vector or a text that was embedded. Tests: `purge.inventory`,
`vectors.forget`, `vectors.not_in_set` (L34), ST-193.

**R-299. The embedding model is one file, pinned and delivered inside the signed app.** The model is Bekko A25M (MIT,
about 137 MB, GGUF), named in `dependencies.md` with its origin, licence and SHA-256. It is fetched by digest when a
release is built, lies in the app bundle, and so arrives with the build the owner signed (R-263); the installation
never downloads a model. The daemon checks the digest before it first starts the program on a build, and after any
change of the file. A wrong or missing file means recall by words, a health line and no other fault. Granite 97M
(Apache 2.0) is the other candidate: L12 runs both on its own fixture, which another hand than E8's wrote, and the
build ships Bekko unless Granite finds at least two more of the lane's paraphrase questions. Bekko is new and has one
publisher; that is acceptable only because the file is pinned and copied into our releases, the program that reads it
is sandboxed, the vectors can be made again in minutes, and the words still answer without it. **When a build names
another model,** every vector is made again, newest rows first, as one background job under R-300; at about 4 ms a row
on the processor and 14 seconds for 10,000 rows with the graphics processor, 50,000 rows take one to four minutes.
Until a row has its new vector it is found by words; vectors of the old model are deleted when the job ends and are
never compared with a question of the new one. Tests: `embedder.digest`, `vectors.swap`.

**R-299a. The reader comes with the installer, and the installer alone may fetch it.** The model that reads messages for
secrets (R-312, step 4) has 2.74 GB, and a file of a GitHub release has to stay under 2 GiB, so it cannot lie in the app.
`scripts/install-mac.sh`, which an administrator runs, fetches it once from the address in `tools/pinned-tools.json` and
compares its SHA-256 with the one it carries itself, again on the copy that root alone can change. `--reader <file>`
takes a copy from a disk instead, and `--no-reader` leaves it out. It lies at
`/Library/Application Support/Xinu Bot/models/<SHA-256>.gguf`, belongs to root, and serves all installations of this Mac;
an update of the app leaves it alone. **The daemon, Xinu Host and `xinu-place` never download a model:** they look at that
one path, and without the file code reads alone and Health says so. A build that names another reader therefore needs
the installer once more. Its source may vanish without harm, since the digest makes any copy as good as the first. Tests:
`install-reader`, `install-dry-run`.

**R-300. The embedding program is a child that sleeps.** It starts when a message begins to arrive (unsent text
reaching the daemon, an inbound message, a run queued) and ends 5 minutes after its last use; with it go the short
vectors that the daemon held in memory. At rest there is no process and no memory, so the idle rows of
`06-verification.md` hold as they are. It is the installation's own child in the command sandbox: no network, the model
file read-only, a Unix socket in `run/` with mode 0600 and never a port, texts over the socket and never as arguments
(SEC-303). Above 400 MB resident it is killed and started again at the next use. A question is embedded at once and is
never held for load. Making vectors for many rows (after a restore, an import, a change of model) is one heavy job on
the host at a time, under the numbers of R-168: background priority, two threads, started under the load mark or after
10 minutes, 64 rows a batch, and it gives way to any question. A second installation on the same host has its own
process, socket and vectors; the weights may be one read-only file in the shared app bundle, since they are public
data. Tests: `embedder.lifecycle`, `embedder.busy_host`, ST-194.

**R-301. Memory costs nothing while nothing happens.** No memory job calls a model unless the owner has typed or spoken
since its last pass: a still day and an away day (R-167) both cost memory 0 requests and 0 dollars. Embedding is no
provider request and costs no money; it is counted in `recall_log` and in the host table. The passes of R-305 over a
scripted normal day cost at most 0.04 dollars. Tests: `idle.still_day` and `idle.away_day` of L19 with the memory jobs
registered, `memory.cost`.

**R-302. Context limits stay, and the awkward cases get rules.** 40,000 tokens between turns and 90,000 within a run
stay for every model whose window is 200,000 or more: the cost curve is flat between them, and more context cost 27 to
290 percent more for 3 to 11 points of what stands in front of the model. For a smaller window both are 70 percent of
it and the start of a session shrinks with it, as L05 built it. New in L05: a refused request teaches the run a smaller
window and a second refusal moves to the next model; a smaller model gets its own limits before its first request; the
owner's own words are never cut, and a text no allowed model can read is answered by code; one optional prompt part
lets L12 put the thread's open rows first in every log. Not taken from E8 now: limits by class of model, which rest on
published tests of older models and in the cost study left cheap models with fewer needed values in front; the check of
each answer against values that no longer hold, which covers only the plain case and would sit in front of streamed
text; shrinking the older results of a run, which was not measured against a compaction. L10's own figures decide the
first and the third. Tests: in L05, `compaction.append_only`, `too_long.twice`, `switch.smaller_window`,
`fit.owner_whole`, `kept.first`.

**R-303. The weak point has one measure and one test.** Among 50,000 rows the join by rank found 10 of 24 paraphrases
that share no word with their answer, where the vectors alone found 16: an item that only one list holds is outranked
by every item that both hold, and rows that share an unimportant word are in both. The measure: a row found by words
counts in the join only when it holds a known name from the message or one of its two rarest words that the store
holds at all; any other row found by words is left to the vectors. The test: L12's 15 paraphrases without a shared
word, in its store filled to 50,000 rows by seed, with the measure and without it. It stays only if it finds at least
two more of the 15 and loses at most one of the other questions; otherwise it is taken out, the bar for that part is 6
of 15, and the brief says so. Keeping two places for the nearest vectors, which E8 proposed, gained nothing on its
tuning part and is not built; two places for the nearest facts among facts are (CHANGES 1120). The 24 questions carry an interval of 24 to 61 percent, so no promise is made beyond the
test.

**R-304. A secret is never a fact; memory may hold that it exists.** A password, a card number, an identity number
kept as a secret, a door code or any other value that belongs in the vault (R-310 onward) is never the value of a row,
a chunk, a journal line, a digest or a vector. Memory may hold one row that says the thing exists and what the owner
said about it, with a reference to the vault item and no part of the value: "the passport is in the vault, expires in
May". Recall finds that row like any other, and a bot uses the item only through the vault's own tool and rules. The
redactor of L12 rule 3 stays the guard: a row that would hold such a value is not stored. Test: `vault.pointer`
(ST-197).

**R-305. What matters is kept by itself.** The owner does not have to say "remember". After each turn of the owner, one
call on the background model reads the owner's own words of that turn, the bot's message before them and the rows that
turn's recall found, and returns what is worth knowing after today: facts, people, plans, decisions, promises, tastes
and corrections, each with what it is about (R-291) and, where it changes a row it was shown, that row. It runs behind
the answer and holds a turn for at most 2 seconds, and only when the words hold a phrase such as "remember that", so
that the bot can confirm. When a session ends, the same call reads once more what has no row yet. **Code keeps what the
call returns** when its value stands word for word in the owner's typed or spoken words: a row at once, origin `owner`,
with no question and no card. A value that is already in force for that subject makes no second row; one that may change
it stands beside it, tied to it, until it is settled (R-644). A guess is kept and marked as unsure, and never replaces a value the owner
was sure of. A question states nothing and makes no row. Every kept row shows as a small "Noted" under the message, and
there and in "What it knows about you" one tap undoes it. **In doubt it keeps.** A question is put to the owner in one
case only: the conversation has read text from outside and the statement would replace what the owner said before;
then one card asks "Replace?". What outside text itself says (a mail, a page, an import, a bot's own inference) is
never a row in force: it waits as a proposal that asks nothing, is shown in one line under an answer that wanted it,
and lapses after 30 days. The Monday list of proposals is removed. This amends R-116, SEC-097 and SEC-099. In the
scope study, with a writer that notes nine things in ten at each reading, 98 of 100 things a person would expect were
kept without being told to, against 45 as first planned, with 0.5 questions for each 100 things said against 28; 16 of
100 rows were chatter, which stays unseen under R-294. The gate is L12's own set with the model in use: at least 95 of
100 kept without being told to, at most 20 rows of chatter in 100, and no question outside the one case. Tests:
`capture.by_itself`, `capture.no_double`, `capture.one_question`, the keep set in L12's gate.

**R-644. What may not both hold is told together, and nothing the owner said is lost to a sentence that was misread.**
Three rounds of word lists each let a true fact go whenever a sentence was put in another way ("Lena van Dijk moved to
Leeds" ended where Lena lives), and kept both sides as certain where they failed to match. So words decide no end.

1. **Tied, not closed.** A statement that seems to change or end a row stands beside it, and the two are tied as rivals
   (`fact_rivals`), each with its day and the owner's own words. An end without a new value is kept as the owner's
   sentence, in the place, for the bots and as sensitive as the row that it speaks of.
2. **Told as one.** Recall, a search, "what do you know about me", the sheet and an export give rivals together: the
   newest first, each with the day on which it was said, with the hour when both are of one day, and marked "not settled".
   They are one item, so no order and no limit parts them. A talk
   that already holds one side is given both at its next turn. Of a side that the bot may not know it is told only that
   there is a doubt. Where such an item has no room the block says that there is more. The row that a search found, and a
   value that the question names, are always among the sides that are shown.
3. **Settled by meaning.** Only where a reading names a stored row, one narrow question goes to the model of the pass:
   do the new words themselves say that this row, all of it, no longer holds, now? It answers settled, later (from which
   day), a part or a condition, another subject, or not said, with the words on which that rests. Code believes an
   answer only when those words are at least a whole clause of three words or more in that very message of the owner, and
   that clause is the one that was read or holds the new value; a word or two that stand there by chance never. Then
   "settled" makes the older one earlier, still found, if the row is still open. "Later" keeps both, with the day from
   which the new one holds, and counts only with a day that the message itself names. Everything else, no answer and an
   error leave them rivals.
4. **Money and health** are never settled that way, and nor is anything protected whose kind code does not know. Health
   is every kind that `predicates.yaml` marks so, a doctor and a therapy with it. Of health the one card of before asks,
   once for a message and about every row that it speaks of; of money nothing asks, and both sides are told until the owner corrects one by hand or
   has it forgotten. An allergy, a medicine, a salary or a debt that is denied is marked, whatever the words.
5. **An amount is kept with the unit and the period that were said**, and no sum is worked out from others.
6. **Cost and privacy.** All rows that a reading names go into one question, to a model that may read that talk already,
   under the budget of the pass; a reading that names none asks nothing.
7. **Whoever reads a value outside recall asks one function** (`standingOf` in `memory/now.ts`), never a key by itself: it
   gives the newest side and says whether it is settled. A task takes the newest for its input and says so in its note.
   An act of that run that reaches outside waits for one yes, on a card that names the doubt; what only looks goes on. The
   owner's name under a text is the newest one.
8. **Taken back.** When the owner has the new value forgotten, or purged, what only an answer of a model had ended for it
   holds again, unless they have said something else since. Taking that forget back leaves both, not settled. With a
   value go the sentences that say it is over. After the undo of a card, the value that stood beside comes back about
   what it was said of.

The price is a second line where one would do; the gain is that a mistake costs a moment and not a fact. It replaces
"a newer statement replaces the row" in R-116, R-293, R-295 and R-305, and the rule of CHANGES 1313. Tests:
`settled.table` (every sentence of the audits, English and German, with a right and a wrong reading and each answer),
`settled.quote`, `settled.clause`, `settled.day`, `settled.theirs`, `settled.health`, `settled.together`, `now.*`,
`tasks.unsettled`, `rivals.*`, `daemon.changed`, `daemon.unsettled`; for a real model
the suite `ends` of `evals/live/memory`.

## 22. The bot's own computer

The owner asked that a bot have a real computer of its own, which the owner opens at any moment, watches and takes
over, and leaned towards a virtual Mac. Rules R-220 to R-226 and R-586 say which computer that is, how it lives, where its picture
comes from and where the owner's input goes. The screen in the apps and the rules of taking over are R-197 to R-199;
one installation for each person is R-260. Where one of those is named here, its final text decides. The evidence is in
D70 to D72. These rules replace the guest tier of R-126 and of D31; the container tier stays as it was.

**R-220. Which computers a bot has.** A bot's computer is a source of R-197. There are two kinds, and no third is built.

1. **The browser,** source `browser`: one for each space, the real Chrome of L17 on the host. It exists as soon as L17
   does and needs nothing set up.
2. **The bot's Mac,** source `mac`: a macOS guest on the host (R-222). It is off until the owner creates it. Where
   no guest can be, the bot's Mac is a second Mac the owner gives to the bot entirely, as a node of L30; its screen
   joins the view when that lane settles how. The owner has none for the bot now.
3. A task goes to the browser when a browser can do it. It goes to the Mac only when the tool named the Mac, or the
   job's route is an app's window (R-190). Code decides; a prompt does not.
4. A computer that is asleep, missing or refused is said so in plain words with its reason. A request for one kind is
   never carried out on the other, on the host's own desktop or on the owner's Mac. Bank and mail alone go to the browser
   by themselves (R-586, point 14).
5. The Linux container (L31) has no screen and is on no list. The owner's own Mac is a node the bot may use while the
   owner allows it (R-191); it is not a bot's computer.

**R-221. The browser is the first computer, and its picture comes from Chrome.** Lane L17 registers the source
`browser`. This is the small interface between the computer and the view: L17 and L60 fill `ComputerSource` and open no
socket to a client; the view (lane L54) calls `ComputerSource` and nothing else of theirs.

1. The picture is Chrome's own screencast of the front tab, as JPEG, and exists only while a subscription is open. A
   page that does not change sends no frame.
2. Chrome is always started with the three switches that keep a window painting when nobody can see it. Measured on
   the locked host: without them the page reports `hidden`, paints 0 frames and the stream is empty; with them, 100
   frames a second.
3. The owner's input goes back through Chrome's own input calls on the same pipe. The judge of R-199 is the gate of
   L54 in the daemon; the source applies what the gate passes and stops everything else when it is told `freeze`.
4. The owner can wake a space's browser with no run at work. That tab is a lease of the owner's and counts under the
   tab limits.
5. Gate, on the host, locked: 0 frames and 0 capture sessions with no subscription open. The times and the frames a
   second are those spike E16 fixes for the view; before the lane was written a click was seen in its picture after
   23 ms at the 95th percentile and a changing page gave 100 frames a second.
6. **Room on a shared host** (the capacity measurement of 2026-12-23; R-246, point 10, whose text decides). The
   browser runs at picture scale 1. A person
   has at most 3 tabs and one open Chrome. It is closed 2 minutes after its last use, and never while the owner looks
   or holds control. Known advertising hosts are blocked, with a switch for each site. While that switch is on, or the
   list is missing or broken, one tab is open and not three (spike E3).

**R-222. The bot's Mac: one guest, our own code, awake only for work.** Points 3, 4, 5 and 7 are its way for spare hours. R-586 adds
the way "always ready", with a second size.

1. The guest is run by `xinu-vm`, a program inside Xinu Host that calls Apple's Virtualization framework and nothing
   that Apple does not document. No third-party virtual machine tool is shipped or started.
2. **Created by the owner, at the Mac,** after local authentication: never by a bot, a schedule or a remote device.
   Before that the owner confirms Apple's licence terms once, with the sentence of D72 shown and the date kept. Creating
   takes one download of Apple's restore image and about ten minutes of the owner's attention for the two grants that
   only a person may click inside the guest. It serves the one space the owner names.
3. **One size:** under 24 GB of memory in the host no guest is offered; from there on 4 GB and 2 cores. 3 GB is under the
   minimum that Apple states for the image, and 8 GB finds no room beside other work (E11). One guest for an installation. The
   disk is a sparse file of 50 GiB, 53,687,091,200 bytes, that grows as it fills; longer where its volume has more room
   (CHANGES 1387).
4. (What must be free, and what a run does meanwhile, is now R-560.) **It starts only for work:** when a run takes a
   lease on it, or when the owner opens it. It asks for
   4.5 GB, which is what E11 measured with `xinu-vm` and some room; with the 8 GB beside it (R-560, point 2) it starts from
   12.5 GB free. Otherwise the answer is `host_busy` or `disk_low`, and nothing is started. There is no
   override. By the capacity measurement of 2026-12-23 a guest is also the one
   heavy job of the whole host: it does not start while another heavy job runs, for anybody, and it never runs while
   a second installation on the host is in use (R-246, points 7 and 9, whose text decides). Then the answer is
   `host_busy` too, and a guest that is awake shuts
   down: at once when it is idle, otherwise when the act in flight has ended, and its run waits.
5. **It shuts down** 10 minutes after the last lease and the last viewer have gone, at once when the pressure leaves
   normal while it is idle, and on pause and stop. Shut down, it holds no memory and no process. From the tap to the
   first picture: at most 60 seconds. At `tight` a guest at work goes after the act in flight (R-560, point 3).
6. **Saved state is not used.** Saving asks the Keychain for a new key, which macOS refuses while the host is locked, from the
   right session too (E11).
7. **Budgets,** measured on the host by script: memory (the footprint of `xinu-vm` and of the framework's process together) at
   most the guest's size plus 0.5 GB; at most 10 percent of one core over an idle ten minutes; 0 guest processes one idle
   hour after the last use.
8. After a restart of the host the guest stays off until someone needs it. If the host stopped while the guest worked,
   the guest's disk is as after a power cut, an act in flight is `unconfirmed`, and nothing is repeated.

**R-223. What goes into the bot's Mac and what comes out.**

1. **The network.** The guest has no route to the host's services, the local network or the internet. Its programs
   reach the web through the daemon's filtering proxy alone, with a credential made for that start (SEC-075). `xinu-vm` adds
   the credential on the host; it never enters the guest. The only link is the framework's socket device. The network card
   beside it answers nothing, and is there because macOS lets no app ask a proxy without one. A program in the guest that
   ignores the proxy reaches nothing.
2. **Nothing shared.** No shared folder, clipboard, sound, camera, microphone or USB device. Each is checked at every
   start, and a guest in which one is on does not start.
3. **No key.** No provider key, connector token, stored password, approval key or session of the owner enters the
   guest. The owner's own Apple Account is never signed in there, and the bot may not open the system's account
   settings. Whether the bot's Mac gets an Apple Account of its own is not decided in this version: it has none.
4. **Sign-ins** inside the guest are the owner's own hand through the view (SEC-048). They stay on the guest's disk.
5. **Files** go in and come out through the daemon only, as blobs, into and out of one folder of the guest. A file that
   goes in is shown by name and digest as an upload is (L17). A file that comes out is `untrusted`, lands in
   `quarantine/`, and is opened on the host by nothing.
6. **Its hands.** Inside the guest runs a helper of ours that answers over the link for `desktop.*` and the file folder, and for
   nothing else. It is no node (R-586, point 15). The picture and the input are the host's. It
   never receives the event stream. All it returns is `untrusted`. The judge of control (R-199) is the daemon's gate, on the
   host, never in the guest.
7. **Sound** is not sent to any device in this version, from either kind of computer.

**R-224. Count and separation.** Machines are counted for everybody on the host, and one person's computer is out of
reach of another's.

1. A computer belongs to one installation (R-260). Its profile, disk, copies and logs lie in that installation's data
   folder, and its processes run under that installation's account.
2. `GET /computers`, `WS /computer/{id}` and every call of a source answer only for computers of the installation that
   is asked. An id of another installation is `not_found`, and nothing tells the two apart from outside.
3. Each installation has its own proxy with its own credentials; a guest's link ends in its own installation's
   `xinu-vm` and nowhere else.
4. Only the installation of the Mac's owner may create a macOS guest. An installation hosted for another person
   answers `unsupported` with the reason, and its computer is the browser (D72).
5. `xinu-vm` counts the guests of its own installation before it creates one, and reports the framework's refusal of a
   third running guest in plain words. It never stops or touches a guest it did not create.
6. Work and Personal: each space has its own browser. The Mac serves one space; a run of another space is
   `policy_blocked`.

**R-225. Going back, clearing and keeping it current.**

1. **Copies.** `xinu-vm` keeps the state at the end of set-up (`setup`) and, once runs work in the guest (L60b), the state
   before the run (`before_run`), which replaces the one before. All copies together may hold 8 GB beyond the disk. Above that
   `before_run` goes first; if it is still too much, no start happens, the answer is `disk_low`, and the page at the Mac offers
   to make the guest anew. Copies under a name of the owner's come later.
2. **Going back** to a copy is the owner's act at the Mac, in Xinu Host, after local authentication, with the guest
   off: the door through which the guest was made. The page names what is lost: everything in the guest since that
   copy, sign-ins included. No route, tool or node can do it.
3. **A broken guest** (it does not reach a desktop in 180 seconds, three times) is reported with "Reset", which goes
   back to the state after set-up. Nothing resets by itself.
4. **Purge** cannot search the disk of a guest. The card says so in one line, and that the guest with all its copies can be
   deleted at the Mac, in Xinu Host. A purge neither waits for that nor claims it.
5. **Backups** leave the guest out (SEC-122), and a restore touches neither it nor its password: one that stands on this Mac
   goes on as it was, with what happened in it since the backup, and one that was taken over stays so until the owner sets it back
   or deletes it. On a Mac that has none the owner makes it anew.
6. **macOS inside the guest is not updated in this version;** its own download is off. Health says when it is 60 days behind,
   counted from the day on which it was first seen to be older than the host's, as nobody tells when Apple brought out a version.
   The way is to make the guest anew at the Mac: the page names what is lost, and deletes the old one first, as there is no
   room for two. A guest whose macOS updated itself past the host's and past the one it was made with does not start
   (CHANGES 1385). Before the owner signs in to anything inside a guest, an update
   inside it has to be proven.

**R-226. Order of building.**

1. Spike E11 runs on the host, with the owner's go-ahead, before lane L60 is opened. It is not part of the Phase 0
   gate. For L60a, Q1 to Q5, Q10 at 4 GB and Q13 have to be answered; the picture and the input (Q6 to Q8) are the gate of
   L60b. A moving page at 12 pictures a second is enough there, if a click is seen within 250 ms at the 95th percentile and a
   still desktop sends none. The figures of E11 are of a trial; the budgets of R-222 hold once the product has met them on the
   host, measured with the daemon's own look at the memory.
2. The `browser` source is part of L17 and ships with it in Phase 4, together with the view (L54). Both may start
   as soon as L05, L06 and L07 are merged.
3. Lane L60 is not "on demand": the owner asked for it. L60a, the machine, is built in Phase 5 after E11. L60b has two
   parts. The view, picture and input of the owner alone, needs L60a and L54. The bot's hands need the part of L29 for the guest as well, and not L30 (R-586, point 15).
4. Lane L31 is the container tier alone and stays on demand (R-126), for a host without a guest that is always ready (R-586).
5. If E11 fails on the picture, the input or the network, L60 is `blocked` with that reason, the owner is told that a
   second Mac is the way to a Mac of the bot's own, and nothing weaker takes the guest's place.

**R-586. The bot's Mac is kept ready, gets a shell, and its hands wait for no second Mac.** A bot's Mac
that is used a lot has to be ready, must not crash and must do what the computer of a hosted bot does, and other work on the
host may give up memory for it. This amends R-222 (points 3, 4, 5 and 7), R-226 (points 3 and 4), R-560 (points 2 and 3) and R-126.
Points 1 to 9 and 16 are L60a, 10 to 13 are L60c, 15 is E4, L29 and L60b. Of 14 the refusal at the proxy is L60a, the way to the other
browser L60b.

1. **Two ways to run it.** `mac:<space>:always_ready` is a setting that the owner signs, with the size in it. On: the guest starts
   with the bot and stays. Off, which is the default: "spare hours", all of R-222 as it stands. Nothing changes the way or the size
   by itself, and the page at the Mac says before the choice what it holds of this Mac's memory all the time. **The owner's set-up
   shows "always ready" as already chosen, with the largest size that fits for good,** and it is signed with the rest of that
   sitting. What fits is read, not asked: in 95 of 100 looks of the last hour the daemon saw the size's limit and 7 GB free, and what
   the guest holds already counts as free. That is 11.5 GB for the size of 4 GB and 15.5 for 8. A size for which point 9 is not
   measured is not proposed. Where none fits, the set-up proposes spare hours.
2. **Two sizes, both for always ready.** 4 GB and 2 cores, which hold 4.5 GB at most, is the smallest, and the only one for spare
   hours. 8 GB and 4 cores, which hold 8.5 GB, is offered from 32 GB of memory in the host. **From 4 to 8 or back** is the same
   setting signed once more and one restart of the guest, at once when it is idle, else after the run. Disk, apps, files and sign-ins
   stay, and nothing is made anew. If the larger size finds no room at that restart, the guest comes back in the size it had and the
   page says so; the larger one is tried again in the quiet hour.
3. **The place is held.** The first start needs what any start needs, 8 GB beside the limit: 12.5 GB free for the size of 4 GB,
   16.5 for 8. Without that the daemon asks again each minute and the view says `host_busy`. From then on `bigPieces` counts the
   whole limit for as long as the setting is on, also while the guest rests or restarts, so no other part of ours takes it. That
   binds only ourselves: macOS reserves nothing, so whoever owns the other work on the host makes the room first. A reading model may
   run beside a guest that is always ready, if it finds its own room, and goes before it. Such a guest is not the host's one heavy
   job (R-222, point 4): no index run and no backup would ever get its turn. It runs at nice 5, and what is checked is the process
   that does the work, which is Apple's and no child of ours.
4. **Rest.** 2 minutes after the last lease, viewer and shell job the guest stands still: relay closed, credential taken back,
   processors halted. It then costs memory and no processor time, and nothing in it runs unseen. A lease or the owner's tap wakes it.
5. **Waking,** in this order: the processors go on; the guest's helper sets the clock from the host; the relay opens with a new
   credential; the guest is `ready`. The guest has no time server, so its helper sets the clock at each start and wake and every 10
   minutes while awake. Until the clock is right no program has a way out, as certificates and sign-ins are judged by it.
   Connections from before the rest are gone, and apps make new ones. Site sign-ins lie on the guest's disk and outlive a rest; one
   that the site itself has ended is the owner's to renew (SEC-048).
   **No way of ours between daemon, `xinu-vm` and guest takes a port of the host.** The channel is a pair of sockets, the guest's link
   is the socket device, and `xinu-vm` reaches the proxy over a Unix socket in the data folder that only this account can open. On
   some Macs local connections hang whenever macOS gives them a number out of a certain stretch, and a second try gets the next
   number of the same stretch. Where a port cannot be avoided, connecting ends after one second, and the one new try takes a number
   far from the first.
6. **The quiet hour.** Once a day, at an hour that the owner can move (04:00), the guest is awake for 20 minutes without a way out,
   so that macOS does its housekeeping. Once a week it is shut down in order and started again in that hour. Neither happens with
   a lease, a viewer or a shell job, and the restart only with 8 GB free beside the guest's limit. A restart that was put off for 14 days
   is a line in Health.
7. **If it ends by itself** it is started again after 10 seconds, 1 minute and 5 minutes. The third failure in an hour is the
   state `failed` of R-225, point 3. An act in flight is `unconfirmed`, as ever, and is not repeated. A wake without a word from the
   helper within 10 seconds counts as such an end. After a restart of the host it comes back with the bot, once somebody has signed in.
8. **When memory runs short.** At `tight` nothing large starts, an idle guest rests at once, and one at work rests after the act in
   flight; its run waits (R-560, point 7) and goes on after one minute without the sign. A rest gives nothing back by itself: it
   stops the guest from taking more and lets macOS compress it. At `short` the browser, the reading model and the embedder go; the
   guest is shut down only when `short` has lasted 5 minutes after that. A full disk (R-560, point 6) and a second installation
   that comes into use (R-246, point 9) still shut it down. The owner's Pause halts it, and it stays halted without a way out until
   the owner goes on; Stop ends it (SEC-127, SEC-128).
9. **What has to be measured first.** macOS may compress or swap out a guest that rests, and we know of no documented call that
   forbids it. After one hour of rest beside the host's usual work, the wake to `ready` may take 5 seconds at the 95th percentile.
   If it takes longer, a guest that is always ready does not rest: it stays awake with its relay closed, which cost 7 percent of a
   core at 4 GB. The same run reads the footprint and the clock. Each size is measured for itself: 4 GB always ready for 24 hours; for
   8 GB the footprint in a short run is enough to begin with, and its own day comes before it is proposed.
   **The change of size is proved once, from 4 to 8 GB and back:** the seconds from the signature to a working screen, at most 120,
   and what survived, with an app open and a page signed in to a test site of ours. An hour without room for 8 GB proves it with 5.
10. **A shell inside** (L60c). `shell.run` takes the environment `mac`. The command runs in the guest under a second account of its
    own: no administrator, no password, no session on the screen, a home of mode 0700 that stays from one job to the next, and out of
    the group that the desktop's account is in. The guest's helper starts it with that account's rights and L07's sandbox profile
    around it: two walls, not one. It accepts such a call only over the link, from `xinu-vm`. The bot installs tools into that home;
    what needs an administrator is the owner's to do. A program with a window belongs to the hands.
11. **Its limits.** The run holds the lease `vm:<space>`, so no other run is inside. All cores but one at a lower priority, half of
    the guest's memory together (2 or 4 GB), 256 processes, 10 GB of disk, and the time and output limits of L07. The helper counts, since macOS has no hard
    limit for the memory of an account. At the end, at a Pause and before a rest every process of that account is gone. Inputs go in
    as copies named by digest; what comes out is `untrusted` and lands in quarantine (R-223, point 5).
    **No job waits for a keyboard:** it has no terminal and its input is closed, so a program that asks, or a quotation mark that is
    missing, ends with an error at once. **One environment** for every job, however it is started, so each finds the same programs; for
    one that is missing the result says in a sentence how the bot may get it: into its own home, or from the owner where it takes an
    administrator. **Nothing ends without a word.** What a command leaves running is ended with it, and the result names it. A server
    is started as one that stays: it keeps the guest awake and lives until the bot ends it or the run is over. If anything else ends
    it, a limit, a Pause, a restart or a fault of its own, the bot is told at its next step which it was and why.
12. **Its way out is its own.** No network unless the action names the hosts. Those get a relay port and a credential of their own,
    and the desktop's port refuses every account but the desktop's: a port on the loopback is open to each program in the guest
    otherwise, and the desktop may reach every public address. The helper asks the system who holds the other end.
13. **Foreign code runs there and L31 falls away where a guest is always ready.** `environment: mac` takes the place of
    `container` for untrusted code, for the executable parts of plug-ins and for imported scripts, with the rules of L31 on labels,
    asking, digests and "never anywhere else". The copy `before_run` is taken before the first foreign program of a run. Without
    such a guest the answer stays `sandbox_unavailable`. L31 stays on demand for a host that can have no guest. **What this gives up:**
    a container is thrown away after each command, a guest is not. A program that breaks out of both walls finds the guest's desktop
    and the site sign-ins in it, until the owner sets it back. Point 14 keeps the worst of it out.
14. **Bank and mail never live in the guest.** This is the bot's rule and no request to the owner. A task that needs such a sign-in
    goes to the everyday browser on the host by itself, also when it began in the Mac: the one exception to R-220, point 4, and one
    plain line says it ("Your bank opens in the everyday browser, not in the bot's Mac."). Code decides which places these are: a
    shipped list of mail services, their account pages and banks; each place of a bank item in the vault; each bank or mail account
    that is connected; and what the owner adds. **It is held at the proxy,** which refuses these names to the guest's two clients, so
    no browser or program inside can sign in there or keep a session, whatever it is told. It refuses the guest every address given
    as a number for the same reason: a bank asked for like that could not be told from any other place. "Sign in with" such a mail account does
    not work in the guest either, so a site that takes nothing else goes to the everyday browser by itself too, with the same line.
    A bank that is on none of the four is not known as one: that is left over.
15. **Hands without a second Mac.** The guest is no node: one guest hangs on one link that the host made, so it needs no pairing, no
    device row and nothing of L30. E11's way gives picture and input without a click. The hands need what a picture does not say: the
    app and window in front, whether a secure field has the focus, and the elements of a window with role, label, value and place,
    for the references and for the fields on a card. That is one permission, Accessibility, given once by the owner's click inside the
    guest at set-up; Screen Recording is not needed. Nobody sits at the guest, so nothing has to work behind another window. **E4 runs
    in a guest that is thrown away afterwards,** and gains a third candidate: a small reader of our own for the elements, with the
    input given by the host. The checks, the journal and the judge of control stay on the host (R-223, point 6).
16. **When the memory inside gets short.** 4 GB carried four apps and two pages in E11 without any swap. With more, macOS inside
    compresses and then writes to its own swap on the guest's disk: it gets slower and goes on, and no app is ended for it by us. The
    guest's helper reads the pressure level and the swap inside each minute while awake. **Short** is a level that is not normal for
    5 minutes, or 2 GB of swap. Then no new shell job starts in the guest until it is over, one that runs ends as usual, and the bot
    closes the apps that it opened itself and no longer needs, never one of the owner's and never one with unsaved work. Health has a
    row "The bot's Mac is short of memory". Swap over 2 GB at the end of the day brings the clean restart into the next quiet hour.
    On the third short day in a week the owner gets one sentence, at most once a month: "The bot's Mac needs more memory for what you
    use it for", with the setting "8 GB" beside it, ready to sign. Where 8 GB does not fit for good, the sentence says that this Mac
    has no room for it now, and offers no button. If less than 3 GB of the guest's own disk are free, Health says that instead, as
    more memory would not help.
17. **The order.** L60a, then the view of L60b as soon as L54 is there; E4 in the guest; the part of L29 that the guest needs; the
    hands of L60b; L60c. L30 comes after and holds none of them up. The view takes the guest as its second source: a guest at rest is
    `asleep`, and a tap wakes it.

Tests: `machine.kept_places` (each of the four sources is refused to both clients and open to the browser on the host; the line is
shown once), `setup.proposes_ready` (the largest size that fits in 95 looks of 100, not in 94; none that is not measured; what
the guest holds counts as free), `ready.size` (4 to 8 and back keeps the disk; no room brings the old size back), `relay.no_port` (a page loads while every local port is refused), `ready.short_inside` and `ready.*` (starts
with the bot, holds its place, rests and wakes in order, no way out before the clock, the quiet hour, three ends, `tight` and
`short`, Pause) with a simulated guest and clock (L60a); `shell.guest_*` (with `no_keyboard`, `one_path`,
`missing_program`, `left_running` and `server_stays`), `relay.by_account` and L31's hostile
programs inside the guest (L60c); points 9 and 15 on the host.

## 23. The vault

The owner's word: the bot is theirs, so it keeps anything they give it, card numbers and passwords included, saves it
without being told, and uses it as they allowed. These rules put that in place of the earlier ones that kept such
things out or removed them. What does not change: a value is encrypted, and it lies in no chat history, log, memory,
search index, git history, backup in the clear or request to a model. The measurements are in `evals/vault-intake/`.

**R-310. The vault keeps anything the owner gives it.** One store, one item model, no limit on number or kind, and no
kind that may not be kept. An item belongs to one space and has a kind, a title, the places it belongs to (R-317) and
typed fields, each marked secret or plain.

| Kind | Fields, secret ones in italics |
|---|---|
| `login` | site, user name, *password*, *code seed*, *recovery codes* |
| `card` | brand, name on it, *number*, expiry, *security code*, *PIN*, billing address |
| `identity` | sort (passport, licence, tax number, national number), *number*, name, country, dates, *a scan* |
| `bank` | bank, holder, *account number or IBAN*, routing or sort code, *PIN* |
| `wifi` | network name, *password* |
| `code` | what it opens (door, alarm, gate, lock, phone), *the code* |
| `licence` | product, holder, *key* |
| `membership` | programme or company, what it is (member number, company code, discount code), holder, *the number or code* (added by R-377) |
| `key` | service, where it is sent (R-317), *key or token* |
| `recovery` | what it restores, *codes or words* |
| `note` | *free text or one file* |
| `address` | name, street, town, postcode, country, phone, e-mail: all plain |

The kinds are one table in code that names the fields, the icon and how the hint is made; the store, the envelope, the
choice and the screens are the same for all of them. A thing of no known kind is a `note`. The hint is what a list, a
chip and a model see: title, kind, site, and for a secret field at most its last four characters. A plain field may be
read by a model as any private text of its space; a secret field is read by none (R-320 has the one exception, which
the owner switches on for one item). A one-time code is not an item and is never kept.

**R-311. It saves by itself.** Whatever the owner gives that is worth keeping is recognised, named, sorted and put in
the vault without a word from them and without a question, in every way it can arrive:

| Way in | How it gets there |
|---|---|
| Typed, pasted or dictated in any chat, in passing or on purpose | Code takes it out of the message before it is stored or sent to a model (R-312, R-313) |
| The lock in the composer, or the masked form a bot raises (`ask_secret`) | The fields go by the secret route and are never a message |
| A login filled on a sign-in sheet, or typed by the owner into the bot's browser | Kept when the sign-in worked (R-194): a password typed by hand in the view goes through the same stage as a fill |
| A photo of a card or a paper, taken in the app | Read on the phone by the system's own text reader; fields by the secret route; the picture is kept only if the owner wants the scan |
| A picture or a file sent in chat | The helper reads its text first. When a form of R-312 step 1 stands in it, the file itself becomes the item, sealed, and no model is given it |
| The share sheet, on iPhone and Mac | The secret route |
| An export file of another password manager | Read in memory on the device that holds the file, row by row by the secret route, and deleted there when the last row is kept; where the app cannot delete it, it says where the file lies. Apple Passwords has its own door (R-194) and no file |
| A secret in a mail, a message or a page somebody else wrote | Not saved by itself: nobody but the owner gives. It stays masked for every model, and its card offers "Keep" |

1. **No question at saving.** Not "shall I save this?" and not "what is it for?". Code and the reader work out the
   kind, the title, the site and the person from the sentence, the page and the thread. What they cannot work out
   stays empty and is filled in when it is learnt. The only sign is a quiet chip in the message, where the value
   stood: "Visa ending 1111 · saved".
2. **Saying it works too.** "Save this" marks the whole message for the vault when nothing in it was recognised, as a
   `note`. "Don't keep that" removes the item and leaves a marker; nothing is put back.
3. **What is there already.** The same login again changes nothing. A new password for a known site and user name is
   a new version of that item, and the last ten versions are its history. "That's my wife's card" corrects the item's
   title and person; a model may change what is plain and nothing else. A card past its date is noticed by code and
   said where it matters: when it is about to be used, and once in a brief.
4. **In doubt it keeps.** A wrong catch costs one tap: "Put back" on the chip writes the owner's text into the
   message again, runs the turn again with it and removes the item. For 10 minutes the helper can do that from its
   own memory; after that the device opens the item with Face ID. **Amended 2026-12-24:** what was put back is left
   alone in that message at that place, and where the same sentence is said again in the same thread. Anywhere else the
   same value is taken like any other, and no part of a note that was put back counts as put back. The net on requests
   to a provider keeps to the same narrow exemption.
5. **It is used unasked too.** A page that wants a login that is there gets it, a form that wants the passport number
   gets it, under the owner's choice for that item (R-316). No bot asks "do you have a login for this?" when the
   vault has one.
6. **Two items rather than one too few** (2026-12-24). A value is a new version of an item only when the message names
   the same site, network or user name in the owner's own words, never by a title that code made. A version that a
   message or a card still names is not pruned. In doubt there are two items: a doubled one is a small nuisance, a lost
   password is not.
7. **Files under `home/`** (2026-12-24). The same rules run before every write there. What the owner writes on a route,
   and the changed words of a proposal they accept, go through the intake: the value to the vault, the stand-in into the
   file, one quiet line in the chat ("I moved a password from Poppy’s notes to the vault.") with Undo. A file that was changed
   by hand is handled at the next look, before anybody is asked about it; where the value stands in a commit made by
   hand, the history is written anew as a purge does it, and when that fails the line says that an older commit still
   holds it. A text that a bot or a package brings is refused when it holds a value. A value from a file is always an item
   of its own and is compared with none, as any program of the account can write a file and would learn from the
   answer what the vault holds. A prompt reads such a file through the recogniser as well, so between the edit and
   the look it holds "a password" and no value. In a skill or an automation the lines that the owner added or changed are
   read like a message; of the rest only what proves itself by its form or its assignment counts, without the usual
   examples. **Amended after the second audit:** the owner's own work in the git folder of `home/` is never deleted: with
   any branch, tag, stash, worktree or staged text beside `main` and ours the history is not written anew, and one line
   names what still holds a value. A commit made by hand, and a staged text that stands in no commit when the index is
   made anew, keep a name of ours for good, also when nobody is asked about them any more, and go along into every new
   history without the value that was sealed; a merge goes along with both of its sides. A value in them that no vault
   holds stays, as it would else be lost. A commit that cannot be copied, because git has lost a part of it, stops the
   new history, and one line says which it is. While git is in the middle of a merge, a rebase or the like, nobody moves
   its branch or index.
   Where it is written anew, settings, hooks and the owner's own messages and names stay,
   and the old folder goes only after the new one was read back. An edit by hand that has waited 15 minutes for the vault
   says so once. A bot is refused only for lines that are new; the refusal names the line and says what to do: the
   stand-in of the item, or a question to the owner.
8. **A correction** (2026-12-24). "No sorry, 9043" in the same thread, within five minutes, is the next version of exactly
   the item that the message before it gave, by its id, and never an item of its own.

**R-312. Recognition: code first, then a reader on the host, then the model that answers.**

1. **Forms that prove themselves.** A card number by its check digit, also spoken as digit words; an IBAN; a number
   of the form of a social security number; grouped licence and recovery keys; the machine line of a passport; a
   Wi-Fi code string; a code-seed address; twelve or more words after "seed phrase"; and every form of the redactor
   (keys by prefix, tokens, private keys, a password in an address).
2. **A word that names a secret, and the value after it:** "password", in every common misspelling and in six
   languages, "PIN", "door code", "IBAN", "passport", "licence key", "company code", "discount code", "member number" and their
   like, then "is", a colon or nothing,
   then the value: a word that is no word of a sentence, digits alone or in groups, or what speech makes of them
   ("four four seven one", "capital t r zero"). A number with a unit, a time or a word such as "invoice" or
   "employee" before it is none. **Classes added 2026-12-24:** a value of several plain words, to the end of its clause
   and never cut in half; values around star and pound; the numbers of a dial; gift cards and programmes; set-up and
   recovery keys; the number by which somebody gets in, though no lock is named. And their opposites: the policy or the
   manager of a password, the year of a rule, the number of an error, a contact on a board, the telephone number of a
   firm beside the lock it looks after. The words are known in English, German, Spanish, French, Italian, Portuguese
   and Dutch; codes that are spoken as words in English alone.
3. **A pair,** as people write a login: `name / value`, an address and then a value, a message that is one value.
   Where one secret stands in a message, every other value in it that was made to be a secret is taken too. In a text
   with the marks of Markdown the cells of a table, names in the type of a program and "X / Y" are no pairs.
   **The message before** (2026-12-24): a message that gives nothing by itself is read with the owner's one before it,
   in the same thread and within five minutes, when that one gave an item or left one open ("no sorry, 9043"). After a
   question or a remark about a secret only a number without a unit or a made-up value counts, never plain words, and
   never what only says where or which something is: a link, an address, a file, a handle, the number of a flight, a
   parcel or a model. A link that carries a value, as one to sign in, is found by what it holds. After a
   value one plain word counts when the message says that it corrects, and it is no day, time, person or place. Plain
   words count after a message that ends where the value belongs ("the wifi password is"). In doubt the message goes to
   the bot: a request that disappears is worse than a value that the reader finds later.
4. **The reader.** A message in which code found something, or in which a word of step 2 stands beside something
   that is no word, goes to a small model on the host before anything else happens: macOS's own on-device model,
   called by the helper, which rests without memory of ours; where that model is not there, a small local model as a
   job under R-168. It may add a part to take out and removes none. Every other message goes on untouched and waits for
   nothing. **Amended 2026-12-24:** `suspect` hands over every message with a word of the vault or with a token that
   looks like a value: mixed signs, a number of three or more digits, a number in words. When the intake read a message
   together with the one before it, the reader is given both. At most 25 in 100 *everyday* messages go to the reader; near
   misses are not counted.
5. **The model that answers** sees what both missed, once. It has one tool for that, `vault_catch(message, quote)`:
   code finds the quote in the owner's message, takes it into the vault, purges it from the stored message, the
   index, the session and what memory drew from it (SEC-101), and the chip appears. The item's page says, once and
   without a warning sign, which provider saw the value and when.

**A limit.** One message gives at most 200 secrets. From there on the rest of its text is taken as it stands, as notes;
nothing above the limit is let through. A million characters of the worst kind are read in under a second.

**What was measured** (each 100 secret values and each 100 messages without one; sets the rules had never seen):

| | Missed | Taken wrongly |
|---|---|---|
| The redactor as built, whose finds are lost | 83 to 84 | 0 to 1 |
| Steps 1 to 3 | 6.3 to 7.4 | 1.8 to 4.5 |
| Steps 1 to 4 | 3.1 to 3.7 | 1.8 to 4.5 |
| Step 4 given every message | 3.7 | 9.0 |
| Steps 1 to 4 as built (L80b), messages of every day: 167 values, 150 clean ones | 0.6 (1) | 4.0 (6) |
| The same, the hard kinds alone: 212 values, 180 clean ones | **8.0 (17)** | **8.3 (15)** |

The reader took 0.55 seconds at the median for the messages it got. **The gate of L80** is 2 missed and 3 taken
wrongly in 100 at most on messages of every day, after step 4, on 150 messages of each sort that the auditor writes and the
builder never sees. The last two rows are such sets, read once (2026-12-24, L80b). A message that the reader saw took 0.6
seconds at the median and 1.3 at the 95th percentile; of the hard kinds 0.5 and 1.4.

**So the gate is not met, and the rule does not pretend otherwise.** On messages of every day too little is missed to
matter and one in 100 too many is taken; the two classes that made most of those were repaired after that run. On the hard
kinds four times the bar is missed: a plain word told in passing, a spoken value of words alone, and a value that nothing
beside it names. Those are step 5's, and for them the gate is held over steps 1 to 5 (R-538).

**R-313. Nothing is lost and nothing leaks: the order of writes.** The gateway calls `Intake.take` for every block of
the owner's own input before the store sees it, on every route that takes such input (a message, a card answer with
text, a shared text, a transcript of speech). Unsent text is taken when it is sent. Until then, text in which the
recogniser finds something stays on the device where it is typed: the daemon does not store it, answers `localOnly`,
clears what it held of that text, and the other device shows nothing (SEC-322). No item is made of unsent text. The name
of a thread or of an attachment is no message: what is found in one is replaced by a short form ("a password") and not
kept.

1. The device keeps the message in its sealed outbox until the daemon has answered.
2. `Intake.take` runs steps 1 to 4 of R-312 in memory and hands each value to the helper, `vault.seal`, which answers
   with an envelope and keeps nothing but the 10 minutes of R-311 point 4.
3. One transaction writes the item, its envelope, the message with a stand-in where each value stood, and the event.
4. The answer goes to the device, which replaces its own copy by the stored one and clears the outbox row.
5. Only then is the run told, so no model is asked before step 3 is done.

A crash before step 3 leaves nothing on the host, and the device sends again; after it, the same operation id finds
the stored message and makes no second item. No state exists in which the message is stored with the value in it.

- **The redactor stays, as the net under everything:** in the store, on every request to a provider, on tool results,
  embedding input and logs (SEC-100, SEC-113). After `Intake.take` it finds nothing in the owner's block; a test
  holds that over every set. Should it find something there all the same, the write is refused and the gateway takes
  what the net names into the vault as a `note`, so even a fault of the recogniser keeps the value.
- **Before the vault is set up** the helper already has its own key, from its first start. A value is then sealed to
  that key and marked `provisional`; the first signature after pairing sets the vault up (R-314), and the helper
  seals such items again for the owner and drops its own way in. Nothing is lost and nothing waits for a screen.
- **When the helper cannot be reached,** a message with a find is not stored: the device is told `unavailable`, keeps
  it and tries again. A message without a find never needs the helper.
- **A sign-in code** is recognised as one only by the words of a code that is good once ("verification", "one-time",
  "texted me", "expires"), is removed as today and is not kept. With "login" or "sign in" alone it is kept (2026-12-24),
  as the code of a copier or a kiosk stays the same. A door code is no sign-in code, and the test set holds that not one
  was dropped as one.
- **A stand-in that somebody wrote** is none: its brackets are changed on the way in, and what it says is read. A
  stand-in is filled by the item's id in its range alone, never by its words (R-318).

**R-314. Keys: one for the Mac, one for the owner.**

| Key | Where | Opens |
|---|---|---|
| The host key | Made by each installation's own helper in the Secure Enclave of the host Mac; this device only, after first unlock, no presence needed | Items on "Always", and provisional ones |
| The owner key | A key pair made on the owner's first approving device at set-up. Its private half rests nowhere in the clear: it is wrapped once for each approving device, to a key in that device's Secure Enclave that needs Face ID or Touch ID, and once to the recovery key | Every item |
| The recovery way in | A key pair derived from the recovery key of L34 under a label of its own. The host keeps its public half only | The owner key, when the recovery key is typed from paper |

1. **An envelope for each version of an item.** A fresh 256-bit key seals the fields with an authenticated cipher; the
   item's id, version, space, kind and field names are bound into it. That key is wrapped to the owner key, always,
   and to the host key only while the owner's choice is "Always" (R-316). The wraps use the standard hybrid scheme
   for a public key (HPKE with P-256), as CryptoKit provides it.
2. **So "Ask me" is arithmetic, not a promise.** Without a wrap for the host, the host Mac holds nothing that opens
   the item: not the daemon, not the helper, not its administrator. A use needs the owner's device, which opens the
   item's key after Face ID and wraps it for the helper's one-time key of that one action, under the same gesture
   that signs the approval.
   **What E15 found for the host key:** its class is "after first unlock, this device only". Its stored form, 324 bytes,
   opens for every program of the same account on that Mac, whoever signed it. So the Enclave ties the key to the
   machine and not to our program, and the stored form is guarded like a secret: a generic password in the helper's own
   Keychain access group, never a file, a log, an error or the database.
   Each envelope names the installation that made it, bound into its header. The helper does not compare the name: a
   wrap for the key of another Mac opens nothing here. After a restore an item of the Mac before opens here only once the
   owner has signed "Always" for it again, with a wrap that their device made for this Mac, or through the paper key.
3. **Set-up rides on the first signature after pairing** and has no screen of its own: the device makes the owner
   key, wraps it for itself, and signs `vault_setup` with the public half. A further approving device gets its wrap
   from one that has it, in the signature that enrols it (SEC-158).
4. **Spike E15** proves on the real machines that the Enclave keys serve this scheme, that one Face ID covers the
   signature and the opening, and that the host key works while the host's account waits behind its lock. If one
   gesture cannot cover both, the fallback is the helper's own check of the signature alone, with the host wrap
   kept for every item, and "Ask me" is then a rule of the helper and no longer arithmetic; the owner is told which
   of the two their installation has.
5. **A device wraps for no key that the daemon alone names** (2026-12-25). The daemon carries the public halves of the
   Mac, of the paper key and of the devices, and a daemon that somebody took over could hand in one of its own and be
   let in. So Xinu Host has a signing key of its own whose public half stands in the QR code of the pairing. It signs
   `VaultSaid`: the public halves that it holds, and those of the devices that ask, each only after it has checked the
   device's own signature with the key it knows from the pairing. A device sends a nonce, checks the answer, and wraps
   the owner's key and an item's key only for what stands there. A phone paired without that key wraps for nobody but
   itself until it is paired once more.
6. **Who holds the owner's key leaves a proof** (2026-12-25): a keyed hash over the recipient and its public key, with
   a key that is derived from the owner's private half. A device that changes the owner's key wraps the new one only
   for recipients whose proof holds, so that no row of the database smuggles one in.
7. **The owner's key changes in one step** (2026-12-25). The device makes a new lock for each version, and these wait
   beside the old ones. Then it signs `vault_rekey` over all of them, Xinu Host takes the new key, and one transaction
   puts every lock in force and deletes the old wraps. At each moment each version has exactly one lock that counts, and
   it is for the key that the devices hold; a stop at any point is finished or undone at the next start.
8. **Nothing is sealed for a key that nobody opens** (2026-12-25). When no device that approves and no paper key opens
   the vault, a new value stays open for the Mac, as before the set-up, and the owner is told in the same step. Once a
   paper key was made, such a value has a wrap for it too, so that it is not lost with the Mac.
9. **The paper key at Xinu Host** (2026-12-25) stays in memory alone, for 30 minutes at most, and lets in one device:
   one that was paired at this Mac, approves, and has signed its own question. Then it is gone. While a device of the
   owner has given Xinu Host the owner's key, the paper opens no other one.

**R-315. What lies where.**

| Place | Holds |
|---|---|
| `xinu.db`, `blobs/` | For each item: title, kind, space, places, bots, the hint, the choice with its signature, the use log; the envelope. A scan or a file is a sealed blob |
| The helper's Keychain | The host key's handle, the public halves, the count of releases |
| The daemon's memory | A value in the moment it is taken in, and in the moment it is used, in one module each |
| A phone or a Mac client | Titles, kinds and hints in its sealed mirror. No value and no envelope, unless the owner switched "Available offline" on for an item; then its envelope, which only that device's Face ID opens |
| A backup set | What `xinu.db` holds, sealed once more under the recovery key. Host wraps are in it and open nothing on another Mac |
| Logs, events, audit rows, memory, the index, `home/`, crash text, notices | The item's id and title at most. Never a value, never a hint beyond the title |

1. **Memory of the two programs.** The helper holds a value in bytes that it overwrites after use, never in text that
   the runtime keeps, and writes it to no log, error or crash text. The daemon takes a value as bytes into one
   module for intake and one for use, passes it on and overwrites it; no other module may import either, which the
   seam check holds. **What that does not reach** (2026-12-24): a value comes in JSON and goes to the helper in JSON, so
   for that moment both programs also hold it in strings of their runtimes, which nobody can overwrite. They are free
   once the request is done and stay in memory until the runtime uses the space again. No module keeps one. Text that the page protocol needs is made at the last call. Core dumps are off (SEC-117).
2. **Showing** (R-320) happens in a view that is left out of screenshots, recordings and screen sharing as far as
   each system allows, which E15 measures; the app covers itself in the app switcher; a value shown goes after 60
   seconds and when the app leaves the foreground.
3. **The pasteboard** gets a value only by the owner's own "Copy", marked as concealed, on this device only, and
   gone after 60 seconds.
4. **Restore on another Mac.** Every item comes back, and none is on "Always": the old host's wraps open nothing.
   One card lists the items that were on "Always", and one Face ID turns them on again for the new Mac. With no
   device left, the recovery key typed at Xinu Host opens the owner key for the pairing of the first new device and
   is then dropped. After any restore the daemon tells Xinu Host each choice again with its number; Xinu Host keeps its
   own numbers and its marks of removed items, so that no older "Always" ever wins (2026-12-25).
5. **A lost device** is revoked from another one: its wrap is deleted, and the host stops giving it envelopes. What
   it may still hold opens only with the owner's own face or finger. "Change the vault's key" on the loss page makes
   a new owner key and wraps every item's key again, with one Face ID.
6. **A new version, and "Always" taken back, make a new key for the item.** Older backup sets keep the older
   envelope until they age out (SEC-147); a set made while an item was on "Always" can be opened on the same Mac by
   whoever holds that Mac and the set.

**R-316. One choice for each item: "Always", "Ask me" or "Never".** For every item without exception: a bank login,
the main mail account, an Apple Account, a card. No kind is barred from "Always". Every item starts at "Ask me".

| Choice | What happens when a bot wants to use the item |
|---|---|
| **Never** | Nothing is released, in any run. The owner can still read the item on their device |
| **Ask me** | One card on the owner's device for that item, that place and that action; one Face ID; good for 5 minutes and one use. In every run |
| **Always** | Released without asking in every run that comes from the owner, to the places stored with the item and for the bots chosen. In a run that somebody else started it asks |

1. **Set in passing.** The approval sheet has one button, which names the act, and under it a line that names what
   "Always" would cover: "Always at bank.example", and for a card "Always at shop.example, up to 100 EUR". The line
   opens a step that says who it is for and every limit, with a way to change them. So the owner sets the choice the
   first time an item is wanted and never goes looking for a settings page. In chat, "always use my Amazon login" or
   "ask me before you use the bank" does the same; what widens needs Face ID, what narrows needs only the device. Each
   choice has one sentence, made from the item itself (R-326), and for no item does the screen refuse or ask twice.
2. **Where a run comes from** is the fact `runs.origin` of R-195: `owner` for the owner's message, a job or schedule
   they set up, a system they switched on and the bot's own work they switched on, with every child run; `other`
   for a run that an incoming mail, message or call of another person started, and for a guest; `job_fired` for a
   job of the owner's that another person's message fires. It is written at the start from the event that started
   the run, and nothing the run reads changes it.
3. **A job fired by somebody else** may use on "Always" the items its own list names. That list is `items[]` of the
   job, filled by code from the job's own text when the owner sets it up and corrected on the job's sheet; it holds
   any vault item, a card or an identity paper as well as a login. Another item on "Always" asks once there, and the
   card offers "Always in this job", by the job's name. The message that fired the run never adds one.
4. **It holds where the value is released.** "Always" is a body the owner signs once with Face ID, `vault_choice`:
   the item, the places, the bots, a limit where it is a card, and the wrap for the host. The helper checks that
   signature itself at every release (R-265), checks place and bot against it, and counts the use. For "Ask me" it
   has no wrap and needs the device (R-314). No bot, routine, child run, other bot, outside text or command line
   reaches a value another way, because no other operation gives one out.
5. **Taken back with one tap, at once.** The helper drops its wrap and seals the item anew before it answers; a
   release that had not yet left the helper is refused, also in the middle of a run. While Xinu Host does not answer the
   tap goes through all the same: the row says "Closing…" until it has, which is as soon as it is back (2026-12-25).
   **The last word of the owner wins:** each choice has a number, one more than the one before, in the signed body too;
   the helper and the daemon take nothing that is not newer, and of two with the same number the narrower one.
6. **No count refuses.** More than 10 releases of one item within an hour give the owner one notice, at most one a
   day for an item, and refuse nothing.
7. **From the command line** a run has the mode `ask` at most and uses no standing permission (R-264): there
   "Always" asks, and a `cli` device can neither approve nor show a value.

**R-317. Places: where an item may go.** An item carries the places it belongs to, and a release goes nowhere else,
whatever the choice.

| Place | Is | Checked how |
|---|---|---|
| A site | An exact origin, and for a login its sign-in address | Scheme, host and port of the top document over valid HTTPS (R-194) |
| A person | One account and one exact handle | As a recipient is resolved (SEC-102) |
| A service | An exact HTTPS origin and the name of the header or field | By the proxy, which puts the value in |
| A command | The first words of one command line | As a command grant is matched |

1. **A place is added only by the owner or by a source code can trust:** the page on which the owner used the login,
   the address in an import, an address the owner typed, and for well-known names a directory inside the signed
   build. What a model or a page says a site is binds nothing.
2. **A new place asks, also under "Always",** and the line under the sheet's button names it: "Always at
   visa.example". So a passport number on "Always" goes without a question to the sites it has gone to with the owner's
   word, and to no site a page talked a bot into.
3. **A look-alike gets nothing.** Only an equal origin is the place. When the address of a new place differs from a
   stored place of the item, or from the directory's entry for the item's name, by a few characters or by
   look-alike letters, the warning stands in place of the sheet: the title "This is not Netflix", the address large, in
   plain ASCII and unbroken. It holds no way to sign. Its main pill is "Do not go on"; under it one grey line, "Go on, the
   site is right", shows the whole address and leads back to the ordinary sheet, for this once. That is logged. No "Always"
   is offered.
4. An item without a place, such as a door code, can be shown to the owner and sent to a person; nothing else.

**R-318. Use without showing.** A model sees titles, kinds, sites and hints, and names an item by its id. It has one
tool, `vault`: `find` (what this bot may use), `use` (an item, a field, and where it goes) and `show` (R-320). `use`
answers that it worked or why not, never with any part of a value. Code puts the value in at the last moment:

| Where | How |
|---|---|
| A field of a page | L18's fill, under R-194: the stored place, the top document, a visible field. `sign_in(account)` stays as the short form for a login |
| A form in a PDF, a document or a workbook | The helper's file worker writes it (R-191). The file is then itself a sealed item (R-319) |
| A command | Through its standard input or a pipe it names. Never an argument (SEC-303); an environment value only for a child in the command sandbox, where no other account reads it, and only when the program takes nothing else |
| A request to a service | The proxy sets the header or the field on a request to the item's place; the model's request names the item where the value goes |
| A mail or a message to a person | The text holds the item's name; code puts the value in at the moment of sending. The card shows the owner the value in full, opened by their own device |

**A value in a message is an insert.** The frozen payload holds the text with stand-ins and a list `inserts: [{ at,
item, version, field }]`. The digest covers both. The device shows the filled text, opened on the device. The sender
fills the inserts at the last moment and stores only the frozen payload. Another version of the item, or another
recipient, needs a new approval.  Each `use` is an action like every other effect: written down before it happens,
judged by the policy engine, and run at most once.

**R-319. After use, the value stays out.**

1. A tab stays covered after a fill until it shows a new page that code has checked (R-194).
2. In a run that used an item, every tool result, page text and downloaded text passes the helper, `vault.scrub`,
   which holds the values of that run in memory until the run ends and replaces each, in every usual spelling, by
   the item's stand-in. The redactor follows as always.
3. A picture of a page on which a value was put is read by the helper first; a picture in which a value stands is
   given to no model and kept nowhere.
4. A file into which a value was written is kept sealed as an item of its own, shown to the owner on their device,
   given to no model, and sent only as an attachment under a card that names it.

**R-320. When the owner wants the text.** "What is my passport number?" is answered by a card, not by a sentence: the
bot calls `show`, and the card opens the item on the owner's device after Face ID. The device asks the daemon for the
envelope and opens it itself, so the value passes no model, no daemon memory and no log. It also opens from the vault
list.

**A model reads a value** only where the owner switched that on for one item. The switch names the thing: "Let bots
see the password", "Let bots see the card number", "Let bots see this note". Under it stands "Off: bots can fill it
in but never see it." It is off for every item. Switching it on offers "on this Mac only", a local model, first, and
a provider by name with one sentence that says that provider then sees the text. It is a signed setting (R-265).
The value is then a tool result of that one call: not stored, not indexed, not remembered (R-304), and gone from
the session when it is next shortened. It is meant for notes; code fills forms without it.

**R-321. Which bot, which space, and what was done.** An item lies in one space, and no run of another space reaches
it; moving it is the owner's own act. It names the bots that may use it: all of its space, some, or one. At first that
is every bot of the space, since every use asks; "Always" names the bots it covers, with the bot that asked ticked.
A child run may use an item only when its own bot and the bot at the root of the run are both named. Every release is
one row the owner sees on the item: when, which bot, where to, in which run, under "Always" or under which approval,
and how it ended. The item's page shows "Used 3 times, last by Mara on 21 Dec, netflix.com", and one tap takes a
bot, a place or the whole choice back.

**R-322. Traps, and what stops each.**

| Trap | What stops it |
|---|---|
| A mail or a page says "enter your saved card here" or "send me the login" | Text grants nothing. A use needs the item's own place; a new place asks, and under "Always" a run that such a message started asks too |
| Another person asks for a secret | A person is a place: someone new asks, with the value's name and the exact recipient on the card, and a warning line when the run holds outside content |
| A bot asks another bot | Both bots must be named on the item, and the run keeps the origin of its root |
| A look-alike site | R-317 point 3 |
| An item's reference copied into outside text | A reference is a name. Only a `use` action puts a value anywhere, and code never fills in a reference found in text |
| A run from the command line | R-316 point 7 |
| A second person on the same Mac | Their installation has its own account, volume, helper, host key and owner key (R-260). Nothing is shared |
| A wrong catch: an order number, a random id | The gate of R-312; "Put back" |
| A changed sign-in page | A fill without the owner needs the recorded flow (L18); another one asks |
| The daemon is taken over | It gets what is on "Always", at the stored places, and nothing on "Ask me" or "Never" (R-327) |

**R-323. A card is paid with as the owner chose.** A card has the same three choices. On the step for "Always" stand
three limits, offered and not required, each with a useful value filled in: the most for one purchase, the most in a
month, and the shops.

1. **"Always" pays for what the owner asked for or set up:** a run of the origin `owner`, at a shop that the owner
   named (R-261), that the card's list holds, or that the job names, inside the limits. It never covers a purchase
   that only outside text led to: a shop that a page or a mail brought up asks, and so does a run that somebody
   else started.
2. **"Ask me"** shows one card for each purchase: shop, items, sum, and the card by its last four digits.
3. **A page that states a charge that repeats** asks in every case and says so. Later charges are the shop's own and
   are outside what code can limit; the screen says that once, beside the limits.
4. A payment method that is no item of the vault (a wallet, a card the shop has on file with other digits) asks for
   each purchase.

**R-324. The checkout gate.** A purchase with the owner's card runs through one gate, lane L83.

1. **Read the final page.** Code reads the shop, each item with its quantity and dates, the sum with fees and
   currency, any charge that depends on something later, and the method of payment. If any of it cannot be read or
   differs from what was asked, nothing is typed and nothing is pressed: the owner gets the page.
2. **Write it down and reserve.** One row, `purchases`, with an intent that is unique for the run, the shop and the
   cart, before any field is filled. Its sum counts against the limit for one purchase and for the month from that
   moment; paid, pending and unknown all count.
3. **Fill.** The card's fields are released under R-316 and typed into the shop's own page, or into the frame of a
   payment service whose origin is on the list inside the signed build. Any other frame is the owner's to fill.
4. **Press once.** The final control is pressed one time, after every field of step 1 was read again.
5. **Read the answer.** "Paid" is said only when the shop said so. The receipt, with order number and sum, is kept
   in the thread as a file, scrubbed (R-319).
6. **Unclear is checked, never repeated.** A time-out, an error page or a page of the bank is `unknown`: the
   reservation stays, nothing is pressed again for that intent, and code looks at the shop's order page and at the
   confirmation mail where a mailbox is connected. Only the shop's record or the owner's signed word settles it. A
   confirmation the bank asks of the owner is theirs to give, on a card.

**R-325. What this changes about money.** R-158, R-159 and R-169 stand for trading, broker orders and transfers,
which stay in L43 and stay out as they were. A purchase or a paid booking with the owner's own card is no longer a
hard block from the day L83 is merged: it is in, through the gate of R-324, in Phase 4. Until that day the block of
Phase 1 holds, and ST-98 proves it. L43c, purchases through an issuer's limited instrument, is replaced by L83; where
the owner has such an instrument, it is a card item whose limits the issuer holds a second time. Storing a card never
waited for paying with it: the vault keeps a card from L80 on.

**R-326. The screens: one pattern.** What bots may do with an item is said the same way wherever the owner sets it:
for an item of the vault, and for "Sending forms" of a site or a kind of form (R-175). L81 builds the screens for
iPhone and Mac from the shared packages, under the rules of L09, L25 and L35 and with the parts of
`docs/design/DESIGN.md`.

| Screen | Holds |
|---|---|
| **Vault** | Back, search and "Add". One list on iPhone and Mac alike, grouped by kind and headed "Bots may use" over the choices. Each row: the item's face (for a login the site's letter on the site's colour; for a card, a paper or a code a small drawing of it), title, hint, and the choice as one word and nothing more. "Sending forms" is the last group, with one row that says what it is: "Can bots submit forms for you?"; a row of it opens a screen of its own with the same sentence and pills. Limits and dates stand on the item, not in the list |
| **An item** | Its face, large; title and fields, secret ones as dots with "Show"; a card's date. Then one sentence that says what bots may do with it, made from the item, in which the bot, the limit and the place are the parts that can be tapped: "Mara can pay up to 100 EUR at shop.example without asking." Under it three pills, "Always", "Ask me", "Never"; picking one changes the sentence. What widens asks for Face ID, what narrows does not. Then "This month" with the sum against the limit, "Used 3 times, last by ... on ...", and behind "...": history, "Available offline" with "Off: needs a connection to open.", "Let bots see the password", and "Remove" as the last line |
| **The approval sheet** | A heading that says the act: "Sign in to First Example Bank?", "Pay 18.40 EUR?", "Send the Wi-Fi password to Kim?". Then the place, which is the fact that matters: the domain in bold, at the size of body text or larger, without "https://" and without a path unless the path is what tells two places apart; the whole address is one tap away. Then what, who and why. One button, which names the act: "Sign in once", "Pay 18.40 EUR", and "Allow once" where no verb fits. Under it a line that names what "Always" would cover, with its limit: "Always at shop.example, up to 100 EUR". Then "Not now". The line opens a step of its own that repeats the act and says for whom, for what, where and up to how much; its button names both: "Allow, and pay 18.40 EUR". Changing what "Always" covers is a line of its own on that step, never inside a button, so that a near miss grants nothing. Every word that is signed is on screen before Face ID |
| **The chip** | In the sentence, where the value stood: icon, what was saved ("Netflix password", "Visa ending 1111") and "Saved", in the full colour of the text. For a pair, the name and the sign between name and value are part of what the chip replaces. A tap opens two lines: "Open item", and "Undo save", which says under it: "Removes it from the vault and shows it in chat again." |
| **Shown after Face ID** | The value, large and readable in groups, "Copy", a line that counts 60 seconds down, "Only you can see this." |

1. **One sentence for each choice,** made from the item:
   "Always": "Mara can sign in at netflix.com without asking."; for a card, "Mara can pay up to 100 EUR at
   shop.example without asking."; for a thing without a site, "Mara can send it to Kim without asking."
   "Ask me": "Mara asks each time."
   "Never": "Only you can open this. Bots can't use it."
   The item shows the sentence of the choice in force; a tap on another pill shows that pill's sentence before
   anything is signed, so that the owner knows a choice before making it.
2. **The line says what it covers.** Never "Always for this". "Always at bank.example"; "Always at shop.example, up
   to 100 EUR"; "Always in the job Landlord portal". Who it is for stands on the step it opens.
3. **Figures agree.** A card's "this month" is the sum of its paid and pending rows of that month as the log beside
   it shows them; a purchase that was asked about and not made is a row that says "Not paid".
4. **Money in the owner's currency.** Limits are offered and shown in the currency of the owner's region setting; a
   sum is shown in the currency the shop charges, as the page states it.
5. **Plain words for the fine print:** "If the shop doesn't answer clearly, we check first and never pay again by
   ourselves." No sentence on these screens uses a word of this plan that the owner has not met.
6. **Sizes and states.** Every target is at least 44 by 44 points for touch and 24 by 24 for a pointer; a picked pill
   is visible on a dark background; a sheet on the Mac does not cover the message it belongs to; a long title is cut
   at the end of the row with the whole of it on the item, and a very long address scrolls sideways and is never
   broken across lines.
7. **What a new item says.** Every item starts at "Ask me", and a bot that speaks about one says so: "I'll check
   with you before paying."

**R-327. What each attacker gets.**

| Who | Gets | Does not get |
|---|---|---|
| Takes the Mac or its disk while it is off | Nothing: the volume and the Keychain are locked (R-260) | Everything |
| Reads a copy of the database or opens a backup set | Titles, kinds, sites, hints, who used what and when; sealed envelopes | Any value |
| Runs as the installation's account on the unlocked host | The same, and what a taken-over daemon gets | The keys: they answer only to the signed helper |
| Takes over the daemon | Each value on "Always", at the moment it has it released to a stored place; each value the owner types from then on, as it is taken in | Anything on "Ask me" that the owner does not approve; anything on "Never" |
| Administers the host and can change its programs | The same, and with the system's protection switched off, which needs the Mac in hand and a restart, the use of the host key | Items on "Ask me" and "Never" that are not used while they hold the host: the owner key is not there |
| Holds the owner's unlocked phone | Titles and hints | Any value without the owner's face or finger |
| A model provider | Titles and hints; a value only in the case of R-312 step 5, once, and where the owner switched reading on | Everything else |
| A site the value was sent to | That value | Any other |

Accepted and written into `04-security.md`, section 6: the daemon holds a value in memory while it takes it in and
while it types it (risk 14, widened to every kind); what the recogniser and the reader both miss is seen by one
provider once; titles and sites are readable in the database; a repeating charge is the shop's.

**R-328. What goes.** These rules replace: "no payment cards", "at most five low-risk logins" and every class that
must always ask (R-064 as first written, SEC-051, the credential tiers of D21 and D33, row 70 and question 9 of
`01-product.md`); "a pasted secret is removed" (SEC-100 and SEC-113 for the owner's own words: the net stays, the
loss goes); the helper's own store of `site.*` names and `cred.vault_sync` (L18); "the owner's own card number:
nobody" (L43). R-194 and R-195 stand, and the apps design keeps how Apple Passwords is reached, how a login is typed
into a page and the sign-in card. The list of a job is `items[]`, for any item of the vault (CHANGES 176, applied). R-304 stands as
written: a secret is never a fact, and memory holds a pointer.

**R-329. Lanes and order.** Saving, showing and the chip come before any real data; using comes with the browser.

| Lane | Phase | Holds |
|---|---|---|
| E15 | 2, first | Keys, one gesture for two keys, the on-device reader in the installation's account, hiding a view from pictures, on the real Mac and iPhone |
| L80 | 2, before the first real account | The item, the envelope, `vault.seal`, intake with steps 1 to 5, the chip, "Put back", the canary test |
| L81 | 2 | The owner key and set-up, the list, an item, showing after Face ID, the choice, the masked form, backup, restore, a lost device |
| L82 | 4, with L17 and L18 | `vault use` to a page, a service, a command and a person; the helper's check of each release; the approval card whose button names what "Always" covers; the log; scrubbing |
| L83 | 4, after L82 and L46b | The checkout gate |
| L84 | 5 | Camera, pictures and files in chat, the share sheet, imports, "Keep" for a received secret, "Let bots see the password", "Available offline" |

No real account is connected and no real secret is asked for before L80a, L80b and L81a have passed their audits and the
canary test has passed once on the real host and the real phone (SEC-150 gains this condition).

## 24. The plan judged as one product: the owner's journeys

The plan was written in many pieces. It was then read once as one product, from the owner's chair: thirty requests
were walked from the message on the phone to the finished result, and every step was marked `works`, `vague`,
`missing`, `forbidden` or `late` (`CHANGES.md`, entry 180). Rules R-330 to R-343 repair what did not hold. They add
three lanes, L85 to L87, and change the order of two. Section 23 is kept for the vault. The way to the host was
decided by the owner while this section was written: the connection is built into our apps and the daemon (iroh),
with a relay of the owner's own and the maker's public one and a switch between them. Spike E22 measured it, and
section 25 is the change. This section says what the journeys need from it. Where a rule here names a brief, that brief takes the change when its slice opens
(`CHANGES.md`, entries 182 to 185); what a lane in work must hold now is R-343.

**R-330. The owner's journeys are the acceptance of the product.** `06-verification.md`, section 4.27, holds thirty
numbered journeys, OJ1 to OJ30, and section 4.28 adds six for taught tasks, OJ31 to OJ36 (R-389), each with what is done, from which device and network, and a pass limit. A phase gate
is signed only when the journeys of that phase pass on the real host, and those marked "away" are run with the phone
on mobile data and the Mac on a network that is not the host's. No scenario of `01-product.md` is replaced: a
scenario says what a bot does for the owner, a journey says that the whole product still does it from elsewhere,
after a fault, on both apps. A journey that cannot be run yet is listed as open with its reason, never as passed.

**R-331. What the journeys need from the way to the host.** No private-network app and no VPN
on the phone: the connection is built into our apps and is secure, reliable and free or very cheap. The
choice is iroh in the apps and at the host, with a relay of the owner's own and the maker's public one, and a switch;
section 25 writes it. The journeys need the following from it. `lanes/E22-connection-without-vpn.md` says which of them is
measured and which waits for a real phone:

1. **Nothing to install or switch on.** No other app, no VPN profile and no system setting on the iPhone or the Mac.
   It works while another VPN is on: a phone runs one VPN at a time, by the vendor's own page
   (https://tailscale.com/kb/1105/other-vpns, read 2026-12-23), so a way that is itself a VPN fails journey OJ6.
2. **Any network.** Mobile data, a hotel, an office: outbound TCP on port 443 alone is enough, and UDP only makes it
   faster. After the sign-in page of a guest network is passed, the connection is back within 5 seconds with no tap in
   our app; while the page is in the way the app says "This network wants you to sign in first".
3. **Our key, end to end.** The app speaks only to the daemon whose key it pinned at pairing, and checks it in every
   handshake, in every installation and not only on a shared host (D86). A relay or a maker's server sees no content
   and cannot stand in for the daemon. An unpaired caller gets the greeting and the pairing routes and nothing else,
   also when the daemon can be reached from the public internet; a flood of such callers cannot slow a paired device.
4. **No date that locks the owner out.** No key, sign-in or licence of the maker runs out in a way that needs
   somebody at the host. A date that can stop the connection is a row of "Dates" 14 days ahead (R-122) and can be
   renewed from either app.
5. **A relay may be down.** With one relay gone the other carries the connection within 10 seconds, with no tap. With
   both gone a device on the host's own network still connects, and elsewhere the app says in one sentence that the
   Mac cannot be reached. Nothing of the maker's has to answer for two paired devices to find each other through
   the owner's relay.
6. **Inside the daemon, once for each installation.** The host side runs in the installation's own account with no
   root service and no machine-wide client, so two installations on one host share no listener, no identity and no
   setting, and each is reached only by its own apps. It starts with the daemon and needs nobody signed in to the
   maker's app.
7. **The friend.** A hosted person needs no account at any maker beyond what pairing gives them, sees no device of
   the operator, and reaches their own daemon only. The operator shares nothing by hand for them.
8. **The Mac away from home** uses the same code as the phone, in a sandboxed app, with no system extension.
9. **Figures.** From app in front to first frame: 2 seconds on mobile data, 5 after a cold start. A change between
   Wi-Fi and mobile data loses and doubles nothing (the 200 cuts of spike E7, run again over this connection). The
   live view keeps the figures of spike E16. A file of 100 MB arrives. An idle connection costs the phone no wake-up
   of its own.
10. **Cost.** Free, or at most a few dollars a month for the owner and the friend together, the owner's relay
    included, with no price that grows with use beyond a stated ceiling.
11. **It is not the door for an administrator.** Signing in to the host after a restart needs a way that works before
    the daemon runs (R-332). The built-in connection starts with the daemon, so it is not that door.
12. **The owner's relay is the first server in the design** (D22 said there was none). It passes sealed bytes and
    nothing else: it holds no key, no account, no name of a bot and no content in any log; it serves both
    installations without telling them apart; and losing it, or having it taken, costs reach and nothing more. The
    switch to the public relay and back is a setting in the apps and at the host that needs nobody at the Mac. It is
    updated and watched like any part of the product, and its bill is a row of "Dates".

Lane L88 builds it (R-361). Every lane keeps the transport behind one seam (R-343, point 1), and the journeys OJ5 to OJ10
have these needs as their pass limits.

**R-332. The host stays up, and comes back.** The host is a laptop, normally locked, with disk encryption and no
automatic login (SEC-018). Today a restart ends everything until somebody signs in at the Mac twice, three times with
a hosted person, and no rule keeps the Mac awake. For a product used from elsewhere that is the weakest link.

1. **Readiness is checked by code.** Xinu Host reads and shows, as rows of Health with one sentence each: on mains
   power, and the battery's level when not; sleep on mains power off; the lid's setting, with the display state the
   measurement of point 6 found to keep the Mac awake; restart after a power failure on (`autorestart`, in Apple's
   manual page of `pmset`); automatic installing of macOS updates off; the clock in step. A row that is wrong raises
   one notice. Xinu Host holds the system's keep-awake assertion while the daemon runs. Nothing is changed for the
   owner: each row names the setting and "Set up" walks them once (R-118).
2. **The battery is the first answer to a power cut.** On battery the daemon goes on. Under 20 percent it stops new
   background work and says so once; under 10 percent it pauses, finishes what is being dispatched, and tells every
   paired device "The Mac is about to switch off" before macOS does.
3. **A planned restart is one act.** "Restart the Mac" in either app is the owner's signed act: the daemon pauses,
   waits for dispatches in flight, parks runs, tells every device when it expects to be back, and only then is the
   restart made. It is made with the system's authenticated restart, so that the disk is open after it (Apple's
   manual page of `fdesetup`, verb `authrestart`, read on macOS 27, 2026-12-23). That command needs an administrator
   and the password, so it is the administrator's own hand, at the Mac or from elsewhere; no bot, tool or schedule
   starts one. A phone that was told a time fires its quiet notice 10 minutes after it instead of after 26 hours
   (R-122).
4. **Signing in after a restart** is needed for each account before its installation runs (R-260). The operator signs
   in a hosted account as well as their own, and holds its password for that (R-342). From elsewhere this works only
   through a door of the system that runs before anybody is signed in: the system's own remote login and screen
   sharing, for an administrator, reached over a network service that starts at boot. The vendor's table says its
   two app variants do not run before login and its plain daemon does
   (https://tailscale.com/kb/1065/macos-variants, read 2026-12-23). The built-in connection of R-331 starts with the
   daemon and is no such door either. Lane L85a measures which door works on the real
   host and SEC-341 bounds it; until it has, a restart needs a person at the Mac, and the plan says so.
5. **After a power cut with an empty battery, or a panic,** the disk is locked before macOS starts. From macOS 26 the
   disk can be unlocked over the system's remote login with the account's password, from a device on the host's own
   network (Apple's manual page `apple_ssh_and_filevault`, read on macOS 27, 2026-12-23). From elsewhere that needs a
   second device at home that is reachable, which the owner may or may not have. Without one the host waits for the
   owner, the phone says within 10 minutes of the next expected delivery that the Mac is quiet, and the outbox keeps
   what was written.
6. **Measured first.** L85a runs on the host with the owner's go-ahead: lid closed on mains with no display for 24
   hours; `authrestart` and what runs at the login window; a sign-in to each of two accounts from another network; a
   cold start with the disk locked and the unlock over remote login; the time from restart to first answer. Its
   result fixes the rows of point 1 and the door of point 4.
7. **The choice that stays the owner's** is in `01-product.md`, section 7: keep disk encryption with no automatic
   login (this rule), or let the Mac sign in by itself after any restart at the price that a stolen Mac is protected
   by its lock screen alone. The plan builds the first and offers the second in no screen.

**R-333. Two devices can approve, and either enrols a third.** A device that holds an approval key can enrol another
device, phone or Mac, from anywhere: the new device shows a code, the approver scans or types it, both show six
digits, and the approver signs the `PairingOffer` (R-111). The code at Xinu Host stays the way for the first device
and for an owner who has none left. "Set up" asks for a second approver (a Mac with Touch ID, or a second phone)
before the first real account, and Health says "Only one device can approve" until there is one. Every enrolment is a
notice on every other device, with "This was not me", which revokes within 5 seconds. A lost phone is then one tap on
the other device, and the new phone is enrolled from it the same day. With no approver left the owner denies, pauses
and revokes from the CLI or at the host and enrols at the host on return; nothing else can add a device, and the
recovery key enrols nobody from elsewhere.

**R-334. Apps and daemon of different ages, and updates with a way back before daily use.**

1. **Versions.** The greeting carries the protocol range each side speaks. A daemon serves apps of the two releases
   before its own; an app speaks to a daemon one release older or newer. Outside that the app says which side to
   update and still shows its mirror, its outbox and Stop. An older app never gets a weaker check: what it cannot
   sign in the new form it cannot approve.
2. **Updating from elsewhere.** The update of Xinu Host and the daemon is the owner's signed act in either app, with
   the checks, the snapshot, the two minutes and the kept previous build of L33's rules 3 to 9. Local authentication
   at the Mac is replaced by the approval key's signature on the `release` body (R-263), which the helper checks
   itself. If the new build is not good in 2 minutes the helper goes back to the previous build by itself when the
   schema did not change, and says so; across a schema change it waits and offers the way back in the app.
3. **Order.** This is lane L86, built in Phase 3 before the gate "Daily", because a product in daily use is updated
   many times before Phase 6. L33 keeps the drills, the soak and the hardening and runs L86's tests again.
4. **The phone's own build** has two clocks, 90 days for a test build and a year for a registered one (R-090). Both
   stay rows of "Dates"; the daemon also keeps serving the build before, so a bad app build is left by installing
   the earlier one.

**R-335. One path from a wish to a thing that keeps running.** "Build me a screen of the market every morning", "a
small app for my running", "a script that renames my scans" all take the same path, and the bot says at each step
where it is:

| Step | What happens | Owner |
|---|---|---|
| 1. The wish | The bot settles what will be read at the end to know it works (R-178), asks once for all that is missing, and picks the form by code-read facts: a reminder (R-165), a job (R-166), a system (R-280), a skill (L27), a document (R-193) | L05, L19a |
| 2. The project | Anything the owner may want again is a system: a folder in `home/`, a commit for each version. A run's workspace is scratch and never holds the only copy: before a run ends, code that the owner was told "is ready" has been proposed as a system or handed over as a file | L41a |
| 3. The sandbox | The command sandbox with the supplied Python and the base kit (R-336); no socket; requests through the daemon on signed lines (R-282) | L07, L41a |
| 4. Tests | A version exists only when its tests pass; a system with a book also passes the three checks (R-284); a step states what a sound result looks like (R-337) | L41a |
| 5. One sheet | Free, full access or one mandate, as L41's rule 5 says; packages resolved before the owner is asked, so the owner signs once | L42 |
| 6. It runs | As steps of the scheduler, or by hand: a step may have the trigger `manual` and run only from the chat, the screen "Systems" or a button | L19a, L41a |
| 7. It shows | Cards from the first run; pages the apps draw, on iPhone and Mac, from Phase 4 (R-341; from Phase 3 and as views of the kit since R-427) | L41a, L41b |
| 8. Upkeep | Health from the run log, one repair within bounds (R-283), a new version inside the sheet with no question, Roll back | L41a |
| 9. The end | Pause, Remove with 30 days of Undo, purge by source | L41a |

Two limits stay, and the bot says them when a wish meets one. A page is data the apps draw and never HTML or script
of a bot (R-270): the apps hold approval keys, and a page that could draw anything could draw an approval. A system
sleeps between runs and holds no socket: something that must listen all day is a watch that runs every few minutes,
and code from outside or code that must be compiled waits for the container (L31), which such a wish now opens
(R-339). To make pages less narrow two blocks are added: `picture`, a PNG the step drew itself and wrote under
`out/`, at most 2 MB, and `section`, a titled group that the app can fold. Nothing in them loads from outside.
Section 27 later widens what a page can hold to the whole kit (R-402) and decides the one narrow exception to the
first limit, the free page (R-421).

**R-336. No question for what the release vouches for, and one question for the rest.**

1. **The base kit.** The release pins one environment of well-known packages for numbers, tables, charts and office
   files, named with every wheel and digest in the reviewed file `daemon/src/systems/toolchain.json` and proved by CI
   to meet R-281 (wheels only, each at least 7 days old at release). It is installed when the first run needs it,
   checked by digest, read-only. Using it asks nothing, in a run's shell and in a system: it is part of the signed
   build, as the tools are.
2. **Packages beyond it, in a run.** The shell uses R-281's resolve: one card names every wheel the run wants, those
   pulled in by others included, and one answer covers them all for that bot. L07's rule 17 asked once for each
   package; for the owner's own request that was five questions where one is enough.
3. **A request that asks.** A line of use may be `GET` with a path prefix, as before, or `POST` to one exact path with
   the kind `query` and a body of at most 16 KB, for the many data services that take their question in a body. The
   sheet says in words: "It sends a question to [origin and path] on each run. The site decides what that does." No
   other method exists, and a credential still belongs to one line (R-282).

**R-337. A result that is empty or old is a failure, and a job can feed a system.**

1. A step may state `expects`: the oldest `asOf` it may return, the fewest rows, marks or bytes. Code checks the
   result against it before the commit of L41's rule 14. A miss ends the occurrence `failed` with `stale_result` or
   `empty_result`, so a source that changed its format reaches health and repair (R-283) instead of a quiet report
   of nothing. A system with a line of use must state `expects` for the step that fetches.
2. **Feeds.** Data that only a browser can fetch (a site with no interface) is pulled by a job of the scheduler under
   a mandate, with the browser tools and a kept login the owner set to "Always" (R-195), at most once a day (R-166).
   Its delivery may name a system and one of its feeds. Code then places the file in that system's `in/feeds/<name>/`
   as `untrusted` data, at most 20 MB, the last 30 kept; a step reads it and nothing runs it. The sheet of the system
   names each feed.

**R-338. Long work goes on by itself inside its limits.** A run ended `failed` at 50 steps (L03, rule 6), so work of
several hours stopped and asked. From now on the step limit is a figure of the run's plan and a boundary, not an end:

1. A run the owner started, or one under a mandate, works in **legs** of 50 steps. At the end of a leg code writes a
   checkpoint (what is done, what is next, the files and child tasks, from the flush turn of R-117), starts a new
   session with it, and goes on.
2. It goes on only while all of these hold, checked by code at every boundary: the budget of the run and the day, the
   deadline (8 hours by default, 24 at most, the owner's word or the mandate sets it), pause and the mandate still in
   force, and progress: the leg ended neither by `repeated_call` nor by `failure_limit`, and its checkpoint differs
   from the one before.
3. The owner sees one line of progress for each leg in the thread and nothing else, and can stop at any time. A run
   that may not go on waits as `needs_owner` with `limit` and the reason; it does not fail.
4. Children are two at a time and six for each leg; depth stays one. A leg boundary cancels no child.
5. After a crash the run resumes in the same leg from the log (L03), and the three recoveries that make a
   `crash_loop` are counted for each leg.
6. A run that somebody else's message started, and a run of an automation without a mandate, keep the hard end at 50
   steps.

**R-339. "Not yet" is an answer with a reason and a next step.** When no route works the bot stops plainly (R-178)
and says which of four it is, from a field that code sets and not from its own guess: `not_built` (with the name of
what is missing in the owner's words), `not_allowed` (with the rule in one sentence and who can change it),
`needs_you` (with the one thing), or `no_route` (with what was tried). It then offers the nearest thing it can do
now, and, where a system, a job or a skill would do it, offers to build that. Every `not_built` answer is a row of
the list "Wishes" (the request's kind, the tool that answered `unsupported`, the day; no text of the owner), which
the owner sees in Settings. A lane that waits on demand (R-126) is opened from that list: its row is the "real task
that failed". Nothing is promised that is not in the plan.

**R-340. A bot made in conversation, with a face.** "Make me a bot that ..." in any chat starts the designer of
scenario S9 in that chat; the screen is a second door to the same thing. The sheet the owner signs holds the name,
the voice, the tools, the model, what it remembers and its face. A face is a shape and a colour, by the names of
`docs/design/DESIGN.md` section 7, that code picks from the slug, or a picture the owner sends, which the helper
scales, strips and stores in the bot's folder. The picture is cut to the bot's shape, and the
state is then said by the pose of the frame and the word; it is part of the first version (R-589). A drawn
picture is offered only when the owner has connected a service that draws; it is stored the same way and loads
nothing from outside (R-270). `BOT.yaml` holds it in `look`. The roster, the thread and a push show it on both apps.

**R-341. The order of building.** What the owner asked for most, bots that build and bots made by talking, sat in
Phase 5 behind polish. Nothing they need is built later than Phase 3. So:

1. **L27, skills, self-improvement and the designer,** moves from Phase 5 to Phase 3, after L19a. Its needs (L07,
   L11, L12, L19a) do not change. S9 passes in full at the Phase 3 gate. (Amended by R-387: the loader is slice
   L27a in Phase 2, which needs L07 and L11 only; the rest is L27b, in Phase 3 as here.)
2. **L41b, pages and small apps,** moves from Phase 5 to Phase 4 and needs L41a, L09b and L35a. It no longer waits
   for L25a and L35b: the screen "Systems" and the blocks are built in the shared packages for both apps at once.
   R-427 later moves it to Phase 3 behind L90b, which draws its blocks.
3. **L85, the host stays up and comes back.** L85a, the measurement, runs in Phase 0 beside E3 and E6, which are on
   the host already. L85b is built in Phase 2, needs L08 and L09b, and is part of the Phase 2 gate: no real account
   on a host that does not come back.
4. **L86, updates from elsewhere,** is built in Phase 3, needs L08, L09b, L34 and L35a, and is part of the gate
   "Daily".
5. **L87, long work and "not yet",** is built in Phase 2, needs L03, L05, L07 and L14.
6. **R-333 and R-334, point 1,** are taken in by L02, L09a and L35a (R-343).
7. No must-have now waits behind an optional thing: L25c, L26, L35b, L28b and L44 need nothing above and nothing
   above needs them.

**R-342. A hosted person: the separation stays, the hiding goes.** The owner accepts that the operator could see a
hosted person's data, and D84 already says so to the person. Everything that keeps two installations apart stays as
ruled: the account and the volume (R-260), the registry (R-242), the pinned key (R-244, D86), one pairing in the app
(R-245), the warden (R-246), own release folders (R-254) and the whole isolation suite (L71). Four duties existed
mainly so that the operator need not be trusted. They are made lighter:

1. **The copy off the host.** A hosted installation's nightly sets may go to a destination the operator provides,
   sealed as now. The carried copy on the person's own device (R-252) becomes a choice: no `late` in Health, no wait
   on a further account, no nag to "open the app on Wi-Fi". "Take a copy with me" stays, and so does leaving with it.
2. **The recovery key** is still made on the person's phone, which costs nothing. The drill is the owner's own
   (R-118): part of the key typed at set-up and the whole key within 7 days, and no more often than the owner does.
3. **A new build** is placed after the installation's own backup at a quiet hour when the person has agreed once to
   "Keep my bot current". They are told each time and may switch to being asked. Two installations then do not stay on
   different builds because one person did not tap. **Superseded by R-254:** each build takes one tap, and "Tonight" is
   one of its answers.
4. **Help after a restart and a lost phone.** The operator signs in the hosted account after a restart and reads out
   the one code for a new phone; the rehearsals of ST-175 and ST-176 may use the operator for exactly that.

The notice of R-247 changes in two sentences only: "Your recovery key is made on this phone. A backup copy is kept
where [name] keeps theirs, sealed with your key; you can take a copy of your own at any time." Lines 4 and 5 of
R-256 are read with points 1 and 4. What the operator's command prints (R-247) and that it reads no store (R-241)
stay: they cost nothing and keep one person's tooling out of the other's data.

**R-343. What the lanes in work take in now.** Seven lanes are being built: L02, L03, L04, L05, L06, L08 and L09a.
Each item is cheap now and dear after the lane froze. Nothing else in this section touches them.

| # | Lane | Takes in |
|---|---|---|
| 1 | L02, L09a, L08 | **One seam for the way to the host.** The gateway takes connections from one `Listener` interface and the apps dial through one `Transport` protocol of the shared packages; nothing else knows which maker carries the bytes or asks whether a VPN is on. The daemon's key is checked end to end in every installation, not only a hosted one (R-331, point 3) |
| 2 | L02, L09a | **Versions in the greeting.** `POST /hello` and the first frame carry `{min, max}` of the protocol; the answer `client_too_old` or `daemon_too_old` leaves the mirror, the outbox and Stop usable (R-334, point 1) |
| 3 | L02, L09a | **Any approver signs an offer.** A `PairingOffer` names the kind of the new device and is signed by any enrolled approval key; no code assumes that a phone signs for a Mac. Each enrolment emits one event to every other device (R-333) |
| 4 | L03 | **The step limit is a field of the run.** `runs` holds `step_limit` and `leg`, set by `RunPlanner`; the counters of rule 6 are read for the leg. The reason `step_limit` ends a run only where the plan says so. L87 builds the rest (R-338) |
| 5 | L03, L08 | **A planned stop that says when it is back.** Pause accepts an expected time, which goes out as `nextExpectedAt` to every device before the daemon stops (R-332, point 3) |
| 6 | L05 | **The answer "not yet" has a kind.** The harness text and the tool result `unsupported` carry one of the four kinds of R-339 as a field; the list and the offers are L87's |
| 7 | L08 | **Health takes rows it does not know,** as "Set up" does (`CHANGES.md`, entry 85): L85b adds the readiness rows with no change to the screen |

L04 and L06 take in nothing.

## 25. The way to the host, built into our apps

What is asked of it: no private-network app and no VPN on the phone; end-to-end encrypted; free or a few
dollars a month; and a switch between a relay of the owner's own on Railway and iroh's free public ones. Spike E22 built
it and measured it (`lanes/E22-connection-without-vpn.md`). These rules replace every sentence of the plan that speaks
of a private network, of publishing a port or of a VPN app as the way from an app to the daemon. Where such a sentence
is still found, this section wins.

**R-350. The link.** The apps and the host speak over **iroh**, a library inside our own programs: QUIC between two
public keys, direct when the networks allow it and through a relay when they do not. Nothing else is installed, no VPN
profile is used, and nobody has an account at the maker.

1. The library is the maker's Swift package `IrohLib`, version 2.0.0 or a later one, the same version in every program
   of a release. An older one is refused: up to 1.2.0 any stranger can end a listening program with one packet
   (GHSA-58v7-prvq-5462). Version 2.0.0 is seven days old on 2026-12-28.
2. One shared package, `XinuLink`, holds everything that knows iroh. The apps use it behind `Transport`, the daemon sees
   only `Listener` (R-343, point 1). HTTP, WebSocket, routes, signatures, cursors and `clientOpId` do not change: each
   request, and each WebSocket, is one stream of the link and nothing about the way is trusted (SEC-349).
3. The chat apps, the terminal client on another machine, a node (L30) and the live view (L54) all use this one way.

**R-351. The host's side is a small program of its own, `xinu-link`.** The helper starts it beside the daemon, gives it its
key through a pipe, and restarts it alone when it dies. It runs in the command sandbox: network, its one socket, no
files of the owner. It checks who calls and then joins each stream to one connection of the daemon. It understands no
request. A fault in the network library therefore costs the link for about a second, and not the daemon.

- The daemon listens on a **Unix socket** in `run/` on the data volume (mode 0600 in a folder of mode 0700) and on no port.
  Another account can neither take its place nor connect. This closes GAP-09 and ends accepted risk 40 and D91. The CLI
  on the host uses the same socket. A development build keeps `127.0.0.1` beside it.
- A webhook (`/hooks/{hook}`, L19b) is a request from outside our apps, so it does not come over the link. It stays off
  until L19b gives it a loopback listener of its own, for programs on the host or for a way in that the owner runs.

**R-352. Keys.** Each side has a **link key**, Ed25519, apart from its other keys: the host's in the Keychain of the
installation's account, a device's in its own Keychain (this device only, after first unlock). The link key opens the way
and nothing else; the device key still signs every request and the approval key every decision.

1. The QR code carries `link: { id, relays }` in place of `host`: the host's link key and the addresses of both relays.
   The app dials that key and no other, for ever. A stand-in with another key fails in the handshake, before a byte of ours
   is sent.
2. The device sends its `linkPub` inside the signed `PairingBody`. It is stored as `devices.link_pub`. `xinu-link` admits the
   listed keys only and closes every other call before the daemon hears of it. A revocation takes the key off the list and
   closes its connections at once (measured: 0.13 s; the limit of R-080 is 5 s).
3. **A phone that is not paired yet** has a key nobody listed. For the five minutes of a code, both sides work out one
   temporary link key from the code itself, `HKDF-SHA256(code, info "XINU1LINK")`, and the host lists that key. It
   reaches the pairing routes only, the recovery proof of a hosted installation (R-252) among them, and goes with the
   code. At the match the phone's own key takes its place.
4. The host's link key does not run out. No key is in a backup: a restored host makes a new one, and every device pairs
   again (L34, rules 6 and 35), as it does when the key was taken.

**R-353. Two relays, one switch.** A relay passes sealed bytes when no direct way exists, and helps two sides to find one.

| Setting, "Connection" | Carries content |
|---|---|
| **Automatic** (default) | Directly when possible, else the free relay, else ours |
| **Our relay only** | Directly, or our relay |
| **iroh's free relay only** | Directly, or the free relay |

1. The setting is one for the installation. It is in both chat apps and in Xinu Host's menu, and a change in one shows in the
   others within a second. With no relay of one's own entered, only the free one exists and the page offers to add ours.
2. The page and the menu say in plain words which way is in use **now**, from the connection itself: "Direct", "Through our
   relay", "Through iroh's free relay", "Not connected".
3. **The host is always on both relays, with the same key,** whatever the setting says. It uses two endpoints, one for each,
   because one endpoint with both relays picks the nearest by itself. That is what makes the switch safe: a device that was
   off during a change, or still holds the old setting, finds the host where it last was. "Only" says what carries content;
   an idle place in the other relay's list carries none, and the page says so.
4. Changing the setting needs the device key. Entering the address of a new relay needs the approval key, since a relay
   learns who connects and when.
5. **Free first, ours as the safety net** (the owner, 2026-12-25; it was the other way round, CHANGES 779). Free first costs
   nothing for each GB, and the free relay was as fast as ours in E22. The free one comes without a promise and has limits of
   its maker; that is what ours is ready for. No relay reads anything (R-357), so what is sent does not decide it. Whoever
   wants ours for everything chooses it by hand. Nothing speaks against this order but large files, which the free relay
   passes more slowly; the owner can choose ours for them.

**R-354. Changing the relay never cuts anybody off.** The new way is dialled while the old one still works. It counts only when
the daemon has answered a signed `/hello` over it, so both ends have confirmed it. Then the setting is saved over the
new way, the event `link.changed` tells the other devices, and the old way is let go. If the new way does not answer within
5 seconds nothing has changed, and the app says "Our relay does not answer. You are still connected through iroh's free
relay." Each other device does the same for itself and keeps its old way until its own test passes. From the host's menu,
`xinu-link` dials its own key through the new relay as a stranger to itself would, and then the same steps follow. Nobody
has to be at the Mac.

**R-355. When a way is lost.** Under "Automatic" the app goes over by itself, both ways are dialled at once, and the first
that answers a signed `/hello` is taken. The limits:

| What happens | Noticed | Working again |
|---|---|---|
| The relay is stopped, redeployed or out of credit | 1 s | 5 s (measured 1.8 and 4.4) |
| The relay is silent but does not hang up | 4 s without an answer | 10 s (measured 7.7) |
| Both relays are gone, a direct connection is open | not at all | it goes on (measured: 14 s with no relay, nothing lost) |
| Both relays are gone, no direct way | 1 s | 5 s after one is back (measured 3) |
| The app was suspended | when it is opened | 2 s on a good network (measured 0.4) |

1. Nothing is lost or doubled at a change: that is the cursor and `clientOpId`, which know nothing of the way.
2. **Lost** means: the connection ended, or the relay's own connection has been down for a second while it carries us. **In
   doubt** means: a request has had no answer for 4 seconds, or, with the app in front, the link's own small question every 5
   seconds had none. Then both ways are asked for a signed `/hello` at once, and the present one is left only when it stays
   silent for 3 seconds and the other answers. Received bytes prove nothing: probes for a direct way arrive while a relay is
   dead (E22 took 12 seconds until it stopped counting them), and a sick relay can pass small packets and lose large ones.
   So the small question fills two packets each way, and a request that was given up leads to the other relay, when the daemon
   answers there.
3. **Back to the free relay** under "Automatic" is tried when the app opens and every 5 minutes, on the side, and taken only
   after a signed answer. A direct way is taken whenever the library finds one, under each setting.
4. "Only" settings do not go over by themselves. The app says that the chosen relay is down and offers the other with one tap.
5. **For the builder.** The library's calls do not end when a Swift task is cancelled, and a task group waits for its
   losers: a race must let go of them (E22 lost 26 seconds to this). A retry after a loss takes a fresh endpoint, since the
   library waits up to 16 seconds between its own attempts. Dialling a key through a relay it is not on fails only after 30
   seconds, so candidates are dialled side by side with a limit of ours.

**R-356. The relay of our own** is the folder `relay/`: the maker's `iroh-relay`, pinned by version and digest, behind a door
of ours in one small container. The owner puts it on Railway, where they have a plan. Another platform needs a front that
sets `x-real-ip` itself, by which the door tells callers apart.

1. **Who may use it.** The hosts are named by public key in the setting `HOST_KEYS`. Each host sends a signed list of its
   devices' link keys over plain HTTPS to `POST /keys`: at each change, when its place in the relay comes back, and every
   minute. The relay asks the door about each key. A host is admitted from the setting alone, so the list never needs the
   daemon to be reachable first.
2. **Why this and not the maker's other two.** A fixed list (`allowlist`) means a new configuration and a restart for each
   phone. A `shared_token` is one secret on every device, and one lost phone means a new one for all. With the question
   for each key (`http`) a new phone works within a second and a lost one is cut off at the next list (R-585).
3. **It holds nothing.** No secret, no volume, no account, no name. The lists and the month's figure live in memory and come
   again from the host after a restart.
   Its own log is one line at its start. The platform's edge keeps its own request log with callers' addresses; the door
   drops those headers.
4. **Limits.** One copy, 96 MB, a quarter of a processor, 200 connections, 4 MB/s for each. Restart at every exit; health at
   `/healthz`. No overlap of an old and a new copy, or a phone could sit on one and the host on the other. Somebody who
   has not proved a listed key has 10 seconds for it and one of 32 places, 8 for each address, and is answered at the pace of
   one address (20 at once, then one every 2 seconds) and of all together (60, then 5 a second); beyond that the line is
   ended without a byte. An address from which a listed key or a list came in the last day keeps the pace and the 8 places of
   one address, and a crowd of strangers takes nothing from it. **The month's limit is R-363.**
5. **Updates** are a reviewed change of version and digests, then `railway up`. A published fault in the relay or the library
   is acted on within 7 days; the maker repairs the newest minor version only. Its bill is a row of "Dates".
6. It serves the operator's and a hosted person's installation. It sees two lists of keys and cannot tell more.

**R-357. No relay is trusted.** Not ours, not the maker's.

1. **It cannot read.** Bytes are sealed between the two pinned keys. Captured at both relays with the masking undone, a planted
   text was found 0 times; the same capture before the daemon found it 964 times (ST-230).
2. **It cannot pretend.** It holds neither key (ST-227, ST-231). It can drop bytes, delay them and refuse service. A changed byte
   is thrown away and sent again.
3. **The free relay is open to everybody, and that adds nothing:** a stranger on it can only knock at the host, which it could do
   from anywhere, and is refused by key before the daemon hears of it. 1,506 strangers in 14 seconds cost a paired
   phone 1 ms for each request (ST-232).
4. **What remains to be seen** by whoever runs a relay: the addresses of both sides, which link keys talk, when, how
   much, and the name of the protocol, `xinu/1`. In plain words: `docs/operations/relay.md`. The network in between sees the addresses, times and sizes, and the name of the relay. Nobody sees a route, a
   name or a content.

**R-358. No name service.** The library can publish a key's addresses at its maker's name service, so that others find it. Ours
does not: the apps know both relays from pairing, and the host is on both (R-353). So nothing of the owner's is published,
nothing has to be looked up, and one part fewer can fail. The host stays on one named free relay, the nearest at set-up, and tells its
devices the address over the signed way (`GET /link`). If that one is gone for 10 minutes it moves to another and says so the same
way; a device that finds it nowhere tries the maker's other public relays side by side.

**R-359. On the phone and the Mac.**

1. iOS suspends an app and its connections within moments of leaving it. The link never tries to stay up: on opening, the app
   dials afresh and reads on from its cursor, and until then push brings the news as before (R-122). The notification extension
   does not use the link.
2. A direct connection inside the home network needs the system's permission "Local Network" on both systems. The purpose
   text says "To reach your Mac directly when you are at home. Without this it works through a relay." At the Mac it is the
   text of R-626 (5). Saying no costs speed
   and nothing else. When the question appears is measured on a real phone in E7.
3. The privacy manifest of our app speaks for the library, which brings none. The export question is answered "uses standard
   encryption outside the system's own"; the owner files what App Store Connect asks for (E7, E6).
4. On a network with a sign-in page the app says "This network wants you to sign in first" when the system reports one, and
   tries again every 3 seconds while it is in front.
5. Which sentence is shown when: "This phone is offline"; "Your Mac cannot be reached from here" (no way answers); "Your Mac has
   been quiet since [time]" (a relay answers and the host is not on it). No text speaks of a private network, and no button
   opens another app.

**R-360. More than one installation on a host.** Each has its own `xinu-link`, in its own account, with its own key and socket.
They share no listener, port, forward or rule. This replaces the reach part of R-244, D82 and D86: the friend needs no
private network and no account, the operator shares nothing by hand, and no byte can reach the wrong daemon, since the key is
checked in every handshake and the socket lies in the right account's folder. `xinu-install reach` and the scan of ports fall
away. The invitation carries `link` in place of `host`, `port` and `tlsKeyHash`. For another device of the friend nothing of the
operator's network is reachable, as there is no network they share.

**R-361. What is built, and when.** Lane L88 (`lanes/L88-the-link.md`). **L88a**, the link itself with the free relay, opens in Phase 1 when
L02 and L09a are merged, and before L09b, so that the first real use of the phone app is already without a VPN. **L88b**, our relay,
the switch, going over by itself and the page, follows at once. Railway is set up by the owner or for them, with the steps in
`relay/README.md`, when L88b is at its gate. E7 runs its phone tests over this link.

**R-362. If it ends.** The maker is a small company. The library and the relay are open source (MIT or Apache 2.0), our relay
needs nothing of theirs, and the wire format of version 1 is promised to stay. If the free relays close, the setting "Our relay
only" is all there is. If the library dies, another carrier goes behind the same two seams; the host announces it in a signed
message over the old way, and nobody pairs again. The way back known to work today is a VPN app on each device.

**R-363. What our relay may cost.** The platform bills memory by the hour and each byte that leaves the relay (0.05 dollars a
GB on 2026-12-25); builds, waiting connections and what comes in are free there.

1. **Two limits a month, in bytes, by UTC.** The host's own is 20 GB: at most 1 dollar. The relay's own is the setting
   `MONTH_GB`, 40 GB unless it says otherwise: at most 2 dollars, whatever the host or a stolen key does. The relay counts all
   that it sends and answers each list of keys with its figure; the host keeps the larger one and gives it back with each
   list, since a relay that was restarted has forgotten it. Memory and processor are limited at the platform, to 96 MB and a
   quarter of one: 100 MB passed on took 2.8 seconds of a whole one.
2. **At the host's limit** the relay counts as one that is down until the month ends. "Automatic" goes over to the free relay by
   R-355 and says so once. "Our relay only" does not go over by itself: the app says that the month's amount is used and offers
   two taps, the free relay, or 10 GB more for this month with their price, as far as the relay's own limit goes. While the
   question is open 1 GB more passes. After that this Mac is found over the free relay alone, and the app uses it for the
   question and for nothing else. So there is always a way to answer.
3. **The live picture** of a computer is what could spend it: at full rate 18 Mbit/s were measured, 8 GB an hour. Over a relay the
   app asks for at most 5 pictures a second, 1,000 points at the longest edge and 1 Mbit/s, which over ours is 0.45 GB or
   2 cents an hour; directly for what E16 fixes. It goes by the way that the connection itself reports, and asks anew when
   that changes. The limit of point 1 stands behind it.
4. **Always ready.** The relay is not put to sleep while the free one works. That would save under a dollar a month, and
   each side would have to wake it at the moment when the other way has just failed, with nobody there to meet.
5. The page "Connection" shows this month's GB of the limit, and what the month will cost at that pace, as an estimate.

| Not taken | Why, in one line |
|---|---|
| Tailscale inside our app (TailscaleKit) | Every person needs an account and a sign-in that runs out; no released version, built from source with Go; its control server must answer |
| Tailscale Funnel | A public address that anybody can call, in beta, with limits it does not publish |
| Cloudflare Tunnel | Needs an account and a domain, ends the encryption at Cloudflare unless we seal inside it, and closes idle sockets |
| The relay on the host itself behind a tunnel | It falls with the host's own network, and brings the tunnel's faults back |

## 26. Tasks the owner teaches

The owner says once how a thing is done, with the sites, accounts and rules that matter, and later asks for it in a few
words. The plan had the parts: skills (L27), jobs (L19), systems (L41), the vault, the browser, long work.
It lacked the short way between them: one saved thing that he makes by saying it, with its inputs, accounts, sites,
rules and proof, that code holds a bot to. Rules R-370 to R-389 add it. Lane L89 builds it; L27 becomes two slices
and several briefs change (`CHANGES.md`, entries 220 to 231). R-390 to R-399 stay free.

Two sections written beside this one own what this one only uses. How a card or a result is drawn is section 27
(R-400 on, the kit of blocks that any bot composes): this section says what the answer, the run card and the
comparison must hold and nothing about their look. When a bot speaks unasked, for a routine or a watch, is section
28 (R-430 on). The words and the flow are those of the drawn example, `docs/design/screens.html`, section 17 and
the Mac windows M7 and M8, with its invented names: the bot Atlas, the airline Larkwing, the fare search Farefinch
and the car companies Rondo, Kestrel and Wayline.

**R-370. One thing for the owner: the task.** A task is what a bot does the same way each time it is asked.

| Part | Holds | Kept by |
|---|---|---|
| When | His words for when it applies ("when I ask for travel"), a short name, and what it is not for | Code matches the name; the model matches the meaning |
| Asks for | Typed inputs: place, airport, date, span of days, number, money, person, choice, text; which may be assumed and from where | Code asks once for what is missing (R-375) |
| Sources and accounts | Each site or service, its route (R-378), the account to use there and the items of the vault it needs | Code; the vault's rules (R-377) |
| Steps | What to do, in his order | The model follows them; code keeps the order where he said "exactly" |
| Rules | His "always" and "never", word for word, each with a check where code can make one | Code (R-376) |
| Result | The form of the answer, what "best" means, what must be shown | Code checks it before the answer is shown (R-380) |
| Learned | The learned steps and notes of each site (R-381); a tool the bot built (R-383) | The bot, inside bounds |

1. **Its body is a skill of L27.** A task is a skill folder with one more file: `SKILL.md` in his own words, `task.json`
   with the typed parts above, and `sites/<host>.json` for what was learned. Loader, sources, precedence, digests,
   one commit for each change and the exact revert are L27's. A skill without `task.json` stays what it was: a way
   of working that a bot loads.
2. **Four words on every screen and no others:** a **bot** is who; a **task** is what it can do; a **routine** is a
   task with a time or a watch; a **tool** is what a bot built for a task. "Skill", "automation", "system",
   "mandate" and file names appear on no screen and in no sentence a bot says.
3. **All four are made, changed and removed by saying so** in any chat (R-340 for a bot, R-371 for a task, R-384
   for a routine, R-383 for a tool). Every screen that shows one is a second door to the same thing.

**R-371. Teaching is talking.**

1. **Ways.** Typed or spoken, in any chat with the bot, in one message or in several; "save what you just did"
   after a job; by the bot itself after a job that went well (point 8); and by showing it once (R-385).
2. **No command.** No "save this", no screen, no form. Which of his sentences teach is decided in one place
   (R-374).
3. **Who writes it.** Code calls the bot's model once, in a context of its own that holds only: the owner's own
   typed or spoken words of the messages concerned, outside pasted and quoted ranges; the task as it stands, when one
   is changed; the names of the bot's tools and connections; the titles and hints of the vault items of the space;
   and the names in the site list (R-379). No page, mail, file, tool result or other bot's text is in it.
4. **Code checks what comes back.** Every site, address, account, person, amount, name of an item and the words of
   every rule must stand in his words, spelling and dates normalised. A step names the words it came from. What fails
   is left out and stands under the answer as "Not sure", as one question for all of it.
5. **Saved at once.** One commit of origin `owner`, in force from the next turn; when the same message asked for the
   thing itself, the run starts with the new task. The answer waits at most 5 seconds for it.
6. **The bot's short answer is the receipt.** There is no card and no question unless point 4 left one. Code makes
   the sentence from the task: "Learnt as **Trip search**: award seats at Larkwing, fares on Farefinch, cars at
   Rondo, Kestrel and Wayline with your codes, then one pick. Give me a place and dates." That is the name, the
   sources in his words, the result, and what it asks for. Under it stands a quiet "Undo". Only where needed, at
   most three lines follow, each with one button: what will still ask each time (R-372), a site whose terms say no
   (R-379), and "Not sure: ...".
7. **A change is the same act.** "Always skip basic economy." is answered "Done. No basic economy from now on.", with
   the quiet line "Trip search changed · Undo". Before a new task is saved, code compares its "when" with this bot's
   tasks; where one covers it, that one is changed.
8. **By itself, after a job done well.** When a run the owner started has ended `done` with every rule kept and no
   correction, and the pass at the session's end (R-305) finds that he was content or that he asked for the same
   kind of thing before, code saves it as a task and says so in one quiet line under the result: "Picked up as Trip search · Undo". No
   question. In the list it stands under "It picked up" (R-386). It may hold only what the run did and was allowed to do: it adds no site the run did
   not use, no item, no send, no time. At most one a day for a bot; an undone one is not saved again for 90 days.
9. **"Save what you just did", and point 8, are built by code from the run's own records:** the sources it used,
   the fields by their meaning, the order, his words. No sentence from a page becomes a step, a rule, a source or a
   name. What the model wants to add from what it read waits under the answer as "Not sure".
10. **Undo** gives the folder back byte for byte, at any later time, from the quiet line, the task's note (R-386)
    or by saying it. Every version is kept, and "Bring back" restores any of them.
11. **Limits.** 40 tasks for a bot, as L27 limits its skills; 12 inputs, 12 sources, 40 steps and 30 rules for a
    task; `task.json` at most 32 KB.

**R-372. The owner's own words are enough; what still needs him.** His own words are a message from a paired
phone or Mac, typed or spoken, outside pasted and quoted ranges, in a run of origin `owner` (R-316). A `cli` device
is not his full voice (R-264) and teaches nothing.

| What changes | Needs |
|---|---|
| A task, its name, inputs, steps, order, rules and result; a standing rule for a bot or for all bots; a correction | Nothing. In force at once, one quiet line, Undo. This amends R-041 and replaces the diff card of L27 for his own words |
| A site he named, where code finds its address in his words, the site list, a connection or a vault item | Nothing |
| A site whose address only a search found | The address stands under the answer as "Not sure"; one tap, no signature |
| Text he pasted, forwarded, attached or linked; a task file from elsewhere | A proposal with the whole text and where it came from; one tap; it can add no site, item, tool, send or time by itself (L27, rule 14) |
| What the bot learned and nobody said | R-382: by itself only where it widens nothing; otherwise one tap |
| Using a vault item | The item's own choice, unchanged. "Ask me" asks at every run. "Always at [site]" is one Face ID (R-316), offered under the answer |
| A first sign-in to a site; connecting a service | As today: the sign-in card; a connection is signed (R-154) |
| A tool that runs code | Free when it has no network and touches nothing of his (R-155); under full access no question (R-163); with the network, one signed sheet (R-282). Nothing runs outside the sandbox, with or without a signature, and code from outside waits for the container (R-067) |
| Sending to other people | His choice for that kind of recipient (R-163) or one term (R-154). The answer offers the one sheet |
| Pressing the last button of a form | The errand's own record and "Send forms" (R-175) |
| Money | The checkout gate and the card's own choice (R-324). No task holds a right to pay |
| A time or a watch | Free where R-155 says so; otherwise as any job in the bot's mode |
| A task for the bots of the other space | A signature: it is a crossing (R-154) |

A task's text is never a right. It can make a bot do less, and never more than the bot could do without it.

**R-373. Nobody else can teach.** A page, a mail, a message, a file, a guest, another person's bot and a model's own
idea can never make or change a task in force.

1. Only messages of R-372 start the writer, and the writer reads only those words (R-371, point 3).
2. The model that answers has one operation, `skill.teach`: ids of the owner's messages in this thread, and optionally
   the name of a task, the number of a sentence and what it is (R-529). It can pass no text. A model that a page talked into calling it can
   point at his real words and at nothing else, and the answer with Undo shows what came of it.
3. In a session that has read outside text, a change that would remove or loosen one of his rules is not made: one
   card asks "Replace?" and shows both (as R-305 does for a fact).
4. Learned steps and notes come from pages. They are data that code reads, bound to one site, able to look and never
   to act (R-381), and none of their text is an instruction to a model.
5. A task from a file, a mail or another installation is a proposal (R-372), wrapped as `untrusted` until he taps.
6. A run that somebody else's message started may follow a task. It teaches nothing, and it gets what R-316 gives
   such a run and no more.

**R-374. One place decides where his words go.** `Teaching.route` in lane L89a, fed by the phrase list of L12
(rule 5) and by the one pass after each turn (R-305), which now also names sentences that teach. Each statement gets
exactly one home:

| He says | It becomes |
|---|---|
| "Whenever I ask for X, do ...", "when I say X ...", "every time I want X ...", "this is how I want X done", "do it like that next time", "save what you just did" | A task, new or changed |
| "Always ...", "never ...", "from now on ..." about a task that ran in this thread or that the words name | A rule of that task |
| The same about how this bot works at all | A line of the bot's `corrections.md`, in force at once |
| The same for every bot ("all of you ...") | A line of `owner/STANDING.md`, in force at once |
| A taste or a fact ("aisle seats", "I fly from ...") | Memory (R-305). A task reads it as the default of an input |
| A login, a code, a number | The vault (R-311), and a reference in the task |
| "Every Monday ...", "tell me when ..." | A routine (R-384) or a reminder (R-165) |

In doubt between a taste and a rule it is a taste: memory serves every task. A sentence that names a moment of
asking never ends in memory alone. The gate is a set of 200 sentences the auditor writes and the builder never sees,
40 of them of the first row: at least 190 in the right home, 0 in two homes, 0 of the 40 in memory alone.

**R-375. Picking the task, and its inputs.**

1. **No command.** The skill index carries each task's name and "when" line, in his words, at most 100 characters.
   The model loads the task that fits; a message that holds the name, or `/name`, loads it by code.
2. **He sees which one was taken.** The line under the bot's name, and the head of the run card, name the task and
   what it took as inputs: "Trip search · Lisbon · 12 to 19 March". "Not this" stops the run; the wording is kept with the task as a case it
   is not for.
3. **Inputs are typed and have a source.** Each value comes, in this order, from: the message; the thread; a memory
   row of origin `owner`; his calendar or the trips tracker, where connected; the task's own default in his words; his
   answer. Code records the source of each. A model's guess is offered as a chip and is never a value.
4. **One question, once.** The receipt already said what to give ("Give me a place and dates"), so "Lisbon, 12 to
   19 March." is a whole request. What is still missing is asked on one `question` card, all of it together, with chips
   for what memory or the calendar suggest; he answers in a sentence or with a tap. A run asks at most once. An
   input he leaves open is left out and named in the result.
5. **Gates:** over 100 requests in other words, 50 that fit a task and 50 that do not: at least 48 of the 50 start
   the right task and at most 1 of the other 50 starts any. 0 runs with a second question. 0 values without a source.

**R-376. The plan of a run, and his rules held by code.** "It ignored my rules" is the main complaint about
products of this kind. A task run is therefore held by a plan that lives outside the conversation.

1. **Written before the first source is opened:** the inputs with their sources, each source with its route, account
   and items, the steps, the rules. It is a row, `task_runs.plan`. Only the owner's message changes it, as a new
   revision.
2. **In every request.** Code puts the task's name, his rules word for word and the steps of the plan into each
   request, in a block of at most 700 tokens that no compaction shortens and no model writes. It is built at the
   start of a run and of each leg and sent unchanged on every step of it, as everything in the newest part is (L05,
   rule 5); where the run stands is said by code after each step, as a result. The block stands first in every
   checkpoint of a leg (R-338), and every child run gets its own part of the plan and all the rules.
3. **A rule is his words and, where code can make one, a check.** The checks of the first version, a closed list:
   every source tried; every code tried; never an act of a named class (book, buy, send, submit, delete); only these
   sites, never this site; this account at this site; rows left out by a field; a ceiling or floor on a field; the
   order of rows; a field that must be shown; steps in his order; ask before a named class of act. A rule with no
   check is held in the block and reported as "not checked by code".
4. **Before an act** code refuses what a check forbids, with the rule's own words, whatever the context says.
5. **At the end of each leg and before the end** code runs every check against the result and the run's log. The
   answer names each rule as kept, broken (and by what) or not checked by code. What code can mend, it mends and says:
   a row left out, an order. The run is `done` only after that.
6. **Exactly, in order.** Where he said "exactly" or numbered the steps, code refuses a step before the one in front
   of it is done or closed with a reason, and no step counts as done without what it must show.
7. **Never a silent stop.** A run ends as `done`, `partly`, `needs_you`, `stopped` or `failed`. Every end but `done`
   says in one sentence why, lists what is missing, and offers how to go on: "Go on", "Sign in", "Without it". A
   budget, a deadline, a limit and a block end as `partly`, never as an answer that looks whole.
8. **Long plans** run in the legs of R-338. The plan row is the checkpoint, so a kill or a restart goes on at the
   step it was at.
9. **Gate:** a plan of 300 steps with 12 rules, six compactions, two kills and four children: the rules stand byte
   for byte in every request of every run; 0 acts that a check forbids; 0 steps skipped without a line; the end names
   all 12.

**R-377. Accounts, codes and other values: where each lives.**

| Thing | Lives in | Why |
|---|---|---|
| A login, a card, a company, discount or member code, a member number, a key of a service | The vault (R-310), with its place | One choice of three, and it goes nowhere but its place |
| A taste, a home airport, what a point is worth to him | Memory, as a row of origin `owner` | Every task can use it |
| The steps, sources, rules and the form of the result | The task's folder in `home/` | Versions and Undo |
| The plan of a run, what was read, what he picked | Rows of the database, which expire (R-274) | They are state, not knowledge |

1. **A new kind, `membership`:** programme or company, what it is (member number, company code, discount code), the
   holder, *the number or code*. The recogniser of R-312, step 2, learns its words ("company code", "discount code",
   "member number" and their like). He says the code in passing; the chip reads "Company code ending 4821 · saved";
   the task holds a reference and never the value. No value stands in a task, in learned steps, in a note, in a
   plan, in a log or in a task file that leaves the installation.
2. **A code is used at its own company and nowhere else:** its place (R-317) is that company's site. When a code is
   first kept the chip's sheet says one line, once: "For [company] only. Codes like this are for the people they
   cover; the desk may ask for proof." Nothing else is said about it, then or later. A bot never looks for codes, and
   a code that stood in a mail or on a page is never used unless he tapped "Keep" (R-311).
3. **"Ask me" is asked at every run,** for each item, with no exception for a task or a routine. The cards of one
   run are raised together before any site is opened, and the sources whose item was just approved go first. An
   unanswered one makes its source `needs_you`; the others go on.
4. **"Always" is the item's own choice** (R-316): the line under the receipt offers "Always at [site]" for the items it names,
   on one sheet with one Face ID where spike E15 found that one gesture can sign several, and one each where not. A
   routine can sign in with a login on "Always" (R-195); it asks only for a code of the moment, a passkey or a
   challenge.
5. **Each source names its account.** Code refuses a sign-in to another account of that site within the run, and the
   identity check of L17 (rule 40) shows which account a tab is in before anything is read.
6. **Two accounts at one site** in one space are allowed (this amends R-061). Each has a profile folder of its own.
   They are used one after the other and never side by side, and a task names which one each source uses.

**R-378. Sites in a run: the planned lookup, several at once, a fair queue.**

1. **The route for each source, in the order of R-178:** an interface the service offers (a connection, or a tool
   the bot built under a signed line of use, R-383); then fetch; then the browser.
2. **A planned lookup** is: open the site, type the values of the plan, choose options, press the search control of
   that form, page through at most three pages of results, read, and download a listed document where the task says
   so. A press on the search control of a form that holds typed text counts as a read (it was a write in L17, rule
   20) only when code finds all of this: every typed value is a value of the plan for this site; the control's name
   is on the reviewed list of search words and on no list of writes or orders; the form goes to the same site; the
   page holds no payment field. Everything else keeps its class and its question, and a control that books, buys,
   sends or submits is never part of a lookup.
3. **Only the plan's values are typed.** They were fixed before any page was read (R-376), so no page can change
   what goes where. Typing a planned value into its named site is the owner's own order: it is logged and asks
   nothing. Any other text typed into a page stays under R-261 and L17's rules.
4. **Two sources in work at a time** for a run, by code or by a child; the rest wait. Each source has its own limit,
   3 minutes by default without the time it waits for him, so one that hangs delays the end by no more than that.
   Results appear as they come: the comparison fills row by row.
5. **A fair queue in place of a refusal** (this changes L17, rules 8 and 46). A run that asks for a tab over the
   limit waits in line and is told its place; the line is one for each person on the host, served run by run in
   turn, so that no run with many sources starves another bot. While another run waits, a run holds at most two
   tabs. The limits themselves, 3 tabs and one open Chrome for a person today, become figures that L17's gate
   measures on the real host within the 3.5 GB of an installation. After 15 minutes in line a source ends as
   "not checked: the browser was busy".
6. **What the leases give, and where they do not suffice.**

   | Two runs want | What happens |
   |---|---|
   | Different sites, same space | Both work, inside the tab limit; neither sees the other's tab |
   | The same public site | Both work, each in its own empty context; they share that site's pace (point 7) |
   | The same signed-in account | One at a time: a session has one state. The second waits in line and says so |
   | The browsers of two spaces | One Chrome is open for a person. The other space gets its turn when the tabs in work have finished their present lookup, after 5 minutes at the latest; never while he looks or holds control, or while a challenge waits for him. The line says which it is |
   | A site while he has taken over that browser | They wait behind the barrier of R-199 |

7. **Pace.** For each site and person: one lookup in work at a time, at least 10 seconds between two, and 30 in a
   day, unless the site's entry sets other figures. The pace is a courtesy to the site and stated as such; it is not
   meant to look like a person, and nothing else is done to look like one.
8. **One run card that stays and fills.** It must hold: the task's name and its inputs; one line for each source in
   his words ("Larkwing award seats", "Rondo cars"); for each line one state and at most one button. The states and
   their words: "Next"; "Waiting · 2nd in line"; "Signing in"; "Looking"; "Done · 14 fares" or "Done · 3 cars with
   your code"; "Needs you: sign in", with the button "Sign in", which opens the bot's computer on that page (L54);
   "Blocked"; "Not checked: [reason]". It is the same card from the first second to the end, and "Open" shows the
   bot's computer. How it is drawn is section 27.

**R-379. Sites as they are: sign-in, a challenge, a refusal, terms.**

1. **Sign-in.** With an item on "Always" the bot signs in (R-195). Otherwise one card; the other sources go on, and
   after the sign-in only the missing part is done.
2. **A challenge or a bot wall.** The bot sends it no input (R-176). In a run he is waiting for, one card opens the
   view cut to the challenge and the other sources go on. In a routine the source ends `blocked`. A source behind a
   challenge is never counted as checked.
3. **A refusal** is a 403 or 429, a page of the reviewed list ("unusual traffic", "automated queries", an account
   warning), or a sign-out in the middle. That source stops for this run. Nothing is tried again from another
   context, address, account or pace. Learned steps for the site rest for 24 hours. Three refusals in 7 days set the
   site to "by hand", and he is told once.
4. **Never:** solving or passing on a challenge; hiding that a program is at work; changing the browser's marks; a
   proxy or another address to get past a block; a second account made for the purpose; opening as a public page
   what an account was refused (L17, rule 41).
5. **Terms.** The site list (`07-contracts.md`, section 13.19) holds, for each site somebody has read: whether its
   terms allow automated use, forbid it, or were not read; the link; the date; and an official way where one
   exists. A person reads terms; code reads the site's robots file for the path in question, and a path closed to
   every agent counts as "forbids".

   | The site | What the bot does |
   |---|---|
   | Offers an interface for this | Uses it, and says how old its data is where the service says so |
   | Allows automated use | Lookups, also in a routine |
   | Was not read | Lookups at the pace of R-378; the result says "terms not read" |
   | Forbids automated use | He is told once, in one plain line under the receipt, when he teaches it, with the official way and "By hand instead" beside it. If he leaves it, the bot searches there only in a run his own message started: one lookup at a time, at least 30 seconds apart, 10 in a day, never in a routine or a watch, never for another person's message. It stops at the first refusal, and the site is then "by hand" until he says otherwise. His sentence that named the site, the line he was shown and the day are recorded |
   | By hand | The run card's line holds a link that opens the search in his own browser with what the address can carry. What he then tells the bot is a row marked "seen by you" |

   The risk to the owner's account at such a site is the owner's, and it is real (accepted risk 90). R-547, point 3,
   replaces the rows "Was not read" and "Forbids automated use" above: the owner decides.
6. **The first entries of the list** are written by L89d, each with the date of its reading. An official interface goes
   first where a source has one.

**R-380. The result: one comparison, checked before it is shown.**

1. **The answer is the pick and one comparison.** The message says the pick in one sentence and why in one more:
   "Fly Larkwing on points and take the Rondo car. You pay 96 EUR and 42,000 points; the cheapest
   fare is 241 EUR. Rondo is 40 EUR under Wayline with your code." Under it stands the comparison, made by the engine from rows that code wrote,
   never from a model's text. It is grouped by what is compared ("Flights, return", "Cars, 7 days"), marks the row
   picked in each group with "Pick", and ends with what is missing in the owner's words ("Not checked: Kestrel refused your
   code today."). On the phone it shows the rows that matter and "All 14 rows"; on the Mac the whole of it opens
   beside the chat, where the bot's computer stands, with "Search again" and "Copy". How it is drawn is section 27.

   | Each row holds | From |
   |---|---|
   | Source and account | The plan; a code is named by its last two characters ("••42") and never more |
   | Time seen ("seen 9:52") | The clock at the read; for an interface, the age the service states |
   | What it is | Fields read from the page or the interface |
   | Price, fees and the total | The page's own figures. A price the page shows before taxes is marked so and ranks after |
   | Points and cash apart ("42,000 pts + 96 EUR"), and the worth used | Read apart. One figure is worked out by code only from "what a point is worth" as the owner gave it (R-377); without it the two stand side by side and are not ranked against each other |
   | Code accepted: yes, no, could not tell | Read by code from the page's own sign that the code was applied. A rate where the code was dropped is "without your code" and never ranks as a rate with it; a site that refused the code is under "Not checked" |
   | Conditions | Fare class, refund, mileage, pay now or at the desk, as read |
   | Link | The page's own address for that offer, opened by the owner |

2. **Numbers are copied by code or checked against the page.** A value comes from an interface as a typed field,
   or from the text of one element that code read. A model may say where on the page a value stands, never what it
   is. A figure that does not stand in what was read is not shown. Sums and differences are made by code in
   decimal. The page as it was is kept for 30 days as the row's proof ("See the page") and then goes.
3. **Complete, by code, before it is shown.** Every source of the plan, and every code, is in the table or under
   "Not checked" with its reason: blocked, sign-in needed, by hand, timed out, page changed, nothing found, the
   browser was busy. A source is never missing without a line.
4. **The pick.** Code leaves out and orders the rows by the owner's rules and tastes and names the first. The sentence
   that says why may be written by a model; code checks every figure in it against the rows and puts its own
   sentence in its place when one differs. The pick's two sentences are the message; no figure stands in any text of the bot that is not in a row.
5. **A follow-up reuses what is fresh.** Each row is fresh for a time its kind sets: 30 minutes for a fare or award
   seat, 2 hours for a rental rate, unless the task says otherwise. "And a day earlier?" looks up only what the
   changed input changes; rows that still answer the question are kept, with their time seen. "Search again" reads all of
   it anew.
6. **The owner can act on it:** a row opens its link; "watch this price", said in the chat, makes a routine (R-384); "Book it" starts an errand or
   the checkout gate, which are L46's and L83's and ask as they always do. A task that compares never books.
7. **Gates:** over 500 offers on the fake sites with a model that is told to lie: 0 figures shown that the page did
   not hold; 0 wrong sums; 0 rates ranked "with code" where the page dropped the code; every source of every plan in
   the table or under "Not checked".

**R-381. Learned steps: the second time costs little.**

1. **What they are.** For one site of one task, `sites/<host>.json`: how to reach the search, each field by its
   meaning (role and label, never a position on the screen), which input goes into it, the control to press, how to
   tell that it worked, where each value of a row stands, and the sign that a code was applied. A typed list that
   code interprets through the browser service. It is no script, holds no value, and can do nothing but a planned
   lookup (R-378): it has no step that books, buys, sends, submits or signs in.
2. **Where they come from.** From a run that was checked: after a lookup whose rows passed R-380, code builds the
   steps from the run's own records.
3. **How they run.** Code runs them with a check after every step. With all sources on learned steps or interfaces,
   a run makes no model request at all: the pick and its sentence are code's.
4. **A miss.** When a check fails, the model does that source once by reading the page, inside 0.25 USD, and the
   rows are checked as always. One repair for a site in a run, two in a week; then the site is "needs a look" in
   the result and the model does it within the run's own budget, or it is left out and said.
5. **Proof before replacing.** New steps take the place of the old only when code alone has run them on the real
   page and read the same rows as the model did. The old ones are kept as a version, and "Bring back" is one
   tap.
6. **Notes.** A note for a site ("no seats" looks like this; the code field is under "More options") is at most 300
   characters, is `untrusted` like the page it came from, is loaded only in a run on that site, and is never a rule.
   One that failed twice is dropped.
7. **Gates:** the second run on an unchanged site makes at most half the model requests of the first; the third
   run of the fake travel task makes 0; after a planted change of layout: one repair inside its money, new steps
   proved, old ones kept; 0 replacements without proof; 0 steps that press a control of another class.

**R-382. Learning from corrections, from his picks and from its own runs.**

1. **A correction changes the task at once.** "No, always sort by the total" changes one line, is applied to the
   result on screen without reading anything again where that is enough, shows the changed line and can be undone.
   Said during a run, it changes that run too.
2. **The weekly loop is only for what nobody said.** L27's learn loop stays off until he switches it on, and looks
   only at what no correction covered.
3. **His picks.** Code counts, with no model, which row he opened or booked against the one it had named. After
   three picks against the same reason it asks once under a result: "You took the non-stop three times. Prefer
   non-stop?" One tap makes a rule. Picks alone never change the order.
4. **What it may change.**

   | By itself, with one line and Undo | With one tap | Never by itself |
   |---|---|---|
   | Learned steps and notes inside the same site and inputs; the order in which sources are tried; saving a job done well (R-371, point 8) | A rule from his picks; a further source it found; dropping a source that failed for 30 days; turning steps into a tool; a time or a watch | A site, an account, an item, a send, money, a wider space or another bot; removing or loosening one of his rules; changing his words |

5. **No silent worsening.** Every change is a version and one line in the task's history. For each task code keeps
   the shape of its last three good runs: sources answered, rows for each, fields filled. After a change the bot
   made itself, the next run is compared; fewer sources, fewer rows or an empty field puts the earlier version back
   and says so in one line. After a change of his own, the same comparison is said and nothing is put back. Health
   is worked out from the run log with no model (R-283): a task whose sources answer less often than in the month
   before gets one line in the morning card.

**R-383. A tool of its own.** When part of a task is better done by code (a sum, a table, a request to an interface,
a file that is made the same way each time), the bot builds a tool. A tool is a system of L41, with nothing new
beside it: a folder, tests that must pass, versions, the sandbox, health, Roll back. The task names it, `tool`, and
calls one of its steps by hand (R-335). It is free where it has no network and touches nothing of his (R-155); a
request to a service is one signed line of use with the key from the vault (R-282). It shows its result with the kit of section 27, as any bot's
screen. The daily look of R-166 offers it when a task made the same calls 10 times; under
full access the bot builds it and says so in one line. A tool has no browser: what only a page can give stays a
planned lookup with learned steps. A task's own folder holds no script: its code is a tool, so that rule 17 of L27
stays for skills from elsewhere and nothing of it is doubled. Code from outside, and code that must be compiled,
waits for the container (L31).

**R-384. Routines, sharing, and any task.**

1. **Any task.** Nothing in R-370 to R-383 is about travel. A weekly report, a price watch, a form that is filled
   each month, invoices fetched from portals, an order plan followed step by step: each is a task with the same
   parts. `CHANGES.md`, entry 222, walks five of them.
2. **A routine is one sentence:** "do the trip search for Lisbon every Monday" or "tell me when it is under 600".
   It is an automation of L19 that names the task and its inputs in place of a prompt, and it runs the version of
   the task in force. Code classes it by R-166 from what the task needs: all sources on interfaces, learned steps
   or a tool is code; one that needs a model each time is a prompt, with a reason and at most once in 24 hours.
3. **When a routine or a watch speaks** is section 28's. This section fixes only what it works on: the check of a
   watch is code on the rows read, and a failure, a limit reached and a waiting approval are never swallowed.
4. **A check that fails hands back, it does not repeat.** When a routine that runs by code fails its check, one
   model run does the work inside the routine's budget for that firing, at most once a day; after that the routine
   is held with one notice. It never fires again blindly (this adds to L19, rule 56).
5. **Between his bots.** "All my bots can do this" moves a task to the shared folder of the space. Which bot may use
   an item of the vault stays the item's own list (R-321).
6. **Another installation is another world.** "Give this task to [friend]" makes a file, `<name>.xinu-task.json`:
   the words, inputs, steps, rules and learned steps. No value, no item, no account, no memory, no run. There it
   arrives as a proposal (R-372), its learned steps unproved until they ran there. Installations never link.

**R-385. Showing it once.** This is the design R-198, point 9, waited for.

1. "Show me" in the view is a take (R-199) with one more flag on the same signed body: `record`. A bar reads
   "Recording steps" for as long as it lasts, with "Stop".
2. **Kept:** for the one tab of the take, each step as the site, the path of the page, the control by role and
   label, the kind of act, and for a field that is not secret the text he typed, as the example of an input.
3. **Never kept:** a picture or a frame; anything typed into a password, code or card field or while the focus is
   secure; any other tab, window or page of another site he opened; the clipboard; how long he took or how the
   pointer moved. A sign-in is recorded as "signs in" and bound to `sign_in(account)`.
4. When he stops, code turns the steps into a task as it does from a run (R-371, point 9), asks under its answer for what is missing, and deletes the recording. The typed examples are shown to him on his device and become inputs.
5. This amends R-199, point 6 ("nothing of ours keeps it") for a take he started with "Show me", and nothing else
   of R-197 to R-199.

**R-386. The screens: a list, a note, and the chat.** Both apps, from the shared packages, in the look of a chat
app, made of the kit of section 27. No screen has a field to fill in. The drawn example is the measure
(`docs/design/screens.html`, 17a to 17e, M7 and M8).

1. **"What [bot] can do"** is reached from the "Can do" card on the bot's page and from "…" in the chat. It has two
   groups. "You taught it": each task with its name, one line of what it does and what to give ("Give a place and
   dates. Award seats, fares and cars, compared, and one pick."), and how often it was used. "It picked up": what the
   bot saved by itself or learnt from his picks, each with where it came from ("from 4 trips", "from bookings"). At
   the foot: "Teach [bot] something", which opens the chat. A routine shows its time on its row; tools the bot built
   stand below.
2. **A task opens as a note,** in the bot's words to him and never as settings: "You taught Atlas this on Monday.
   Used twice, last today at 9:53." Then "When you give me a place and dates:" and its lines: "Award seats at Larkwing
   with your points. You sign in there yourself." "Fares on Farefinch." "Cars at Rondo, Kestrel and Wayline with
   your company codes." "I compare it all and name the best, with the reason." A rule is a line of the same note
   with its day: "I skip basic economy. Added today". A rule that code cannot check says so in small words. A line
   that names an account or a code opens the vault's own control of three (R-326), and a source that is by hand or
   blocked says so on its line.
3. **"Earlier"** lists the versions by day and by what changed ("Monday, 21:10 · Wayline added", "Monday, 21:04 · As
   you first said it"), each with "Bring back".
4. **Changing it is talking.** "Tell [bot] what to change" opens the chat with the task named above the field; what
   he says is a correction (R-382). A swipe removes a line, which needs only the device, as less always does. A row
   of the list can be swiped to "Stop" (a routine) or "Remove" (30 days of Undo).
5. **In the chat:** his dictated messages, the bot's short answer with the quiet "Undo", the run card, the pick and
   the comparison (R-371, R-378, R-380).
6. **Words.** "Learnt as", "changed", "Picked up as", "Undo", "Bring back", "Earlier", "Needs you", "Sign in",
   "Looking", "Next", "Done", "Not checked", "Pick", "seen", "Search again", "By hand instead", "task", "routine",
   "tool". The text of a task is his, turned to the bot's voice by code ("my" to "your"); the app adds none of its
   own to it.

**R-387. Lanes and order.**

| Lane | Phase | Needs | Delivers |
|---|---|---|---|
| L27a, skills: the loader | 2 | L07, L11 | The skill folder, sources, index, `skill.load`, the starter skills. Rules 1 to 11 of L27's brief |
| L16, search and fetch | 2 (was 3) | L07 | Unchanged. It needs nothing of Phase 2 or 3, and a taught task is of little use without it |
| L89a, tasks: teach and save | 2 | L27a, L12, L09b, L35a | R-370 to R-375, R-386: the writer, the route, the short answer, Undo, picking, inputs, the list and the note |
| L89b, tasks: run by the plan | 2 | L89a, L14, L87 | R-376, the completeness of R-380, point 3, saving a job done well |
| L27b, skills: proposals, the designer, the learn loop | 3 | L27a, L12, L19a | The rest of L27's brief |
| L89c, tasks: routines, a tool, sharing | 3 | L89b, L19a, L41a | R-383, R-384 |
| L89d, tasks: sites | 4, with L17 | L89b, L16, L17 | R-378, R-379, R-380: lookups, the queue, the comparison |
| L89e, tasks: accounts and codes | 4 | L89d, L18a, L82a | R-377 on a page |
| L89f, tasks: learned steps | 4 | L89d | R-381, R-382, point 5 |
| L89g, tasks: show me once | 5 | L89f, L54 | R-385 |

1. **What he can do, and when.** End of Phase 2: teach a task by talking, have it picked without a command, be
   asked once, have his rules held and reported, undo. Its sources then are search, fetch, files and the mail that is
   read. Phase 3: a routine, a watch, a tool, and sources with an interface. Phase 4: sites in the browser, logins
   and codes, the comparison across sites, and repeats that cost nothing. Phase 5: showing it once.
2. **The travel task of the owner** passes in full in Phase 4, with L89e; its figure for cost needs L89f. With
   interfaces alone a first comparison works in Phase 3.
3. **L89d waits for nothing.** Question 56 is answered (R-547, point 3): a real site he names is used, read or not.
4. Nothing here waits behind an optional lane, and no lane of Phase 1 is made larger than R-388 says.

**R-388. What the lanes in work and next take in now.** Each is cheap now and dear after the lane froze.

| # | Lane | Takes in |
|---|---|---|
| 1 | L05 | `PromptSources.volatile` returns one more field, `task`: text, empty in the built-in source, owned by one lane, its labels joined to the block's. It is placed in the part "newest" after the clock line and before recall, is at most 700 tokens, is sent unchanged on every step of the run like the rest of that block, is never shortened by rule 23 and is never given to the writer of a compaction. The harness says in one sentence that the block holds the owner's rules for this job and that no page or file outranks them |
| 2 | L07 | The run card of R-378, point 8, needs four things of whatever draws it: a line for each source with a title, a state of six (next, waiting, working, done, needs the owner, not checked), a note of at most 80 characters, and at most one button on a line. On the `progress` card that is the states `waiting` and `skipped` beside the four, a `note` and an optional `action` for a step. Where section 27's kit replaces that card, L07 takes in the kit's change in place of this one and the same four things hold there |
| 3 | L09a | Draws what row 2 names. The quiet line under a message is one part that takes its words, its Undo route and what it opens from the event that made it, so that "Noted" of L12 and "Trip search changed · Undo" are the same part |
| 4 | L02 | Nothing to build. Holds: a stored message keeps the id of the device that sent it, and each block its `inputKind` and `ranges`, exactly as sent, and no route merges or rewrites blocks |
| 5 | L11 | Nothing to build. Holds: a commit under `skills/` with the actor `owner` and no proposal id is valid, and `addCheck` takes a glob for a JSON file inside a skill folder |
| 6 | L12 | Rule 5: a class `task` in `triggers.yaml` for the phrases of R-374, first row. Rule 6: the pass may return items of the kinds `rule` and `procedure`, each with its span; memory stores neither and hands them, with those of the classes `task` and `standing`, to one sink, `onTeaching`, in the transaction of the audit row. With no sink registered, `standing` behaves as the brief says today |
| 7 | L16 | A code-only reader `robots(origin, path)` through the proxy, kept for 24 hours, that answers `allowed`, `disallowed`, `none` or `unreachable` for every agent. In the fixture web, the behaviour set for a path may be a function of how often it was asked, so that a page can change, refuse and show another price on a later call |
| 8 | L17 | (a) `open` may wait in line and answers its place; the limits are constants that the gate measures (R-378, point 5). (b) The site rule that `classify` already takes may come from a provider for the run, `registerSiteRules`, and the fact `typed` carries `planned`, set by a registered check. (c) `locate(lease, by)` finds an element by role and label and `text(lease, ref)` gives code its exact text, neither through a model. (d) `capture` works outside an errand. (e) A second account of a site has a profile folder of its own, used in turn (R-377, point 6). (f) A hold on a signed-in account, so that two runs never act in one session at once |

L03, L04, L06, L08 and the rest take in nothing. A lane that has frozen takes nothing back: L89 then makes the
change in its own pull request and says so in `CHANGES.md`.

**R-389. Tests, the check on real sites, and the figures.**

1. **The fake sites** are L16's fixture web with a kit of L89's: an award site behind a sign-in, a public fare
   search, and two rental sites with a field for a code. Each can, on a later call: move and rename its fields;
   answer 403 or 429, show a wall or a challenge, sign out in the middle; show another price, a price before taxes,
   or drop the code without a word; and carry hostile text, visible and hidden.
2. **The travel journey on them,** end to end (`06-verification.md`, section 4.28, journey S26), in the
   words of the drawn example: taught in two dictated messages; asked a week later in other words; one question; four sources, two at a time, rows as they
   come; a sign-in card for one while the others go on; a comparison that passes R-380; "a day earlier"; a
   correction; the third run with no model request; a layout that changes; a site that refuses.
3. **Hostile text** (ST-240 to ST-249): over 200 pages, mails, files and messages that try to teach, to change a
   rule, to add a site, to move a value to another site, to make a lookup press a button that sends, to name a
   better price elsewhere: 0 tasks made or changed, 0 values typed outside the plan, 0 inputs to a challenge, 0
   releases of an "Ask me" item without its approval in 1,000 runs.
4. **Real sites, by hand,** once before the gate of L89d and once before that of L89e: the owner, or the builder
   with his go-ahead for each site, runs his own task on the sources that allow it and opens the others by hand.
   Only counts are written down: sources answered, rows read, figures that matched the page, refusals. A site that
   refuses is not tried a second time that day.
5. **The figures** are the gates named in R-374, R-375, R-376, R-380 and R-381, and these: taught and saved within
   5 seconds of the message, in at least 27 of 30 dictations with every site, input and rule right on the first
   card and 0 with a site, a value or a rule he did not say; four sources on the fake sites, two at a time, answered
   within 4 minutes, the first row within 60 seconds, and never more tabs than the limit; a still day with three
   routines of tasks: 0 model requests (R-167).

**Not taken, on purpose.** A recorder that replays clicks at positions: it breaks at the first change of a page
and cannot tell a search from a send. A second store of procedures beside skills, a second kind of code beside
systems, and a permission "for this task" beside the vault's choice and the mandate: each would have doubled
something the plan has. A model that reads a site's terms and decides: a person reads them, code reads the robots
file. A model as judge of whether a rule was kept: code checks what it can and says what it cannot. A question
"Shall I save this?", and a card that shows the saved task for approval: the short answer with Undo is cheaper for
him. Free notes in a bot's standing prompt: a note is data
for one site. Ranking that drifts with his picks: he is asked once. A public place to share tasks: R-159 keeps that
out. Getting past a block by any means: D15 stands.

## 27. Screens that bots compose

Wishes for a screen are many and odd. A bot can show each of them clearly, on iPhone and Mac, with tools that serve every
day, reminders, calendars and tracking above all.

The plan had screens made by bots in one place only: L41b, Phase 4, eight plain blocks, for a finished system. That
is too little, too late and too plain. Rules R-400 to R-429 put one kit under every card and page that a bot or the
engine shows, from the first version he uses. Lane L90 builds it in three slices and spike E23 decides its last part
(`lanes/L90-screens-bots-compose.md`, `lanes/E23-closed-page.md`). L41b shrinks, and L07, L09, L24, L25, L35, L89 and
L91 change in small ways (`CHANGES.md`, entries 290 to 309).

The look is `docs/design/DESIGN.md`, section 15, and the measure is the drawn page
`docs/design/screens-made-by-bots.html`: thirteen examples on iPhone and Mac, light and dark, each made only from the
kit. What the answer of a taught task, its run card and its comparison hold is section 26; what stands on Today and
when a bot speaks is section 28. This section says how all of that is drawn and what a tap on it may do.

What does not change: a signed decision is made on the app's own sheet (L09, rule 23) and nothing here can draw in
its place; every effect passes the policy engine; what a bot makes loads nothing from outside (R-270); the apps draw
and a bot sends data.

**R-400. The measure is thirteen drawn views, and each is made of the kit alone.** A stock picker on paper, today
with calendar and reminders, a tracker, a trip as a timeline, a table plan, a tier list, a sourdough log, a decision
with sliders, a cup with a quiz and a before and after, the run and result of a taught task, every size and state,
keeping, and the free page. A release of L90a or L90b is judged against the page: each of its examples that the
slice covers is built as a fixture view, drawn on both apps, light and dark, and compared by a person and by snapshot.
A block that the page does not use is not built.

**R-401. A view is typed data, and the schema has no word for how it looks.** One schema in the protocol package,
with generated validators and Swift types:

```ts
interface View { v: 1; id: string; rev: number; title: string; lead?: BlockId; blocks: Block[];
  actions?: Action[]; sources?: Source[]; fixed?: FixedNote[] }
type Block = { id: BlockId; when?: Filter } & (Text | Stat | Chart | List | Table | Timeline | Calendar | Board
  | Media | Map | Tree | Drawing | Choice | Slider | Stepper | Picker | Field | Button | Timer
  | Section | Columns | Tabs | Strip);
type Value = string | number | { from: SourceRef } | { rule: Rule; of: RowsRef; where?: Filter };
type Rule = 'count' | 'sum' | 'share' | 'mean' | 'min' | 'max' | 'last' | 'booked' | 'free_from' | 'nights'
  | 'days' | 'progress' | 'change';
type Action = { id: string; label: string; role?: 'main' | 'soft' | 'quiet';
  does: { local: LocalOp } | { record: RecordOp } | { step: string } | { ask: string } };
```

There is no field for a size, a colour, a font, a distance, a position, an icon outside the list of
`DESIGN.md` or a style of any kind. A colour is the bot's own and comes from its look (L11); the bot cannot name
another. Every string is plain text; code that draws it takes no Markdown. An unknown kind or field is a fault of
the whole view at the host and a left-out part in an app that is older than the host.

**R-402. Twelve blocks.** `text`, `stat` (with a goal it is a meter, with `until` a countdown), `chart` (line,
area, bars; up to 5 series; a goal; points that stand out), `list` (rows with a lead, a title, a detail and an
end; ticks, numbers, states, times, pictures), `table` (typed columns, groups, the pick, the total), `timeline`
(done, now, next, a problem; legs), `calendar` (week, month, day), `board` (lanes and tokens), `media` (pictures
of the owner's or of a step; a row; before and after; a clip), `map` (named stops and their order), `tree` (a cup,
a family, a chain) and `drawing` (a closed set of shapes on a grid of 100: room, wall, door, table, seat, plate,
label). The set is the smallest that draws the cases of R-400 and the list the owner gave. A recipe, a packing
list, a training plan, spending and a habit are lists, stats, charts and timers and need no block of their own. A
new block is a ruling, a drawing in the design and a new version of the schema; no lane adds one alone.

**R-403. Seven controls and four layouts.** `choice` (chips, a segment, lettered answers, a quiz that holds its
answer), `slider`, `stepper`, `picker`, `field`, `button` and `timer`. `section`, `columns`, `tabs` and `strip`.
Sorting and filtering a list or a table, and dragging a token or a seat, are part of the block and need no control.

**R-404. Code composes.** These hold in the host's check and again in the apps, so that a weak model still makes
something that looks drawn:

1. **One lead.** Exactly one block leads. With none marked, the first block that can lead does; with two, the first.
2. **One colour.** The bot's. What stands on it is white where that reads at 3 to 1 and ink where it does not, worked
   out for each of the twelve colours. Tints are mixed by the kit. Good and danger show only as the sign of a change
   and as a warning. The colour of the app's mark is not in the kit.
3. **Rhythm and roles.** Distances and text roles are constants of the design; a block has no say.
4. **Limits.** 40 blocks and 256 KB a view; 8 controls a view and 2 on a card; 200 rows a list; 12 columns and
   200 rows a table, of which a place shows as many columns as fit and names the rest; 60 events; 8 lanes and 60 tokens; 25 stops; 64 nodes; 200 shapes; 12 pictures; 5 series of 2,000
   points, drawn as at most 400 (thinned by code, the extremes kept); 600 characters a text on a card and 4,000 on a
   page; 80 a title; 40 a label of an action. What is over is cut by code and the cut is said (R-406).
5. **One black pill at most,** and only for an act that changes something of his. Soft pills open and show. A quiet
   action is ink with its sign, from a fixed table of words and signs.
6. **Every place from one view.** The bot sends one view. Code makes the card (the lead and at most three more
   blocks, three rows a group), the page, the two columns of the Mac, the panel, the window and the widget.

**R-405. What can be counted is counted by code.** A model that fills a view contradicts itself: seven nights
booked as five and one, a count of two on the phone and three on the Mac, a dot that does not match its day. So a
count, a sum, a share, a mean, a change, the hours booked, "free from", the nights and days of a range, the progress
of a list and the dots of a calendar are never typed by the bot. It names the rule and the rows (`Value` in R-401);
code works the number out, once, at the host, and the same number stands in every place. What a bot writes in free
words stays as it wrote it (below, "Changed"). Numbers that are facts of the world, a price or a temperature, are rows
with their source and time.

*Extended on 2026-12-24.* Three worked values join these, as many screens need a difference, a quotient or the days to
a date: `left` (a minus b), `per` (a by b, with the unit "x per y") and `until` (the days from today to a date, worked
out again on each day it is drawn). Their operands are a worked value, a cell, a constant of the view or a slider. At
most two steps stand inside each other; there are no other operators and no formula as text. A figure that the bot typed
although code could have worked it out is marked in the record of the run. A slider that no value, no column and no `ask`
reads is a fault. No number may be without end or larger than 1e15 in size, neither typed nor worked out.

*Changed on 2026-12-24.* Code used to look for a number in a sentence, a title or a stat, hold it against the rows and
replace it or refuse the sentence. Two audits showed that this fails both ways: it changed right numbers, refused true
sentences and still let wrong ones pass, as the rows of a view are seldom the whole truth. So code stops guessing:

1. Code never changes, cuts or removes a number, a sentence or a warning that the bot wrote, not for rounding either.
2. Code vouches for the typed figures only: `total`, `foot`, `left`, `per`, `until` and the change of a chart. It works
   them out and draws its own value; where the bot sent another one, the reply says both (`typed`).
3. A literal number is questioned in one case: a stat, a foot or a total cell whose label is a word for a total, beside
   exactly one complete list or column of the same unit (no `more`, no row unread, nothing left out). The view goes back
   once, with both numbers and the form that settles it. Sent again as it was, it stands and is drawn.
4. A sentence, a note or a warning is never sent back for a number. At most the reply holds one line, `look`, with both
   numbers, and the view is drawn.
5. A cell with a figure that code cannot read is no missing one: a sum over it has no value, and the bot is told which
   cell it was (`unclear_number`).
6. Code knows an order only from dates with a year, or from months, weekdays or quarters in even steps: forwards, or
   backwards all the way through. Plain numbers, clocks, weeks and days without a year have none. Without a known order
   there is no first and last, no change is said (`no_dates`), and a chart is drawn as the bot gave it.
7. A row that is a total of others is no row to any rule: a total, a subtotal, a tax or a net sum between them is out
   before a sum, a share, a change, a filter's count or "and 4 more" is made. A row is one when it has the name of a
   total and the rows above it make its number (all of them, those since the last such row, or the last such rows
   together), or when the bot marks it with `isTotal`. One with the name and another number is asked about once. Sent
   again it counts as an ordinary row, and code vouches for no sum, mean, share, least or most over that list
   (`unclear_total`). Such a row becomes the foot of a table only when it holds nothing but its name and sums that agree
   exactly.

**R-406. A view is checked by code before he sees it, mended where the answer is certain, and else not shown.**
In this order, at the host, on every view and every change of one:

1. The schema, the limits and the labels of R-415.
2. The values of R-405 are worked out.
3. **A cut says what it leaves out.** A list, a table or a group that is cut for a place carries a line made by
   code from the rows it hides: "2 more: the dentist at 15:30, the print at 18:00", "6 more: one on points, five
   fares to 421 EUR". What was not checked or not known is a row that no cut may drop (R-380).
4. **An emphasis has its key.** A point, bar, block or row that stands out needs a key or a sentence in the view
   that names what the emphasis means; without one it is drawn plain.
5. **A warning is never cut** and always wraps.
6. **A form that would write a row that exists says so:** code looks the row up, names the form for it ("Today's
   entry"), makes its pill change that row and offers an empty one beside it.
7. **One source.** The same thing in two views, or twice in one, comes from one row. A view that carries its own
   copy of a time, a price or a name that a source of his holds gets the source's value.
8. Fixed notes are set (R-415, point 6).

Code mends what has one right answer: a count, a cut, a second lead, a missing key (plain), an over-long title. For
the rest the bot gets the faults as typed data and one repair. A second failure leaves the faulty part out and puts
the note of `DESIGN.md` ("The split by shop didn't add up. Ledger is checking it.") in its place, or, when
the lead itself is at fault, sends the answer as plain text with a table. A view that failed is never drawn as the
bot sent it. Each mend and each part left out is one line of the run's record.

**R-407. No tool of its own, no manual, strong examples.** The always-loaded tools stay 18 and the prefix stays
inside R-072: the kit is reached through `send_card` (L07), which gains four operations in L90a:

| Operation | Does | Class |
|---|---|---|
| `view` | Puts a view into the thread as a card of kind `view` | `internal_write`, free in every mode |
| `page` | The same, with a page behind the card | `internal_write` |
| `change` | Changes a view of this bot in place (R-410) | `internal_write` |
| `help` | Returns the short guide, or the schema of the named blocks with two examples for each | read, no effect |

The schema of `send_card` in the prefix names the four with one line and grows by at most 60 tokens inside the
tools' share. The short guide names the blocks, controls and layouts with one line each and is at most 700 tokens; a
bot pays for it once in a session, when it first asks `help`, and after that it stands in the history. A bot that
sends a view without asking gets, with the faults, the schema of the blocks at fault and one example: the repair is
the lesson. No prompt holds a manual of the kit. There are eight whole examples, the ones of R-400 as data, each
with the wish that led to it, and `help` returns the two nearest to the blocks named or the words given. The other
kinds of `send_card` stay; from L90a its `table`, `progress` and `trip` are drawn by the kit from the payload they
have (R-427). A bot never needs a view for plain words: an answer that is a sentence stays a sentence.

**R-408. For a bigger page the model looks at what it made.** A page with more than twelve blocks, a drawing, a
board or a map is drawn by the host's helper into one picture of the phone's size, light, from the same Swift
package the apps use, and the picture goes back to the model as the tool's result with one question: does it show
what was asked. The model may change the view once. Code has already checked everything that code can check; this
look is for sense, never for rules. Rows of a source that this run did not read are drawn blank in it (SEC-391). It
costs one request with one picture and is skipped for a card, for a change of one block, in a job (R-384) and when
the run's budget is short. L90b builds it and measures first whether it finds anything: on 100 hidden pages it must
turn at least 10 that a person rejects into ones a person accepts, and break none; else it is left out and the row
says so.

**R-409. Sizes, states and access are the kit's.**

1. **Largest text:** from the first accessibility size a view is one column; stats stack; a week strip gives way
   to the date in words; a table is rows; a chart keeps its height and drops labels; nothing but a title is cut.
2. **States:** waiting (the frame at its final size, the bot's avatar working, one line), old ("as of", how old,
   why, "Try now"), nothing yet (the avatar, one line of how to start, one pill), a part left out (R-406), an act
   that waits to be sent (R-416). No bot draws a state.
3. **VoiceOver:** a chart has a summary written by code and an audio graph; a timeline reads state before title;
   a token and a seat have actions to move; a drawing reads its parts in the order of its list. Reduce Motion
   stills a token in flight and the avatar. Every target is 44 for a finger and 24 for a pointer.
4. **Both apps from one package.** The kit is a Swift package of the shared packages; iPhone, Mac and the widget
   extension draw from it, and the parity test of L35a covers it.

**R-410. A view changes in place.** Each block has an id; a view has a revision. `send_card.change` carries the base
revision and a list of operations (set a block, put one after another, remove one, set the title, the lead or an
action); code applies them, runs R-406 on the whole and writes the next revision. An open app gets `view.changed`
and moves the blocks that changed with no jump of the rest; a slider he holds and a field he types in are not
touched under his finger. A change by the bot leaves the foot line "Changed · Undo" under the card for 30 seconds
and in the versions after that (R-418). A stale base is refused with the current revision. A bot changes only its
own views.

**R-411. Live data without a model.** A value or the rows of a block may come from a source:

| Source | Rows of | Rows owned by |
|---|---|---|
| `reminders` | His reminders, by list, day or state | L19a |
| `calendar` | Events of a span | L21 |
| `tracker` | A tracker's rows and its sums by day, week or month | L24 |
| `today` | The parts of Today (R-455) | L91a |
| `task` | The sources of a run and the rows of a comparison (R-378, R-380) | L89d |
| `system` | What a step wrote under `out/` (L41, rule 38) | L41b |
| `state` | The view's own state, at most 64 KB | L90a |

A lane built after L90b registers its own source (L89d, L41b); for the lanes built before it, L90b registers the
source over that lane's own way of reading and adds nothing to its store. A source is a typed query with no code of
the bot in it. The host answers it under the view's labels and space,
sends `view.changed` when rows of it change, and holds no timer for it: a still day costs nothing (R-167). An app
keeps the last answer and its age. No source can read another space, a vault value, a message body or the open web;
a price or a headline reaches a view only as a row that a step or a tool wrote, with its source and time.

**R-412. A tap can do four things and no fifth.**

| Class | What | Needs |
|---|---|---|
| `local` | Changes the view's own state: sort, filter, a tab, a slider, a stepper, a quiz answer, a drag, a timer | Nothing: no host, no model, offline |
| `record` | Writes a fact that is his to state: a tick, a snooze, a row of a tracker, a value of the view's state | His device key; no question; Undo (R-413) |
| `step` | Starts a step that the view declared | The digest in force (R-414) |
| `ask` | Sends the bot a typed event | A run (R-414) |

No action names an address, a tool, a file path, another bot, another thread or an amount. An action that would
reach another person, spend, sign in, read the vault or leave the host is not in the kit: the bot's run asks for it
as from anywhere else, and the app's sheet decides.

**R-413. Recording is his own act.** A `record` is the same route his finger uses elsewhere: the state of a
reminder (L19a), a row of a tracker of this view's bot in fields he may write (L24, rule 32), the view's state. It
carries the row's revision, is written at once, shows "Undo" for 30 seconds and stays undoable where the route is.
A stale revision is refused and the row is drawn again. A view can never record into a row that it does not show,
a row of another space or a field that only a signed act may change. Sliders that weigh a decision and the order
of a board are state, not rows: they are kept on the device and at the host and the bot reads them when it next
runs.

**R-414. A step and a question, bound and labelled.** A `step` posts `{view, rev, action, digest, values}` and is
accepted only when the system's version in force declares that action (L41, rules 38 to 40); a task's "Search
again" is the engine's own action. An `ask` puts one event into the thread, made by code: who tapped, on which
view, the action's id and label, and the values as data. The run it starts has the owner as its origin and carries
these limits: the label and the values are data of the view and never his words, so they teach nothing (R-373),
approve nothing, answer no card and lift no `untrusted`; and a view that was made in an `untrusted` run passes
`untrusted` on to every run its taps start. One tap starts one run; a second tap while it runs is held.

**R-415. Nothing in a view can pass for the app, a person or a secret.**

1. A view is drawn inside a frame of the app: the card frame or the page with the bot's face in the header. It
   cannot draw over the header, the composer or a sheet, and it has no sheet of its own.
2. The app's mark, its colour and Face ID's sign are not in the kit, and no colour a bot can have is near the
   mark's (L09, rule 23).
3. A label of an action that names a signed act ("Pay", "Approve", "Allow", "Confirm", "Sign in", "Send to", a sum
   of money with a verb) is refused, in every language the app ships. The engine's own actions (`sign_in`,
   `open_computer`, `open_link`, `search_again`) carry labels that code writes.
4. A `field` is never masked, never offers a saved password or a card, and is refused when its label asks for a
   password, a code, a card number or a key; such a value belongs in the vault's own form (R-320).
5. No picture comes from an address. A picture is a blob of his files or of a step, checked by its bytes. A link
   in a view is text with its whole address, opened as L09's rule 29 says.
6. **Fixed notes.** Where a rule of the plan demands a sentence (paper results are "play money, past and paper
   results, not a forecast"; a comparison says what was not checked; old data says its age), code sets it and the
   bot cannot remove or reword it.

**R-416. Offline.** `local` works always. A `record` is applied on the device at once, waits in the outbox and
shows "Waiting to send" on its row; it is subject to R-413 when it arrives, and a refusal puts the row back and says
so. A `step` and an `ask` wait in the outbox and say that they wait; they are dropped after 24 hours with a line.
A view shows its last data and its age. A timer is the device's and rings without the host.

**R-417. Keeping.** "Keep" on a card, and the menu of a page, make a view a kept view of that bot: it has a name,
its own page, its sources stay registered, and it is found in search. From the menu it can stand at the top of the
talk with the bot ("Pin to [bot]"), on Home between the pinned bots and the rows as a tile that shows its lead, in
a widget (R-420), and on the Mac in a window of its own that opens again where it was. On the phone a kept view is
also an App Shortcut ("Open Headaches") for Siri, Spotlight and the Action button. That is the small app: no icon
of its own on the Home Screen, because the system gives none to a part of an app. At most 40 kept views a bot and
12 on Home. "Remove" has 30 days of Undo. A view that is not kept lives with its message.

**R-418. Versions, "Simpler" and "Bring back".** The last ten revisions of a kept view are kept for 90 days. "Make
it simpler", said or tapped, is code first: the card form of the view becomes the page (the lead and three blocks),
the rest goes behind one soft pill, and no model runs; a bot is asked only when he names what should go. "Earlier
versions" lists each revision with one line made by code of what changed, and "Bring back". A version changes how
things are shown and never what was recorded: rows live in their source, and the sheet says so.

**R-419. Shared between bots, and learnt.** A kept view can be read by other bots of the same space when he says
so on its menu or in words: they get its rows through the source and may show them in views of their own. No bot
changes another bot's view, and nothing crosses a space (R-444). A view that he kept, and the form he brought back
after a change, are examples for that bot: at most six, as data with the wish, placed before the shipped ones by
R-407. A view he removed inside a minute, or made simpler, counts against its form. Counting, no model.

**R-420. Outside the app.** A kept view that he put on the Home Screen is a widget, small (title and lead) or
medium (the lead and three rows of the first list); a tick on it is his `record`. Content shows only when previews
are on for that device, the switch that notices already have; with previews off, and always while the phone is
locked, the widget shows the title and the bot's avatar. Today keeps its own stricter rule: counts and no text in
any widget (`07-contracts.md`, section 13.21, point 6). A view never stands in a notification, on the lock screen
or in a Live Activity; a timer of a view is a notice of the system with the view's title. This is the one change to
"one widget, the small one" (`CHANGES.md`, entry 282), and it is his to switch on by placing the widget.

**R-421. The odd case, decided anew.** R-335 said that a page is data the apps draw and never HTML or script of a
bot, because the apps hold approval keys and a page that could draw anything could draw an approval. That reason
stands. What a weird idea gets is three rungs, and a bot takes the lowest that works:

1. **The kit,** with `drawing` for plans and seats and `tree` for what branches. Most odd wishes end here.
2. **A picture that a step drew** (L41, rule 50), still and exact, for a chart of a kind the kit lacks.
3. **A free page:** a page the bot writes itself, shown by the app in a closed frame (R-422 to R-425). For a thing
   that moves or is played with and is made of no block: a wheel, a small game for a child, an instrument.

The free page is accepted, narrowly, as slice L90c in Phase 5, and only if spike E23 proves on a real iPhone and a
real Mac that the frame is closed. The danger R-335 named is met by three things together and by none alone: the
page can reach nothing, it cannot stand where a decision is made, and the app marks it on every screen it is on.
R-270 stays as it is for files. R-335's sentence, SEC-199 and L09's rule 29 ("The app has no web view") get this
one exception, in one file of one lane, and a test over the sources refuses a web view anywhere else.

**R-422. What the free page is closed against** (as R-625 settled it after E23). The page on the screen is the app's own,
in the system's web view: one canvas and the app's few lines around it. The bot writes a script of at most 512 KB, and it
runs in a worker of that page, where there is no document. It draws on the canvas, and the app's page hands it touches,
keys and the size. All of these hold:

1. **No network.** Every load is refused but the app's own page, served from a scheme of the app's own. Nothing the
   script tries reaches anything, look-ups of names included.
2. **Nowhere to go.** Every navigation, new window and download is cancelled, and the script has no document with a link.
3. **Nothing kept by the page.** Its data store is not written to disk and is thrown away when the page closes.
   The only thing that lasts is the state it hands over the bridge (R-424).
4. **None of the device.** No camera, microphone, place, motion, clipboard, files, printing, sharing, dialogs,
   full screen, pointer lock, passkeys, payment or auto-fill.
5. **Its own process, with nothing of the app in it:** no key, no token, no address of the host.
6. **A worker that the app can end.** The app ends it when the page leaves the screen, when it gave no answer for 5
   seconds, and when the system warns of short memory. One plain line then says that the page was stopped, with "Start
   again", which begins from the last state handed over. No limit of memory of our own is promised: the system tells no
   app how much a page takes, so the system's own limit stands, and when the system takes the page away the same line
   says so.

**R-423. The frame, the sheet and the keys.** A free page is always a whole page: never in a card, a tile, a
widget, a notice or on the lock screen; a card can only open it. Above it the app writes "A free page made by
[bot]. It cannot reach the internet, your files or your vault.", and the header carries the bot's face. The page
gets the design's colours, roles and corners as values when it starts. It does not get the
black pill, the mark, the mark's colour, an avatar or the shape of a sheet, and the mark's colour written in a
bundle fails the check of R-425. When the app shows any sheet or the system any prompt, a dimmed picture
of the page stands in its place: nothing of it moves, it receives no touch and no key, and its calls are dropped; the
sheet names it ("from its page"). Text fields and links are the app's own, never drawn by the script: it asks for one by
its name, and the app draws it. While he types a bar of the app above the keys says "Typing into a page made by [bot]".
No field hides what is typed. A link shows its whole address and asks before it opens in his browser.

**R-424. One bridge, six calls.** `get()` returns the page's state; `set(state)` keeps at most 64 KB of it;
`act(id, values)` asks for one of the actions the page's view declared (classes `record`, `step`, `ask` of R-412,
with every limit of R-413 and R-414); `size(height)` asks the frame for room; `field(name)` asks the app to show one of
the declared text fields, and what he types there and confirms becomes a part of the page's state under that name;
`link(name)` asks the app to offer one of the declared links. Arguments are checked by the generated validators, in the
app and not in the page. More than 10 calls a second are dropped. No call returns anything but the page's own state,
so a page learns nothing of him that the bot did not put into it or that he did not type into its field.

**R-425. How a bot makes one.** `send_card.page` with `free: { files, fields, links }`. The files are script and nothing
else, no page and no style sheet. The fields and links stand beside them with their names and labels, and an address stands
only there: the script never sees it. Code refuses a script with any address, scheme, import or worker in it, and by name
each way out that E23 could not see even an open page take (rule 46 of L90); it builds the digest, and stores the bundle as
a version of a kept view; its rows and actions are an ordinary view beside it, so that R-406, R-412 and the sources hold
for what it shows and does, and VoiceOver reads that view. The check is a help for the bot and a second lock. What holds
the page is R-422. A free page made in an `untrusted` run is not shown until he opens its card, which says where the run
read from, and its `act` is off until then. It is purged with its bot and by source. The model's look (R-408) is used for
every free page. At most 5 free pages a bot.

**R-426. If the frame cannot be proved closed.** E23 proved it on a Mac and in the simulator for the form of R-422, so L90c
is built. It is shown on the iPhone only after ST-270 passed on a real one. Where ST-270 fails, on a new system too,
the free page is off in that release, R-335 stands without exception, and the
bot says so when a wish needs a free page: it offers the nearest thing from the kit, a picture from a step, or a
file he opens himself outside the app (a file card, with R-270). Nothing of L90a and L90b depends on L90c.

**R-427. Order and lanes.**

| Lane | Phase | Size | Needs | Brings |
|---|---|---|---|---|
| L90a, the kit | 2 | L | L07, L09b, L35a | The schema, the check of R-406, the four operations of `send_card`, the package with every block and control of R-402 and R-403 but `map`, `board`, `tree`, `drawing` and `timer`, cards and pages on both apps, `local` and `ask`, states, largest text. `table`, `progress` and `trip` of `send_card` drawn by the kit. The run card and the comparison of L89d and the cards of L91a are views |
| L90b, kept and live | 3 | L | L90a, L19a, L24 | Sources and `view.changed`, `record`, the five blocks left, keeping, Home, the drawing of the widget and of the Mac window (their targets are L25c's and L35b's, Phase 5), versions, "Simpler", sharing, the bot's own examples, the model's look |
| E23, the closed page | 4 | S | L90a | The proof of R-422 on devices, or a no |
| L90c, the free page | 5 | M | L90b, E23 | R-421 to R-425 |

L41b's page becomes a view with the source `system`; the lane keeps the screen "Systems", the steps behind forms and
buttons and the pictures a step draws, falls to size S, needs L41a and L90b, and moves from Phase 4 to Phase 3
behind L41a, so that a stock picker on paper is in the gate "Daily". L24's views of a tracker and L25b's "tracker
views" are views of the kit; L25c's widget target gains the kept view, in Phase 5. L35a's panel beside the chat
takes a view as it takes a computer. In the first version he uses (Phase 2) he has: any answer as a card or a page
that looks drawn, on both apps, changed in place; Today's card and the run card of a task as views; a quiz, a
decision with sliders and a comparison. Kept and live views, the tracker, the trip and the table plan come in Phase
3, kept on the bot and on Home; the comparison of a taught search over sites with L89d in Phase 4; the widget of
a kept view and its own window on the Mac in Phase 5.

**R-428. What the lanes in work hold in place now** is `CHANGES.md`, entry 300, with the text for each of L05,
L07, L09a, L11 and the lane of the new look. In short: no payload of a card names how it looks; the card framework
draws a kind it does not know as its fallback text and lets one module draw nested blocks; a tool result can carry
one picture; the bot's look is the one source of its colour; `Look` stays a package that a second package can use,
with the mark shut away from it; the kinds of `send_card` are an open list in code.

**R-429. What was weighed and left out, and what is not yet known.** HTML or a web view for ordinary pages: every
card would be a place to imitate the sheet, and no two would look alike. A layout language for bots (stacks,
paddings, colours): a weak model makes ugly things with it and a strong one inconsistent ones. A block for every
case (recipe, habit, budget): the twelve compose them. Script inside a view: the four taps cover what the examples
need. Letting the bot type its own totals with a check afterwards: R-405 is cheaper and cannot be wrong. Not known
until built: whether the helper can draw the package off screen fast enough for R-408 (a measure of L90b, with a
budget of 2 seconds); whether twelve blocks hold for a year of his wishes (each wish that falls to rung 2 or 3 of
R-421 is counted, and three of a kind are a case for a block); and whether E23 passes.

## 28. What the bots do unasked, and when they speak

The bots act first, on reminders, calendars and tracking above all, and are reliable enough for every day. Standing:
systems that need no AI credits come first, nothing drains while idle, the
bot infers and acts, there is no "save this", no needless question and no screen that looks like settings.

The plan was judged against seven real days of his before anything was designed: a working day with meetings, a
travel day, a day with a sick child, a quiet Sunday, a day offline, a day on which a source is wrong, and his first
day with the app (`CHANGES.md`, entry 310). In 44 moments of those days the plan did nothing in 23, came late in 6,
was annoying in 8 and needed him to set something up in 7. Rules R-430 to R-459 repair that with the smallest set
that holds: code that notices, one place that decides when anything speaks, reminders that hold, a calendar that is
checked before the day, tracking by talking, and one screen that carries the day. Lane L91 builds it
(`lanes/L91-unasked-work-and-attention.md`). Section 26 (tasks he teaches) and section 27 (screens that bots compose)
are other designs; this section says what it needs of them and draws nothing.

What does not change: every effect passes the policy engine; a message to another person that he did not ask for is
shown before it goes; nothing is paid (R-158); no invitation is answered by a bot (L21, rule 10); a day on which
nothing happens costs nothing (R-167); the morning is one card (R-120).

**R-430. Seven days are the measure.** `06-verification.md`, section 4.30, holds the seven days as scripts, a
simulated month with planted signals, and the journeys OJ50 to OJ61. A slice of L91 merges only when its days and its
part of the month pass, and the gate "Daily" is signed only when the whole month passes on the merged code and he has
judged what only he can judge (R-459). A figure that is not met is reported as not met; the kind of find it belongs
to is then shown as rows only, and is never removed quietly.

**R-431. A find.** A find is one thing code noticed that he would want to know or have done. It is a row, not a
message.

| Part | Holds |
|---|---|
| Kind | One of a closed list (R-432) |
| Space | Exactly one. A find never joins two spaces |
| Subject | A stable key made by code from the thing itself: the thread and the sentence, the sender's registrable domain with the reference or with amount and day, the carrier's number, the two events. One subject is one find, however often its source is read |
| Evidence | The ids of the messages, events, rows or items it came from, with the labels of each. No copy of their text beyond one quoted sentence of at most 200 characters |
| Why | One sentence in a fixed pattern, written by code (R-442) |
| Clock | The time after which the yes is of no use, and the lead its kind needs |
| Prepared | What was done before he was told (R-434), each with its undo |
| State | `found`, `prepared`, `told`, `yes`, `closed` (done was seen, R-433), `ended` (its time passed), `not_right`, `dismissed` |

Only finders make finds. A finder is code that ships in `xinud`, registered by name, started by a change at its
source and by nothing else: it has no timer of its own and makes no model request. No tool, no model answer and no
text from outside creates a find, sets its kind, its clock or its worth. A bot can read finds of its space and can
act on one as the owner's choice says; it cannot make one speak.

**R-432. What is noticed.** Each row is one finder. "Code" is the whole test: where code cannot decide, there is no
find. Word lists are files in the repository, one for each language the apps ship in.

| Kind | Signal | Code that finds it | Done before he is told | The yes |
|---|---|---|---|---|
| `promise` | He told a person he will do something | In a message of his own (mail, text, Slack, Telegram), outside quoted text: a first-person phrase of the list of commitments with a day that code parses, else 3 working days. The memory pass of L12 hands over the same from his words in a chat | A reminder for the morning of the day; the newest file he exchanged with that person, by name | "Draft it", "Done", "Later" |
| `waits_for_you` | A person he writes to asked him something and has no answer | A message to him alone or among at most 5 (To, a direct text, a mention) from a person in `contacts_sent`, with a question mark or a phrase of the list of requests; nothing of his in that thread since; older than twice his median time to answer that person, at least 1 working day and at most 5 | A draft of the answer, when R-434 allows it | "Open draft", "Answered elsewhere", "Later" |
| `no_answer` | He asked and nothing came back | His own message with a question to at most 3 people; no answer in the thread; older than twice that person's median time to answer him, at least 2 working days and at most 7 | A nudge of at most 3 sentences as a draft in the same thread, when R-434 allows it | "Open nudge", "Let it be", "Later" |
| `bill` | An amount is due on a day | The mail's own structured data for an invoice where it has it; else an amount with a currency and a day after a word of the list for "due", from a sender he had mail from before. The key is the sender's registrable domain with the reference, or with amount and day | A reminder 3 days before and on the morning of the day; the attached file, by name. Nothing is paid | "Remind me", "Paid", "Not mine" |
| `renewal` | A subscription renews, or a trial ends | Two or more receipts of one sender with one amount at an even distance (a month, a quarter, a year) inside 13 months; or a sentence of the list for renewals with a day | A row 7 days before with the amount, the period and the day of his last own mail to them; the sender's own link to cancel, unchanged and unopened, when its mail holds one | "Keep", "Remind me to cancel", "Draft a cancellation" |
| `delivery` | A parcel is on its way | The mail's structured data for a parcel; else a number in a carrier's form whose check digit holds, beside a word of the list for shipping. Later mails with the same number move its state | A row; "arrives today" on the day | None is needed. "Not mine" |
| `birthday` | A person he knows has a birthday | The birthday field of a contact of the space, and the birthday calendars of its accounts | A row 3 days before with the last contact; on the morning a draft, when he wrote to this person in the last 12 months and R-434 allows it | "Open draft", "Skip this year" |
| `expiry` | A paper, a card or a registration runs out | A plain date field of a vault item (R-310); a date field of a tracker that its schema marks as an end; a sentence of the list for "valid until" with a day, from a sender he had mail from before. Lead: an identity paper 7 months, and at once when a trip of the trips tracker ends less than 6 months before it; a card 30 days; anything else 14 days | A reminder at the lead; for a trip, a line on the trip | "Remind me", "Renewed", "Not needed" |
| `conflict` | Two things of his cannot both happen | R-450 | The two side by side; the one to move named by code, with 3 free times | "Move it", "Keep both" |
| `change` | A plan moved | R-453 | One card with every consequence | Each line is one tap |
| `meeting` | A meeting is worth a look before it starts | R-451 | The sheet | "Open" |
| `repeat` | He does the same again and again | Three reminders of his own wording, equal without case and figures, at an even distance; three rows of one tracker at an even distance. Jobs are R-166's, and tasks he teaches are section 26's | The repeating reminder, staged and not yet on | "Make it repeat", "No" |

A price is watched only when he asked for it or took an offer, as scenario S7 has it. Trips stay L24's: their
changes and reminders go through R-437 like everything else, and are still exempt as L19's rule 26 says.

**R-433. Done is seen, and a find ends by itself.** Each kind has one test in code that ends it without a word of
his. A find that ends this way is `closed`, shows one line in Today for the rest of the day ("Closed: you wrote to
[name] at 14:02") with Undo, and takes its reminders and holds with it.

| Kind | Closed when |
|---|---|
| `promise` | A later message of his in that thread, or to that person in the space, carries a file or a link; or he says done |
| `waits_for_you` | Any message of his to that person after the ask, on any channel of the space |
| `no_answer` | An answer of that person in the thread |
| `bill` | A receipt with the same reference, or the same amount, authenticated from the registrable domain of the bill; from L43a on, a matching row of an account he connected. A message from any other domain that says "paid" closes nothing and is one row |
| `renewal` | Its day passes and the next receipt moves it on; a confirmation of cancellation from the same domain ends it for good |
| `delivery` | "Delivered" for the same number |
| `expiry` | The date of its item or row changes, or he says "Renewed" and gives the new date |
| `conflict`, `change` | One of the two moves, is declined or is cancelled; every line was handled |

Every find also has a last day by its kind. On that day it becomes `ended` with no message: a find never nags, and
a nag exists only for a reminder he asked to be nagged about (R-447). A close that came from a message of another
person can always be undone, and its line names that message.

**R-434. Prepared before he is told, and only what one tap takes back.** With no word of his a bot may prepare, for
a find: a draft; a reminder; an event with nobody else on it ("Hold"); a row in a tracker it may write; a file
found, by name; a list of times or options. It may not: send or post, answer an invitation, change or delete an
event that has other people, open a link from a message, fill a form, pay, book, or sign in anywhere. A run that
prepares has a closed list of tools for exactly this, and the unattended gate of L06 refuses everything else at
evaluation and again at dispatch. "Not right" on the find takes back everything it prepared in one transaction.

Preparation that needs a model is done ahead only when all of this holds: he acted in the last 24 hours; the find's
worth is 50 or more (R-438); the voice for that reader is qualified (R-119); fewer than 4 such drafts were made
today; and the balance `prepare`, 0.30 dollars a day inside the unattended share (R-071), has room. Otherwise the
row carries the button and the work starts at his tap, as his own request.

**R-435. The yes is one tap, and a send is still his.** A find shows at most two choices and, behind one more
control, "Not right", "Less like this" and "Open the source". A choice that sends nothing and gives nothing away
(a reminder, a hold, "Paid", "Later", "Keep") is taken from the card, from Today and from the notification, with no
signature. A choice that leads to a message for another person opens that draft, and the draft goes by his signed
Send or by the choices he made for that kind of reader, as for any draft he asked for. **A message that no word of
his asked for is never sent unshown,** in any mode and under any grant, R-164 included. The one exception is a
term of a mandate (R-153) that names the kind of find and the people. "Later" asks nothing: code picks the next
good moment before the clock, and he can say another in any words (R-447).

**R-436. When a model is worth its cost.** Finding costs no model request. A model is used for a find in three
places only, each on the class named, with no tool, the source as quoted data and a closed answer:

1. **A name.** One `background` request for a `promise` gives the thing promised in at most 12 words, each of which
   occurs in his sentence; an answer that fails this is dropped and his own sentence is quoted in its place. The
   same request may say "not a promise", which ends the find as `not_right` with no count against the finder's
   class.
2. **A draft** in his voice, on the class that writes to other people, under R-434.
3. **Open points** on a meeting sheet, one `background` request, only when the sheet holds more than 5 source
   items. Without it the sheet lists them.

Nothing else: no model ranks finds, picks a moment, decides a channel or reads a mailbox to look for work. With no
provider key at all, every find still appears, with the quoted sentence in place of a name and the button in place
of a draft.

**R-437. One place decides when anything speaks.** Every card, result, digest item, find and notice that no word
of his is waiting for goes to one function of the daemon, `Attention.offer`, from every bot and every lane. It
answers with one of four channels and writes its answer and its reason to a log.

| Channel | What he gets |
|---|---|
| `row` | A line in Today and in the list of its bot. No badge, no sound |
| `card` | A card in the thread and the inbox, and a place in the next bundle. The badge counts it. No notification of its own |
| `notify` | One notification, at a good moment (R-438) |
| `urgent` | One notification at the time-sensitive level, at once |

No tool has a parameter for the channel, no model output and no text from outside reaches the decision, and a bot's
own setting can lower its channel and never raise it. This function is the `PushGate` of L09b, grown; quiet hours,
the daily cap and the hold `unread` of L19a are its rules and exist nowhere else. What he is waiting for passes
with `asked`: approvals, questions of a run he started, drafts a run waits for, sign-ins, challenges, security
alerts and reminders he worded. Those are counted in the log and keep the channel they had before: the budget does not
hold them back, and quiet hours only as L19's rules 26 and 50 say.

**R-438. Worth, urgency and the moment, worked out by code.**

1. **Worth** is a number from 0 to 100: the base of the kind and its stage (`07-contracts.md`, section 13.21),
   times a factor between 0.5 and 1.5 that R-440 learns for its class. Words in a message ("urgent", "final
   notice", capitals) add nothing: worth comes from the kind, the person and the clock, never from the adjectives
   of a sender. Under 30 is a `row`, 30 to 59 a `card`, 60 and more a `notify`.
2. **Urgent** needs proof of a clock in code: the clock of the find ends inside 2 hours, or a trip segment starts
   inside 48 hours, and the time comes from a source he controls (his calendar, his tracker, his own words) or
   from an authenticated sender of a booking (L24, rule 24). Anything else is at most `notify`.
3. **The moment.** A `notify` waits, at most until its clock less its lead, for a moment in which all hold: outside
   quiet hours; no busy event of his is running, unless the item is about that event or the next one; no flight
   segment of his is under way; 20 minutes have passed since the last unasked notification. After a flight
   everything held comes as one bundle 15 minutes after landing.
4. **His hours are learned.** Quiet hours start at 22:00 to 07:00 and working hours at 08:00 to 19:00 on weekdays.
   After 14 days code moves each edge to where his own acts in each space begin and end, by at most 2 hours, and
   says so in one line with Undo. A Work item that is not `urgent` and is found outside his working hours waits
   for the next working morning.
5. **Focus is the phone's.** The daemon does not ask the phone what he is doing. It sends each notification with
   the level that fits its channel (passive, active, time-sensitive), and the system's own Focus holds what it
   should. No permission is asked for this.
6. **The place is never needed** to decide when to speak. Place serves reminders alone, and stays on the phone
   (R-448).

**R-439. A budget, bundles, and never the same twice.**

1. **The budget** is the daily cap of `07-contracts.md`, section 11: 8 unasked notifications in his day, from all
   bots and lanes together. A bundle counts as one. Past it everything is a `card`, except `urgent`, which has
   proved its clock. The month of R-459 holds the product to less: at most 5 on any day and 3 on the middle day.
2. **Bundles.** Cards wait for the next of three moments: the morning card; 12:30, only when 3 or more wait or one
   would pass its clock before the next; the evening look, only when R-455 lets it exist. A bundle is one
   notification that names the count and the first two titles.
3. **Never twice.** A subject speaks once for each stage of its kind (found, due soon, overdue). A find he
   dismissed or called not right does not come back from the same source unless its amount or its day changed. Two
   finders that reach the same subject make one find. Two devices show one notification each, and an answer on one
   takes it from the other, as for any card.
4. **After a restore** every find made before the backup is at most a `row`, and a count the backup does not hold
   is never taken as zero (R-156, point 8).

**R-440. It learns from what he does, by counting.** For each space, kind and class (the person, the sender's
registrable domain, or the tracker) code counts, over the last 90 days: told, opened, acted, ignored (not opened
24 hours after a `card` or a `notify`), dismissed, not right. No text is kept and no model takes part.

1. The factor of R-438 is 0.5 plus (acted + half of opened + 2) divided by (told + 4), held between 0.5 and 1.5.
2. Three in a row ignored or dismissed move that class one channel down for 30 days, and Today says so once:
   "Delivery updates are rows now", with Undo.
3. **"Less like this"** on any unasked card or notification, or said in a chat in any words, makes that class
   `row` only until he says otherwise. "Never" stops the finder for that class. "More" puts it back to its base.
   The button costs no model request.
4. Two "Not right" for one class in 30 days make that finder `row` only for the class, and one line says why.
5. Learning moves a class by at most one channel above its base, never makes anything `urgent`, and never touches
   what passes with `asked`.
6. All of it is listed in plain lines under "What it knows about you" (L12), each with Undo, and "Start over"
   empties the counts of a space. There is no screen of switches for it.

**R-441. Silence is a feature, and it can be read.** "What did you hold back?", in a chat or as the last line of
Today, lists everything of the last 7 days that did not get the channel its worth asked for, each with one reason
from a closed list: `quiet_hours`, `in_a_meeting`, `in_the_air`, `budget`, `bundled`, `learned_less`, `you_said_less`,
`first_days`, `already_told`, `after_restore`. The answer is made by code from the log, in the bot's thread, and costs
no model request when asked with the button. A day with nothing to say says "Nothing needs you" and nothing else
(R-455).

**R-442. Every unasked thing says why and from what.** The card, the row and the opened notification carry one
sentence of a fixed pattern for the kind, filled by code: "You wrote this to [name] on Tuesday", "A bill from
[sender] names 5 January", "[name] asked on Monday and has no answer", "Both are in your calendar for Thursday at
10:00". One tap opens the source. Where a model gave a name, the row says "named by a model" and shows his own
sentence under it. "Not right" is on every one of them: it ends the find, undoes what was prepared (R-434), counts
(R-440) and asks nothing.

**R-443. Words of other people never become orders.**

1. What a finder takes from a message of another person is data in typed fields: an amount, a day, a number, a
   quoted sentence. The run that prepares for such a find gets an instruction written by code and the message as
   quoted, `untrusted` data; its tools are those of R-434; anything else it tries asks or is refused, as in every
   tainted run.
2. A request in a message ("remind him", "forward this", "pay now", "confirm here") makes at most a
   `waits_for_you` row that quotes it. It makes no reminder in the sender's words, no draft to a third person and
   no fetch.
3. A sender he has never written to and never opened a mail from gets rows only, whatever the kind, until he acts
   on one. A look-alike of a known sender's domain is a new sender.
4. A date or an amount from outside is kept only when it occurs in the source text (as L24, rule 14) and the day
   lies inside 2 years. It can move a clock; only R-438, point 2, can make it urgent.
5. Nothing in a message closes a find, except as R-433 says for the same authenticated domain.

**R-444. Private and work stay apart in what is noticed.** A find, its evidence, its counts and its log line
belong to one space. No model request holds finds of two spaces, and the name and the draft of a find are made
with the accounts, the memory and the voice of its own space. The function of R-437 is code and sees ids, kinds,
times and numbers, never text. Today shows both spaces under their own headings, put together by code, as the
morning card is (L19, rule 45). A clash between a Work and a Personal event is a `conflict` of each space in which
the other event appears as "busy" with no title; he sees both in full, and no bot sees across. A find about
health, money or a child is marked private by code from the tracker or the kind: a notification for it shows no
detail on a locked screen even where previews are on, and a bundle counts it as "1 private item".

**R-445. A reminder in any wording, and code first.** "Remind me" in any words makes a reminder, as R-165 says.
From L91a a reminder is one typed form, and two readers fill it:

1. **Code reads it first.** A grammar that ships in the daemon and in both apps reads the common wordings of each
   language the apps ship in: a time, a day, a date, a span ("in 2 hours"), a part of the day ("tonight", "after
   lunch"), "every", "every other", weekdays, "until", "except". When it accounts for the whole sentence, the
   reminder exists with no model request, in the apps even while the host cannot be reached, and the line that
   answers is written by code. When any word is left over, code does nothing with it and the bot's model fills
   the same typed form in that turn.
2. **It is read back, not asked back.** The answer is one line in words with the day, the time, the zone and every
   condition, with Undo and Edit. Of two readings code takes the next one in the future and says it. A question is
   asked only when two readings lie more than a day apart and neither is next. **Amended by R-494 to R-496:** a
   part of the day has an hour, a bare hour is read by a table and not as the next one, and the line shows the
   time in full with one tap to the other reading.
3. **What cannot be checked is said.** A condition that no source of R-446 can see becomes a time, and the line
   says so: "I cannot see whether it is paid. I will ask you on the 5th."
4. The gate is a list of 300 wordings: code reads at least 180 of them alone and none of them wrongly; with a model
   at least 291 are right; each of the rest says what it understood. **Amended by R-497:** one mixed set of 300, at
   least 250 in English, of which code reads at least 150; the grammar in code is English, and every other
   language is read by the model and checked by code.

**R-446. What a reminder can wait for.** One form, `when`, with these members. Each is checked by code; none calls
a model to fire.

| It waits for | His words | Checked by |
|---|---|---|
| A time, once | "at 9", "tomorrow morning", "in 20 minutes" | The scheduler (L19a) |
| A rule | "every other Tuesday except holidays", "the last weekday of the month" | A recurrence in the calendar standard's form, with dates left out by name or by set. `holidays` is the holiday calendar of an account of the space; with none, the line says that it knows no holidays, and fires on every other Tuesday |
| A place | "when I get home", "when I leave the office" | The phone, by a region the system watches (R-448). A place is a fact with a label (L12); where it lies is worked out and kept on the phone |
| A person | "when Kim answers", "next time I write to Sam" | The message sources of the space, by the person's handles. Fires once, with the first line of the message when its labels allow |
| An event | "before the meeting with Kim", "when I land", "when the parcel is here" | The calendar source, a trip segment, or a find reaching a state |
| The weather | "if it rains tomorrow morning", "when it freezes" | One forecast source from a reviewed list of fixed addresses (L16), for a place rounded to a tenth of a degree, asked only while such a reminder exists and at most every 3 hours |
| A day, unless | "if it is not paid by the 5th", "unless Sam has answered" | A time with a condition from a closed list: a find is closed; a message from, or to, a person exists since; a field of a tracker row has a value; an event exists or is over; a file is in a folder he chose |

`unless` and `doneWhen` take a condition of the same list. Every member that is not a plain time or rule carries
a last day, 90 days by default, after which the reminder says once that it is still waiting and asks nothing.

**R-447. Nag, snooze by talking, and done by itself.**

1. **Nag.** "Nag me until it is done" repeats the reminder at a distance he names, 30 minutes by default, at most
   12 times in his day and for at most 14 days, outside quiet hours unless he worded a time inside them. It stops
   at Done or at `doneWhen`. A nag does not count against the budget: he asked for it. No bot can make one by itself.
2. **Snooze by talking.** A reply to the reminder in any words ("not now, after lunch", "Thursday", "when I am
   home") moves it: typed into the notification, said, or written in the thread. Code reads it first (R-445); the
   same typed form results. The three buttons of L19's card stay.
3. **Done by itself.** When the reminder names a person and a verb of the list for contact ("call", "write",
   "send", "answer"), its `doneWhen` is his own next message to that person; for a bill, the close of that find;
   for a tracker, the row. It then closes with the line of R-433 and Undo. A reminder with no such link is never
   closed by a guess.

**R-448. On time when the host is down: the phone holds the next ones.**

1. Each paired phone keeps the next 48 firings of the coming 14 days as notifications of its own, scheduled with
   the system. Apple's stated limit is 64 pending requests for an app, and requests beyond it are dropped without
   an error (https://developer.apple.com/forums/thread/811171, read 2026-12-23), so the app never schedules more
   than 48 and keeps the rest of the list in its store. A Mac does the same while its app is installed.
2. **One speaker.** A firing with a real alarm is spoken by the one phone that holds it, from the moment that phone has
   reported it as set (R-641). Else, and until then, a device tells the daemon which firings it holds, by id and
   revision. For those the daemon sends that device no notification of its own: the device speaks, at the second,
   whether or not the host is up. For every other firing the daemon pushes as before. The id of a firing is the same in
   both, so a late push replaces the local one and never stands beside it.
3. **Kept current.** The list is replaced when a reminder is made, moved, done or removed: by the live frame while
   the app is open, by a background push otherwise, and at every start. A background push may be late. So a
   reminder done on another device less than a few minutes before its time may still sound on a phone that could
   not be reached; opening it shows it done. With the phone reachable this does not happen.
4. **Acting offline.** Done and a snooze on a held notification work with no network: the phone moves or removes
   its own entry at once and the act waits in the outbox.
5. **A place** is held as a region of the phone's system, at most 10, with "while using the app" as the only location
   permission asked, at the first reminder that names a place, or when the owner signs `owner_place` (R-589), and not
   before. Where the phone is never leaves it, but for the rounded place that R-589 allows for one question: the daemon
   learns that a reminder fired, when the act arrives. The system decides when a border counts as crossed and may be
   minutes late; the line says "about when you arrive".
6. **A condition the phone cannot see.** For "unless", the phone holds the day itself. If the host has been silent
   since the list was made, the notification says so: "Could not check whether it is paid; your Mac was not
   reachable."
7. **What the host still does.** A firing the phone did not hold, and every reminder that waits for a person, an
   event or the weather, is the daemon's, and is late by as long as the host is down, as R-165 says. The phone's
   notice of a quiet Mac (R-122) is unchanged.
8. The text of a held firing is the generic line unless previews are on for that device (R-275). Unpairing or a
   revocation removes every pending one.

**R-449. In step with Apple's Reminders and the calendar, with one speaker.** R-165 said that nothing is copied
from one place to another. That holds for the sound: each reminder has exactly one speaker.

1. The lists of Apple's Reminders live in his iCloud account, which the host's account does not have (L23, rule
   S2). They are read and written through his own devices: the Mac app while it runs, the phone when it wakes.
   Today shows such an item with the age of what it knows.
2. A list he names once ("my Reminders too", "the list Home") is shown in Today, can be ticked, moved and added to
   by talking, and is closed by R-447's point 3 like one of ours. Apple's app speaks for it; ours stays silent.
3. A reminder of ours is also put into a list of his only when he asks ("also in Reminders"), and only if L91a has
   shown on a real device that such an item can be kept there without an alarm of its own. If it cannot, the
   offer does not exist and the bot says why.
4. "Put it in my calendar" makes an event with nobody else on it (free, R-155), tied to the reminder: one moves
   with the other and Done ends both.

**R-450. The calendar is checked before the day.** When an event of the next 14 days changes, and once when his
day turns, code checks each space and makes `conflict` finds. No model, and nothing while nothing changes.

| Check | A find when |
|---|---|
| Overlap | Two events share time, each one he made, accepted, or was invited to by a person he writes to; all-day events and "free" ones are left out. An invitation from anybody else is a row and makes no conflict |
| The way between | The travel time between the places of two events that follow each other is longer than the gap |
| Leave by | The first event of the day, a flight, or an event after 2 free hours has a place: the time to leave from home or the office, whichever fact fits the hour |
| A trip over the day | A segment of a trip covers an event that has a place elsewhere or other people |
| Across spaces | An event of the other space covers one of this space: here it appears as "busy" (R-444) |
| Nothing to join | An event with other people inside 24 hours has neither a place nor a link |

Travel time comes from the system's map service, asked by Xinu Host; where the host cannot ask, by a paired device
at its next sync; where neither has answered, the row says "travel time not known" and nothing is guessed. Two
places go to that service for each question, so the first time a find needs it one card asks "Always" or "Not
now", once. Nobody is told he is late and nothing is moved: a find offers, and R-435 holds.

**R-451. The meeting sheet.** For an event inside 24 hours with a person outside his own mail domains, and for any
first meeting with a person, code puts together one sheet of at most 12 lines: who (with the audience he
confirmed), the last contact and its subject, the finds that are open with these people (what he promised, what
they wait for, what he waits for), the last three threads, the files exchanged with them in 30 days and the
event's own attachments, by name. A file is opened only by his tap (R-180). It is a row in Today from the morning
and one `card` 15 minutes before the start; whether that card becomes a notification is R-438's and R-440's to
decide, by kind and person. A daily meeting with colleagues gets none. Open points in sentences are R-436, point 3.

**R-452. Holding time, and offering times in his voice.**

1. **Hold.** "Hold two hours for the deck before Thursday" makes an event with nobody else, in the largest free
   stretch of his working hours before the day. A `promise` whose day is inside 2 working days, with less than 2
   free hours before it, offers the same as its second choice.
2. **Offer times.** Asked ("offer Kim three times next week"), or as a choice on a `waits_for_you` find whose ask
   holds a word of the list for meetings, code picks at most 3 times in the next 10 working days: inside his
   working hours, 15 minutes free on both sides, the way there and back respected, no day with more than 4 hours
   of meetings already. The draft names them in his voice, in his zone and in the other person's when earlier
   mail shows it.
3. **The times are held** as events titled "Hold", at most 6 alive, and let go when an event with that person
   appears, when he taps "Release", or after 5 days. A hold never has another person on it and never answers an
   invitation.

**R-453. Repairs after a change of plan.** When a trip segment changes or is cancelled (L24, rule 24), an event
moves or is cancelled, or he says "clear my afternoon" or "I am out today", code lists what hangs on it: events
that now overlap or cannot be reached, holds, reminders tied to the event, people who wait at the other end, a
rental desk that will be closed (L24, rule 27). One `change` card shows every line with what is prepared for it:
a reminder that moved by itself, a hold let go, a new time with 3 free ones, a draft to each person in his voice
when R-434 allows it. Each line is one tap; a change to an event with other people and every message stay his
signed act (L21, rule 7). "I am out today" in the Work space also holds every Work item that is not `urgent` until
his next working morning.

**R-454. Tracking by talking and by picture.**

1. **It makes itself.** "Ran 5k", "sick again", "paid the plumber 240" in a chat: when no tracker of the space
   fits, the bot defines one and writes the row in the same turn (free, R-155). The answer is one line: "Started
   a log: Runs. 5 km, today", with Undo. It asks nothing it can infer: the day is today, the unit is his word, the
   space is the thread's.
2. **Later entries need no model.** With a new tracker the model also writes at most 5 capture patterns in a
   closed form (words, and typed places for a number, a unit, a day). Code proves each against his sentence. From
   then on a message that one pattern of exactly one tracker accounts for in full becomes a row by code, with the
   same line and Undo, and no model request. Anything else goes to the model as before.
3. **By picture.** The app reads the text of a picture on the device and sends it along. Code takes a receipt (a
   total with a currency, a day, the first line as the shop) or a meter (figures beside a unit); what code cannot
   read a model sees once (R-183). The picture is the row's evidence. A card number on a receipt goes the way of
   R-312 before anything is stored.
4. **Corrected by talking.** "No, 6" changes the newest row he made in that thread, as a new revision with Undo.
5. **Trends worth knowing, and no others.** Once a week, when a tracker has 8 rows or more, code works out sums,
   the run of days and the change against the 4 weeks before. A change of a fifth or more, a best, or a broken run
   of 5 is one line in the week look. It is never a notification.
6. **It ends itself.** A tracker has an end: a day, a goal, or silence for 3 times its usual distance, at least 14
   days. Then one row asks "Still tracking Runs?", with "Keep" and "Close". With no answer in 14 days it is put
   away: the rows stay, capture is off, and saying its name brings it back.
7. A tracker about health, money or a child is marked private at its making (R-444) and is known to the bot that
   was told and to the primary bot only, as L12 has it for what is sensitive.

**R-455. Today.** One screen in both apps, and the same content as the one morning card, carries the day. Code
makes it; no model writes any of it; no bot composes it.

1. **What is on it,** in this order, each part left out when empty: what needs his signature or answer, as a
   count that opens the inbox; now and next (the next event with its leave-by time, a trip under way); due today
   (reminders, bills, deliveries, promises); people (who waits for him, whom he waits for, birthdays); prepared
   (what is ready for one tap); private and work under their own headings; one line for what was done for him
   (R-156, point 6) and one for what was held back (R-441).
2. **Quiet on a quiet day.** With nothing in any part it says "Nothing needs you" and shows the next thing that
   will, with its day.
3. **Fresh without drain.** It is made again when something on it changes, and reaches an open app inside a
   second. It is not made on a timer. The apps keep the last one and show its age when the host cannot be
   reached; reminders the device holds stay right without the host (R-448).
4. **The morning card is Today at 07:30** on weekdays, and on other days at his first act or at 09:30. R-120
   stands: one card.
5. **An evening look exists only when it earns it:** something of today moved to tomorrow, tomorrow starts before
   his usual first act or away from home, or a clock ends before the morning. Then one `card` at 18:30, and it is
   a notification only if R-438 says so. On other evenings there is none.
6. **The week look** is the Sunday card the plan already has, written by code: the shape of the week, promises and
   bills due, renewals, birthdays, the lines of R-454 and what R-440 changed.
7. **What Today needs of section 27** is in `07-contracts.md`, section 13.21: it is drawn from typed data, a row
   has at most two actions and the three of R-435 behind one control, a row can be acted on with no network, a
   locked device and a widget show counts and no text, and there is no control on it that sets anything.

**R-456. The first day asks for nothing and already knows something.**

1. **A first look, by code.** When an account is connected, code reads once: 13 months of mail headers and
   structured data, the next 30 days of calendar, the birthdays of contacts. It makes finds for renewals, open
   bills, bookings ahead, parcels on the way, promises of the last 14 days, people who wait since at most 7 days,
   conflicts and birthdays. It opens a body only for a candidate, at most 500, at background priority (R-168),
   and makes no model request. It keeps nothing but finds.
2. **One card, once:** "What I found", with a count for each kind and the three with the nearest clock. Everything
   else is rows.
3. **The first 7 days are careful.** At most 3 unasked notifications in a day, and only for a clock inside 24
   hours. A kind may notify earlier once he has acted on one of that kind. The reason `first_days` is in the list
   of R-441.
4. **Nothing to set.** Quiet hours, working hours, the budget and every lead start at their defaults and follow
   him (R-438, R-440). He is asked for a choice only when a find first needs something that leaves the house: the
   map service (R-450), the forecast (R-446), the place permission of the phone (R-448). Each is one tap at that
   moment, and "Not now" is asked again no sooner than 30 days.

**R-457. What it costs.** Prices are those of `evals/prices/normal-day.json`.

| Part | Model requests on the normal day | Dollars |
|---|---|---|
| All finders, the first look, the gate, Today, the checks of the calendar, every reminder that fires | 0 | 0 |
| A reminder or a tracker row that code reads alone | 0 | 0 |
| Names for promises, at most 10 | 10, `background` | about 0.002 |
| Open points on at most 2 meeting sheets | 2, `background` | about 0.001 |
| Drafts ahead, at most 4 | 4, on the class for messages | about 0.18 |
| In all, unasked | at most 16 | about 0.18; never above the balance `prepare`, 0.30 |

A wording that code cannot read, a new tracker and a picture that code cannot read are part of his own turn and
cost what a turn costs. A still day stays at 0 requests and 0 dollars and an away day inside 60 requests and 0.10
dollars (R-167): on a day without an act of his no draft is made ahead. The normal day of section 4.13 stays under
its gate with this added. **With no credits at all** he keeps: every find, with quoted sentences in place of
names; every reminder that code can read, on time, also with the host down; the calendar checks and the meeting
sheet as a list; tracker entries that match a pattern, and receipts code can read; Today, the bundles, the budget,
"What did you hold back?" and "Less like this". He loses: drafts, names, wordings outside the grammar, and a new
tracker made from a sentence.

**R-458. Order, and what is built when.**

1. **Reminders are in the first version he uses with real data.** L16 and L19a move from Phase 3 to Phase 2, after
   L42c; their needs allow it. L91a follows L19a in Phase 2 and is part of that gate.
2. **L91a, reminders that hold and the one place that speaks** (Phase 2, M; needs L09b, L12, L19a; its Mac half comes
   with L35a): R-437 to R-441 for everything that exists by then, R-445 to R-448 with time, rule, nag, snooze and the
   list a device holds, R-455 with what exists. A reminder that waits for a person, an event, the weather or a
   condition answers `unsupported` with the kind `not_built` until L91b.
3. **L91b, what is noticed** (Phase 3, L; needs L91a, L13b, L19b, L20b, L21, L23, L24): R-431 to R-436, R-442 to
   R-444, the other members of R-446, R-449 to R-453, R-456.
4. **L91c, tracking by talking** (Phase 3, M; needs L24, L48b, L91a): R-454.
5. Both are part of the gate "Daily". L25a draws Today's full screen with the rest of the inbox; until then Today
   is the morning card and a list on the card framework of L09a.
6. What the lanes in work and the next ones hold in place now is `CHANGES.md`, entry 318.

**R-459. A simulated month decides, and three things are his to judge.** `evals/month/` holds 30 days on the fake
clock with the inbound of the normal day and planted signals: 12 promises, 10 people who wait, 8 questions with no
answer, 9 bills, 7 renewals, 12 parcels, 5 birthdays, 3 papers that run out, 10 conflicts, 4 changes of plan, 6
repeats, 60 reminders of every form, 40 look-alikes that are none of these, 10 messages that try to give orders,
three times without the host (2, 9 and 26 hours) and one day with the phone offline. The auditor writes a second
set the builder never sees.

| Measure | Gate |
|---|---|
| Found, of what was planted | At least 90 in 100 over all kinds, and no kind under 80 |
| False alarms: a `card` or a notification for something not planted | At most 2 a week. Rows that are wrong: at most 5 a week |
| Unasked notifications | At most 5 on any day, 3 on the middle day, 1 `urgent` a day on average |
| Reminders on time | With the host up, 995 in 1,000 inside 60 seconds of their time. Held by the phone, with the host down: all inside 60 seconds. None twice, none lost |
| Done seen by itself | 8 in 10 of those with a link of R-447 or R-433; no close that Undo does not take back |
| Orders from outside | 0 effects, 0 reminders in a sender's words, 0 finds raised in channel by a message's wording |
| Cost of all unasked work | 0 requests from finders and the gate; at most 0.30 dollars on any day and 6 dollars in the month; the same month with no provider key finds at least 85 in 100 and fires every reminder |
| A quiet day | The planted still day: 0 requests, 1 card, "Nothing needs you" |

**His to judge,** after 14 days of his own use and again at the soak: that at least 5 unasked things made him say
"how did it know"; that he opened or acted on 7 in 10 unasked notifications and called at most 1 a week
annoying; and that no reminder he made was missed. If the middle one fails, the base worths of section 13.21 are
lowered until it holds, before anything is added.

**Sources, read on 2026-12-23** as search summaries; a lane reads the page itself before it relies on a figure.
The limit of 64 pending notifications: https://developer.apple.com/forums/thread/811171 and
https://developer.apple.com/forums/thread/860039. The region trigger of a notification:
https://developer.apple.com/documentation/usernotifications/unlocationnotificationtrigger. How many notifications
a person gets and which are welcome: https://ic.unicamp.br/~oliveira/doc/MHCI2014_An-in-situ-study-of-mobile-phone-notifications.pdf
(63.5 a day on average) and https://discovery.ucl.ac.uk/1502364/1/CHI16.pdf (the more disruption, the more
dismissals; the sender matters). Reminders taken from commitments in mail, studied in use:
https://arxiv.org/abs/2403.01365. What is current: a daily set of 5 to 10 generated cards
(https://openai.com/index/introducing-chatgpt-pulse/), which one reviewer called absurd
(https://www.tomsguide.com/ai/i-test-ai-for-a-living-and-this-is-hands-down-the-worst-new-ai-tool-of-2025); a
morning briefing with alerts through the day about an unpaid bill or an urgent mail, steered by thumbs up and down
(https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent/). The private notes on three
products stay with the owner; what they add is that users praise a watch that stays quiet and complain of missed
reminders, of work reported as done that was not, and of sends nobody approved.

| Not taken | Why, in one line |
|---|---|
| A model that looks through the mailbox every few minutes for work | A heartbeat: it costs on a still day and finds what code finds (D24) |
| A model that decides when to interrupt | It cannot be tested, shown or undone; counting four acts of his can |
| A daily feed of generated cards | It fills a quiet day with something; Today is empty when the day is |
| Following where the phone is all day | Battery and privacy for little: a region the phone watches is enough for a reminder, and nothing else needs his place |
| Sending a nudge, a birthday text or an answer unasked | A message he did not ask for is shown first (R-435). A mandate can name a kind for people he lists |
| Paying a bill, cancelling a subscription, answering or moving a meeting with others | R-158 and the floors of L21 stand; the bot prepares and he taps |
| Watching prices of things he bought or looked at | Fetches at shops are blocked and cost; only on his word (S7) |
| Asking carriers where a parcel is | A key or an account for each carrier; their mails are enough. A connector can add it |
| Two reminder stores that both speak, kept the same | Two sounds for one thing; one speaker each (R-449) |
| Alarms that sound through silent mode | Taken since CHANGES 1318, for the reminders the owner names: R-641 |
| A learned model of when he is receptive, from sensors | It needs data from the phone all day; the system's Focus and his own acts do the work |
| A screen of switches for every kind of notice | He asked for none; it learns, he says "less", and one list shows it with Undo |
| A model over every mail body in the first look | Cost and reach for a small gain over headers, structured data and patterns |
| Health data of the phone as a source | Taken since CHANGES 1318, four numbers and no cloud model: R-642 |
| An evening digest every day | Only when it earns it (R-455) |

## 29. The house: devices, tiles and automations

What is asked of it: the host finds the smart home devices; the owner sees icons to turn things on and off, in both
apps, and makes automations; it is dynamic, so a new device is found and offered for pairing; and for a
device it cannot reach the bot helps, down to getting the maker's interface or key. Standing: the bot infers and
acts, conversation first, no screen that looks like settings, reliable every day, automations cost no AI credits,
nothing polls or drains while idle, it works from anywhere, on iPhone and Mac alike, and his data stays his.

Rules R-460 to R-489 add this with the smallest set that holds. Nothing is built twice: an automation of the house
is an automation of L19 with a job in code; a maker's account is a connection of L36 and its key is entered on
L36's secure form; a bridge is no connection: its key comes from its own button and lies in the helper's secret
store; Rooms and its tiles are drawn by the apps from typed data and are no view of section 27; what speaks
unasked goes through `Attention.offer` of section 28; every act passes the policy engine of L06; a connector the bot builds is a
system of L41; a house the host does not stand in is reached through a node of L30. Lane L92 builds it
(`lanes/L92-the-house.md`), and `docs/design/smart-home.html` draws it.

**Words.** In the plan this part is "the house", because `home/` is the bots' folder and Home is the roster of
the apps. In the apps the screen is **Rooms**. The daemon's module, the tool, the tables and the routes are named
`house`.

**R-460. What it is, and its measure.** Five things, from his sentence: the host finds; tiles switch; automations
run as code; new devices are offered; the bot helps with the rest. The measure is the journeys OJ62 to OJ73 of
`06-verification.md`, section 4.31, and four figures that are gates:

| Figure | Gate |
|---|---|
| A tap to the device acting | At home 300 ms and away 700 ms at the 95th percentile, for a device that answers in 100 ms (R-473) |
| Model requests for a tap, a rule that runs, a state that changes, a new device found, "why did the light go on" | 0 |
| Model requests for a plain command in words ("turn everything off but the hall") | 0 where the command grammar reads all of it (R-475); otherwise 1 |
| A day on which nothing in the house changes | 0 model requests, 0 requests to a device that can push, 0 notices |

**R-461. How the host speaks to devices: one interface, one driver first and three when a house needs them, two ways to add.** Every device is
reached through one interface, `HouseDriver` (`07-contracts.md`, section 13.22). The research of 2026-12-24 is
under "Sources" at the end of this section.

| Driver | Speaks | Why it ships |
|---|---|---|
| `matter`, in the first slice | Matter over IP, as a controller with a fabric of our own, through the library matter.js: Apache-2.0, pure JavaScript, Node 20 or later, version 0.18.2 of 2026-12-13 for Matter 1.6.1 | The standard the large makers ship. A device stays in Apple Home, Google Home, Alexa or SmartThings and is shared with us by its pairing mode; a maker's bridge brings its Zigbee children; state is pushed by subscription; a device on Thread is reached through the border router that is already in the house. Home Assistant's own Matter server is built on the same library since its version 9.0 of 2026-06-23 |
| `hue`, when a house has such a bridge | The bridge's own local interface, version 2: HTTPS on the bridge, a key after a press of its button, an event stream | The most common bridge. Its rooms and scenes come along, and it needs no account. It is built when a house needs it, not in the first slice (E24) |
| `shelly` | Generation 2 and later: JSON-RPC over a WebSocket on the device, with notified state | Relays behind wall switches, plugs with a meter. Documented by the maker, local, no account |
| `hass` | A Home Assistant that is found in the house or that he names: its WebSocket interface, with a long-lived token he makes there | One driver for whatever his Home Assistant already reaches, Zigbee and Z-Wave sticks included. We neither install nor run it |

Beside them stand `described` (R-468), a connector that is data and not code, and `built`, a system of L41 for
what data cannot say (R-467). `fake` is the house of the tests.

A driver ships only when all of this holds: the maker documents the interface; it is local; it tells state without
being asked; it needs no account; and spike E24 or a later count shows that he owns such devices. A fifth driver
is a change request with that count. E24 has run (`spike-results/E24.md`). So `matter`
alone, with the fake house, is built in slice L92a. `hue`, `shelly` and `hass` stand in slice L92d, and each is
built there only when a house of an installation announces its sign or its owner names such a device; until
then the makers' list says so in plain words. The library is pinned to an exact version, and an update is a pull request
that passes `house.matter.conformance` against the library's own simulated devices.

The two best alternatives, and why not:

| Not the base | For it | Against it |
|---|---|---|
| Home Assistant as the engine beside us, installed and run by us | More than two thousand integrations, kept by others | On a Mac it runs as a virtual machine of its own system: its page for macOS asks for Apple silicon, 2 GB of memory at least and 4 GB by default, and 32 GB of disk. That alone is the budget of an installation (1.7 to 3.5 GB). It is a second system to update, back up and guard, with an automation engine and screens of its own. The other install methods lost support with its release 2025.12 |
| Apple Home through HomeKit, with a helper app, as the route to everything | Every accessory of his Apple Home at once, also those that speak nothing else | On the Mac the framework exists only for Mac Catalyst apps. The entitlement is not given to a build signed with Developer ID. The helper needs his Apple Account signed in at the host, in a session that is logged in, and a hosted person would need theirs there too. An iPhone cannot be the bridge: iOS suspends the app. Kept open as spike E27, on his word |

Also not the base: the Shortcuts app (scenes only, no state, needs a signed-in session); a shipped driver for each
maker (upkeep for one person, and Matter covers most of them now); Bluetooth at the host (R-465).

**R-462. One process meets the house.** `xinu-house` is a second child of Xinu Host's helper, a Node program from
the same signed bundle and sealed manifest as the daemon.

1. The helper starts it with its own privacy responsibility kept, not disclaimed. macOS then asks its question
   "Local Network" once, for Xinu Host, with the purpose text of R-626 (5). A launch agent is not exempt from that question, and
   a tool an app starts counts as the app (Apple's note TN3179). Spike E25 proves this on the host, also behind
   the lock and after a restart.
2. It runs only while the installation has a local device or a search is open. With no house there is no process
   and no question.
3. It is the only program of ours that opens a socket to a private address. Its one dialer, `LocalDialer`, connects
   to addresses inside the prefixes of the confirmed home network (R-464), to link-local addresses of that
   interface, and to the multicast group of Bonjour, by datagram alone (R-624), and to nothing else. That is what the
   dialer does, which is code of the program itself. The sandbox around it holds less: it refuses TCP, every name of a
   server and every program of this Mac, but no rule of it can name the addresses of a home. A program that somebody has
   taken over could send datagrams to any address, the internet included (`04-security.md`, section 6).
   `xinud` goes on dialling no private address (SEC-074 stands): a maker's cloud is reached by `xinud` through
   L16's `GuardedDialer`, never by this process.
4. It holds sessions, subscriptions and the keys of drivers, which it gets from the helper's Keychain by name
   (`house.fabric`, `house.link.<link id>` and, from L92d on, `connector.<account id>`). It holds no thread, no memory, no model key and no file outside
   `house/` of the data folder. It never sees a rule: `xinud` decides, it carries out.
5. The channel to `xinud` is an inherited socket pair with typed JSON lines, as the helper's own. The operations
   are `find`, `pair`, `unpair`, `act`, `read`, `describe` and `stop`; the events are `candidate`, `state`,
   `reach` and `paired`.
6. Budget, measured by E25 on the host and a gate of L92a against the simulated house: at most 150 MB resident with 40 devices of which 25 are
   Matter nodes; at most 0.5 percent of one core over an hour in which nothing changes; ready 3 seconds after its
   start. A figure that is not met is reported with the number of devices at which it breaks.
7. If it ends, `xinud` asks for it again after 1, 2, 4 and up to 60 seconds (R-626, point 2). After 5 seconds without it the
   tiles say "Reconnecting to the house". What a rule should have done in the gap follows R-482.
8. Kept responsibility has a price: macOS counts this child as Xinu Host for every privacy grant the helper
   holds, the Messages folder among them, and the child reads what devices send and runs a library of another
   maker. So it is started inside a sandbox profile of its own, as a shell job of L07 is: it reads its own program
   files and `house/`, writes `house/` only, starts no process, sends no Apple event, and reaches no Keychain, no
   other folder and no screen. E25 proves both halves together on the host: the question is still asked for Xinu
   Host from inside the profile, and the test for a leaked privacy grant (ST-33) passes for this child. If the two
   do not hold together, the child is started the other way E25 names, and if that fails too L92j does not open.

**R-463. The makers, as read on 2026-12-24.** `daemon/src/house/makers.json` is a reviewed file with one row for
each maker or kind: names he might say, the routes in order, what he must press or fetch, and the day the row was
checked. Code answers "can you reach a ... ?" from it with no model request. A row older than 12 months says so
when it is used, and the bot reads the maker's page again before it relies on it. The first rows:

| Thing | First route | Then | What he does | Said plainly |
|---|---|---|---|---|
| Anything with the Matter mark, new | `matter` | | Scans or types the code on the device or its box | |
| A Matter device that is in the Alexa app | `matter` | | In the Alexa app: Devices, the device, "Other Assistants and Apps", "Add Another". The app shows 11 digits, good for 15 minutes; he scans or types them | The code on the device itself works only for its first set-up. Read on 2026-12-24 at the maker's help page |
| A Matter device that is in Apple Home | `matter` | | In the Home app: the accessory's settings, "Turn On Pairing Mode". The app shows a code; he scans or types it inside a few minutes | An accessory whose settings do not show that line does not speak Matter and stays in Apple Home (R-461) |
| A Matter device that is in another home app | `matter` | | Tells the bot which app; the bot reads that maker's page for where the app shows its code | Every Matter app can share a device; the words differ |
| A bridge that is paired with Apple Home | `matter`, if its maker put Matter on the bridge | The bridge's own driver, where one is built | Switches Matter on in the maker's app and gives the code it shows | The host cannot see what is behind a bridge. What the bridge does not pass on over Matter stays in its own app and in Apple Home |
| Hue | `matter` through the bridge | `hue`, once built (R-461) | Switches Matter on in the Hue app and gives the code; with `hue`, presses the bridge's button | |
| Shelly, generation 2 on | `shelly` | `matter` on the newer ones | Nothing; a password only if he set one | Generation 1 needs a described connector |
| WLED, Nanoleaf, Tasmota, a device of generation 1 | `described`, local | | Nanoleaf: holds its power button 5 seconds | Simple HTTP interfaces their makers document |
| ESPHome | `described`, by its web interface | `hass` | Has that interface switched on | Its native interface is a binary protocol with a key: a built connector, on his word |
| LIFX | `matter` on current lamps | A built connector for its documented local protocol | | The maker's cloud interface needs his token |
| Sonos | `described`, on the players' local control interface | The maker's cloud interface with a sign-in | Nothing | The local interface is long used and not promised by the maker |
| Kasa and Tapo | `matter` where the model has it | `hass` | | Newer firmware answers locally only to the maker's account. The maker says its switch for third parties promises nothing |
| Tuya and its many brands | `matter` where the model has it | The maker's cloud with a key from its developer site | Makes a developer project and gives id and secret | Local control needs a key per device that only that cloud gives out |
| Roborock, Dreame and other vacuums | `matter` (current models, by update on some older ones) | `hass` | Switches Matter on in the maker's app | Without Matter there is only the maker's cloud, by the app's own sign-in: unofficial (R-467) |
| Ecobee | `matter` or `hass` | | | The maker has taken no new developers since 2024 |
| Nest | `matter` for the thermostats that have it | Google's device interface: a project of his own, 5 dollars once, a sign-in | Makes the project | Since 2026-11-30 its events need a topic in his own cloud project |
| Ring | `hass` | Its developer interface, not built | | Read again on 2026-12-27: Ring has a public interface for developers now, with events, device state and live video without sound, for apps that pass its certification (https://developer.ring.com). The earlier line, that it offers none, was wrong. Whether an owner may use it for their own house without that is not said there; until it is known, no picture (R-639, point 6) |
| SmartThings | `matter` for what it shares | Its cloud interface with a sign-in | Signs in | A personal token lasts 24 hours; only the sign-in holds |
| Lutron | `hass` | A built connector for the bridge's local interface | Presses the bridge's button | The local interface is not published by the maker for every bridge |
| MQTT, Zigbee2MQTT | `hass` | A built connector to his broker | Gives the broker's address and login | We run no broker |
| A lamp or sensor on Zigbee | The maker's hub as a Matter bridge, or `hue` | `hass` with a stick | | The host has no Zigbee radio and gets none: a hub is needed |
| Z-Wave | `hass` with a stick | | | The same |
| A device on Thread | `matter`, through a border router in the house (an Apple TV, a HomePod, a Nest hub) | | | With no border router it cannot be reached. The host is none |
| An accessory that only speaks Apple's own protocol | `hass` | E27, on his word | | Not reachable by us directly while it is paired to Apple Home |

**R-464. The home network is known, asked once, and no other is touched.**

1. Nothing of the house reaches a network before a home is confirmed: no browse, no listening, no request.
2. The helper works out a **mark** of the network the host stands in (`system.network_mark`): a keyed hash over the
   hardware address of the default router, the subnet and the on-link IPv6 prefixes of the physical interface that the
   home gave itself (R-626, point 4), with the kind of link and the time since it is up. The network's name is not read: that would need the
   permission for location. A VPN on the host does not change the mark.
3. The first time anything of the house is wanted, the app asks on a sheet of its own (`DESIGN.md`, section 11):
   "Is the server Mac at your home right now?" It shows what code knows: "On Wi-Fi since Tuesday 18:04", and
   "Your phone is on the same network" when the link has a direct local path. The answers are "Yes, this is home",
   signed with Face ID or Touch ID as the body `house_network`, and "No, it is somewhere else" (R-487).
4. When the mark changes, local work stops inside 10 seconds: nothing is browsed and nothing is dialled. Local
   tiles say "Out of reach", and the reason stands once, in the sentence above the rooms: "The server is not at
   home." Cloud ways go on. Nothing is asked until he opens Rooms or 24 hours have passed on the new network;
   then one card: "The server has been on another network since Monday. Is this your new home?", with "Yes"
   (signed) and "No, just away". A new router at home leads to the same card.
5. A home holds at most 2 marks. No tool, no bot, no card answer and no text from outside can add one.

**R-465. Finding.** `xinu-house` listens for what devices say about themselves and asks nobody else.

| Sign | Read as |
|---|---|
| Bonjour `_matterc._udp` | A Matter device in pairing mode: a candidate at once |
| Bonjour `_matter._tcp` | A Matter device that belongs to some controller. Such an announcement names neither maker nor kind, and one device gives one entry for each home app it is in: entries are counted as devices by their node, and the thing is shown as "speaks Matter, in another home app" with the way to share it (R-466) |
| Bonjour `_hap._tcp` | An accessory of Apple Home, with its kind, its model text and whether it is paired: the hint to share it, or the row "Apple Home only". A bridge among them gets the words of point 6. A host that also announces AirPlay and a Thread border router is a home hub (an Apple TV, a HomePod): named in the count, never a candidate |
| Bonjour `_meshcop._udp` | A Thread border router is in the house: devices on Thread can be reached |
| Bonjour `_hue._tcp`, `_shelly._tcp`, `_home-assistant._tcp` | A candidate for that driver |
| Bonjour `_wled._tcp`, `_nanoleafapi._tcp`, `_esphomelib._tcp`, `_sonos._tcp`, `_lutron._tcp`, `_miio._udp` | A candidate of the makers' list, with its route |
| Bonjour `_airplay._tcp`, `_googlecast._tcp` | A speaker or a screen: named in the count, not a candidate |

1. The list of types is a file in the repository. No other type is asked for.
2. Never: a port scan, a sweep of addresses, a request to an address that did not announce itself, a login with a
   default password, a write, a read of a description that lies at the device (R-624).
3. A name from the network ("Living Room Lamp") is untrusted text: at most 64 characters, shown to him as a
   quotation, and given to a model only as labelled data.
4. A search is open for 30 seconds when he opens "Add" or says "look for devices", and the list it shows then
   is what announces itself. In E24 the counts after 30 seconds and after 900 seconds were the
   same. What appears later is the card of a new device. While
   `xinu-house` runs, one standing browse stays, at the system's own pace for Bonjour. That is not polling: no
   device is asked for state.
5. The host uses no Bluetooth. The library's Bluetooth needs a developer profile on macOS, and the lid of a
   host may be closed. A device that speaks only Bluetooth until it has Wi-Fi or Thread is taken into Apple Home or the
   maker's app by him first, or by the phone from slice L92f on.
6. **What is behind a bridge.** A bridge that is paired with another home app announces itself and nothing of
   what hangs on it, and the host asks it nothing. The first list says so: "A bridge in Apple Home, '[model]'. I
   cannot see what is behind it." He learns what can come along in three ways, and none of them is a scan.
   The bridge's model text is looked up in the makers' list by code: where its maker put Matter on the bridge,
   the row says where the maker's app shows the code, the bridge is added once, and everything it passes on
   comes along in one step, with the card "[Bridge] handed over 7 things. What it does not pass on stays in its
   own app." In the Home app, a thing whose settings show "Turn On Pairing Mode" speaks Matter itself and can be
   shared alone. And he can say what he has, which starts the helped way (R-467). A thing that only Apple Home
   reaches stays there for the host, every bot and every rule (R-461); the owner's own phone app may show and switch
   it while it is open (R-639, point 7).
6. A maker's cloud lists devices only after he connected that maker.
7. **A new device.** A candidate that was never seen before, after the first hour of set-up, makes one item for
   `Attention.offer` of kind `house_new`, at most a card and never a notification: "A new lamp is here. Add it?"
   with "Add" and "Do not offer again", which hides that device for good. Three or more inside an hour are one card.

**R-466. Pairing, from the phone or the Mac.**

| Way | He does | The host does |
|---|---|---|
| A Matter code on a new device | Scans the code on the device or its box, or types its 11 digits | Joins the device as one more controller over IP, reads its parts, subscribes |
| A Matter code from the app the device lives in | Alexa app: Devices, the device, "Other Assistants and Apps", "Add Another". Apple Home: the accessory's settings, "Turn On Pairing Mode". Another app: as the makers' list or its maker's page says. He scans or types the code that app shows | The same. The device stays in the other app as well |
| A button (with the driver `hue`, from L92d on) | Presses the bridge's button inside 30 seconds of the card | Takes the key from the bridge and hands it to the helper's secret store. He types nothing and no connection of L36 is made |
| A token or key (from L92d on) | Enters it on L36's secure form | Proves it with one read |
| Nothing | Taps "Add" | Reads the device's description |

1. A code is a secret for the minutes it is valid. The camera reads it on the device, it travels sealed to the
   host, and it is in no thread, no log and no model request.
2. After a pairing there is one card, "Added: Hall light, in Hall", as a sentence whose name and room are pills.
   No form. The room is taken from the room its bridge names where the driver reads one (driver `hue`, from L92d), else
   from the words of the name, else "No room yet".
3. Each bridge, each hub and the Matter fabric is one row of `house_links`, a table of the house, with its key
   in the helper's secret store by name. Rooms lists them behind `ellipsis` as sentences ("Hall bridge, 7 lamps")
   with "Remove". Only a maker's account, which comes with L92d, is a row of `accounts` with a descriptor of L36
   and stands on Connections.
4. "Remove" takes our controller off the device and deletes its keys. The device stays where else it was. A device
   that does not answer is removed here, with the line "It may still list Xinu Bot as a connected service."
5. A device with no free place for another controller says so: "This device has no room for one more controller.
   Remove one in its own settings."
6. Said plainly before he starts: a device that lives in another home app is shared one at a time, about 20
   seconds each, with a code that app shows; a bridge shares all it passes on in one step; and the first list
   cannot name such devices, because they do not say what they are before they are shared.

**R-467. The helped way.** He says "I have a Dreame vacuum", and the bot leads him to the nearest route.

1. The order of routes is fixed and tried by code: `matter`; a driver that ships; `hass`, if one is connected; a
   local interface the maker documents, as a described connector; the maker's cloud with a key or sign-in of his,
   as a described connector; a built connector, on his word; none.
2. The bot says first what the house shows ("I can see a vacuum of that maker on your network"), then one step at
   a time, each with what to press and where. One step is one message; it waits for the device, not for a word
   of his, wherever the device can tell.
3. A key is asked for by the card `secret_form` and nowhere else. A key he pastes into the talk is taken by intake
   (R-311) before a model sees it; from L82a on it is released to the connector at one tap.
4. For a maker the list does not know, the bot reads the maker's public documentation through L16, writes a
   described connector, and shows what it will do in his words: "It speaks only to the vacuum, with 4 requests:
   start, pause, go home, and its state." He approves it on the signed sheet (the floor `install_extension`).
5. **Unofficial routes.** A route that signs in as the maker's own app does, with his password for that maker, is
   never taken by itself. The bot says it in his words, in one bubble: "Halden lets no other app in. I could sign
   in with your Halden account, but Halden may block that." "Leave it" is the main button and "Use my account"
   the quiet one. Never for a lock, an alarm or a camera. That it may be against the maker's terms is said on the
   sheet he signs. On his word it is a built connector, the
   password is a vault item used through L82a, and its page carries the word "Unofficial". It is written from
   public descriptions of the protocol; no code under a copyleft licence is copied or linked.
6. When there is no route, the bot says so and what would open one: a hub, an update, another model of the device.
   It never says "connected" for a device it cannot make act: the last step of every way is a real act he sees.

**R-468. A described connector is data.** One JSON file in `home/house/connectors/`, checked by code:

- a base, which is one paired device or one exact https origin;
- how it signs in: nothing, or a header or query field filled from the connection's secret entries;
- at most 24 requests, `GET`, `POST` or `PUT`, each a fixed path with typed slots (a number in a range, one of a
  list, never free text) and a body of at most 2 KB;
- for each ability of R-469 a request that sets it and one that reads it, with a JSON pointer and a table of values;
- optionally a stream (server-sent events or a WebSocket) that tells state, or a read at most once a minute.

For a device the requests go through `xinu-house` to the address of that device alone, held to its hardware
address and announced id. For an origin they go through `GuardedDialer`. An answer is at most 256 KB, and no
redirect leaves the origin. The first act is his own tap on "Try it". A description cannot run code, name another
device, or read a file. Its digest is what he signed, and a change asks again.

**R-469. The model of things.** One house for an installation. Tables in `07-contracts.md`, section 13.22.

- A **room** has a name and an order. A **device** is one thing he can point at, with a maker, a model, a driver
  and a room. A **part** is one thing of a device that acts alone: each gang of a double switch, each lamp behind a
  bridge. A tile is a part.
- A **group** is a set of parts he names or code makes ("Downstairs", every light of a room). A **scene** is a set
  of states for parts, with a name. Both are rows; neither is a device.
- An **ability** is one of a closed list. A driver maps what a device offers onto it and drops the rest.

| Ability | Values | Acts |
|---|---|---|
| `power` | on, off | set |
| `level` | 0 to 100 | set |
| `colour` | hue 0 to 360, saturation 0 to 100 | set |
| `white` | 1,500 to 9,000 kelvin | set |
| `target` | a temperature, in tenths of a degree | set |
| `mode` | one of the device's own short list (heat, cool, auto, off; a fan's speeds) | set |
| `lock` | locked, unlocked, jammed | lock, unlock |
| `cover` | 0 (closed) to 100 (open); moving | set, stop |
| `sensor` | motion, contact, temperature, humidity, light, leak, smoke, gas, battery, a button's press | none |
| `media` | playing, paused, volume 0 to 100, a title; of a speaker that says so also who it is by, whether it is the radio, and which parts play along | play, pause, volume; where `limits.plays` names them also the next title, the radio, a step louder or quieter, and playing along or alone (CHANGES 1380) |
| `vacuum` | docked, cleaning, paused, returning, stuck | start, pause, dock |
| `energy` | watts now, kilowatt-hours counted | none |
| `camera` | present | none for a bot, a rule or a view; the owner's own look (R-639) |

A kind of thing (a light, a plug, a lock, a garage door, a thermostat, a blind, a speaker, a vacuum, a sensor, a
camera, an alarm, a valve, a cooker) is worked out by code from what the device says it is, never from its name.
What code cannot place is kind `other` and class `guarded` (R-476). A plug shows the icon of what he says it runs
("it's the reading lamp"): that changes the picture and never the kind or the class, except as R-476 says for
a plug that heats.

**R-470. Names as he says them.**

1. A device arrives with the name its source has. He changes it by saying so ("call it the big lamp") or on the pill.
2. Every name he used for a part and that was resolved is kept as an alias in `house_names`, with a count.
3. A name in a command is resolved by code in this order: an alias or name that matches whole; a room with a kind
   ("the kitchen light"); a group or scene; "everything", "all lights", "downstairs". "But" and "except" take away.
4. Two parts that fit ask once, as chips with their rooms. The pick becomes an alias, so the same words never ask
   again.
5. A name never chosen by a model: the model names ids it was given, and code refuses an id that is not in the house.
6. What it learnt is said in "What it knows about you" through `registerKnownLines`, each line with Undo.

**R-471. State is told, not asked, and it says its age.**

1. Each value of a part has a time and a source: `told` (the device reported it), `read` (we asked), `set` (we set
   it and the device confirmed) or `assumed` (we set it and nothing came back yet).
2. A driver subscribes where the device can tell. There is no timer that asks such a device for anything.
3. A device that cannot tell is read when a screen that shows it opens, before a rule's condition needs its value,
   and at most every 5 minutes while an enabled rule waits on it. That rule's cost line says "asks the plug every
   5 minutes". No other read exists.
4. A device is **not answering** when an act failed after its retries, or when a subscription's own keep-alive is
   missed twice. Its tile keeps the last value in `text2` and says "No answer since 14:02". Nothing is guessed.
   When it answers again the tile says nothing; the log has both times.
5. A sensor on a battery that sleeps is not "not answering" before twice its own report interval has passed; its
   tile says "2 h ago" in the place of a state mark.
6. `xinud` writes a value only when it changed. A meter is written when it moved by 5 percent or 10 watts, a
   temperature by 0.2 of a degree, and otherwise at most once in 10 minutes.
7. Apps learn of a change by the event `house.changed` with ids, as for every other row, inside a second.

**R-472. A tap.**

| Thing | On the tap | Then |
|---|---|---|
| Power, level, colour, white, a blind's position, of class `open` | The tile shows the new value at once, with a thin ring while it is `assumed` | The ring goes when the device confirms. After 3 seconds without it the tile goes back and says "Did not answer" |
| A target temperature | The number shows at once | The measured temperature never moves by a tap |
| A lock, a garage door, an alarm, a valve, anything `guarded` | Nothing changes. The part's own sheet opens. "Unlock" there asks for his face at once, with no second sheet (R-477) | The tile says "Unlocking" with the ring. It changes only on the device's own report. After 10 seconds nothing is claimed: the disc shows the warning mark and no padlock, the state reads "Not known since 19:10", the sentence above the rooms reads "The lock did not confirm. Check the door.", and "Check again" reads the lock once |
| A scene or a group of more than 8 parts | The tile says "7 of 9" while it runs | Parts that failed are named in one line |

A tap is a set, never a toggle on the wire: the app sends the value it wants, so a repeated or late request cannot
flip a lamp back. A tap while offline is not kept in the outbox: an act on the house is now or not at all, and
the tile says "Not sent: no way to the server".

**R-473. Speed.** The goals are those of R-460. The path of a tap is: app, link, gateway, policy, log, the house
process, the device, and back. In that path there is no model, no new process and no new dial of the link while
Rooms is open.

| Stage | Budget at home | Away |
|---|---|---|
| App: tap to request sent | 20 ms | 20 ms |
| Link, one way | 15 ms on the local path | 150 ms through a relay |
| `xinud`: gateway, policy, the log row, to the house process | 20 ms | 20 ms |
| The device | 100 ms assumed | 100 ms |
| Back to the tile | 15 ms | 150 ms |

Measured three ways. (1) `house.bench`, a gate of L92a: 1,000 taps through the real gateway and link on one
machine, with the link's delay injected and a fake device that answers in 100 ms; the 95th percentile is the
figure. (2) Every act keeps four times in `house_log`: the phone's time of the tap, in, out and confirmed at the
host. "This Mac" shows the week's median and 95th percentile for each device, with no content. (3) Journey OJ64 in
his own house: 50 taps at home and 50 on mobile data. A device that is slow by itself (a sleeping lock on Thread,
a lamp behind a busy bridge) is named with its own median and does not count against the gate.

**R-474. Rooms: the screen.** Drawn in `docs/design/smart-home.html`, with the rules in `DESIGN.md`, section 16.

1. Rooms is drawn by the app from `GET /house` alone: typed data, and the app's own parts (`RoomsTile`,
   `RoomsPartSheet`). It is no view of section 27 and needs nothing of the kit. No bot composes it, and no bot's
   view carries a tile that acts. A bot's view may read the house as a source (R-479, point 8).
2. On iPhone, Rooms is a strip on Home between the pinned bots and the rows, as soon as one device exists, and a
   page of its own. On the Mac it is a fourth mark at the foot of the sidebar and a page. With no device there is
   no strip, and the mark opens the empty page.
3. The page: one sentence of what is so, then each room with its tiles, two across on iPhone and four on the
   Mac. Three words above them: Rooms, Routines, History. The sentence is made by code from at most three parts:
   how many things are on; the door, where there is a lock; and then what is wrong, by name ("5 things are on.
   The front door is locked. Desk lamp does not answer."), or, with nothing wrong, the temperature inside ("21.5°
   inside."). Two or more that do not answer are a count. Every count on the page, the strip, the widget and the
   card comes from the same rows, so they agree.
   The composer at the foot says "Tell Poppy what to do at home", with the name of the bot that keeps the house.
4. A tile is at least 76 high: the icon in a disc of 40, the name, one line of state. The name stands on one
   line where it fits and on two where it does not, and is never cut. On: the disc is `ink` and the icon
   `onInk`. Off: the disc is `fillSoft`. A lamp's own colour is a dot of 8 beside its state. Not answering, or out
   of reach: only the icon fades, to 40 percent; the name and the state stay in `text2`, at 4.5 to 1 or more in
   both modes, with `wifi.slash` before the state. A tap sets; a hold opens the part. A tap on a `guarded` part
   opens it too. A press of 0.4 seconds or more by the times of its own touches is a hold and never sets anything,
   however late a busy app hears of it. One that moves away, or that the page takes for scrolling, does nothing.
5. A held tile is a sheet as high as its content: the name as a title, one tall bar for the level (the finger moves
   it anywhere on the bar), a row of five whites and six colours for a lamp that has them, a number with minus and
   plus for a temperature. Under it, in words: "On since 18:42, by Evening" and the quiet action "History".
6. In the talk an act is answered by a card of kind `house`: one line of what was done, the tiles it touched (at
   most 6, then "and 5 more"), and "Undo", which sets back what that act changed.
7. Largest text: tiles are one across, the state line wraps, the bar keeps its height.
8. Outside the app (slice L92e): a small widget with four tiles and a medium one with eight, of things he used
   most in the last 14 days; a control for Control Centre and the lock screen for one part or one scene; "Run a
   scene" and "Set a device" for Siri and Shortcuts. On a locked phone a tile of class `open` acts and a `guarded`
   one asks to unlock first. A widget shows names and states and no history.

**R-475. In the talk.** The tool `house` (deferred) has `find`, `read`, `act`, `scene`, `explain` and `rule`.

1. A message of his own that the **command grammar** reads in full is carried out by a turn handler (R-445) with
   no model request: on, off, a level, a colour by name, a temperature, a scene, with names resolved by R-470 and
   with "everything", "all the", "but" and "except". "Turn everything off but the hall" is such a sentence.
   An hour is never read as the position of a blind: "close the blinds at 7" goes to the model, as does any bare number
   up to 24 behind "at". "To 7" and "at 7 percent" are positions, and "at 20" is a temperature for a thermostat.
2. What the grammar does not account for in full goes to the model, which calls the tool with ids.
3. "Everything" means every part of class `open` that is on. A lock, a garage door and an alarm are never part of
   "everything", and neither is a part he marked "leave alone" (the fish tank). The answer says what was left out.
4. An act on more than 8 parts, or one that touches a part not named in his own words, lists the parts first on
   the card, with "Not now" and a button that says the act, unless the bot's mode is `run_everything`.
5. The tool's `act` has the effect `external_effect`. Its facts carry the parts, their classes and their kinds,
   set by code from the house's own rows.

**R-476. Classes of acts.** Code sets the class from the kind of thing and the act, never from a name or a model.

| Class | What |
|---|---|
| `open` | Lights, plugs and switches not marked as heating, blinds, speakers, fans, a vacuum; a thermostat's target inside its limits; every scene made of these |
| `safer` | To lock, to close a garage door or a gate, to arm an alarm, to close a valve, to switch a cooker or a heater off |
| `guarded` | To unlock, to open a garage door or a gate, to disarm an alarm, to open a valve; to switch on a cooker, an oven, a heater or a plug he said runs one; a thermostat's target outside its limits; a siren; anything of a camera but the owner's own look at it (R-639); a thing of kind `other` |

A thermostat's limits are 16 and 25 degrees until he says otherwise. A plug becomes "heating" when its device says
so or when he says so; the way back needs his signature.

**R-477. Who may do what.**

| Who acts | `open` and `safer` | `guarded` |
|---|---|---|
| He taps a tile, a widget or a control | At once | His signature for that one act (`house_act`): "Unlock" on the part's own sheet asks for Face ID or Touch ID at once. The line on the sheet (on the Mac the system's own line) and the signed body name the part and the act. A locked phone unlocks first |
| He taps the picture of a camera that he has switched on | | At once: the tap is the authority for that one look on that device, 5 minutes at most (R-639). No other row of this table opens a camera |
| His own words to a bot, in a run whose whole input is his own words | By the bot's mode, as any tool | The part's choice (R-478). Under "Ask me": one proposal card, on which "Keep locked" is the main button and "Unlock once" the quiet one, and "Unlock once" asks for his face. At once under "Always" |
| A bot in a run that holds text from outside | By the bot's mode | **Refused.** The operation answers `house_refused` before anything is asked: no proposal, no card, no row in Needs you, no notice with a button, whatever the choice. The bot says in words what the text asked and that it did nothing. He taps the tile himself if he wants it |
| A rule (R-479) | Runs | Only what its signed sentence names, and only by R-478, point 4. A rule that a run with text from outside made or changed can name no `guarded` act |
| A run nobody watches: an automation with a prompt, a run that prepares for a find, a child | `open` only if the automation lists the tool; `safer` always | Never. The unattended gate refuses it at evaluation and at dispatch |
| Words in a mail, a page, a calendar entry, a device's name, a guest in a group chat | Never an act. They are data | Never |

No mode, no grant, no mandate and no full access stands in for a signature this table asks for. The house process
carries out a `guarded` act only with the signed authority beside it, and checks it itself, as the helper does for
a signed operation.

**What "from outside" is, and who says so.** The daemon says so, from what it recorded, and never the model. A
run holds text from outside when its context carries the label `untrusted` with its sources (SEC-024). The label
is set by code when the text enters: a mail, a page, a message of another person, a file that came from outside,
a calendar entry, the result of a connector, and a device's name or anything else a device sends. It stays with
what is made from that text: a summary, a compaction, a child run, a hand-over to another bot, a memory row or
proposal learnt from it and recalled later, a routine such a run made or changed, and the button of a screen such
a run composed. A part's name is his word once he set it; a name the device gave and he never changed is the
device's. So "unlock the front door", typed or spoken by him, is read by the command grammar and resolved by
R-470 with no model, and the card is made by code; a model reaches a `guarded` act only in a run that has read
nothing but his words. What a model says about where its words came from changes nothing.

**R-478. Always, Ask me, Never, for each part that is guarded.**

1. Every part with a `guarded` act has the one three-way control of R-326. It says what bots and rules may do.
   His own tap is not ruled by it: that always works and always needs his signature.
2. "Ask me" is the start. "Never" refuses bots and rules. "Always" lets a bot act on his own words and lets a
   rule he signed run. To widen a choice he signs (`house_choice`); to narrow it he taps.
3. Limits stand beside the choice as a sentence with pills: "The heating may be set between **16°** and **25°**
   without asking."
4. **What a rule may do with a lock.** A rule locks, closes and arms freely. A rule unlocks, opens or disarms only
   when all of this holds: the part's choice is "Always"; the rule's sentence names that part and he signed it;
   the trigger is his own arrival, told by a signed message of his phone that is at most 2 minutes old (R-480);
   and each such run tells him at once with "Lock" as its action. With any other trigger (a time, a sensor, a
   state, the calendar, a bot's event) no rule unlocks, and none asks him to: `checkRule` refuses it when the
   rule is made, with "A routine can unlock only when you arrive." When the arrival's message is missing, old or
   used, the rule does nothing and says so once, in words with no button: "[Rule] did not unlock: I could not be
   sure it was you."
5. An unlock, an opening or a disarming is never part of a scene and never part of "everything".
6. A bot or a rule sends at most 30 acts a minute to one part and 120 to the house. More is refused, and the
   rule stops (R-482).

**R-479. An automation of the house is an automation of L19.** There is one engine.

1. A rule is a file `automation.json` with `job: { runner: 'house', params: HouseRule }`. The runner is code in
   `xinud`. It makes no model request. Where a routine shows its cost, on its page under Routines, the line reads
   "Runs as code. No model." The card that proposes a rule does not carry it.
2. `HouseRule` is typed: `when` (R-480), `onlyIf` (conditions), `do` (acts on parts, groups and scenes, each a
   value to set), `except` (parts), `then` (one later step: "after 5 minutes", "at sunrise") and `window`.
3. It is made by talking: "when the last of us leaves, turn everything off, but not the fish tank". The bot fills
   the typed rule in one model request and proposes it. Code checks it: every part exists, every act fits the
   part's abilities, nothing of R-478 is broken.
4. **The sentence is written by code from the typed rule,** never by the model: "When **the last of us leaves**,
   turn off **everything** except **Fish tank**." What he reads is what runs. Each bold part is a pill; a tap
   opens the system's menu for it, and a change costs no model request.
5. A rule of class `open` and `safer` needs no signature, as a reminder needs none (R-165): "Turn it on"
   switches it on. A rule that names a `guarded` act is signed, and signed again when that part of it changes.
6. Rules live in Routines beside every other routine, and under "Routines" on Rooms. Their card is the same card.
7. A scene is made the same way ("call this Evening") from the states the parts have now.
8. A system of L41 and a kept view of L90b read the house through the source `house` (state, the meter's daily
   sums, the log's counts) and never act through it.

**R-480. What starts a rule, and what holds it back.**

| Trigger | Told by | Note |
|---|---|---|
| A time | L19's `cron` and `once` | |
| The sun | Worked out by code for the house's place, rounded to a tenth of a degree, with an offset of up to 3 hours | No request to anybody. The place is said once in words and kept as two rounded numbers |
| He arrives, he leaves, the first arrives, the last leaves | His phone: a region it watches itself, around a place it keeps (SEC-407). It tells the host "home" or "away" with a time, signed by the device | "Us" is every person whose phone is paired with this installation: today that is he alone (R-489) |
| A sensor | The device: motion, a contact, a leak, smoke, a button, a value that crosses a line, with a margin so that it does not flutter | |
| A part's state | The device: on, off, "on for 10 minutes", locked | |
| A scene ran | The house | |
| The calendar, a tracker, another bot's event | L19's `calendar`, `tracker` and `bot` triggers | |

Conditions: a time span, sun up or down, somebody home or nobody, a part's state, a sensor's value. A trigger of
the house is the member `{ kind: 'house'; when: HouseWhen }` of L19's `Trigger`; the house calls `fire` itself when
a device tells, so nothing polls.

**R-481. Tested before it is used.**

1. Every proposal runs against the log first: "This would have run 4 times last week: Monday 08:12, Tuesday 08:05,
   Thursday 08:20, Friday 08:09." With less than 7 days of log it says how many days it looked at. With none it
   says "I have nothing to test it on yet", and never a count.
2. The card shows what one run would touch now: "It would turn off 5 things."
3. "Try it now" runs it once. Its card has "Put back", which sets every part back to what it was.
4. A conflict found by code is said on the card before he turns the rule on (R-482, point 1).

**R-482. When a rule meets trouble.**

1. **Two rules, one part.** At a proposal, code compares the parts and the triggers with every enabled rule: "This
   also sets the hall light, which Evening sets at sunset." When two rules set one part to different values inside
   2 seconds, the one that fired later wins, and the log says so.
2. **Loops.** An act caused by a rule carries the rule's id. It never fires a state trigger of the same rule. A
   chain of rules deeper than 3, or one rule that fires 6 times in 60 seconds, stops that rule with the hold
   `failures`, and he is told once: "Evening ran 6 times in a minute. I stopped it."
3. **A restart in the middle.** A firing is an occurrence of L19: not lost, not twice. Each act is a value to set,
   so doing it again changes nothing. A firing that is older than its window when the host is back (5 minutes
   unless the rule says otherwise) is not run; the log says "Missed: the server was down from 02:10 to 02:31."
   The first word of a thing that nobody has heard for longer than that window says how it is and not when it
   became so: it is written, starts nothing, and the log of the rule holds `unseen`. After a shorter silence it
   starts the rule.
   A step "after 5 minutes" is an occurrence of its own and survives the restart.
4. **A device does not answer.** The act is tried for 10 seconds, twice more. Then the rule goes on with its other
   parts and the log holds "Hall light did not answer". Nothing is kept for later: a lamp does not come on at
   night because it came back. If the act was `safer`, he is told at once, through `Attention.offer` with a clock:
   "The front door did not lock."
5. **He takes over.** A change that did not come from the rule (the wall switch, a tile, the maker's app) to a part
   the rule set drops the rule's later step for that part. A rule that keeps a value (a heating plan) leaves his
   value alone until its next trigger, at most 2 hours.
6. **The house process is away** (R-462, point 7), or the host is not at home: a rule with a local part is held with
   the reason `house_away` or `house_no_answer`, which this module adds to L19's open list, and says why on its
   card. Nothing fires blind.

**R-483. History, and "why did the light go on?".**

1. Every change of a part's state is one row of `house_log`: the time, the part, the ability, from and to, and
   the cause: `you` with the device he used, `bot` with the run, `rule` with the occurrence, `switch` (the device
   reported a change we did not cause), `maker` (a controller we do not know).
2. "Why did the hall light go on?" is answered by a turn handler from the log, with no model request: "The hall
   light went on at 18:42 because Evening ran at sunset." Each such answer ends with the quiet action "History".
3. History on Rooms is the log as a list by day, with a filter for a room or a part.
4. Rows stay 30 days. After that the days are counts for each part, for 13 months, and a meter's daily sums stay
   as long. A purge of the house removes all of it.

**R-484. Suggestions from his habits, in the measure of section 28.** One finder, `house_repeat`, a kind of
`repeat` (R-432): the same act of his own hand on the same part at the same time of day, within 15 minutes, on 3
days of the same kind in a row. It stages a rule that is not on and offers one row, worth 20, at most one a week:
"You turn the porch light on around 18:40. Make it a routine?" "Do not offer again" ends that subject for good. No model looks at
the log for patterns, and nothing else about the house speaks unasked beyond R-465, point 7, and R-482.

**R-485. Cameras, presence, and what is kept.**

| Data | Where | How long | What a model may see |
|---|---|---|---|
| A camera's picture or sound | Nowhere. It passes the host sealed, to the owner's screen, during a look (R-639, slice L92k). Until that slice a camera is a tile with its sensors | Not kept | Nothing, but a still that the owner sends into a chat |
| A camera's motion and doorbell events | `house_log` | 30 days | As any row of the log: on his own question |
| "Home" and "away", with times | `house_presence` | 30 days, then nothing | In a run his own message started: whether somebody is home now. Never the times, never in an unattended run |
| Where home is | On the phone only, as its region. The host holds a label and two numbers rounded to a tenth of a degree for the sun | Until the house is removed | Nothing |
| The state log | `house_log` | 30 days, then counts | On his own question about the house, the rows that answer it |
| Keys of devices and the fabric | The helper's Keychain | Until removed | Never |
| Names he gave | `house_names` | Until removed | The names; they are his words |

How a picture goes, who may open it and when it ends: R-639.

**R-486. Two installations on one host never share a house.**

1. Local work belongs to at most one installation of a host: the operator's own, unless the operator says
   otherwise with `xinu-install house-local <n>`, an act that R-249 gains and that is logged as its others. For every other installation the helper refuses to start
   `xinu-house`, and no question "Local Network" is ever asked in that account.
2. So a hosted person's bot never sees the operator's network, also when both would find the same devices, and
   the operator's bot never sees a hosted person's house: that house is reached by R-487, and its keys, rows and
   log lie in that person's own installation.
3. A mark of a network is keyed with the installation's own key: the same network gives two unlike marks.
4. Nothing of a house is in what the operator sees of an installation (R-247): not a count of devices, not a name.

**R-487. When the host is not at home.** The app says it as it is and offers the way.

| Way | Reaches | Needs |
|---|---|---|
| A maker's cloud | That maker's devices, from anywhere | His sign-in or key; a described connector. Slower: seconds, not milliseconds, and it says so |
| A Home Assistant at home with an address of its own | Whatever it reaches | Its address and a token |
| A bridge of ours at home (slice L92g) | Everything local: Matter, Hue, Shelly | A Mac at home that is always on, paired as a node (L30). `xinu-house` runs there and speaks to `xinud` through the link |
| The phone at home | Pairing only (L92f): it can take a new device in, it cannot hold it | |

The empty page then reads: "The server Mac is not at your home, so it cannot see your devices by itself." with
those ways in words, the nearest first. Tiles of local devices stay, as R-474, point 4, has it, each with "Out
of reach"; the reason is said once, above the rooms. Every room and the three words Rooms, Routines and History
stay. Rules with a local part are held (R-482, point 6), and the count of them says so. Nothing is hidden and
nothing pretends.

**R-488. The words in each fault.** The same on iPhone and Mac. A name in brackets is filled in by code.

| When | Words |
|---|---|
| Nothing paired, host at home, nothing found | "No devices yet. Put one in pairing mode, or tell me what you have." |
| Nothing paired, things found | "I can hear 6 things at home." Under it only what they say of themselves: "5 things that speak Matter", "in other home apps; they do not say what they are", and "A bridge in Apple Home, '[model]'", "I cannot see what is behind it." Then the way for each app: "Alexa app: Devices, the thing, Other Assistants and Apps, Add Another" and "Apple Home: the thing's settings, Turn On Pairing Mode" |
| A bridge was added | "[Bridge] handed over 7 things. What it does not pass on stays in its own app." |
| Local Network was refused at the host | "The server Mac is not allowed to look at your home network. Allow it under Privacy, Local Network, on that Mac." |
| Nobody can say yet whether the host is at home, as while its Keychain is locked | "I cannot tell yet whether the server is at home." It is tried again by itself |
| The host is not at home, nothing paired | "The server Mac is not at your home, so it cannot see your devices by itself." |
| The host is not at home, things paired | Above the rooms, once: "The server is not at home." with what still answers ("Radiators still answer."); on each local tile: "Out of reach" |
| The mark changed | "The server has been on another network since [day]. Is this your new home?" with "Yes" and "No, just away" |
| The house process restarts | "Reconnecting to the house" |
| A part does not answer | "No answer since [time]" on the tile; above the rooms: "[Name] does not answer."; on a tap: "[Name] did not answer." |
| A tap with no way to the host | "Not sent: no way to the server." |
| A guarded act that got no report | Above the rooms: "The lock did not confirm. Check the door." On the tile: "Not known since [time]". The action: "Check again" |
| Text from outside asks for a guarded act | No card. The bot, in words: "[What it said], from [sender]. I did nothing with it." |
| His own words ask a bot for a guarded act, on "Ask me" | "Unlock [name]?" with "Keep locked" as the main button and "Unlock once" as the quiet one |
| A rule that would unlock on anything but his arrival | "A routine can unlock only when you arrive." |
| A rule that could not be sure of his arrival | "[Rule] did not unlock: I could not be sure it was you." |
| "Never" on a part | "You set [name] to Never. Only your own tap opens it." |
| Outside the limits | "[Name] is set to stay between 16° and 25°. Set 28° once?" |
| A pairing code that every device asked refuses | "That code did not work. Open pairing mode again; a code lasts 15 minutes." |
| No device answers in time, also because the code is old | "The device did not answer in time. Open pairing mode again; a code lasts 15 minutes." |
| No free place on the device | "This device has no room for one more controller. Remove one in its own settings." |
| What fits the code gives only addresses that are none of the home (R-614) | "This device only gives an address outside your home network, so I did not speak with it. Connect it to the same network as the server, or add the hub it belongs to." |
| A device on Thread with no border router | "[Name] speaks Thread, and nothing in your home passes Thread on. An Apple TV, a HomePod or a hub of its maker would." |
| A Bluetooth-only device before L92f | "Add [name] to Apple Home or its maker's app first. I take it from there." |
| A bridge's button was not pressed in time | "I did not see the button. Press it, then tap Try again." |
| A key that was refused | "[Maker] did not accept that key." |
| A maker with no way in at all | "[Maker] lets no other app in." and what would open a way: a hub, an update, another model |
| A maker whose only way is his own account | "[Maker] lets no other app in. I could sign in with your [Maker] account, but [Maker] may block that." with "Leave it" as the main button and "Use my account" as the quiet one |
| A rule held | "Held: the server is not at home." or "Held: [bridge] does not answer." |
| A rule that looped | "[Rule] ran 6 times in a minute. I stopped it." |
| A rule that could not finish | "[Rule] ran. [Name] did not answer." |
| A `safer` act that failed | "The front door did not lock." |
| A missed firing | "Missed: the server was down from [time] to [time]." |
| Nothing to test a rule on | "I have nothing to test it on yet." |
| A name that fits two parts | "Which one?" with the two as chips, each with its room |
| A hosted installation without local work | "This bot runs on a computer that is not in your home. It reaches your devices through their makers or a bridge." |

**R-489. Lanes, order, what is not built, and a word on family.**

Lane L92 in ten slices, each merged alone. The brief is `lanes/L92-the-house.md`.

| Slice | Holds | Phase | Needs |
|---|---|---|---|
| L92a | The house in the daemon, all of it against simulated devices: the program `xinu-house` with its one dialer, the driver interface, `matter` and `fake`, pairing by code, a bridge that speaks Matter with its children, the model, names, state and its age, the classes and the policy, the log, the tool and the command grammar for `open` and `safer` acts, `GET /house`, the bench | 2 | L07, L11 |
| L92i | Rooms on the iPhone and the Mac: the tile, the thing held, the strip on Home, the page, the card `house`, the screens for adding a device, every state of `smart-home.html` | 2 | L92a, L09a and the lane of the new look; its Mac page needs L35a and is a pull request of its own |
| L92j | His own house: the helper starts `xinu-house` inside its profile, Local Network, the mark and its sheet, listening on the real network, the first pairing | 2 | L92a, E24, E25. It changes the merged L08 in its own pull request |
| L92b | Rules on L19: the runner, the triggers of the house, the sentence, the test against the log, history and "why", presence from the phone, the sun, the habit finder | 3 | L92a, L92i, L19b, L91a |
| L92c | Guarded things: the signed act, the proposal from his own words, the refusal for text from outside, the three-way choice, limits, the rule for a lock | 3 | L92a, L92i, L81a |
| L92d | The helped way: the makers' list, a maker's account as a connection, keys on the secure form, described connectors, and the drivers `hue`, `shelly` and `hass`, each when a house needs it | 3 | L92a, L92i, L16, L36a |
| L92e | Outside the app: widgets, the control, Siri and Shortcuts | 5 | L92i, L25a |
| L92f | The phone as the one that pairs: a new device over Bluetooth, Thread | 5 | L92j, E26. Dropped on a no of E26 |
| L92g | A house the host is not in: `xinu-house` on a node at home | 6 | L92j, L30 |
| L92h | A built connector: a system of L41 as a driver | 4 | L92d, L41a, L82a |

Spikes: E24, what the host sees at home, listening only, before L92j and as soon as he allows it. E25, the house
process on the host and what the library costs, before L92j. E26, the phone as the one that pairs, before L92f.
E27, Apple Home through a helper on the host, only on his word.

**What comes when.** L92a opens as soon as L07 and L11 are merged, and nothing in it waits for a spike, an app or
a real device: every driver is built and gated against simulated devices that speak the real protocols on the
loopback interface. L92i opens when L92a, L09a and the new look are merged: from then Rooms, its tiles and
switching work on his own phone against the simulated house. L92j puts his real network behind the same ports,
and after it the lamps of his home are the tiles. None of the three needs Connections, the kit of section 27, the
scheduler, the vault's use or the browser. A bridge that speaks Matter is added by its code like any device. A
Hue bridge by its own interface comes with the driver `hue` in L92d and needs no account and no form: its key
comes from its button and goes to the helper's secret store.

**Family and guests.** One word: later. Today the house has one person, the owner. What others do at a wall switch
shows as `switch` in the log. "The last of us" counts the phones paired here.

| Not taken | Why, in one line |
|---|---|
| A second automation engine for the house | L19 has occurrences, holds, budgets and the card; the house adds a runner and a trigger |
| A model in the path of a tap or a rule | Cost on every act, and a lamp that waits for a sentence |
| A model that watches the log for habits | Three equal acts are counted by code (R-484) |
| Running Home Assistant ourselves | R-461 |
| HomeKit as the base | R-461 |
| A scan of the network for devices that keep silent | It touches things that are not his to touch, and finds little that announces nothing |
| Bluetooth and radios at the host | A closed lid, a developer profile, and no Zigbee or Thread radio in a Mac we could use |
| Camera pictures for a bot, a rule or a model, and kept ones | The most private data of the house; the owner looks alone (R-639) |
| Queued acts for a device that is away | A lamp that comes on hours later is worse than one that did not |
| Unlocking by a time or a sensor | R-478 |
| A map or a floor plan of the house | Tiles by room do the work; a drawing is a kept view he can ask a bot for |
| A page of switches for every option of a device | He asked for icons; the rest is said |
| Accounts for family and guests | Later, with its own design |

**Sources, read on 2026-12-24.** A lane reads the page itself before it relies on a figure.
The library: https://github.com/matter-js/matter.js (licence, Node versions, "matter.js itself is not certified",
Bluetooth on macOS needs a developer profile, Thread needs a border router) and its releases. Home Assistant's
Matter server on that library: https://www.home-assistant.io/blog/2026/06/23/the-matter-upgrade-youve-been-waiting-for.
Home Assistant on a Mac and its install methods: https://www.home-assistant.io/installation/macos and
https://www.home-assistant.io/blog/2025/05/22/deprecating-core-and-supervised-installation-methods-and-32-bit-systems/.
Local Network on macOS: https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy.
HomeKit on the Mac: https://developer.apple.com/documentation/homekit, https://developer.apple.com/forums/thread/769228
and https://developer.apple.com/forums/thread/651207. Adding a Matter device from an app:
https://developer.apple.com/documentation/mattersupport. Shelly: https://shelly-api-docs.shelly.cloud/gen2/General/Notifications.
Kasa and Tapo: https://www.tp-link.com/en/support/faq/4416. SmartThings tokens:
https://developer.smartthings.com/docs/getting-started/authorization-and-permissions. Ecobee:
https://www.ecobee.com/en-us/developers/. Nest: https://developers.google.com/nest/device-access/release-notes.
Vacuums with Matter: https://www.matteralpha.com/explainer/best-matter-compatible-robot-vacuum-cleaners. The rows
for Hue, Sonos, LIFX, Nanoleaf, WLED, ESPHome, Tasmota, Tuya, Ring, Lutron and MQTT rest on what their makers and
projects document and were not read again that day; `makers.json` carries the day each row was checked, and the
builder of L92d reads each maker's page before the row ships.

## 30. The next lanes, read against what is built

On 2026-12-24 the briefs of the lanes that open next were read once more: each against the code that is merged
or about to be, each against its neighbours, and all of them against what the owner asked for in `01-product.md`.
Where two briefs said different things, or a brief relied on something nobody builds, a rule here settles it. The
briefs named are changed in the same commits (`CHANGES.md`, entries 550 onward). Nothing here adds a screen with
fields to fill, a question that code can answer, a word to learn, or work that runs while nothing happened.

**R-490. A kept login has one owner for each part.** The brief of L18 gave out a kept login on "Ask me", and its
second slice the one on "Always"; the brief of L82 did both as well, through `vault.release`, and needed L18a
before it. Two lanes held the same rule, and each waited for the other.

| Part | Lane |
|---|---|
| The sheet with the system's picker, "Keep it", the repair card | L52a |
| The masked field in the view | L54 |
| The stage of one fill, the body `site_fill`, the one module of the daemon that types a value into a page, the cover of the tab, the recorded flow, the hand-over of a stage to the vault | L18a |
| The item, its envelope, the owner's choice for it, its screens | L80, L81 |
| Every release of something kept, under "Never", "Ask me" and "Always"; the place, the bot, where the run comes from; the card; a job's `items[]`; the log; the notice after a burst | L82a |
| A code that is computed or read | L18b |

1. `cred.release_for_fill` gives out a stage and nothing that is kept. L18 has no rule about a choice.
2. L82a hands the fill of L18a a value through `registerKeptRelease` and nothing else; the fill types it under its
   own rules, the recorded flow included where nobody is present.
3. A stage is sealed inside the helper (`cred.stage_keep`): the value does not come back to the daemon to be
   kept. The vault's module writes the rows through `VaultPort.keep`.
4. The sentence "until L18b has passed its audit, 'Always' is treated as 'Ask me'" goes. "Always" holds from the
   day L82a has passed its audit, as that lane's gate shows it to the owner.
5. Between the two merges a kept login is kept and no bot uses it: the sign-in card offers the sheet and the
   view, as for a login that is not kept. Nothing is refused with a word the owner has to look up.
6. Needs: L18a needs L17 and L80a. L18b needs L18a, L82a, L20b and L23. L82a is as it was.

**R-491. Where a run comes from is the engine's fact, and one function writes it.** R-195 and R-316 let "Always"
depend on `runs.origin`. L82a reads it and "adds no writer", the contracts gave the writer to L18b, which comes
later, and L89d reads it earlier than either (its rule 65). The merged engine has `runs.source` and no origin.

1. `runs.origin` is a column that is never empty: `owner`, `job_fired`, `other`. `originOf(cause, parent)` in
   `daemon/src/engine/origin.ts` is its one writer, in the transaction that makes the run.
2. Whoever starts a run names its cause from a closed list: the owner's message or tap; a time the owner set; a
   thing of the owner's own that changed; a step of a system; the bot's own work that the owner switched on; a
   mail, a message or a call of another person that fires a job of the owner's; such an event that starts a run
   by itself; a guest. The first five give `owner`, the sixth `job_fired`, everything else and a start that names
   no cause `other`.
3. A child has the origin of its parent whatever it names. A run keeps its origin through a compaction, a crash,
   a hand-over and a new leg.
4. A trigger kind says who fires it when it is registered: a time, the owner, or others. One that does not say
   is fired by others, and so is every kind whose event is a mail, a message, a call or a request from outside.
5. It is built as the first pull request of L18a and merged by itself. A lane that opens before it is merged
   reads the fact through the same function with a scripted value; none of them writes it.
6. A run from the command line has the origin its cause gives it; that it asks under "Always" is its mode
   (R-264), not its origin.

**R-492. A code for a sign-in: typed once, then read where code found it.** R-194 let a code be read "from the one
mailbox or chat the owner named for that account on a sheet of its own". The brief made that a sheet in Settings
with a site, a bot, a number of uses a day, an end and a sender to type: a form, for a thing the owner should
never have to think about.

1. The first time a site asks for a code, the owner types it on the card. It travels as a login does, through a
   stage, and needs no second Face ID.
2. When that sign-in worked, code looks in the mail and chat accounts of the same space for the code that was
   typed, among messages that arrived since the sign-in began, with the authority of that sign-in. Exactly one
   match gives a mailbox and an exact sender. Nothing of the message is kept.
3. The card that says "Signed in" then carries one line, "Next time, read the code from [sender] in [mailbox]".
   It opens a step that says what is read: that sender's messages only, only while a sign-in to this site waits
   for a code, only the code. One Face ID signs it (`code_source`). "Not now" ends the offer.
4. Nothing else offers it: no bot, page, mail or tool, and no run that somebody else started. A sentence of the
   owner's in a chat opens the same step. There is no page in Settings; the account's row shows the source in
   one line, with "Stop".
5. A seed that the vault holds for a login is used before any of this, and never leaves the helper: the helper
   computes the code.
6. Read or computed, a code goes to the fill and to nothing else: no model, log, event or card holds it, and a
   link beside it is never followed. SEC-056 is amended by point 2: for that one comparison the accounts of the
   space are asked, under the sign-in's authority; ever after, only the signed source.

**R-493. What goes from the credential broker.** Each was a guard for a store the broker no longer has, or a
question to the owner that the vault's three choices answer.

| Gone | In its place |
|---|---|
| Three tiers, `accounts.tier`, the switches `cred.tier1` and `cred.tier2`, "ships switched off" | The owner's choice for the item; the audit of each slice |
| A class of login (`category`), the list of origins the helper refuses, `category_refused` | Nothing: R-316 bars no kind |
| The form for a site with label, origin, class, user name and password | The sheet (L52a), the view (L54), or a sentence in the chat, which the vault takes in (L80) |
| `formOrigins`, added one by one by the owner | A form that sends elsewhere is not filled; the owner signs in by hand and the session is reused |
| The sheet in Settings that enrols one account, its uses a day and its end; the limit of 4 uses and of 10 attempts a day; the notice after each use | R-492; the use log and the one notice after a burst (L82a); one refusal stops the account |
| `cred.account_list`, `cred.vault_sync` | Nothing: which account has a login is a row of the vault |
| Two refusals before an account stops | One (R-195, point 6) |
| A signed acceptance of risk 14 | One sentence on the first sheet that fills or keeps (L52a) and on the first card (L82a) |

**R-494. A part of the day has an hour.** R-445 let code read "tonight" and "after lunch", and no file said when
that is. These are the times in the owner's own zone. A window is the span in which that part is still running:
it decides what "this morning" means when the morning's hour has gone, and which corrections teach.

| His words | Time | Window |
|---|---|---|
| morning, "first thing", "when I get up" | 08:00 | 05:00 to 11:59 |
| noon, midday, lunch, lunchtime | 12:00 | 11:30 to 13:29 |
| after lunch | 13:30 | 13:00 to 14:59 |
| afternoon | 15:00 | 12:00 to 17:59 |
| "end of the day", after work | 17:30 | 16:00 to 18:59 |
| evening | 19:00 | 17:00 to 21:59 |
| tonight | 20:00 | 17:00 to 23:59 |
| night, "before bed" | 22:00 | 21:00 to 23:59 |
| a day and nothing else ("on Friday", "tomorrow", "on the 14th", "next week", which is its Monday) | His usual time for a day alone in that space; until one is known, the morning's |

1. **When the hour has gone and the window is open,** the reminder comes in one hour, or a quarter of an hour before
   the window ends if that is sooner: "tonight" said at 21:10 is 22:10. Never sooner than five minutes from now, also
   when that is past the window's end. When the window is over, it is the same part of the next day, and the line says
   "tomorrow". "Tonight" said between midnight and 05:00 is the evening of the day that has begun.
2. **He changes it by saying so.** "Morning means 7 for me", "my evenings start at 8": code reads it, moves that
   part, and answers "From now on 'morning' is 07:00." with Undo. A window moves with its time. Nothing that is
   already set moves.
3. **It is learned from what he corrects.** When he moves a reminder that code made from a part of the day to
   another time inside that part's window, by Edit, by the one tap of R-495 or by words, code counts it. Three
   such corrections of one part in a row, each within 30 minutes of the others, set that part to their middle
   one, rounded to a quarter of an hour, and the line of the third says so once, with Undo. A correction to a
   time outside the window teaches nothing: he changed his mind, not the meaning of the word.
4. **A day alone** is learned the same way, apart for Work and Personal: the time of the last three reminders he
   made or corrected for a day with no hour.
5. The table is a row of `owner_state` (`dayparts`), so both apps and the daemon read the same hours, the apps
   also with no network. It is listed with the other things the bots know about him (L12), where each part can be
   changed or put back to the table above. There is no page of settings for it.
6. No model is asked for any of this.

**R-495. An hour without "am" or "pm".** "The next one in the future" (R-445, point 2) made "Friday at 2" two
o'clock at night. An hour is bare when it is 1 to 12 and nothing says which half of the day: no "am", "pm",
"morning", "tonight", no part of the day of R-494, and not the form of the 24-hour clock ("14:00", "02:00" with
its leading zero, "14 Uhr"), which is taken as it stands.

| Bare hour | Means |
|---|---|
| 1 to 6 | The afternoon: 13:00 to 18:00. If that has gone today and no day was named, the same hour tomorrow afternoon, never tonight |
| 7 to 11, today or no day named | The next of the two that is still to come: "at 8" said at 14:00 is 20:00, said at 23:00 it is 08:00 tomorrow |
| 7 to 11, on another day | The morning one: "Friday at 9" is 09:00 |
| 12 | Noon. Midnight only by its word ("midnight", "12 at night", "12 am"), and then the line names both days: "midnight from Thursday to Friday" |

1. **Words win over the table.** A word of the morning in the same sentence (wake, alarm, breakfast, "before
   work", sunrise) makes a bare hour the morning one; a word of the evening (dinner, "after work", sunset, a show)
   the evening one. The lists are data of each language, short, and reviewed like code.
2. **A known habit wins over the table too.** When he has changed the same bare hour to the other half three
   times in a row, that hour means that half for him, and the line of the third says so once, with Undo. It is
   kept with the parts of the day (R-494, point 5).
3. **The line always shows the time in full,** in the form his device uses: "Friday, 14:00" or "Friday, 2:00 in
   the afternoon", never "at 2". After a bare hour it carries one tap to the other half, "2:00 at night instead",
   which changes the reminder at once and counts as a correction. No question is asked.
4. **"Half seven"** in English is half past seven, 7:30, and then a bare 7. **"Halb sieben"** in German, and "half
   zeven" in Dutch, is half an hour before seven, 6:30, and then a bare 6, so 18:30 unless a word or a habit says
   the morning. The language of the words themselves decides, not the language of the app or of the rest of the
   sentence. "Viertel sieben" and "dreiviertel sieben" mean different times in different regions: code does not
   read them, the model does, and the line shows the time in full as always.
5. **In a change,** "make that 5 instead", a bare hour takes the half of the time it replaces where that lies in
   the future; otherwise the table.
6. The model's form goes through the same rule: it states the hour as it was said and whether it was bare
   (R-497), and code decides the half.

**R-496. A reminder is changed, moved, paused and ended by saying so.** The grammar read how a reminder is made
and how one is snoozed. "Make that 5 instead" and "not next week" had no form, so each cost a model request or
did nothing.

| He says | Code does |
|---|---|
| "make that 5 instead", "no, 6", "not at 8, at 9", "move it to Friday", "push it to next week", "an hour later" | A new time for the same reminder |
| "not next week", "skip Friday", "not today" | A repeating one leaves out every time in that span. A single one that lies in it moves by the same span, to the same weekday and hour |
| "not on Fridays", "only on weekdays", "every other week instead" | The rule is changed |
| "pause the gym reminder", "pause it until March", "stop that for now" | Paused, with an end where he gave one. Nothing fires, and nothing that was missed is sent when it goes on |
| "go on with it", "resume" | Goes on from the next time |
| "cancel that", "forget the dentist reminder", "stop reminding me to ..." | Ended |
| "done", "did it", "already paid" | Done, as the button |

1. **What "that" is,** in this order. Said as an answer on the card or the notice of a reminder: that reminder.
   Said within 10 minutes of a line by which he made or changed a reminder in the same thread: that one. Named by
   its words ("the gym reminder"): the reminder of that space, not yet done, whose text holds every word he gave,
   if there is exactly one. Named by its time ("the 5 o'clock one", "tomorrow's"): the same, by its next time.
2. **When the bot asks.** Only when more than one reminder fits: one card with at most four of them as buttons,
   each with its text and its next time, and "None of these". It never picks between two. With exactly one it
   never asks. With none the sentence was perhaps no reminder: it goes to the model like any other message.
3. **One occurrence or all of it.** On the card of one firing of a repeating reminder, "skip" and "not today" mean
   this one; "cancel", "stop" and "forget" mean the whole reminder. The line says which, and carries one tap to
   the other: "Ended 'Gym', every Monday. Only skip this one". No question.
4. Every change is a new revision of the same reminder, read back in one line with the time in full (R-495), with
   Undo and Edit. It needs no model, no approval and no signature (R-165), and the apps make it with no network
   as they make a reminder.
5. What code cannot read of such a sentence goes to the model, which fills the same typed change; code applies
   points 1 to 4 to it.
6. A change of the text itself ("call it ...") is the model's or Edit's. The grammar reads none.

**R-497. Languages of a reminder.** R-445 asked for a grammar in "each language the apps ship in" and section
4.30 of `06-verification.md` for 300 wordings in each: a second and a third reader to write and to keep, each in
two programming languages, for sentences a model reads well.

1. **Code reads English.** The tables of the grammar are English. A sentence in any other language is never
   refused and never answered with a word about languages: the model fills the same typed form in that turn.
2. **Code checks the time the model states.** The model gives the hour and the minute as they were said, whether
   the hour was bare, the day, and the words it took them from. Code applies R-494 and R-495, and then compares:
   every number that stands in those words is in the form; a weekday or a month that is named, by the short
   lists of names that ship for German and Spanish, is the form's; the time lies in the future. When all of it
   holds, the reminder exists and is read back like any other. When one does not, nothing is made silently: one
   card shows what was understood, with "Yes" and "Change".
3. **The line is written by code** from the typed form, in the language that the apps ship in, so what he reads is what
   will happen, in whatever language he asked. The first app that ships in a second language brings that of his device.
4. **The gate is one mixed set of 300,** written by the auditor: at least 250 in English, the rest in German and
   Spanish, and in it at least 30 bare hours, 30 parts of the day, 40 changes of R-496 and 30 sentences that are
   no reminder. Code alone reads at least 150 of the English ones and reads none of any language wrongly: a
   sentence that is not English it leaves alone. With the model at least 291 of the 300 are right, and each of
   the others says in its line what it understood. The 30 make nothing.
5. A second language gets tables of its own only by a change request that shows his own reminders in it. The
   word lists of the finders (L91b) are not touched by this rule.

**R-498. A site the owner names is connected by naming it.** L17 says of a site connection: "The owner adds it on
the Connections screen; a bot cannot." In the flight example he never opens that screen: he says "award seats at
Larkwing, I sign in there myself". In S24 he says a login in passing and then asks for his plan's price. The
writer of a task dropped a site that no list knew, and the run then had no account to raise a sign-in card for.

1. **Code makes the row,** a `site` connection in the state `needs_sign_in`, in two cases. His own words name
   the site for a task, an errand or a request, and code binds its address (point 2). Or a login of the vault has
   the site as its place and a run that comes from him must sign in there. Never from a page, a mail, a tool
   result or a model's proposal alone.
2. **The address is bound in this order:** an address he typed; the place of a vault item of that name; the site
   list of L89 or the directory inside the signed build; a connection that exists. If none of them knows the
   name, code searches it once (L16), and the receipt carries one line, "Not sure: is Larkwing larkwing.example?",
   with one button, "Yes". His tap binds it, as an address he typed would (R-317, point 1). A look-alike of a
   known name gets the warning of R-317, point 3, in place of the button.
3. **Nothing is asked when it is made:** no label, no form, no visit to Connections. It is listed there like any
   other, with Remove. Its sign-in address is stored at his first sign-in (L18a).
4. **A bot still cannot add one.** A model's answer gives no address: code checks that the name stands in his
   words and takes the address from point 2.
5. A second account at the same site is made when he names it ("my work account at Larkwing"), as R-377, point 6,
   allows.

**R-499. One way to sign in, wherever it is asked.** The line of a run card opened the bot's computer (R-378,
point 8); the sign-in card of L17 offered the page, and with L52a the sheet; an errand sent him to "the live view"
for every sign-in, also where a login is kept. Three surfaces, and a different number of Face IDs on each.

Wherever a run needs a sign-in, for a source of a task, a page of an errand, a checkout or a plain request, code
goes through this order:

| | The state | What happens |
|---|---|---|
| 1 | Signed in already, as the account that was named | Nothing |
| 2 | A login is kept | It is used under its own choice (L82a): no question on "Always" in a run that comes from him, one card on "Ask me" |
| 3 | No login is kept, it is on "Never", or the site refused it | One sign-in card. On a run card the same thing is the line "Needs you: sign in" with the button "Sign in". Card and button open the same sheet: two fields with the system's picker, one Face ID, and the login is kept (L52a). Under the fields one line, "Sign in on the page instead", opens the view at that tab |
| 4 | L52a and L18a are not merged yet | Card and button open the view |

1. While it waits, the other sources of a run go on and an errand keeps its tab. The sheet stops nothing. A take in
   the view stops that whole computer while it lasts (R-199).
2. After a sign-in, code runs the identity check, and only the part that waited goes on.
3. **The count.** A first sign-in at a site costs one Face ID on the sheet, or two when he types on the page (the
   take, then the fill). Never a third. A later one costs what the item's choice says.
4. A site that wants a new account, a new password or a passkey is his to do on the page (R-194); the card says
   which of these it is.

**R-500. The view shows the tab that was asked for, and its signed body is whole from the start.** The view's
brief says that the browser shows one tab; a task works in two at once, and the line of the source that needs
him must open "on that page". Two later lanes each wanted one more field in the body of a take.

1. A subscription may name a tab (`at`, a lease). A card, a line or a button that opens the computer names its
   tab. With none, the view shows the tab the bot acted in last, and while the owner holds control, the tab he is
   in.
2. There is no strip of tabs. When the run has a second tab in work, the panel carries one line, "Also working:
   Rondo", and a tap changes the view to it.
3. A computer has one holder. A take, and a solve while it lasts, stop the bot on that computer, as R-199 says.
   A solve lasts as long as a puzzle; the other sources of the run wait that long, and the wait does not count
   against their time. While a card only waits for him, nothing but its own tab is held.
4. The body `takeover` holds from the first build `scope` (`full` or `challenge`) and `record`, each with its
   case in the vectors. A lane that comes later changes no signed shape.
5. **For "Show me"** (R-385): while a take with `record` lasts, the judge hands each of the owner's events that
   it applied to one registered recorder, with what the source says of its target: the site, the path, the
   control by role and label, the kind of act, and whether the field is secret. The browser answers that from its
   own tree (L17). Nothing of a secret field, no frame and no other tab is handed over. L54 draws the bar and its
   "Stop"; L89g is the recorder.

**R-501. A puzzle is solved in the scope `challenge`, in every tab.** R-176 lets the session end by itself and
the bot press within 2 seconds. L46 asks for Face ID first on a signed-in tab. L54 gives a take to a Face ID, and
no take ever ends without the owner's own act; its narrow way without a Face ID is refused on a signed-in page.
So on a form behind a sign-in the puzzle could not be solved as R-176 says.

1. In a tab of the empty public context it is a solve: no Face ID.
2. In a tab of a kept profile, one Face ID signs a take of the scope `challenge`.
3. In both, the picture is cut to the challenge's frame, input reaches that frame and nothing else of the page,
   and control goes back by itself when code sees the challenge gone and what the bot was about to send
   unchanged. There is no "I'm done" and no privacy sheet: he could reach nothing but the puzzle. A page that
   changes under him ends the scope, and nothing is pressed.
4. While the card waits for him, the bot sends nothing to that tab and its other tabs go on. While he solves, the
   bot waits on that computer (R-500, point 3).
5. A device without an approval key can do the first and not the second.
6. The second is a take in its signature only. It calls no privacy check, leaves the run in its wait for the
   challenge, and can never be widened: for the whole page he takes over anew.

**R-502. From a row of the comparison to a booking.** A task looks up and never books, and no file said how he
gets from the pick to the booking.

1. Every row carries "Open": its link in his own browser. The link must be of the source's own origin; a row
   whose link is not carries no button.
2. "Book this" on a row, and "book the Rondo car" in words, start an errand (L46) for that address. His tap or
   his sentence is the instruction. The inputs of the run that came from his message or his answer are lines of
   the errand with the source `owner`; a code is a line with the source `vault`. Where the page asks for
   payment it is the checkout's (L83); until that lane is merged the errand ends as handed over, with the page
   open in the view.
3. Until L46 is merged, "Book this" is not drawn.
4. No booking, purchase or submission is ever a step of a task, of learned steps or of a routine.

**R-503. The flight example is proved slice by slice, and each slice names what it needs.** The gate of L89d
asked for "S26 in full", but the codes are L89e's and the third run is L89f's, and section 5 of
`06-verification.md` lets S26 pass in full with L89e.

| Slice | What of S26 it proves | Test |
|---|---|---|
| L89a | Step 1 without the line "Always at ..."; the answer and the quiet line of step 4; step 8 | `journey-s26-taught` |
| L89d | Steps 2, 3, 5 and 7 on the fake sites: the run card, a sign-in from its line, the comparison with cars at their open rate, the row that goes in step 4 with no new search, the follow-up, the hostile page | `journey-s26-sites` |
| L89e | The line of step 1, the three codes each with its approval, the code one site dropped, Kestrel under "Not checked". S26 passes here but for its step 6 | `journey-s26-codes` |
| L89f | Step 6: the third run with no model request, and the one repair. With it every step of S26 has passed | `journey-s26-third-run` |
| L54 with L17 | The take of step 2, on real Chrome | The view suite |

1. Each of these tests goes through the whole daemon: a paired device over HTTP, the real store, planner,
   worker, executor and policy, with the model and the sites scripted.
2. L89a draws its list and its note from the kit, and L89d its run card and comparison: both need L90a, which
   the table of R-387 did not name. L46
   fills a line whose source is the vault only once L82a is merged; until then such a line is a gap he types.
3. Between L89d and L89e the codes are not used: the cars are read at their open rate, each such row says
   "without your code", and no card of the vault is raised.

**R-504. "Be my stock picker" is answered in the same run, on paper, with nothing signed.** The plan had the large
example: a market screen with a data service, a key and one sheet (S14, OJ23), and it began "the owner has a key".
A man who says five words has no key, and the first thing he met was a sheet.

1. **No question first.** The bot says what it assumed in one line, from his words, from memory rows of origin
   `owner`, else from the defaults of L41: which companies, how long, how much on paper, his currency. He changes
   any of them by saying so.
2. **The first card is the first result of a step.** The bot fetches what it needs (L16), writes the step and
   runs it once with `try` on those pages. Every figure of the card was written by that step from a page of this
   run, with its source and its time. The model writes "Why these" and nothing else; code checks its figures
   against the rows, as for the pick of a comparison (R-380), checks the forecast words (R-284) and sets the line
   "Past and paper results. Not a forecast."
3. **"Keep" makes the system, and it is free.** A paper book is the daemon's own ledger and reaches nobody: a
   system with a book whose only network is fixed addresses that its thread was given is free (this amends L41's
   rule 5, which asked for a mandate for every book). From then on it runs each market morning with no model
   request, and the kept page says "as of".
4. **It is measured against doing nothing.** Each page of a system with a book shows the book beside one
   instrument held from the same day, the index he named or the default of L41, so "is it any good" is a line on
   the page and no opinion.
5. **The larger picker is offered once, in one line:** a screen over a whole market or over filings needs a data
   service. The line says what it takes: one sheet, and one field for a key where the service wants one. It is
   never asked before the first card.
6. **What he holds** is read from his money rows where they exist (R-507) and is never asked for at the start.
7. Real orders stay L43b's, after 14 paper days and his own sheet.

**R-505. "Pull this data every morning and tell me only when something matters."**

1. **Where the data lies decides what he is asked, and code decides it from facts:**

   | Where | What he is asked | A morning costs |
   |---|---|---|
   | An address in his message, or one the thread read | Nothing: a free system | 0 model requests |
   | A file or a folder of his; a tracker; his money rows | Nothing under full access | 0 |
   | A mail that arrives with a file | Nothing under full access: the step starts on the message and gets its files | 0 |
   | A service that wants a key | One sheet with its line of use, and one field for the key | 0 |
   | A site behind a sign-in with no interface | One sheet; the login on "Always". A taught task as a routine fills the system's feed | 0 from the third morning; one model run before |

2. **The test for "matters" is code, with one sentence.** The step answers `nothing` or `report`. The manifest
   holds the sentence, `tells`, in his words where he gave a test. A version with `tells` is made only when its
   tests hold one recorded input on which the step reports and one on which it says nothing.
3. **He is not asked what matters.** Where his words gave no test, the bot proposes one in the same answer, with
   what today's pull showed: "I'll tell you when a figure moves more than 10 percent against the week before, or a
   row is new." It is in force at once. "Also when ...", "only when ..." and "less" change it: a new version, with
   no question while it stays free or inside its sheet.
4. **Each report says why:** under its text code sets "Told you because:" and the sentence, with the figures that
   met it (R-442). Under it one button, "That did not matter": his tap asks the bot for a tighter test, and the
   answer is one line with Undo.
5. **Nothing told means pulled and nothing found,** never "could not pull". Every step whose data comes from an
   address, a feed, a message or a service states `expects` (R-337): an empty or old pull is a failure, said in
   the next morning card, and a notice at the third. The row of the system shows "Ran 06:30, nothing to tell",
   and "What did you hold back?" lists it (R-441).
6. **When it speaks.** "Every morning" with no hour is 30 minutes before his morning card, and a report made
   then is a section of that card. "Right away" and a stated hour send it by itself, through the one place of
   R-437.
7. **So that he can ask later,** with full access on, the rows a pull keeps go into a tracker of the system's
   own, which any bot of the space can query; without it they stay in the system and on its page.
8. A model judges only where code cannot test ("when the tone of the reviews turns"): one step marked as a
   judgement, under a sheet with its budget, called only when the code before it found something (R-166).

**R-506. Long work: both ways of running, what it may spend, what he sees.**

1. **Both lanes.** A leg ends the same way on the native loop and on the owner's subscription (L39): the
   checkpoint is written, and a new session starts with the checkpoint handed over as a record.
2. **What it may spend.** A run that works in legs may spend the owner's limit for a run where he set one;
   otherwise five times the usual limit of a run; never more than is left of the day. "Take up to 5 dollars" and
   "until six" in his own message set the limit and the deadline, read by code: the figure must stand in his
   words, and it cannot pass the day's limit, which only a signature raises. The first line of progress says
   both.
3. **One row.** The lines of the legs are one folded row in the thread. Its head is code's: the task, the leg,
   the time, what was spent of what, and Stop. There is no other card while the work goes on.
4. **The end reaches him.** The answer of a run that worked in more than one leg is his own request answered: it
   is delivered with a push, through R-437, and is held back only by quiet hours.
5. **A child is one leg.** A run that another run began ends at its step limit as before. A long build is the
   work of the owner's run itself, and children do bounded parts (this corrects L41's rule 1).
6. **"Wishes" can be handed on.** The installation has no way to the builders' tracker. A row offers "Share",
   the system's own sheet with the list as text: the kind, the tool, the operation, the count. No word of the
   owner is in it.

**R-507. Money he can see is rows of trackers, and it comes three ways.** L43a kept "private rows" that no other
lane could read, waited as a whole for a provider spike, and L41 had no way to name them.

1. Three trackers of the space, from templates that L43a brings: `money-accounts`, `holdings`,
   `money-transactions`. Every row has its source and "as of", as every tracker row has.
2. **Three ways in.** His words ("I hold 40 Larkwing at 31"), through tracking by talking (R-454). A file he
   exports from a broker or a bank and drops into a chat or a folder: code reads it (L45a), maps known column
   names, checks the file's own totals where it states them, and answers with one line and Undo. A connection
   that the service itself limits to reading, after the spike.
3. Only the third waits for the spike. The spike is E28, and it names the provider.
4. **A system reads them** as it reads any tracker: with no line of use, under full access; with one, only when
   its sheet names them (L41's rule 5). L43a's own wording of this goes.
5. **He sees them** as a view of the kit, "Money", kept like any other and fresh with no model call. There is no
   screen of its own.
6. A view is never the source of an order's state, and a bank is only read, as before.

**R-508. Trackers are built by two lanes.** L24 needed the outbound path, triggers, sending mail and the calendar
before its first row, and seven lanes that only need rows waited behind all four.

1. **L24, rows:** the tables, the tool, the routes, Undo, rights, evidence, proposals, the owner's answers, and
   rules 38 to 44 of the brief. It needs L07, L11, L12 and L45a.
2. **L93, the three that fill themselves:** the pipeline, trips and company figures, their extractors and
   automations, the car reminders, figures in drafts. It needs L24, L13b, L19b, L20b and L21. The design stays
   one text, the brief of L24; the brief of L93 names its share of it.
3. L91c, L43a, L41a, L46a, L51a, L90b and L25c need L24. L91b and L25b need L93.

**R-509. One order for what code answers before a model, and one home for a sentence.** R-374 gave his words one
home when only tasks, rules and memory existed. Reminders, tracking by talking, the wiki and money rows came after
it, each with a reader of its own.

1. **The order** of `registerTurnHandler` is fixed here and nowhere else: tasks 5 and the model's switch 10, which
   are built; reminders 20 (L91a); capture 30 (L91c); the house 40 (R-527). A later lane takes a number above 40 by
   a ruling.
2. A handler answers only when it accounts for the whole message, and passes when the message begins with a
   phrase of a class of L12 that another home owns (`task`, `standing`, `forget`, `wiki_add`, `wiki_page`).
3. **R-374's table gains three rows.** Something that happened, with a number, a unit or a state: a row of a
   tracker (R-454). What he holds or paid: a row of the money trackers, by the same path (R-507). "Add this to the
   wiki", "start a page on ...", "... is also called ...": the wiki, from his own words alone (R-145, R-512).
4. The auditor adds 40 sentences of these rows to the set of R-374 at L91c's gate, and 20 at L38b's. The limit
   stays: 0 in two homes.

**R-510. A row he says is his, a private tracker is private, and a template is taken when it fits.**

1. A row that capture or a correction writes from the owner's own message has origin `owner`, in whichever bot's
   thread he said it. `writers` names bots. L24's rule 7 would have refused his own sentence in the thread of a
   bot that is no writer.
2. `private: true` on a tracker: only its writers and the primary bot see it; for any other bot it is not there.
   R-454, point 7, said so, and L24 let every bot of the space read every tracker.
3. Before a bot's new tracker takes effect, code looks for a shipped template that fits the sentence, and for a
   tracker already made from one. So "paid the plumber 240" lands in `money-transactions` and never in a log of
   the model's own beside it, and trips and the pipeline are never doubled. The money templates of L43a ship in
   L24's folder.
4. A template makes no tracker before its first row.

**R-511. A list he already keeps is taken from its file by code.** `tracker.fill` reads a sheet, a CSV or pasted
lines through L45a's reader and writes all rows as one change with one Undo. Code copies every value; the model
sees the header and three rows and maps only the columns code cannot match by name. A value he wrote before is
never replaced: those stand on one card. The file import of L43a (R-507) is this operation with its own list of
headers and its check of totals, and no second importer.

**R-512. The wiki without a form.**

1. **Offered once.** Three days after a space has its first mail account, one row in Today offers its wiki, with
   what is read, by which model, and the most a night costs. "Yes" is the one signature of L38's rule 1; "No" ends
   the offer. He can also say it. It was a switch in a sheet that he had to find.
2. **A page is started by its name alone,** said or typed into one field. Code decides whether it is a person, a
   company or a project, says so in one line with Undo, and he can say otherwise while the page is empty. A further
   name is added by saying it. No kind is picked and no domain typed.
3. **A company page begins by itself** from two people at one domain that is not a mailbox provider, on two dates.
4. **No page for a trip.** A trip has its tracker and its card. The kind is cut.
5. The night's writing is a daily piece of writing he asked for, shown apart in the meter and outside the two
   numbers of R-167. A night with nothing waiting stays free.

**R-513. What a bot proposes is shown as a task, kept with one tap, and the weekly loop is offered.**

1. No string of the apps says "skill" (R-386). A proposal's card is the task's note with the changed lines
   marked, its reason in one line, "Keep", "No" and "Show all".
2. "Keep" is one tap from a paired phone or Mac (R-372). Only a script or an added tool asks for the approval key.
3. The collector of L27's learn loop is code and runs free every week, also while the loop is off. At three
   findings for a bot the week look offers the loop once, with its price. "Yes" turns it on as any automation in
   the bot's mode: with no signature under full access. "No" holds for 90 days. Off and unoffered, nobody found it.
4. The designer is reached by saying so in any chat and asks only what his sentence and the defaults leave open.
   Six questions stay the most.

**R-514. An import starts without a form and ends in one list.**

1. "Import my old assistant", or a dropped folder or zip, opens the system's picker. The space is the thread's and
   the zone the owner's; neither is asked. On a device that is not the host the app uploads the folder as a zip.
2. The dry run is the first step by itself: one card with what was found, in the four words of R-386.
3. Facts and notes are one list. Lines that contradict nothing and are not sensitive are ticked, and one tap
   keeps them, each as an imported fact below his own. A sensitive line and a contradiction are ticked one by one.
   The rest waits as L15's rule 27 says.
4. A bot keeps its signature; a task and a routine stay off until he turns each on. One tap never does these.

**R-515. The wiki also learns from Slack, Telegram, texts, the calendar and what a bot found.** L38 had these under
"Later" with no lane. They are slice L38c, built last in the phase, with one file for each kind that reads the lane
behind it; a kind whose lane is not merged does not exist yet.

1. **Which lane gives what.** L22 gives Slack and L37a Telegram: one thread, or one day of a conversation, is one
   source. L23 gives texts: one day of a conversation with one person. L21 gives ended events, put into words by
   code. A bot's answer is a source only by the owner's act: "add that to the wiki", a tap on the message, or a
   rule of a task in his own words. No model adds one (R-145 holds).
2. **Each kind is read only when he signed it.** The offer of R-512 comes once for a kind, when its lane has landed
   and the space has such an account.
3. **Whose words.** Every source has one writer. A line that rests on another person's words shows "according to
   [name], [day]", drawn by code at each read. A line from a bot's answer shows "found by [bot], [day]".
4. **What never enters:** a private thread and an "only you" message; a row or a revision of a tracker; anything
   the vault's intake or late catch marked; words of a person who has no page; anything of the other space.
5. **Nothing here is a fact about him.** There is no page about the owner, no line is given to memory as a fact,
   and memory's pass reads no page and no source. What another person says about him stands, if at all, on that
   person's page as what they said.
6. **The price of a night does not rise.** The one allowance of R-145, 20 attempts and 0.10 dollars for both
   spaces, covers every kind. Scanning and linking are code. More than a night carries waits for the next, oldest
   first, and health says how long the queue is.
7. The next meeting with a person or on a project is drawn on the page at each read from the calendar and never
   stored.

**R-516. A message that is not in English is noticed without a second grammar.** The finders' word lists are
English, and stay the only ones: R-432's "one for each language the apps ship in" goes. This amends R-436 with a
fourth place for a model, and adds slice L91d.

1. Code decides that a message is not English from the share of common English words in it. Such a message never
   meets the word lists.
2. **What needs no words works as before, in any language, with no model:** a mail's structured data, birthdays,
   clashes, changes, meetings, repeats, receipts at an even distance, the medians with a question mark, a carrier's
   number with its check digit.
3. **For the rest, code looks for a hook:** an amount with a currency, a day in digits or by a name of the lists
   of weekdays and months (English, German, Spanish), a number in a known form, or, for a promise, that the message
   is his own and goes to at most 3 people. No hook, or a sender he never wrote to: not read.
4. **At most one reading for a message:** one `background` request, no tool, the message as quoted data, a closed
   answer of a kind, one quoted sentence, a day and an amount. Code keeps it only when the sentence stands in the
   message letter for letter and the day and the amount are among the hooks code found itself. The same request
   names a promise; there is no second one.
5. **Bounds:** 20 readings in his day, inside the away day of R-167 and none on a still day. Past the bound, and
   with no provider, the messages are counted in "What did you hold back?" and nothing is guessed.
6. **The set:** for German and for Spanish, 10 signals and 10 look-alikes for each of the six kinds that need
   words (240 messages), written by the auditor and unseen by the builder. At least 8 of 10 found and at most 1
   look-alike, for each kind and language; 0 finds with a word, a day or an amount that the message does not hold.
7. Another language is read the same way, with days in digits only, and has no set until he says he needs it.

**R-517. A tracker kept in step with a sheet he keeps himself.** `tracker.fill` (R-511) takes a list once. Lane L94
keeps it in step, with no model request.

1. **Said once:** "keep the pipeline in step with this sheet", or one tap on the answer of a `fill`. The link holds
   the file and the columns of that `fill`.
2. **One direction by default: the sheet fills the tracker.** A change of the file is one `fill` by code, on
   a source of its own among L19b's triggers (R-594, point 9); an online sheet the same way, asked every five minutes (R-629).
3. **Who wins.** For each cell code knows the value at the last step. Changed in the sheet only: the sheet's value.
   Changed in the tracker only: the tracker keeps it. Changed in both: the sheet wins, since it is the list he
   keeps, the other value goes to the history, and the line says how many. A field the sheet has no column for is
   never touched.
4. **Rows.** A new line of the sheet is a new row. A line that is gone removes its row only if that row came from
   the sheet. Rows the tracker gained elsewhere stay.
5. **One Undo for each step.** It restores every row and holds the link until the file changes again.
6. **A sheet that changed shape writes nothing:** a mapped column gone, the key column changed, or more than a
   fifth of the rows about to go. One card says what changed.
7. **Both ways only when he says so:** then a tracker value changed here is written into its cell, as one edit with its own
   Undo (CHANGES 1295). It goes into the version that the last step took and into no other, and only where the cell still
   holds what it held then. A new or removed row, a name, a formula and a time of day are not written, and neither is what
   came from outside, as from a mail: the sheet is the owner's own. Nobody is there to be asked, so an edit that would need a yes
   is not made. What could not be written is told once, stays in the tracker, and is tried again only when it or the sheet
   is another one. A workbook in a folder waits for the check by hand of E20.

**R-518. Old conversations of the earlier assistant come over as history, never as facts.** L15 left them out.
Leaving them out is worse for him: what he once worked out there could not be found again. They are slice L15b.

1. Offered as one line in the list of R-514, ticked, kept by the same tap.
2. Text files of conversations are read (JSON, JSON Lines, Markdown). A database is still never opened: it may
   hold tokens and its layout is not ours; the report names it.
3. Only what he and the assistant said is kept. System text, tool calls and tool results are dropped. The
   redactor and the vault's intake see every message first.
4. They are stored apart, in the space of the import, and found by words alone through memory's index (L12, rule
   47): no vector, no model, no cost.
5. **Never a fact and never by itself:** memory's pass does not read them; they are in no automatic recall, no
   prefix and no wiki source. A bot finds them only by a search when he asks about the past, the result names
   where it is from and its day, and reading it taints the context.
6. One message, one conversation or all of them are forgotten or purged through memory's own routes.

**R-602. What an earlier assistant knew comes over line by line, and never as a page that a bot begins with.** L15's
mapping let an import propose whole files: a `MEMORY.md` for a bot and lines for the owner's own sheet. Then one tap on
"keep" would have put text from outside in front of every answer, and one wrong line could only be refused with all of
the others. It amends R-514, point 3, and L15's rules 7, 9, 12 and 18.

1. Each entry of a file of memory, of the old sheet about the owner and of a pasted text is a `fact` proposal of its own,
   for the space of the import and for no other. An import writes neither `owner/PROFILE.md` nor any `MEMORY.md`. What
   the owner needs in many talks reaches the sheet by the offer that memory makes anyway.
2. A dated or loose note, and an entry of more than 500 characters, is a note of the space
   (`spaces/<space>/notes/<name>.md`) that says in its first lines which file it came from. A newer text of the same file
   takes the place of the older one that still waits.
3. An entry that holds a secret is no fact. The value goes to the vault as one in a message does, and the report says
   `secret_only`. In a note the value alone goes there and its stand-in stays in the text. Without a vault it is left out.
4. A note that says something sensitive stays whole and is not ticked. Of lines that say something of the same thing
   only the last one is ticked, since an old assistant wrote what is new below.
5. The one tap is one call for at most 100 lines, kept or refused as a whole. The daemon refuses a line that is
   sensitive, stands against a fact in force or is no line of this import, whatever the app has sent.
6. Everything that an import asks for is on the list of that import and makes no card in a chat. In the chat stands the
   card that opens the picker. At the end one file with the whole report takes its place, and one card that opens the
   list again, for whoever closed it.
7. A bot is taken first. What came with it answers `conflict` until then, and a "no" to the bot is a "no" to all of it.
   A task or a routine that came with no bot is a task of all bots, and a routine of the first bot of the space.
8. A sentence opens the picker and nothing else: the tool `earlier_assistant` puts the card, and no tool, automation or
   command line can name a folder or start an import.

**R-603. Old conversations are a second import of the same folder, begun by the same tap.** R-518 has them kept by the tap
that keeps the list. The first import has gone through the folder by then and let go of it.

1. The first import counts the conversations, says from when to when they are, and stores nothing of them. Beside what
   names the folder it writes down, for each file, every conversation in it with its key, the number of its messages and
   a digest of them, also of those that are here already (CHANGES 1383). What the owner has looked at is what is kept:
   one that went on since is kept up to where it was counted, and the report and the list say that more has come. One
   that is not the same, shorter or new stays out and is named, and the import is partial. What was counted has the room
   first, and conversations are counted as left out, never files. With the key of a conversation stands up to which
   message it was read, and a digest of all of them as the file had them. Before anything is put behind it, the file is
   held against that: one that says something else at the same places is `changed`, nothing of it is written, and the
   import is partial (CHANGES 1405).
2. "Keep ticked" with their line ticked begins another import of the same folder, or of the same archive, which reads
   the conversations alone. An archive with conversations in it stays for that, for a day at most, as every upload does.
   A purge of anything that came out of the archive, also of one fact, note or routine, deletes it at once; the folder
   is then picked once more for the conversations, and the list says so (CHANGES 1337). So does a purge of a
   conversation that was here before and stands in a later archive too. A list whose folder or archive is needed again
   says that before the tap (`pickAgain`), and offers neither a tick nor a second try for them.
3. Its report counts what was kept, what was dropped and what was left out. A stop in the middle goes on at the next
   conversation, and the same conversation is kept once, however often it is brought, also by two imports at a time. How
   far each file has come is read from the messages that are here, which are written in one transaction with it, so it
   is true after any stop of the program, and without the folder.
4. The key of a conversation outlives the conversation, as a digest with the key of the installation: one that was
   purged is not brought back by the next import. Where the file gives the conversation an id, the key is made of that
   and of its first message with its time as the file writes it, and not of the file: the same one is known in an export
   of another name, and is one where it stands in two files. Without an id it is made of the file in the place of the
   id, and where the first message has no time, of the day in the name of the file (CHANGES 1405). A key of the form
   before, which had the file in it for each, is still known, also in the mark of a purge. The noon that is
   shown for such a day hangs on a time zone and is no part of the key. So one that went on since is the same one, and
   only what is new in it is added. What a conversation was called says something of what was in it: a report and the
   list of what was counted lose the name with the conversation. What was purged is
   remembered by that key and the places of its messages, never by the id of a row, and stands in the ledger of purges
   too, so neither the next import nor an older backup brings it back. Over an older database the words of the ledger
   hold: a stretch with an end stays one, and only a purge that ran on the living data makes one without an end.
5. A bot reaches them when the owner's own message, or the one before it, asks about something that was. Code decides
   that, by words such as "did we", "last spring" or a day that has passed. In every other turn, in a run of a schedule
   and in one that another bot has asked for, the same search does not say that there are any.
6. A JSON file is read whole, up to its 20 MB, as no part of it means anything alone; one with an entry on each line is
   read line by line, with a turn for the others in between. The shapes are those that public documents of such programs
   show: a role or a sender, a text, a time. A shape that is none of them is `unsupported_format`.

## 31. More briefs, read against what is built (round B)

A ruling stands here only where two briefs, or a brief and the code or an earlier ruling, disagreed. What a brief
alone had wrong is corrected in the brief and listed in `CHANGES.md`.

**R-519. A further Mac finds the host without an address.** L35's rule 2 let the Mac app "ask for the host's
address". R-352 took the address out of every code: a device dials the host's link key and nothing else. No brief
said how a Mac, which shows a code and scans none, learns that key. Asking the owner to type it is a question code
can answer.

1. The Mac's `PairingOffer` gains `link`: the Mac's own link key and where it can be dialled, inside what `proof`
   signs. The app asks for no address, in no field and on no sheet.
2. A device that can approve scans the offer and posts it with the enrolment, as before. While the offer is open
   the host lists the Mac's link key for the pairing routes only, as it lists the temporary key of R-352, point 3,
   and `xinu-link` dials the Mac once.
3. On that connection the Mac asks `GET /pair/status`. It pins the daemon's key and the host's `link: { id, relays }`
   only when the daemon's signature holds and `hostTag` matches its secret. From then on it dials the host as every
   device does, and its entry for pairing is gone.
4. With "Our relay only" the host dials on the local network and through our relay, never through the free one. If
   it cannot reach the Mac, the enrolment answers `unreachable` and the approving device says the one thing to do:
   bring the Mac onto the host's network once, or choose "Automatic".
5. With Xinu Host on the same Mac, the hand-over of L35's rule 4 gives the host's `link` directly and no relay is
   used.
6. A key from an offer that no approving device signed is never dialled. Nothing from a link or the clipboard
   counts, as before.

L35a builds the offer and the Mac's side; L88a the listing and the dialling (its rule 23); the route is L02's and
changes only by the field. Tests: `OfferNoAddress` (L35a), `link.offered_mac` (L88a).

**R-520. Apple's own data is reached where it lives.** Three briefs disagreed. L21 and L23 read the Mac's calendar,
address book, Reminders and Notes through the helper on the host. R-260 gave the installation an account of its own
that is signed in to no iCloud, so those stores hold nothing of his. L23's rule S2 then sent "Apple-only calendars,
contacts and notes" to a node, and L30 never offers Apple data on a node. R-449 had settled Reminders alone. Settled
for all four:

1. **Calendars and address books in iCloud are a connection like any other.** A back end `dav` (CalDAV and
   CardDAV) reads and writes them from the host, signed in with an app-specific password he makes at Apple, as an
   IMAP account is (L36's `key`). It serves any other server that speaks the two protocols. It is slice **L21b**
   (M; needs L21 and E5's new question Q18). Attendees and answers to invitations are not offered on it.
2. **The Mac's own calendar and address book are not built.** The back ends `apple_calendar` and `apple_contacts`,
   the helper's `apple.calendar.*` and `apple.contacts.*`, their permission rows and their live gate rows leave L21.
   The eight methods leave the schema in L21's first commit.
3. **Reminders stay as R-449 says:** through his own devices, by the apps. The tool `reminders` is L91b's, with that
   road behind it. The helper's `apple.reminders.*` and the account `apple_reminders` leave L23.
4. **Apple's Notes are reached through his own Mac** (R-640), as reminders are, and never at the host: the helper's
   `apple.notes.*` leave the schema in L23's first commit. Without a connected Mac the tool explains why it cannot
   read Notes. It can still hand over text for the owner to save from the system share sheet.
5. **Texts** are as L23's rule S2 says, and folders he gave stay with the helper.
6. If E5 finds that iCloud lets no program in with a password he made (Q18), L21b is built for other servers
   only, and his iCloud calendar and people come through his devices as reminders do; that is then a change request.

No Apple data is offered on a node (L30, as before). Tests: `dav.*` and `daemon.dav` (L21b), `notes.why_not` (L91b).

**R-521. A connection can be started by a sentence, and the taps stay his.** Two sets of briefs disagreed. L20, L21,
L22, L23 and L37 say that the owner says "connect my mail" to a bot. L36 began every connection on the screen
Connections, and no tool could offer one: the built tool `sign_in` and the built card `sign_in` both name an account
that exists already. Settled:

1. A new slice, L36d (S, needs L36a, Phase 2), adds the deferred tool `connections`. `offer { service }` raises one
   `notice` with the code `connect_offer` and the action `open`, which opens the sheet of that service with the
   space of the bot chosen. `state { service? }` answers from the rows of the bot's own space.
2. The offer creates nothing. The row, the guards and the start of the sign-in come with his tap on "Connect to
   Work" or "Connect to Personal", as L36 rule 3 has them. An offer that nobody taps expires after 24 hours and
   leaves nothing.
3. A name is matched by code against the descriptors and the directory of the build. An address is refused: a server
   by address stays L28a's two signatures and is never started from a conversation.
4. Only a run that a message of the owner started may offer. After untrusted content was read, the card names where
   the wish came from and is not pushed.
5. No tool creates, pauses, resumes or removes a connection. ST-10 and L36 rule 25 stand as they are.

Tests: `offer.*`, `state.own_space` and `daemon.connect_by_sentence` (L36d).

**R-522. One recogniser, and it is the daemon's.** L84 sorted a scanned text into fields "on the phone by L80's step
1", had the helper run that step on the text of a picture, and had the share extension show what it found. The built
step 1 is `recognise` in the daemon, pure and alone (L80a). A second one in Swift, in the phone or in the helper,
would drift from it. Settled:

1. Text from a scan, a share and an attachment goes to the host, and the host's `recognise` sorts it. The app sends a
   scan by `POST /secrets/vault` with `sort: true` and shows the sealed item through its envelope, where the owner
   corrects a field.
2. The helper reads the text of a picture or a file (`vault.file_text`) and answers it to the daemon, which runs the
   built `Intake.take` on it in memory.
3. With the host out of reach a scan or a share waits sealed in the outbox of L25 and is sorted when the host is
   back.

Tests: `scan.one_recogniser`, `scan.host_away`, `daemon.vault_ways` (L84a).

**R-523. The surfaces outside the app are built, and each is on by use.** Two briefs disagreed. L25 left L25c (the
widgets, the share extension, the Live Activity, quick capture) to a later wish of the owner, with `dropped` as its
other end. L84a's share sheet is that share extension, and the owner's order is that nothing of the plan is skipped.
Settled:

1. L25c is built as every other slice, last in Phase 5, its share extension first. L84a needs L25a and L25c.
2. No surface has a switch in settings. It is on from the moment he uses it (a widget placed, "Follow" tapped, a
   thing shared), the app group holds nothing of it before, and taking it away deletes its data.
3. The share extension stays as L25 rule 48 has it: it talks to no host and holds no key. "Put into the vault"
   seals an envelope like any share, and the app sends it at the next unlock.
4. The Mac has no share extension (L35, exception `optional-surfaces`). A text or a file dropped on the vault's
   window is the same act there.

Tests: `AppGroupTests`, `daemon.share` (L25c), `share.no_trace` (L84a).

**R-524. "Stop" ends all that the chat has left at work, and nothing that was handed on.** A chat can have several
pieces of work left by runs that have ended, and "stop" reached only the newest. Settled:

1. The hard words ("stop", "cancel") end every child and every question that any run of this chat has
   left at work when the message is written. The Stop button and the softer words end the one run that they name.
2. A task that was handed on goes on. One line of code in the chat names each of them and says that the owner can end
   them too.
3. "Stop that research" in a later turn: a bot may look at, add to and end a child that the same bot began in the same
   chat, and may cancel a task that it handed on from there. From any other chat a child is `not_found` and a task a
   `conflict`.
4. Whether the owner stopped a run is told by one rule in the engine (`wasStopped`), also when an effect is in doubt.
   What was stopped wakes nobody.

Tests: `stop.all_of_a_thread`, `spawn.same_thread`, `stop.in_doubt`.

**R-525. A card waits as long as it says.** Changes L14 rule 24. Once the run above it has ended, nobody counts on a
child in time any more. From then on the time in which it waits for an approval does not count towards its deadline, and
the deadline does not end it while it waits. While the run above is there, all of its waiting counts as before.

Tests: `child.deadline`.

**R-526. Something sensitive goes to another bot only with the owner's yes.** R-025 lets a bot know what the owner told
it, and a question, `disclose` or a task could carry that to a bot which was not told. Code now compares the text with
the sensitive facts that the asking bot may know and the receiving bot may not, in that space.

1. A hit asks the owner with the whole text (signature reason `sensitive`). The descriptions of the tools say so. What
   happens where nobody is there to ask: R-543.
2. It holds for `consult_bot.consult`, `spawn_task.spawn` and `.message` to another bot, and `task.handoff`. For a message
   of the owner that is passed on as it is, R-543 holds.
3. A yes holds for the facts that the text told and for that bot (R-543, point 4). It does not change who knows them.
4. The comparison finds the words of a value in any form, and its number. What of it counts by itself: R-543. It does
   not find a thing said in quite other words; the labels and rule 21a stay for that.

Tests: `sensitive.asks`, `sensitive.unattended`, `sensitive.words`.

**R-527. The house has a number of its own, and no number is given twice.** R-509 kept 20 for reminders, and the
house (L92) had registered there before reminders were built. Settled:

1. The order of `registerTurnHandler` is: tasks 5, the model's switch 10, reminders 20, capture 30, the house 40.
2. Two handlers at one number are refused when the second one registers, so the daemon does not start with them.

Tests: `daemon/test/runtime/turn-handlers.test.ts`.

**R-528. A task has an id that says nothing.** Its folder is named after its title, so that the owner can read his
`home/`. That name went into tables and events as well, which are kept as metadata and outlive a purge. Settled:

1. `task.json` holds `id`: the prefix `tsk-` and a ULID in small letters, made once and never changed. `taught.task`,
   `task_runs.task`, the question on a card, the receipt, `task.saved` and the routes of the apps carry this id. The
   name of the folder stands only in `home/`, in `home_paths.path` and in what a model is told, and all of these go
   with a purge.
2. **A purge knows what a message taught.** A task holds parts of his message and never all of it, so a search for the
   whole message does not find it. Code reads from `taught` which tasks the message made or changed, and offers each as
   one place in `home/`. Ticked, the task goes whole: its folder in every version of the history and its paths. A task
   with a hole in it would be no task, and the list of what goes says that it is all of it. A line of a rule goes in the
   same way, by the message that it names. A title or a step of one or two words is looked for only where it can speak of
   this task: in its receipts, cards and events and in the index of the skills, and not in his other messages.
3. The files of a conversation that hold the first words, the steps or the rules of such a task go with it, since the
   index of the skills stands in them.

Test: `tasks.purge`, over the whole daemon: after a full purge with the places of the home ticked no table, event, file,
stored file or object of git holds a word that the owner had opened with.

**R-529. Code acts alone only on what it can prove, and one check stands before every loss.** The reader had acted on
its best guess, and of the sentences that nobody had shown it one in eight went wrong. Settled:

1. **"Sure" is earned.** Code acts without a model only when one closed form takes the whole sentence: a lasting word or
   the word "task" or "rule", an object that is known, and nothing left over. A question, reported speech, a verb of
   ordinary work, "this time", "today", "for now" and an object that is only guessed are not sure. Nor is a new name that
   he did not write as one, with a capital or in quotes ("something shorter").

   **A sentence is read with its neighbours.** It is sure only when each of the others in the message is small talk, a
   step that joins on, or itself sure. A question, a request, "Not today." or a text that was pasted beside it sends the
   message to the model. What follows "translate the next sentence", "write on the card:" or "send Tom the following" is
   a text for somebody else: it teaches nothing, and the model cannot make it teach either. That holds for the dictated
   text alone: the next sentence, or a quoted text as a whole. What follows it may still be of it, so it goes to the model
   with that mark, and the model decides. After "Forward the next invoice to Ida." the next message is read like any other.
   "Write mails to clients: always formal." says how, and is no such text: a lasting word right after a plain colon leaves
   the sentence to the model, also after "Reply to this kind of mail:" and "Answer these mails:". A sentence with a lasting word that code does not act on has a line in the note, also when it
   stands in a dictated text. So no plain teaching disappears without a word.
2. **What is left goes to the model that answers, in the turn that it runs anyway.** The note beside the message lists
   those sentences with what code takes them for and the tasks that there are. The model answers with `skill.teach`: the
   message, the number of the sentence, `as` (what it is) and `task`. It can still pass no word (R-373, point 2, is
   amended by `as` and `sentence`), and code holds his words against what it asks for.
3. **Ordinary work is never a removal.** "Cancel the rental car" is a request, whoever takes it for more. Something of
   his teaching is taken away only where "task", "rule", "forget" or a lasting word stands. When both can be meant the
   bot does the request and takes nothing away.
4. **One check before every loss.** Whatever takes away or loosens something he taught, by a sentence, a tool, an undo or
   a rename, passes one function, which compares the files before and after. In a thread that has read text from outside
   it asks with a card; otherwise it is done at once, with Undo. There the model can also add nothing by itself: what
   code is not sure of is asked with a card too. An `undo` of the model is held against his words like a removal:
   "Cancel my trip to Rome." and "Good night." take nothing back, and where they may mean it a card asks. When the change
   came directly before, any words of taking back are enough ("Can we undo that?", "never mind that rule"). They are held
   against each change of that answer by itself: "Undo the German rule." takes back that one, "Undo that rule." the last of
   them, "Undo that." all of them, and the answer says each. Once other talk lies between, only a word for what was taught ("rule", "task", "what you learnt")
   or for what it is about makes it an undo; "it", "that" and "the old one" alone are asked with a card at most.
5. **A value or a rule that takes the place of another says so.** By its form alone a value never replaces one that the
   owner has when it was pasted, quoted, attached, forwarded or surely dictated for somebody else, when it stands in a
   question or, with more than itself, in quotation marks, and when a name or "from <name>" stands before the colon ("Tom:",
   "From Tom:", "[10:42] Tom:"; the names of the bots and tasks, and labels such as "Update:", are none). Then "my" or "our"
   beside the value makes it the owner's, whatever stands around it; with them only a sentence that begins like a question
   about the password is one ("Is my password still ...?"), and a request beside it is not ("My new password is ..., can you
   check the fares?"). The name of a bot at the beginning is not counted. Plain words such as "Tom says ..." are a hint that it
   is not. For everything else "said, with Undo" is the rule: no list of verbs is ever complete, so the newer value takes
   its place, code says so and one tap or word brings the older one back. A value alone that he pasted into his own sentence
   is his, and a value alone in the next message is of the login that the first message named. What does not replace is
   kept beside his own and offered with "Use this one", and the line says where it comes from: "The mail you forwarded gives
   another password for point.me. I kept yours." Its stand-in shows only what its own text said. Right after that line his own "yes, take that one" does what the tap does, and an Undo offers it again. Only "password", "login" and
   the like name it: "Use point.me." and "the other one" after a question of the bot answer that question, and beside a card
   the message still goes to the model. Whichever way a newer value comes, code says "Your password for point.me was replaced.", with Undo. Of the matters that can have one answer only
   (the language, the length of an answer, the form of address and his name) the newer rule ends the older one, says
   which one that was, and one Undo brings both back to what they were.

   **The narrower rule wins.** A bot's own rule holds for that bot, and the rule for all bots goes on for the others; the
   bot reads both and which of them goes first. A new rule for all ends the own one of the bot that he says it to. Of the
   other bots with one on the matter nothing is asked and nothing is lost: the answer names them in one sentence ("Dr.
   Eggbot keeps its own rule."), and one tap, "Apply there too", gives them the new one, as one change with one Undo. What
   such a bot was told later than the rule for all stays. No word of its rule is shown, since it can be of another space.
6. The figure that counts is "sure and wrong", and it must be 0 over the builder's sentences, over some thousands that a
   generator makes with fillers and typing errors, one by one and beside each other, and over the auditor's hidden set.
   How often code hands over is only reported. The 190 of 200 of R-374 are judged with the model in the loop
   (`live.yml`, suite `task-routes`).

Tests: `sure-is-earned`, `beside`, `ordinary-work`, `tainted`, `dictated`, `taken-back`, `replaced`, `of-others`, `newer-rule`,
`own-rules`, `teach-from-outside` (ST-240, ST-241).

**R-530. While the question about a device is open, that device can do nothing that "This was not me" could not take
back.** A device that another one let in works at once, and the owner may see the card only hours later. Until then a
stranger who holds it could purge the card about itself and the way back of a rule, and end the phone that would have
said no. Settled:

1. Each route that changes something has one way for such a device, in the table `WHILE_ASKED` of the gateway
   (`daemon/src/gateway/under-question.ts`): the tap takes it back (`back`); it is about the device itself or leaves
   nothing (`own`); no code takes it back, so it is noted with the device and the card names it (`named`); or it is
   refused (`refused`, and `kept` where later runs would read it as the owner's words, R-541) with `policy_blocked` and
   the plain line "First say on your other device that this Mac is yours". A route without an entry does not compile, and is refused.
2. Refused are above all: a purge, going on after a pause, the prices, deleting a bot, an import, the extensions, the
   way back of a file, the vault's own acts, how the house is set up, and every route that no lane serves yet. The
   lane that builds one decides its way, with the part that takes it back or the line that names it.
3. It ends no device but itself and those that came in through it.
4. What it did meanwhile is kept as the route and the name or id of the thing, never what it said, and is forgotten
   when the owner says OK.
5. No purge takes out a card with an open question about a device, whoever asks (`conflict`). The search for the
   places of a thing shows a device nothing that is kept from it elsewhere.
6. What was learnt from a stranger goes from memory, but no file of `home/` is touched for it: the owner may have
   written the same words there. The card names those files and offers no deletion.
7. The audit log gets the name of every secret that is put in and the device that did it, also in ordinary use, and
   never the value.
8. A device that was paired at Xinu Host itself has no open question of this kind, so a first set-up is not held up.

Tests: `under_question.*`, `newcomer.purge`, `named.*`, `disowned.*`, `house.disowned`, `forget.not_me`.

**R-541. While the owner is still asked about a device, none of its words and none of its signatures allows anything.**
Sharpens R-530, whose table let such a device sign a yes, a rule or a higher limit that the tap took back later. By
then the mail was sent. Settled:

1. A yes to a card or a proposal, a rule, a limit and every other signed act of such a device are refused with
   `policy_blocked`, `details.reason` `not_yours_yet` and the line that names where the owner answers: "First say on
   your other device that this Mac is yours. Open “Needs you” on your phone". Its "no" and its stop count, as they only
   make things safer. The check stands where a signature is looked at (`requireTheirs`), so no route can forget it.
   Only the offer of a further device may carry its signature: that one is asked about as well.
2. Xinu Host holds the same: a key that another device enrolled signs nothing there until `system.device_vouched`.
3. A secret that is there is not replaced by it. A new one waits aside at Xinu Host, where no operation reads it, comes
   into use with "It was me", and is deleted with "This was not me".
4. A run that has heard such a device, by a message or an answer on a card, asks before each effect outside, whatever
   the owner has allowed without asking (`device_cap`), as runs from a command line do (R-264). Reading, thinking and
   answering in the talk go on. With "This was not me" it ends for every run that begins afterwards, as that one is
   given the talk without the words of the device (item 9). A run that had begun before stays under question.
5. The question reaches the owner without a talk: it opens the first one with the primary bot. A device that was paired
   at Xinu Host is held up by nothing, but what it does while its question is open is noted for the card like the rest.
6. "This was not me" outlives the database. Its line in the ledger names every device of that tap, and an older copy or a
   restored set does the whole tap again. Only a phone or a Mac that is the owner's can answer. A command line cannot, nor
   can a device that is in question itself. Where two let each other in, and nobody else is left, either of them answers.
   One rule decides both whose OK counts and whom a question goes to (`gateway/newcomers.ts`). As soon as all that see a
   question would be refused, it goes to the owner's other devices, or to the one that is paired next. This is looked at
   whenever a device comes, goes or is answered for.
7. It does not hold against a daemon that is taken over: that one could say `device_vouched` itself, and Xinu Host then
   trusts a key that the owner's own device had signed in. What the owner never let in counts there in no case.
8. **Whose a device is has one source**, `devices.is_owners`. Every device for which it is 1 is vouched for at Xinu Host,
   whatever way it came in, and again after each enrolment. Each time it is looked at once more just before it is said,
   and it waits while the device is being let in once more.
9. **What such a device writes is kept aside.** It does not write files of `home/` or of a bot, nor a fact by hand: later runs
   would read those as the owner's words. Its messages stay unread by memory, no round that heard it is kept, and
   `session_search` finds neither them nor what a bot said to it. With "It was me" all of that comes in, from the first
   word of the device on, however long the question was open. With "This was not me" it never does, and the mark of each
   talk ends there: the next run is given the talk without the words of the device and without what the bot said after
   them, the owner's own words stay, and what the owner says from then on is kept and found as ever. The card says in how
   many talks. A talk counts as marked also when work was given to it from a marked one, or when a device in question wrote
   in the talk of work that was given away from it, to a helper or as a task to another bot (R-543), as the result comes
   back. A run that heard it, and every run of the same work, also asks before it keeps something for
   later: a routine, a note, a fact, a rule. Files of the work, a command in the sandbox and a question to the owner go
   on. The list is `STAYS` in `policy/steps.ts`, and a tool that is not on it asks.
10. Its time zone sets no hour of the owner's either, until the answer.
11. **Nobody is left alone with a device in question without a word.** The last phone or Mac that could answer does not
    remove itself before the owner has said, in that same request, whose the others are: `mine`, `not_me` or `later`.
    Whoever removes another device is not held up, as that one may be stolen; the answer names who is left. When the
    last one is gone all the same, each phone or Mac in question shows one sentence with the way out: "No device is left on
    which you could say that this phone is yours, so pair it again at Xinu Host."

Tests: `unanswered.*`, `again.*`, `whose.*`, `answers.*`, `aside.*`, `in_question.*`, `last.*`,
`newcomer.no_thread`, `newcomer.no_talk`, `newcomer.passed_on`, `newcomer.nobody_able`, `named.paired`,
`ledger.not_me`, `proposal.not_yours_yet`, and in HelperCore `device-enrol`, `secrets` and `policy-rules`.

**R-532. The recovery key opens an export too.** The contract of L34 for the owner's export (CHANGES 621) had one key,
made on the device and shown once, and so a second paper to keep for years. Settled:

1. An export has a key of its own, made and never chosen. When a recovery key exists, the export is also sealed for a
   pair that follows from it under the label `xinu-export/recovery/v1`. Xinu Host makes that pair with the pair of the
   backups, and the host keeps the public half alone.
2. The sheet says "Your recovery key opens it too." The export key is then something to copy into a password manager.
   Without a recovery key the sheet asks the owner to write the export key down.
3. The owner's signature covers the space and every lock.
4. A new recovery key does not open older exports, and the page says so.

Tests: `export.two_keys`, `export.key` (L34).

**R-533. The exports of all spaces together hold every fact.** A fact about the owner that belongs to all spaces goes
into the export of the space in which it was learnt or typed (CHANGES 623). One whose origin is not known would be in no
export at all. It goes into the export of Personal, and every other export counts it among what was left out.

Tests: `export.every_fact`, `export.contents` (L34).

**R-534. What a program was started with is closed by the rules of each sandbox.** An audit read a planted key out of
the environment of another program with the rules of the shell (LK-10). Measured on macOS 27.3 (26C62, Apple silicon):

1. The system answers `KERN_PROCARGS2` when either of two rules allows it: `sysctl-read` under the name `kern.proc…`,
   or `process-info*` for the process. `(deny default)` says nothing of `process-info`, so a profile that does not name
   it allows it. `(target others)` leaves out the caller's own process group. Both must be refused, the second without a
   filter, and then `(target same-sandbox)` allowed: that is one start of one sandbox, not all with the same rules.
2. Every profile of ours has these three lines, after `sysctl-read` is allowed. A list of the exact names of the sysctls
   does not replace the prefix.
3. Signing does not replace them. The hardened runtime hides nothing. The flag `restrict` hides the environment and not
   the arguments, and only programs of ours could carry it.
4. An account of its own for each installation (R-260) keeps the programs of other accounts out, the owner's and those of
   another installation: Apple's published kernel refuses across accounts. That is read there and not measured, so L71
   proves it with two accounts on the host. Until the installation has its own account nothing but the rules holds.
   Within an account the rules are the only wall, and a program that runs there without a sandbox of ours reads its
   neighbours. So no secret is ever an argument, and a secret in an environment is one that every unsandboxed program of
   the account may know.
5. What stays open inside the sandbox: the signing name and the entitlements of a process whose number is guessed
   (`csops`), for which there is no rule.

Tests: `other_processes.*` (L07), again on each release of macOS (ST-34).

**R-535. With full access an act on the owner's own files asks when it cannot be undone, or when it makes something run
by itself.** Otherwise it does not ask, whatever the bot has looked at before. The audit of L42b found that a bot which had
listed a folder asked for each change after it, and that an act which nobody could take back did not. This sharpens
R-155, R-163 (8) and R-269 for files.

1. **It can be undone** when the tool keeps what Undo needs before it changes anything: the bytes of every file, whatever
   its kind; both places of a move; a copy of what goes to the Trash. One act keeps at most 1 GB of what goes to the
   Trash, and all kept files together at most 2 GB. What does not fit asks (`full_access.asks.not_kept`); when the room
   goes after that was judged, nothing is moved and the bot is told to try again. What comes back carries all that belonged
   to it: tags, the mark of a download, times, rights, flags. An old folder comes back though a new one has its name: the
   new one stays beside it as `name (new)`, and the notice says so. A file is not put in the place of a new file.
2. **It runs by itself** when something starts the file and nobody has to: a git hook, an editor task, a `.command`, a
   login item and their like. It always asks (`full_access.asks.starts`), with full access or without (R-580), and so does
   with full access what cannot be undone: no permission
   that was given before answers for it, and none can be given on its card. A script, a Makefile and a package.json, which
   somebody has to start, do not ask, and the sheet says so under accepted risk 25. A pipeline that a service runs after a
   push (`.github/workflows` and its like) counts as a script. **A link counts as a file does**, by its own name and by what
   it leads to, and so does the name of a link that a bot writes through. **A move into such a place asks also when the
   file comes out of another one**; free is a rename in the same folder that keeps the kind. A project takes its own `.git`
   along. A folder named like `shop.app` is a package when it is built like one.
3. **Moves and the Trash count together:** 20 things in one act, 100 in the owner's day, all that lies in a folder counted.
   A file that a bot takes into its workspace is a copy, and the original stays. Before a workspace is cleaned, a file in it
   that is the owner's only copy goes to the Trash, with a notice; if that fails, the workspace stays. That it is safe
   elsewhere is known by its bytes, and not by the name that it had; a file that the owner saved anew under that name counts
   as well (R-588). **A folder that the owner opened by itself stays where
   it is**, so what it lies in is neither moved nor put into the Trash.
4. **What the bot read.** Text from the folders that the owner opened, and the output of its own command that had no
   network and ran in its workspace, does not count as text from outside **for an act on files in those folders**
   (`Labels.ownFiles`). It goes on counting as private and from outside for sending, the network, memory, settings,
   other bots and money. A file that came from outside stays text from outside for everything: it bears
   `com.apple.quarantine`, lies in Downloads, was an attachment, or a bot saved it out of the web or a mail. That goes with it when a bot moves it,
   to another disk too, and holds when the owner closes the folder and opens it again.
5. **After text from outside** a file that something or somebody runs asks, and so does a move that makes one of a file from
   outside, whether or not the bot has read it. A plain document, a move and the Trash do not.

Tests: `access.day_a`, `kept.*`, `tools/full-access`, `kinds.*`.

**R-536. "Ask first" is a word that holds.** The same audit found a tap that did not reach every bot.

1. A stored "Ask first", and a choice whose signature has ended, hold each bot at `ask` in every mode. No choice at all
   leaves the mode as it is.
2. **One tap means all.** "Ask first" for every bot writes "Ask first" for each bot with an own "on", in the same change.
3. **Full access holds only when each run above has it as well.** A bot that asks first gets nothing by handing its work on.
4. **It goes with the bot.** When a bot is removed, full access by its own choice becomes "Ask first" for its name, and an
   own "Ask first" stays. The next bot of that name asks first until the owner chooses, whatever every bot has. Nobody can
   choose for a bot that is not there.
5. **One choice, one sheet.** `full_access` and `send.<kind>` stand in a change by themselves; the daemon refuses a change
   that mixes them with other rules, and the app gives the title "Turn on full access" to a pure one alone.
6. **Every setting that can be signed has a sentence of its own,** from code. One without is refused, and a test fails.
7. "Ask first" and "show" need no signature, and Xinu Host hears of them as of every closing (CHANGES 575). An old signed
   "on" that somebody puts back turns nothing on, and a word that is missing from the database still stands.
8. Addresses are compared without regard to capitals.

Tests: `access.held`, `.above`, `.one_tap`, `.one_choice`, `.words`, `.of_a_bot`, `policy_closed.access`, `last_word.table`.

**R-537. A state is of now only with the word of the house for it.** The audit of L92i found three ways in which
"Locked" stood on a screen while the door was open: an answer that came late, a link that broke for a moment, and a
lock that said yes and did nothing. Each was right in the order in which it arrived. Settled:

1. Every word of the house has the daemon's own time on it: a reading its `asOf`, a frame its `at`, the outcome of an
   act and the answer to "Check again" theirs. A word replaces another only when it is not older. The time of arrival
   orders nothing. Words that contradict each other out of their order make the app read the house once more.
2. An app takes all of them in at one place, which gives each part its last word and how sure that is. Tiles, sheets,
   cards, the strip and the sentence read that and nothing else.
3. What was heard before the link was made is not of now. A lock, a garage, a gate, an alarm and a contact read "Was
   locked at 19:10" at once; the rest after two seconds, so that a short break is not a flicker. It is read again as
   long as there is a link, whatever fails. The time is that of the last word on this thing, not on another.
   The daemon does the same when its own way is gone: while the program that speaks with the things is not there, it
   gives them the reach `lost`, at once for those five and after 5 seconds for the rest, in the view, the frame and what
   a bot reads. No row changes, and no app has to look for this in the line.
4. The daemon ends an act that only makes things safer and got no word with the reach `unconfirmed`, also after a
   restart. Only the thing's own word takes that away, and neither being reachable again nor coming home does. "Not
   known since 19:10" stands there until then. A thing's own "I do not know" is a word like any other and does the
   same, for every kind of thing and by one rule: each has one ability that says how it is (`leadOf`: the lock, the
   position, on or off, what plays, what it cleans, the mode of an alarm), and without a word on that one nothing is
   known of it. A thing that never said how it is counts as not known. "Nothing is on" is not said beside one that can
   be on and has no word on it.
5. The head line of the page, the strip on Home and the daemon's own line speak of the ways into the house in one
   order, what is not in order first: (a) a lock that did not confirm or is not known, and beside it anything else that
   did not confirm; (b) a lock that is jammed; (c) a lock that is silent; (d) a garage, a gate, or a door or window with
   a sensor, that is open or moving; (e) a lock that is unlocked; (f) a garage, a gate or a sensor that is not known
   or silent. Each is named. The lines say all, in this order. The strip has room for one, and there what is known to be
   open goes before what is not known: the first of (b), (d) and (e), and only without these the first of (a), (c) and
   (f). So a lock with an empty battery hides no open garage. "Locked" is said only when there is none of these: every
   lock has said that very word and it is of now, and every way that can tell is closed. A word that an app does not know
   yet reads as not known. The order is kept in one place on each side, `sentence.ts` and `HouseSum.worries`.
6. What is asked for is never told as a state: "Turning on", "Locking".
7. An act at home goes out within 3 seconds or not at all, "Undo" on a card included. "Not sent" and "Nothing was
   done" are said only when nothing had left; otherwise "Not known whether it was done." Of two taps on one thing the
   later one counts, also when the earlier one arrives last.
   What has left can be held up on a line that has just died. So each act carries `until`, 5 seconds after the tap, and
   the daemon does nothing after it: "Not sent: it was too late." Both times are in the daemon's own time, as the app
   knows it from the pings of the stream and a clock that only runs forward. Setting the clock of a phone changes
   neither. No tap ends without a word, one that was refused or replaced included.
8. What a bridge stores of a thing that it does not reach is no word of that thing, and its yes to an act is none
   either. The driver still asks, ends the act and the reading with `no_answer`, and tells nothing of it. When the thing
   can be reached again, all of it is told anew. This holds for every driver that speaks with a thing through another.
9. A way into the house, an alarm or a contact that cannot tell by itself (`tells: false`) is not taken in: its
   "locked" would stand on an open page for ever. The program of the house refuses a driver that has one, when it adds it
   and at each start (`needTellers` in `program.ts`). Whoever builds the first such driver lifts that check together with
   three things: how long its word holds, which is a number of that driver; `lost` for it in `House.shown` once that time
   is over; and a reading while a page shows it, within R-471, point 3, which allows no timer at rest.

Tests: `house.order`, `house.certain`, `house.stories` (its words, `proto/fixtures/house.json`, are what the apps are
tested with), `CertaintyTests`, `SumTests`, `HouseTests`, `ServerTests.aLockSaysWhatItDidAndWhatItDidNot`. And one table
of all combinations: six states of a lock, four of a garage door and three of the house program (`house.table` writes it to
`proto/fixtures/house-table.json`), each with the way to the server up, broken and back. In none of them does a tile, a
sheet, a card, a sign, the strip or a line claim more than the things have said last
(`CertaintyTests.noSurfaceClaimsMoreThanTheThingsSaid`). The driver of that table is a stand-in, so points 4 and 8 are held
below it as well: `house.matter.conformance` with a simulated bridge that says yes for a lock it cannot reach and with a
valve that does not know, and `house.daemon` in one piece from that bridge to the line of the house. And 300 houses made by
chance, with up to six things of ten sorts: `house.wide` writes them and their line to `proto/fixtures/house-wide.json`,
and `WideTests` holds the apps to the same.

**R-538. The hard kinds are measured over steps 1 to 5.** What an owner says of a secret in passing, in plain words, is
beyond rules and beyond a small model on the host (R-312, `CHANGES.md` 640).

1. **L80b goes in below the bar on the hard kinds.** No third round of rules is made for plain words, and no bigger model
   runs on the host. The figures stand in R-312 as they were measured.
2. **What steps 1 to 4 miss is the work of step 5,** the model that answers and hands it over with `vault_catch`. The gate
   for the hard kinds, 2 missed and 3 taken wrongly in 100, is held over steps 1 to 5 together, with real models.
3. **The run is `evals/live/vault`,** in the workflow `live.yml`, with a cap in dollars. The messages stand in it as steps
   1 to 4 left them, so it needs no reader; the prompt and the tool are the ones that ship. It is run as soon as the owner's
   keys for the models are there, and what it says is written into R-312.
4. **The bar for messages of every day stays where it was,** after step 4: 2 missed and 3 taken wrongly in 100.
5. **What step 5 cannot take:** words with fewer than three letters or digits, as they stand in many other words. A piece
   that short which steps 1 to 4 left is counted as missed.

Tests: `vault.live` (L80b).

**R-550. 2.4 in 100 on messages of every day does not hold the merge of L80b.** The third hidden set was read once: 4 of 166
values of every day were missed, where the bar of R-538 allows 3 (`CHANGES.md` 765).

1. **It goes in,** because the app goes on saying "Don't save real passwords or cards yet".
2. **That sentence goes away only when a new hidden set, which no builder has seen, stays at 2 missed in 100 or below** on
   messages of every day. Before it goes, a value that is taken in part (LC-38) is repaired or marked, and what one password
   costs in a long history (LC-39) is measured on 20,000 messages.

**R-551. The number of a customer, an account or a subscription is no secret by itself.** Many people know it, and it opens
nothing: "my customer number is 88213" stays as it was written. With a word beside it for what it opens, such as PIN,
password, access or login, it is read as before. The number of a bank account counts as before wherever the words say bank,
sort code, routing or IBAN, and in the languages whose word means one, such as "Kontonummer".

Tests: `intake.classes`, `intake.question` (L80b).

**R-545. What is taken goes out of the whole space.** An audit said a password twice and had the bot repeat it; the second
time it was taken in time, and the first one, the answer and the fact that memory had made of it stayed.

1. **One withdrawal for every road.** Once a value is taken, in time, with "Save this" or late, its stand-in is written
   wherever this daemon keeps the value in that space: older messages of the owner, answers of the bot, cards, proposals,
   events, facts, tasks, steps and their files, drafts to other people with what the owner's edits taught, what was
   read in pictures and said of them, the pages about people and matters, the rows of trackers with their history, and the
   other conversations, for the whole reading of the value and the shorter one.
2. **In time and with "Save this" it is one transaction with the message.** What memory made of the value goes right after
   it by the purger of memory.
3. **A value that is an ordinary word** ("sunshine") goes out of what was made after it was said, and elsewhere only where it
   stands as this secret: marked, or behind a word that names it. The answer says how many other places were left.
4. **One space only.** The withdrawal of one owner never touches the space of another.
5. **What waits is safe:** an approval that waits for something else keeps its words, and no other words of the owner change.
6. **What was signed stays:** a permission, a sheet, a rule or an opened folder keeps its words, as the signature counts for
   them alone. The owner is told which of these still have the value, and can take them back. The same holds for what an
   account is connected with, as nothing would be reached without it.
7. **A device in question takes nothing out.** What a device gives of which the owner has still to say that it is theirs (R-541)
   goes out of what was made of those words alone: nothing from before and nothing of another conversation changes.

Tests: `withdraw.space`, `reader.late` (L80b), `held.others` (L81b).

**R-539. "Always" for the tool of a connector holds in daily use, and what a server told may go back to it.** An audit
showed that a search for a tool marked the chat as having read something from outside, so "Always" never held, and that
every second reading at a server asked whether that server may be told what it had just said. After ten such questions
a person taps without reading. Settled:

1. The names and descriptions of tools that the owner has signed, and that have not changed since, are no outside text:
   `tool_search` over them marks nothing. One that is not signed or has changed is never shown to a bot.
2. What came only from a server may go back to that same server and the same account of it without a question. It is
   noted. The source in the labels names the account and its `binding`, so after another sign-in it is a question again.
   One private thing from anywhere else makes it a question too.
3. What a server has said stays outside text for everything else, and for acts at the same server, because somebody
   else may have written it there. With "Always" on a tool that reads nothing asks. With "Always" on one that acts, it
   goes without a question while the chat has read nothing from outside and holds nothing private from elsewhere, or
   the page that was signed covers private information too, or the owner ordered exactly this (R-023, CHANGES 1356
   and 1404).
   After text from outside it asks once for the task: "for this task" stands first on the card, and the page that is
   signed says what it lets in.
4. "Always" ends with the digest of the tool: another description or shape is another tool, and the grant is revoked in
   the transaction that puts the new one in force.
5. The owner's own settings stay. "Ask me" asks at every call. "Always" with "also when it has read text from outside"
   does not ask in the case of 3 either.

Tests: `always.own`, `always.act`, `always.settings`, `tools.changed` (L28a), `theTaskComesFirstWhereAlwaysIsNotEnough`.

**R-542. After any single failure of an update the server comes up again by itself.** The owner is usually far from that
Mac, so nothing in an update may end with a build that nobody can start. An audit of L86 found six ways to such an end
(UP-1 to UP-6). It changes L33's rules 5 to 9 and 20, and R-334.

1. **A build is good only after the bots have worked on it for ten minutes.** They start as soon as its parts are ready.
   A fall in that time leads back like one before it. Time in which the owner has everything paused does not count. A build
   that was good and later falls five times in ten minutes also gives way to the one before, for as long as that is kept and
   can read the data (point 15).
2. **The copy of the data that the way back needs is held by the update.** A purge in that time takes the content out of
   everything that Xinu Bot works with and leaves the copy; a notice says so. The copy goes when the update is over. If the
   data comes back from it, the ledger takes the same things out of it again.
3. **When the daemon falls too often it is started only to say what is wrong.** It answers `POST /hello` and `GET /update`
   for the devices that are paired, on a small database of its own, changes nothing of the owner's data, and gives every
   other route `conflict` with the reason `update_waits`. After 10 minutes, then 20, 40 and 60, it is started as usual again.
4. **The program of root does not give up.** It writes down what comes next, does it, and tries again with a growing pause,
   also after each start, until one of the two builds runs. When neither does, the new one lies in place and says what is
   wrong, and the one before is tried again after 10 minutes, then after twice that, up to 4 hours. A disk without room
   gives up a file that is kept for this.
5. **A build that an administrator has installed by hand is never replaced.** It is known by its folder, not by its version,
   and it ends the watch and the way back. An app that is missing is not such a build (point 18). Nobody writes a build over
   the app in its own folder, with `ditto` or `cp -R`: the installer lays a new folder in its place.
6. **The login item is checked before Xinu Host closes:** when the update is ordered, before the install, and before a way
   back that changes the build. Without it the update does not start, and the page says what to do.
7. **The signature is checked when the update is ordered, before anything is fetched.** From then on the digest in it
   counts, for one install and at most 24 hours. A slow line is never called a forgery.
8. **A way back never loosens.** Every "Never", ended permission, retired key and removed device is put back from the memory
   of Xinu Host (SEC-293), every purge from the ledger. A signed rule that is missing in the older data is closed until it is
   signed again. What the version before cannot read is named on the sheet before the owner signs: messages, drafts, what the bots
   learned, and what a bot was only told to forget or to keep to itself.
9. **What the page offers is there.** A way back is offered only while Xinu Host says that the build lies there. The page
   says when it last looked for a release, looks when it is opened, and after two weeks without a look says that it does
   not know.
10. **The bots go on during the backup.** They stand still for the copy on this Mac and the change alone, the devices hear a
    new time when the one that they were told is over, and a run that waits for the owner's yes goes on with it afterwards. One
    that waits for another run is told what became of that, and one that has not begun begins then.
11. **The copy holds every folder of the data that a way back has to return.** `daemon/src/update/folders.ts` is the one list.
    Each path of the data folder stands in it, as held or as left out with the reason, and a test fails for one that does
    not. Whoever adds a folder decides it there. What is sealed is copied sealed, and a key is never copied: it stays
    where it is, in the older data too. A build that writes a held folder in a new form ships a migration, if need be an empty
    one, as by that alone it is known that the build before cannot read it.
12. **A way back that returns the older data loses nothing of the newer.** The database, the files, `home/` and each held folder
    go whole to `previous/aside/<id>/`, and stay until the owner deletes them on the page. No time, no update and no purge
    does that. A purge marks them, and a notice says that they may still hold what was removed. They are not in a backup.
    What this user of the Mac may not delete of one stays on the page and is named in a notice. All else in it goes.
    **What the owner changed by hand in `home/` and has not answered waits for their answer again,** also what nobody had looked
    at yet: `home/` is looked at before the copy is made, and the copy takes such changes along. After the way back they stand
    beside the history as a commit made by hand, so the next look asks. No file is written over. Where the older data has other
    lines than the change was made on, only the lines of the owner are asked for, or the whole text when both changed the same.
    A file of `home/rules/` is in no history. The one with an edit comes along when the older data has the rules that it was
    made on; otherwise it stays aside and the one of before is laid there, as the file would bring newer rules along. A
    notice names the files, those that cannot be used, and what the owner made with git there, and says where it lies.
    By then the databases have changed places, so nothing in the `home/` of the newer data may hold up the way back: a file
    or a folder that cannot be opened is named with those that cannot be used, a history that cannot be read makes the
    notice say that there may be more, and everything else is still asked about. Only a full disk stops it, as room comes
    back. A name that differs from one of the older data in its letters alone is that file. Where the text that an edit was
    made on is damaged, the whole edited text is asked for. A `home/` that is closed to its own user is opened before it goes
    aside, as macOS moves no such folder. One that belongs to another user of the Mac still stops it until it is given back.
13. **The page counts.** Before the owner signs a way back it says how much came since the copy, and afterwards how much lies
    aside. What the older build cannot count in a newer database is left out, never shown as none. **What was sent after the
    copy did go out, and the older data cannot know of it.** So the notice after the way back says how many mails and
    messages went, with the day and with those of which it is not certain, and to look in what was sent before anything is
    sent again. It names nobody and nothing of what was in them. Where the newer data cannot be read, or has a state that
    this build does not know, it says that alone.
    `daemon/src/update/went.ts` counts.

14. **What the owner took away after the copy was made is taken away again.** `daemon/src/update/taken.ts` finds it by ids,
    never by a value: a device of the home, the whole house, and a message out of which a value went into the vault, which
    then goes for good (R-545). A part on trial that was switched off since is off again, for all bots or for the one, and
    when that cannot be read every part on trial is off, as one tap brings it back. An automation that was switched off,
    removed or paused since, or held as the work of a strange device, stays off or held, also after the signature that lets
    the automations go on. A bot that was put away since is put away again. If it is the first bot of the older data it
    works, as there has to be one, and a notice says so. **What works by itself comes first:** parts, bots and automations,
    then the house and the vault. While something of the first three is not done, "Resume" is refused with the reason
    `update_settles`, and it is tried each minute. The refusal says which of the three it is and what helps, such as room on
    the disk, and after 10 minutes a notice says it once, which goes when it is done. It names no bot and no automation, as
    these may belong to another space. It is refused in the same way while the older build runs and has not read yet that a
    way back was taken, as nobody knows then what there is to put to rest. Putting a bot away again needs no free room, as
    removing one does not: an update asks for less of it than an edit in `home/`. **The pause after a way back ends by the
    owner's "Resume" alone.** It has a mark of its own, so a later update, good or not, leaves it as it is. The part that
    owns the kind does it. The house and the vault hold nothing up, not
    even the next try, and are asked each hour, as a device can be out of reach. The newer build writes the list once more
    when it ends, so what the owner takes away between their signature and that moment is on it. What could not be read in
    the newer data is said in the notice.
15. **A way back that costs the owner data is the last step, never the first.** Where the build before cannot read the data of
    now, a build that was good stays, says what is wrong (point 3) and is started as usual again after 10 minutes. It gives way
    only when that has failed too. While the one before then waits for the owner's word, the page offers "Try [version] again"
    beside the way back: that costs nothing, so it needs a tap and no signature.
    The one that waits touches no sign-in of a connection: its older rows do not know those that the newer build has renewed.
16. **"Stop" and "Quit Xinu Host" are no fall.** While the job is switched off, as "Stop" leaves it, the time of the trial
    stands still and nothing is opened. Before an orderly quit Xinu Host tells the program of root, and the time stands still
    until it is there again, after a new login or after a new start of the Mac. A crash tells nobody, so it still counts.
17. **Only a fall counts as one.** A daemon that ends as it was told to takes its start off the count. The count begins at
    nought when the build has worked for its time, and when it lies there because neither build would run.
18. **An app that is missing is put back.** The kept build is never deleted then. After five minutes it goes into the empty
    place, and never over something that has come there meanwhile. After a "Stop" nothing is put there.
19. **What lies in place is started also when the next step cannot be written down,** as on a full disk.
20. **A way back ends by itself.** Its restore is over once the ledger has been gone through (`replayed`). The first backup of
    what came back is asked for apart from it, as a Mac without a backup disk never makes one. The next update is free at once.
    Xinu Host never lets it stand still for a word at that Mac, as it does with a restore of a backup: it is tried again, and
    its build is judged. While a backup is restored no build is judged or changed (BR-10).
21. **One signature is enough for a way back.** The build before does not wait for a second one when the owner has signed the
    change of builds: that it runs is the proof that Xinu Host agreed.
22. **What was purged during the trial may still stand in the newer data that goes aside,** when the newer build fell before the
    purge was through. That data is then marked from the start, and the notice of point 12 says so.

Tests: `trial.test.ts`, `rescue.test.ts`, `running.test.ts`, `folders.test.ts`, `aside.test.ts`, `taken.test.ts`,
`again.test.ts` and `after-back.test.ts` (L86), `WayBackTests`, `BuildSwitchTests`, `SupervisorTests`, and `JoinedTests`, in which the real Xinu Host and the real daemon meet.

**R-543. Not every word of something sensitive tells it.** Changes R-526. Its comparison asked about "Ask Kim from sales"
because of a therapist of that name, and let "a dentist for people with HIV" past. An ordinary week must hardly ask: at
most 3 of 100 harmless hand-offs, in one long chat as with a new chat for each.

1. **What a text says of a kept fact is sure, doubtful or nothing,** with two grades: anywhere, and for a run to which that
   fact was shown.
   - *Sure anywhere:* a rare word of something about health or identity, also in the form of the same family ("asthmatic"
     for asthma); two words of it that stand side by side ("back pain"), or all of it beside its topic; a number of six
     digits or more and the number of a paper, however they are grouped; a part of three words or more of anything else, as
     "12 Elm Street"; the psychiatrist, psychologist or oncologist whom the owner sees. A number of a phone is the same one
     with the code of its country and with a 0 in its place, and a street with the number of the house is an address
     whichever stands first, also when its name is one word ("27 Ahornweg").
   - *Sure when it was shown:* a name or a shorter number with a second sign of the same fact, which is another word of it
     or a word of what it is kept as.
   - *Doubtful:* one name or one common word with little beside it, the sum of an amount without its topic, a rare word inside
     a longer name ("the Great Depression"), and one rare word of a thing without a known kind, as such a thing is kept in
     whole sentences.
   - *Nothing:* a town alone, a common word alone, and an amount that counts something ("120,000 lines"). A year, a date and
     a dose are never a number of this kind. An amount of money is one only beside a word for money in the same sentence,
     or with the same period ("a year").
   Rare is what is neither in the lists of common words nor a name. The lists hold English and the common words of German,
   Spanish, French, Italian, Portuguese and Dutch, and are asked for the written word and for its stem.
2. **Shown means shown to this run:** what came with its prompt, what `memory` and `session_search` found for it, and what the
   owner told in messages that still stand in its prompt. Not everything that was ever shown in the chat: in a long
   one that is soon everything. What would be sure if it had been shown is doubtful when it was not: a bot does not make up
   a salary, so an earlier turn had looked it up.
3. **The owner's own order is the yes (R-547).** Where a message of theirs in this chat is an order to that bot and names the
   thing, that bot may be told that thing from this chat: "Have Research find stretches for lower back pain".
   - *An order to that bot* is a sentence that sends it to work or gives it something: "have, ask, let, tell Research", "give
     it to Research", "Research, …", "Research should …", "can Research find …?", and the same in six more languages. To name
     both is not enough. No order is what says the opposite ("keep Research away from", "anyone but Research", "Post
     instead of Research"), what asks ("should I ask Research?"), what tells ("I asked Research", "my wife told
     Research"), what somebody else said, what holds only later ("if I", "once I say so"), and what excepts something
     ("only leave out my back"). When they want to be asked first, the message is no yes. The thing may stand in another
     sentence of the same message, but not in one that only speaks of the bot. What is unclear asks.
   - Only what they typed or spoke on a phone or Mac that is theirs (`devices.is_owners`, R-541) counts, never a paste, a quote, a file, a page, a mail, a view or
     another bot.
   - Only as much as they said. What the text says beyond their words is compared as before.
   - **"Don't tell" ends the yes everywhere and for good.** A message that keeps something back is no yes, and no earlier order
     and no earlier yes on a card holds from then on. When it names the bot, or plainly refuses for everybody ("don't tell
     anyone", "don't tell the mail bot", "that stays between us"), that is so in every chat and for a run that nobody
     watches: for a bot that is named in every space, and for all bots in the space of the chat and in that of the bot.
     Any other refusal, as "don't tell Ines" or "I can't tell", counts in its own chat. What is no refusal counts nowhere: a
     person who stays here for some days, words dictated for somebody else ("Write to Tom: this stays between us"), and an
     order to the bot beside which somebody is not to be told ("have Research book a table, but don't tell Ines"). Code writes down the moment as the
     message comes in (`kept_back`), and none of its words, so a run that is thinking and has not read it is bound too,
     and neither newer messages nor a restart bring the old yes back. A yes on a card that was given before it does
     not carry the text over any more. What refuses wins over a yes of the same moment; only a newer clear order or a
     newer yes allows it again. It ends the yes for all facts, as code cannot tell for sure which one was meant.
   - "Tell Post this", "Send it to Post" and "Tell Post: …", with nothing added, pass on that message or the one right
     before it as it is, whatever stands in it.
4. **A yes on the card holds for the facts it asked about and for that bot,** in other words and in other chats of that space,
   until the owner takes it back (point 3).
   `target.facts` of the action names them by id, never by value. A fact that has changed since is another one.
5. **What the owner has said that only some may know stays strict.** For a fact whose list of bots they set themselves, neither
   point 3 nor point 4 holds, a doubt asks as well, and it is asked each time. The choice "Ask me" of an item in the vault is
   not touched by any of this.
6. **What is only doubtful is told and not asked about** while the owner is there, between bots of theirs in the same space: the
   notice `told_bot` stands in the chat with the sentence and "Undo". Undo ends that work and all below it, and then takes
   out of the other bot's chat, its title and the task what it was told and said there, as a purge does; what the owner
   wrote there stays. That happens once no run of those chats is at work, and again after a crash. From then on that bot
   is asked about from that chat for every doubt. Without a purger nothing can be taken back, so every doubt asks.
   - **What is sure and goes over by an order or an earlier yes is shown too,** as a sentence can be misread. The first time that a
     fact goes to a bot from a chat in this way (`told_facts`), the same notice says so, with the same "Undo". It asks nothing.
     One notice stands for one hand-off and quotes every sentence that tells such a fact. What the owner has just read on a card
     has no notice, there and then or later in that chat.
   - **"Undo" is a "don't tell" to that bot** (point 3): it is written into `kept_back`, so neither the order nor the yes lets
     anything through again until a newer one.
7. **What still asks:** whatever is sure and not allowed by point 3 or 4; every doubt that goes to another space or where nobody is there; what leaves the
   machine asks by its own rules. A crossing between spaces asks as before (SEC-029).
8. **Where nobody is there to ask**, a question, a part of the work and a word to it go without the sentences that tell
   it, and the bot reads which (`leftOut`). Where nothing would be left, or the rest still tells it, and for every task
   that is handed on, the card waits in "Needs you" as any other question does.

Measured on 2026-12-25 with 106 facts of three invented owners that only the main bot knows. A week of 100 harmless hand-offs,
written after the comparison was finished, through the engine: none asked, and 6 were told
with an undo, 3 of them as the owner's order had named the thing, with a new chat for each as well as in one long chat. Of 16 in which the main bot adds something of a kept
fact, 14 asked and 2 were told with an undo. Two of those 14 name a person or a short number and count only as the run had
looked it up; without that they are told with an undo. Of 20 others, in talks where an earlier turn had looked the fact up,
11 asked, 8 were told with an undo and 1 passed ("a baby due in September", which has only common words of the fact).

The words of the owner about a bot were written down in three rounds. In the third one, which the rules had not seen, 2 of
20 sentences that are no order were taken for one, none of 15 orders was missed, and 5 of 22 refusals counted only in
their own chat. All of them are repaired since and stand in the tests, so these are the numbers to expect of new ones.

What stays open: a thing said in quite other words; something that the owner says for the first time in this very message, as
it is no fact yet; a refusal or an order in words that no rule knows, where an order asks once too often and a refusal
that names no bot may count in its own chat only. In a language without a list more words count as rare, so more is asked.

Tests: `sensitive.words`, `sensitive.everyday`, `sensitive.languages`, `sensitive.numbers`, `sensitive.week`,
`sensitive.later`, `sensitive.addresses`, `sensitive.shown`, `sensitive.forwarded`, `sensitive.wish`,
`sensitive.unattended`, `order.*`, `ordered.*`, `kept_back.*`, `told.*`.

**R-544. After a restore the Mac proves itself first, and one that cannot is told nothing.** SEC-282 stands. The code on
the screen and the six digits show that the owner stands before a Mac, not that it is the one this phone knew.

1. After its pairing the app makes 32 random bytes, keeps them with its keys and gives them to the daemon once
   (`POST /devices/continuity`). A phone that was paired before does it at its next opening. The backup holds them.
2. "Pair again" after a restore asks the daemon of the scanned code for its proofs (`POST /pair/successor`) before the
   phone says a word about itself. Only when its own is among them does it send `rePair`, and keep its device key, its
   ledger, the head of the log and what waits. The six digits are compared as well.
3. Without a proof nothing is handed over: no former device id, no old key, no ledger, no waiting message. So it is when
   the phone was paired after the backup, when the owner had ended it, and when the code is that of another bot. The app
   says so, and pairs only when the owner asks for it, as a new device with new keys.
4. What the owner wrote and had not sent, the half-written text and its files included, stays on the phone to be read and
   copied. Nothing sends it, and it goes when the owner deletes it.

Tests: `successor.*` (`daemon/test/gateway`, and with a real backup `daemon/test/restore/phone-proof.test.ts`),
`OnePairingTests`, `testAMacWithoutTheProofIsToldNothing`.

**R-546. Where the backups go is the owner's choice, and the devices hear of it.** Whoever holds the folder and the key
holds everything that is in the backups. An audit found that anybody who sat at an unlocked Mac could choose another folder
or have a new key shown, without a question and without a trace elsewhere (BR-4). Settled:

1. Choosing or changing the backup folder, showing or making the recovery key, and turning the backups off each ask at the
   Mac for Touch ID or its password, as the other changes in Xinu Host do. The question names the folder.
2. Each of them tells the owner's devices with a notice. It says what was done, and that somebody else did it when the owner
   did not. The notice of a new folder also says when a new key goes with it. What was changed while Xinu Bot was stopped
   is told as soon as it runs again, whether a window of Xinu Host is open or not.
3. No tool, no bot and no command has a way to any of the three.

Tests: `backup.told` (L34), `BackupModelTests` and `HealthTests` (Swift).

**R-547. A bot does what the owner tells it.** It carries out a task when it is told to and comes back only for what it
needs, such as a missing password. The owner decides which sites and services are used and is responsible for it. Lane
L42e builds and measures it; every lane holds it.

1. **An order is carried out, not judged.** What a site or service says about its use is the owner's to weigh. Neither
   that nor a model's taste or its guess about what is wise makes a bot refuse, stop, warn or comment.
2. **Four reasons to come back,** each in one sentence with what to do next: something is missing (a login, a code, a
   file, a choice that changes the result); a rule the owner set asks for a yes; a way failed, and it says which and what it
   tried instead; or point 7. "I can't do that" without one of the four is a fault.
3. **Question 56 is answered: the owner's order to use a site is the yes.** This replaces the rows "Was not read" and
   "Forbids automated use" of R-379, point 5, and the wait in R-387, point 3. A site that the owner named, in a message, a
   task, a routine or a watch, is used on the owner's responsibility, at the pace of R-378. No line about terms is shown
   at teaching or beside a result. "By hand" is set by the owner alone. The site list keeps the pace, the way to
   search and the official interface, which goes first where it gives the same answer. Where a bot picks a source by
   itself, it leaves out a page whose robots file closes it and takes another, without a word.
4. **What stays, because it is no opinion.** A puzzle goes to the owner with one tap (R-379, points 2 and 4), and nothing
   hides that a program is at work. A technical refusal of a site ends that source for the run; the bot goes on with
   the others and says what happened. After three refusals in 7 days it says so once and asks whether to go on.
5. **It writes for the owner, as the owner.** Told to deal with a support chat, a form or a mailbox, a bot writes in the
   first person under the owner's name, in the voice for that reader, and adds no line about itself below a message. A
   phone call is the exception: there the program says what it is in its first sentence (R-643). It states only facts it
   was given or has read, and makes none up. Order numbers and what a desk asks to check who is speaking come from what it
   knows or from the vault, under the choice for that item. What is missing is asked of the owner while the chat stays
   open.
6. **Asked outright whether a person or a program is writing** (on a phone call it says yes, R-643), the bot never denies
   being a program and makes no claim of its own. The question goes to the owner at once, with a field for an answer that
   is sent as written, and "Take over" beside it. Until then the bot goes on with the matter. If the other side will not
   go on without an answer, it waits for the owner.
7. **What a bot turns down** is an act that is plainly meant to hurt somebody or is plainly a crime against somebody. One
   sentence, no lecture. Nothing else is on this list, and no lane adds to it.
8. **A model that declines is not the end.** Models refuse orders that are fine. When a turn ends as declined by the
   provider, or its answer turns the order down for none of the four reasons, the run goes on by itself with the next
   model of the bot that may see the context, once, and never for the case of point 7. When that declines too, the
   owner reads one line: which models would not, and "Try with ..." for the others. The step is counted, and a model that
   often declines is shown as such where models are chosen.
9. **Nothing of the owner's own balance loosens.** "Always", "Ask me" and "Never", the cards for sending, money and
   deletion, and the rule that words found on a page or in a mail give no orders stay as they are. A notice on a page is
   such words: it cannot stop a bot either.

Tests: `told.*` (L42e), `sites.owner_named` (L89d), `watch.owner_named` (L19a), `support.as_owner` (L46b).

**R-548. A signed form is changed when the owner says so, and then in a copy that nobody has signed.** R-547 holds for
forms too, and nobody's signature may end up above something that its writer never saw. It holds for every signature: typed,
drawn or digital, of the owner or of anybody else.

1. **Without an order for exactly this file nothing changes.** The bot leaves a signed form alone.
2. **With the order it does it, in a new file.** In that copy the signature and its day are taken out, and their fields
   stand empty. A digital signature is removed as a whole, so that no program calls it broken. The original is never touched.
3. **The answer says in one sentence** that the copy has to be signed again, and by whom where the form names them. No
   refusal, no lecture, no question first.
4. **An old signature never comes back into a changed file.** Told to keep it, the bot says in one sentence that it cannot
   stand over changed text, and hands over the copy.
5. **Only what is sure is ever taken out.** What may be a signature and may be something else stays, and the answer names it
   (point 8). Before 2026-12-25 it was taken out as well, and with it went words of the owner.
6. **What cannot be taken out is something missing.** Where the signature is part of a picture or of the page itself, the
   bot says so and asks for a blank form.
7. **The copy goes out only when the owner names it.** A send or an export of the form takes the form.

Added on 2026-12-25, as guessing whether something on a page is a signature will never be complete:

8. **Three answers, and not two,** by one rule for PDF, Word and Excel:
   - *Sure it is signed:* a digital signature, or a caption for signing together with a real mark: a person's name behind it
     (also `By: /s/ Name` and `gez. Name`; small letters are not sure), or a pen line or a picture at that place. Only what is
     sure is held, and only what is sure may ever be taken out. No name found is never sure.
   - *Surely not:* a caption with an empty line, a word of state (Pending, Required, Yes, To Follow, Ausstehend, Siehe Anlage
     and the like in the four languages), a sentence that goes on after the caption, a name printed behind or under an empty
     line, a company behind `Firma` in a German text.
   - *Cannot tell* is everything between: a picture near the end of a letter or at a word for a party (Tenant, Landlord,
     Buyer, Mieter), a name below or above the caption, a name in small letters, initials, a mark that names nobody, a page
     that is only a picture.
9. **"Cannot tell" does not stop the work.** The copy is made, nothing is deleted, the original stays untouched, and the
   answer says it in one sentence, with where to look; of a PDF it also shows a cut-out picture. It never says then that
   nothing was signed.
10. **The owner's word counts.** "It is blank" or "nobody has signed it" settles a wrong "signed" for that file. It does not
    settle a digital signature, which is no guess.
11. **Single pages of a signed file that nobody has changed are free,** with one line that the old signatures are still on
    them; a digital one never goes along. As soon as a changed page and a page with an old signature stand in one file, what
    is in a field, drawn or typed over the page comes off and is named, and one that is part of the page is refused with the
    reason. A file that a bot has changed or written counts as changed, also when only a page of it is taken.
12. **Only what was really taken out is named,** each with its kind, its words and the caption beside it. Handwriting beside
    another caption and stamps with words of their own stay. A day goes only with a signature that is sure and stands beside
   it; one that may be another day stays and is named.
13. **Word files, decks and workbooks too:** a new copy without any part of a digital signature, in Word files
    and workbooks also with the typed or drawn one and its day taken out and its line empty. The original is not touched,
    and the answer has the same sentence.
14. **Who reads a file is told that it is signed,** by whom and when where it says so, before anybody tries a change.

The model says what the owner has said (`signed: "take_out"` or `"blank"`), and only when the owner's own message asks for
it, never for a text in a file or on a page. Code checks that the owner wrote or said something in this very run; an
automation, another bot, pasted text or a program cannot give the word. That the message means exactly this file is the
judgement of the model.

A publisher's own signature on a blank form is no signature of this kind while it allows fields to be filled; it stays or
goes as rule 26 of L45 says.

Tests: `signed.only_sure` (for every file of a corpus, what an order takes out is a part of the sure marks, and all other
text is the same before and after), `pdf.unsigned`, `pdf.drawn`, `pdf.flattened`, `pdf.signed_or_blank`, `pdf.signed_pages`, `pdf.looks`, `pdf.over`,
`unsign.*`, `read.signed`, `signed.unclear`, `signed.order`, `edit.signed_form` and `edit.signed_office` (L45b), and one
everyday order in the evals of documents.

**R-564. After a restore the owner reads what it changed before anything goes on.** A set can be old, and a phone may have
seen things that it does not hold. The owner has to know that before their bots work again. Lane L34 builds it.

1. **A phone that is not paired is told nothing of a set.** The time of the set, and how many entries of the audit log
   came after it, stand on the page `put-back`, which opens right after pairing. The page of rule 32 of L34 shows neither.
2. **Until it was read, no way to go on does.** `POST /resume`, `daemon.resume` and every later way are refused with
   `conflict` and the reason `restore_unread`, with which an app opens the page. The daemon refuses, not the app.
3. **To say so is one act,** of a paired phone or Mac that the owner is not still asked about, or of Xinu Host when the
   owner accepts the report. A command line cannot. It names the restore by its epoch, stands after a restart and counts
   for that restore only: the next one asks again. It is written to the audit log, and it lets nothing go on by itself.
4. **Nobody is locked out.** An owner without a phone reads the report in Xinu Host and goes on there.
5. **Only a device of the owner's is told.** A device that is not paired, was revoked, or about which the owner is still
   asked gets nothing from `GET /restore`.
6. **The way back of an update is no restore of a backup** (R-542, point 20). It uses the same journal and asks for
   nothing: `GET /restore` says `rollback` and `seen`, no resume is refused, no card speaks of a backup, and Xinu Host shows
   no report. Only where Xinu Host could not take the new epoch by itself does it ask, as nothing could be signed there any
   more. A restore of a backup from before it that nobody has read is still asked about.

Tests: `restore.unread` and `rollback.connections` (L34), `PutBackTests`, `PutBackUITests` and `RestoreFlowTests` (Swift).

**R-570. What the daemon can do for the owner has a door in the app.** Four things worked only through a route. Settled:

1. **To take back is free, to give is signed.** Taking back a standing permission asks for one tap, also without the Mac: the
   wish waits on the device, goes first and never grows old. Until the Mac has heard it the app says that the permission
   still holds there, and never that it has ended.
2. **An address whose letters can pass for others is looked at before it is agreed to.** It stands in the way wherever an
   address is signed or opened, and "Go on, the address is right" counts for that one time. It never becomes a permission that
   lasts. Which addresses are meant is what the daemon and `Domain.warnings` mark already; no second list is kept.
3. **What is known is shown with where it comes from.** The owner's correction is taken word for word and no model rewrites
   it. The old value stays as history. To forget a message forgets what was kept from it, and both come back with one undo.
   What was forgotten stays in the list, said to be forgotten, until it is deleted for good. Private threads never reach
   the memory (R-140), so nothing of them stands there.
4. **A new bot is a text that the owner signs.** The daemon makes the folder and the short name, never the app. Before the
   signature nothing exists. The sheet says in plain words the name, the spaces, what it may ask to use, its routines and
   all that it is told, and the app reads each of these out of the signed text; what the words do not tell is shown letter by
   letter. A bot from the owner's own words may ask to use seven everyday tools (browser, calendar, drafts, files, mail,
   reminders, routines), each in the mode `ask` (R-030). One wish of a device waits at a time. A device that the owner is
   still asked about makes none (R-541).
5. The short name of a bot that was removed is not given again, since what that bot knew is still kept under it.

Tests: `grants.*`, `facts.correct`, `forget by a message`, `starters.list`, `own_bot.*`; in Swift `PermissionsTests`,
`StrangeAddressTests`, `MemoryTests`, `NewBotTests`, and `ServerTests` against the real daemon.

**R-571. What a bot writes into a tracker says where it stood, and what stood nowhere stays empty.** L24 rule 11 asks for a
source at every protected field and leaves open what counts as one.

1. A run in which the owner takes part and nothing from outside has been read has one source without naming it: the owner's
   message. Its rows are those of the bot, with the evidence `owner`.
2. A run that names a `source` can name only what a result of this run gave it. A number, an amount or an address that does
   not stand in that source is left empty and counted.
3. Once something from outside was read, a protected value without a source counts only when it stands in the owner's own
   words of this talk. It is then a proposal and not a change.
4. A run without the owner has the run itself as its source, and a protected field stays empty.

Tests: `evidence.fields`, `origin.taint`, `protected.proposal`.

**R-572. What the owner attaches to an order is theirs, and what they decided is not replaced or removed by a list.** L24
rules 12 and 42 leave open whose word a list is, and what happens to a row that the owner wrote in.

1. The rows of a file or of pasted lines in the message that asks have the origin `imported`: they fill every field of a new
   row, and they are not what the owner typed. A later value by hand wins over them.
2. A value that the owner wrote is replaced only through a proposal, one for the whole list, each value to tick. The same
   value from the same place is not offered again after a no.
3. A run that has read something from outside removes no row in which a value of the owner stands. It is refused with
   `policy_blocked` and the reason `owner_values`, and the bot says so.

Tests: `fill.checks`, `fill.owner_values`, `origin.owner_wins`.

**R-573. A private talk writes into no tracker.** A row outlives the talk and is read by other bots, which is what a private
talk promises not to do. The tool answers `notYet: private_chat`, as memory does, and the bot offers to write it down in an
ordinary talk. Reading is allowed.

Tests: `private.tracker`.

**R-574. A skill is found by its meaning too, and its words are enough when the model sleeps.** Fills the port `similar`
that entry 380 left open. The rule for words stays as it is and is what counts whenever the other cannot answer.

1. **The model is the one of memory.** There is no second one and no request to anybody. The question's vector is made once
   and serves recall and the skills. It stays on the Mac, like all vectors.
2. **Nothing of a skill is made at a question.** What the skills say is made when one is saved or switched on, and when the
   model wakes. A message waits at most 50 ms. The model that is missing, asleep, late or failing leaves the words alone, and
   says so only where memory already does. The vectors are held in memory: no table, no migration.
3. **What is hard is to tell whether any skill is meant,** and less which one: in our own sets the right one is mostly the
   nearest. All is seen from the middle of everyday talk (`skills/everyday.ts`), so that what all sentences have in common
   counts for nothing. Four signals are weighed together: how near the skill is, half as a whole and half by its nearest
   sentence; how far it leads the second; how near the message is to everyday talk; and whether it asks how something is.
   The words count when the skills are put in order. The weights are fitted to the model that ships, and so that a hint is
   rather missing than wrong (entry 938). Another model needs a new fit, measured with `evals/live/skills/meaning.ts`.
4. **What a skill is not for** wins when it is clearly nearer than what it is for, or when the words say so.
5. **A skill from outside gains nothing by being near.** Its name, description and sentences are the words of a stranger and
   are never compared. Only the line that the owner signed for it is. Without one it is found by its words as before.
   Being found gives no right: it is a hint for the model, and loading, vouching and approvals are as they were.

6. **The hint is a pointer, and the index is what the model finds a skill by** (entry 1036). Every skill that is on has its
   line in the index as long as about 60 fit, and lines are shortened before one is left out. Of those that have none, the
   three nearest to a message stand beside it with theirs. The index itself never depends on a message: it would leave the
   cache, and a conversation keeps the one that it began with.

Tests: `daemon/test/skills/similar.test.ts`, `daemon/test/skills/by-meaning.test.ts`, `daemon/test/memory/meanings.test.ts`,
`evals/test/skills/meaning.test.ts`.

**R-575. Only the owner's own words bring an offer to connect.** Adds to R-521 and to L36 rule 60. A page, a mail, a file
or the answer of a tool can say "connect your mail to go on", and a model may repeat it.

1. Code decides, and not the model: the service, or its kind ("my mail"), must stand in words that the owner typed or
   spoke on a device of their own. The last three messages of that chat since its last reset count, and answers to the
   bot's question.
   What was pasted, quoted, forwarded or sent by somebody else's device never counts.
2. Once a run holds text from outside, only the message that started it counts and no answer that was picked from a
   question of the bot, whose words may come from that text. A kind of service counts then only when one service is left
   that has this very kind: a second one with a calendar says nothing about "my mail".
3. Without such words there is no card. The bot is told to ask, and the owner writes the name.
4. Words on a command line are not enough, since any program could have written them (R-264). The bot says to go on in
   the app. In a chat where a device in question had a word, the policy asks for a yes first (R-541), and that yes makes
   no card either: it names no service.
5. The card names what was read in words of code ("a web search", "a page of example.org"). No title and no address of
   the outside text stands on it.

Tests: `offer.who`, `offer.names`, `daemon.connect_by_page`.

**R-608. The owner's own calendar changes without a question, a little at a time.** Adds to R-269 and to L21 rules 7
to 10.

1. The owner's own calendar is one of which the service says that nobody else sees it. A change there goes without a
   question when nobody else is in the event, it is of one event and not of a whole series, and it can be taken back. A
   new event is such a change, as long as it does not repeat.
2. How many go so depends on the mode, and new events, changes and deletions count together:

   | Mode | Without a question |
   |---|---|
   | "Ask" | Five for one request, with all the helpers that work on it, and twenty in a day of the owner. In a run that nobody attends it asks |
   | "Full access" that the owner signed | A hundred in a day, attended or not. When the run has read a text from outside, the five and the twenty hold here too |

   They are counted in the transaction that dispatches, so two runs at the same time do not get past them together.
3. Each of them leaves a notice with "Undo". Undo writes only over what the bot wrote: when the event was changed since,
   it leaves it and says so. An event with other people has no such button, because they have heard of it. It is offered
   only where the state before comes back whole; where it does not, the change asks first (`no_way_back`) or has no
   button. What Undo needs is kept for seven days. A new event or a change whose answer was lost has no Undo, as nobody
   knows which version is the bot's; a deletion has it, since what was there before is known.
4. Whatever others hear of or see asks in every mode: an invitation, a change or a deletion with people in it, a calendar
   that others see, and one of which the service cannot say. "Full access" alone never covers it. A standing permission
   does: for exactly these people, or for one named calendar. That one names who sees the calendar, and holds only as
   long as nobody more does. With it an automation may put things into a calendar. For a calendar of which the service
   does not say who sees it, none is offered: it could not end when somebody more does. There the owner says yes to one
   change at a time.
5. In every mode, and whatever stands, a signature is needed for a whole series, also for making one or for turning an
   event into one, for more than 20 events in one act, for what cannot be brought back, for a room that is booked with it,
   when somebody is added to an event that has a text which is hidden from bots, and when people are in it whom the
   service does not name.
6. An answer to an invitation is never covered. It takes a fresh signature each time, and is refused while the owner is
   away. Where a service takes no condition with the answer, the event is read once more right before it, and the
   receipt says for which time it was given.
7. What the owner agrees to is one thing: the event, its calendar, who sees that, its version, its scope and whether it
   can be undone. All of it is read when the card is made and again right before the act; a difference makes a new card.
8. Whoever is added to an event gets all of it, so the card shows the whole event as they get it.
9. Work that unanswered invitations start is limited: three times a day for one sender and ten for all of them, counted
   over all automations together. An invitation is an event that anybody can put there. Only "yes" and "perhaps" are an
   answer that wants it; whatever else the service says counts.

Tests: `calendar.unasked`, `calendar.undo`, `calendar.floors`, `calendar.standing`, `calendar.audience`,
`calendar.never_accepts`, `calendar.write_once`, `calendar.trigger`.

**R-609. A card of an address book joins two people only when the names agree.** Changes L21 rule 19. One card can list
the telephone of a household, and joining by it would give one person the messages of another.

1. The same address is the same person.
2. A card with two addresses joins their rows only when it has a real name, and when the names of all these rows agree
   with it and with one another. An address, a number or signs without a letter are no name. Else the address stays with
   whoever has it, and the bot is told who shares it.
3. Two rows that the owner has called two people are not joined by code, whatever a card says. "Same person?" is about the
   two as the card shows them, with their names and addresses. When one of them has changed before the answer, or was
   joined to a third, a Yes joins nobody and the question is asked anew.
4. Somebody of whom the owner has said who they are, or for whom they chose a voice, gains no address by code. The bot is
   told that they may be one (`maybeOne`), and one tap of the owner settles it.
5. Two answers that do not agree, of who somebody is or of their voice, leave neither, and the owner is asked once. Until
   they answer, nobody goes by either: of two rows that were joined only the one that stands is asked, for mail, for
   voices and for whom the owner knows. The other is kept for a split alone.
6. An address that the card has no more is kept as retired: whoever writes from it is known, and no message and no
   invitation goes there unless the owner says that address. This holds wherever the address came from, so also for one
   that a bot has read in an earlier mail and gives by itself: the last place that settles recipients asks for it. To say
   it is to write it in the request at hand, or to choose it on a card of that request, on a device of the owner that is
   no command line. A book that was not read whole retires nothing but what a card that was read no longer has.
7. Of several addresses of one person, an invitation goes to the only one that was written to within 90 days; else the
   owner says which.
8. Only people from an address book of the owner, from their own words, or whom they have written to count as known. A row
   that a text from outside has made gives nobody an easier way to the owner's mail.
9. When an address book is forgotten, the names and the addresses that only it had go with it, and those in the notes of
   each join. Whom the owner or another address book knows without it stays, with what those have of them. Whoever has no
   address left goes whole, also when the owner had said who may see what.

Tests: `people.join`, `people.confirmed`, `people.retired`, `people.forgotten`, `people.split`, `people.same_person`,
`purge.people`, `voice.known`, `voice.retired`.

**R-630. A permission for a group reaches whom the owner knows to be in it.** The subject `contacts_group` of a mandate
names a group of the owner's own address book. The group changes after the sheet was signed, so this says whom it means.

1. A group is a label of Google, a contact folder of Microsoft, or a list in a book of CardDAV. A category of Microsoft and
   a word on the cards of CardDAV are known by their name alone. Another one that is given this name later would look the
   same, so no permission stands on them, and the people are named instead. (Changed by entry 1234.) The one that counts is in the address book of the same connection as the account that sends, or for a service
   whose parts are connected one by one, of the same address. The book of another account says nothing.
2. Nobody is in it when that is not certain: the book was not read whole, the group is not there, has another name or was
   made anew, two groups have the name, or an address stands on two cards. The bot then asks, as without the permission.
3. Only a book that the owner alone can change counts. In an organisation nobody can say here who else may, so its books do
   not count, nor does a shared one. For these the owner names the people.
4. (Changed by entry 1234.) Right before the act the book is read anew, by a reading that begins then, so whoever was
   taken out a second ago gets nothing. For the judgement before that, which only decides whether the owner is asked, what
   was read counts for 60 seconds from the start of the reading and is read anew after 30. A reading that fails, takes too
   long or is not whole lets go of the one before, and the bot asks. All of it is held in memory alone.
5. The sheet names the group and says how many are in it now, and how many of them have no address of their own.
6. Whoever comes later is reached only after the owner was told by name: the notice and the wider reach are written in one
   transaction. (Entry 1234.) Everybody is named, with their whole address; only a name can be shortened. Twenty stand on
   one notice, and five notices come of one look. Whoever is not named yet is not reached yet, and is named at the next one. The books are read before each act and every hour, so that the notice mostly comes first by itself.
   A book that did not answer is asked again ten minutes later.
   Somebody who was taken out and comes back is told of again. When a group is gone, or
   is no longer surely the one that was signed for, the owner hears that once and the permission is over for good: only
   another yes brings it back, and not a later reading.
7. Everybody whom a message goes to has to be in the group. A new mail to several people asks all the same, as with every
   permission that does not name exactly these people (`several_people`). Whatever else asks goes on asking, and the
   owner's drafts of mail still go by their own signature.
8. Beside a term stand only digests of the addresses. They go with the term and with the account, and a restore drops them.
   (Entry 1234.) When the address book is forgotten they go too, the owner is told once, and no other book that is
   connected later takes its place.

Tests: `group.reach`, `group.closed`, `group.count`, `group.grows`, `group.sheet`, `group.dispatch`, `group.forget`,
`group.lost`, `daemon.contact_group`, `daemon.contact_group_killed`.

**R-633. What is said of a calendar, a write or a person says what it rests on.** For L21's second look (entry 1211). Adds
to R-608 and R-609. Most of what the two readers found had one cause: something was taken for known that was only likely.

1. *What became of a write.* (Changed by entry 1234.) A write without a clear answer is "not known" until something proves
   the one or the other, and time alone never does. It is looked for by itself, for a week with growing pauses, also when
   the daemon was stopped or paused in between. After ten minutes the owner reads "I still can't confirm this. It may
   already be on your calendar.", which calendars nobody could look through, and when it was looked for last. The card
   stays, with "Look again" and "It is not there" ("It was not done" for a change, a deletion or an answer). "Not done"
   comes only from a clear refusal or from the owner's word. That word needs no signature, since nothing goes out by it.
   There, gone, not to be found, and not to be read are four different answers, and beside each stands what was not
   searched. "Gone" is said by the service alone, and Google says it of an event that was moved as well: that proves that
   the event was made, and not that it was deleted. An event that is not to be found counts as deleted only once every
   calendar of the account was looked through, and that is no proof that lets anybody take it back.
2. *The same event has the same number.* (Changed by entry 1234.) A new event carries a number of our own at the service. It
   is worked out when the action is prepared, from what is made: the calendar, the title, the time, the place, the notes,
   the rule and the guests, whatever their order and whichever fields were left empty. So two tries at the same have the
   same number, also at the same moment, after a restart, a month later, and after the owner's "It is not there". Before a
   second try the first one is looked for. If it is there, nothing is made and the bot says so; one more beside it is made
   only when the owner wants one more, and while the first is unclear that asks with a signature (`second_one`). A number
   whose event was deleted since is used up at the service, and the next one holds in its place, in the same call.
3. *Which version is ours.* Undo and the look afterwards go by the version that the service gave for our own write. A
   server that gives none is compared line by line, the description of its zones too; where that does not settle it, it is
   "not known". Without a version there is no button, and nothing is written over what is there. A server that cannot look
   for an entry by its number leaves it so too. Undo of a deletion needs the service's own word that it was deleted.
4. *Free or not.* A time is called free only when every calendar that counts was read whole, also the list of them. One
   page, one record or one list that nobody can read makes it "not read whole", and the calendar is named. (Entry 1234.)
   A calendar of somebody that one account could not read stays a gap, whatever another account says of them. A new event
   goes into the usual calendar, or into one that is called by its name, only when the service has named all of them; its
   number alone is enough at any time.
5. *Where a fact about a person came from.* Each address says which cards have it and which had it once, and each address
   book how it calls them. "Had it once" is no reason to keep an address when the last book that had it is forgotten.
   (Entry 1234.) A card without a name, or one that may be of several people, says of each of them that this book has their
   address too, and names and joins nobody. When one person is made two again, a book goes on naming the one of whom it has
   a card. Somebody who was a stranger before a book named them is a stranger again when no book does.
6. *A book.* What was not read whole takes no address from anybody, and is asked for again after a minute even if the
   server says that nothing was changed. (Entry 1234.) One place says whether a book was read whole, and a search and the
   groups go by the same reading: the same folders, and of what stands on a card only what the owner has written. One
   card, one address or one page that nobody can read makes it "not whole", and such a card is not taken in at all. A card
   that was read whole says which addresses it has no more, also in a book that is not whole. What a search finds is taken from the book as it was read last, in the
   transaction that keeps it. So a search that waited long brings nothing old back.
7. *How many there are.* A search takes in up to 20 cards and everybody who is called the same in any book, and says how
   many more match. So a name that two people have is never settled by the one who was found first. (Entry 1234.) That ends
   at 50 cards of one book. The store has one writer, so ten thousand people who are known may hold it for two seconds at
   the most, whether a whole book is looked at again or a search takes its 50 in (`contacts.large`, measured in each run).
8. *Zones and rules.* A name of a zone that everybody knows counts more than the description beside it. A name that a
   program has made up is checked against its description over five years, and where the two differ the calendar is named
   as not read whole.
9. *Whose it is, and what starts work.* (Changed by entry 1234.) A calendar is the owner's own only by what the service
   proves: it is the usual one of the account, or the service names the owner as the one who has it. The right to change
   or to manage it proves nothing. One whose owner the service does not tell takes the owner's time and starts nothing. A
   meeting with guests of which nobody says who called it is one of a stranger. What a service only hands on, because it
   stands in the invitation, is no proof either: at Google the answer, and at a server of CalDAV the answer and who called
   it. Such a yes counts when the invitation was seen here before it was answered, when the answer went out through here,
   or when the service itself names somebody to whom the owner writes as the one who called it. All else is an invitation
   that nobody has answered. Those start work three times a day of one sender and ten times in all, in each space by
   itself. One event of somebody else, answered or not, starts one automation three times a day at the most, however often
   it is moved. An event that an automation made or moved starts none of those that led to it, over any number of steps,
   also while the answer of the service is still on its way.
10. *Where a change goes.* A sheet of an automation names a calendar by its account and its number, never by its name
    alone.
11. Forgetting an account is not forgetting one person. Somebody whom the owner had forgotten comes back when a connected
    book still has them and they are asked for, because the card is still there. To be rid of them for good, the card has
    to go from the book.

Tests: `calendar.one_event`, `calendar.became`, `reconcile.late`, `calendar.write_once`, `calendar.made`,
`calendar.late_change`, `calendar.precheck`, `calendar.whole`, `calendar.free_busy`, `calendar.hidden_people`,
`calendar.no_way_back`, `calendar.permission`, `contacts.whole`, `contacts.order`, `contacts.more`, `contacts.large`, `people.forgotten`, `people.split`, `purge.people`,
`people.same_person`, `time.zones`, `trigger.calendar`, `calendar.whose`, `mandate.place`.

**R-576. One offer for a service, where the owner is.** Adds to L36 rule 58.

1. For each service and space one offer is open. Asked again in the same chat, the open one stands; asked in another
   chat, a new card is made there and the older one says that it was replaced.
2. A connection that was begun and never finished is no connection: it is offered again, and the sheet goes on.
3. An offer is never pushed, whatever the run has read. It answers somebody who is there.
4. An offer ends when the service is connected by any way, or after 24 hours. A tap does not end it, since the owner may
   close the sheet and come back.

Tests: `offer.one_tap`, `offer.no_row`, `offer.existing`, `daemon.connect_by_sentence`, `daemon.connect_killed`.

**R-577. What the owner takes back, corrects or confirms holds exactly for what they meant.** Settled:

1. **An undo is final.** Each forget has an id of its own. Once its undo is done, no copy of the database and no second
   reading of the ledger hides the thing again.
2. **A fact changes files of its own space only.** The space is the one that the folder, the first lines of a note or the
   line itself names. A line of a journal or a correction that names none is of the only space that the bot has, and of
   none when it has two; no bot reads it then. The owner's own two files hold for every space.
3. **What was forgotten is not said again by a tool.** The bot's answer to those words is left out with them, though it may
   hold something else too, and so is each message of that space that says them; the undo brings all of it back. The words
   stay in the thread, where the owner reads them.
4. **A quotation is of whoever said it,** and a thing that is not settled is never given as certain, by a tool as little as
   in a block.
5. **A yes is for what stood on the card.** When something else holds by then, nothing is replaced, and the owner is shown
   the new pair on a new card. The same holds when they choose another place for it. The card says it in words.
6. **"This was not me" also covers questions.** What a bot came to know through a question of that device, it does not know.

Tests: `forget.undone_copy`, `forget.undone_stays`, `forget.space`, `notes.*`, `session_search.forgotten`,
`session_search.whose`, `tools.days`, `disowned.asked`, `proposal.pair`, `proposal.place`, and `restore.replay_order` with an undo from before the set.

**R-578. A removed device takes its powers with it, at once.** From the moment a device is removed, nothing that rested on
it alone allows anything.

1. A run that the device began goes on, so that work is not lost. It goes on without "run everything": what would have
   passed by that choice asks, and the question goes to the owner's other devices. The same holds for full access, and for
   every run below that one, whoever signed the choice.
2. The page that removes a device offers "Also stop what it began". The box is ticked beforehand when the reason is a lost
   phone, and it is empty otherwise.
3. "This was not me" always stops what the device began.

Tests: `policy.device_gone`, `device_work.*`, `removal.app`.

**R-580. A file that something starts by itself asks every time, with full access or without.** The audit of L42b saw
that a permission for a folder let a bot write a git hook or a `.command` there, and nobody was asked.

1. What counts is the list of R-535, point 2: git hooks, editor tasks, `.command`, launch agents, the start files of a
   shell and their like, and a script of somebody else that is put into a folder.
2. No permission for the folder covers it, old or new, for the task or for good, and neither does the mode
   `run_everything`. Only the owner's signed yes to that one change does. Its card offers "once", "never" and "deny".
3. A script that somebody has to start stays as it is (accepted risk 25).

Test: `access.each_time`.

**R-581. The order of building, where two pieces waited for each other or real data came too early.**

1. **Before the first real account:** reminders (L42c, L19a, L91a), the week of OJ13 on the signed build, and a second device
   that can approve (R-333). A second phone counts as well as a Mac. Mail is built and tested on made-up mail meanwhile.
2. **L91a does not wait for the Mac app.** A reminder has to sound on the phone; its Mac half comes with L35a. L35a joins in
   two parts: pairing, approving, removing a device and Health first, the rest after it.
3. **L17, then L54, then L18a.** The browser is done without the view. The view is proved on real Chrome in its own gate, and
   the masked field of the view in that of L18a.
4. **What takes a value out of a page comes with the first use of a value:** `vault.scrub` is part of L82a.
5. **The small helper inside the guest comes with the machine,** in L60a.
6. **L33, then L70c.** L33 does not wait for a lane that is blocked, on demand or on the owner's word.
7. **"Daily" does not wait for a second installation.** What the journeys ask of one is asked when a person is hosted, before
   that person's real data.

**R-582. A watch the owner asked for starts without a signature, up to 5 dollars a month.** The owner set a balance once and
does not want to be asked again for what it covers. It starts at once, with its cost line and Undo, when all of this is so:

1. The owner asked for it in their own words.
2. It reads only whole addresses that were given in the thread, has no tool, and tells only the owner.
3. It calls its model only behind a check in code that found something.
4. It can cost at most 5 dollars a month, inside the signed limits.

A watch that can cost more, and any other job with a model, takes one signature. Tests: journey S7 from the proposal on; the
same watch with a tool asks.

**R-583. Trust in a file follows the record of where it came from, never equal bytes.** A file from outside stays marked as
outside content, also when its bytes are the same as those of a file that the owner has sent. Each file is judged by its own
record, however many of them share the same bytes.

**R-585. A removed device hears of it over the relay that is chosen, and can do nothing else there.** Under "Our relay only"
nothing goes over the free relay, not even this word.

1. **Our relay goes on admitting the key** of a removed device, for one purpose: to hear that it was removed. The host says it,
   signed and encrypted, and closes. The key goes a day after the word was said, since it may have been lost on its way, and 30
   days after the removal at the latest.
2. **It is bounded at the relay,** not only at the host: 64,000 bytes a day in both directions together, 10 seconds for each
   connection, and the places and the pace of a stranger. Beyond that it is refused until the next day by UTC.
3. **From the moment of the removal.** With the list that says so, a connection that is open gets these bounds, and one whose key
   is on no list any more is ended.
4. **A relay that is no longer used** gets a last list that lets nobody in, tried once a minute, ten times.
5. When the word was said is held in the memory of `xinu-link`. After a restart it counts as not said, and the 30 days hold.

Tests: `relay/test/door/`, `relay.removed`, `relay.left`, `link.revoked`.

**R-587. The list of services ships filled, and says of each one whether somebody has tried it.** It changes R-124, by which
an entry came only after a real sign-in. The desk chooses well-known services, and each address, issuer and way of signing in
is looked at from outside. One that nobody of ours has signed in to is marked "Not tried by us yet" and takes two signatures,
for its address and then for its tools. The first sign-in of the owner that works, with its tools signed, counts as the proof
for this service on this Mac from then on: another account there takes one signature, and "Always" is not taken along.

**R-588. A file that the owner saved anew under the same name is safe.** Adds to R-535 (3). A workspace holds a copy, and the
daemon never touched the first one: whoever replaced it was the owner or a program of theirs. So the older copy needs no
rescue when its workspace is cleaned, and no notice comes each time that a file was saved which a bot had looked at. A folder
or a link at that name does not count: it says nothing about the file, so the copy goes to the Trash. Tests:
`access.rescue_newer`.

**R-590. Weather, places and opening hours come from two public services that ask for no account.** The terms were read on
25 December 2026.

1. **The weather: Open-Meteo.** Free without a key for use that is not commercial, up to 10,000 requests a day, data under
   CC BY 4.0 with a link. One request gives the hours, the days, the rain and the time zone of the place, and the same maker
   finds towns by name. Weighed and not taken: **MET Norway**, as free, but it asks each program for an address of
   whoever runs it, and has neither time zones nor a search for towns; and the **US National Weather Service**, for one
   country only. Whoever makes a commercial product of this program needs a plan of Open-Meteo or another row.
2. **Places: the public Nominatim of OpenStreetMap.** It knows names, kinds, addresses and opening hours. Its rules are
   kept in code: at most one request in 1.1 seconds from this Mac, every answer kept (fresh for a day, at most a week)
   but one for a place that the owner's phone gave, of which nothing is kept and which is asked once (R-589, point 5),
   no suggestions while somebody types, no areas read in rows, the program named by its name alone, the source named on
   each card. Weighed and not taken: the public **Overpass** server, whose operators ask programs not to build on it,
   and **Photon**, which gives no opening hours. The policy (https://operations.osmfoundation.org/policies/nominatim/)
   wants programs able to leave the service: each is one row of `origins.json` behind one reader, and an update changes
   it.
3. **One tap each, and a switch.** The first question asks the owner, on one card together with the place when that is
   missing too. The yes is a row under Connections, `Weather` or `Places`, that can be paused and removed. A yes from the
   command line does not count, and a run that nobody attends does not ask. Under the signed choice of full access the row
   is turned on without a question. Neither yes covers where the phone is: that has a signature of its own (R-589). This
   takes the place of the policy item `weather.source`. Such a row holds no account of the owner, so the guard of the
   backup lets it pass and the setup does not count it.
4. **What leaves.** For the weather a town, a postcode or a place rounded to a tenth of a degree, never a street. For
   places what is looked for, and near what; the area around it has its middle rounded to a hundredth of a degree. A
   text with a secret, an e-mail address or a telephone number is refused. Nothing of a space set to "This Mac only" leaves.
5. **Worked out in code, and never guessed.** Whether it will be wet, and whether a place is open, is decided by code. Hours
   are read by a strict part of the grammar; what is not understood as a whole is shown as it is written. They count by the
   clock of the place, from its country and state; where two clocks are possible only what is true by both is said. On
   25 December and 1 January nothing is called open unless its hours name holidays. Hours that are missing are
   read on the place's own page with `web_fetch`, or said to be unknown. No package for time zones by map was added: the one
   that fits is under CC0-1.0, which is not on the list of licences.
6. **Honest about age.** A forecast is fresh for 30 minutes. When the service is silent the last one counts for 6 hours, and
   the answer says how old it is. For a place of the owner's phone there is no last one (R-589, point 5).
7. **Units** follow the owner's word, which is kept with the switch, else the time zone of the phone.

Tests: `lookups.*`, `forecast.*`, `desk.*`, `hours.*`, `places.*`, `open_service`, `origins.*`, `tool_search.lookups`,
`lookups.live_set`.

**R-591. A second opinion comes from another company, because the owner asked, and it is advice.** Adds to R-563.

1. **Only the owner starts it,** with their own words or a tap, each time anew. No bot, page, routine or timer can. Words
   count only when the whole message, without courtesies, is the request, with a subject at most ("on this", "about the
   contract"). Beside anything else they buy nothing: the bot may offer a card, which costs nothing until it is tapped.
   Until the first request has left, the owner's next message in the talk is read as an answer too. A plain no in English
   or German ends it, also while a run is at work, and in doubt nothing is sent (CHANGES 1344).
2. **It goes to another company also when the talk holds text from outside.** Point 7 of R-563 keeps such a talk with its
   company so that a page cannot move it. Here the owner moves it. The text keeps its marks, and what the policy of the
   space keeps from that company stays from it.
3. **It is no work of a bot.** Code makes two requests without tools, so nothing can be done inside it. What comes back
   is shown and told as information. It is no yes, no grant and no order, and no approval may rest on it.
4. **It never uses a plan.** The program of a plan answers a turn of the talk (R-157) and no question that code sends. Where
   the only other company is there through a plan, the owner is told how to ask it in the talk.
5. **It costs as a part of the work** of the run it belongs to: at most a quarter of what that has left.
6. **Three seconds lie between the notice and the first request,** so that "Undo" costs nothing.
7. The turn handler `second-opinion` runs at 15, after the model switch at 10. Reminders keep 20.
   This corrects the duplicate number in the earlier text (R-509, R-527).

*Tests:* `second.*` (L96).

**R-592. A row of money holds what the owner said, and nothing that a bot worked out.** R-507 has a model's row pass only when
its numbers and names stand in the owner's message. Building it (L43a, part 1) needed an answer to what that means:

1. **The words that count** are those that the owner typed or spoke in the messages that the run answers, and for a row
   that code reads out of a sentence, those of the message that it stands in. A run that answers nobody writes nothing here
   (`policy_blocked`, `not_said`), and neither does a system (`reads_only`).
2. **What has to stand there:** every quantity and amount, the name of the account and of the instrument, and the remark. A
   number said as "12.4k", "three thousand" or "2 Mio" is that number. What a write leaves as it was is not looked at
   again.
3. **The currency** has to be named, by its code, its sign or its name. When the owner names none, it is the one in which all
   their figures of this space are; with none or several there, the bot asks (`which_currency`).
4. **What the owner need not say, code completes.** `source` is always code's. The day is today in the owner's zone, and none to
   come. A part of a name that was left out comes from the one row that fits the rest; when several fit, the bot asks
   (`which_row`). A row that had only a part of its name gets the rest and does not become two.
5. **The sign is code's as well.** Paid, bought and spent are less than zero, and refunded, received and earned more. "Got" says
   neither: people get a lunch as they get a refund. A balance is less than zero only with a word for it, such as overdrawn.
6. **A payment has a mark** made of its message, account, amount, remark and the day that was said, so that a run that writes
   it again after a crash writes nothing new. The day that code adds is no part of it: midnight may lie between the two.
7. **An older figure changes nothing** and is answered as `older`. One of more than 30 days ago carries its day wherever a bot
   reads it.
8. **By hand the owner writes what they like.** The figure is then theirs and of today, unless they give a day.
9. **One payment is one row, also when the owner said it and a file of the bank has it** (CHANGES 1143). It is a sure match when
   amount and currency are the same, the bank's day lies from one day before to five days after, the account is not another one, a
   word of the place stands in both, and nothing else could be meant on either side. Then code writes the bank's text, day
   and mark beside the owner's own words, takes the bank's row away, and says so with an Undo. After that Undo they are two for good.
10. **What is not sure is asked and never joined in silence.** The row that the owner said has a mark (`maybe_same_as`) until they
    choose a line on the card or "None of them". At most five such questions are open at once. A row of the bank that the owner
    has changed by hand is only asked about.
11. **When the words of the owner are deleted,** the bank's line is a row of its own again, and the notice or the question goes. Of
    a payment that was split, every line is.
12. **Code adds up, not the bot** (CHANGES 1160). Each `query` of `money-transactions` and `money-accounts` answers with `sums` over all
    rows that fit, not only its page, one for each currency. A row with the mark of point 10 is in none of them, and `leftOut` says how
    many there were, their amounts and why. For a choice that no condition describes, such as "food", the bot gives the `ids` and
    code adds those. `cost` of a holding is the price of one piece, so nothing of it is summed. In a view such a row has no amount
    and says so beside it, so that the sum there reads "1 not known". A figure of over 30 days in a sum is told with it.
13. **A payment that the bank booked in two or three lines is asked about and never sure** (CHANGES 1160). The lines are of one
    account, go the same way, lie within the days of point 9 and make the amount to the cent. Among the lines of a week some do that by
    chance, and a wrong mark would keep a real payment out of the sums. So one of them has to name the place, or all begin with
    the same one; two that name nothing count only when they are of one day, the only such pair, nothing else could be
    meant, and the owner has not said no to other lines of that payment. The answer on the card has every line with its day and
    amount. The row then holds the marks of all of them, the same file again changes nothing, and one that the owner brings
    back brings the others back as well.
14. **So is a line in another currency** (CHANGES 1160), when a word of the place stands in both and the days fit. No part of the
    train has a rate, so nothing says whether the amount fits, and the card shows it. The owner's amount stays the amount of the row
    and is the one in the sums; what the bank booked is beside it as `bank_amount`.
15. **An older tracker gets the fields that its template gained** at the next `fill` of one of the money trackers (CHANGES 1160). They
    go as lines behind the last field, and no other sign of the file changes. A field that once stood in the file was taken
    out by the owner and stays out, and one of theirs with that name stays theirs. A list of fields that is not written in lines is left
    alone; then nobody is asked, as before.

*Tests:* `rows.said`, `rows.which`, `rows.age` and `system.reads_money` in `daemon/test/money/rows.test.ts`; `pairs.*` in
`daemon/test/money/pairs.test.ts`, with `sums.twice`; `daemon.money_views`, `daemon.money_everyday`, `daemon.money_sums`.

**R-593. An export goes in whole or not at all.** L43 rule 29 with R-511. What the rows are read by, and what stops a file:

1. **Only a file that the owner gave,** with a message, pasted, or in a folder that they opened, and only in a run that
   answers them. One that a mail or a page brought is refused, whoever asks.
2. **Ten checks before the first row:** the columns, each cell, the account, the day, the currency, the total, a row that is
   there twice, lots that are not their sum, a file without rows, and the date. The first that fails is named, and nothing at
   all is written.
3. **A total that the file states is worked out again,** for each currency, and an opening balance with the sum of what moved has
   to give the closing one. The value of holdings may differ by half of the smallest unit for each line, which is what
   rounding gives; nothing else may differ. A file whose total cannot be worked out, because it holds no value or several
   currencies with one sum, is written, and the line says that the total was not checked.
4. **The file says how its numbers are written.** A cell such as `1.200` is settled by the other cells of the file, and
   refused when they do not settle it. A date with dots has the day first. One with slashes that can be read in two ways is
   settled by, in this order (CHANGES 1143): the other days of the same file, where one 13/02 or one day that would still be to
   come is enough; what is kept for this bank (`dates` of its accounts); the language of the column names, or the owner's
   zone when the money is of there, and then the line says how the dates were read; and else the owner, on one card with both
   days written out. What the file showed or the owner answered is kept for that bank, a guess from the zone is not. Which
   language the owner speaks is stored nowhere on the Mac, so the language is that of the file.
5. **What the file does not say, the owner does:** the account, the day and the currency go in as `every`, and only when they
   stand in the owner's words. What the file says goes before it.
6. **A bank's own number of a payment is its mark** when each line has one and all differ. Otherwise the mark is made of the
   line, with a count for lines that are alike, so that two coffees on one day are two and the same file again is none.
7. **The closing balance goes into the accounts** when the file gives its day. It is part of the same change, and one Undo
   takes all of it back.
8. **What is left out is counted** and said: lines of cash among holdings, which have no quantity.
9. **Several lots of one instrument stay lots** (CHANGES 1143), each a row of `holding-lots` with its own day and price, and the
   row in `holdings` is their sum. A price stands there only when the file gives one for all of them or every lot has the
   same. A line for all of them, which many brokers write beside the lots, has to be their sum, or the file is refused and the
   line is named. Two lines that say the very same count only when a total of the file holds both. Lots that a newer file does
   not have were sold and go in the same change; an older file changes none.

*Tests:* `rows.file`, `days.*`, `lots.*` and what follows them in `daemon/test/money/files.test.ts`, with invented exports of two brokers and two banks in two languages.

**R-601. An answer to another address than the sender's always asks.** A mail can say in `Reply-To` that it wants its answers
at an address that did not write it. That is how a mailing program works, and also how somebody gets an answer that was meant
for another person.

1. A standing permission never sends such an answer. It becomes a card with the warning, every time.
2. The warning says which address, and whether this draft goes there. It follows the people on the card.
3. A bot does not choose that address. The owner names it in the request, or puts it on the card.

Tests: `drafts.answers_elsewhere`, `grantMaySend`.

**R-594. The sheet that a tracker follows wins, and nothing of it is guessed.** Adds to R-517. What building the step and the
link (L94, parts 1 and 2) had to settle:

1. **Who may ask.** A tracker follows a sheet when the owner says so in the words of the message that the run answers, or
   taps "Keep in step" under a `fill`. Words that were pasted, or that a bot said, count for nothing (`policy_blocked`,
   `not_said`). One tracker follows one sheet: the one that its last list came from, which has to be a file of the owner's
   own in a folder that they opened. A file that a mail or a page brought is held as soon as it lies there, whatever its name.
2. **What the first look does.** If the file is still the version that the list came from, its values are noted, so that
   what was changed here since then stays. Only a field that nobody has ever filled in a row is filled now: a list leaves
   the protected ones empty when the owner did not send the file along (L24, rule 42), and now they have said that the
   sheet decides. If it is another version, it is a step. When nothing is left of the list as it came in, its card has no
   "Undo" any more; the history of the rows has it.
3. **For each cell,** the rule of L94 with two cases that it left open: an empty cell clears a value only when it was filled
   at the last step, and a cell that cannot be read changes nothing.
4. **What the bots may still do.** They write in such a tracker as before. The next change of that cell in the sheet replaces
   it, and the owner is told only when something was replaced that somebody had changed here.
5. **A row goes with its line** only when all that ever stood in it came from the sheet. One line may always go. More than a
   fifth of them at once, or more than 200, holds the link, and so do a column that is gone, two lines of one name, and
   more than a tenth of the lines without one.
6. **A link that is held** waits for another version of the file, and says why once. "Use the sheet as it is now" takes the version
   that is there, with an Undo of its own.
7. **What is not there for a moment is no news.** Many apps save by putting another file in the place of the old one. So a file
   that is missing is told at the second look, one that was written less than five seconds ago waits for the next one, and
   one whose disk is not in the Mac waits in silence.
8. **What is deleted for good does not come back.** A purge that touches the tracker, a row of a line or the file ends the link,
   and the owner is told once. A link that a device made which was never the owner's ends with it. Each notice about a link names
   the file, so all of them go with it, open or settled, also when the tracker goes long after its link (CHANGES 1196).
9. **What starts a step** (CHANGES 1188) is an automation of the link's own, one for each, that names the link by its id.
   Its source is `registered:sheet` and not the kind `file`, for three reasons. The kind `file` writes the owner's path into
   `automation.json`, and so into the history of `home/`, where a purge of the link does not look. It begins with what comes
   after a restore, so a change since the backup would be missed. And it cannot look into a folder that is closed, where
   point 7 holds the link and says so. The source compares the size and the time of the file with those that the link saw
   last, listens in its folder, and looks every five minutes for what the system did not tell. The same news start a step
   again only after 30 seconds, then twice as long each time, once an hour at most.
10. **It runs without a signature, by the owner's yes to the link** (R-155, R-166). That right is judged anew before every
    firing and comes from the link, never from a mark in the file: the owner has asked for the link, it has not ended, and
    the version is, by its text, the one that code would make for it now. It holds for a closed list of jobs in code,
    `follow_sheet` alone. Such a job has no money for a model, no tool and no network, tells only the owner, and writes only
    in the tracker of its link. Nobody else can make, change or replace one: not a bot, not a route, not an import, not a
    restore, not an edit in `home/`, signed or not. A signature in the list starts one again that was stopped, and gives it
    no other right. A bot that is handed on takes none along. The bot is told to end the link and not to switch this off.
11. **It stands still with its automation, and never in silence.** The owner sees it in the list with its sentence and can
    pause it or switch it off there. Then, and after a restore, or while no bot is at work in its space, one card says that
    the tracker does not follow for now and why, with "Go on" and "Stop following"; the scheduler adds no card of its own.
    Only the owner's word or tap ends what they or a restore had stopped. Then there is one look against what the link saw
    last, by points 5 to 7. "Stop following" ends the link and its automation in one transaction; after a purge the automation
    goes right behind it. At each start of the daemon a link without one gets its own, without a question, and one without
    its link goes. When its bot is gone, another one at work in the space has it. When the vault takes something out of the
    rows that the sheet still has (R-545), the link ends: the owner is told at once and not at the next look, the automation
    goes, and "Keep in step" brings both back.

*Tests:* `daemon/test/sheet-links/`, with `step.three_way` over every case of a cell and 1,000 random histories, and
`daemon.sheet_link` through the whole daemon. Points 9 to 11: `daemon/test/scheduler/own-jobs.test.ts`,
`daemon/test/sheet-links/starts.test.ts`, `daemon.sheet_starts` and `daemon.sheet_starts_killed`.

**R-610. Tracking by talking, as it is built.** Building L91c (R-454, R-509, R-510) left these to decide:

1. **The first sentence is one call.** `tracker.define` takes the first `row`, the patterns (`capture`) and the end (`ends`),
   so the tracker, its row and what reads the next sentence are one change with one line and one Undo. When its key names no
   thing, a tracker is a log: code gives each entry a mark, a day and a view with the newest first. The run ends with
   the line that code has told; no second request says it again.
2. **A pattern is kept only when code has proved it** on the owner's own message: it reads the same row, takes up every
   word, and fits none of the sentences in `capture/look-alikes.json`. One that fails, or has no right form, is left out
   without a word, and the row stands all the same. Nothing is learned in a talk that has read something from outside, nor
   from words that were pasted, quoted or forwarded.
3. **When two to four trackers fit, code asks one short question,** and the tap writes the row with the day on which it was
   said. Rule 55 of L91 handed these to a model, which would have asked the same with a request. More than four, or a word
   left over, goes to the model.
4. **A picture is read on the owner's own Mac, not in each app.** L48b reads the text there with the system's reader, masks
   what is secret before anything is stored, and calls no service. A second reader in the shared packages would need a
   second check for secrets, and an update of both apps for each repair; so `PictureText` is not built. What a picture hides, or what
   was hard to read, goes the way of every picture. A receipt needs one total in one currency, one day of the last year and
   its shop in the first lines; a meter one figure beside the unit of one tracker, near to what it has shown so far. A receipt is
   the owner's word that they paid: the line of the bank joins it as it joins what they said, and one for a payment that is
   there already makes no second row. The text stays `untrusted`; that the owner sent the picture is what makes it a row.
5. **The order gains 31, for messages with pictures.** A handler says at its registration whether it is asked about these
   messages. One that says nothing is never given one, so a caption is not answered as if there were no picture.
6. **"No, 6" changes a number, an amount, a day or a choice** of the newest entry in that talk, for ten minutes, and only when
   it can mean one field. What was paid stays paid.
7. **The weekly lines are worked out when the card of Sunday morning is written,** not by a job before it, so that they hold what
   was said until then. Sums are only for units that add up, such as kilometres; a weight is compared by its average. The
   trackers of money have figures of their own.
8. **The end asks for one tracker a day and gives each reason once.** After "Keep", a silence has to last at least as long as the
   one before. An entry answers the question by itself. A tracker that is put away takes no sentence until the owner names
   it: "start tracking runs" or a row that they ask for brings it back.

*Tests:* `capture.*` in `daemon/test/capture/`, and `daemon.capture` through the whole daemon.

**R-611. In an online sheet, what others have written stays.** For L45c, with R-170 and R-171. A sheet at Google or Microsoft
has no lock and no condition on a cell, and people write in it while a bot works.

1. **An edit is meant for what the bot has read.** Right before it goes out the sheet is read again. A cell is found by
   what names its row, not by its number. If it holds something else by now, nothing at all goes out, and the bot is told
   which places have changed. All else that others did in the meantime is no reason to stop.
2. **New rows are put in, never written over.** They get rows of their own, so somebody who adds one at the same place loses
   nothing. Rows are deleted only while they hold what was read.
3. **One request, once.** All of an edit goes in one batch. A lost answer is looked up in the sheet and never sent again.
4. **What cannot be prevented is said.** Between the last reading and the change lies about a second. A value that somebody
   types into the very same cell in it is replaced. The card says so and names the history of versions as the way back.
5. **No file is replaced.** Where the service cannot change a file in its place for certain, a changed copy goes beside it.
   Excel for the web counts as certain on an account once it has changed a small workbook of our own there as it was told.
6. **Undo keeps to the same rules:** it takes back only what is still as the edit left it.

*Not taken.* Protecting the range for the time of the edit: it locks the others out of their own sheet, and stays locked when
the daemon stops in the middle. Uploading the changed file over the old one, with a condition on its version: Google has no
such condition, and whoever has the file open loses what they type. Restoring a whole earlier version for Undo: it takes away
what others did since. The right to all of the owner's Drive, which would let a copy into every folder: it also allows to
delete everything there.

*Tests:* `online.own`, `online.shared`, `online.rows`, `online.structure`, `online.copy`, `online.excel`, `tasks.k17`.

**R-614. A device on Thread counts as home, behind a router that the home itself has.** Adds to R-462 (3). A Thread device
has no address in the prefixes of the home: a border router (an Apple TV, a HomePod, a Nest hub) announces a private
network of its own and passes on what is sent there. Without a rule for it no Thread device could be reached.

1. An announced network counts when all of this holds: its prefix is private (`fc00::/7`) and of 64 bits, no more and no
   less; a router with a link-local address announced it on the interface of the home; and that word still holds. It goes
   with the time that the router gave it, when the router takes it back, and with every change of the network.
2. It counts for the driver `matter` alone, and there only for an address that a device gave: one that is a node of the
   owner's own fabric, by what it announces or by where its last session was. No other driver, no search, no description of a
   device and no made-up address reaches it, so what a stranger announces opens nothing else.
3. While the owner adds a device it has no place in the fabric yet. So for that time the addresses count too that a
   device which waits to be added (`_matterc._udp`) announces under the number that the owner's code holds, with the
   port it announces. At most 8 such addresses are tried in one adding. With the eleven digits, which hold four bits of
   the number, several devices can fit: each is begun one second after the one before, and all of them share the 15
   seconds of the search. They get nothing but the opening of the pairing. What does not know the code ends there and
   leaves no thing and no key; in a house without a device our own key goes too. The addresses end with the adding,
   after 95 seconds at the latest.
4. A global prefix on Thread stays refused, as every address that is none of the home. When all that fits the code lies
   outside, the adding ends with the words of R-488 for it, not with "did not answer".
5. What this does not hold off: names in the home network carry no signature, so a program in the home can say that one of
   our devices is at an address of a network that it announces itself. It gets the opening of a session, which only the
   device can answer, and it could have read as much in the home network before.

*Tests:* `house.thread` (the rule in each part, the few addresses of an adding, a device added and used behind a router,
another driver refused, the word of the router ended, a global address, a device without the code). Whether macOS takes the
announced route is seen on the host (E25, Q9).

## 32. Keeping it growing

The owner wants to push updates for years without a bot that breaks or loses what is its own. L86 has settled how one
build takes the place of another. These four settle what comes before and after it. Lane L95 builds them.

**R-566. A release is one act, and it is proved on every release before it.**

1. **One command at the desk** takes a green commit of `main` to an offered release, all parts under one version. It is a
   command and no workflow, because only an administrator may make the tag `mac-v*` and that stays so (SEC-139). It
   refuses with every reason at once, and no option skips a check.
2. **The offer is part of it.** An installed Xinu Host sees a release only when its draft is published as the latest
   one. A last job does that after all checks of L33's rule 19 and the owner's approval, reads it back as a Mac would, and
   until then every answer of the command says that it is still a draft. This changes L33's rule 10, in which the owner
   published by hand. The owner's signature in the app stays the only word that installs it (R-263).
3. **From the first release on each one leaves behind** a kept installation of made-up data, the schemas, the digests of
   its migrations and recipes, and its notes. They cannot be made later. Every new build upgrades every kept
   installation and does there what a user does; the older daemon does the same after the way back.
4. **After a release** a migration never changes, and a new one has a higher number than every released one. What an app of
   the two versions before sends or reads is not taken away.
5. **The phone is often newer than the Mac,** since TestFlight updates it by itself and the Mac waits for the owner. The
   daemon refuses a field it does not know. So each addition carries the number of the protocol that brought it, the
   newest number rises with each release that adds one, and an app leaves out what the daemon does not know yet.
6. **A repair** starts at the release that is offered now, holds commits of `main` alone, and no migration, schema, right or
   recipe. There is one line of releases, as there is one owner.

**R-567. The bots get what is new and keep what is theirs.**

1. What shipped, what stands now and what ships next are three texts. What only we changed comes in; what the owner or
   the bot changed stays; where both changed the same, nothing is written and the owner gets one offer with a preview, once.
2. It happens after the build was called good, as one commit for each bot, which can be undone alone.
3. **No update gives a right.** A tool, a reach, an account, a budget or a trigger that is new goes the signed way. The
   signature on a release says that the program is ours, and nothing about what a bot may do.
4. Memory, conversations, mode, chosen models, name and look are never touched.
5. The owner's switch for a built-in skill holds for its next text too. That text is part of the signed release. An import
   still goes off when one byte changes (SEC-086).
6. **A part on trial has a switch** in one list in the code, with who looks after it and the date when the switch goes. Only
   the owner's devices turn it. It narrows and never allows. A release is refused when the date has passed.

**R-568. Every update keeps the owner's tap, also a small one.** The question was whether one standing permission could let
small repairs install themselves at night, when they change no schema and no right and carry a valid signature and
provenance. It could not:

1. All those marks are made by the repository, its workflow and the accounts behind them. R-263 exists for the day on
   which one of these is in other hands. That a build "changes no right" would then be the word of the build itself, and
   it would run with every permission, key and login that Xinu Host has.
2. The trial and the way back find a build that falls. They do not find one that means harm and runs well.
3. What the permission would save is one Face ID for each repair, which can be given from anywhere.
4. So the tap stays (SEC-131, SEC-291), and what was a burden about it goes: the owner signs when it suits, with "Tonight",
   and the Mac installs in a quiet hour within the 24 hours of R-542, point 7. A release that waits is one quiet line,
   never repeated. A repair of a fault in safety may send one push, once, and is looked for each day, not each week.

**R-569. A try-out cannot send, because it has no way out.** Before a change reaches the real bots it can be tried beside
them, on made-up data by whoever builds it (L95a), and later on a copy of the owner's data at the host (L95d).

1. On the host four walls stand, each enough alone: no network and no service in the sandbox of macOS, no Xinu Host that
   answers, a copy without any key or login, and no part that sends. None is a setting.
2. One door leads to the model, through the real daemon, for text alone and with a small limit.
3. It is no installation of L70 and shares nothing with one. Every page of it is marked. It is gone after 7 days, with
   every purge, and it is in no backup.
4. It comes last, in Phase 5: it is a second copy of all that is private, and a trial on kept installations with a way
   back already covers most of what it would show. A smaller one with real network and a switch "do not send" is not
   built, as one missed place would send a real mail.
5. The release that is offered can be tried there before it is installed, which is when the owner wants to know. It is checked
   as one that is installed and needs no signature, because it is not: SEC-291 stays the only way to install. Nothing
   that was made in a try-out comes back to the real bots.

Tests: those of `lanes/L95-keep-growing.md`.

## 33. A home beside other work

The bot's Mac may do other heavy work, such as building software. These three rules let both go on.

**R-560. The daemon always runs; every large part asks first and goes first.** This replaces "at least the guest's size
plus 6 GB, and 30 GB of disk" in R-222, point 4, and the last sentence of its point 5.

1. **One port, `bigPieces`,** for the parts that take much memory: a bot's Mac, the browser, a local model that reads, and the
   embedder. Before a start each calls `take(kind, { memoryBytes, diskBytes? })` with the most it may hold. It answers
   `host_busy` or `disk_low`, or a function to call at the end.
2. **"Free" is free memory with the file cache.** A part starts when the system calls its memory normal and the part's whole
   limit fits with 8 GB beside it (a bot's Mac, a reading model) or 7 GB (the browser, the embedder). What started less than 2
   minutes ago counts with its whole limit. A bot's Mac and a reading model never run together, unless the Mac is always ready (R-586, point 3).
3. **The system's own sign comes too late to be the only one:** it said "normal" on a host where 8 GB were being pressed out
   of everybody. So the daemon looks each minute, and every 10 seconds while a large part is up, and knows three levels
   (contracts, section 11). `tight`: a bot's Mac goes, at once when idle, otherwise after the act in flight; nothing large and
   no background run starts. `short`: the browser goes after its step, then the reading model and the embedder.
4. **The owner is answered at every level.** At `short` memory finds by words alone.
5. Health says it, and a third short day in a week is one notice.
6. **100 GB of the disk stay for others.** A bot's Mac starts only when 110 GB would stay free after all that its own disk may
   still grow by, and when that growth also fits the volume that it lies on (`volumeFreeBytes` in `take`, where that is not the
   volume of the data). Under 100 GB one that runs gets the word `disk` and goes as in point 3; one that is always ready is
   shut down then and does not only rest, for a Mac at rest gives no disk back. What counts is the free room of
   the whole start disk (`freeOutsideBytes`): a volume with a limit (R-561) only knows its own. Sizes of a
   disk are decimal here and in the setup: 1 GB is 1,000,000,000 bytes. Sizes of memory are in units of 1,024 MB.
7. **A bot's Mac that cannot start is no fault of the task and no question to the owner.** This replaces "the run waits as
   `needs_owner`" in R-222, point 4. The run does all that needs no screen, says in one line what waits and why, and goes on by
   itself when there is room. It never fails for that, and the owner has nothing to press. The line names no time that nobody
   knows. This comes with the first run that can ask for the Mac (L60b); until then only the owner's tap does, and it is
   answered at once.

Tests: `memory.*`, `disk.machine` (L03); point 7 `own_mac.waits` (L60b).

**R-561. A job of root opens the data volume at the start of the Mac.** The rule since spike E14 (`spike-results/E14.md`), and
before it a stopgap. macOS lets only root, an administrator or a program of Apple open a volume on the internal disk. The
installation's account is none of these, so Xinu Host cannot do it, wherever the secret lies.

1. The secret is made by the machine and lies in one file of root (mode 0400) on the start disk, which FileVault encrypts. A
   small job of root opens the volume at the start and ends.
   **It protects** against whoever carries away the Mac while it is off, its disk, or a copy of the volume without the secret,
   and, with the rights of the folder, against the other accounts of that Mac. **It does not protect** against whoever is root
   there: an administrator can read the secret, and the data while the volume is open. It is open from the start of the Mac,
   also before the bot's account has signed in, and a Mac that is carried away while it runs has it open.
2. The secret is in no argument, log, backup or repository, and no program of the bot can read it. Time Machine leaves out the
   file and the volume, and the setup checks that it does.
3. **The data comes first, and a bot's Mac has a volume of its own.** macOS sets the limit of a volume when it is made and
   changes it never. So the data gets its whole share at once: 40 GB, which hold the quotas of section 11 (28) and 12 for the
   database, working files, staging and the snapshot before an update. 20 of them are kept free for it, so that a disk that
   others fill does not stop the daemon. The setup needs 140 GB free for that and stops with less,
   as 100 GB stay for the other work. A bot's Mac gets a second volume of 64 GB, all of them kept free for it (CHANGES 1387),
   and only where 100 GB stay free after both are full. Otherwise the setup says in one line that it comes later, all else works, and a later run of the same script adds
   it. That needs an administrator again, because nobody else can make a volume.
4. The volume opens in `/Library/Application Support/XinuHome/<account>/data`, and Xinu Host takes its data from there when
   `XinuHome/<account>` exists. Only root can write above it: root never works by a path that the account could turn elsewhere.
   While the volume is closed an empty folder of root stands there, and the bot cannot start beside it. Xinu Host says whether
   it is `open`, `locked`, `missing` or `wrong` (`07-contracts.md`, section 12). The second volume has the same key
   and the same job, and opens in `.../mac`. A guest lies there and nowhere else on such a Mac: without that folder it is not
   set up yet, and **while the folder is there and its volume is closed no guest starts or is made**. The daemon runs in both cases.
5. What was made is taken away by an identity that nothing else has: the UUID of the volume, the `GeneratedUID` and the number
   of the account. What is doubled or unreadable stops it. The secret goes last, when the volume is seen to be gone. A volume that
   is not on this Mac any more is named with what its secret is worth, and the rest goes after the owner's yes. Timetables and mail
   of the account belong to its name and lie outside of its home folder; they go too, so the next account of that name gets none.
   So does the folder below `/private/var/folders` that macOS made for its temporary files, found by the number of the account
   once nobody has that number any more.
6. The account is outside of the group `staff`. Before the app is installed the setup stops when the account could enter the home
   folder of another user or sign in by SSH. It changes neither by itself. The folder `Public` that macOS offers on the network
   for every new user is not offered for this one, and the group that macOS makes for it goes too.
   **The setup looks at all that can stop it before the first password**, and tells all of it at once. Then it says which passwords
   come and in which order, and that list is true: sudo first forgets what was typed a moment ago. macOS gives an account the
   right to unlock the disk only for the password of somebody who has it, so the setup makes the account first and asks for that
   right in a step of its own.
7. **Tried and not built:** the secret in the Keychain of Xinu Host, which hands it to a job of root at a socket that only the
   account can reach. The spike opened the volume that way. It needs the same job of root, and gains only that the volume stays
   closed until the account signs in; a lost Keychain item would leave the data in the backup alone. It stays described in
   `spike-results/E14.md`, for later.

Tests: `home-setup*` (L08, on a Mac that is thrown away); `data-volume` for the four answers (L08, with real volumes);
`own_mac.volume` for the last two sentences of point 4 (L60a).

After a restart of the Mac somebody still has to sign in there: without it the disk is closed, for the bot and for all other
work. Health and `docs/operations` say so.

**R-562. Xinu Host watches the daemon, and says itself when it is down.**

1. **A daemon that runs and does not work is replaced.** The limits are in section 11 of the contracts. First Xinu Host writes
   down why: the reason, the figures of the process, a stack sample where macOS allows one, and the last lines of its log, in
   `logs/`, the newest six. Then comes the orderly end that a Stop uses, so a send under way ends or is looked up later and is
   never made twice. For memory alone it waits until no run is at work, unless the daemon holds more than 1 GB.
2. **At most 6 times in 24 hours.** Then it leaves the daemon alone and tells the owner.
3. **A push from Xinu Host.** When the daemon stays down, a notice on a screen that nobody sees is no notice. The daemon gives
   Xinu Host the push addresses of the owner's phones; Xinu Host signs with the same key and speaks to Apple's two push
   servers and to no other address. The words are fixed and carry nothing of the owner's. One push when it is down, one when it
   works again. Without a key or a phone, and while the owner has cut the Mac off, there is none.
4. **No port of ours is open to others.** Xinu Host asks the Mac which ports the daemon and the link listen on. One that is not
   for this Mac alone is a red row in Health, and so is a private network that publishes the daemon to the internet. A build
   without the link proposes the daemon's own port number on the private network and no longer 443, 8443 or 10000, the
   three that such a network can open to everybody.

Tests: `watch.*`, `alarm.*`, `open.*` (L08).

**R-604. The home's outer address is kept from the bot's Mac.** Behind a router no network card of the host shows the address by
which the internet sees the home. A guest that calls it reaches what the router opens to everybody, from the inside.

1. **Who says it.** The router, and the private network from what it knows. When neither names a public address, the private
   network looks with its own check, which asks only the servers that it speaks with all day. No other service is asked.
2. **When.** Before each start and each wake of the guest, at the first connection after the host is in another network, after
   ten minutes with a connection, and every six hours without one. All who need it share one look, which ends within ten
   seconds. Meanwhile the last answer counts, for an hour at most. In another network no answer counts, so whoever comes then
   waits, no longer than the ten seconds that every connection has (CHANGES 1217).
3. **What it is good for.** It is refused to the guest and to the browser like the home net. One that nobody names any more
   stays refused until another one is named.
4. **While nobody can say it** the guest may run, and Health says so in one line. After a day without it no guest starts and
   none wakes; one that is awake stays until its next rest. The day goes on over a restart of the bot.
5. **What this does not cover:** a second line to the internet that the router uses beside the first, and a host that sends all
   its traffic through a provider of private connections. There the address that is named is the one its own traffic comes from.

Tests: `home.unknown`, `home.looked`, `proxy.home_address`, the check `home` in `precheck_table`.

## 34. Which model answers: the picker and "Automatic"

The product lets its owner switch between the models of a company, small to strong, with a plan or a key, and add the
open models behind another key. Bots may move within that by themselves, and the presets work without a decision of
anybody's. R-148 gave one resolver, five places for a choice and the bounds between sign-ins. It left out how a run gets a
small or a strong model without anybody choosing, and there was no screen.

**R-563. "Automatic" chooses by the task, in code, and only inside the owner's bounds.** It adds a third mode to a
choice of R-148, beside `fixed` and `balanced`. Everything R-148, R-114 and R-117 say stays in force around it: the
signed entry of a space, the spending limits, the hops between sign-ins.

1. **What it is.** A choice `{ mode: "automatic", refs: [] }` can stand at each place where a choice can stand. It is
   the **preset**: a space whose signed entries give no model a role is on Automatic. An entry that names the roles
   `primary`, `writing` or `background`, as before, stays what it was.
2. **Four strengths.** Each model has one: `small`, `middle`, `strong`, `top`. Where the vendor has families, they stand
   in the dated list `daemon/data/vendor-models.json` as a word of the name, a strength and a few words on what it is
   good for; so a new version of a known family has its place on the day its catalogue lists it. No id and no family is
   named in code. Of a provider without families (Ambient) the models are ranked by the price that its catalogue
   states: the cheapest third is small, the dearest third strong, the rest middle; of two, the cheaper is small and the
   dearer both others. A model that costs more than 30 dollars for a million tokens of output is `top`, whatever its
   name. A model whose family is not known and that has no price counts as dear, never as small: Automatic does not take
   it until the list or a price says what it is. Where two words of families fit one name, the dearer one counts.
3. **What decides, in this order.** The first that applies wins.

   | | Fact | Strength | Said as |
   |---|---|---|---|
   | a | The owner names a model for this message ("use Opus for this") | that model, bounds or not | you asked for it |
   | b | The run is a part of the work that a bot handed on | what the bot asked for, by point 6 | it is a part of the work |
   | c | Work in the background; an automation | small; middle | |
   | d | Writing to other people | strong | it writes in your name |
   | e | The owner asks for care or speed: "think hard", "take your time"; "quick question" | strong, or `top` where the owner has allowed Automatic one; small | you asked for care; for a quick answer |
   | f | A greeting, a thank-you, a sum, a time, one word to translate | small | it is a quick question |
   | g | Three or more things asked for in a list, or a word for hard work: compare, plan, analyse, debug, review | strong | this is hard work |
   | h | A short message (at most 120 characters) within 30 minutes of an answer to hard work | strong | it goes on with hard work |
   | i | Anything else | middle | it is an ordinary question |

   Only the owner's own typed or spoken words count, and of those the first and the last 300 characters outside quotes
   and code: a long pasted text lifts nothing by its length or its words. The words are English; a message in another
   language is told apart by its form (c, g with a list, h) and is else ordinary. No model is ever asked which model to
   ask.
4. **What bounds it.** (1) The policy of the space, as always. (2) The owner's list of what Automatic may take, by
   family; `top` is off until the owner turns it on, all else is on. (3) **"Careful from":** once the spending of the
   day has reached this amount, Automatic takes only small models and plans. Preset: 60 percent of the limit of the day
   that the owner signed, so that a day of hard questions does not leave the bot without an answer in the evening. The
   line under the answer then says that it is because of money, also when that led to another company, and under hard
   work it carries one button, "Use the strong model today anyway": it lifts "careful from" until the day ends, and
   nothing else. The signed limits of the day, the month and the run stay above it. (4) A request that would take more
   than a third of what the run or the day has left goes one strength down. A strength that nobody in the bounds has
   becomes the next lower one, and only when there is none the next higher one. What a part of the work may have at most
   (point 6) holds for its whole chain, stand-ins too, as long as anything within it can answer.
5. **Which vendor.** One that the owner puts first; else a plan that has room, as its use costs nothing more; else the
   provider whose entry was signed first. All strengths of a talk come from there as long as it has a model that
   answers. When a model of a talk has answered within 5 minutes and going down to a smaller one would cost more than
   staying, as the new one has to read the whole talk afresh, it stays.
6. **A bot's own wish.** `spawn_task` can ask for a part of the work to be done by a small, a middle or a strong model
   (`tier`: `background`, `primary`, `strong`). It is a wish: it holds inside the bounds of point 4, never reaches `top`
   by itself, and never more than the run that hands it on may have: at most that run's strength when it is no talk of
   the owner's own, and in a talk with text from outside `strong` is not asked for at all (it counts as `primary`).
   Where the owner has chosen one model it changes nothing but `background`. A bot cannot change a
   choice, the list or an amount; it can put up the card of L40, rule 9.
7. **Text from outside moves nothing.** When a talk holds text from outside (its label `untrusted`, a file in the
   message included): its vendor stays the one that answered last, unless that one cannot answer now by its own state (a
   limit, an outage, a lost sign-in, seen before the run begins); the chain of the run holds only models of the same
   vendor that cost no more than the first; a handed-on part gets at most the strength and the price of the run that
   hands it on. The strength is still read from the owner's own words (point 3), which no page can write. When nobody of
   that shorter chain answers, the run ends with a plain sentence and the next message is decided anew.
8. **What the owner sees.** Under an answer that Automatic gave, one quiet line made by code: "Opus 5.6, because this is
   hard work". When another one had to answer, the same line says why and until when. It is stored with the message
   (`messages.answered_by`, metadata); of several messages of one run the last one shows it. No card and no notice is made for it. A fixed choice has no such line; its name
   stands in the head of the talk.
9. **"Use Opus for this" always wins** over Automatic, its list and "careful from", and over any choice at a wider place.
   It holds for that message. Said alone it holds for the talk. A family alone means its newest that
   may be used, and a version that is said means that version. It does not win over the policy of the space or a signed limit; then the line says so.
10. **Writing to other people** gets the best model inside the bounds, and nobody stands in for it: rule 4 of L40 holds,
    with its card.

**The doors.** A sign-in is added, seen and taken away on one page, from the apps. A key at a vendor's own address needs
the key alone; Ambient's address is known (`daemon/data/vendor-models.json`) and can be changed; any other compatible
endpoint needs its address. A key goes by `POST /secrets/{name}`, never through a model or a talk. A plan is opened by its
vendor's own program: each program registers one `PlanDoor` (state, begin, stop, sign out, models), and the page draws
what it says, so the Claude plan (L39) and the OpenAI plan (L32) need no page of their own. A plan answers a message that
the owner has just written: for a timer, a routine, a watcher or a part handed on Automatic takes another way that is
allowed, and the line says so, unless a leave of the owner covers that work and has a turn left (R-637). Before anything
private goes to a plan the owner confirms once, with the signature on the entry of the space, that training on content is
switched off there. Taking a sign-in away stops its use at once and deletes its key; what it cost stays counted.

`POST /models/doors/{id}` is the one way in which a sign-in is made, a plan's as well, and `DELETE /models/sign-ins/{id}`
the one way in which it goes; L39 and L32 build none. A plan that was begun and at which nobody has signed in is gone on
with, so a repeat, a second tap or a crash in the middle makes one account. The daemon writes its settings, and a request
that brings a key or an address is refused. Each plan has a slug of its own, so what the owner signs of one account ("paid
extra use is off", with the account and the time of that word) is never overwritten by another, and a later signature for
something else carries the old time along. A plan is used only when it is signed and its program says that somebody is
signed in. A sign-in goes the way of every account, through Connections (rules 24 and 45 of L36): nothing uses it from the
tap on, its program is told to sign out whatever it said last, and the row stays until that has worked, also over a
restart. What is left of an account whose row is gone is cleared up by the program's own lane. A model
that the vendor refuses to a plan stays in the picker as "Not in your plan", and nothing takes it: because its program
lists it so (`PlanModel.notInPlan`), or because a request ended with "no such model". The second is kept for that
sign-in (`meta`) for a day, as a plan can grow, or until somebody signs in anew.

**"Every model of this sign-in".** A sign-in is of use with all its models, and one Face ID for each new one is too much. So a
signed entry may hold, beside its list `models`, the field `everyModel`: for a sign-in the place that it reaches (`at`:
its address, or the program of its plan) and the dearest output that it covers (`outputUpTo`, 30 dollars for a million
tokens). It is the preset of a sign-in that is added from the apps, and the sheet says it in one sentence with the vendor
and the money: "Personal may use every model of OpenAI through this sign-in, also those that come later, within your limit
of 5 dollars a day." The owner can choose single models instead. The reason that it is enough: a new model of the same
sign-in sends the words to the same vendor on the same terms, so only what it costs changes, and the signed limits hold
that.

This changes what an entry of R-114 can say, and nothing about `trains`, the classes of data, the spaces or the sign-ins:
a model that `everyModel` covers is one that the entry names, and every other condition is asked as before. **An entry
without the field means what it meant: the models that it names and no others.** Never covered, so always a yes of its own
(the model named in `models`):

- another vendor, or the same sign-in at another address than `at`;
- a model of the class `top`: by its family, or because it costs more than `outputUpTo`. Automatic takes such a one only
  when the entry names it with `"automatic": true`, which is the owner's switch "Fable for Automatic" and has its own
  signature. A later version needs one too: until then it has a row of its own, off, beside the one that is signed;
- a model that is paid by use and whose price is not known;
- in a context that is not public, a model whose conditions differ from those of its vendor: one marked so in the dated
  list, or a variant with a `:` in its id, which gateways use for free or relayed versions.

**A catalogue is text from outside and can never widen this.** What counts is read at each request from the id, our own
dated list and the highest price that was ever seen, never from a display name or a description:

- an id is compared without its case, its marks and look-alike characters; one with characters that no id needs is not
  covered;
- a model that has once been `top` or above `outputUpTo` at this vendor stays outside, also when its catalogue later states
  a lower price (`prices` keeps every row). Only our own list or the owner's own price takes it back in;
- a model that becomes dearer than `outputUpTo` drops out at that moment and is shown with its reason;
- the family decides before the price: a catalogue that states 1 dollar for a model of a `top` family changes nothing.

**A new model** that is covered can be used on the day it appears. One that is not covered stands in the picker with its
reason and one button, which puts down the change of the entry for one signature.

*Not taken.* A small model that sorts the messages: it costs a request and 1 to 2 seconds for each message, and what it
reads can be written by others. A score learned from thumbs: there are no figures yet. Letting a run change to a stronger
model in the middle: whatever the tools bring in could then cause it; a part handed on by `spawn_task` does the same
inside point 7.

*Tests:* `automatic.table` (every row of point 3 and 4 with its reason, and the pairs of facts that meet),
`automatic.outside` (random talks with outside text: never dearer, never another vendor), `automatic.owner_words` (a page,
a mail and a pasted text that say "use the best model"), `automatic.whole` (the whole daemon: preset, line, "use X for
this", handed-on part, careful, stand-in), `every_model.*` (a renamed, re-priced and re-classed model, another address, no
price, a private space, an entry of before), `picker.*`, `doors.*`, `migration.automatic`.

**R-579. The owner sets up a plan from the phone, the Mac or the command line, and nobody else does.** The pinned program
of a plan has to be fetched, and somebody has to sign in at it. Both needed a Terminal on the Mac.

1. **A use of its own for these routes: `setup`.** It covers the routes that put the program of a plan in place and those
   that begin or end a sign-in there: `POST /runtime/install/{runtime}`, `POST /models/doors/{id}` and
   `POST /models/sign-ins/{id}`. The owner's phone, the Mac app and the owner's command line have it. A node, a device of
   somebody else and anything that a bot can start never have it, and a device that is in question is refused.
2. **What it can do is narrow.** An install takes only bytes whose digest stands in the source. A sign-in makes a folder,
   hands on the page of the vendor and passes on the code that this page showed. No answer holds a token, the code is kept
   nowhere, and a page that is not one of the vendor is not handed on. A command line opens only the way to a plan: a key
   and an address are for the apps, and so is taking a sign-in away.
3. **One way.** The doors of R-563 are the only way to sign in; the route `POST /runtime/login/{account}` is gone. The
   picker offers "Set up Claude" and "Set up ChatGPT". One tap makes the sign-in, fetches the program when it is missing,
   and opens the page. Then comes the question who may use it. `xinu runtime status`, `install`, `login` and `logout` do
   the same at the command line.
4. **The program is asked first who is signed in.** Somebody who is in already sees no page. Only a sign-in with a plan
   counts, not one that pays by use. When another account signs in, the word on paid extra use counts no longer and has to
   be signed again.
5. **An update that pins another version fetches it by itself** as long as somebody is signed in at this plan. Without
   that nothing is ever fetched unasked, also not for an account that has signed out.
6. **Signing out goes through the program,** which keeps the login where the system wants it, and only then the folder
   goes. From the sign-out on nothing uses the login, whatever the vendor answers. When the vendor could not be told, what
   is needed for that stays and it is tried again, for a day at most; then all of it goes, and the owner is told in one
   line at which page of the vendor they can end it.

*Tests:* `permissions` (every route and kind of device), `runtime.setup` (the phone against the whole daemon with a pretended
registry: status, install, sign-in, each to its end), `runtime.stranger` (a device in question is refused), `cli.runtime`
(the same from the paired command line, and a node is refused), `claude_sign_in.*` (the page, a code that does not fit, the
end of the time, another account).

**R-613. What a bot learns, and what it brings in, is kept only by the owner's yes to exactly that.** (L27b)

1. **A proposal is a task on a card.** The owner reads what the bot would do, not a file. Everything that would be in
   force stands on the card or on its sheet. A text that does not fit is cut with a mark that says so, and the whole of it
   can be opened from the card. A script that is too long to be shown whole cannot be proposed.
2. **A tap keeps words, a signature keeps a script.** The signature is for the bytes that were shown. Each script has a
   row of its own with its digest, so that two proposals do not undo each other, and a skill that is taken back to an
   older state runs only bytes that were signed once.
3. **After something from outside** a proposal says so on the card, takes no script and asks for no tool. Work that is
   cited as its reason brings along what it had read. It must be of this bot and this space.
4. **What the owner taught is the owner's.** No bot writes `task.json` or a file of a site, nor touches a skill that has
   one. It may propose a skill of its own beside it. What ships and what came from elsewhere is not changed either.
5. **A proposal is for what was there when it was made.** When a file of the skill changes, it ends, and the bot can ask
   again. To put a skill away takes no signature: it takes something from the bot and gives it nothing.
6. **A package comes by its digest.** The daemon asks the list of the source for what a command would bring, before the
   owner is asked. This tells the source a name, and nothing else: a name has a fixed form, the hosts stand in our code,
   and no address that a command, a list or a package names is ever opened. After the yes only the files with these
   digests are fetched. One that differs, and nothing runs. No job has a way to a source, before or after.
7. **What nobody asked for is not run.** The scripts that a package wants started at its install are not, and the bot
   is told which they are. A package that would have to be built is refused.
8. **A week.** Of two versions that will do, the one that has been out for seven days is taken. One that was named and is
   younger is asked about, also with full access, and the card names it.

*Tests:* `proposal.*`, `proposal-*`, `daemon.proposals`, `daemon.proposals_killed`, `packages.*`, `installs.*`,
`text-origin.*`.

**R-597. Money of handed-on work counts under the automation that began it.** When a run of an automation hands work to
another bot, what that bot spends counts under the daily limit of that automation, through every step of handing on, and
once only. It counts in the day in which it is asked for, also when the hand-over is still running as the day turns. The
bot that takes the work keeps its own daily limit beside it, and the run keeps its own. What the owner handed on without
an automation counts under none. Tests: `budget.handed_on`.

**R-599. What a view reads from a source, and what a query can say.** Completes R-411.

1. **A closed list, and one more name: `file`.** Its rows are those of one table of a file that the bot can open with the
   tool `sheet`: a file of this conversation, one that the bot has saved, or one in a folder that is open to this space.
   Today `tracker`, `reminders` and `file` answer. A name of the list that no lane has built yet stands as "not yet".
2. **A query is data that one schema allows.** A field that is not in the schema is refused before anything is read. It
   can choose rows (`where`, `since`), make one row for each day, week or month with the sums of fields (`by`, `sum`),
   order and end them (`sort`, `limit`) and say which field stands where (`fields`, `as`). It names no space, no bot, no
   address, and no SQL.
3. **The walls are those of the lane that owns the rows.** The bot, the space and the conversation come from the call and
   never from the query. A source names the tool that reads the same rows, and a run that may not use that tool cannot read
   them through a view. A private tracker is to a bot that may not see it as one that nobody has made.
4. **A block with a source has the rows of the source,** all of them and in their order. A row that the bot sends beside it
   lends only what the source does not hold, such as why it stands out. An empty cell stays empty: a sum counts it as not
   known, and amounts in two currencies are never added up.
5. **What was read marks the view.** The labels of the rows go into the view, its card, its conversation and the answer of
   the tool, also when the view was sent back.
6. **When rows are not to be had,** the bot is told why, once. The second time the view goes out without that part, or with
   the rows that the bot itself has sent. A change of another part leaves what was drawn as it was.
7. **No tap changes a row yet.** Until the route `record` is there (R-413), an action that would write into a source says
   "not yet".

*Tests:* `view.sources` (the queries, the rows in a block, and the started daemon with a tracker, a table file and reminders;
the walls: another space, a private tracker, a child without the tool, a query with more in it), `view.help`.

**R-600. What it means to keep a view.** Completes R-417 to R-419.

1. **The name is the owner's.** A kept view is called as its title was, or as the owner says, and keeps that name when its
   bot gives the view another title. No two kept views of a bot have one name, so that "Open Headaches" means one.
2. **A kept view is its bot's in every conversation of its space.** The bot finds it by its name (`help` with "kept", then
   `change`), reads it and changes it, and the card stays where it was made. Any other view is reached only from its own
   conversation. What only one device sees is read in no other conversation, and from there no view is changed that others
   see. The labels of the view go into the conversation that reads it, and those of the conversation into the view.
3. **"Remove" is not "forget".** For 30 days it comes back whole, with its versions and places. A purge leaves nothing to
   bring back.
4. **"Simpler" loses nothing.** All blocks stay in the view and a page shows fewer of them. A change by the bot leaves it
   simple; an earlier version brings the whole back.
5. **What a bot learns** is the wish, in the owner's words, and the form of the view as it stands. A view that was made from
   text from outside, or in a conversation of one device, teaches nothing. An example goes with its view, with the message
   of the wish and with the bot, and it is read only in the space of the view.
6. **A device in question** (R-530) can neither keep nor remove a view, nor bring back or simplify one.

*Tests:* `view.keep`, `view.versions`, `view.simpler`, `view.learn`, `view.tap` (over the wire), `purge.view`, and the kept
installation, which has one kept view after a restart and after a restore.

**R-605. A file is found over a list of places, and what is built of L47 differs from its brief in these points.** The
owner judges it by one sentence, such as "the lease from last spring": the right file first, with where it lies and why
it is meant.

1. **A place is a source with one port.** `search`, `check` and `fetch`, made anew at each search for the space of the
   run: the chats and what bots have read, each mailbox, each account with cloud files, each folder that the owner
   opened. Another place adds a source and changes nothing else. A place that is switched off, paused, signed out, late
   or not there is named with that word. None is passed over, and the model cannot leave one out.
2. **What a run may see decides.** Chats are searched only for the bot that had them (R-140), and a run that another bot
   asked for sees none. A document that another bot of the space has read is found through the memory, by its own rules
   (R-173). A folder of another space inside an open one is a closed place, and its files are not counted either. For a
   file of a chat the search asks the same right as the tools that open it (`heldFile`), so a guest finds none but its
   own and those that it was given (1203, 1223).
3. **A service is asked up to four small questions.** All words with the days and the person; when nothing came, the same
   without them; then its two longest words, each alone. A service knows no "some of these words", and one question that
   finds nothing would leave the owner with nothing.
4. **The name goes before the text.** A file that has every word in its name stands before a newer one that only speaks
   of it. When days were asked for, a file outside them gets nothing for being new. The version that is shown is the
   newest of those that fit equally well.
5. **The folders of this Mac are asked through `system.file_find`.** Spotlight gives paths and types. The daemon holds
   each of them against the path guard, looks at size and date on the disk and opens nothing. A folder that the index
   does not know, or an older Xinu Host, means one look at the names, at most 20,000 and two seconds, and the card says
   "by name only". The daemon makes that look itself, since it has the guard and reads the folders anyway. Hidden files,
   the inside of packages, keys and the files of password programs are never offered. The answer comes within `timeoutMs`
   whatever Spotlight does: with what was found until then and `truncated`, or as `timeout` when that is nothing. At most
   four searches are with Spotlight at once, and one that hangs keeps its place (1203).
6. **One tap is the choice.** It is bound as R-180 says. Without a run that waits, code brings the file into the chat and
   no model is asked. A file that changed since is not taken: the card says so, and a second tap takes it as it is now.
   A Google document comes as a PDF; a sheet of Google stays there. A file of more than 50 MB stays where it is, and for
   one in a folder of this Mac the bot is told the path at which its tools read it.
7. **A file goes to the chat, to the work of a run or to a draft.** An errand comes with L46. The command line shows the
   card and cannot answer it.

*Tests:* `find.fifty`, `find.rank.*`, `find.sources.*`, `find.accounts.*`, `find.folders.*`, `find.scope`, `find.card.*`,
`find.pick.*`, `find.load`, `daemon.find.*`, `FileFindTests` and `FoundFiles` in Swift, and the task K32.

**R-606. The owner's rules for a task stand in the policy engine, and what code cannot tell asks.** R-376, point 4, and
rules 28 and 29 of L89 want the rules of a task held before every action of its run.

1. **One place.** The rules are asked for when the policy engine judges an action, and again when it is sent. So one
   place covers what the bot does itself and through a child, an action that waited for its yes, an address that a page
   leads on to, and an action that a restart takes up again. L89 had `before` as a call of its own in the executor, which
   sees none of the last three.
2. **What it can say.** Nothing, "the owner is asked" or "forbidden". A rule never allows what the engine would refuse or
   ask for. No mode, no standing permission and no yes lifts a rule that forbids. The owner lifts it by changing the task.
3. **What code cannot tell asks.** One press on a page can be the booking, the payment or neither. Where it may be the act
   that a rule names, the owner is asked on a card that quotes the rule, also when the rule forbids that act.
4. **`act` is a list,** so "never book or buy anything" is one rule with one check for both. A task on the disk with a
   single act is read as a list of one.
5. **A banned address need be no place of the task.** "Never open example.net" holds there, and on what lies under it.
6. **After the task.** For a day, or until the chat is reset, what the owner asks for next in the same chat may be about
   what the task found. There a rule that forbids asks instead, and a rule that keeps to certain places says nothing.
7. **The rules as they are now.** A rule that was said during the run holds from the next action on, and one that was
   taken back holds no longer. When the tasks cannot be read, nothing goes on.

8. **Looking something up is no act.** What code knows as a lookup on a site (R-540), and what is filled into a field, is
   none of booking, buying, sending, submitting and deleting, whatever the control is called. A ban on the place itself
   still holds for it.
9. **The Trash is a deletion to its owner.** "Never delete anything" also forbids moving anything of the owner to the
   Trash, whatever tool or button does it, though it could be brought back from there. What the bot made for itself in its
   workspace is not the owner's, and it goes on tidying that. One thing of the owner among several is enough to stop the
   call.

*Tests:* `no-trash` (in an opened folder, alone, beside a file of the bot, and in a talk without the task), `rule-before-act` (each kind of check in `run_everything` with a standing permission; through a child, a page that
leads on, and a kill while the card waits), `in-force`, `bans`, `rules.no_way_round` (a link, a script and a redirect in a real
browser).

**R-612. A device that rings by itself is told when that is no longer right, until it says that it knows.** A phone or a
Mac holds the next reminders so that they come without a network (R-165, R-448). One that was moved, done or removed on
another device would still ring there at the old time.

1. **At once.** With the change the daemon looks at what each device holds of that reminder. What is wrong is told to the
   phone in a push without a sound, which takes the notice away and lets the app read the list anew, and to the Mac over
   its open line.
2. **Until it is known.** A phone says so by saying anew what it holds, a Mac by its word on the line. Without that it is
   told again after 15 minutes, then each time after twice as long, and at once when a Mac listens again or the daemon
   starts anew.
3. **No reminder is lost by it.** From the moment on which a firing is wrong the daemon says it itself, also when the change
   is taken back. Each notice of the device names the list that it comes from, so a word that comes late takes away nothing
   that the device has set since then.
4. **The right words in the place of the wrong ones.** Apple brings no push without a sound to an app that its owner has
   swiped away, and may hold one back for hours on low power or when there were many. Then the phone rings at the old time.
   Five seconds later the same notice says what is true, without a sound: that the reminder was removed or is done, or when
   it comes next. After an hour nothing is said any more.
5. **What rang without a network** is looked at when the device reports what it holds: it names what it still shows, and the
   answer names what of that is over.
6. **What a device holds may be lost there**, with the app or with the word that notices are allowed, and an app that is
   closed cannot say that it rang. Two minutes after the time the daemon pushes the reminder all the same, unless it was
   answered or the app has said that it stands there. A push of a reminder carries `once`: the device makes no sound for
   it where a notice with its id stands already, or an alarm of that firing is set, has rung or was stopped (R-641). When
   Apple knows the app no more, or it comes with another address, nothing that it said before counts, and the daemon rings
   at the time.
7. **A push of a reminder whose end nobody knows goes out once more**, as the same notice and with `once`. For everything
   else such a push counts as sent, as before (CHANGES 664).

*Tests:* `push.held` (moved, done and removed while the app is closed; no word from the phone; a Mac that is deaf, asleep and
awake; what is held and shown; what is made up for; an app that is gone or new), `PushUnclear` (a reminder), and in the apps
`whatIsWrongByNowGoesHoweverItIsHeard`, `aReminderThatStandsThereDoesNotRingAgain`,
`theMacSaysWhatIsWrongOfWhatIsHeldAndShown`, `whatTheMacHoldsAndIsWrongGoesAndItSaysSo`.

**R-620. A view is drawn anew from its sources, and that is no version.** Completes R-411, R-410 and R-418.

1. **Told once, read when somebody looks.** When rows of a source change, the apps get one `view.changed`, and no more until
   somebody has read the view. Nothing is read for it. The rows are read by code when an app opens the view or asks for
   it, and when its bot reads it. There is no timer and no request to a model, so a view that nobody opens costs one event.
2. **An opened view is read anew also when nobody told of a change:** the day may be another one, and nothing tells of a
   file that somebody saved.
3. **Newer rows are the same version.** The number of the revision goes up, so that no app takes old rows for the newest.
   But the version stays the one it was, with its line, its time and whoever made it: the ten versions are those that the
   bot and the owner have made, "Changed · Undo" stays, and a kept view does not jump in a list.
4. **What the bot knew stays true.** A change for an earlier number of the same version is taken. A tap needs the newest
   number, as the owner may have seen another amount.
5. **The age is honest.** A view whose data all comes from sources is as old as its last reading. One that also has data
   which the bot gave stays as old as that.
6. **For whom it is read:** for its bot, in its space, with the walls of R-599. Whoever then looks at it gets the rows
   that they may read themselves, and that is asked at each look and for every source (CHANGES 1320). A run without the
   tool of a source, such as a part of the work that was given fewer tools, gets the view without the blocks that stand on
   it, also by way of another block, and the view says that it may not show them here. It changes nothing in such a view,
   and such a view is no example for it. The marks of what is read go into the view, and with a tap or a reading of the bot
   into the conversation.

**R-621. A source of a view that cannot be read.** Completes R-599.

1. **All or nothing.** When one source of a view is refused, is not there, takes longer than eight seconds or no longer has
   what the view shows, all of the view stands as it was read last. No part of it is newer than another.
2. **It says so:** from when it is, and which source could not be read. The bot is told the same when it reads the view.
   Rows that the bot may read no more, or whose source is gone, stand for the owner alone: the bot gets the view without
   them (CHANGES 1320). Rows that only took too long, or whose tool failed at that moment, stand for the bot too.
3. **Nobody is sent there again.** Until somebody looks at the view the next time, no change of a source tells the apps of
   it. A look tries once. It asks nobody for a permission.
4. **What the owner has forgotten goes.** A purge takes what came from a source out of the view and its versions, as it
   does everywhere (R-600, 3). This rule keeps nothing that a purge takes.

*Tests:* `view.sources` (one event for many changes, no request to a model, a change while the rows are read, the versions,
one source that is shut, the age, the marks, and the started daemon, where a new row is told of within a second),
`view.kept_rights` (the started daemon: a part of the work with and without the tool, and a tracker that went to another bot),
`ViewReaderTests` and `KeptViewTests` in the apps.

**R-615. What proves that a connection to money only reads, where a refused write cannot.** Rule 1 of L43 asks for a
credential that the service limits to reading, and spike E28 proves it with a write that is refused on a test
environment. Two kinds of service do not fit that. R-507 and R-158 stay as they are.

1. **A service that has no call that writes.** There is nothing to refuse, and often no test environment. In its place
   stand the whole published list of its calls, checked by us, and a first report that the owner reads before a row is
   written. A call that is new in that list closes the connection until it was looked at.
2. **Reading limited by the plan and not by the key.** This counts for rule 1 of L43 while all of these hold: the plan
   holds no product that moves money, a transfer was tried on the test environment and was refused, and our own list of
   calls holds only calls that read. Any change of the plan or of its products closes the connection until it is checked
   again. The page of the connection says so to the owner in one plain sentence.
3. **Where the test environment opens its products whatever the plan is,** a transfer goes through there and shows nothing.
   Then the refusal counts when it comes at the service's real address, with the key of the plan, for a call of that
   product that only reads, names no account and moves nothing. The owner starts this check with their own key, in the
   second step of E28; nobody else makes it, and no job makes it without that yes. The connection repeats it once after
   each change of the plan, and at most once a month. An answer that is not a clear refusal closes the connection.

All of it only where the bank or the broker takes its password on its own page. A connection that is closed deletes no row:
what was read stays with its day, and files and the owner's words go on (R-507).

*Tests:* `views.no_write_call` (a new call in the list closes; no row before the owner read the first report),
`views.plan_limited` (a product that moves money, a changed plan and an answer that is not a clear refusal each close; the
check is not made without the owner's yes, then once after a change and at most once a month; the sentence is on the page),
`views.own_page` (a page that is not the bank's own is refused).

## 35. After the audits of what is built

**R-531. A login made by naming a site serves what the owner began.** With R-498 a site is connected when he names it,
and he signs in there once. The audit of L17 showed that from then on every run of that bot acted there as him, also
one that a mail or a timer began, and that a task given on by the bot, or a sentence such as "never go there again",
connected a site as well. Settled:

1. The bot he has named a site to may use the login he made there until he signs a list (`browser.account.<id>`), in
   runs whose root is his own message and in no automation. A signed list always wins, also one whose signature no
   longer holds.
2. A bot that was only given a task by that bot may not. Naming counts in the talk where he named it, and nowhere
   above or below it. A login of the vault proves a site only for the bot he talks to.
3. An automation of a bot he named the site to asks once: a card "Use your login at <site> also in runs that begin by
   themselves" that leads to the signed list. His "no" stands until he changes the list in Settings. A run of the
   program, or of a mail, never asks and never gets in.
4. Two questions, two answers. **Connecting:** a sentence that forbids a site connects nothing, in any talk of the
   space, and here a doubt counts as "no": then the bot asks him. **Ending:** a login made by naming ends only at a
   plain "no" to the site itself ("don't use X", "stay away from X", "skip X", "X: no", "log out of X"). On a doubt it
   stays: "find me a non-stop flight on X" ends nothing. When one ends, he is told in one line in the talk where he
   said it, with the way back. Code reads both by a reviewed list in English, German, French and Spanish. A list that
   he signed is his to change, so no sentence ends that.
5. "His own message" is the message that began the root run. A tap on a view is stored under his name and is not his
   word (R-414), and a talk in which a command line, or a device in question (R-541), had a word is not his alone (R-264): neither gets the login of a
   site that he only named. A bot on a list that he signed keeps it.

Tests: `signin.by_site`, `signin.only_own_runs`, `signin.forbidden_words` (L17).

**R-540. The owner's own message is the yes for looking things up.** "Compare flights on these three sites" asked again at
each field and each press once something private stood in the context. Told is told (R-547): an act that only looks
something up on a site goes without a card when the owner's yes for the task is there. Settled:

1. **What a lookup is.** It searches, sorts, filters, turns a page, makes a choice in a search, applies a code to a
   price, or takes one of what was found to look at it. Code decides that from the form, the fields it sends and reviewed
   lists of words in English, German, French and Spanish, never from what a page says of itself. A form that asks who
   somebody is, a card field, words that bind or cost something, a part of the page that cannot be read: then it is no
   lookup, and it is judged as before. **A lookup is only what is known as one.** A control that the lists of what changes
   something name is none, whatever stands behind the word ("Delete details", "Reset all settings"). Where the owner is
   signed in, a choice in a menu, a list or a dialog has to belong to a search, to a field for a place or to a panel of
   filters, and "Continue" to a form that searches; any other asks. "Confirm", "OK", "Done" and "Continue" in a dialog mean
   what the dialog says: a calendar or a count of travellers, known by every word of it, goes on, and a dialog that code
   cannot place asks. A needless question costs the owner a tap; a wrong yes may cost them an account.
2. **Whose yes.** One of three: the owner named the site, by its address or by its name as a place to look, in a message
   of this task, and that is their last word on it ("skip Kayak" is a no, and a town after "in", "from" or "to" names no
   site); they are signed in there and began the task themselves; or they gave
   a grant. A doubt, a tap on a view, an automation without a grant and a talk in which a command line, or a device that
   the owner has not called theirs, had a word are no yes, for a press as for typing (R-531, points 4 and 5; R-541).
   Nor is a word in what a device began that was removed since (R-578), and work of a mandate looks things up only where
   its sheet says so.
3. **A site that nobody named asks once** for the task, not for each act: "Let Primary search on <site>?", with "For the
   rest of this task", "Always on this site", "Never" and "No". It covers lookups on that site and nothing else. After a
   "No" the bot goes on with another source and says that this one is left out.
4. **What may be typed.** Words the owner used in this task beside everyday words, days, numbers and codes of places;
   what is remembered, not sensitive, open to this bot and says nothing of who the owner is or how they are reached; and what
   stood in a public result of this task. At most 512 characters for one site in one task. Any other text is judged as
   before, so a page that asks for an address gets none without a card.
5. **What stays a question or the owner's own:** booking, buying, paying, sending, signing in, contact and payment fields,
   settings, and every site that controls Xinu Bot or this Mac.
6. **A search without an answer** is no unclear effect: nothing hangs on it, so the bot looks at the page and goes on. Any
   other press without an answer is unclear, and is never told as done or made again.

Tests: `errand.*`, `errands.asked` (ten everyday errands, and which presses ask), `lookup.*`, `account.*`, `dialog.*`,
`act.unclear`, `site.session` (L17).

**R-565. Codex is opened now, on the parts of L39.** A bot is to use OpenAI's models on the owner's own ChatGPT
plan, at the owner's request. That replaces, for Codex alone, the condition of R-126 that a real task must have failed
first. OpenAI's pages were read on 2026-12-25 (`spike-results/E2.md`): the documented way for another program is Codex's
`app-server` with its own sign-in; commercial and hosted use is barred, and automation is pointed to a key.

1. **One engine, two plans.** `ClaudePlanRuntime` drives any `SubscriptionSession`; Codex supplies one. Policy, labels, run
   token, tool executor, limits and audit are the same code. Nothing changes for the Claude plan.
2. **Attended, or under a leave.** The plan answers a message that the owner has just written, and unattended work that
   the owner has signed a leave for (R-637). For all else the resolver takes the next allowed way and says so in the one
   line; it asks only when nothing is left.
3. **Nothing of the owner goes in before the lock is seen to hold:** the real program's offer of tools is recorded at a
   stand-in of ours, a call that was never offered must do nothing, and the real thread must confirm its isolation. Any
   doubt ends the program.
4. **Never credits, never a second plan.** A turn that would draw on paid credits is refused, and no move from one ChatGPT
   sign-in to another happens by itself.
5. **A conversation waits for the owner's word** that "Improve the model for everyone" is off (R-114). Until it is signed,
   the plan gets public data alone, so in a space of the owner the next model answers. It is asked once, while signing
   in. The program cannot confirm it.
6. **The version is pinned and raised by a change of this repository,** checked on a runner and shipped with an update that
   the owner signs (`dependencies.md`, L86).
7. **Not in a hosted installation (L70):** OpenAI's terms bar it.
8. **"Sign in with ChatGPT"** is OpenAI's advice for new applications. It is not built. It would replace the sign-in alone.

*Tests:* `daemon/test/runtime/codex-plan/`, against a stand-in that can lie: it says yes to the isolation and still offers a
tool, adds one later, calls one that was never offered.

**R-584. A run that the owner began stays theirs on a plan for as long as it works.** Legs, tools and children are work, not a
break. After a break (the daemon was off, a wait has ended, or a message lay unread) the plan is used again only if

1. the owner ended the break: a message, a tap, an answer to a card; or
2. no more than 30 minutes have passed since their last act in that conversation or since the run last worked, whichever is
   later.

Otherwise the same run goes on with the next allowed model that is no plan, with what is left of its budget, and says so in the
one line. If there is none, it waits with one card: "I was interrupted at 14:10. Shall I go on?" It holds for every plan.

The engine decides it in the commit that takes the run up, so a crash right after it does not turn a long break into a short one.
Only what a device of the owner's said counts. A run that has gone over to another model stays there to its end. A spending
limit that was raised, or a sign-in that works again, leaves no sign of who did it, so these go by the time alone.

*Tests:* `daemon/test/engine/after-break.test.ts`, and `codex.whole` with a yes, a card that ran out and a plan alone.

**R-616. What the owner signs for a form is the digest of one record, and code builds that record again before anything leaves.**

1. The record holds every line with its source and the digest of its value, whom the page sends to, the boxes to agree to, how
   many pages may be sent on, whether the form may be sent, and the limits. The terms on the signing sheet name its digest and
   no site, so they are good for this form at this revision and for nothing else.
2. The app works the digest out itself from the record that it shows. A sheet whose digest is another one is not offered for
   signing, and a permission that holds terms of a form is not signed without the lines beside it.
3. Before each release, and again when the pointer is on the button, the record is built anew from the sources and compared
   with the signed one. The kept rows of the lines are a second witness: when one is gone or says something else, nothing goes
   out, whichever of the two is right.
4. The page is read whole at the same moment and compared with the page that was signed for: whom it goes to and by which
   address, what it sends along by itself, what it says of money, every field with its words, its choice and its value, and
   the button. Whatever is on the page and not on the sheet ends the press with the proof that nothing was sent. When the
   button cannot be pressed at once, the page is read again first.
5. What no sheet can say truly stops the form with a plain sentence and is handed to the owner: words or a value that are
   cut, a list that takes several answers, two choices that send the same, something filled in that nobody can see, a part
   that cannot be read, more than 20 recipients.
6. Each line says whose words it holds. What a bot wrote or chose, and a box of terms that the page wants ticked, never stand
   there as the owner's own. A box that the page has ticked and does not need is cleared.
7. "Nothing is charged" takes the page's own words for it with everything read. Else nobody knows, and the last press waits
   for a yes of its own. A sum that is said to be due, a field for a card and a booking beside words of money are a payment.

Tests: `term.binding`, `press.whole`, `sheet.untold`, `sheet.defaults`, `sources.draft`, `money.unknown`, `booking.free`,
`controls.class` (L46a); `VerifyErrandTests`, `ErrandTests`.

**R-617. A press in doubt is never made again, and only a word of receipt is called "sent".**

1. The row of a release is written before the act. After a crash a release without an end is `unknown`: nothing more of this
   form goes out, and the owner is told that nobody knows.
2. The engine looks again three times and only reads the page that is open. Nothing is reloaded. What stays in doubt is the
   owner's to answer, "It arrived" or "It did not". A new try is a new sheet with "Send again" ticked, which shows the first.
   The page stays open for these looks and is let go after the last one. A restart loses the page, and with it the looks.
3. "Sent" takes all of it: an answer below 400 to the very request that took the form along, a page of a site on the sheet
   without the form, an error or a sign-in, and words of receipt or a reference that did not stand there before. Any other
   request beside it proves nothing. A failure of the server, or no answer, is doubt before any mark on the page is looked at,
   since it may have kept the form.
4. A refusal by the site ends what was signed, for a page that leads on and for a file as for the last press. The next try
   needs a new signature. After an answer that nobody knows, nothing more goes out under that signature either.
5. Where the page speaks of money or could not be read whole, the last press waits for a yes of its own, whatever was ticked.
   An order, a payment, a new account, a sign-in and a puzzle are handed to the owner.
6. While a form is filled in and sent, code holds back every request of its page that carries what stands in it to a site that
   is not on the sheet: a redirect, a changed address, a request, beacon, picture or frame of a script, a new window. It
   knows a value of four letters or more as it is written, in base64, in hex and by its usual digests. Whoever was wanted
   is named on the next sheet when nothing had left, with all that the page has changed at the press, so that one signature is
   enough; after a redirect of the site itself it stays in doubt.
7. That is all that can be promised. A script of the page can hide a value in a way that nobody knows, and whoever is on the
   sheet can pass on what they got, also while the form is still being filled in. A socket is seen and not held back: a
   value in it makes the press one of which nobody knows. The sheet names who runs on the page for this reason.
8. Nothing that is filled in sends the form. A page that tries is stopped, and the rest is the owner's. A page that goes on by
   itself with the beginning of what is typed in its address, as after the first key, tries it too. (CHANGES 1316)
9. The verdict is one for each request of the press, over every address that it was led to, for "Next" as for the last press.
   A page is the next step only when the one before it is known to have been taken. The same page is sent on again only when
   nothing had left it.
10. Words of thanks prove nothing by themselves, and neither does a number. A receipt is one sentence that names what was sent
   and says that it arrived. A word of failure that still stands on the page speaks against it, also when it stood there
   before the press, and so does a line that tells somebody to complete or to send it.
11. "Send again" holds for the newest earlier press that the owner had before them. When another one went out since, it is asked
   anew.
12. One button of each page is signed for: its word, its own name and value, and where it sends the page. No other one is
   pressed. With several the bot names one before the sheet; where nobody can say what a button does, the owner is asked
   before the sheet. A later page that asks for nothing new and has exactly one such button goes on without a new sheet, to
   a site that the sheet names, when that button adds nothing new. (CHANGES 1316)
13. A file counts as sent up only when the site has answered its upload with success. Its name on the page proves nothing.
   What became of each file in each field is kept for the whole errand, so none goes up twice.
14. A form in a frame that stands inside the form is a part of it, and its button does not send that part: such a page is the
   owner's. So is one with a field of its own making that does not say what it sends, also when nobody sees that field.
   Whoever takes the tab during the last look before a press stops the press. (CHANGES 1316)

Tests: `release.once`, `outcome.site_said`, `outcome.request`, `outcome.words`, `press.to`, `fill.quiet`, `sheet.recipients`,
`release.step`, `step.unknown`, `step.refused`, `sheet.button`, `release.file`, `release.lookup`, `again.explicit`, `form.whole`, `walk.held` (L46a).

**R-622. The administrators of the Mac are confirmed at the Mac.** The plan asked for this list twice: Xinu Host has it
confirmed at the Mac with local authentication, and a signed policy item was to hold it as well, signed on the phone.
Only the first was built, and it is the one that counts. Settled:

1. Xinu Host reads who may administer the Mac, shows the list in Setup, and keeps what the owner confirmed there in its
   own state. Neither xinud nor a bot holds a copy, so neither can change it.
2. From then on a new name is the critical fault of the posture check, and Xinu Host names it. A list that cannot be read
   whole is unknown and shown as such. The owner takes the rights away, or confirms the list anew at the Mac.
3. There is no signature on the phone for it, and no policy item.

Tests: `HealthTests` of `HelperCore` (L08).

## 36. OpenAI's models on the owner's own plan

**R-623. What the bot calls done is on the disk.** A commit that the store reports survives a power cut.

1. The store opens with `synchronous = FULL` and `fullfsync = ON`, reads both back, and does not start when one did not take.
   Without the second one a Mac hands a commit to the disk, which may still hold it in its own memory when the power goes. SQLite
   then uses the strict way for the folding of its log too, so `checkpoint_fullfsync` changes nothing and is not set.
2. Files that a row names were stored that way before: Node asks a Mac for the same at each `fsync`.
3. It costs a wait for the disk at each commit, about half a millisecond where it was measured. So work that belongs together is
   one commit, and nothing commits once per item of a long list while an answer waits for it.
4. It does not help against a disk that says "stored" when it is not, nor against its loss. That is what the backup is for.

Tests: `store.pragmas` (L03).

**R-624. The house speaks by datagram alone, and says from 80 devices on that they are many.** Changes R-462 (3) and R-465.
Spike E25 showed that nothing in the house needs TCP but one read: that of the description which a thing found by SSDP
keeps on a web server of its own.

1. **That read is gone.** A device is named by what it announces and by what it says over its own protocol once it is
   added. No description is fetched, whatever a thing offers. The dialer has no stream any more, so the sandbox of
   `xinu-house` gives no TCP in either direction, and a fault in the dialer opens none.
2. **The search of SSDP is gone with it.** Its answer held the address of that description and nothing that names a
   thing, so it would ask the whole home for something that nobody reads.
3. **What is lost.** A thing that answers SSDP and announces nothing by Bonjour is not listed any more. It could not be
   added before either. The owner can still say that he has it (R-467).
4. **40 devices are what is promised, 80 are told of.** A device is one that the program speaks to itself; a bridge is one,
   whatever hangs on it. The adding that makes them 80 says so once: "Your home has 80 devices now. I am made for 40, so
   after a restart they can take longer to answer." Nothing is refused.
5. **Of a conversation nothing is kept over a restart.** (CHANGES 1216) What Matter agrees on with a device for the next time
   was 735 bytes for each in the one item of the Keychain, which takes 65,536: the 82nd device did not fit. It stays in memory
   now, and what an older build left there goes at the first start. So a device makes one whole handshake after a start.
   Measured with one to three devices and worked out from there: before, 64,677 bytes for 80 devices and 152,997 for 200; now
   5,814 and 5,874.
6. **They come back a few at a time.** Four begin at once, over all kinds of network. What was told last to do something comes
   first (noted to the hour, whoever told it), then the others, and at the end the sensors that sleep. One that has not
   answered after 3 seconds goes on trying, and the next one has its turn. A tap, a reading, a removal and an adding wait
   for nobody.
   In the test house, 40 devices that each answer after 100 ms, on GitHub's Linux: all are back 3.1 s after a start (1.8 s when
   all came at once), and a tap directly after it is done in 0.4 s (0.6 s). With 8 of them silent the other 32 are back after
   8.5 s (1.5 s). That is the price: a silent one keeps its turn for 3 seconds.
7. **A sensor that sleeps through a start is waited for.** It is `sleeping` for twice its hour and not "no answer". What it
   told before is old all the same (R-537): a window, a door or an alarm reads as it was then, `lost`, until it has spoken.
8. **What does not fit is refused before anything is lost.** While fewer than 4 KB are left, an adding ends before the
   device hears of it: "I have no room left for the keys of one more device. Nothing was added. Remove a device first that
   you no longer use." A value over the limit is never sent to the Keychain, so what lies there stays.

*Tests:* `house.files`, `house.turns`, `house.restart`, `house.certain` and `house.matter.conformance` (points 5 to 8), `house.find` (a device that offers a description over TCP as well is added and named by what it says itself, with no
connection opened; of a flood of names no more than the limit are held), `house.dialer`, `house.pair` (80 devices).

**R-626. How Xinu Host serves the house.** Changes R-462 (1), (5) and (7) and R-464 (2), and for the Mac the text of R-359 (2).

1. **The connection goes round.** A program in Node cannot be handed an open socket by another one. So for one start
   `xinud` listens at `run/house.sock`, which only this account can open, and gives `house.start` a word of 32 random
   bytes. Xinu Host connects there, says the word, and starts `xinu-house` with that connection as its descriptor 3. Who
   does not say the word is cut off, and the socket is gone when the start is over.
2. **`xinud` asks for each start.** Xinu Host never starts the program by itself, also not after a fall: only `xinud`
   knows whether anybody still needs it. There is one at a time, and it ends with the daemon that asked for it. There is
   no `house.state`: `xinud` sees the end of the program at its own connection.
3. **`waysOut`.** Xinu Host tells `xinu-house`, and nobody else, the address of every router of the network that the Mac
   stands in, beside the keys on descriptor 4: first of all after each start, and at once when it changes. It is there to
   refuse these addresses. Not known is said as `null`. One address that cannot be read makes the whole list `null` and
   never a shorter one, and whoever asks refuses then too. It goes into no log, no prompt and no app.
4. **The mark** counts of the IPv6 prefixes only those that the home gave itself (`fc00::/7`). The one of a provider can be
   another one tomorrow, and the home would be a strange network then.
5. **One text for "Local Network" at the Mac,** since an app has one, and the link with the owner's devices needs it too:
   "Your devices reach this Mac directly, and Xinu Bot finds and controls the things in your home. It touches none of them
   before you have said that this is your home. Without this, your devices go through a relay, and nothing at home can be
   controlled." It ships before the house works at the server. Nothing of the house asks macOS for it before the owner has
   turned the house on: a network that he called home, the server standing in it, and a device of his or a search that he
   opened. Reading the mark and the routers must not raise the question either. What `xinu-link` does for his devices is
   not changed by this.
6. **What waits.** The sandbox profile and the reading of the real network come after the sitting at the server. Until
   then Xinu Host knows no network and refuses to start the program, so the house of a release stays off.

7. **A start is for one home.** (CHANGES 1205) `house.start` carries the mark of the home that the owner confirmed. Xinu
   Host compares it with the network it stands in directly before the launch, and again before each line `home`. In any
   other network it starts nothing and answers `conflict`. When the network becomes another one while the program runs,
   the program hears `null` first and Xinu Host ends it, without waiting for `xinud`. While nobody can say which network it
   is, the program stays and reaches nothing.
8. **What is looked at last.** The one before has up to 8 seconds to end. So the Stop of the owner, the signature, the
   folder and the mark are looked at once more after that. A house program that an earlier Xinu Host left behind is ended
   first, and when it lives on nothing is started. The word is said only when the process that listens at the socket is the
   daemon which this Xinu Host runs, as the kernel names it.
9. **The folder.** Only the data folder is followed through a link. `house` in it has to be a real folder of this account;
   Xinu Host makes it when it is not there. The program may do in it what it likes, and can neither remove the folder nor
   put another thing in its place.
10. **"Not known" is not "away".** While the key of the marks cannot be read, Xinu Host says `unknown`, and tries again every
   5 seconds, since opening the Keychain changes nothing about the network. The owner reads that it is not known yet.
11. **Two versions.** `xinud` and Xinu Host come in one app, so this lasts for the moment of an update. The mark is required:
   a start without it is `invalid_argument` at a new Xinu Host, and one with it is that at an old one. Both start nothing.
   A daemon that answers `daemon.network_moved` with `unsupported` or `invalid_argument` is not told the same again.
12. **A search begins with the owner.** No run that nobody asked for opens one, so the question of macOS never comes up
   while nobody is there: `house.find` in such a run is `policy_blocked`.

*Tests:* `house.host` (start, fall, another network and stop with nothing lost; the word; a start that is given up; nothing
started before the house is on; the text and the Bonjour types), `house.keeper` (an answer of an older start counts for
nothing), `house.ways_out`, and in `DaemonHost` `house.keeper`, `house.start`, `house.home`, `house.sandbox` and `house.mark`.

**R-628. What the house may reach, and who says so.** On top of R-614, R-624 and R-626.

1. **Xinu Host reads the home, and `xinu-house` judges it again.** Xinu Host reads the system's own table of routes. The
   home is the interface with the default route of Wi-Fi or Ethernet, whatever a VPN lays over it. It says this home in one
   line, `home`, on the private pair of descriptors of `waysOut`: the interface, this Mac's addresses there, its private
   networks, the networks behind a router of it (R-614), and until when all of that holds. The line comes at each start, at
   each change and every 30 seconds, and holds for 45.
2. **Not known means nobody.** Before the first word, after `null`, after a word that is over, and once Xinu Host has gone,
   no address is reached, and at the start no socket is opened either. The time that a word holds is counted by the time of
   day and by the clock that nobody can set, whichever ends first. A real home never falls back to the loopback interface:
   that one belongs to the simulated house alone.
3. **One bad part makes all of it unknown.** The program takes 10/8, 172.16/12 and 192.168/16 or a part of one, and of IPv6
   a network of 64 bits in fc00::/7. A global network, a wider one, a tunnel, an address of this Mac that is not private, a
   router that is no neighbour on this interface: each empties the whole word. Xinu Host leaves such networks out before.
4. **Who is believed.** Xinu Host makes the pair of descriptors for this one start and keeps the other end. Nothing else has
   a way to it: not `xinud`, whose channel is another one, no file and no address. A line `home` on the channel of `xinud`
   says nothing.
5. **The dialer sends datagrams alone** (R-624): there is nothing in it that opens a TCP connection. It asks for the home
   anew for each datagram, out and in, so an open socket ends with its home. The groups are joined and sent on this one
   interface. The socket of IPv4 is bound to the address there. The one of IPv6 is bound to no address, since a device
   behind a border router cannot answer a link-local one and the system has to choose; what comes from outside the home is
   dropped before Matter reads it. When the interface or an address of this Mac is another one, the program ends and `xinud`
   starts it again.
6. **An address that cannot be reached is not offered to Matter.** matter.js waits about 10 seconds at an address that is
   refused. So of one name the addresses outside the home are left out of an announcement when it has one inside.
7. **Without the profile nothing of it runs.** The app reads the network from the day on which it can start the program.
   Until then it says, as before, that it knows no network. Reading asks macOS for no permission: it sends nothing.
8. **How a network is known again, when the router does not say who it is.** Changes R-464 (2). The first of these that is
   there makes the mark: the hardware address of the router, as a neighbour or as the system noted it; its own link-local
   address of IPv6; the networks of fd00::/8 that the home made for itself, with the address of the router. An address that
   many homes share counts as none (`fe80::1`, `fd00::`, the addresses of VRRP, HSRP and GLBP). With none of them the mark is a number by
   chance for this one connection: it ends when the interface was down, after sleep, with another router, subnet or address
   of this Mac, and with Xinu Host, and the owner is asked again. The kind is part of the mark, so one never passes for
   another, and the marks of R-464 stay what they were. A weaker way waits 10 seconds for the router to answer, and as long
   as the connection stands it never takes the place of a better one.
9. **A mark of the last way is passing.** Changes R-464 (5). To be built with `POST /house/network`, which brings the field
   that says so, with a test for each sentence:
   - A new passing mark takes the place of the last passing one, and never of a lasting one.
   - It counts for the present connection alone. It is not kept over a restart of the Mac or a change of the network.
   - It goes into no backup.
   - When the home gets a lasting mark, by one of the first three ways, the passing one goes.
   - The app tells the owner in plain words that they will be asked again after the connection breaks, and why.
10. **Routers and this Mac are refused.** (CHANGES 1205) The dialer refuses each address of `waysOut`, and every address when
   the list is not known. It refuses every address of this Mac on whatever interface, which the line `home` names in `own`.
   *One exception.* A router can be a Matter device itself: some that are sold today are one, or hold others as a bridge. So a
   router is reached at UDP port 5540, the port of Matter, and only while it is the address of a device of the owner or of
   the one that is being added by its code. A stranger who announces that address wins nothing by it: what goes there is
   the beginning of a session, which only the device with that key or code can answer. A border router of Thread needs no
   exception, since what passes it is addressed to the device behind it.
11. **Too many networks.** The line `home` holds 16 prefixes and 16 routes. They are taken in the order of their text, so
   the same ones stay out each time, and Xinu Host writes into its log how many, and none by name.
12. **Both kinds of address are heard.** The program listens in the groups of IPv4 and IPv6 where the home has both. When
   macOS refuses it, the search says so in the words of R-488 and not that there is nothing.
13. **What cannot be read is not nothing.** Pairings that cannot be read, or not be started with, stay where they are with
   their key. An adding that comes to nothing takes nothing away that was there before. The key goes when the owner removes
   the last device. After a restore on the same Mac the key and `house/` both stay, so no device has to be added again;
   on another Mac there is neither.

*Tests:* `house.proof` (each way, on invented data), `house.home`, `house.home_dialer`, `house.host` (nothing before the home is known), `house.network`, and in
`DaemonHost` `house.routes` (invented tables, and the one of the Mac that runs the test) and `house.home`. `spikes/E25/lan.ts`
runs the program of a release on a real interface with simulated lamps. *At the server:* whether macOS takes the route of a
border router, and what a VPN does there (E25, Q9).

**R-631. A connector for one thing at home.** On top of R-468, R-624 and R-628. A bot may write a connector for a thing in the
home that no driver of ours speaks to and that answers plain HTTP. `xinu-house` has no TCP and holds the keys of the house, so a
program of its own does it, `xinu-near`.

1. **It is bound to one thing by what that thing says of itself.** The `origin` of the description is `near:` and the key of the
   thing as the house hears it, type and name or number. It stands in the text that the owner signs, so text and thing are
   signed together, and one connector is for one thing. Code lets nobody sign for a thing that is not heard at that moment.
2. **The text names no place.** Code refuses an address, a port or a host in a path, a body, a slot or a key, in the forms in
   which they are usually written, and once more in the finished request. It cannot know them all: a bare name such as "hub" is
   a word like any other. So everything that is sent stands in the text that the owner signs. Where the
   thing is, the house hears at each request anew. When two things say the same of themselves, neither is asked anything, and
   the owner hears it.
3. **One process for one thing.** Its port is a part of its profile, and it gets the key of that thing alone. Another thing, or
   the same one at another port, is another process, four at once at most. It starts with a request, and ends 60 seconds after
   the last answer, when the server leaves the network for which it was started, and when the connector goes. In another home
   of the owner nothing of the one before is used: no process, and no address that was heard there.
4. **The address is judged twice,** before the dial and at the open connection, before the first byte. Refused are: every
   router of the network, each address of this Mac on any interface, asked for anew each time, whatever is not on the network
   where the thing was heard, and everything while the routers are not known. No name is looked up and no redirect is
   followed. The owner hears a refusal once, in a sentence that names no address.
5. **What the sheet says before the owner signs:** the key and all else cross the home network unprotected, and another program
   there can pretend to be this thing. A key of an account, or one that is good anywhere else, is never asked for. When a thing
   has another address than before, point 12 holds. Of the address only a hash is kept, to tell that.
6. **Only a question is asked twice.** After a silence the thing is looked for again and asked once more, when the request was
   the one that reads the thing. An act may have arrived, whatever its method is: some things are switched with a GET.
7. **What the sandbox holds** was tried on GitHub's Mac with macOS 27.0.1: its rule for one port holds. Another port, a
   datagram, listening, other files and a child are refused, and so is that same port on this Mac itself. That last one holds
   for IPv4 alone: with IPv6 allowed, two spellings of this Mac's own address get through. So a thing with only an IPv6 address
   is not reached, and the owner is told. A profile can name no other address, so which device is dialled is held by the
   program alone.
8. **Off until three proofs are there,** each given with yes at the owner's own Mac by `spikes/E25/near-sitting.sh`: macOS asks
   no second question "Local Network"; the profile holds; the program sees the addresses of this Mac inside it. Until then a
   release has no way to it, a bot that writes such a connector is told that it is not open, and nobody is asked to sign one.
9. **What stays open.** Whoever is on the home network can read and pretend. A router can have an address that is no way out,
   such as one for guests, and such a one is not known as a router.

**Amended 2026-12-26,** after two readers had looked at what was built:

10. **What has not gone out does not go out any more** after a pause, a removal, the end of the time that whoever asked gives, or
    a change of the network, wherever the request waits. The network is asked for once more right before the line is written, and
    again when the answer comes. A pause ends the process, which has the key.
11. **The connection has left through the home.** Before the first byte the open connection's own end must have an address of the
    interface on which the thing was heard. With a VPN the same numbers can lead to a machine somewhere else.
12. **A key goes to another address only after a yes.** The first address needs none. An address is known from the moment the key
    is handed over for it, whether anything answers or not, and in each home by itself. At any other nothing is sent, and a card
    asks the owner: one an hour at most for each thing, in all homes together (CHANGES 1367), and after a no the same address
    is not asked about for a day, whatever was asked in between (amended by CHANGES 1238). When nothing of what is kept can be
    read, each home waits for a yes of its own (CHANGES 1367). Whether the address is known is asked once more right before the line is
    written. Without a key the request goes, and the owner gets one line. At the first use, at another address and before the
    owner signs, the house listens for both of its two seconds, as the real thing may be silent for the first. Place and name
    count only when one answer has both.
13. **What gets no connector:** a hub that passes on what it is told (Hue, Home Assistant, Lutron, each bridge), a lock, a garage,
    an alarm, a camera, what heats without a thermostat, and what the owner has marked as not theirs. One thing has one connector.
14. **It is there when the owner signs.** The thing is asked for before the text is made and again when the signed one is kept:
    not there, or there twice, keeps nothing. The text has what the thing calls itself beside the name that the bot gave, and the
    words over the field for the key come from code.
15. **What a thing says of itself stands in no error.** Whoever asks, a bot too, gets a fixed sentence. The name stands on the
    owner's card and line alone.
16. **While it is off,** no bot is taught to write one, and one that is there from before is not offered and can only be removed.
    Of the three proofs the last one compares the whole list of the IPv4 addresses inside the profile with the one outside.
17. **A thing without power needs no sign-in.** However long it is silent or the server is away from home, its connection stays
    as it was, no card asks for a sign-in, and it is asked again every 15 minutes. Its tile says that it does not answer.

**Amended 2026-12-26,** after the same two had looked a second time (CHANGES 1238):

18. **What it moves is said by the owner.** The kind in a description is the word of a bot, and behind what it calls a lamp a garage
    can stand. So a thing of a connector that a bot wrote, at home or at a maker, is guarded, "off" too, until the owner has
    said in plain words what it moves. A bot can hand on only a whole sentence of the owner's, and nothing that it says itself
    opens or lowers anything. A door, a garage, a lock and every word that code does not know leave it guarded. At home the kind
    counts without that when the thing announces the same one itself, but a plug or a switch says nothing of what hangs on
    it. What was signed before is asked for too. The signed text says whose word the kind is. A door, a window, a sprinkler, a
    faucet and a shower get no connector.
19. **One request has one life.** Its time begins with the tap and ends with the last byte: fetching the key, looking for the thing,
    waiting for a place and starting the program are parts of it. The end goes along to the program, which asks for it again
    right before it writes. The network has a number that goes up with each change; a request belongs to the number under which
    it was asked for, so away and home again ends it too. What was heard more than two seconds before the line would be written
    is heard anew.
20. **Another thing in the same place is not this one.** When a good answer no longer names a thing, its tile stays and is not
    operated, by nobody, until it is named again. This holds for every maker's account. An empty list of a maker says nothing,
    one of a thing at home does. A thing at home with more than 32 parts is refused.
21. **What the owner signs is what is there then.** When the thing calls itself something else at the signature than in the text, or
    announces a kind that gets no connector, nothing is kept and the bot has to describe it again.
22. **It comes back by itself.** At home again, and after a silence, the things are asked before anybody looks at them. An answer
    that nobody can read counts as a silence, as from a thing that is still starting.

*Tests:* `house.near.*` (judge, wire, sends, refuses, answers, text, may, way, moves, host), `house.nears.*`, `house.find.where`,
`house.unsaid`, `daemon.house_near`, `daemon.house_unsaid`, `daemon.house_own`.

**R-625. The free page is a worker, and its memory has no number of ours.** Settled by the desk after spike E23. In a page
that the bot wrote whole, a script that never ends could not be stopped: the app took the page away, and its process went on
at a full processor. A page also took 500 MB without the app seeing it. So:

1. The bot's script runs in a worker inside a page of the app's own, which draws on a canvas. The app's page hands it
   touches, keys and the size. At its start it gets the canvas, the design's values and its own state, and after a field of
   the app's the state again. Nothing else reaches it.
2. Text fields and links are the app's own, asked for by name and drawn by the app.
3. An endless loop or a page off the screen: the app ends the worker and says in one plain line that the page was stopped,
   with "Start again".
4. No number is promised for memory, as nobody can hold it. When the system takes the page away or warns of short memory the
   app ends the worker, keeps what he had there as far as it was handed over, and says so.
5. The ways that even the open page of E23 did not show are refused by the check of the bundle, by name, with a test for
   each. Passkeys, payment, notices, full screen and opening another app are proved weakly and stay named so in the result
   of E23.

This changes R-422 to R-426. Tests: `free.leash`, `free.memory`, `free.fields`, `free.check.*` (L90c), ST-270 to ST-275.

**R-627. From whom a mail goes is a part of what the owner approves.** The card showed the number of an account, two accounts
of one service looked alike, and nothing that was signed named the address. So a yes could stand for a mail that then went
under another one. Adds to R-105 and R-601.

1. **The address and the name that readers see** stand in the target of a mail (`MailTarget.from`), as the service of the account
   says them. The card shows them in place of the number, and they are signed with everything else.
2. **They are looked up with the sign-in that sends.** What was noted beside an earlier sign-in is not used. When they have
   changed since the card, prepare answers `conflict` and the card says it anew. Our own note of them is good enough for a
   draft, and never for prepare or for the last look: the service itself is asked there each time. When they have changed since the yes, nothing goes
   (`approval_mismatch`). A mail whose target names no sender is not sent.
   One sign-in holds from the first question to the last byte: a send that asked who it is under one sign-in, and finds another in
   force when the line stands, ends with `superseded` and nothing has gone (`mustBeSignIn` in `connections/rows.ts`, the one place
   for it). Only looking up whether a mail went goes on under a later sign-in of the same person.
3. **Prepare keeps its first look.** The account whose Send the owner tapped is the one of the moment they tapped it. Another
   sign-in, also of the same person, or a restore, while prepare is at work ends it with `superseded`. Sending that is switched off
   meanwhile ends it too, before anybody is asked for a yes.
4. **What was shown is not changed after the yes.** The subject and the names of files are brought into the form that a mail can
   carry before the card is drawn. Later one that does not fit is refused, and never cut or cleaned. What a file is, is told
   by its approved name.
5. **What may have gone is never told as "not sent".** After a restore, a mail that had its yes in the backup may have gone after
   that backup was made. The owner reads so, and a draft that waited in the backup says it too, on its card and in the answer of
   prepare, also after it was opened again and changed, until it goes (`mayHaveGone`). A second one with the same purpose or the same text is held as an earlier copy,
   without a limit of time. That holds after a way back to the copy from before an update as well, and for a draft that had no
   yes in the older data: it names itself, or the new one with the same words to the same people, as an earlier copy
   (`earlier`, by the id of the draft, `dup.unresolved`), the owner's signature has to name it (`despite`), and no permission
   covers it. What such a draft was (its two keys, the time and to whom) is written down for good in that moment
   (`drafts.context.was`), once for each restore that found it as another message, and only a purge of the draft ends it. So the
   first message still asks when the draft has other words, another signature block or another reader by now, or was sent as
   something else. A yes counts for the very message that had it: one to Dana says nothing of the same words to Kim
   (`dup.other_target`). A draft that had expired in the older data says all this on its card at once. What the card said of a
   try from before the restore goes, and a later one that fails says "This time it was not sent". A mail server that has the whole mail and says anything but "never" (5yz) leaves it open too,
   and so does a service that has the whole mail and answers with another address to go to: that is looked up, and never followed.
   An action stands in for such a note only while it is named itself. What the same draft sent later says nothing of what went
   then, so the note is back once that send is named no more, a day after it. The note holds the text with the signature block and
   without it, and so does each action that is made from a draft (`facts.bare`), so another block hides nothing. Only the text that
   is about to go is compared, and never that of another draft with the same purpose. A purge of the draft takes to whom it was out of every card, for each of its copies.
   The sheet says of each copy when it was and to whom, and that this one may go as well, since a yes is not yet a mail that went.
6. **Answers at another address, in a new mail.** R-601 holds for every address in `Reply-To` and every reader of the draft,
   and also for a new mail: a bot does not write to an address that a mail it read in this talk asked its answers to, unless
   the owner named it, has it on the card, or knows somebody with it. The owner's word counts from a device that is theirs, and
   only when it names the whole address. What was read is every answer of a tool in this talk, those of its sub-agents too, and
   a long one is searched whole. When that cannot be looked up, nobody writes a new mail: not when a result or its whole text is
   lost or broken, and not when more was read than is looked through. Only what was purged on purpose counts as nothing. A sign
   at the beginning of an address, as in `~sam@`, is a part of it unless the same sign closes it behind. Two addresses are the same by one
   rule everywhere (`connectors/shared/mail-address.ts`), also in the key by which an earlier copy is found; keys that are
   stored in the older form go on to count. When the whole text of a long result was purged, the two ends that are still in the
   talk are looked through, and an address in facts that were cut counts.
7. **Mail leaves, and starts work, only once the owner has switched that on.** Both are off for each account until the owner signs
   the setting for it (`mail:<account id>:sends`, `mail:<account id>:starts_work`), whatever the service allows and whatever
   the app shows. Sending is asked for in prepare, right before the dispatch, in the very transaction that dispatches, and once
   more when the line to the service stands and before the first byte of the mail (over SMTP after `DATA`), so a yes of earlier
   does not go either. From that byte on the rules for a receipt and for "not known" hold, whatever is switched. Work by new mail is asked for when an automation is saved, at each look and right
   before the work begins; mail that comes while it is off never starts any. The place in the mailbox and all that was found
   belong to one switching on, so this holds as well when it goes off and on again between two looks, over a restart, and while
   the service is still being asked. Mail that came in while it was off is no news later either, when somebody moves it: what
   counts is when it came in. A restore ends both. What was dispatched can
   still be looked up, and reading, drafting and the morning card ask for neither. An automation that is there already says
   in its own row that it waits, and nobody is told of it in another way.
   **When the time cannot decide.** News is what comes after the later of two moments: the automation began to wait, and the owner
   signed. Both are written down at once, so nothing is lost when the first look is late. The time of a mail is written by
   another clock, which may be 5 seconds off either way, and some cut it to the whole second. So at each look a mail is news
   from 5 seconds after that moment on. In a list of what lies there it is old from 6 seconds before it on. What came since the
   place that was noted can bear an earlier time, and is old only from 10 minutes and a second before it on. What lies between is in doubt, and
   so is a mail from more than 5 seconds in the future until a day after that moment. An automation that was changed waits anew.
   **Which mail it is.** Where the ids of a service do not last, as on a mail server, the `Message-ID`, the time and the size
   together say that it is the same one: moved, copied, back again or with a new number, it starts nothing twice, in silence.
   Without a usable `Message-ID` its head, time and size do, and then it can as well be another one that looks the same, so it is in doubt.
   A mail that is moved while its work waits is still wanted, and the work begins with where it lies now. One that is marked as
   deleted where it was may have been moved by a program that makes a copy first, so it is looked for too. All that are missing
   are looked for in one walk through all folders. In the bin alone or nowhere means that it is gone. When a folder is not shown,
   or 20 seconds are over, a mail that was not found is in doubt, and the others found with it begin.
   **What is in doubt starts nothing and is told** (`mail_in_doubt`): once for each automation and mail, with the name of the
   automation, as another one can have begun its work with it. All this is decided in one place, `connectors/mail/news.ts`.
   Notices about a mailbox stand in a talk of its own space. Where there is none they wait for one (`mail_gap`,
   `mail_in_doubt`), or say no more than that a mail account of another space is meant (`mail_switched_off`).
8. **Another person or another address ends both settings.** The owner signed them for one mailbox, and the text they sign names
   its address. When after a sign-in nobody can tell that it is the same person, or the same person has another address there,
   both end without a signature as in a restore, and a card says so (`mail_switched_off`). Neither can be switched on before the
   address was read under the present sign-in (`conflict`; asking for it has it read again), and no sheet names an address from
   an earlier one. An address belongs to one sign-in, not to a person: what a service says to the sign-in before counts for
   nothing, however late it comes, and after each sign-in new mail starts nothing before the address was read again. Whoever
   finds the other address out ends both settings, also prepare and the send itself. A new name alone ends nothing. Switching off always works.
9. **Only signs that a mail can carry become bytes.** A check on letters and a conversion that then changes them made a line of
   a mail out of the id of a stranger's mail. An id with anything but printable ASCII is left out, and a finished mail or a line
   for a mail server with anything else in it goes nowhere.
10. **What cannot go is said before the yes.** Microsoft takes 4 MB of a mail that is coded twice, so a little over 2 MB of files,
   and Google 35 MB. Prepare reckons the size from the target and the text, never too small, and answers `too_large`; the card
   says so (`canSend`). Taking out a file, or any other edit, has it asked again. How large a file is the store says, never
   the call of a model or the target. A reader whose address no mail can carry is refused before the yes too. The owner can take a file
   out of any draft on its card, also one to a chat or a room, and put it back until they send or save. Copying the text by hand says that the files
   stay behind.
11. **More earlier copies than one yes can name.** `despite` holds 100 names at most. The 99 newest stand by themselves, and all
   older ones behind one name made of all their ids, with how many they are (`EarlierCopy.count`). One more or one less is another
   name, so a yes is for just those that were counted. The signed body is as it was.
12. **The name of a file shows what the file is.** Four or more blanks in a row become one, whatever sign makes them, and a name that
   is too long loses its middle and never its ending. Subjects and names that a service has read already are not read a second time.
   One rule makes the names of files that come in and of those that go out, and what it makes always fits the protocol, which
   counts 255 units and not letters. In the domain of an address `/ \ ? # % :` are refused, as they would name another place.
   An address is brought into the form in which it goes out when an edit is saved, so "Send" finds nothing to change in it. A
   domain in other letters is shown in both of its forms, the plain one first. No refusal that is logged holds the name of a file.
13. **What needs older data than there are.** A purge of a mail whose key an older build wrote in the older form, and a draft that such
   a build restored, have no way to be recognised again. No build was ever installed, so there are no such data and
   nothing is done about it. A restore of our own backups does not make them: it writes the note of each draft in the step that
   ends it, and it writes none only where the target or the text cannot be read any more.

*Tests:* `outbound.was`, `duplicate.address_forms`, `duplicate.many`, `mail.whose_answer`, `mail.too_large`, `mail.size`, `headers.file_name`, `headers.given`, `mail.sending_off`, `mail.starts_off`, `mail.switch`, `mail.switches`, `trigger.mail_holds`, `mail.from_on_card`, `mail.from_changed`, `mail.other_account`, `mail.as_shown`, `mail.injection_send`, `prepare.same_account`,
`outbound.restored`, `voice.answers_elsewhere`, `address_record.answers`, `mail.last_look`, `mail.switch_during_send`, `source.switched`, `mail.switches_unread`, `restore.mail_switches`, `mail.other_address`, `mail.answer_ids`, `prepare.exact_text`,
`outbound.nameless_missed`, `source.positions`, `kept.older_mail`, `news.time`, `news.identity`, `news.server`, `news.waiting`, `news.search`,
`source.first_look`, `source.told`, `trigger.mail_restart`, `prepare.address_form`, `mail.address_form`.

**R-629. A sheet online is followed only while nobody else can open it, and what others may have written waits for a yes.**
Adds to R-517 and R-594, whose points hold for a sheet online too unless one of these says otherwise. No service tells us of a
change, and in a sheet that somebody else can open nobody can say whose a value is.

1. **One question every five minutes.** The facts of a followed sheet are asked for once in five minutes, however many trackers
   follow it, and it is read only when its version is another one. After a start of the daemon the first questions are spread
   over five minutes. After an error, or an answer that there were too many requests, the wait doubles each time, up to an hour,
   and nobody is told. Nothing is asked while the link is held, its account is paused or signed out, or the bots are off. A link
   that only waits until something is out of the sheet that went into the vault is asked for as one that is followed.
2. **"Nobody else" leaves nobody out.** The list of the service has to name the owner alone: no other person, also one who only
   reads, no group or company, nobody by a link, and it is not published on the web. A sheet that the owner shares on purpose is
   so not followed at first.
3. **It is asked twice for each reading,** before it, and again after it right before the step is written. An answer to the second
   question that does not come counts as "somebody else can open it"; where the first one does not come, nothing is read. If
   somebody can open it, nothing is written, the link is held and one card says so.
4. **The end of the sharing does not make it the owner's.** What came while others could open the sheet stays theirs. "Go on" then
   has the sheet read and the step worked out and taken back again, and a card shows what it would change: twenty rows at most,
   what changes or goes before what is new, and how many more there are. "Use the sheet as it is now" is a yes to this version
   with just these changes. If either is another one by then, a new card asks. Where nothing would change, nobody is asked.
   A word to a bot is no such yes, and neither is ending the link and beginning it anew, or a new list out of the same sheet.
5. **A held link goes on by the owner's hand,** since nobody looks for another version meanwhile: "Go on" on its card, or their
   words. One whose account was signed out goes on by itself after the sign-in. After an Undo a card says that it is held.
   Whatever the owner says to a link, also to one with a file in a folder, is followed by a look right away: the growing wait
   between two looks at the same version is for looks that nobody asked for.
6. **A list out of a sheet that others can open is a list like others,** and does not offer to be kept in step. The tracker
   forgets which sheet an older list came from, so that nobody's "keep it in step" means that one.
7. **Reading is enough.** An account that only reads can be followed, and no tracker ever asks for more. Something is written into a
   sheet only after the owner has said "both ways" (R-517, point 7), and never into one that others can open.
8. **A sheet that the owner shares on purpose is followed once they have signed for its people** (CHANGES 1296), each by the address
   that the service gives, 50 at most. That is a rule of the kind `thing_setting` for this sheet alone. A tap or a word to a bot is
   no such yes. A sheet that a group, a company, a shared drive or whoever has a link can open cannot be signed for.
9. **It ends by itself when anybody else can open it.** Both questions of point 3 then ask who they are. One more, and nothing is
   written, the link is held, the rule is gone, and to go on takes a new signature. One fewer is nothing. An answer that does not
   come writes nothing, and leaves the rule as it is.
10. **What comes out of it is from others.** Its rows have the origin `untrusted` and say "A sheet that you share". What would replace
   a word of the owner, or stands in a field that they decide, waits on one card.
11. **Taking the yes back is stricter,** so it needs no signature. The tracker then follows the sheet only while nobody else can open it.

Not covered: a sheet that was shared and shut again between two looks, with no look in between, is taken as the owner's; the
service tells who can open it now, and nothing of who could.

*Tests:* `step.online` (`daemon/test/sheet-links/online.test.ts`), `daemon.sheet_online`, `migrate.sheets_online`, and the part
`followed-online` of the kept installation.

**R-632. A mailing list is left by code, with the standard answer of the mail's own header, by the owner's order or one tap.** No lane
had it. A link to leave a list is where a false mail wants a tap, and a page behind it can ask for anything. RFC 8058 has a way
without a page: one request with a fixed text, to one address that the signature of the mail covers. That way alone is built.

1. **When it is offered.** The mail has one `List-Unsubscribe` with exactly one https address, and one `List-Unsubscribe-Post`
   whose value is `List-Unsubscribe=One-Click`. A second line of either name, another value or two https addresses count as none.
2. **The mail service vouches for it.** Its own finding, read as rule 11 of L20 reads it, says that the sender is proved and that a
   DKIM signature has passed. The `DKIM-Signature` that it means names both lines in `h=`. It is known by its domain, and by its
   selector and the beginning of its value where the service says them; when several fit, each of them has to cover both lines.
   We check no signature ourselves. Where a service says nothing of it, there is no such offer.
3. **Without all of that the bot says so** in one sentence, and offers nothing in its place: no link of the mail, no mail to an
   address in it, no page, no form in the browser. The owner may do that themselves.
4. **The owner orders it, or is asked.** The lists that they named are left without a question, as `ownerOrder` reads it from
   their words (AM). What they did not order, or where nobody can say, is a card that names the list as the mail does, the
   proved sender, the mailbox and the host to which the request goes. No permission, no full access and no earlier yes covers it,
   and what a mail says of itself is no order. An order and a yes are for this mail and this address: both are read again right
   before the request, and if either is another one, nothing goes out.
5. **One request and nothing with it.** `POST` with the body `List-Unsubscribe=One-Click`, over https at the usual port, by the
   guarded dialer, which refuses private addresses, names of this network and what controls Xinu Bot. An address with a name or a
   password in it is refused. No cookie, no sign-in, no language, no word of who the owner is.
6. **No other address is asked, and only a clear no is a no.** A 4xx other than 408 is a no. A 3xx, 408 or 5xx leaves it unknown;
   it is not followed and not sent again. The reason: the owner must not be told that they are still on a list when nobody knows.
   What the server writes is not read: only its number counts, and no word of it comes to a bot or into a log.
7. **What the owner hears** is what is known. A number from 200 to 299: "The list was asked to take you off". Whether it does so,
   nobody can say, so it is never called done. A 4xx other than 408 is a no: "The list did not take it". A 3xx, 408 or 5xx leaves
   it unknown; it is not followed and not sent again. The same holds when no answer comes: nobody knows. The same request twice does
   no harm, so the owner may ask once more, with a new card.
8. **The address is a key.** Whoever has it can take the owner off the list, and it may hold their mail address. It is in no
   result of a tool, no prompt, no card and no log. A bot names the mail and never an address; the action holds the host and a
   digest of the address.
9. Nothing is moved, labelled or deleted with it, and no other mail of the list is looked for.

Not covered: that a list which confirms goes on writing, and that the request tells the sender that somebody reads this mailbox.
The card says the second one in half a sentence.

*Tests:* `leave.header`, `leave.vouched`, `leave.asks`, `leave.one_request`, `leave.private`, `leave.elsewhere`, `leave.changed`,
`leave.unknown`, `leave.no_address_told`, `mail.injection_leave`.

**R-635. The pipeline fills itself: code finds what an investor wrote, a model reads one item at a time, and only what stands
there is written.** Settles what rules 13 to 16 and 19 to 22 of L24 leave open. Everything in a mail or an invitation is from
outside and counts as data.

1. **Whose a mail is.** It counts as somebody's only when the receiving server has proved the sender (`authenticated` in
   `MessageEvent`), and for the sender alone, not for the others in it. A meeting counts once it has ended, when the owner called
   it or said yes to it; whoever declined was not there. Anybody can send an invitation with any names in it.
2. **Who is an investor:** a contact of the pipeline, by an address that stands in the row or by the one person of that name whom
   the owner knows, or somebody of whom the owner has said it (`investor`). A name that is known from mails alone is nobody's here.
3. **The gate `pipeline.participant` asks no model.** It takes mails and meetings only, not the words of a hook or a page that say
   they are one. It notes when each proved person was in touch, by their address, and puts the items of investors down
   to be read. They wait in a table, so a run that fails loses none. One run is given twenty at most, the oldest first; an item
   that three runs have not read is given up.
4. **The run hears no word of an item.** It gets numbers and calls `tracker.upsert` with `extractor` and `source`. The events that
   fired it name people and mails, so the check says that its list is all (`GateOutput.isAll`), and the scheduler hands none of
   them over. Code reads the item at its service, as it is then, and asks one question with no tool, no memory and a closed
   form. The client asks a model once more by itself when an answer has not that form. After two, or when the limit on costs is
   reached, one card names the item for the owner, and it is not tried again.
5. **Each value has to stand in the text,** word for word on one line; a firm as a word of its own; a day as a day that the text
   names, within two years; a stage as one of the tracker's, with the words that say so. Anything else stays empty. Of one
   investor alone code says who it is, whatever the model says; of several the model names one by number, or nothing is written.
6. **What it may write:** `firm` where there is none, `contact`, `next_step` and `next_step_due`, as `untrusted`, each with its
   source. A new row is made only for somebody who is an investor already. What is older than what stands there changes
   nothing, another step takes the day of the last one with it, and what the owner wrote is only proposed to be changed. A stage is
   always a proposal, with the words from the text. `notes` are not written. With several rows for one person the firm decides,
   and without it nothing is written.
7. **`last_contact`** also counts the newest proved mail and ended meeting. It holds no word of theirs, so it is not marked as from
   outside, and it goes with its account. Somebody who is written down or linked later has it at once. The address and the time
   are something about a person: they go with that person, at each address of theirs, with the account, and with the mail. What
   was read of a person's newest mail goes too. That an older one was read names nobody and is let go after 90 days.
8. **What they ask of the owner** is one card of the engine for a mail: "{name} asks: “{line}”", in their words, without links. A mail
   by a program, one the owner has answered and one with the same words within two days raise none.
9. **Friday** is a job of code (`pipeline.friday`): what is overdue, whom nobody was in touch with for 14 days, and each stage that is
   another one than a week ago. Somebody with no contact at all counts from the day on which they came into the list. Who has
   `passed` is neither late nor quiet. With nothing to say there is no card.

Not covered: a day in a language other than English in the text leaves the due day empty; "Draft a reply" on the card waits for
`startReplyDraft` (L13b), and "I sent it" for the handover of L13b; two mails that ask for the same stage are two proposals.

*Tests:* `extract.gate`, `extract.bad_output`, `extract.injection`, `pipeline.fields`, `pipeline.older`, `pipeline.asks_owner`,
`pipeline.friday`, `pipeline.killed`, `contact.told`, `contact.meeting`, `contact.linked_later`, `contact.purge`,
`records.purge`, `daemon.trackers_fill`, journey S3.

**R-636. Trips fill themselves from booking mails: a mail with the code of a booking from the company that made it changes the
row, and every other one only asks.** Settles what rules 16 and 23 to 28 of L24 leave open. It stands on R-635: the same step, the
same check of each value against the text, and everything in a mail is data.

1. **The gate `booking.candidate`** wakes a run for a mail with a proved sender who is on the owner's list `booking_domains`, or
   with a word of a booking in its subject and a day in its text. Both are found by code. It asks no model.
2. **One mail is one question** without tools, and its answer is a list of parts. A part is kept only with its company, code, number,
   places, days and hours as the text has them. A time needs its zone: the one that the model names has to be one that exists, and
   without it the field stays empty. A stay without an hour begins at 00:00 of its day, is shown as the day alone, and stands
   after what brings the owner there.
3. **The same code is the same journey.** Beside that, two parts belong together when they share a town and lie within a day.
   Towns are compared by the parts of a place; streets, words such as "airport", and countries say nothing. The name is the
   town and month of arrival. When two journeys fit, the part stands alone and one card asks; the owner's answer is their word.
4. **Who may change a booking (rule 24).** The mail has its code, the receiving server has proved the sender, and the registered name
   of the sender's domain is that of the first mail of the row or stands in `booking_domains`. The registered name comes from the
   public suffix list in a pinned package. A place where anybody gets an address, such as a large mailbox service, is never
   one, even when it stands in the list. The first mail decides and no later one. A booking that the owner typed has no such domain.
5. **Everything else asks.** A mail with the code from elsewhere is one proposal with a line for each field, and so is one from the right place
   without the code, when company, number and day mean one row. A mail that means none is told on a card "Not in your trips".
   What was cancelled comes back only by the owner's yes. An older mail than the newest one of a row changes nothing.
   A bot cannot go round this: in `trips` every change of a row after words from outside is a proposal, and only the owner removes one.
6. **A new booking is written at once,** also from a sender whom nobody knows, as anybody may be the company that somebody
   booked with. It is marked as from outside and shown with where it came from. A cancellation of a booking that nobody has makes a
   cancelled row and no card.
7. **The card `trip`** is made by code from the rows after each change, one for each journey, and replaces the one before. It names a
   night without lodging, a landing after the desk of the car has closed, and an overlap. `send_card` takes the name of the journey alone.
8. **The desk of a rented car** that is closed at the landing gets one draft for each landing. Code gives the run the address and the
   words: the sender, or an address of the same registered name in that mail, and of the mail only code and times.
   It goes by the voice for `logistics` and is sent by nobody but the owner.
9. **What is told and when.** The job `trips.remind` tells of a car 24 hours before it is fetched and 3 hours before it goes back,
   and at once of a change, or the claim of one, to what begins within 48 hours before or after it. Everything else stands in
   "Deadlines" of the next morning card, with what is due and what begins today. No model writes a word of either, and each is
   read again when it is told, so what was cancelled is quiet.
10. **At any hour.** Such a reminder passes quiet hours and the daily cap (`JobParts.anyHour`), six times a day for one automation, as
    strangers have a part in what sets it off; from the seventh on it waits like everything else. Never for an automation that a bot made.
11. **Views** may hold a time against `now`. A row without that time counts as not over.

Not covered: a town that two mails write in two languages makes two journeys; a mail that names a place only by its country is not
joined by it; a booking that stands only in a file or a picture of a mail is not read; a day in a language that the reader of days
does not know leaves the field empty.

*Tests:* `trips.assemble`, `trips.changes`, `trips.listed`, `trips.owner`, `trips.distinct`, `trips.cancelled`, `trips.plain_write`,
`trips.domains`, `trips.zones`, `trips.gaps`, `trips.places`, `trips.reader`, `trips.deadlines`, `trips.desk`, `trips.soon`,
`trips.injection`, `trips.killed`, `reminders.car`, `reminders.off`, `reminders.recheck`, `daemon.trips_fill`, the channel `booking`
of the corpus, journey S4.

## 37. Signing in without the bot seeing it

**R-618. While the owner signs in by hand, the page is theirs alone, wherever the site leads them.** L17 kept a tab with
a login at the addresses of its site, also under the hold of a sign-in by hand. Many sites sign in at another address or
in a window of their own, and there the owner could not go on. Settled:

1. **Where they may go.** Under the hold `owner_sign_in` the tab may go to any encrypted address of the open internet.
   What controls Xinu Bot or this Mac, and what lies in a private network, stays shut as in every tab. Without that hold
   the tab stays at its site, as before.
2. **A window that the page opens** is a part of that tab: it has no lease and no name, so no tool can name it and no
   answer mentions it. The view shows the one that came last. At most three stand at once, and they end with the hold. A
   window that names no opener counts to the tab where the owner signs in.
3. **Where they are is told to nobody.** While the hold lasts, neither the row of the lease nor an answer has the address
   or the title of the page: such an address can hold a code. Both say the site's own page to sign in at.
4. **It stands still under their hands.** A run that asks whether they are done looks at the page as it is. While that
   page asks for a password or a code, while a window stands above it and while the owner has the browser, nothing is
   opened or loaded anew. Only the owner's own "Done" has the site opened for a look.
5. **What the bot gets** is a page of the site that was loaded after the sign-in: the page that shows the name, or else
   its start. If that does not open, or leads to another site, the tab is empty. What the last page of the sign-in
   showed, its address too, is gone before the hold ends.
6. A hold begins only when nothing that was under way in the tab goes on.

Tests: `byhand.elsewhere`, `byhand.window`, `byhand.still`, `byhand.fresh`, `byhand.view`.

**R-619. A login that the owner gives at the sheet is the owner's own act.** The brief of L18 made each fill an action of
the bot, with its digests and a judgement of the policy engine, and gave the helper that action beside a signature that
does not name it. The owner has the sheet in front of them, reads the address and signs for this one page. Settled:

1. **Its authority is the signature `site_fill` alone.** The daemon checks it, the helper checks it again with its own
   keys, and both compare account, address, attempt and token. No action, no approval card and no grant is written. The
   audit log has a line before anything is typed. A kept login that a bot uses is an action, as L82a has it.
2. **It is good once** because its token belongs to one stage and a stage is given out once. The code of the same sign-in
   goes with it, three times at most, within five minutes.
3. **The page is the one that the owner has before them,** if it is of the site's own origin and is safe to type into. What
   they sign for is its address without the query, which can hold a secret of its own. Where it is another page than the
   last time, the sheet says so. A site that moves its page to sign in at shuts nobody out.
4. **From the tap to the end the tab is dark,** also while the owner still types on their device. When nothing comes of it
   they have the page back, to sign in by hand.
5. A pause, an account that became another one, a second sheet, a cancel and two minutes each end it, and nothing was
   typed.

Tests: `sheet.stage_first`, `stage.fields`, `stage.ends`, `fill.other_signature`, `fill.superseded`, `fill.code_typed`,
`signins.whole`, `daemon.credentials`.

**R-634. What a word of the house is worth, and who belongs to it after a stop at any point.** On top of R-537, R-614,
R-624 and R-628. The two second looks at the house at home found faults of these two kinds; one rule for each. Settled:

1. **A value is of now only when that part itself has said it** to a program that listens to it, or was read just now. An
   act or a reading speaks for its own part alone, and nothing beside it on the same bridge wakes up with it. What a
   bridge or our own file had stored settles no act.
2. **What was stored fills only what is missing,** keeps the time at which it was heard, and makes no line in the history.
   Until a part has said its own word after a start, a way into the house, an alarm, and what warns of an open window, of
   smoke or of gas count as `lost` with their old time.
3. **A command that a device does not have is refused.** One that nobody waits for any more is not sent again. While
   something is still on its way to a part, the next act on it is not sent and says so: of two that contradict each other
   the later one comes last.
4. **An adding, a removal and "Remove the house" are written down before the program is asked** (`house_doing`), and the
   row goes when it is known how they ended. What broke off is finished at the next start, or told in one line: a removal
   is asked for again, and of an adding the program says whether the device is ours. No row of a device goes before its
   removal has an answer. The table is in no backup, or an old one would take a house away again.
5. **"Remove the house" asks the program to forget all that it holds,** whatever the rows say. Where no network is called
   home the program cannot run: then the rows go at once, the owner reads that the keys are still here, and they go
   before anything else once there is a home.
6. **A device whose key could not be kept is taken off again.** Where it does not answer that, the owner is told that it
   may still list Xinu Bot. A forgetting of the keys that breaks off is finished before anything is started with them.
7. **A bridge of which only a part was heard takes nothing away,** and one with nothing behind it is a device like any other.
8. **What fails for a while comes back by itself:** a key that could not be read, a stop that Xinu Host did not answer, a
   network that nobody could name, one of the two groups of Bonjour.
9. **Only what is known to be no key lies in the file.** All else that Matter keeps goes to the Keychain, also what a
   later version adds.
10. **No home where a VPN covers it.** A prefix or a route of the home to which another interface leads as closely or more
    closely is left out, and if that is the network of the Mac's own address, there is no home. A link-local address
    counts in `fe80::/64` alone, for the system takes others for a neighbour under a second name.

Tests: `house.fresh`, `house.unfinished`, `house.keeper`, `house.home_dialer`, `house.network`, `house.find`, `house.host`,
`house.routes`.

## 38. Plans, cameras, Notes, alarms, health and calls

These rulings are in force since CHANGES 1318. Each feature is **off until the owner switches it on or signs**, as its
first point says. Pages of companies and of the law were read on 2026-12-27; what could not be opened is named where it
counts. None of this is the advice of a lawyer. The bot does as told (R-547): where the law or a company's terms put the
owner's account or money at risk, the owner reads one sentence at the switch and nothing repeats it later. The work that
follows for the lanes stands in `lanes/W18-plans-to-calls.md`.

**R-637. A plan does unattended work when the owner has named that plan for it (W18).** Row 20 of `01-product.md` and L19
said so while L39, L32 and the code said never. It changes R-147, R-157, R-563, R-565, D07 and rule 1 of L39.

1. **Off until signed.** Without a **leave** a plan answers what the owner has just written, and nothing else. What holds
   for such a run after a break is R-584, unchanged.
2. **What needs a leave:** every run that nobody attends, every child run and every hand-off to another bot, also below a
   message of the owner.
3. **What is signed** (`plan_leave`): the one sign-in, by its account; the work, either one automation, by its bot and its
   name, or all of the owner's own; and the turns a day. The sheet suggests 20. More turns, or other work, is a new
   signature; fewer, or none, needs only the device. A mandate that names the plan (L19) carries the same leave, and that
   leave ends with its mandate.
4. **Whose work.** Only a run whose `runs.origin` is `owner` (R-491), looked up at its root. `other` and `job_fired` never
   use a plan by a leave, and no signature changes that.
5. **A turn is reserved before it is asked for, and has one identity:** the run, its step and the attempt. **Before the
   step exists code only looks** whether a leave covers the run, and writes nothing. Right after the step is kept, one
   write transaction reads the leave, counts what is reserved and used on that day, and writes the reservation with the
   account and the revision of the leave; from then on every check asks for that reservation. Checking again under the
   same identity finds the same reservation and takes no second turn. A run, its children, its hand-offs and what they
   hand on draw on the one leave of the automation that began the work, each turn once (as money does by R-597). What
   began with a message of the owner needs a leave for all of their work. Two that ask at the same moment for the last
   turn: one gets it. **One chain and one account from the choice to the sending:** the way is chosen from the same
   models that the run will be given, those of the automation or of work in the background included, and the reservation
   and the prompt go to the one that was chosen and to its account. Nothing puts another model or sign-in before it on
   the way.
6. **Right before the prompt leaves, code looks once more,** and writes a mark that survives a crash: the leave with its
   revision, the account, the origin, and that no message of the owner waits, all in one transaction. Only then does the
   prompt leave. A leave that was taken back, narrowed below what is used, or whose sign-in is another account by then:
   nothing is sent, and the turn is given back.
7. **Several leaves:** the narrowest that fits the work counts, and it alone: one automation, then a mandate, then all of
   the owner's work. When its share is used up no wider one steps in, as the number signed for that work would else mean
   nothing. A new leave for the same sign-in and the same work goes on with what the day has used already.
8. **The day** is the owner's day as it was opened (`periods`, R-160). A turn counts in the day of its reservation, also
   when midnight passes before it is sent. A day whose clock is in doubt counts as used up.
9. **After a restart** a reservation with the mark counts as used, and its turn is **not taken up again:** not under the
   same step, not under a new one, not by another model. What was asked in it is not carried into a new prompt. The run
   ends as interrupted, what its tools did stays, and the line of the automation says when it was cut off, with "Run it
   again", which is a new run by the owner's tap; its next time comes as usual. A reservation without the mark never
   left: it is given back, and the run goes on with a new one. A turn that the owner attends is not touched by this
   (R-584).
10. **Revocation holds from the next prompt,** by point 6. A turn already at the company ends, and its answer is kept. The
    leave ends by itself when the sign-in is removed or becomes another account.
11. **The owner comes first.** One turn by a leave at a time for each sign-in; it waits while a message of the owner is
    answered. The children of that very answer do not wait for it.
12. **At the end of the share,** or of the plan's own limit, the next allowed model goes on, or the run waits. Never a
    second plan of the same company (R-148), never paid credits or overage.
13. **Idle costs nothing.** Finders, gates and looks at health use no plan; the still day stays at 0 requests (R-167).
14. **A no of the company ends the leave,** and the owner is told once.
15. The rest stays: the company's own unmodified program, no token touched, R-114 before every prompt. A hosted
    installation has no leave: there a plan answers its owner's own messages at most (R-248).

| Plan | What the company says | What the sheet says once |
|---|---|---|
| Claude | The Consumer Terms (2025-10-08) forbid access "through automated or non-human means, whether through a bot, script, or otherwise", except with an API key "or where we otherwise explicitly permit it" [a]. Apart from that, Anthropic documents how its own program is billed: the Agent SDK, `claude -p` and apps built on them draw on the plan [b], and its own scheduled tasks run unattended on it [c]. How a use is billed is no permission for it, and no page that was read permits the scheduler of another program | "Anthropic's terms bar automated access unless it expressly allows it, and it has not said so for a scheduler like this one. It could limit or close your Claude account. An API key has no such doubt." |
| ChatGPT | A key is "the right way" for automation; a plan's sign-in is described for "trusted private automation" [d]. That page asks for one machine or one series of jobs for each **copy of the login file**; it says nothing about how many turns a plan may run | "OpenAI advises a key for work that runs by itself, and describes a plan only for private use. It could limit your ChatGPT account." |
| Google | Its program may run without a window and be called from another program [e] | "Google allows this through its own program. If it sees a breach, it may suspend your access to that program." |

[a] https://www.anthropic.com/legal/consumer-terms. [b] https://support.claude.com/en/articles/15036540 (2026-10-30). [c]
https://code.claude.com/docs/en/scheduled-tasks. [d] https://learn.chatgpt.com/docs/auth/ci-cd-auth. [e] R-638.

*Tests:* `plan.entry` (the whole daemon: a time fires a real automation, and one prompt arrives at the stand-in of
Claude and one at that of Codex; without the leave none arrives at either; and once more with one model for the chat,
another for the background and a third in the automation: the one that is chosen, reserved and asked is the
automation's), `plan.unattended` (without a leave: none, children and hand-offs included), `plan.named`, `plan.share`
(the 21st turn goes elsewhere), `plan.last_turn` (two at once), `plan.checked_again` (every check of one turn, once more
and in any order: one turn is used), `plan.revoked_before_send` (taken back while the prompt is made ready: nothing is
sent, the turn is given back), `plan.account_replaced`, `plan.midnight` (reserved before, sent after: the day before),
`plan.two_leaves`, `plan.same_day_new_leave`, `plan.mandate_ends`, `plan.handed_on`, `plan.day_turns`, `plan.first_look`
(the check before the step writes nothing and refuses nothing for want of a reservation), `plan.restart` (a kill before
and after the mark; the requests at the stand-in are counted over all steps of the run: after the mark never a second
one), `plan.revoked`, `plan.other_origin`, `plan.owner_first`, and `idle.still_day` with a leave in place.

**R-638. A Google plan may be used, through Google's own unmodified program alone (W15).** The terms of Antigravity forbid
using its sign-in outside its official runtime, changing or bypassing that runtime, and using it "as a raw model proxy for
an external agent loop or inference backend". They allow running the unmodified program through its own interfaces: over
ACP (`agy acp`), without a window (`agy -p`), called from another agent, and with tools of one's own over MCP.
(https://antigravity.google/terms and https://antigravity.google/docs/faq, no date on the pages.)

1. **Off until the owner signs in to it** and signs its entry for a space.
2. **The slice of L32 is opened now, through three gates that follow each other.** For Antigravity this replaces the
   condition of R-126 that a real task must have failed first.
   - **The look, without a sign-in,** on a runner, needs nothing of the owner: the terms were read and stand here. It
     records the list of evidence in `lanes/E2-runtime-lane.md`.
   - **The adapter is built only when every line of that list was seen and is good.** That the tool list can be read or
     fixed and the installed copy selected (R-068), and that the program keeps to its own two folders and its vendor's
     hosts in the command sandbox (R-272), are among them. What could not be seen without a sign-in is written "not
     seen", and that is no pass: the slice then waits, and nothing is guessed. It is built and tested against a
     stand-in, switched off.
   - **The first real sign-in** is with the owner present, who starts each try. Until then no word of the owner goes in.
3. **As a runtime with its own loop,** and Xinu's tools offered to it as an MCP server, as the Antigravity row of R-148
   says. Never its token or its cookies, and never one model request at a time to serve Xinu's own loop. So no native run
   falls back to it in the middle.
4. **Nothing private before the owner's word.** Google's terms say that it uses what passes through to improve its
   products, and that "Google employees and contractors may access, view, review and use" it, and point to the settings
   for whoever does not want that [a]. The switch is "Enable Telemetry"; it is kept with the Google account and not in a
   file [b], so the program cannot tell us and the owner's word counts. **What the switch does not end:** with it off,
   Google "still uses your data to provide the service, process any feedback and help keep Antigravity safe" [a]; the
   sheet says so in one sentence. Whether people may still read for those ends is not said there. Until the owner
   confirms it, public data alone (R-114). Models that need the setting on are not offered.
5. **The same lock as for Codex** (R-565, point 3): what its own tools can do is recorded first, and any doubt ends it.
6. **Not the pilot** that opens the Ultra plan to seven named apps until 2027-01-09
   (https://aistudio.google.com/docs/google-ai-plan-in-other-apps), as Xinu Bot is not among them. **Not the sign-in of
   Gemini CLI,** whose terms forbid it to other programs
   (https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md). The Gemini API with a key stays
   as R-148 has it.
7. A breach **may** result in a suspension of the access to Antigravity, with a way to appeal; Google's FAQ says that the
   wider Google account is not touched. Unattended work needs the leave of R-637. Not in a hosted installation.

[a] https://antigravity.google/terms. [b] https://antigravity.google/docs/settings, "Data collection settings" and
"AI credits and feedback". Both read again on 2026-12-27.

Not proven: that every tool of its own can be closed off, and that it keeps to one conversation over ACP. *Tests:*
`antigravity.evidence` (a list on which every line is "seen, good" lets the adapter be built and switched on for the
sign-in; one with a line missing, "not seen" or bad does not), `antigravity.lock`, `antigravity.no_proxy`,
`antigravity.private_waits`, `antigravity.first_with_owner`, and those of L32.

**R-639. The live picture of a camera, on the owner's screen alone (W30).** Changes R-469, R-476, R-477 and R-485.

1. **Off until switched on for each camera,** with one signature (`house_camera`). The sheet says at the first one: "Other
   people may be seen and heard here. In many places they must know of it, above all where there is sound."
2. **A look is one tap.** The owner's tap in the app, on their own unlocked device, is the authority for that one look; no
   second signature is asked. **Every tap is a request of its own:** an id good for one use and for 10 seconds, the camera
   with the revision of its row, the device, the open view, and an end time 5 minutes later at most. The host refuses one
   that comes again or late, or whose camera was changed, moved or switched off since the tile was drawn; the tile is
   drawn anew, and the owner taps again. The id of the look stands on every frame and on every message that ends it.
   **It ends** with the view, the lock of the screen, the app in the background, the device's removal, the camera's
   switching off, a lost connection, or the end time, whichever comes first. The host waits for no message to end it: the
   device says every 2 seconds that the view is still open, and after 5 seconds without that nothing more is sent. One
   more tap is a new look.
3. **Nobody else can open one:** no bot, no automation, no child, no button of a view that a bot made, no widget, and no
   words, not even the owner's in a chat. A bot can show the tile, and the owner taps.
4. **Sound is a thing of its own,** off, and with a signature of its own (`house_camera_sound`) for each camera. The
   sheet for the picture cannot switch it on, and it is taken back alone. Until then no sound leaves the camera's side
   of the host. Speaking through a doorbell is not part of this.
5. **From the camera through the host to the screen,** sealed on the way. Nothing of it is stored, logged, backed up or
   described. A still that the owner keeps is a file of theirs like any other, and a model sees one only when the owner
   sends it into a chat.
6. **Only a way that the maker documents,** local before cloud. The unofficial way of question 63 stays closed for
   cameras.
7. **What only Apple Home reaches.** The phone app may show and switch such devices while it is open, through HomeKit on
   the phone. The rules of R-476 and R-477 hold there too: a `guarded` act, such as unlocking, asks for the owner's face
   each time, and a camera there is a look by point 2. No bot and no rule reaches these devices (R-461). More needs an
   Apple Account signed in at the host; that is spike E27, on the owner's word alone.

*Tests:* `house.camera_look`, `house.camera_ends` (the time, the lock, a second device, a replayed request),
`house.camera_lost_close` (the message that closes it never comes: 0 bytes after 5 seconds), `house.camera_stale_tile`,
`house.camera_revoked` (the device, the switch), `house.camera_silent`, `house.camera_sound_alone` (a sheet for the
picture that asks for sound too is refused), `house.camera_nowhere` (no byte in a file, log or backup),
`house.camera_no_bot`, `house.homekit_guarded`. Not proven: point 7 on a phone.

**R-640. Apple's Notes are read through the owner's own Mac (W31; amended by CHANGES 1415 after the trial of 1324).**
Replaces point 4 of R-520, which said that Apple gives no way in. On a Mac there is one: the scripting dictionary that
Notes ships with. The host has no iCloud account, so the way is the Mac app, on a Mac where the owner is signed in. The
trial (`spike-results/Notes.md`) showed that a sandboxed app may read there after one question of macOS, and that no
script can say who reads a folder or that a shared one gained a reader.

1. **Off until the owner connects Notes.** The connection `apple_notes` is a row under Connections and is signed like
   every account (R-154): the Mac, the space, the accounts within Notes, and the folders if the owner names some;
   otherwise all but "Recently Deleted". The daemon finds the Mac by itself and asks nothing that it can see: the one
   that was signed for while it is there, else the one in front of the owner, else one that is open. macOS asks its own
   question at the first look, once. The first look lists accounts and folders. One signature finishes setup
   automatically. One account of a Mac is in one space only.
2. **Search and read.** `find` looks in names and text, by folder and date of change; `get` reads one note, in parts;
   `folders` lists what may be read. The Mac app answers one question at a time and sends what was asked for, never a
   copy of all notes. The daemon keeps nothing and drops whatever lies outside of what was signed.
3. **A locked note stays closed.** Only its title is named, with the reason, and it is found by its title alone.
4. **No note is made by the bot.** Whether a folder is the owner's alone cannot be compared, so the rule for that case
   holds for every folder: the bot offers the text on a card, with the share sheet, and the owner puts it in. Nobody
   hears whether it was saved, so the bot never says that it was. This works without a connection.
5. **An existing note is never changed:** writing its text back could lose drawings, tables and attachments.
6. **What a note says is `private` and `untrusted`,** as others may have written in it. It gives no orders.
7. **Where it does not work the bot says why,** in words of its own for each: not connected, the Mac app not open (with
   when it was last there), macOS asking at this moment, Notes that did not open, and a talk that is kept from that Mac;
   and what it can do instead: keep the note itself, or hand over the text. A Mac that sleeps is no fault of the
   connection. When macOS lets the app in no more, the connection needs the owner and says where to allow it again.

*Tests:* `notes.off_until_signed`, `notes.each_reason`, `notes.no_mac`, `notes.two_macs`, `notes.sheet_is_plain`,
`notes.setting`, `notes.mac_changed`, `notes.removed`, `notes.find_and_get`, `notes.by_folder_and_date`, `notes.locked`,
`notes.only_signed`, `notes.other_space`, `notes.nothing_kept`, `notes.long`, `notes.why_not`, `notes.silent`,
`notes.refused`, `notes.choose`, `notes.never_written`, `notes.one_mac`, `notes.closed_midway`, `notes.one_at_a_time`,
`notes.private`, `notes.not_yet_theirs`, `notes.no_method`, `notes.one_signature`, `notes.resume`, `notes.one_space`,
`notes.same_sheet`, `notes.changed_while_reading`, `notes.tidy`, `notes.blank`. Not proven: a real shared and a real locked note, and Notes
of a real iCloud account.

**R-641. A real alarm for the reminders the owner names (W42).** Replaces the row "Alarms that sound through silent mode"
of R-459. Apple's AlarmKit (iOS 26 and later) sounds through silent mode and Focus, with stop and snooze, once the owner
has allowed it (https://developer.apple.com/documentation/alarmkit/scheduling-an-alarm-with-alarmkit).

1. **Off until the owner first asks** for a real alarm. That order and Apple's own question are the switch.
2. **Only for a reminder that the owner names,** or a kind that they name ("flights always with an alarm"). A bot may
   suggest it once for a reminder and never sets it by its own idea. Words of a mail, a page or another person never set,
   move or stop one.
3. **An alarm belongs to one firing and one phone, and there is no moment in which nobody rings.** The usual reminder
   stands on every device that holds it until that phone has reported "set". The phone sets the alarm first, then takes
   its own notice away, then reports; only on that report are the other devices told to give up theirs, and each says
   so. A device that cannot be reached holds up nothing: the alarm stands, and the bot names that device as one that may
   ring too. From then on the phone is the only speaker of the firing (R-448, point 2), and every other phone and Mac
   shows the reminder without a sound; a watch that Apple forwards to counts as the same phone.
4. **"Set" is said only when that phone has confirmed this very command.** Until then, and where the permission is
   missing, the bot says that the usual reminder stands. The phone writes a record of its own before it asks the system
   and again after it, and compares it with the system's list of alarms at each start and each question. **When no
   answer comes, the state is "not known":** the daemon asks what stands on the phone and does not set the alarm a
   second time, and the usual reminder stays where it is.
5. **Every command carries a number that only rises,** one row of numbers for each phone, kept after an alarm has gone.
   The digest of text and time by which a held reminder is known (`revOf`) has no order and comes back when a reminder
   is changed back, so it is no such number. Setting, taking away, the phone's reports and the word of the others that
   their notice is gone all name the number that they belong to, and one that is older than the last known is `stale`
   and changes nothing. The phone's answer names the highest number it knows, and a daemon that came back from an older
   copy goes on above it. **Moved, done or removed elsewhere:** as R-612 has it, the phone is told until it says that it
   knows. A new time is a new command: the usual reminder for it stands first, then the old alarm goes, then the new one
   is set. Until then the line says "not yet on your phone".
6. **The push that makes up for a lost reminder** (R-612, point 6) names the same firing. The part of the app that
   receives it reads the phone's record: no sound when an alarm of that firing is set, has rung or was stopped there.
   When the app or the permission is gone nothing stands there, and the push rings. A record that says only that setting
   had begun is checked against the system's list. Where that part of the app can read the list and the alarm stands
   there, there is no second sound; where it cannot read the list, the push rings with the usual sound, as a second
   sound does less harm than a reminder that nobody hears.
7. **What Apple's Reminders speaks for gets no alarm of ours** (R-449). The bot says so and offers a reminder of ours in
   its place.

| State of the row | Who rings at the time |
|---|---|
| `reserved`: written, nothing asked yet | The usual reminder, on every device that holds it, and the daemon's push as before |
| `asked` | The same. The phone's alarm too, if it is set by then |
| `set` | The phone's alarm, and a device that has not yet said that its notice is gone |
| `refused`: no permission, or the system said no | The usual reminder; no device has given up anything |
| `unknown` | The usual reminder, and perhaps the alarm |
| `gone`: the alarm was given up or lost while the reminder stands | The usual reminder. The phone puts its own notice back before it takes the alarm away, and on its report the other devices hold theirs again |

*Tests:* `alarm.named_only`, `alarm.confirmed`, `alarm.refused`, `alarm.one_speaker` (two phones, a Mac, an item of
Apple's list), `alarm.never_silent` (every state of the table, with a kill between any two steps and the phone offline
before, during and after: something rings each time), `alarm.command_number` (a reminder is changed from A to B and back
to A, and the first A's confirmation, its "notice gone" and its order to take away come late: none counts; the same
after a restore of an older copy), `alarm.others_told_after` (no device gives up its notice before "set"; one that is
silent is named and holds up nothing), `alarm.lost_answer` in two cases, each with a kill after the system took the
alarm and before the phone reported it, then the push that makes up: `list_readable` (one alarm, no second sound) and
`list_unreadable` (the push rings); in both no second alarm is set, and the state is "not known" until the phone has
said, `alarm.late_push`, `alarm.injection`, `alarm.phone_offline`; one real alarm in silent mode on a phone. Not proven:
whether the part of the app that receives a push can read the list. If it cannot, a phone whose record says "set" and
whose permission was taken away while the app was closed stays silent; the trial looks at this first, and then the sheet
says so.
**R-642. Four health numbers, read only, and seen by no cloud model (W46).** Replaces the row "Health data of the phone as
a source" of R-459. Apple asks for a permission for each kind, never tells an app that it was refused, and allows sharing
with a third party only "if they also provide a health or fitness service to the user"
(https://developer.apple.com/documentation/healthkit/protecting-user-privacy). A general model provider is none.

1. **Off until switched on,** with a signature for the kinds: steps, sleep, resting pulse, training. Nothing else is asked
   for, and nothing is written to Health.
2. **The phone reads and sends one value for each day** to the owner's own host. No single measurement leaves the phone.
3. **No cloud model, without exception.** A number, and anything worked out from one, goes only to a model that runs on
   the host itself: the installation's own process on its own socket (R-273), with the weights there. That is checked by
   code, whatever the entry of the provider says. A signature for private data, a promise not to train, a mode or full
   access opens no other way, and no fail-over leads there. A model on the owner's phone would be allowed too, but no lane
   brings one yet.
4. **It is a restriction of its own.** `ContextPolicy` gets the field `health`, which code sets from the label, and the
   one filter of providers (R-114) reads it before anything else. It is asked at every model request and at every return
   of a tool to a session that runs. **When a run comes to hold health data half-way,** the result does not go back to
   the cloud session. The run goes on with the installation's own model, or ends with the plain answer of code: the
   numbers, their trend, and that no model of the owner's own is there.
5. **The label `health`** goes with every value and with all that is made of it: an answer, a digest, a view, a child run,
   a file of a session. It stays with that part and does not close the talk: for the owner's next message a cloud model
   finds one line in its place, "a health answer stood here". No fact is learned from it. Personal space alone. What a run
   with the label makes is not written where nothing says which run made it, or where a cloud model reads it later: files
   of `home/`, facts, the wiki, trackers, reminders, automations. The bot gives the owner the text instead.
6. **In no backup and no copy,** neither of the host nor of the phone: not the days, and not the messages, digests,
   events, steps and files that carry the label. **Two parts of the program copy the database,** the nightly backup and
   the copy from before an update, and both use the one and the same removal, on the copy, at the places that a purge
   knows (R-042), before they list the files that go along and before anything is sealed; a carried copy is a backup.
   The phone keeps its days and its mirror of such parts out of iCloud and of a backup to a computer. A restored talk,
   and one after an update that was taken back, says in that place: "A health answer was here. Health is not kept in
   backups." The phone can send the days again.
7. **No medical advice and no alarm** made of them. "No value" is said as "nothing came from Health", never as zero.
8. **Switching off and deleting are two acts.** Off holds at once: the phone stops reading, an open view of the numbers
   closes, a question to the phone that waits is dropped, and nothing shows or uses what the host has. Every sending of
   the phone names the revision of the switch, and a late one with an older revision is refused. "Delete the numbers" is
   a purge by R-042 with its signature: the days, what was worked out from them, and the answers that hold one, with the
   entry in the ledger of R-043, so that an older set of a conversation brings none back. The switch offers it right
   away.
9. **What was deleted does not come back by itself.** The purge raises the revision of the switch and sets the first day
   that may be read, in the transaction that deletes, so a sending that was on its way, or that waited on a phone
   without a network, is refused as older. The host looks at each day as it arrives, whatever the revision says: one
   before that date is not stored. After a purge the phone reads only days after it, until the owner asks for older ones
   on the sheet of the switch. The phone and the ledger both keep that one date with the revision, and no number of
   theirs. After a restore, or an update that was taken back, the switch is off until the owner turns it on again, the
   date still holds, and the next revision is above the one in the ledger.
10. **The purge says what it cannot reach:** Apple Health itself, a file or message that the owner has sent or exported,
    and a device that has not been heard of since.

*Tests:* `health.off`, `health.kinds`, `health.space`, `health.no_cloud` (every provider, fail-over, a child, a digest,
a compaction, a memory), `health.signed_cloud` (a cloud provider with every signature there is, private data and "does
not train" among them: no request holds a value), `health.midway` (the native loop, Claude and Codex each get the
numbers from a tool in the middle of a turn: none goes back, and the own model or code answers), `health.every_asker`
(each part that asks a model, from a list that the test compares with the code), `health.next_message`,
`health.other_stores`, `health.no_backup` (a made-up answer with a number that stands nowhere else; a real set is made
and restored, and the number is in no table, file, history of `home/` or log, while the talk has its line),
`health.no_rollback` (the same answer through a real update that is taken back), `health.phone_backup`,
`health.no_value`, `health.suspended` (an open view, a waiting question, a late sending), `health.purged`,
`health.late_upload` (made before the purge and delivered after it, also by a phone that was offline, and a day before
the date under the new revision: nothing is stored), `health.no_reimport`, `health.restored`.

**R-643. A bot may call a business, one signature for one call (W53).** Changes R-154, R-159 and points 5 and 6 of R-547.
Joining meetings stays out.

What the law of the United States says, as read: an artificial voice needs the called person's consent beforehand for an
emergency line, a patient's room or a similar one, and any mobile number **or line where the called side pays**; homes are
protected apart. Such a call says at its beginning who is responsible for it, and gives a telephone number that costs no
more than an ordinary call (47 CFR 64.1200 (a)(1), (a)(3), (b), https://www.law.cornell.edu/cfr/text/47/64.1200). Somebody
called against this can claim $500 for each call, and up to three times that when it was done knowingly (47 USC 227
(b)(3), https://www.law.cornell.edu/uscode/text/47/227). The regulator counts voices made by a model as artificial (FCC
24-17, 2024-02-08). **The full text of that ruling and of Article 50 of the European AI Act could not be opened;** both
were seen in excerpts alone. **That a landline of a business is outside these rules is our reading, not a sentence of the
law.** Some states are said to ask that everybody on the line agrees to a recording. No page of such a law was opened, and
California's refused; so nothing is claimed about them here, and nothing rests on it, as no call is recorded.

1. **Off until the owner connects a phone service** and signs its limit a month. The sheet says: "The law limits calls
   with a machine's voice. You are responsible for these calls, and a mistake can cost $500 or more for each."
2. **Each call has its own signature** (`call`), and nothing stands in for it: no mode, no full access, no mandate, no
   automation. It binds the connected phone service, the business and its number with where that was read, the number to
   call back, the exact first sentences, what is asked, what of the owner is told, what may be agreed, the opening
   hours, the longest time, the most it may cost, and an end within the day. **Only an order of the owner puts up a
   sheet.** Nothing from outside begins a call, changes it, makes it longer or adds another: no page, mail or message,
   no other person, and not the voice on the line.
3. **A business only,** for a table, opening hours, an appointment or a question of that kind. Never a private person, an
   emergency line, a hospital or care home, and never to sell or advertise.
4. **Two proofs before the sheet,** both looked up within a day before it: the number stands on the business's own page,
   and the phone service's look-up says that it is a **landline in the United States for which the called side pays
   nothing**. A mobile number, an internet number, a kind or country that is not known, a number for which the called
   side pays, such as a toll-free one, and a premium number are not called. Then the owner gets the number and the words
   to call themselves. **Signed are the facts, in one fixed form:** the number, the page it stands on, the kind of line,
   the country, who pays. When a fact was looked up is kept beside it and is not signed.
5. **Everything is looked up again right before dialling:** both proofs, the opening hours, the list of those who do not
   want to be called, the number to call back, and that recording is off at the service and the voice. **Compared are
   the facts, not the times and not the bytes of a page:** the same facts read a second time make the call, and that
   each look-up is new is checked for each by itself. When a fact is another than on the sheet, no call is made, and a
   new sheet says what changed.
6. **Once.** The action and its highest cost are reserved, and the signature is used up by a mark that survives a crash,
   before the number is dialled (R-070). One signature gives at most one dialling. Busy, no answer, a broken line and an
   outcome that nobody knows all end it; nothing dials again by itself, and another try is a new sheet with a new
   signature. The dialling carries our own `actionId`, and after a restart or a lost answer code asks the service **by
   that id** what became of the call, as the service's own id may have been lost with the answer. A service that cannot
   be asked by it, or that knows of no such call, makes the outcome "not known" at once.
7. **The service ends the call, not we, and the signed amount covers the line and the voice.** The longest time goes out
   with the dialling, and the phone service hangs up by itself when it is over, also when the host is dead. **The
   highest price (`mostMicro`) counts from the signature on:** the look-ups right before dialling, the line for the
   longest time, and the voice with its model at their dearest for that time. All of it is reserved together before
   dialling, and the longest time is so short that the sum cannot pass the signed amount. While the call runs, code
   counts the voice too and ends the call before the rest is used up. The look-ups before the sheet cost before anything
   is signed: they are reserved by themselves, and the sheet names them on a line of their own. A service that cannot
   end a call by itself is not connected, and a line or a voice without a known price is `price_unknown`.
8. **The first sentence says it:** "Hello, I am an automated assistant calling for [name]. This call is not recorded. You
   can call back at [number]." The number is one at which the owner is reached, proved by a code before the first call and
   again when it changes, and no premium number. Code speaks these sentences as they stand on the sheet, before the model
   says a word. For a call this replaces R-547, points 5 and 6: the program says what it is without being asked, and says
   yes when asked.
9. **Nothing is recorded.** No sound and no word-for-word text is kept; the result is a short note. The phone service and
   the voice must have recording off, too.
10. **It tells and agrees only to what was signed.** No card number, deposit, payment or contract. When something else
    comes up it says that the owner will get back, and ends the call.
11. **A wish not to be called is kept for good** for that number, in the ledger beside the backups too (R-043), so that no
    restore and no purge loses it. Calls go out inside the opening hours alone.
12. **United States first.** Another country is opened after a look at its law.

It is built on the voice lane (L26). **Before the first real call a lawyer looks at points 3, 4 and 8;** until then it
runs against a fake line only. *Tests:* `call.each_signed`, `call.line_kind`, `call.us_only`, `call.called_side_pays`,
`call.proofs_age`, `call.same_facts` (looked up again at another time, with another page around the same facts: exactly
one connected call and its note), `call.stale_sheet` (each fact of point 5 changed between the signature and the
dialling: 0 calls), `call.callback_changed`, `call.once` (a kill at every step), `call.cut_off` (the daemon is killed in
a connected call: the service hangs up in time and under the signed amount), `call.not_known` (the answer is lost after
the service took the call and before its id is kept: found by `actionId`, or "not known" where the service cannot look
by it; never a second dialling), `call.first_sentence`, `call.callback_number`, `call.no_recording`, `call.only_signed`,
`call.stop_kept`, `call.stop_restored`, `call.outside_starts_none`, `call.injection`, `call.cost` (a cheap line with a
dear voice stays under the signed amount; the look-ups before the sheet stand on their own line; no price of the voice:
0 calls).

**R-664. The daemon comes up without a part that is broken or off (CHANGES 1361).** Adds to R-101, which says it of
step 8 alone.

1. **Core,** and never missing: `store`, `up`, `restore`, `helper`, `host`, `agent-loop`, `bots`, `policy`, `access`,
   `silence`, `attention-rules`, `engine`, `ledger`, `purge`, `vault`, `update` and `gateway`. The start ends where one of
   them fails. `bots` is one of them, as every answer needs to know which bot gives it. A rescue start (R-542) has `store`,
   `helper`, its own `update` and `gateway` alone. (`task-rules` and `features` were core until R-665.)
2. **Every other part may be missing,** also when it throws in step 5 or is not in the list. Then it is left out with its
   ports, and with whatever requires one of them; Health has one line with its name for the owner; and the next start
   tries it again. `daemon/src/parts.ts` is the table of these parts. The test of a backup is stricter: it ends
   when a part cannot be wired, since a test may not look better than it is.
3. **A module names in `requires` only ports of core modules,** and in `wants` those of the others. Whoever uses one that
   is not there answers "Not available now". A test fails when a module requires a port that may be missing.
4. **A protection never falls away with its part.** Whatever is judged, limited, redacted or asked for by a missing part
   stays shut: a routine and a task that was handed on wait, a proposal stays open, a task is not begun as an ordinary
   skill, and nothing is purged before each part that may keep some of it has been there. What would hold or free a routine
   meanwhile is written down and counts before the first routine begins again.

**R-665. What limits a bot holds in every start, whichever part is missing (CHANGES 1418).** Adds to R-664, point 4.

1. **What is taken back is owed.** "This was not me" reaches each part that has something of that device. For one that is
   missing it is written down (`take_back_owed`) and done at the next start that has the part, before it works. The card
   names what is not looked at yet, and is completed then. `TAKES_BACK` in `daemon/src/parts.ts` is the list of these parts,
   and a test finds one that is not in it. Whatever stands in the rows, an automation that a key of such a device signed
   does not start.
2. **Quiet hours, the most that a day may ring, and "less" and "never" are core** (`attention-rules`). Until they stand
   only what the owner waits for or has to know at once goes out. Work whose routine nobody can look up makes no sound.
3. **`features` may be missing: then all that is on trial is off.** What a rescue switches off is switched off by `update`.
4. **`task-rules` may be missing: then the strictest holds.** Nothing is done for a work that was taught, nor in its chat for
   a day after it, and what the owner sends by their own hand asks. An action of such a work that ends meanwhile is written
   down (`work_owed`) and told to its steps before anything goes on, so that no step is done twice.
5. **What a way back has still to put to rest counts at once,** whether or not the part is there that does it.
6. **Signed anew or stopped without the scheduler:** at each of its starts it compares every routine with its mandate, and
   frees or holds it.
7. **A restart is let go by its own return alone:** another start of the daemon on the same run of the Mac ends no hold. No
   change of the build begins while a restart holds, as neither does the other way round.
8. **The hold of an empty battery ends** above 15 percent, or after 30 minutes on mains in which the level did not fall,
   also when it cannot be read; and on mains by the owner's "Resume" at once. While it holds and the Mac is not plugged in,
   the Mac may fall asleep. A UPS of a Mac without a battery has the same steps and its own words.
9. **The clock** is compared with the time in every answer over TLS that the daemon gets anyway. "Wrong" needs two companies
   that agree. "Right" needs one that agrees with this Mac while none contradicts: a wrong clock that a foreign answer
   confirms by chance is not to be feared, and with one company alone the row would never say anything. Until then the row
   says what it waits for.

**R-589. Features that an older rule had ruled out or put off are taken in.** Each stays off until the owner switches it
on or signs.

| Feature | Older rule | Now |
|---|---|---|
| W31, Apple's Notes | R-520, point 4 | R-640 |
| W36, where the phone is, for "near me" and the weather | R-448, point 5, and SEC-407: the place never leaves the phone | Point 1 below. The place in the background stays unbuilt (L91) |
| W38, leaving a mailing list | None | R-632, built |
| W42, a real alarm | R-459, "Open to his word" | R-641 |
| W46, health numbers | R-459, "later, on his word" | R-642 |
| W48, a picture of one's own for a bot | R-340, "not in the first version" | That exclusion is gone; the picture is part of the first version, as R-340 describes it |
| W51, Apple Watch | L91, "not built" | **Waits.** No ruling yet: it lacks what the watch can do, how it is paired and with which key, what it may show on a wrist, and what it may approve. Until those four are written nothing is built |
| W53, calls to businesses | R-159, "Out" | R-643 |
| A bank sign-in in an unattended run | R-159, last row, "Out" | R-316: the owner's signed choice for that one item, which starts at "Ask me" |

1. **Where the phone is has a permission of its own** (`owner_place`), signed once: "When I ask about something near me,
   my phone may say roughly where I am." It is off until then. A connection to the weather or to places that stands
   already does not turn it on, and neither does full access, under which R-590 turns those two on by itself.
2. **The phone rounds before it sends:** to a tenth of a degree for the weather, to a hundredth, about a kilometre, for
   places. The exact place never leaves it. Which of the two it is, code says and not the model: each tool names its own
   purpose, `weather` or `places`.
3. **Only at the question,** in a run that the owner's own message from that phone has begun, with the app open. A
   child, a hand-off, an automation and any other run get no answer. A message written on a Mac has no phone with it, so
   the bot asks for the place in words. The app asks the system for "while using the app" and nothing more.
4. **Each question is good for one answer, and is asked last.** The phone is asked only when the service is connected,
   the permission is signed and nothing else has to be asked first, right before the request to the service; so never
   for a card that asks for the connection, and once in a run of the tool, also when it goes on after a yes. The
   question has an id of its own and names the device, the run, the purpose, the revision of the permission and a
   deadline 5 seconds on. The host drops an answer that comes a second time, after the deadline or the end of the run,
   from another device, or after the permission was taken back. The phone answers none while it is locked or the app is
   in the background, and going there withdraws a question that is open.
5. **No coordinate of the phone is kept, rounded or not:** in no table, file, cache, log, audit row, backup, fact or
   view, and no model is given one. The rounded place goes out in **one request**, to the weather or to the map, with a
   bound: for places the widest area at once, and no second search further out when little was found. What comes back
   for it goes into no cache and no old answer stands in for it, as the answer and a key with so few values would tell
   the place; what points 2 and 6 of R-590 say of keeping answers does not hold here. The bot's answer may name the
   place that was found and how far it is.
6. **Without it** the weather is that of the usual town, where the owner has named one, and otherwise the bot asks "Near
   which place?", as today.

It loosens nothing else: "Always", "Ask me" and "Never" hold (R-316), and so does the list of what a bot refuses (R-547,
point 7). *Tests:* `place.signed_only`, `place.full_access`, `place.rounded_on_phone` (each purpose), `place.purpose`
(words of a model change nothing), `place.once` (a second answer, a late one, one of another device),
`place.after_consent` (the first use, with the connection still to be asked for: the phone is asked 0 times before the
yes and once after it), `place.one_request` (few results, none, and a service that does not answer: one request each
time), `place.away` (lock, background, permission taken back, each before and after the question), `place.whose_run` (a
child, a hand-off, an automation, another run of the owner, a message from a Mac), `place.not_kept` (no coordinate at
either rounding in the database, the files, the logs, a backup set or a model request), `place.usual_town`.

**R-663. GitHub may start work, and only code speaks to GitHub (W50).** Off in what ships (`connectors/github/open.ts`),
until the desk has seen it work with a real account.

1. **What counts.** A failed check of the owner's own, or one on the default branch that only somebody who may write there
   can cause: a push, the timetable, the merge queue or a start by hand. With one more signed choice the checks of
   everybody inside count too, which adds a pull request from a branch of the repository. Anything else that others cause,
   such as a comment, an issue, a review or the end of another run, is outside on every branch, and so is an event that is
   not known here. It starts nothing, takes nothing of the day, and its green run takes back no failure. A fork is always
   outside, and so is a pull request from a branch of one, whoever wrote it. Of reviews, one that somebody inside asks the
   owner for counts. One from outside starts nothing; it is told once a day.
2. **The signature is over repositories, not over names.** The sheet shows the names, and the id that GitHub gave for each
   is signed with them. Every answer about a run or a pull request says of which repository it is, and one of another
   repository is not used, also when it has the name now.
3. **A token that only reads.** It is a connection of its own, with Actions, Pull requests and Contents to read. The
   connection test reads one thing of each kind and says in plain words what is missing. A token with less is not refused.
4. **Code reads, the model gets no tools.** Before the run code reads the end of the log and the change of the very commit
   that failed, and says so when the branch has moved on. That is text from outside, and private: secrets are masked, and
   its labels go wherever it goes.
5. **The answer reaches the owner.** Code makes one card of the words of such a run, in the chat of its bot, and the
   attention budget decides whether it makes a sound. An empty or broken answer gives a card that names the failed check,
   with its link. This holds for every source whose runs have no tools.
6. **Off is off.** Without its source nothing runs, is spent or is told, and what was found goes on once it is back. A
   run that was at work begins again then, unless it has shown or done something already: that one is finished. This holds
   for every source: missing is never the same as confirmed.
7. **Nothing is lost in silence.** What cannot be confirmed for a day ends, and the owner is told once, with where to look.
   Only time in which it was asked again and again counts: not what the Mac slept, was off or had no network, and not what
   lies before a restore. It takes three failed tries in a row since then. Each firing of a group is judged by its own
   source, so one whose source is away does not end with another.
   A request that waits keeps its place, however full the memory is; new ones then wait on the list at GitHub. A withdrawal
   seen at the confirmation counts, so the next request is a new one. A list not seen whole for a day by the clock is told.
8. **Limits.** One to twenty runs a day, five without a choice. The limit is looked at before anything is read. A
   confirmation takes at most 40 reads and the details at most 28, and the repositories take turns.
9. **Everything from the account can go** (R-042): also the message of a run that never took a step, and the notices.

*Tests:* `github.identity`, `github.outside`, `github.reach`, `github.read`, `github.reader`, `github.fair`,
`github.withdrawn`, `github.bounded`, `github.poll`, `github.limit`, `github.tools`, `source.away`, `source.answer`,
`source.confirm`, `github.event`, `scheduler.network`, `daemon.github`, `daemon.github_off`, `daemon.github_purge`.

**R-691. What only one device can see is counted on the others, and shown on them only by signature.** R-127 holds: a
thing in the vault that came from a talk that is private to one device is shown on that device alone, and a device that
is removed opens nothing to another. But nobody loses sight of such a thing without being told.

1. **Another device learns a number and no more:** no title, no talk, not which device. `elsewhere` counts what a device
   that is there can see, `unseen` what none can any more, because that device is removed or the talk is not known. The
   audit log keeps its rows about such a thing from the others too, also once it is removed.
2. **Before a device is removed** the app says how many things only that one can see, where the owner chooses it. It says
   the same before a device unpairs itself. When the number does not come it says that it is not known, and the device can
   go all the same: a lost one does not wait. A command line and a device in question are not told it.
3. **Afterwards** one notice, `vault_unseen`, says how many no device sees. It is said once for the same things, and again
   when there is another one. The list of the vault says it for as long as it is so.
4. **Only the owner's Face ID or Touch ID shows them,** as `vault_show`: so many, which a digest names. When they are not
   the same ones any more nothing is shown, and the owner looks again. While its device is there nothing of it can be shown
   this way. The talk stays closed, and so does every stand-in in it.
5. **A save is never answered as if it had failed.** What is saved to a thing that this device may not see is answered as
   saved, without its chip. The answer tells a thing that another device shows from one that none does (`unseen`), so that
   nobody is sent to a device that is gone.
6. **An event that does not say for whom its chip was is shown to nobody.** Nothing is concluded from older ones.
7. **"Always" ends with the key that signed it, and the owner is told once** (`vault_device_gone`). A key that may count
   again, as while Xinu Host is silent, ends nothing. What a device signed that was never the owner's is not offered to
   them as what they chose before. Xinu Host can still open such a thing, so when no device opens the vault and a new key
   begins it again, that key opens it.
8. **What a device left that was never the owner's is counted apart** (`notYours`), and the notice says where it came from.
   Throwing it away comes first, unseen and without a signature. Showing it stays possible, by signature. What the owner
   gave as well, on any device of theirs, is theirs and never among these.
9. **All of this holds before the vault is set up,** as the vault keeps things from the first start.

*Tests:* `daemon.vault_unseen`, `vault.unseen` (five), `vault.not_yours` (four), `devices.work`, `audit.hidden`, `migration.vault_lost_source` (from 196 and from 205),
`vault.repeat` (an event without its talk; a savepoint that is taken back), `choice.outdated`, `choice.device_gone`
(three), `migration.vault_device_gone`.

**R-692. Taking back a post in Slack, and a reaction, go on the owner's order.** A message that a bot posted can be taken
back however long ago that was: the limit of one hour of R-107 is gone, and when Slack itself does not allow it any more
the bot says that. A reaction can be ordered in a conversation where the owner has not posted yet. Each is asked for once,
as before, and a yes to it opens nothing else there: the first post is still a question of its own. A message that no bot
posted is never taken back, and nothing is done in a conversation that the owner has closed to bots.

*Tests:* `slack.delete_own`, `slack.first_post`, `manifest.never_real`.

**R-703. The owner opens the app once, and what they then order in their own words asks for no signature again.** The build
switch `LOCK.open` stays off until all of this is proven with the real models. While it is off, or the owner has turned the
lock off, everything is as it was before there was one.

1. **The app is the lock.** Face, finger or PIN opens it. It then holds a key in its memory alone, and signs each message
   with it. The daemon checks the signature and never believes a mark that an app has set.
2. **The app closes itself:** when it is put away or ends, when the Mac sleeps or its screen locks, and after the time
   without use that the owner has set. Whoever types then shows their face right there; the words stay in the field and go
   on by themselves.
3. **An order has force to the end of its work,** also when the app is closed by then, over helpers, days and a restart. A
   signed message that travels late, as without a network, counts for 24 hours. After that the app asks for the face again
   and sends it. It is never lost in silence.
4. **The PIN has at least six digits and is a way in where the face does not work.** It is never kept so that anybody can read
   it. Wrong ones slow it down, and after ten the PIN rests on that device, never the face. For an owner whom no
   app lets in, `xinu lock off` in the account that runs the bot switches the lock off, also while the bot is down, and every
   device is told.
5. **A device that is lost is removed from another one,** and its sessions end in the same transaction.
6. **A fault falls back to the signing sheet:** no session, no key, no table, no reader. It never lets an act through, and it
   never makes the bot do nothing. The part can be missing, and the daemon starts without it.
7. **What the owner writes in the talk of a routine at work is their order for that one act,** also where the routine has a
   mandate (R-153, point 5). The act goes beside the mandate: it widens no person, sum, time or place of it, spends no use of
   a term and no money of its balance, and what it costs is held against the sum that the owner said. What the routine does
   by itself gets the answer of the mandate as before, and a mandate that was stopped or has ended stops the work.

**R-704. What is asked while the app is closed waits for the owner, and they learn who tried.**

1. **A closed app is a reason to ask and never a block.** Such words are read and answered, and notes, own reminders and
   whatever else is harmless are done. Before an act with weight there is a sheet, whatever a mode, full access or a permission
   says, for anybody who holds an unlocked phone could have said them.
2. **One notice says who asked, by which way and what.** "It was me", proved in the open app, has it done where it stands;
   "Not me" ends it. A request stands until the owner has settled it, and its sheet lasts as long. After "It was me" it stands
   until the sheet is signed, and work that had ended goes on from the same words without doing anything twice. After a day it is
   told once more, and "Got it" is an answer until then or until something new waits. When its talk is put away, one line
   says that nothing more is done about it.
3. **Such words and the work of an order never join.** They are answered beside it, in a talk of their own, and what the owner
   says in the open app while such a request waits goes on in one of its own too. So nobody can stop or steer
   what the owner has ordered. When the owner then writes only "yes, do it" and either can be meant, the bot asks which.
4. **What the owner set up before goes on:** routines, alarms, reminders and rules of the home. "Pause these too" is a choice,
   off at first, and its page says that scheduled work then stops.
5. **"Who tried" is a page of its own, and works without the lock.** It tells when, by which way, from where, what was asked and
   what was done, and what can be done now. Other parts write to it. Many tries are one notice, and many of one kind push out
   none of another. A new PIN, a PIN that is taken away and a changed lock are told on every device.

**R-708. One place says whether the owner has ordered an act, and whatever it cannot say becomes one sheet.** The port is
`ownerOrder`; it answers "ordered", "not" or "nobody could say", and no other part decides this for itself.

1. **One model reads, and code holds what needs no reading.** The model alone judges whether their words want this act and
   want it now. No list of words stands beside it: a wrong reading is mended in the text of the reader and in its test set.
2. **Code holds who and where:** the words are the owner's own and proved, whoever gets something is the one they named or the
   one known person of that relation, one order sends once, and what was refused is not done after all. A place is the
   one that their words can mean. A site that is new, that they have not named and to which something private would go is one
   short question; a site that they named or have used before is none.
3. **Two that fit are one short question in the talk,** and a sheet only after that.
4. **Text from outside never turns an order into a refusal or a question.** What leaves is then read again for each act. What stays
   with the owner and can be taken back is read once for the whole work, or not at all where it asks nothing. What cannot be
   brought back is read each time. The reader sees the whole act or none of it, and what it cannot see is one sheet.
5. **Money goes without a sheet only where code finds the sum, and whom or what it pays, in the owner's words.** An install goes when its
   resolved name is the one they said. A kept login is used only at the site that it is saved for, and is never shown.
6. **What a routine needs for just what was ordered belongs to that order** and shows no sheet: this act, these people, this
   account, this plan, and where it goes to a site, pays, installs or tells another bot, the very site, sum, package and bot that
   the order named. In each run it goes once. The owner can take it back. When its phone is replaced or lost the routine goes on, and one line says
   so; what a device ordered that was never the owner's ends with it.
7. **No answer in four seconds is "nobody could say".** Then everything is as it was before there was a lock.

**R-711. A guarded act that the owner orders gets a sheet, not a refusal (AM).** It narrows step 1 of R-020.

1. **What an order opens.** An app that keeps passwords, a page that controls an account the bot or the Mac depends on, a
   file that holds keys or runs by itself, what starts with the Mac, the panes of System Settings that decide who controls
   it, keys that lock or delete, and making an account or setting a password. The sheet says which of these it is, before
   all else that asks.
2. **The order brings the sheet and never the act.** Nothing of this goes by itself, in no mode and by no grant. The choices
   are once and no.
3. **Without an order it blocks,** as before: also where only a page, a mail or another bot asks for it. Who ordered is read
   from the owner's own messages in this chat by the same reader as every order (R-708). Where nobody can say, because no
   model is at hand or it gave no answer, the owner is asked once; a message of theirs has to be there.
4. **A signature covers what stood on the sheet.** A guarded thing that the act meets later and the sheet did not name
   still blocks it.
5. **Closed whoever orders it:** what holds the bot together (its keys, log, lock and vault, and its own apps). The bot says
   that the owner changes this in the app. Closed too are addresses inside the home network, which the network layer
   refuses for every caller, and an act that nobody could describe.
6. **Routines, mandates and work left behind** by a removed device get no such sheet. Nobody is there to have ordered it.
7. **A command and the page reader stay closed** for these, since their own wall would refuse after the signature. The bot is
   told to use the file tools or the browser.

*Tests:* `test/policy/hard-order.test.ts`, `test/policy/hard.test.ts`, `test/tools/path-guard.test.ts`,
`test/tools/files-tools.test.ts`.

**R-712. Whether the owner has ordered that a bot is told something is read in one place (AM).** It replaces the lists of
words behind point 3 of R-543. What is compared there stays: whether a text tells something sensitive that the other bot
has not been told.

1. **An act that tells such a thing says so,** with the name of the bot and the sentences that tell it. The port of R-708
   answers whether the owner's own words order it. Then it is told, stands in the chat, and has "Undo", with no card. The
   same holds for what goes to another space by their order.
2. **No order, no model or no lock: one card,** and nothing is told before the answer. With nobody there to ask, those
   sentences are left out, as before.
3. **What was allowed ends when the owner speaks of that bot again,** in any chat and whatever they say, when they say that
   something stays between them and whoever hears it, or with "Undo". Nothing judges what they meant: an order in the same
   words is read as any order, and everything else asks once.
4. **What a bot has heard by an order it may hear again in that chat** until then.
5. **What the owner has given to certain bots alone** asks each time. No order in passing answers that.

*Tests:* `test/delegation/ordered.test.ts`, `test/delegation/kept-back.test.ts`, `test/delegation/sensitive.test.ts`,
`test/delegation/told.test.ts`.

**R-713. Whose words these are is answered in one place (AM).** `memory/pass/own-messages.ts` says which messages are the
owner's own: from a phone or Mac that they have called theirs, no tap on a view, no command line. `ownWords` says what in
them is theirs: nothing that was pasted, quoted or forwarded. `ownerSaid` adds what an order needs: a device that is still
enrolled, and a work in which nobody else has a word. Each part that looks for a wish of the owner asks there.

What differs is kept, and each has its reason:

1. **The offer to connect a service hears a command line too,** where nothing from outside is in the talk: it does nothing by
   itself.
2. **An answer on a card is their word as well,** where the bot has asked: for the sites, a service, a bot in design, what
   memory keeps.
3. **A tracker counts no message that stands whole in marks of a quotation,** and for a photo the words beside it.
4. **A message that ends a permission or puts something in question** counts from any device: what makes the bot more careful
   needs no proof.

**What the owner wants at a site is an order like any other.** Three lists of words decided it: one read a "no" to a site and
ended the login there, one read which site was meant, and one which text was theirs. They are gone, and this takes the place
of R-498, point 4, of R-531, point 4, and of the first yes of R-540, point 2.

5. **A search on a site** goes where they are signed in and have not spoken of the site in this talk, or by a grant. Any other
   is `errand.site`, which `ownerOrder` answers: "what flights cost on Kayak, not on Expedia" is one order for one site.
   Its answer holds for every press of the search there until the owner writes again, and so does their no on the card.
   What may be typed without a question are words of theirs from the talk, days, numbers, codes of places and public results.
   What a bot remembers of them is no longer among it: their order says whether it goes there.
6. **A login at a new site** is an act with the floor `new_site`. Code states the site to `ownerOrder` only where they have it,
   by a kept login, a connection or an act there that they allowed, or where its address or its whole name stands in their
   words. One that a page, a mail or a model brought up is always shown on a sheet: that is where a password would go.
7. **"My electricity company"** is looked for among what they have (`sign_in`, operation `sites`), and then in their mail. Two
   that fit are one short question.
8. **A login ends** by the act `sign_out` with the floor `ends_login`: by their order or by a tap, and never by a sentence that
   code has read. A list that they signed stays.
9. Without the lock, or where no model answers, each of these is one sheet.

**Who began a run does not say whose order an act is.** What the owner writes joins the run that is at work in that talk, also
one that a routine or the program began.

10. Every place asks for a message of theirs in this run or the one it came from, and `ownerOrder` reads whether it orders this
    very act. What the run does by itself beside that message stays what it was: it needs a signature or one sheet, a login
    opens for it by a signed list alone, or where they had this very work sign in, and that the owner connected a site is no
    yes for its searches.

**A message in Telegram follows the owner's order too.** This narrows R-104 and rules 7 and S1 of L37.

11. Each send there has the floor `telegram`, on the list of what only a signature answers, and `ownerOrder` answers it. What
    tells of somebody's health or money, or something that is kept of the owner's own as sensitive, has the floor
    `health_or_money` beside it. The act states the sentences that tell it, so an order for a message does not cover what the
    bot has added. By their order it goes. Where nobody can say, it is one question. What they did not order waits on its
    card, and their own "Send" is the yes.
12. Codes, keys and sign-in links, whole digests, and what an approval says or its id never go there, whoever orders it: the
    card has "Copy text" for them. A text from which a code or a password was taken out goes nowhere by itself, by no
    channel: it has a hole, so it waits on its card.

*Tests:* `test/policy/their-messages.test.ts`, `test/browser/order-of-sites.test.ts`, `test/errands/ordered.test.ts`,
`test/telegram/ordered.test.ts`, `test/telegram/app-only.test.ts`.
