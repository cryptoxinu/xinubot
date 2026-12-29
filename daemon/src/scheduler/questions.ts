import { setMeta } from '../bots/home-log.ts';
import { putNotice } from '../engine/health.ts';
import { beganAll } from '../engine/links.ts';
import { type Reader, meta, readRun } from '../engine/rows.ts';
import { HOLDS_UP, QUESTIONS_WAIT } from '../gateway/push/gate.ts';
import type { Tx } from '../store/index.ts';
import { type Automation, type AutomationId, nameOf } from './automation.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { digestFor } from './right.ts';
import { type Stored, findAutomation } from './rows.ts';
import { tappedOf, workOf } from './tag.ts';

// What the runs of a routine ask the owner. A question lasts until they answer it, so many may stand side by side: they are
// told of as one, and they end with the work that they were asked for (R-707).

interface Asking {
  id: AutomationId;
  runId: string;
  /** The run of the firing, when a helper of it asks. */
  root: string;
}
/** The runs that wait for a word of the owner's on the work of a routine, its helpers' too, the oldest first. */
const asking = (r: Reader): Asking[] =>
  r
    .prepare(
      `SELECT id FROM runs WHERE state = 'needs_owner'
         AND needs IN ('approval', 'question', 'draft_review', 'sign_in') ORDER BY rowid`,
    )
    .all([])
    .flatMap(({ id }) => {
      const began = beganAll(r, readRun(r, String(id)));
      if (began.automation === undefined) return [];
      return [{ id: { bot: began.bot, slug: began.automation }, runId: String(id), root: began.id }];
    });
const byRoutine = (all: readonly Asking[]): Map<string, Asking[]> => Map.groupBy(all, (x) => nameOf(x.id));

// -- Work that is there no more

/** Why such a run has ended: the routine was changed or removed, and what it asked is of what it did before. */
export const OUTDATED = 'outdated';
export interface Outdated {
  id: AutomationId;
  /** Null: it was removed. */
  name: string | null;
  runs: string[];
}
const isAsSigned = (r: Reader, s: Stored, a: Automation): boolean =>
  s.authority !== null && digestFor(r, s.bot, a, s.authority.by) === s.approvedDigest;

/** Before 0276 only a tap recorded the version. Keep at least the identity of the routine across a removal and recreation. */
export function recoverAsks(p: Parts, t: Tx): void {
  const firing = t.prepare(
    `SELECT o.id, o.tapped, o.tapped ->> '$[0]' AS own FROM runs x JOIN occurrences o ON o.id = x.occurrence_id
     WHERE x.id = ? AND o.begun_as IS NULL`,
  );
  for (const { id, root } of asking(t)) {
    const old = firing.get([root]);
    if (old === undefined) continue;
    const s = findAutomation(t, id);
    const a = s === null || old['tapped'] !== tappedOf(s) ? null : inForce(p, t, s);
    const work =
      s !== null && a !== null && isAsSigned(t, s, a)
        ? workOf(s, a)
        : `routine:${String(old['own'] ?? s?.ownId ?? 'removed')}`;
    t.prepare('UPDATE occurrences SET begun_as = ? WHERE id = ?').run([work, String(old['id'])]);
  }
}
/** What was asked for a version that does other work, or for a routine that is gone, one entry for each routine. */
export function outdatedAsks(p: Parts, r: Reader): Outdated[] {
  const begunAs = r.prepare(
    'SELECT o.begun_as AS work FROM runs x JOIN occurrences o ON o.id = x.occurrence_id WHERE x.id = ?',
  );
  return [...byRoutine(asking(r)).values()].flatMap((all) => {
    const [first] = all;
    if (first === undefined) return [];
    const s = findAutomation(r, first.id);
    const a = s === null ? null : inForce(p, r, s);
    // While a change by hand waits for the owner, nobody knows yet what it will do.
    if (s !== null && (a === null || !isAsSigned(r, s, a))) return [];
    const now = s === null || a === null ? null : workOf(s, a);
    const runs = all.filter((x) => {
      const work = begunAs.get([x.root])?.['work'];
      if (s === null) return true;
      return typeof work === 'string' && work !== now && work !== `routine:${s.ownId}`;
    });
    if (runs.length === 0) return [];
    return [{ id: first.id, name: a?.name ?? null, runs: runs.map((x) => x.runId) }];
  });
}
/** One line, where the newest of them was asked. It is written before they end, and once however often that is begun. */
export function tellOutdated(t: Tx, { id, name, runs }: Outdated): void {
  const runId = runs.at(-1);
  if (runId === undefined) return;
  const code = 'automation_outdated';
  const isTold = t
    .prepare("SELECT 1 AS n FROM cards WHERE run_id = ? AND kind = 'notice' AND body ->> '$.code' = ?")
    .get([runId, code]);
  if (isTold !== undefined) return;
  const what = name === null ? `“${id.slug}” was removed` : `“${name}” has changed`;
  putNotice(t, {
    ...{ code, runId, threadId: readRun(t, runId).threadId },
    text: `${what}, so what it asked you before is closed. Nothing more is done for it.`,
  });
}

// -- One push for all of them

const cardsOf = `SELECT id, rowid AS n FROM cards
  WHERE run_id = ? AND state = 'open' AND kind IN (${[...HOLDS_UP].map((k) => `'${k}'`).join(', ')})`;
const openQuestions = (r: Reader, all: readonly Asking[]): { id: string; n: number; runId: string }[] =>
  all
    .flatMap(({ runId }) =>
      r
        .prepare(cardsOf)
        .all([runId])
        .map((c) => ({ id: String(c['id']), n: Number(c['n']), runId })),
    )
    .sort((x, y) => x.n - y.n);

/** Whether the owner has an older open question of the same routine, so that this one makes no sound of its own. */
export function isFurther(r: Reader, id: AutomationId, card: string): boolean {
  const own = Number(r.prepare('SELECT rowid AS n FROM cards WHERE id = ?').get([card])?.['n']);
  const its = asking(r).filter((x) => nameOf(x.id) === nameOf(id));
  return openQuestions(r, its).some((q) => q.n < own);
}

const isQuiet = (r: Reader, card: string): boolean =>
  r
    .prepare("SELECT 1 AS n FROM attention_log WHERE item_id = ? AND reason = 'gathered' LIMIT 1")
    .get([card]) !== undefined;

const cardKey = (name: string): string => `questions_card:${name}`;
/**
 * One notice for each routine of which more than one question waits. It speaks when it comes, says how many there are as long
 * as it is open, and goes with the last of them. Read and put away, it comes again only for a question that is newer.
 */
export function tellQuestions(p: Parts, t: Tx): void {
  const now = p.clock.now();
  const all = byRoutine(asking(t));
  const named = t
    .prepare("SELECT key FROM meta WHERE key GLOB 'questions_card:*'")
    .all([])
    .map((x) => String(x['key']).slice(cardKey('').length));
  for (const name of new Set([...all.keys(), ...named])) {
    const its = all.get(name) ?? [];
    const questions = openQuestions(t, its);
    const last = meta(t, cardKey(name));
    const card =
      last === null
        ? undefined
        : t.prepare('SELECT rowid AS n, state, body FROM cards WHERE id = ?').get([last]);
    const isOpen = card?.['state'] === 'open';
    const newest = questions.at(-1);
    const [first] = its;
    if (newest === undefined || first === undefined) {
      if (isOpen && last !== null) t.updateCard(last, { state: 'superseded' });
      if (last !== null) setMeta(t, cardKey(name), null, now);
      continue;
    }
    const s = findAutomation(t, first.id);
    if (s === null) continue;
    const many = questions.length === 1 ? 'a question' : `${questions.length} questions`;
    const text = `“${inForce(p, t, s)?.name ?? s.slug}” has ${many} for you. It goes on with the rest meanwhile.`;
    const body = { code: QUESTIONS_WAIT, text, actions: ['open' as const, 'ack' as const] };
    if (isOpen && last !== null) {
      if ((JSON.parse(String(card['body'])) as { text?: string }).text !== text) t.updateCard(last, { body });
      continue;
    }
    // The one before it may have had its answer by now: a question that made no sound is told of all the same.
    if (questions.length < 2 && !isQuiet(t, newest.id)) continue;
    if (card !== undefined && Number(card['n']) > newest.n) continue;
    const { threadId } = readRun(t, newest.runId);
    setMeta(t, cardKey(name), putNotice(t, { ...body, threadId, runId: newest.runId }), now);
  }
}
