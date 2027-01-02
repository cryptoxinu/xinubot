import assert from 'node:assert/strict';
import { until } from './model-lab.ts';
import { NO_LABELS } from './temp-store.ts';
import type { WholeDaemon } from './whole-daemon.ts';

const LEFT_OVER = 'Left over?';
/** For a query of the questions that are not of this support. */
export const NOT_LEFT_OVER = `body ->> 'prompt' <> '${LEFT_OVER}'`;

/**
 * So much time passes, and the upkeep that puts away the questions of ended runs has been there after it: it has closed one
 * that a run of this daemon has left. At least one run has to have ended.
 */
export async function upkept(d: WholeDaemon, ms: number): Promise<void> {
  const [run] = d.rows('SELECT id, thread_id FROM runs WHERE ended_at IS NOT NULL LIMIT 1');
  assert.ok(run !== undefined, 'no run has ended yet');
  const id = d.store.tx((tx) =>
    tx.putCard({
      ...{ kind: 'question', threadId: String(run['thread_id']), runId: String(run['id']) },
      ...{ createdBy: 'bot', labels: NO_LABELS, body: { prompt: LEFT_OVER, allowFreeText: true } },
    }),
  );
  await d.waited(ms);
  await until(
    'the upkeep has run',
    () => d.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'] === 'superseded',
  );
}
