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
| 0 | Scaffold and spikes | L00, then E1, E3, E5, E6, E7 | Nothing yet. Five experiments have fixed the open choices. E2 and E4 run before their lanes in later phases and are not part of this gate (E4 in Phase 5 since R-191; E10 and E12 in Phase 4). |
| 1 | Core | L01 to L10 | Chat with a bot from the phone and the terminal on any API model, with files, a sandboxed shell, approvals, cost and crash recovery. Trial data only: no real account is connected in this phase. |
| 2 | Bots that remember and sound right | L35a, L11, L12, L13a, L14, L34, L36a, L20a, L15 | The Mac app beside the phone app. Several bots in Work and Personal with memory and voices. One real mail account is read, and drafts for it come out in the right voice for the owner to review. Nothing is sent yet. Nightly backup and a proven restore exist before the first real account is connected. |
| 3 | Channels and schedule | L16, L13b, L19a, L19b, L20b, L21, L22, L23, L24, L28a, L36b, L37a, L38a, L38b | Sending mail, calendar, contacts, Slack, Telegram, texting, a directory of outside services, trackers, search and fetch, scheduled and watched jobs. **Milestone "Daily"**: the owner can use Xinu Bot in place of the reference product for accounts reachable by API. |
| 4 | Browser and sign-in | L17, L18a, L18b | A real browser with tab limits and challenge hand-off, owner-assisted sign-in, then stored-credential fill. The full web ladder of journey S6. |
| 5 | Phone polish and extension | L25a, L25b, L26, L35b, L27, L28b, L25c | The full phone app, voice, skills the bots improve, the bot designer and plug-ins. **Milestone "Extended"**. |
| 6 | Reach | E4, L29, L30, L33; on demand L31, E2, L32 | Desktop control on a node, hardening, the soak; the container tier, a virtual machine and vendor runtimes when a real task needs them. |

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
to `superseded` and the draft back to `open`. The approval clock starts at prepare. Edit, discard and prepare are
accepted only while the draft has no action or its action is `proposed` or `approved`; from `dispatched` on they answer
`conflict`. The draft is `sending` while its action is `dispatched` or `unconfirmed`, becomes `sent` on `confirmed`, and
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
| 7 | Tighteners, each with its scope: (a) an `untrusted` context, for external effects only; (b) an address the model composed or altered, for fetch and navigation, in a context that is `untrusted` and not `private`, unless the site was already given by one of the sources named below and the query string is at most 128 characters (with both flags it is refused with `use_search`, R-121; without `untrusted` it is allowed, and logged when the context is `private`); (c) a disclosure (R-023); (d) a browser control that code cannot classify | Turns allow into ask |
| 8 | Empty. A reviewing model may be added here later (R-126) | It could only turn allow into ask or block |

An address taken unchanged from the owner, a search result, or a page, mail, message or file already read is never
tightened, and a new site is not a case of its own. A link that was masked because it signs someone in or resets a
password is not opened this way. A grant with `coversTainted` covers (a) for its own subject; one with
`coversDisclosure` covers (c) for its own subject; nothing covers (b) or (d). When `task` or `always` is offered on an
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
flags, both in a message and in an `owner`-scope fact made from them.

**R-023. Disclosure.** Text that goes outward is classed in code by where it goes. There is no matching of names or
phrases.

- **Listed search providers.** A query to a search provider on the space's provider list runs without a prompt in any
  context. It is cut to 200 characters and recorded in redacted form in `audit_log`. In a `private` context a query that
  holds an e-mail address, a phone number or a run of eight or more digits asks. `04-security.md` records as accepted
  that up to 200 characters a query reach a listed provider.
- **Listed page readers.** What a reader receives is an address, and the site behind it sees that address too. It is
  treated exactly like a direct fetch: R-020, step 7 (b) and R-121 decide, and nothing is cut.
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
  is `private` only, it is allowed and logged. Composed addresses follow R-020, step 7 (b).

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
each. Fact scopes are `owner`, `space:<space>`, `bot:<bot>@<space>` and `thread:<id>`; `facts` and `chunks` gain
`space`, `labels` and (facts) `sensitivity`. A thread has one space for its whole life. To move to the other space the
bot opens a thread there or hands off; content carried across is a floor prompt. `task.handoff` takes
`forwardMessageId`: a hand-off that carries only the owner's own message, copied by code, is not a crossing. Anything
the bot adds is.

Only typed and spoken spans are the owner's own words here. A message that holds a pasted, quoted or attached span is
forwarded as a crossing.

**R-041. Provenance.** `entities`, `recall_log` and `style_events` gain `origin` and labels. Pasted and quoted spans are
stored as ranges on the message block. An owner's direct statement applies at once with origin `owner`; an inferred item
is a proposal; a standing rule needs the owner's confirmation. Precedence in a conflict: `owner`, then confirmed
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

**R-061. Browser profiles.** One profile folder and one Chrome instance per space, started on demand. The tab limits are
global across both. One account per site per space at launch.

**R-062. Browser life cycle.** (The control session and its 15 minutes are replaced by R-199.) States: `active`,
`grace` (ten minutes after the last lease or pin ends; a pinned tab keeps its lease), `stopped`. The memory watchdog stops Chrome at once. Pop-ups and new targets count against both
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
attendees and no invitation replies; provider calendars do those. `apple.notes` creates and appends only. Helper `files`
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

**R-072. Prefix budget.** The cap is 7,000 tokens and the parts sum to 6,600: tools 3,200 (pins included), harness rules
650, owner profile and standing rules 650, bot identity and voice card 900, bot memory 550, skill index 400, connector
index 150, space index 100. The 400 between is the only allowance for tokenizer differences. Editors enforce the
character limits of `07-contracts.md`, section 10, which are sized at four characters a token: profile 1,500 and
standing rules 1,000, `SOUL.md` 2,000 and voice card 1,500, `MEMORY.md` 2,200. The skill index and connector lines sit
last in the fourth system segment. L10 measures with the primary model's tokenizer, fails a bot over the cap and reports
any part over its figure. A desktop session that loads a vendor's computer tools has its own cap of 11,500 tokens.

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

**R-080. Pairing.** States: code issued (five minutes, single use, rate-limited, held in memory only; SEC-003 is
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
tracker and the audit files are in `docs/build/`, which git ignores; `docs/plan/PROGRESS.md` is the public copy and
changes with each merged lane. The auditor writes its findings to its own file there. A test is mutated for an audit
only in a disposable worktree. Nothing is pushed without the owner's explicit approval.

**R-094. Wording.** Public files describe the deployment as a profile (a shared, always-on Mac that is normally locked,
with disk encryption, no automatic login and other workloads under another account), not as facts about one machine. The
feature count is 136. The reviews of the reference product are described as what was observed in a client and in a
static read of part of a repository; neither certifies safety or shows server behaviour. `02-architecture.md`, section
1, lists every outside party that receives data: model providers, search providers, connected accounts, the push service
(encrypted previews) the remote backup destination (encrypted sets) and the private-network coordination service.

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
threads, cards, decisions, read marks, unsent text in a composer, pins, order and sections of the roster, and appearance
of bots. Nothing syncs from device to device. Read marks, unsent text and the roster live in one table outside the event
log, `owner_state`; after a restore they are as old as the backup. What stays on one device: its keys, its permission
settings, window layout, and its outbox.

- A change made in one app is visible in the other, if it is open and connected, within one second at the 95th
  percentile, measured from the daemon's acceptance, on the private network.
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
| 8 `work` | Look-ups of unfinished sends; then each other module repairs its own rows and begins: pollers, triggers, schedules, catalogues, missed jobs, spread over the first minute. Until then it shows as "starting" | that module is off |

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
| CR-L25-3 (app group contents) | Accepted for slice L25c only, off by default: the push key, an encrypted share outbox and, if the owner turns it on, the next trip segment for the widget |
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
send is never retried by a transport or a library.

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
that time leaves an approved action, which waits for the owner. Slack gains `delete_own` for a message Xinu Bot posted
within the last hour, an ordinary ask. The undo time never applies to an action of an automation.

**R-108. Opening Messages.** The compose action works on the phone and on the Mac, through the system's own share
service; where E6 finds it missing on the Mac the button is "Copy and open Messages". The draft becomes `handed_off`
with a handoff id bound to device, revision, account, participants and text. Until "I sent it" or "Not sent", nothing
else may edit, open or send that draft, a restart included. When the Messages store shows the owner's own message with
that text in that chat within 10 minutes, the send is recorded as `read_back`, "sent by you", and nothing is asked. Only
`apple_messages` has this. Telegram shows "Copy text".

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
`yes` or `unknown` a provider receives no context labelled `private`, on any path: turns, fail-over, compaction,
children, the reviewer, embeddings, vendor runtimes. This is about models. What a listed search provider or page reader
may be sent follows R-023. The owner may sign an entry as `no` when their contract says so. This replaces the special
rule for Telegram. Telegram: the owner first opens the new bot through a one-use link from their own Telegram, and only
a connection of that user counts. After a gap or a change of rights a chat's stored history is withheld until that chat
delivers again or the owner says "Keep". A deletion seen at the service is a ledger line; one that could not be seen is
a limit stated on the sheet. Leaving a group is part of what the owner signs at set-up.

**R-115. Other people's descriptions.** The frozen prefix holds no third-party prose. A tool or skill from outside
appears there with a summary of at most 100 characters written on this machine and shown to the owner at approval.
Entries of the shipped directory carry the project's own descriptions and typed schemas and do not taint. For a server
added by address the vendor's text is data: `tool_search` returns it labelled `untrusted`, and the whole schema is
pinned by digest.

**R-116. What memory may believe.** A fact is written at once only from an affirmative statement of the owner whose
subject, predicate, scope, polarity and value the words support. A question, a denial, a guess, a value that only
matches, or anything from an `untrusted` session is a proposal. A proposal that contradicts a fact in force needs
`confirmReplace`, edited or not. When a recall matches an open proposal, the answer carries it in one line with "keep"
and "drop". The Monday card shows at most ten, the most often wanted first, and a proposal no recall wanted for 30 days
closes by itself.

**R-117. A day that costs what it should.** (a) The owner's next message in a thread whose last request is more than 30
minutes old starts a new session: the prefix, the thread's digest (at most 1,500 tokens, with the labels of its sources)
and the last two exchanges word for word; `session_search` reaches the rest. Between turns compaction starts at 40,000
tokens, within a run at 90,000. (b) Starter bots talk with the provider's middle model, write messages to other people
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

**R-118. The first evening.** Both apps have one screen, "Set up", in this order: pair; spending limits; one model key;
"Ask something", which answers before any account is connected; backup; connect accounts; voices. The last three can
wait. Each row shows its state and one button, and the screen is the same on phone and Mac. A real account can be
connected when one backup set exists, the owner has retyped part of the recovery key, and L34's light test has passed on
that set; the owner's full drill is due within 7 days. Further accounts can be added in those days; after them, none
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
every mode.

**R-121. Browsing without questions nobody can judge.** An address the model composed in a context that is both
`untrusted` and `private` is refused with `use_search`: the model goes through a search result, or asks the owner for
the address. It is no longer a floor prompt. Public browsing uses an empty browser context without the space's cookies.
A site the owner is signed in to is a connection with its own descriptor, identity check and per-account permission, and
nothing is read there before the identity is known. A search refused for an account is reported, never repeated in
public. One of the six tries is kept for the browser. At the first launch of a new Chrome version a five-second check
runs; when it fails the browser is off, health says why, and the ladder ends one rung earlier.

**R-122. When things go quiet.** The phone raises its notice at the earlier of 26 hours and 30 minutes after the next
delivery the daemon told it to expect: "Your Mac has been quiet since 02:10. It may be waiting for you to log in after a
restart." Health has a row for automatic macOS restarts and one list, "Dates", with every clock that can stop something
(phone build, Mac profile, developer membership, private-network key of the host, sign-ins, grants, restore drill), each
with a notice 14 days ahead. When the private network is off on a device, the banner says so with a button that opens
its app. A question of the owner is answered while 500 MB are free, without new files or browser. A message that is only
a stop word, typed or spoken, stops the run as the button does. While a run has gone on for a minute the composer offers
"Ask in a new thread", and the primary bot hands long work to a child. A bot can be archived without a signature: out of
the roster and the prefix, automations off, memory kept. Removing one offers "Keep what it knew for the other bots of
this space". A file over the limit is refused before upload with a sentence, and an attachment or voice note that was
not read is listed as not read.

**R-123. Fewer prompts, measured.** The approval of a first post to a Slack conversation also sets that conversation to
`write`, and says so. Two scripted days are gates: signatures other than sends are at most 8 on a normal day in week 1
and at most 3 in week 6. The usage screen names the rule that asked most often this week, with "Change this rule". Slack
digests say which range they cover and what they left out; nothing claims completeness after a gap.

**R-124. The directory.** It starts with the few services the owner names, each proven by a real sign-in; others are
added by address. An entry is of the kind OAuth, key or closed, and each kind has its own probe. Before the one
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
container tier, the macOS guest and vendor runtimes are each opened only when a real task has failed without them. (Since R-191
the node joins in Phase 4 without its screen, and desktop control is built at the start of Phase 5.) L15's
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

**R-128. Nothing moves between the look and the act.** What reads outside notes first what it relies on (a draft's
`rev`, state and action, the account's `binding`, the epoch) and compares it again in the one transaction that proposes.
`Effects` has `freeze` for the slow part and `insert` for that transaction. A change in between proposes nothing and
stores nothing. The hook that marks a draft as sending is part of the dispatch transaction and can refuse it.

**R-129. A draft's card stays open until the draft ends.** A signature decides the action, not the card, so Undo, "Send
now", "Check again" and a new edit work on either device. The first final answer wins for a card, and for a digest for
each item. Commands about a send name its `actionId`. "Send now" counts only for a send that the owner signed, that is
held and has not expired. An expired card takes only "Reopen" or "Ask again", which makes a fresh card.

**R-130. A hand-off counts as a send until someone knows better.** Each one leaves a row without content in `handoffs`,
with intent, target key and text digest, which the duplicate check reads beside `actions`: open or unknown is an
unresolved copy, reported or seen is a recent one. The end of a retention or a purge never says that a message did not
go. A draft whose content was purged can only end: it records no contact and no style, and never opens again. After a
restore every send or hand-off that is still open gets a fresh card that asks for the outcome.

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

## 17. Seventh round: Mac apps, documents, passwords, everything on, and the view of a bot's computer

The owner asked that a bot use the Mac apps the owner pays for, make and polish documents, sign in with what Apple
Passwords holds, have every tool switched on at set-up, and that the owner can watch a bot's computer and take it over.
Rules R-190 to R-199 answer that. Section 16 (R-153 to R-169) and the rules from R-170 and from R-220 are written by
other hands at the same time; where one of them is named here, its final text decides.

**R-190. One way to use an app: the best route first.** A bot asks for an **app job** by its kind, such as "combine
these PDFs" or "recalculate this workbook", with typed arguments. Code, never a model, picks the route from a table
shipped in the signed build, in this order:

| Route | What it is | Used when |
|---|---|---|
| 1. Library | An open library or a system framework that does the job with no app: PDFKit and Vision in the helper, `qpdf`, and the format libraries of the documents lane (R-170 onward) | The table lists it for the job. It works on the locked host |
| 2. Script | The app's own documented interface, through a fixed recipe in the helper: its Apple event dictionary, and for Acrobat its JavaScript through a trusted function the owner installed. Also a Shortcut the owner enrolled by name | The table lists it for this app version, the app is on a Mac that is ready (R-191), and the capability table says it works in that Mac's present state |
| 3. Screen | The app's window, driven by the `computer` tool under every rule of L29 | Nothing above can do the job, and a Mac with an unlocked session is ready |
| 4. The owner | A card that says what is needed and opens the file on the owner's Mac | Nothing above is allowed or able |

- **Cheapest reliable.** A row is in the table only if spike E10, and after it the lane's gate, did the job ten times in
  ten on fixture files with a correct read-back, for that app version. Among such rows the lower route wins. Four jobs
  put Acrobat's script route first, because the owner pays for the better result: PDF to Word, PDF to Excel, redaction,
  and adding form fields.
- **Read back.** Every job ends with code reading the result file with a second reader and comparing it with what was
  asked (the page count, the text of each page, the field values, that a redacted string is gone from text, comments,
  metadata and pixels). A job is `read_back`, `unverified` or `failed`; `unverified` is never reported as done and is
  never run again by code.
- **Typed, not scripted.** No route takes script text from a model (SEC-057 stays). A recipe is fixed source in the
  signed helper; arguments travel as Apple event data or as one JSON file in the job's folder, never joined into source.
  The dictionaries are compiled into the table at build time: asking macOS for a dictionary can start the app.
- **Copies.** A job works on copies in its own folder and writes its result as a new file. It never opens, changes,
  saves or closes a document the owner has open, and never overwrites a file it did not make.
- **A file from outside never opens in the owner's app.** A job with an input that carries `untrusted` takes the
  library route, or an app inside a bot's own computer (R-220 onward) where nothing of the owner is signed in and the
  network is the proxy's. It never takes an app in the installation's own account or on a Mac of the owner: such apps
  fetch templates, pictures and form targets by themselves, past every rule of ours. No private value is filled into a
  form in such an app. With no such route the answer is the route `owner`: the card opens the file for the owner, who
  may do the job by hand.
- **Not a route:** a vendor's cloud service. It is a second product with its own account, and it sends the owner's file
  away. It can be connected later like any service (L36), and then every job that uses it is a disclosure.
- **A Shortcut** is a program the owner wrote, so it runs only when the owner enrolled it by name, and each run is an
  external effect unless the owner marked it "only makes a file". This replaces the last sentence of SEC-060.

**R-191. Which Mac does an app job, and how the owner is left in peace.**

1. Each app has one **home**: the Mac the owner named for it on the screen "Apps", from the Macs that report it
   installed. A job for that app runs there and nowhere else. An app with no home has no script and no screen route.
2. The owner's own Mac takes part as a node (L30a, brought forward to Phase 4): pairing, the trust feed and typed
   calls, without the screen. Desktop control (L29, L30b) moves to the start of Phase 5 and is the last route, not the
   first.
3. **In the owner's hands.** A job waits while its app is the frontmost app on its home, or while the owner used that
   Mac in the last 60 seconds and the app shows a window the bot did not open. The owner is told at once and can tap
   "Run now". An attended job waits 30 minutes at most, an unattended one 24 hours, then ends as `expired`.
4. **Quiet.** The bot starts an app hidden and never activates it, never changes the Space and never moves the pointer
   on the script route. A recipe that needs the app in front is marked so in the table and runs only after 5 idle
   minutes or after "Run now".
5. **A visible sign.** While a job runs, the menu-bar item of Xinu Host on that Mac names the bot, the job and the app,
   with Stop. Stop, Escape twice, and the system's pause end the job within 2 seconds: the recipe is interrupted, the
   bot's own documents are closed unsaved, an app the bot started is quit, and nothing of the owner's is closed.
6. **Asleep, locked, on battery, busy.** No Mac is woken. A sleeping or offline home makes the job wait as in rule 3.
   A locked Mac runs what the capability table lists for a locked session and nothing else. On battery an unattended
   job does not start; an attended one does, unless the battery is under 20 percent or Low Power Mode is on. Under
   serious thermal pressure every job waits.
7. **A window that asks.** A job that makes no progress for 20 seconds stops and reports the title of the dialog it
   found. It presses nothing in it.
8. **Limits.** One app job at a time on a Mac. A job has 180 seconds by default and 900 at most. An app the bot started
   is quit 60 seconds after its last job. The helper's own worker stays at or under 300 MB and runs at background
   priority. The median fixture job uses at most 20 processor-seconds. With no job queued there is no process, no timer
   and no poll: the idle figure is zero.

**R-192. Licensed apps are used as their owner uses them.** Xinu Bot drives a licensed app only on a Mac of the owner,
under the owner's own sign-in to it, for the owner alone, one job at a time, through the app's documented interfaces or
its own window. It is never offered to another person, hosted or streamed as a service.

- **Acrobat.** Adobe's terms for a personal subscription (general terms of 2025-10-03, software terms of 2024-06-18, read
  2026-12-23) allow two activations that are not used at the same time, count a virtual machine as a computer, forbid
  hosting, streaming and remote access by third parties, and hold no sentence on work that nobody watches. Adobe's
  business terms and older licences do forbid operations "not initiated by an individual user". So: one home for
  Acrobat; a job runs only from the owner's own request or from an automation the owner signed; no job runs on one Mac
  while Acrobat is in front on another; and the owner reads the current terms once, with the date, before the script
  route is switched on (as for vendor runtimes, D07).
- **The installation's own account.** Each installation runs in a standard macOS account of its own, which runs
  nothing else. An administrator installs the apps for the whole Mac; the bot's account cannot install or update one.
  The owner signs in to Acrobat, and to Office if it is wanted there, once inside that account, in the vendor's own
  window, by hand: the bot holds no vendor password, and no recipe opens an account, sign-in or purchase window. That
  sign-in is one of the activations the plan allows (two for Acrobat, not used at the same time). The account must be
  logged in for an app to start; the Automation permission and Acrobat's script file belong to that account. Apps
  there are never in the owner's hands, so the waiting rule of R-191 applies only on the owner's own Mac.
- **The host has no Acrobat today.** To give Acrobat its home there the owner does four things, once: installs it
  as an administrator with Adobe's own installer; signs in to it inside the installation's account with their Adobe
  account, which makes the host one of the two activations; opens it once there and closes its first windows; and on "Apps" presses "Install" for the one script file
  and answers the system's question about Automation. If spike E10 finds that Acrobat's interface does not answer
  while the host is locked, its home is the owner's own Mac, and its jobs wait for that Mac (R-191).
- **Without Acrobat** every PDF job but three is still done, by the library, on the locked host: reading, combining,
  splitting, reordering, OCR, compressing, comparing, reading and filling forms, comments, flattening, pictures of
  pages, the place to sign, and PDF to Word or Excel with a plainer layout, which the result says. Redaction is done
  by the library only if E10 proves one; finding form fields in a flat page, changing text in place and sanitising
  go to the owner.
- **Watching a licensed window.** Adobe's software terms of 2024-06-18, still the current ones on 2026-12-23, say in
  section 1.4(B): "you must not: (1) host or stream the Software; (2) allow third parties to access the Software
  remotely". The owner is no third party, and the script route shows no window at all. Whether a live picture of
  Acrobat's window on the owner's own phone is "streaming" the terms do not say. So an app has the mark "window not
  shown", set for Acrobat from the start: a source that shows a Mac's screen leaves that app's windows out of the
  picture for the view, the panel says that the app is working and shows the step and Stop, and control of that
  window is taken at the Mac itself. The owner removes the mark on "Apps", with the date, after reading the terms as
  allowing it or after Adobe has said so in writing.
- **Word, Excel and PowerPoint.** Microsoft states that Office is built to run with a person present and that it does
  not support automation nobody attends; its licence for that exists for business plans only. So their script route
  runs only for a request the owner made in that conversation, on the owner's Mac. Unattended work on these files uses
  the library route.
- **Pages, Numbers, Keynote and Preview** come with the Mac and have no such term. Their dictionaries are small: open,
  export, and for Numbers and Keynote the cells and slides.
- Where an app may not or cannot do a job unattended, the table has no such row, and the library does the job or the
  owner is asked. The table in `02-architecture.md`, section 10, says which for every job.

**R-193. A document, from an idea to a finished file.**

1. **Typed content.** A bot writes a document as a tree of blocks (headings, paragraphs, lists, tables, pictures,
   fields, a place to sign), never as a file. Code builds the file from the tree, the house style and a template.
2. **House style and templates** belong to a space and live in `home/`: fonts, sizes, colours, margins, a logo, the
   sender block and the date and number forms; and templates with named fields and with blocks marked as fixed text.
   A change to either is a commit that can be reverted.
3. **Draft, render, look, fix.** After each build code renders the pages and runs nine checks: a placeholder left, cut
   text, an empty page, a heading alone at the foot of a page, a font that was replaced, the page limit of the kind,
   a field whose value is not on the page exactly, a number, date or amount that comes from no source, and a part
   that would load from outside when the file is opened. Then a model
   sees at most six page pictures and lists defects. At most 3 rounds and 0.30 dollars for a document by default. The
   card says what is still wrong; a document with a failed check is never called finished.
4. **Exact text and figures.** A name, number, date, amount or quoted clause that comes from a source is a field. Code
   reads its value from the source (a tracker cell, a mail, a file page, the owner's own words) and places it; no model
   types it. A figure in the prose that matches no field is listed on the card as unsourced.
5. **Fixed text stays.** Blocks that a template marks as fixed are copied by code. A model fills fields and writes the
   free blocks. A change to fixed text is shown as a marked change and needs the owner.
6. **An edit touches only what was asked.** An edit names its targets by anchors that code resolves. After it, code
   compares the old and new version; a change outside the targets discards the edit (`edit_spill`). In a file the bot
   did not make, every other part of the file keeps its bytes.
7. **Versions.** Every build is a new version that is never changed. Comparing two shows text and pages side by side.
   Undo makes an earlier version the current one. A file given to the owner is a new file with its version in the name;
   if the owner changed it since, that state becomes a version of the owner's first, so nothing of theirs is lost.
8. **A file the bot makes loads nothing from outside.** Pictures are placed inside the file. No remote picture,
   template, font, data link, form target or script is written, in a Word, Excel or slide file, a PDF, an SVG or an
   HTML page; a link that the reader must click is the only address a file may hold. Code checks the finished file
   for this, and a file with such a part is not handed over. In a file the bot did not make, such parts are counted
   and named on the card, and are left as they are.
9. **Only the owner signs.** No route signs, certifies, initials or accepts for the owner, places a picture of a
   signature, or presses a control that does: a hard block in the job table, in L29's classifier and in L17's. The bot
   prepares the place to sign and hands the file over on a `sign_request` card; the owner signs with the Mac's or the
   phone's own tools, and the bot goes on when code reads a signature in that place.
10. **The seam to R-170.** Lane L45 owns the file formats: reading every kind, the patch that keeps every other part
   by bytes, new files, PDF forms and pages by library, and the kept copy of a file before each edit with its undo.
   This rule and R-190 repeat none of that and use it through one port, `Formats`. `doc.read`, `doc.edit` and
   `sheet.*` stay the tools for a file as it is; `document` makes a document from an idea or a template; `app_job` is
   for what needs an app or the Mac's own frameworks, and takes over what L45 answers with `needs_app`.

**R-194. Apple Passwords is tied in through the system's own doors.** Apple Passwords has no interface a program may
read, and none is used: no script, no reading of a keychain, no private call, no browser extension in the bot's Chrome,
and no exported file. It is tied in by the ways Apple documents, each started by the owner on the owner's own device,
in this order:

| Way | What the owner does | What it gives |
|---|---|---|
| **By hand** | The owner signs in themselves, in the view of the bot's computer | Nothing is stored. The session is reused |
| **Fill from Passwords** | On a sign-in card the app shows two fields of its own. The owner picks the login from the system's AutoFill and confirms with Face ID or Touch ID | That one login reaches the helper over the pinned channel, is typed into the exact site, and is deleted. Only with "Keep it", which is unticked each time, is it stored for next time |
| **Bring them over** | In Passwords the owner chooses "Export Data to Another App", selects entries and picks Xinu Bot. The app lists titles and sites, never a password; the owner ticks the logins a bot may have and signs once | Several logins at once. What is not ticked is dropped from memory at once |
| **Repair** | When a stored password is refused, one card asks for "Fill from Passwords" again | No drift that lasts: the next sign-in after a change costs one touch |

- **No file.** A password file exported from Passwords holds every login with its second factors, in plain text, and
  a copy of it may already have synced or been backed up. The app reads none and has no command that opens one.
- **If the transfer of selected entries does not work** on the owner's systems (spike E12), or hands over more than
  was selected, it is not built. The next best way needs no file either: "Add logins" is the sheet of "Fill from
  Passwords" used once for each login, with one signature for up to 20 at the end.
- The bot never creates, changes or resets a password or a passkey, so only the owner's own changes can make a stored
  login old, and each such change shows itself at the next sign-in.
- **Passkeys, second factors and master accounts stay with the owner.** The system gives a passkey only to the
  site's own page on the owner's device. A code seed, a recovery key and a passkey are never taken from a transfer.
  The Apple Account and a password manager's own login are never stored. A site that takes only a passkey is signed
  in to by the owner in the view, and the session is reused.
- **Verification codes.** The code generator of Passwords cannot be read. The owner types the code on the card, or
  names one mailbox or chat for that account, on its own sheet, from which code reads it (L18b).
- A shared password group with an Apple Account of the bot's, and Apple's iCloud Passwords extension in the bot's
  Chrome, are not used: the first has no interface on the bot's side either, the second asks for a code at every start
  of Chrome and would put the whole vault behind the bot's browser. D61 lists what each breaks on.

**R-195. Two ways to sign in, in place of three tiers.** This replaces the stages of R-064 and its two signed
switches. A site account has one setting, chosen when its login is saved and changed later with one signature:

| Setting | Behaviour | For |
|---|---|---|
| **Ask me** | Every use is one approval with Face ID, of that exact sign-in | Any account. The only setting for a bank and for the main mail account, and the first choice under "Ask first" |
| **By itself** | The bot signs in when its work needs it, at most 4 times a day, and each of the first five uses is shown as it happens | Ordinary sites. The first choice under full access (R-163, R-196). It is a term of a mandate (R-153, R-154) |

- **One signature, at the right moment.** Saving a login is one sheet and one signature: site and exact origin, the
  setting, the bot, the source of its codes, and once, on the first sheet, the sentence that the password passes through
  the assistant's own process while it is typed (accepted risk 14). The items `cred.tier1` and `cred.tier2` and the
  separate signature for risk 14 are gone. The audits of L18a and L18b stay as gates of the build.
- **Never stored:** the Apple Account and a password manager. **Stored only when the owner names it alone, on a sheet of
  its own:** a bank and the main mail account, and then with "Ask me".
- **What stays exactly as it was:** the model has one tool, `sign_in(account)`, and sees no secret; the helper releases
  a secret only against the owner's signature, which it checks itself; a fill goes to the exact origin and to one
  visible field of the top frame; the tab is dark from before the release until the field is gone; a code is read only
  for the sign-in under way and from the one source named; two refusals stop the account.
- **Words in a page or a mail cannot cause a sign-in the owner did not allow.** `sign_in` takes an account of that
  bot and nothing else; a page that names a login gets none. "Ask me" is the owner's approval of each use. "By itself"
  is released only to that account's exact origin, when its own page shows a sign-in form in the top frame, and it
  says on its sheet, in a sentence of its own that the owner can untick, "also while the bot reads pages and mail"
  (R-156, point 3): a sign-in always happens in front of a page. What remains is accepted risk 30.
- Signing in by hand in the view of the bot's browser (the former Tier 0) stays and needs nothing stored.

**R-196. "Everything on" is full access: what it turns on, and how macOS is walked through it.** There is one switch:
the choice "Full access" on "Set up", signed once (R-163). This rule adds no second switch and no second sheet. It
says what "every tool, connected app and capability of the Mac that is installed is on" means, and it gives the owner
one screen for what macOS must ask by itself.

1. **The list.** Code keeps one list, `everything.json`, to which each lane adds its rows: every tool and operation,
   every namespace of the helper on the host and on each paired Mac, the screen included, every app on the "Apps" list
   with its home, and the setting "By itself" as the first choice for ordinary sites (R-195). The sheet of full access
   draws its part "What this turns on" from that list, in words, and the signature names the list's version. A build
   check fails when a tool, namespace or app is in neither this list nor the list of rule 2.
2. **What it does not turn on** stands on the same sheet: everything R-163 keeps in force and every row that R-154
   marks "Never"; real money (R-158); the accounts of R-195 that are never stored or always ask; the hard blocks; and
   the acts that are the owner's own in any case: pairing a Mac, connecting an account, installing a connector or a
   plug-in, enrolling a Shortcut, placing Acrobat's script file, and reading a vendor's terms.
3. **Reach** (R-163, point 2). An app job and a finished document that stay in the owner's files have the reach `own`.
   A Shortcut enrolled as `external` and a row marked `disclosure` have `others`. A sign-in has `own`.
4. **macOS still asks for itself.** A system permission is given only in the system's own dialog. "Permissions", one
   screen in Xinu Host on each Mac, walks them in the order below, one row and one button each, and shows a check that
   code makes for each row. No prompt appears before its row's button (SEC-059). The screen is the same for an owner
   who chose "Ask first"; there each namespace also keeps its own switch.
5. **Order:** notifications; start at login; Accessibility; Screen Recording (both before the one restart of the helper
   that they need); Automation, one prompt for each app on the "Apps" list, which the guide starts hidden one by one;
   the folders the owner picks in the system's own panel; Calendars, Reminders, Contacts; Full Disk Access last, since
   it is set by hand; then, for each app, its own step: the one script file for Acrobat, and one opened folder for
   each Office app. On the iPhone the app asks in this order, each at its first use: notifications, Face ID, the
   camera for pairing, the local network, and for voice the microphone and speech.
6. **Numbers.** The host is done in at most 8 minutes and 14 taps on our own controls, the owner's Mac in 5 and 9,
   system dialogs counted apart; after the pass every row's check is true, and "Set up" shows the row `permissions`
   as done.
7. **What arrives later is not on by itself.** A tool, namespace or app that a later version brings starts as it would
   under "Ask first" and raises one notice, "New since you chose full access". Its button signs the same choice again
   for the new version of the list and shows only what is new.

**R-197. The view is written against one small interface.** A bot's computer is whatever fills `ComputerSource`
(`07-contracts.md`, section 7): a list, start and stop, frames with their size and time, input events, who holds
control, and what changed since a hand-over. The "Computer" screen, the stream (R-198) and the hand-over (R-199) use
that interface only, so they are the same for every kind of computer. Lane L54a builds the view first in Phase 4, in
both apps, against a scripted source; lane L17 then registers the browser, one computer for each space, as the first
real source and builds no view of its own. What a bot's own computer is beyond the browser, its
life cycle, the source of its picture and the sink of its input, is decided under R-220 onward and is not decided here.

**R-198. Watching: the picture and what stands beside it.**

1. **"Computer"** is one screen in both apps. It lists every computer of R-197 with its name, the bot at work, the task
   in a sentence and a small still picture, renewed every 10 seconds while the list is on screen and never otherwise.
   Opening one shows it live, awake or not: a sleeping one is started by the owner's tap.
2. **Beside the picture:** the task in one sentence, the present step, what the bot will do next, the bot's own
   cursor (drawn by the app from its position, so that it is never part of the pixels), and Pause, Stop and Take over.
   "Last steps" replays up to 20 steps of the bot as small pictures with their labels.
3. **The picture** is what the source offers. For the browser it is the page as Chrome paints it, as JPEG frames, with
   the tabs and the address drawn by the app. A source with a hardware encoder may offer H.264; the app takes both.
   Full screen, pinch to zoom, rotation, and picture in picture on the iPhone, where the picture goes on and input does
   not.
4. **Targets.** On the home network: first picture within 1.5 seconds of the tap for a computer that is awake and 5
   seconds for a sleeping browser; 15 frames a second, 30 while the owner holds control; at most 250 ms from a change to
   its picture. On mobile data: 3 seconds, 5 to 10 frames, 600 ms. Below 200 kbit/s, or with a round trip over 800 ms
   for 3 seconds, the app shows still pictures, one for each change and at most one a second, and says so.
5. **Nothing runs unwatched.** A source captures and encodes only while a stream is open; a stream closes 3 seconds
   after its last acknowledged frame. With no viewer the count of frames, capture sessions and timers is zero.
6. **Nothing is kept.** Frames exist in memory on their way to the device and in no blob, log, event or crash file.
   The last steps are held in memory, hold only steps of the bot, and are dropped when control changes hands and when
   the run ends. A recording exists only when the owner switches "Record" on for that run; it is the owner's blob,
   marked `private`, leaves out every stretch of the owner's control, and is deleted after 7 days unless kept.
7. **Only paired devices,** over the authenticated channel (SEC-071), and at most 3 viewers of one computer. From a
   take until the hand-back only the device in control sees the picture: every other viewer, the small pictures of
   the list, a recording and picture in picture stop in the same step as the bot's own view, and frames still
   queued are thrown away. The app
   covers the picture when it leaves the foreground and while the phone's screen is recorded or mirrored, until the
   owner taps "Show anyway". The Mac app asks the system to leave its window out of shared and recorded screens.
8. **"I need you for a moment."** A bot that is stuck asks with a `screen_help` card and a push; one tap opens that
   computer. At most 3 such cards for a run.
9. **"Show me once"** is not in this version. It needs a kept recording of the owner's own actions, which rule 6
   forbids by default, and the review of a skill, which L27 brings. It is listed under "Later" in lane L54 with its
   design: the owner switches "Teach" on, does the task, and the typed steps, never the keys of a password field,
   become a draft skill that the owner reviews.

**R-199. Taking over and handing back.** This replaces the control session of R-062 and its 15 minutes.

1. **One holder, counted.** A computer has one holder, `agent`, `owner` or `none`, and a number, `gen`, that rises at
   every change. Every act of the bot and every input of the owner names the `gen` it saw. The place that delivers input
   is the only judge: it applies what names the current holder and `gen`, and answers `stale_control` to the rest.
2. **Take over** is one tap on a paired device, at any time. Where the computer holds a sign-in of the owner, as a
   browser with a signed-in site or a Mac's screen does, the tap is followed by one Face ID or Touch ID: a signature
   of the approval key over that computer, that device and that take, which the judge checks itself. It holds until
   the app leaves the foreground, the owner hands back, or another device takes control. Without it the owner's
   input reaches only public pages and a challenge that waits, so watching, a public page and a bare CAPTCHA stay
   free. What the owner does in control is the owner's own hand and is judged by no policy, which is why a signed-in
   computer asks for the finger that a send would ask for. The judge first sets the holder and the new `gen`, then
   drops the bot's queued acts. An act in delivery ends its present event, so a button that
   went down comes up, and is recorded with its true result. The bot's run waits as `owner_takeover`. From the tap to
   the first input that counts, or from the Face ID where one is asked: at most 300 ms on the home network.
3. **No clock on the owner.** Control lasts until "I'm done", Stop, or the revocation of the device. A single owner on
   a paired, unlocked device gains nothing from renewing every 15 minutes.
4. **A lost line.** The device sends a beat every 5 seconds. After two missed beats the judge lets every key and button
   up and takes no more input of that `gen`. The holder stays `owner`, so the bot cannot step into a half-typed form.
   A device whose app stayed in front goes on with the same signature; one that left the foreground signs again.
   After 10 minutes without a beat the holder becomes `none`, one push asks "Hand back?", and the bot still waits. A
   call that comes in, the app closing and the phone locking are the same case.
5. **Exactly once.** Input comes in batches numbered from 1 within a `gen`. The judge applies each number once and in
   order and acknowledges it; the device sends again from the last acknowledged number. Control that changes hands 100
   times loses, repeats and misdirects no event.
6. **Hand back** is "I'm done", with a line of the owner's own if they wish. The `gen` rises, the holder is `agent`, and
   every earlier observation of the bot is void. The run is told the origin of each tab, or the name of each app, at
   both ends, with no path, query or title, and the owner's line, and must observe again before it acts. Nothing the
   owner typed or saw is recorded. What the bot then sees of a signed-in page is `private`, as it was before.
7. **While the owner holds control** the bot can neither act nor observe: no picture, key or text of that time reaches
   a model, a log or the disk (SEC-048). If a password field still holds a value at hand-back, that tab or window stays
   dark for the bot until the field is gone, and after 60 seconds the owner is told (SEC-054).
8. **Approved is checked again.** An action that was approved and not yet carried out when the owner took over is
   judged again at dispatch (R-103); if the page or window it names is no longer the same document, it is `superseded`
   and the bot proposes it anew.
9. **At the Mac.** The owner's own mouse or keyboard on a machine is a take by that machine, under L29's 200 ms, and
   Resume there is the hand-back. A second device that wants control is told who holds it and must confirm.
