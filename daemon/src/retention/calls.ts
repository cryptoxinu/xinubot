import type { Labels } from '@xinu/proto';
import { othersFirst } from '../clock.ts';
import { isGone, type StoredStep } from '../runtime/context.ts';
import { type Entry, withoutState } from '../runtime/history.ts';
import type { Opening } from '../runtime/session.ts';
import type { Row } from '../store/index.ts';
import { letGoIn } from '../store/purge.ts';
import { forgottenBy, spentArgs } from '../tools/record.ts';
import { jsonBlob, readJson } from '../tools/stored.ts';
import type { NightParts } from './night.ts';

type Forgets = (name: string) => readonly string[];
const SESSIONS = 20;

/** An entry without the arguments that a tool forgets. What a provider keeps of it to go on is not needed any more. */
function spent(e: Entry, forgets: Forgets): Entry {
  let isOther = false;
  const parts = e.parts.map((p) => {
    const { block } = p;
    if (block.type !== 'tool_call') return p;
    const args = spentArgs(block.name, block.args, forgets);
    if (args === null) return p;
    isOther = true;
    return { ...p, block: { ...block, args } };
  });
  return isOther ? withoutState({ ...e, parts }) : e;
}

/**
 * Of a session that is over nobody goes on from the calls as the model wrote them, so the arguments that their tools
 * forget go from its steps, from the turns aside of the same runs and from what it opened with. Each session once.
 */
export async function spendCalls(p: NightParts): Promise<void> {
  if (
    !p
      .tools()
      .all()
      .some((t) => (t.forgets ?? []).length > 0)
  )
    return;
  const forgets = forgottenBy(p.tools());
  while (!p.stopping()) {
    const over = p.store().readTx((r) =>
      r
        .prepare(
          `SELECT o.id, o.observation_blob AS blob, o.labels FROM sessions o JOIN threads t ON t.id = o.thread_id
           WHERE o.args_gone_at IS NULL AND o.session_no < t.session_no
             AND NOT EXISTS (SELECT 1 FROM steps s WHERE s.session_id = o.id AND s.status = 'started')
           LIMIT ${SESSIONS}`,
        )
        .all([]),
    );
    for (const session of over) {
      if (p.stopping()) return;
      await spendIn(p, session, forgets);
    }
    if (over.length < SESSIONS) return;
  }
}

async function spendIn(p: NightParts, session: Row, forgets: Forgets): Promise<void> {
  const id = String(session['id']);
  const steps = p.store().readTx((r) =>
    r
      .prepare(
        `SELECT id, result_blob AS blob, labels FROM steps
         WHERE kind = 'model' AND result_blob IS NOT NULL AND status <> 'started' AND (session_id = ?1
           OR session_id IS NULL AND run_id IN (SELECT run_id FROM steps WHERE session_id = ?1))`,
      )
      .all([id]),
  );
  for (const step of steps) {
    if (p.stopping()) return;
    await rewrite<StoredStep>(p, 'steps SET result_blob', step, ({ output, ...rest }) => {
      const now = output === null ? null : spent(output, forgets);
      return now === output ? null : { ...rest, output: now };
    });
    await othersFirst();
  }
  await rewrite<Opening>(p, 'sessions SET observation_blob', session, ({ entries, ...rest }) => {
    const now = entries.map((e) => spent(e, forgets));
    return now.every((e, i) => e === entries[i]) ? null : { ...rest, entries: now };
  });
  p.store().tx((t) => {
    t.prepare('UPDATE sessions SET args_gone_at = ? WHERE id = ?').run([p.clock.now(), id]);
  });
}

/** Puts another file in the place of the one that a row names. Both keep the same files beside them. */
async function rewrite<T>(
  p: NightParts,
  column: 'steps SET result_blob' | 'sessions SET observation_blob',
  row: Row,
  change: (stored: T) => T | null,
): Promise<void> {
  const from = row['blob'];
  if (typeof from !== 'string') return;
  let next: T | null;
  try {
    next = change(await readJson<T>(p.blobs(), from));
  } catch (e) {
    // One that nobody can read any more is no reason to come back each night.
    if (!isGone(e) && !from.startsWith('purged:')) p.log().error('retention.calls', e);
    return;
  }
  if (next === null) return;
  const labels = JSON.parse(String(row['labels'])) as Labels;
  const to = jsonBlob(p.blobs(), next, { origin: 'agent', labels });
  await to.ready();
  p.store().tx((t) => {
    const name = column.split(' ').at(-1);
    const set = t.prepare(`UPDATE ${column} = ? WHERE id = ? AND ${name} = ?`);
    if (set.run([to.sha256, String(row['id']), from]).changes === 0) return;
    to.put(t);
    letGoIn(t, from);
  });
}
