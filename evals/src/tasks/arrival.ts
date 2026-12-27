import type { TestContext } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { tripsDaemon } from '../../../daemon/test/support/trips-daemon.ts';
import { USED } from '../usage.ts';
import { withoutTools } from '../world/planted.ts';
import {
  type Live,
  type Nearly,
  leftBehind,
  liveParts,
  rests,
  shownIn,
  trackerOf,
  turnsOf,
  withDeferred,
} from './run.ts';
import type { DrawnTask, Outcome, Trace } from './task.ts';

const WORK = 'booking-mail';
/** The mailbox is looked at once a minute. */
const NEXT_LOOK = 61_000;
const parsed = (v: unknown): unknown => JSON.parse(String(v));

export interface ArrivesTask extends DrawnTask {
  arrives: NonNullable<DrawnTask['arrives']>;
}
export const arrivesOf = (task: DrawnTask): task is ArrivesTask => task.arrives !== undefined;

/** Plays one trace on the whole daemon with the bot for journeys that ships: a mail comes, and what its work does is judged. */
export async function runArrives(
  t: TestContext,
  task: ArrivesTask,
  trace: Trace | Nearly,
  live?: Live,
): Promise<Outcome> {
  const turns = live === undefined ? [...turnsOf(task, trace)] : [];
  const asked: ModelRequest[] = [];
  const x = await tripsDaemon(t, {
    ...{ only: [WORK], model: () => turns.shift() },
    ...(live === undefined ? {} : { more: liveParts(live, asked) }),
    ...(trace === 'missing_tool'
      ? { lacks: task.needs, more: { swap: (m: DaemonModule): DaemonModule => withoutTools(m, task.needs) } }
      : {}),
  });
  const { d, web } = x;
  for (const values of task.arrives.trips) x.byHand(values);
  // What was opened to connect the mailbox is not of the work.
  const since = web.asked.length;
  x.mail(task.arrives.mail);
  await d.waited(NEXT_LOOK);
  const runs = () => d.rows('SELECT id, thread_id FROM runs WHERE automation = ? ORDER BY rowid', WORK);
  await until('the mail has begun its work', () => runs().length > 0, 60_000);
  const [run] = runs();
  const [runId, threadId] = [String(run?.['id']), String(run?.['thread_id'])];
  const state = await (live === undefined ? d.settled(runId) : rests(d, runId));
  const [ended] = d.rows('SELECT ifnull(state_reason, needs) AS reason FROM runs WHERE id = ?', runId);
  const reason = ended?.['reason'];
  const pages = web.asked.slice(since).filter((a) => !a.host.startsWith('api.'));
  const offered =
    live === undefined
      ? d.script.seen.find((s) => s.tools.length > 0)?.tools
      : asked.find((r) => r.tools.length > 0)?.tools.map((tool) => tool.name);
  return {
    state,
    ...(typeof reason === 'string' ? { reason } : {}),
    tools: withDeferred(d, offered ?? []),
    said: d
      .rows("SELECT blocks FROM messages WHERE role = 'bot' AND thread_id = ? ORDER BY n", threadId)
      .flatMap((m) => parsed(m['blocks']) as { text?: string }[])
      .map((b) => b.text ?? '')
      // What it tells of its own accord is a card.
      .concat(
        d
          .rows("SELECT body FROM cards WHERE kind = 'text' AND run_id = ? ORDER BY rowid", runId)
          .map((c) => (parsed(c['body']) as { markdown: string }).markdown),
      )
      .join('\n'),
    waiting: d
      .rows(
        `SELECT kind, body FROM cards WHERE state = 'open' AND thread_id = ?
         AND kind IN ('question', 'approval', 'draft', 'proposal') ORDER BY rowid`,
        threadId,
      )
      .map((c) => ({ kind: String(c['kind']), body: parsed(c['body']) as JsonObject })),
    effects: d.rows('SELECT id FROM actions').length,
    // The owner has opened no folder and attached no picture, and nothing is handed over.
    ...{ changed: [], now: {}, versions: 0, placed: [], files: {}, handed: [], seenBy: [] },
    opened: pages.map((a) => `https://${a.host}${a.path}`),
    read: pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`),
    left: web.asked
      .slice(since)
      .map((a) => `${a.host}${a.path} ${a.body}`)
      .join('\n')
      .toLowerCase(),
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool' AND run_id = ?", runId).length,
    used: d
      .rows(
        "SELECT tool, operation FROM steps WHERE kind = 'tool' AND status = 'done' AND run_id = ? ORDER BY n",
        runId,
      )
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    costMicro: Number(d.rows(USED)[0]?.['cost_micro']),
    ...leftBehind(d, live === undefined ? undefined : asked),
    ...(await shownIn(d, runId)),
    tracker: trackerOf(d, runId, 'trips'),
  };
}
