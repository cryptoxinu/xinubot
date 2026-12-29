import type { Labels } from '@xinu/proto';
import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { OLD_SOURCE, isSourceOf } from '../../connections/registry.ts';
import { UPLOADED } from '../../store/file-records.ts';
import type { Tx } from '../../store/index.ts';
import { skillFolders } from '../../skills/vouch.ts';
import { reaches } from '../forget.ts';
import { staysWithout } from '../people.ts';
import { plain } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { type HomeHit, blobRef, homeRef, pathRef } from './files.ts';
import type { Copied } from './copies.ts';
import { type Digest, type RowPlace, refsWhere } from './rows.ts';
import { type Commit, isOfSkill, signedSkills, wordsOfSkill } from './skill-words.ts';
import { LEAST, preview } from './texts.ts';
import { BY_PURGE, type Undone, undoneBy } from './undo.ts';

/** Named in a purge: everything that came from this account, whether the account is still here or not. */
const FROM = /^from:(acc_[0-9A-Z]{26})$/;
export const accountsIn = (refs: readonly string[]): string[] =>
  refs.flatMap((ref) => FROM.exec(ref)?.[1] ?? []);

/** The labels name the account itself or something in it: `acc_…`, `acc_…/<conversation>`. */
const isNamed = (labels: string): string =>
  `EXISTS (SELECT 1 FROM json_each(${labels}, '$.privateSources') s, json_each(?1) a
  WHERE substr(s.value, 1, length(a.value)) = a.value
    OR substr(s.value, 1, length(a.value) + ${String(OLD_SOURCE.length)}) = '${OLD_SOURCE}' || a.value)`;
const NAMES = isNamed('x.labels');
/** What the owner wrote down themselves stays theirs. */
const NOT_THEIRS = `${NAMES} AND x.origin <> 'owner'`;
/** Runs in which a model had something from there before it, also those whose steps a night has taken since. */
const READ = `(SELECT x.run_id FROM steps x WHERE ${NAMES}
  UNION SELECT k.run_id FROM run_accounts k WHERE k.account_id IN (SELECT value FROM json_each(?1)))`;
const of = (column: string): string => `x.${column} IN (SELECT value FROM json_each(?1))`;
/** The things of the house that the account of a maker brought, and their parts. */
const DEVICES = '(SELECT d.id FROM house_devices d WHERE d.account_id IN (SELECT value FROM json_each(?1)))';
const PARTS = `(SELECT p.id FROM house_parts p WHERE p.device_id IN ${DEVICES})`;

/** Which rows of a table came from an account, or were made with what came from it. */
const CAME: Readonly<Record<string, string>> = {
  ...{ facts: NAMES, chunks: NAMES, recall_log: NAMES, views: NAMES, style_events: NAMES, cache: NAMES },
  ...{
    entities: `${NAMES} AND ifnull(x.join_state ->> '$.origin', x.origin) <> 'owner'`,
    tasks: NOT_THEIRS,
    wiki_pages: NAMES,
  },
  // A row goes with its last value. What the owner took from a proposal had come from there all the same.
  record_history: NAMES,
  records: `(${NAMES} AND NOT EXISTS (SELECT 1 FROM record_history h WHERE h.record_id = x.id
    AND NOT ${isNamed('h.labels')}))`,
  ...{ telegram_messages: of('account_id'), cursors: of('account_id'), contacts_sent: of('account_id') },
  ...{ contact_times: of('account_id'), extracted_items: of('account_id') },
  ...{ drafts: of('account_id'), watches: of('account_id'), sheet_links: of('account_id') },
  // A sheet that waits, the addresses that an automation was given, and what set one off.
  ...{ mandate_drafts: NAMES, automations: NAMES, occurrences: NAMES },
  // The address of a request can hold what the run had read there.
  vault_uses: `(${of('account_id')} OR x.run_id IN ${READ})`,
  // Its lines and what it proves go with the form.
  errands: NAMES,
  calls: NAMES,
  // The answer to the yes or no of the owner holds the whole suggestion.
  client_ops: `(${of('account_id')} OR x.response ->> '$.proposal.id' IN (
    SELECT p.id FROM proposals p WHERE p.source ->> 'runId' IN ${READ}))`,
  ...{ doc_files: NAMES, doc_edits: NAMES, file_jobs: NAMES, find_picks: NAMES },
  // The code of a system can hold what its bot had read, and so can what its steps kept.
  ...{ systems: NAMES, system_versions: NAMES, system_runs: NAMES },
  // An answer that described a picture can say what the same run has read there.
  picture_refs: `(${NAMES} OR x.run_id IN ${READ})`,
  // So can the words that a bot had a picture made with.
  made_pictures: `(${NAMES} OR x.run_id IN ${READ})`,
  wiki_sources: `(${of('account_id')} OR ${NAMES})`,
  actions: `(${of('account')} OR ${NAMES})`,
  // The order that a routine acts by. Without the account it can do nothing.
  standing_orders: of('account'),
  house_devices: of('account_id'),
  // As the maker calls it, also when a thing of another one stands in it by now.
  house_rooms: of('name_by'),
  // A name that the owner gave stays.
  house_parts: `x.name_by = 'device' AND x.device_id IN ${DEVICES}`,
  ...{ house_state: `x.part_id IN ${PARTS}`, house_log: `x.part_id IN ${PARTS}` },
  house_days: `x.part_id IN ${PARTS}`,
  // A question about the account itself says its name.
  cards: `(${NAMES} OR x.body ->> 'accountId' IN (SELECT value FROM json_each(?1)))`,
  messages: `x.run_id IN ${READ} AND NOT (x.role = 'owner' AND x.source = 'owner')`,
  // What a service says of itself stands on the sheets that ask for its tools, and no run made those.
  proposals: `(x.source ->> 'runId' IN ${READ} OR x.source ->> 'account' IN (SELECT value FROM json_each(?1)))`,
  events: `x.type = 'step.progress' AND x.payload ->> 'runId' IN ${READ}`,
  // What a task of the owner was given to work with there. What they taught in such a run is theirs, and stays.
  task_runs: `x.run_id IN ${READ}`,
  task_offers: `(${of('account')} OR x.run_id IN ${READ})`,
  // When the site of the account was looked at. Its address is written there without a "www.".
  site_pace: `x.origin IN (SELECT replace(origin_url, '://www.', '://') FROM accounts
    WHERE kind = 'site' AND id IN (SELECT value FROM json_each(?1)))`,
  // Who was joined to whom: the names and addresses of both stand in it, each with the card that it came from.
  memory_audit: `x.op IN ('people_join', 'people_split') AND EXISTS (SELECT 1 FROM json_each(?1) a
    WHERE instr(ifnull(x.before, '') || ifnull(x.after, ''), '"' || a.value || '/') > 0)`,
  audit_log: `x.kind = 'search' AND x.body ->> 'runId' IN ${READ}`,
};
/** Tables that name an account, or have labels, and keep nothing of it in words. */
export const WITHOUT_WORDS = [
  ...['threads', 'sessions', 'steps', 'run_accounts', 'handoffs', 'blobs', 'file_records', 'sign_ins'],
  ...['invited_starts', 'open_invitations', 'online_reads', 'way_past'],
  // A plan leave and its turns name a sign-in, not words; the purge ends the leave and blanks the name (`endLeavesForPurge`).
  // A wait names only the sign-in it waits for: with it gone the wait is void, so `endLeavesForPurge` deletes the row and
  // the waiting run falls to its chain.
  ...['plan_leaves', 'plan_turns', 'plan_waits'],
  // Which posts may stand on X, without a word of them: without it one could go out twice (L44).
  ...['x_holds', 'x_post_versions', 'x_looks', 'send_series'],
];
export const COVERED: readonly string[] = [...Object.keys(CAME), ...WITHOUT_WORDS];

/**
 * The files that somebody has from elsewhere: the owner sent it, or another conversation read it there. The row of a file
 * says only who brought its bytes first. What the account itself brought goes with the step or the card that has it.
 */
const FROM_ELSEWHERE = `SELECT sha256 FROM file_refs UNION ${UPLOADED}
  UNION SELECT x.sha256 FROM file_records x WHERE NOT ${NAMES}
  UNION SELECT json_extract(x.body, '$.blob') FROM cards x
    WHERE x.kind = 'file' AND json_extract(x.body, '$.blob') IS NOT NULL AND NOT ${NAMES}`;

const PURGED =
  "SELECT r.value AS ref FROM tombstones t, json_each(t.match, '$.refs') r WHERE t.mode = 'purge'";

/** The rows and files of these accounts, without those that a purge has taken before. */
export function cameFrom(
  r: Reader,
  accounts: readonly string[],
  o: { places: readonly RowPlace[]; digest: Digest },
): string[] {
  if (accounts.length === 0) return [];
  const ids = JSON.stringify(accounts);
  const gone = new Set(
    r
      .prepare(PURGED)
      .all()
      .map((x) => String(x['ref'])),
  );
  return [
    ...o.places.flatMap((p) => {
      const where = CAME[p.table];
      const refs = where === undefined ? [] : refsWhere(r, p, where, ids, o.digest);
      // Somebody whom another book or the owner knows as well only loses what came from here, see `letGoOfPeople`.
      return p.table === 'entities' ? refs.filter((id) => !staysWithout(r, id, accounts)) : refs;
    }),
    ...r
      .prepare(`SELECT x.sha256 FROM blobs x WHERE ${NOT_THEIRS} AND x.sha256 NOT IN (${FROM_ELSEWHERE})`)
      .all([ids])
      .map((x) => blobRef(o.digest, String(x['sha256']))),
  ].filter((ref) => !gone.has(ref));
}

/**
 * The digests of events and of whoever invited the owner to them, which say nothing without their calendar, and which
 * files of the account a conversation has read. With them goes how fast the owner answered the mails of the account.
 */
export function letGoOfInvitations(t: Tx, accounts: readonly string[]): void {
  const ids = JSON.stringify(accounts);
  for (const table of ['invited_starts', 'open_invitations', 'online_reads', 'way_past'])
    t.prepare(`DELETE FROM ${table} WHERE account_id IN (SELECT value FROM json_each(?))`).run([ids]);
  t.prepare("DELETE FROM way_marks WHERE state = 'looked' AND key IN (SELECT value FROM json_each(?))").run([
    ids,
  ]);
}

/** Which files online these conversations have read: what they knew of them has gone with their messages. */
export function letGoOfReads(t: Tx, threads: readonly string[]): void {
  t.prepare('DELETE FROM online_reads WHERE thread_id IN (SELECT value FROM json_each(?))').run([
    JSON.stringify(threads),
  ]);
}

/** Nothing in these chats came from there any more. The next session begins without it and says anew what it holds. */
export function letGoOfThreads(t: Tx, accounts: readonly string[]): void {
  if (accounts.length === 0) return;
  const mine = (source: string): boolean => accounts.some((id) => isSourceOf(source, id));
  const put = t.prepare('UPDATE threads SET labels = ?, taint_sources = ? WHERE id = ?');
  for (const row of t.prepare(`SELECT * FROM threads x WHERE ${NAMES}`).all([JSON.stringify(accounts)])) {
    const labels = JSON.parse(String(row['labels'])) as Labels;
    const from = JSON.parse(String(row['taint_sources'])) as { label: string }[];
    const privateSources = labels.privateSources.filter((s) => !mine(s));
    put.run([
      JSON.stringify({ ...labels, privateSources, private: labels.private && privateSources.length > 0 }),
      JSON.stringify(from.filter((s) => !mine(s.label.replace(/^source:/, '')))),
      String(row['id']),
    ]);
  }
}

/** The runs that have read there. */
export const runsOf = (r: Reader, accounts: readonly string[]): string[] =>
  accounts.length === 0
    ? []
    : r
        .prepare(`SELECT run_id AS id FROM ${READ}`)
        .all([JSON.stringify(accounts)])
        .map((x) => String(x['id']));

/** What runs changed in `home/`, or suggested and the owner took; and the files in which somebody else wrote too. */
function changesBy(
  r: Reader,
  runs: readonly string[],
): { theirs: Commit[]; ids: string[]; all: Commit[]; others: Set<string> } {
  const rows = r
    .prepare(
      `SELECT c.change_id, c.commit_id, p.path, c.actor = ?2 AS by_purge,
           coalesce(c.run_id IN (SELECT value FROM json_each(?1)), 0) OR c.proposal_id IN (
           SELECT id FROM proposals WHERE source ->> 'runId' IN (SELECT value FROM json_each(?1))) AS theirs
         FROM home_changes c JOIN home_paths p ON p.n = c.n ORDER BY c.n`,
    )
    .all([JSON.stringify(runs), BY_PURGE]);
  const [theirs, all, ids] = [new Map<string, Commit>(), new Map<string, Commit>(), new Set<string>()];
  const put = (to: Map<string, Commit>, commit: string, path: string): void => {
    const known = to.get(commit) ?? { commit, paths: [] };
    known.paths.push(path);
    to.set(commit, known);
  };
  const others = new Set<string>();
  for (const row of rows) {
    const [commit, path] = [String(row['commit_id']), String(row['path'])];
    put(all, commit, path);
    if (row['theirs'] === 1) {
      put(theirs, commit, path);
      ids.add(String(row['change_id']));
    } else if (row['by_purge'] !== 1) others.add(path);
  }
  return { theirs: [...theirs.values()], ids: [...ids], all: [...all.values()], others };
}

const FRONT = /^---\n[\s\S]*?\n?---(?:\n|$)/;
const linesIn = (path: string, text: string | null): string[] =>
  (isOfSkill(path) ? wordsOfSkill(text ?? '') : (text ?? '').replace(FRONT, '').split('\n')).filter(
    (line) => plain(line).length >= LEAST,
  );
/** A bot without one begins as any other, so it stays when all of it goes. */
const isSoul = (path: string): boolean => /^bots\/[^/]+\/SOUL\.md$/u.test(path);
/** What stands behind the name of a field, as it stands in other places too. */
const valueOf = (line: string): string =>
  line
    .replace(/^\s*[\w-]+:\s+/u, '')
    .trim()
    .replace(/^(["'])(.*)\1$/u, '$2');

export interface Written {
  hits: HomeHit[];
  /** The changes that are undone in files with fields, by their ids. */
  undo: string[];
  /** Runs of tasks that go whole. */
  taskRuns: string[];
  /** What is looked for in the copies. */
  copied: Copied;
}
/**
 * What these runs, or suggestions of theirs, have put into the texts of the bots, notes and skills: lines, and in
 * `BOT.yaml` and a task the fields. A file that nobody else wrote in goes whole. A skill that the owner has signed is
 * their own text, and stays as they signed it.
 */
export async function writtenBy(
  read: <T>(fn: (r: Reader) => T) => T,
  home: Pick<HomeRepo, 'sides' | 'versions'>,
  runs: readonly string[],
  digest: Digest,
): Promise<Written> {
  const nothing = { hits: [], undo: [], taskRuns: [], copied: { texts: [], skills: [] } };
  if (runs.length === 0) return nothing;
  const { lines, whole, undo, units, unitOf } = read((r) => {
    const put = new Map<string, Set<string>>();
    const { theirs, ids, all: commits, others } = changesBy(r, runs);
    const undoes = undoneBy(r, home, ids);
    const touched = theirs.flatMap((c) => c.paths);
    const signed = signedSkills(r, home, touched, commits).texts;
    for (const { commit, paths } of theirs) {
      const { before, after } = home.sides(r, commit);
      const text = (v: HomeView | null, path: string): string[] => linesIn(path, v?.read(path) ?? null);
      for (const path of paths) {
        if (!reaches(path, 'owner') && !isOfSkill(path) && !isSoul(path)) continue;
        if (/\/task\.json$/u.test(path) && undoes.unitOf(path) !== undefined) continue;
        const stays = linesIn(path, signed.get(path) ?? null);
        const old = new Set([...text(before, path), ...stays].map(digest));
        const all = put.get(path) ?? new Set();
        for (const d of text(after, path).map(digest)) if (!old.has(d)) all.add(d);
        put.set(path, all);
      }
    }
    const isAlone = (path: string): boolean =>
      ![others.has(path), signed.has(path), isSoul(path)].includes(true) &&
      !(path.endsWith('/SKILL.md') && undoes.unitOf(path) !== undefined);
    return {
      ...{ lines: put, whole: new Set([...put.keys()].filter(isAlone)) },
      ...{ undo: undoes.units.length === 0 ? [] : ids, ...undoes },
    };
  });
  const hits = new Map<string, HomeHit>();
  const texts = new Set(units.flatMap((u) => u.gone));
  const put = (ref: string, path: string, blobId: string, words: string, found: string[] = []): void => {
    const hit = hits.get(ref) ?? {
      ...{ ref, path, preview: preview(words), versions: [], lines: [], blocks: [], all: [] },
      ...{ needsTick: true, along: [] },
    };
    const lines = [...new Set([...hit.lines, ...found])];
    hits.set(ref, {
      ...hit,
      versions: [...hit.versions, blobId],
      ...{ lines, all: lines },
    });
  };
  for await (const { path, blobId, text } of home.versions()) {
    const unit = unitOf(path);
    if (unit?.whole === true) {
      put(pathRef(digest, unit.at), unit.at, blobId, namedAs(unit));
      continue;
    }
    const says = unit?.says(path, text);
    if (says !== undefined) {
      if (says !== text) put(homeRef(digest, path), path, blobId, unit?.gone[0] ?? path);
      continue;
    }
    const mine = lines.get(path);
    if (mine === undefined) continue;
    const isWhole = whole.has(path);
    const found = linesIn(path, text).filter((line) => mine.has(digest(line)));
    // A heading, such as "Steps", stands in what others wrote too.
    for (const line of found) if (!line.startsWith('#')) texts.add(valueOf(line));
    const [first = path] = found;
    if (isWhole) put(pathRef(digest, path), path, blobId, first);
    else if (found.length > 0) put(homeRef(digest, path), path, blobId, first, found.map(digest));
  }
  const skills = skillFolders([...hits.values()].map((h) => `${h.path}/`));
  const gone = units.filter((u) => u.whole);
  return {
    ...{ hits: [...hits.values()], undo },
    taskRuns: read((r) => runsOfTasks(r, gone)),
    copied: {
      texts: [...texts],
      skills: skills.map(({ folder, name }) => ({
        ...{ bot: /^bots\/([^/]+)\//u.exec(folder)?.[1] ?? null, name },
        whole: gone.some((u) => u.at === folder) || whole.has(`${folder}/SKILL.md`),
      })),
    },
  };
}
const namedAs = (u: Undone): string => `The whole task ${u.at.slice(u.at.lastIndexOf('/') + 1)}`;
const runsOfTasks = (r: Reader, tasks: readonly Undone[]): string[] =>
  r
    .prepare('SELECT id FROM task_runs WHERE task IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all([JSON.stringify(tasks.flatMap((u) => u.ids))])
    .map((x) => String(x['id']));
