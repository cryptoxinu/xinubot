import type { HomeKind } from '../bots/home-paths.ts';

/** What an export says that it does not hold. A count, and never a name or a word of it. */
export type LeftOutKind =
  | 'vault_values'
  | 'other_spaces'
  | 'not_known_of_which'
  | 'private_chats'
  | 'forgotten'
  | 'lost_files'
  | 'sign_ins'
  | 'permissions'
  | 'log'
  | 'working_copies';
export interface LeftOut {
  what: LeftOutKind;
  n?: number;
}

/** `in`: how the space of a row is found. `out`: under what the owner reads that it is missing; null: it says nothing. */
export type Use = { in: string } | { out: LeftOutKind | null; why: string };
const out = (kind: LeftOutKind | null, why: string): Use => ({ out: kind, why });
const all = (names: readonly string[], use: Use): Record<string, Use> =>
  Object.fromEntries(names.map((n) => [n, use]));

/**
 * Every table and every path of the inventory stands here, and the test `export.tables` fails for one that does not: who
 * adds a table decides whether the owner gets it when they leave (E2).
 */
export const TABLES: Readonly<Record<string, Use>> = {
  threads: { in: 'its own space, and its labels' },
  messages: { in: 'the space of its chat' },
  imported_chats: { in: 'its own space, apart from chats with the bots here' },
  cards: { in: 'the space of its chat, and its own labels' },
  blobs: { in: 'the messages and cards that name it, and its own labels' },
  facts: { in: 'its own space or that of its source chat or import, and its labels' },
  fact_rivals: { in: 'the space of both facts' },
  entities: { in: 'its own space, and its labels' },
  collections: { in: 'its own space' },
  records: { in: 'its own space, and its labels' },
  wiki_pages: { in: 'its own space, and its labels' },
  wiki_lines: { in: 'the space of its page' },
  meetings: { in: 'its own space, and what its chat has read' },
  meeting_lines: { in: 'the space of its meeting' },
  ...all(['vault_items', 'vault_versions', 'vault_files'], out('vault_values', 'never leaves the vault')),
  ...all(
    ['vault_takes', 'vault_kept', 'vault_uses', 'purchases'],
    out(null, 'marks of the vault about other rows'),
  ),
  ...all(
    ['vault_keys', 'vault_asks'],
    out(null, 'keys that only a device paired with this installation opens'),
  ),
  accounts: out('sign_ins', 'an account is connected anew'),
  sign_ins: out('sign_ins', 'a sign-in belongs to a device and a tab'),
  plan_leaves: out('sign_ins', 'the owner signs a leave again when they connect the plan anew'),
  ...all(
    [
      ...['grants', 'denials', 'approvals', 'policy_items', 'rule_changes', 'model_choices', 'model_changes'],
      ...['model_bounds', 'attention_rates', 'way_marks'],
      ...['mandates', 'mandate_drafts'],
      ...['feature_switches', 'watches', 'sheet_links', 'aims'],
    ],
    out('permissions', 'what the owner allowed or set here'),
  ),
  ...all(
    ['devices', 'approval_keys', 'device_deeds', 'push_tokens', 'folders', 'owner_state', 'kept_back'],
    out('permissions', 'about the devices and folders of this installation'),
  ),
  ...all(
    [
      ...['house', 'house_homes', 'house_rooms', 'house_links', 'house_devices', 'house_parts'],
      ...['house_groups', 'house_names', 'house_habits'],
    ],
    out('permissions', 'how the things of the house are set up here'),
  ),
  ...all(
    ['audit_log', 'policy_log', 'events', 'memory_audit', 'home_changes', 'house_log', 'house_days'],
    out('log', 'what happened, one line after another'),
  ),
  ...all(
    [
      'usage',
      'usage_months',
      'record_history',
      'recall_log',
      'attention_log',
      'way_presses',
      'way_uses',
      'way_past',
    ],
    out('log', 'what happened before'),
  ),
  ...all(
    ['chunks', 'vectors', 'cache', 'telegram_messages', 'wiki_sources', 'doc_files', 'outside_files'],
    out('working_copies', 'a copy of what lies elsewhere, or made from it'),
  ),
  health_days: out('working_copies', 'numbers from Apple Health, which has them still'),
  apple_lists: out(
    'working_copies',
    'Apple Reminders holds the lists and the chat holds the requests to edit them',
  ),
  ...all(['kept_files', 'doc_edits'], out('working_copies', 'earlier versions of files')),
  made_pictures: out('working_copies', 'its picture and the words for it stand on its card'),
  ...all(['desk_projects', 'desk_jobs'], out('working_copies', "work in the bot's own Mac")),
  import_parts: out('working_copies', 'what an import has said until its report is written'),
  noted_tries: out('log', 'which messages stand on “Who tried” already'),
  extensions: out('permissions', 'which plug-ins are installed here'),
  import_items: out('working_copies', 'marks of what an import has already brought over'),
  imported_chats_gone: out('working_copies', 'marks of what was removed of earlier conversations'),
  ...all(
    ['file_jobs', 'find_picks', 'blob_notes', 'picture_reads', 'sheet_base', 'documents', 'doc_versions'],
    out('working_copies', 'work on a file, a picture or a sheet'),
  ),
  ...all(
    ['errands', 'errand_lines', 'errand_releases', 'run_legs', 'learn_findings', 'wishes'],
    out('working_copies', 'the work behind a chat, without the words on its cards'),
  ),
  call_lines: { in: 'the chat of its call, beside the card' },
  ...all(
    ['calls', 'call_talks', 'call_ins', 'call_promises'],
    out('working_copies', 'the work behind a call, whose words stand on its card'),
  ),
  call_lines_now: out(null, 'a call that goes on'),
  ...all(['call_callbacks', 'call_stops', 'call_sheets'], out(null, 'bookkeeping of this installation')),
  ...all(
    [
      'sessions',
      'runs',
      'steps',
      'actions',
      'tasks',
      'task_runs',
      'task_offers',
      'drafts',
      'proposals',
      'imports',
    ],
    out('working_copies', 'what a bot worked with; its result stands in the chat'),
  ),
  ...all(['views', 'view_revs', 'view_state'], out('working_copies', 'its words stand on its card')),
  ...all(['style_events', 'taught', 'view_examples'], out('working_copies', 'what a bot learnt from')),
  ...all(
    ['meta', 'client_ops', 'tombstones', 'commit_map', 'home_paths', 'shipped_parts', 'exports'],
    out(null, 'bookkeeping of this installation'),
  ),
  ...all(
    [
      ...['file_refs', 'file_records', 'memory_due', 'told_facts', 'held_firings', 'alarms'],
      ...['picture_refs', 'run_accounts', 'online_reads', 'work_behind', 'meeting_runs'],
    ],
    out(null, 'marks about other rows'),
  ),
  health_runs: out(null, 'marks about other rows'),
  ...all(
    [
      'leases',
      'mac_holds',
      'handoffs',
      'outward_text',
      'reservations',
      'house_doing',
      'house_waiting',
      'plan_waits',
    ],
    out(null, 'work under way'),
  ),
  ...all(
    ['x_holds', 'x_post_versions', 'x_looks', 'send_series'],
    out(null, 'which posts may stand on X, without their words'),
  ),
  ...all(
    ['shipped_updates', 'invited_starts', 'skill_loads', 'site_pace'],
    out(null, 'records of this installation'),
  ),
  ...all(
    ['prices', 'credits', 'breakers', 'cursors', 'system_jobs', 'periods', 'plan_turns'],
    out(null, 'about the services'),
  ),
  ...all(
    [
      ...['contacts_sent', 'host_state', 'house_cameras', 'house_seen', 'house_state', 'house_presence'],
      ...['house_whereabouts', 'pushes'],
    ],
    out(null, 'the state of this installation'),
  ),
  ...all(
    ['systems', 'system_versions', 'system_runs', 'system_orders', 'system_marks', 'system_pages'],
    out(
      'working_copies',
      'what a system keeps for its steps; its code is in Notes, and its results stand in the chat',
    ),
  ),
  ...all(['automations', 'occurrences', 'deliveries'], out(null, 'when a routine ran; its file is in Notes')),
  text_orders: out('permissions', 'a device signs each text order for this installation'),
  text_work_runs: out(null, 'the versions that started the runs of text orders'),
  standing_orders: out('permissions', 'what a routine may do without a question; its file is in Notes'),
  ...all(
    ['unlock_sessions', 'unlock_devices', 'owner_pin', 'blocked_ways'],
    out('permissions', 'how the owner opens their apps on the devices of this installation'),
  ),
  owner_attempts: out('log', 'who tried'),
  open_invitations: out(null, 'invitations seen before the owner answered'),
  contact_times: out('working_copies', 'dates drawn from mail and meetings'),
  finds: out('working_copies', 'what was noticed in mail and calendars, which say it themselves'),
  find_history: out(null, 'what became of what was noticed'),
  extracted_items: out(null, 'which messages and meetings a tracker has read'),
  wiki_links: out(null, 'what is still to be read'),
  wiki_nights: out(null, 'what a night cost'),
};

const OTHERS = out('working_copies', 'copies, programs and what is under way');
export const PATHS: Readonly<Record<string, Use>> = {
  'xinu.db': { in: 'the tables above' },
  'blobs/': { in: 'the messages and cards that name them, and the pictures of the bots' },
  'home/': { in: 'the folder, the first lines or the marks of each file' },
  'logs/': out('log', 'about this Mac'),
  'ledger/revocations.jsonl': out('log', 'what was purged, without its words'),
  'desktop/act-journal.jsonl': out('log', 'about this Mac'),
  'profiles/<space>/': out('sign_ins', 'live sessions'),
  'claude/logins/<account>/': out('sign_ins', 'sign-ins of a plan'),
  'house/': out('sign_ins', 'the keys of the things of the house'),
  'work/file-jobs/<job>/': OTHERS,
  ...all(
    ['workspaces/<run>/', 'quarantine/', 'kept/<row>/', 'extensions/<id>/<digest>/', 'runtimes/', 'vm/'],
    OTHERS,
  ),
  ...all(
    [
      'run/',
      'run/mac-files/',
      'run/mac-work/',
      'previous/',
      'update/',
      'try/',
      'backup/',
      'backup-index.json',
      'restore/',
      'tmp/',
    ],
    OTHERS,
  ),
  'exports/': out(null, 'where an export itself is made'),
};

/** The files of `home/` that are settings: what a bot may use, and by which model and account. */
export const SETTINGS: ReadonlySet<HomeKind> = new Set([
  'accounts',
  'providers',
  'sharing',
  'audiences',
  'bot',
]);
