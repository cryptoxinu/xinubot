import assert from 'node:assert/strict';
import { until } from './model-lab.ts';
import type { WholeDaemon } from './whole-daemon.ts';

type Daemon = Pick<WholeDaemon, 'rows' | 'host' | 'lines'>;

/** Sends a message and gives the run that answers it: while one waits in that talk, it is that one. */
export const sends = async (d: WholeDaemon, threadId: string, text: string): Promise<string> =>
  (await d.phone.send(threadId, text))['runId'] as string;

const stateOf = (d: Daemon, run: string): unknown =>
  d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'];
const begun = (d: Daemon, run: string): number =>
  d.rows(
    `SELECT seq FROM events WHERE type = 'run.state' AND payload ->> '$.runId' = ?
       AND payload ->> '$.state' = 'running'`,
    run,
  ).length;

/**
 * An order whose model is away has not ended (R-707): it waits for its model, has told its owner so once, and knows when it
 * tries again. Gives that time.
 */
export async function waitsForModel(
  d: Daemon,
  run: string,
  why = /No model can be reached now\. This goes on by itself/,
): Promise<number> {
  await until('the run rests', () => !['queued', 'running'].includes(String(stateOf(d, run))), 120_000);
  const [row] = d.rows('SELECT state, needs, wait_ref, wait_until FROM runs WHERE id = ?', run);
  assert.deepEqual(
    [row?.['state'], row?.['needs'], row?.['wait_ref']],
    ['needs_owner', 'limit', 'provider'],
    d.lines.slice(-12).join(''),
  );
  const at = Number(row?.['wait_until']);
  assert.ok(at > d.host.clock.now(), `it tries again at ${at}`);
  const told = d
    .rows("SELECT blocks FROM messages WHERE role = 'system' AND run_id = ?", run)
    .map((m) => String(m['blocks']));
  assert.equal(told.length, 1, told.join('\n'));
  assert.match(told[0] ?? '', why);
  return at;
}

/** The owner writes while it waits: the same run looks once more, and rests again. */
export async function looksAgain(d: WholeDaemon, run: string, threadId: string, text: string): Promise<void> {
  const before = begun(d, run);
  assert.equal(await sends(d, threadId, text), run, 'the run that waits hears it');
  await until('it has looked again', () => begun(d, run) > before && stateOf(d, run) !== 'running', 120_000);
}

/** So much time passes, in which its model comes back. Nobody does anything, and the run goes on to its end. */
export async function goesOnAfter(d: WholeDaemon, run: string, ms: number): Promise<void> {
  await d.waited(ms);
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-12).join(''));
}

/** What the bot has said in this run, as the talk keeps it. */
export const saidIn = (d: Daemon, run: string): string[] =>
  d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ? ORDER BY n", run)
    .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? ''));
