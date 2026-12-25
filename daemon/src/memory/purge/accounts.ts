import type { Labels } from '@xinu/proto';
import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import type { Tx } from '../../store/index.ts';
import { reaches } from '../forget.ts';
import { plain } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { type HomeHit, blobRef, homeRef, pathRef } from './files.ts';
import { type Digest, type RowPlace, refsWhere } from './rows.ts';
import { type Commit, isOfSkill, signedSkills, wordsOfSkill } from './skill-words.ts';
import { LEAST, preview } from './texts.ts';

/** Named in a purge: everything that came from this account, whether the account is still here or not. */
const FROM = /^from:(acc_[0-9A-Z]{26})$/;
export const accountsIn = (refs: readonly string[]): string[] =>
  refs.flatMap((ref) => FROM.exec(ref)?.[1] ?? []);

/** The labels name the account itself or something in it: `acc_…`, `acc_…/<conversation>`. */
const NAMES = `EXISTS (SELECT 1 FROM json_each(x.labels, '$.privateSources') s, json_each(?1) a
  WHERE substr(s.value, 1, length(a.value)) = a.value)`;
/** What the owner wrote down themselves stays theirs. */
const NOT_THEIRS = `${NAMES} AND x.origin <> 'owner'`;
/** Runs in which a model had something from there before it. */
const READ = `(SELECT x.run_id FROM steps x WHERE ${NAMES})`;
const of = (column: string): string => `x.${column} IN (SELECT value FROM json_each(?1))`;
/** The things of the house that the account of a maker brought, and their parts. */
const DEVICES = '(SELECT d.id FROM house_devices d WHERE d.account_id IN (SELECT value FROM json_each(?1)))';
const PARTS = `(SELECT p.id FROM house_parts p WHERE p.device_id IN ${DEVICES})`;

/** Which rows of a table came from an account, or were made with what came from it. */
const CAME: Readonly<Record<string, string>> = {
  ...{ facts: NAMES, chunks: NAMES, recall_log: NAMES, views: NAMES, style_events: NAMES, cache: NAMES },
  ...{ entities: NOT_THEIRS, tasks: NOT_THEIRS, records: NOT_THEIRS, wiki_pages: NAMES },
  ...{ telegram_messages: of('account_id'), cursors: of('account_id'), contacts_sent: of('account_id') },
  drafts: of('account_id'),
  // The answer to the yes or no of the owner holds the whole suggestion.
  client_ops: `(${of('account_id')} OR x.response ->> '$.proposal.id' IN (
    SELECT p.id FROM proposals p WHERE p.source ->> 'runId' IN ${READ}))`,
  wiki_sources: `(${of('account_id')} OR ${NAMES})`,
  actions: `(${of('account')} OR ${NAMES})`,
  house_devices: of('account_id'),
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
  audit_log: `x.kind = 'search' AND x.body ->> 'runId' IN ${READ}`,
};
/** Tables that name an account, or have labels, and keep nothing of it in words. */
export const WITHOUT_WORDS = ['threads', 'sessions', 'steps', 'handoffs', 'blobs'];
export const COVERED: readonly string[] = [...Object.keys(CAME), ...WITHOUT_WORDS];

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
      return where === undefined ? [] : refsWhere(r, p, where, ids, o.digest);
    }),
    ...r
      .prepare(`SELECT x.sha256 FROM blobs x WHERE ${NOT_THEIRS}`)
      .all([ids])
      .map((x) => blobRef(o.digest, String(x['sha256']))),
  ].filter((ref) => !gone.has(ref));
}

/** Nothing in these chats came from there any more. The next session begins without it and says anew what it holds. */
export function letGoOfThreads(t: Tx, accounts: readonly string[]): void {
  if (accounts.length === 0) return;
  const mine = (source: string): boolean => accounts.some((id) => source.startsWith(id));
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
        .prepare(`SELECT DISTINCT x.run_id AS id FROM steps x WHERE ${NAMES}`)
        .all([JSON.stringify(accounts)])
        .map((x) => String(x['id']));

/** What runs changed in `home/`, or suggested and the owner took; and the files in which somebody else wrote too. */
function changesBy(
  r: Reader,
  runs: readonly string[],
): { theirs: Commit[]; all: Commit[]; others: Set<string> } {
  const rows = r
    .prepare(
      `SELECT c.commit_id, p.path, coalesce(c.run_id IN (SELECT value FROM json_each(?1)), 0) OR c.proposal_id IN (
           SELECT id FROM proposals WHERE source ->> 'runId' IN (SELECT value FROM json_each(?1))) AS theirs
         FROM home_changes c JOIN home_paths p ON p.n = c.n ORDER BY c.n`,
    )
    .all([JSON.stringify(runs)]);
  const [theirs, all] = [new Map<string, Commit>(), new Map<string, Commit>()];
  const put = (to: Map<string, Commit>, commit: string, path: string): void => {
    const known = to.get(commit) ?? { commit, paths: [] };
    known.paths.push(path);
    to.set(commit, known);
  };
  const others = new Set<string>();
  for (const row of rows) {
    const [commit, path] = [String(row['commit_id']), String(row['path'])];
    put(all, commit, path);
    if (row['theirs'] === 1) put(theirs, commit, path);
    else others.add(path);
  }
  return { theirs: [...theirs.values()], all: [...all.values()], others };
}

const FRONT = /^---\n[\s\S]*?\n?---(?:\n|$)/;
const linesIn = (path: string, text: string | null): string[] =>
  (isOfSkill(path) ? wordsOfSkill(text ?? '') : (text ?? '').replace(FRONT, '').split('\n')).filter(
    (line) => plain(line).length >= LEAST,
  );

/**
 * The lines that these runs, or suggestions of theirs, have put into notes and skills. A file that nobody else wrote in
 * goes whole. A skill that the owner has signed is their own text, and stays as they signed it.
 */
export async function writtenBy(
  read: <T>(fn: (r: Reader) => T) => T,
  home: Pick<HomeRepo, 'sides' | 'versions'>,
  runs: readonly string[],
  digest: Digest,
): Promise<HomeHit[]> {
  if (runs.length === 0) return [];
  const { lines, whole } = read((r) => {
    const put = new Map<string, Set<string>>();
    const { theirs, all: commits, others } = changesBy(r, runs);
    const touched = theirs.flatMap((c) => c.paths);
    const signed = signedSkills(r, home, touched, commits);
    for (const { commit, paths } of theirs) {
      const { before, after } = home.sides(r, commit);
      const text = (v: HomeView | null, path: string): string[] => linesIn(path, v?.read(path) ?? null);
      for (const path of paths) {
        if (!reaches(path, 'owner') && !isOfSkill(path)) continue;
        const stays = linesIn(path, signed.get(path) ?? null);
        const old = new Set([...text(before, path), ...stays].map(digest));
        const all = put.get(path) ?? new Set();
        for (const d of text(after, path).map(digest)) if (!old.has(d)) all.add(d);
        put.set(path, all);
      }
    }
    return {
      lines: put,
      whole: new Set([...put.keys()].filter((path) => !others.has(path) && !signed.has(path))),
    };
  });
  const hits = new Map<string, HomeHit>();
  for await (const { path, blobId, text } of home.versions()) {
    const mine = lines.get(path);
    if (mine === undefined) continue;
    const found = linesIn(path, text).filter((line) => mine.has(digest(line)));
    const [first = path] = found;
    const isWhole = whole.has(path);
    if (found.length === 0 && !isWhole) continue;
    const ref = isWhole ? pathRef(digest, path) : homeRef(digest, path);
    const hit = hits.get(ref) ?? {
      ref,
      path,
      preview: preview(first),
      versions: [],
      lines: [],
      blocks: [],
      all: [],
    };
    const more = isWhole ? [] : found.map(digest);
    const all = [...new Set([...hit.lines, ...more])];
    hits.set(ref, {
      ...hit,
      versions: [...hit.versions, blobId],
      lines: all,
      all,
    });
  }
  return [...hits.values()];
}
