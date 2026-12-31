# How long the rows of each table stay

What `04-security.md`, section 8, says for each kind of data, table by table as the code has it (migrations to 0263,
December 28, 2026). `retention/` runs each night at 04:40; other sweeps belong to the part that writes the table. A purge by
the owner reaches all of them and is not named again. Nothing here is new behaviour.

## Goes by age

| Table | When |
|---|---|
| `steps`, `usage`, `reservations` | 30 days after the run ended, never in the month that runs; `usage_months` keeps the totals |
| `sessions` | 30 days after a later session of the chat has taken over |
| `policy_log`; the bodies in `audit_log` about runs | 30 days. The chain, its times and digests stay |
| `task_runs.plan` | 90 days. That the task ran stays |
| `attention_log`, `doc_edits`, `file_jobs`, `find_picks`, `house_log`, `house_presence`, `house_whereabouts`, `online_reads`, `sign_ins` | 30 days |
| `kept_files` | 30 days, or 7 when all together pass 2 GB |
| `house_days` | 13 months |
| `system_runs`; unused `system_versions` | 400 days; 30 days |
| `extracted_items` | 90 days, unless still open |
| `invited_starts`, `open_invitations` | 2 days, 40 days |
| `alarms`, `model_changes` that were only shown | 1 day |
| `mandate_drafts` | 7 days, or with their card |
| `picture_reads`, `recall_log`, `pushes` | 62 days; 30 days; by the limit in `push/` |
| `telegram_messages`, `telegram_messages_fts` | 90 days, or not kept at all, as the owner chose |
| `cache` | by the time that stands in the row; whole when the disk is short |

## Goes with what it belongs to

| Tables | With what |
|---|---|
| `automations`, `watches`, `held_firings` | the routine, or the device that held it |
| `collections`, `sheet_base` | the tracker or its link |
| `accounts`, their `cursors`, `contacts_sent` | the account |
| `push_tokens`, `device_deeds` | the device |
| `blobs`, `blob_notes`, `picture_refs` | the last thing that refers to them, a day later |
| `chunks`, `vectors`, `doc_files`, `messages_fts`, `recall_fts`, `recall_terms` | their source |
| `views`, `view_revs`, `view_state`, `view_examples` | the card; ten revisions |
| `vault_versions`, `vault_files`, `vault_takes`, `vault_keys`, `vault_asks` | the item, ten versions; the key |
| `house_devices`, `house_homes`, `house_parts`, `house_rooms`, `house_groups`, `house_links`, `house_names`, `house_seen`, `house_state` | the thing |
| `extensions`, `feature_switches`, `model_choices`, `attention_rates`, `shipped_parts`, `shipped_updates`, `policy_items`, `denials`, `rule_changes` | the setting, when it is changed or taken back |
| `systems`, `system_orders`, `system_marks` | the system |
| `import_parts`, `learn_findings`, `memory_due`, `outward_text`, `leases`, `breakers`, `house_doing`, `house_waiting`, `errand_releases`, `fact_rivals`, `contact_times`, `style_events`, `file_records`, `periods`, `host_state` | the work or the state that they are about |
| `meta`, `cursors` | each kind of key by the part that writes it |

## Stays, one row for each thing

`devices`, `approval_keys`, `owner_state`, `folders`, `house`, `system_jobs`, `model_bounds`, `prices`, `credits`,
`sheet_links`, `plan_leaves`, `entities`, `tasks`, `taught`, `errands`, `mandates`, `imports`, `usage_months`, `wishes`,
`wiki_pages`, `wiki_lines`, `wiki_links`, `wiki_nights`, `wiki_sources`, `commit_map`, `vault_items`, `vault_kept`. They grow with what the owner has and
does, and not by themselves.

## Grows for good

| Table | Why its rows stay | What a sweep would take |
|---|---|---|
| `events` | About eighty queries read it: the order of a chat, sync, undo, what a purge has to reach. Triggers refuse a delete | The place of each message, and "undo" of what is older |
| `messages`, `threads`, `cards`, `imported_chats` | The chat, which the owner reads, searches and exports | What the owner can see |
| `drafts` | A draft expires after 7 days and stays on its card. The voice, "you wrote there" and a restore read old ones | What went out, and under which text |
| `actions`, `approvals`, `grants`, `handoffs`, `deliveries`, `occurrences`, `runs`, `run_legs`, `run_accounts` | What was done, by whose leave, and whether it went. The duplicate check of a send and of a routine reads them | An audit, or a second send |
| `audit_log` (without bodies), `memory_audit`, `home_changes`, `home_paths`, `proposals` | The chain, and the history that "take back" reads | Undo and audit |
| `records`, `record_history`, `facts`, `tombstones`, `imported_chats_gone`, `import_items` | The owner's own data, its undo, and what must not come back | Data, or something forgotten that returns |
| `client_ops` | The first answer to each request of a device (R-274). An unsent request stays on its device without a limit, so none is surely too old | A request that is done twice. **Unsure:** a year would do, if the devices gave up older ones |
| `skill_loads`, `exports`, `errand_lines`, `plan_turns` | Small rows about a run, an export, a form, a request of a plan | Nothing that is seen. **Unsure:** `plan_turns` counts what a signed leave has used |
| `file_refs`, `outside_files`, `told_facts`, `kept_back`, `task_runs` | Marks that keep words from outside, or of another space, known as such | A guard |

**No sweep was added.** Of what grows for good each table is seen, undone, exported, audited or a guard, apart from the two
marked unsure and the small rows beside them. The one that matters for the size is `events`. It can shrink only when its readers
no longer need the old payloads, which is work of its own: the order of a chat, undo and the purge first need a place
of their own for what they read there.
