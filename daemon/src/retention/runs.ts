import type { Labels } from '@xinu/proto';
import { othersFirst } from '../clock.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { foldUsage } from '../engine/usage-months.ts';
import { type StoredStep, expired, isGone } from '../runtime/context.ts';
import { forgetFiles } from '../store/file-records.ts';
import type { Row, Tx } from '../store/index.ts';
import { letGoIn } from '../store/purge.ts';
import { heldBy, jsonBlob, readJson } from '../tools/stored.ts';
import type { Night } from './night.ts';

FAULT: defineFaultPoints('retention', ['after_expired_talk', 'after_expired_steps', 'after_expired_run']);

const RUNS = 20;
const STEPS = 25;
type Reader = Pick<Tx, 'prepare'>;

/** Takes the detail of every run that ended before `before`, one run after the other. A tree goes as a whole. */
export async function expireRuns(n: Night): Promise<void> {
  let failure: unknown;
  let last: Row = { ended_at: -1, id: '' };
  while (!n.stopping()) {
    const due = n.store().readTx((r) =>
      r
        .prepare(
          `SELECT id, thread_id, input_seq, ended_at FROM runs
           WHERE ended_at IS NOT NULL AND detail_gone_at IS NULL AND ended_at < ?1 AND (ended_at, id) > (?2, ?3)
             AND NOT EXISTS (
               SELECT 1 FROM runs x WHERE x.root_id = runs.root_id AND (x.ended_at IS NULL OR x.ended_at >= ?1))
           ORDER BY ended_at, id LIMIT ${RUNS}`,
        )
        .all([n.before, last['ended_at'] ?? null, last['id'] ?? null]),
    );
    for (const run of due) {
      if (n.stopping()) return;
      try {
        await expireRun(n, run);
      } catch (e) {
        // The others go on. This one stays for the next night.
        n.log().error('retention.run', e, { run: String(run['id']) });
        failure ??= e;
      }
      await othersFirst();
    }
    if (due.length < RUNS) break;
    last = due.at(-1) ?? last;
  }
  if (failure !== undefined) throw failure as Error;
}

async function expireRun(n: Night, run: Row): Promise<void> {
  const [id, threadId] = [String(run['id']), String(run['thread_id'])];
  const { steps, end } = n.store().readTx((r) => ({
    steps: r.prepare('SELECT id, session_id, result_blob FROM steps WHERE run_id = ? ORDER BY n').all([id]),
    end: endOfTalk(r, threadId),
  }));
  const inTalk = end !== undefined && steps.some((s) => s['session_id'] === end['session_id']);
  // The next request of a conversation that goes on still begins with its steps, however old they are.
  const goesOn = inTalk && (end['active'] === 1 || Number(end['at']) >= n.before);
  if (inTalk && !goesOn) await expireTalk(n, end);
  const going = goesOn ? [] : steps.filter((s) => s['id'] !== end?.['id']);
  for (let i = 0; i < going.length; i += STEPS) {
    if (n.stopping()) return;
    const slice = await Promise.all(
      going.slice(i, i + STEPS).map(async (s) => ({ s, held: await held(n, s['result_blob']) })),
    );
    n.store().tx((t) => {
      const take = t.prepare('DELETE FROM steps WHERE id = ? AND result_blob IS ?');
      for (const { s, held: files } of slice)
        if (take.run([s['id'] as string, s['result_blob'] as string | null]).changes > 0)
          for (const sha256 of files) letGoIn(t, sha256);
    });
    FAULT: fault('after_expired_steps');
    await othersFirst();
  }
  n.store().tx((t) => {
    if (foldUsage(t, id, n) && expireActions(n, t, id) && !hasSteps(t, id, end?.['id'] ?? null))
      t.prepare('UPDATE runs SET detail_gone_at = ? WHERE id = ?').run([n.now, id]);
  });
  FAULT: fault('after_expired_run');
}

/** The newest step of a thread that is a part of its conversation. All others of its session hang on it. */
const endOfTalk = (r: Reader, threadId: string): Row | undefined =>
  r
    .prepare(
      `SELECT s.id, s.session_id, s.result_blob, s.labels, ifnull(s.ended_at, s.started_at) AS at, r.input_seq,
         EXISTS (SELECT 1 FROM runs a WHERE a.thread_id = ?1 AND a.state IN ('queued', 'running', 'needs_owner')) AS active
       FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE s.id = (SELECT (SELECT max(x.id) FROM steps x WHERE x.session_id = o.id) FROM sessions o
         WHERE o.thread_id = ?1 AND EXISTS (SELECT 1 FROM steps x WHERE x.session_id = o.id)
         ORDER BY o.session_no DESC LIMIT 1)`,
    )
    .get([threadId]);

/**
 * Before the first step of a conversation goes, its newest one becomes a mark that says so and how far the owner was
 * read. The next message then begins a new session from the messages, which stay.
 */
async function expireTalk(n: Night, end: Row): Promise<void> {
  const blob = typeof end['result_blob'] === 'string' ? end['result_blob'] : null;
  const step = blob === null ? null : await read<StoredStep>(n, blob);
  if (step?.expired === true) return;
  const files = blob === null ? [] : [blob, ...(step === null ? [] : heldBy(step))];
  const labels = JSON.parse(String(end['labels'])) as Labels;
  const mark = expired(String(end['session_id']), step?.through ?? Number(end['input_seq']));
  const to = jsonBlob(n.blobs(), mark, { origin: 'agent', labels });
  await to.ready();
  n.store().tx((t) => {
    const set = t.prepare('UPDATE steps SET result_blob = ? WHERE id = ? AND result_blob IS ?');
    if (set.run([to.sha256, String(end['id']), blob]).changes === 0) return;
    to.put(t);
    for (const sha256 of files) letGoIn(t, sha256);
    forgetFiles(t, String(end['id']));
  });
  FAULT: fault('after_expired_talk');
}

const hasSteps = (r: Reader, runId: string, but: Row[string]): boolean =>
  r.prepare('SELECT 1 AS n FROM steps WHERE run_id = ? AND id IS NOT ? LIMIT 1').get([runId, but]) !==
  undefined;

/**
 * Takes the content of the actions whose card nobody can open, and leaves what a duplicate check needs. False: one of
 * them is not settled, and the owner may still be asked about it.
 */
function expireActions(n: Night, t: Tx, runId: string): boolean {
  const all = t
    .prepare(
      `SELECT id, state IN ('confirmed', 'failed', 'refused', 'expired', 'superseded') AS settled,
         json_extract(target, '$.purged') IS NULL AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.action_id = a.id) AS bare
       FROM actions a WHERE run_id = ?`,
    )
    .all([runId]);
  if (all.some((a) => a['settled'] === 0)) return false;
  for (const a of all) if (a['bare'] === 1) n.actionPurge().blank(t, String(a['id']), 'expired');
  return true;
}

/** The files that a step or the opening of a session has a reference to, its own among them. */
export async function held(n: Night, blob: Row[string] | undefined): Promise<string[]> {
  if (typeof blob !== 'string') return [];
  const stored = await read<Parameters<typeof heldBy>[0]>(n, blob);
  return [blob, ...(stored === null ? [] : heldBy(stored))];
}
/** Null: a purge has taken it, or nobody can read it any more. It goes then as well, and what it held stays. */
async function read<T>(n: Night, blob: string): Promise<T | null> {
  try {
    return await readJson<T>(n.blobs(), blob);
  } catch (e) {
    if (!isGone(e) && /^[0-9a-f]{64}$/.test(blob)) n.log().error('retention.file', e);
    return null;
  }
}
