# Contracts: the names every lane shares

Status: version 3 (2026-12-23). `08-rulings.md` records why each rule here is as it is; rule numbers such as R-013 point
to it. This file fixes the names of tables, events, routes, cards, tools, interfaces, helper operations and files, so
that lanes built in separate sessions fit together. Lane L01 turns sections 2 to 5 into the schema in `proto/` and the
first migrations. From then on `proto/` and the migrations are the source of truth, and this file is updated in the same
pull request as any change to them. L01 also generates `proto/INVENTORY.md` (tables, events, routes, cards, tools,
helper operations) and marks every column and file as `content` or `metadata`; CI fails when it differs from the lists
here (R-042, R-085). A change here is a change request (`05-build-plan.md`, section 1.4). Sections 7, 8 and 10 give the
outline of interfaces and files; where the brief of the lane that owns one gives a fuller definition, the brief governs
and this file is brought into line when that lane merges.

## 1. Conventions

- **Ids.** `<prefix>_<ULID>`: `thr` thread, `msg` message, `run` run, `stp` step, `act` action, `apr` approval, `crd`
  card, `drf` draft, `dev` device, `occ` occurrence, `fct` fact, `chk` chunk, `ent` entity, `prp` proposal, `tmb`
  tombstone, `sty` style event, `tsk` task, `rec` tracker record, `wks` wiki source, `wkp` wiki page, `wkl` wiki line,
  `lse` lease, `grt` grant, `acc` account, `fld` folder. Bots, spaces, voices, automations, skills and trackers use
  slugs (`^[a-z0-9][a-z0-9-]{0,63}$`). Blobs are named by SHA-256. The primary bot has the slug `primary`.
- **Time.** UTC milliseconds in the database. Schedules store the IANA zone beside the expression.
- **Money.** Cost is integer micro-dollars. A tracker field of type `money` is an integer in minor units plus an ISO
  4217 currency code: `{minor, currency}` (R-053).
- **Tokens.** In `usage`, `input` counts uncached input tokens only; `cached_read` and `cache_write` are separate.
- **Origin.** `owner`, `agent`, `untrusted`, `imported`, `system`. Set by code, never by a model. In a conflict the
  order is `owner`, confirmed `imported`, `agent`, `untrusted`; within a rank the newer wins (R-041). `system` marks
  rows that code writes; no fact has it, so it has no rank.
- **Labels.** `{spaces, private, untrusted, privateSources}`, stored as json. `privateSources` lists the accounts,
  conversations and stores that private content came from. Whatever is made from labelled content carries the union of
  the labels it was made from, and a thread's labels are the union of the labels read into its context. Taint follows
  content, not author: a row of origin `agent` made in a clean context is not untrusted. The owner's typed or spoken
  words, and an `owner`-scope fact made from them, carry no space and no flags (R-022). The always-loaded files do not
  set `private` (R-025).
- **Fact scope.** One string: `owner`, `space:<space>`, `bot:<bot>@<space>` or `thread:<id>` (R-040).
- **Channel.** `mail`, `slack`, `text`.
- **Mode.** `read_only`, `ask`, `run_everything` (R-126).
- **Handles.** A mail address is held in small letters (R-536); dots and plus tags before the @ stay, and make another
  address. A telephone number is in E.164 form. A message found by a search over several accounts is always named by a `MailRef` or by its account
  and id together, never by the service's id alone.
- **Intent.** `intent_id` names what was wanted and never changes over draft revisions, continuations, retries and later
  runs. Code forms it: `item:<source ref>:<kind of answer>` for an answer to one item, `occ:<occurrence id>` for an
  automation with no item, `msg:<message id>` for the owner's request (R-102).
- **Effect class** of a tool operation: `read`, `internal_write`, `external_effect`. Two more flags describe data:
  `reads_private` (sets the `private` label) and `returns_untrusted` (sets the `untrusted` label). `labels: per_result`
  means code takes `untrusted`, `spaces` and `privateSources` from the rows returned; `private` is always set by the
  sources R-025 names, or carried by the labels of the row.
- **Message blocks.** Each owner block carries `inputKind`: `typed`, `spoken`, `pasted`, `quoted` or `attached`. Pasted
  or quoted spans inside a block are stored as `ranges` (`start`, `end`, `kind`). Only `typed` and `spoken` text outside
  those ranges counts as the owner's own words for memory capture. Words that went as they were heard also carry `heard`:
  `button`, `worn`, `open` or `name` (R-679).
- **Actions.** An `actions` row is written for every external effect and for any other call that the policy engine
  answers with ask, so a read that must ask uses the same approval path.
- **Mutations.** One transaction writes the `client_ops` row, the domain rows, the events and, for a message, the queued
  run. A repeat of the same `clientOpId` returns the stored response (R-010); on a route marked **T**, the present
  state.
- **Errors.** `{code, message, retryable, details?}`. Codes are stable lower-snake strings (section 9).
- **Wire format.** JSON. Field names are lowerCamel on the wire and snake_case in the database. Whatever is signed or
  hashed is canonical JSON (RFC 8785).

## 2. Tables

Key columns only; migrations add indexes and housekeeping columns. Every table has `created_at`.

| Table | Columns |
|---|---|
| `meta` | `key`, `value` (holds `epoch`, `paused`, `paused_by.owner`, `paused_by.update`, `paused_by.restart` and `paused_by.power` (each who holds the pause, by itself, and by whose hand; the pause is over when none is left; migration 0128), `expected_back_at` (of a pause before a planned stop), `holds_owed` (what holds or frees a routine while the scheduler is missing, R-664), `take_back_owed` (what a missing part has still to take back of a device that was never the owner's, R-665), `work_owed` (the actions of a taught work that ended while its rules could not be read, R-665), `policy_version`, schema version, daemon identity key id, `home_commit`, `home_applied` and `home_swap` (how far the files on the disk are, L11), `home_words` (texts without a value that files on the disk still have to get, as the vault has it already), `digest_key`, the random key of the digests in tombstones and the ledger, `errands_key_id`, by which the daemon sees that the key of the forms is another one than before (a digest that says nothing of the key), `former_identity_keys`, the public halves of earlier daemon keys, `spent_offers`, the ids of pairing offers used or declined until they lapse, `retention_at`, the time of the last night of the job `retention`, `night_at`, the time of the night before the last one that counted (`sureTime`), `plans_asked:<run>`, the plan accounts that a run at work has gone to (R-148), and the backup and restore values that the L34 brief lists) |
| `devices` | `id`, `name`, `kind` (phone, mac, cli, node), `host_installed` (a chat app on a Mac where Xinu Host is installed; its approval key is refused unless the policy item `mac_approval_on_host` is in force, SEC-159), `host_tag?` (kept only until the device's first signed request), `state` (enrolled, revoked), `sign_pub`, `sign_key_id`, `link_pub?` (the device's link key, 13.18), `namespaces` (json, for a node), `capabilities` (json, for a node), `revoked_at?`, `last_seen_at`, `file_offer_at?` (last file-search offer, -1 for never again), `time_zone?` (from its last contact; that of the phone last used is the owner's zone), `build_expires_at?` (the installed phone build, R-090), `last_owner_act_at?` (a message, a card answer, a `seen` report or a decision; the silence limit reads it, R-084), `let_in_by?` (the device that signed its offer; none for one that paired at Xinu Host), `continuity?` (its secret for the time after a restore, section 14; `content`), `disowned_at?` (when the owner said that it was never theirs: what it wrote is told to no model as the owner's words, and names no site, task or address for them), `out_run?` and `out_session?` (the numbers of the last run and the last session there were then: what has a higher one began after it), `vouched_at?` (when it was settled that it is the owner's; none for one that another device let in and that the owner has not answered for), `lost` (the owner removed it as lost, so what was done on it teaches nothing), `is_owners` (computed from the three: whether its word and its signature are the owner's, R-541). Pairing states before enrolment live in memory only (R-080) |
| `device_deeds` | `n`, `device_id`, `route`, `what` (the id or name of the thing, never what was said), `created_at`. What a device did while the owner was still asked about it (R-530): read by `not_me`, and gone with the answer |
| `approval_keys` | `key_id` (primary key, never used again), `device_id`, `pub`, `state` (pending, active, retired), `owner?` (json: the `OwnerSigned` that enrolled it; empty when it was confirmed at Xinu Host), `offer?` (json), `replaces?` (key id), `activated_at?`, `retired_at?`, `retired_why?` (dropped, replaced, revoked). At most one `active` for each device. A row is never deleted, so that no id comes back (R-111) |
| `unlock_sessions` | `id`, `device_id`, `pub` (the public half of a key that only the open app holds), `epoch`. One opening of an app (R-703). The app drops the key when it closes, so a row has no end of its own; the newest 20 of a device stay, for an order that was signed without a network. One of an earlier epoch counts for nothing |
| `unlock_devices` | `device_id`, `proves` (1: it has opened a session, so an order without a proof came while its app was closed), `wrong_pins` (after ten the PIN rests there until the face or finger opens the app), `last_wrong_at?` |
| `owner_pin` | `id` (always 1), `salt`, `hash`. One row or none. The hash is made with a secret of the installation that no backup holds, so the PIN of a restored copy opens nothing. No word of the owner is in it, and no purge of a person or an account touches it |
| `owner_attempts` | `id`, `way`, `kind` (while_closed, wrong_pin, face_failed, new_device, imitator, harmful, blocked), `who`, `address?`, `asked?`, `device_id?`, `message_id?` (it goes with that message), `done`, `count`, `at`. The page "Who tried"; alike tries share a row. A value that is noticed late goes out of `who` and `asked`, and an `address` with it goes as a whole |
| `text_orders` | `id`, `work`, `own_id?`, `revision`, `account`, `space`, `device_id`, `message_id`, `body?`, `key_id?`, `signature?`, `state`, `renewal`, `expires_at`, `created_at`. The body holds the order and any exact words. A purge clears the body and signature. A renewal keeps the first order's total across signatures. Each signature lasts at most 180 days. Neither export nor backup carries the order to another Mac |
| `text_work_runs` | `run_id`, `own_id`, `revision`, `digest`, `created_at`. The routine and approved plan at the start of this run. Left out of export and backup with the orders |
| `standing_orders` | `bot`, `automation`, `own_id`, `digest`, `tool`, `operation`, `account?`, `people`, `only_this` (json: the site, the sum with whom it pays, the packages and the bot that the order named; anything else asks), `key_id`, `message_id`, `revoked_at?`. What a routine may do each time without a question, as the owner ordered it with the routine in their open app. It counts for that plan alone and goes with the routine. It outlives the phone in which it was said, but not one that was never the owner's. A purge takes a person out of `people`; an order that has nobody left or that pays them ends, and one line says so. In the place of a value that is noticed late stands its digest with the key of this database, so nobody reads it there and the right still counts |
| `blocked_ways` | `way`, `digest` (of the address, with the key of this database). Nothing from there is told any more, also after whoever it was is forgotten |
| `push_tokens` | `device_id`, `kind` (alert, live_activity), `token` (unique), `environment`, `topic`, `push_key`, `run_id?` |
| `threads` | `id`, `bot`, `space` (fixed for the life of the thread), `title`, `session_no`, `model_choice?` (`writing`: this thread talks with the stronger model), `labels` (json), `taint_sources` (json: the steps that set a label), `private_to?` (one device id: only that device is given the thread, R-127), `archived_at?` (it is put away), `pinned_at?` and `asleep_until?` (neither while it is put away), `forked_from?`, `forked_message?`, `forked_seq?` (the talk that this one goes on from, the last message of it that belongs here, and the event of that; fixed, and of the same bot, space and device) |
| `events` | `seq` (global, gap-free), `thread_id?`, `tseq?`, `type`, `payload` (json; a purge replaces it by a marker and keeps the `seq`), `at`, `vault_chip_thread?` (the audience of the chip at save time, empty for shared, NULL when unrecorded) |
| `messages` | `n`, `id`, `thread_id`, `role` (owner, bot, system, peer), `source` (owner, automation, bot, system), `blocks` (json), `device_id?`, `client_op_id?`, `run_id?`, `origin`, `answered_by?` (json, metadata: the model that gave a bot's message `{provider, model, profile?, name}`, and when Automatic chose it `work`, `line` and `offer?`; the apps are told of it only when there is a `line`, R-563), `proof?` (`session:<id>`: the owner proved that the order is theirs; `closed:<way>`: it came while the app was closed; then `held:<id>:<way>`: they said in that session that it was them, `over:<way>`: their talk was put away, or `denied:<way>`: that it was not; nothing: from a device that never opened a session, R-703), `read_before?` (`words` or `name`: a run had read this message of the owner before what was held back of it was put right, and whoever reads it now is told to do no step of it twice); unique (`device_id`, `client_op_id`) |
| `file_refs` | `sha256`, `message_id`, `thread_id`, `media_type?` (as the message calls it); primary key (`sha256`, `message_id`). Which message has which file attached. Three triggers on `messages` keep it, and nothing else writes it |
| `file_records` | `sha256`, `holder`, `thread_id`, `origin`, `labels`, `created_at`; primary key (`sha256`, `holder`). What a conversation knows of a file that no message and no card of it shows: the whole of a long text, a picture, a file that a tool names. `holder` is the step or the session that keeps the file; triggers on `steps` and `sessions` take its rows away with it. Only `store/file-records.ts` writes it, and `knownFile` there answers for every reader (entry 825) |
| `client_ops` | `device_id`, `client_op_id`, `route`, `body_digest?`, `status`, `response?` (json), `account_id?`, `generation?`; primary key (`device_id`, `client_op_id`). A repeated mutation of any kind returns its first result. When that result holds content to hand back, `response` is only a reference `{ ref, id }`, expanded again at each repeat, or `not_found` once the thing it names has ended (R-144). For a route marked **T** only the state, the account id and the generation are stored, `body_digest` and `response` stay empty, and a repeat answers with the present state (R-110) |
| `cards` | `id`, `thread_id`, `run_id?`, `kind`, `state` (open, resolved, expired, superseded, dismissed, lost), `body` (json), `created_by` (bot, engine), `action_id?`, `labels` (json), `fallback?` (the body in words, made by code), `resolved_by?` (device id), `resolved_at?` |
| `views` | `id` (prefix `vw`), `bot`, `space`, `thread_id`, `card_id` (the card that shows it; no reference, so that `cards` can be made anew, and the trigger `views_of_card` takes a view that is not kept away with its card), `created_by` (bot or engine, copied from the original card even for a view written by a tool), `rev`, `title`, `body` (json, the `View` as code has checked it), `labels` (json, of the thread it was made in), `origin` (trusted, untrusted), `kept_at?`, `name?`, `places` (json), `shared_with` (json, bots), `removed_at?` (R-401) |
| `view_revs` | `view_id`, `rev`, `body` (json, the same strict `View` with the first revision number of this version), `by` (bot, owner, code, whoever wrote this revision), `change` (one line made by code) |
| `view_state` | `view_id`, `state` (json, at most 64 KB), `rev` |
| `view_examples` | `view_id`, `bot`, `message_id` (with the wish; the example goes with it), `wish` (what was asked for, at most 200 characters), `worth`. At most six for a bot; the form is read from the view itself (R-419, R-600) |
| `drafts` | `id`, `card_id`, `thread_id`, `run_id`, `intent_id`, `bot`, `space`, `channel`, `account_id`, `target` (json, `SendTarget`), `text_blob`, `with_signature` (the signature block stored at the provider follows the text), `language`, `newest_message_id?` (of the thread answered, R-109), `claims` (json: each approved metric used, with record id, `rev`, value, unit and date; and each fact still missing, R-125), `voice`, `voice_version`, `voice_reason`, `thread_audience?` (an audience chosen for this conversation only), `exemplar_ids` (json), `model`, `model_revision`, `lint_version`, `lint` (json), `state` (open, prepared, handed_off, sending, sent, discarded, expired), `handoff_id?` (the open one), `action_id?`, `edited_at` (R-017), `rev` (rises with every stored edit; an edit, and a model's rewrite, carries the `rev` it began from, and a stale one answers `conflict` with the stored draft), `step_id?` (the step that made it: one step makes one draft), `context` (json: the recipients with their audiences and how each is known, the `ThreadRef` with its conversation, the flags, and the lines that the card shows for them; `toGo` with `since` when a bot is to send it by itself, and `held` in it once it waits for the owner's word on who writes, R-547) |
| `handoffs` | `id`, `draft_id`, `intent_id`, `account_id`, `target_key`, `text_digest` (both as for a send in `actions`), `device_id`, `rev`, `at`, `state` (open, reported, seen, not_sent, unknown), `ended_at?`. No content, so it outlives its draft, a purge and the retention; the duplicate check reads it beside `actions` (R-130) |
| `owner_state` | `key` (`read:<threadId>`, `unsent:<threadId>` or `roster`), `value` (json), `rev`, `state_seq` (one counter for the table), `device_id`, `updated_at`. What the owner expects to find on the other device and is not in `events` (R-096). `read` holds `{seq}` and is only raised. `unsent` holds `{text, ranges, attachments}`, is not stored when the vault's recogniser finds something in it (R-313), passes the redactor and is read by no model, index or memory. A message sent from the composer names its `rev`: only that revision is cleared, and the row stays with the value `null` and a higher `rev` (R-112). `roster` holds `{sections: [{id, name, bots[]}], pinned[], hidden[]}`. Written by the daemon alone: `alarms` holds `{on, phone, kinds[]}` (R-641), and `alarms:<threadId>` the `{kinds[]}` that were said in a private talk, which only its device reads and which count only for the reminders that are private to it |
| `sessions` | `id`, `thread_id`, `session_no`, `reason` (new, idle, reset, compaction, purge: built again from the messages, after a purge or without what a device wrote that was never the owner's, R-541), `prefix_sha`, `prefix_blob`, `started_at`, `compacted_from?`, `observation_blob?` (the digest the session opened with; `holds` in it names the files of texts that a compaction cut, and the session has a reference to each), `args_gone_at?` (when the calls of a session that is over lost what their tools forget), `labels` (json, of the digest and compaction output), `from_seq` (the last event before the newest reset: what is older belongs to another conversation). A session that starts after an idle time opens with the prefix, that digest and the last two exchanges word for word (R-117) |
| `blobs` | `sha256`, `size`, `media_type`, `origin`, `labels` (json), `refs`, `let_go_at?` (when its last reference went: the sweep takes it a day after that; `created_at` still says when it was written). A row is about the bytes, whoever has them: its `labels` are those of the first time and decide nothing, and equal bytes join nothing on it. What counts are the labels, the space and the thread of each row that refers to it |
| `runs` | `id`, `root_id` (the run that the work began with: the one above all others, or the first for an order that is taken up again, with another model or after a broken connection), `parent_id?`, `thread_id`, `bot`, `space`, `source`, `origin` (owner, job_fired, other: where it comes from, R-491; written once by code while the run waits to begin, that of the run above for one below another, `other` when nobody says a cause), `is_origin_said` (it is set with it, and then neither changes), `automation?`, `occurrence_id?`, `mode`, `attended`, `state`, `state_reason?`, `needs?`, `wait_ref?` (the card, the draft or the account that it waits for, or else the waiting step), `wait_until?` (empty while it waits: no time ends the wait), `model`, `lane` (native, runtime), `deadline_at?`, `budget_micro`, `limit_seq?` (0139: the event of the owner's message that has set `budget_micro`, and 0 for the plan; empty: from before that), `spent_micro`, `generation`, `lease_owner?`, `lease_until?` (both empty while the run waits, R-015), `input_seq` (the last event the run has read), `above_read_to?` (0293: the `input_seq` that the run above had when it began this one, so that a message of the owner which waited then is no part of the work that was passed on; empty with no run above it, and for a run from before), `inputs` (json, ids only: what waits to be read that is no owner message), `recoveries` (how often a start found it running, in its present leg), `step_limit` (of the plan; 50), `leg?` (from 1; empty where a limit of its steps ends the run, R-343), `waiting_since?`, `plan_account?` (the plan sign-in a run's chosen way resolved to, stamped when the engine starts it on the plan lane and empty on a native-lane run; the owner-first wait reads it to tell whether an attended run of the owner's is working on the same sign-in, point 5, L39b), `handled_by?` (the turn handler that answered in the place of a model, R-445), `link?` (consult, spawn, handoff, or the news of one that ended after its parent: result, report; L14), `link_step?` (the step that began it, or `guest:<message>:<bot>` for one that the owner called into a talk, W44; unique), `link_tools?` (json: the tools it may use, fixed when it was made), `tier?` (background, primary), `strength?` (strong: the wish of the run that began it, for Automatic, R-563), `request_ref?` (`msg:<id>` or `occ:<id>`: what the owner asked for), `answers?` (call, input: who tells the run above of its end), `stand_ins?` (json: who worked in the place of a model that the owner chose, each `{role, ref, wanted, why?, at, told?}`. Of a run that nobody watches every one, which L19 shows with the run; of a talk those of background work, told once with its next answer: `told` is false until then; and beside them each model that turned the order down, `{declined: provider or words, ref, at}`, with no word of it, that the order was judged as harm, `{harm: true, step, at}`, and an answer that the owner has while it is still judged, `{judging: step, by, at}`, or that nobody could judge, `{unjudged: step, at}`, L42e), `ended_at?`, `archived_at?`, `detail_gone_at?` (when its steps, usage rows and the content of its actions expired, R-274), `mandate?` (the mandate it works for; a run below it has the same, by a trigger), `until_at?` (the hour that the owner named for its end; it does not move while the run waits, L87), `file_searches` (how often it has looked for a file, three times at the most, L47a), `named` (json, ids only: its messages that the owner gave to one model by its name; no other model reads one of them before that one has answered it, R-736) |
| `steps` | `id`, `run_id`, `n`, `kind` (model, tool), `tool?`, `operation?`, `args_digest?`, `result_blob?`, `labels` (json, of the result), `status`, `leg` (in which it was made), `started_at`, `ended_at?`, `session_id?` (of a model step that is a part of the conversation; empty for a turn aside) |
| `run_accounts` | `run_id`, `account_id`, `created_at`; primary key (`run_id`, `account_id`). In which accounts a run has read, written by a trigger when one of its steps goes, whose labels say so until then: "Also forget what it read" finds what was made of it after the 30 days too (L12) |
| `run_legs` | `run_id`, `leg`, `started_at`, `ended_at?`, `steps?`, `ended_by?` (step_limit, repeated_call, failure_limit, deadline, end), `checkpoint_digest?`, `spent_micro?`, `reserved_from?`; primary key (`run_id`, `leg`). One row for each leg of a run that works in legs. Ended and without a digest: its checkpoint is still to be written; with one: whether the next leg may begin is still to be decided. `reserved_from` (0113): the claim of the open leg on money, for the one day and the one month that both run since then. Null: it keeps nothing. How much it keeps stands nowhere (0139 drops `reserved_micro`): the cost of the dearest leg before it, less what its own requests have cost and what is held for those since `reserved_from` |
| `wishes` | `id`, `day`, `kind` (not_built), `tool`, `operation`, `lane?`, `count`, `thread_id`; unique (`thread_id`, `day`, `tool`, `operation`). What was asked for and no tool can do yet. Both names come from the daemon's own tables, so no word of the owner is here; a row goes when a message of its thread is purged |
| `leases` | `id`, `kind` (tab, desktop, runtime_session, container, vm, action), `run_id?`, `resource` (an action id for `action`), `pinned`, `expires_at` |
| `mac_holds` | `seq`, `resource`, `run_id?`, `created_at`. Every run that took a lease of the kind `vm`, written by a trigger in the order in which they took it. The next look into `~/Xinu` reads it and deletes what it has read, so that a run of a thread for one device alone counts for every file that lay there while it was inside (L60, rule 32). In no backup, no export and no try-out |
| `actions` | `id`, `run_id`, `step_id`, `intent_id?` (every send has one), `bot`, `space`, `tool`, `operation`, `account?`, `binding` (that of the account, 0 with no account), `target` (json), `target_key?`, `machine`, `payload_blob`, `text_digest?`, `digest` (of the `ActionContent`, section 7), `labels` (json, of the context when it was proposed), `facts` (json, what step 1 to 7 need to run again: subject, risks and sources, as L06 stores them), `policy_version`, `decision` (json: `answer`, `floor`, `rules`, `covers`), `epoch`, `state` (proposed, approved, dispatched, confirmed, unconfirmed, failed, refused, expired, superseded), `state_reason?`, `dispatched_at?`, `confirmed_at?`, `offer?` (json: what the owner was last offered, without content), `authorised_by?` (`policy`, `grant:<id>`, `approval:<id>`, or `answer:<card id>` for the owner's own words to somebody who asks who is writing, R-547), `undo_until?`, `idempotency_key?`, `receipt?` (json), `receipt_level?` (submitted, read_back), `expires_at`. For a send, `target_key` is an HMAC under `digest_key` over account and destination alone (all recipients of a mail, or the conversation, or the chat), and `text_digest` one over the normalised text, so both outlive a purge |
| `approvals` | `id`, `action_id`, `decision` (once, task, always, never, deny), `device_id`, `body?` (the signed canonical JSON), `key_id?`, `signature?` (all three empty only for deny), `consumed_at?`, `expires_at`, `seq` (the last event there was when it was given: what came first is asked of it, whatever the clock showed; it is no part of what is signed) |
| `grants` | `id`, `tool`, `operation`, `subject` (json), `bot`, `space`, `covers_tainted`, `covers_disclosure`, `scope` (standing, task), `run_id?`, `state` (in_force, suspended, revoked), `max_uses?`, `uses`, `issued_at`, `not_after`, `device_id`, `body`, `key_id`, `signature`, `binding`, `revoked_at?`, `state_reason?`, `mandate_id?` (a standing grant counts only as a term of a mandate in force, R-162), `covers` (json: the conditions it meets, R-154), `per_day?`, `same_text?`, `errand?` (json), `line?` (the first grant of a term that was signed again, so that its uses are counted together). The row may allow less than its body, never more |
| `mandates` | `id`, `version` (rises with each signed sheet), `revision` (rises with every change that takes effect), `bot`, `space`, `everyday` (one for each bot, space and audience: what "From now on" adds to), `purpose`, `purpose_by` (owner, bot), `source?`, `reach` (json), `balance` (json), `report` (each, brief, weekly, failures), `away_days`, `state` (in_force, stopped, ended, suspended), `state_reason?`, `issued_at`, `not_after`, `device_id`, `body`, `key_id`, `signature`, `stopped_at?`, `private_to?` (one device id: a private talk of that device asked for it, and only that device is told of it; empty: all of them). The row says what holds now, which is what was signed or less (R-157) |
| `mandate_drafts` | `id` (`prp_`), `mandate_id`, `bot`, `space`, `why` (new, from_now_on, more, number, renewal, adoption, restore, signer), `base_revision`, `draft` (json), `labels` (json), `source?`, `untrusted` (both of the context that first asked, through every edit), `run_id?`, `action_id?`, `card_id?`, `device_id?` (that asked for it or changed it last), `state` (open, accepted, rejected, lapsed), `decided_by?`, `decided_at?` |
| `periods` | `kind` (day, month), `name`, `opens`, `closes`, `unsure` (0 no, 1 a restore came in between, 2 the clock was wrong; a doubted day is used up for unattended work and never for a talk, nor for the quiet work behind it). The owner's days and months as each was when it opened: a change of the time zone or of the clock moves none that is there (R-160) |
| `denials` | `id`, `tool`, `operation`, `subject` (json), `bot?`, `reason?` (`never`, or the signed body by which the owner took it back, until Xinu Host has heard of that; it refuses until then). After a purge, or when only Xinu Host still knew of it, `subject` is `{kind: 'gone', sha256}` over the id, a line break and the subject: it refuses as before, and names nobody |
| `rule_changes` | `n`, `kind` (as in `policy_items`, and `denial`), `key`, `before?` (json: the whole row of `policy_items` or `denials` that the change replaced), `after?` (json: the new value; none when the rule was taken away), `device_id`, `loosens`. One row for each change of a rule, written by `noteRule` in the same transaction by whoever puts a rule in force or takes one away. "This was not me" puts the row of before back from here, with its signature (R-333) |
| `policy_items` | `id`, `kind` (thing_setting, text_rule, limit, provider_entry, bot_permission), `key`, `value` (json), `state` (in_force, pending; `pending`: taken away, with a signature or without one, and Xinu Host has not taken it yet; the row goes when it has, and stays when it refuses), `confirmed_by?`, `signature?` (the signed body, its key and signature, and the diff whose digest was signed), `seq?` (0139: of a limit, the last event before it was signed; a message with a higher one came after it). An item that lets a bot do more than without it counts only while that signature is good (rule 35 of L06). Fixed keys that more than one lane reads: `mac_approval_on_host`, `local_only.<space>` ("this Mac only": on without a signature, off again only with one, SEC-294), `undo_seconds`, `full_access` and `<bot>.full_access` (`ask_first`, which needs no signature, or `{choice: 'on', manifest}`, signed; that of one bot wins over that of all), `send.<kind>` (`show`, which needs no signature, or `send`, signed), `cred.tier1`, `cred.tier2`, `connection.<account id>.paused`, `telegram.<account id>.setup`, `wiki.<space>` (the wiki of that space is on, and which kinds of source it reads, R-145), `skill:<name>` with its `localSummary` (thing_setting). The item `mcp:<server>:<tool>` holds the tool's digest, effect and `localSummary` (R-115) |
| `policy_log` | `id`, `action_id?`, `run_id`, `step` (1 to 7), `rule_id`, `answer`, `at` |
| `errands` | `id` (`ern_`), `space`, `bot`, `run_id`, `thread_id`, `card_id?`, `app_key` (a digest of the space, where the form goes and what it asks; it outlives a purge, so that the same request is known again), `form_digest` (one of the address alone, which outlives it too; both are made with the secret `errands.key`), `address`, `purpose`, `for_id?` (the row of a tracker), `origin`, `by?` (json: the owner's words that name the address; none until they have), `proposed_by?`, `state` (proposed, planning, waiting_owner, running, puzzle, pressed, accepted, refused_by_site, unconfirmed, interrupted, handed_over, closed), `step` (what the card shows), `rev`, `mandate_id?`, `pending_id?`, `signed_rev?`, `lease_id?` (its tab), `plan` (json), `record?` (json: the sheet as the owner signs it), `outcome?` (json), `reference?`, `pressed_at?`, `press_id?` (the action of the last press), `resolved?` (arrived, not_arrived), `follow_up_due?`, `proof` (json: the pictures of before and after), `labels` (json), `updated_at` (L46a) |
| `errand_lines` | `errand_id`, `rev`, `field`, `page`, `label`, `value` (of a file its digest), `source` (json), `state` (planned, typed, read_back, released). What is typed is worked out anew from the sources each time. A row here that is gone or says something else stops the form |
| `errand_releases` | `errand_id`, `n`, `rev`, `kind` (fill, file, step, final), `page`, `fields` (json: the digest of the value of each field in it), `action_id?`, `state` (planned, dispatched, done, unknown). A row stands here before anything can reach the site, and a revision has one `final` at most |
| `calls` | `action_id` (primary key), `space`, `bot`, `run_id`, `thread_id`, `card_id?`, `state` (preparing, offered, signed, checked, dialling, connected, done, failed, unknown, closed), `epoch`, `request` (json: what the bot asked for, and what code proved of it), `sheet?` (json, what is signed), `authority?` (json), `looked` (json: each look-up with its kind, source, time and digest), `signed_at?`, `dialling_at?` (the mark; a trigger lets it change no more), `service_id?`, `reservation_id?`, `outcome?` (done, cut: broken off in its middle, voicemail: a machine took it, busy, no_answer, failed, not_called, closed, unknown), `seconds?`, `cost_micro?`, `look_ups`, `look_ups_micro` (before the sheet), `note?`, `labels` (json), `updated_at` (R-643) |
| `call_callbacks` | `state` (asked, proved; primary key), `name`, `number`, `code_digest?`, `tries`, `at`: where the owner is called back, and whether a code has proved it |
| `call_stops` | `salt` (primary key), `digest`, `created_at`: numbers that are never called again. No number stands here, and the ledger has the same lines |
| `call_talks` | `call_id` (primary key: a call of ours or one that was answered), `way` (out, in), `run_id` (a run of its own that no worker has: a phone follows the call by it), `thread_id`, `cursor` (the newest event of the phone service that is written down), `rev`, `since?`, `needs?` (who, urgent, asked), `needs_until?`, `owner?` (called, on), `owner_by?` (app, phone), `waits`, `agreed` (json), `left_open` (json), `is_kept`, `costs?` (json), `ended_at?` |
| `call_lines_now` | `call_id` with `n` (primary key), `rev`, `line_key`, `who` (bot, them, owner, note), `text`, `state` (hearing, said, cut), `at`: what is said while a call runs. In no backup, and gone with the end of the call |
| `call_lines` | `call_id` with `n` (primary key), `rev`, `line_key`, `who`, `text`, `state` (said, cut), `at`: the same, for calls that are over, where the owner keeps the text (R-697) |
| `call_sheets` | `kind` (line, answering) with `state` (offered, on, off, closed; both the primary key), `sheet` (json), `authority?` (json), `problem?`, `epoch`, `signed_at?`: what the owner has signed for the phone service (R-697) and for answering their telephone (R-698) |
| `call_ins` | `call_id` (primary key), `service_id` (unique: each call is taken once), `ends_at` (deadline saved before Answer), `bot`, `space`, `thread_id`, `run_id`, `card_id?`, `state` (taken, connected, done, failed, unknown), `epoch`, `number?` (what the network says), `caller` (json: what they say of themselves), `reservation_id?`, `most_micro`, `seconds?`, `cost_micro?`, `is_cut` (it was broken off), `note?`, `labels`, `updated_at` |
| `call_promises` | `id` (primary key), `call_id`, `kind` (message, call_back, appointment, move), `what`, `state` (making, made, open, unsure, undoing, undone, stays), `account_id?`, `event?` (json: the event as it was left and as it was before): what was promised to a caller |
| `outward_text` | `id`, `root_id` (the run a task began with), `step_id`, `origin`, `how`, `characters`, `learned_from?`: what a task sent to one site, counted and never kept as text. `how` is `given` (written by the model itself to a site that a page gave), `named` (the same to a site that the owner named), `chosen` (sent through a page), or `learned` (an address taken unchanged from outside, counted as one, with its source in `learned_from`: the origin of the page, the id of the mail, message or file, `search`, `owner` or `unknown`). Gone when the task has ended |
| `audit_log` | `n`, `prev_hash`, `hash`, `kind`, `body` (json), `salt`, `body_digest`, `at`. Append-only. `body_digest` is SHA-256 over `salt` and `body`; `hash` is SHA-256 over `prev_hash`, `n`, `kind`, `at` and `body_digest`. A purge replaces `body` and `salt` by a marker and the chain still checks (R-014). |
| `vault_items` | `id` (`itm_`), `space`, `kind`, `title`, `title_by` (code, model, owner: no model changes a name that the owner gave), `person?`, `places` (json), `bots` (json), `hint` (json: `VaultHint`), `plain` (json: the plain fields), `version` (the one in force), `choice` (always, ask, never), `choice_body?`, `choice_key_id?`, `choice_signature?`, `choice_count` (each choice has one more than the one before), `choice_state` (held; closing: the row says less than Xinu Host may still hold; asked: a choice is on its way there), `choice_asked` (the number of the newest signed choice that went there), `choice_reminder?` (restore, new value or device gone when there was no thread for a notice), `signed_scope?` (json: the places and bots of the last signed "Always"), `held_names?` (json: the names that devices gave while the owner was still asked about them, by the device, R-541), `card_limit?` (json), `state` (in_force, provisional, pending_same, removed), `origin` (owner, sheet, import, scan, received, caught), `seen_by?` (json), `readable?` (json), `created_at`, `updated_at`. Section 13.16 |
| `vault_versions` | `item_id`, `version`, `envelope` (json), `host_wrap?` (json), `next_owner?` (json: the lock for the next key of the owner, until `vault_rekey` puts all in force), `blob?`, `fields` (json: names, no value), `hint` and `plain` (json: what this version shows, so that an older one shows its own when it is in force again), `offered?` (1: other people's words gave it, and it lies beside the one in force until the owner says "Use this one"; 0: they did, and an Undo offers it again), `created_at`, `source_thread?` (the thread that gave this version, empty for a direct save and NULL for an unresolved origin), `held_by?` (the device that gave it while the owner was still asked about that device: it waits beside the one in force until the owner has answered, R-541). Ten versions an item, and besides them each that a message or a card still names |
| `vault_takes` | `source` (the message or card), `item_id`, `version`, `how` (new, version, same, pending), `said` (the owner's words that the stand-in replaced, sealed under the key of that version), `created_at` |
| `vault_kept` | `source` (a message or card in which the owner put something back), `created_at`. The words stay in the source alone, under their `kept_plain` range; a start reads them there, so that the redactor leaves them |
| `vault_uses` | `id` (of the action, or made for a use under "Always"), `item_id`, `version`, `bot`, `run_id`, `root_id`, `origin` (owner, job_fired, other), `place` (json), `account_id?`, `under` (once, always), `phase` (`asked`, `released`, `sent`: written before the value goes out, `over`), `outcome?`, `held` (`held`, `lost`: Xinu Host was started again and does not look for it any more, `ending`: the work is over and Xinu Host has not heard it yet, `ended`), `created_at`, `ended_at?`. One use of an item by a bot, without a value; section 13.16 |
| `purchases` | `id` (of the action), `intent` (a digest of the work, the shop and the cart; one line of a purchase that is not `failed` or `released`), `cart_key` (a digest of the shop and the cart), `item_id`, `bot`, `run_id`, `root_id`, `shop` (its origin), `cart` (json, as code read it), `total` (in the smallest unit), `currency`, `state` (`reserved`, `filled`, `sent`: written before the button is pressed, `paid`, `failed`, `unknown`, `released`), `service_ref?`, `created_at`, `updated_at`, `account_id?` (with which connection the bot was signed in there). What a bot paid with a card, without its number. It stays when the card leaves the vault, then without its words; section 13.16 |
| `vault_files` | `source` (the card of the line), `item_id`, `path`, `stand_in`, `kept?` (json), `created_at`. Where an item stands in a file under `home/`; section 13.16 |
| `vault_keys` | `recipient` (a device id, or `recovery` from L81b), `key_id` (of the recipient's public vault key), `vault_pub?` (that key), `approval_key?` (the approval key that the device had when it was let in; with another one the row opens nothing, and the paper has none), `proof?` (of whoever held the owner's key and let it in), `wrap` (the private half of the owner's key, sealed for that recipient), `owner_pub`, `generation`, `state` (waiting: the helper has not taken it yet; in_force; revoked), `created_at`, `revoked_at?`. The primary key is `recipient` with `owner_pub` |
| `vault_asks` | `device_id`, `vault_pub`, `ask` (json: a `VaultWord`, what the device signed), `created_at`. Devices that want to be let into the vault |
| `usage` | `id`, `run_id`, `step_id`, `attempt`, `reservation_id`, `bot`, `space`, `source`, `automation?`, `provider`, `model`, `profile?` (the sign-in, an id of `accounts`), `input`, `cached_read`, `cache_write`, `output`, `units` (json: billable units by name), `request_bytes`, `cost_micro`, `estimated`, `assumed_free_micro?` (what a request refused before any answer would have cost; its `cost_micro` is 0), `mandate?`, `attended` (yes, no, unknown: rows from before mandates whose run is gone), `period_day?`, `period_month?` (names in `periods`; those in which the request began). The highest ratio of input tokens to `request_bytes` seen for a model is what a reservation uses (R-117) |
| `usage_months` | `month` (`2027-01`, by the owner's clock), `from_at` (the start of the month, or the last payment in advance to the provider since then), `bot`, `space`, `source`, `automation`, `provider`, `model`, `profile`, `private_to`, `mandate`, `attended` (yes, no, unknown), `requests`, `input`, `cached_read`, `cache_write`, `output`, `cost_micro`, `estimated`, `assumed_free` (both a number of requests), `assumed_free_micro`, `most_tokens_a_byte?`, `most_overrun?`, `dearest_search_micro?`; the primary key is `month` to `attended`, where an empty text stands for none. What is left of `usage` and `reservations` once the detail of a run has expired (R-274). Whoever adds up usage over more than the month that runs reads both tables |
| `reservations` | `id`, `run_id`, `step_id`, `attempt`, `limits` (json: every limit it counts against), `amount_micro`, `price_version`, `provider?`, `model?`, `profile?`, `request_bytes?`, `leg?` (migration 0113: in which leg the long work was that this run is, or that stands above it; null for quiet work and where there is none), `state` (held, settled, released), `settled_at?`; one per model or paid-tool attempt. At restart an open one whose request may have gone out is settled in full on the day of the request, with usage marked `estimated` and the hold's own provider, model and profile (R-070) |
| `prices` | `provider`, `model`, `version`, `source` (catalogue, owner), `input_micro_per_m?`, `cached_micro_per_m?`, `cache_write_micro_per_m?`, `output_micro_per_m?`, `unit_prices?` (json: micro-dollars for `search_call`, `x_post`, `image`, `second`; with L44 the units of X's own interface, with L97 `call_minute`, section 13.27), `tiers?` (json, for prices that change with context length), `valid_from`, `endpoint?` (the base address a catalogue price was stated for: it counts only while the slug has that address), `checked_at?` (when a catalogue price was last seen at its source, changed or not; the only column that is written again; one older than 180 days counts no more). The price version told with a cost is the owner's row and the catalogue's together, since a price can take its parts from both. A price of zero exists only with source `owner` (R-117) |
| `credits` | `provider`, `profile?`, `loaded_micro`, `loaded_at`: what the owner says was paid in advance, for one profile or for the provider as a whole. The rest is that sum less the usage since the first row |
| `entities` | `id`, `space`, `kind` (person, org, place, channel, other), `name`, `handles` (json: each address, with the cards that have it or had it, and `given`: `true` where the owner said that it is theirs, `who` where they only said who has it), `card_names` (json: by the id of an address book, how its card calls the person, R-633), `audience?`, `audience_confirmed`, `voice_pin?`, `merged_into?`, `origin`, `labels` (json), `origin_before_card?` (what they were who was known before an address book named them), `own_record?` (json: the name, addresses and card names that the record at hand had by itself, while others are joined to it), `join_state?` (json: the rest of it, the ids of the others in their order, what was said of all of them together, of whom nobody wrote down what they were, and `bonds?`: who had been one before the next one was joined, so that somebody without an address goes with them; R-609, point 11). An `audience` with `audience_confirmed` 0 is a suggestion |
| `contacts_sent` | `account_id`, `binding`, `handle`, `sent_import_at?`, `owner_send_at?`, `owner_confirmed_at?`, `bot_send_at?`, `first_confirmed_at`, `last_confirmed_at`, `count`; primary key (`account_id`, `binding`, `handle`). Whom the owner has written to, by proof: the owner's Sent folder, a send that the owner approved, or the owner's word. `bot_send_at` proves nothing, and no proof takes another away (R-163). For Slack the handle is the conversation id. No proof at the present binding means a first contact, unless the message replies in a thread where that address wrote to the owner (R-024) |
| `facts` | `n` (the number of the row: its mirror has the same), `id`, `kind` (fact, decision, promise, preference), `scope`, `space?` (empty only for scope `owner`), `subject`, `predicate`, `value`, `reason?`, `due?` (a day, of a promise), `open?` (of a promise only), `valid_from`, `valid_to?`, `superseded_by?`, `origin`, `labels` (json), `sensitivity` (normal, sensitive), `known_to?` (json, bot slugs; null: every bot of the space; only for a space scope), `known_by` (rule, owner, told_again, asked, removed), `unsure`, `vault_ref?` (a reference to a vault item, never a value), `source_msg?`, `confidence`, `search_terms` (synonyms, other names and the month, for the index). One row in force, with an empty `valid_to`, for a scope, subject and predicate (R-291, R-295, R-304) |
| `chunks` | `n`, `id`, `kind` (note, journal, round, document, pending), `scope`, `space?`, `path`, `heading`, `text`, `origin`, `labels` (json), `file_sha`, `partial`. A round is one message of the owner with the bot's last answer, at most 1,200 characters, in the scope of its thread; its `path` is the id of that message. Of a document, `path` is `<source id>#<locator>` and `file_sha` its version, which is `pending` until it is whole |
| `wiki_pages` | `id`, `space`, `kind` (person, company, project), `anchor?` (an `entities` id, for a person), `title_key` (HMAC of the title in lower case under `meta.digest_key`), `title`, `aliases` (json; for a company its mail domains), `rev`, `state` (candidate, live, closed), `closed_by?` (tombstone id), `labels` (json: those of every source worked into it), `written_at?`; unique (`space`, `anchor`), and (`space`, `title_key`) among rows without an anchor. A page is rows, not a file (R-145) |
| `wiki_sources` | `id`, `space`, `kind` (mail, added, said, slack, telegram, text, event, found), `account_id?`, `binding?`, `item_digest` (HMAC under `meta.digest_key` of `mail:<account id>:<message id>`, `added:<sha256 of the stored text>`, `msg:<message id>`, or of the row's own id while it is `fetching`), `ref?` (json: the whole `MailRef`; every address and chat message it came from), `title?` and `blob?` (an added file or page: its name and its one stored copy), `text?` (the owner's words of a said one, or the answer of a bot that the owner added), `at`, `by_owner`, `by?` (an `entities` id, or the bot of a found one), `text_digest?` (of the masked text at its first read), `labels` (json), `state` (present, gone, refused, blocked, fetching), `blocked_by?` (the tombstone of a purge, or the origins that are forgotten, R-675); unique (`space`, `item_digest`). Mail is never copied. A purged row keeps `id`, `space`, `item_digest`, `blocked_by`, `state` and `created_at`; its `kind` reads `mail`, `at` equals `created_at`, `by_owner` is 0, `labels` are empty lists and false, and the rest is null (L38 rule 22). Code, not the table, keeps a link and a line's sources inside one space |
| `wiki_links` | `page_id`, `source_id`, `state` (waiting, claimed, done, failed), `queued_at`, `failures`, `read_to` (how far an added source is worked in), `done_rev?` (the `rev` of the page at the first writing that had it), `blocked_rev?` (the `rev` at which it was forgotten: the lines written from `done_rev` up to it are hidden until the undo, R-675); primary key (`page_id`, `source_id`) |
| `wiki_lines` | `id`, `page_id`, `section`, `n`, `text`, `sources` (json: 1 to 3 `wks_` ids), `written_rev`, `hidden_by?` (tombstone id), `by_owner` (the owner corrected it; the job keeps it), `against?` (the owner line it disagrees with) |
| `wiki_nights` | `day` (owner-local date, primary key), `calls`, `micro`: the one allowance of a night's writing |
| `vectors` | `item` (the id of a fact or a chunk), `model` (the number of the pinned model file), `v` (384 whole numbers). Made by the installation's own embedder and never by a provider, deleted with its item, in no backup set and no export (R-298) |
| `recall_fts`, `messages_fts`, `telegram_messages_fts` | FTS5 mirrors. `recall_fts` is one index over facts, chunks and rounds, so that their ranks compare (R-290); triggers keep it |
| `proposals` | `id`, `kind` (fact, memory_file, soul, skill, voice_rule, audience, rule, automation, bot, exemplar, recipe, tracker_field, home_edit, extension), `target`, `diff`, `origin`, `source` (json), `tainted`, `contradicts?` (id of a fact in force; accepting it then needs `confirmReplace`), `wanted_count`, `last_wanted_at?` (raised when a recall matches it, R-116), `state` (open, accepted, rejected, lapsed), `decided_by?`, `change?` (json: what accepting it does, as code made it), `digest?` (of kind, target and change, for "rejected before"), `diff_blob?` (a text over 32,000 characters: the stored file that holds all of it, while `diff` is a short form whose last line names the file by its digest, so that the signature covers the whole). One row of kind `exemplar` holds the exemplars offered for one voice. A folder waiting for the owner's signature is a row of kind `rule` |
| `imports` | `id`, `kind` (recipe, folder, extension, samples, people), `state` (reading, ready, failed), `source_blob?`, `report` (json: each item with its proposal or the reason it was skipped), `archive?` (the digest of the upload that it reads; no reference, so no backup has the file), `came_from?` (the same digest until the import itself is purged, so that a purge finds the upload), `known_by?` (keyed marks of the earlier assistant in this space and the latest times in the export) |
| `import_parts` | `n` (primary key), `import_id`, `report` (json: `items` of the whole report, `open` and `closed` files). What an import has said while it is read, a row for each write; they go once its report is written (L15) |
| `extensions` | `id`, `digest`, `state` (offered, installed, previous, files_changed), `import_id`, `skills` (json: the digest of each skill by its name), `changed_at?`; primary key (`id`, `digest`): one row for each version of a plug-in whose copy is here, and no word of its author. What it says of itself stands in the report of its import, and a purge of that takes the row with it (L28b) |
| `import_items` | `key` (primary key: a digest with the key of this installation over where a text stood, what it said and what it would become), `import_id`, `proposal_id?` (none for a conversation, which is kept and not proposed), `said_count?` and `said_digest?` (of a conversation: up to which message it was read, and a digest of these with the same key), `said_begins?` (keyed digests of the opening messages for a conversation identified by path), `said_family?` (the key at ordinal zero for this source and opening, retained on purge). What an import has asked for already, so that a second one asks for nothing twice (L15) |
| `imported_chats` | `id` (prefix `och`), `chat` (the key of the conversation in `import_items`), `space`, `import_id`, `position`, `speaker` (owner, assistant), `said_at?`, `text`; unique (`chat`, `position`). What was said to an earlier assistant and by it: history to search, never something that a bot knows (R-518) |
| `imported_chats_gone` | `tombstone_id`, `chat` (the first 24 signs of the key of the conversation), `from_position`, `to_position?` (none: to its end, whatever follows), `is_alias` (the local purge identified a lookup alias, absent evidence counts as false); primary key (`tombstone_id`, `chat`, `from_position`). What a purge has removed of old conversations, by its source. Digests and numbers alone, and the line of the ledger has the same, so neither an import nor an older backup brings it back (L15) |
| `tombstones` | `id`, `kind`, `match` (json), `reason`, `mode` (suppress, purge), `git_objects?` (json: object ids removed from `home/`) (R-042) |
| `commit_map` | `old_commit`, `new_commit`, `tombstone_id`; written when a purge rewrites the history of `home/` |
| `home_changes` | `n` (primary key), `change_id`, `commit_id`, `verb`, `actor`, `origin`, `proposal_id?`, `run_id?`, `reverts?`: one row for each commit of `home/`, made in the transaction that moves `meta.home_commit` |
| `shipped_parts` | `bot`, `part`, `recipe`, `version`, `given`, `change_id`; the first two are the primary key. Which starter a bot came from, and each of its files as it shipped, written in the transaction that makes the bot, and anew when a later version is given (R-567). `part` is the path below the folder of the bot. No word in it is the owner's |
| `shipped_updates` | `bot`, `version`, `state` (`given`, `skipped`, `taken_back`), `change_id?`; the first two are the primary key. What each bot got with a version (R-567). `skipped`: its starter or its file could not be read, and the next start tries it again. `change_id`: what was written at once |
| `feature_switches` | `feature`, `bot` (empty: all), `is_on`, `device_id?`; the first two are the primary key. What the owner has said of a part that is on trial. `device_id` is empty after a start in rescue, which switches all of them off |
| `home_paths` | `path`, `n`; primary key (`path`, `n`): the files each of them touched |
| `fact_rivals` | `older`, `newer` (primary key: both), `from_day?`. Two facts that speak of one thing and may not both hold; both stand until the owner or an answer of rule 10 settles it, and recall gives them together (R-644). Ids and a day alone; a row goes with either fact |
| `told_facts` | `thread_id`, `bot`, `space`, `fact_id`, `seq`; the first four are the primary key. Which facts a bot has heard from a chat by an order or an earlier yes, so that the notice `told_bot` shows each once (R-543, point 6). `seq` is the last event there was when it was told; a row whose `seq` is lower than that of `kept_back` counts no more |
| `kept_back` | `space`, `bot` (empty: every one), `thread_id` (empty: every chat of the space), `seq`; the first three are the primary key. `created_at` is the newest moment at which the owner said that something stays from that bot, or tapped "Undo" on `told_bot`, and `seq` the event with which that came: an order in a later message holds again, and so does a yes whose `seq` is not lower. A row with a bot holds for it in every space. No earlier order and no earlier yes holds then (R-543, point 3). None of their words stand here. `cursors` has under `kept_back` how far their messages were read, as a `seq` |
| `memory_due` | `message_id`, `thread_id`, `read`: messages of the owner that no pass has read, or that a second reading still wants. Those from a device that the owner is still asked about wait here (R-541) |
| `taught` | `message_id`, `from_at`, `to_at`, `home`, `task?`, `state` (`open`, `asked`, `done`, `left`), `card_id?`, `wish?` (json): one row for each statement of the owner that has a home, by its place in the message, so that it teaches once (L89a). It holds no word of theirs: `task` is the id of the task (R-528), and `wish`, what an open question is about, goes with a purge |
| `task_runs` | `id`, `run_id`, `bot`, `task`, `version`, `rev`, `plan` (json), `end?`, `ended_at?`: a task that a run works on, by its id, with its inputs. `plan` goes after 90 days. L89a makes the row and the inputs, L89b the plan |
| `task_offers` | `id` (prefix `ofr`), `run_id`, `source`, `account?`, `seen_at`, `age?`, `kind`, `fields` (json: each value as the page says it), `total?`, `cash?` (json: `amount`, `currency`), `points?`, `code?` (`yes`, `no`, `unknown`), `link?`, `capture?`, `fresh_until`: a row of a comparison, read by code. It goes after 30 days with the page that proves it (L89d) |
| `site_pace` | `person`, `origin`, `run_id`, `last_at`, `day`, `count`, `in_work` (0/1), `refusals` (json): how often a run asked a site for a person, and whether it looks there now. The pace of a site is what its rows say together. A row goes a week after the last look of its run, and with a purge of that run (L89d) |
| `learn_findings` | `bot`, `space`, `key` (a digest of what the cases have in common), `kind` (`corrected`, `loaded_corrected`, `other_way`, `series`, `unused`), `refs` (json: ids of messages and runs), `count`: what code found in the past weeks that a bot could do better, made anew each week, without a word of what was said (L27b) |
| `contact_times` | `n`, `space`, `address` (as `contacts_sent.handle` has it), `kind` (`mail`, `event`), `account_id`, `ref`, `at`: when somebody last wrote to the owner or met them, the newest of each kind and account, so that `last_contact` is right for a person who is named later (L93, rule 20). It goes with the person, the account and the mail |
| `extracted_items` | `n`, `space`, `extractor`, `ref`, `kind` (`mail`, `event`), `content` (a digest, empty until read), `pending_handles` (addresses to forget with the person, cleared when the item leaves the queue), `account_id`, `at`, `state` (`open`, `done`, `nothing`, `failed`), `tries`, `listed_at?`, `listed_by?` (current firing), `previous_firings` (json, superseded firings), `pending_desks` (json, car ids, landing keys and request digests for outstanding rental drafts). Interrupted runs resume without reading a mail or meeting twice (L93, rule 19). Finished items expire after 90 days within their space and extractor |
| `skill_loads` | `run_id`, `skill` (the key of its setting): which run has loaded which skill. It goes with the run |
| `house` | `id` (always 1), `name`, `place_label?`, `lat_tenths?`, `lon_tenths?`, `tz?`, `marks` (json: the confirmed marks of the home network, at most 8; one that is passing stands in `host_state`), `keeper?` (the bot of the composer), `first_added_at?` (an hour after it, what is heard for the first time is new). One house for an installation (R-469, L92) |
| `house_rooms` | `id`, `name`, `ord`, `name_by?` (from L92d: `owner`, or the account or the link that brought the name; without it nobody knows, and the name counts as text from outside), `home?` (as of a link) |
| `house_links` | `id`, `driver`, `kind` (bridge, hub, fabric), `name`, `reach`, `reach_since`, `added_at`, `home?` (the house elsewhere in which it stands, by the id of the Mac there; without it, the house of the server). A device stands where its link does. No key stands here |
| `house_devices` | `id`, `link_id?`, `account_id?` (from L92d), `driver`, `maker?`, `model?`, `room_id?`, `kind`, `reach` (ok, no_answer, sleeping, away, unconfirmed; the view has `lost` as well, which is worked out and never stored), `reach_since`, `added_at`, `ref?` (with an account: what the maker calls the device; one of a driver is there once) |
| `house_parts` | `id`, `device_id`, `name`, `name_by` (device, owner), `runs?` (what the owner says a plug runs), `kind`, `abilities` (json), `tells` (it reports its changes; one that does not is read, R-471), `class_floor?` (`guarded`: it heats), `choice` (always, ask, never), `choice_body?` (json), `limits` (json), `leave_alone`, `ord`, `tried_at?` (when an act of the owner's was confirmed first; until then a described thing says "Try it") |
| `house_groups` | `id`, `name`, `kind` (group, scene), `members` (json: parts, with values for a scene) |
| `house_names` | `alias` (primary key, as it is compared), `part_id?`, `group_id?`, `uses` |
| `house_doing` | `id`, `kind` (add, remove, forget), `ref?` (the device or the link that is removed; of a forgetting `keys` when the rows have gone already), `home?` (as of a link): what the program of the house was asked for and has not answered. A row stands from before the asking until it is known how it ended. It is in no backup (R-634, L92j) |
| `house_homes` | `id` (the device id of the Mac there), `name` (as the owner signed it). A house elsewhere (R-683); its name counts while the signature does, and the row goes with the Mac |
| `house_whereabouts` | `device_id`, `home`, `state` (home, away, unknown), `at`: what a phone says of itself and a house elsewhere, its last word alone; primary key (`device_id`, `home`). It goes with the phone and with the house |
| `house_waiting` | `id`, `home`, `part_id`, `ability`, `value` (json), `needs_signature`, `quiet`, `require_group?`, `state` (waiting, sent, ended), `dispatch?`, `cause`, `log_id` (the newest row of `house_log` at that moment), `until`: an order of the owner's for a thing whose Mac is away, one for each value of a thing. It is in no backup (R-683, point 7) |
| `house_seen` | `key` (what a device announces of itself), `first_at`, `is_new`, `not_mine`. What was heard and is not added |
| `house_state` | `part_id`, `ability`, `value` (json; null: the thing says that it does not know, R-537), `at`, `source` (told, read, set, assumed); primary key (`part_id`, `ability`) |
| `house_log` | `id`, `at`, `part_id`, `ability`, `value_from?` (json), `value_to` (json), `cause` (`you:<device>`, `bot:<run>`, `rule:<occurrence>`, `switch`, `maker`), `t_tap?`, `t_in?`, `t_out?`, `t_ack?`, `result` (told, sent, confirmed, no_answer, failed, refused, replaced), `card_id?` (the card that says what came of it), `after_silence?` (1 for a reconnect observation, 0 for a known time, absent on older rows), `left_out?` (so many turns before this one are counted and not kept: of one part six in a minute and the last one, except of a lock, a contact, an alarm, a garage door, a gate, a valve, smoke, gas and water, of which every one is kept). A number that a device tells is here every 15 minutes at most for a part. Kept 30 days |
| `house_days` | `part_id`, `day`, `counts` (json), `meter_sum?`; primary key (`part_id`, `day`). Kept 13 months |
| `health_days` | `kind` (steps, sleep, pulse, training), `day` (of the owner's calendar), `value?` (a count, minutes, beats a minute; none: Health has none for that day any more), `unit` (count, minutes, bpm), `read_at` (when the phone read it: the newest counts), `device_id`, `created_at`; primary key (`kind`, `day`). Kept 400 days, and in no backup set (R-642) |
| `health_runs` | `run_id` (primary key), `created_at`. Written by a trigger with the first step whose labels hold `health_days` (R-642). It says what is taken out of a backup set, what a purge of the numbers finds, and what a cloud model reads one line for |
| `house_cameras` | `part_id`, `rev` (rises with every change of the camera, its room and these switches), `picture`, `sound` (each switched by a signature of its own; no sound without the picture), `by_device`, `changed_at`. Without a row a camera is off. In no backup and no export, so after a restore every camera is off. No picture and no sound is in any table |
| `house_habits` | `part_id`, `act` (on, off, open, closed, warmth), `offered_at`, `refused_at?` ("Do not offer again"); primary key (`part_id`, `act`). What code has offered as a routine because the owner did it by hand on three days (R-484). A refusal has no end: no purge and no restore takes it away, only the removal of the thing |
| `house_presence` | `id`, `device_id`, `state` (home, away, unknown), `at`: what a phone of the owner says of itself, and never where. Kept 30 days, the last word too: then one row `unknown` says that nobody knows where that phone is. All of it is gone at once with the phone |
| `memory_audit` | `id`, `op` (among them `capture`, `audience`, `purge_done`), `target`, `before?`, `after?`, `origin`, `run_id?`. `purge_done`, with the id of the tombstone as `target`, is written by L12's purger alone, in the last transaction of a purge, when rows, files, history and free pages are done. A backup set names a purge among its `purges` only when its copy has that row (L34); of an item of the vault (`tombstones.kind` `vault_item`) the tombstone itself says it, as that purge is one transaction. Of a forget in the owner's words `before` is the message, and of an `audience` the target names it, so that what came from a stranger's device can be told apart |
| `exports` | `id`, `space`, `device_id` (who signed), `locks` (json: the public halves that it is sealed for), `state` (waiting, making, ready, saved, stopped, failed), `why?`, `again` (how often a purge made it begin anew), `taken_at?`, `size?`, `sha256?`, `short?` (bytes that were missing), `left_out` (json: kinds and counts), `ended_at?`, `created_at`. At most one is open |
| `style_events` | `id`, `draft_id`, `run_id`, `bot`, `space`, `channel`, `kind` (accepted, edited, rewritten, discarded), `voice`, `voice_version`, `exemplar_ids` (json), `model`, `model_revision`, `draft_blob`, `final_blob?`, `diff?`, `changed_share?` (part of the characters the owner changed), `recipient_audience`, `recipients` (json, the addresses that the text was for), `lint` (json), `origin`, `labels` (json) |
| `x_holds` | `id`, `account_id?` (null: a browser that may be signed in as anybody), `from` (action, handoff, browser), `ref` (the id of that action, hand-off or press; one row for each), `intent_id`, `text_digest`, `answers?` (the post that is answered), `edits?` (the version that is corrected), `state` (claimed, unresolved, ended), `opened_at`, `ended?` (posted, refused, there, not_there), `ended_at?`, `post_id?` (once X or the owner has said that it stands), `taken_back_at?`, `browser_content?` (text, link, media or media_link), `poll_digest?` (keyed, in choice order). One row for each post that may go out on X, by whatever way (section 13.27). How it ended is said once. No words of a post, so a purge leaves it, and every backup has it |
| `x_post_versions` | `post_id`, `original_id`, `revision`, `created_at`. Known ids of an edited post in order, shared across accounts and browser presses. They survive a purge and a restart with the claims they identify. No text or author is kept here. |
| `send_series` | `series_id`, `n`, `action_id`, `draft_id`, `approval_id?`, `used_at?`. The sends of one draft that goes out as several, in their order: one `SeriesApprovalBody` names all of them, and each is used up by itself (section 13.27) |
| `x_looks` | `who` (an account, or `browser` where none is connected), `epoch`, `device_id?`. In which epoch the owner has said that the newest posts are right (section 13.27) |
| `recall_log` | `id`, `run_id`, `query`, `gated`, `items` (json), `tokens`, `origin`, `labels` (json) |
| `tasks` | `id`, `space`, `title`, `body`, `state` (open, claimed, done, cancelled), `origin`, `labels` (json), `spaces` (json: every space that contributed), `mode` (the strictest mode of the senders), `root_run_id?`, `from_bot?`, `to_bot?`, `claimed_by?`, `lease_until?`, `thread_id?` |
| `automations` | `bot`, `slug`, `own_id` (random, of this row alone, never used again after a removal; 1362), `file_sha`, `version`, `approved_version?`, `approved_digest?`, `enabled`, `priority`, `provenance` (user, bot, template, imported, system), `unread_count`, `failure_count`, `budget_hits`, `holds` (json: `{cause, since}`, with the causes `owner`, `account:<id>`, `budget`, `restore`, `unread`, `failures`, `mandate`, `check_failed`, `model`, and `device`: a device made or changed it that was never the owner's; the list is open), `next_due_at?`, `next_key?` (the key of that firing), `zone?` (in which it was worked out), `mandate_id?`, `authority?` (json: why the version may run), `addresses` (json: each fixed address with the source that gave it), `labels` (json, of the run that proposed it), `thread_id?` (where its runs are), `origin_thread?` (where it was asked for), `space`, `per_run_micro`, `per_day_micro`, `results` (delivered, for `stopAfterResults`), `told_digest?`, `offer_after?`, `off_by_bot` (its bot switched it off, so its bot may switch it on again without a question). It fires only when the present digest equals `approved_digest`, `enabled` is set, `holds` is empty and its bot is not archived (R-120) |
| `occurrences` | `id`, `bot`, `automation`, `trigger_key`, `due_at`, `state` (due, gated_out, running, done, nothing_to_do, failed, skipped, coalesced), `folded_into?` (set when `coalesced`), `run_id?`, `event_blob?` (what the trigger carried, with its labels), `reason?` (a code), `tapped?` (of one started by hand: the routine's own id, version and digest that the owner saw; with others nothing starts, 1362), `begun_as?` (a digest of the routine's own id and of what it does: its questions end with that, 2056), `started_at?`, `ended_at?`, `labels?` (json), `unknown_since?` (since when nobody can say whether what fired it still holds, without the time that the host slept or was offline), `unknown_at?` (the last try), `unknown_tries?` (tries in a row since the host woke up or came back to the network); unique (`bot`, `automation`, `trigger_key`) |
| `invited_starts` | `start` (digest of the automation and of the key that started it, primary key), `account_id`, `space`, `event` (digest of the event, or of its series, and of the automation), `sender?` (digest of the address; missing where the event itself says that the owner called it), `is_open` (nobody knows that the owner said yes), `day` (by the owner's clock), `created_at`. The work that events of others have started: in one space at most 3 a day of one sender and 10 in all that are open, and 3 a day by one event for one automation. Digests are keyed (`meta.digest_key`). Migration 0075 keeps each old start as an anonymous charge against every space and sender for its original day (`legacy:` and row number for `start`, empty account, space and event, null sender). A row goes after two days, and with the account (R-633) |
| `open_invitations` | `event` (keyed digest of the account, its sign-in binding, calendar and event or series, primary key), `account_id`, `seen_at`, `created_at`. Invitations that were seen before they were answered, so that a later yes is known as the owner's. Both this evidence and confirmed responses apply only to the same binding. A row goes 40 days after the last look that saw it so, and with the account (R-633) |
| `deliveries` | `occurrence_id`, `card_id`, `dedupe_key` (unique), `delivered_at?`, `seen_at?` |
| `attention_log` | `id`, `item_id`, `bot?`, `space?`, `kind`, `asked` (row, card, notify, urgent), `channel` (the same), `until?`, `reason?`. One row for each decision of `Attention.offer`: ids and codes, no text, kept 30 days |
| `attention_rates` | `space`, `kind`, `class` (a digest; primary key the three), `word` (less, never). What the owner wants less of (R-440) |
| `apple_lists` | One `device_id`, selected list and item `snapshot`, ordered `pending` edits, `created_at`. Removed on disowning or revocation (R-720). |
| `finds` | `id`, `space`, `kind` (promise, waits_for_you, no_answer, bill, renewal, delivery, birthday, expiry, conflict, meeting, repeat, change, prepare, travel), `subject` (a digest; unique in a space), `class` (a digest of those alike), `state` (found, told, yes, closed, ended, not_right, dismissed), `stage` (found, soon, due: that at which it was told last), `worth`, `title`, `why`, `quote?`, `fields` (json, what code read out of the source), `evidence` (json, the sources), `labels` (json), `prepared` (json, with the way back of each), `account_id?`, `clock?`, `shows_at`, `ends_at`, `card_id?`, `told_at?`, `over_at?`, `created_at`. What a bot noticed by itself (R-431, L91b). Forgotten 90 days after it is over |
| `find_history` | `n`, `find_id`, `state`, `before`, `by` (code, owner, bot), `device_id?`, `created_at`. What became of each, for Undo within seven days and for what is learned |
| `way_marks` | `space`, `key`, `state` (removed, off, asked, talking, talked, looked, everyday, own; primary key the three). What the owner said of a way in which they decide, or of an area, what code has asked or looked at, and whether the reading found an answer on a card to be everyday (R-695, R-696) |
| `way_presses` | `ref`, `kind` (undo, takeover; primary key the two), `device_id`. That the owner pressed Undo on a card or took over from a run |
| `way_uses` | `run_id` (primary key), `space`, `ways` (keys, sides and counts, no text). What a run was given, kept 62 days |
| `way_past` | `account_id`, `ref` (a digest; primary key the two), `space`, `entity_id`, `took_ms?`. How long a past mail waited for the owner's answer; none: it got none. Kept 180 days |
| `held_firings` | `device_id`, `firing_id`, `rev` (primary key the first two), `due_at?`, `is_backup`, `outdated_since?`. The firings of reminders that a device says itself while the host cannot be reached (R-165). `outdated_since` is the newest event when the firing was last found to be wrong; from then on the daemon says it itself, until the device says anew what it holds (R-612). They go with the device |
| `alarms` | `firing_id` (primary key), `command`, `device_id`, `state` (reserved, asked, set, refused, unknown, rang, stopped, gone), `at`, `rev`, `due_at`, `is_wanted` (0: it is to go from the phone), `sent` (the newest number that went out to the phone), `reason?` (`bare` with `set`: no usual notice stands behind it on the phone, so no other device relies on it), `tries`, `created_at`. One row a firing names the one phone that may set a real alarm for it (R-641). The highest number of each phone stays in `meta` (`alarm_command:<device>`) after its alarms have gone, beside what the phone last said (`alarms_said:<device>`) and the newest list from which a device said what it holds (`held_seq:<device>`). `list_given:<device>` names the firings that a device was given to hold and has not spoken of since, each with its time: it may ring for them, and is named so. No text is in here. Whether alarms are on, which phone sets them and the kinds that the owner named are the `owner_state` key `alarms` |
| `system_jobs` | `name`, `schedule`, `next_due_at` (never later than the next time from now: one written while the clock was ahead is put right at a start and at the next look of the scheduler), `last_run_at?`, `last_result?`, `failure_count`. The due time of a job of less than ten minutes is in memory: its `next_due_at` is the first one, and `last_run_at` that of the last run with a new result |
| `host_state` | `key`, `value`: `readiness`, `power`, `restart`, `seen` and `returned`, how this Mac is and what was last known of it (L85b, migration 0084); `networks`, `{passing?, hadPassing?, no?, on?}`: a home for this connection alone, the networks that the owner said no to, and the one that the server is on since when (L92j). About this Mac alone: no backup and no export holds it |
| `collections` | `space`, `slug`, `schema` (json: fields, `key[]`, `protected[]`, writers), `views` (json), `origin` (whose word the file is), `made_by?` (the change that made it, so that its Undo takes the file back too), `put_away_at?` (the owner stopped it, or it ended: its rows stay and no sentence becomes one of them), `asked_at?` and `asked_card?` (when and where they were asked whether they still keep it). Both json columns are `content` |
| `records` | `id`, `space`, `collection`, `data` (json), `rev`, `origin`, `labels` (json; those of the values that stand in it now), `updated_by_run?`, `updated_at`, `deleted_at?` |
| `record_history` | `id`, `record_id`, `rev`, `change_id` (the same for all rows of one `fill` or one call), `before` (json) and `after` (json; only the fields that changed: `before` is null for a row that was added, `after` for one that was removed), `labels`, `device_id?`, `evidence` (json: source kind, reference, sender domain for mail, digest, time observed; one record for the revision and one for each protected field changed), `undone_by?`, `run_id?`, `origin`, `at`, `step_confirmed_at?` (when a later source reaffirmed the same pipeline step) |
| `sheet_links` | `space`, `collection` (one for a tracker), `state` (`known`: a list came from it and nobody asked for more; `on`; `held`; `ended`: purged, or something that came by it is in the vault. With `rel_path` it can go on from another version of the file; without, it goes once the owner was told. `held` without `why`: it waits for that version), `why?` (gone, unreadable, outside, shape, undone, failed: its last step failed three times in a row and is tried again now and then, and of a sheet online shared, review, account), `next` (first, fresh, step), either `folder_id?` or `account_id?` with `file_id?`, `rel_path` (the way in the folder, or the name of the sheet online), `place` (json: which table of the file), `columns` (json: column to field), `fills` (json: the changes by which its lists came in), `seen?` (size and time at the last look, or the version at the service), `tag` (the digest dealt with last), `agreed?` (what the owner has said to what others may have written: none, nobody else could open it; empty, they have to see it; `?<digest>`, it was shown; `<digest>`, their yes to just that), `last?` (json: the last step that wrote), `thread_id?`, `card_id?`, `asked_by?` (the run or the device), `goes` (`in`: from the sheet into the tracker alone; `both`: what was changed in the tracker alone goes into its cell, too), `wrote?` (json: what was tried last to write into the sheet, with the edit or the code of why not, and `into`, the version it went into until a step has taken the next one) (L94, R-594, R-629) |
| `sheet_base` | `space`, `collection`, `key`, `data?` (json: what the line held at the last step; null: it went with that step), `record_id?`, `rev` (the revision that the step left), `is_own` (all that ever stood in the row came from the sheet), `change_id`, `was?` (json: the line before that step, for its Undo), `sent?` (json: what is on its way into the cells of this line, by field: the run and the value; written before anything goes out, gone when it is known what the cells hold), `marks?` (json: what does not go out by itself: `since`, the revision that the line was first held against; `told`, what the owner knows of; `over`, what they want in the cell, each with the words that the cell showed) (L94) |
| `work_behind` | `id` (a run in which code worked, a change of rows, or the key of a firing), `run_id` (a run that brought it about), `created_at` (kept 90 days): by it a trigger knows its own work when code has carried it on, as into a sheet. No content (L94, L19b) |
| `aims` | `n`, `space`, `collection`, `what` (json: `counts` entries, sum or now, `field?`, `where`, `goal`, `start`, `since`, `from`, `until?`, `every?`, `within?`), `before?` (json: the same before the newest change, for its Undo), `period` (the first day of the time that was looked at last), `told?` (`behind`, `reached`), `card_id?`, `said` (the message of the owner), `bot`, `created_at`, `dropped_at?`. No sum is kept (R-653) |
| `accounts` | `id`, `space`, `kind` (suite, mail, calendar, contacts, files, slack, telegram, site, mcp, provider, apple_messages, apple_reminders, apple_notes, x (L44), phone (L97), house_maker; an open list in code, as the registry stops a start with a kind that nobody registered), `label`, `origin_url?`, `state` (ok, needs_sign_in, removing), `paused`, `identity_key?` (unique over all rows; an HMAC under `digest_key` over service, tenant and principal, or server and login), `binding`, `generation`, `rev`, `config` (json, no secrets; `config.connection` holds the connection's state, and on a part's row `config.connection.suite` is the id of its `suite` row, which owns the bundle and the identity key, R-098). `paused` is set by the owner, or by code on a changed issuer, on a suite or on one part, and only its own signed resume clears it. `binding` rises when a sign-in cannot be shown to be the same principal. `generation` rises at pause, resume, removal, restore and when a new bundle comes into force (R-105, R-110); for `site`, unique (`space`, `origin_url`) (R-061) |
| `sign_ins` | `id` (the attempt that the owner signs for), `account_id`, `card_id`, `device_id`, `run_id?`, `lease_id` and `document` (the tab, and what stood in it when the owner tapped), `binding`, `generation`, `stages` (json: the names of all its stages), `codes`, `is_to_keep`, `phase` (`waiting`, `released`: the signature is spent, `sent`: written before the password or a code goes into the page, `code`, `confirm`: the owner has yet to say that it is them, `over`), `outcome?` (`ok` or the reason; written once), `ends_at`, `created_at`, `ended_at?`. One sign-in with a login that the owner gives on their device (L18a, rules a to n). No value, token, text or address. At most one that is not over for an account. The start of the daemon ends what is left: `unconfirmed` from `sent` on, else `expired`. A row goes 30 days after its end and is in no backup |
| `telegram_messages` | `seq`, `account_id`, `chat_id`, `message_id`, `at`, `sender`, `chat_title`, `text`, `edited_at?`, `attachment?` (json), `labels` (json), `own` (the owner wrote it, or the bot for them), `reply_to?` (the message that it answers), `withheld` (after a gap or a change of rights, until that chat delivers again or the owner says "Keep"; no read, search or recall returns it, R-114), `purged` (its words are gone for good and an edit brings none back; no read or search returns it); unique (`account_id`, `chat_id`, `message_id`). Kept `keepDays` (90); a row is deleted when the message is deleted at the service (L37a) |
| `folders` | `id`, `space`, `label`, `path` (the real path the owner chose), `opened_by` (daemon, helper), `host_choice?` (the matching choice in Xinu Host), `access` (read, write), `device_id`, `body`, `key_id`, `signature`, `revoked_at?`, `file_no?` (the number that the disk gives to the folder: what is closed, or open for reading only, stays closed in an open folder when the owner gives it another name or place there). `Subject.folder` and helper places name a folder by this `id`; the helper keeps its own copy of the folders it opens |
| `kept_files` | `id`, `run_id`, `folder_id`, `kind` (`change`, `move`, `made`: it came out of a workspace, `trash`), `path`, `moved_to?` (of a move), `temporary?` (the file beside it, while the two change places; of `trash` the copy beside its old place while Undo brings it back, under a name of which half is by chance, so that nothing else is ever taken for it), `old_blob?` (none: the bot made the file), `new_digest` (of everything that was moved, for the other kinds), `made_folders` (the folders that a move made, with the number of each on the disk: Undo takes them away again when they are still the same and empty), `put_aside?` (where Undo has put a folder that stood in the place of this one), `bytes` (what the copy of something in the Trash takes), `thing_id?` (the number on the disk of what was moved or went to the Trash, and when it was made: Undo leaves another thing that stands there since), `card_id?` (the `notice` with Undo), `not_after` (30 days, and a night that counted since), `state` (`kept`, `written`, `crossed`: stopped while it wrote and changed by somebody since, `undo`, `undone`, `left`), `asked_at?` (one press of Undo), `asked_after?` (the last change there was at that press), `back_card?` (the notice that says how it went), `why?` (why a file is not back). The row and the reference to the old bytes are written before the file is. A change that the owner said yes to has a row too, unless the file is new or there is no room. All versions together have at most 2 GB: the oldest runs make room once they are older than 7 days, and otherwise the change asks. The old bytes are content, so a purge drops them (L42a). A copy of what went to the Trash lies in `kept/<id>-<created_at>/` of the data folder, a name that never comes twice (no id does either), and one act of up to 1 GB keeps one (L42b) |
| `outside_files` | `place` (the digest of the path), `folder_id`, `within` (json: the digests of the folders it lies in, for a folder that is opened again has another id), `sha256` (of the bytes), `created_at`. Files in folders of the owner that a bot saved out of the web, a mail or an attachment: they stay text from outside for whoever reads them later (R-535). Digests only (L42b) |
| `noted_tries` | `ref` (primary key: the way, the account, and the message or file by the ids of its service), `account_id`, `attempt_id` (the line on "Who tried"), `by_name` (1: nothing but a name speaks against them), `created_at`. What was found odd and noted once is no other try when it is read again (R-702). Kept as long as the line, 90 days |
| `watches` | `bot`, `automation`, `member` (the place in a group, 0 for one alone), `source` (who looks: `message:mail`, `tracker`, `bot`), `account_id?`, `arming` (another one each time it is switched on, so that an answer from before counts no more), `state?` (json: what its source wants back at the next look), `next_at?` (none: its source says when), `failures`, `created_at`; primary key (`bot`, `automation`, `member`). The row goes with its automation (L19b) |
| `systems` | `bot`, `slug` (primary key the two), `space`, `version`, `digest` (of the version in force), `previous_digest?` (what a rollback puts back), `state` (on, paused, held, stopped, removed), `reason?` (of `held`: changed, device), `authority` (json: `free`, or `signed` with the key and the addresses on the sheet), `labels` (json), `thread_id?` (whose talk it is: of a private one it is private too), `since`, `removed_at?`. A removed one can come back for 30 days (L41a) |
| `system_versions` | `bot`, `slug`, `digest` (primary key the three), `space`, `version?` (none: a draft that nobody kept, which goes after 30 days), `manifest` (json), `files` (json, by path), `given` (json: each address that its chat was given unchanged, and by whom), `labels` (json), `thread_id`, `run_id`, `key_id?` and `device_id?` (who signed or tapped for it), `disowned` (1: a device that was never the owner's had a part in it, so no way back leads to it unless the owner asks for it all the same). The talk that tried it first stays its origin (L41a, 1394) |
| `system_runs` | `occurrence_id`, `bot`, `slug`, `space`, `step`, `digest`, `input_sha?`, `result_sha?` (the same input gives the same result), `result` (nothing, report, failed), `reason?`, `as_of?`, `because?` (json), `rows?` (json: what `system.logs` answers from), `log?`, `labels` (json), `due_at`. Written with the end of its occurrence, and kept for 400 days (L41a) |
| `system_pages` | `bot`, `slug`, `digest`, `page` (primary key the four), `space`, `view` (json: a view of the kit as it was checked, its pictures named by their digests), `labels` (json), `as_of?`, `occurrence_id?` (none: written when the draft was tried), `created_at`. One row for each page and version, so the version before still has its page (L41b) |
| `system_orders` | `bot`, `slug`, `book` (its currency and start), `intent` (primary key the four), `digest`, `occurrence_id`, `instrument`, `side`, `quantity`, `limit_micro`, `state` (open, filled, refused), `refusal?`, `fill_micro?`, `cost_micro?`, `filled_at?`. Orders on paper; no real one is ever made of them (L41a) |
| `system_marks` | `bot`, `slug`, `book`, `instrument`, `kind` (mark, split, dividend), `at` (primary key the six), `micro`, `per` (of a split: `micro` new ones for `per` old ones), `digest`, `occurrence_id`, `day` (of the owner). A price that was kept once is never changed (L41a) |
| `cursors` | `account_id` (an account id, `aut:<bot>/<slug>` for what a script saved, or `kept_back`), `stream`, `position` (where "new item" detection has reached). Beside the `state` of a step of a system stands `state_labels`: `{labels, isTheirs}` of all that it was made from. The same of a book on paper, of the runs that wrote in it, stands at `aut:<bot>/sys-<system>-` as `book_labels:<book>` |
| `doc_files` | `id`, `space`, `thread_id?` (the only conversation that finds it: for a file of its workspace, and for what a private one has read), `kind` (xlsx, xlsm, csv, tsv, docx, pptx, pdf, html, text), `place` (`blob:<digest>`, `folder:<id>/<path>` or a path in the workspace), `name`, `tag` (the digest of the bytes read last), `labels` (json), `indexed_tag?` (of the bytes whose entries the search holds), `created_at`: one reference to a document that a bot has read (L45a) |
| `blob_notes` | `blob`, `page` (0: the picture itself), `copy_version`, `copy?` (the JPEG that a model may see; the row holds its reference), `width?`, `height?`, `taken_at?` (as the camera wrote it, without a zone), `pages?` (of the PDF), `text` (the words read on the host, without secrets), `hides` (json: the kinds of secrets that stood in it; with one no model sees the picture), `confidence`, `coverage` (both of 100), `careful` (0: only the quick reader has answered, so it counts as not read), `judged_by` (the version of the check behind `hides`; under another one the words are checked again), `fault?` (invalid_file, too_large), `created_at`. Key: `blob`, `page`, `copy_version`. It says no more than the bytes do and is kept once for the same bytes; it is read by reference to the blob (L48b) |
| `picture_refs` | `id`, `space`, `thread_id?` (the only conversation that finds it: a private one), `blob`, `page`, `name`, `labels` (json), `state` (new, words, shown, described, no_model, not_allowed, day_limit), `description?` (what a model said of it), `read_by?`, `run_id?`, `created_at`: one picture as one space knows it (L48b) |
| `made_pictures` | `id`, `space`, `thread_id`, `run_id`, `root_id`, `step_id` (the call that gets it), `op` (make, change), `prompt` (as it went out, without secrets), `shape?` (square, wide, tall), `source_blob?` (of a change), `provider`, `model`, `state` (asked, made, refused, failed, lost), `blob?`, `card_id?`, `cost_micro?`, `why?` (a code), `labels` (json), `after_n` (the number of the newest message when it was asked for, and when it ended), `created_at`, `ended_at?`: one picture that a model was asked for. Migration 0153 (L48c) |
| `picture_reads` | `id`, `space`, `run_id`, `step_id?`, `blob`, `page`, `kind` (turn, reader, look), `sent` (0 until its request goes out), `created_at`: each time that a picture goes to a model, a repeated request too; the bound of a day counts them (L48b) |
| `desk_projects` | `id`, `thread_id`, `run_id` (the one that opened it), `bot`, `space`, `name` (once in a thread), `repository?` (an https address), `hosts` (json: all that its programs reach), `labels` (json: with what the owner's yes was given, and what has been put there since), `created_at`. A folder for work in the bot's own Mac (L60c, migration 0257). It goes with its thread, or 30 days after its last job |
| `desk_jobs` | `id`, `project_id`, `thread_id`, `run_id`, `bot`, `space`, `kind` (`command`, `part`: code's own step, `agent`, `sign_in`), `command` (as the owner reads it), `state` (`starting`, `running`, `over`, `lost`), `attempt` (the start of the Mac in which it runs), `way?` (json: `id` and `digest` of its credential at the proxy, never the credential), `ended_by?` (what the guest says: `exit`, a limit, or `stopped`, `paused`, `input_failed`), `exit_code?`, `left_over` (json: names of what still ran when it ended), `labels` (json), `stop_requested?` (`stopped`, `paused`, `input_failed`, until confirmed), `can_retry` (one local build or test on a new guest), `until_at`, `ended_at?`, `created_at`. One program there. The row outlives the daemon, and a `lost` one offers Start again (L60c) |
| `doc_edits` | `id`, `thread_id`, `run_id`, `action_id?`, `kind` (`in_place`, `copy`, `new`), `path`, `before_tag?`, `after_tag` (digests of the bytes), `diff` (json: at most 200 lines), `labels` (json), `own_flag` (this edit or one before it asks for a full calculation), `is_altered` (a bot has changed or written what the file holds; false for pages that were only taken out of a file, so that an old signature is not set beside changed pages, R-548), `state` (`staged`, `settled`, `conflict`, `overwritten`, `undone`), `earlier?` (the bytes before, of a file in a workspace; those of a folder lie with `kept_files`; of an edit at a service the sheet as it was, or the copy that went out, until it is known how the edit ended), `undone_by?`, `not_after` (30 days), `created_at`, `online?` (json: of a sheet that exists at a service alone its account and file, when the edit went out, whether the service has said that it took it, whether nobody has read it again since (`isUnseen`), the steps, and what each cell held before and after; `path` then lies on no disk), `records?` (json: the rows of trackers whose values code has written with it; the edit is purged with any of them): one change of a document by a bot, written down before the file is (L45b, L45c) |
| `online_reads` | `thread_id`, `source` (the account and the file, as labels name it), `tag` (the digest of what was read), `account_id`, `created_at`; primary key (`thread_id`, `source`, `tag`). Which files at a service a conversation has read, and as what: an edit goes only into such a one. A row goes after 30 days, with its conversation, and with the account (L45c, migration 0096) |
| `find_picks` | `id`, `space`, `thread_id`, `run_id`, `card_id?`, `request` (the owner's words), `words` (json), `goal` (json: `chat`, `work`, or `draft` with its id, `rev` and audience), `candidates` (json: what the card shows, and for each file its place, reference, size, version and digest), `searches` (which search of its run it was; the run keeps the count), `picked?` (json: the one that was tapped), `device_id?`, `picked_at?`, `until?` (ten minutes later), `used_at?`, `is_no` ("None of these"), `labels` (json), `created_at`: one request for a file, from its search to the hand-over (L47a, R-605) |
| `file_jobs` | `id`, `thread_id`, `run_id`, `bot`, `space`, `kind` (`pdf.pages`, `pdf.ocr`, `pdf.to_images`, `pdf.compare`; L50b: `pdf.redact`, `pdf.to_word`, `pdf.to_workbook`), `route` (`library`, `owner`), `state` (`queued`, `running`, `review`, `stopping`, `done`, `declined`, `failed`, `cancelled`, `unknown`), `draft`, `labels` (json), `args` (json: the options, and the inputs with their digests), `checks` (json), `outputs` (json: empty unless every check has passed; each file with its card), `fault?` (json: why there is no result), `is_giving` (the checked files are being given out), `ended_at?`, `created_at`: one job on files (L50a) |
| `documents` | `id`, `thread_id`, `run_id`, `bot`, `space`, `kind` (`letter`, `report`, `one_pager`, `contract`, `deck`, `form`), `title`, `template?`, `template_digest?`, `template_body?` (json: the template as it was when the document was begun), `form_sha?` (a blob: the owner's file that it is filled into) and `form_body?` (json: its name, its format and its places, L51b), `style_digest`, `current` (the number of its newest version), `state` (`draft`, `finished`, `delivered`), `given_out?` (the version given out last, L51b), `created_at` (L51a) |
| `doc_versions` | `doc_id`, `n`, `parent?`, `made_by` (a run, or `owner` for a file that came back), `sha256?` (the file, a blob), `format` (`pdf`, `docx`, `pptx`), `finished`, `labels` (json), `tree` (json: the blocks), `fields` (json: each value with its source), `findings` (json: what the checks say), `created_at`. A row is never updated (L51a) |
| `meetings` | `id`, `thread_id`, `device_id` (the Mac that listens), `bot`, `space`, `title` (empty: no name yet), `state` (`taking`, `ended`, `written`), `sound` (`microphone`, `both`), `notes?` (json: `MeetingNotes`), `told` (how many lines there were when the bot was last told to write), `started_at`, `ended_at?`, `stop_asked_at?` (the owner ended it elsewhere and its Mac has not said yet that it is over), `created_at`: one meeting that a Mac of the owner's writes down (W8). No sound is in it |
| `meeting_runs` | `meeting_id`, `run_id` (primary key together), `is_order` (the run was told to write the notes of this one), `is_done`, `created_at`: the runs that had to do with a meeting. What they said in a talk goes with it (W8) |
| `meeting_lines` | `meeting_id`, `n` (primary key together; the Mac counts from 1), `at` (milliseconds since the start), `who` (`room`: the microphone; `mac`: what the Mac played), `text`, `created_at`: what was said there (W8) |
| `cache` | `key` (covers the space and `private_to`), `space`, `kind` (search, fetch), `blob`, `labels` (json), `fetched_at`, `ttl`, `private_to?` (for whom it was read: a device, or empty for the whole space; NULL: not said, and then neither the copy nor its card is given to anybody) |
| `breakers` | `provider`, `state`, `until`, `reason`. For a model provider the key is `<slug>@<host>` for an outage of the vendor, and for one profile `<slug>/<account id>` for a limit, the same with `#quota` for an empty account and with `#sign_in` for a lost sign-in: each has its own end, and none shortens another. For a search provider it is the slug |
| `plan_leaves` | `id`, `account_id`, `work`, `turns_a_day`, `mandate_id?`, `signed_at`, `ended_at?`, `ended_by?` (owner, vendor, sign_in), `signed_by?` (the device, so that a leave ends with one that was never the owner's; R-718). One signed leave under which runs the owner did not start may draw on a subscription plan (R-637, L39b). `work` is `all` (all of the owner's own work) or a `<bot>/<slug>` of one automation; a re-signature with more turns or other work is a new row whose id is the revision a reservation binds to; `turns_a_day` 0 is a leave narrowed to nothing; a leave that hangs on a mandate ends when the mandate does |
| `plan_turns` | `id`, `leave_id`, `account_id`, `work`, `day`, `run_id`, `root_id`, `step_id`, `attempt`, `automation?`, `state` (held, used, released), `marked_at?`. One turn held, used or given back against a leave, written before the request in the transaction that counts them. `day` is the owner's day of `periods` at the reservation and the turn counts in it whatever the clock does later; the identity is `run_id`, `step_id`, `attempt`; `marked_at` is the durable mark set right before the prompt is sent, NULL meaning it surely never left (a restart gives the turn back) and set meaning it may have gone out (a restart counts it used) |
| `plan_waits` | `run_id` (one), `account_id`, `created_at`, `opens_at?` (it waits for the share of the next day, which begins then; R-718). One run the owner did not start waiting for a plan sign-in to come free rather than falling to its next model, while an attended run of the owner's is working or waiting on that very sign-in (R-637 point 5, L39b). `created_at` is when it FIRST waited, and the row is written once and kept, so its creation time IS its first-wait time: the 15-minute total deadline counts from it and is never renewed across the running interludes between waits, and the oldest waiter on a sign-in (by `rowid`) goes on first, one at a time. The row is written when the run first waits and removed the moment it reserves, falls to its chain, or ends; a restart drops any whose run is no longer waiting |
| `model_choices` | `scope_kind` (message, thread, everyone), `scope_id` (a thread; for a message `<device>:<client op>`; the empty string for `everyone`), `role` (talk, write_out, background, vision), `choice` (json: the `Selection` `{ refs, mode, headroomPct? }`), `updated_at`. What the owner chose for one message, one talk and everyone. The choice for a bot stands in its `BOT.yaml`, and that for a space in the `chosen` of its signed provider entries, so each place holds its choice once (R-148, L40). A row goes with its talk or message; one for a message that has not come goes after three days. `mode` is `fixed`, `balanced` or `automatic`, whose `refs` are empty (R-563). Primary key (`scope_kind`, `scope_id`, `role`) |
| `model_bounds` | `id` (always 1), `families_off` (json: the ids of the families that Automatic does not take), `ask_first?` (the company asked before the others), `careful_from_micro?` (null: 60 percent of the limit of the day), `strong_day?` (the day for which the owner lifted that), `changes` (json: which devices changed it last, and how it stood before each; more than one only while the owner is asked about them), `updated_at`, `switching` (`manual`, or `automatic` once the owner chose it: whether one plan takes over from another of its company at a limit, R-148), `first_plans` (json: by the program of a plan `{account, at}`, the one that the owner has put first and when). One row at most, metadata; without it the presets hold (R-563) |
| `model_changes` | `id`, `state` (shown, applied, undone), `scope_kind` (message, thread, bot, everyone), `scope_id`, `role`, `asked` (json: what was asked for), `digest?` (of all that it was shown over), `steps` (json: every choice that it changed, as it was and as it became, and of a bot the part `model` of its file both times, comments too), `thread_id?`, `card_id?`, `device_id?` (who put it in force, or who took it back), `updated_at`. A change for everyone is shown first and put in force only as it was shown; the row holds the way back, once (L40-A7). A row that was only shown goes after a day, and the last 50 changes are kept |
| `pushes` | `id` (also the id of the request at Apple), `device_id`, `subject` (`card:<id>`, `run:<id>`, `device:<id>:<enrolled or revoked>`), `notice_id` (one notice on a device for each: the card, or the thread of an answer), `thread_id?`, `level` (passive, active, time_sensitive), `state` (waiting, sending, sent, taken_back, ended, refused), `reason?`, `tries`, `due_at`, `expires_at`, `sent_at?`. `sending` is noted before the push goes out; when it is not known how that ended, also after a crash, it goes out once more under the same id (`reason` = `unclear`), and the device shows it once (R-707). One row for each device and subject, ids alone; kept 30 days (L09b). One row for each phone with an address and each Mac that listened for notices in the last 7 days |

**Action states** (R-012). Any other transition answers `conflict`.

| From | To |
|---|---|
| `proposed` | `approved`, `refused`, `expired`, `superseded` |
| `approved` | `dispatched`, `expired`, `superseded` (also when the run is cancelled, the owner takes "Undo", the account's `binding` rises or a check at dispatch fails) |
| `dispatched` | `confirmed`, `unconfirmed`, `failed` |
| `unconfirmed` | `confirmed` or `failed`, by look-up or by the owner through `/actions/{id}/resolve` |

An action is `confirmed` when its receipt is `submitted` (the service took it) or `read_back`; `receipt_level` keeps
which. Anything else is `unconfirmed` and is never sent again (R-018). So is an approved read that ran
out of time or was stopped while it ran, or whose tool says that what it carried may have arrived (CHANGES 647, 786). A connector or library retries only an operation
marked `idempotent` in section 7, and a send never is.

**One intent, one send** (R-102). At `evaluate`, and again inside the dispatch transaction, code looks for other sends
with the same `target_key` or the same `intent_id`, in `actions` and in `handoffs`. A hand-off that is `open` or
`unknown` counts as `unconfirmed`, one that is `reported` or `seen` as `confirmed` at `ended_at`, and one the owner
called "Not sent" as nothing (R-130):

| The other action | This one | Result |
|---|---|---|
| to the same target, `dispatched` or `unconfirmed` | same `intent_id` or same `text_digest` | `duplicate_unresolved`; the card says "An earlier copy may have gone" with "Check again" and a signed "Send anyway" |
| to the same target, `dispatched` or `unconfirmed` | another text | floor prompt that names the other one |
| to the same target, `confirmed` within the window of section 11 | same `intent_id` or same `text_digest` | floor prompt that says when it was sent |
| to another target, in one of those states | same `intent_id` | floor prompt that names the earlier one, its target and its time |

On X the same words count as a copy. One order can be for several posts, and each position in a series has its
own place. The owner can also send separate drafts written before the first one went (CHANGES 2084, 2170, 2217).
A live claim for that order counts for every bot, even with different words or another account. The check and the
new claim are one transaction. After a lost answer the newest posts of the account are read (`Sender.lookFirst`).
A match settles the hold and its action. The second draft shows the address of the first. For a different post
after a confirmed one from this run or its helpers, the same reader of the owner's order counts what went out
and checks that they asked for this one too. This holds in the browser as well. If in doubt, one card names the
earlier copy. The owner can sign for the new wording with the uncertain or confirmed copy in `despite`.
That signature does not allow the same words twice or pass a claim still under way.

An approval given on such a card lists the ids of the earlier actions and hand-offs in `ApprovalBody.despite`. At
dispatch an earlier one that is not in that list refuses the send as `duplicate_unresolved`, whatever else was signed.
For `channel: 'x'` the first row has no "Send anyway" for the same words, or for another answer to the same post: the id of
an **unresolved** copy there in `despite` is refused,
and only the owner's "It is there" or "It is not there" ends it (R-102; `x_holds`, section 13.27). That word settles the
hold and the action or hand-off below it in one transaction. The other rows hold for X as for every channel: a
`confirmed` copy is named in `despite`, and the signature lets the post go.

**Checked again at dispatch** (R-103). For an action authorised by `policy` or a grant, steps 1 to 7 run again on the
stored content and labels under the current policy, and recipients are counted in that transaction from `actions`. When
the answer is stricter than `decision`, nothing is dispatched and the action becomes `superseded`. If the new answer is
ask, the engine proposes the same content again under the same `intent_id` and raises its card; if it is block, the
caller gets `policy_blocked`. For a signed approval only a block refuses, as `stale_policy`, besides the check above.

**Undo** (R-107). An action the owner sends from a card is `approved` with `undo_until` set and is dispatched when that
time has passed. "Undo" moves it to `superseded` and the draft to `open`. After a crash or a pause in that time nothing
is dispatched by itself: the card offers "Send now", which needs no new signature while the approval stands. An action
of an automation or of a grant has no undo time. One exception: a draft that has waited for the owner's word on who writes
(R-547, point 6) is `approved` by `policy` or `grant:<id>` for no run, with `undo_until` set to that moment, and the engine
sends it at once. After a crash or a pause it is `superseded` with `run_ended`, and its draft waits as before.

**Drafts** (R-017). Edit, discard and prepare can supersede a proposed action. Only edit and discard can supersede an
approved action. Prepare checks for approval before reading external data and again when saving the action. If the owner
has approved the send, prepare returns `conflict`. From dispatch on all three operations return `conflict`. A draft is
`sending` while its action is `dispatched` or `unconfirmed`, `sent` on `confirmed`, and `open` again, with no action, on
`failed`, `refused` or `expired`, until its own retention ends. An `expired` draft goes back to `open` through "Reopen",
which resolves voice and target again (R-109). `handed_off` is entered from `open` or `prepared` for an `apple_messages`
account and, from L44 on, an `x` account only: the text is open in Messages, or on X's own page, on one device, and every
edit, discard, prepare, second hand-off and daemon send answers `conflict` until that `handoff.id` is reported sent
(`sent`) or not sent (`open`), also after a restart (R-108). When the draft's retention ends first, the draft is `expired`
and the hand-off `unknown`: nobody said that it did not go, so a later send of the same thing still shows "An earlier copy
may have gone" (R-130).

**After a restore** (R-044). The ledger of section 12 is applied first. The `epoch` changes; `dispatched` actions become
`unconfirmed`, `proposed` and `approved` ones `expired`; every automation gets the hold `restore`; accounts that were
`ok` are `needs_sign_in`, `paused` stays as it was and `generation` rises; `owner_state` is left as in the set and
clients put theirs again after clearing what was purged; a value from an earlier epoch answers `stale_epoch`. Grants are
`suspended`, and one returns to force only through a new `GrantBody` signed under the new epoch. The first `audit_log`
row has kind `restore` and names the set and the head it resumed from. A purge that meets an action in `dispatched` or
`unconfirmed`, here or in daily use, blanks its content columns and its draft's and keeps the row with `intent_id`,
`target_key`, `text_digest` and state, so that a second send is still stopped (R-113).

**Content marks** (R-042). These columns are `content`; every other column is `metadata`. A purge covers all of them,
the FTS mirrors and the files marked in section 12, and its test walks the inventory. A purged grant or folder is also
revoked, since its signature no longer checks. A purged refusal loses its subject and stands, and a purged rule counts as
the narrowest value, for Xinu Host still knows that there was one; of one that it has not heard of yet, a row without
content stays until it has.

| Tables | `content` columns |
|---|---|
| Conversation | `threads.title`, `events.payload`, `messages.blocks`, `client_ops.response`, `cards.body`, `.fallback`, `drafts.target`, `.text_blob`, `.claims`, `.lint`, `.context`, `owner_state.value`, `sessions.prefix_blob`, `.observation_blob`, the bytes behind `blobs` |
| Devices | `devices.continuity` |
| Channels | `telegram_messages.sender`, `.chat_title`, `.text`, `.attachment` |
| Runs and effects | `steps.result_blob`, `leases.resource`, `actions.target`, `.payload_blob`, `.facts`, `.receipt`, `audit_log.body`, `.salt`, `cache.blob`, `cursors.position`, `watches.state` |
| Policy and access | `grants.subject`, `.body`, `.errand`, `mandates.purpose`, `.source`, `.reach`, `.body`, `mandate_drafts.draft`, `.source`, `denials.subject`, `.reason`, `policy_items.value`, `.signature`, `rule_changes.before`, `.after`, `outward_text.origin`, `.learned_from`, `accounts.label`, `.config`, `folders.label`, `.path`, `.body`, `kept_files.path`, `.moved_to`, `.temporary`, `.old_blob`, `.made_folders`, `.put_aside` |
| Memory and voices | `entities.name`, `.handles`, `.card_names`, `.own_record`, `contacts_sent.handle`, `facts.subject`, `.predicate`, `.value`, `.reason`, `.search_terms`, `vectors.v`, `chunks.path`, `.heading`, `.text`, `proposals.target`, `.diff`, `.diff_blob`, `.source`, `.change`, `home_paths.path`, `imports.source_blob`, `.report`, `import_parts.report`, `imported_chats.text`, `memory_audit.target`, `.before`, `.after`, `tombstones.reason`, `style_events.draft_blob`, `.final_blob`, `.diff`, `.lint`, `.recipients`, `recall_log.query`, `.items`, `taught.wish`, `task_runs.plan`, `task_offers.kind`, `.fields`, `.total`, `.points`, `.cash`, `.link`, `site_pace.origin` |
| Wiki | `wiki_pages.title`, `.aliases`, `wiki_sources.ref`, `.title`, `.blob`, `.text`, `wiki_lines.text` |
| Vault | `vault_items.title`, `.person`, `.places`, `.hint`, `.plain`, `.choice_body`, `.signed_scope`, `.held_names`, `vault_versions.envelope`, `.host_wrap`, `.next_owner`, `.blob`, `.hint`, `.plain`, `vault_takes.said`, `vault_files.stand_in`, `.kept`, `vault_uses.place`, `purchases.shop`, `.cart`, `.service_ref` |
| Model choices | `model_changes.steps` |
| Health | `health_days.value` |
| Wishes | `wishes.tool`, `.operation` |
| Work | `contact_times.address`, `extracted_items.content`, `.pending_handles`, `apple_lists.snapshot`, `.pending`, `finds.title`, `.why`, `.quote`, `.fields`, `.evidence`, `.prepared`, `automations.addresses`, `occurrences.event_blob`, `tasks.title`, `.body`, `collections.schema`, `.views`, `aims.what`, `.before`, `records.data`, `record_history.before`, `.after`, `.evidence`, `sheet_links.rel_path`, `.file_id`, `.place`, `.columns`, `sheet_base.key`, `.data`, `.was`, `.sent`, `.marks` |
| Systems | `systems.authority`, `system_versions.manifest`, `.files`, `.given`, `system_runs.as_of`, `.because`, `.rows`, `.log`, `system_pages.view`, `.as_of`, `system_orders.book`, `.intent`, `.instrument`, `.quantity`, `.limit_micro`, `.fill_micro`, `.cost_micro`, `system_marks.book`, `.instrument`, `.micro` |
| The bot's own Mac | `desk_projects.name`, `.repository`, `.hosts`, `desk_jobs.command`, `.left_over` |
| Documents | `doc_files.place`, `.name`, `doc_edits.path`, `.diff`, `.earlier`, `.online`, `file_jobs.args`, `.checks`, `.outputs`, `.fault`, `documents.title`, `.template_body`, `.form_body`, `doc_versions.tree`, `.fields`, `.findings`, `find_picks.request`, `.words`, `.candidates`, `.picked` |
| Meetings | `meetings.title`, `.notes`, `meeting_lines.text` |
| Errands | `errands.address`, `.purpose`, `.for_id`, `.origin`, `.proposed_by`, `.plan`, `.record`, `.outcome`, `.reference`, `.proof`, `errand_lines.label`, `.value`, `.source` |
| Calls | `calls.request`, `.sheet`, `.authority`, `.looked`, `.note`, `call_callbacks.name`, `.number`, `call_talks.agreed`, `.left_open`, `call_lines_now.text`, `call_lines.text`, `call_ins.number`, `.caller`, `.note`, `call_promises.what`, `.event`, `call_sheets.sheet`, `.authority` |
| Pictures | `blob_notes.text`, `.taken_at`, `picture_refs.name`, `.description`, `made_pictures.prompt` |
| The house | `house.name`, `.place_label`, `.lat_tenths`, `.lon_tenths`, `.tz`, `house_homes.name`, `house_rooms.name`, `house_links.name`, `house_devices.maker`, `.model`, `house_parts.name`, `.runs`, `.choice_body`, `house_groups.name`, `.members`, `house_names.alias`, `house_seen.key`, `house_state.value`, `house_log.value_from`, `.value_to`, `.cause`, `house_waiting.value`, `house_days.counts`, `.meter_sum` |
| The lock | `owner_attempts.who`, `.address`, `.asked`, `standing_orders.people`, `.only_this`, `text_orders.body` |
| Views | `views.title`, `.body`, `.name`, `view_revs.body`, `.change`, `view_state.state`, `view_examples.wish` |

## 3. Events

Every persisted event is one row in `events` and one WebSocket frame. Clients apply them in `seq` order. `message.delta`,
`state.changed`, `house.now`, `house.frame`, `place.asked`, `notes.asked`, `meeting.asked`, `files.request` and `call.now` are
the nine exceptions. They are sent live without a `seq` and are never stored in `events`.

| Type | Payload (main fields) |
|---|---|
| `thread.created`, `thread.updated` | thread |
| `message.created` | message (complete blocks) |
| `message.delta` | `messageId`, `blockIndex`, `text`, `restart?` (true: all that was sent of this message counts no more, and `text` is empty), `cleanFrom?` (where in its block, in UTF-16 units, `text` begins; there only when the store would take the block until now as it is, whatever comes next; absent on a piece that stops inside of something that may still go, and a later one holds for all of the block until then) (live only, not persisted; a later `message.created` or `message.block` supersedes it) |
| `message.block` | `messageId`, `blockIndex`, block (persisted when the answer that it belongs to counts, together with its `message.created`; before that its words come only as `message.delta`) |
| `run.state` | `runId`, `state`, `reason?`, `needs?`, `until?` (when it goes on by itself, of a wait that a time ends so) |
| `run.leg` | `runId`, `leg`, `line` (at most 400 characters, from its checkpoint), `task` (the start of what the owner asked), `spentMicro`, `limitMicro`, `startedAt`, `deadlineAt?`: a leg of long work is over. The apps fold all of a run into one row, whose head is code's |
| `step.progress` | `runId`, `tool`, `summary` (a short code-written line, never model text) |
| `card.created`, `card.updated`, `card.seen` | card; `card.seen` records that a client showed it to the owner. `card.updated` carries `resolvedBy` and `resolvedAt` once resolved; `card.seen` carries `deviceId` |
| `draft.changed` | `draftId`, `cardId`, `rev`, `state`, `actionId?`, `undoUntil?`, `handoff?`, `editedAt` |
| `action.state` | `actionId`, `state`, `receipt?`, `receiptLevel?`, `ordered?` (`messageId`, `text`: once it has gone out by the owner's own order and no card, CHANGES 1404) |
| `approval.requested` | `actionId`, card |
| `approval.resolved` | `actionId`, `decision`, `deviceId` |
| `grant.changed` | `grantId`, `state`, `uses`, `notAfter` |
| `mandate.changed` | `mandateId`, `bot`, `space`, `revision`, `state`, `notAfter` |
| `task.changed` | task |
| `usage.recorded` | `runId`, `costMicro`, totals for run, bot-day, day, month |
| `budget.warning`, `budget.reached` | `limit`, `scope`, `spent`, `ceiling` |
| `inbox.changed` | counts by kind, and `badge`, the number every client shows: open cards that offer the owner an action, in threads that are not archived. As many as the inbox has blocks: an unread answer counts nowhere, and a proposal that no chat can show is in the counts alone |
| `state.changed` | `key`, `rev`, `stateSeq`, `deviceId`, `at` (when the daemon accepted it), `value` (live only; a client that missed it reads `GET /state`) |
| `bot.changed`, `home.changed` | `bot?`, `path`, `commit` |
| `proposal.created`, `proposal.resolved` | proposal |
| `memory.kept` | `threadId`, `messageId`, `refs[]`, `undone?`: what was kept from a message of the owner, ids only. The apps show "Noted" under that message (R-305) |
| `task.saved` | `bot`, `task`, `version`, `messageId?`, `change` (`learnt`, `changed`, `picked_up`, `undone`, `removed`): a thing the owner taught was kept, changed or taken back, ids only (L89a) |
| `purge.applied` | `n` (its ledger line), `tombstoneId`, `refs[]` (ids), `seqs[]`, `reworded[]?` (threads, cards and views that stay and lost some words: a device drops its copy of such a view and the notices of all of them), `proof?` (the daemon's signature over a `ProofBody`, section 7; absent only before lane L34); clients drop that content and keep ids and proof (R-042, R-043) |
| `lease.changed` | lease (the phone shows open tabs and the live-view address) |
| `health.changed` | component, state, detail. The component `setup` says that a row of `GET /setup` changed, and `push.key` that something is in the way of every notice, or no longer is. Whatever is reported here and is not `ok` has a row in `GET /health` until its end is reported, without a line for it anywhere. `disk`, `pairing`, `push.key`, `connection:<id>` and `models/<...>` are read where they are known instead, as nobody reports their end or the event could be lost |
| `device.changed` | device (paired, revoked, renamed, approval key replaced or dropped, `vouched`: the owner said that it is theirs, so what it signs counts from now on); `proof?` on a revocation or a retired key, and with it `entry?`, the whole line of the ledger as a `ClientEntry` (section 7). A client keeps that line, and hands it in after a restore (entry 344) |
| `device.enrolled` | device; `signedBy?`, the id of the approval key that let it in, absent when that was done at Xinu Host. Sent after `device.changed` at every enrolment, a new key of a known device included. It goes to every device but the one it is about, which gets `withheld` (R-333). With it the devices that were there before get the card `device_enrolled`, once there is a thread that all of them see |
| `connection.changed` | `accountId`, `rev`: sent at every change of a connection's row, step or deadline; clients read `GET /accounts` (R-110) |
| `automation.changed` | bot, slug, version, approved version, enabled, holds |
| `find.changed` | findId, space, state |
| `system.changed` | bot, slug, version, digest, state, health: a system that a bot has built was put in force, stopped, let go on, taken back or removed (L41a) |
| `record.changed` | space, collection, record id, `rev` (drives the `tracker` trigger and phone views) |
| `filejob.changed` | job id, `state` (L50a) |
| `document.changed` | document id, version, `state` (L51a) |
| `link.changed` | `link` (`LinkView`, section 13.18): the choice between the relays, a relay or its state is another; the bytes alone make none |
| `numbers.changed` | `state` (`HealthState`, section 13.27): the owner switched numbers on or off, days came or were deleted. It holds no number. An app lets go of those that it shows and asks `GET /health-days` again |
| `installation.changed` | `notice`, `push`, `level?`: something of a hosted installation is another, as section 14 says |
| `computer.changed` | `id`, `state`, `holder`, `gen`, `deviceId?`: no address and no title; clients read `GET /computers` (R-197) |
| `house.changed` | `parts?`, `rooms?`, `groups?`, `links?`, `candidates?`: ids alone, never a value; clients read `GET /house` (R-471). For what the owner or a bot did, for a part that came or went, and for on or off, open or closed, locked, somebody there and an alarm |
| `house.now` | `parts[]` (`id`, `reach`, `since`, `state[]`, `asked?`: what a lock, a door, an alarm, a valve or a heater is being asked for and has not said yet; its `state` stays its own last word), `line`, `on`, `again?` (live only; of a part only the newest waits for a slow client; one that was away reads `GET /house`) |
| `call.now` | `callId`, `before`, `rev`, `lines[]` (`n`, `rev`, `who`, `text`, `state`, `at`), `over?` (live only, to every device that may see the thread: what has just been said in a call. `before` 0: the text begins anew with these lines, and whatever stood there goes. Who has less than `before` reads `GET /calls/{id}/text`. Once a call is over all of its text goes out once more from 0, in parts, the last of them with `over`, as a text that is not kept can be read by nobody then; a line that was still being heard is `cut` in it) |
| `house.frame` | `look`, `n` (rises with each piece), and one of `picture` (a JPEG), `sound` or `over` (time, unseen, closed, device, changed, camera, away): one piece of a look at a camera, or its end, after which nothing of that look follows (live only; to the one device that looks; of pictures only the newest waits for a slow client, sound never waits, and the end takes the place of what does) |
| `place.asked` | `askId`, `runId`, `purpose` (`weather`: the phone rounds to a tenth of a degree; `places`: to a hundredth), `revision` of the permission, `until` (live only; to the phone that the owner's message was written on, and to no other device; answered with `POST /place/answers`). Where that phone is, for one question of the owner (R-589) |
| `notes.asked` | `askId`, `what` (`look`: the accounts and folders; `find`; `get`), `accounts?`, `folders?` (the ids that the owner has signed), `text?`, `within?`, `since?`, `until?`, `limit?`, `id?` (live only; to the one Mac that the owner has signed for, one question at a time; answered with `POST /notes/answers`) |
| `meeting.asked` | `askId`, `what` (`start`, `stop`), `threadId?` (the talk that the notes belong to), `title?`, `sound?`, `meetingId?` (always with `stop`: this one and no other; a Mac that gets none ends nothing and answers `none`) (live only; to one Mac of the owner's, one question at a time; answered with `POST /meetings/answers`) |
| `meeting.changed` | `meetingId`, `state`: it has begun or ended, or its notes are written; clients read `GET /meetings/{id}` (W8) |
| `files.request` | `askId`, `selection`, `space`, `what` (find, check, send), `words?`, `ref?` (live only to the Mac with that signed folder selection) |
| `view.changed` | `viewId`, `rev`, `blocks[]`, `data?`: the ids of the blocks that are new, changed or gone. `data`: only the rows of a source are newer, in the same version (R-620). Ids only: an open app reads the revision with `GET /views/{id}` and moves those blocks (R-410) |
| `view.kept` | `viewId`, `view?` (`KeptView`): kept, or with another name or place, or brought back. Without `view` it is kept no more: every app takes it away |
| `system.paused`, `system.resumed` | `by`; on `system.paused` also `nextExpectedAt?`, when the Mac is expected back after a planned stop (R-332). The event comes once more when that time comes or changes while the pause stands |
| `host.restarting` | `expectedBackAt`: everything has stopped, and the administrator may restart the Mac (L85b) |
| `host.low_power` | `percent`, `source?` (`ups`): the battery, or the UPS of a Mac without one, is nearly empty, and everything is paused until the power is back |
| `host.returned` | `from`, `until`, `isPlanned`: the first event after a restart of the Mac, which names the gap |
| `update.state` | `state` (tonight, checking, verified, installing, trial, good, went_back, waits_for_owner, refused, rescue), `at`, `version?`, `reason?`, `from?`: where an update of Xinu Host stands (R-334). `tonight`: it is signed for and waits for a quiet hour from the time in `from` on (R-568) |
| `features.changed` | `id`, `on`, `bot?`: a part on trial was switched, for all bots or for one (L95) |
| `export.state` | `ExportState`: where an export of the owner stands. Counts and times, never a word or a name of what it holds |
| `withheld` | nothing: what a device gets, under the same `seq`, in place of any event of a thread that is private to another device (R-127) |
| `vault.saved` | chip (item, kind, title, hint), `version`, `how` (new, version, same, pending; `offered`: R-529), `messageId?` or `cardId?`, `blockIndex?`, `range?`. Never a value |
| `vault.changed` | chip, `version` |
| `vault.removed` | `item`, `why` (put_back, forgotten) |
| `vault.openers` | `change` (asked, let_in, left, new_key): who opens the vault, or asks to, is another one now. No name and no key; a device reads the list again |

**Run states.** Active: `queued`, `running`, `needs_owner`. Terminal: `succeeded`, `nothing_to_do`, `failed`,
`cancelled`, `outcome_unknown`, `out_of_budget`. A terminal state never changes.

The lane L03 brief holds the full transition table. A `needs_owner` run holds no worker lease and keeps its place in its
thread. An answer, a decision, an owner message or the end of the wait resumes it under a new lease generation. Cancel
and pause end a waiting run without a lease. When a reservation is refused, an attended run waits with `needs: limit`
and ends `out_of_budget` if the wait expires; an unattended run ends `out_of_budget` at once. A run that ends with an
action in `unconfirmed` is `outcome_unknown`.

**`needs`** is one of `approval`, `question`, `challenge`, `unlock`, `sign_in`, `child` (a child run is working),
`owner_takeover` (the owner is using the machine; it has no end time, and only `EngineSignals.handedBack`, a cancel or
a stop ends it, never a message, a card or an approval), `limit` (a spending limit must be raised) (R-015) and
`draft_review` (the run's job is to send, and its draft waits for the owner; it goes on once, with the result, when the
draft is sent, discarded or expired; a draft made only for review holds no run, R-109).

## 4. Routes

All under `/v1`, over the link (R-350): one request, or one WebSocket, for each stream. Every route is signed by the device key (`04-security.md`, SEC-009) except the five in
the first table (R-080). R-065 and R-081 list the account and later routes. Mutations carry `clientOpId`.

| Unauthenticated route | Purpose |
|---|---|
| `POST /pair/complete` | Claim a pairing code with the device's keys. The QR code carries the one-time code, the hash of the daemon's key and `link` (13.18); the phone checks the reply against that hash and pins the key. After a restore the phone adds `rePair: {deviceId, epoch}` (its old id and epoch) and does not unpair: it drops its mirror, keeps its device key, outbox, ledger ids and last audit head, and brings a new approval key (R-044, R-135). The new device shows the same six digits and sends its own answer to them here; no row or key is active before both answers (R-111). Until the new device has made a signed call, a claim with the same signing key and the same `rePair` takes its place: a phone that never heard the last yes scans again, the digits and both answers are asked again, and the device that never called is revoked. |
| `GET /pair/status` | Signed with the key the device claimed the code with. Answers `pairing_pending` until the owner has matched the six digits at the Mac and on the new device, then the device id and `epoch`. A device that showed an offer (R-097) polls here too, signed with the offered key; once enrolled, the answer carries `hostTag`, which it checks against its secret before it pins the daemon's key. To a Mac that was dialled (R-519) the answer also gives `link`, the place of the host, which it pins at the same moment. While an offer of a device that is known already is under way, the answer is `pairing_pending` |
| `POST /hello` | `{nonce, protocol: {min, max}}` with the versions the client speaks; the daemon returns `{daemonPub, protocol, refused?, signature}`, signed over the nonce, its own range and `refused`. The client sends nothing private until this checks against the pinned key, in every installation and whoever carries the bytes. Rate-limited. `refused` is `client_too_old` or `daemon_too_old` when the ranges share no version (R-334). The key is proven all the same, and the connection still takes the deny of an action, `/pause`, the cancel of a run or a task, the revocations of a grant, a device or an approval key, the pause of an account and `/sync/ledger`. The form of these, of the greeting and of a socket's first frame never changes. Any other request on it is answered with that code |
| `POST /pair/successor` | `{nonce}`: whether this is the restored daemon of a device that asks, as section 14 says |
| `POST /recovery/proof` | `{signPub, proof?, signature}`: that a new device of a hosted installation knows its recovery key, as section 14 says |
| `POST /hooks/{hook}` | Webhook trigger. It has a listener of its own on loopback, at the port of the daemon and one, open only while a hook is switched on; the gateway and the link answer `unsupported`. A way in that the owner runs may lead there (R-351). Headers `X-Xinu-Timestamp` (UTC seconds, 300 around ours), `X-Xinu-Delivery` (1 to 128 of `A-Z a-z 0-9 _ -`), `X-Xinu-Signature` (`v1=` and the hex HMAC-SHA256 over `timestamp.delivery.body`, with the text of the key as the key); body at most 256 KB. 202 `{occurrenceId}`, the same again for a repeated delivery; 401 for whatever is not accepted; 413, 429 (30 a minute), 503 while nothing is taken |

Pairing states: code issued, claimed, waiting for the six-digit match, enrolled, revoked. A revocation closes the
device's live sockets.

**Approval key.** Routes marked **K** also need a signature by the approval key: a `SignedAuthority` or an `OwnerSigned`
body (section 7). A `cli` device can deny, pause, stop and diagnose and never uses a **K** route. A `node` device may
use `WS /node` only.

**Transient routes.** Routes marked **T** store only the operation's state, account id and generation in `client_ops`.
Address, code, `state` and the proof item are never stored, logged or sent as an event (R-110).

| Route | Purpose |
|---|---|
| `GET /snapshot?ledger=<n>` | `{epoch, seq, stateSeq, ledgerN, missed[], nextExpectedAt, paused?, ..., next}`: current threads, bots, inbox, open cards, the runs that have not ended and owner state, as one cut in parts of about 1 MB; `next` names the following part, asked for with `?part=<next>`, and is `null` in the last one ("What a client may count as read", below). `seq` is the last event the snapshot includes; the client then reads `/sync?after=<seq>` (R-011). `paused` says whether everything stands still at `seq`; a client that does not find it keeps what it knew. `missed` holds a `MissedEntry` (section 7) for each purge, revoked device and retired key since the client's last ledger line, proof included. The client treats each like its live event, before it writes anything else or moves a cursor: content goes from composer, queue, mirror, caches and notifications, and the entry is kept (R-112, R-133) |
| `GET /sync?after=<seq>&epoch=<n>` | Page of events after a cursor, at most 500 and about 1 MB, with `next`, `more` and `nextExpectedAt`, the time of the next delivery the phone may expect (R-122), or `snapshot_required`. A client whose `epoch` differs discards its mirror of the data first and keeps its outbox. Outbox items made under the earlier epoch are shown and go only when the owner taps them; a decision is never sent again |
| `GET /owner-place` | `phones`: the ids of the phones that may say roughly where they are. None: it is off (R-589) |
| `PUT /owner-place` **K** | An `OwnerBody` of kind `owner_place`, signed on the phone that it is for; any other kind of device is `policy_blocked`. A restore ends it |
| `DELETE /owner-place` | Takes it back for every phone, from any device and in a side of any age, and ends a question that is under way |
| `POST /place/answers` | `{askId, place?: {lat, lon}}`: the answer of the phone to `place.asked`, rounded by the phone as `purpose` says. Without `place` it does not say. One with more digits is `invalid_argument` and ends the question. `not_found` when nobody waits for it any more: its time is up, the run has ended, the permission has changed, the phone was locked or the app left the front, or it comes from another device or a second time. No mutation, so nothing of it is kept, rounded or not |
| `POST /notes/answers` | `{askId, reason?, accounts?, folders?, notes?, text?, cut?, more?}`: what Notes on that Mac says to `notes.asked`. `reason`: `waiting` (macOS asks the owner there now), `refused` (macOS lets the app into Notes no more), `closed` (Notes did not open), `gone` (no such note or folder where the bot may read), `failed`. A locked note has its title alone. At most 50 notes, 500 folders and 100,000 characters of one note. Only the Mac that was asked can answer, once and within 40 seconds; else `not_found`. It is kept nowhere |
| `GET /meetings?before=&limit=` | The meetings of the talks that this device sees, the newest first, at most 100, with `more` |
| `GET /meetings/{id}` | `{meeting, transcript[]}`: one with its notes and each line. The `lines` of a point are numbers of lines of this transcript |
| `POST /meetings` | `{clientOpId, threadId? or bot and space, title?, sound, startedAt}`: the Mac that calls listens now. What it still had open is over with it. Without `threadId` a new talk is opened |
| `POST /meetings/{id}/lines` | `{clientOpId, lines[]}`, at most 200: only from the Mac that listens, also after the end. A line whose number is there already stays as it is. The answer has the `state`, and `stop` once the owner has ended it elsewhere, so that a Mac that was away hears it |
| `POST /meetings/{id}/end` | `{clientOpId, endedAt}`: from the Mac that listens, once its last line is here. A message in the talk then tells the bot to write the notes, and once more when lines came in later. From another device it is written down and that Mac is asked to stop, now or when it is back; the meeting ends itself when the Mac is away |
| `POST /meetings/answers` | `{askId, meetingId?, reason?}`: what the Mac says to `meeting.asked`. `reason`: `waiting` (macOS asks the owner there now), `refused` (no microphone for the app), `busy`, `none` (nothing to stop), `unsupported` (it cannot write down speech), `failed`. Only the Mac that was asked can answer, once; else `not_found` |
| `POST /files/answers` | `askId`, `matches?`, `namesOnly?`, `cut?`, `blob?`, `reason?`. Only the requested Mac may answer, once. |
| `POST /sync/ledger` | `{entries[]}`, each a `ClientEntry` (section 7): the ledger entries a re-paired client holds, an empty list included; a `cli` device hands in an empty one. The daemon applies the union, also from a client that pairs later, and only entries whose proof checks against its present or a former key. Answers `{applied[], open[]}`: an entry whose proof cannot be checked is `open`, never merged. Until this call every other route answers that client `conflict` (R-044, R-112) |
| `GET /state?after=<stateSeq>` | `{stateSeq, entries[], more}`: owner state changed after a counter value, about 1 MB a page; `after=0` gives all |
| `PUT /state/{key}` | `{baseRev, value}`. A `read` key takes the higher `seq` and never answers `conflict`. Any other key whose `rev` is not `baseRev` answers `conflict` with the stored `value` and `rev`. A value from an earlier epoch answers `stale_epoch`. Sends `state.changed` to every stream. `unsent` text in which the vault's recogniser finds something is not stored: the answer has `localOnly: true` and the value `null`, the text stays on the device that sent it, and a value that was there becomes `null` with a higher `rev` (R-313) |
| `GET /backup`, `POST /backup/run`, `POST /backup/test` | Last good set, last light test, last drill, the sets with their marks, the state of destination and ledger; start a run; check a set or run the light restore test. A start answers `conflict` while one runs |
| `GET /exports`, `GET /exports/preview?space=`, `POST /exports` **K**, `GET /exports/{id}`, `DELETE /exports/{id}`, `GET /exports/{id}/file`, `POST /exports/{id}/saved` | The owner's export of one space (L34, part 5): those that this device asked for, what one would hold, one that the approval key signed, its state, the sealed file and its end. `file` takes `Range: bytes=<n>-` and is signed for by the SHA-256 of the whole file. Only the device that signed has it; for any other it is `not_found`. `conflict` with `reason`: `export_running`, `other_recovery`, `restore`, `ledger_missing`, `export_not_ready`, `other_file` |
| `WS /stream` | Live events. The daemon's first frame is `{challenge}`; the client answers `{epoch, after, protocol, signature}` signed by the device key; when the ranges share no version the daemon sends the `ErrorBody` and closes with 4426; otherwise a `ping` says that the stream is open, and events flow. The client may then send `{presence: 'active' \| 'idle', timeZone, kit?}`: `kit` is the number of the kit that draws views (1 without it), and presence is `active` while the app is in front with input in the last 60 seconds. On entering the foreground a ping carries a fresh `lookScreen` valid only until idle, replacement or disconnection. Presence is kept in memory only, for the push hold; the zone goes to `devices.time_zone` |
| `WS /notices` | What a phone gets as a push, for the app of a Mac: it has no address at Apple, and keeps this line open for as long as it runs, locked and without a window too. The same signed challenge, then `{type: 'show', id, notice, level, body}` with a `PushBody`, `{type: 'gone', notices[], id?, held?}`, `{type: 'badge', badge}` and a `ping` every 15 seconds. The app says `{type: 'got', id}` when the system has the notice; without that word within 10 seconds the line ends with 4408 and the notice comes again. One line for each Mac, a new one ends the one before; any other kind of device is refused with 1008. The words are in the frame, and the app shows them only where the owner has switched them on |
| `WS /node` | A device of role `node` only (R-068). Same signed challenge, then the helper operations of section 8 as JSON-RPC. It never carries conversation events |
| `POST /threads` | New thread with a bot in a space. `from?`: a message that the new talk goes on from, with what was said up to and with it; without a `title` it takes that of the old talk. The message is of the same bot and space (`invalid_argument`), this device sees it (`not_found`), and a bot has read it (`conflict`). The new talk is as private as the old one. `ThreadRecord.forkedFrom` is `{threadId, messageId, seq}` |
| `GET /threads/{id}/events?before=&limit=` | Older history of one thread |
| `PUT /threads/{id}/place` | `{place?: 'list' \| 'away' \| 'asleep', until?, pinned?}`, answered with the thread. `until`: the day, `2027-01-19`, on which a talk that sleeps comes back at 08:00 on the owner's clock, with a notice `talk_awake` in it; it goes with `asleep` alone. Whoever writes in a talk that sleeps wakes it. `away` is refused with `conflict` while something is being done for the talk (`reason: 'at_work'`) or a card in it waits for the owner (`reason: 'waits'`, `count`). A new card that waits brings a talk back that was put away. A pin stays while the talk sleeps and goes when it is put away |
| `GET /threads/{id}/file?after=` | The talk as a Markdown file: `{name, text, next?}`, one part after another until there is no `next`. What was said stands in quotations under headings of ours; a file or picture is its name; a question about a right says only that it was asked and how it ended. A talk that goes on from another one begins with what was said there up to that message |
| `POST /threads/{id}/reset` | Start a new session in the thread |
| `PUT /threads/{id}/model` | `{choice: 'writing' \| null}`: the stronger model for this thread, answered with what it does to the cost of a day; for a whole bot the choice is an edit of `BOT.yaml` (R-117). The apps use the picker instead (R-563) |
| `POST /threads/{id}/messages` | Owner message (blocks, attachments by blob, `composerRev?`: the revision of the unsent text it was made from, the only one that is cleared; `beside?`: a question that another run answers while the one at work goes on and does not read it, 1048). A request from Siri counts as closed unless the app itself is open and proves those words with its session key. A Watch request always counts as closed. With the lock on, words of a closed app and the work of the open one do not join: the answer then names in `threadId` the talk of its own in which the message was taken in (R-704). While a run is active, a message that is only a stop word, typed or spoken, cancels it as the button does |
| `GET /messages/{id}/links` | The link cards of a bot's message: `cards[]` (`url`, `title`, `site`, `icon?`, `picture?`), at most 6, for pages that the host has read in the space of the talk within a day. Nothing is fetched for it, and a link without a card is left out. The device that got a card may read its pictures through `GET /blobs/{sha}` for a day. A card is given only to those for whom its page was read: one device when a talk private to it asked, else every device. A page of which nobody knows for whom it was read has none (1302, 1344) |
| `POST /messages/{id}/second-opinion` | Ask another provider about a bot’s answer (R-591). Takes `Operation` and returns 202 with `cardId`. The card offers Undo while the request is open or explains why nobody could be asked. |
| `POST /runs/{id}/steer`, `POST /runs/{id}/cancel` | Add input to a running turn; cancel, also while it waits. `cancel` takes `knownSeq?`, the last event that the device held at the tap, and answers `{runId, stopped, reason?}`. When the owner wrote from another device into the run after that event, the run goes on: `stopped: false`, `newer_message` |
| `POST /cards/{id}/answer` | Act on a card: answer a `question`, acknowledge or undo a `notice`, give up a `challenge`, report "done at the Mac" on a `sign_in`, act on one item of a `digest`, any action of a `draft` that section 5 lists without a signature, and `ask_again` on an expired `approval`, for the time in section 11, which makes a new action under the same intent. When another device was first, `conflict` carries `details.resolvedBy` and `details.resolvedAt`; the decision routes do the same. An answer that moves something at home carries `until`, as `POST /house/act` does. An answer to a `notice` can carry `about`, the `opens.id` that the card showed: when the notice is about something else by now, it is `conflict` and nothing is done (R-702) |
| `POST /cards/{id}/notify` | Push an open card again to the devices that can answer it, at most once in 30 seconds; answers which devices and when |
| `POST /cards/{id}/seen` | The client reports that a card was shown to the owner; this is the read signal that ends the hold `unread`. On a `draft` the daemon also reads the thread again and sets the flags of section 5 (R-109) |
| `GET /views/{id}?rev=` | A view, the newest revision or the one named: `{view, cardId, state?, changed?, unread?}`. The newest one is drawn anew from its sources first; `unread` names those of its `sources` that could not be read, and then all of it stands as it was at its `asOf` (R-620, R-621). `state` is what stood in its controls when a tap last reached the host. `changed` (`at`, `line`) is there while the newest revision is the bot's change of an earlier one, for "Changed · Undo" |
| `GET /views?bot=&removed=` | What the owner keeps of the views of the bots: `views[]` of `KeptView` (`id`, `bot`, `space`, `threadId`, `cardId`, `name`, `title`, `rev`, `keptAt`, `changedAt`, `places` with `pin`, `home` and `widget`, `removedAt?`), the one that was changed last first. `removed=true`: in their place those that can still be brought back |
| `POST /views/{id}/keep` | `name?`. Keeps the view under this name or its title, or gives a kept one another name. No two of a bot have one name: a title that is taken gets a number, a name that is taken is `conflict`. At most 40 for a bot; over that `conflict` with `details.most` and `details.first` (`id`, `name`), the one to remove first. Answers `{view}` |
| `POST /views/{id}/places` | `pin?`, `home?`, `widget?`, each on or off, of a kept view. At most 12 on Home, refused as above. Answers `{view}` |
| `DELETE /views/{id}` | Removes a kept view: it is hidden everywhere, and after 30 days the sweep deletes it with its revisions and its state. Answers `{view}` with `removedAt` |
| `POST /views/{id}/restore` | Brings it back within the 30 days, with its places and versions. Its place on Home it gets when there is one, and a number behind its name when that is taken meanwhile. Answers `{view}` |
| `GET /views/{id}/revs` | `rev` and `revisions[]` (`rev`, `at`, `by`, `line`), the newest first: the last ten, of a kept view for 90 days |
| `POST /views/{id}/bring-back` | `rev`: the body of that revision becomes the next one, by the owner. Answers `{rev}` |
| `POST /views/{id}/simpler` | The next revision has `simple`: a page shows what the card shows, and the rest behind one pill. No model is asked. `conflict` for one that has no more than its card. Answers `{rev}` |
| `POST /views/{id}/act` | A tap that is a `step` or an `ask`: `{rev, action, values?, digest?}`. Only an action of the stored revision, and only the newest one; a stale `rev` is `conflict` with `details.rev`. The answer of an `ask` is `{messageId, runId, seq}`, or `{held: {why, until?}}`: `at_work` while the run of an earlier tap on this view goes on, `too_many` after 30 in an hour; a tap that is held starts nothing and waits nowhere, and the card says so. A `step` is refused with `changed_since` unless its `digest` is in force; with it an older `rev` is no matter, since the rows of a page are newer each day. Its answer is 202 `{fired}` (L41b). `local` and `record` are no business of this route |
| `GET /text-orders` | Pending, active and ending orders on the originating device. A `thread.updated` event wakes the app when the order becomes available. |
| `POST /text-orders/{id}/sign` | The device signs canonical `TextWorkOrder` bytes. The order becomes active only after Xinu Host accepts the envelope. |
| `POST /text-orders/{id}/revoke` | The order and any pending renewal stop together. A failed acknowledgement leaves the end pending for retry. |
| `POST /drafts/{id}/prepare` | The owner's final text and target, with the `rev` the device saw. The engine reads the thread again, freezes text and target, creates the action and returns its id, the `ActionContent`, `text` (the very text that is signed, trimmed and with the signature block, whose bytes are those of `content.payloadSha256`: the app shows this one and compares it), `flags`, `notes[]`, `warnings[]?` and `mayHaveGone?` as on the card, `earlier[]` (each id has to stand in `despite` of the approval), the expiry, the `epoch` and the `policyVersion`. The phone then signs and calls `/actions/{id}/decision`. The owner taps Send once. A later edit moves that action to `superseded`; once it is dispatched the answer is `conflict` (R-017) |
| `POST /actions/{id}/decision` **K** | Approval (once, task, always) or "never"; `task` also carries the signed `GrantBody`, and `always` a `selection` (a `MandateSelection`: the everyday mandate with the new term), all under one Face ID (R-106, R-162). An approval on a card that shows earlier copies names them in `despite`. Answers `undoUntil` for a send. A plain deny needs only the authenticated device request |
| `POST /actions/{id}/resolve` **K** | The owner states whether an `unconfirmed` action took effect |
| `POST /grants/{id}/revoke` | Revoke a grant; the authenticated device request is enough. Of a term it raises the revision of its mandate. Of the one line that stands for a mandate of a talk that is private to another device it ends that whole mandate (R-127) |
| `GET /mandates` | Every mandate that this device is told of (`mandates.private_to`; the other routes answer `not_found` for any other) with its terms in the owner's words, what each used today, what is left of its balance, and the offers that wait |
| `POST /mandates/pending` | `{clientOpId, draft}`. Stages a sheet, or edits one that waits, and answers the `MandateOffer` to sign. An edit names what it changes, and the rest stays as it was drawn. `balance` for the everyday sheet is `invalid_argument`. It gives nothing |
| `POST /mandates/confirm` **K** | `{clientOpId, selections}`: the sheets of one card under one Face ID, all or none. `stale` when a mandate changed since. A sheet with `why: signer` comes alone |
| `POST /mandates/{id}/shrink` | Less of a mandate at once: a term away, a lower count or balance, an earlier end. The authenticated device request is enough, and anything wider is refused, as is an amount for the everyday one |
| `POST /mandates/{id}/stop` | Ends it with all its terms, runs and waiting effects; the authenticated device request is enough |
| `GET /errands` | Forms filled in, newest first. With `sent=all`, What I sent includes messages, bookings and fills in one page, by space, with `before` and `cursor` for older items and `q` for search. |
| `GET /folders` | Choices in Xinu Host. With a space and optional q, recent matching names in signed folders. With space, folderId, file, version and offset, one part of the selected file. |
| `POST /calls/{id}/sign` **K** | One signature for one call: `authority` holds the signed body `call`, whose `sheet` is that of the card, byte for byte. `conflict` when it was signed or closed already, `approval_mismatch` for another sheet, `approval_expired` after its time |
| `GET /calls` | The page of calls: what is possible, what the owner has chosen, and the sheet for answering |
| `POST /calls/choice` | Whether the text of calls is kept, how the owner takes a call over, the first words and the voice. What is not named stays |
| `POST /calls/number` | Where the owner is reached: a name with a number, and then the code that went there |
| `POST /calls/line/offer` | Makes the sheet for a connected account of a phone service: its number, the most for a month, the first words, and what the rules of the service want. It connects nothing |
| `POST /calls/line` **K** | `authority` holds the signed body `phone_line`, whose `sheet` is the one offered last, byte for byte |
| `POST /calls/line/off` | Nothing is dialled or answered any more |
| `POST /calls/answering/offer` | Makes the sheet for answering from what the owner has filled in. It switches nothing on |
| `POST /calls/answering` **K** | `authority` holds the signed body `answering`, whose `sheet` is the one offered last, byte for byte |
| `POST /calls/answering/off` | Nobody is answered any more. A call that runs goes on to its end |
| `GET /calls/{id}/text` | The lines of a call that changed since `after`, 2,000 at most; `more`: ask again from `rev`. `isKept` false once it is over: it is gone |
| `WS /calls/{id}/sound` | The sound of a call that runs, for a paired phone or Mac: listening, taking it over and giving it back (R-697). Nothing of it is stored |
| `POST /folders/{id}/close` | The owner takes a folder back; the authenticated device request is enough, and a repeat changes nothing. Whatever has the folder at that moment, a command or a server on this Mac, is stopped, and Xinu Host keeps the end of it. To open it again takes a signature |
| `POST /limits/raise` **K** | A one-time raise of a spending limit for one run, or a change to a limit. The body ends at most 15 minutes ahead and later than that of the limit in force, else `conflict`. `card?` names the card whose raise was tapped: then the limit is never lowered. When the one in force is as high or higher, nothing is signed, the work is looked at again and the answer has `stands: true`. Otherwise it answers as `/policy/confirm` does |
| `GET /audit?after=<n>&q=`, `GET /audit/head` | Read or search the audit log; the latest entry number and hash, which the phone stores. Rows about something in the vault that this device may not see are left out (R-691) |
| `GET /inbox` | Everything waiting on the owner |
| `GET /setup` | The rows of the screen "Set up" in order (`host`, `pair`, `limits`, `model_key`, `ask`, `second_device`, `access`, `permissions`, `host_ready`, `backup`, `accounts`, `voices`), each `{state: done \| next \| later, reason?}`. Derived from the tables at each call; nothing is stored for it (R-118). `host` is done when the helper reports account, volume and posture as good, or the owner has read the fallback sentence (R-267); until then no pairing code is shown. `second_device` is done when two devices that the owner has answered for can approve; until then `GET /health` has the component `second_device` too (R-333). `access` is done with either choice of `full_access`, and `permissions` when macOS has given what each namespace of the present manifest needs on the host |
| `GET /library/files` | Choose a `bot`, a `space` or both. Search file names with `q`. Each page gives up to 50 visible attachments and file cards, newest first, once per digest and name. Pass `next` as `after` for more. Files marked lost are left out. The usual download rights apply |
| `GET /tasks`, `POST /tasks/{id}/cancel` | The task board filters by `space`, `state` and `bot` (sender or receiver). Pass `next` as `after` for more. `spent` is what its runs have cost by the ledger, and is absent where that has nothing (1314). Cancel a task and the run that holds it; `seen` names its receiver, its state and `claimedBy`, the attempt that was on the screen, and with others nothing is stopped (1319, 1362). To change a task the owner tells the bot |
| `GET /tasks/{bot}`, `GET /tasks/{bot}/{name}` | What a bot can do, and the note of one thing that the owner taught it (section 13.19). The list has `learnt` too: what the bot learned, changed and let go over time, the newest first (`at`, `title`, `what`: `new`, `changed`, `gone`, `back`, `way`: `told`, `read`, `noticed`, `from?`, `shared?`, `task?`). It is read from the history of `home/`, so what was purged is not in it (R-676) |
| `DELETE /tasks/{bot}/{name}`, `POST /tasks/{bot}/{name}/undo`, `POST /tasks/{bot}/{name}/bring-back`, `DELETE /tasks/{bot}/{name}/lines/{id}` | Forget it, take a change back (`version?`), bring an earlier version back (`version`), take one line out. The device key is enough |
| `POST /rules/{bot}/undo` | Take back a rule that the owner said for a bot or for all of them (`version`, from the quiet line under the answer). The device key is enough |
| `POST /rules/{bot}/apply` | "Apply there too": `{version, messageId}` of the receipt `kept_own`. The rule for all bots that this change brought takes the place of what single bots had of their own on the matter when it was said. The talk gets a line with an Undo. `conflict` when the rule holds no more or all go by it. The device key is enough |
| `GET /bots`, `GET /bots/{slug}`, `POST /bots/{slug}/files` | Read bots; edit a file in a bot folder (commits) |
| `POST /bot-pictures` | The device submits an image it uploaded. The local helper cuts it to a square around the face in it, redraws it as a JPEG in two sizes and returns the digest and size of the large one. Code keeps the small one beside it (`look.small`). Show that copy before saving its digest as `look.picture` in a signed creation or editing the bot file. Omit the picture to return to the drawn face. |
| `GET /starters`, `POST /bots` | The bots that ship, as far as somebody who picks one needs them; and a bot that the owner makes in an app: `{name, job?, starter?, look, spaces[], only?, elsewhere?, efficient?}`, the last three as in `POST /models/agent`. The daemon makes the short name and the folder and answers with the proposal of kind `bot`, which the owner signs; nothing is there before. With a starter `job` may be left out and stands below its character. One wish of a device waits at a time. `conflict` with `{reason: 'name_in_use', proposed}` says a name that is free. Refused from a device that the owner is still asked about (R-570) |
| `GET /bots/{slug}/share`, `POST /shared-bots/preview`, `POST /shared-bots` | A bot for somebody else, as a link that holds all of it or as the same in a file (`.xinubot`). No server keeps it. The first answers with what goes, word by word (`bot`), and with what stays here (`leftOut`): its memory, notes and talks, accounts, permissions, pictures, and each secret, address, private link, id and path of this Mac that stood in a text. `link` is missing for a bot that is too large for one. The preview takes `{text}`, reads a link or a file and changes nothing. It has no `clientOpId`, as the daemon keeps nothing of it, not even its answer. The last takes `{text, name?, spaces[]}` and answers with a proposal of kind `recipe` from outside, which the owner signs; nothing is there before. The bot begins in the mode `ask`, its skills and routines are off, and no model is set by it. One of a device waits at a time. `invalid_argument` says with `reason` why a text is no shared bot: `no_link`, `many_links`, `newer`, `damaged`, `too_large`, `malformed` or `secret`. A command line may use all three, as the signature is given in an app; a device that the owner is still asked about may not add one (R-570) |
| `POST /bots/{slug}/archive`, `DELETE /bots/{slug}` | `{archived}`: out of the roster and the prefix, automations off, memory kept; no signature. Removing takes `{keepKnowledge}`: "Keep what it knew for the other bots of this space" (R-122) |
| `GET /home/file`, `POST /home/file`, `GET /home/history`, `POST /home/revert` | Read or edit one file under `home/`, also one that ships and that nobody has changed; for a folder, name the files below it. List its commits, each with its diff and with what taking it back would change; revert one (entry 980). A file of private work is `not_found` for every other device, and is left out of what is listed (R-127) |
| `GET /imports/{id}/list`, `POST /imports/{id}/keep`, `POST /imports/{id}/stop` | What an import of an earlier assistant asks for, as one list with what is ticked from the start; one tap for up to 100 ticked facts and notes, of which one that is sensitive, contradicts a fact or is no line of this import answers `conflict` and keeps none; ends an import where it is (L15, R-602). `keep` with `conversations: true` also begins the import that keeps the old conversations, and answers with its id; `conflict` with the reason `folder_gone` when the archive is there no more (L15b, R-603). The line of the conversations has `pickAgain` when no tap can bring them without the folder, and `since`: how many have changed or come since they were counted |
| `POST /imports`, `GET /imports/{id}` | Import a bot recipe, an exported folder, an extension, samples of the owner's writing or the list of people the owner writes to most (L13a); read its report. A recipe is `{slug, spaces}` with `recipe` or the `blob` of a file sent before. An import is data and arrives as proposals; imported code runs only in the container tier, except a local MCP server the owner installed and approved (R-005, R-067) |
| `GET /extensions`, `DELETE /extensions/{id}` | List the plug-ins with what each brings, what is on and what waits; remove one with its files, settings and open offers, for which the device key is enough. One comes with `POST /imports {kind: 'extension', input: {source, space?}}`; `source` is `{kind: 'folder', place}`, `{kind: 'archive', blob}`, `{kind: 'catalogue', in, entry?}`, `{kind: 'git', url, commit or version, subdir?}` or `{kind: 'previous', id}` for the version before. A version is a tag or a branch, is looked up once, and stands in the report and in the list as `git: {url, commit, version?, subdir?}`. Each `ExtensionShown` has its typed `items`, the `source` of its import, `update` while another version waits (`way`, `importId`, `digest`, `items`, which of them are `added`, `changed` or `gone`, and the `differences` of the files), `off: {since, found}` while its files are not those that were signed, `routines`, the names of those that are on and have used a skill of it, as far as this device may know of them, and `connections: {id, name}[]` to a server that it names, which stay when it is removed (L28b, CHANGES 1858) |
| `GET /proposals`, `POST /proposals/{id}/resolve` | Review queue. Accepting needs **K** for the kinds `rule`, `automation`, `bot`, `recipe` and `extension`, and for a `skill` or `home_edit` that holds a script or changes one of these, or that removes `SOUL.md`, `BOT.yaml` or `CARD.md`. The signature of a changed bot also names the new digest of each of its automations (R-120). An `exemplar` batch takes `drop[]`. `confirmReplace` is required when the proposal, edited or not, contradicts a fact in force (`contradicts`); without it the answer is `conflict` (R-116). `countsLater: true` in the answer: what was signed with it, such as the first rights of a bot, counts as soon as Xinu Host answers (CHANGES 639) |
| `GET /policy`, `POST /policy/pending`, `POST /policy/pending/{id}/decline`, `POST /policy/confirm` **K** | Read policy; each rule and each waiting change also has `words`, plain sentences that are shown beside the exact text and never signed; of a talk that is private to another device a permission for one task, and each mandate as one line however many terms it has, is `{id, state: 'in_force', counts: true, words}` and no more, and `denials` and `pending` leave out what is of such a talk (R-127); every other one has `place` beside `body`, the owner's name for the account or folder it is about (R-570); stage a change; put one away; confirm a diff. `GET /policy` answers `items`, `grants`, `denials`, `pending` with the text of each change, and `fullAccess`: `manifest`, the digest that a change of `full_access` names, null where the version has none; `reaches`, whether it reaches anybody but the owner; and what holds now, `every: {holds, news}` and `bots[]` with `{bot, own, holds, news, onlyReads?}`, where `onlyReads` says that the mode of the bot is to only look things up, so that what is signed waits, and `holds` is `none`, `ask_first`, `full` or `other_version` (CHANGES 632). It also lists `folders[]`, those that `xinud` opens: `{folderId, space, label, path, access}`. A folder that is signed again for the same space takes the place of the one before in the same transaction. A permission is changed as a term of its sheet (`POST /mandates/pending`), and this route takes no grant. A grant whose folder is closed has `counts: false`, `why: "folder_closed"` and `folder: {label, now?}`; `now` is the folder that the owner signed at the same path since, where it gives no less, and a sheet that has a term for it in the place of the old one (`remove` and `add`) ends that one (CHANGES 939, 791). `pending` takes `items[]`, 1 to 20 of one kind, or up to 250 of one connector with the bots that get it, which are one change: one id, one diff, one signature, one rise of the policy version, all or nothing (R-143). A change that only sets `local_only.<space>` to true holds at once without a signature, and the answer says `inForce: true`. **K** applies to `confirm`. `confirm` also takes the signed `GrantBody` of a grant the owner adds in Settings, one subject at a time, or of every grant on a `grant_renewal` card, at most 50, and the `folder` body of a folder the owner adds. An item of kind `denial` with the value `null` takes one "Never" back. The edits of one rules file on the disk are one change with up to 20 `lines[]`; `decline` takes `lines[]`, their keys, or puts the whole change away, and needs no signature; its `confirm` also carries the signed `GrantBody` of each new grant beside `authority`. `confirm` says `ok`, with the `rules` of the change, only when each of them counts: `policy_blocked` with `details.reason` `host_silent` means that nothing was changed, `not_confirmed` that the change is kept and Xinu Host does not know the key yet, and `timeout`, with the reason `counts_later`, that it is kept and counts as soon as Xinu Host answers (CHANGES 577, 639) |
| `POST /memory/audience`, `POST /memory/facts` | Who knows a thing: `refs[]` with `to`, which is `bot` with its slug or `all`, or `undo` with an audit id. No signature, since it stays inside one space (R-293). `facts` adds a thing by hand, or with `instead` puts the right value in the place of one that is in force: the same thing, the same bots, the old value kept as history, and no model asked (R-570); its text is read as the owner's own words, so it is refused from a device that the owner is still asked about, like `POST /home/file` and `POST /bots/{slug}/files` (R-541) |
| `GET /memory/search`, `POST /memory/forget`, `POST /memory/purge` **K** | Owner memory tools. In `refs` of a purge `from:<account id>` stands for all that came from that account, also after it was removed. `search` with `places=1&refs=` answers what a purge card shows: the items, the other places found, those that only might hold it (`mayHold[]`, taken only where the owner ticks it), and what cannot be searched. `forget` takes `refs[]`, or `undo` with a tombstone id. A message named in `refs` takes along what was kept from it, and when it is the only one the notice with the undo stands in its thread; one in a thread that is private to another device answers `not_found` (R-570). An item of `search` has `threadId` when its source is a message. **K** applies to `purge`. `places` and `mayHold` leave out what is kept from the asking device, and a purge that names such a thing answers `not_found`. A purge is refused (`policy_blocked`) for a device that the owner is still asked about, and an open card with `device` goes with none: `conflict` when only such cards are named (R-530). Without `q`, `search` lists what one bot knows, newest first, by day, each thing with its source and who knows it A search also answers with `earlier[]`, pieces of conversations with an earlier assistant, and the first page without words with `oldChats` (how many, from when to when, and the imports that brought them); `chat=och:<key>` gives one of them from `before` on (L15b, R-603) |
| `GET /entities?space=&q=&into=` | People, organisations and places of one space, and where each name and each address comes from. `old`: no card of an address book has that address any more. With `into` each other person also says which name stands if the two are joined, and why. `withoutAddress`: those joined to them whose last address went to somebody else; a split takes their id among its `handles` |
| `GET /entities/{id}/parts?handles=` | What a split of these addresses would make: for the picked ones and for the rest a name, a relationship and a voice. `isUnsure`: what that part was before a join of long ago was not written down. When someone else still has the former name, `formerName` offers it and the address stands by default. Nothing is changed |
| `POST /entities/{id}/merge`, `/split`, `/voice` | Join or separate people records; pin a voice to a person. `seen` names each record with the `state` that the list gave: when one is another one by now, nothing happens and the refusal `conflict` has `people`, those that there are. Without `seen` it is done as it is asked. `name` (`into` or `from`) says whose name stands where the owner gave both of them one; with `seen` such a merge is refused without it. A split with `seen` can take the exact `formerName` offered in the preview by returning it as `useFormerName` |
| `GET /trackers?space=`, `GET /trackers/{space}/{slug}?view=&after=`, `POST /trackers/{space}/{slug}/records` | A page of tracker rows gives each row’s `data` and its values in words under `shown`. Owner edits carry the displayed `rev`. An old revision returns `conflict`. A `metric` decision binds `recordId`, `rev` and `proposalId` together. Only `change` takes new values and leaves a draft for review. The owner may also approve or reject. |
| `GET /wiki/{space}`, `GET /wiki/{space}/pages/{id}`, `GET /wiki/{space}/sources/{id}` | Whether the wiki of a space is on, its index and last night's counts; a page with the owner's current facts and the sources of each line; the mail behind a source, or `gone` (R-145). A page that hides lines says so in `held` and names in `forgotten` each source that hides them, by its kind and its time alone, with the `tombstoneId` that takes the forget back (R-675) |
| `POST /wiki/{space}/pages` | Start a page by its `name` alone; code decides the kind (R-512, section 13.23). A title or alias in use answers `conflict` with the `pageId`; when that page was forgotten, `details.undo` is what takes that back. The switch is the policy item `wiki.<space>`, a line or a page is forgotten with `/memory/forget`, and those or a source purged with `/memory/purge` |
| `POST /wiki/{space}/offer` | The owner's "No" to what the wiki offers to read, for good: `kinds`. The "yes" is the signature on `wiki.<space>` (L38) |
| `POST /wiki/{space}/sources`, `PUT /wiki/{space}/pages/{id}/lines/{line}` | From L38b. The owner adds a text file (by blob) or an address, which L16 fetches once, and names its pages, or puts an added source on more pages by its id; the first route also lists the added sources that are on no page, and the source route gives the whole stored text; the owner corrects a line, with the page's `rev`, and an old one answers `conflict` |
| `POST /records/{id}/undo`, `GET /records/{id}/history?after=` | Restore the previous revision; the list of a record's changes, 50 at a time, the newest first (R-125). `canUndo` is the revision that Undo would take back now, and any other is `conflict`. With `all` every other row of the same change goes back too; a revision has `together`, how many rows that are, while it can be done (L94). After a purge a revision has `gone` and no values, and its undo is `not_found` |
| `GET /automations` | List automations with their sheet, form, cost line, holds, next times and last results. `acts?`: what each does to others, in `words`, and whether it `asks` for it each time (R-707). `waits?`: a whole line that says what the owner has not allowed, so that nothing starts it now; nobody is told of it in another way (R-627). `resting`: what rests since a restore, reminders too, each with the reference that `purpose: 'restore'` takes |
| `GET /automations/ready` | List the routines the selected bot can use in its space, including the current settings for routines already switched on |
| `POST /automations/ready/{id}` | Preview a routine or request activation with the chosen settings. When approval is required, return the sheet for the owner to sign before activation |
| `PUT /automations/{bot}/{slug}` | Write a new version. A free one is in force at once; any other waits as a proposal and does not run until it is approved. Saving switches nothing on: one that is off stays off until a signature. `baseVersion` is the version that the editor began from and `baseTag` its tag; with another one stored nothing is written, and the `conflict` names the present one (1314, 1319, 1362). The answer has the new `tag` |
| `POST /automations/{bot}/{slug}/state` | `pause` (adds the hold `owner`), `disable`, or `ask_first` (what it could do to others without a question asks again, R-707); an ordinary device request. `seen` names the versions and the `tag` on the screen; with others nothing is done (1319). The tag is made of the routine's own id, its versions and its file, so an edit by hand and a routine made anew under the same name have another one. An app that sends numbers alone is served by them: an edit by hand advances the version, and a routine made anew goes on counting where the removed one ended (1362) |
| `GET /systems` | The systems that bots have built: what runs, how it stands in words of code, each step with its times and its last result, the book on paper beside the instrument it is measured with, and the books that were closed. One of a private talk is there for the devices of that talk alone (L41a, 1394) |
| `GET /systems/{bot}/{slug}` | One of them with its last 100 runs |
| `POST /systems/{bot}/{slug}/state` | `pause`, `resume`, `stop`, `rollback`, `remove`, `restore`; an ordinary device request. A rollback whose addresses need a signature again is `conflict` with `needs_signature`. A version in which a device had a part that was never the owner's is `conflict` with `device`, and `evenSo` puts it in force (1394) |
| `POST /systems/{bot}/{slug}/steps/{step}/run` | Starts a step now, once for each `clientOpId`. While it may not run: `conflict` with `not_now` and why |
| `GET /systems/{bot}/{slug}/pages/{page}` | A page as the version in force has drawn it last: `{name, title, digest, writtenAt?, view?}`. Without `view` this version has not drawn it yet (L41b) |
| `GET /restore`, `POST /restore/seen` | What the last restore changed: its epoch as `id`, the time of the set, `auditN` (the last entry of the audit log that came back), `seen`, `paused`, how many messages may have gone out (`unconfirmed`) and how many files did not come back (`lost`), and what waits for the owner (sign-ins, standing grants, automations with the hold `restore`, signed settings that lapsed). `{restore}` says that the owner has read it; not from a command line. Neither is for a device that the owner is still asked about (R-564) |
| `POST /automations/enable` **K** | Approve and enable one or more automations with one signature that names each version and digest: a new version, a recipe's automations, or ones to start again. With `purpose: 'enable'` it ends the holds `owner`, `budget`, `failures` and `restore`; with `purpose: 'restore'`, from the sheet after a restore, it ends `restore` alone and changes nothing else (R-132). `account:<id>` ends when that connection works again, and `unread` when the owner opens the automation's thread or card, both without a signature (R-120). A version that opens something at home is not taken here (`needs_approval`, `reason: 'own_card'`): its view names the `proposal` to sign. One in force whose signature holds no more is left as it is, laid before the owner once more, and stands in `waits` of the answer with its `proposalId` (R-709) |
| `POST /automations/{bot}/{slug}/run` | Run the approved version now, under the same check as a firing: approved digest, no hold. `seen` as above. The answer says what became of it: starting in a moment, next, waiting or not begun, whether it joined one that waited, and why; `started` only of one that is claimed (1319, 1362). It keeps the version of the tap. If another is approved before it starts, also after a pause, a restart or a wait for money, nothing runs, and a notice says so with "Run now" on it (1362) |
| `POST /automations/{bot}/{slug}/hooks/{hook}/key` **T** | Makes the key of a hook and tells it once, with the address and the names of the headers. The one before counts for nothing from then on. `hooks` in the view of an automation says which have a key |
| `POST /reminders` | `{bot, text, at?, every?, tz?, until?, space?, nag?, unless?, doneWhen?, except?, last?, said?}`, or `{bot, words, said?}` with what the owner said. A reminder in the owner's own words, with no model call. The answer has the line, and `other` when one second meaning is near. Words that are not a reminder are refused with `not_read`. Needs only the device |
| `POST /reminders/{bot}/{slug}/state` | `done`, `snooze` (`until`: 10m, 1h, tomorrow, or a time; or `words`), `change` (`words`, or a typed `ReminderChange`), `edit` (the fields of `POST /reminders`, and `without`), `remove` or `undo`. `said` is when the owner said it, so that "in an hour" counts from then after a time without a network; one that is ahead of now or older than 30 days does not count. Needs only the device |
| `GET /reminders/upcoming` | The firings a device may hold for the time the host cannot be reached: `firingId`, `rev`, the instant, the text; `nags` names the firing that one says again, `unchecked` is said beside the text of one whose condition only the daemon can look at. `seq` is the newest event when the list was made: the device keeps it with every notice that it sets. A firing that another phone has set as a real alarm is left out (R-641) |
| `POST /reminders/held` | What a device holds now, and with `shown` what it has rung by itself and still shows. The daemon sends no push at its time for a firing that a device speaks itself, and one two minutes later when it was not answered and `shown` does not name it. With `backup` the device rings 90 seconds late and only when nothing came by then, so the daemon speaks. The answer names in `gone` what of both is wrong by now, and the device takes it away (R-612). With `seq`, the list that it was made from, one that is older than the last counts for nothing and is answered with `stale`; for the firing of a real alarm this is the word that the notice there is gone (R-641) |
| `GET /alarms` | Whether real alarms are on, the phones that could set one and what each lets the app do, the kinds that the owner named, and each alarm to come with its state, a line in words of ours and the devices that may ring too (`mayRing`) (R-641) |
| `POST /alarms` | `on`, `phone`, `kinds`; what is left out stays. Needs only the device |
| `POST /alarms/state` | All that a phone knows of its alarms: `n` rises with each statement, `known` is the highest number of a command it ever had, `can` is what its system allows, and each alarm names its `command`, `rev` and `state` (setting, set, rang, stopped, gone, refused), with `bare` when the phone could not set the usual notice behind it. An older statement changes nothing. The answer is what the phone does next: `set` and `clear`, each with its `command`; `asks` when an alarm waits for the permission; `known`; and in `stale` the firings whose report named an older command. A phone speaks for itself alone (R-641) |
| `POST /reminders/dayparts` | The hour of one part of the owner's day (`part`, `time`), or without `time` that of the table again (R-494). Answers both. Needs only the device |
| `GET /today` | The day on one screen, made by code when it is asked for: `parts[]` in their order, each with rows of at most two actions (a row with `wholeDay` has a day and no hour), `quiet`, and `next`, the first thing that will need the owner. It has no event of its own: a client asks again on `inbox.changed`, `card.created`, `card.updated`, `automation.changed` and `find.changed` (CHANGES 976, 1870, 1877) |
| `GET /attention/held`, `POST /attention/less` | What did not get the notification it asked for, as ids with a reason and no text; and the owner's word (`less`, `never`, `more`) about things like one that is named (R-440, R-441). Both need only the device |
| `GET /activity` | "Done for you" (R-164): what bots did outside in the last `days` (7) without a tap, by a rule or by something signed before, the newest first: what and to whom, the text of a message, why it was allowed, and the state `waiting` (with `undoUntil`; the answer `undo` on its card takes it back), `sent`, `confirmed` or `unknown`. What the owner ordered in words is not in it. Only what this device may see; needs only the device |
| `POST /today/device` | Paired owner Mac exchanges selected list readings, edit acknowledgements and driving times for edits and driving requests. Owner phone exchanges crossing keys for boundaries. `DayReport` to `DayOrders` (R-720). |
| `GET /finds`, `POST /finds/{id}/state` | What the bots noticed by themselves, the newest first, and what the owner says to one: `yes` with one of its choices, `later`, `not_right`, `dismissed`, `undo`. None of them sends, pays or deletes; `draft` answers with the talk in which the draft is written (L91b). Both need only the device |
| `POST /finds/noticing` | `on`: whether the bots look through the mail and the calendars by themselves. Off, nothing is read for it and what the owner has not said yes to leaves; the answer says what holds now. The state `noticing` of `owner_state` has it for every device. Needs only the device (R-666) |
| `GET /ways`, `POST /ways` | The page "How I do things" of one space: each way with its evidence, the areas that are off, the figures of the weeks. `act` is one of `correct`, `remove`, `restore`, `area`, `talk` (begins the first talk), `past` (looks at past mail once). Both need only the device and allow nothing (R-695, R-696) |
| `GET /accounts`, `POST /accounts`, `DELETE /accounts/{id}` | List connections as `ConnectionView` (section 7) and the services that can be connected (`choices=<account id>` adds what the owner may list for one account); add one (`service`, space, label; for a suite its `parts`, or `suite` to add one part; for a server added by address its `definition`, and for one that came with a plug-in the `definition` `{plugIn: {id, server}, hosts?}`, of which all else is read from the signed files, R-729), which starts as `needs_sign_in`; remove one: access is ended at the service where it allows, then the stored secret is deleted; removing one part of a suite keeps the suite's secret (R-098) |
| `POST /accounts/{id}/oauth/start`, `/oauth/finish`, `/reauth` **T** | Sign in to an account. The consent screen runs in the system browser session of either app; the daemon keeps the PKCE verifier and exchanges the code (R-065). The app reserves its loopback port or link first and names it in `start` as `redirect`: `{kind: 'app_scheme'}` or `{kind: 'loopback', port}`. For a sign-in by code, `start` answers the code to show. `finish` takes `{state, code, iss?}`, `{state, error}` or `{choiceId, choice}` and answers `connected`, or `pending_identity` with a fresh `choiceId`, `why` (`space`, `other_account`) and the choices `move`, `keep` and `cancel` (R-110). `state` is spent by the first `finish`; `choiceId` works once, for a choice only. `/reauth` takes `mode` (`check`, `sign_in`); a guide's check goes the same way |
| `POST /accounts/{id}/pause` | Pause a connection or one part of a suite. An ordinary device request, also from a `cli` device; no signature; takes effect at once: the connector is stopped before the answer and running calls are cancelled. A mail or Slack send cut off without an answer is `unconfirmed`; a text already in the helper keeps its result. Resume is a signed policy change for that row alone, never sends again, and is the only thing that clears the flag (R-110) |
| `POST /accounts/{id}/stage` **T** | The owner signs in to a website with a login of their device: opens the sign-in for the card that waits and darkens the tab (section 13.12, R-619) |
| `POST /accounts/{id}/fill` **K** | Types it once, for an `OwnerBody` of kind `site_fill` (section 13.12, R-619) |
| `POST /accounts/{id}/code-source` **K**, `DELETE /accounts/{id}/code-source` | Codes for this site may be read from one sender in one mailbox or list of chats, for an `OwnerBody` of kind `code_source`. Taken only for what an open offer names (`NoticeCard.codes`). The second is “Stop” and needs only the device (R-492) |
| `POST /accounts/{id}/x-looked` **T** | After a restore or a way back: brings the newest posts of the account and the drafts that the copy still calls open, or why X could not be asked, with the address where the owner looks themself; with `right: { epoch, there }` it takes their one "These are right" for that epoch (section 13.27) |
| `GET /usage` | Takes `from` and `to` (a stretch `[from, to)`), `attended` and `mandate`, and reports held amounts; where the detail has expired, a month counts in the stretch in which it begins. Cost by day, bot, automation, provider; money left; credit left with each provider; how many refusals were taken as free and what they would have cost (`usage.assumed_free_micro`); which of these sums hold something reckoned here because the provider did not say it (`estimated`); the date a limit is reached at this week's pace; the possible overrun of the calls in flight; how many requests of this month were refused before any answer and taken as free, and what they would have cost (counted whole, like the totals by day, for every device; no thread is named); the rule that asked most often this week (`askedMost: {ruleId, count, bot, words}`, without what was asked in a thread that is private to another device); each provider's quota and reset time where it reports them (R-071, R-117, R-123) |
| `GET /models?provider=&spaces=&profile=` | The catalogue of a provider as one profile sees it: the one named, else the first in use, so that an answer always speaks of the key it was asked for; each model with `priced`, and `assumed[]` when one of its two limits is our own cautious number, as nobody has told it; and `suggested[]`: for each space named in `spaces` (a comma between them, at least one) `{ space, entry }`, the provider entry the owner may stage, with one model for each role (R-139). A key that the vendor refused answers `provider_auth`, a vendor that did not answer `provider_error` |
| `GET /prices`, `POST /prices` | Prices in force and their source; the owner enters a price for a model or a unit that has none, zero included, which ends `price_unknown` (R-070), the accepted "up to about X" of a service billed by the item, or the credit loaded with a provider |
| `GET /models/choice`, `POST /models/choice` | The model for a `role` (talk, write_out, background, vision) at one place: `scope` (message, thread, bot, space, everyone) with its `id`, none for everyone. A message is named by its id, or before it is sent by its `clientOpId`. Read: `current` (what was chosen exactly there, or null), `resolved` (`outcome` ok, none, not_allowed or exhausted; `chain`; `chosen`; `from`; `mode`; `now`, the one that would answer; `why`, a sentence for the owner; `skipped`) and `can` (the `scopes`, `roles` and `models` that work here; a model that is out names why and until when), and for a bot that talks with a lesser model than the one for writing `stronger` (that model with `extraDayMicro`, what a day of its talks would cost more; left out where a price is missing). Set: `choice` `{refs, mode, headroomPct?}`, left out to clear it. For `everyone` it only reads: to set or clear that one is `invalid_argument` with the field `scope`, and goes by the preview below, so that nothing holds for every bot unseen. Answers `choice` as it stands, and `changeId`, which undoes it; for a space `pendingId`, since that holds only once it is signed. A scope of `automation` answers `unsupported`; a model that no sign-in has `invalid_argument`; one that the space may not use `provider_not_allowed`; one for a message that a model is at work on `conflict` (L40, R-148) |
| `POST /models/everyone/preview`, `POST /models/everyone/apply`, `POST /models/everyone/undo` | A change for everyone. Preview (`role`, `choice`, left out to clear it, and `keepPerBot`) changes nothing and answers `id`, `digest`, `lines` (for each bot in each of its spaces `from`, `to`, `keeps?`, and `blocked?`, why it may not use the new one: `to` is then what it gets instead) and `talks`, the number of those with a choice of their own. Apply (`id`, `digest`) puts it in force as it was shown, whole, or answers `conflict` when something of it has changed. Undo (`id`) takes back any change of a choice, once, and answers in `left` the bots that keep what was chosen since (L40, R-148) |
| `GET /models/usage` | For each sign-in and each bot what was used `today` and this `month` (`requests`, `tokens`, `costMicro`); for a sign-in also its `state`, `paidBy` (request, plan), `freeAt?` and `left`: `tokens`, `requests`, `creditMicro` and `sharedCreditMicro`, each `{left, of?, resetsAt?}` and there only when known, or `unknown` when none is. `unassigned?` is what no sign-in of now has (L40) |
| `GET /wishes` | What was asked for and no tool can do yet, the most wanted first: `kind`, `tool`, `operation`, `what?`, `lane?`, `count`, and `day`, the last one. Every text is the tool's own (L87) |
| `GET /models/picker?scope=&id=&space=` | All that the picker shows for a talk, a bot, a space or everyone: `now` (the sentence of who would answer and why), `space`, `automatic` (`isChosen`, `words`, `families[]`, `askFirst?`, `carefulFromMicro?`, `carefulIsPreset`, `dayLimitMicro?`, `isCareful`, `strongToday`, `switching`) and `groups[]`, one for each company, Claude, OpenAI and Ambient first: `paid[]` (plan, use) and `models[]`, the most able first, each with `name`, `goodFor?`, `strength?`, `answerMicro?` (about what a usual answer costs), `isChosen`, `answersNow` and, when it cannot be used, `not` `{text, until?, help?}` with `help` from `allow`, `sign_in`, `price` (R-563). `agents[]` are the sign-ins that a bot can be kept to (`profile`, `name`, `vendor`, `vendorName`, `paid`, `not?`), and `agent?` is what the bot of this place works with (`only?`, `elsewhere`, `efficient`, `words`; R-736) |
| `POST /models/agent` | Keeps a `bot` to one agent: `only` (`profile`, and with `provider` and `model` one model of it; null lets it go), `elsewhere` (others may stand in while it cannot answer) and `efficient` (small work goes to a small model). What is left out stays. Answers `agent` as above and `changeId?`, which `POST /models/everyone/undo` takes back. `invalid_argument` for what is no sign-in or not offered by it, `provider_not_allowed` when no space of the bot may use it, `unsupported` when it is shut on this daemon. A command line may set `efficient` and keep a bot to a plan, and nothing else (R-736) |
| `POST /models/automatic` | The bounds of Automatic; what is left out stays: `on[]` and `off[]` (ids of families), `askFirst`, `carefulFromMicro` (null takes either away), `strongToday`, `switching` (`manual`, `automatic`: whether one plan takes over from another of its company at a limit, R-148) and `firstAccount` (this plan is asked first at its company from now on; `unsupported` where the company allows one plan). Answers `automatic` as above. It cannot turn on a model of the class `top`: that is signed, by the next one (R-563) |
| `POST /models/allow` | Puts down for the signature of the owner what `spaces[]` may use of the sign-in `profile`: `every`, or the `models[]` that are named; `automatic` (Automatic may take the named ones although they are of the class `top`), `trainsNot` (false takes that word back) or, with a key, `trainsNotIn[]` (those of `spaces[]` that have that word, while it is taken back in the others), and of a plan `noExtraUse`, which is said of the account: it goes into the entry of every space that uses the plan, and without a new `trainsNot` nothing is known of training from then on. `without[]`: the spaces that may not use it any more. Answers `pendingId`, or nothing when all of it is in force (R-563) |
| `GET /models/leaves` | What work in the background may use of the owner's plans (R-637, R-718): `plans[]` (`account`, `label`, `says`, `fallbacks?[]` with `work` and `next`, `not?`, `leaves[]` with `work`, `name?`, `turnsPerDay`, `usedToday`), `routines[]` that can be allowed by themselves, `suggested`, `newDayAt` |
| `PUT /models/leaves` **K** | Allows it, or more of it: `authority` with the body `plan_leave`. It replaces the leave for the same plan and work. Answers what the GET does |
| `POST /models/leaves/less` | `account`, `work`, `turnsPerDay`: fewer than were signed, or with 0 none. More is `needs_approval`. Answers what the GET does |
| `GET /models/doors`, `POST /models/doors/{id}` | The sign-ins at companies of models and the ways to a new one. Read: `signIns[]` (`state`, `text`, `paid`, `monthMicro?` or `usedPct?` and `fullAgainAt?`, what waits for the owner, `spaces[]`, `trainsNot?` and `noExtraUse?` (what the owner has signed and still holds), `onlyPublic[]?` (those of the spaces for which the word on training is missing), `address?` (where it leads, when no company is known there), `usedBy[]`, `keyName?`, `account?`: `status` (available, near_limit, cooling_down, exhausted, expired, signed_out, disabled, paused), `words`, `leftPct?`, `resetsAt?`, `cooldownUntil?`, `authExpiresAt?`, this month's `requests`, `inputTokens`, `outputTokens` and `costMicro`, and among several of one company `role?` (active, backup)), `doors[]` (`asks` from key, address, name, plan) and `accounts` (`switching`, `terms`, `groups[]` of `name`, `accounts[]`, `door?`, `maySwitch`, `not?`, and `summary`, one line about all of them) (R-148); it looks again at each that waits for a key. Open: `label?`, `address?`, `withoutKey?`; answers `signIn`. No key is ever in it: that goes to `keyName` by `POST /secrets/{name}` (R-563). Opening is a `setup` route: a command line has it too, but for a plan alone and with no key and no address (R-579) |
| `POST /models/sign-ins/{id}`, `DELETE /models/sign-ins/{id}` | `act` (start, code, cancel, sign_out) at the program of a plan, or `rename` with `label` for any sign-in,, which answers `signIn` as it then stands: `verificationUrl`, and `userCode` when the page asks for one or `takesCode` when the page shows one. A page is one of the vendor's own, and a `userCode` lives 15 minutes at most and is in no log (R-565). `code` goes to the waiting program and is kept nowhere; what is kept with the operation is the id alone. A `setup` route (R-579). Delete takes the key out of the Mac, or signs the plan out, and then the row; it is for the apps (R-563). From a sign-out on nothing uses the sign-in. What is needed to end it at the company stays until its program has confirmed that; when it cannot, `sign_out` answers `provider_error`, the account is taken away, and Xinu Bot goes on trying for a day. Then everything goes, and a notice names the page at which the owner can end it |
| `GET /runtime/status` | The programs of the plans: `programs[]` of `runtime`, `step` (not_installed, installing, ready, failed) and `reason`, one sentence (R-579) |
| `POST /runtime/install/{runtime}` | Fetches the pinned program of a plan from the public registry through the one guarded way out, verifies every file by digest and lays it down under `runtimes/<runtime>/<version>/`. Answers at once with `runtime`, `step` and `reason`; the rest is followed through `GET /runtime/status`. A second time does nothing, and one that is stopped leaves the working one. Beginning a sign-in does the same when the program is missing. A `setup` route (L39, R-579) |
| `GET /health` | Component and permission states, automatic macOS restarts among them, and `dates[]`, `{kind, name, at, action}`: every clock that can stop something (phone build, Mac profile, developer membership, the relay's bill, sign-ins, grants, restore drill) (R-122). A disk without room is the first row, and Xinu Host gets that row with `daemon.status` |
| `GET /link`, `PUT /link/choice`, `PUT /link/relay` **K**, `POST /link/more` | The page "Connection" (section 13.18): which relay may help, the address of the owner's own, 10 GB more for this month. A device that is asked about can only read (R-530) |
| `GET /health-days`, `POST /health-days`, `PUT /health-days/kinds` **K**, `POST /health-days/off` | The owner's own numbers a day (R-642, section 13.27). The phone sends days, the signature says which kinds, and off needs none. A command line is told nothing here |
| `POST /pause`, `POST /resume` **K** | Kill switch level one. **K** applies to `resume`, which answers `conflict` with the reason `restore_unread` until the owner has read what a restore changed (R-564), `ledger_owed` while something that was removed is still being removed after it, and `update_settles` while what the owner had switched off or put away before a way back is being switched off again (R-542, point 14). Resume lets go of the owner's own hold; signed with `only: 'restart'` it is "Do not restart it" and lets go of that hold alone. It answers `{paused, held?}`, where `held` says in a sentence for each what still holds everything back |
| `GET /host` | The rows of what this Mac needs to be left alone, each `{id, title, state: right \| wrong \| unknown, detail, since, isChosen}`; `ready`, the answer to "Is the Mac ready to be left alone?"; `next`, the row that "Set up" walks; `restart`, where a prepared restart stands and the steps for the administrator (L85b) |
| `POST /host/readiness/{id}/leave` | "Leave it" for a row that is wrong. Any other answers `conflict` |
| `POST /host/restart/prepare` **K** | Signed with an `OwnerBody` of kind `restart`, `{expectedBackAt}`, at most 2 hours ahead. Pauses, waits up to 30 seconds for what is on its way, parks the runs at work and emits `host.restarting`. It restarts nothing: no route does (SEC-340). `conflict` with `details.reason` `update` while a build is put in place |
| `GET /update` | `{ current, available?, previous?, noPrevious?, again?, state?, checkedAt?, ways, updater?, aside?, news?, bots?, upkeep? }`. `upkeep` is what runs out, as rows of the list of dates: what is over or ends within 60 days of what Xinu Bot stands on (L95, rule 37). `news` is what the last 12 releases brought, each with `version` and `notes[]` (`name?`, `text`); `bots` what each bot got with a version, with `bot`, `name`, `version`, `state`, `at`, `commit?` and `offers[]`, the proposals that wait (R-567). `updater` is the version of the program that puts builds in place, which only the installer changes. `available` is the newest release that the weekly check found, with `version`, `commit`, `digest` and `notes`; `previous` the kept build before, with `version`, `until` and, when the data goes back too, `dataFrom` and `added`: how many `messages`, `files`, `vault` items, `house` devices and paired `devices` came since, and nothing for a kind that nobody can count; `noPrevious` is `vault_key` while this build is on trial and the older data does not know the key that the vault has got since; `again` the newer version that can be tried once more while the build before waits; `ways` is `ready`, `no_updater` or `no_source`; `aside` what a way back has put aside, each with `id`, `at`, `from?`, `dataFrom?`, `added`, `size` and `holdsPurged?` (R-542) |
| `POST /bots/{slug}/shipped/{version}/undo` | Takes back what a version has given a bot. What was changed since stays, where both touched the same place the owner gets an offer, and it does not come again. `{ commit? }`; `not_found` when that bot got nothing with it, `conflict` when it is taken back already (R-567) |
| `GET /try` | The try-out (R-569): `state` (`off`, `none`, `making`, `on`, `stopped` or `removing`), `limitMicro`, and while there is a copy `id`, `at`, `endsAt`, `version`, `model` and `spentMicro`. `fault` says why the last one did not come up, why it was stopped, such as `no_memory` when others need the memory of this Mac, or why the build for it was not taken: `not_reached`, `not_ours`, `macos_old`. `off`: this version makes none. `removing`: something of it still lies on the Mac, and it is tried again until all of it is gone. `id`: which copy it is; each one has another |
| `POST /try` | Makes one from the data as it is now, or starts the one that stopped. `model` says whether its bots may ask a model. `id`: the copy that is started again; `not_found` with `no_try` when it is gone, and no new one is made then. `version` is that of the release that is offered, to try it before it is installed; `approval_mismatch` when it is not offered any more, `conflict` with `try_there` when there is a try-out of another version, `unsupported` while `state` is `off`. A late repeat of the same request makes no second one. It answers at once, and `GET /try` tells the rest |
| `DELETE /try` | `{id?}`. With an `id` only that copy ends, and `{deleted: false}` says that another one is there. The answer comes when nothing of it is there any more, or after 2 seconds; then `GET /try` says `removing` until it is |
| `GET /features` | The parts that are on trial: `features[]` with `id`, `name`, `line`, `until`, `on` and `bots[]` of `bot`, `name` and `on`. A part that has proved itself is not in it |
| `POST /features/{id}` | `on`, `bot?`. Without a bot it holds for all and ends what was said of single ones. "Off" holds from the next step of a run, and the data stays. It only narrows: a tool of a part that is on still needs every right, rule and signature. No tool, page, file or release turns one. `not_found` for a part that is not on trial, and for a bot that is not there |
| `POST /update/start` **K** | An `OwnerBody` of kind `release` for the build that `GET /update` offers. Nothing is fetched before it. The helper checks the signature and the build itself (SEC-291). `conflict` with `details.reason` `update_running` while one goes on, and `restore_unread` until the owner has read what a restore changed (R-564). With `tonight` in the signed body it is put in place in the next night, between 02:00 and 06:00 of the owner's time, in an hour in which nothing runs (R-568) |
| `DELETE /update/tonight` | Takes back what was signed for tonight, as long as it waits. `not_found` with `details.reason` `not_tonight` |
| `POST /update/back` **K** | An `OwnerBody` of kind `rollback` with the `version` of the kept build and, when the data goes back too, the `dataFrom` that the owner was shown. While an unfinished update waits, this route, `POST /update/again` and `GET /update` are the only ones that answer; every other says `conflict` with `details.reason` `update_waits` |
| `POST /update/again` | While the build before waits: the newer one, which `GET /update` names as `again`, is tried once more. It costs no data, so it needs no signature (R-542). `not_found` with `details.reason` `no_previous` when there is none |
| `DELETE /update/aside/{id}` | Deletes for good what a way back has put aside (R-542). `not_found` with `details.reason` `no_aside` |
| `POST /blobs`, `GET /blobs/{sha}` | Attachments. A device reads a file that it uploaded in the last 24 hours, or that a message, unsent text, card, draft, step, action or session shows in a thread it sees. It names a file in a message or in unsent text when it uploaded it in that time or when this same thread shows it already. Anything else is `not_found`, whether the host holds the bytes or not, and an upload is always taken in full and answered alike, so nobody learns that somebody else has them. `GET` takes `Range: bytes=<n>-` as `/exports/{id}/file` does: the rest comes with 206, signed for by the SHA-256 of the whole file, and an app whose line broke goes on from there (2106). After `not_found` for a file it still holds, a client uploads it again |
| `POST /blobs/parts`, `POST /blobs/join` | A large file goes up in parts, so that after a cut only the missing ones go again. A part is taken like an upload and is no file: it is neither read nor named, no list, bot or backup has it, every purge takes it, and what is not joined goes after a day. A device may have 500 MB of them; over that its oldest go. Join makes one file of parts that this device brought: `{sha256, size, parts[], mediaType}`, the parts in their order, one named twice where the same bytes come twice. Length and digest are checked before the file is there. It answers as `POST /blobs` does, also a repeat after a lost answer. A part that this device did not bring, or that is gone, is `not_found`; then the client brings the file whole. Parts that do not make the file are `invalid_argument`, and one that is too large is refused as at `POST /blobs` (L48) |
| `POST /devices/continuity` | `{secret}`: what this device will know a restored daemon by, as section 14 says |
| `GET /installation` | Whose computer this runs on, and what its owner has signed about it, as section 14 says |
| `POST /installation/notice` **K**, `POST /installation/ready` **K**, `POST /installation/retire` **K** | An `OwnerBody` of kind `hosted_notice`, `release` or `retire`, as section 14 says. Each answers with what `GET /installation` says then |
| `GET /backup/relay` | The sealed files of the newest whole set of a hosted installation, as section 14 says |
| `GET /backup/relay/{name}` | One of them as bytes, from `Range: bytes=n-` on, with its SHA-256 in the signed head. `:` stands for each `/` of its name |
| `POST /backup/relay/carried` | `{set, files, checked}`: a device holds a whole copy, as section 14 says |
| `POST /restore/staging` **K** | An `OwnerBody` of kind `restore`, step `open`: the owner's own copy comes back to a hosted installation that nobody has used yet, as section 14 says |
| `GET /restore/staging` | What of that copy is here and what is missing, as section 14 says |
| `PUT /restore/staging/{name}` | One file of it, in parts, as section 14 says. `:` stands for each `/` of its name |
| `POST /restore/staging/place` **K** | An `OwnerBody` of kind `restore`, step `place`: the whole copy takes the place of what is here |
| `POST /restore/staging/close` | Ends it without the copy. Nothing else has changed |
| `POST /push/register` | `{kind: alert or live_activity, token, environment, topic, pushKey, runId?, buildExpiresAt?}`. The form of a push: 13.18, "Push". A `live_activity` names its run, or it is `invalid_argument`. Its address goes when the run is over, 15 minutes later at the latest when Apple cannot be told, and in any case after 7 hours and 45 minutes |
| `POST /push/unfollow` | `{token}`: "Stop following". Deletes this address of the device's own activities at once, whether or not Apple can be reached. An address that is not there is no error, so a repeat is well |
| `GET /computers` | The computers of the bots, each with its space, its state, who works in it and who holds control (R-197) |
| `POST /computers/{id}/start`, `POST /computers/{id}/stop` | Wakes one, or lets it sleep. It is not stopped while a bot works in it or the owner holds it |
| `WS /computer/{id}` | The live picture of one computer, and its control (section 13.14). A paired phone or Mac only; nothing of it is stored |
| `POST /secrets/{name}` | Secure-form entry; handed to the helper, never stored by the daemon. Its name and the device go to the audit log (kind `secret`) before the value goes to the helper. A key `provider.<vendor>` that a sign-in uses already is replaced only by one that the vendor took: the new one is tried first with the list of models, and `provider_auth` (it was refused) or `provider_error` (nobody answered) means that the old one stays. Such a key is one text, so an `entry` with it is refused (`invalid_argument`). After such a key was kept, the daemon makes the sign-in that uses it, or makes the one that is there whole again, so that the phone needs no second step. From a device that the owner is still asked about, no secret that exists is replaced (`policy_blocked`), and a new one waits at the helper: the answer is `{ waits: true }`, and the sign-in is made once the owner has said that the device is theirs (R-541). A value of a connection (`connector.<account id>`) never waits there: it is refused (`policy_blocked`), as every route under `/accounts` is |
| `POST /secrets/stage/{stageId}/{field}` **T** | Secure entry of one field of that sign-in, handed to the helper's memory. Neither it nor its answer is stored, not even as a digest: a repeat is refused with `conflict`, and the sheet begins again (section 13.12) |
| `DELETE /secrets/stage/{stageId}` | Its cancel (section 13.12) |
| `POST /vault/items/{id}/put-back` | "Undo save": `{messageId}` or `{cardId}`; the card may be the line about a file (`vault_moved`), and then the words stand in that file again, in force, in what waits for a yes and on the disk. The owner's words stand there again, marked `kept_plain`, what that message did to the item is taken back, and the turn runs again. With the owner's own value gone the newest one that lies beside it holds, as if it had come alone, and "Always" becomes "Ask me". With `valueOnly: true` only the newer value goes: the one before it holds again, the message stays, no turn runs, and it is a `conflict` when a newer value has come since; it shows no value and has no end. The rest holds for 10 minutes; afterwards `needs_device`, and the same with `words[]`, which a device has opened itself, works at any time |
| `POST /vault/items/{id}/use` | "Use this one": `{messageId}` or `{cardId}`, whose words of somebody else gave a value for the item (the receipt `offered`). It takes the place of the owner's own, which is said in the thread with its Undo. That Undo offers it again. It shows no value and has no end. A `conflict` when a newer value holds since, or when it is in use already |
| `POST /vault/items/{id}/edge` | Which of two readings of a value is right: `{messageId}` or `{cardId}`, and `reads` (`shorter`, `longer`). The mark `doubtful` goes from its hint and "end in doubt" from the stand-in in that message or card. Nothing is opened or shown, it has no end, and it can be said again the other way. A `conflict` when there is one reading only |
| `POST /vault/items/{id}/forget` | "Don't keep that": a purge of the item. Its stand-ins stay as markers |
| `POST /vault/save` | "Save this": a whole message as a `note`, one that is stored (`messageId`) or one that is sent with the request (`message`) |
| `GET /vault/items`, `GET /vault/items/{id}` | What the vault keeps, without a value: title, kind, hint, places, bots, choice and plain fields, whether the vault is set up and whether this device can open it; one item with its log. `uses` counts every use that was given something; `lastUse` and the log leave out what was done in a talk that this device does not see, and what a purge took the place of. The list also says the owner's key (`ownerPub`), the id of the key that this device's wrap is for (`key`), which key Xinu Host has (`host`: same, none, other), the devices that ask to be let in (`asks`), what is off "Always" without the owner's word (`wereAlways`) and which of that has a new value since (`renewed`) or was signed on a device that is gone (`deviceGone`; the rest is off since a restore). Of a vault there are three states: never set up (`setUp: false`), set up, and set up while nothing opens it any more, neither a device nor the paper key (`closed: true`) `elsewhere`: how many more only another device can see. `unseen`: how many no device can see any more, with the `digest` for `POST /vault/show`. `notYours`: the same of what only a device left that the owner said was not theirs. Of none of these anything but the number is said (R-691) |
| `GET /vault/items/{id}/envelope` | The sealed fields of the version in force, when that version came (`at`), and the owner's key for this device's vault key. `policy_blocked` for a `cli` device and a `node`, `needs_device` for a device without a wrap in force, and `vault_unavailable` while the Mac has not yet sealed the item for the owner. Audited each time |
| `GET /vault/items/{id}/words` | For "Put back" after 10 minutes: `messageId` or `cardId`; the version that the words were taken for, as from the envelope route, and the words sealed under its key. Refused and audited as that route |
| `POST /vault/items/{id}/choice` **K** | "Always", "Ask me" or "Never", with its places, bots and limit. With `authority`, the signed `vault_choice`. Without it only what is narrower than the choice in force is taken, and anything wider answers `needs_approval` |
| `POST /vault/setup` **K** | The owner's key: its public half and its private half sealed for the device that signs, as `vault_setup`. Once: a vault that is set up answers `conflict`, and `needs_device` for the same key from a device that is not let in. A device that opens the vault gives a new Mac its public half this way. A first set-up while an update is under way answers as `POST /vault/rekey` does |
| `POST /vault/device` **K** | A further device that may open the vault, as `vault_device`, signed by one that can |
| `GET /vault/keys` | `nonce`; the word of Xinu Host about the public halves (`said`), the owner's key as this device holds it, and everybody who opens the vault with the proof of each (`holders`). `afterUpdate`: the key can be set up or changed only once an update has settled |
| `POST /vault/ask` | A device that approves asks to be let in with its vault key: a `VaultAsk` signed by its device key. `{opens}` |
| `GET /vault/locks`, `POST /vault/locks` | "Change the vault's key": the lock of each version for the owner's key, 500 at a time, without a value; and the new ones, which nothing uses yet. Only for a device that opens the vault |
| `POST /vault/rekey` **K** | The new key of the owner takes the place of the old one for everything at once, as `vault_rekey`. `conflict` with `locks_changed` when a version has no new lock: the device begins again. One whose answer was lost is finished within seconds, or before the next change. `conflict` with `update_unsettled` while an update is under way, as the data of before it would not know the new key; when somebody has the key who may no longer open the vault, the change goes through and the way back to that data ends (R-542) |
| `POST /vault/show` **K** | What no device can see any more is shown on all of them, as `vault_show`: so many things, which `digest` names, as `unseen` of `GET /vault/items` said. `conflict` when these are not the same ones any more. The talk that they came from stays closed. `notYours` can be shown the same way (R-691) |
| `POST /vault/throw-away` | What a device left that was never the owner's is purged unseen: so many things, which `digest` names, as `notYours` said. `conflict` when these are not the same ones any more (R-691) |
| `POST /secrets/vault` | Typed fields of one item, from "Add" or for a `secret_form` (`cardId`), or the words typed under the composer's lock, which become one message with a stand-in, or the text that a device read off a photo (`scan`, R-705). Handed to the helper; neither stored, logged nor kept in the digest of the request. An answer without `chip`: it is saved, and only another device can show it, or with `unseen` none can now (R-691) |
| `GET /secrets/once/{id}`, `POST /secrets/once/{id}` | The form (`secret_form` with `once`) of a vendor's program that waits in the bot's own Mac for the owner (R-729). Read: `page`, asked of that program anew each time and only a page of the vendor's own. Sent: `value`, the code that the page showed; it goes to the input of that program and is neither stored nor logged, not even as a digest. A code that did not fit leaves the form open (`invalid_argument`); a form that is over, or a program that no longer waits, is `conflict`. For a form with `keeps` there is no page to read, and what is sent goes to the helper as the key of that system for that site (CHANGES 1947). No command line has either route |
| `GET /devices` | Paired and revoked devices with kind, state, `revokedAt?`, last contact, whether each can approve, `hostInstalled` and presence. `sayFirst?`: the owner is still asked about the device that calls, with the place where they answer. `notByYou?`: `[{deviceId, why}]`, the new devices whose card it got and whose "It was me" it cannot say. Both have the words of the refusal, `policy_blocked` with `details.reason` `not_yours_yet` (R-541) |
| `POST /devices/enrol` **K** | A device that can approve adds another: `{owner: OwnerSigned, hostTag, proof}`, the body an `OwnerBody` of kind `device` built from the scanned `PairingOffer` of a phone or a Mac, signed by any enrolled approval key (R-333). The daemon checks the offer's `proof`, its times and that it was not spent (R-111), enrols the device and keeps `hostTag` for it. An offer with `link` has its Mac dialled first (R-519): when nobody answers there, nothing is enrolled and the answer is `unreachable`, in words for the owner. The newest code of a device counts: an older one that still waits, and one that comes while Xinu Host stores the device, answer `conflict`. With `hostInstalled` true and no `mac_approval_on_host`, an `approvePub` is refused. The helper checks the signature itself (`system.device_enrol`) |
| `POST /devices/{id}/revoke` | Revoke a device. While the owner is still asked about the calling device, it revokes none of those that are asked, nor drops the approval key of one (`policy_blocked`), unless it was paired at Xinu Host. What else such a device does meanwhile: R-530. `about?`: `[{ deviceId, is: 'mine' \| 'not_me' \| 'later' }]`, the answers of the card `device_enrolled`, given as the device goes. When the last device that could answer removes itself while another is in question, it answers `conflict` with `details` `{ reason: 'whose_first', devices: [{ id, name }] }` until each is named there or one of them is `mine`. The answer has `unanswered?`, those in question that nobody is left to answer for (R-541). `stop?: true`: what the device began stops in the same transaction, as `POST /devices/{id}/stop` does it, and the answer has `stopped`. Of a device that is out already it stops the work as well. The apps ask for both in this one request (R-578) |
| `GET /devices/{id}/work` | `work`: what is not over yet and that this device had a part in, as `bot`, `threadId` and `title`, that of the talk or else the first words of what the device wrote there last; also of a device that is removed. A talk that is private to another device than the one that asks is there with its `bot` alone (R-578) `vault?`: how many things in the vault only this device can see. Without it the device that asks is not told, as a command line and a device in question are not |
| `POST /devices/{id}/stop` | "Also stop what it began": of a removed device, else `conflict`. Stops all of `GET /devices/{id}/work`, with what it wrote that no run has read, and says how many runs that were (`stopped`). Nothing is taken back: that is "This was not me". A device in question stops only what it may remove too (R-578) |
| `GET /house` | The house as Rooms draws it: `asOf`, `place` (here, away, unknown), the sentence above the rooms, rooms, parts with their state, its age and their reach, groups, links, `bare` (devices without a part, to be seen and removed), what was heard and is not added, and the counts. With the module `house` off `place` is `unknown` and the lists are empty (R-474) |
| `POST /house/act` | One value for a part or a group: never "toggle". The answer comes when the device has confirmed or after 3 seconds; for a lock, a blind or a valve, which are given 30, it then says `sent`, and `house.now` tells the end; a lock, a door, an alarm, a valve or a heater that ends without a word is `unconfirmed` from then on until it speaks (R-537). `tTap` and `until` are in the daemon's time, as the pings of the stream tell it; after `until` nothing is done and the answer is `house_too_late`. `replaced`: a later tap on it came first. `failed`: the device said that it could not, as a lock that jams. A `guarded` act answers `house_refused` (R-472, R-477) |
| `POST /house/act/signed` **K** | One act that opens a way or lets something heat, as `house_act`: `{clientOpId, authority, card?, tTap?}`. Good for 30 seconds and one use; part, name, ability and value are those of the body. `card`: the card of the kind `house` that asked for it (`ask.kind` is `sign`), which then says what came of it. The answer is that of `POST /house/act`. `xinu-house` looks at the signature once more by itself (R-477) |
| `POST /house/read` | Reads one part once ("Check again"): the part, and `asOf`, the daemon's time of it |
| `POST /house/find` | Opens a search for 30 seconds; when something is heard `house.now` says `again`. `home?`: in that house elsewhere, through the Mac there |
| `POST /house/scenes` | Saves the lights, plugs and blinds as they are now as a scene of this name. `home?`: those of that house elsewhere, else those of the house of the server; each house has its own scene of one name |
| `POST /house/presence` | A phone of the owner's says that it is `home` or `away` since `at`, or `unknown`: it does not tell any more. `unknown` starts nothing, and while a phone is unknown nobody counts as having left. A time that is older than the window of a rule starts nothing. The app says `home` or `away` again when a day has passed and it is awake, with `at` of now: that keeps the phone known, starts nothing and is a row at most once a day. `home?`: of that house elsewhere; it starts no rule, and says only which house an order means |
| `GET /nodes` | The further Macs of the owner that may help, at most 3: whether each is there, one sentence, whether it can serve a house, in which network it is now (`here`, a mark), the house that the owner signed for it, what can and may be lent of it (`canLend`, `mayLend`), and what is lent right now (`lent`). `open` is the switch of R-683; while it is off the list is empty |
| `POST /nodes/{id}/end` | Ends what is lent of that Mac, at once and without a signature (R-730). Nothing lent is no error |
| `PATCH /house/rules/{bot}/{slug}` | One pill of the sentence of a rule: a new version, with no model request. One that waits for "Turn it on" goes on waiting. `version`: of the rule as the app shows it (`ProposedRule.version`, or the version of its sheet); when another one is there by now, `conflict` with the reason `changed`. A rule of a talk that is private to another device is `not_found` |
| `POST /house/rules/{bot}/{slug}/try` | Does what the rule does once, as the owner, and puts a card with "Put back" into its chat. `version`: as above |
| `POST /house/remove` **K** | Takes our controller off every device and forgets the house: rows, keys and files |
| `POST /house/network` **K** | "Yes, this is home", as `house_network`: `mark`, `at` and `passing?` as `HouseView.network` had them. `conflict` when the server stands in another network by then. Nothing of the house is looked for, listened to or asked before it (R-464, SEC-431) |
| `POST /house/network/no` | `{mark}`: this network is not the owner's home, and nobody asks about it again. It gives nothing, so it takes no signature; a yes is still possible |
| `POST /house/pair` **T** | Adds a device, by the code it bears or another home app shows, or with nothing. The code stands in no table and no log (R-466, SEC-434) |
| `DELETE /house/devices/{id}` | Takes our controller off a device, or off a bridge by the id of its link, and forgets it |
| `PATCH /house/parts/{id}`, `PATCH /house/rooms/{id}`, `PATCH /house/groups/{id}` | Name, room, what a plug runs, "leave alone", order, a name that no longer means it (`notCalled`, the undo of its line in "What it knows about you"); the members of a group. `words?` says what else it changed: a name that no longer means another thing, a plug that needs a signature from now on |
| `DELETE /house/groups/{id}` | Forgets a scene or a group, with the names that meant it. Its things stay as they are |
| `POST /house/parts/{id}/choice` **K** | Lets bots and rules do more with this thing than now, as `house_choice`: `choice`, or `min` and `max` of a thermostat in tenths of a degree. To allow less takes no signature: `PATCH /house/parts/{id}` with `choice` `ask` or `never`, or with narrower `limits` (R-478) |
| `POST /house/parts/{id}/no-heat` **K** | The owner's own word that what runs there does not heat: the part goes on and off without a signature again. The only way back from `heats` beside removing the device; a `PATCH` cannot do it |
| `POST /house/parts/{id}/camera` **K** | Switches the picture of a camera on or off for the owner's looks, or its sound, by the kind of the body that is signed: `house_camera`, `house_camera_sound`. No body can do both. Sound needs the picture, and goes off with it (R-639). A camera with `look.silent` has none, and its sound is refused; the picture is also what a bot's `house.look` needs (R-726) |
| `POST /house/look` | One tap on a camera, from an app that is in front: `requestId` (good for one use), `part`, `partRev`, `view`, `at`, `lookScreen` from the foreground ping at the tap (absent or superseded means stale). Answers `id`, which is the `requestId`, and `until`, 5 minutes on, or `refused` (conflict, stale, replayed). An earlier look in the same view of this device ends. No mutation: nothing of a look is in a table |
| `POST /house/look/{id}/open` | The view is still open. Asked every 2 seconds; after 5 without it nothing more is sent, and the look cannot be taken up again |
| `DELETE /house/look/{id}` | The view has closed |
| `PATCH /house/candidates/{id}` | "Do not offer again": what was heard under this key is not shown again |
| `GET /lock` | Returns the revision `rev` (initially 0), whether the lock is on, time without use (only the app counts it), whether there is a PIN and whether it rests on this device, and whether routines pause while every app is closed (`pausesStanding`). `harmless` and `goesOn` say in plain sentences what a closed app still answers and what works on (R-703, R-704) |
| `POST /lock/unlock` | Begins the owner's session. `opened` is an `OwnerSigned` of the kind `unlock`, by the approval key behind the face or finger; or the PIN stands alone. A wrong PIN is an answer (`wrong_pin`, `wait`, `rests`), not an error, so that its count stays. The PIN is in no log and in no digest |
| `POST /lock/settings` **K** | The owner signs the displayed `rev` with the lock on or off, time without use and whether to pause routines while every app is closed. Each change advances `rev`, including switching off at the Mac. A stale sheet returns `conflict` with the current `rev`, `isOn`, `idleMinutes` and `pausesStanding` in `details`. Off ends every session and the notices of the lock, and leaves the sheets that wait. Every device shows the notice `lock_changed` |
| `POST /lock/pin` **K** | Sets, changes or ends the PIN: with a signature, with the PIN of before, or with the recovery key. Every device shows the notice `lock_changed` |
| `POST /lock/face-failed` | Face ID or Touch ID was refused here; for "Who tried" |
| `GET /lock/requests` | What was asked while the app was closed and waits for the owner: the words of the closed messages behind an act that has a sheet for the rule `while_closed`, or had one that ended unanswered. An unchanged draft that was to go while the app was closed waits here too, even without a sheet. A request stays there until the owner has settled it, and after "It was me" until its sheets are signed. `actions`: the sheets that wait now, which run out no sooner than the request. Nothing of it is stored twice |
| `POST /lock/requests/{id}` | `isMine`: a proof of the session over the words as the owner read them. The messages count as theirs and the app signs the sheets of `actions`. It may be sent again until they are signed. Where none waits any more the work goes on from the same messages, and what they have had done is not done twice. Else "Not me": the messages count as nobody's, the sheets go, the work stops unless the owner has joined it, and it stands on "Who tried". Any paired device may say that |
| `GET /lock/attempts` | "Who tried": time, way, who, what was asked, what was done, and what the owner can do now |
| `POST /lock/attempts/{id}/block` | Blocks the address of a try, or opens it again. The button `other` of the notice `who_tried` does the same |
| `POST /lock/attempts/{id}/known` | `{known}`: the owner knows whoever is behind a try against which nothing but a name speaks, or takes that back. `next` of the row offers it as `i_know_them` and `i_do_not_know_them`; never from a `cli` (R-702) |
| `POST /devices/{id}/drop-approval` | `{keyId, hostInstalled?}`. End an approval key for good and keep the device; a ledger line records it; any paired device may ask. The standing grants that key signed become `suspended`. A Mac app that finds Xinu Host beside it calls this for itself (SEC-159) |

**`/v1/try/on/{id}/…` (R-569).** `{id}` is that of `GET /try`; for any other the answer is `no_try`. While there is a try-out, the routes to talk with its bots, and to look at and change what the copy
holds, stand there once more and lead to the same route in the try-out, with the same rights. `daemon/src/try/routes.ts` lists
them, and a new route is closed there until somebody adds it. The app signs the whole path as always and speaks to the real daemon alone, which checks it, asks
the try-out with a key of its own, and signs the answer. `WS /try/on/{id}/stream` is its stream. Not there, among others: devices, pairing, link, push,
vault, secrets, accounts, folders, exports, imports, house, computers, errands, backup, restore, update, the ledger, the keys of
hooks, "Pause everything" and `/try` itself; a device that is known hears `not_found` for these in a signed answer. `not_found` with
`details.reason` `no_try` when there is none or it is another one, and `conflict` with `not_in_try` for a device that came after it was made. A
signature of the owner never goes in: `policy_blocked` with `in_try`. What a
try-out says about a device is never passed on, as an app that hears `device_revoked` clears itself. A file has at most 32 MB.

### What a client may count as read

A client holds two cursors: `seq` for events and `stateSeq` for owner state. A cursor says "I have everything up to
here", so it moves only when that is true, and always in the local transaction that stores what was read.

1. **Events.** The cursor moves to the `seq` of each event frame it applied from `/stream`, or to `next` of a whole
   `/sync` page. While `more` is true the client asks again with `after=<next>`. It never guesses from the number of
   events: a page also ends at about 1 MB. **One item is at most 1 MB as it is sent** (1,048,576 bytes of UTF-8, the
   whole event, message, card or value of owner state). The daemon refuses a larger one where it is written, with
   `invalid_argument` and `details.maxBytes` (HTTP 413); who writes longer text splits it. Only `purge.applied` has no
   such limit, because a purge may not fail; it comes in a page of its own.
2. **Owner state.** The cursor moves only to `stateSeq` of a whole `GET /state` page; while `more` is true the client
   asks again from there. **A live `state.changed` never moves it**, because an earlier change may have been missed. The
   client merges that frame, and each entry of a page, by key: it keeps the one with the higher `rev`.
3. **After every reconnection** the client opens `/stream`, waits for the first `ping`, then reads `GET /state` from its
   last completed cursor. From that `ping` on each change arrives live, so nothing falls in between. What comes twice is
   settled by `rev`. What waits live for a client, also while it still reads its gap, is at most 4 MB; above that the
   stream closes with 4408, and the client connects again and reads the pages. A change counts until the socket has sent
   it; the events of the gap do not count.
4. **Snapshot.** The client asks for `?ledger=<n>`, then for `?part=<next>` until `next` is `null`. Every part repeats
   `epoch`, `seq`, `stateSeq`, `ledgerN`, `nextExpectedAt`, `paused` and `inbox`; the lists are to be joined. The entries of
   `missed` come first. `runs` holds a `SnapshotRun` for each run that has not ended: the thread, the start, and the run as
   `run.state` tells it, so that a phone that comes back sees what is at work and can stop it (entry 345). Only with the
   last part does it store the snapshot and set both cursors, to `seq` and
   `stateSeq`, in one transaction (R-133); parts of an unfinished one are thrown away, and nothing of them is shown. A
   part may be asked for again. The daemon keeps no copy: a part is read when it is asked for and holds nothing that is
   newer than the cut, but a thread, message or card that **changed** since comes as it is now, and a card that was
   settled or a state with a newer value is left out. The events after `seq` and `GET /state?after=<stateSeq>` bring each
   of these, so the client applies an event by id, replacing what it has, also when it has that already. The list of
   `bots` alone is kept in memory and is at most 256 KB as JSON (262,144 bytes). Who keeps the bots refuses one that would
   go beyond; should there be more, the snapshot holds the first that fit and the daemon logs an error. A cut ends two
   minutes after its last part was fetched, and at a restart, a purge, a restore or a new snapshot of the same device.
   The answer is then `snapshot_required`, and the client begins a new snapshot, a few times at most before it says so.
5. **Text that is being written.** A `message.delta` holds only text that this stream has not been sent before. A client
   that joins in the middle of a block gets the rest and then the whole block in `message.block`, which replaces what it
   had. On a new connection it drops the unfinished text of the earlier one. One with `restart` takes back what was sent
   of its message, whole blocks too: the model had turned the order down, and another does it (R-547). Text without `cleanFrom` is
   never read aloud, and no text is whose `cleanFrom` is not the length of what the client has of the block (R-679).

## 5. Cards

`{id, threadId, runId?, kind, state, body, createdBy, fallback?}` where `createdBy` is `bot` or `engine`. **States** (R-082):
`open`, `resolved`, `expired`, `superseded`, `dismissed`, and `lost`, which only a `challenge` can reach. A resolved
card carries `resolvedBy` and `resolvedAt`, and every client shows them (R-096). The first **final** answer wins, for a
`digest` for each item. A `draft` card stays open, whatever is signed on it, until its draft is `sent`, `discarded` or
`expired`, so that Undo and the rest stay possible on every device; each answer on it names the `rev` or the `actionId`
it was given on. An expired card takes one answer, `reopen` on a `draft` or `ask_again` on an `approval`, and that makes
a fresh card (R-129). A `draft` card with `settles` stays open until that hand-off or action is settled, whatever became
of its draft (R-144).

`fallback` is plain text that code made from the body. An app draws a kind it does not know as this text in the usual
frame, without actions; that is never an error (entry 347). It does the same with a card that is not from one of its makers
in the column "Created by", so the store refuses such a card; `proto/fixtures/card-creators.json` holds both sides to one
list (entry 1155).

| Kind | Body | Created by | Owner actions |
|---|---|---|---|
| `text` | markdown, `saveIn?` (`notes`: the card has a button that hands its text to the share sheet; nobody hears whether it was saved) | bot, engine | none |
| `question` | prompt, options?, allowFreeText, missing? (a list of `{kind, name}`, R-178), answer? (the owner's words, once resolved). The engine's card of the question who is writing has the option "Take over" and a field; its notice has the category `who_writes`, is time sensitive, and answers through the same route: `answer` with a text that is sent as written, and `take_over` with that option; it says as well when a message waits for that answer (R-547, point 6) | bot, engine | answer |
| `secret_form` | itemKind, fields (names, and which are secret), why, outside? (the run that asks holds text of somebody else), saved? (the chip, once the owner filled it in), once? (the company at whose page the owner signs a program of the bot's own Mac in; then nothing goes into the vault), given? (it was signed in), keeps? (it is the key of a system for the site in `once`: the helper keeps it for that system and site alone) | bot | fill in, by `POST /secrets/vault` with the card's id, or with `once` by `POST /secrets/once/{id}`; not now. An answer with text is refused |
| `draft` | draft id, `rev`, `state`, `actionId?` (the action now linked), `target` (`SendTarget`), resolved recipient names, text, `withSignature`, voice, voice version, voice reason, `language`, `flags` (below), claims with their dates, lint result, whether a grant may send it, `undoUntil?`, `held?` (approved, and waiting for "Send now"), `handoff?`, `settles?` (`{ handoffId }` or `{ actionId }`: this card has no editor and only settles a send whose outcome is unknown, R-144), `canSend?` (a `CanSend`, omitted for `ok`. On a `prepared` text, `host_locked` means the signed send waits for unlock and still offers Undo until the approval expires. On an open draft the card can offer "Open in Messages" or "Copy text"), `notSent?` (why the owner's last Send did not go, in words for them; the next edit or Send takes it away), `mayHaveGone?` (of a draft that waited in the older data of a restore or of a way back: that it may have gone since, in words; it stays through reopening and every change until the draft goes, and an app never says of such a card that nothing was sent, R-627), `warnings[]?` (one line for each kind of sign in it that is not seen for what it is, SEC-038; the answer of prepare has them too), `accountName?`, `byHand?` (`messages`: an `apple_messages` account, whose text the owner can open in their own Messages by `handoff`; `copy`: any other text, whose words can only be taken along; `x`: X's own page, opened filled in by `handoff`), `x?` (`DraftOnX`: each post as it will stand with its state, the post that is answered or was there before, what X may refuse, the price from ten cents on, `mustLook?`), `noGrant?` (why nothing but the owner's Send may send it; `public`: a post on X, always), `notes[]?` (one line for a flag: the time, the bot or the figure), `ordered?` (the owner ordered this very text in their open app, and Xinu Host still wants a signature: an app in front of them gives it without a sheet, any other shows the card, R-708), `audience?` (the first person whose audience the owner has not confirmed: what code took them for, and the choices), `samePerson?`, `earlier[]` (copies that may have gone: an action, a hand-off, or what a draft from older data was, by its own id, and `<draft id>:<n>` for each further message that it was at a later restore; above 100 the oldest stand together as `many:<digest>` with their `count`) | engine, from `draft_message` | send (signed). Without a signature: `edit`, `signature` (on, off), `discard`, `audience` (for the person or `thread` only; it names the `entity`, or the `handle` where there is none), `join` ("Same person"), `undo`, `send_now` and `check_again` with the `actionId` on the card, `reopen`, `handoff` (`apple_messages`, and a post on X that goes by hand), `reported_sent`, `not_sent` |
| `approval` | action id, summary, target, account, machine, full payload or diff, `digestInput` (the canonical `ActionContent` that is hashed), `expiresAt`, `epoch` and `policyVersion` (both signed in `ApprovalBody`), rule that asked, `floor`, taint source, disclosure (what would go where), `earlier[]` (copies that may have gone or were sent, each with its state, its time and, unless it was purged, `to`: where it went), choices offered and, for `task` or `always`, the whole `GrantBody` on the same sheet, with one switch and sentence for `coversTainted` and one for `coversDisclosure`; both start off (R-106), `ordered?` (the owner ordered this very act in their open app: an app in front of them signs it once without a sheet, any other shows the sheet, R-708) | engine only | once, task, always, never (signed); deny; `check_again`; `ask_again` after expiry |
| `file` | blob, name, preview? | bot, engine | open, save |
| `progress` | title, steps, each with a state, note?, action? (`{kind, url?}`: `sign_in`, `open_computer`, `open_link`) | bot | stop |
| `table` | columns, rows, `tracker?`, `records?` (the row of the tracker behind each row, so that what changed in it can be opened) | bot, engine | open |
| `trip` | trip name, segments with their record ids | bot | open |
| `digest` | title, `range` (from, to, gaps), `leftOut` (a count), items; each item has an id, a title, a summary, a source reference, `section?` (its heading on the card), `asksOwner` and its own actions, and what code alone says of it: `sender?`, `link?` (https, where the service itself shows it) and `done?` (answered, on whichever device). The card is resolved with its last item that asks or can be put away. It never claims completeness after a gap (R-123) | bot, engine (the card of a morning) | per item: draft a reply (only once something can write one), open, dismiss |
| `challenge` | lease id, site, reason, pinned until | engine | open live view, give up |
| `sign_in` | account, reason (a `ConnectionReason`, L36) | engine | open form, consent screen or live view; done at the Mac. At most one open for each account |
| `proposal` | proposal id, diff, `contradicts?` (the fact in force) with `known?` (what it says), `oneLine?` (shown inside an answer whose recall matched it), `recordId?` (the row of a tracker), `items[]?` (at most 100 lines of `{id, text}`, each to tick) | engine | accept (keep), reject (drop). With `items`: "Take all", "Take none", or the ticked ones, where `drop[]` names the others |
| `mandate` | `offers` (`MandateOffer[]`: the sheet to sign, its terms, `baseRevision`, what changes and what bounds it, all written by code; `why` `number` where only the number of the day stopped an act, `signer` with `signer {device, removedAt}` where the device that signed it was removed; `warnings` for letters that look like others), `dueAt?`. It takes the place of `grant_renewal` | engine | sign (every sheet once), edit, not now |
| `grant_renewal` | no new ones since `mandate`. The new `GrantBody` of every helper-gated grant that nears its age limit (R-016) | engine | renew all (signed once), dismiss |
| `reminder` | `bot`, `slug`, `firingId`, `text`, `dueAt`, `late?` (it came after its time), `every?` (the rule in words), `source?` (what a bot was reading when it made it) | engine | done, snooze, edit, through `POST /reminders/{bot}/{slug}/state` |
| `find` | `findId`, `kind`, `title`, `why`, `quote?`, `lines?` (what to know before a meeting), `clock?`, `from` (its sources, at most 4), `prepared`, `choices` (at most 2), `extra?`, `more` (later, not_right, less, open_source) | engine | the choices, later, not_right and Undo, through `POST /finds/{id}/state`; less, through `POST /attention/less` |
| `files` | `findId`, `request`, `for` (`chat`, `work` or `draft`), `candidates` (the best first, each with `why`, its place and its `versions`), `more`, `looked` (every place and what happened there), `waits?` (a run goes on only with an answer), `chosen?`, `problem?` | bot; after a tap the engine | pick, more, none (L47a) |
| `notice` | code, text (budget, held automation, health, a date), `actions[]` from `i_know_them` (on `who_tried`, where nothing but a name speaks against an account: it counts as one that the owner knows, and `undo` takes that back; never from a `cli`; it and `other` stand there only while the notice is about one try; R-702), `ack`, `undo`, `undo_all`, `keep`, `raise`, `open`, `answer_now`, `not_me`, `go_on`, `stop_here`, `run_now`, `follow`, `unfollow`, `use_now` (these three: a sheet that a tracker follows, L94), `look_again`, `not_there`, `not_done` (on `outcome_unknown` of an effect that can show itself late: one more look, or the owner's word that it is not there or was not done, which closes the action as `failed`; R-633); `raise?` `{ limit, runId?, ceilingMicro, also? }`, what `raise` signs through `POST /limits/raise`, with `also` for the further limits that the same tap signs; `device?` `{ id, shownTo[], letInBy? }`, the device it is about, the only ones that get the card or answer it, and the one that let it in; `shownTo` grows when all of those would be refused | engine | those listed; `ack` always, but on a card with `device` it is `policy_blocked` from a `cli`, from a device that the owner is still asked about itself, and from `letInBy` while another app is asked too, so an app offers it no "OK" there. `not_me` is on the notice `device_enrolled`: that device ends in the transaction of the tap, with every one that came in through it since and was not there before it, and what they began is taken back (`DeviceService.onDisowned`). When there was any of that, the notice `device_ended` says so, one line for each thing, to those that got the first card; its `device` is the one that ended. The notice `device_unanswered`, without any action, goes to a device in question itself when nobody is left who could answer for it, says how it gets out, and goes when somebody can answer again (R-541). The notice `files_changed` keeps `undo` and `undo_all` after its "OK", for as long as the versions are kept, and it counts in no badge (L42a) |
| `model_picker` | `role` (talk, write_out, background, vision), `scope` (the place that is chosen for), `title`, `current` (which model answers now, and why), `options[]` (`{ref, label}`, only what the space may use), `actions[]` from `automatic`, `set` and `change_for_everyone`, `wish?` (the one of the options that the owner has named, marked), `change?` (a change for everyone that waits for a yes: `id`, `digest`, `lines[]`, one for each bot) | engine; for a bot through `send_card.model`, which gives only the wish and no text of the card | `{action: 'automatic'}`, which leaves the choice to the daemon (R-563); `{action: 'set', ref}`; `{action: 'change_for_everyone', ref}`, which shows the change on the same card; `{action: 'change_for_everyone'}` on a card with `change`, the yes. The owner can also say it in the talk (L40, R-148) |
| `house` | `line` (also its text where nothing is drawn), `parts[]` (at most 6: id, name, room, kind, icon, what was set, `at` and `source`: the card is a record of then), `more?`, `undo?` (until when, and the values from before), `ask?` (`which` of the parts was meant, or `do` for an act on more than 8, for one that a bot asks for by itself, and for a sentence older than 2 minutes), `taintSource?` (as on `approval`) | engine, and the tool `house` | `undo` for 10 minutes; `pick` with a part; `do`; `no` |
| `errand` | `errandId`, `step`, `site`, `address`, `purpose`, `proposedBy?`, `record?` (every line with where its value is from and whose words it holds, what goes to whom, what the page sends along by itself, what it says of money, the boxes to agree to, and what the signature lets the bot do), `offer?` (the terms to sign), `sending`, `gaps[]` (the questions that are open), `editors[]?` (for every other line how the page wants it, so that it is changed as it would be answered), `releases[]`, `unclear?` (a button that code cannot tell), `actionId?` (the last press while it waits or is in doubt), `said?`, `reference?`, `proof?`, `earlier` (the same request of before). Made and changed by code from the rows | engine | start, answer or change a line, sign the sheet, say what a button does, keep an answer, close; "It arrived" and "It did not" through `POST /actions/{id}/resolve` |
| `call` | `callId`, `step` (number, code, sheet, checking, calling, over), `business`, `number`, `site`, `asks`, `ordered?` (the owner's own words), `sheet?` (what is signed), `lookUps` (`count`, `micro`: paid before the sheet and not in its price), `changes[]?` (since the sheet before), `callback?`, `problem?`, `outcome?`, `said?` (the note), `seconds?`, `costMicro?`, `costs?` (`lookUpMicro`, `lineMicro`, `voiceMicro`), `again?`, `stopped?`; with R-697 and R-698 `way?` (out, in), `runId?`, `live?` (`since`, `needs?`, `until?`, `owner?`, `by?`, `waits?`), `agreed[]?` (`what`, `signed`), `left[]?`, `caller?`, `promises[]?`, `hasText?`. Made and changed by code from the rows | engine | `number` with `name`, `code`, `other_number`, `again`, `hang_up`, `never`, `close`, `whisper` with `text`, `take`, `hand_back`, `undo` with `promise`; the sheet through `POST /calls/{id}/sign` |
| `view` | `viewId`, `rev`, `page?` (there is more behind the card). The view is read with `GET /views/{id}`. The `fallback` of the card is the title and the lead in words | bot, engine | the view's own through `POST /views/{id}/act`; `undo_change` with `rev`: the body before the bot's last change is the next revision; `keep` with `name?`, as `POST /views/{id}/keep` |
| `screen_help` | `computer`, `question` (the bot's, plain, 200 characters), `at?` (the tab) | bot (`ask_owner`, three in a run) | open the computer; it is answered when control has gone back |
| `redact_review` | `jobId`, the digest of the list, each place with its page and area, a picture of each page, pages to look at | bot (`file_job`) | "These are all" for exactly this list, or "One is missing", which ends the job |
| `file_handoff` | `jobId`, `blob`, `name`, `wanted`, `why?`, `app?`, `opens` (never for a file from outside), `returned?`, `checked?`, `failed?` | bot (`file_job`) | give back one file that this device has sent |
| `document` | `docId`, `version`, `title`, `finished`, `digest?`, `pages[]`, `findings[]`, `fields[]` (each value with where it is from) | bot (`document`) | none: a change is asked for in the chat |

**Draft flags.** `first_contact`, `tainted`, `unknown_audience`, `cross_space`, `other_language`, `same_person` (an
unknown address bears a known person's name), `claim_open` (a figure does not match or a fact is missing),
`you_replied`, `thread_moved`, `other_draft` and `rough` (no model could correct the text, so code mended what it can;
gone once the owner writes it themself) and `answers_elsewhere` (the answered mail names another address than its
sender's for answers; only the owner picks that one) and `from_outside` (only a text from outside has named one of the
readers), each shown as one line. With `you_replied` the button reads "Send anyway" (R-109, R-119, R-125).

The purge "card" of the plan is a screen opened from memory search, not a row in `cards`: it lists the named items and
other places found, and the owner's signed answer is an `OwnerBody` of kind `purge` (R-042).

## 6. Tools

`A` means always loaded: exactly 17 tools, identical for every bot. Everything else is found with `tool_search` and run
with `tool_call`. A bot may pin up to two deferred tools in `BOT.yaml`, but no tool of a server added by address, whose
text is data (R-115); they are placed after the core tools, so the cap of 20 holds and the shared part of the prefix
stays identical across bots. The always-loaded schemas and the pins share 3,875 tokens, about 160 each (R-072); a tool
lane that needs more for one tool takes it from another.

The effect of every operation is listed (R-026). "By zone" means `internal_write` in the run's workspace and
`external_effect` elsewhere. "Floor" means the operation always needs a signed approval of that exact action (R-021). In
the Labels column, `private` stands for `reads_private`, `untrusted` for `returns_untrusted`, and `per_result` for
`labels: per_result` (R-022).

| Tool | Load | Effect of each operation | Labels | Lane |
|---|---|---|---|---|
| `ask_owner` | A | internal_write: `ask`, `screen_help` | none | L07; `screen_help` L54 |
| `ask_secret` | deferred | internal_write: `ask` (kind, fields, why) | none | L81a |
| `send_card` | A | internal_write: `text`, `file`, `progress`, `table`, `trip`, `digest`, `model`, `view`, `page`, `change`. read: `help` | none | L07; `model` L40; the last four L90a |
| `draft_message` | deferred | internal_write: `draft` (channel: mail, slack, text). read: `conversation`, with no arguments: the one conversation for which the owner opened this chat with "Draft a reply". external_effect: `send`, which only the engine calls, for a prepared draft | per_result | L13a; `conversation` and `send` L13b |
| `files` | A | read: `read`, `list`, `search` | per_result: private outside the workspace; otherwise the labels of the file | L07 |
| `files_write` | A | by zone: `write`, `edit`, `move` (both ends), `trash` | none | L07 |
| `shell` | A | by command class: `run` (`environment`: `workspace`, `container`) | untrusted; private when a granted folder is mounted | L07 |
| `web_search` | A | read: `search`, `x_search`; the query is cut and, in a `private` context, sent without contact details and long numbers (R-023, R-268) | untrusted | L16 |
| `web_fetch` | A | read: `fetch`. An address the model composed never asks (R-020, step 7 (b)): in a context that is `untrusted` only it runs inside the limits of section 11 (R-261) and is refused with `use_search` beyond them, and it is refused so when the context is `private` too (R-121), whether it is fetched directly or through a listed page reader; the address is never cut (R-023) | untrusted | L16 |
| `web_check` | deferred | read: `check`: at most 30 claims, each with the mark of its source and an exact `quote`, a `number` with its unit, or both. Code compares them with the text that this run was given of that source, by `web_fetch` or the browser. It asks no model and opens nothing. The result has `found` and `notProved` with the reason for each | per_result: always untrusted, and the labels of the results that it looked in | W40 |
| `feeds` | deferred | read: `find`: the feeds (RSS, Atom, JSON Feed) of one site, from the links of the page and from the usual addresses of the same site, each read once, with its newest titles. Judged like `web_fetch.fetch` of the address; where a link leads to another site, the rules of the owner count as for a redirect | untrusted | W41 |
| `transcript` | deferred | read: `link`: the words with times that a page, a player or a feed offers for a film, a podcast or a recording, else the recording itself, brought by the guarded way and written down by the recogniser of this Mac. Judged like `web_fetch.fetch` of the address; what the page names counts as a place that its site sends on to. read or external_effect like `files.read`: `file`, for a recording that the owner sent or that lies in a folder | per_result: those of the file, always `untrusted` | W37 |
| `browser` | A | read: `open`, `snapshot`, `screenshot`, `close`. read or external_effect by the classifier: `act`, `download` | per_result: always untrusted, and private with the account in a tab of a signed-in site. A page is a source: its result has `source` (`s1`) | L17 |
| `sign_in` | A | external_effect: `sign_in(account)` or `sign_in(site)`. Floor when a stored credential is released at Tier 1, and `new_site` where this bot has no login yet and the owner keeps none for it there (R-713). At Tier 0 it is internal_write: it only raises the `sign_in` card, and the owner signs in. internal_write: `sign_out(account)` or `sign_out(site)`, with the floor `ends_login`. read: `sites` | none; `sites` gives `private` | L17 (Tier 0), L18, AM |
| `vault` | A | read: `find`. external_effect: `use`, floor; internal_write under "Always" for a command and for a GET | `find` private; `use` untrusted. `find` also says how many this chat may not show (`notShownHere`), and nothing else of them | L82b |
| `buy` | deferred | external_effect: `checkout(tab, card?, button?)`, floor unless the card's signed "Always" covers this shop and this sum. Offered only while `CHECKOUT.open` | private and untrusted | L83 |
| `memory` | A | read: `search` (at most 10 items; a model's own search never widens who knows a row, R-292). internal_write: `save`, `forget_request`, `risk` (`risk`: one of five, `subject`: the kind of order in the owner's words; answers whether it is still to be said, R-699) | per_result; private | L12; `risk` L42 |
| `session_search` | A | read: `search`, `around` | private; also the labels of the thread the text came from | L12 |
| `find_file` | deferred | read: `search`. internal_write: `hand_over`, for a file that the owner has tapped | per_result; private, and untrusted as soon as a file is named | L47a |
| `wiki` | deferred | read: `index`, `page`, `source`. internal_write, for what the owner has ordered (R-676.3): `start`, `name`, `add`. No operation writes a line on a page (R-145) | per_result: a page carries the labels of every source worked into it, so `private` and `untrusted` | L38 |
| `task` | A | read: `list`. internal_write: `create`, `update`, `handoff` | per_result: the labels of the task | L14 |
| `consult_bot` | A | read: `consult` | per_result: the labels of the peer | L14 |
| `spawn_task` | A | read: `check`. internal_write: `spawn`, `message`, `stop`. The tier of a spawn names a role, the small or the talking one, or is a wish for the strong one, which counts only with Automatic, inside its bounds, and not from a run that has read text from outside (R-563). Without `tools` the child can only look things up, and a run that was begun by this tool or by `consult_bot` is not shown either (R-736) | per_result: the labels of the child | L14 |
| `skill` | deferred | read: `load`. internal_write: `teach` (13.19). The index of skills and the line beside a message say how to call it, so no search comes first | per_result: untrusted when the skill is third-party | L27, L89a |
| `tool_search` | A | read: `search` | per_result: untrusted when a hit has `vendorText`, text that nobody has signed; none for a shipped entry (R-115) and for tools of a connector, which are found only as the owner signed them (R-539) | L05 |
| `tool_call` | A | as the target operation: `call` | as the target tool | L05 |
| `vault_catch` | deferred | internal_write: `catch` | none | L80b |
| `tracker` | deferred | read: `list`, `query`. internal_write: `upsert`, `remove`, `define`, `fill`, `aim` | per_result; private | L24, W9 |
| `house` | deferred | read: `find`, `read`, `explain`, `look` (one still of a camera that is switched on, and a question to it; internal_write with `keep`, which puts it into the chat; R-726). external_effect, or internal_write by parts: `act` (internal_write where it means more than 8 parts and only puts the card that asks before the owner). external_effect: `scene`. Both on parts named by id, with their kinds and classes from the rows. internal_write: `name`, `room`, `group`, `runs`, `save` (a scene), `rule` (answers `not_built` until L92b) | per_result: untrusted when it holds a name that a device gave itself | L92a |
| `schedule` | deferred | read: `list`, `guide`, `test_gate`. internal_write: `remind`, `disable` (always allowed), `run_now` (the approved version). `test_gate` runs a script that is not yet approved without network, on recorded input, in every mode (R-120). external_effect, floor unless the automation is free: `create`, `update`, `enable` | `test_gate`: untrusted; others none | L19 |
| `finds` | deferred | read: `list`, `why`. internal_write: `act` (remind, hold, repeat, done, later, not_right, undo), only in a run that the owner is waiting for; no operation makes one, sends or drafts | per_result; private and untrusted as soon as one is named | L91b |
| `system` | deferred | Section 13.4. read: `list`, `status`, `logs`, `checkout`, `guide`. internal_write: `try` (runs a draft on the pages that this run has read, each step twice, and shows what it reports), `run_step`, `pause`, `rollback`, `remove`. external_effect unless the system is free or covered by a sheet that was signed: `propose`. Code with tests that the clock, a message, a file, a routine or another step starts. It has no network itself: the daemon asks the sites on its sheet. A model runs only by `judge`. Books are on paper only |
| `mandate` | deferred | read: `status`. internal_write: `propose`, which only stages a sheet for the owner to sign | none | L42 |
| `mail` | deferred | read: `search`, `read`, `thread`. external_effect: `label`, `archive`, `leave_list` (by the owner's order, else it asks, R-632) | private, untrusted | L20 |
| `sheet` | deferred | read: `describe`, `sample`, `query`, `find`. by zone: `edit`, `create`, `undo` | per_result: those of the file, as with `files` | L45a, L45b |
| `doc` | deferred | read: `read`. by zone: `edit`, `create`, `pdf` (always a new file) | per_result: those of the file, as with `files` | L45a, L45b |
| `file_job` | deferred | read: `status`. internal_write: `start`, `cancel`. by zone: `save` | per_result: `private`, and those of every input | L50a |
| `own_mac` | deferred | Offered only while `WORK.open`. read: `look`. internal_write: `run`, `stop`, `take`, `skill`, `give`, `agent`, `open` without a place on the web. external_effect: `open` with a repository or hosts; `run`, `skill` and `give` where something private would newly go to a project that reaches the web; the first `agent` of a project | per_result: `untrusted`, and those of what lies in the project | L60c, L28b |
| `document` | deferred | read: `render`, `versions`, `compare`. internal_write: `start`, `write`, `set_field`, `restore`. by zone: `deliver` | per_result: those of the conversation, every source and every earlier version | L51a |
| `meeting` | deferred | read: `list`, `read`. internal_write: `start`, `stop` (the owner's Mac listens or ends; only in a run that the owner or their own work began. `start` asks the owner once when their words were heard in the open room or came while the app was closed; `stop` ends only a meeting that this talk may see, and else asks no Mac), `write_up` (each point names lines of the transcript, and the code looks whether they are there) | per_result: private, untrusted | W8 |
| `look` | deferred | read: `at` | per_result: those of the file, always `untrusted` | L48b |
| `picture` | deferred | internal_write, or external_effect that asks each time when neither the owner's own words nor their own job ask for it and something from outside was read: `make`, `change` | per_result: none; its card has those of what the chat has read and of the picture that is changed | L48c |
| `calendar` | deferred | read: `list`, `free_busy`. external_effect: `create`, `update`, `delete`, `respond` | private, untrusted | L21 |
| `earlier_assistant` | deferred | internal_write: `offer`, which only puts the card before the owner that opens the picker of the system, and only in a run that they began | none | L15 |
| `connections` | deferred | read: `state`. internal_write: `offer`, which only puts a card before the owner, in a run that they began (R-575) | per_result: those of the run; `state` tells no address of an account | L36d |
| `health_numbers` | deferred | read: `read`, the owner's steps, sleep, resting pulse and training of each day, only in Personal and only while they are switched on | per_result: private, with the source `health_days`, which only a model on a socket of this host may read (R-642) | L25e |
| `contacts` | deferred | read: `search`, `get`. internal_write: `set_audience_proposal`, `same_person` | per_result; private | L21 |
| `slack` | deferred | read: `channels`, `history`, `thread`, `search`. external_effect: `react`, `delete_own` (a message Xinu Bot posted, R-692) | private, untrusted | L22 |
| `messages` | deferred | read: `search`, `history`, `chats` | private, untrusted | L23 |
| `telegram` | deferred | read: `chats`, `history`, `search`. internal_write: `save_attachment` | private, untrusted | L37a |
| `reminders` | deferred | read: `list`. external_effect: `create`, `update` | per_result; private | L23 |
| `notes` | deferred | read: `find`, `get`, `folders`. internal_write: `choose` (asks the owner to sign which folders), `hand_over` (a `text` card with `saveIn: 'notes'`). Read by the Mac app of the owner's own Mac; no operation makes or changes a note (R-640) | per_result; private, untrusted | L91b |
| `bot_admin` | deferred | internal_write: `propose_edit`, `export` (to the workspace), `bring_over` (R-676), `set_picture` (only in work that a message of the owner began). external_effect, floor: `create` | none | L11, L27 |
| `skill_admin` | deferred | read: `list`, `show`, `learned`. internal_write: `propose` (with `from`: where a text from outside was read), `learn` (R-676) | none | L27 |
| `wish` | deferred | read: `list`: what the bot's own conversations in this space asked for and no tool can do yet | none | L87 |
| `computer` | deferred | The programs in the bot's own Mac (R-681); an owner's own Mac (`desktop.*`, L29) has no operation yet. read: `see`, `programs`, `stop` (ends only the run's own lease). internal_write, or external_effect by program: `open`, for a program through which the Mac itself is changed. internal_write, or external_effect by step: `act`, for a step that sends, pays, deletes for good, signs in or agrees, which says so in its field for that. read, or internal_write by call: `files`, which lists the one folder or brings a file in or out | per_result; private, untrusted | L60b |
| `other_mac` | deferred | Another Mac of the owner's, for a piece of work (R-730). read: `macs`, `see`, `programs`, `stop` (gives the Mac back). external_effect, or internal_write by call: `lend`, for just what the owner has let go in this run: the same Mac, program or screen, folder and `work`. internal_write, or external_effect by program: `open`. internal_write, or external_effect by step: `act`, as with `computer`. internal_write: `run`. read, or internal_write by call: `job`, which reads on or stops a command | per_result; private, untrusted | L30 |
| `mcp:<server>:<tool>` | deferred | as set by the owner for each tool; `external_effect` until set; its arguments can be a disclosure | untrusted; private as set by the owner | L28 |

`draft_message.draft` takes `intent`: `review` (the card waits for the owner) or `send_if_allowed` (R-018), with which
the engine sends without asking when policy allows it or a grant covers that exact kind of send (rule 31 of L13b). So a
message goes without the owner's Send in two cases: a permission that they signed covers it, or the mode of the bot is
`run_everything`, which needs no permission. Full access by itself sends none (R-164, L42d). The sheets keep these three
apart, and a test holds their words against what goes out (CHANGES 1404). Sends never have their own tool. A message to
another person exists only as a draft, and its send is the action `tool: draft_message`, `operation: send`. The note
with which a run hears what came of a send names the draft and says whether it has gone out. A rewrite
carries `replaces: {draftId, rev}` and is dropped when the draft has moved (R-112). A rental request carries the
tracker's `desk` key and requires `review`. Saving the draft and its card completes that request in the same
transaction. In a chat that a tap on "Draft a reply" opened, `send_if_allowed` behaves as
`review`, and a recipient or place outside that conversation that the owner has not named answers `invalid_argument`
(`recipients`); `draft_message.conversation` returns the `people` in it.

**Registered floors** (R-104). Each lane states its floors in code with `registerFloor` (section 7):

| Lane | Tool and operation | Floor |
|---|---|---|
| L23 | `draft_message.send` from `apple_messages` | every text (R-668). With R-734 enabled, one signed order covers only the work and limits that it names. |
| L37a | `draft_message.send` from `telegram` | every send, always |
| L13b | `draft_message.send` | a group text, always; a new mail to more than one person; a reply whose recipients differ from its thread's; an unattended send to a handle the owner has never written to, even when it wrote first |
| L21 | `calendar` | `respond`, always. `create`, `update` and `delete` with attendees or in a calendar that others see, until a standing permission names them. A whole series, also a new one and an event that becomes one, more than 20 events at once, what cannot be brought back, a booked room and a hidden text for somebody new, always (R-608) |
| L30 | `other_mac.lend` | every new loan, always, in every mode. What this run had a yes for is no new loan |

A reply to exactly the known people of its thread follows the mode and the grants.

Text that leaves through any other sink (typed into a page, any argument to an MCP server or to an account of another
space) is a disclosure when the context is both `private` and `untrusted`; in a context that is only `private` it is
allowed and logged, unless a permission stands for it that does not cover private information. The body of a send is
one when the context is `untrusted` and `privateSources` holds anything but the destination conversation (R-023).

- `task.handoff` takes `forwardMessageId`: a hand-off that carries only the owner's own message, copied by code, is not
  a crossing between spaces. Anything the bot adds is, and asks (R-040).
- `tracker.query` on `company-metrics` returns only `approved` rows unless `includeDraft` is set, and then says so. An
  approved row with its `as_of` carries `quote`, the words for a message: "3.9 EUR m, as of 30 November 2026".
- `schedule.disable` from an `untrusted` context also raises a `notice` card with undo (R-026).
- On a channel the capability table marks `host_locked`, `send_if_allowed` makes a draft card with the compose action
  for both apps. Nothing is dispatched and no grant use is counted (R-028). For Messages, the owner can sign the draft
  while the Mac is locked. It waits for unlock until the approval expires (R-668). A hand-off that the Messages store confirms
  is recorded in `contacts_sent` as `read_back`; "I sent it" records it as `submitted`, reported by the owner (R-108).
- A `shell` command that runs untrusted code needs `environment: container` and answers `unsupported` until lane L31
  exists. A package the bot has not used before asks, naming package, version and source, and then runs in the
  workspace. Imported code runs only in the container tier, with one exception: a local MCP server the owner installed
  and approved, pinned by digest, runs in the workspace sandbox behind the proxy with only its own secrets, and a
  changed digest disables it (R-005, R-067).
- The approval of a first post to a Slack conversation also sets that conversation to `write`, and says so (R-123).
- A search refused for a site account is reported and never repeated in public. The last search try is kept for
  `browser` (R-121).
- `calendar` answers a `notYet` row of kind `no_route` for attendees and `respond` on a calendar over DAV (R-520).

## 7. Interfaces (TypeScript, in `daemon/src`)

```ts
// shared types
type Labels = { spaces: string[]; private: boolean; untrusted: boolean; privateSources: string[] };
type DataFlags = { readsPrivate: boolean; returnsUntrusted: boolean };
type Subject =                                                               // R-027
  | { kind: 'contact'; account: string; handle: string }
  // Slack, a group chat, or a mail thread; for mail, recipients is the exact set of the thread (R-106)
  | { kind: 'conversation'; account: string; conversation: string; recipients?: string[] }
  | { kind: 'site'; origin: string } | { kind: 'folder'; folderId: string }  // a row of the folders table
  | { kind: 'command'; prefix: string[] } | { kind: 'account'; account: string }
  | { kind: 'app'; bundleId: string; nodeId: string }                        // nodeId: 'host' or a device id
  | { kind: 'job'; bot: string; name: string } | { kind: 'packages'; digest: string }   // job: an automation or a system
  // readers: whoever sees it beside the owner. It fits only while nobody more does (R-608)
  | { kind: 'calendar'; account: string; calendar: string; name: string;
      audience: 'only_owner' | 'shared' | 'unknown'; readers: string[] }
  | { kind: 'recipients'; account: string; handles: string[] } | { kind: 'errand'; digest: string }   // the exact set
  // Classes, only for a term of a mandate: at most 200 handles
  | { kind: 'people'; account: string; handles: string[] } | { kind: 'domain'; account: string; domain: string }
  // contacts_group: a group of the owner's own address book. Whoever joins later is reached once the owner was told (R-630)
  | { kind: 'contacts_group'; account: string; group: string } | { kind: 'wrote_first'; account: string };
type Attachment = { name: string; sha256: string; size?: number;            // size in bytes, signed with the rest (entry 346)
  xPicture?: { description: string; madeWithAi: boolean } };                 // for each picture on X, also signed (entry 1428)
type MailRef = { account: string; threadId: string; messageId: string };     // the service's ids are unique per account
type ThreadRef = ({ channel: 'mail' } & MailRef)                             // what a reply answers, R-138
  | { channel: 'slack'; account: string; conversation: string; threadTs?: string; ts: string }
  | { channel: 'text'; account: string; chat: string; messageId: string }
  | { channel: 'x'; account: string; postId: string; as?: 'correction' };      // an answer, or a correction of an own post
type SendTarget =                                                            // R-018
  // from: the address and the name that readers see, as the service says them; no mail goes without it (R-627)
  | { channel: 'mail'; account: string; from?: { address: string; name?: string };
      to: string[]; cc: string[]; bcc: string[]; subject: string;
      replyTo?: { threadId: string; messageId: string }; attachments: Attachment[] }
  // audienceDigest covers the conversation's name, members, guests, outside organisations and archive state (R-105)
  | { channel: 'slack'; account: string; conversation: string; threadTs?: string; audienceDigest: string;
      attachments: Attachment[] }
  // 'text' also serves Telegram (L37a); membersDigest then covers chat, title, other person and the connection's id
  | { channel: 'text'; account: string; chat: string; participants: string[]; membersDigest: string;
      attachments: Attachment[] }
  // One post (section 13.27). edits: the version that the owner saw. follows: the action before it in a series.
  | { channel: 'x'; account: string; replyTo?: { postId: string; author: string }; edits?: string; follows?: string;
      byHand?: { follow?: string; like?: string }; attachments: Attachment[] };
type CodeMatch = { space: string; account: string; source: string; sender: string; notBefore: number };   // R-064
// source: the account named as the code source, granted apart. The next two are targets of other operations (R-105).
// label, host, signedInAs: what the owner knows the server by. listed: its row has an `entry` of our list; no name says so.
type McpTarget = { account: string; server: string; issuer: string; resource: string; tool: string;
  toolDigest: string; label: string; host: string; signedInAs?: string; listed?: true };
type DesktopCommit = { app: string; nodeId: string; account?: string; recipients: string[]; text?: string;
  attachments: string[]; deletes: string[]; control: string };
type DesktopDestination = { channel: 'desktop'; app: string; account?: string; recipients: string[] };   // R-138
// Every signed body states its kind, and a verifier refuses a kind it did not expect.
// Signed permissions, R-016. body is the canonical JSON of an ApprovalBody or a GrantBody.
type SignedAuthority = { kind: 'approval' | 'grant'; body: string; keyId: string; signature: string };
type ApprovalBody = { v: 1; kind: 'approval'; actionId: string; digest: string;
  decision: 'once' | 'task' | 'always' | 'never'; expiresAt: number; epoch: number; policyVersion: number;
  deviceId: string; nonce: string; despite?: string[] };                     // earlier sends the card showed, R-102
type GrantBody = { v: 1; kind: 'grant'; grantId: string; tool: string; operation: string; subject: Subject;
  binding: number; bot: string; space: string; coversTainted: boolean; coversDisclosure: boolean;
  scope: 'standing' | 'task'; runId?: string; maxUses?: number; issuedAt: number; notAfter: number; epoch: number;
  codeSource?: string;                                   // the account a sign-in may read its code from, R-064, R-106
  mandateId?: string; covers?: Condition[]; perDay?: number; sameText?: number;        // of a term, R-154, R-156
  errand?: { digest: string; notAfter: number; submits: 0 | 1 };
  toolDigest?: string;                                   // of a tool of a server: what it was, R-539
  deviceId: string;  nonce: string };                                        // daemon: grantId; device, on signing: these, issuedAt
// On a card and in a waiting change these three are placeholders: deviceId '' and nonce '' and issuedAt 0. A body signed with them is refused.
// What actions.digest covers: SHA-256 of the canonical JSON of an ActionContent. The action id, epoch, policy version
// and expiry are bound by ApprovalBody only. For a send, target is the SendTarget and the payload is the text; for a
// form on a web page target is {kind: 'site', origin, formDigest} and the payload is the release (L46a).
type ActionContent = { v: 1; tool: string; operation: string; bot: string; space: string; machine: string;
  binding: number; target: JsonObject; payloadSha256: string };              // binding: accounts.binding, 0 without one
// The other things the approval key signs: body is the canonical JSON of an OwnerBody.
type OwnerSigned = { body: string; keyId: string; signature: string };
type OwnerBody = { v: 1; expiresAt: number; epoch: number; deviceId: string; nonce: string } & (
  | { kind: 'policy'; pendingId: string; diffDigest: string; policyVersion: number; automations?: AutomationRef[] }
  | { kind: 'limit'; limit: string; runId?: string; ceilingMicro: number }
  | { kind: 'proposal'; proposalId: string; diffDigest: string; confirmReplace: boolean; automations?: AutomationRef[] }
  | { kind: 'automation'; purpose: 'enable' | 'restore'; items: AutomationRef[] }      // each digest named, R-120, R-132
  | { kind: 'purge'; refs: string[] } | { kind: 'resume'; only?: 'restart' } | { kind: 'house_remove' }
  | { kind: 'house_no_heat'; part: PartId; name: string }
  | { kind: 'house_act'; part: PartId; name: string; ability: string; value: Json; at: number }   // one act, 30 seconds; R-477
  | { kind: 'house_choice'; part: PartId; name: string; choice?: 'always' | 'ask'; min?: number; max?: number }   // R-478
  | { kind: 'house_camera'; part: PartId; name: string; on: boolean }         // the picture, for the owner's look and a bot's; R-639, R-726
  | { kind: 'house_camera_sound'; part: PartId; name: string; on: boolean }   // its sound, a sheet of its own
  | { kind: 'house_network'; mark: string; at: number; passing?: boolean }    // this network is their home; passing: until the connection breaks; R-464, R-628
  | { kind: 'takeover'; computer: ComputerId; takeId: string; gen: number; resumeHash: string; force: boolean;
      scope: 'full' | 'challenge'; record: boolean }        // control of a bot's computer, used once; R-199, R-500
  | { kind: 'export'; space: string; recipients: { key: string; recovery?: string } }   // this space, for these locks
  | { kind: 'health_kinds'; revision: number; kinds: HealthKind[]; from?: string }  // what is read of Apple Health; R-642
  | { kind: 'plan_leave'; account: string; turnsPerDay: number;
      work: { kind: 'all' } | { kind: 'automation'; bot: string; slug: string } }   // a plan for work in the background; R-637, R-718
  | { kind: 'link_relay'; url?: string; billDay?: number }      // the owner's own relay, or none; R-353, point 4
  | { kind: 'owner_place' }                                       // the phone that signs may say roughly where it is; R-589
  | { kind: 'folder'; folderId: string; path: string; access: 'read' | 'write'; space: string;
      copiedBy?: string; editsCopied?: boolean;  // the service found to copy it, and the owner's yes to edits all the same
      index?: boolean }                          // false: nothing in it goes into the search; missing: it may
  | { kind: 'resolve'; actionId: string; outcome: 'confirmed' | 'failed' }
  | { kind: 'release'; version: string; commit: string; digest: string }   // one for each release; the helper checks it, R-263
  | { kind: 'site_fill'; account: string; address: string; attempt: string; token: string; keep: boolean }  // R-619
  | { kind: 'code_source'; account: string; source: string; sender: string }   // R-492; it holds until “Stop”
  | { kind: 'rollback'; version: string; dataFrom?: number }   // back to the kept build; dataFrom: what is lost, as shown
  | { kind: 'device'; offerId: string; offerIssuedAt: number; offerExpiresAt: number; name: string;
      deviceKind: 'mac' | 'phone'; signPub: string; approvePub?: string; link?: OfferedLink; hostInstalled: boolean }
  // the vault, R-316 and R-317; deviceId above is the device that signs, forDevice the one that is let in
  | { kind: 'vault_setup'; ownerPub: string; wraps: OwnerKeyWrap[] }
  | { kind: 'vault_choice'; item: string; version: number; count: number; choice: 'always' | 'ask' | 'never'; places: VaultPlace[];
      everyBot: boolean; bots: string[]; limit?: CardLimit; hostWrap?: string }        // hostWrap only with 'always'
  | { kind: 'vault_device'; ownerPub: string; forDevice: string; vaultPub: string; wrap: string; proof: string }
  | { kind: 'vault_rekey'; former: string; ownerPub: string; wraps: OwnerKeyWrap[]; items: number; digest: string }
  | { kind: 'mandate'; pendingId: string; mandateId: string; version: number; baseRevision: number; bot: string;
      space: string; everyday: boolean; purpose: string; purposeBy: 'owner' | 'bot'; source?: string;
      grants: string[];                               // the digests of all terms of the resulting sheet, in order: 1 to 40
      reach: { uses: Use[]; packages?: string; reads: string[]; writes: string[]; tools: string[]; forms: string[];
        diskMb: number };                             // 64 entries a list
      balance: { modelDayMicro: number; modelMonthMicro: number };   // 0 and 0 in the everyday one, which has no amount
      report: 'each' | 'brief' | 'weekly' | 'failures'; awayDays: number; notAfter: number });
type OwnerKeyWrap = { deviceId: string; vaultPub: string; wrap: string; proof: string };    // the owner's private half for that key
type VaultPlace = { kind: 'site'; origin: string; loginUrl?: string } | { kind: 'person'; account: string; handle: string }
  | { kind: 'service'; origin: string; field: string } | { kind: 'command'; prefix: string[] }
  | { kind: 'document'; name: string } | { kind: 'reader'; provider: string; name: string };   // R-728
// What a term may cover, R-154.
type Condition = 'automation' | 'package' | 'first_contact' | 'several_people' | 'group' | 'invitation' | 'text'
  | 'same_text' | 'desktop_commit' | 'bulk_trash' | 'bulk_move' | 'errand' | 'new_bot' | 'shared_calendar';
type Use = { name: string; origin: string; operation: { method: 'GET'; pathPrefix: string };
  credential?: { secret: string; place: string } };    // one line of a sheet's reach
type MandateSelection = { pendingId: string; sheet: OwnerSigned; terms: SignedAuthority[]; access?: OwnerSigned };
type AutomationRef = { bot: string; slug: string; version: number; digest: string };   // digest: bindings included
// A new device shows this as a QR code, with 32 random bytes (secret) that never leave the two screens (SEC-158).
// proof is a signature by signPub over the other fields, the two times included (R-111).
// hostTag = HMAC-SHA256(secret, canonicalJSON({ daemonKeyHash, offerId })).
// proto/vectors/signing-v1.json has a case for the `device` body.
type PairingOffer = { v: 1; offerId: string; name: string; kind: 'phone' | 'mac'; signPub: string; approvePub?: string; link?: OfferedLink;
  hostInstalled: boolean; issuedAt: number; expiresAt: number; proof: string };
// Signed by the daemon's identity key when a ledger line is written, R-043. id is a tombstone, device or key id; refs
// are purged ids or key ids. Clients keep the entry and bring it back after a restore.
type ProofBody = { v: 1; kind: 'purge' | 'device' | 'key'; id: string; refs: string[] };
type Proof = { keyId: string; sig: string };   type ClientEntry = Omit<ProofBody, 'v'> & { proof: Proof };
type MissedEntry = ClientEntry & { n: number; seqs?: number[]; reworded?: string[] };   // n: its ledger line; the rest as in purge.applied, R-133
// models/
type Capability = 'images' | 'cache' | 'native_search' | 'reasoning';        // R-074; one not listed is unsupported
interface ModelInfo { provider: string; model: string; contextTokens: number; maxOutputTokens: number;
  capabilities: Capability[]; priced: boolean;                               // every model does text, tools, streaming
  efforts?: Effort[] }                                                       // the levels it has, in rising order
type Effort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';       // a level it lacks: the nearest below
interface ModelRef { provider: string; model: string;
  profile?: string }                                    // an `accounts` row of kind `provider`; missing: the first in use
interface ToolSchema { name: string; description: string; parameters: JSONSchema;
  vendorTool?: { provider: string; type: string } }                          // vendor computer tools, desktop only
interface ModelClient {
  catalogue(): Promise<ModelInfo[]>;
  // Events: text, tool_call, usage, stop, error, and opaque, which is provider state: sent back unchanged, kept only
  // within one run on the same provider.
  // An `error` after which no entry of the chain is left carries `skipped`: one reason for each entry. A `stop` carries
  // it for those before the one that answered, when there were any.
  // Two profiles of one organisation may share the vendor's cache: no one may rely on their being apart.
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
interface Skipped { ref: ModelRef; detail: string; until?: number;           // until: when it may be asked again
  why: 'policy' | 'paused' | 'auth' | 'cooling' | 'quota' | 'limit' | 'left_out' | 'price' | 'unsupported' | 'model' |
    'too_long' | 'failed' | 'declined' }                // declined: it turned the order down (R-547). limit and left_out are for the part that orders the chain
interface ModelControl {                                // the port `modelControl`, for `daemon/src/model-control/`
  profiles(): ProfileState[];                           // state, `usable`, until, quota seen (`left`, and `of` where the
                                                        // vendor says it), own and shared credit: entered and left
  models(profile: string): ModelInfo[];                 // what this one profile offers
  choices(chain: readonly ModelRef[], policy: ContextPolicy): { ref: ModelRef; skipped?: Skipped }[];
                                                        // the chain with every profile written out; changes nothing
  health(): { component: string; state: string; detail: string }[];
  // Runs once for a request. It may reorder, leave out, and put several profiles in place of an entry without one.
  // What the chain does not cover is ignored, and each model of each profile is asked once.
  orderChain(fn: (chain: readonly ModelRef[], req: { policy: ContextPolicy; effort?: Effort }) =>
    readonly ModelRef[] | { refs: readonly ModelRef[]; skipped: readonly Skipped[] }): void;
}
interface ModelFacts {                                  // the port `modelFacts`, for `daemon/src/model-control/` (R-563)
  all(o?: { isPaused: true }): KnownKind[];             // each model of each sign-in in use: its company, family,
                                                        // strength, price, and whether a plan pays for it; or only
                                                        // those of the paused ones, so that their names are known
  standing(ref: ModelRef, space: string): Standing;     // whether an entry names it or covers it, or why not
  vendorOf(profile: string): KnownVendor | null;  vendors(): Vendor[];
  signIn(profile: string): Profile | { fault: string } | null;
  look(profile: string): Promise<void>;                 // reads its catalogue again with the key that it has now
}
// model-control/
interface ModelChoice {                                 // the port `modelChoice`; without it a bot has its set-up
  resolve(role: Role, where: { space: string; bot?: string; threadId?: string; runId?: string; messageId?: string },
    policy?: ContextPolicy): Resolved;                  // as `resolved` of GET /models/choice
  answered(ctx: RunContext, a: { role: Role; ref: ModelRef; wanted: ModelRef[]; passed: Skipped[] }): void;
                                                        // the notice, or `runs.stand_ins`, R-126
  answeredBy(a: { ref: ModelRef; passed: Skipped[]; chain: ModelRef[]; automatic?: ByAutomatic }): AnsweredBy;
                                                        // what the message keeps of who gave it, R-563
  turnedDown(t: Tx, run: Run, by: readonly ModelRef[]): void;   // one line that names them, once for a run, with the
                                                        // others to try (R-547): a tap does the order with that one
  chosenAt(r: Reader, run: Run): number;                // when the owner last chose what this run begins with; 0: never
  mayAsk(bot: string, ref: ModelRef): boolean;          // false: the bot is kept to another agent (R-736)
  isKept(bot: string): boolean;                         // and nobody may stand in for it
  isForOne(r: Reader, messageId: string, space: string): boolean;   // it says itself who is to answer it (R-736)
  isNamed(r: Reader, messageId: string, space: string): boolean;    // by a name and not by a tap: memory waits for that one
  askForWriting(t: Tx, a: { threadId: string; runId: string; bot: string; space: string }): string;
}                                                       // a card: which model may write to others instead, or the
                                                        // line that none may; its id
// runtime/
interface AgentRuntime {
  start(spec: SessionSpec): Promise<SessionHandle>;  send(input: TurnInput): AsyncIterable<RuntimeEvent>;
  steer(parts: Part[]): void;  interrupt(): void;  stop(): Promise<void>;   // on a vendor run steer is
}                                                                          // cancel and prompt again, R-068
// tools/
interface Tool {
  name: string;  description: string;  load: 'always' | 'deferred';
  localSummary?: string;                                 // at most 100 characters, written here and shown to the owner;
                                                         // the only text of an outside tool in the prefix, R-115
  isOffered?(): boolean;                                 // false: in this build it can do nothing yet, so it is in no prompt
  operations: Record<string, { schema: JSONSchema; effect: EffectOf; labels: DataFlags | 'per_result';
    reach?: 'own' | 'others';                            // the widest a call of it reaches, for the manifest of full access;
                                                         // none: `own` for a read or an internal write, else `others`
    deletes?: boolean | 'by_call';                       // whether something is gone after it, by its effect and not by its
                                                         // name; `by_call`: `facts` says it of each call. Only a read may
                                                         // leave it out: the build fails for any other (R-606, point 9)
    flush?: true; timeoutMs?: number; engineOnly?: true;                     // engineOnly: refused to the model
    waits?: true;                                        // a read whose result may have `wait`: it runs alone, and the
                                                         // wait of any other read is dropped
    idempotent?: true;                                   // only these are retried by a transport; never a send, R-102
    notYet?: string }>;                                  // it cannot be done in this build: a row of the table below
  notYet?: Record<string, Unsupported>;                  // all that it may say of what it cannot do, R-339; a result
                                                         // names a row as `notYet`, and the executor puts in its words
  run(op: string, args: unknown, ctx: ToolContext): Promise<ToolResult>;     // result carries origin and Labels
  facts?(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts>; // subject, target, account, risks;
                                                                             // required for external effects
  precheck?(op: string, action: Action): Promise<void>;  // just before an allowed action goes out; throws `superseded`, and is asked again when the policy has just become stricter, so that no card repeats what is no longer so
                                                         // when it would not be what was signed (R-633)
  lookup?(op: string, action: Action): Promise<LookedUp>;                    // read-only outcome check. LookedUp:
                                                         // 'applied', 'in_part', 'not_applied', 'unknown', or
                                                         // { state: 'applied', ref?, keep?(t) }, or
                                                         // { state: 'not_yet', until }: looked at again then (R-633)
  comesLate?: true;                                      // it may say 'not_yet', so one whose card is out is looked at
                                                         // again after a start and after a pause too
  about?: string;                                        // required with lookup, e.g. `your mail` (L03, rule 15)
  summary?(op: string, args: unknown): string;                               // progress line written by code
  forgets?: readonly string[];                           // arguments kept only while they are needed: see below
}
interface Unsupported { kind: 'not_built' | 'not_allowed' | 'needs_you' | 'no_route'; what: string; lane?: string }
type EffectOf = Effect | ((args: unknown, ctx: ToolContext) => Effect);      // decided in code
// policy/
interface Decision { answer: 'allow' | 'ask' | 'block';
  floor: boolean;                                        // true: only a signed approval of this exact action will do
  rules: { step: 1 | 2 | 3 | 4 | 5 | 6 | 7; ruleId: string }[];          // every rule that fired, R-020
  covers: ('tainted' | 'disclosure')[];                  // the switches a grant made from this ask shows, off, R-106
  earlier: string[];                                     // actions and hand-offs the duplicate check found
  grantId?: string;
  // in the order in which a card offers them: `task` stands first where "Always" does not reach (R-539)
  choices: ('once' | 'task' | 'always' | 'never' | 'deny')[] }
interface PolicyEngine {
  evaluate(p: ProposedAction): Promise<Decision>;
  requestApproval(p: ProposedAction): Promise<ApprovalOutcome>;              // for any ask, read or write
  // Synchronous, inside the dispatch transaction. Throws unless there is an allow recorded for this digest, a matching
  // grant or a valid unconsumed signed approval, under the account's present binding. For policy or a grant it runs
  // steps 1 to 7 again on the stored content and labels and counts recipients here; a stricter answer throws. For a
  // signed approval it runs steps 1 to 3; a block throws stale_policy. Both run the duplicate check (R-102, R-103).
  // `fresh` is who has access to the store, read just before the transaction. With another `access` than the owner saw, a
  // signed approval is superseded and shown again (R-269).
  verifyAndConsume(t: Tx, actionId: string, fresh?: StoreAccess): void;
}
// Called in `wire` by the lane that owns the operation. fn reads the proposed action and returns every reason to ask that
// applies, each on one of the two lists of R-154; kind null means every account. Step 4 calls all that match; one that
// throws, or names what nobody knows, counts as the signature reason `unknown` (R-104).
type Ask = { list: 'term'; condition: Condition } | { list: 'signature'; reason: SignatureReason };
function registerFloor(tool: string, operation: string, kind: AccountKind | null,
  fn: (a: ProposedAction) => readonly Ask[]): void;
// How a tool's store says who has access to it. A failure and a wait of too long are `unknown`. An `own` effect on a store
// whose tool registered none is refused by the registry test. `place` is the same place for code, where two can be called alike:
// a sheet names it by this and never by its words (R-633).
interface StoreAccess { ref: string; place?: string; access: 'only_owner' | 'shared' | 'unknown'; readers?: readonly string[]; version: string }
function registerStoreAccess(tool: string, fn: (target: JsonObject) => Promise<StoreAccess>): void;
// Who gets an effect that reaches others, from what the connector knows of the target. Called when it is judged and again
// at dispatch; any difference supersedes the action and one new card shows it (R-163). Without one, a message is judged by
// the people in its target, and anything else goes by the mode. One that throws counts as a group.
type RecipientKind = 'known' | 'wrote_first' | 'new' | 'group' | 'public' | 'site';
interface Audience { recipients: { account: string; handle: string }[]; group: boolean; public: boolean; site?: string;
  author?: { handle: string; verified: boolean } }                            // of the message answered, by its envelope
function registerAudience(tool: string, operation: string, fn: (target: JsonObject) => Audience): void;
// Ports `access` and `correspondents`. `importSent`: headers only, newest first, at connect and daily; `byBot` marks a
// copy of what a bot sent unshown. Until the first import has ended (`joined`) nobody is known by it.
interface Access { on(bot: string): boolean; choice(kind: RecipientKind): 'show' | 'send'; joined(account: string): boolean }
interface Correspondents { known(account: string, binding: number, handle: string): boolean;
  importSent(t: Tx, account: string, rows: { handle: string; at: number; byBot: boolean }[]): void;
  confirm(t: Tx, account: string, handle: string): void }
// Port `accessManifest` (R-196). `covers` is one more condition of full access and decides nothing by itself. The files are
// `daemon/src/access/manifests/<digest>.json`: every one that a release shipped, unchanged, and the present one.
interface AccessManifest { current(): { digest: string; manifest: Manifest }; byDigest(d: string): Manifest | undefined;
  covers(signedDigest: string, tool: string, operation: string, reach: 'own' | 'others'): boolean;
  wordsFor(row: OnRow): string; added(fromDigest: string): OnRow[];
  sheet(rows?: readonly OnRow[]): { on: string[]; off: string[] } }
// Which facts a call of this operation must state, for every operation, also one that needs none. A missing fact counts as
// the strictest; an operation that nobody described is blocked. Each lane calls it for its own tools.
function registerFacts(tool: string, operation: string, needs: readonly ('address' | 'typed' | 'sink')[]): void;
// The handles that wrote in the thread a send answers. One function for each account kind.
function registerRepliedTo(kind: AccountKind, fn: (t: SendTarget) => Promise<string[]>): void;
// engine/
interface Effects {                                      // the only path to an external effect
  // freeze works out digest and send keys and stores nothing; insert is synchronous, stores row and payload in the caller's
  // transaction (R-140); it throws `superseded` when the account's binding or the epoch is no longer the one in `a` (R-128).
  freeze(a: NewAction): Promise<Frozen>;   insert(t: Tx, f: Frozen): Action;
  propose(a: NewAction): Promise<Action>;                // both, in a transaction of its own
  // R-013. One transaction, which fails closed if any part fails: check the pause flag and the run's lease generation,
  // or the lease on the action (leases.kind = action) when the owner sends from a card, whatever its run is doing;
  // the undo time is over; verifyAndConsume; reserve cost; move the action to dispatched with its idempotency key;
  // insert the audit_log row;
  // append action.state. Only after the commit is fn called. A second transaction records the receipt, its audit row
  // and the usage. A result for an action already past dispatched is ignored and logged.
  dispatch(actionId: string, fn: (key: string) => Promise<Receipt>): Promise<Action>;
  reconcile(actionId: string): Promise<Action>;          // looks the outcome up; never sends again
}
interface Receipt { level: 'submitted' | 'read_back'; ref: JsonObject; at: number }
type Gen = { run: number } | { actionLease: string } | null;   // the lease behind the transition, if any
interface ActionStates {                                 // the only writer of actions.state, one method per transition
  approve(t: Tx, id: string, by: 'policy' | `grant:${string}` | `approval:${string}`, gen: Gen): void;
  refuse(t: Tx, id: string, reason: string, gen: Gen): void;                 // from proposed
  expire(t: Tx, id: string): void;                                           // from proposed or approved
  supersede(t: Tx, id: string, reason: string): void;                        // from proposed or approved
  dispatch(t: Tx, id: string, key: string, gen: NonNullable<Gen>): void;                  // from approved
  confirm(t: Tx, id: string, r: Receipt, gen: Gen): void;                    // from dispatched, as are the next two
  unconfirm(t: Tx, id: string, reason: string, gen: Gen): void;
  fail(t: Tx, id: string, reason: string, gen: Gen): void;
  resolve(t: Tx, id: string, to: 'confirmed' | 'failed', by: 'lookup' | 'owner'): void;   // from unconfirmed
}
function registerSystemJob(name: string, schedule: string, fn: () => Promise<void>): void;   // L03; L19a adopts it
// Runs that other runs begin (L14, CHANGES 466 to 469 and 697). `runs.link` says how one came: `consult`, `spawn` and `handoff`,
// or `result` and `report`, the news of a child or a task that ended when nobody was at work in the thread. The first two
// are below their parent: they share its root and its money and end with it. A hand-off has a root of its own.
interface LinkedRunsPort {                               // port `linkedRuns`; NewLinkedRun is written by code alone
  begin(t: Tx, n: NewLinkedRun): string;                 // one step begins at most one run, by a unique index
  left(r: Reader, runId: string): number;                // the root's limit, less what is spent and still promised
  tell(t: Tx, runId: string, input: InputEvent): void;   // `child`, `task` or `peer`: an input, or a run of its own
  answerLater(t: Tx, runId: string): void;               // the call goes on; the end comes as an input
  cancelIn(t: Tx, runId: string, by: string): void;      // the run and all below it, in the caller's transaction
  cancelTree(rootId: string, by: string): Promise<{ runs: number }> }          // within 2 seconds
function setLinkHooks(h: { starts(t: Tx, run: Run): string | null; ended(t: Tx, run: Run): void;
  works(t: Tx, run: Run): boolean;                       // its bot is at work, in its space; else no news wakes it
  wordWaits(t: Tx, run: Run): void;                      // a word waits behind a `report`: shows it in the thread
  stopped(t: Tx, threadId: string): void }): void;       // after "stop": tells what goes on (R-524)
function wasStopped(r: { state; reason }): boolean;      // engine/links.ts: the one rule for "the owner stopped this"
function hearsOwner(run: { link? }): boolean;            // all but a `report`: it leaves the owner's words to the next run
function answerNow(t: Tx, card: CardRecord): void;       // engine/word-waits.ts: that `report` ends after its present act
// A `report` that waits for the owner reads what they write, and is a `result` from then on: depth 0, like any answer.
// An end that throws sets its run aside as `failed` (`broken`) and tells its thread, also in recovery.
// EngineControl.underWay(runId): the run is active, or has ended and left something at work.
// What a step begins and its result are one transaction: `ToolContext.commit(fn: (t: Tx) => ToolResult)`, at most once a
// call; one that is over writes nothing (`timeout`). `approved` is there for each action that was allowed one by one.
// LabelStore.inherit(t, thread, from): a new thread begins with the marks of the one that it came from.
// port `pickModels`(role, { bot, space, threadId }): the models a run would have, asked before it is begun.
// port `judging`: `look(a: HeldAnswer)`: what an answer is that may turn the order down (R-547). For every runtime.
// A plan's runtime ends a turn that was turned down with `details.reason: 'declined'`, and the run goes on natively.
// runtime/  What a run that another one began is asked, what an input tells of given work, and the line of rule 41.
function registerLinkedInput(l: LinkedInput): void;      // also what the bot of a talk is told of a guest (W44)
// A guest is a `consult` that a message of the owner has begun with @name: `store/guests.ts` knows it by `link_step`. Its
// parent is the run that read that message and has ended. `MessageRecord.guest` is read from the run, for `peer` (its
// words) and `system` (code: called, or why no answer comes), both in the talk and with the `runId` of the guest;
// `asked` beside it is the message that called it.
// A question beside the work (1048) is such a run too, of the bot of the talk or of one called while that is at work:
// `NewLinkedRun.beside` makes it a root of its own. Its message carries the id of this run from the start, so the run at
// work never finds it unread. `delegation.beside(r, message)` decides it, inside the transaction of the route.
// `LinkedInput.files(r, runId)`: the files of that message which the guest gets, for this run alone (1182). `heldFile` in
// tools/files/attachments.ts asks it for whoever reads a file by its digest; of all others a guest has only those of its
// own talks (`isForeign`, 1223). `registerTurnHandler(…, { files: true })`: that handler is also asked about a message with
// files (`hasFile`); all others hear nothing of one.
// bots/delegation/  For a part that is no tool. Each call belongs to a step and gives the ToolResult of that step.
interface Delegation {                                   // port `delegation`
  consult: { facts; begin; end; answer };  handoff: { facts; run };
  spawn: { facts; begin; check; messageFacts; message; stop };   // `budgetMicro` is given here and by no model
  cancelTree(rootId: string, by: string): Promise<{ runs: number }> }
// port `taskBlock`, optional, for L89b (R-376): the plan and the owner's rules of a taught task, for a child of its run.
// null: this run follows none. It throws when it cannot tell, and then `spawn_task` is refused.
type TaskBlock = (runId: string) => string | null;
// memory/
interface Retriever { search(q: RecallQuery): Promise<RecallItem[]>; }      // one: words and vectors (R-290)
interface Embedder { embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]>; wake(): void; model: number }
// The embedder is the installation's own child on a socket in run/ (R-300); it is no provider and has no entry.
// web/   A model vendor's own search is one more SearchProvider: a small separate request that holds only the query.
//        Provider-side search never appears in the main request, so the cached prefix does not change.
interface SearchProvider { name: string; costClass: 'free' | 'paid';
  search(q: string, o: SearchOpts): Promise<SearchResult[]> }
// A page for the owner outside a run. `whole`: all of its text, for code that compares it. `select`: a CSS selector, whose
// places come back as `parts`; none there is an empty list.
port fetchPage: (space: string, url: string, by: 'owner', signal?: AbortSignal, maxAgeMs?: number,
  how?: { whole?: true; select?: string }) => Promise<FetchItem>;
// Installs (CHANGES 362, 423 and 1122; R-613). No job ever reaches a source of packages; the proxy refuses such a host in
// every credential. The daemon fetches the package. Of npm and pip; any other manager is refused before a card.
interface ApprovedPackage { manager: 'npm' | 'pip'; name: string; version: string;
  source: string;                                        // a host fixed in our code
  integrity: string;                                     // `sha256-` or `sha512-` and the digest, frozen in the action
  published: string; at?: string[] }                     // its day; of npm the folders that it goes into
interface PackageFetcher {
  // Before the card: what would come, its dependencies included. It reads the lists of the source and no package.
  // `has`: bytes from an earlier yes, which are taken again. `young`: out for less than seven days.
  resolve(wanted: Wanted[], o: { signal; runId; has; python }): Promise<{ packages: ApprovedPackage[]; young: string[] }>;
  // After the approval: takes the list out of the approved target (`downloads`), never from a command or a model. The
  // digest of each file is checked against it. One that differs fails the whole call and leaves no file behind.
  // The job gets the files read-only and installs from them, still without a way to the source.
  fetch(approved: ApprovedPackage[], folder: string, o: { signal; runId }): Promise<void>;
}
// connectors/
type AccountKind = string;   // one of the values of accounts.kind, section 2
type CanSend = 'ok' | 'host_locked' | 'permission_missing' | 'unsupported' | 'reply_window' | 'out_of_scope'
  | 'no_right' | 'copy_only'                             // copy_only: the card shows "Copy text"
  | 'switched_off'                                       // the owner has not signed that this account sends (R-627)
  | 'too_large';                                         // the service takes no mail of this size (R-627, point 10)
interface Connector {
  kind: string;  connect(account: Account): Promise<void>;
  poll(account: Account, cursor: string | null): Promise<{ items: NewItem[]; cursor: string }>;
  send?(action: Action, key: string): Promise<Receipt>;  // the frozen bytes, once; honours the key or has read-back
  readBack?(action: Action): Promise<Receipt | null>;    // only evidence of THIS action; equal text alone is null, R-131
  canSend?(target: SendTarget, text?: Uint8Array): Promise<CanSend>; // for this account, chat and moment
  liveTarget?(target: SendTarget): Promise<SendTarget>;  // read again before a send; another digest refuses it
  mayLeave?(r: Reader, action: Action): void;            // in the transaction that dispatches: throws when the owner has switched it off
  // Neither of these is ever a tool. sample reads the owner's own sent messages for voice proposals (R-051).
  // latestCode serves the credential broker only and takes the authority of the sign-in action.
  sample?(account: Account, since: number, limit: number): AsyncIterable<SampleItem>;
  latestCode?(match: CodeMatch, authority: SignedAuthority): Promise<string | null>;
}
// What GET /accounts answers for each connection (R-110). Every call, check and callback carries the generation it
// began under and is dropped when accounts.generation has changed; a refreshed token is stored while only paused. reason is a ConnectionReason, L36.
interface ConnectionView { id: string; service: string; space: string; label: string; rev: number;
  words: 'working' | 'needs_you' | 'paused' | 'not_finished' | 'removing'; reason?: string; paused: boolean;
  step?: { guide: string; n: number; of: number };
  next?: 'guide' | 'sign_in' | 'key' | 'code' | 'mac' | 'live_view' | 'signature' | 'choose' | 'resume';
  deadlines: { kind: 'choice' | 'consent' | 'code' | 'sign_in' | 'grant'; at: number }[];
  lastSync?: number; bots: string[]; can: { reads: string[]; asks: string[] }; canAdd?: string[];
  pendingId?: string;      // the change of the rules that waits for the owner's signature, a connector's (L28a)
  leadsTo?: string;        // reason 'moved': the host that the address sends on to; nothing went there
  address?: string;        // of a server that never worked, so that the owner can put it right; none when it holds a secret
  settings?: string;       // the key of its rules in GET /policy, such as mcp:tasks
  own?: ServiceView;       // what this row is, when no service of the list describes it
  parts?: { id: string; service: string; name: string; words: string; paused: boolean; reason?: string }[];
  note?: string; noteWhere?: string;                      // a word of the daemon beside the state, and the way there (entry 490)
  stays?: string }         // the service is not asked to end this access at a removal: said before the yes, with the way there (entry 802)
// browser/   one Chrome for each space, chosen from the run. 'public' is an empty context without the space's cookies;
//            an account id opens the profile, after that account's permission and identity check (R-121)
// L17: runId is null where the owner opened the tab. A reference counts only with the snapshot it came from. Tabs that a
// run holds itself do not make it wait. chooseSite gives the account of a site for this run (1340): the one that its bot
// may use; of several the one that the owner named or that this work has used, else `which`, for the bot to ask once. Where
// there is none it makes one, and looks the proof up itself: an address of the site in the owner's own words in this
// thread, or a kept login; both only in a run that their own message began, and never against their "no" to the site
// (R-531). Null when there is neither. A Snapshot has `note` when a part of the page is closed to every reader.
// A Snapshot has `refusal` ({ status: number | null }) when the site sent the browser away; its host is then over for the
// run. The class `lookup` of a control is an act that only looks something up (R-540): only then has `browser.act` a
// subject `site`, so a grant for a site covers lookups there and nothing else. `ActResult.sent` says what became of what
// a press sent. Only a lookup, and a press whose form went to another site, may end with the receipt `submitted` and the
// outcome `unverified`: any other approved press that the site did not take, or did not answer, is `unconfirmed`.
interface BrowserService {
  lease(runId: string, as: 'public' | { account: string },
    o?: { wait?: boolean; signal?: AbortSignal; space?: string }): Promise<TabLease>;
  release(leaseId: string): Promise<void>;  open(l: TabLease, url: string): Promise<Snapshot>;
  snapshot(l: TabLease, o?: { scope?: string; offset?: number }): Promise<Snapshot>;
  act(l: TabLease, snapshotId: string, a: BrowserAct): Promise<ActResult>;
  screenshot(l: TabLease, at?: RefAt): Promise<BlobRef>;  download(l: TabLease, at: RefAt): Promise<QuarantinedFile>;
  form(l: TabLease): Promise<FormFacts>;  capture(l: TabLease): Promise<BlobRef>;
  locate(l: TabLease, by: { role: string; name: string; within?: string }): Promise<RefAt[]>;
  text(l: TabLease, at: RefAt): Promise<{ text: string; labels: Labels }>;
  pin(leaseId: string, until: number, why: PinReason): void;  unpin(leaseId: string): void;
  hold(leaseId: string, why: HoldReason): Promise<{ release(): Promise<void> }>;
  holdAccount(account: string, runId: string): Promise<{ release(): Promise<void> }>;
  showChallenge(l: TabLease, o: { cardId?: string; until: number }): Promise<'solved' | 'lost' | 'expired'>;
  line(runId: string): { place: number; since: number } | null;  state(space: string): 'active' | 'grace' | 'stopped';
  registerSiteRules(fn: (runId: string, origin: string) => SiteRule | null): void;
  registerPlanned(fn: (runId: string, origin: string, text: string) => boolean): void;
  chooseSite(space: string, origin: string, by: { runId: string; another?: boolean }):
    { account: string } | { which: { account: string; label: string }[] } | null;
  clearProfile(space: string): Promise<void>;
}
// scheduler/   work that begins by itself (L19). There is one engine for it: a lane brings a job, a check or a trigger.
//              All three are registered in `wire`. Whatever needs no model is a job.
registerJob(name: string, run: (i: JobInput, params: JsonObject, signal: AbortSignal) => Promise<JobOutput>, parts?: {
  check?(params): void; effectOf?(params): 'free' | 'asks'; describe?(params): Span[];      // without effectOf it asks
  mayPropose?(params, labels: Labels): void;                       // throws before any card is made
  before?(t: Tx, o: Occurrence, params): 'fire' | 'skip' | { moveTo: number };              // in the transaction that tells
  ended?(t: Tx, o: Occurrence, params, cardId: string | null): void; onTime?: true; endsItself?: true;
  made?(r: Reader, params): Automation | null }): void;             // the one that code would make now; for `ownJobs` alone
// ownJobs: automations that only code makes, for what the owner asked for elsewhere. No signature: `made` is judged before
//          every firing (R-594, point 10). Closed list in scheduler/right.ts. `isAsked`: ends a pause, a switch and a restore.
port ownJobs: { begin(t: Tx, runner: string, params: JsonObject, o: { isAsked: boolean; bot?: string; threadId?: string }): void;
  end(t: Tx, slug: string): void; why(r: Reader, slug: string): string | null; slugs(r: Reader, runner: string): string[] };
registerGate(name: string, fn: (i: GateInput, params: JsonObject) => Promise<GateOutput>): void;
registerTrigger(kind: TriggerKind, parts: { check(trigger, a: AutomationId, at: { r: Reader; a: Automation }): void;
  arm(t: Tx, s: Stored, trigger, a: Automation): void; disarm(t: Tx, s: Stored, trigger): void;
  describe(trigger, at: { owner: string; r?: Reader }): string; firedBy: 'time' | 'owner' | 'others'; immediate?: true; keeps?: true;
  recheck?(r: Reader, id: AutomationId, a: Automation, keys: readonly string[], when: 'start' | 'delivery'): StillTrue;
  confirm?(id: AutomationId, a: Automation, keys: readonly string[], signal: AbortSignal): Promise<StillTrue> }): void;
interface StillTrue { keys: readonly string[]; events?: JsonObject[]; labels?: Labels;      // `events` in the place of the rest
  as?: Record<string, JsonObject>;                                          // by its key: an event that is not as it was
  unknown?: true }                                                          // at the start: nobody can say it now, ask again
// scheduler/triggers/   who looks for what starts one (L19b). A connection registers one source in `wire` for each kind of
//              account: message:<accounts.kind>, calendar:<accounts.kind>, registered:<name>, tracker, event:web, event:file,
//              file, bot, time, webhook:<hook>. Everything else is one engine: when to look, one transaction for state and firings, holds,
//              failures, labels, groups and circles.
registerTriggerSource(name: SourceName, source: TriggerSource): void;
interface TriggerSource { everyMinutes(w: Watch): number | null;            // null: only at nextAt and after sourceChanged
  check?(r: Reader, w: Watch): void; begin?(r: Reader, w: Watch): Json;     // begin: what was there before starts nothing
  mustBeAllowed?(r: Reader, w: Watch): void;                                // throws while the owner has not signed that it starts work
  waits?(r: Reader, w: Watch): string | null;                               // the same for the row of one that is there already
  describe?(r: Reader, trigger: Trigger): string;                           // of a registered one: when it starts something
  nextAt?(w: Watch, state: Json): number | null;                            // not after now for what `begin` gave: look at once
  poll(w: Watch, state: Json | null, signal: AbortSignal): Promise<Look>;   // outside any transaction, a minute at most
  recheck?(r: Reader, w: Watch, keys: readonly string[], when: 'start' | 'delivery'): StillTrue;   // at once, in a transaction
  confirm?(w: Watch, keys: readonly string[], signal: AbortSignal): Promise<Confirmed>;    // before the work, may ask its
                                                  // service for 30 s; throws or late: nothing starts, asked again for a day
  names?(r: Reader, w: Watch, keys: readonly string[]): string[] }          // what they are of, for a line to the owner
type Confirmed = StillTrue & { learned?: (state: Json) => Json };           // learned: what the next look has to know
// A source that is not registered now: nothing of it runs, is spent or told, and its firings go on once it is back (R-663).
// A registered source is given its connection as `source.params.account`: it holds, signs, labels and is judged by its space.
interface Watch extends AutomationId { member: number; trigger: Trigger; space: string; a: Automation }
interface Look { firings: FoundFiring[]; state: Json; more?: true }         // more: asked again at once
type FoundFiring = Parameters<Fire>[2] & { byRun?: string };                // the run of ours behind it, against circles
port sourceChanged: (name: SourceName) => void;                             // look now; also from inside a transaction
interface JobOutput { result: 'nothing' | 'report'; text?: string; card?: CardContent; cards?: CardContent[];
  state?: Json; wake?: { context: string }; labels?: Labels }      // wake: one run of a model, inside its budget
type Fire = (t: Tx, id: AutomationId, f: { key: string; event?: JsonObject; labels: Labels; dueAt?: number })
  => 'created' | 'folded' | 'repeat';                              // once for each key, in the caller's transaction
interface Automations { propose(t: Tx, a: Automation, from: Asked): Proposed; costLine(a: Automation, bot: string): CostLine;
  install(t: Tx, id: AutomationId, version: number, why: Authority): void }
// modules.ts   how the daemon is put together (R-101); one entry for each lane that adds a daemon part
interface PortMap {}                                     // each lane adds its ports by declaration merging
interface Host { clock: Clock; store: Store;             // store: from step `reconcile` on; reading it in `wire` throws
  provide<K extends keyof PortMap>(k: K, v: PortMap[K]): void;                  // in `wire` only, once for each port
  port<K extends keyof PortMap>(k: K): PortMap[K];                              // from `reconcile` on
  optional<K extends keyof PortMap>(k: K): PortMap[K] | null;
  // In `wire` only: what this module registers with another one's port. All such calls run once every module has been
  // wired and before the registries close, in array order; one for an optional port that nobody provides is dropped.
  extend<K extends keyof PortMap>(k: K, fn: (p: PortMap[K]) => void): void;
  // Resolves when each module, by name, has ended its first try in `work`: started, or switched off (R-137, R-143).
  settled(modules: string[]): Promise<Record<string, 'ready' | 'off'>>;
  // The module whose `wire` or `extend` registered this: a port, a connector (by accounts.kind), a job. null: nobody.
  moduleOf(what: 'port' | 'connector' | 'job', key: string): string | null }
interface DaemonModule { name: string; core: boolean; requires: (keyof PortMap)[];
  wire(h: Host): void;  reconcile?(h: Host): Promise<void>;                     // reconcile: core modules only
  // gen rises with every try. live() is false once a later try began or the module was switched off; a module checks it
  // before each write, so that a late answer of an old try is ignored.
  work?(h: Host, t: { gen: number; signal: AbortSignal; live(): boolean }): Promise<void>;
  stop?(deadline: number): Promise<void> }
// helper client
interface Helper { call<M extends HelperMethod>(m: M, p: Params<M>): Promise<Result<M>>; }
```

Swift, in `apps/mac`: `protocol DesktopDriver { func observe(_:) async throws -> Observation; func act(_:) async throws
-> ActResult; func stop() async }`.

What a tool names in `forgets` goes from the step of its call when that has ended, or when its run ends while it waited,
and from the step of the model that made it and the digest of a session in the night after that session is over. The
payload of an action that a card showed stays, since it is what the owner approved.

A `GrantBody` with `tool: mcp:<server>`, `operation: disclose` and the server's `account` as subject answers step 7 (c)
for every call to that server and never allows an effect by itself (R-027). Before each model request the engine checks
the labels of the whole context against the provider list of every space in them (R-029). Provider policy, disclosure
and first-contact checks run in code, never in a model.

## 8. Helper operations

JSON-RPC 2.0 over the channel L08 sets up: a socket pair inherited by the daemon, or the unix socket of its fallback.
Every operation has a typed request and result in `proto/`. No operation takes script text.

| Namespace | Operations |
|---|---|
| `system` | `health` (with `memory?`: what is free, the system's own sign and what went to swap, and `freeOutsideBytes?`: the free room of the whole start disk when the data lies there in a volume of its own, R-560; `volume?`: `open`, `locked`, `missing` or `wrong`, section 12), `session_state`, `readiness` and `power` (how the Mac is set and fed, null for what could not be read, L85b), `keep_awake`, `notify`, `file_place(path)` (who else may have the nearest folder that is there: `copiedBy?`, `shared`, `othersRead`; it reads no file), `file_find(path, words, from?, until?, who?, limit, timeoutMs)` (asks Spotlight for the files of one folder; it reads none), `file_publish(path, temporary, replaces)` (two files of one folder change places in one step, or a new one takes a free name; tags and access rules go along; a volume without such a step answers `unsupported`), `record` (its own `HostedSeen` of a hosted installation, or nothing), `level` (how short a shared host is), `operator_acts(after)`, `heavy_lock(on)` (the one turn for heavy jobs of a shared host: `held`, `taken` or `free`), `installation_report(report)` (what section 14 lets the status file say), `secret_get(name)` (allowlist), `secret_put(name, value, by?)` (from the secure form only; `by`: a device that the owner is still asked about gave it, so what is there stays, with `conflict`, and a new one is kept aside until `device_vouched`), `secret_store(name, value)` (tokens the daemon obtained or refreshed; only the names `connector.<account id>` and `mcp.<server id>`; it cannot read), `secret_delete(name)` (names of the kinds `connector.`, `mcp.`, `site.`, `provider.` and `hook.`, when the owner removes the thing they belong to; never `daemon.identity` or `backup.key`), `local_auth(purpose)` (the L08 brief lists the purposes), `pairing_cancel(pairingId)` (the daemon has ended that attempt, so its window closes), `device_vouched(deviceId)` (the owner has said that this device is theirs: until then no signature of one that came in through another device counts at Xinu Host, except on the offer of a further device; what was kept aside for it is stored now), `device_revoked(deviceId, keyIds)` (what was kept aside for it goes), `link_admit(devices, code?, offered?, gone?, off?, own?)` (the whole list of who may call over the link, and the daemon's word for each device that was revoked, 13.18; `off`, a sentence for the owner, says why nobody can get in now, and Xinu Host ends `xinu-link` until a list without it comes, 707; `offered`: the keys of new Macs whose offers are open, which are dialled and may not call), `link_dial(deviceId, keyId, owner, offer)` (the same as `device_enrol` is given, asked before it: Xinu Host checks the owner's signature and the offer, stores nothing, and dials the Mac of that offer, once and until it runs out; no other key can be named; `link` in the answer is the place of this host, and is missing when nobody was reached, R-519), `key_retired(keyId, activates?)` (`activates`: the replacement that is now in force; without it nothing gains trust, R-142), `grant_revoked(grantId)`, `device_enrol(deviceId, keyId, owner, offer)` (checks that an enrolled approval key signed the `device` body, or that the owner confirmed at Xinu Host with local authentication, before it stores the new approval key), `policy_known` (what Xinu Host remembers where the daemon cannot reach it: whether it `remembers` at all; the newest signed rule of each kind and key with its epoch, its revision, the digest of its body, whether it took the rule away and whether it was `closed` since; the folders that were closed and the refusals for good; and the grants, keys and devices that have ended), `policy_seen(kind, key, value, signed, diff?, action?, earlier?)` (checks a signed rule with its own active keys and remembers it when it is the newest: `current`, `old` or `refused`; of the kind `denial`, whose value is null, it takes one "Never" back; `earlier`: what was signed for this rule before it and may not have been told, as an epoch, a revision and the digests of the bodies), `policy_told(told)` (up to 200 of the next two kinds in one message and one step, in their order: each is a `seen` or a `closed` with the fields of `policy_seen` or `policy_closed`, and gets its own verdict), `policy_closed(kind, key, value?, earlier?)` (what was taken away without a signature: it can only close; of a refusal it takes tool, operation, bot and a digest of the subject; the body that is known never counts again, nor does anything up to `earlier` that it hears of later, and the next one that the owner signs does, also when this is told after it), `alarm_devices(devices[])` (the whole list of the phones that Xinu Host itself tells when the daemon stays down, R-562), `house_trust(deviceId, challenge)` (signed public keys and network mark key for the paired Mac, section 13.28), `network_mark` (the network this Mac stands in: `{mark, link: 'wifi' \| 'ethernet', since}`, a hash that names no network, or nothing, or `unknown` while nobody can tell; section 13.22) |
| `house` | `start(word, mark)`, `stop`: `xinu-house` begins and ends when the daemon asks for it, and at no other time. No switch. Section 13.22 |
| `near` | `start(slot, port, word, mark)`, `connect(slot, word, id, address, interface, by)`, `finish(slot, word, id)`, `stop(slot)`: one `xinu-near` for one thing at home and its one port, in one of four places (R-631), in the network `mark` alone. A build without it answers `unsupported`. No switch. Section 13.22 |
| `system.update` | `state` (what the program that puts builds in place says), `order(authority, release)`, `verify(digest)`, `install(digest)`, `back(authority)`, `again()`, `forget()`, `lay(release)`, `agree(authority)`: L86. `agree` (L70) takes the word of the owner of a hosted installation for a build that the operator puts in place, checks it and keeps its version and digest. `lay` (L95) lays a release that is only tried in `try/build/`: it is checked as one that is installed, needs no signature, and is never put in place. The helper checks the signed body against the keys it enrolled when the update is ordered, and takes nothing else as leave. `again` needs none, as it only brings back the newer build that gave way to the one that waits, and `forget` none, as it only takes an order away ("Not tonight", L95c). The order counts for its digest, for one install and 24 hours (R-542) |
| `docs` | `start(jobId, step, op, files, …)`, `status(jobId)`, `cancel(jobId)`: one step of a file job at a time, in a worker without a network that has the folder of the job and nothing else. `op`: `render`, `read`, `ocr` (the words of a picture and where they stand), `print`; `rebuild` comes with L50b. It needs no right of macOS and has no switch (L50a) |
| `cred` | `stage_begin`, `stage_put`, `stage_seal`, `release_for_fill(stageId, authority)`, `stage_keep`, `stage_drop` (section 13.12); `otp_latest(match, content, payload, authority)`, which refuses until L18b. It has no store and, like `vault`, no switch (R-493) |
| `vault` | `seal`, `seal_more`, `put_back`, `forget`, `settle`, `keys`, `setup`, `choose`, `rekey`, `let_in`, `offer`, `release`, `code`, `scrub`, `run_end`. No switch: it is on from the first start. Section 13.16 |
| `apple.messages` | `search` (`lookedBackTo`: it stopped there for the time that it took), `history`, `chats(handles?, chat?, limit, evidenceAfter?)` (the newest first; with `handles` those with exactly these people), `new_since(cursor)`, `state` (whether the list can be read, and whether a text may go out from here now), `send(content, payload, authority)`, `order(SignedTextWork)`, `end_order(orderId?, all)`, `send_ordered(signed, runId, actionId, content, payload)`, `sent(actionId, chat)` (checks the outcome again and returns `state` of `sent` with a `receipt`, `waiting`, `not_delivered` or `not_found`), `give({ use, id, chat, standIn })` (L82b: a text with one value of the vault in it; `use` is a `VaultReleaseParams` for a person, and the helper itself puts the value where the signed words have `standIn`, so it never reaches the daemon). A `submitted` receipt with `ref.unseen: true` leaves the action unconfirmed. Without a recorded message id, `sent` returns `not_found` and the action stays unconfirmed. Xinu Host keeps the action for 24 hours from hand-off if seen to leave, otherwise for eight days. It keeps only the times and the message id, when known, against the action id. It takes no grant (R-668). The three order methods (R-734) stay switched off pending audit. Only a caller providing `evidenceAfter` gets `ownerWrote` on groups and `nextRow` (start at zero, stop at zero). Host checks every ordered handoff with `daemon.text_order(orderId, bodySha256, runId, actionId)` and requires an active response. |
| `files` | `stat`, `list`, `read`, `write`, `move`, `trash`. Each place is `{folderId, relPath}`; the helper resolves it inside the folder the owner chose and refuses a path that leaves it. The model never supplies an absolute path here (R-066). The daemon holds no privacy grants, so protected folders such as Documents and Downloads are reached this way. Built in lane L23; until then the file tools answer `permission_missing` for such folders. |
| `desktop` | `observe`, `act`, `apps`, `windows`, `cursor`, `takeover_state`, `stop` |
| `media` | `convert(blob)` (a JPEG of the picture, long side at most 1,568 pixels, upright, without the place and the notes of the camera), `page(blob, page)` (the same of one page of a PDF), `hear(blob, from, most, language?, load?)` (the words of at most five minutes of a recording, with their times), `text(blob, page?)` (the words that the system recognises, with how sure it is, how much of the picture they take, and whether the careful reader has read it). Blobs in and out, never paths; no network and no switch. What comes from outside is opened in a sandbox by the tool `xinu-media`, never by Xinu Host itself; the recogniser of the system works in no such sandbox and gets only the JPEG that was drawn there. A result lies in the store as `.up-media-<digest>` until the daemon takes it over. Built in lane L48b |
| `backup` | `stat`, `list`, `put(name)`, `get(name)`, `remove(name)`, `place_back(authority, without, session)` (R-725, below): sealed files between `backup/outbox/` or an inbox and the one folder the owner chose in the host app; names are relative and checked. Built in lane L34 |
| `vm` | `precheck(space)`, `start(space, attempt, size, proxy)`, `stop(attempt, force)`, `pause(attempt)`, `rest(attempt)`, `wake(attempt, proxy?)`, `status`; for the view `subscribe(attempt, look, …)`, `want`, `keyframe`, `close(attempt, look)`, `freeze(attempt, gen, frozen)`, `input(attempt, event)`, `release_all`, `look_check`, `close_owner_items`, `note`; for the bot's own hands `sight(attempt, gen, confirm?)`, `programs(attempt, gen)`, `launch(attempt, gen, program)`, `act(attempt, gen, target?, act)`; for programs `hold(attempt, seconds)`, `work_begin(attempt, jobs, projects)`, `job_start`, `job_look(attempt, job, from, most)`, `job_say(attempt, job, data, last?)`, `job_end(attempt, job)`, `work_list(attempt, project)`, `work_get`, `work_put` (section 13.15, L60c); for its one folder `file_list`, `file_get(attempt, name, hand)`, `file_put(attempt, name, hand, bytes, sha256)`: the bot's own Mac. Section 13.15 |
| `node` | `hello`, `capabilities`, `house_mark`, `house_start`, `house_stop`, `house_say`, `house_said`, `house_ended`, `house_moved`, `file_folders`, `file_list`, `file_find`, `file_read`, `desk_lend`, `desk_end`, `desk_sight`, `desk_programs`, `desk_launch`, `desk_act`, `desk_look`, `desk_unlook`, `desk_freeze`, `desk_input`, `desk_release`, `desk_frame`, `desk_held`, `desk_over`, `shell_start`, `shell_look`, `shell_stop` (served by a paired device of role `node` over `WS /node`, and by no other one. `hello`, `house_said`, `house_ended`, `house_moved`, `desk_frame`, `desk_held` and `desk_over` are the only calls that it makes itself. Sections 13.28 and 13.29) |

**Signed operations** (R-016). `content` is the `ActionContent`, `payload` the bytes it hashes and `authority` a
`SignedAuthority`. The helper recomputes both hashes and acts only on what `content` and `payload` hold; the account,
chat and attachments come from `content.target`. It holds the approval public keys it enrolled itself.

- It keeps its own copy of the epoch, which changes only when a restore is confirmed with local authentication (R-016).
- Every signature names a key id. A retired key verifies nothing more; what it enrolled while active stays (R-111,
  R-135).
- For an approval it checks key, signature, epoch, expiry, digest, and that the approval was not used before.
- For a grant it checks key, signature, epoch, `issuedAt` against the age limit of section 11, `notAfter`, that tool,
  operation, binding and subject equal those of `content`, and uses against `maxUses`.
- For a text it reads the chat's members again and refuses when `membersDigest` differs.

`verifyAndConsume` makes the same checks first. Mail and Slack sends are verified by `xinud` only. The helper learns of
a revocation only from the daemon.

**The vault** has the namespace `vault`; its operations and names are in section 13.16. The `cred` namespace keeps the stage of one fill and loses its own store (13.12).

**Secret names.** `daemon.identity`, `push.apns`, `provider.<slug>` or, for one of several profiles,
`provider.<slug>.<account id>`, `hook.<hook>`, `connector.<account id>`,
`mcp.<server id>`, `site.<account id>.<field>`, `system.<digest>` (the key of a system for one line of `uses`, CHANGES 1947), `errands.key` (32 random bytes that the daemon makes on first use, for the digests of the forms;
never deleted by it), `backup.key` (a working key made from the recovery key, never the
recovery key itself) and `backup.incoming` (the same of a copy that comes back, R-725: `secret_get` reads and `secret_delete`
removes it, only in a hosted installation, and it takes the place of `backup.key` with the switch of the restore). Each `connector.` and `mcp.` name holds one JSON bundle (R-065). `connector.<account id>` of a
`suite` row serves every part of the suite. A bundle may hold a `registration` entry; secure-form entries arrive as
`{entry, value}` and are written under `entered`, and the rest of the bundle stays as it was. `secret_get` always
refuses `site.` names, and `secret_put` refuses `site.` and `vault.` names: only the operation that the owner signed
writes those.

**The copy of the person comes back** (R-725). `backup.place_back({ authority, without, session })` begins the restore that the owner of a
hosted installation has signed. `authority` is the `OwnerBody` of kind `restore`, step `place`. The helper's `without` lists
the plain digests of the lost files. Xinu Host checks their number, uniqueness and signed digest. It checks `backup.incoming`,
the format and the sealed manifest in `restore/incoming/<session>/copy`. It answers before it ends the daemon.
While the daemon is stopped, Xinu Host checks the manifest digest again and asks the database once more whether anybody
has used this bot. It reserves room for the return notes before moving the old data aside and switching keys.
The journal names the session and is written last. An interruption before the journal brings the old data back.
After the journal the restore continues.

**Capability table** (R-066). Each `apple.*` operation answers `unsupported`, `host_locked` or `permission_missing` from
the table that E6, L21 and L23 fill for a locked, unlocked and freshly rebooted host.

The channel is two-way. The helper calls the daemon for the things the owner does at the Mac: `daemon.status`,
`daemon.pairing_begin(link?)` (takes the host's place on the link for the QR code; returns the one-time code, the QR payload and the `pairingId` that names this one attempt),
`daemon.pairing_cancel(pairingId)` (ends that attempt alone, by code or offer; an unknown or finished id changes nothing),
`daemon.pairing_confirm(pairingId, keyId?, hostTag?)`, `daemon.pairing_offer` (an offer the chat app on this Mac showed;
returns a `pairingId` of its own, the device id and the six digits), `daemon.pairing_answer(answer)` (the signed
`PairingAnswer` of that app, which reaches no route yet; it counts by the signature of the offered key). `local_auth` for a pairing carries the `pairingId` too,
and `system.pairing_cancel(pairingId)` closes its window when the daemon ends the attempt.
Then `daemon.oauth_start`, `daemon.oauth_finish`, `daemon.pause(expectedBackAt?)`, `daemon.resume` (after local
authentication), `daemon.device_list`, `daemon.device_revoke`, `daemon.loss_list` (names of every account, key and
session to end if the host is lost, never a value), `daemon.backup_configure`, `daemon.backup_status`,
`daemon.backup_keep`, `daemon.backup_look` (the owner has turned the backups on or off at the Mac: the hourly look of the
backups is taken now), `daemon.restore_drill(set?)` (tries a whole backup, after Xinu Host has compared the key typed from
paper; how it went is in `daemon.backup_status`, whose `reason` and `testReason` say in one sentence why the last backup or
the last test failed and what to do), `daemon.backup_put_back` (files that are damaged on this Mac and
could not be put back by the daemon itself come back from the backup), `daemon.backup_let_go(files)` (the owner lets go
of the damaged files that nobody has a good copy of; `files` is the count that was shown, and another count answers
`conflict`; an attachment or a card `file` then has `lost: true`, which no caller can set), `daemon.vault_paper` (the
owner's key as the paper key opens it, sealed), `daemon.vault_opened` (Xinu Host holds the paper key, so the
device that waits is let in and what the paper alone opens is sealed for the owner), `daemon.restore_status`,
`daemon.restore_seen(epoch)` (the owner has read the report of that restore at the Mac, R-564) and
`daemon.shutdown`. `daemon.power_changed` says, with the answer of `system.power`, that the Mac was plugged in or out or that its
battery changed by 5 points or crossed 20 or 10 (L85b). Without a battery `percent` is the level of a UPS, the emptier one of two, and `source` says which of the two it is (`battery`, `ups`; R-665). Both carry `n`, the place of the reading in the order in which Xinu Host took them since it began: an older one never replaces a newer one. `daemon.network_moved(mark?, unknown?)` says within 5 seconds that this Mac stands in another network, and to each
daemon that begins in which one. `daemon.link_seen` says how it stands with each relay and what ours has sent this month, and
`daemon.link_choose` is the switch in the menu (section 13.18). For the page of the bot's own Mac there are
`daemon.mac_look(space, op, memoryMb?)`, `daemon.mac_ask(space, memoryMb?)`, `daemon.mac_make(space, memoryMb?)`, `daemon.mac_start(space)`, `daemon.mac_stop(force)`,
`daemon.installation_changed` (the level of the host or the operator's acts are others), `daemon.mac_changed` and `daemon.mac_frame(attempt, look, data, …)`, one picture of its view (section 13.15), and `daemon.secret_typed(name)` after a key of a model was typed at the Mac: it carries
the name alone, and the daemon makes the sign-in of that company or tries the new key of the one that has this name. `daemon.secret_labels` says what the owner
calls the sign-in or connection that each stored key belongs to, never a value. A call may take 10 seconds; `backup.stat`, `backup.list`, `backup.remove` and `backup.place_back` 60 seconds, `backup.put` and `backup.get` 2 hours. At pairing the helper receives the phone's whole
signed pairing body, shows the six-digit check, and stores the approval key itself after local authentication and the
new device's own answer, so the daemon cannot add a key the owner did not confirm. A replacement key is active, and the
old one retired, only when its sign-in is complete. The lane L08 brief lists the exact operations and the health
components and states.

## 9. Error codes

`unauthenticated`, `device_revoked`, `bad_signature`, `stale_epoch`, `stale_policy`, `snapshot_required`,
`pairing_pending`, `not_found`, `conflict`, `superseded`, `invalid_argument`, `ambiguous_target`, `policy_blocked`,
`needs_approval`, `approval_expired`, `approval_mismatch`, `duplicate_unresolved`, `use_search`, `out_of_budget`,
`accounting_failed`, `price_unknown`, `provider_capacity`, `provider_not_allowed`, `provider_auth`, `provider_quota`,
`context_too_long`, `provider_error`, `tool_failed`, `timeout`, `outcome_unknown`, `permission_missing`, `host_locked`, `node_offline`,
`needs_sign_in`, `challenge`, `challenge_lost`, `lease_limit`, `stale_reference`, `voice_not_qualified`, `paused`,
`disk_low`, `host_busy`, `sandbox_unavailable`, `unsupported`, `invalid_file`, `too_large`, `needs_app`, `route_unavailable`, `client_too_old`, `notice_pending`, `daemon_too_old`, `vault_unavailable`, `intake_missed`, `needs_device`,
`owner_in_control`, `stale_control`,
`house_away`, `house_no_answer`, `house_refused`, `house_not_home`, `house_too_late`, `unreachable`. A `device_revoked` answer is signed by the daemon's identity key; a
client wipes its data only on a signed one.

`client_too_old` and `daemon_too_old` carry `details: { protocol, reach }`: the daemon's range, and the version that the
older side must reach. They answer no request for good: an item of the outbox stays there and is sent after the update.
`stale_policy` means that at dispatch the current policy blocks an action the owner had approved; `ambiguous_target`,
that a name matches more than one person, account or conversation; `superseded`, that the draft was edited or a newer
action replaced it; `price_unknown`, paid work with no known price; `duplicate_unresolved`, that an earlier copy of the
send may have gone; `use_search`, that the model composed the address and must take one from a search result or ask the
owner (R-121), or that it opened the most links of one source or of the run (R-261), as its text says. `voice_not_qualified` answers a `send_if_allowed` whose draft did not pass the lint the first time or
whose voice has fewer accepted exemplars than section 11 asks: the card is still made and opens in the editor (R-051,
R-119). Of the house (L92): `house_not_home`, no confirmed home network, or another one; `house_away`, the program that speaks
to the devices does not run; `house_no_answer`, the device did not confirm; `house_refused`, the class of the act or the
owner's choice forbids it; `house_too_late`, an act came after its `until`. `unreachable`, a new Mac did not answer the host that dialled it (R-519). `needs_owner` steps on a machine carry `details.reason`; `owner_clicks` says that code could not read the window
and the owner makes the click (R-105).

## 10. Files in `home/`

| File | Format | Fields |
|---|---|---|
| `owner/PROFILE.md`, `owner/STANDING.md` | Markdown, owner text only, no sensitive facts | at most 1,500 and 1,000 characters |
| `owner/audiences.yaml` | YAML | `audiences[]` (slug, description; order breaks ties); `map[]` (space, channel, audience, voice); `defaults` (the neutral voice of each space: `work-neutral`, which ranks `business`, and `personal-neutral`, which ranks `casual`) |
| `owner/voices/<voice>/CARD.md` | Markdown with front matter | `name`, `register` (formal, business, neutral, casual, close), `features` (sentence length range, contractions, greeting and sign-off for a message that opens a thread, punctuation, `end_stop`: always, mixed or never, `capitals`: standard or lower, emoji), `banned[]`; body at most 1,500 characters |
| `owner/voices/<voice>/exemplars/<task>/*.md` | Markdown with front matter | `channel`, `audience`, `source` (owner_written, owner_approved), `date`; only what the owner accepted |
| `owner/voices/<voice>/corrections.md` | Markdown | accepted rules |
| `owner/voices/_shared/antislop.yaml` | YAML | banned phrases and constructions for every voice (written fresh), each list with its `lang`; the lists of one language are off for a draft in another |
| `spaces/<space>/SPACE.md`, `accounts.yaml`, `providers.yaml` | Markdown; YAML | accounts by id; `providers[]`, see below. A provider not listed is not used |
| `spaces/<space>/trackers/<slug>.yaml` | YAML | `fields[]`, `key[]`, `protected[]`, `views[]`, `writers[]` (bots); see below |
| `spaces/<space>/wiki/WIKI.md` | Markdown, owner text | the conventions of that space's wiki, at most 2,000 characters. The pages are rows in the database and no files (R-145) |
| `spaces/<space>/sharing.yaml` | YAML, changed by the owner only | `kinds`: for `health`, `money`, `identity`, `address` and `other_people`, `told` (the default: a sensitive thing stays with the bot that was told) or `all` (R-293). Absent means `told` for all |
| `bots/<bot>/BOT.yaml` | YAML | `name`, `look`, `spaces[]`, `primary`, `archived`, `model` (see "Models of a bot"), `mode`, `tools` (allow[], pinned[]), `voice` (conversation; `owner-chat` by default), `voices[]` (overrides: space, channel, audience, voice), `peers_readable[]`, `attention?` (`most`: `row`, `card` or `notify`; it can only lower how this bot's unasked cards arrive, R-437) |
| `bots/<bot>/SOUL.md` | Markdown | at most 2,000 characters |
| `bots/<bot>/memory/<space>/MEMORY.md` | Markdown, one for each space the bot works in; no sensitive facts | at most 2,200 characters |
| `bots/<bot>/corrections.md` | Markdown, one line each | how the owner wants this bot to work, newest last; each line names its space and source |
| `bots/<bot>/notes/*.md`, `journal/YYYY-MM-DD.md` | Markdown | a note names its `space` in front matter and is indexed; the journal is the dated observation log, each line marked with its space |
| `bots/<bot>/skills/<name>/SKILL.md` | Agent Skills | `name`, `description`; Xinu settings under `metadata` with an `xinu-` prefix |
| `bots/<bot>/automations/<slug>/automation.json` | JSON | `name`, `slug`, exactly one of `prompt`, `script`, `job` (`runner`, `params`) and `task`, `acts?` (at most 10: `tool`, `operation`, `account`, `to?`; what a prompt or a task does to others each time without a question, R-707), `why?` (a prompt with no gate says why a model each time), `script.reads?` (whole addresses that the daemon fetches), `trigger`, `gate?`, `delivery` (includes the space; `notify` is one of the values of the L19 brief, `brief` among them, which hands the result to the morning card), `brief?` (true: this automation is the morning card), `tools`, `budget`, `model`, `missed` (run_once, skip), `priority` (low, normal, high), `stopAfterResults?` (a count), `expiresAt?`, `provenance`. Its digest covers the file, its script, the bot's tools and mode, and the `binding` of each account it names. The lane L19 brief gives the full shapes. The readable run log is kept outside git under `logs/automations/` |
| `rules/rules.yaml`, `rules/grants.yaml` | YAML | a readable copy of policy; edits become pending changes |

An edit made on disk outside the app is a proposal of kind `home_edit` and takes effect when the owner accepts it
(R-031).

**Provider entry** (`providers.yaml`): `slug`, `kind` (model, search, reader), `dataClasses[]`, `trains` (`no`, `yes`,
`unknown`; `unknown` when not stated), `billing?` (`cap: enforced`, or `acceptedMicro`, the "up to about X" the owner
accepted; of a plan `plan: true`, `overage: false` and `account`, the sign-in of which the owner has seen that nothing is
paid beside it) and `models[]` of `model` and `role?` (`primary`, `writing`, `background`, as in `BOT.yaml`), `spaces[]`, and
`retention` and `region` as text for the owner, and `checkedAt`, the date the owner read the terms (SEC-110). A model or
embedding provider whose `trains` is not `no` lists the class `public` alone and receives no text of a personal or work
space, labelled `private` or not, on any path; search providers and readers follow R-023. Only the owner's signature
sets `no`. A `checkedAt` older than 12 months is a date in `GET /health` and stops nothing (R-114, R-117, R-262).
`profiles?` says for each sign-in (the id of its `accounts` row) `true` or `false`: whether this space may use it. A
sign-in of a provider belongs to the installation and to no space, whatever `accounts.space` holds. Where nothing is
said of a profile, the Personal space may use it, and any other space only once an entry signed by the owner says `true`.
`everyModel?` says for a sign-in that the entry covers every model of it, those of later too (R-563): by the id of the
`accounts` row an object with `at` (the address of the sign-in, or `plan:<program>`) and `outputUpTo` (whole dollars for a
million tokens of output). It never covers another address, a model of the class `top` or dearer than that, one that is
paid by use without a known price, nor, for anything but public data, one whose conditions differ. Such a model is named
in `models`, and `automatic: true` on its line there lets Automatic take one of the class `top`. An entry without the
field allows the models that it names and no others.
`socket?` is the whole path of the Unix socket of a model on this Mac: the only kind a space set to "This Mac only" may
use. The settings of the sign-in (`config.provider.socket`, in place of `baseUrl`, in the compatible format under `/v1`)
name the same path, or the entry does not count. The socket and its folder belong to the installation's account, the
folder is closed to all others, and no link or folder that others can change stands on the way; that is checked when the
entry is signed and at every connection, before and after it opens. A model on a port of this Mac gets `public` alone,
whatever is signed (R-273); `docs/operations/local-models.md` says so to the owner.
`chosen?` is what the owner chose for the whole space (R-148): for a role a list of `{model, profile?, place, balanced?}`,
where `place` is its position over all entries of the space, and `balanced` the share to keep free when they take turns.
An entry that is signed without `chosen` keeps that of the entry before it.

**Models of a bot** (`BOT.yaml`, `model`): `primary`, the one it talks with, and `fallback[]` behind it; `writing`,
`background` and `vision`, each one model or a list in order; `balanced?`, for a role the percent of a limit to keep
free, whose models then take turns by the room they have. A model is `<provider>/<model>`, with `#<account id>` behind
it where one sign-in is meant. A role that is left out has what is chosen for the space, then for everyone, then what the
space is set up with (R-148). `only?` keeps the bot to one sign-in, as `<account id>`, or to one model of it, as
`<provider>/<model>#<account id>`; `elsewhere?: true` lets others stand in for it, and `efficient?: true` gives small work
to a small model (R-736).

**Models of a starter bot** (`BOT.yaml`, `model`), as set at install (R-117): `primary` is the provider's middle model,
`writing` the strongest the owner has, and `background` the provider's cheapest suitable one.

**Bot recipe** (`<slug>.xinu-recipe.json`, imported through `POST /imports`): `profile`, `memory`, `skills[]`,
`automations[]`, `plugins[]`, `gettingStarted` and an optional `tools[]`. The new bot starts in `ask` mode. The tools
the recipe names ask in the ordinary way, so `task` and `always` are offered; every other external effect is blocked;
internal writes and reads follow the space (R-030).

**Voice order** (R-050): the audience chosen for this thread only; the voice pinned to the recipient; the bot's
`voices[]` override for (space, channel, audience); the space's `map[]`; the space's neutral voice. Each recipient is
resolved alone and the most formal result is used. A recipient with no confirmed audience gets the neutral voice.

**What a grant may send** (R-119). A draft whose lint passed the first time, in a voice with at least the number of
accepted exemplars in section 11, with no `claim_open`, `other_language`, `same_person`, `other_draft`, `answers_elsewhere` or `from_outside` flag, that did not
wait in the backup of a restore (`may_have_gone`). Any other draft is a card.

**Tracker file** (R-053). Field types: `text`, `number`, `date`, `datetime` (local time and IANA zone), `select`
(`options`), `money` (minor units and currency), `person` (entity id), `url`. `key[]` names the fields that identify a
row. A change to a `protected[]` field from an untrusted source is a proposal of kind `tracker_field`.
Company figures that were read in one file wait as one such proposal (CHANGES 2169): `source.document` (`key`, `name`)
says which file, `source.figures[]` holds `recordId`, `rev`, `values`, `correction` and `page?` of each, and `items[]` of
its card has a line for each, whose `id` is the row. `drop` leaves lines out. When the file is read again the same card
shows the new proposal, and the one before lapses. A single figure of a file keeps the card with fields to fill in.

| Template (R-054) | Fields | `key` | `protected` |
|---|---|---|---|
| `pipeline` | `firm`, `contact`, `stage`, `next_step`, `next_step_due`, `last_contact`, `notes` | `firm`, `contact` | `stage`, `notes` |
| `trips`, one row per segment | `trip`, `kind` (flight, hotel, car, other), `provider`, `reference`, `service` (flight number or similar), `start`, `end` (both datetime), `start_place`, `end_place`, `hours?` (text, such as the opening hours of a car desk), `status` (booked, changed, cancelled) | `provider`, `reference`, `service` | `reference` |
| `company-metrics` | `metric`, `period`, `value`, `unit`, `source`, `as_of`, `status` (draft, approved) | `metric`, `period` | `value`, `unit`, `as_of`, `status` |

`contact` is a text: a person's name as the owner's people have it, or an address. `last_contact`, `status` and `as_of` are
`owner_only`: no bot writes them unless the owner told it to in the talk (`said`, CHANGES 1798).

Code sets `last_contact` when a send to the linked person is confirmed, or from the timestamp of a mail or meeting with
them, and it needs no approval. For `trips`, a change mail that matches the reference and comes from the sender domain
of the original evidence applies at once, with evidence, undo and a digest item; any other change from outside is a
proposal. The sender's domain matches when its registrable domain is the same or is on the owner's list
`booking_domains[]` in `trips.yaml`. A change to a segment that starts within 48 hours is delivered at once. Only the
owner sets a metric to `approved`, and bots quote a figure only from an approved row, with its date; the draft keeps the
claim in `drafts.claims` (R-125).

**Trigger union for `automation.json`:** `cron` (`expr`, `tz`, `window?`; `tz` is an IANA zone or `owner`, the zone of
the phone the owner last used, R-120), `once` (`at`), `message` (`account`,
`filter`), `calendar` (`account`, `before` or `after`, `offset`), `tracker` (`space`, `collection`, `when`; it hands the
automation the current rows), `file` (`path`), `webhook` (`hook`), `event_source` (`source`, `extract`, `state`,
`filter?`, `cooldown`), `bot` (`bot`, `event`), `group` (`any[]`). A `path` is `{folderId, relPath}`; the tool `schedule`
takes the whole path from a bot and writes it so. Advancing a cursor and creating its occurrence are
one transaction (R-084).

## 11. Defaults

This table holds every default that more than one lane reads, and it is the only place those are stated (R-086). A
default that one lane alone uses is stated in that lane's brief.

| Setting | Default |
|---|---|
| Tabs per run; tabs in total, over all profiles, pop-ups included | 3; 3 (R-246). 1 in total while the owner's switch for a site is on, and while the list of advertising hosts is missing or broken, which is no error (spike E3) |
| Tab idle expiry; browser exit | 2 minutes; 2 minutes after its last use, and never while the owner looks at the live view or has taken over (R-062) |
| Restart of a browser that never rests | When it holds more than 0.5 GB with no tab open, or after 12 hours, whichever comes first; only while no run and no owner holds a lease on it. The profile, and so what is signed in, stays (spike E3) |
| Open Chrome at a time; picture scale | 1 for each installation; 1 |
| Known advertising and tracking hosts | Blocked in the installation's own proxy, from a list the installation fetches itself once a week, the last good one kept (L17, "From spike E3"); never shipped by us. A switch for each site that the owner sets when a page breaks |
| Pinned challenge tabs; lifetime | 2; up to 24 hours |
| Live-view control session | 15 minutes, renewable |
| Accounts per site per space | 1 |
| Browser memory limit before a watchdog restart | 1.2 GB, as the sum of the physical footprints of its processes, not of their resident size. Confirmed by spike E3 with advertising hosts blocked; a signed-in mail page is measured at L17's gate |
| Check of a new Chrome version | 5 seconds. Out of time: once more with 30 seconds. A wrong answer switches off at once (SEC-072) |
| Search tries; search cache, per space | 2 on each rung and 6 for the question, one of them kept for the browser; 15 minutes for news, 24 hours otherwise |
| Notice at the first paid search call | 1 a day for each provider |
| Children at a time; children in total for a root; depth; tasks handed on for a root | 3; 6, in long work over all of its legs (R-736); 1; 6 |
| Bots called into one talk at once | 2 |
| Runtime-lane sessions | 2 |
| Run limits | 50 steps, 30 for a part of the work (R-736), 3 identical calls in a row, 5 failures in a row |
| Supervisor limit | 5 starts in 10 minutes, then notify once and start it only to say what is wrong (`--rescue`), for 10, 20, 40 and then 60 minutes at a time; after each it is started as usual again (R-542) |
| Approval expiry | 5 minutes for credentials, then a notice whose one tap asks anew; none that the owner meets for what a run asks them (365 days, R-707); 60 minutes for a draft, whose clock starts at prepare; an expired one offers "Ask again" for 24 hours |
| Undo time of a send from a card | 10 seconds; the owner may set 0 to 30 (`undo_seconds`) |
| Window of the duplicate check after a confirmed send | 24 hours |
| Draft retention | 7 days from the last edit; an expired draft offers "Reopen" |
| Wait of a run on its draft (`draft_review`) | as a question with no answer: no end in a run that the owner began, 24 hours in one that began by itself |
| Hand-off to Messages | recorded by itself when the store shows the text in that chat within 10 minutes |
| Slack `delete_own` | a message Xinu Bot posted, for as long as Slack allows it (R-692) |
| Same text to several people | the fifth recipient within 24 hours is a floor prompt |
| Length of a standing grant | 30 days when the helper checks it, 90 days otherwise; one renewal card for all of them comes 7 days before |
| Sends under a grant; Tier 2 credential uses | 5 a recipient an hour and 30 a day; 4 a day |
| Approvals before a run pauses with one summary | 10 a run, 30 an hour |
| Bulk delete | above 20 items |
| Shell job | 120 seconds, 10 MB of output, 1 GB of memory, 64 processes, 1 GB written |
| A question with no answer | has no end while the work waits, whoever began it; so has the wait for a sign-in to an account (R-707) |
| Connecting a service | 3 taps on our own controls and 60 seconds, the service's page not counted; loopback ports 49391, 51873 and 60217; a `pending_identity` choice stays open 10 minutes |
| Directory of connectors | an entry recorded 180 days ago or more, with a date in the future or without one, needs both signatures; the weekly look tells the owner after three failures in a row; `clientMetadataUrl` is `DOCUMENT_ADDRESS` in `connections/client-metadata.ts` and null until the owner names an address (CHANGES 810) |
| Telegram | text kept 90 days; 20 sends a day, 3 seconds apart |
| Client outbox | 50 items; an item older than 48 hours is shown to the owner and not sent |
| Push hold while another device is active | 20 seconds; an approval is held only when that device can approve; a card seen or resolved meanwhile is not pushed |
| Sync between two open apps | within 1 second at the 95th percentile, from the daemon's acceptance, over the link |
| Unsent text | saved on the device at each change; put to the daemon 1 second after typing stops |
| Device offline limit | 30 days without a verified contact: the mirror is dropped at the next launch; keys, outbox and ledger stay |
| Mac client lock; pairing offer of a Mac | 5 minutes without input, screen lock, sleep or a switch of account; 120 seconds from `issuedAt`, single use |
| Query to a listed search provider | cut to 200 characters; from a `private` context an e-mail address, a phone number or 8 or more digits in a row is removed before it is sent, and the result says so; nothing asks (R-268) |
| Composed part of an address (sub-domain, path, query and fragment together), fetched directly or through a page reader, and text typed into a page, in a context that is `untrusted` only | at most 128 characters on an origin the owner named and 512 on it for each run; 16 on any other given origin and 512 on all of those together for each run; beyond that `use_search` for an address and one card for typed text (R-261) |
| Unchanged addresses on origins the owner did not name, with both flags, for each run with its children | 10 of one source, which is the page, mail, message or file where the address stood and not the site it leads to; 100 of all sources together. Results of our own search count only to the 100. Then `use_search`, with a text that says which limit it was (R-261) |
| Operational data (R-274) | diagnostics, the egress log among them, 7 days; detail of runs 30 days; then monthly totals |
| Age of a provider entry before a reminder | 12 months from `checkedAt`; it goes on working |
| Third-party description; local summary in the prefix | cut to 200 characters; at most 100 characters |
| Pairing code; request nonce; sockets of a revoked device | 5 minutes; 5 minutes; closed within 5 seconds |
| Spending | set by the owner at first run; no paid request is made until the daily and monthly limits exist; suggested 100 dollars a month and 2 a day unattended |
| Unattended share; budget notice; credit notice | at most 60 percent of the monthly ceiling; at 80 percent of each limit, the unattended share included; at 20 percent of the credit loaded |
| Budget offered for an automation | four times the worst first request at its model, rounded up to 5 cents; 5 runs a day |
| Output of an unattended request | 2,000 tokens |
| Tokens reserved for each byte of a request | the highest ratio seen for the model; 1.5 times the estimate until there is one |
| New session after an idle time; its digest | 30 minutes since the last request, at the owner's next message; 1,500 tokens and the last two exchanges |
| Compaction starts | at 40,000 tokens between turns, at 90,000 within a run; for a model with a window under 200,000 at 70 percent of the window when that is less (R-302) |
| Prefix budget | cap 8,775 tokens for what ships, while no run fails by it (R-690); the parts sum to 8,565: tools 3,875 (pins included), harness rules 840, owner profile and standing rules 650, bot identity and voice card 900, bot memory 550, skill index 1,500, connector index 150, space index 100. A desktop session that loads a vendor's computer tools has its own cap of 13,275 |
| Cache-share gate | 70 percent from turn 3 of a fixed ten-turn warm trace, where the provider reports it |
| Cost gates | the same trace with 20-minute gaps after turns 3 and 7: at most 1.5 times the warm one; the scripted normal day: at most 3.25 dollars at `evals/prices/normal-day.json` (`cost.gap_ratio`, `cost.day`) |
| Signature gates, sends not counted | at most 8 on a normal day in week 1 and 3 in week 6 (`prompts.week1`, `prompts.week6`, R-123) |
| Recall items; recall block | at most 10, of which up to 5 are decisions in force, open promises and preferences; 900 tokens (R-296) |
| Recall: time; nearness floor; candidates | 150 ms in all, 120 of them for the vectors, then words alone; 1 s for the vector of a bot's own search; cosine 0.40 for a row that only the vectors found (`recall.floor`); 60 by words, 100 by vectors, and the nearest 60 facts (R-290, R-294) |
| Embedder | starts on use, ends 5 minutes after its last use; killed above 400 MB resident; catch-up in batches of 64 rows under the numbers of R-168 (R-300) |
| The pass that keeps what the owner says | one call on the background model after each turn of the owner and one more at the end of a session, at most 400 output tokens; it may hold a turn for 2 seconds only when the words hold a phrase such as "remember that" (R-305) |
| Style gate (R-052) | 30 drafts, 5 for each of 6 audiences: at least 24 sendable with no style edit, at least 3 of 5 for each audience, none in the wrong register, none with an invented fact |
| Exemplars | at least 5 accepted before a grant may send in that voice; offered while a voice has fewer than 8 |
| Memory proposals | one that no recall wanted for 30 days lapses; no weekly list and no notice (R-305) |
| Wiki (R-145) | for each owner-local date at most 20 attempts at a provider and 0.10 dollars, both spaces, fail-overs and retries together; a call at most 8,000 tokens in and 1,500 out; a page at most 24 lines of 200 characters; the first scan goes back 30 days |
| Quiet hours; daily notification cap | 22:00 to 07:00; 8 |
| Results in a row that nobody opened (R-707) | nothing stops; at 10 it is asked once whether the routine is still wanted |
| A routine that fails (R-707) | after 10 failures in a row it rests for 1 hour, then twice as long each time, a day at most; it is never switched off for them |
| No model answers (R-707) | work that began by itself waits a day for one and then ends, and is told; what the owner ordered waits on |
| Automation priority | `normal`, which pauses at 90 percent of a limit; `low` pauses at 80; `high` runs to the limit |
| Group window | 60 seconds |
| Silence limit for unattended effects that no order and no signed routine of the owner stands behind (R-707) | 72 hours since the owner's last message, card answer, `seen` report or decision from a paired device |
| Quiet-host notice on the phone; notice of a date in `dates[]` | the earlier of 26 hours and 30 minutes after `nextExpectedAt`; 14 days before |
| Start; one module's `work`; its new tries; stop | 3 seconds to `serve`; 10 seconds; after 1, 5 and 30 minutes; 10 seconds |
| Storage quotas | blobs 20 GB, each browser profile 6 GB, logs 2 GB |
| Large parts beside others' work (R-560): what stays free beside one when it starts; the level `tight`; the level `short`; back to `calm` | 8 GB for a bot's Mac and a local reading model, 7 GB for the browser and the embedder; under 7 GB for 1 minute or 200 MB written to swap in 10 minutes; under 5 GB for 1 minute, 1 GB written to swap in 10 minutes or a pressure level other than normal; after 10 minutes without a sign |
| Disk beside others' work (R-560): free on the whole start disk before a bot's Mac starts, after all that its disk may still grow by; it goes under | 110 GB; 100 GB |
| A daemon that runs and does not work (R-562) | no answer to 4 questions in 2 minutes, or more than 1 GB of memory: replaced; more than 400 MB for 5 minutes: replaced when no run is at work; at most 6 times in 24 hours |
| The disk fills up (told, nothing stops) | under a tenth of the disk, 200 GB at most and 10 GiB at least; full within 5 days by the last day; under 10 GiB on the data's own volume; one notice a week (CHANGES 1416) |
| Free disk floor; workspace sweep | 5 GB, except that a question of the owner is answered while 500 MB are free, without new files or browser; 7 days after the run ends |
| Backup retention | 14 daily and 8 weekly sets; sets older than a purge go within 7 days unless the owner keeps them |
| Restore drill | within 7 days of the first real account, then every 90 days; from day 8 no further account until one drill has passed |

## 12. The data folder

`data/` is the installation's folder on its own encrypted volume, which a job of root opens when the Mac starts; Xinu Host
does not start the daemon while it is closed (R-260, R-561, SEC-290). Only where the setup made no volume is `data/` the folder
`~/Library/Application Support/XinuBot/` of the installation's account. A volume made by `scripts/home-setup.sh` (R-561) opens at
`/Library/Application Support/XinuHome/<account>/data`; where root's folder `XinuHome/<account>` exists, that place is `data/`,
also when it is closed or gone, and `vm/` lies in `mac/` beside it.

**How the volume is** is decided in one place (`DataVolume` in the helper), by the UUID on the list that the setup keeps:

| `volume` | What is so | What happens |
|---|---|---|
| `open` | The volume of the list is open at its place and belongs to the account | The daemon may start |
| `locked` | It is on this Mac and not open at its place | Xinu Host waits and looks again every 5 seconds |
| `missing` | It is not on this Mac, or the list names none | The same. Nothing begins anew in the home folder |
| `wrong` | Another volume is open there, or it does not belong to the account | The same. Nothing is written there |

The start of Xinu Host and each start of the daemon ask it, and nothing starts unless the answer is `open` or the setup made no
volume. A daemon that ended is then not started again, and the owner gets the sentence as a notice. The same answer stands in
the menu of Xinu Host while it waits, in its window Health, and in `volume` of `system.health`; the field is absent where the
setup made none. The daemon runs from an open volume only, so the row `volume` of `GET /health` says `open`. In the other three
cases no daemon answers: a phone shows that the Mac cannot be reached, and only Xinu Host on that Mac says why.

A run's workspace is the only path in it that tools may touch (R-067). `home/` is reached only through `memory`, `bot_admin`, `skill_admin` and the routes of section 4.

| Path | Holds | Mark | Tools |
|---|---|---|---|
| `xinu.db` | The database | by column, section 2 | no |
| `blobs/` | Attachments and artefacts by SHA-256 | content | no |
| `home/` | The git repository of section 10, history included | content | no |
| `workspaces/<run>/` | The run's files, temporary files and job output | content | yes, for that run only |
| `quarantine/` | Downloads, not opened or unpacked; code copies a checked file into the workspace with its labels | content | no |
| `work/file-jobs/<job>/` | The copies and pages of one file job, mode 0700, removed when it ends | content | no |
| `extensions/<id>/<digest>/` | Imported skills and plug-ins, copied and pinned by digest | metadata | no; a skill is read through `skill` |
| `ledger/revocations.jsonl` | Every purge tombstone (ids and salted digests, never content), device revocation, dropped or replaced approval key, switching off of approval on the host's Mac, deletion seen at a service, forget and undone forget (a `device` line of "This was not me" carries `notMe`, the ids of all devices of that tap, and does the whole tap again in an older copy, R-541) (kinds `purge`, `device`, `key`, `host_approval`, `service_delete`, `forget`, `forget_undone`), numbered by `n`; copied encrypted to the backup destination after each change and applied before a restored daemon accepts a connection (R-043) | metadata | no |
| `profiles/<space>/` | The agent's browser profile for one space (R-061). In it a folder for each account of a site, which goes with the account and is never handed on (1340). `profiles/.installation` names the installation they are of: after a restore they are cleared | content | no |
| `claude/logins/<account>/` | One plan sign-in's own login folder (the vendor's login state, keyed by the account). Never copied into a set, so after a restore on another Mac the owner signs in again; a way back on the same Mac leaves it as it is. It goes when the sign-in is taken away, after every turn that runs on it has ended, and at a start when its account has no row any more (L39, L86, R-563) | content | no |
| `runtimes/` | Vendor programs, their sessions (which hold conversation text) and container images | content | no |
| `vm/` | Virtual machine disk images | content | no |
| `run/` | Sockets (`web.sock`: the proxy's door for a bot's Mac, section 13.15) and the writer's lock file | metadata | no |
| `run/mac-files/` | One file at a time on its way between a bot's Mac and the daemon, removed when it is there or cut off, and `names.json`: which run laid which name into `~/Xinu` (section 13.15). Mode 0700 | content | no |
| `run/mac-work/` | The same for the folders `in` and `out` of a project there (L60c). Mode 0700, and empty at each start | content | no |
| `previous/` | The last good build of Xinu Host and, where installed on the same Mac, of the chat app, and, until its time is up, `snapshot/` from before an update; a purge deletes the snapshot at once, or when the update that still needs it is over. `aside/<id>/` is what a way back took the place of, which only the owner deletes (R-542) | content | no |
| `update/` | The journal of an update, the downloaded image until it is in place, and the working copy of the listener that waits for the owner's word (L86) | content | no |
| `try/` | A try-out: its note, `try/<id>` with the data of the copy, without a key or a login, and `try/build` for a newer build. Gone after 7 days, with an update, a restore and every purge (R-569, L95) | content | no |
| `backup/`, `restore/` | Staging files of a running backup or restore, emptied after every run and at every start; the L34 brief lists them and the journal and report among them that are `metadata` | content | no |
| `exports/` | The sealed file of an export until the device of the owner has it, at most a day, and the copy of the database that it is made from, for as long as that takes; emptied at every start and in no set | content | no |
| `backup-index.json` | Names of the blobs already stored at the destination; outside `backup/`, so that emptying it loses nothing | metadata | no |
| `desktop/act-journal.jsonl` | On each machine, in the helper's folder: action ids, digests and results of desktop acts | metadata | no |
| `house/` | What `xinu-house` keeps between two starts: which device has which id, and what the devices said of themselves; no key, which the helper holds under `house.fabric` | content | no |
| `logs/` | The log of the daemon, the egress log and readable automation run logs, kept 7 days (R-274): the job `retention` deletes a file 7 days after it was begun, and never one behind a link; on a disk that is nearly full after one day, with the rows of `cache` and what lay in `tmp/` for 6 hours (L85b, rule 23); `daemon.log` and `egress.jsonl` are cut by those who write them. `up.jsonl` is the record of being up, `{at, level}` every 30 seconds, kept 14 days and cut by its writer (L85b, rule 22) | content | no |
| `tmp/` | The temporary path of content jobs, so that nothing private lands in a system temporary folder; emptied at every start, and once a day of what nobody has touched for a day | content | no |

A backup set is the database snapshot, `home/` at the commit recorded in it, the referenced blobs and a manifest of
digests. Keys are never in it (R-044), nor are the rows of `cache` and `kept_files` and blobs that only they use (R-113). The last
verified set is never deleted without the owner's word. A set the owner keeps past a purge is marked; restoring it
applies the ledger again by id and warns that copies deleted before the purge can return.

## 13. Names that wait for their lane

Sections 1 to 12 are what `proto/` holds today, and `pnpm codegen:check` compares them with it. A lane named here adds
its rows to those sections, with its migration and its vectors, as the first step of its slice, so the check is clean
before and after. Nobody adds them earlier. From the day the slice is merged, the ruling named wins over what sections
1 to 12 said before.

### 13.1 L42, freedom inside a balance (R-153 to R-164)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L42a | facts | `ActionFacts.reach`, `.keepsEarlier`, `.store` | `own`, `others` or `money`, none meaning `others`; whether the earlier state can be put back; for a store, what its connector read when the action is judged and again just before dispatch: `ref`, `access` (`only_owner`, `shared`, `unknown`) and `version` of the access list (R-269). They count only for the operations in `free-list.ts`, never for `mcp:*` |
| L42a | types | `Condition`, `SignatureReason` | What a term may cover: `automation`, `package`, `first_contact`, `several_people`, `group`, `invitation`, `text`, `same_text`, `desktop_commit`, `bulk_trash`, `errand`, `new_bot`, `shared_calendar`. What only a signature meets: `answers_invitation`, `whole_series`, `many_events`, `no_way_back`, `hidden_text`, `hidden_people`, `books_room`, `second_one` (L21, R-608, R-633), `leaves_list` (L20c, R-632), `new_site`, `ends_login` (AM, R-713), `telegram`, `health_or_money`, `speaks_of_itself` (R-547: the text calls its writer a bot or an assistant), `always_ask`, `crossing`, `earlier_copy`, `lint_failed_twice`, `permanent_delete`, `other_people` (L13b: a reply that goes to others than its conversation has), `credential_release`, `house_guarded` (L92c, R-477), `install`, `more_authority`, `money`, `sensitive` (L14: words for another bot, R-526 and R-543), `unknown` (a rule that failed, or a name nobody knows). `registerFloor` returns every one that applies |
| L42a | rule ids | `free.<item>`, `store.shared`, `store.unknown` | `free.<item>`: an answer of step 5 for the operations of R-155 that go to a store. Their effect stays `external_effect`. The other two: the ask of one that would be free, were it known that nobody else can read its place. The card names the place |
| L42b | facts | `ActionFacts.plain`, `.starts`, `.trashes` | A document that no program runs; `itself` when something starts the file unasked, `later` when somebody has to; how many things go to the Trash or out of their place. With full access an act on own files asks when `keepsEarlier` is not stated or `starts` is `itself` (R-535). The target of a move to the Trash holds `keepsEarlier`, and the act is refused when that is no longer true. `modules()` and `runProgram` take `toTrash`, which has no value of its own |
| L42 | facts | `ActionFacts.installs` | `{manager, name, version}[]`: what a command would really put in that was not here before with these digests, by the packages that it asks for. An alias stands there under the name of its target. What comes along belongs to the package that brings it, so one that was here stands there when it brings something new; the card says both (`npm left 1.0.0 with low 1.1.0`). The policy asks the port `ownerOrder` about it, if there is one; else the act gets its one card (`floor.install`, R-700) |
| L45c | facts | `ActionFacts.asksEachTime` | Rows go from a sheet at a service, or change places in it. It asks in every mode and with full access, and no grant answers it (rule 31). The same for a script from outside (L07 rule 18) and for a place in no folder that is open for writing (L07 rule 2) |
| L42b | labels | `Labels.ownFiles` | All text from outside in this context came from folders that the owner opened, or from a command in the workspace without network. It counts for acts on files in those folders and for nothing else (R-535) |
| L42b | types | `Condition` `bulk_move` | More than 20 things moved in one act or 100 in the owner's day, counted with the Trash |
| L42b | rule ids | `full_access.asks.not_kept`, `full_access.asks.starts`, `full_access.asks.sends`, `full_access.asks.rows` (L45c), `full_access.asks.brought` and `full_access.asks.place` (1813, 1814), `ask_first` | Why an act asks with full access; `starts`, `sends`, `rows`, `brought` and `place` hold in every mode and no grant answers them; so does `not_kept` for a mail that goes to a Trash out of which nobody can promise it back (IMAP); no order in the chat answers `not_kept`; and that "Ask first" holds in this mode |
| L42b | notice codes | `files_rescued` | Before a workspace was cleaned, files that were the owner's only copy went to the Trash |
| L14 | notice codes | `task_stuck` | A task that was handed on ended twice without a result, or its run was set aside (`broken`), so that nobody knows how much of it is done. It stays `open` and nothing begins it again by itself; the owner tells its bot to go on, or ends it |
| L14 | notice codes | `told_bot` | Another bot was told what may be something private, or something private that an order or an earlier yes let through, with `undo` and `ack` (R-543, point 6). One for each hand-off. It stands in the thread of the bot that told it and names the sentence |
| L14 | action target | `tells`, `facts` | Of `consult_bot.consult`, `spawn_task.spawn`, `.message` and `task.handoff`: the text tells that bot something sensitive, and the ids of the facts for which a yes holds from then on (R-543, point 4) |
| L14 | notice codes | `word_waits`, `run_broken` | A message of the owner waits while the end of a task is told, with `answer_now`; it is resolved when that run ends. The other: a run could not be brought to its end and was set aside, so what it did last may be missing. It keeps the reason of a stop or a restore, and `outcome_unknown`; after a stop or a restore there is no notice |
| L05 | notice codes | `connection_broke` | The connection to the model broke before the answer was complete, or the model did not answer in time, and nobody else could answer. The text says which. With `go_on`, which sends the same order again without a second message, and `ack`. It is never sent again unasked where the provider may bill it. The reason of the run is `connection_broke` or `model_silent` |
| L42a | notice codes | `files_changed`, `files_put_back` | One open notice for each conversation in which files of the owner were changed, with `undo` for the last run and `undo_all`; and how each Undo went, with the files that stayed as they are or wait, and why. `files_saved_beside`: a save of the owner got a name of its own |
| L03 | notice codes | `budget_warning` | A limit of a day or a month has come to the notice mark, with what is spent and the limit, and with the day or the month when it is not the present one: a late bill may count for January in February. Once for each limit, period and amount, as the event `budget.warning`, and not after `budget_reached`. It stays a card. The limits of one task and of one automation warn in the event only |
| L03 | notice codes | `outcome_done`, `outcome_not_done` | How a look-up ended when the run was over or waiting for the owner (L03, rule 15). One card per action with `open` and `ack`, unless the tool's own card already names the change. Only a missing or partial change merits a phone notification, subject to quiet hours and the daily cap. After the owner's own stop it stays in the inbox. |
| L42a | table | `kept_files` | Section 2 |
| L19a | count | free things | Free reminders, automations and systems a bot made by itself, 20 for each bot in the owner's day |
| L42b | | full access | Built: sections 2 (`policy_items`, `contacts_sent`), 4 (`GET /setup`) and 7. Facts of an action, set by code: `trashes` (how much it moves to the Trash), `draftHolds` (the check of the draft passed, SEC-177; missing, the message is shown), `ownVoice` (the voice of a draft whose text has nothing of a sample of it, L13b), `audience` (set by the policy engine alone). Rule ids `full_access.own`, `full_access.send.<kind>`, `full_access.show.<kind.… \| draft \| text>`. Audit kind `access` |
| L42d | policy item, route | `send.replies_per_day`; `GET /activity` | The count of R-164, 0 to 200, 20 by default, of what goes by the rules alone; what the owner signed a term for has the limits of its own. The list "Done for you". Built, with the one delayed release for every send of a bot (`daemon/src/outbound/release.ts`): the run waits the undo time and lets it go itself, so what it says of it is so |

L42c is merged: `mandates`, its routes, card, event, tool and types stand in sections 2 to 7. The limits `mandate_day` and
`mandate_month` refuse a reservation above a mandate's balance, and the generic raise of a limit does not reach them. The
grant made in Settings through `/policy/pending` is gone; the page there adds a term to a mandate.

### 13.2 L19a, reminders and code first (R-165 to R-168)

L19a is merged: the card `reminder`, the routes `/reminders`, the operations of `schedule` and the columns stand in sections
2 to 7 and 10. What is left here:

| Kind | Name | Holds |
|---|---|---|
| policy item | `reminders.store` | `xinu` or `apple` |

### 13.3 Defaults that change with them

| Default | Value | From |
|---|---|---|
| A mandate | ends after 90 days, 365 at most; a term the helper checks, 30 days; renewal card 7 days before; `awayDays` 90, from 1 to 365 (R-707); 1 to 40 terms; a term that sends to people 20 a day, any other any number; a wish that the owner put away is not asked again for 7 days, unless they speak of it; a clock is wrong when it shows a time more than an hour before the latest one; purpose 200 characters; 64 entries in a list of reach; 200 people in a list | L42c. It replaces "Length of a standing grant" |
| Free things a bot may make by itself | 20 new reminders, automations and systems for each bot in the owner's day | L19a |
| Full access | recommended at set-up; "send" for people the owner has written to, "show me first" for the other five kinds; a package pinned by digest and proved 7 days old; Sent history read for 12 months and 2,000 addresses an account; a move to the Trash of at most 20 items, 100 in the owner's day; an earlier version of a changed file kept 30 days | L42a, L42b |
| Replies inside their thread | `send.replies_per_day` 20, for the owner; the undo time of every send, 10 seconds | L42d |
| Ask gates | the days of `06-verification.md`, section 4.16 | L42. They replace "Signature gates" |
| Shortest interval of an automation | 5 minutes for code and for a model behind a check; once in 24 hours for a prompt alone | L19a |
| Reminders | text 500 characters; 200 not done for each bot; a single one is delivered up to 30 days late; snooze 10 minutes, 1 hour, tomorrow at 09:00 | L19a |
| Quiet days | a still day: 0 model requests and 0 dollars; an away day: at most 60 and 0.10 dollars | L19a |
| Jobs on a busy host | background priority, 2 worker threads; wait for the host at most 10 minutes; 2 gates or scripts and 1 step of a system at once; catch-up 2 minutes after a start, once, one at a time | L19a |
| A step of a system | 300 seconds and 1,024 MB, at most 1,800 and 4,096; 2,000 requests and 200 MB a run; a system's folder 500 MB, at most 5,000; all systems 10 GB | L41a |

### 13.4 L41, systems, pages and small apps (R-280 to R-284)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L41a | tables | `systems`, `system_versions`, `system_runs`, `system_orders`, `system_marks` | As section 2 lists them; built (CHANGES 1277). Versions and runs have tables of their own, as both hold the owner's words |
| L41a | routes | `/systems` | `GET /systems`; `GET /systems/{bot}/{slug}`; `POST /systems/{bot}/{slug}/state` (`pause`, `resume`, `stop`, `rollback`, `remove`, `restore`; device only); `POST /systems/{bot}/{slug}/steps/{step}/run` |
| L41a | event | `system.changed` | bot, slug, version, digest, state, health |
| L41a | tool | `system` | deferred. read: `list`, `status`, `logs`, `checkout`, `guide`. internal_write: `try` (does every check and keeps the draft by its digest), `run_step`, `pause`, `rollback`, `remove`, and `propose` for a system that is free or covered by an earlier sheet. external_effect with the condition `automation`: `propose` otherwise. `propose` resolves packages itself, so there is no `resolve` |
| L41a | files, paths | `bots/<bot>/systems/<slug>/`; `workspaces/.systems/` | `system.json`, `src/`, `tests/`: content, and only what `systems` says is in force runs. The scratch folders of the steps at work. A step's `keep/`, `store/` and `out/` beyond its result, its pages, its pictures and its `files`, `toolchains/` are not built (CHANGES 1277). `packages.json` is written by code (CHANGES 1948) |
| L41a | job | `system` | `automation.json` with `job: { runner: 'system', params: { bot, slug, step, digest } }`, with the name `sys-<slug>-<step>`, written by code alone |
| L41a | manifest, result | `Step.tells`; `StepInput.event.files`; `StepResult.because`, `StepResult.actions`; `book.against` | The sentence of when a step reports, proved by two recorded inputs; the files of the message or file that started a step, as `untrusted` data; what met the sentence; splits and dividends for the paper book; the instrument a book is measured with (R-504, R-505) |
| L41a | manifest | `uses: [{name, origin, operation, credential?: {label, place}}]`; `feeds`; `reads: {trackers, folders}`; `writes: {trackers}`; `runtime.packages`; `Step.judge` `{prompt, tools, budget: {perRunMicro, perDayMicro}}`; triggers `job` (`step` or `feed`), `message`, `file` | All of it but the steps of a chain stands on the sheet, and a version within it asks nothing (CHANGES 1947, 1948) |
| L41a | input, result | `StepInput.trackers`, `folders`, `feeds`, `event`; `StepResult.files`, `wake` `{context}`, `rows[].tracker`; `kit/ask.mjs` with `ask` and `asks` | Copies, as they were before the step. `files` are up to 3 of text, table, JSON or PNG and go onto the card. `wake` begins one run of the bot under `judge` |
| L41a | automation | `delivery.feed` `{system, feed}` | The result of a routine is also handed to a system of the same bot |
| L41a | ports | `systemKeys`, `ownPlaces`, `systemHttp`; `Trackers.requireWriter`, `newChange` | The forms of keys; the folders of the owner, read only; requests that go to one site; a write that has no run |
| L41a, L24 | tracker | `writes.trackers` | The rows of a result with `tracker` go there in the transaction of the run, by the one way to write (`writeRecord`), marked as outside text where they were made from it, and never as the owner's own. Other rows stay in `system_runs`, from which `system.logs` answers |
| L43a | tracker templates | `money-accounts`, `holdings`, `holding-lots`, `money-transactions` | Private. `source`: `owner`, `file`, `connection`. A model's `upsert` passes only when every number stands in the owner's own message of the run; a system never writes them (R-507, R-592) |
| L43a, L24 | evidence | `Evidence.kind` gains `file`, `connection` | The export file a row came from; the connection and its read operation |
| L41b | table | `system_pages` | As section 2 lists it (CHANGES 1393, migration 0149) |
| L41b | routes | pages | `GET /systems/{bot}/{slug}/pages/{page}`. A form or a button of a page goes by `POST /views/{id}/act` with the digest of its version; an older one is `conflict` with `changed_since`. The page is a `View` (section 13.20). `SystemView.pages` says where each one is kept |
| L41b | manifest, step | `pages: [{name, title, step}]`; trigger `{kind: 'form', page, form}`; `StepInput.form` `{id, values, row?, at}`, `StepInput.redraw`; `out/pages/<name>.json`, `out/*.png` | `form` is the id of an action of that page. What the owner typed is data of the step and no instruction to anybody. `redraw`: a new version draws its page from what is kept, and nothing else of that run counts |
| L41b | ready view, source | `system` | Query `{system, page, digest, draft?}` for a page; `{system, step?}` for the rows that a step kept last |

### 13.5 L45 to L48 and L36c: documents, errands, finding a file, pictures (R-170 to R-183)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L12, with L45a | interface, type | `Indexer`, `DocEntry`; `RecallKind` gains `document` | `begin`, `add`, `commit`, `drop`. An entry carries labels, space and the thread of its reference. At most 500 entries, 200 KB of text and 2,000 characters an entry for a file (R-173) |
| L45a | tools | `sheet`, `doc` | deferred. read: `sheet.describe`, `.sample`, `.query`, `.find`; `doc.read` |
| L45a | table | `doc_files` | id prefix `dfl`. `place` and `name` are `content` |
| L45a | defaults | the parser | one at a time; 30 seconds, 20 of processor time, 512 MB, 1 GB of scratch; a file of 50 MB by transfer and 100 MB read in place; 2,000 parts; 400 MB unpacked; 2 million cells; 4,000 tokens a result |
| L45b | tools | `sheet.edit`, `.create`, `.undo`; `doc.edit`, `.create`, `.pdf` | an internal write in the workspace, an external effect in a folder the owner chose; a file in a folder states the reach `own` and `keepsEarlier` when it is kept and is a plain document (`policy/free-list.ts`). Until the check by hand of E20 (`WORKBOOKS_CHECKED`) a change of an existing workbook goes into a copy beside it. `doc.read` takes the part `form`. An edit on which a formula depends that calls out is never free |
| L45b | table | `doc_edits` | Section 2; id prefix `dce`. `path`, `diff`, `earlier` and `online` are `content` |
| L45b | port | `formats: Formats` | `build(file: NewFile, {isUntrusted, signal})` and `patch({name, bytes}, change: Change, signal)` give `{bytes, sha256, told}`: a new or a changed document, checked by a second process and published by nobody; `read` is that of `docText`. `patch` refuses a workbook until the check of E20, as whoever takes the bytes could write them over the file. For L50a and L51a |
| L45b | interface | `ChangedSpan`, `patchWorkbook` | The change manifest, and the literal patch that spike E20 chose for `Preserver` |
| L45b | helper | `files.swap` | Exchanges two paths of one volume in one step, or answers `unsupported`; it never deletes. Built by L42a as `system.file_publish` for two files of one folder. `KeptFiles.replace` takes `looksTwice`, the second look of L45 rule 20, and answers `written`, `crossed` or `unseen` |
| L45c | tool | `sheet.edit` online, with `append` and `structure` | external_effect; the reach is what the connector read (R-269) |
| L36c | interface, port `cloudFiles` | `CloudFiles` | One for both suites: `search(a, {words, kinds?, from?, to?, who?}, limit, signal?)`, `meta(a, fileId, signal?)`, `access(a, fileId, signal?)`, `download(a, fileId, {runId, maxBytes, signal?})`, `keep(a, fileId, {maxBytes, signal?})` (into the stored files, after a tap; a document, slides or a drawing of Google as a PDF, a sheet not at all). `a` is `{id, space}`: the row of the part "Files" and the space of the bot. Read only. A search needs a word; `kinds` are media types or the beginning of one with its stroke; `from` and `to` are days or moments with their zone |
| L36c | account kind; descriptors | `files`; `google_files`, `microsoft_files` | Migration 0038. The suites `google` and `microsoft` and their guides come from `bringSuites(ask)` in `connections/suites/bring.ts`. Each module with a part of them calls it in `wire` (mail and files now, L21 next); the first registers them and the others find them there |
| L36c | methods | `Connections.turn(accountId, signal)`, `quiet(accountId, ms)` | The queue of a sign-in, 60 requests a minute over all its parts: a connector waits for its turn before each request, and says when the service wants to be left alone |
| L36c | field | `PlacedFrom.labels?`, beside `quarantine` | What is known of where a download came from. It is untrusted, whatever they say |
| L20a | interface | `MailConnector.attachments`, `.attachment` | Message and attachment ids, name, kind, size, date, sender, subject and to whom. It reads no body. A way to a mailbox gives them with `MailBackend.files(c, q, limit)` and `filed(c, id)` |
| L24 | interface, field | `Answers`; `owner_only` on a template | `find`, `paired`, `value`, `learn`, `pair`. A column listed in `owner_only` is set by the owner alone (R-177). `Evidence.kind` gains `owner` and `errand` |
| L17 | type, operations | `FormFacts`; `form`, `capture`, `showChallenge` | Fields with their frame's origin and standard word, controls with their class, `payment`, the form's last request. `ControlClass` is unchanged; `book` and `reserve` are a write on the proof of R-159 |
| L46a | tool | `errand` | deferred, `returns_untrusted`. `open` takes `from?`, the row of a comparison that the owner tapped or named (R-502); refused inside a task's lookup. read: `open`, `status`. internal_write: `plan`, `ask`, `close`. external_effect with the condition `errand`: `fill`, `operate`, `step`, `submit` |
| L46a | tables | `errands`, `errand_lines`, `errand_releases` | id prefix `ern`. `address`, `purpose`, `for`, a line's `label` and `value` are `content` |
| L46a | card | `errand` | made by the engine; body `{errandId, step, record, gaps, releases, outcome?, proof?, earlier}`. The steps `sign_in` and `view` take the place of `live`, and the action `open_computer` that of `open_live_view` (R-499). The record at one revision is what the term of section 13.1 names by digest. `record.carries.buttons` has the one button of each page: `page`, `label`, `to?`, `sends?` |
| L46a | route | `GET /errands` | The list "What I sent", by space |
| L46a | send target | `{kind: 'site', origin, formDigest}`; intent `errand:<id>:<n>` | One for each release; the final press is `errand:<id>:final` |
| L46a | defaults | an errand | 0.50 dollars of model use and 24 hours on its record; 20 pages; 2 pinned pages at once; a follow-up 14 days after the press; "Send again" inside 180 days |
| L47a | tool | `find_file` | deferred. read: `search(query, for?)`, at most 3 for a request; with `for` (`work` or a draft with its `rev`) the run waits for the tap, without it code brings the file into the chat. `hand_over` takes a `pickId` and nothing else; for a file in a folder of this Mac or in an account with files it also says where the file itself lies (`original`), and of a sheet that exists at its service alone, of which there is no copy, the `source` with which `sheet` reads it there |
| L47a | table | `find_picks` | id prefix `fpk`; migration 0057. One row for a request, from its search to the hand-over. A pick lasts 10 minutes and is used once. The words, the names and the choice are `content`. `find_pending` comes with L47b |
| L47a | card | `files` | made by the tool; 3 candidates, and with `more` the next ones; owner actions `pick`, `more`, `none`, none signed. `waits`: a run waits for the tap, so it stands in the inbox. `look_when_on` comes with L47b |
| L47a | interface | `FileSource`, `registerFileSource(name, make)` | `search`, `check`, `fetch`, `pathOf?` for a place on this Mac, and `onlineOf?` for an account with files. `make` is asked at each search and gives one source for each account or folder of the space of the run: `index`, `mail:<account>`, `cloud:<account>`, `host:<folder>`. L23 and L47b add theirs in the same way |
| L47a | interface, helper | `system.file_find` | `(path, words, from?, until?, who?, limit, timeoutMs)`: one Spotlight question for a folder that the owner opened, at most 200 hits and 3 seconds. Paths, types, whether the index knows no text, and who a file came from; `covered: false` when the index does not know the folder. The answer comes within `timeoutMs` whatever the index does: `truncated` with what was found until then, or the error `timeout` (1203). It opens no file. In `system` and not in `files`, as those folders are of the daemon and need no switch |
| L47a | interface | `Folders.away(space)` | The folders that the owner opened and that are not where they were, so that a search names them |
| L47b | live event, route | `files.request`; `POST /files/answers` | `find` or `send` with a request id, to one Mac on its stream; the signed answer. A file goes up through `POST /blobs` |
| L47b | setting of a device | "Let my bots find files on this Mac" | Off by default; the chosen folders, each with its space; signed, and gone when the device is revoked |
| L07, with L48a | tool, card | `ask_owner.ask` gains `missing?`; `question` carries it | At most 4 of `{kind, name}`; kinds `connection`, `permission`, `file`, `fact`, `decision`, `tool`, `machine`, `refused` |
| L48a | defaults | attachments | 30 items a Send, 50 MB each, 10 uploads at a time; a picture copy of at most 2,048 pixels; an unsent message tries for 24 hours |
| L48b | tool | `look` | deferred. read: `at`, one model request under the space's provider rules |
| L48b | tables | `blob_notes`, `picture_refs`, `picture_reads` | id prefix `pic`. `text`, `taken_at`, `name` and `description` are `content`; read by reference to the blob |
| L48b | interface, helper | `Pictures`; `media.convert`, `media.text`, `media.page` | `modelCopy`, `note`, `seeing`, `attachmentNote`. Blobs in and out, never paths; a model copy of at most 1,568 pixels |
| W37 | helper | `media.hear` | `(blob, from, most, language?, load?)`: at most five minutes of a recording, up to 300 MB. The file is opened in the sandbox; the recogniser of macOS gets the samples that come out of it. `state` says when the model of the language is not on this Mac; `load` brings it from Apple after the owner's yes |
| L48b | helper | `MediaConvertParams.photo?: boolean` | With `true` the helper keeps a bot picture upright in one frame and omits the time it was taken. An absent flag keeps the usual layout for long screenshots. |
| L48b | defaults | pictures | 40 model reads a day for a space; a scan in batches of 10 pages, at most 100; 5 pictures a request |
| L48c | tool | `picture` | deferred. `make {prompt, shape?, by?}`, `change {file, prompt, shape?, by?}`. An internal write when the owner's own words or their own job ask for it, or nothing from outside was read; otherwise an external effect that asks each time (`picture.unasked`) |
| L48c | table | `made_pictures` | id prefix `mpc`. `prompt` is `content` |
| L48c | fields | `ModelRequest.picture?`, the model event `picture`; `refusal?` on its `error`; `words?` in a price | `picture` asks for one picture of that shape and is sent to a model of the list `makers` alone. `words` is the price of the tokens that were words, beside that of pictures |
| L48c | notice codes, access rows | none; `pictures.make`, `pictures.change` | A yes for each call by itself |

L45a adds three error codes to section 9: `invalid_file`, `too_large` and `needs_app`. The other answers of these
lanes are codes that exist.

### 13.10 L50, file jobs (R-190 to R-192)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L50a | tool | `file_job` | deferred. read: `status`. internal_write: `start`, whose result is a stored file with its card, and `cancel`. By zone: `save` (`jobId`, `to`, `output?`), which writes a checked result under a new name. An input is `{path}`, as in the tool `doc`. Labels: `private`, and those of every input |
| L50a | table | `file_jobs` | Section 2; id prefix `fjb`. `args`, `checks`, `outputs` and `fault` are `content` |
| L50a | event | `filejob.changed` | `jobId`, `state` |
| L50a | helper | `docs.start`, `docs.status`, `docs.cancel` | One step on the files of one job's folder in a worker without network: `render`, `read`, `ocr`, `print`; L50b adds `rebuild`. `ocr` gives the words of a picture and where they stand; the text layer is written by the daemon's own library, so that another program checks it. `start` answers at once; `status` is kept for 24 hours |
| L50a | notice codes | `file_job_ready`, `file_job_ended`, `file_job_unknown` | A job on files is over after the run that asked for it: what came of it, or what is missing (L50 rule 22a); it was stopped, or a crash fell into the moment of giving out a file that came back, and nobody knows whether it had ended |
| L50a | folder | `work/file-jobs/<job id>/` | In the data folder, mode 0700, removed when the job ends; `content` |
| L50a | error | `route_unavailable` | No row of the table can do this kind now, as on a system that it was never tried on; L50b offers the hand-off |
| L50b | cards | `redact_review`; `file_handoff` | Each place found, with "These are all" and "One is missing". The file, what is wanted, "Open in {app}", "Give back the file" |

### 13.11 L51, documents (R-193)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L51a | tool | `document` | deferred. read: `render`, `versions`, `compare`. internal_write: `start`, `write`, `set_field`, `restore`. By zone: `deliver`. Labels: those of every source and input |
| L51a | tables | `documents`; `doc_versions` | `id` (prefix `doc`), `space`, `bot`, `kind`, `template?`, `template_digest?`, `style_digest`, `current`, `state` (draft, finished, delivered), `thread_id`, `run_id`, `title` and `template_body?` (content), `created_at`. `doc_id`, `n`, `parent?`, `made_by`, `sha256` (the file, a blob), `finished`, `labels`, `tree`, `fields`, `findings` (the last three content), `created_at`; never updated |
| L51a | event, card | `document.changed`; `document` | `docId`, `version`, `state`. The card: title, version and digest, page pictures, findings, fields with their sources |
| L51a | files in `home/` | `spaces/<space>/style/house.yaml`; `spaces/<space>/templates/<slug>/template.yaml` | The house style with its fonts beside it. A template: kind, fields with types, blocks, which are fixed |
| L51a | error | `edit_spill` | A change of one field changed something else, and the version was discarded |
| L51b | tool | `document.start` with `file`; `document.returned` | `file`: the owner's Word template, or the PDF of the kind `form`; its places come back as `fields`, and `write` takes fields without a tree. internal_write: `returned` (`docId`, `path`, `version?`) holds a file that the owner gave back against the version given out last. It sends, submits and accepts nothing |
| L51b | card | `document` with `format?`, `note?`, `comparedWith?` | In the place of a card `sign_request`. With `comparedWith` it is the file that came back: "Nothing else changed.", or each other change. No word on who signed or whether that is valid |

### 13.12 L18 and L52, the owner's logins (R-194, R-195)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L18a | column | `accounts.tier` goes, migration 0071 | `accounts.config` holds `loginUrl`, `flow` (a digest for each step, of its path and field names), `kept?` (the item and version of this account's login in the vault, and the way in that worked with it), `keptFrom?` (the sign-in whose login was kept last) and `refused?`, `kept` and `refused` written by L82a and both `kept` and `keptFrom` by L52a. The login itself, and the owner's choice for it ("Always", "Ask me", "Never"), lie in the vault (R-310 onward) |
| L18a | policy items | `cred.tier1`, `cred.tier2` go | Nothing takes their place (R-493) |
| L18a | column, function | `runs.origin`; `originOf(cause, parent)` in `daemon/src/engine/origin.ts` | `owner`, `job_fired` or `other`, never empty, written by that one function in the transaction that makes the run, from the cause its starter names, and inherited by every child (R-491). `RunCause`: `owner_message`, `schedule`, `owner_event`, `system_step`, `proactive` (all `owner`), `others_event` (`job_fired`), `inbound`, `guest` and no cause (`other`). The first pull request of L18a. Read by L82a, L83 and L89d; written by nothing else |
| L18a | field | `firedBy` of a trigger kind | `time`, `owner` or `others`, given at `registerTrigger` (L19). Without it, and for every kind whose event is a mail, a message, a call or a request from outside: `others` |
| L18a | helper | `cred.stage_begin`, `cred.stage_put`, `cred.stage_seal`, `cred.stage_keep`, `cred.stage_drop`; `cred.release_for_fill` | A login in memory for one device, account, address and attempt, 120 seconds, at most four; one that was given out to be kept stays 300 seconds from then, and all end with the channel of the daemon. `begin` takes only a device whose approval key is in force. `seal` answers 32 random bytes that belong to this stage alone. `release_for_fill` takes the stage and an `OwnerSigned` of the kind `site_fill` and gives out the stage, once, and nothing that is kept (R-490); whatever does not fit ends the stage. A stage `from: 'code'` goes with the signature that released the login of the same attempt, at most three times (a code is mistyped easily) and within 300 seconds. `stage_keep` seals the stage inside the helper and answers what `vault.seal` answers for one item; like that it closes it for the owner's key only when `ownerPub` names the one that the devices hold, and else for the host. `cred.account_list` and `cred.vault_sync` go. `system.secret_put` refuses every name that begins with `site.` |
| L18a | routes | `POST /accounts/{id}/stage` `{card, from}` **T**; `POST /secrets/stage/{stageId}/{field}` **T**; `DELETE /secrets/stage/{stageId}`; `POST /accounts/{id}/fill` **K** | The first makes the tab dark, looks at the page and answers `{stageId, attempt, address, isNew, fields, until, canKeep?}`: `canKeep` says that the vault takes this login, and only then the sheet offers to keep it (L52a, off with `VAULT_KEEP.open`); `address` is the page without its query, `isNew` that the owner signed in on another one the last time. The second is the secure entry, never stored, not even as a digest; the last field brings the `token` to sign, or, for a code, the `FillAnswer` at once. The third gives the tab back, under any name that a stage of this sign-in had; what was sent already answers `conflict` with the reason `sent`. The fourth spends the signature and writes the sign-in down before anything is released, and is answered with `{ok, why?, words, kept?}` when it is over; sent again, it gives the same answer and starts nothing, and after a `timeout` it waits on. A code sent again answers `{result}`, or `conflict` with `under_way`; any other field, and the first route, answer `told_once`: the sheet begins once more. A page that gets no login answers `conflict` with the `SignInFailure` in `details.reason`, and a stage that is over `not_found` with why, such as `replaced` |
| L18a, L36a | card | `sign_in` says what it is of | `of`: `connection`, `model_plan` or `site`. With `site` it has `site: {label, address, computer, tab, until, asksSame?}`: the page that waits, which the view opens by `computer` and `tab`. `asksSame`: somebody was signed in there before and the site does not say who, so "Done" goes with `same: true` when the owner says that it is the same person. Without it what waited for the old one ends. No app tells them apart by a missing `name` any more |
| L18a | lists | `SignInWhy`, `SignInNext` | `FillAnswer` is `{ok, why?, words, next?, kept?}`. `next` is what the sheet offers after that reason: `code`, `done`, `again`, `page`, `anew`, `leave`. An error of the routes of a stage has the same two in `details.reason` and `details.next`, and its message is the sentence. Four more reasons stand in errors alone, without a `next`: `under_way`, `told_once`, `no_code`, `sent` |
| L36a | field | `ConnectionView.botsKey` | Of a site: the key of the `thing_setting` with the list of the bots that may use it, there from the first moment, also for a row that the owner added by hand |
| L17, L36a | answer | `POST /accounts/{id}/reauth` `{mode: 'sign_in'}` of a site | Needs no `redirect`. It opens the page for the owner without a run and answers `{status: 'on_page', card, site, until}`; a repeat gives the card that waits already. A space in which nobody has written yet has no place for the card: `conflict` with the reason `no_chat`. From there the stage, the signature and the limits are those of every sign-in |
| L18a | signed body | `site_fill` | `{account, address, attempt, token, keep}`, with its case in the signing vectors |
| L18a | interfaces | `fill(FillRequest)`, `registerKeptRelease(KeptRelease)`; `VaultPort.keep` | As in the brief of L18. The fill module is the one place of the daemon that types a value into a page; L82a hands it a kept value through `KeptRelease`; `SheetLogins` in `daemon/src/vault/keep.ts` names the item that a login of the sheet belongs to and writes what the helper has sealed of a kept stage |
| L18a | results | `SignInFailure` gains | `wrong_page`, `unsafe_page`, `no_form`, `rejected`, `unconfirmed`, `flow_changed`, `needs_code`, `host_locked`, `not_kept_yet`, `cancelled`, `replaced`, `page_changed`, `account_changed`, `new_account`, `to_confirm` |
| L18b | signed body | `code_source` | `{account, source, sender}`: `account` is the site, `source` the mailbox or list of chats. Kept in `accounts.config.code` of the site as body, key id and signature, and checked again at every reading: the key has to be in force and the epoch the present one |
| L18b | interface | `CodeReader.latestCode(match, proof)`, `codesSince(q, proof)`; `SignInProof` | `proof` is the approval of the sign-in or `{signIn}`, the id of its row in `sign_ins` or `vault_uses`, which `CodeRule.signIn` looks up. Ports: `mail.codes`, `textCodes`; `signInCodes` for whoever fills a page |
| L82a | field | `items[]` of a job | The vault items a job names as the owner set it up, of any kind: a login, a card, a paper. "Always in this job" on a card adds one. Never written from a message that fired the job |
| L18b | signed body, routes | `code_source`; `POST /accounts/{id}/code-source` **K**, `DELETE /accounts/{id}/code-source` | `{account, source, sender}`: the one mailbox or chat and the exact sender whose codes are read for this account's sign-in (R-492). Kept in `accounts.config` as `codeSource`, `codeSender`, `codeBody`, `codeSignature`; `codeOffered` remembers "Not now" |
| L18b | interface | `Connector.codesSince?(q: { space, account, notBefore }, authority)` | At most five `{sender, code}` of messages since the sign-in began, to the fill module only, for the one comparison of R-492, point 2. `account` is the mailbox or chat that is asked; the account that is signed in to follows from the authority. Built by L20b and L23 beside `latestCode`, behind `registerCodeRule` (`connectors/shared/codes.ts`), without which no code is read |
| L18a | wording | the row `sign_in` of section 6; "Tier 2 credential uses" of section 11 | "A floor when a kept login is released under 'Ask me'"; the default of 4 uses a day goes, since "Always" has no count that refuses |
| L52a | card | `login_repair` | Account, site, "Fill from Passwords" |
| L17 | hard blocks | `hard.sign`; `hard.password_change` | Registered with L06 by the lane of the classifier; later lanes add cases |

### 13.13 L53, everything on (R-196)

Built: the manifest and its port are in section 7, the row `permissions` of `GET /setup` in section 4. A manifest that is
newer than the signed one is offered as a change of `/policy/pending` with one open `proposal` card, which holds only what
is new. The sheet of the card is the signature, and declining it is "Not now" (CHANGES 542). The permissions of macOS are
asked for by Xinu Host alone, from its own window; no operation of the helper channel does it.

### 13.14 L54, the view of a bot's computer (R-197 to R-199)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L54 | routes | `GET /computers`; `POST /computers/{id}/start`, `/stop`; `WS /computer/{id}` | The list; wake and sleep; the picture and the owner's control. The socket takes a paired phone or Mac only and stores nothing. `WS /live/{leaseId}` goes |
| L54 | event, card | `computer.changed`; `screen_help` | `id`, `state`, `holder`, `gen`, `deviceId?`. The card: `computer`, `at?`, the bot's question, "Open" |
| L54 | signed body | `takeover` | `computer`, `takeId`, `gen`, `resumeHash`, `force`, `scope` (`full`, `challenge`), `record`; used once. Whole from the first build; a body that lacks `scope` or `record` is refused (R-500, R-501) |
| L54 | socket | `want` gains `at?` (a lease of that computer); `control` gains `also?` (`at`, `name`); `record_stop` | Which tab the picture shows; the run's other tabs in work, by the site's name; the end of a recording that leaves the take (R-500) |
| L54, L89g | interface | `registerRecorder(TakeRecorder)`; `OwnerAct` (`takeId`, `n`, `origin`, `path`, `role`, `label`, `kind`, `text?`) | One recorder at most. The judge hands it each applied event of a take with `record`, never a frame, never the text of a secret field (R-385, R-500) |
| L17 | `ComputerSource`, more | `allowed(id, scope, e, { at?, signed })`; `target(id, at, e)`; `shown(id, at?)`; `also(id, at?)`; `watch(id)`, all in `daemon/src/browser/computer.ts`; the first two answer with a promise | A signed scope `challenge` reaches a pinned challenge in a tab of a kept profile; what an owner's event hit: origin, path, role, label, `secret`, `otherTab` (R-500, R-501) |
| L17 | function, tool | `chooseSite(space, origin, by: { runId, another? })`; `sign_in` takes `account` or `site`, with `another` | One usable account is taken; of several the one that the owner named or this work has used, and else the tool answers `needs_owner` with `accounts`, the names and ids of those that this bot may use. Of others it says nothing. A further account is made when the bot says with `another` that the owner wants one, once for each message of theirs (1828): `config.afterMessage` is the number of the last message that was there when an account was made (1340). Where there is none: a `site` connection made by code, in the state `needs_sign_in`, for the place of a kept login, and else once the owner has ordered it or said yes to the floor `new_site` (R-713). `doorTo(q)` says which of these it is: `there`, `kept`, `new` or `closed`. `config.namedTo` holds the bots he named it to; it counts only while he has signed no list `browser.account.<id>`, and only in runs that his own message began, in a talk without a word of a command line (R-531). An automation of such a bot stages that list once, as a `proposal` card |
| L54 | run wait | `owner_takeover` | No end time; ended only by the control gate |
| L54 | lease kind | `live_view` goes | Control is the gate's state, not a lease |
| L54 | errors | `owner_in_control`; `stale_control` | A bot's act or look while the owner or nobody holds the computer; one that names an old `gen` |

What any computer fills, so that the view is the same for each. Built (CHANGES 983, 984); `daemon/src/computers/types.ts`
is the whole of it:

```ts
type ComputerId = `cmp_${string}`;
type Holder = 'agent' | 'owner' | 'none';
interface ControlState { holder: Holder; gen: number; since: number;          // gen rises at every change
  deviceId?: string; takeId?: string; scope?: 'full' | 'challenge' | 'public' }   // known to the gate alone. A device
                                                          // hears `waits` too: nobody has it, and it is to be given back
interface ComputerInfo { id: ComputerId; source: string; space: string; name: string; machine: string;
  state: 'awake' | 'asleep' | 'starting' | 'unavailable';
  reason?: ErrorCode;                                     // host_locked, host_busy, disk_low, node_offline, paused
  startsWithinMs?: number;                                // how long a start takes at most; shown while `starting`
  size?: { width: number; height: number; scale: number }; work?: { bot: string; runId: string } }
interface Viewer { deviceId: string; sessionId: string; kind: 'view' | 'small' }      // who asks, at every call
interface StreamWant { maxEdge: number; fps: number; kbps: number; at?: string;       // at: a lease of this computer
  cut?: 'challenge' }                                     // the picture is cut to the check, nothing beside it is shown
interface FrameMeta { n: number; t: number; gen: number; width: number; height: number; key: boolean;
  origin?: string;                                        // read by code from the source, drawn by the app
  sensitive: boolean; secureFocus: boolean; cursor?: { x: number; y: number } }       // n and gen: set by the view
type InputEvent = { kind: 'pointer'; phase: 'down' | 'move' | 'up'; x: number; y: number; button?: 'left' | 'right' }
  | { kind: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { kind: 'key'; code: string; down: boolean } | { kind: 'text'; text: string };    // text at most 4,000
interface InputBatch { gen: number; takeId: string; seq: number; frame: number; events: InputEvent[] }
interface InputAnswer { applied: number; refused: number[] }                // every seq is in one of the two
interface LookCheck { ok: boolean; why: ('filled_field' | 'password_field' | 'owner_tab')[] }
interface ChangeNote { fromGen: number; toGen: number; before: string[]; after: string[] }  // origins or app names only
interface ComputerSource {
  readonly source: string;
  readonly tools: readonly string[];                      // whose calls are steps in its computers
  list(): ComputerInfo[];
  start(id: ComputerId, by: 'owner' | { runId: string }): Promise<ComputerInfo>;
  stop(id: ComputerId): Promise<void>;                    // refused while a bot is at work in it
  subscribe(id: ComputerId, v: Viewer, want: StreamWant, sink: (m: FrameMeta, data: Uint8Array) => void):
    { want(w: StreamWant): void; keyframe(): void; close(): void };   // capture runs only while one is open
  freeze(id: ComputerId, gen: number, keep: Viewer | null): Promise<void>;   // every other observer and mutator stops
  thaw(id: ComputerId, gen: number): Promise<void>;       // the bot may look and act again
  allowed(id: ComputerId, scope: 'challenge' | 'public', e: InputEvent,       // before every event of a narrow scope
    o: { at?: string; signed: boolean }): boolean | Promise<boolean>;
  scopeKey(id: ComputerId, scope: 'challenge' | 'public', at?: string): string | null;  // this check, this page; a new
                                                          // one ends the scope, null: there is none
  challenge?(id: ComputerId, at?: string): { at: string; name: string; signed: boolean } | null;
  also?(id: ComputerId, at?: string): { at: string; name: string }[];         // the other tabs in work of that run
  tabOf?(id: ComputerId, runId: string): string | null;   // for a card that opens the tab of a run
  still?(id: ComputerId, o: { maxEdge: number; maxBytes: number }): Promise<Uint8Array | null>;   // for "Last steps"
  target?(id: ComputerId, at: string | undefined, e: InputEvent):             // only in a take with `record`
    { origin: string; path: string; role: string; label: string; secret: boolean; otherTab: boolean } | null;
  input(id: ComputerId, e: InputEvent): Promise<void>;
  releaseAll(id: ComputerId): Promise<void>;              // every held key and button goes up
  lookCheck(id: ComputerId): Promise<LookCheck>;
  closeOwnerItems(id: ComputerId): Promise<void>;         // only after the owner chose "Close it"
  note(id: ComputerId, fromGen: number): Promise<ChangeNote>;
  onChange(fn: (c: ComputerInfo) => void): void }
// Port `computers`. In `wire`, through `Host.extend`, a source adds itself; its tools go through the gate.
interface Computers { add(s: ComputerSource): void; get(id: string): Computer; ofRun(runId: string): Computer | null }
interface Gate {                                          // `computers.get(id).gate`
  agentObserve<T>(read: () => Promise<T>): Promise<{ gen: number; value: T }>;
  agentAct<T>(gen: number, act: () => Promise<T>): Promise<T> }   // gen: of the look on which the act rests
// Port `computerHolds`: the executor asks it before each call of a run.
interface ComputerHolds { stands(runId: string): boolean; join(runId: string, computer: string): boolean }
```

A tool that lets `owner_in_control` of the gate through, with `computer` in its details, waits as `owner_takeover` until
the computer is given back. `resumeProof(key, { computer, takeId, gen, fresh })` is HMAC-SHA256 over the canonical JSON of
the four, with the 32 bytes of `resumeHash` as its key; `fresh` is the value of `hello`, good for one try. The cases of the
judge are `proto/vectors/control-v1.json`, those of the proof are of the type `ResumeProof` in `signing-v1.json`.

### 13.15 L17 and L60, a bot's own computer (R-220 to R-226)

Two sources fill `ComputerSource`: `browser`, registered by L17, with the ids `cmp_browser_<space>`; and `mac`,
registered by L60b, with the ids `cmp_mac_<space>`. The Linux container of L31 is no computer and is on no list. The
life of a bot's Mac (its checks, start and stop) is the interface `OwnMac` in the brief of L60; no other lane
calls it.

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L60a | helper namespace | `vm` | `precheck(space)`: what Xinu Host knows for the checks; `start(space, attempt, size, proxy)`; `stop(attempt, force)`; `pause(attempt)`: the way out and the input are closed and the guest stands still when it answers, then it shuts down; `status`. Carried out by `xinu-vm`, one process for each guest, inside the signed bundle. `start` and `stop` answer at once; how far it is says `status`, and it says `off` or `failed` only once that process has ended. The namespace has no switch: making the guest at the Mac is what turns it on, and until then `start` is `not_found`. While an `xinu-vm` of an earlier Xinu Host still ends, `precheck` names the attempt 0 and `start` is `conflict`. No operation creates a guest, goes back to a copy or deletes one: those are pages of Xinu Host, after local authentication |
| L60a | helper namespace | `vm`, for a guest that is always ready | `rest(attempt)`: relay and input closed, processors halted when it answers, and it stays; `wake(attempt, proxy?)`: processors on, the clock set from the host, then a new relay with the new credential, and how far it is counts anew up to `ready`; without `proxy` the relay stays shut (the quiet hour). `stop` works on one that rests. `status` gains `resting` and `inside` (`level`, `swapBytes`, `diskFreeBytes`) (R-586) |
| L60a | proxy | `egressProxy.issueToMachine({ space, keeps? })` gives `{ id, username, password }` | The client `machine`: every public name on ports 80 and 443, by its name and never by its number; no address of this Mac, its network or the home. It comes in at the Unix socket `run/web.sock` (mode 0600), which is there only while such a credential is out. That credential is good at no port, and no other one is good there. `VmProxy` in the helper protocol holds name and password alone: Xinu Host knows the socket by itself, so no message names a place |
| AM | proxy | `egressProxy.issue({ client: 'chrome', runId, home })`; `egressProxy.deviceAt(url, isNamed)` gives `{ host, address, port }` or null | `home`: the credential opens this one device at home and nothing else (R-732). `isNamed`: the owner wrote the name, so it may be looked up |
| L60a | page at the Mac | `daemon.mac_look` | `state` gains `resting`; `terms`: the sentence of Apple's terms, word for word; `sizes`: each with `memoryMb` and what it then holds, `holdsMb`; `ready?`: the size that is kept ready as signed; `asked`: a choice waits for the owner's signature; `proposes?`: the size in MB for "always ready" that fits for good (R-586, point 1). `memoryMb` says which size to keep ready the checks of `create` are about: `enabled` passes only when exactly that is signed for this space. `version` fails while this build makes no guest |
| L60a | page at the Mac | `daemon.mac_make(space, memoryMb?)` | Keeps a place for the guest that is made now, and answers its `attempt`. `needs_approval` when this space with this size to keep ready is not signed, `unsupported` while this build makes no guest |
| L60a | page at the Mac | `daemon.mac_ask(space, memoryMb?)` | What the owner chose at the Mac, put before the owner as one change to sign on a device: Apple's sentence, the switch and "always ready", as far as they are not signed yet. Without `memoryMb` the guest starts when it is needed. Answers `asked`, `nothing` (all of it is signed) or `declined`. The Mac signs nothing itself |
| L60a | notice codes | `own_mac_broken`, `own_mac_small`, `mac_kept_place` | Three starts or three ends in an hour that failed; the third day of a week with too little memory inside, once a month; a bank or mail service was asked for in the guest, at most once a day |
| L60a | settings | `mac:<space>:enabled`; `mac:<space>:always_ready`; `mac:licence_confirmed`; `mac:kept_places` | Policy items of the kind `thing_setting`. `mac:kept_places` is a list of at most 200 names that the owner adds to the banks and mail services. `always_ready`: `false`, or `{ memoryMb, quietHour }`. The third holds the date and the sentence of Apple's terms that was shown |
| L20b | settings | `mail:<account id>:sends`; `mail:<account id>:starts_work` | Policy items of the kind `thing_setting`: `true`, or not there. Without the first no mail leaves from that account, without the second no new mail in it starts work (R-627, point 7). `true` is refused with `conflict` until the address was read under the present sign-in. The id is that of the mail account, and not of the connection it is a part of |
| W14 | setting | `mail:<account id>:of_bot` | A policy item of the kind `thing_setting`: `{ bot, from }`, the slug of the bot whose own address this mailbox is and up to 10 addresses from which the owner says that only they write, or not there. An empty `from` starts nothing. Every change of it is signed. The bot has to work in the space of the account, and the address was read under the present sign-in. Its automation is `own-post`, which is on only with a signature of its own and has the tools `mail.read` and `mail.thread` (R-676) |
| W14 | setting | `second_look` | `true`, or not there. On holds at once, off is signed. A second model looks at what the rules would let go to others by itself, and can only make a question of it. Its rules are `look.not_asked`, `look.wrong_receiver`, `look.private`, `look.harm`, `look.unsure` and `look.nobody` (no answer within 8 seconds), at step 7 (R-676) |
| L94 | settings | `sheet:<account id>:<sha256 of the file id>` | A policy item of the kind `thing_setting`: the addresses of all who may open this sheet online beside the owner while a tracker follows it, each once, in small letters and in order, 1 to 50; or not there. It goes by itself as soon as anybody else can open the sheet (R-629, points 8 to 11) |
| L25a, L11 | notice code | `bot_picture` | A bot has another picture or its drawn face, in work that a message of the owner began, with `undo` for a day, which brings back what stood before (R-340, point 4) |
| L21 | notice code, meta key | `person_audience`, `person_audience_notice:<cardId>` | The owner has said who somebody is to them, and it holds, with `undo`; what the Undo brings back. A daily job clears those whose card is settled or gone |
| L25a, L11 | meta keys | `bot_small:<digest>`, `bot_small_held:<digest>`, `bot_picture_notice:<cardId>` | The small copy of a large picture; that it is held as long as that one; what an Undo brings back. A start clears those whose picture or card is gone |
| L25a, L48b | helper, steps of `media.convert` | `frame`, `middle`; `MediaCopy.small` | With `photo: true` the redrawn picture is cut around the face in it, or in its middle where nothing could be looked for. `small` is not there for a picture of at most 256 pixels |
| L20b | notice codes | `mail_switched_off` | Both settings of a mail account ended by themselves, as it has another address now or may belong to somebody else. Only when one of them was on (R-627, point 8) |
| L20b | notice code | `mail_in_doubt` | An automation, by its name, started nothing for one or more mails, as nobody can say whether they came after new mail counts, whether they are the same as one before, or whether they are still there. Each is told once for each automation, in a talk of the space of the account. No word of a mail is in it (R-627, point 7) |
| L60b | lease | `kind = vm`, `resource = vm:<space>` | The kind is in the baseline; the resource names the space |
| L60a | data folder | `vm/<space>/` | The disk, the start files and the copies of a bot's Mac; `content`; in no backup set. It replaces the row `vm/`. Where the data opens in `/Library/Application Support/XinuHome/<account>/data`, `vm/` lies in the folder `mac` beside it, on a volume of its own (R-561, points 3 and 4): no such folder means "not set up yet", and one that is closed starts and makes nothing |
| L60b | helper namespace | `vm`, more | The calls a source needs, one for one: `subscribe`, `want`, `keyframe`, `close`, `freeze`, `input`, `release_all`, `look_check`, `close_owner_items`, `note`. **A picture:** after `subscribe` Xinu Host sends a first one at once, also of a still screen, and later ones only when something moves. One that has not come 10 seconds after the answer is asked for once more under a new number; then the computer is `unavailable` with `timeout`. `freeze` with `frozen: false` may come a second time after a rest or a silence. **Files of `~/Xinu`:** `file_list`; `file_get(name, hand, most)`: Xinu Host counts the bytes that come, stops at one more than `most`, removes them and answers `unsupported`; `file_put(name, hand, bytes, sha256)`: a name that is taken, as the disk there compares names, is a `conflict`, and no link is followed. `hand` is the name of the file in `run/mac-files`, which Xinu Host knows by itself, so no message names a place. `copy`, for `before_run`: only of a guest that was shut down |
| L60b | helper namespace, from Xinu Host | `daemon.mac_frame(attempt, look, data, app?, cursor?, secure?)` | One JPEG in base64, at most 2 MB. Only for a capture that the daemon has asked for, and one open call for each: Xinu Host drops the rest. The next one waits for the answer; `wanted: false` ends the capture. Without `secure` nobody inside can say, and the picture counts as one with a secret, for the owner in control too |
| L29 | helper namespace | `vm`, the bot's own hands | `sight`, `programs`, `launch`, `act`. `gen` is the number of the control that the bot has seen: while the owner has this Mac, or has had it since, each is `conflict`, and one that is under way ends at once. `act` looks its target up again right before: a changed app, window or control is `conflict` before input. After input has begun an interruption is `outcome_unknown` and requires a fresh look. It goes in with the same hands as the owner's touch. A text for a field with a password is `policy_blocked`, a helper without its switch `permission_missing` (R-681) |
| L60b | port | `ownMacFiles` | `list({ runId })`, `get({ runId }, name)`, `put({ runId }, gen, file)`. Run, space, thread and lease are read from the store: a run that has ended, is of another space, or does not hold `vm:<space>` alone is refused. A run sees what it laid down itself, what has come since it holds the Mac, and what a run left whose thread its own may see (R-127); of anything else nobody knows whose it is, so it is not shown. After a run of a thread for one device alone has held the Mac, a file of others is shown to them only with the bytes of before. Run and lease are read again when a file has come and after one was laid down: without them the first is `conflict` and nothing is kept, the second `outcome_unknown`. Names and files come with all four labels: the space, `private`, `untrusted` and `computer:cmp_mac_<space>`. A file lies in the quarantine as `<run>-mac-<uuid>`, and `Workspace.place` refuses one of these without its labels |
| L17, L60b | port | `downloads` | What a run may bring in from outside: 100 MB a file and 500 MB a run, from pages and from the bot's Mac together. `take(runId, bring)` keeps the room free before the first byte; `place(runId, from?)` gives a name that ends in `.part` until the file has been checked, and the name that counts. What is unfinished goes at the start of the daemon |
| L60b | source | `ComputerSource.leftOver?(id)` | What may stand on a screen that outlives its state, asked at a hand-back while the computer is not awake. The bot's Mac answers `filled_field` for as long as that guest exists |
| L60b | link to the guest | `HostWord.desk`, `GuestWord.desk`, `InsideHello` | The one-time value for port 3130, below under "The helper at port 3130" |
| L60b | machine id | `cmp_mac_<space>` | The guest as a `DesktopMachine` of the role `vm`, and the `nodeId` in a grant for one of its apps. It is no device and has no row there (R-586, point 15). Its helper answers over the link for `desktop`, for `~/Xinu` as the three file calls of `vm` need it, and for `system` (`health`, `session_state`), and nothing else. It acts for the account in which it runs; what is asked for another one is refused |
| L60c | tool | `own_mac` | Programs in the guest's second account (R-586, points 10 to 13; R-682), through a helper of its own that runs in that account. `shell.run` stays the shell of this Mac: it has no `environment: mac`, and nothing falls from one to the other. Without a guest that is ready: `sandbox_unavailable`, `node_offline` or what its start answered. It fills L31's `PluginRunner` |
| L60c, L28b | ports | `macServers`, `plugInServers` | The first starts a server of a plug-in in the guest's second account and hands its input and output on; it is there only while `WORK.open`. The second reads what an installed plug-in says of a server, out of the files that the owner has signed. Without either such a server is refused and nothing runs on the host (R-729) |
| L28b | route body | `ExtensionLocalServer.cannot`, `.added` | Why this one cannot run in the bot's own Mac; and its connection (`accountId`, `space`, `older`, `hosts`, `refused`). With `unsupported` nothing of it is built in this daemon, as before |
| L60a | proxy refusal | `kept_place` | For the clients `machine` and `machine_shell`: a name of a bank or a mail service (R-586, point 14). The daemon says the line; the everyday browser takes the task |
| L60c | proxy client | `machine_shell` | A credential for one job, with the hosts of its project; none named, none issued. After a restart of the daemon `keepWork` takes it up again by `id` and digest from `desk_jobs.way`; it ends with the job |
| L60c | id prefixes | `dpr`, `djb` | A project and a job there |
| L60c | helper namespace | `vm`, more | `hold`: so long the guest stays awake without a daemon, 900 seconds at most; 0 takes it back. `work_begin`: ends each job that is not named, removes the folder of each project that is not named, and tries the walls: `closed` false, and nothing is started. `job_start` with an id that is there already starts nothing. `job_look`: `running`, `over` with `endedBy`, `exitCode` and `left`, or `gone`, and at most 262,144 bytes of its output from `from` on. `work_list`, `work_get` see `out` alone, `work_put` writes into `in` alone (`program`: into the folder of pinned programs). While the owner has control: `owner_in_control` for everything that would begin or change something |
| L60c | `vm.start` | `copyFirst?` | The copy `before_run` is taken right before the start, and without it nothing starts |
| L60c | link to the guest | `LinkPort.work` 3131, `LinkPort.relayWork` 3132, `GuestWord.work` | The helper of the second account, with a one-time value of its own, and the relay for its jobs, which carries each job's own credential. Port 3128 refuses that account |
| L60c | input of a run | `mac_job` with `jobId` | A job that went on after its run is over or lost: told once, in the thread that began it |

**The helper at port 3130** (L60b, CHANGES 1372; built by L29, CHANGES 1935). It runs in the guest, in the account of its desktop,
and does what only a program inside can. The types are in `MacCore/Desk.swift` and `MacCore/Messages.swift`, which both ends
compile. Every line is one JSON object and ends with a line feed.

| Step | Who | What |
|---|---|---|
| 1 | host, at 3129 | `{"desk": value}`: 32 random bytes as 64 small hex digits. A new one for each connection to 3129 and after each wake; the one before is worth nothing from then on |
| 2 | helper, inside | The program at 3129 (`xinu-guest`, root, started by launchd before anybody signs in) gives the value to the one at 3130 on a way that no other program of the guest can read or answer: a socket in a folder of root, at which root checks the code signature of whoever calls, by its audit token, and the other side that it is root. It is written to no file, no log and no argument. It ends the connections of the value before |
| 3 | helper, at 3129 | Once 3130 is served by our own program: a word at once, and from then on each word, with `desk` set to that value. While it is not served, `desk` is left out. A word with something else than 64 small hex digits there is no word |
| 4 | host, at 3130 | Connects only after step 3 with the value of now, and only while the version of the helper is right. It writes nothing |
| 5 | helper, at 3130 | Takes a connection only from the host (CID 2) and says first `{"desk": value}` |
| 6 | host | Compares. A different line, none in time, or an end: it closes, the ask is `unsupported`, and no byte of it has been sent |
| 7 | both | One `InsideAsk`, one `InsideSays`, then the next ask. A line that is no answer to the ask ends the connection |

| Ask | Answer | Measure |
|---|---|---|
| `front` | `front(app?, isSecret?)` | Connection, step 5 and answer in half a second together, for each picture; the connection stays. `app`: the name, at most 1,000 characters, never the title of a window. `isSecret`: secure input is on. What it cannot say it leaves out, and that counts as a secret |
| `left` | `left(isSecret?, hasOwnerApps?)` | 8 seconds, as for all that follow. Left out: something may be left, and the owner is asked |
| `note` | `apps(before, after)` | At most 100 names each |
| `closeOwnerItems` | `done` | Only the apps that the owner opened |
| `type(text)` | `done` once all of it is typed | A connection for this text alone. **Its end ends the typing:** the helper looks for the end of the connection before each character, and types none after it. It holds no key, and the host has lifted every modifier before. All of the text can be typed, or `refused(unsupported)` and none of it |
| `taken(isTheirs)` | `done` | The owner takes this Mac now, or has given it back. What was opened in between is theirs. Nobody waits for it; a helper that was not there says so at `left` and `note` |
| `sight` | `sight(number, app?, window, elements, isCut)` | The window in front, an open menu and the menu bar as macOS names them for whoever cannot see: at most 300 things in sight, each with role, label, value, states and place. A field for a password has the state `secret` and never a value. `refused(permission)` while the switch "Accessibility" is off |
| `aim(sight, ref)`, `under(x, y)` | `aimed(element?, app?, window)` | A thing of the last sight as it is now, or whatever lies at a point. `conflict` when it is gone, the sight is an older one, or another program is in front |
| `programs`, `launch(id)` | `programs([id, name, isRunning])`, `done` | At most 300, by bundle id |
| `files` | `files([name, kind, bytes])` | At most 1,000 entries of `~/Xinu`, and nothing in folders there |
| `open(name)`, then `next` | `done`, then `piece(data, isLast)` | A connection for each file, at most two at a time. A plain file, no link followed; at most 256 KB a piece |
| `lay(name, bytes, sha256)`, then `piece(data, isLast)` | `done` each | It has its name only once size and digest are right; a taken name is `conflict`, as the disk compares. When the connection ends before, nothing of it is left |

`refused(why)` answers any ask. A take, a hand-back, a rest, a release of all keys and a new value close from the host what they
end; the helper needs no other sign. Without a helper that does all of this the owner sees and steers, every picture counts as
one with a secret, a hand-back always asks, and `~/Xinu` is `unsupported`.

Defaults that come with them:

| Default | Value | From |
|---|---|---|
| The browser on a shared host | picture scale 1; at most 3 tabs and one open Chrome for a person; closed 2 minutes after its last use, never while the owner looks or holds control; known advertising hosts blocked, with a switch for each site | L17. They replace "Tabs per run; tabs in total" and the 10 minutes after the last lease |
| A bot's Mac: size by the host's memory | under 24 GB none; from 24 GB, 4 GB and 2 cores; from 32 GB also 8 GB and 4 cores, for "always ready" alone (R-586); one guest; a sparse disk of 50 GiB, 53,687,091,200 bytes, so that it fits the volume of 64 GB that a Mac set up by R-561 has for it at least, with the restore image while it is made; on a larger volume all of it but 10 GB, in whole GiB, chosen when the guest is made and never changed (CHANGES 1387) | L60a |
| A bot's Mac: start and stop | starts only when `bigPieces.take('machine', ...)` says yes (R-560: normal memory pressure, its whole limit of 4.5 GB and 8 GB free beside it, 110 GB of disk free beyond what its own disk may still grow by, without what its volume keeps for it already, given up under 100), while no second installation on the host is in use and no other heavy job runs; otherwise `host_busy` or `disk_low`. From L60b on a run tries again every 60 seconds, goes on with what needs no screen and never fails for it (R-560, point 7). `ready` within 180 seconds; stops 10 minutes after the last lease and the last viewer | L60a |
| A bot's Mac that is always ready | off by default, already chosen in the owner's set-up, with the largest size whose limit and 7 GB were free in 95 of 100 looks of the last hour (11.5 GB for 4, 15.5 for 8); 4.5 or 8.5 GB held for as long as it is on, 12.5 or 16.5 GB free for its first start; short inside: level not normal for 5 minutes, or 2 GB of swap; rests 2 minutes after the last use; a wake at most 5 seconds; clock set every 10 minutes; quiet hour 04:00, 20 minutes a day and a restart a week; started again after 10 seconds, 1 and 5 minutes; shut down after 5 minutes of `short` | L60a |
| A shell job in a bot's Mac | all cores of the guest but one, half of its memory, 256 processes, 10 GB of disk; time and output as in L07 | L60c |
| A bot's Mac: copies | `setup`; `before_run` from L60b on, only of a guest that was shut down, until the trial `copy_at_rest` on a real Mac has shown that a copy taken at rest starts; together at most 8 GB beyond the disk | L60a |
| A bot's Mac: picture | a screen of 1,440 by 900 points; `startsWithinMs` 60,000; 10 seconds for a first picture, twice | L60b |

### 13.16 L80 to L84, the vault (R-310 to R-329)

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L80a | table | `vault_items` | `id` (`itm_`), `space`, `kind` (login, card, identity, bank, wifi, code, licence, key, recovery, note, address), `title`, `person?`, `places` (json: `Place[]`), `bots` (json: ids, or `space`), `hint` (json: what a list and a model may see), `plain` (json: the plain fields), `version`, `choice` (always, ask, never), `choice_body?`, `choice_key_id?`, `choice_signature?` (without a valid one the choice is `ask`, R-265), `card_limit?` (json: `CardLimit`; `limit` is a word of SQL), `state` (in_force, provisional, pending_same, removed), `origin` (owner, sheet, import, scan, received, caught), `seen_by?` (json: `[{ provider, at }]`), `readable?` (json, signed: `local` or one provider), `created_at`, `updated_at` |
| L80a | table | `vault_versions` | `item_id`, `version`, `envelope` (the sealed fields with the wrap for the owner key), `host_wrap?` (only while the choice is `always`), `blob?` (a sealed file), `fields` (json: names and types, no value), `hint`, `plain`, `offered?` (L89a), `created_at`. Ten versions an item |
| L80a | tables | `vault_takes`, `vault_kept` | As in section 2: what a message or a card gave, for "Put back"; and where the owner put something back |
| L80a | table | `vault_files` | `source` (the card of the line), `item_id`, `path`, `stand_in` (its words in the file, unique there: a file has no ranges), `kept?` (json: what the owner put back in the file, with its sentences), `created_at` |
| L80a | port | `fileWords` | `take({ path, text })`, `undo(file)`, `write(t, file, { stays? })`: the intake for a file under `home/`. The gateway gives it, the bots module uses it |
| L80a | port | `homeWords` | `texts(r, path)`, `reword(t, path, deviceId, change)`, `onDisk(path, change)`: other words in a file, in force, in what waits and on the disk |
| L80a | card body | `notice.chips?` | The things that a line is about, with the code `vault_moved`. Undo of one is `POST /vault/items/{id}/put-back` with the `cardId`; with the last chip gone the card is done |
| L80a | card codes | `vault_waits`, `vault_in_git` | An edit by hand waits for the vault since 15 minutes; a commit or other work of the owner's in the git folder of `home/` still holds a value. Neither has a chip |
| L80a | port `homeRepo` | `commitIn`, `check` | Refuse a text with a value in a line that is new (`invalid_argument`, reason `secret`, `line`). A rewrite of the history is refused with `conflict`, reason `owners_work`, where the owner has work of their own in git. A lane that writes a file there leaves the value out or asks `fileWords` first |
| L34 | port | `RevocationLedger.purged(t, tombstoneId, refs)`, `onPurged(prefix, by)` | For a part that purges what it keeps in a transaction of its own, as the vault does for `itm_`: the line stands on the disk at once and the proof comes back; `by.entries` names such purges for a ledger that lacks them, `by.again` does one again in an older database. A set holds all five tables of the vault, each envelope as it is |
| L34 | port | `revocationLedger: Revocations` | L12's `RevocationLedger` (`append`, `purged`, `proof`) with `stopped`, `onStopped`, `onPurged` and `serviceDeleted(t, { id, account, digests })`, in the transaction that removes the rows (L37a). `append` is only for what has a tombstone in the database already. The modules `purge` and `memory` come behind `ledger` |
| L34 | file | `claim.age` `ledger?`, `lacks?`, `restore/report.json` `lostBefore?` | The last line that the copy of the ledger had, so that an older copy is known as such; that this copy may lack lines which only the owner's devices know; the files that a restored set itself names as lost, apart from `lost`, which did not open |
| L34 | port | `copyTurns` | `aside({ folder, waits }, fn)`: work on a copy of the database, never beside a backup or another such work, and ended when something is purged. `exportFiles`: the sealed file of an export, for the gateway |
| L34 | card code | `disk_failing` | Files had to be put back from the backup again and again: the disk of the Mac spoils them |
| L80a | names in `home/.git` | `refs/xinu/kept/<id>`, `refs/xinu/done/<id>` | Commits made by hand: `kept` until the owner was asked about them, `done` for good after that; a staged text that stood in no commit lies in `done` as a commit "staged by hand". `<id>` is the id at which the commit was found. A rewrite of the history carries both along. The owner ends one with `git update-ref -d refs/xinu/done/<id>`. A commit that `--amend` replaced has no name, as `home/` keeps no reflog, so a rewrite does not carry it along. A set of L34 has all of them (`home.age` is a git bundle) |
| L80a | port `homeRepo` | `EditVersion(path, blobId, text, byHand)` | `byHand`: the version stands in a commit of the owner's. There only what was sealed is taken out (`SealedFile.cleaned(text, own)`). The `conflict` of `owners_work` carries `commit` when that one cannot be copied |
| L80a | range kind | `vault` on a text block | `{ start, end, kind: 'vault', item }` over the stand-in `[vault: <title and hint>]`; `kept_plain` marks a span the owner put back. A question that is answered in the owner's own words carries the same in `answerRanges` |
| L80a | events | `vault.saved`, `vault.changed`, `vault.removed` | The chip's data: item, kind, title, hint, the message and range. Never a value |
| L80a | interface | `Intake` | Built: `take({ blocks, space, thread, op }, { whole?, net? })` gives `{ blocks, items, codes, stamp }`; `undo(taken)`, `putBack`, `forget`, `counts`. The gateway calls it before the store on messages, steering, a question's own words and `POST /vault/save`, through `OwnerWords` in `gateway/accept.ts`: a new route for the owner's words uses that class |
| L80a | port | `vault` | `settle()`: seals for the owner alone what came before the owner's key (L81 calls it when `vault_setup` holds; every start does). `rename(t, { item, messageId, title?, person? })`: the one change that a model may make |
| L80a | helper | `vault.seal`, `vault.put_back`, `vault.forget`, `vault.settle` | As in the brief of L80, with entry 355. Every envelope carries `installation` (16 random bytes, made once by the helper) bound into its header. The name is not compared: what another Mac sealed opens here only with a way in that the owner makes for this Mac, or with the paper key (entry 701). The helper compares one item with at most 20 values in an hour; above that it answers as for a new value, also after a new start. `vault.settle` answers `{ item, version, envelope?, hostWrap?, said? }` for each version; without an envelope it cannot be opened here, and `hostWrap` comes back only for words that were held back (`held`), as this Mac gives those back at any time. Names of the Keychain: `vault.host`, `vault.installation`, `vault.owner_pub`, `vault.recovery_pub`, `vault.guesses`, `vault.counts`; `system.secret_put` and `secret_get` refuse every name that begins with `vault.` |
| L80a | routes | `POST /vault/items/{id}/put-back`; `POST /vault/items/{id}/forget`; `POST /vault/save` (a whole message as a note) | Each signed by the device as every request; none answers with a value |
| L80a | error codes | `vault_unavailable`, `intake_missed` | The helper cannot seal, so the message is not stored; the net found what intake left |
| L80a | function | `suspect(text, before?)`, `earlier(r, thread, now)` | Whether the reader sees a message, and what the owner's message before it left open. L80b adds `saidBefore(r, thread, now)`: what was said just before, with stand-ins, for the reader alone |
| L80b | tool | `vault_catch`, deferred: `catch(quote, message?)`, internal_write | The late catch of R-312 step 5. Without `message` the newest message of the owner's in this thread that says the quote is meant. The arguments are kept nowhere (`Operation.holdsValue`), and the result names the stand-ins alone. There is no `vault.read`: the reader is a child of the daemon (`CHANGES.md`, 510) |
| L80b | port | `vaultReader` | `read(work)` hands `work` two questions, in one turn of the program: `find({ text, before? })` answers the words of the model, which only mark places, and `check(said, piece)` how sure it is of one piece, from 0 to 1; `wake()` when the owner begins to type or speak; `why`: null, or `missing`, `changed`, `memory`, `fails`. A build without it has no such port, and code reads alone |
| L80b | helper | `vault.seal` `elsewhere?`, `held?`; `vault.put_back` `hostWrap?` | `elsewhere`: for each other message that says the value, the owner's words there; the answer has them sealed. `held`: words that nobody has read yet are an item of their own, which this Mac can give back at any time, with the wrap for it |
| L80b | helper | `vault.seal_more` | `{ item, version, elsewhere }`, at most 200 messages in a call, answers `{ elsewhere }`: the owner's words of further messages, sealed under the key of a version that was sealed in the last 10 minutes. It compares nothing and counts no guess; without that key it answers `needs_device` |
| L80b | function of the engine | `onSpaceOpened(name, fn)` | Beside `registerSpaceGate`: told when a space that was closed may be open again. Whoever left something undone there goes on |
| L80b | hint, field | `VaultHint.doubtful`, the field `longer` | The password stood in several words without quotes. The stand-in says "end in doubt", so a model can ask where it ends, and not say the words. With two readings `password` has the shorter one and `longer` the whole; whoever signs in tries them in that order. A new value without doubt takes the mark away |
| L80b | hint | `VaultHint.edge`, `VaultHint.reads` | `edge` (`sign`, `words`): there are two readings, and by what the longer one is more. `reads` (`shorter`, `longer`): the one that the owner said is right; whoever signs in tries that one alone. Both belong to a version, as `doubtful` does |
| L80b | row of `meta` | `vault_withdrawal:<tombstone>`, `vault_withdrawal:<tombstone>:<n>` | A value that still has to go out of a long history: what is done and what is left, and one row for each other message of the owner that is still to be written. The first one holds the value until the last slice, which deletes both kinds in one transaction. Read and written by `vault/withdraw-job.ts` alone, and by no route, export or model |
| L80b | port | `lateWords` | `catch({ threadId, messageId?, quote, op })` answers `{ standIns }` |
| L46a | port | `newLogins` | `keep({ space, threadId, origin, user?, password })`: the login of an account that a bot makes on the owner's order, as an item of its own. Without the vault it throws and nothing is kept. The gateway gives it, the errands use it |
| L46a | type | `Press.makesAccount`, `FormField.isFilled` | Only with the first may a new password be typed into a page, and the field has to hold it as it was given. The second says of a field for a secret that something stands in it, and never what |
| L46a | contract | `ErrandFromNewPassword` in `ErrandSource` | A line for the password of a new account. Its words are the same for every account, so neither they nor their digest say anything of it |
| L80b | port `redactor` | `withhold(swaps)`, `withoutWithheld(value)` | A value that was found after a run had read it: until the runs of that conversation have ended, its stand-in is written in its place in all that is stored or sent. `redact` and `redactJson` are told the conversation, or that the text is of none (`thread: null`), and have no default for it; `Tx.clean` and `Tx.cleanJson` neither |
| L80b | field | `vault_items.seen_by` | json: `[{ provider, at }]`, one row for each provider that was asked between the message and the catch, `at` the first time. Empty for an item that no provider saw. `origin` is `caught` only when the catch made the item |
| L80b | row of `tombstones` | kind `vault_value` | `match` `{ source, items }`, `reason` `caught` or `reader`. The event `purge.applied` goes out with empty `refs`, as no row goes away, with the `seqs` of the events that say something else now, and with `reworded`: the conversations, cards and views that say something else |
| L80b | health | `vault_reader` (a report), `vault.reader` and `vault.catch` (counts) | Why nobody reads, said once for each change; how many messages were read, late, unread, added to and held back; how many catches were done and refused |
| L81a | signed bodies | `vault_setup`, `vault_choice`, `vault_device`, `vault_rekey` | As in the brief of L81, each with its case in the signing vectors |
| L81a | table | `vault_keys` | As in section 2. A row is written `waiting` before the helper is asked and `in_force` after it agreed; a start brings the two together through `vault.keys` |
| L81a | helper | `vault.seal` with `ownerPub?` | The key that a device of the owner holds now. Without it, or where the helper has another one, the item is sealed for the Mac alone and waits (entry 718) |
| L81a | field | `DeviceRecord.opensVault?` | The device approves and has a wrap of the owner's key in force |
| L81a | helper | `vault.keys`, `vault.setup`, `vault.choose` | `keys` answers `{ hostPub, ownerPub? }`. `setup({ owner })` checks the signature itself and keeps the owner's public key for good. `choose({ item, choice, scope, owner?, envelope?, open })`: a wider choice only with the owner's signature, which it checks itself; a narrower one without. It keeps what holds for each item, and that record, not the database, is what a release is checked against (L82a). When "Always" ends, `open` holds the versions with a wrap for this Mac, and they come back sealed anew |
| L81a | routes | `GET /vault/items`, `GET /vault/items/{id}`; `GET /vault/items/{id}/envelope`; `POST /vault/items/{id}/choice` (**K** when it widens); `POST /vault/setup` **K**; `POST /vault/device` **K**; `POST /secrets/vault` | As in section 4 |
| L81a | card, tool | `secret_form`; `ask_secret(kind, fields, why)` | Masked fields of one kind; the answer goes by `POST /secrets/vault` and is never a card answer with text. The run waits as for a `question` and is told the title and hint of what was saved |
| L81a | view | `ChoiceControl` | The one three-way control, for an item, for "Sending forms" (R-175, L46) and for a lock of the house (L92c). It takes the sentences, the choice in force and what a change does; it knows nothing of the vault |
| L81a | field | `VaultEnvelope.title?` | What the item was called when it was sealed, bound into the header after the kind. A device compares kind, space, title and field names with the list before the owner signs (entry 719) |
| L81a | fields | `VaultItem.count`, `.closing?`, `.lastSigned?`; `VaultAddAnswer.leftOut?`, `.version?` | The number of the last choice; it is taken back here and Xinu Host has not answered yet; what the last signed "Always" covered; the open places in which the secret stood as well, and the version kept by this save even on a repeat (entries 720, 721, 1486) |
| L81a | rule | `originOf`, `faultOf` in `proto/src/origin.ts`, `Origin` in `XinuSigning` | The one form of an address of a site or a service, held to `vectors/origins-v1.json` by both languages. `http` only for a name or an address of the home network (entry 720) |
| L81b | helper | `vault.rekey({ owner })`, `vault.let_in({ ask, ownerPub, wrap })`; `vault.keys({ nonce?, asks?, item? })` | The new key of the owner, checked as `setup` checks one; a repeat finds it there. `let_in` opens the owner's key with the paper key that was typed there within the last 30 minutes, seals it for the one device that asks, and lets go of the paper key; `needs_device` without one. A provisional item has `envelope.recovery`, its key for the paper key, which `vault.settle` uses while that is held. `keys` with `nonce` answers `said`, and with `item` the choice that Xinu Host holds |
| L82a | helper | `vault.offer({ item, version, digest })`, `vault.release({ content, payload, envelope, run, origin, root, authority?, wrap?, hostWrap?, hold? })`, `vault.code({ digest, run })`, `vault.scrub({ run, texts })`, `vault.run_end({ run })` | One use of an item. `offer` answers a `VaultOffer`, signed with the key that stood in the QR code: the public half of a key for this one action, good for 5 minutes. `release` opens the item with the wrap that a device made for that key and an approval of this action ("Ask me"), or with the wrap for this Mac where the signed "Always" names the place, the bot and the bot at the root and the run comes from the owner. It gives the named fields once, never a seed, a card or what nobody has read. `code` computes the code of that sign-in. `scrub` takes each value that the run was given out of a text (R-670 to R-672). `run` is the root: the values belong to the whole work, with the tasks that it began and the runs that tell of them. `run_end` goes out when no run of that root is at work or waits, and again until Xinu Host has heard it, also after a new start of the daemon. With `hold`, after a restart of Xinu Host, a value under "Always" is looked for again in that work and `fields` is empty |
| L82a | card body | `ApprovalCard.vault?`, `DecisionRequest.vaultWrap?` | What is used and where, without a value, with the offer; and the item's key, wrapped by the device for that offer: `VaultBox.wrap(key, to: offer.pub, releaseHeader(envelope, digest))` |
| L82a | table | `vault_uses` | As in section 2. It is no part of a try-out or an export. It goes with its item, or, when a work that was given the item is still going, once that work is over and Xinu Host has forgotten the value. A purge of its account or of the talk takes `place`, and `account_id` when that account is gone; the row stays |
| L81b | words | `VaultAsk`, `VaultSaid`, `VaultWord` | What a device asks, signed by its device key, and what Xinu Host says of the public halves, signed by the key of the QR code (R-314 point 5). Vectors as for the signed bodies |
| L81b | routes, table | `GET /vault/keys`, `POST /vault/ask`, `GET /vault/locks`, `POST /vault/locks`, `POST /vault/rekey` **K**, `GET /vault/items/{id}/words`; `vault_asks` | As in sections 2 and 4. `VaultLock.held`: words that nobody has read yet say so in what is bound, so the lock names it, or a device could make no other one |
| L81b | function | `restoreVault(t, kind, now)` in `daemon/src/vault/restore.ts` | The vault in the one transaction of a restore, called by `commitRestore`: nothing is on "Always", one notice `vault_were_always` with the chips lists what was, and Xinu Host is told every choice again |
| L81b | field | `VaultForgetAnswer.backups?`: `{ sets[], goBy, isAway? }` | The backup sets that still hold the removed item, by the time each was made (rule 34). They go once a newer set was read back, and not before `goBy`; `isAway`: the place of the backups was not there the last time, so nobody can name a day. Without `backups` there are none. `Backups.holding(since)` gives them |
| L81b | field | `DeviceRecord.openedVault?` | The device was removed and had the key that the vault still has. "Change the vault's key" takes that from it |
| L81b | notice | `vault_new_value` | What was on "Always" and has a new value that the owner did not sign for (L18, rule 32). It opens `vault_turn_on` as `vault_were_always` does |
| L81b | notice | `vault_device_gone` | What was on "Always", signed on a device that has since been removed or set up again (R-691, point 7). It opens `vault_turn_on` too, and the list names these items in `deviceGone` |
| L81b | notice | `vault_lost_device`, with `opens` | "I lost my phone" and "What can somebody open with my old phone?" are answered by code (rule 37): it names the device, removes nothing and changes no key |
| L81b | notice | `vault_unseen` | So many things in the vault no device can see any more, since the one that could is removed or their talk is gone. It names none of them, and opens `vault_unseen`, where the owner signs `vault_show`. What a device left that was not the owner's it says apart, and there the owner first can throw it away (R-691) |
| L81b | surfaces | `vault.openers` (`device?`), `vault.turn_on`, `vault.copy` | Who can open the vault, with "I lost it" and "Change the vault's key"; what was on "Always" before a restore or a new value; the owner's own copy |
| L81b | file | `Vault <day>.age` | The owner's copy of the vault (rule 35), made on the device with `PassphraseFile` in XinuVaultBox: the form `age-encryption.org/v1` with one `scrypt` stanza (work 18). In it is JSON, `format: "xinu-vault/1"`, `madeAt`, `items[]` with `kind`, `title`, `space`, `person?`, `sites[]` and `fields[]` (`name`, `value`, `secret`). Vectors: `proto/vectors/passphrase-file-v1.json`, opened by the library of `age` in a test of the daemon |
| L82a | tool | `vault`: `find`, `use`, `show`, `read` | As in the brief of L82. `sign_in(account)` is the short form of `use` for a login. `use` takes one of `request`, `command`, `message` and `document: { path, into: [{ field?, at }] }`; the field `file` of an item goes with a mail alone (R-728) |
| L82a | types | `Place`; `Subject` gains `{ kind: 'item'; item: string }` | `{ kind: 'site'; origin; loginUrl? }`, `{ kind: 'person'; account; handle }`, `{ kind: 'service'; origin; field }`, `{ kind: 'command'; prefix: string[]; cwd?; folders? }` |
| L82a | helper | `vault.offer`, `vault.release`, `vault.run_end` | Signed operations in the sense of section 8: the helper recomputes both hashes and checks choice, place, bot and origin itself |
| L82a | table | `vault_uses` | `item_id`, `version`, `at`, `bot`, `run_id`, `origin` (of the run), `place` (json), `under` (always, approval id, job), `outcome` (released, refused with its reason, expired). No value |
| L82a | field | `items[]` of a job | As 13.12 names it; L82a reads it at each release. "Always in this job" adds an item under the owner's signature |
| L82a | card body | `approval` for `vault use` | The item by title and hint, the bot, the place in full, the reason, a line for a new place or a look-alike; the answers `once`, `always` (for the place and the bot the card names), `always_in_job`, `not_now`; for a look-alike only `not_now` and, through "Go on, the site is right" and then the ordinary sheet, `once_anyway`, which is logged; never `always` |
| L82a | helper | `vault.scrub` | Text or a picture of a run that used an item; answers the text with stand-ins, or yes or no for a picture |
| L83 | table | `purchases` | `id` (of the action), `intent` (unique among those that were not refused or given up: the task, the shop and the cart), `cart_key` (the shop and the cart alone), `item_id` (the card), `bot`, `run_id`, `root_id`, `shop` (origin), `cart` (json), `total` (in the smallest unit), `currency`, `state` (reserved, filled, sent, paid, failed, unknown, released), `service_ref?`, times. A purge takes the shop, the cart and the reference; the sum stays, as the month counts by it |
| L83 | types, tool | `CardLimit`; `Payment`; `buy checkout(tab, card?, button?)` | `{ perPurchase?, perMonth?, currency, shops? }`, where no sum means any amount; `{ intent, total, currency, once? }` in the target of the act, where `once` means never under "Always"; the gate of R-324 and R-706. The approval card shows it |
| L83 | file | `daemon/src/checkout/processors.json` | The origins of payment services' field frames, and the hosts whose pages all their sellers share, where no card is typed and the owner pays; pinned in the signed build |
| L84a | code, fields | `AttachmentLook.look` in `daemon/src/vault/attachments.ts`; `POST /secrets/vault` `scan.file`: `{ blob, key, name, mediaType, size }`; the field `file` of an item | There is no route for the look: the gateway asks before a message is stored, for five seconds at most. A scan that the owner keeps is sealed on the device and brought as an ordinary upload; its key stands in the item alone. `vault_versions.blob` names the sealed bytes (R-728) |
| L84a | envelope | `ShareEnvelope.vault?`: the space | "Put into the vault" in the share sheet of the iPhone. The app reads the thing at the next unlock and sends it by `POST /secrets/vault`, never to a bot. An envelope without it is a share as before (R-728) |
| L82b | port | `vaultFiles.keep({ space, threadId, runId, file }, begins)` | Keeps a file that code has made as an item of the vault and puts the notice `vault_item` into the talk; answers the item and what stands for it |
| L84b | tool, port | `vault read(item, field?)`; `vaultUse.fill(text, by)`, `vaultUse.isRead(thread)` | A value for one answer, to the provider that the owner let read it, as the place `reader`: on the card, or under "Always". The result that is stored has the name of the item; `fill` puts the value into a request right before it leaves, for that provider and that talk. `vault_items.readable` stays empty (R-728) |

**Defaults that come with them.**

| Default | Value |
|---|---|
| "Put back" without Face ID | 10 minutes after the save, or until the helper restarts |
| An approval for a use | 5 minutes, one use |
| A value on screen; on the pasteboard | 60 seconds; 60 seconds, concealed, this device only |
| The reader is waited for | 2 seconds |
| A notice for many releases | more than 10 of one item in an hour; one notice a day for an item |
| Versions kept | 10 |
| A card's limits as first offered | on the sheet of a purchase: this sum rounded up to the next ten, and three times that a month, in its currency |
| An unclear purchase is looked up | each minute for 10 minutes, and then with growing pauses for a week |

### 13.17 L85 to L87 and the changes of R-330 to R-343

Names that wait for their lane, as the rest of this section. Those of R-343 are taken in by the lanes in work.

| Lane | Kind | Name | Holds |
|---|---|---|---|
| L02, L09a, L08 | interfaces | `Listener` (daemon), `Transport` (apps) | The one seam for the way to the host: the gateway accepts connections from `Listener`, the apps dial through `Transport`; no other code names a maker. The daemon's key is checked inside it in every installation (R-331, R-343) |
| L02, L09a | greeting | `protocol: { min, max }` in `POST /hello` and the first frame | The range each side speaks (R-334) |
| L95a | `proto/schema` | `x-since: n` on a field, a member of a union or a route; `x-valuesSince: { value: n }` on a list of values | The number of the protocol that brought an addition. An app leaves a field out for a daemon below it, and does not send a value or call a route (R-566) |
| L95c | `system.update.state` | `ordered?` | The digest that the owner's word counts for now. It is kept in memory alone, so it is gone when Xinu Host starts anew, and the daemon then says so (R-568) |
| L95c | `release.json` | `safety?` | The newest version up to this one that repairs a fault in safety, from the notes. Whoever runs an older one gets one push (R-568) |
| L95a | `releases/<version>/` | `installation.xkeep`, `proto.json`, `migrations.json`, `recipes.json`, `made-from.json` | What a release leaves behind. Made once by `pnpm kept make`; `check:released` compares with it (R-566) |
| L02 | errors | `client_too_old`, `daemon_too_old` | With the version to reach; the mirror, the outbox, Deny and Stop stay usable. The first is no longer a hosted installation's alone |
| L02, L09a, L35a | pairing | `PairingOffer.kind` (`phone`, `mac`); event `device.enrolled` | Any enrolled approval key signs an offer; the event goes to every other device with the signer's key id (R-333) |
| L03 | columns | `runs.step_limit`, `runs.leg` | Set by `RunPlanner`; rule 6 of L03 counts for the leg (R-338). Built, with `steps.leg`; only `EngineSignals.nextLeg` raises the leg |
| L03, L08 | pause | `expectedBackAt` on pause; `nextExpectedAt` to devices | A planned stop that says when it is back (R-332). Built: `EngineControl.pause` and `PauseSwitch.write` take it, `expectedBackAt(t, now)` of the engine reads it |
| L87 | event, table | `run.leg` (`runId`, `leg`, `line`, `task`, `spentMicro`, `limitMicro`, `startedAt`, `deadlineAt?`); `run_legs`; `wishes` | The one row of long work and its head; a closed leg with its checkpoint's digest; a wish, with no word of the owner. `GET /wishes`; "Share" is the app's own sheet and no route (R-506) |
| L87 | defaults | long work | A leg 50 steps; no last hour but one that the owner named (R-707); the limit of a run in legs the owner's limit for a run, else 5 times the usual run, stored as it is; what the day has left holds at each request and wherever a limit is shown; a child is one leg, and a task that was handed to another bot goes on as an order does (R-707). For a run under a mandate: the mandate's budgets, and its end when that is sooner |
| L05 | tool result | `unsupported.kind`: `not_built`, `not_allowed`, `needs_you`, `no_route`; `what`; `lane?`; `nearest?`; `build?` | Set by code from the tool's own table (R-339). Built: `Tool.notYet`; the step keeps it as `result.unsupported` |
| L85b | helper | `system.readiness`, `system.power`, `system.keep_awake`; `daemon.power_changed` | Built. The helper gives what it read, null for what it could not, and the daemon judges it: the rows `mains`, `battery`, `sleep`, `lid`, `autorestart`, `os_updates`, `clock`, `login_door` (CHANGES 1278) |
| L85b | routes, events, card | `GET /host`, `POST /host/readiness/{id}/leave`, `POST /host/restart/prepare`; `host.restarting`, `host.low_power`, `host.returned`; a `notice` with the code `host_restart` | Built. The signed act before an administrator restarts the Mac. No route restarts it. The card is a notice, so that an app of before shows it too |
| L85b | "Set up" row | `host_ready` | Built. After `permissions`. `host` was taken by the row that says whether Xinu Host answers |
| L86, L95c | routes, events | `GET /update`, `POST /update/start`, `DELETE /update/tonight`, `POST /update/back`, `POST /update/again`, `DELETE /update/aside/{id}`; `update.state` | Signed with an `OwnerBody` of kind `release` or `rollback` |
| L86 | helper | `system.update.order`, `verify`, `install`, `back`, `again`, `forget`, `state` | The helper checks the signed body itself (SEC-291). Built, with what CHANGES 520 to 524 and 656 to 659 say |
| L95d | helper | `system.update.lay` | `{ release }`. Lays the app of a release that is only tried in `try/build/`, checked as one that is installed. No signature, and nothing puts it in place (R-569, point 5) |
| L87 | tables | `run_legs`, `wishes`; column `runs.until_at` | Built in migration 0036. Of a leg there is no word in the table: its checkpoint is a message of the thread, with `checkpoint` on its text block, and goes with it. A purge of something that a model had read before it takes the checkpoint along; its block keeps the flag |
| L87 | events, tool, route | `run.leg`; `run.state` with `needs: limit`, a `reason` (`budget`, `budget_spent` with nothing left, `budget_closed` when the amount is not why, `deadline`, `no_progress`, `paused`, `mandate`) or `provider`, and `until?`; tool `wish`; `GET /wishes` | One line for each leg; the list "Wishes". There is no event `run.waits`: `run.state` says it (CHANGES 808) |
| L41a | manifest | `Step.trigger.kind = manual`; `Step.expects`; `Use.operation` with `POST`, `path`, `kind: query`; `System.feeds` | Rules 44 to 47 of L41's brief |
| L41a | errors | `stale_result`, `empty_result` | Reasons of a failed occurrence |
| L41a, L07 | toolchain | the environment `base` in `toolchain.json`; packages digest `base` | Asked about nowhere (R-336) |
| L41b | page blocks | `picture`, `section` | Rule 50 of L41's brief |
| L11 | `BOT.yaml` | `look: { shape, colour, picture?: <blob digest> }` | A picture is cut, scaled and stripped by the helper; its bytes are a blob (R-340) |
| L11 | `BotRecord`, port `roster` | `BotLook { shape, colour, picture?, small?, gone? }`; `Roster.look(r, slug)` | The one function by which code learns how a bot looks. Of a removed bot it gives the last look with `gone: true`, drawn greyed (entry 300) |
| L11 | prompt | `labels` of the parts `owner`, `bot`, `memory` and `indexes`; `Sessions.build(): { prefix, labels }` | What a text of the prefix brings into the conversation: its space, and `untrusted` while a line that came from outside still stands. A part with text and no `labels` counts as private and untrusted. The labels become those of the session's thread (CHANGES 386) |
| L11 | `ProposalDraft` | `spaces?`, `short?` | The spaces whose chats may show it, worked out from its files: null is any, an empty list none, and then it waits in the list alone and the badge counts it. `short` is shown in the place of a long diff |
| L11 | `ProposalRecord`, `ProposalCard` | `diffBlob?` | The digest of the stored file with the whole text, read through `GET /blobs/{sha}` |
| L11 | `POST /proposals/{id}/resolve` | `pendingId?` in the answer | What of it gives a bot more waits for a signature as a change of its own |
| L11 | tool `bot_admin` | `read { bot?, path? }`; `propose_edit` answers `{ status: 'pending', pendingId, left? }` for a right of a bot | CHANGES 388, 1790 |
| L89c | tool `bot_admin` | `export { bot, task }` saves one task as `<name>.xinu-task.json` and answers `{ path, cardId, staysHere }`; `take_task { blob, reason }`, internal_write, answers `{ status: 'queued', proposalId, leftOut }` | CHANGES 1837 |
| L27b | tool `bot_admin` | `design { interview?, wish?, another?, fields?, ask?, drop? }`, internal_write, waits for the answer to `ask`; `create { interview? }`; a draft `<slug>.xinu-recipe.json` may name its `interview?`, which is no part of the bot | CHANGES 1351, 1396 |
| L11 | end of a run | `state_reason`: `left_space`, `archived`, `bot_removed`, `bot_invalid` | The bot has left the space of the run, was put away or removed, or the key that signed its rights has ended. It is written in the transaction of the change |
| L11 | `POST /imports`, kind `recipe` | `name?` beside `slug` | In the place of the recipe's name. A name that is that of another bot, or looks like it, fails with `conflict` and `details { reason: 'name_in_use', field, bot, proposed }` |
| L70b | record, setting | `backup.destination: operator` or `own` | R-342, point 1 |

Defaults that come with them:

| Default | Value | From |
|---|---|---|
| A leg; the deadline of long work | 50 steps; 8 hours, at most 24 | L87 |
| Children of long work | 2 at a time, 6 in all over its legs (R-736), depth 1 | L87 |
| Battery marks | no new background work under 20 percent; pause under 10; back above 15 | L85b |
| The quiet notice after a planned stop | 10 minutes after `nextExpectedAt` | L85b |
| Ages that work together | apps two releases behind the daemon; a daemon one release either side of an app | L86 |
| Going back by itself | after 2 minutes without a good health check, only when no migration ran | L86 |
| A body of a `query` line; a feed | 16 KB; 20 MB a file, 30 files | L41a |
| A `picture` block | PNG, 2 MB | L41b |

### 13.18 L88, the link (R-350 to R-363)

| Lane | Kind | Name | Holds |
|---|---|---|---|
| L02, L08, L09a | QR code | `{ v: 1, link: { id, relays: { kind: 'own' \| 'free', url }[], choice? }, daemonKeyHash, code, hostSign? }` | `id` is the host's link key, 64 hexadecimal digits. Replaces `host`; a development build may carry `host` in place of `link`. `hostSign` is the signing key of Xinu Host, P-256, compressed, as base64url (44 characters); it is missing on a Mac without a Secure Enclave. Xinu Host writes the text itself, in canonical form, from its own keys; of the daemon's it takes the one-time code, and `host` where there is no link |
| L08, L81b | interface | `HostSigning { publicKey(); sign(text); replaceUnreadable() }` | The key `host.sign` in the Secure Enclave of the host, this device only. What it signs names its `kind`. A key that can be read is never replaced; `replaceUnreadable()` puts a new one in place of one that cannot, and only the pairing window calls it, after the owner has confirmed it there (CHANGES 806 j) |
| L09a, L81b | app | `Identity.hostSignPub?` | That key as the phone read it, uncompressed. Only a scanned code changes it. Without it nothing that a daemon says of Xinu Host's keys is proven |
| L02, L09a | signed body | `PairingBody.linkPub` | The device's link key. An offer has it in `link` (13.25) |
| L02 | column | `devices.link_pub?` | That key, `metadata`; it joins section 2 with L02's migration. Empty for a device paired without the link |
| L02 | interface | `Listener`: a Unix socket `run/gateway.sock`, or `127.0.0.1` in a development build | The gateway does not know which. While a code is open, `run/pairing.sock` beside it takes the connections of the code's key and serves the pairing routes only: `POST /hello`, `POST /pair/successor`, `POST /pair/complete` and `GET /pair/status`, and in a hosted installation `POST /recovery/proof` |
| L02, L88a | interface | `LinkAdmission { keys(): string[]; changed(cb); }` | The link keys of enrolled devices, and the code's own key while a code is open. A revocation calls `changed` in its transaction's end |
| L88a | program | `xinu-link` | Reads lines from a pipe: first `start` (its secret, the two sockets), then `allow` (the whole list, as in `system.link_admit`), `relays`, `probe`, `choose`, which may be asked again, and `dial { n, to }` for a new Mac, whose key must be in `offered` of the list. Writes lines: `ready { id }`, `state { own, free, open }`, counts, `probed`, `dialled { n, answers }`, `chosen`, and `alive` every ten seconds. No address and no key in any line that is logged. `--check` answers 0 when the carrier is enabled and 69 otherwise. An unreadable order gives 64 (478). With the carrier enabled, a failed loopback check ends startup with 77 before the library opens any sockets (R-716) |
| L88a | package | `XinuLink`: `LinkTransport: Transport`, `LinkState` | `state`: `direct`, `own`, `free`, `none`; `offline`, `signInPage` |
| L88b | type | `LinkView { choice, rev, relays: { kind, url }[], freeOn, ownOn?, ownRefused?, clockOff?, spent, spend?, billDay? }`; `LinkSpend { month, bytes, limit, most, cents, moreCents }` | The page "Connection". `clockOff`: our relay refuses this Mac because its clock is wrong. `choice`: `auto` (the free relay and else ours), `own`, `free`. `relays`: every one on which the host is. `limit` is where the way over ours ends, `most` the relay's own limit, `cents` the month's cost at this pace, `moreCents` what 10 GB more cost, 0 when there are none (R-363) |
| L88b | routes | `GET /link`; `PUT /link/choice` `{ choice, rev }`; `POST /link/more` `{ month, rev }`; `PUT /link/relay` **K** (`authority` with the body `link_relay`) | Each answers `LinkView`. `conflict` for another `rev`, for a relay on which Xinu Host is not, and for a month that is over. An app sends its choice only over the way that it has tried with a signed `/hello` (R-354) |
| L88b | signed body | `link_relay { url?, billDay? }` | The address of our relay: `https`, a name and nothing behind it. Without `url` there is none any more. A first relay sets "Automatic", as its page offers it, and so does its removal. Another address leaves "iroh's free relay" as it is and sets "Automatic" in place of "Our relay only", since nothing is known of it yet. The same address again changes only the bill day |
| L88b | event | `link.changed` `{ link: LinkView }` | When the choice, a relay or its state changes; the bytes alone make none. A device that was away reads `GET /link` once it is through |
| L88b | helper | `system.link_admit` gains `own? { url, month, bytes, limit, only? }` (`only`: with "Our relay only" no new Mac is dialled over a free one), and each of `gone` `until?`, 30 days after the removal; from Xinu Host: `daemon.link_seen { free?, freeOn, ownOn, ownRefused?, clockOff?, own?, month? }`, `daemon.link_choose { choice, rev }` | The daemon keeps the choice, the address and the month; Xinu Host says at each change how it stands, and once a minute again while the daemon does not take it. `own` is the address that `ownOn`, `ownRefused`, `clockOff` and `month` are of: the daemon passes over them when it is another by now. The larger figure of a month counts and goes back with the next list |
| L88b | program | `xinu-link`: `relays` holds our relay with its month; lines `state` with `refused` and `clockOff`, `month { month, bytes, limit }` with `monthOf`, the address of its relay, `probed`, `chosen` | It signs the list for `POST /keys` itself, with the link key that it has from the pipe |
| L88b | relay | `POST /keys`: body `{ v: 1, kind: 'relay_keys', relay, at, keys, removed?, used? }`, headers `x-xinu-host`, `x-xinu-signature` | Ed25519 by the host's link key over `XINU1RELAYKEYS`, a line end and the body. 200 with `{ month, bytes, limit }`; 403 for a host that it does not know or a list that is wrong; 409 when only the time is, which is two minutes or not later than the last list. At most 64 keys. `removed`: at most 32 keys of removed devices, 64,000 bytes a day each and 10 seconds a connection (R-585); a relay from before 948 passes over it. `used`: the month's figure for a relay that was restarted |
| L88b | type | `LinkPlace { id, relays, choice? }` | `choice`: the owner's, where it is not `auto`. It is in the QR code and in each answer that names the place, so that a new device keeps to it from its first call on. An app from before 948 passes over it |
| L88b | header | `x-xinu-fill` | The question whether a way lives, `GET /v1/hello` over the link, has 2,400 `x` in it, and the refusal gives them back, so that both directions are asked with whole packets (R-355, point 2). At most 2,400 characters |
| L88b | Health; dates; notice | row `relay`; `relay_bill`; `relay_spent` | Whether our relay answers, knows this host and has room; the day of its bill; its month is used up, once |
| L88b | app | `Connection` in `XinuSync`: `view`, `way`, `trying`, `choose`, `allowMore`, `leads(over:)`; pages `connection` and `relay` | "This Mac", "Connection", "Add your own relay". `Transport` gets no new member: a carrier with two ways is a `RelayedTransport` as well |

| Default | Value |
|---|---|
| Start of the second way at first connecting; after a loss | 2.5 s; at once |
| In doubt after; the present way's last word | 4 s without an answer; 3 s |
| With the app in front: how often the line is asked whether it lives; the other way is dialled beside it | every 2 s. After 1 s without a signed greeting the other ways are dialled together, leaving 2 s for the first signed answer (R-717) |
| One way's time to answer | 5 s |
| A relay that `xinu-link` leaves keeps those who are on it directly, and takes nobody new | for 10 minutes at most |
| Back to the free relay, under "Automatic" | at opening, and every 5 minutes |
| `xinu-link` makes the endpoint of a silent relay anew; takes another free relay | after 20 s; after 10 minutes |
| Our relay in a month: the host's limit; one tap more; the relay's own; to answer the question under "Our relay only" | 20 GB; 10 GB; `MONTH_GB`, 40; 1 GB |
| The key list to the relay | at each change, when the relay is back, every minute |
| Handshakes with strangers at `xinu-link` | 200 a second, 64 at once |
| `xinu-link` counts as hanging after | 30 s without a line |
| A request that is given up | after 20 s in which nothing of it moved, in either direction |

### 13.19 L89, L27 and the changes of R-370 to R-389: tasks the owner teaches

Names that wait for their lane, as the rest of this section. Those of R-388 are taken in by the lanes in work and
next. How a card is drawn is section 27 of the rulings: the rows below say what each holds.

| Lane | Kind | Name | Holds |
|---|---|---|---|
| L27a, L89a | tool operation | `skill.teach` (`messageIds[]`, `task?`, `sentence?`, `as?`: `task`, `task_rule`, `bot_rule`, `all_bots_rule`, `remove_task`, `remove_rule`, `rename_task`, `undo`; `change?`) | Ids of the owner's own messages of this thread and no text. `sentence` is the number of one sentence, from 1, and `as` what the model takes it for; `change` goes with `undo` and is the number, from 1, of one of the changes that the note lists. Code holds the owner's words against all three (R-529). `internal_write`, free in every mode; `policy_blocked` for any other id (R-373) |
| L89a | files in `home/` | `skills/<name>/task.json`; `SKILL.md` with `metadata.xinu-task: "1"` | The typed parts of a task (R-370): `id` (`tsk-` and a ULID in small letters, made once, says nothing: R-528), `when`, `notFor`, `inputs`, `sources`, `steps`, `exact`, `rules`, `result`, `tool?`. At most 32 KB, 12 inputs, 12 sources, 40 steps, 30 rules. References to vault items and accounts only, never a value |
| L89a | events | `task.saved` (`bot`, `task`, `version`, `messageId`, `change`: `learnt`, `changed`, `picked_up`, `undone`, `removed`; ids only, `task` is the `id` of the task) | The apps show the quiet line under the message from it |
| L89a | routes | `GET /tasks/{bot}`, `GET /tasks/{bot}/{name}`, `DELETE /tasks/{bot}/{name}`, `POST /tasks/{bot}/{name}/undo`, `POST /tasks/{bot}/{name}/bring-back` (`version`), `DELETE /tasks/{bot}/{name}/lines/{id}`, `POST /rules/{bot}/undo` (`version`), `POST /rules/{bot}/apply` (`version`, `messageId`) | The list "What [bot] can do" and the note of a task. `{name}` and the `name` of a row are the `id` of the task (R-528), which an app passes on and never shows; the last two are of rules, whose quiet line belongs to no task: one takes a rule of a bot or of all of them back, the other gives a rule for all to the bots that kept their own. A row of the list has `line`, what the task does in one sentence, `used` and `lastUsedAt?`; a line of the note has `addedAt?` when it came later than the task, and each of `earlier` has `what`, the words for what that version changed. All of it is made by code. Undo, bringing back and removing need the device key only, since each makes a bot do less or restores what the owner said |
| L89a | message part | `receipt` on a bot message: `change` (`learnt`, `changed`, `picked_up`, `undone`, `removed`, `rule`, `replaced`, `offered`, `kept_own`), `title?`, `task?`, `version?`, `item?`, `messageId?`, `cardId?`, `lines[]` (at most three, each with one action) | The short answer that is the receipt, made by code (R-371, point 6). A line of the action `say` gives the first words of an answer: "Change Trip search: ". A message that opens so is about that task, whatever follows. `replaced` is of the vault: `item` has a newer value from that message or card, and Undo is `put-back` with `valueOnly`. `offered` is of the vault too: words of somebody else gave a value for `item`, the owner's own holds, and "Use this one" is `use`. `kept_own` changed nothing: beside the rule for all bots of `version`, said in `messageId`, single bots keep their own, and "Apply there too" is `POST /rules/{bot}/apply` (R-529) |
| L89a | reading | `readSentence(sentence, around)` in `daemon/src/tasks/route/read.ts` | The one call that says where a sentence of the owner goes: `{home, sure, task?, act?, to?, setting?}`. `act` (`remove`, `rename`, `undo`) goes to the home of what it touches. It calls no model |
| L89a | port | `taskPlaces(r, bot, space)`: `{siteOf(name)}`, which gives `{origin, connection?, isGuess?}` | The address of a site that the owner named. `isGuess`: only a search has found it, so nothing is bound and the owner reads "Not sure: is X y.example?" (R-498). L89d answers it, in the order of R-498; until then only an address that he said is bound |
| L89a | port | `tasks.itemToChange(r, {thread, kind, before})`: `{title, corrects?, site?}` or null | "Change Award fares: the password is ...": which item of the vault such a value is the next version of, or the place that a new one is for. The intake (L80) asks it and hands over only the words before the value, never the value |
| L12 | interface, phrase class | `MemoryService.onTeaching`; class `task` in `triggers.yaml`; pass kinds `rule`, `procedure` | Sentences that teach are handed over with their span and stored by memory nowhere (R-374) |
| L05 | prompt | `PromptSources.volatile().task` | The block of the owner's rules for this job: a note of at most 700 tokens on the task of the run itself, and the whole rules of the work that was given to it, at most 4,000. Set by code, never shortened, never given to a compaction (R-376) |
| L27a | prompt | `PromptSources.volatile().skills` | At most 150 tokens beside the message: up to two skills that fit the owner's own words, and which became new, changed or gone since the last message (entry 380) |
| L27a | port | `skills` (`Library`) | `listFor`, `resolve`, `materialise`, `find`, `index`, `states`, `show`, `addSource` (entry 383) |
| L12 | port, optional | `similar` (`Similar`) | Provided by memory (R-574). `near(said, texts, signal)`: for each text a number from 0 to 1, seen from the middle of `talk`, or null for one it does not know yet; null in place of all when it cannot tell now. `know(texts, {soon, talk})`: all sentences by which a skill can be found, and which of them ask for nothing, handed over at the start and after each save, so that no question makes one. 50 ms at most; without it, late or wrong, words alone decide (entries 380, 843 and 938) |
| L27a | port | `homeRepo`, `HomeChange.signed?` | The signature on the text of the proposal that a commit comes from, for whoever watches commits (entry 381) |
| L27a | setting | `skill:<source>:<name>`, `skill:bot/<bot>:<name>` | A `thing_setting`: `{ enabled, digest, localSummary?, scripts?, bots?, vouched? }` (entry 381) |
| L27b | setting | `skill:<source>:<name>/<path>@<sha256>` | `"allow"`: this script with these bytes may be run. A `thing_setting` of its own for each, always signed (R-613) |
| L27b | `ProposalCard` | `task?: ProposedTask` | `{ title, becomes: new, changed or off, sharedBy: bot or all, text: [{ text, mark?: added or gone }], isCut?, pasted?, programs?: [{ path, trial, exitCode?, wrote? }], wants?, example? }`: the proposal of a skill as the task that it is |
| L27b | port | `skillApplier`, `packageFetcher` | What puts an accepted skill in place; the one way for a package from its source to a job |
| L27b | action target of `shell.run` | `downloads: ApprovedPackage[]` | What an install brings, on the card and frozen with it |
| L27a | notice code | `skill_changed` | A skill is off because its files are not those that the owner signed |
| L28b | notice code | `plug_in_changed` | A plug-in is off because its files are gone or are not those that the owner signed |
| L89b | tables | `task_runs` (`id` with prefix `trn`, `run_id`, `bot`, `task`, `version`, `rev`, `plan`, `end`, `ended_at`); `task_rule_results` (`run_id`, `rule_id`, `state`, `by`) | The plan of a run and what became of each rule. Content, by the labels of the run's thread; 90 days |
| L89b | run end | `task_runs.end`: `done`, `partly`, `needs_you`, `stopped`, `failed`; `missing[]`; `go_on[]` | Every end but `done` carries a reason, what is missing and how to go on (R-376, point 7) |
| L89b | errors | `rule_forbids` (with the rule's words), `step_out_of_order`, `second_question` | Refusals by code |
| L07, L09a | card | `progress`: step states `waiting`, `skipped`; `note` (80 characters); `action` (`sign_in`, `open_computer`, `open_link`) | What the run card needs (R-378, point 8); replaced by the kit of section 27 where that lands first |
| L19a, L89c | `automation.json` | `task: { name, inputs }`; hold cause `check_failed` | Exactly one of `prompt`, `script`, `job`, `task` (R-384) |
| L89c | file | `<name>.xinu-task.json` | A task for another installation: words, inputs, steps, rules, learned steps marked unproved. No value, item, account, memory or run |
| L16 | function, test support | `robots(origin, path)`; a fixture behaviour as a function of the call count | R-379, R-389 |
| L17 | interface | `registerSiteRules`, `registerPlanned`, `locate`, `text`, `line`, `holdAccount`; `ControlFacts.form.allTypedPlanned`; `open` with `wait` | The planned search, reading by meaning, the fair line, one actor in a signed-in session (R-378) |
| L17 | event, folder | `lease.changed` gains `line: { place }`; `profiles/<space>/<account>/` | The place in line; every account of a site, the first one too (R-377, 1340) |
| L89d | repository files | `recipes/sites/sites.json` (the search words are L17's `write-words.ts`) | The site list: `origin`, `link`, `readOn`, `official?`, `pace?`, `searchPath?`. It bars no site the owner named (R-547). Changed by pull request only |
| L89d | tables | `task_offers` (`id` with prefix `ofr`, `run_id`, `source`, `account`, `seen_at`, `age`, `kind`, `fields`, `total`, `points`, `cash`, `code`, `link`, `capture`, `fresh_until`); `site_pace` (`person`, `origin`, `run_id`, `last_at`, `day`, `count`, `in_work`, `refusals`) | The rows of a comparison, content, 30 days with their proof; the pace of a site for a person |
| L89d | result part | `comparison`: `groups[]` of `title` and `rows[]` (`offerId`, `pick`, `open?`, `book?`), `notChecked[]` (`source`, `reason`), `rules[]`, `seen: { from, to }` | What the comparison holds (R-380); every figure in it is a field of a `task_offers` row. `open` only for a link of the source's own origin; `book` only while `errands` is on (R-502) |
| L89d | tests | `journey-s26-taught`, `journey-s26-sites`, `journey-s26-codes`, `journey-s26-third-run` | S26 by slice, each through the whole daemon (R-503) |
| L89d | reasons | `blocked`, `sign_in`, `by_hand`, `timed_out`, `page_changed`, `nothing_found`, `busy`, `budget`, `no_answer`, `code_refused` | The closed list of "Not checked" |
| L80a | vault kind | `membership`: programme or company, what it is, holder, *the number or code* | R-377; its place is that company's site |
| L89e | audit action | `task.site_named` (`origin`, `messageId`) | The sentence of the owner that named the site (R-547) |
| L89f | files in `home/` | `skills/<name>/sites/<host>.json` | Learned steps and notes of one site: typed steps, no value, no script (R-381). 64 KB |
| L89f | tables | `task_shapes` (`bot`, `task`, the last three good runs as counts); `task_picks` (`bot`, `task`, `reason`, `count`) | Counts only; no content |
| L54, L89g | signed body | `takeover.record: true` | "Show me": the steps of one tab kept as a list until the task is made (R-385) |

Defaults that come with them:

| Default | Value | From |
|---|---|---|
| Tasks for a bot; saved by itself | 40; at most one a day, and not again for 90 days after an Undo | L89a |
| The answer after a teaching message | within 5 seconds | L89a |
| The task block | at most 700 tokens for the run's own task, and 4,000 for the rules of work that was given to it. Work whose rules need more is not given away | L05, L89b |
| Questions in a run | 1 | L89a |
| Sources in work at once for a run; time for a source; time in line | 2; 3 minutes; 15 minutes | L89d, L17 |
| Tabs while another run waits; the other space's turn | 2; within 5 minutes | L17 |
| Pace for a site and person | 10 seconds apart and 30 a day, slower where the entry of the site says so | L89d |
| Refusals that set a site to "by hand"; rest of learned steps after one | 3 in 7 days; 24 hours | L89d |
| Fresh rows | fare or award seat 30 minutes; rental rate 2 hours; any other kind 24 hours | L89d |
| Proof of a page | 30 days | L89d |
| Repair of learned steps | 0.25 USD, once for a site in a run, twice in a week | L89f |
| A note for a site | 300 characters, 5 for a site, dropped after 2 failures | L89f |
| Picks before one question; a "no" is kept | 3; 90 days | L89f |
| A recording of "Show me" | in memory and one sealed row, at most 30 minutes | L89g |

### 13.20 L90, L41b and the changes of R-400 to R-429: screens that bots compose

Names that wait for their lane, as the rest of this section. Those of L90a are built: its card, tables, routes, event and
operations stand in sections 2 to 6, which win over the rows here (`CHANGES.md`, entries 390 to 394). How a view looks is `docs/design/DESIGN.md`, section
15; the rows below say what each name holds. The run card and the comparison of section 13.19 and the parts of
Today of section 13.21 are drawn through these names and keep what those sections say they hold.

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L90a | schema | `View`, `Block`, `Value`, `Rule`, `Action`, `Source`, `FixedNote` in `proto/` | R-401, version `v: 1`. At most 256 KB and the limits of R-404. No field for a size, a colour, a font, a distance, a position or a style; every string plain text. Validators in TypeScript and types in Swift are generated from the one source, with the fixture views of `06-verification.md`, section 4.29, as vectors |
| L90a | tool operations | `send_card.view` (`view`), `send_card.page` (`view`), `send_card.change` (`change`: `{id, rev, ops[]}`), `send_card.help` (`words?`: names of blocks, or what is wanted) | The first three: `internal_write`, free in every mode. `help`: read. Result of the three: `{viewId, rev, cardId, mended[], leftOut[], typed?[], look?, say?}`, or `{faults[]}` with `path`, `code`, `says`, the fields of the block at fault and one example: every fault of the view at once, in at most 400 tokens. `typed` names each figure for which code drew its own value, as a path or as `{path, sent, drawn}`; `look` is one line on a number in free words that the rows do not bear out, which stays as it was written (R-405). `leftOut` also names a block that no app draws yet and that stands as its words; `say` comes with every `leftOut`: what the bot must say in words. `mended` with `told_apart` holds the new id of a row whose id stood twice. `wrong_number`, `two_copies`, `same_name` (two rows with one title, or a new row with the title of one that is there) and `word_in_sum` (a word in a cell that a sum of the row needs) are asked once; what is sent again stands. A row of a list or a table has `isTotal`, set by the bot or by code: a total of other rows, which no rule counts. A rule over a list with a row "Total" whose number its rows do not make is `unclear_total`. `ops`: `set`, `row` (one row by its id), `put_after`, `remove`, `title`, `lead`, `action`; without `ops` the stored blocks are read back, and a stale `rev` brings the blocks that changed. Both give a block as it is stored; `asWords` names those that the owner reads as words until an app can draw them. Their words sent back with `set` keep the stored block, unless the content is another. No tool is added: the always-loaded tools stay 18 (R-407) |
| L90a | card | `view` | `{viewId, rev, page?}`, and the card's `fallback`. Created by `bot` through `send_card`, or by `engine` for the run card and the comparison (13.19), Today's card (13.21) and the `table`, `progress` and `trip` of L07. Fallback text: the title and the lead in words, made by code. Owner actions: those of the view, `keep`, `undo_change` |
| L90a | tables | `views` (`id` with prefix `vw`, `bot`, `space`, `thread_id`, `card_id`, `created_by`, `rev`, `title`, `body`, `labels`, `origin`: `trusted` or `untrusted`, `kept_at?`, `name?`, `places`, `shared_with[]`, `removed_at?`); `view_revs` (`view_id`, `rev`, `body`, `by`: `bot`, `owner` or `code`, `change`); `view_state` (`view_id`, `state`, `rev`) | Content, with the labels of the thread the view was made in; registered with `Purger` by bot, space and source and with `PurgePlace`. Migration 0079 keeps the original creator on the view. A bot may read an engine comparison but cannot edit it, even after card removal or revision pruning. A kept view holds its last ten revisions for 90 days; a view that is not kept goes with its card. `view_state` is at most 64 KB a view |
| L90a | routes, event | `GET /views/{id}?rev=`; `POST /views/{id}/act` (`clientOpId`, `rev`, `action`, `row?`, `values?`, `digest?`), whose answer is the run or `held`; `view.changed` (`viewId`, `rev`, `blocks[]`, ids only) | `act` carries the classes `step` and `ask`; `local` never reaches the host. `row` is the id of the row whose action was tapped and is checked against that revision (404 without such a row). A row's id stands once in the whole view: code gives `<block>_r<n>` where the bot gave none and tells two alike apart. An id of an older revision that now fits two rows is `conflict`. Of `values`, what the view no longer has is left out and a number outside its range is held to it, so a kept state never refuses a tap. A `step` is `unsupported` until L41b. Signed by the device; one effect for each `clientOpId` |
| L90a | block of a run | `view_action` | `{view, about, rev, action, label, ask, row?, rowTitle?, values, device}`, made by code from an `ask` and told to the model as the words of a program (R-414, SEC-388) |
| L90a | files | `daemon/src/views/examples/*.json`, `daemon/src/views/guide.md` | The eight examples of R-407, each with its wish, and the short guide of at most 700 tokens. Shipped with the release, the same for every bot |
| L90a | package | `XinuKit` in the shared packages | Every block, control and layout, the composition and the states, for iPhone, Mac and the widget extension. It depends on `Look` and links nothing of the signing sheet (SEC-385) |
| L90b | interface | `registerViewSource(name, {fields, required?, right, read(query, ctx), changedOn[], touches?(query, event, view)})` | A source is a typed query with no code of a bot in it: `fields` are those of its own query, and `where`, `since`, `on`, `by`, `sum`, `sort`, `limit`, `fields` and `as` stand in every query (R-599). `read` answers whole rows with their fields and labels, for the bot and the space of the call; `right` names the tool that reads the same, and a run without it is refused. A view that is refused rows gets the fault `no_such_source`. `changedOn` names the events on which the host sends `view.changed`, and `touches` says whether one is about these rows; there is no timer (R-620) |
| L90b | interface | `registerReadyView(name, {make(r, {bot, space}), touches(event, {bot, space})})` | A view that a part of the daemon composes. A bot sends `{"ready": name}` in the place of a view; `make` gives the view as a bot might send it, or `none`, words for the bot when there is nothing to show. It stands on sources like any other and passes the same check. It is composed again whenever somebody looks at it, and the apps are told when `touches` says that an event is about it. `View.ready` holds the name and only code sets it. Built: `money` (L43, rule 32) |
| L19a, L21, L24, L91a, L89d, L41b, L90a | sources | `reminders`, `calendar`, `tracker`, `today`, `task`, `system`, `state`, `file` | R-411, R-599 (`file`: one table of a file that the bot can open): L89d and L41b register their own; for L19a, L21, L24 and L91a, which are built first, L90b registers the source over that lane's own way of reading; a view that names a source that is not registered shows that part as "not yet" and the rest whole |
| L90b | routes | `POST /views/{id}/record` (`block`, `row`, `rowRev`, `op`, `opId`); `POST /views/{id}/share` (`bots[]`). Those to keep, place, list, remove, restore and bring back a view and to make it simpler are built and stand in section 4 | The device key only: each is the owner's own act on his own things. `record` is handed to the route of the lane that owns the row and falls under its checks (R-413) |
| L90b; the widget L25c | device | `KeptViews` in the shared packages; the App Shortcut `OpenView`; the widget kinds `view.small` and `view.medium` | The last answer of each kept view and its age, in the sealed store. The widget's file in the app group holds what R-420 allows: with previews off, the title and the name of the bot's look and nothing else |
| L90b | interface | `ViewPicture.draw(view, rows): png` at Xinu Host | The picture for the model's look (R-408), drawn off screen from `XinuKit` in at most 2 seconds, at the phone's size, light; it holds only rows the run has read (SEC-391) |
| L41b | file, source | `out/pages/<name>.json` is a `View`; the source `system` (`system`, `page`) | Replaces the `Page` of L41's brief. `media` takes a PNG the step wrote under `out/` (rule 50); a form is controls and one `button` whose action is `{ step }`; the routes of section 13 for pages stay as they are |
| L90c | bundle, table | `free: { files[], fields[]?, links[]? }` on `send_card.page`. `files`: `{name, text}`, script only, at most 8 and 512 KB together, run as one script in the order given. `fields`: at most 8 of `{name, label, kind: 'text' \| 'number' \| 'date', max?}`. `links`: at most 8 of `{name, label, url}`, `https` only. `free` in the versioned body of `views` and `view_revs` (`digest`, `files`, `fields`, `links`); the digest is over all three | R-425, R-625. Content, purged with its view. Refused by the check of SEC-397. The addresses go to the app and never into the worker |
| L90c | bridge | From the script: `page.get()`, `page.set(state)`, `page.act(id, values)`, `page.size(height)`, `page.field(name)`, `page.link(name)`. To the script, by `page.on(kind, fn)`: `start` (`canvas`, `width`, `height`, `scale`, `look`, `state`), `touch` (`phase`: `down`, `move`, `up` or `gone`, `id`, `x`, `y`), `key` (`phase`, `key`), `size` (`width`, `height`, `scale`), `state` (`state`, after a field) | R-424. `page` is a few lines of ours before the bot's script; what it sends is not trusted, and the app's validators decide. `act` is a tap on the view beside the page |

### 13.21 L91, what the bots do unasked (R-430 to R-459)

Names that wait for their lane, as the rest of this section. Sections 13.19 and 13.20 are kept for other designs.

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L91a | interface | `Attention.offer(item): Decision` | `item`: `{id, bot, space, kind, stage?, class?, subject, clock?, lead?, asked, private?}`. `Decision`: `{channel: 'row' \| 'card' \| 'notify' \| 'urgent', at?, reason?}`. The one function of R-437; L19a installs its first form as L09b's `PushGate` (`CHANGES.md`, entry 318) |
| L91a | tables | `attention_log`, `attention_rates` | The log: item id, kind, class digest, channel asked and given, reason, times; metadata, kept 30 days. The rates: space, kind, class digest, the owner's word (`less` or `never`); metadata. The six counts over 90 days come with the first finder (L91b). Neither holds text |
| L91a | routes | `GET /attention/held?days=`, `POST /attention/less` | The list of R-441, made by code: `rows[]` of `{itemId, kind, at, threadId, bot, space, reason}`, no text. `less` takes `{itemId, word: 'less' \| 'never' \| 'more'}` and needs only the device |
| L91a | tool | `attention` | read: `held`, `rates`. internal_write: `less`, only with words of the owner's own message of this turn, which code compares |
| L91a | reminder | `Reminder.when`, `unless?`, `nag?`, `doneWhen?`, `last?` | The schedule tool accepts a time, a recurrence or a wait. `wait` accepts a message, file, closed find, calendar event and offset, trip segment and offset, weather window or phone arrival or departure. `unless` and `doneWhen` take a tracker row, message, file, closed find or event state. See `scheduler/reminder-form.ts` for the exact fields. The job keeps the condition with its versions and Undo. |
| L91a | grammar | `shared/grammar/{en,halves,names}.json`, `Grammar.read(text, now, zone, parts)` | One reader in TypeScript and one in Swift from the same English tables and the same test list (R-497); the answer is the typed form, a typed change with what it points at (`ReminderChange`, `ReminderRef`, R-496), a new hour for a part of the day, or nothing. `halves` holds the words that decide a bare hour, `names` the weekdays and months of English, German and Spanish for the check of a model's form |
| L91a | state | `owner_state` key `dayparts` | `DayParts`: the hour of each part of the day, the usual time for a day alone in each space, the bare hours he means by the other half, and the counts that teach them (R-494, R-495). Changed by his words and by three corrections alike; read by both apps with no network |
| L91a | route | `POST /reminders/{bot}/{slug}/state` gains `change` | A `ReminderChange` as a new revision: a time, a shift, a span left out, a rule, pause, resume, end of one firing or of all, done, and `anyway` for a firing that its condition kept away. Needs only the device |
| L91a | routes | `GET /reminders/upcoming`, `POST /reminders/held` (L19a); `POST /reminders/{bot}/{slug}/state` gains `snooze` with `words` | The list a device holds (R-448): `firingId`, `rev`, the instant and the local parts, the text, the actions |
| L91a | device | `HeldReminders` in the shared packages | At most 48 pending notices and 10 regions; the store of the rest; acts that wait in the outbox |
| L91a | push, line | `PushBody.held`, `NoticeGone.held`: `{before, ids[]}[]` | Notices that the device set by itself and that are wrong by now, whether they wait or have rung. One that it set from a list with a `seq` of `before` or newer stays (R-612). On `WS /notices` the app answers a `gone` that has an `id` with `got` |
| L91a | push, line | `PushBody.once` | Every push of a reminder has it. The device makes no sound for it where a notice with its id stands already (R-612) |
| L91a | push, line | `PushBody.bot?: Slug`, `PushBody.picture?: Sha256` | The sealed preview may name the visible bot and its current picture. The clear notice stays generic. A device with previews off shows neither. A missing or mismatched picture leaves the ordinary icon. |
| L91a | route | `GET /today` | `{asOf, quiet, next?, parts[]}`; a part is `{name, space?, rows[]}`, its names `needs_you`, `now`, `due`, `coming`, `people`, `prepared`, `space`, `done`, `held_back`; a row is `{id, kind, title, why?, at?, wholeDay?, private?, actions[], more[], on?}` with at most 2 actions, and `on` names what they act on. `registerTodayPart(name, part, rows)`, where `part` is `now`, `due`, `coming`, `people` or `prepared` and `rows` is `(r, space, now, seen)`. No event `today.changed`: whatever changes a row has an event already (CHANGES 976) |
| L91a | card | `digest` | The morning card is Today at its hour; `kind: 'evening'` and `'week'` are the two looks of R-455 |
| L91b | tables | `finds`, `find_history` | A find as R-431 has it, with the columns of section 2. Two of one subject are one find. Content is purged by its account, its person and its card (`finders/purge.ts`) |
| L91b | interfaces | `Finds` (`daemon/src/finders/book.ts`): `offer`, `renew`, `close`, `drop`, `act`, `sweep` | The one writer. Two looks bring what they see: `finders.mail` every 15 minutes and `finders.calendar` every 30, both read only; `finders.tell` every 5 minutes puts cards and ends what is past. Of the calendar code alone decides. Of the mail code finds what each could be about, and `Judge` (`finders/judge.ts`) says which of these are there: one `background` request for a look and a space, no tool, closed answers, on the balance for work beside the owner's (R-436, R-666). The memory pass has no way in |
| L91b | routes, event | `GET /finds?space=&state=`, `POST /finds/{id}/state`, `POST /finds/noticing`, `find.changed` | `yes` with `act` (draft, remind, hold, done), `later`, `not_right`, `dismissed`, `undo`. Device only; nothing is prepared before the owner said yes (R-666) |
| L91b | card | `find` | As section 5 has it; created by `engine`, in a talk of its own for each space, "What I noticed", so that no mail comes into a talk of the owner |
| L91b | tool | `finds` | read: `list`, `why`. internal_write: `act`, with a choice that prepares or closes, never a draft, and only in a run that the owner began and is there for |
| L91b | run | `runs.kind = 'prepare'` | The closed tool list of R-434; origin `find` on every draft it makes. Not built: with R-666 nothing is prepared ahead |
| L91b | policy items | `prepare.day`, `prepare.ahead`, `travel.eta`, `reminders.lists` | 300,000 micro-dollars; 4; `always` or `not_now`; the names of the lists of Apple's app he chose. Not built yet |
| L91b | helper | `maps.eta(from, to, at)` | The system's map service; answers minutes or `unknown`. No other caller. Not built yet |
| W36, built | file | `daemon/src/sources/origins.json` | The rows `forecast` and `towns` (Open-Meteo) and `places` (OpenStreetMap's Nominatim), R-590. Field types `text` and `box`, and `fixed`: what stands in the query of every request |
| 2176 | file, port | row `rates` of `origins.json`; `dayRates`: `today(ctx, {tool, operation, end?})` | The daily list of the European Central Bank, without any field: nothing of the owner is in the request. Gives `{rates: {day, perEuro}}`, the rates as texts of digits; `{why}`, one line for the owner; or `{wait}`, the question whether the bank may be asked. Fresh for 3 hours, kept for 4 days, and older than 8 days it is no rate of today |
| W36, built | tools | `weather.forecast`, `places.find`, both deferred | read, `per_result`: what the service says is `untrusted`, the question for the owner is not; sink `listed_search`. `{place?, usual?, day?, days?, units?}` and `{name?, kind?, near?, nearMe?, at?, units?}`. The answer has facts worked out in code, `sources[]` with a `ref`, `minutesOld`, and a card of the kind `view` when somebody attends |
| W36, built | ports | `forecast`: `isOn()`, `at(place, {space, signal, maxAgeMs?})`, `towns(name, …)`; `openServices`: `state(r, id)`, `turnOn(t, id, by?)`, `kept`, `keep`; `codeViews`: `show(view, ctx, {asOf, untrusted})`; `webCache` | `forecast` is the one way to the weather for the tool, for L91a and for L91b. `openServices` keeps the switch of a service without an account as a row of `accounts` with the kind `site` and no address; it takes the place of a policy item `weather.source` |
| L25c, L25f, built | port | `ownerPlace`: `now({runId, threadId, purpose, signal})` gives `{lat, lon}` or null; `canAsk({runId, threadId})` says whether a phone would be asked, and asks none | Declared in `daemon/src/lookups/parts.ts`, provided by `daemon/src/gateway/place.ts`: it asks with `place.asked` and waits 5 seconds for `POST /place/answers`. `purpose`: `weather` or `places`, chosen by the code of the tool and never by the model; it sets the rounding. Only with the signature `owner_place`, for a run that the owner's own message from that phone has begun, with the app open and in a talk that has read nothing from outside. Called after the owner's yes to the service, once for a question; the place goes out in one request with a bound, for places the widest area at once, and its answer is neither kept nor taken from what is kept. What was found around the owner is `private` with the source `owner_place`. Null: the usual town for the weather, and otherwise the owner is asked for the place in words |
| L91b | system jobs, sections | `finders.evening` (18:30), `finders.week` (Sunday, 10:30); the sections `Noticed` and `The week ahead` of `Brief` | The look back at a day and a week (R-455). The first card only when something of the day is open or comes early on the next; the second only on a Sunday on which no morning card went out |
| L91b | files | `daemon/src/finders/words/<language>.json` | The word lists of R-432, reviewed like code |
| L91c | tracker schema | `capture[]`, `ends?`, `private?` | At most 5 patterns: `{words[], slots[{field, type, unit?}]}`. `ends`: `{on}` \| `{goal: {field, op, value}}` \| `{silence: true}` |
| L91c | module | `capture` | Not core; requires `trackers`. Reads the text of a picture through the port `pictures` of L48b, as `untrusted`; without it, pictures go to the model (R-610) |
| L91c | tool | `tracker.define` gains `row`, `capture`, `ends`; `tracker.upsert` gains `capture` | The first entry with its tracker in one change. A pattern that does not read the owner's own message into the same row is left out and named nowhere. A `capture` that the owner's file holds is checked as the rest of its form is |
| L91c | tools | `ends` in a tool's result | Code has told the owner what came of the call. When all calls of an answer say so and nothing new was said, the run ends with no further request |
| L91c | prompt | volatile field `capture` | For a short statement with nothing that asks: how to write it down. Not in a run that nobody attends |
| L91c | notice codes | `tracker_entry`; `tracker_stopped`, `tracker_again`; `tracker_private` | One entry in one line, with `undo` for its whole change; the owner put a tracker away or took it up again, with `undo`; a tracker that has rows became private with a field that a bot added, with `undo`, which opens it again and takes nothing else back |
| L19 | notice code | `private_work_paused` | Private work of a removed device is paused; `other` ends it for good, `ack` leaves it paused. No name stands in it (R-127) |
| L91c | runtime | `registerTurnHandler(…, { ms?, pictures? })`, `FirstMessage.pictures?` | With `pictures` a handler is asked about messages that bring pictures, and about no others; the rest are asked about messages without one |
| L91c | port `trackers` | `WriteRequest.photo?` | The row was read in a picture that the owner sent with that message: its labels are `untrusted` and its evidence is the `picture` |

**Base worth** (R-438), by kind and stage. The designer changes these at a gate from the month's result and from
what the owner judged; a builder does not.

| Kind | Found | Due soon | On the day or overdue |
|---|---|---|---|
| `promise` | 25 | 50, the day before | 70 |
| `waits_for_you` | 55 | 65, after twice the wait | 70 |
| `no_answer` | 40 | | 45 |
| `bill` | 30 | 65, 3 days before | 80; overdue 85 |
| `renewal` | 35; 55 when it is yearly or 50 dollars and more | 60, the day before | |
| `delivery` | 20 | 35, "arrives today" | |
| `birthday` | 25 | | 60 for a person he wrote to in 90 days, else 30 |
| `expiry` | 50 | 70, the last 14 days | 80 |
| `conflict` | 45; 70 inside 24 hours | | 85 inside 2 hours |
| `change` | 70; 90 inside 48 hours | | |
| `meeting` | 45; 60 for a first meeting | | |
| `repeat` | 30 | | |

**Defaults.**

| Default | Value |
|---|---|
| Channels by worth | under 30 `row`; 30 to 59 `card`; 60 and more `notify`; `urgent` only with a proved clock |
| Unasked notifications | 8 in his day (section 11); 20 minutes between two; 3 a day in the first 7 days |
| Bundles | the morning card; 12:30 when 3 wait or a clock would pass; 18:30 when R-455 allows an evening look |
| Learned hours | quiet hours and working hours move by at most 2 hours, after 14 days |
| Counts | 90 days; three ignored in a row lower a class for 30 days |
| A device holds | 48 firings of the next 14 days; 10 places |
| A nag | 30 minutes; at most 12 in his day; at most 14 days |
| A reminder that waits | 90 days, then one line |
| Preparing ahead | he acted in 24 hours; worth 50 or more; 4 drafts and 0.30 dollars a day |
| A find is kept | 90 days after it ended |
| The first look | 13 months of headers; 500 bodies; 30 days of calendar |
| Offered times | 3, in 10 working days; 6 holds alive; a hold lasts 5 days |
| A tracker put away | after silence of 3 times its usual distance, at least 14 days, then 14 days with no answer |

**What Today needs of the screens** (for the design of section 27, and for L25a and L35a).

1. Today is drawn from `GET /today` alone. No bot composes it, and a bot adds to it only through a registered
   part that returns rows.
2. A row has a title of at most 80 characters, one line of why, a time, at most two actions, and one control
   that opens "Not right", "Less like this" and "Open the source".
3. The order of the parts is fixed by code and is the same on iPhone and Mac.
4. It has four states beside the full one: quiet ("Nothing needs you" and the next thing), offline (its age),
   the Mac cannot be reached (the reminders this device holds are still right), and the first day.
5. A row can be acted on with no network; the act waits in the outbox and the row shows that it waits.
6. A locked device, a widget and a notification show counts and no text of a row; a private row shows no detail
   even where previews are on.
7. An open app shows a change inside 1 second; nothing on the screen polls.
8. Each row is one element for VoiceOver with its actions as actions; it reads right at the largest text size.
9. No control on it sets anything: no switch, no picker, no form.
10. The same data makes the morning card, the evening look and the week look, so the three and the screen never
    disagree.

### 13.22 L92, the house (R-460 to R-489)

Names that wait for their lane, as the rest of this section. None of them stands in the tables of sections 2 to 8
before its slice is merged. **The rows of L92a are in force**: they stand in sections 2 to 8, in `proto/schema/` and in
`daemon/src/house/ports.ts`, which hold where a row here says it otherwise (CHANGES 435 to 439).

| Slice | Kind | Name | Holds |
|---|---|---|---|
| L92a | process | `xinu-house` | The program of R-462, with its ports: `HelperPort` (the mark, secrets by name, start and stop), `SignSource` (what was heard) and `LocalDialer`. In L92a the tests start it, the ports have fakes behind them and the dialer is given the loopback prefixes |
| L92j | process | `xinu-house` on the host | The second child of the helper, inside its profile. Its bundle path and digest stand in the sealed manifest beside the daemon's |
| L92j | helper, in force | `system.network_mark`, `daemon.network_moved`; `house.start`, `house.stop` | The mark: `{mark, link: 'wifi' \| 'ethernet', since, passing?}`, no name of a network. `passing`: nothing tells it from another one, so the mark is good for this connection alone (R-628, point 9). Both methods carry `{mark?, unknown?}`: without a mark this Mac is in no network, and `unknown: true` says that nobody can tell yet. For a start the daemon listens at `run/house.sock`, for this one start alone, and gives `house.start(word, mark)` a word of 32 random bytes and the mark of the home that the owner confirmed. Xinu Host starts nothing in another network (`conflict`), connects there when the daemon that it runs is the one that listens, says the word on a line, and starts the child with that connection as its descriptor 3; the descriptor 4 leads to the keys of the house in Xinu Host. One child at a time: a second start ends the first. After a fall nothing is started before `xinud` asks. A build without the profile answers `unsupported` |
| L92j | line from Xinu Host to `xinu-house` | `{"waysOut": ["192.0.2.1", "fe80::1%en0"]}` on the descriptor 4 | The address of every router of the network that this Mac stands in, of IPv4 and IPv6, a link-local one with its interface behind `%`. It is the first line after each start and comes again at each change. `null`: not known, which also holds before the first line, after a list that cannot be read whole, and once Xinu Host has gone; an empty list says that there is no router. `WaysOut.isOne(address)` in `daemon/src/house/local/ways-out.ts` answers yes, no, or null for "not known", and whoever asks refuses then too. It serves to refuse these addresses alone and goes from Xinu Host to this program only: not to `xinud`, and into no log, no prompt and no app |
| L92j | line from Xinu Host to `xinu-house` | `{"home": {"interface": "en0", "v4": "192.0.2.9", "v6": "fe80::9%en0", "prefixes": ["192.0.2.0/24"], "routes": [{"prefix": "fd00:2::/64", "router": "fe80::1%en0"}], "own": ["192.0.2.9", "fe80::9%en0"], "until": 1800000045000}}` on the descriptor 4 | What the house may reach (R-628). `v4` or `v6` may be `null`, not both. `own` is every address of this Mac but the loopback ones, 256 at most, and is required. `until` is a time of day in milliseconds, 45 seconds away. It comes after `waysOut` at each start, at each change of the network and every 30 seconds. `null`: not known, which also holds before the first line, after `until`, after a line with one part that no home has (the networks of the example are none: a real line has private ones alone), and once Xinu Host has gone. Nothing is reached then. `HomeNews` in `daemon/src/house/local/home-news.ts` reads it. Not to `xinud`, and into no log, no prompt and no app |
| L92j | helper | The refusals of `house.start` | In force: `unsupported` in a build without the profile, `conflict` in another network, after a Stop, while the daemon ends and when an earlier program does not, `tool_failed` for a signature, a folder or a listener that is not ours, `invalid_argument` without a mark. To come: `not_this_installation` where R-486 says so, `permission_missing` when Local Network was refused |
| L92d | process | `xinu-near` | R-631: HTTP or pinned TLS to one thing at home, `--port <port>`, descriptor 3 to `xinud`, descriptor 4 for `waysOut` and one connected socket per request. One process for each thing and port, four at once at most. Its seam is `lanes/L92-near-seam.md`. Off in a release |
| L92d | helper | `near.start { slot, port, word, mark }`, `near.stop { slot }` | As `house.start`, for the places 1 to 4, each with a way in of its own: `run/near<slot>.sock`. `mark` is the network for which `xinud` asks: in another one, or when none is known, the answer is `conflict` and nothing starts, and when the network becomes another one the program ends. Xinu Host fixes the port for the lifetime of the program. A build without its half answers `unsupported` to `near.start` and `ok` to `near.stop` |
| L92d | helper | `near.connect { slot, word, id, address, interface, by }`, `near.finish { slot, word, id }` | The daemon asks for one connection per request after the program is ready. Xinu Host checks the numeric address and interface, connects and hands the socket to that program. It learns no device name or key. The word identifies the start, the id identifies the request. Finishing a request shuts down the socket. |
| L92d | line between `xinud` and `xinu-house` | `where { key, known? }` | `{ found: 'here', address, port, interface }`, or `{ found: 'none' }`, or `{ found: 'twice' }` when one key is heard at two addresses, two ports or two names of a host. Of one device an address of IPv4 comes before one of IPv6. `known` is the SHA-256 of the address where it was last: there one second of listening is enough, else it is two |
| L92d | meta | `house_near:<key of the thing>` | `{ homes: { <the first 16 signs of the SHA-256 of the mark>: { is, ask: { to, card } \| null, askedAt, no: { to, at }[], isNews } } }`, 8 homes at most: the address for which the key was handed over last, or that has answered without one; the one that a card asks about, and when the last card was made; those that the owner said no to, 16 at most and each for a day; and whether the owner has still to hear that the thing has moved. Each address is its SHA-256; a home has few addresses, so who has the row can find it by trying them all. It goes with the connector |
| L92a | secret names | `house.fabric`, and `house.link.lost` for the keys of devices that nobody knows any more. Xinu Host takes no other name; a driver for a bridge with a key of its own adds its name there | The fabric's root key and our controller's keys; with the driver `hue`, a bridge's key, which the bridge gives after its button was pressed. A bridge that speaks Matter has no key of its own. `xinu-house` writes and reads them through the helper by name and never through `xinud`. No connection of L36 and no form is involved |
| L92d | secret names | `connector.<account id>` for a maker's account, a Home Assistant's token, a relay's password | What he typed on the secure form of L36. A local driver reads it through the helper by name |
| L92a | channel | `find`, `pair`, `unpair`, `forget`, `act`, `read`, `describe`, `stop`; events `candidate`, `state`, `reach`, `paired`, `anew` | JSON lines over the socket pair, typed in `proto/house/`. `unpair`: `{ref, last?}`, where `last` says that no device is left after it, and only then the key goes. `forget`: every device, every key and every file, answered by `{unanswered}`. What `describe` says of a part that nobody listens to has `isOld`, with the time at which it was heard; a link of which only a part was heard has `isPart`; `isUnread` says that the program may hold more than it says now, and `anew` that it is worth asking again (R-634). `find` fails with `not_permitted` when macOS refuses the local network. `act`: `{id, part, ability, value, quiet?, authority?, deadlineMs}`, where `quiet` puts a lamp that is off to a value and leaves it off, answered by `{id, result: 'confirmed' \| 'sent' \| 'no_answer' \| 'refused', at}` |
| L92a | interface | `HouseDriver` | `{ name; find?(signs): Candidate[]; pair(c: Candidate, proof: PairProof): Promise<Paired>; unpair(device): Promise<void>; parts(device): Part[]; act(part, ability, value, signal): Promise<ActResult>; read(part): Promise<State[]>; watch(device, tell: (s: State) => void, reach: (r: Reach) => void): Stop }`. Registered in `xinu-house` by name; a cloud driver registers in `xinud` with the same shape |
| L92a | types | `Candidate`, `PairProof`, `Part`, `State`, `Reach` | `Candidate`: `{key, sign, driver, kind?, maker?, shown, known: boolean}`; `shown` is untrusted text of at most 64 characters. `PairProof`: `{code}` \| `{button: true}` \| `{entries}` \| `{}`. `State`: `{part, ability, value, at, source: 'told' \| 'read' \| 'set' \| 'assumed'}`. `Reach`: `{device, state: 'ok' \| 'no_answer' \| 'sleeping' \| 'away' \| 'unconfirmed', since}`; `away` is a local thing while the host is not at home, `unconfirmed` a guarded part whose act got no report |
| L92a | tables | `house`, `house_rooms`, `house_links`, `house_devices`, `house_parts`, `house_groups`, `house_names` | `house`: `name`, `place_label`, `lat_tenths`, `lon_tenths`, `tz`, `marks` (json, at most 2), `keeper` (the bot of the composer). Rooms: `id` (`rm_`), `name`, `ord`, `name_by?` (from L92d). Links: `id` (`hl_`), `driver`, `kind` (bridge, hub, fabric), `name`, `reach`, `reach_since`, `added_at`; no key. Devices: `id` (`dev_`), `link_id?`, `account_id?` (from L92d, for a maker's cloud), `driver`, `maker`, `model`, `room_id`, `kind`, `reach`, `reach_since`, `added_at`. Parts: `id` (`prt_`), `device_id`, `name`, `name_by` (device, owner), `runs?` (what he says a plug runs; its icon), `kind`, `abilities` (json), `class_floor`, `choice` (always, ask, never), `choice_body?`, `limits` (json), `leave_alone`, `ord`. Groups: `id`, `name`, `kind` (group, scene), `members` (json: parts, with values for a scene). Names: `part_id` or `group_id`, `alias`, `uses`. All content; purged with the house |
| L92a | tables | `house_state`, `house_log` | State: `part_id`, `ability`, `value`, `at`, `source`; one row a part and ability. Log: `id`, `at`, `part_id`, `ability`, `from`, `to`, `cause` (`you:<device>`, `bot:<run>`, `rule:<occurrence>`, `switch`, `maker`), `t_tap?`, `t_in?`, `t_out?`, `t_ack?`, `result`, `card_id?`, `left_out?`, `after_silence?`. Content; rows 30 days, then `house_days` (`part_id`, `day`, counts, a meter's sum) for 13 months |
| L92a | signed bodies | `house_remove`; `house_no_heat` | The first has no field of its own; the second is `{part, name}`, with the name as the sheet showed it. Both on the signing sheet, each with its case in `proto/vectors/` |
| L92j | signed body; `HouseView.network?` | `house_network`; `{mark, link, since, asks: 'first' \| 'changed' \| 'no', passing?}` | `{mark, at, passing?}`, asked by the question itself with the system's Face ID or Touch ID, as `house_act` is, with its cases in `proto/vectors/`. `network` is there while the server stands in one that is not called home: `first`, they never said where that is; `changed`, they have a home and this is another network; `no`, they said that it is not. `passing`: a yes is good until the connection breaks |
| L92c | signed bodies | `house_act`; `house_choice` | `{part, ability, value, at, nonce}`, good for 30 seconds and one use, asked by the part's own sheet or by the proposal card with the system's Face ID or Touch ID and no signing sheet; the line the system shows is made by code from the same fields ("Unlock Front door"). `{part, name, choice}` or `{part, name, min, max}`, on the signing sheet; it stands until it is taken back, its key is dropped or a copy is restored, and it is kept whole (`house_parts.choice_body`), since `xinu-house` checks it at each act that rests on it. Each with its case in `proto/vectors/` |
| L92a | routes | `GET /house`; `POST /house/act`; `POST /house/read`; `POST /house/find`; `POST /house/pair`; `DELETE /house/devices/{id}`; `POST /house/network` **K**; `PATCH /house/parts/{id}`, `/house/rooms/{id}`, `/house/groups/{id}` | `GET /house`: `{asOf, place: 'here' \| 'away' \| 'unknown', line, rooms[], parts[], bare[], groups[], candidates[], often[]?, counts}`; a part is `{id, room, name, kind, icon, abilities, state[], reach, class, choice?}`. `often`: the parts the owner used most in the last 14 whole days. `act`: `{part \| group, ability, value, tTap, until, signed?}`, answered when the device confirmed or after its deadline. `pair`: `{candidate, proof}`; a code is read from the body and written nowhere. All need the device; `act` on a `guarded` part needs `house_act`. A speaker whose limits.plays names them takes next, radio, alone, {step} and {with: part} for media, and PATCH /house/parts/{id} takes loudest, the volume above which nothing sets it (CHANGES 1380). A part with `ofAccount` came with an account of its maker, so `DELETE` refuses it and it leaves with that account in Connections (CHANGES 1406) |
| L92a | event | `house.changed`; `house.now` | Ids of parts, rooms or candidates, never a value; stored. The values themselves, live only: no reading of a sensor is ever a row of `events` |
| L92a | card | `house` | `{line, parts[] (at most 6), more?, undo?}`; typed data that the app draws with `RoomsTile` (L92i). Created by `engine` and by the tool; its fallback text is the line |
| L92a | tool | `house` (deferred) | read: `find`, `read(room? \| part? \| group?)`, `explain(part, around?)`. external_effect: `act(parts \| group, ability, value)`, `scene(name)`. internal_write: `name(part, alias)`, `room(part, room)`, `group(name, parts)`, `runs(part, runs)`, `save(name, parts?)`, `rule(HouseRule, name)` from L92b, which proposes through L19's `Automations.propose`. A model is given ids and names, never a key or a code |
| L92a | grammar | `shared/grammar/house.<language>.json`, `HouseCommands.read(text, house): Command \| null` | One reader in TypeScript (L92a) and one in Swift (L92e, for Siri) from the same tables; null when a word is left over. The handler `house` of `TurnHandlers` calls it (R-475). From L92c on it reads "unlock", "open" and "disarm" with a name, and code makes the proposal card with no model |
| L92i | Swift | `RoomsTile`, `RoomsPartSheet`, `RoomsModel`, `RoomsAdd` in the shared package `XinuRooms` | The tile, the thing held, the data of Rooms and the screens for adding a device; used by the card `house`, the page, the strip on Home and, from L92e, the widget. Nothing of `XinuKit` is used, and no view's schema names them |
| L92a | files | `daemon/src/house/signs.json`; `home/house/` | The Bonjour types that are listened for; reviewed, in the signed build. `home/house/` holds what he may read and version: `rooms.json` (names and order) and, from L92d, `connectors/` |
| L92a | error codes | `house_away`, `house_no_answer`, `house_refused`, `house_not_home`, `house_too_late` | The process is not running; the device did not confirm; the class or the choice forbids it; no confirmed home network; the act came after its `until` and was not done |
| L92a | module | `house`, not core (R-101) | Requires the ports `policy`, `cards`, `purge`, `turnHandlers`; provides `house`. L92d adds `connections`. With it off there is no process, `GET /house` answers `{place: 'unknown', parts: []}` and nothing else changes |
| L92b | automation | `job: { runner: 'house', params: HouseRule }`; `Trigger` gains `{ kind: 'house'; when: HouseWhen }` | `HouseRule`: `{ when: HouseWhen \| null; onlyIf?: Cond[]; do: Act[]; except?: PartId[]; then?: { after?: seconds; at?: 'sunrise' \| 'sunset'; do: Act[] }; window?: seconds }`; `when` is null when the trigger is one of L19's own. `Act`: `{ part \| group \| scene, ability?, value? }`. `HouseWhen`: `{sun: 'rise' \| 'set', offset}` \| `{presence: 'i_arrive' \| 'i_leave' \| 'first_arrives' \| 'last_leaves'}` \| `{sensor: part, what, op?, value?, margin?}` \| `{state: part, ability, is, for?: seconds}` \| `{scene: id}` \| `{button: part, press}`. `Cond`: `{between: [time, time]}` \| `{sun: 'up' \| 'down'}` \| `{home: 'somebody' \| 'nobody'}` \| `{state: ...}` \| `{sensor: ...}` |
| L92b | functions | `checkRule(rule, house): Fault[]`; `sentence(rule, house): Span[]`; `replay(rule, days): { looked: days, runs: instant[] }`; `overlaps(rule, others): Overlap[]` | All code. `Span` is text or a pill with the field it edits; the sentence of R-479 is made from it on both apps |
| L92b | table, route | `house_presence`; `POST /house/presence` | `device_id`, `state` (home, away, unknown), `at`; 30 days, then `unknown`. The body is signed by the device as every request and refused when older than 2 minutes for a rule of R-478, point 4 |
| L92b | `ProposedRule` | `presence?` | `told` or `untold`, only for a rule that goes by who is home: whether any phone of the owner said so when the card was made. `untold`: it starts nothing until one does, and the card says that |
| L92b | turn handler | `house_why_not`, order 42 | "Why did [part] not go off?", "why did [routine] not run?": answered by code from the rules, their starts and `house_log`, with no model request. Of a rule that this chat may not show it says only that there is another one |
| L92b | platform | `Platform.home?: HomeWatch` | `region: HomeRegion` (permission, ask, find, watch, news, awake) and `records: HomeRecords`; nil on a Mac. `Client.home?: HomeDesk` tells the server |
| L92b | finder | `house_repeat` | `Habits.heard(t, news)`, called with every turn of a thing in the transaction that writes it. As built it stands alone: `registerFinder` of L91b is not there yet. It makes one card of the kind `proposal` with `rule.offer`, the sentence that asks, and `resolve` with `reject` is "Do not offer again" |
| L92b | view source | `house` | `registerViewSource('house', ...)`: state, daily sums, counts of the log; read only |
| L92c | port, line | `HostSide` says `{"approvals": {epoch, keys: [{id, device, pub}]} \| null}` to `xinu-house` | Over the pair of descriptors of `secrets`, at the start, at each change and every 30 seconds. `xinud` never says it. Without it nothing guarded goes out |
| L92c | notice | `house_opened`, urgent | A rule of the owner's has opened something because they arrived. `other` closes it again: its `label` is "Lock", "Close" or "Turn off", and its `about` the part |
| L92c | view | `ChoiceControl` of L81a, on a part | The same control; a widening posts `house_choice` |
| L92c | policy | `Risk` gains `house_guarded`, a floor; `registerSubjectRule('house', 'act', ...)` | Set by the tool's facts from `house_parts`; the unattended gate refuses it. For an act that carries it the rule reads the context's labels as the daemon recorded them: with `untrusted` among them it answers `refuse` with `house_refused` and the sources, before any ask, card or notice is made. The same check stands in `Automations.propose` for a rule with a `guarded` act and in the action of a view |
| L92c | card | `house` with `ask.kind` `sign` | No card of the kind `approval`, as that one signs the digest of an action of a run, and here the owner signs the act itself. Made only in a run whose labels hold no `untrusted`. The main button is the refusal in the part's own words ("Keep locked", "Keep closed", "Keep armed"); the quiet one is the act, once ("Unlock once"), and it asks for his face at once |
| L92d | file | `daemon/src/house/makers.json`; `daemon/src/house/makers/<slug>.json`; `home/house/connectors/<slug>.json` | The makers' list of R-463, reviewed, with `checked` for each row. A described connector: `{ name, maker, base: {device} \| {origin}, auth, requests[], abilities[], stream?, readEverySeconds? }`, checked by `checkDescription`; its form is `Description` in `daemon/src/house/describe/check.ts`. The second place holds those that are shipped (CHANGES 970). A row of the first: `{ name, names[], needsThing?, signs?, checked, routes[{ by, says?, some?, steps?, service? }], said? }`, `by` one of `matter`, `account`, `driver`, `local`, `cloud`, `home_assistant` (CHANGES 971) |
| L92d | field, notice, port | `HousePart.untried?`; notice code `house_step`; `Connections.offer(t, { runId, messageId }, service)` | It came through an account, and no act was confirmed yet: a bot moves it only on the owner's order. A rule of theirs may too, and the first act that is confirmed ends it (CHANGES 2175). One step of the helped way, whose place is in `meta` under `house_step:<card>` until the card ends. The offer card of L36, made by code for words of the owner that name the service (CHANGES 971) |
| L92d | tool, meta | `house.describe { description }`, risk `install_extension`; `house_connector:<slug>`; `Tool.looksUp?` | A described connector for one https host, checked by `ownDescription`. Kept is the text that the owner signed, and nothing else is in force; the file in `home/` is a copy. Its slug begins with `own_`, and its service is `house_maker.own_...` (CHANGES 972) |
| L92d | connection | descriptors `house_maker.<slug>` (a source of the kind `house_maker`): beside the described ones `hue`, `shelly`, `hass`, `hass_away`, `smartthings` | A maker's account, a Home Assistant's token, one thing at home: each a row of `accounts`, entered on the secure form. For a thing at home `accounts.config` has `thing` (its key in the list of what is heard) and for a bridge `pin` (the SHA-256 of its certificate); it is added by a tap in Rooms and is not offered in Connections. A bridge's button is no sign-in of L36: the house asks for its key every 2 s for 30 s (CHANGES 1901, R-674) |
| L92d | line between `xinud` and `xinu-near` | `cert { name, pin }`, `seal`, `failed: "stranger"` | `lanes/L92-near-seam.md` (CHANGES 1901) |
| L92d | field | `HouseCandidate.way` = `nothing` for `hue`, `shelly`, `home_assistant` | Where things at home are spoken to, code of ours adds these with a tap, and `maker` names them. Elsewhere it stays `none` (CHANGES 1901) |
| L92e | intents | `SetPartIntent`, `LockPartIntent`, `RunSceneIntent`; the controls `PartControl`, `LockControl`, `SceneControl`; widgets `RoomsSmall`, `RoomsMedium` | App Intents in `apps/ios/HouseIntents`, built into the app and its widgets and run in the app alone (R-673). `Client.atHome` of `XinuSync` sends what a tile sends. Locking asks for an unlocked phone; no intent unlocks |
| L92g | node | namespace `house` of `node.capabilities` | The channel of `xinu-house`, carried over `WS /node`. As built: section 13.28 |
| L92h | system | `Use` gains `{ device: DeviceId; ... }` | A request of a built connector that the daemon hands to `xinu-house` for that device alone |

**Defaults that come with it.**

| Default | Value |
|---|---|
| A search stays open | 30 seconds |
| A tile goes back when nothing confirms | 3 seconds, and 30 for a lock, a blind, a door and a valve; a `guarded` act says so after 10. A later word still counts for 10 minutes |
| The numbers of a part in the log of the house | one in 15 minutes |
| Names of things that are heard, listed and read | 500; 8 reads at a time |
| A sentence is asked about first | when it waited for more than 2 minutes |
| An act is tried | 10 seconds, then twice more, for a rule; once, for 3 seconds, for a tap |
| A device that cannot tell is read | on opening a screen that shows it; at most every 5 minutes for a waiting rule |
| A missed firing is still run | inside 5 minutes of its time |
| Acts from bots and rules | 30 a minute for a part, 120 for the house |
| A thermostat's limits | 16 and 25 degrees |
| A phone's word on presence counts for an unlock | 2 minutes |
| The log in full; the days as counts; presence | 30 days; 13 months; 30 days |
| `xinu-house` | 150 MB with 40 devices; restarted after 1 to 60 seconds |
| New devices offered | one card; three or more in an hour as one |
| A habit offered | after 3 equal days; one a week; worth 20 |

**What Rooms needs of the screens** (for `DESIGN.md`, section 16, and for L25a and L35b).

1. Rooms is drawn from `GET /house` alone. No bot composes it, and no view of a bot carries a tile that acts.
2. A tile has a name of at most 24 characters, on one line where it fits and on two where it does not, one line
   of state, an icon by kind and five looks: on, off, waiting for the device, not answering (or out of reach),
   and not known, for a guarded part that did not confirm.
3. A tap sends a value and never "toggle". The tile shows it at once only where R-472 says so.
4. Every value on the screen can say its age; an old one is never shown as fresh.
5. A `guarded` part acts only on his signature: from its own sheet, which the app draws and no bot can raise or
   draw on, with the system's Face ID or Touch ID at once. Nothing in Rooms imitates the signing sheet of section 11.
6. An open app shows a change inside 1 second; nothing on the screen polls.
7. The same data makes the strip on Home, the card `house`, the widget and the control, so they never disagree.
8. A locked device, a widget and a notification show no history and no line of the log.
9. It has four states beside the full one: nothing paired, the host is not at home, reconnecting, and the Mac
   cannot be reached (the last values with their age).
10. Every word or pill that acts has a touch area of at least 44 by 44, and neighbours that act are 12 apart.
11. Each tile is one element for VoiceOver ("Big lamp, on, 62 percent") with "Turn off" and "Adjust" as actions.

### 13.23 The next lanes, part 4 (R-508 to R-514)

| Name | Lane | What |
|---|---|---|
| L24, L93 | L24 | The two lanes of R-508. Where a table of this file gives a tracker name to L24, it is built by the lane that R-508 gives it to: tables, tool, routes, `writeRecord`, `Answers` are L24's; the templates' extractors, `MetricClaims`, the gates and `car-reminders` are L93's |
| `tracker.fill` | L24 | internal_write. `collection`, `source`, `columns`; answers `{written, changed, leftOut, emptied, proposals[], undo}` (R-511) |
| `tracker.upsert`, `tracker.remove`, `said` | L24 | The sentence in which the owner told the bot to do this: one or more whole sentences of the message that this run answers. For other words a `question` card asks what would be done, with `Yes` and `No`, and the call goes on with the answer; a figure goes on its own card. With them a value of the owner is replaced, an `owner_only` field is set and a booking is removed, with one line and an Undo (CHANGES 1798) |
| `writeRecord(..., said?)` | L24 | The id of the owner's own message. Checked in the same transaction; any other caller gets `policy_blocked` (R-510) |
| `private`, `when`, `also` | L24 | Keys of a tracker's schema file: private to its writers and the primary bot; the words a template is for; other names of a field's column |
| `owner_only[]`, `primary` among `writers[]` | L24 | Keys of a tracker's schema file: fields that only the owner writes, on a device or by an order in the talk (`said`); the first bot, whichever it is |
| Port `trackers` | L24 | `writeRecord(t, w)`, `undoChange(t, changeId, deviceId)` and `rows(r, {space, collection, bot, view?, where?, sort?, limit, after?})`, which gives the rows as they are now with their count and labels. For the trigger of L19b, the views of L90b and the rows of L41a |
| Port `answers` | L24 | `Answers` of the L24 brief, for L46a. `value` reads the row again at each call |
| Notice `tracker_filled` | L24 | What one `fill` did, with Undo for all of it |
| `about`, `kept_by` | L43a | Keys of a template: what `list` tells a bot of how to write into it; the part of the daemon that answers for what may stand in its rows. While that part is switched off, only a hand writes there |
| `trackers.keep(name, keeper)` | L43a | The port through which a part answers for its templates. `Keeper`: `row` (the write as it is made, or `policy_blocked`), `isOlder`, `age`, `names` (headers of an export), `list` (its rows, or the check it fails) |
| `tracker.fill`, `every` | L43a | For a tracker that is kept: what the owner said of every line, as `account`, `as_of`, `currency`. A file that fails answers `invalid_argument` with `{reason: 'check', check}` (R-593) |
| `older`; `old` | L43a | The answer of a write that is older than what stands; beside a row of `query`, what has to be said with it because of its age |
| `WholeArgs.names`; `WholeTable.around` | L43a | The parser of tables looks for the header by names that are known, and hands on the facts above and below the table |
| Module `money` | L43a | Not core; requires `trackers` |
| `holding-lots`; `dates` | L43a | A tracker with a row for each lot (`account`, `instrument`, `lot`, `quantity`, `cost`, `bought`, `as_of`), written only by a `fill` of `holdings`; how the files of a bank write a day, `day_first` or `month_first`, in `money-accounts` |
| `bank_ref`, `bank_text`, `bank_date`, `bank_amount`, `maybe_same_as`, `other_than` | L43a | Fields of `money-transactions` that code alone writes: the bank's lines of a payment that the owner said, one a line; what it booked in another currency; the marks of lines that may be the same, and of those that are not. `A + B` are lines that are one payment only together (R-592) |
| `twice` | L43a | Beside a row of `query`: it may count a payment for the second time, so it is left out of a sum. `Keeper.doubt` gives the sentence |
| `sums`, `leftOut`, `oldInSums`, `noAmount`; `ids` | L43a | In the answer of a `query` of a tracker whose `Keeper.adds` names fields: `sums[]` of `{field, sum, rows, belowZero?, aboveZero?}`, one for each currency, over every row that fits; `leftOut` `{rows, amounts[], why}`; `{rows, first}` for old figures; how many rows had no amount. `ids[]` (at most 500) chooses rows; one that is not there is `invalid_argument` |
| `oneSumIn`; `oneSum`, `rates`, `noOneSum`, `oneSumNote` | 2176 | `tracker.query`, only when the owner asks for one sum over several currencies; not for figures, nor for a tracker without money. `oneSum[]` of `{field, sum, parts[] {of, is?, rate?}, notInIt?[]}`: code converts each currency as a whole and rounds it once, so that the parts add up. `rates` `{day, source, url}`. `noOneSum` says in one line why there is none. The `sums` per currency always stand beside it. With `oneSumIn` the fields of the type `money` are added up also where no part keeps the tracker |
| `trackers.rows(..., forSums?)` | L43a | For whoever adds up without looking at marks, as the source `tracker` of a view does: through `Keeper.counted`, an amount that another row may have already is not there, and `maybe_same_as` says so |
| `money_asked` | L43a | The key of `meta` with the questions that wait, by card: `{space, said, lines[], groups?, options[]}`. Ids alone; a purge finds the cards by `said` and `lines` |
| `tracker.fill`, `waiting` | L43a | A file that only the owner can read in one way: `Keeper.list` throws `AskFirst`, `fill` puts a question card and waits for the owner, and the answer lets the same call go on. `ReadList.also` gains `gone`, the keys of rows that the file does not have any more |
| `trackers.sheet.note`, `trackers.sheet.back` | L43a | What code finds out about a row beside what it holds, and a row that code had taken away and brings back. For the module `money` alone |
| `Evidence.kind` | L24 | Gains `picture` beside `file` and `connection` |
| Orders of `registerTurnHandler` | L05, L14, L81b, L89a, L91a, L91c | 2 a guest called with @name (W44), 5 tasks, 10 the model's switch, 20 reminders, 30 capture (R-509), 31 capture from pictures (R-610), 40 the house (R-527), 50 a lost phone (the vault, entry 762). Two at one number are refused at the start |
| `wiki_pages.kind` | L38 | `person`, `company`, `project`. `trip` is not built (R-512); section 2 reads so |
| `POST /wiki/{space}/pages` | L38a | Body `clientOpId`, `name`; or `pageId` with `kind`, with `alias` or with `domain`. Answers `{pageId, kind}`. Replaces the body of section 4 |
| `wiki.offer` | L38a | One row of Today for a space, once for each kind. What the owner has said no to is `meta.wiki_offer`; the row opens the screen `wiki` of that space |
| `learn.offer` | L27b | One row of the week look for a bot, at three findings; its "No" is a `tombstones` row of 90 days |
| `ImportRequest.defaultZone?` | L15 | Optional. Left out, the daemon fills the owner's zone (R-514) |
| `GET /imports/{id}/list`, `POST /imports/{id}/keep` | L15 | The list to tick, and the one tap: `{clientOpId, proposalIds[]}`, each accepted as L12 accepts a memory proposal; a sensitive or contradicting id in it answers `conflict` and keeps none of the call |

### 13.24 The gaps that got a home (R-515 to R-518)

| Name | Lane | What |
|---|---|---|
| `WikiFeed`, `FeedItem` | L38c | One file for each of `mail`, `slack`, `telegram`, `event` in `daemon/src/wiki/feeds`. A feed is there when the port behind it is: `mail`, `slack`, `telegram`, `calendar`. `text` follows with the connector of texts. `scan(a, day, under, look)` gives the items of one day of the owner, and `wholeDays` says that a day is read once it is over. `wiki_sources.kind` gains those four and `found`; the row gains `by` |
| Ports `telegram`, `texts` | L37a, L23, for L38c | `{ connector }`: what reads the chats and the texts. Nothing in them sends |
| Port `extensions`; job `plug-ins.newer` | L28b, for U6 | `lookForNewer()`, once a day at 03:50: whether a repository from which a plug-in or a skill came has something newer. It only puts that before the owner (R-676) |
| `wiki.<space>` | L38c | Its signed value lists every kind that is read; one offer and one signature for each kind |
| `sheet_links`, `sheet_base` | L94 | Content tables: the link of a tracker and a sheet, and what each line held at the last step |
| `aims` | W9 | Content table: a number that the owner wants to reach with a tracker (R-653) |
| `work_behind` | L94, L19b | No content: which runs brought about what code has done |
| `tracker.link`, `tracker.unlink` | L94 | internal_write. `collection`; `link` with `said` and `goes?` (`in`, `both`); the sheet is the one that the last `fill` read (R-594). `not_said` without `said`; for words that are no whole sentence of the message a `question` card asks. `list` has `follows` (`file`, `state`, `why?`) beside a tracker. `fill` takes `{fileId, account?}` of a sheet online, or its https address, as `source` too (R-629) |
| `tracker.aim`, ready view `aims` | W9 | internal_write; `deletes` with `drop`. `collection`, `goal`, `unit?`, `counts` (`entries`, `sum`, `now`, `more`, `less`), `field?`, `where?`, `every?`, `until?`, `words` (`number`, `time`: quoted from the message that the run answers, else `not_said`); `aim` with only what is new, or with `drop`. Gives `aim` and `shown`. `list` and `query` have `aims` (`aim`, `says`) beside a tracker (R-653) |
| Module `sheet-links`; port `sheetLinks` | L94 | Not core; requires `trackers` and `ownJobs`. While nothing reads files, no step is taken. `remember` (after a `fill`; `place: null` when the sheet cannot be followed), `isShut` (whether the owner alone can open a sheet online), `follow`, `followFill`, `stop`, `of`. While it is off, nothing is followed and the links stay |
| `cloudFiles.people(a, fileId, signal?)` | L36c, for L94 | Who can open a file beside the owner: `{people}` by their addresses, `open` when one of them is no person with an address, `unknown` when nobody can say it |
| `cloudFiles.writers(a, fileId, since, signal?)` | L36c, for L94 | Who beside the owner wrote a version of a file after the state `since`, in the same form as `people`. Google puts edits that lie close together into one version, which names the last writer alone. `unknown` at Microsoft, whose versions have no address, and when that state is not kept any more |
| Job `follow_sheet`; source `registered:sheet` | L94 | What sets a step off: one automation for each link, with `{link: '<space>/<collection>'}` as the parameters of both and nothing of the file (R-594, points 9 to 11). `follow_sheet` is the one job of `ownJobs` |
| Notices `sheet_follows`, `sheet_step`, `sheet_held`, `sheet_review`, `sheet_stands` | L94 | It follows a sheet now (`undo`); a step replaced what was changed here, or was asked for (`undo`); it does not follow for now, and why (`use_now`, `unfollow`, and for a sheet online `go_on`); what others may have written in a sheet online, with what it would change (`use_now`, `unfollow`); it stands still with its automation, and why (`go_on`, `unfollow`), one for each link, remembered in `meta` under `sheet_stands:<link>`. `tracker_filled` gains `follow` when the file can be followed |
| `tracker.upsert`, `extractor` | L93 | `pipeline` or `booking`, with `collection` and `source` and nothing else: `source` is an item that the check of this run has found, such as `item-1`. Code reads it and asks one question of its own; the answer adds `empty[]`, the fields of which it says nothing, and `shown` when the owner has a card (R-635) |
| Gate `pipeline.participant` | L93 | For the triggers `message` and `calendar` (`after`). Wakes a run with numbered items when an investor wrote or was met, else `gated_out` with no model |
| Gate `booking.candidate`; `MessageEvent.booking` | L93 | For the trigger `message`. Wakes a run for a proved sender on `booking_domains`, or for a mail with a word of a booking in its subject and a day in its text, which is what `booking` says (R-636) |
| Trigger source `car-reminders`; job `trips.remind` | L93 | Reminders of a rented car and of what changes within 48 hours, by code. The event holds a key and no word: `car:<record id>:<pickup or return>:<UTC>`, `soon:<record id>:<rev>`, `asked:<record id>:<proposal id>` |
| `JobParts.anyHour` | L93, in L19 | What the job tells passes quiet hours and the daily cap, six times a day at most and never for an automation that a bot made |
| Section "Deadlines"; `BriefSection(space, now, since)` | L93, in L19 | What begins or ends today, what mails have changed since the last morning card, and steps that are due. `since`: when that card went out |
| `value: now` in a view | L93, in L24 | A `datetime` is held against the moment of the look, by `lt`, `lte`, `gt` or `gte`. A row without that time counts as not over |
| `send_card`, `trip` | L93 | `{trip}`, the name of the journey alone. Code makes the segments and the gaps from the rows |
| Job `pipeline.friday` | L93 | One `table` card from rows and their history: overdue, no contact in 14 days, stage changed in 7. No card with nothing to say, and no model |
| Job `tracker.list` | L93 | The rows of one tracker that fit (`collection`, `where?`, `sort?`, `columns?`, `title?`; `today` in a condition is the day on which it runs), as one `table` card of 50 at most. No card when none fits, and no model. `JobParts.check` gets where it would run, so an unknown tracker or field is refused at once |
| `MessageEvent.authenticated` | L93 | The receiving server has proved the sender, who stands first in `participants` |
| `trackers.onUndone(fn)`, `trackers.sheet` | L24, for L94 | Told of each change that was taken back as a whole; the writer of a step, whose rows have the origin `owner` with neither a device nor a run |
| `Workbooks.look(space, place)`, `.rowsAt(place, ask, {space, signal})`, `.rowsOnline(account, file, ask, signal)` | L45a, for L94 | The facts of a file, or `gone`, `closed`, `away`; its table, without a run. Each call checks that the owner has the folder open. The last one is for a file of an account, as `cloudFiles.meta` has just told of it |
| `SourceKind` `conversation`; `imported_chats` | L15b | Text files of old conversations, and the content table they are stored in; entries of L12's `indexer`, never returned for `purpose: 'auto'` |

### 13.25 Names the next briefs bring (round B, R-519)

Each is added to the schema by its lane, not before.

| Name | Lane | What |
|---|---|---|
| `PairingOffer.link` | L35a, L88a | `OfferedLink { id, relays: OfferedRelay[] }`: the new Mac's link key and where it can be dialled, inside what `proof` and the owner sign (R-519). Enrolment may answer `unreachable`. While the offer is open, 120 seconds at most, the connection that the host made reaches the pairing routes alone; a call from that key is a stranger's until the Mac is enrolled. `PairStatus.link` gives it the place of the host |
| `notYet` rows `changes`, `imap_labels` and `no_safe_way` of `mail` | L20a, L20b, L20c | `label` and `archive` before L20b; labels on an IMAP account; a mailing list whose mail has no safe way to leave it |
| `contacts.same_person` | L21 | internal_write. `a`, `b`. Waits on one `question` card; only the owner's "Yes" joins the two rows |
| `People.narrow` | L21 | A name with several matches, narrowed by code: the thread, the channel, the last 90 days |
| The key `hook.<hook>` made by code | L19b | A hook's key that nobody types |
| `file_job.start` and `.status` hold their answer | L50a | `start` up to 50 seconds and `status` up to ten minutes, so no request is spent on waiting; `notYet` rows for a kind of L50b, a row that is off, a locked host |
| `looked[].state` `not_allowed_yet` | L47b | A paired Mac whose switch is off, named once on the card of a search that found too little |
| `daemon/src/compose/default-style/` | L51a | The look that ships, with no font file |
| `config.backend: 'dav'`; the descriptors `dav` and `dav_contacts` | L21b | CalDAV for calendars and CardDAV for address books, each with an app-specific password, `signIn: 'key'` (R-520). Two, because an account is of one kind |
| `apple.reminders.*`, `apple.notes.*`; the account kinds `apple_reminders`, `apple_notes` | L23 | Taken out in L23's first commit. The tool `reminders` is L91b's, through the owner's devices. The tool `notes` and its account `apple_notes` are built that way (R-640, CHANGES 1415) |
| The gather of Slack with `notify: brief` | L22 | 07:25 on weekdays, into the one morning card; no card of its own |
| Tool `connections` with `state` (read) and `offer` (internal_write), deferred | L36d | A service is offered by name and the rows of the bot's space are read (R-521). No operation changes a row |
| `NoticeCard.opens?`: `{ place, id?, values? }` | L36d, then each lane for its place | What the action `open` of a notice opens, as data that code wrote and no model: `connection_sheet` with the service and the space (L36d), `editor_at` with one rule, limit or grant (L25a), `host_restart` with a time (L85b), `lost_device` with the device where it is known and `vault_turn_on` (L81b), `vault_photo` with the message and the photo (L84a), `vault_sent` with the account, the message and its sender (L84b), `card_limits` with the shop and the sum (L83), `vault_item` with the item (L84b), `wiki` with the space and, where it is about one, the page (L38). An app that does not know a place opens nothing and says so. In `proto/` as `NoticePlace`; a lane adds its place there |
| Helper method `vault.file_text` | L84a | Not built: `media.text` (L48b) reads a picture or a page, and the document work reads a PDF, an office file and a table. Both answer text and keep nothing (R-522, R-728) |
| `POST /secrets/vault` field `scan`: `{ text, photo? { messageId, blob, takeOut }, space? }` | L84a | Text as a device read it off a photo; the host sorts it into the fields of one item before it is sealed (R-522, R-705). With `takeOut` the photo leaves its message in the same step. The answer has `isChecked`: the figures passed the check that a card or a passport carries. Named `sort` until it was built |
| `POST /secrets/vault` field `sent`: `{ account, message }` | L84b | A message of somebody else that the open notice `sent_secret` names. The host reads it again by itself, seals what the mask had taken out of it, and resolves the notice (R-705) |
| View sources `usage`, `health`, `waiting` | L25a | Three more names of the closed list of R-411: money by day, bot and provider under the limits; components with state and next step; what waits by kind and bot, never a body |
| `shared/grammar/talk.<language>.json` | L26 | The whole messages that set how a device listens and speaks; read by the app, never sent |

### 13.26 L28a, connectors, as built (CHANGES 525 to 529)

| Name | Where | What |
|---|---|---|
| `McpHub` | port `mcpHub` | `search`, `resolve`, `precheck` (L05's `DeferredSource`), `servers({bot, space})`, `directory(list)`, and what L36a's registry calls: `begin`, `prove`, `health`, `catchUp`, `stop`, `forget`, `revoke` |
| `McpHub.directory(() => readonly Listed[])` | L36b, in `wire` | The services of our own list. `Listed` is `{entry, group, signIn: 'oauth' or 'key', server, aliases?, note?, can?, keyPage?, removeBy?, signInLasts?, isClosed?, guide?}`; the service id of the row is `mcp.` and the id of the entry. An issuer that differs from the entry's is `issuer_changed`, and no other address is tried |
| `ConnectionSource.begin(definition, {service, space, label?})` | L36a | What was pasted, read before the row is made; null for a service of our own list. Gives `config`, `made(t, a)` and `undo()` |
| `ConnectionDescriptor.waits(r, a)`, `settings(a)`, `revoke(a, c, registration)` | L36a | The change that waits; the key of the rules; the end of an access, with the registration of this program for a service that wants to see it |
| `ConnectionDescriptor.mayUse(r, a, bot)` | L36a, given by L28a | Whether this bot of the space may use the account, by its own list of tools. The page names no other. Without it every bot of the space may |
| `ConnectionDescriptor.proof(a, c)`, `keep(t)` in what it gives | L36a, given by L28a | A proof writes nothing by itself. `keep` writes what it has read, for a connector its tools, in the transaction that puts the access in force; after Keep, Cancel, ten minutes, a failure or a Move it is never called (CHANGES 1059) |
| `ConnectionDescriptor.another(t)` | L36a, given by L28a | How a second row is made when the owner adds somebody else after "Sign in again": `config` and `made(t, a)`. A connector gets a server id of its own there, no tools, nothing signed, and its first sheet in the same transaction. Without it the config of the first row is copied |
| `PolicyChanges.offer(t, about, items, account?)`, `offered(r, about)` | L06 | One change for each thing, renewed when what it says changes and taken away with an empty list. "Not now" holds for a day. Of those that are out of date the last alone is kept. `account`: whose words stand in it, so that they go with "Also forget what was read there" |
| `ServerTools.sourceOf(r, name)`, `wordsOf(r, ref)`, `digestOf(r, tool)`; `ServerWords` | L06, given by L28a | `digestOf`: of a tool as it is signed and offered now, else null; a grant with another one counts for nothing. The others: how the labels name what a server has told, `<account>/<server>/<binding>`; and what the owner is shown of it: label, host, who is signed in, `listed` |
| `PolicyChanges.endTool(t, tool)` | L06 | Lets the waiting grants for a tool lapse that is another one now |
| `Connections.use(accountId, space, fn, signal?, binding?)`, `OTHER_ACCOUNT` | L36a | With `binding`: refuses with `superseded` and `{reason: 'other_account'}` when another account may be signed in, and sends nothing |
| `Connections.keep(accountId, values)`, `ConnectionDescriptor.keeps?` | L36a | Values that came with the row and that nobody has to type, such as the key of an address. They are in the bundle, and go along with a sign-in |
| `ConnectionReason`: `no_server`, `moved`, `bad_answer`, `folder_closed`, `files_changed`, `interrupted`, `turned_away` | L36a | Why a server that was added does not work. `next` is left out when there is nothing to sign or type |
| `readDirectory(given?)`, `readEntry(v)`, `listedOf(e)` | L36b, `connections/directory.ts` | The entries of `directory.json`, each held against its form; one that is wrong is dropped, named in the log and by `pnpm check:descriptors`. `DirectoryEntry` is as in L36, with `key: {header, page}` for the kind `key`: the header takes the key as it is, and `Authorization` takes it behind the word `Bearer`, which nobody types (`mcp/reach.ts`). A closed entry's `note` says why, and after "Today:" what the owner can do instead. Without `recorded` and `tools` nobody has tried it (`ConnectionDescriptor.isUntried`), and `note` ends with that until an account of it is connected (R-587) |
| `probe(expected, {http, server, signal, document})`, `reachable()` | L36b, `connections/probe.ts` | One look without a secret, which follows no redirect. `McpHub.begin` runs it for a listed service before there is a row; `McpHub.probeListed()` every week for those that are connected |
| `ConnectionReason`: `not_available`; `ConnectionView.checkedLongAgo?`; `ServiceView.available` | L36b | A listed service that is not as recorded, so nothing was begun; the sheet that waits is of an entry recorded 180 days ago or more; false for a closed service, whose `note` says why |
| `ClientDocument.isPublished(address)`; `OAuthRequest.client.isOurs?` | L36b | Whether the document of this build stands there, letter by letter. If not, the program registers itself, or the sign-in ends with `client_not_accepted` |
| `ChangeRule.words(r, item, all)` | L06 | Lines that stand indented below the item, in the text that is signed |
| `ToolWait {needs: 'sign_in', accountId, binding?}`, `WaitEnd.wait` | L05 | A call that waits for the sign-in of one account and goes on with it, with the wait that ended; under another `binding` nothing is sent |
| `connector_changed.<server>`, `connector_stopped.<server>`, `connector_files_changed.<server>`, `connector_restless.<server>` | cards of kind `notice` | The app finds the connector by the code. One is open at a time, and at most one a day is made; each pause of a restless one is told |

### 13.27 Plans, cameras, Notes, alarms, health and calls (R-637 to R-643, R-589)

Each is added to the schema by its slice, not before. The names are fixed here; the columns may gain what a builder needs.
**K** marks what is signed with the approval key.

| Slice | Kind | Name | What |
|---|---|---|---|
| L39b | signed body **K** | `plan_leave` | `{ account, work, turnsPerDay }`. `work` is `{ kind: 'all' }` or `{ kind: 'automation', bot, slug }`, the `AutomationId` of `daemon/src/scheduler/automation.ts`; `turnsPerDay` is 1 to 1,000. A mandate's line has the same fields and its leave ends with it. Another account, other work or more turns is a new body |
| L39b | routes | `GET /models/leaves`; `PUT /models/leaves` **K** (`authority` with the body `plan_leave`); `POST /models/leaves/less` `{ account, work, turnsPerDay }` | Each answers `ModelLeavesAnswer`: every signed-in plan with what its company says of such use (`PlanDoor.unasked`), what may use it, how much of today is used and who goes on afterwards, and the routines that can be allowed by themselves. The audience of a private routine also applies to its allowance and to both writes. Each visible routine names a fallback only if it is available now. The blanket share excludes routines with their own share and names a possible paid key first. The second replaces the leave for the same plan and work; the third makes it smaller, or with 0 ends it, with the device key alone. More than was signed is `needs_approval` there (R-718) |
| L39b | tables | `plan_leaves`; `plan_turns` | Leaves: `id`, `account_id`, `work`, `mandate_id?`, `turns_a_day`, `revision` (rises with every change), `signed_at`, `ended_at?`, `ended_by?` (owner, vendor, sign_in, mandate). Turns: `run_id`, `step_id`, `attempt` (unique together), `leave_id`, `leave_revision`, `account_id`, `work`, `day` (of `periods`, at the reservation), `root_id`, `state` (reserved, sending, used, released), `reserved_at`, `sending_at?`. `sending` is the mark, written right before the prompt leaves. A row that a start finds in `sending` becomes `used`, and its run ends as interrupted: no step, new or old, and no model takes it up again. The count of a day is by `account_id` and `work`, so a new leave begins no new day |
| L39b | table; column | `plan_waits`; `runs.plan_account?` | A run the owner did not start waits, rather than falling to its next model, while an attended run of the owner's is working or waiting on the very plan sign-in it would draw on (point 5). `plan_waits`: `run_id` (one), `account_id`, `created_at` (when it FIRST waited, the row being written once and kept, so the 15-minute total deadline counts from it and is never renewed across the running interludes between waits, and the oldest waiter on a sign-in goes on first, one at a time). The row is written when the run first waits and removed when it reserves, falls to its chain, or ends; a restart drops any whose run is no longer waiting. `opens_at?` (R-718): the run waits for the share of the next day, which begins then. It goes on earlier when `planShareUsed` finds any allowed model ready. A vendor limit waits with `wait_ref=plan_quota` and a bounded `wait_until` on the run itself. `runs.plan_account` is the sign-in a run's chosen way resolved to, stamped when the engine starts it on the plan lane (the choice), not derived from the settings later; the wait reads it. The wait is a real `needs_owner` with `needs='limit'`, `wait_ref='plan_busy'`, no card or push; an owner message in the same thread, or the account coming free, goes on at once; the deadline falls it down its chain, and with no other model that may answer it waits on, never `provider_not_allowed` or `out_of_budget` (R-718) |
| L39b | functions | `PlanLeaves.look(run, account)`; `reserve({ run, step, attempt }, account): { turn } \| { refused }`; `send(turn): 'ok' \| { refused }`; `settle`; `release` | The one place that decides. `look` writes nothing and is what the choice of a model asks. That choice, the reservation and the prompt go by one chain, the one that `resolve-models.ts` gives this run, and by the account of its first model. `reserve` gives the same turn for the same identity. `send` checks all of it again and writes the mark, in one transaction. `refused` is `no_leave`, `foreign_origin`, `share_used`, `waits` (the owner is being answered) or, from `send`, `revoked` and `other_account` |
| L39b | type | `TurnFacts.origin`, `TurnFacts.turn?`; `AdmitCode` gains `foreign_origin`, `no_leave`, `share_used` and loses `unattended`, `child` | `admit()` lets an attended root turn of the owner pass as today. For every other one it only looks (`PlanLeaves.look`) as long as the step does not exist; the turn is reserved right after the step is kept, and each later `admit()` needs it. Only `reserved` → `sending` lets a prompt leave. The checks of provider, space, billing and overage stay, in their order |
| L32 | provider slug | `runtime-antigravity` | `agy acp`; no entry in a native chain |
| L92k | signed bodies **K**; routes; live message | `house_camera`; `house_camera_sound`; `POST /house/parts/{id}/camera`, `POST /house/look`, `POST /house/look/{id}/open`, `DELETE /house/look/{id}`; `house.frame` | Both bodies are `{ part, name, on }`, with the name as the sheet showed it; neither has a field for the other. The look: `{ requestId, part, partRev, view, at, lookScreen? }` from a paired device in the app answers `{ id, until }`, `until` at most 5 minutes on, or `refused`: `conflict` (the camera is another by now), `stale` (more than 10 seconds old or without the current foreground ID) or `replayed`. `open` every 2 seconds keeps it. Frames `{ look, n }`, each with a picture, a piece of sound or the word that it is over, go live to that device alone, sealed, and are in no event |
| L92k | channel | `look`, `look_end`, and back `frame`, `look_end` | From `xinud` to `xinu-house`, with the id of the look, the part, `until` and whether sound is signed; `again` renews one that goes on and begins none; the house process ends it by its own clock, and when `xinud` has not renewed it for 5 seconds |
| L91b | account; live event, route; port; signed key | `apple_notes`; `notes.asked`, `POST /notes/answers`; `ownerNotes`; `notes.<account>.read` | The port of `daemon/src/gateway/notes.ts`: `macs(r)` gives the enrolled Macs that the owner has said are theirs, the one in front first; `ask({ mac, threadId?, question, signal })` gives the answer, or `late`, `left`, `away`, `stopped`, `private`. The signed value is `{ v: 1, mac: { id, name }, accounts: [{ id, name }], folders?: [{ id, name }] }` with the names that the owner was shown (`daemon/src/policy/notes-items.ts`). Without `folders` every folder of these accounts counts but "Recently Deleted". The daemon drops whatever a Mac sends from elsewhere. There is no table, and no message makes a note |
| W8 | tables; events; routes; port; tool | `meetings`, `meeting_lines`; `meeting.asked`, `meeting.changed`; `/meetings`; `meetingMacs`; `meeting` | The port of `daemon/src/gateway/meetings.ts`: `macs(r)`, `isOpen(id)`, `ask({ mac, question, signal })`, `stop(mac, meetingId)` and `watch({ back, away })`. What was said in a meeting is outside text: a bot reads it behind the boundary of every result, `private` and `untrusted`. The message that starts the notes is the owner's own, as they ended the meeting (R-680) |
| L25d | table; device commands and reports | `alarms`; `alarm.set`, `alarm.cancel`; `alarm.state`, `notice.gone` | `firing_id`, `rev` (what it is about: `revOf` of text and time, which has no order), `device_id`, `command` (a number that only rises, one row of numbers for each phone, kept after the alarm has gone), `state` (reserved, asked, set, refused, unknown, rang, stopped, gone), `at`. One row a firing. Who rings in each state stands in the table of R-641; the usual reminder is given up by nobody before `set`. Every command and report names `command`; an older one answers `stale` with the highest that is known, and the daemon goes on above it. `notice.gone` is a device's word that it holds no notice of that firing any more, asked for after `set` and waited for by nobody. The phone keeps a record `{ firing, command, alarm, state: 'setting' \| 'set' \| 'rang' \| 'stopped' }` where its notice extension can read it, written before it asks the system |
| L25d | push | `PushBody.alarm?: integer` | The number of the command for an alarm with exactly the words and the time of this firing (`rev`), when the phone was given that. The phone makes no sound only where its own record has this very number, a notice stands behind that alarm or the owner heard it, and its time is over. In every other case the push sounds (R-641) |
| L25d | routes | `ReminderChange.alarm: true` | "Make it an alarm", the button of a reminder that was set without one because the owner had not ordered the work, by a message or by signing the routine. A tap is the owner's own act; the model cannot set it (rule 50) |
| L25d | app | an older daemon | `POST /alarms/state` answered with `not_found`, or known to be newer than the daemon: alarms ahead that the list of the reminders does not have with the same `rev` go from the phone, and the usual notice stands. A daemon that is not reached changes nothing |
| L25e | signed body **K**; table; label | `health_kinds`; `health_days`; `health_days` in `Labels.privateSources` (`health` there is how the parts of the installation do) | `kind` (steps, sleep, pulse, training), `day`, `value`, `unit`. Not in a backup set. A context with that source has only models on the owner's devices in its chain |
| L25e, built | routes; event | `GET /health-days?from=&to=`; `POST /health-days` `{ revision, zone, readAt, days: [{ kind, day, value? }] }`; `PUT /health-days/kinds` **K** (`authority` with `health_kinds { revision, kinds, from? }`); `POST /health-days/off`; `numbers.changed` | `HealthState { revision, kinds, holds, first? }`: `revision` counts the changes of the switch. The signed one is the next, and a sending with another than the present one is refused with `conflict` and the reason `stale`. `first` is the first day that is taken, the one after a deletion. `from` in the signed body asks for older days again; nothing else does. The three that write answer with the state and with no number, since an answer is kept. `said` of the first is one sentence of code for each kind |
| L25e, built | type; tool; purge | `ContextPolicy.health`; `health_numbers.read`; the ref `from:health_days` | The one filter lets a context with it only to a model on a socket of this host, and to none while it is off. The place decides: every address is a cloud, also a port of this Mac or a name in the house. A name opens nothing, and one that speaks of a cloud closes. Such a run looks on this host only: a tool that is not on the list in `policy/steps.ts` is closed to it (`health.stays`), and so is every new one. The tool gives the numbers with the label; whoever may not go on with them is replaced by the own model, or by the sentences of code. `from:health_days` in `POST /memory/purge` is every day, and all that was made with one. Its line in the ledger is the date after which days may be read again |
| L25f, built | signed body **K**; port; live event, route | `owner_place`; `ownerPlace`; `place.asked`, `POST /place/answers` | The port of `daemon/src/lookups/parts.ts` becomes `now({ runId, threadId, purpose: 'weather' \| 'places', signal })` and gives `{ lat, lon }` as the phone rounded it, or null. The request to the one phone: `{ askId, runId, purpose, revision, until }`; its answer `{ askId, place?: { lat, lon } }`, taken once, on a route that is no mutation. Nothing of it is in an event or a row. It is asked for after every consent, right before the one request to the service, and once in a run of the tool |
| L97 | signed body **K**; tool | `call`; `call.propose` | `{ actionId, service: { accountId, generation }, business, number, country: 'US', facts: { page, line: 'landline', country: 'US', calledSidePays: false }, callback, opening (the exact first sentences), asks, tells[], mayAgree[], hours, mostSeconds, mostMicro, until }`. `facts` are signed in this one form and are what is compared before dialling; when and from what bytes they were read stands in `calls`. `mostMicro` covers all that is paid from the signature on (below). The tool only puts up the sheet, and only for an order of the owner |
| L97 | tables; ledger | `calls`; `call_stops`; line `call_stop` | `calls`: the action, `looked[]` (kind, source, at, digest: each look-up, before the sheet and before dialling), `state` (signed, checked, dialling, connected, done, failed, unknown), `dialling_at` (the mark, written before the request), the service's id of the call, `seconds`, `cost_micro`, the note. `call_stops`: salted digests of numbers that do not want to be called; the ledger holds them too, so a restore brings none back |
| L97 | port | `phoneLine.dial({ actionId, number, mostSeconds, … })`, `lookUp(number)`, `ofAction(actionId)`: the call, `none` or `cannot` | `mostSeconds` is a limit that the service itself keeps, whether or not the host lives. A service without one is not connected. `ofAction` is asked after a start or a lost answer, again and again: `none` is believed 30 seconds after the dialling, `cannot` and no answer only once the longest signed call would be over. Then it is `unknown`. What shows up meanwhile is hung up, and nothing dials again (R-697, point 7) |
| L97 | as built (CHANGES 1329) | `OwnerCall`; `about`; `PhoneLine`, `PhoneVoice` | The body is `{ v, kind: 'call', expiresAt, epoch, deviceId, nonce, sheet }`, and the fields of the row above stand in `sheet`, with `about` (table, opening_hours, appointment, question), the one list of what a call may be for. The port has `service()` as well (account, generation, whether it keeps the time and the price by itself, whether it records), `ended(id)`, `ofAction(actionId)`, `hangUp(id)` and `sendCode({ number, code })`. The voice says its price at most (`most`), what it has used (`used`) and its note (`note`). Nothing in the product hands one in. `call.status` takes no arguments and only reads: the newest five calls of the chat that asks (`callId`, `business`, `asks`, `step`, `outcome`, `said`, `dialledAt`, `seconds`, `neverAgain`, `note`), labelled as text from outside; a call whose words were purged is not among them |
| L97b | live; card; port | `call.now`; `CallCard.live`; `followedCall` | A call that runs (R-697, CHANGES 2017 to 2021). `PhoneLine` hears and speaks by text and passes sound to the owner: `news(id, after)`, `say`, `hush`, `press`, `ringOwner`, `letOwnerGo`, `sound(id)`. `LineService.rules`: what the rules of the service want, in one sentence. It stands once, on the sheet that connects the service; the signature there is the owner's choice. The port `followedCall` gives the state of a call in the place of its run, for the Live Activity alone; without the port nothing is different |
| L97b | signed body | `OwnerPhoneLine` | `{ v, kind: 'phone_line', expiresAt, epoch, deviceId, nonce, sheet }`; the sheet has the service, the number of the bot, the first words, `rules?` and the most for a month |
| L97c | signed body | `OwnerAnswering` | `{ v, kind: 'answering', expiresAt, epoch, deviceId, nonce, sheet }`; the sheet has the service, the name, the greeting, the number of the owner, `appointments?` and the limits of one call and of a month (R-698) |
| L44, L97 | units of `prices` | `x_own_read`, `x_read`, `x_user_read`, `x_post_create`, `x_post_create_link`, `x_reply_called`, `x_media`, `x_media_note`, `x_delete`; `call_minute`, `number_lookup` | Added to `UnitName` in `daemon/src/models/types.ts` and to `UNITS` in `daemon/src/models/prices.ts`, the one list that `readPriceEntry` and `POST /prices` take. Which operation reserves which unit stands in the two tables below. An operation without a row there, or a unit without a price, is `price_unknown`, and no request leaves |
| L44 | account; state | `x`; `x_holds` | One row for each post that may go out, with the columns of section 2. **The claim:** one transaction checks earlier claims and receipts and writes this one, before a request leaves, before the browser is let press Post, and before an address is given out. Like it is: the same text, an answer to the same post, or a correction of the same version; a new wording of the same order follows the rule of section 11. A press whose text could not be read is like every other post of its own order. A press on "Post all" claims each post of the thread: the first by the id of the press, each further one with `:post:` and its number behind it. A picture without a caption keeps its position. The press is confirmed only when every post is confirmed. A poll keeps a digest of its choices. Its caption alone cannot confirm it. One on "Schedule" claims the post that goes out later. The same transaction writes it for all three ways, so of two at one moment one goes. `posted` and `refused` are what X clearly said; `there` and `not_there` are the owner's word (`POST /actions/{id}/resolve`, or the answer on the hand-off). A start makes unresolved whatever an earlier process had claimed. While one is claimed or unresolved a copy answers `duplicate_unresolved` with `hold`, and neither `despite` nor "Send anyway" passes it |
| L44 | subject rule; `noGrant` | `{ kind: 'account', account }`; `public` | **A post goes by the owner's permissions like every other message.** Nothing about X is a floor. A post, an answer and a correction are sends to the public: they ask once unless the owner's order, a signed permission for that account or full access covers them, and then they go by themselves, from a routine too. A chat that holds text from outside asks. A series asks with its one card (`needs_approval`, `series`). `NoGrant.public` stays in the schema for older apps, and nothing sends it. On X's website only the press that sends a post is claimed, and no picture, poll, time or further post beside it; what it asks for is what any site asks for |
| L44 | state; route | `x_looks`; `POST /accounts/{id}/x-looked` | After every restore and every update that was taken back the copy may be older than a post, so an epoch without a row holds back every way out on X: `policy_blocked` with `why: x_must_look`, and nothing is asked of X for a post. The row names its epoch, so one that comes with a copy says nothing for the new one. The card shows the newest posts and the drafts that the copy still calls open; the owner's one "These are right" writes the row, and `there` names the drafts that stand on X already, which are then sent. Where no account is connected the browser is held back in the same way, and its notice asks (`who`: `browser`) |
| L44 | signed body **K**; send target; table | `SeriesApprovalBody`; `follows`; `send_series` | `{ v: 1, kind: 'approval_series', seriesId, members: [{ actionId, digest }], decision: 'once', expiresAt, epoch, policyVersion, despite?, deviceId, nonce }`, in order and at most 25. `digest` is that of each member's `ActionContent`, with target, text and pictures. The target of a later member says `follows: <actionId before it>`, as the id of that post is not known at the signature; code puts it in when it is. Each member is used up once, in order; a member that is changed, moved, added or taken out makes the rest of the approval void. At the first refusal or doubt the series stops, and what has not gone waits on the card. `POST /drafts/{id}/prepare` answers `series: { seriesId, members }`, and the decision goes to the first member |
| L44 | card answer | `handoff` with `rev` and `reviewedPostId?` | When the question cannot be looked up, the card shows the destination address. Both apps ask the owner to confirm that address and return its post id as `reviewedPostId`. A missing or different id, a changed question or a newer known destination answers `conflict` before a claim or address is issued. A hand-off costs nothing. |
| L44 | registries | `registerCardPart(kind, …)`, `registerHandoff(kind, …)`, `registerPressGate(name, …)` | In this order: what the card of a draft shows beside its text (`x`); the address that a hand-off opens and what claims it; and a site on which one press puts something before others, which hears of each act before the page is touched and says afterwards whether the outcome is known |

**What an operation reserves at X.** The most it can cost, before the request leaves (R-070). Prices are X's list as
read on 2026-12-27; the rows of `prices` count, not this table.

| Operation | Unit | How often |
|---|---|---|
| Who is signed in | `x_user_read` ($0.010) | 1 at each sign-in. It counts with the last talk of the owner's in that space, and no limit stops it: it is the owner's own tap. Before the first talk only its price has to be known |
| `mine`, `replies` | `x_read` ($0.005) unless the app is known to belong to this account. Sign-in alone leaves ownership unknown. Only a verified owner could use `x_own_read` ($0.001) here | `limit`, plus `x_user_read` for each author when names are requested |
| `conversation` | `x_read` ($0.005) | `limit`; with `x_user_read` for each author when names are asked for |
| A post; each post of a series | `x_post_create` ($0.015), with a link `x_post_create_link` ($0.20) | 1 each |
| An answer to somebody who called the owner | `x_reply_called` ($0.010); with a link `x_post_create_link`, as the list does not say which of the two counts | 1 |
| Checking an answer | `x_read` and `x_user_read` for the post and its author | Once for the draft. What was read counts for the card, the yes and the send for five minutes; after that it is read and paid for again. A changed version requires another review |
| A correction | `x_read` ($0.005) for the post as it stands. The correction itself costs as much as a new post | Once for the draft, and again when that is more than five minutes ago; then 1 |
| A picture | `x_media`: the list names no price for the upload, so it is `price_unknown` until the owner enters one or accepts "up to" (SEC-119); `x_media_note` ($0.005) for its description | 1 each |
| `delete_own` | `x_read` ($0.005) for the post that the card shows, then `x_delete` ($0.010); the first one as rule 10 of L44 says | 1 each |
| A hand-off | none | |

The card shows the description of each picture (up to 1,000 characters) and marks those made by a bot.
The daemon takes the origin from the stored file. It sends the description after upload and marks the post
`made_with_ai` if any picture came from a bot. A picture without a known origin or description needs a new draft.

On request the sampler reads one page of up to 50 of the account's posts. It charges the run of the last draft
on that account, so it needs a first draft. It offers only the owner's own recent words to the configured
`public` voice. Without such a voice the report says so and offers nothing.

**And at the phone service** (L97). `mostMicro` covers what is paid from the signature on, and all of it is reserved
together before dialling: `number_lookup` for the look-ups right before dialling, `call_minute` times the signed longest
time, rounded up, and the voice with its model at the most that they can cost in that time, by their own units. The
look-ups before the sheet are reserved by themselves, and the sheet names them on a line of their own.

### 13.28 A further Mac of the owner, and a house elsewhere (L30, L92g, R-683)

The switch is `HELPERS.open` in `daemon/src/nodes/open.ts`. While it is off no such Mac can pair or connect, `GET /nodes`
says `open: false`, and nothing of the house changes.

| Kind | Name | What |
|---|---|---|
| pairing | `PairingOffer.kind: 'node'`, `OwnerDevice.deviceKind: 'node'` | The offer that the Mac shows and the phone scans (R-519), signed once at `POST /devices/enrol`. An offer of this kind with an approval key is refused: such a Mac holds none. At most 3 of them |
| signed key **K** | `node:<deviceId>:ns:house` (`thing_setting`) | `{ v: 1, name, mark }`: the name of that house and the network that is meant. Without it the Mac may do nothing. `null` takes it back at once and needs no signature |
| signed key | `node:<deviceId>:ns:files` | Reserved for the lane that reads files. It has no words yet, so it cannot be signed, and no Mac says that it has it |
| channel | `node.house_start { run, mark }`, `node.house_say`, `node.house_said`, `node.house_ended` | The lines of `xinu-house` as they are, for one run of it. What another run says counts for nothing. The Mac starts it only in the network `mark` |
| word of the Mac | `node.house_moved` | In which network it stands, at each change and every 20 seconds. The same again is no news. By the answer the Mac knows that its line lives |
| refusal of the signed key | `details.reason` | `same_house` (the house of the server), `has_mac` (another Mac is there for that house), `name_taken`, `moved` (the Mac stands in another network than the signed one), `other_house` (things of the house before are still connected; `details.name` names it). At the pairing `too_many` |
| port | `nodes` (`daemon/src/nodes/ports.ts`) | Below. It is there with the switch off too, and lists nobody then |

```ts
// daemon/src/nodes/ports.ts   port `nodes`
interface Nodes {
  isOpen: boolean;
  list(r: Reader): NodeInfo[];                             // { id, name, online, lastSeenAt }, at most 3
  files: NodeFiles;
  houseOf(r: Reader, deviceId: string): SignedHome | null; // for `house` alone, as is the next one
  hostOf(deviceId: string): HostSide & { seen: Seen };
  mayPair(r: Reader, deviceId: string | null): void;       // for the gateway: throws when there is no room or the switch is off
  onChange(fn: (deviceId: string) => void): void;          // in `wire`: it came, went, or may do something else by now
}
// The files of a further Mac, in the folders that the owner has chosen on that Mac. Read only.
interface NodeFiles {
  macs(r: Reader): NodeInfo[];                             // those that may and can, also while they are away
  folders(mac: string, o?: Ask): Promise<NodeFolder[]>;    // { id, name }, at most 50
  list(mac: string, p: { folder; path; after?; limit }, o?: Ask): Promise<NodeFileEntries>;    // by name, at most 500
  find(mac: string, p: { folder; words; limit }, o?: Ask): Promise<NodeFileEntries>;           // newest first, at most 100
  read(mac: string, p: { folder; path; offset; length; ifModifiedAt? }, o?: Ask): Promise<NodeFilePiece>; // at most 2 MB
}
interface Ask { signal?: AbortSignal }
```

**A helper house.** On each connection the Mac sends a fresh challenge in `node.hello`. The host signs the challenge,
the paired device ID, its network mark key and the current public approval keys and epoch (`system.house_trust`).
The paired daemon signs the host public key and the same body. The Mac checks both signatures and the binding to this
connection, keeps the host pin and the public keys in its own Keychain, and holds the network mark key in memory.
No private signing key travels. A changed network is checked at signing and each call checks the current permission.
The line ends after 45 seconds without a frame. A removal that did not finish is retried before the store is reused.

The phone names the one house it watches and clears its previous report when it changes houses. A report expires
after 30 days. A scene operates only on its members in the chosen house, also after a question. Outside labels are quoted.
Restore discards the links of the old helper identities.

An owner's latest order for a setting replaces any waiting one, even for Stop. The card names the setting and its time
limit. An order needing a signature waits up to 12 hours for a fresh question on return. Only the owner's signed tap
sends it. No signature is saved in `house_waiting`. Revocation cancels waiting orders. Dispatch and the log entry
commit together. An interrupted send with no answer is reported without repeating it, including in a routine.

**What holds for `NodeFiles`.** Each call passes three gates: the Mac says that it has the operation and that its own switch
is on (`node.capabilities`), the owner has signed `node:<id>:ns:files`, and the Mac is there. The errors are
`permission_missing`, `policy_blocked` and `node_offline`; a call never goes to the server's own files instead. A path is
within its folder, with `/` between its parts; the Mac resolves it and refuses one that leaves the folder, also through a
link. A file that has changed between two pieces is a `conflict`. Names and contents are content from outside: whoever
hands them to a model marks them so, and nothing in them is an order. Writing is not part of the port.

**What the lane that opens it has to bring:** the words of the signature in `signed-words.ts`, the choice of folders and the
four operations in Xinu Host, and `files` in what that Mac reports.

### 13.29 A program, the screen or a folder of another Mac, lent for one piece of work (L30, R-730)

The switch is `LENT.open` in `daemon/src/lent/open.ts`. It counts only together with `HELPERS.open`. While it is off the tool is
offered to no bot, neither key can be signed, and `canLend` and `mayLend` say no.

| Kind | Name | What |
|---|---|---|
| signed key **K** | `node:<deviceId>:ns:desk`, `node:<deviceId>:ns:shell` (`thing_setting`) | `{ v: 1 }`: that Mac may be lent for work that the owner orders. It lends nothing by itself. `null` takes it back at once and needs no signature |
| tool | `other_mac` | `macs`, `lend { mac?, app? or screen?, folder?, work }`, `see`, `programs`, `open`, `act` (as `computer`, section 6), `run { command, minutes? }`, `job { job, from?, stop? }`, `stop`. `lend` is `external_effect`, and `internal_write` when this run had a yes for the same Mac, program or screen, folder and `work` |
| loan | `node.desk_lend`, `node.desk_end` | `lend` is a number that rises, also over a new start of the daemon. Every other call carries it, and a call with another one than the current is a `conflict`. A new loan ends the one before |
| hands | `node.desk_sight`, `node.desk_programs`, `node.desk_launch`, `node.desk_act`, `node.desk_freeze`, `node.desk_input`, `node.desk_release` | As the calls `vm.*` of the bot's own Mac, with the control's number `gen`. A sight with `confirm` reads the form at that control without replacing the last look. That Mac checks the approved form and any picture of the control again before the press, and refuses text into a field for a password (`secret_field`) |
| view | `node.desk_look`, `node.desk_unlook`, `node.desk_frame` | A capture by a number of the daemon's. The same number again changes it and sends a picture at once. The next picture goes only after the answer to the last |
| word of the Mac | `node.desk_held { held }` | Somebody there has touched it. It is said before the answer to a step that was refused for it (`stale_control`). `false`: they let the bot go on |
| word of the Mac | `node.desk_over { by }` | It ended there: by the `owner`, because the screen was `locked`, or it `failed` |
| commands | `node.shell_start`, `node.shell_look`, `node.shell_stop` | In the folder of the loan, without a network. At most 4 MB of what one writes is kept. `shell_look` waits up to `waitMs` for the end |

**What that Mac has to say that it can:** all calls of `desk_*` that the daemon makes for `desk`; `desk_lend`, `desk_end` and the
three of `shell_*` for `shell`. Fewer count as none.

**Its faults are codes only,** and their words are not handed to a model: `policy_blocked` (a program or folder that is never
lent), `not_found`, `permission_missing` (macOS does not allow it there), `host_locked`, `conflict`, `stale_control`.

**A loan ends** with `stop`, the end or stop of its run, a pause of the bots, `POST /nodes/{id}/end`, `node.desk_over`, the loss
of the line, the end of the signature or of the switch there, 30 minutes without a step, and 10 minutes of somebody at that Mac.
The view of a loan is a computer of `GET /computers` with the id `cmp_node_<lend>`, and it goes with the loan. No table holds one.

## 14. Installations on one host

The names of lanes L70 and L71 (R-240 to R-256). Nothing here adds a field whose meaning is which owner or
installation a row belongs to. Everything under `/Library/Application Support/XinuHost/` belongs to root, is written
only by `xinu-install` or `xinu-warden` unless a row says otherwise, and is `metadata`.

**The registry.** `registry/<generation>.json`, readable by root and by the account it names. One record for each
hosted installation. The operator's own installation has none and reads none.

```ts
type HostedRecord = {
  v: 1;  generation: number;                 // used once on this host, never again
  role: 'hosted';
  accountUUID: string;  uid: number;  account: string;   // the system account; the name is only shown
  volumeUUID: string;  dataRoot: string;     // the data volume and the data folder on it
  installId?: string;                        // as the installation first reported it; see "Reconciling"
  releaseDir: string;                        // releases/<generation>/
  operatorName: string;                      // what the operator calls themselves in the notice
  limits: { diskGB: number; peakMB: number; runs: number };
  nightlyHour: number;                       // 0 to 23, local time
  off?: { at: number; why: 'operator' | 'warden' };       // stopped, and not to be started by itself
};
type Removed = { v: 1; generation: number; removedAt: number };   // replaces the record; holds nothing else
```

A hosted helper stores `generation` and `volumeUUID` in its Keychain at its first start and starts only when the
record still names them, its own account and its own volume. **Reconciling:** each act first reads every status file.
A reported `installId` is written into a record that has none. A different one is taken only with `restoredFrom`
equal to the recorded one; otherwise that record is `identity_mismatch` and no act but `list` and `stop` runs on it.

**Files beside it.**

| Path | Written by | Holds |
|---|---|---|
| `acts.jsonl` | `xinu-install` | One line for each act that changes something: `{ op, generation, kind, askedAt, appliedAt?, failedAt?, result }`, `kind` one of `add`, `invite`, `stop`, `start`, `limits`, `place`, `place_back`, `remove`. A line is written before the act and completed after |
| `drop/<generation>/acts.jsonl` | `xinu-install` | The lines of that installation, for its helper to hand to its daemon |
| `drop/<generation>/level.json` | `xinu-warden` | `{ level: 'green' \| 'amber' \| 'red', at }` |
| `status/<generation>/status.json` | That installation's helper; the folder belongs to its account and is outside its volume | `{ v, at, state, appVersion, installId, daemonKeyHash, linkId, startedAt, carriedAt?, actsWritten, ready?: { version, digest }, retire?: { choice: 'copy' \| 'discard', set? }, restoredFrom? }`. `state` is one of `running`, `starting`, `stopped`, `locked`, `waiting`, `retiring`, `needs_operator`, `fault:<health component>`. Read as untrusted input: only values from these lists, well-formed times, versions and hashes, at most 64 characters each. A file older than 10 minutes is shown as old, never as the present state |
| `warden.json` | `xinu-warden` | For each generation: signed in or not, volume mounted or not, helper alive or not, memory now and at its peak, stops with their times; for the host: the level and the measurements of the last 30 days as hourly lows of free memory and free disk. No name of a process and no path |
| `host.json` | `xinu-warden`; every account may read it | `{ at, level, shortDays: string[], guestMayRun: boolean, inUse: boolean }`: the host's level and the days of the last week with `red`. `inUse` is true while a program of a hosted account takes more than a twentieth of a core, and for 10 minutes after. `guestMayRun` is false while `inUse`, and unless the reserve and the whole of the guest are free (R-677). For an account that is `off` nothing is kept free. A file that is missing, damaged or older than 2 minutes says that nobody else is here: no fault of a hosted part refuses or slows the operator's own (R-677). It goes with the last record. It names nobody. Nothing that names an installation. The operator's own helper reads it for its Health notice, for `guestMayRun` (L60, rules 10 and 11) and for nothing else |
| `heavy.lock` | `xinu-install add`; every account may read it, nobody can write it | Empty, owned by root, mode 0444. A helper opens it for reading and takes the system's lock while its installation runs a heavy job (R-246). It holds no byte and says taken or free |
| `adding.json` | `xinu-install add` | `{ generation, name, accountUUID?, volumeUUID? }`, written before the first step and gone after the last. What a power cut left is finished by the next `add`, or taken away after the operator typed "yes" |
| `releases/<generation>/` | `xinu-install` | `<version>/Xinu Host.app`, the link `current`, and `journal.json`: `{ op, from, to, step: 'ready' \| 'stopped' \| 'placed' \| 'healthy' \| 'back', ranBefore: boolean, offAt?, isBack?, isSettled? }`. `offAt` is the time of the `off` that a failed `place` set itself, and only that one is cleared by `place --back`. `isBack` marks a way back from its first step, with `at` the time when it began: until `isSettled` the next `place --back` finishes it, and the older build puts its data back whoever starts it. Beside each app lies `build.json` with its version and digest |
| `receipts/<generation>.txt` | `xinu-install remove` | What was removed and when, what was not confirmed, what stays with others. No content of the installation |

**The command.** `/Applications/Xinu Host.app/Contents/MacOS/xinu-install`, run by an administrator, from the
operator's own copy of the app. It talks to no daemon and opens no connection to a gateway.

| Act | Does | Prints |
|---|---|---|
| `add --name <operator's name>` | Installs the warden if it is not there, and only from an app that root alone can change; else it names `scripts/install-mac.sh`. Admission (R-246). Then account, volume with its limit, record, app copy, start at sign-in; each step undone if a later one fails, and what could not be undone is said | The generation and the four steps only the operator can do |
| `invite <n>` | Reads the status file. Replaces `reach` (R-360) | The invitation |
| `list` | Reads records, `warden.json` and status files. Changes nothing | For each record the fields of R-247 |
| `stop <n>`, `start <n>` | Stops every process of that account and sets `off`; clears it after admission | The new state |
| `limits <n> ...` | Changes the limits after admission; a disk limit under the space in use is refused | The limits |
| `place <n> <build>`, `place --back <n>` | R-254 | `healthy`, `needs_operator` or `back` |
| `remove <n>`, `remove --discard <n>` | R-249, rule 6, after the operator typed the account, the volume's first characters and the generation. With the last record the warden, `host.json` and `heavy.lock` go too | The receipt |

**The warden.** `xinu-warden`, started by the system as root from the operator's copy of the app. It opens no socket
and reads nothing an installation wrote. Every 5 seconds it reads the memory of all processes of each hosted account,
free memory with the file cache, what was written to swap, and the free start disk; it writes `level.json`,
`warden.json` and `host.json`; by the
figures of R-246 it stops the processes of a hosted account, ending them 3 seconds after asking, and sets `off` with
`warden` after the third stop in 24 hours. While an account is `off` or in its calm period, its Xinu Host rests: the system starts it
again after each end, so it is neither ended again nor counted as use. Any other program of Xinu Bot there is ended. The warden
never touches a process of another account.

**The invitation.** Text for the operator to send: `{ v: 1, link, daemonKeyHash, hosted: true, operatorName,
generation }`, with `link` as in 13.18. It holds no secret and pairs nothing by itself.

**Routes.**

| Route | What it does |
|---|---|
| `GET /installation` | `{ hosted, fresh, notice: 'none' \| 'pending' \| 'signed', noticeVersion, minNoticeVersion, operatorName?, level?, push: 'on' \| 'off', recoveryKey?, carriedAt?, retiring?, ready?: { version, state: 'saving' \| 'ready' \| 'failed', reason? }, operatorActs: { kind, askedAt, appliedAt? }[] }`. `fresh` is true while no owner device was ever enrolled and no thread exists. `recoveryKey` says that the helper holds the working key of the person |
| `POST /pair/complete` | Its signed answer carries `{ hosted, fresh, operatorName?, noticeVersion }` in a hosted installation |
| `POST /installation/notice` **K** | An `OwnerBody` of kind `hosted_notice` with `{ version, textDigest, daemonKeyHash, host }`. Accepted when the version is at least `minNoticeVersion` and the key and host are this daemon's; a repeat returns the stored answer |
| `POST /installation/ready` **K** | An `OwnerBody` of kind `release` for a build the helper found and checked (SEC-144). The helper checks the signature itself, pauses, runs the backup of kind `pre_update` and, once the release lane has it, the snapshot, then writes `ready` in its status file. A failure in any step writes none. In the operator's own installation the release lane's own flow is used and this route answers `unsupported` |
| `POST /installation/retire` **K** | An `OwnerBody` of kind `retire` with `{ choice: 'copy' \| 'discard', set? }`. With `copy` the set must be one the device reported as carried and checked. Sets the state `retiring`: no new run, automations held |
| `POST /devices/continuity` | `{ clientOpId, secret }`, 32 random bytes from a paired device as base64url, stored with its row; `content`. Sent once after pairing: the same again changes nothing, another one answers `conflict`. A revocation clears it, and after a restore the first signed call of the device that took its place |
| `POST /pair/successor` | Before a device says who it is to a daemon it did not pin: `{ nonce }`, 16 bytes, answered with `{ proofs: string[] }`, one for each device that a restore cut off, that gave a secret and whose place no other has taken and called since: HMAC-SHA-256 under it over the canonical JSON of `{ daemonKeyHash, nonce }`, as base64url (`successorProof`). A device that the ledger knows as revoked has none. Without a restore, or without a ledger, the list is empty. It counts with `POST /hello` in the limit of 20 a second. Only on a match does the device send `rePair` |
| `POST /recovery/proof` | A pairing route, signed with the claimed key as `GET /pair/status` is. For a new device of an installation that has an owner and no device to approve: the daemon's challenge, answered with an HMAC under the backup's `macKey`, which the new device derived from the typed recovery key. On success the pairing may complete, and every earlier device, approval key and push address ends |
| `GET /backup/relay`, `GET /backup/relay/{name}` | The sealed files of a set at the operator's destination, with name, size and SHA-256, and one file, by range, streamed through the daemon and not kept on the volume |
| `POST /backup/relay/carried` | `{ set, files: number, checked: true }` from a device that stored and checked a whole set; sets `carriedAt` |
| `POST /restore/staging` **K** | An `OwnerBody` of kind `restore` with `{ step: 'open', set, fingerprint, without: 0 }`, `fingerprint` being that of the recovery key of the copy (R-253); any other `without` is `invalid_argument`. Only in a hosted installation that nobody has used yet; otherwise `conflict` with `details.reason` `data_present`. It counts as used from the first request of a device that keeps something (`installation/unused.ts` names the few that do not). The backups go on meanwhile. The same word again changes nothing; another copy is `restore_open`, and one from the future is `clock_wrong` |
| `GET /restore/staging` | `{ state: 'none' \| 'open' \| 'whole' \| 'placing', set?, fingerprint?, needsKey?, wanted: { name, held, size?, mayLack? }[], left, leftBytes, lost, manifestSha256?, missingSha256?, reason? }`. `wanted` names at most 200 files, first any partial file, then required files, then optional ones. `held` is how much of it is here. `format.json` is wanted first and needs no key. Then `needsKey` says that the working key of the copy is still to come, as the secret `backup.incoming`. After it the manifest is wanted alone, since what else belongs to the copy is known from it. `mayLack` marks what an older copy may not have. `lost` counts the files that the copy itself has marked as lost. `none` with the `reason` `data_present` says that this bot was used already, so that no copy can come back into it |
| `PUT /restore/staging/{name}` | A part of a sealed file, with the query `from` and `of`: the bytes from byte `from` of a file with `of` bytes. The query is part of the signed address, so nobody on the way can move a part. It answers `{ held, whole }`. A part goes on where the last one ended; another beginning is `conflict` with `offset` and `held`. An empty part with `from` equal to `of` asks to look again at a file that is all here. One file is on its way at a time (`other_file` with its `name`). Before `format.json` no other file is taken (`no_format`), before the key none but that (`needs_key`), and before the manifest none that it names (`no_manifest`). The last part is followed by the check (`not_as_sent`: the file is sent again from the beginning; `format_newer`, `schema_newer`: a newer Xinu Bot has made the copy; `place_other_key`: the place of the backups holds those of another recovery key). Room is asked for the whole copy as soon as the manifest is here, and again before each part: `disk_low` with `no_room`, `free` and `needs` |
| `POST /restore/staging/place` **K** | An `OwnerBody` of kind `restore` with `{ step: 'place', set, fingerprint, without, manifestSha256, missingSha256 }`, `without` being the number of lost files that the owner was shown. The signature includes SHA-256 of the sealed manifest and SHA-256 of the sorted plain digests of missing files joined with LF without a final LF. Both come from the `whole` response. A different number, list or manifest is `approval_mismatch`. Missing required files are `not_whole`. Placement and retirement exclude each other in their committing transactions. The daemon reads every file once more, combines both verified histories under the highest claim epoch in the session folder, and hands the signature to Xinu Host with `backup.place_back`, which checks it itself. From here on `placing` refuses whatever would be kept. When the copy cannot be put in place, what was here is as it was and the state is `open` or `whole` with the `reason`. The device cannot see that it worked: the restored bot has another key and does not know it |
| `POST /restore/staging/close` | `{ clientOpId }`. The folder of the session and its key go, and nothing else has changed. Not while the copy is being put in place (`placing`). A copy that nobody has gone on with for 24 hours ends in the same way |

**Before the notice.** While a hosted installation has no valid signed notice, the gateway answers only: `POST /hello`,
`POST /pair/complete`, `GET /pair/status`, `POST /pair/successor`, `POST /recovery/proof`, `GET /installation`, `POST
/installation/notice`, `GET /health` cut to its component states, `POST /devices/{id}/revoke` for the asking device
itself, and `POST /pause`. Every other route, `POST /blobs`, `GET /sync`, `POST /sync/ledger` and the stream included,
answers `notice_pending`. The check is one step of the gateway, after the device is known, before the question of the
pending ledger and before a body is read, so no handler and no upload path can miss it. While the notice is not signed,
a device whose ledger is pending reaches the routes of this list and no other. L70 registers it with
`beforeEachRequest(name, (route, device) => void)` of `gateway/mount.ts`; it throws the answer, and `device` is null on
a route that is open to strangers. It is asked once more when a body has come, which can take minutes. A stream was
asked about only when it opened: whoever begins to refuse calls the port `openStreams.askAgain()`, which asks about
each open one and closes with 1008 those that are refused.

New error codes in section 9: `notice_pending`; `client_too_old`; `already_paired` is a state of the app, not an
answer of a daemon. The event `installation.changed` follows a signed notice, a change of level or of push,
and each operator act. Audit kinds: `notice.signed`, `retire.signed`, `operator.stopped`, `operator.started`,
`operator.limits`, `operator.placed`, `operator.removing`, `restore.opened`, `restore.signed`, `restore.closed`. The removal
itself is in the receipt, which the installation cannot write. `meta` gains `hosted_notice`, `retire`, `operator_acts_n`,
`carried_at` and `restore_staging`, all `metadata`.

**Who pays.** A provider entry of a hosted installation has `paidBy: { [sign-in]: { by: 'self' | 'operator', account, at } }` in
its signed value. `POST /models/allow` takes `payer`, and a sign-in answers `payer`, or `payerAsk: true` while nobody has said it
since the last sign-in. Until then it is not used. `meta` holds `signed_in_at:<sign-in>`, which goes with the sign-in.

**After a recovery** every earlier device has ended, and with it what it signed: who may use a sign-in, who pays, and the
limits. The person signs them again on the new device, and until then no model is asked.

**The connection.** Each installation has its own `xinu-link` with its own link key and its own socket (R-360, 13.18). The
QR payload and the invitation carry `link`. A client pins that key and accepts no other in the handshake of any
connection.

**Push.** `POST /push/register` is stored under the asking device, ends with that device's pairing and after 30 days
without contact. A push body is sealed for that pairing. In a hosted installation `push` is `off` until the helper
holds a key whose id is not in use by another installation of the host and one test push has been delivered.

The clear part of a push says "Xinu Bot" and "Open the app to see it", and nothing else about it. What it is about
is in the field `x`, a box that only this pairing opens: `{v: 1, id, epk, nonce, box}`. `epk` is a P-256 key made for
this push. The key of the box is HKDF-SHA256 over the ECDH secret with `pushKey`, salt `epk`, info
`xinu-push-v1|<deviceId>`; the box is AES-256-GCM with the push's id as its associated data. Inside is `PushBody`. The
kind `withdraw` comes as a background push with `ids` and takes notices away that were answered elsewhere. A read
mark takes only the notices of the answers up to its `seq`. An app that is connected takes them away by itself, on
`state.changed`, `card.seen`, `card.updated` and `purge.applied`, and looks through those on the screen when it
connects; of what was forgotten, and of a card that ended while its push went out, it gets the push as well. The
notification extension puts the words of the box in place only when the owner switched them on for this device. A box
that does not open leaves the clear text. Vectors: `proto/vectors/push-v1.json`. Addresses that a notice may name:
`xinubot://thread/<id>`, `xinubot://thread/<id>/card/<id>`, `xinubot://device/<id>`, `xinubot://mac`,
`xinubot://phone`. They open a place and do nothing else.

**Helper operations.** `system.record` returns the installation's own record, or nothing in the operator's own.
`system.level` returns the warden's level. `system.operator_acts(after)` returns the lines of its acts file after that
number. In a hosted installation the helper and the daemon both answer `unsupported` for: every operation of
`desktop`, `apple` and `files`; storing an approval key for a Mac that runs Xinu Host; enrolling a device of kind
`node`; a container, a guest and a local model.

**The app.** The words of the notice are a resource of the app with a version. The client keeps a journal of its
pairing: `{ pairing, step: 'paired' \| 'refreshing' \| 'moving' \| 'wiping' \| 'unpaired', to? }`, written before
each step. Every local store carries the pairing it belongs to and is opened under no other.

**Defaults for a hosted installation.** The figures of R-246 are kept here. They come from the measurement of the
first host; another host is measured before it hosts.

| Default | Value |
|---|---|
| Hosted installations on a host | 1 |
| Size limit of the data volume; floor inside it | 30 GB; 2 GB, except that a question of the owner is accepted while 500 MB are free |
| Storage quotas inside it | blobs 8 GB, each browser profile 3 GB, logs 1 GB |
| Free start disk under which it is stopped; its home there | 100 GB; at most 1 GB |
| One installation at rest; with every part at its limit; the host's reserve for both | 1.7 GB; 3.5 GB; 8 GB with one heavy job of 1 GB |
| Daemon restarted above; browser stopped above | 400 MB; 1.2 GB |
| A measurement that admits | at most 30 days old, at least 24 hours long |
| `amber`; `red` | free memory with the file cache under 9 GB for 3 minutes; under 7 GB for 3 minutes, or more than 200 MB written to swap in 10 minutes |
| Stop of the account; calm period; stops that switch it off | over its working budget for 30 seconds; 10 minutes; 3 in 24 hours |
| Heavy job: slice with the lock; wait for it | at most 2 minutes; at most 10 minutes |
| Runs at once | 2 |
| Nightly hour | 03:00 plus the generation, so that it never starts with the operator's own |
| Relay: sets kept in full; `late` after | 2; 3 days without a carried copy |
| Wait for connections to end at their services during removal | 15 minutes |
| A test build: upload by; notice before it stops | day 60; 14 days |
