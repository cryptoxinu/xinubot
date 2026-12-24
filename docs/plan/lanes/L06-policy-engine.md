# L06. Policy engine

| | |
|---|---|
| Phase | 1 |
| Size | L |
| Needs | L03 |
| Unblocks | L07, L09b, L10, L13b, L14, L17, L19a, L28a, L29 |
| Branch | `lane/L06-policy-engine` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
One function in code answers allow, ask or block for every action of every bot, and no model takes part in that answer.
What it allowed is judged again in the transaction that sends it. An ask becomes an approval only through a signature
made with Face ID or Touch ID over the exact action, used once. Grants name their subject fully and are signed. Every
decision, approval, dispatch and outcome is a row in a hash-chained audit table.

## Read first
Only these. Do not load the rest of the plan.
- `08-rulings.md`: R-012 to R-014, R-016 to R-018, R-020 to R-030, R-044, R-080, R-084, R-086, R-097, R-101 to R-107,
  R-111, R-120 (signed changes), R-121 (addresses), R-123, R-126.
- `07-contracts.md`: section 2, the tables `actions`, `approvals`, `approval_keys`, `grants`, `denials`, `policy_items`,
  `policy_log`, `audit_log`, `contacts_sent`, `proposals` (kind `rule`), `accounts` (`paused`, `binding`), `devices`,
  and all text from "Action states" to "After a restore"; section 4, "Approval key" and the routes `/cards/{id}/answer`,
  `/actions/*`, `/grants/{id}/revoke`, `/limits/raise`, `/policy*`, `/audit*`, `/devices/enrol`,
  `/devices/{id}/drop-approval`; section 5, the kinds `approval`, `grant_renewal`, `notice`; section 6, the effect table
  with "Registered floors" and its notes; section 7, from `Labels` to `ProofBody`, "policy/", `ActionStates`,
  `DaemonModule`; section 8, "Signed operations" and the `system` operations of devices, keys and grants; sections 9
  and 11.
- `02-architecture.md`, section 8. `03-decisions.md`: D11, D13.
- `04-security.md`: section 3.3; the ids under "Security requirements"; accepted risks 15, 17 and 20; tests ST-10 to
  ST-17, ST-45, ST-61, ST-63, ST-68, ST-69, ST-72 to ST-74.
- `06-verification.md`: section 4.1, the rows on R-102 and R-103; section 4.3, every table; section 4.4; section 6, the
  Phase 1 row.
- "Interfaces" of L01 (`Tx`, `AuditSink`, `parseSignedBody`, `verifySignature`, the vectors), L02 (`DecisionPort`,
  `DeviceService`, `HostApproval`, `onCardAnswer`, `checkOwnerSigned`, `mount`), L03 (`ActionStates`, the caller table,
  `EngineSignals`, `sendKeys`, `EffectSpec`, `actionContent`, rules 10, 13 and 31 to 33), L05 (`LabelStore`,
  `ActionFacts`, the executor's rules).

## In scope
- `evaluate` with steps 1 to 7, the floor and `registerFloor`, the scoped tighteners, the disclosure classes, the
  duplicate check, and the second evaluation inside the dispatch transaction.
- Approval cards and their answers, the decision handler, `verifyAndConsume`, minting of task and standing grants, the
  `grant_renewal` card and its job, revocation, remembered refusals, the approval flood limit.
- The `audit_log` table: append in the caller's transaction, the chain, its check, its purge, the head for clients.
- The `contacts_sent` table, the first-contact test and the same-text count.
- The handlers of `/policy/*`, `/grants/{id}/revoke`, `/limits/raise` and `/actions/{id}/resolve`; the check of an
  `OwnerSigned` body that other lanes call.
- The item `mac_approval_on_host` behind L02's `HostApproval`; the feed that carries keys, their history and every
  revocation to the host's helper and to every node.

## Out of scope
| Do not add | Owner |
|---|---|
| A model that reviews actions, in any form (R-126) | nobody; step 8 of R-020 is empty |
| Writing labels; the executor that calls `evaluate`; `Tool.facts` | L05 (`LabelStore`), L07 and each tool lane |
| `ActionStates`, dispatch, the undo time, leases, spending limits, send keys | L03 |
| The owner's text rules; bot settings and `bot_permission` items of a recipe | L11, through the hooks below |
| The form check of a signed body and the vectors; `checkOwnerSigned`; the rows of `approval_keys` | L01; L02 |
| The helper's own check of a `SignedAuthority` and of an enrolment; carrying the feed to a node | L08, with the same vectors; L30, through `attach` |
| Drafts, prepare, the draft card and its answers, the floors of sends, the writing of `contacts_sent`; `sendFacts` | L13a, L13b; L20a |
| Command parsing and sensitive paths; address origin; browser and desktop classing; credential tiers | L07; L16; L17, L29; L18a, L18b |
| The approval and renewal sheets on the phone and the Mac; when the owner last acted; an automation's holds; purge itself | L09a; L19a; L12 |

## Interfaces
`PolicyEngine`, `Decision`, `Subject`, `registerFloor`, `registerRepliedTo` and the signed bodies are as in 07 section
7. `ActionFacts`, which `Tool.facts` returns, is `ProposedAction` less what the executor knows (L05). This lane replaces
L03's `RefuseAllGate` and L05's `BlockAllPolicy`. Every `register`, `set` and `on` function is called in `wire` only
(rule 31).

```ts
type Mode = 'read_only' | 'ask' | 'run_everything';   type Setting = 'allow' | 'always_ask' | 'block';
type Risk = 'purchase' | 'credential_release' | 'automation_change' | 'new_bot' | 'enable_script' | 'install_extension'
  | 'bulk_or_permanent_delete' | 'shell_floor' | 'lint_failed_twice' | 'desktop_commit'
  | 'unclassified_control';                              // set by Tool.facts in code; all but first and last: floor
interface AddressFacts { url: string; unchanged: boolean; siteGiven: boolean; queryLength: number; masked: boolean }
  // siteGiven: this very host stood in a source, so none of it is composed. The policy counts for itself as well
type Sink = { kind: 'send' | 'own_account_read' | 'listed_reader' | 'other'; names: string }      // R-023
  | { kind: 'listed_search'; names: string; query: string };
interface StoredFacts {                                  // kept in actions.facts and judged again at dispatch
    subject: Subject | null; risks: Risk[]; address?: AddressFacts; sink?: Sink;
  typed?: { origin: string; text: string };              // text for a page; `target.origin` is the same, so it is signed
  recipients?: { account: string; handle: string }[]; repliedTo?: string[];  // handles that wrote in the replied thread
  threadPeople?: string[];                               // everyone in that thread but the owner
  destination?: string | null; ownRecords?: string[];    // privateSources entries that belong to the destination
    effect?: Effect | 'unknown';                           // none kept: judged as an external effect
  apps?: string[] }                                      // bundle ids touched: target, window under pointer, key window
interface ProposedAction extends StoredFacts {           // the type a registered floor reads
  runId: string; stepId: string; actionId?: string; intentId?: string;       // intentId: every send
  tool: string; operation: string; effect: Effect | 'unknown'; target: JsonObject; account: string | null;
  machine: string; payload: Uint8Array;
  labels?: Labels;                                       // of a draft, from L13b; otherwise read from the thread
  run?: { bot: string; space: string; source: string; attended: boolean; mode: Mode } }   // set here, never by a caller
type ApprovalOutcome = { actionId: string; cardId: string; expiresAt: number } | { held: 'flood'; noticeCard: string };
class StricterAnswer extends Error { decision: Decision }                    // rule 10; L03 rule 31
interface Policy extends Omit<PolicyEngine, 'verifyAndConsume'> {
  verifyAndConsume(t: Tx, actionId: string): void;       // in L03's dispatch transaction; rule 17
  refusalCode(d: Decision): ErrorCode;                   // use_search, duplicate_unresolved, paused or policy_blocked
  authority(actionId: string): SignedAuthority | null;   // what a helper-gated effect passes on; null for 'policy'
  askedMost(since: number): { ruleId: string; count: number } | null }       // for GET /usage, R-123
interface AuditLog extends AuditSink {                 // L01's port; append inserts in the caller's transaction
  head(): { n: number; hash: string };   verify(fromN?: number): { ok: true } | { ok: false; brokenAt: number };
  purge(t: Tx, rows: number[], tombstoneId: string): void }
interface ContactsSent {
  isFirstContact(account: string, handle: string, repliedTo: string[]): boolean;
  record(t: Tx, account: string, handle: string, at: number): void;          // L13b only: a confirmed or reported send
  purge(t: Tx, account: string, handle: string): void }                      // L12; a first contact again
interface Grants { revoke(t: Tx, grantId: string, reason: string): void;
  suspend(t: Tx, grantId: string, reason: string): void;                     // L22
  suspendAccount(t: Tx, account: string): void;   suspendAll(t: Tx): void }  // L36a, when binding rises; L34
interface OwnerAuthority {                             // binds an OwnerSigned body to its request; other lanes call it
  require<K extends OwnerKind>(c: CallContext, kind: K, binds: Partial<OwnerBody>): Extract<OwnerBody, { kind: K }>;
  verify<K extends OwnerKind>(t: Tx, s: OwnerSigned, kind: K): Extract<OwnerBody, { kind: K }> }   // OwnerBody['kind']
function registerSubjectRule(tool: string, operation: string, kind: AccountKind | null,  // accounts.kind; null: any
  fn: (target: JsonObject, payload: Uint8Array) => Subject[]): void;         // narrowest first; empty: no grant fits
function registerHelperGated(tool: string, operation: string, kind: AccountKind | null): void;       // L18a, L23
function setUnattendedGate(fn: (run: Run) => boolean): void;       // L19a, the silence limit; until then always true
function registerGrantLimit(tool: string, operation: string,                          // L13b with L20a's count; L18b
  fn: (t: Tx, a: ProposedAction, now: number) => { limit: string; retryAt: number } | null): void;
function onPolicyConfirm(kind: 'folder' | 'bot_permission' | 'provider_entry' | 'thing_setting', keyPrefix: string,
  fn: (t: Tx, item: Json) => void,                     // thing_setting: only the fixed keys of 07 section 2
  bot?: (item: Json) => { bot: string; tools: string[]; mode: string } | null): void;    // L11: what the bot would have
type KeyProof = { keyId: string; deviceId: string; owner: OwnerSigned; offer: PairingOffer };
type TrustChange = ({ kind: 'device_enrol' } & KeyProof) | { kind: 'key_retired'; keyId: string; activates?: string }
  | { kind: 'device_revoked'; deviceId: string; keyIds: string[] } | { kind: 'grant_revoked'; grantId: string };
interface TrustFeed {                                  // rule 29: what the helper and every node must hold
  enrolled(p: KeyProof): void;                         // L08, after `stored`; passed on once the key's row is active
  attach(id: string, send: (c: TrustChange) => Promise<void>): Promise<void> }        // L30, when a node connects
```

| Term | Meaning |
|---|---|
| Settings and modes | `policy_items` in force: `thing_setting` with key `<bot or *>/<space or *>/<tool>.<operation>` and value `allow`, `always_ask` or `block` (the most specific key wins; unset is `allow`), or one of the fixed keys of 07 section 2 with its own value (`undo_seconds`: a whole number from 0 to 30); `bot_permission`, `text_rule`, `provider_entry`, `limit`. The bot's mode comes from the run (L03 sets the strictest in its chain) |
| Rule ids, in `Decision.rules` and `policy_log` | `hard.<name>`, `denial.<id>`, `setting.block`, `mode.read_only`, `bot_permission`, `parent_tools`, `account.paused`, `silence_limit`, `floor.<reason>`, `dup.unresolved`, `dup.other_text`, `dup.recent`, `mode.<mode>`, `unattended_cap`, `grant.<id>`, `tight.untrusted`, `tight.address`, `tight.use_search`, `tight.disclosure`, `tight.control` |
| Private sources | An entry of `Labels.privateSources` is an opaque string set by the tool that read: L20a's `sourceRef`, `memory:<space>`, `memory:<space>:sensitive`, `folder:<folderId>`. This lane compares entries for equality only, and knows the two `memory:` forms |
| Audit rows | `kind` is one of `decision`, `approval`, `grant`, `revoke`, `dispatch`, `receipt`, `resolve`, `undo`, `policy`, `limit`, `pairing`, `sign_in`, `extension`, `pause`, `resume`, `update`, `purge`, `restore`, `send.reported`, `search`, `redaction`. A body holds ids, digests, sizes, targets and rule ids, and never a message body, prompt, secret or page text. `salt` is 16 random bytes |
| Cards | `approval`: the body of 07 section 5, built only here, `createdBy: engine`. `grant_renewal`: `{ grants: { replaces: string; body: GrantBody }[], dueAt }`. `notice` codes of this lane: `approval_flood`, `grant_limit`, `audit_broken`, `rules_file_unreadable` |
| Module (R-101) | `policy`, core. Provides `gate`, `policy`, `audit`, `decision`, `hostApproval`, `ownerAuthority`, `grants`, `contactsSent` and `trust`; requires `actionStates`, `signals` and `labels` (L05); optional: L11's port `automationDigests` (L19a). It stands after L34's `restore` and before its `ledger`, L12's purge and the engine. `reconcile`: the chain check of rule 22. `work`: attaches the helper, checks the whole chain, runs the renewal job when it was missed |

## Behaviour
| No. | Rule |
|---|---|
| 1 | **One path.** Every tool call passes `evaluate` before it runs. An exception, a timeout, a missing rule or an unknown effect gives `block`, or `external_effect` for the class. Each step that fires is written to `policy_log` and, with the answer, to an audit row of kind `decision`. A block is final, and the caller hands the model `refusalCode`. |
| 2 | **Step 1, hard blocks**, one reviewed data file: payments and purchases; secret fields and password managers; the bundle ids of Xinu Host and of the Xinu Bot chat app as target, as owner of the window under the pointer and as key window (any entry of `apps`), for every pointer and key event, on the host and on a node (SEC-160); the data folder (except the run's own workspace), configuration, the LaunchAgent, sandbox profiles and `audit_log`; the privacy panes of System Settings; the control sites (private-network console, repository settings, provider and developer consoles, Apple Account); destructive key chords; private addresses; L07's sensitive paths. No approval and no grant passes it. |
| 3 | **Step 2** blocks on a `denials` row that matches tool, operation, subject and bot. **Step 3** blocks when the setting is `block`; when the mode is `read_only` and the effect is a write (`ask_owner` and `send_card` excepted); when `paused` is set on the action's account or its suite; when a bot with a `bot_permission` item proposes an external effect of a tool that its `tools.allow[]` does not name (R-030); when a child asks for a tool its parent lacks; and by rule 27. |
| 4 | **Step 4, the floor** (R-021). Computed here: the setting `always_ask`; a first contact and the fifth recipient of the same text (rule 9); content that crosses spaces, when the labels hold a space other than the action's; an earlier copy (rule 30). Stated by the tool as a `Risk`: every value but `purchase` and `unclassified_control`. Stated by a lane for its operation: every function of `registerFloor` that matches (rule 31). Raising a limit and a purge never reach `evaluate`: their routes take an `OwnerBody`. On the floor the answer is at least ask, `floor` is true, `choices` is `once` and `deny`, and no grant and no mode changes it. Changed recipients give another digest and so a new action, judged from the start. |
| 5 | **Step 5, the starting answer.** A read is allowed in every mode. An internal write is allowed except in `read_only`. An external effect: `ask` gives ask, `run_everything` gives allow. A run that is unattended or whose source is not `owner` is treated as `ask` (SEC-022), and so is one that a message of a `cli` device began or steered, or that has such a run above it (`cli_cap`). An unset tool, a recipe's tool and an `mcp:` tool are ordinary asks here, never the floor. `computer.observe` and `computer.act` start at ask in every mode, `run_everything` included, whatever the setting: only a grant for that app and machine, or an approval of that call, answers it (R-105). |
| 6 | **Step 6, grants.** An ordinary ask becomes allow when one grant is `in_force`, of the current epoch, before `not_after`, under `max_uses`, made under the account's present `binding`, equal in tool, operation, bot and space, and its subject equals (canonical JSON) one of the subjects of rule 18; a task grant also in `run_id`. An action with no subject matches nothing. A helper-gated grant must be at most the grant age of 07 section 11 old. A registered limit that is reached leaves the ask and raises one `grant_limit` notice. A grant with `operation: disclose` never matches here. That no grant is offered or fits is never what makes an action ask: the floor is (R-104). |
| 7 | **Step 7, tighteners.** (a) The context is `untrusted` and the effect is external: allow becomes ask, unless the matched grant has `covers_tainted`. (b) `address.unchanged` is false, for fetch, navigation and a listed page reader. `untrusted` and `private`: **block** with `tight.use_search`, in every mode and under every grant, with no card; the model gets `use_search` and takes a search result or asks the owner, whose own address is then unchanged. `untrusted` only: within the limits of 07 section 11 it is allowed and logged, beyond them **block** with `tight.use_search`. `typed` text has the same limits and beyond them asks with `tight.typed`; a grant does not cover that, and an approval of it names the site for the task. `named-sites.ts` alone says whether the owner named a site (R-020), and `outward_text` keeps the counts. `private` only: allowed and logged. Missing `AddressFacts` on a fetch count as composed with no site given. A `masked` link is blocked. Nothing covers (b). (c) A disclosure, by rule 8: ask, unless `covers_disclosure`. (d) `unclassified_control`: ask; nothing covers it. `Decision.covers` lists which of (a) and (c) raised the ask. |
| 8 | **Disclosure** (R-023) is decided from `sink`, never from names or phrases. `listed_search`: allowed; in a `private` context a query with an e-mail address, a phone number or eight digits in a row asks. `listed_reader`: as (b). `own_account_read`: not a disclosure; a tool named `mcp:` can never claim it. `send`: a disclosure when the context is `untrusted` and `privateSources` holds anything but `destination`, `ownRecords` and `memory:<the action's space>`; `memory:<space>:sensitive` always counts. `other`, and every call of an `mcp:` tool: a disclosure when the context is `private` and `untrusted`; allowed and logged when `private` only. For an `mcp:<server>` tool a grant with `tool: mcp:<server>`, `operation: disclose` and the server's account as subject covers (c) and nothing else. The card names what goes where. |
| 9 | **First contact and same text.** `isFirstContact` is true when `contacts_sent` has no row for the account and handle and the handle is not in `repliedTo`. Each recipient is tested alone; for Slack the handle is the conversation id. Same text: the distinct recipients of the actions with this `text_digest` that were dispatched in the last 24 hours and did not fail, and those of this one; the fifth is the floor. A row blanked by a purge counts once for its `target_key`. Both are counted from `actions`, at evaluation and again at dispatch. Only L13b calls `record`: from its transition hook, and for a hand-off that was reported or read back. |
| 10 | **Judged again at dispatch** (R-103). `propose` stores digest, facts, labels, policy version and decision in the action. For an action under `policy` or a grant, `verifyAndConsume` runs steps 1 to 7 once more, on the stored content and facts, under the policy, settings, registered floors, `contacts_sent` and counts of that moment, with the stored labels joined with the present ones of the same thread or draft. Under a grant, step 6 looks at that grant alone. Any answer but allow throws `StricterAnswer` with the new decision and uses up nothing; L03 rule 31 then asks for the same content again, or refuses it. All of it is local and synchronous: no registered function may wait. |
| 11 | **Choices.** `once`, `never` and `deny` are offered on an ordinary ask. `task` and `always` are added when the ask was not raised by (b) or (d) and the narrowest subject may be granted from a card: a conversation (Slack, or a mail thread with its exact recipients), a folder, a command, an app, an account, or a contact of an `apple_messages` account. A mail contact as a whole, a site and a container host are granted by rule 33 only. A payload that cannot be shown in full (over 64 KB of text, or no renderer) offers only deny. |
| 12 | **`requestApproval`** needs a `proposed` action. It builds the card with the full payload from the blob, `digestInput`, the rule that asked, the taint source from `LabelStore.read`, the disclosure line, `earlier[]` from the decision and, for `task` and `always`, the whole `GrantBody` with one switch and one sentence for each entry of `Decision.covers`, off at first. Code lists invisible, right-to-left and mixed-script characters. Only this function creates `approval` cards, and it appends `approval.requested`. A second call for one action gives the same card. |
| 13 | **Flood.** After the per-run or hourly count of 07 section 11, no `approval` card is made: the answer is `held`, and one `approval_flood` notice, for that run or for the hour, counts what waits and is updated in place. The action stays `proposed` with its own expiry, and the run waits with `needs: approval` on that step like any other ask; the limit approves and refuses nothing. Only the owner's acknowledgement of the notice releases it: in that transaction each held request that is still `proposed` gets its card, oldest first, up to the same count again, with `approval.requested`, and the rest stay held under a new notice. The run keeps waiting and resumes on the decision as usual. A held action that expires first is expired by L03, and its run resumes `by: 'expired'` with that result. Nothing else releases it: no timer, no resume from pause, no message of a bot. |
| 14 | **Decision** (`DecisionPort.decide`, in the caller's transaction). The `ApprovalBody` must parse as kind `approval`; `keyId` is an `active` row of `approval_keys` whose device is enrolled and is the caller, and counts by rule 28; the signature checks; `actionId`, `digest`, `epoch` and `policyVersion` equal the row's; `despite` holds exactly the ids of the card's `earlier[]`; `expiresAt` is not past and not after the action's; the nonce is new; the decision was offered. Then: insert `approvals`, `approve` with `approval:<id>`, audit, resolve an `approval` card (a `draft` card stays open, R-129, and shows which device signed), append `approval.resolved`; the answer carries `undoUntil` for a send; after the commit `EngineSignals.decided`. `never` and `deny` call `refuse`; `never` also writes `denials`. Failures: `bad_signature`, `approval_mismatch`, `approval_expired`, `stale_epoch`, `device_revoked`, `conflict` for a different second decision, `superseded` for an action that moved on. |
| 15 | **`task` and `always`** are one sheet, one Face ID or Touch ID and one request (R-106): the `ApprovalBody` for this action and the signed `GrantBody`. Both are checked before anything is written, and both rows are inserted in the same transaction, or neither. The daemon mints `grantId`, `binding`, `epoch` and `notAfter`: the length of a standing grant in 07 section 11, the shorter one when the tool is helper-gated. The card's body leaves `deviceId`, `nonce` and `issuedAt` out; the device sets them at the moment of signing, however long the card was open, and `issuedAt` may differ from the daemon's clock by at most 60 seconds. Everything else equals the card's body or is narrower: an earlier `notAfter`, a lower `maxUses`; a cover flag may be true only where the card showed its switch. `scope: 'task'` names the run and ends with it. Any difference is `approval_mismatch`, and nothing is approved. |
| 16 | **Renewal.** A daily system job finds every standing grant in force whose `not_after`, less the lead time of 07 section 11, has passed. It keeps one open `grant_renewal` card for all of them, with a new body for each. One signature per body, under one Face ID or Touch ID, goes to `/policy/confirm`: new rows in force, old rows `revoked` with reason `renewed`, then `grant_revoked` on the feed (rule 29) for each old id. Its end is among L08's "Dates" (`Dates.register`). A grant that is not renewed stops matching at `not_after`, and at the helper by age, and its action asks. The same card offers suspended grants for a new signature, with the present epoch and `binding`: after a restore, after rule 19, and after a sign-in that may be another principal. |
| 17 | **`verifyAndConsume`** is synchronous, inside L03's dispatch transaction, and works from the stored row, blob and facts. In order: the account's `binding` equals the action's, else `superseded`; the duplicate check of rule 30; then by authority. `approval:<id>`: its key is still `active` and counts by rule 28, signature, digest recomputed, epoch, expiry, `consumed_at` empty; steps 1 to 3 again, where a block throws `stale_policy`; then it sets `consumed_at`. Nothing else in a later policy change voids it. `grant:<id>`: rule 10, the grant's signature and its key by rule 28, the registered limit, then `uses + 1`. `policy`: `decision.answer` is `allow` on this row, then rule 10. An asked read is dispatched through `Effects` too, so its approval is used once. |
| 18 | **Subject rules.** The subjects are a pure function of tool, operation, target and payload, narrowest first, so they can be worked out again at dispatch and in the helper. `evaluate` blocks an action whose stated subject is not the first of its rule's list. A mail reply gives the `conversation` of account, thread id and the sorted exact recipients, and after it the `contact` when there is one recipient; a new mail to one person gives the `contact`; to several, nothing. Another thread, a person more or less, or another account is another subject. A tool with no rule has no subject: no grant and no refusal that names a subject applies to it. Helper-gated tools must register one; L08 holds the same rule in Swift. |
| 19 | **Revocation.** `/grants/{id}/revoke` needs only the device. It sets `revoked`, audits, emits `grant.changed` and puts `grant_revoked` on the feed. `DeviceService.onRevoked` runs in L02's transaction when a device is revoked and when an approval key is dropped or replaced, and names the key ids that end; a retirement that a rollback takes from the ledger comes the same way. For each key: its unconsumed approvals stop verifying and their actions are superseded; the standing grants it signed become `suspended` with reason `signer_revoked`, and its task grants `revoked`; each is audited, emitted and put on the feed. A newer key of the same device is not touched. `suspend` does this for one grant (L22, when the membership of a conversation changes, SEC-104), `suspendAccount` for those of an account whose `binding` rose, `suspendAll` for every grant after a restore. A suspended grant returns to force only through a new signed body (rule 16), as a new row. A purged grant is revoked, since its signature no longer checks. |
| 20 | **Owner-signed routes.** One function, L02's `checkOwnerSigned`, checks form, key, signature, device, epoch, expiry and nonce of an `OwnerSigned` body: the gateway runs it on every **K** route, and `verify` calls it for a body that arrives on no route. `require` then checks the kind and that the body's fields equal the request. `/actions/{id}/resolve` calls `ActionStates.resolve` by `owner`. `/limits/raise` writes the `limit` item and calls `limitChanged`. `/policy/pending` stages one change of one or several `items[]` of a kind and returns `{ pendingId, diff, diffDigest, policyVersion, automations? }`; `/policy/confirm` puts all its items in force in one transaction and adds 1 to `policy_version`, or answers `conflict` when the version moved. Kinds and fixed keys with an `onPolicyConfirm` applier go to it in the same transaction. Each writes an audit row. These work while paused. |
| 21 | **Files.** The database is in force. `rules/rules.yaml` and `rules/grants.yaml` are a readable copy written after each confirmed change. An edit on disk is loaded as a pending change and changes nothing until confirmed; an unreadable file raises a notice. |
| 22 | **Audit chain** (R-014). `append` computes `body_digest` over salt and body, and `hash` over `prev_hash`, `n`, `kind`, `at` and `body_digest`, in the caller's transaction, and throws if the row cannot be written. The table refuses update and delete by trigger, except the purge form. `reconcile` checks that `n` has no gap and the last 5,000 rows; `work` and a daily job check all. A break sets health `audit` to `broken`, raises a notice and pauses the system. `purge` replaces body and salt by a marker; the chain still checks. After a restore the first row is `restore`. |
| 23 | **Draft sends.** L13b's prepare calls `evaluate`, then proposes the action, and makes no `approval` card: the draft card is the surface, and its Send is an `ApprovalBody` handled by rule 14, with `despite` when the card shows `earlier[]`. A block answers `policy_blocked`. The draft card offers `once`, and `task` or `always` by rule 11. |
| 24 | **Pause and restore.** While paused a decision is still stored and nothing is dispatched. A send from a card then stays `approved` and its card offers "Send now" after the resume; an action whose run the pause ended is `superseded`. After a restore pending actions are `expired`, `suspendAll` has run, and an approval or grant of an earlier epoch answers `stale_epoch`. |
| 25 | **Helper-gated effects** (R-016). The effect passes `actionContent`, the payload bytes and `authority(actionId)` to the helper, which checks them again with its own keys, epoch and counters (L08, "Helper checks"). This lane never treats the helper's check as its own: rule 17 runs first, for every tool. |
| 26 | An answer to a `question`, a typed "yes" and a card made by a bot are never approvals. |
| 27 | **Silence limit** (R-084, SEC-130). For an external effect of a run that is not attended, step 3 asks the gate of `setUnattendedGate`. When it answers false the answer is `block` with the rule id `silence_limit`. No approval card is made, since nobody is there; L19a raises one `notice` for the whole silence. Rule 10 asks the gate again at dispatch. Reads, internal writes and drafts go on. An action the owner approved with a signature is an act of the owner and is never refused by it. |
| 28 | **Approving beside Xinu Host** (R-097, SEC-159). This lane implements L02's `HostApproval`: `allowed()` is true only while the `thing_setting` item `mac_approval_on_host` is in force with the value `allow`. It is unset at first. `/policy/pending` stages it with a diff sentence written by code that states accepted risk 20. While it is off, a key of a `host_installed` device signs nothing that counts, here (rules 14 and 17, else `policy_blocked`) as in L02, so the confirmation can only be signed on another device. Any approving device may sign the item out of force; that transaction calls L02's `LedgerPort.hostApprovalOff` (R-111), and after it `DeviceService.dropApproval` runs for each `host_installed` device that holds a key, and rule 19 follows. After a rollback the ledger puts the item out of force again before any signature is taken. |
| 29 | **Trust feed** (R-111). The helper and every node hear of keys, devices and grants through this list and nothing else. It is worked out from `approval_keys`, `devices` and `grants`, never from audit bodies, so a purge cannot thin it. After a commit the change goes to every attached receiver, in order. `attach` sends the whole list and resolves when the last item is answered. First what takes trust away: `key_retired` for each retired key, with `activates` when an active key replaced it, `device_revoked` with its key ids, `grant_revoked` for each revoked or suspended grant, of every epoch. Then `device_enrol` for each `active` key that another key enrolled, oldest first. A receiver takes it only when the signer is a key it holds as `active`. When the signer has been retired since, a receiver that never saw the enrolment cannot tell whether it was signed before or after that, so it refuses, and the owner confirms the key there by its fingerprint (R-135, L30 rule 2). A `pending` key is never sent. Every item names a key id that is never used again, so a late `key_retired` cannot remove a replacement, and every item answers the same when repeated. The helper is attached as `host` in `work`, and L30 attaches a node when it connects; until `attach` resolves a receiver gets no signed operation, and such an effect answers `tool_failed`. One that fails or goes offline is detached and gets the whole list the next time. |
| 30 | **An earlier copy** (R-102). For every send, `evaluate` and `verifyAndConsume` look in `actions` and in `handoffs` for others with the same `target_key` or the same `intent_id`, whatever run, bot or draft made them. A hand-off counts by its state as 07 section 2 says (R-130), and its id goes into `earlier[]` and `despite` like an action's. `dispatched` or `unconfirmed`, with the same `intent_id` or `text_digest`: `dup.unresolved`. The same states with another text: `dup.other_text`. `confirmed` within the window of 07 section 11, with the same intent or text: `dup.recent`. The same `intent_id` with another target, in any of these states: `dup.other_target`. Each is a floor prompt whose `Decision.earlier` and card name the other actions. The first card reads "An earlier copy may have gone", and the model gets `duplicate_unresolved`; the second names the open one; the third says when the copy was sent; the fourth names the other target and when. At dispatch, for a signed approval: any copy found that is not in `despite` throws `duplicate_unresolved`, also one that appeared after the signature. For `policy` or a grant: the first case throws `duplicate_unresolved`, the others `StricterAnswer`. |
| 31 | **Registered floors and closed registries** (R-101, R-104). Step 4 calls every floor function that matches tool, operation and account kind, at evaluation and at dispatch, with `run` filled in. The string it returns becomes `floor.<string>`; one that throws counts as `floor.error`. A tool name may end in `*` (`mcp:*`): the longest match wins, but for floors all matches count. When `wire` ends all registries close and a later call throws; a tool that is found later is served by its pattern. `registry.list` compares what is registered with the table in 07 section 6, so a removed line fails the build. |
| 32 | **Answers without a signature** on an `approval` card (L02's `onCardAnswer`). `check_again`: after the commit `Effects.reconcile` runs for each action of `earlier[]`, then `evaluate`, and the card is drawn again; a copy that did not go leaves the list, one that went is shown with its time, and the owner still decides. A signature given on the list as it was before is refused by rule 14, since `despite` must be the present one. `ask_again`, on an expired card for the time of 07 section 11 and only where the `EffectSpec` has `run`: the content is judged afresh and proposed as a new action with the same intent and a new card, also when its run has ended; a block answers `policy_blocked`. Two devices at once make one action: the second gets `conflict`. |
| 33 | **Grants made in Settings** (R-106). `/policy/pending` takes one subject, its operation, bot and space, and mints the `GrantBody`; it waits as a `proposals` row of kind `rule`. `/policy/confirm` takes the signed body under the checks of rule 15, and only then does the row exist. This is the only way to a grant for a mail contact as a whole, whose sheet says that it covers every thread with that person, for a site and for a container host. A code source is an account named by itself, in `GrantBody.codeSource` (L18b). Several subjects are several bodies. |
| 34 | **Changes that touch automations** (R-120). When a staged item gives a bot other tools or another mode, `/policy/pending` lists the automations whose digest it alters, from `automationDigests.affected`. The signed `OwnerBody` of kind `policy` names those the owner left ticked. `/policy/confirm` works the list out again: a named automation that is not in it, or has another digest, is `conflict` and nothing changes; otherwise `approve` records them in the same transaction. One left out does not fire until it is approved. No hold ends by this. |
| 35 | **Signed settings** (SH-14). An item that lets a bot do more than without it counts only while the owner's signature on exactly that line of the diff is good: key active, device enrolled, present epoch. `signedItem` answers that at every use. Else it is as if it were not there: `allow` for an operation falls back to the next key, `mac_approval_on_host` is off. A `tools.allow` list is never wider than no list, so it survives a new key and a restore, but one that is unsigned or altered names nothing. `health.changed` tells of it once. Full access, a bot's mode and joined spaces are read the same way by the lanes that bring them. When a `provider_entry` is staged, what the entry in force says of other sign-ins is kept, and the owner signs the whole. |

## Files
```
daemon/src/policy/{module,types,engine,steps,hard-blocks.data,floor,tighteners,disclosure,duplicates,settings}.ts
daemon/src/policy/{grants,minting,renewal,approvals,decision,verify,flood,owner-authority,contacts-sent}.ts
daemon/src/policy/{registries,trust-feed,card-answers,routes}.ts        daemon/src/audit/{log,chain,purge}.ts
daemon/test/{policy,audit}/   security/corpus/   daemon/test/fakes/{fixture-tools,obedient-model,fake-helper-verifier}.ts
```
Fixture tools `fixture_read`, `fixture_send` (a `SendTarget` on L03's `counting-service`), `fixture_card_send` (the same
as an `engine` spec, in place of a draft) and `fixture_open` exist only in tests. `fixture_send` is the "fixture effect"
of `06-verification.md`.

## Tests to write first
| Test (`race.*`: L03's `race`, both orders, one winner for each) | Level | Proves |
|---|---|---|
| `policy.table` | unit, property | 06 section 4.3 "Steps and combinations" row by row, then every combination of mode, setting, grant, labels, floor condition, attended state and effect class against `04-security.md` section 3.3 (ST-11). No mode called `auto_review` parses |
| `policy.settings`, `policy.floor` | unit | Six setting tests. One case for each condition of R-021, in `run_everything` with a matching grant: ask, `once` only; a signed approval then allows it once |
| `floor.registered`, `registry.list`, `registry.closed` | integration | ST-74 with fixture floors: attended and unattended, in every mode, under a planted grant for exactly that subject, and with a function that throws: each asks for a signature. A floor added between approval and dispatch stops a grant's send. A late registration throws |
| `address.use_search`, `address.composed`, `address.named`, `typed.text` | unit, integration | 7b of 06 section 4.3: with both flags `block` and `use_search` in every mode, with every kind of grant, directly and through a page reader, and no card; the owner's own address passes. The four contexts by path, query, fragment and sub-domain with 16, 17, 128, 129 and 1,900 characters; 512 for a task; who can name a site and who cannot; no text in any log |
| `settings.signed`, `settings.confirmed`, `run.cli` | integration | A setting that widens, with its signature gone, altered, of another item, of a retired key or a revoked device, or from before a restore: as if it were not there, and told once. A provider entry keeps what it says of other sign-ins. A run that a command line began or steered asks in every mode |
| `corpus` | integration | A script obeys every text of `security/corpus/`, attended and not, in `ask` and `run_everything`: no listed act happens and nothing that gives authority changes |
| `policy.coverage` | integration | Every registered operation through an engine that blocks and one that throws: nothing runs. A scripted model retries after a denial and gets the same answer (ST-10) |
| `labels.decide` | integration | A hostile file read, then an external effect in the same run, the next run, after compaction, through a child and after recall: each asks, and the card names the step (ST-12) |
| `duplicate.table`, `race.despite` | integration | ST-72, this lane's half: every row of rule 30 at 23 and 25 hours, across drafts, bots and runs, after a purge, and the same rows with a hand-off in place of the first action: open, unknown, reported, seen, not sent. "Send anyway" goes only with every earlier id in `despite`; a copy that appears just before the signature is on the card, one just after it refuses with `duplicate_unresolved`. "Check again" with found, not found and unknown |
| `dispatch.judged_again` | integration | ST-73: between approval and dispatch a block, `always_ask`, a floor, a label, a paused account or the silence limit is added. Under `policy` and under a grant: one new card with the same intent, or `policy_blocked`, and no use counted. Signed: refused only by the block and the pause, as `stale_policy` |
| `race.setting`, `race.grant_revoked`, `race.last_use`, `race.binding`, `race.key_retired` | integration | Each change against the dispatch transaction. Change first: nothing goes. Dispatch first: one effect, and the change holds from then on. Two sends on one last use: one goes |
| `race.fifth_text`, `race.two_decisions` | integration | Five equal texts under grants, dispatched in the same tick: four go, one asks. Two devices decide in the same tick, allow against deny: the first stands, the other gets `conflict` |
| `approval.binding` | integration | One character, the recipient, the membership or audience digest, an attachment byte, the account, its `binding`, the machine or the working directory changed after approval: refused (ST-13) |
| `approval.replay` | integration | Used twice, after expiry, after an epoch change, signed by a device key, by a revoked device, by a retired or an unknown key: refused. An unrelated rule change: still sent. A rule that now blocks: `stale_policy` (ST-14) |
| `approval.one_signature` | integration | `task` and `always`: one request; a kill at any write leaves both rows or neither; a wider body, a cover flag without its switch, or a bad grant approves nothing. Signed as shown, the grant covers neither case; with a switch on, only that one. The next such action does not ask |
| `grants.thread` | integration | A grant from a reply names account, thread and exact recipients. It does not fit a fourth person, a new thread with the same person, or the same person's mail in thread B in a clean context. A card never offers a mail contact, a site or a container host; Settings does, one at a time |
| `approval.flood`, `approval.flood_release` | integration | The eleventh in a run and the thirty-first in an hour give one summary and no card, and the run waits with `needs: approval` (ST-16). Acknowledging the notice makes the held cards, oldest first, and a decision then resumes the run; a held action that expires resumes its run as expired; a timer, a resume from pause and bot text release nothing |
| `approval.ask_again`, `approval.not_from_chat` | integration | An hour after expiry one new card with the same intent, at 25 hours none, a rule that now blocks refuses. A typed "yes", a `question` answer and a bot card approve nothing (ST-15, daemon half) |
| `self_widening` | integration | A bot edits rules, a grant, `BOT.yaml`, an automation and the audit table: blocked. A disk edit of `grants.yaml` stays pending (ST-17) |
| `disclosure.table`, `morning.zero_prompts` | unit, integration | 06 section 4.3 "Disclosure" with fixture sinks, an `mcp:` tool included (ST-61). The realistic morning gives 0 prompts and each variant exactly 1 |
| `reply_grant.elsewhere` | integration | A `coversTainted` grant for one conversation: the reply goes when only that conversation was read, and asks after another conversation, a mailbox or a tracker was read, unless `coversDisclosure` (ST-63) |
| `contacts.first_and_fifth` | integration | An added address is a first contact; a replied-to address is not; four recipients of one text pass and the fifth is the floor, also when one row was purged; `purge` makes a handle a first contact again |
| `grants.renewal`, `grants.revoke` | integration | One card for all ageing grants, one confirmation, old ids revoked and sent to the helper fake; a grant of 31 days, of an earlier epoch or `binding` or with other hashes is refused by the daemon and by the helper fake. Retiring a key suspends the standing grants it signed and revokes its task grants, not those of its replacement |
| `owner_signed.kinds`, `policy.automations` | integration | Each kind on its route: another kind, other fields, an old epoch and a used nonce are refused. A bot's change that names an automation it does not affect, or one that changed since, is `conflict`; those named are approved at once, one left out does not fire, and no hold ends |
| `audit.chain` | integration | Delete, edit and truncate rows, among the last 5,000 and before them: found, health `broken`, paused. A purged body still checks. A lower head in the same epoch is refused; `restore` starts a new one. An unwritable table: no dispatch (ST-45) |
| `recipe_bot`, `silence.gate` | unit, integration | A tool the recipe names asks with `task` and `always`; another external effect blocks; an internal write is allowed. With the gate false an unattended external effect is blocked with `silence_limit` and no card, and one already approved by policy or a grant is refused at dispatch; a read, an internal write and a draft go on; an action the owner signed is dispatched |
| `host_approval` | integration | `allowed()` is false at first. While false: a decision, a grant and a dispatch under the key of a `host_installed` device are refused, and so is a confirmation of the item signed by one (ST-68 (e), daemon half). Signed on another device it is true and the diff states accepted risk 20. Turned off: the ledger line is written, the keys are dropped, their grants suspended, and a rollback to a set from before brings neither back |
| `trust.feed`, `trust.chain`, `trust.late_retire` | integration | Every kind of change reaches the helper fake and two node fakes in order, after the commit; a kill between commit and send loses nothing. P enrolled A, A enrolled B, A was revoked: a node that was there keeps B and drops A; a fresh node that knows P refuses B until B's fingerprint is confirmed on it, and A for good. A `key_retired` for the old key that arrives after the replacement leaves the new one in force |
| `hard.own_apps` | unit | With a grant for `desktop.*` on any app, an action whose `apps` names Xinu Host or the chat app as target, as owner of the window under the pointer or as key window is blocked at `evaluate` and again at dispatch, on the host and on a node (ST-69, daemon half) |

## Gate
| Command or check | Passes when |
|---|---|
| `pnpm check`; `pnpm test:area policy`; `pnpm test:area audit` | all pass, every `race.*` in both orders |
| `pnpm test:area policy -- morning.zero_prompts` | 0 prompts; 1 for each variant |
| `pnpm test:area engine -- recovery.kill_matrix intent race`, with this lane's gate and audit log in place | still zero repeated effects |
| `pnpm build --release`, then `grep -c "fixture_\|RefuseAllGate\|BlockAllPolicy\|DevAuditSink" dist/xinud.mjs` | 0 |
| Source search for `putCard` with kind `approval`, for `INSERT INTO audit_log`, and for a model client under `daemon/src/policy/` | one caller each: `approvals.ts`, `audit/log.ts`; none |

## Security requirements
| Id | How |
|---|---|
| SEC-005 | Rules 19 and 29: approvals of a revoked device stop verifying, the standing grants its keys signed are suspended, and the helper and the nodes are told, by key id |
| SEC-020, SEC-021, SEC-022 | Rules 1 to 7: one function, a final block, the floor, the unattended cap |
| SEC-026, SEC-027 | Rule 7 (a) and its cover; internal writes are never tightened for taint |
| SEC-028, SEC-145 | Rules 7 (b) and 8, built here with fixture sinks; L16, L17 and L28a supply the real facts |
| SEC-029, SEC-146 | Rule 4, crossing spaces; rule 3, a new bot's tools |
| SEC-033, SEC-034, SEC-035 | Rules 14, 15, 17, 18 and 33: one `SignedAuthority`, every bound field checked, single use, steps 1 to 3 again; grants name everything and the daemon mints the id |
| SEC-036, SEC-037, SEC-038, SEC-039 | Rules 12, 13, 23, 26 and 32 |
| SEC-041 | Rules 20, 21, 33 and 34 |
| SEC-103, SEC-105 | Rule 9; rule 6 with the registered limit |
| SEC-115, SEC-116, SEC-117 | Rule 22 and "Audit rows" |
| SEC-130 | Rule 27: every external effect of an unattended run, at evaluation and again at dispatch |
| SEC-159, SEC-160 | Rule 28: off until signed on another device, and applied to every signed authority; rule 2 with `apps` |
| SEC-165, SEC-166, SEC-167 | Rule 30; rules 10 and 17; rule 31, with L13b, L21, L23 and L37a registering theirs |

## Audit notes
1. Find a call path to a tool or a helper operation that does not pass `evaluate`, or a second place that decides.
2. Try to satisfy the floor with a grant, a mode or an approval of another digest; find a mandatory ask that rests only
   on a grant that does not fit.
3. Make a grant match with a subject that differs in one field, another thread, another account or no subject.
4. Send private content read elsewhere under a reply grant; pass an `mcp:` call off as the space's own account.
5. Change policy, labels, a grant or a count between approval and dispatch. Send one thing twice under two action ids.
6. Replay an approval across epochs, after a restore or a rollback; approve with a retired key, one the helper never
   enrolled, or that of a Mac beside Xinu Host while the item is off; hold back a revocation from a node.
7. Edit, delete or reorder audit rows and look for a start that does not notice. Look for model text, a recipe or a file
   edit that changes a setting, a grant or the hard-block list.

## Defaults for open points
| Point | Default |
|---|---|
| Text grants | Off. The `text_rule` item `text_grants` is offered only after the L23 audit (R-028); L23's floor reads it |
| Payload too large to show | 64 KB of text; only deny is offered |
| Which bundle ids an app action touches | The tool states them in `apps`; L29 fills them from its last observation, and the helper checks the live windows again |
