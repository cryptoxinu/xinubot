import { XinuError } from '../errors.ts';

/**
 * What a set holds. Every table and every path of the inventory stands in one of these lists, and the test
 * `set.allowlist` fails for one that does not: who adds a table decides here whether it survives the loss of the Mac.
 */
export const TABLES_IN: ReadonlySet<string> = new Set([
  ...[
    'meta',
    'devices',
    'approval_keys',
    'device_deeds',
    'push_tokens',
    'client_ops',
    'owner_state',
    'audit_log',
    'tombstones',
  ],
  ...['threads', 'events', 'messages', 'cards', 'drafts', 'handoffs', 'sessions', 'blobs'],
  // Without them a post whose outcome nobody knows could go out once more after a restore.
  ...['x_holds', 'x_post_versions', 'x_looks', 'send_series'],
  ...['runs', 'steps', 'leases', 'actions', 'approvals', 'outward_text', 'usage', 'reservations', 'prices'],
  // The totals of what expired, and which message has which file.
  ...['usage_months', 'file_refs'],
  // Without it a purge after a restore would not know what was made of an account more than 30 days ago.
  'run_accounts',
  // Which runs had a number from Apple Health. The numbers themselves are in no set.
  'health_runs',
  ...[
    'grants',
    'denials',
    'policy_items',
    'rule_changes',
    'policy_log',
    'contacts_sent',
    'credits',
    'breakers',
  ],
  // The totals of what expired, which message has which file, and what is known of the others.
  ...['usage_months', 'file_refs', 'file_records'],
  ...['entities', 'facts', 'chunks', 'wiki_pages', 'wiki_sources', 'wiki_links', 'wiki_lines', 'wiki_nights'],
  // Without it no bot could get a new version of the starter that it came from.
  ...['shipped_parts', 'shipped_updates', 'feature_switches'],
  // Of which day the owner has an export, for the word of a purge that came later.
  'exports',
  ...['proposals', 'home_changes', 'home_paths', 'imports', 'commit_map', 'memory_audit', 'style_events'],
  // What an import has asked for, or an old folder would ask again, and what was said to an earlier assistant.
  // Without what was removed of that, the next import would bring it back.
  ...['import_items', 'import_parts', 'imported_chats', 'imported_chats_gone'],
  // Its files are in no set: after a restore each plug-in is off, and is offered again where its source is still there.
  'extensions',
  // Which messages are still to be read: nothing works that out again after a restore.
  'memory_due',
  // Since when the owner keeps something from a bot: without it an old yes would hold again.
  'kept_back',
  'told_facts',
  // Which facts may not both hold: without it a restore would give each of them as certain.
  'fact_rivals',
  ...['recall_log', 'tasks', 'automations', 'occurrences', 'deliveries', 'system_jobs', 'attention_log'],
  // Without it what the owner wants less of would ring again after a restore.
  'attention_rates',
  // Without them a way that the owner removed would be learned again after a restore, and asked about again.
  ...['way_marks', 'way_presses', 'way_uses', 'way_past'],
  ...['watches', 'mandates', 'mandate_drafts', 'periods', 'held_firings', 'alarms'],
  // The owner's signed leave for a plan, and the day's count against it: a restore keeps both, so the leave need not be
  // signed again and the day's turns cannot start over. A held turn left mid-run is settled by recovery at the next start.
  // `plan_waits` keeps a waiting run's first-wait time so its deadline is not renewed by a restore; recovery drops any
  // whose run is no longer waiting.
  ...['plan_leaves', 'plan_turns', 'plan_waits'],
  // Without it the limits of a day for what invitations start would begin anew after a restore.
  'invited_starts',
  // Without it a yes of the owner would pass for one that the invitation says of itself.
  'open_invitations',
  // Which sentences have taught something: without it a restore would teach or ask them again.
  ...['taught', 'task_runs'],
  // Without the second one a restore would begin the pace of every site anew.
  ...['task_offers', 'site_pace'],
  // Without them a form that was sent would be a new one after a restore, and could go twice.
  ...['errands', 'errand_lines', 'errand_releases'],
  // Without them a call would pass for one that never was, and who does not want one could be called.
  ...['calls', 'call_callbacks', 'call_stops', 'call_sheets', 'call_talks', 'call_ins', 'call_promises'],
  // The text of calls, where the owner has it kept.
  'call_lines',
  // The sound is gone by then, so what was said in a meeting is nowhere else.
  ...['meetings', 'meeting_lines'],
  // Without it a purge after a restore would not reach what a bot has said from a meeting.
  'meeting_runs',
  ...['learn_findings', 'skill_loads'],
  // Without them the mail of the last weeks would be read, and paid for, once more.
  ...['contact_times', 'extracted_items'],
  // How far long work has come, and what was asked for that is not built.
  ...['run_legs', 'wishes'],
  ...['collections', 'records', 'record_history', 'accounts', 'telegram_messages', 'folders', 'cursors'],
  'aims',
  // Without the lines of the last step a restore would take what was changed here for what the sheet says.
  ...['sheet_links', 'sheet_base'],
  // Without it work of a bot would start the bot again after a restore, as nobody knew any more that it was its own.
  'work_behind',
  // Without them the same bill would be told of once more, and what the owner called wrong would come back.
  ...['finds', 'find_history'],
  // What a system is and what it has kept: without the runs nobody can say what a price was last week, and a paper book begins anew.
  ...['systems', 'system_versions', 'system_runs', 'system_orders', 'system_marks', 'system_pages'],
  // Without it what a bot saved out of the web would pass for the owner's own after a restore.
  'outside_files',
  // What was told once is not told again.
  'noted_tries',
  ...['model_choices', 'model_changes', 'model_bounds', 'views', 'view_revs', 'view_state'],
  'view_examples',
  'house_homes',
  ...['house', 'house_rooms', 'house_links', 'house_devices', 'house_parts', 'house_groups', 'house_names'],
  ...['house_seen', 'house_state', 'house_log', 'house_days', 'house_presence', 'house_whereabouts'],
  'house_habits',
  // The envelopes go as they are, and so does the owner's key, sealed for each device: neither a set nor its test can open one.
  ...[
    'vault_items',
    'vault_versions',
    'vault_takes',
    'vault_kept',
    'vault_files',
    'vault_uses',
    'purchases',
    'vault_keys',
    'vault_asks',
  ],
  // The entries for the search among `chunks` carry the id of their file, so the two stay together.
  'doc_files',
  'find_picks',
  // Every version of a document that was composed, and what it was made of: an older one can be put back.
  ...['documents', 'doc_versions'],
  // On which device the PIN rests, who tried, and whom the owner has blocked.
  ...['unlock_devices', 'owner_attempts', 'blocked_ways'],
  // What the owner ordered with a routine. It hangs on a key, which is judged each time.
  'standing_orders',
  // What was read of a picture, which code judges again for secrets after a restore, and how often a run has sent it.
  ...['blob_notes', 'picture_refs', 'picture_reads'],
  // With what words a model made a picture, and what it cost. The picture lies with its card.
  'made_pictures',
]);

/** Of a table whose rows are deleted in the copy. */
export interface LeftOut {
  why: string;
  /** The column with a file that the row holds a reference to. */
  blob?: string;
  /** The few rows that stay, and what of them does not. A file goes in any case. */
  keeps?: { where: string; without: string };
}
export const TABLES_OUT: Readonly<Record<string, LeftOut>> = {
  text_orders: { why: 'a signed text order does not survive a restore' },
  text_work_runs: { why: 'the runs of text orders before a restore' },
  // An open app does not survive a restore: the owner opens it again with their face or finger.
  unlock_sessions: { why: 'which apps are open now' },
  owner_pin: {
    why: 'worth nothing without the key of this installation, which no set holds; the owner sets it again',
  },
  cache: { why: 'copies of what the web says, fetched again', blob: 'blob' },
  apple_lists: { why: 'the Mac reads Apple Reminders anew and must never replay edits from a backup' },
  // The list that it belongs to, `run/mac-files/names.json`, is in no set either, so after a restore nobody is shown a file.
  mac_holds: { why: "who was inside the bot's own Mac since the last look into its folder" },
  // The owner was promised them for 30 days, and a set lives longer. A restore ends the offer of Undo.
  kept_files: { why: 'earlier versions of files that are not ours, for a short time', blob: 'old_blob' },
  // The same for the documents that a bot has changed, with the lines of each change.
  doc_edits: {
    why: 'changes of files that are not ours, with their earlier versions, for a short time',
    blob: 'earlier',
    // Keep the lines needed for a look, what a look found and which repeats were used. The earlier file and Undo stay out.
    keeps: {
      where: `online IS NOT NULL AND (
        action_id IN (SELECT id FROM actions WHERE state IN ('dispatched', 'unconfirmed'))
        OR online ->> '$.isFound' = 1 OR json_array_length(online, '$.again') > 0)`,
      without: "earlier = NULL, online = json_set(online, '$.canUndo', json('false'))",
    },
  },
  // After a restore a conversation reads the file again before it changes it.
  online_reads: { why: 'which files online a conversation has read, for a short time' },
  // The files that came of them lie with their cards.
  file_jobs: { why: 'work on files that is over, kept for a short time' },
  // Its folders are in that Mac alone, and after a restore none of them is known there.
  desk_projects: { why: "projects in the bot's own Mac, which is in no backup" },
  desk_jobs: { why: "what ran in the bot's own Mac, which is in no backup" },
  call_lines_now: {
    why: 'what is said in a call that goes on. Only the owner can have it kept, and then it stands elsewhere',
  },
  sign_ins: {
    why: 'sign-ins under way and how the last ones went; the tab and the device are gone after a restore',
  },
  // An old one would take a house away again after a restore.
  house_doing: { why: 'what the program of the house on this Mac has not answered yet' },
  house_waiting: {
    why: 'an order that waited for a house elsewhere makes no sense any more after a restore',
  },
  // What was made with one is emptied in the copy too, see `without-health.ts`.
  health_days: { why: 'the numbers from Apple Health, which are in no copy (R-642)' },
  // An old copy knows nothing of what was switched off since. After a restore every camera is off (R-639).
  house_cameras: { why: 'which cameras the owner may look at, switched on anew after a restore' },
  host_state: { why: 'how this Mac is and when it started; read again at the next start' },
  pushes: { why: 'notices for devices that a restore cuts off' },
  vectors: { why: 'worked out again from the text (R-298)' },
};
/**
 * What "Undo" needs. The copy from before an update keeps these rows: it stays on this Mac, and so does what they stand for,
 * so after a way back every notice that offers "Undo" still can.
 */
export const FOR_UNDO: readonly string[] = ['kept_files', 'doc_edits'];

export type PathUse =
  /** A part of the set. */
  | 'in'
  /** It travels beside the sets. */
  | 'alone'
  | { out: string };
export const PATHS: Readonly<Record<string, PathUse>> = {
  'xinu.db': 'in',
  'blobs/': 'in',
  'home/': 'in',
  'ledger/revocations.jsonl': 'alone',
  'workspaces/<run>/': { out: 'scratch of a run' },
  'work/file-jobs/<job>/': { out: 'scratch of a job' },
  'quarantine/': { out: 'downloads nobody trusts' },
  // The owner was promised them for 30 days. A restore ends the offer of Undo.
  'kept/<row>/': { out: 'copies of what went to the Trash, for a short time' },
  'extensions/<id>/<digest>/': { out: 'installed again' },
  'profiles/<space>/': { out: 'live sessions; the owner signs in again' },
  // A plan sign-in's own folder (the vendor's login state). Never copied: a login is not ours to carry. A restore or a
  // way-back signs the account out (its row's generation is bumped and it needs signing in again), and a purge takes it
  // with the account. So after any of the three the owner signs in again, as with `profiles/` (LN-39, L86).
  'claude/logins/<account>/': { out: 'plan sign-ins; the owner signs in again' },
  'runtimes/': { out: 'installed again, and the owner signs in again to what has its sign-in there' },
  'vm/': { out: 'installed again' },
  'run/': { out: 'belongs to a running process' },
  'run/mac-files/': { out: "on its way to or from a bot's own Mac" },
  'run/mac-work/': { out: "on its way to or from the work in a bot's own Mac" },
  'previous/': { out: 'the release before this one' },
  'update/': { out: 'an update under way: its journal, the image and the copy that waits for the owner' },
  'try/': { out: 'a try-out: a second copy, which goes after 7 days (R-569)' },
  'backup/': { out: 'plain copies while a run is under way' },
  'restore/': { out: 'plain copies while a restore is under way, and what one has put aside' },
  'exports/': { out: 'sealed for the device that asked, for a day at most' },
  'backup-index.json': { out: 'made again from the manifests' },
  'desktop/act-journal.jsonl': { out: 'about this Mac alone' },
  // Its key is in the Keychain of this Mac. A restore on this Mac leaves both where they are, so the devices go on
  // answering. On another Mac each of them has to be added again.
  'house/': { out: 'worth nothing without its key, which no set holds' },
  'logs/': { out: 'about this Mac alone' },
  'tmp/': { out: 'scratch' },
};

/** `<UTC yyyymmddThhmmssZ>-e<epoch>-s<head seq>`. */
const SET = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-e(\d{1,16})-s(\d{1,16})$/;
export const SET_FILES = ['db.age', 'home.age', 'manifest.age', 'kept.age'] as const;
export type SetFile = (typeof SET_FILES)[number];
const DIGEST = '[0-9a-f]{64}';
export const isDigest = (v: unknown): v is string =>
  typeof v === 'string' && new RegExp(`^${DIGEST}$`).test(v);

export interface SetName {
  name: string;
  /** When it was taken, by the clock of that moment. */
  at: number;
  epoch: number;
  headSeq: number;
}

export function setName(at: number, epoch: number, headSeq: number): string {
  const time = new Date(at).toISOString().replaceAll(/[-:]/g, '').replace(/\.\d+/, '');
  return `${time}-e${epoch}-s${headSeq}`;
}

/** Null for anything else that lies there. */
export function readSetName(name: string): SetName | null {
  const found = SET.exec(name);
  if (found === null) return null;
  const [year, month, day, hour, minute, second, epoch, headSeq] = found.slice(1).map(Number) as [
    ...[number, number, number, number, number, number, number, number],
  ];
  const at = Date.UTC(year, month - 1, day, hour, minute, second);
  return setName(at, epoch, headSeq) === name ? { name, at, epoch, headSeq } : null;
}

/** Oldest first: by epoch, then by the last event. The clock has no say. */
export const inOrder = (a: SetName, b: SetName): number =>
  a.epoch - b.epoch || a.headSeq - b.headSeq || a.at - b.at || (a.name < b.name ? -1 : 1);

const NAMES = new RegExp(
  `^(?:format\\.json|claim\\.age|ledger\\.age|blobs/${DIGEST}\\.age|sets/([^/]+)/(?:${SET_FILES.map((f) => f.replace('.', '\\.')).join('|')}))$`,
);
/** Whether this is the name of a file of ours at a destination. Nothing else is ever read, written or removed there. */
export function isStoredName(name: string): boolean {
  const found = NAMES.exec(name);
  return found !== null && (found[1] === undefined || readSetName(found[1]) !== null);
}
export function requireStoredName(name: string): string {
  if (!isStoredName(name)) throw new XinuError('invalid_argument', 'no file of a backup has this name');
  return name;
}

export const blobName = (stored: string): string => `blobs/${stored}.age`;
export const inSet = (set: string, file: SetFile): string => `sets/${set}/${file}`;
