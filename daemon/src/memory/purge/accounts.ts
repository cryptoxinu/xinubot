import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import type { Tx } from '../../store/index.ts';
import { skillFolders } from '../../skills/vouch.ts';
import { reaches } from '../forget.ts';
import { staysWithout } from '../people.ts';
import { plain } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { CAME, READ, blobsFrom, rowsFrom } from './came.ts';
import { type HomeHit, blobRef, homeRef, pathRef } from './files.ts';
import type { Copied } from './copies.ts';
import type { Digest, RowPlace } from './rows.ts';
import { type Commit, isOfSkill, signedSkills, wordsOfSkill } from './skill-words.ts';
import { LEAST, preview } from './texts.ts';
import { BY_PURGE, type Undone, undoneBy } from './undo.ts';

/**
 * Named in a purge: everything that came from this account, whether the account is still here or not. `health_days` stands
 * for the numbers of Apple Health, which have no account (R-642).
 */
const FROM = /^from:(acc_[0-9A-Z]{26}|health_days)$/;
export const accountsIn = (refs: readonly string[]): string[] =>
  refs.flatMap((ref) => FROM.exec(ref)?.[1] ?? []);

/** Tables that name an account, or have labels, and keep nothing of it in words. */
export const WITHOUT_WORDS = [
  ...['threads', 'sessions', 'steps', 'run_accounts', 'handoffs', 'blobs', 'file_records', 'sign_ins'],
  ...['invited_starts', 'open_invitations', 'online_reads', 'way_past'],
  // A plan leave and its turns name a sign-in, not words; the purge ends the leave and blanks the name (`endLeavesForPurge`).
  // A wait names only the sign-in it waits for: with it gone the wait is void, so `endLeavesForPurge` deletes the row and
  // the waiting run falls to its chain.
  ...['plan_leaves', 'plan_turns', 'plan_waits'],
  // By it the lines of "Who tried" are found, so it goes after them (`letGoOfTries`).
  'noted_tries',
  // Which posts may stand on X, without a word of them: without it one could go out twice (L44).
  ...['x_holds', 'x_post_versions', 'x_looks', 'send_series'],
];
export const COVERED: readonly string[] = [...Object.keys(CAME), ...WITHOUT_WORDS];

const PURGED =
  "SELECT r.value AS ref FROM tombstones t, json_each(t.match, '$.refs') r WHERE t.mode = 'purge'";

/**
 * The rows and files of these accounts, without those that a purge has taken before. A row whose place keeps nothing of what
 * goes has come since, whatever its ref: the next state of a step has that of the last one.
 */
export function cameFrom(
  r: Reader,
  accounts: readonly string[],
  o: { places: readonly RowPlace[]; digest: Digest },
): string[] {
  if (accounts.length === 0) return [];
  const gone = new Set(
    r
      .prepare(PURGED)
      .all()
      .map((x) => String(x['ref'])),
  );
  const isHere = (ref: string): boolean => !gone.has(ref);
  return [
    ...rowsFrom(r, accounts, o).flatMap(({ table, refs: all, isNew }) => {
      const refs = isNew ? all : all.filter(isHere);
      // Somebody whom another book or the owner knows as well only loses what came from here, see `letGoOfPeople`.
      return table === 'entities' ? refs.filter((id) => !staysWithout(r, id, accounts)) : refs;
    }),
    ...blobsFrom(r, accounts)
      .map((sha) => blobRef(o.digest, sha))
      .filter(isHere),
  ];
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

/** Which mails, messages and files of these accounts were noted as tries. The lines that they led to are gone by now. */
export function letGoOfTries(t: Tx, accounts: readonly string[]): void {
  t.prepare('DELETE FROM noted_tries WHERE account_id IN (SELECT value FROM json_each(?))').run([
    JSON.stringify(accounts),
  ]);
}

/** Which files online these conversations have read: what they knew of them has gone with their messages. */
export function letGoOfReads(t: Tx, threads: readonly string[]): void {
  t.prepare('DELETE FROM online_reads WHERE thread_id IN (SELECT value FROM json_each(?))').run([
    JSON.stringify(threads),
  ]);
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
/** The lines of a file that say something. */
export const linesIn = (path: string, text: string | null): string[] =>
  (isOfSkill(path) ? wordsOfSkill(text ?? '') : (text ?? '').replace(FRONT, '').split('\n')).filter(
    (line) => plain(line).length >= LEAST,
  );
/** A bot without one begins as any other, so it stays when all of it goes. */
const isSoul = (path: string): boolean => /^bots\/[^/]+\/SOUL\.md$/u.test(path);
/** What stands behind the name of a field, as it stands in other places too. */
export const valueOf = (line: string): string =>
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
    taskRuns: read((r) =>
      runsOfTasks(
        r,
        gone.flatMap((u) => u.ids),
      ),
    ),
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
export const runsOfTasks = (r: Reader, tasks: readonly string[]): string[] =>
  r
    .prepare('SELECT id FROM task_runs WHERE task IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all([JSON.stringify(tasks)])
    .map((x) => String(x['id']));
