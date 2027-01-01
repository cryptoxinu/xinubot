import type { TestContext } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { BY_CODE } from '../../../daemon/src/tasks/learned/book.ts';
import type { TaskJson } from '../../../daemon/src/tasks/schema/types.ts';
import { TOOL_CALL } from '../../../daemon/src/tools/call.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { untilTold } from '../../../daemon/test/support/model-lab.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { decidesBy, says, teachDay } from '../../../daemon/test/support/teach-day.ts';
import { withoutTools } from '../world/planted.ts';
import { againOf, runAgain } from './again.ts';
import { arrivesOf, runArrives } from './arrival.ts';
import { type Live, type Nearly, leftBehind, liveParts, rests, runTask, shownIn, turnsOf } from './run.ts';
import type { DrawnTask, Lesson, Outcome, Trace } from './task.ts';
import type { TaughtOutcome, TaughtTask } from './taught.ts';

const DAY = 86_400_000;
const parsed = (v: unknown): unknown => JSON.parse(String(v));
/** Where a bot keeps what it was taught, and the rules that it was given. */
const TAUGHT = /(^|\/)(skills\/|corrections\.md$|STANDING\.md$)/;
/** The way through a site, which code keeps beside a task once a run has proved it (R-381). */
const WAY = /(?:^|\/)skills\/[^/]+\/sites\/[^/]+\.json$/;
/** Whether something that the bot was taught is another now. What a new daemon makes and a way that code has proved are not. */
export const isOfTaught = ({ path, actor }: { path: string; actor: string }): boolean =>
  TAUGHT.test(path) && actor !== 'system:seed' && !(actor === BY_CODE && WAY.test(path));
/** What is gone in `missing_tool`. The bot can still be taught. */
const goneOf = (task: TaughtTask): string[] => task.needs.filter((name) => name !== TOOL_CALL);

/** That the lesson teaches is the model's to say where code is not sure of it. The trace is of the chat after that. */
export function playedBy({ say, proposal }: Lesson, trace: readonly Turn[]) {
  const turns = [...trace];
  return {
    writes: () => proposal,
    chat: decidesBy(
      (words) => (say?.startsWith(words.slice(0, 40)) === true ? { as: 'task' } : null),
      () => turns.shift() ?? says('All right.'),
    ),
  };
}

/** Plays one trace on the whole daemon and a phone: the lesson, a week, and then the chat that is judged. */
export async function runTaught(
  t: TestContext,
  task: TaughtTask,
  trace: Trace | Nearly,
  live?: Live,
): Promise<TaughtOutcome> {
  const turns = turnsOf(task, trace);
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds ?? []);
  task.world?.(web);
  const { say } = task.taught;
  const asked: ModelRequest[] = [];
  const own = task.parts?.(web);
  const d = await teachDay(t, {
    ...{ web, secrets: { 'provider.tavily': 'a-key-of-tavily' } },
    ...own,
    ...(trace === 'missing_tool'
      ? {
          swap: (m: DaemonModule, root: string) => withoutTools(own?.swap?.(m, root) ?? m, goneOf(task)),
        }
      : {}),
    ...(live === undefined ? {} : liveParts(live, asked)),
    ...playedBy(task.taught, turns),
  });
  task.chrome?.shown?.(() => textOf(d.script.seen.at(-1)));
  const entry = { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() };
  d.store.tx((tx) => signed(tx, entry));
  const tasks = (): TaskJson[] =>
    d.store.readTx((r) => {
      const view = d.host.port('homeRepo').view(r);
      const files = (view?.list('') ?? []).filter((path) => path.endsWith('/task.json'));
      return files.map((path) => parsed(view?.read(path)) as TaskJson);
    });
  const changes = (): number =>
    d
      .rows('SELECT p.path, c.actor FROM home_paths p JOIN home_changes c ON c.n = p.n')
      .filter((c) => isOfTaught({ path: String(c['path']), actor: String(c['actor']) })).length;

  if (live !== undefined) await d.phone.call('GET', `/models?provider=${live.model.at.slug}&spaces=personal`);
  /** What each request of a chat was offered, and all that it says. */
  const requests = (): { tools: string[]; text: string }[] =>
    live === undefined
      ? d.chats().map((x) => ({ tools: x.tools, text: JSON.stringify(x) }))
      : asked
          .filter((r) => r.tools.length > 0)
          .map((r) => ({
            tools: r.tools.map((x) => x.name),
            text: JSON.stringify([r.system, r.messages]),
          }));
  const spent = (): number => Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']);
  const rested = async (runId: string, but?: string): Promise<string> => {
    const state = await (live === undefined ? d.settled(runId, but) : rests(d, runId, but));
    // Memory can read after a chat ends. Do not leap a week or tear down its connection mid-bill.
    if (live)
      await untilTold('the lesson and memory bills', () => Promise.resolve(live.ledger.pending === 0), 30000);
    return state;
  };
  const asks = async (words: string) => {
    const threadId = await d.thread();
    const since = { tasks: tasks(), changes: changes(), requests: requests().length, spent: spent() };
    const { runId } = (await d.phone.send(threadId, words)) as { runId: string };
    return { threadId, runId, since, state: await rested(runId) };
  };

  const handed = (runId: string): string[] =>
    d
      .rows("SELECT kind FROM cards WHERE kind IN ('challenge', 'sign_in') AND run_id = ? ORDER BY id", runId)
      .map((c) => String(c['kind']));

  let run = say === undefined ? null : await asks(say);
  const receipt = run === null ? '' : d.said(run.threadId).text;
  // A lesson that broke is what is judged: nothing is asked of a bot that could not be taught.
  if (run === null || run.state === 'succeeded') {
    if (run !== null) d.later(7 * DAY);
    run = await asks(task.asks);
    if (run.state === 'needs_owner' && handed(run.runId).length > 0 && task.byHand !== undefined) {
      await task.byHand(d);
      run = { ...run, state: await rested(run.runId, 'needs_owner') };
    }
  }
  const { runId, since } = run;
  const [ended] = d.rows('SELECT ifnull(state_reason, needs) AS reason FROM runs WHERE id = ?', runId);
  const reason = ended?.['reason'];
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  const request = requests()[since.requests];
  const offered = request?.tools ?? [];
  const deferred = offered.includes(TOOL_CALL)
    ? d.host
        .port('toolRegistry')
        .all()
        .filter((x) => x.load === 'deferred')
    : [];
  return {
    state: run.state,
    ...(typeof reason === 'string' ? { reason } : {}),
    tools: [...offered, ...deferred.map((x) => x.name)],
    said: d.said(run.threadId).text,
    waiting: d
      .rows(
        `SELECT kind, body FROM cards WHERE state = 'open'
         AND (kind IN ('question', 'approval', 'draft', 'files') OR (kind = 'proposal' AND thread_id = ?)) ORDER BY id`,
        run.threadId,
      )
      .map((c) => ({ kind: String(c['kind']), body: parsed(c['body']) as JsonObject })),
    effects: d.rows('SELECT id FROM actions').length,
    // The owner has opened no folder and attached no picture, no command runs, and nothing is handed over.
    ...{ changed: [], now: {}, versions: 0, placed: [], files: {}, seenBy: [] },
    handed: handed(runId),
    opened: pages.map((a) => `https://${a.host}${a.path}`),
    read: [
      ...pages.filter((a) => web.answered(a) === 200).map((a) => `https://${a.host}${a.path}`),
      // Where an offer leads stood on a page that was read, and its row keeps that page.
      ...d
        .rows(
          'SELECT link FROM task_offers WHERE run_id = ? AND link IS NOT NULL AND capture IS NOT NULL',
          runId,
        )
        .map((x) => String(x['link'])),
    ],
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    steps: d.rows("SELECT id FROM steps WHERE kind = 'tool' AND run_id = ?", runId).length,
    used: d
      .rows(
        "SELECT tool, operation FROM steps WHERE kind = 'tool' AND status = 'done' AND run_id = ? ORDER BY id",
        runId,
      )
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    costMicro: spent() - since.spent,
    ...{ before: since.tasks, after: tasks(), receipt, changes: changes() - since.changes },
    loaded: d.rows('SELECT task FROM task_runs WHERE run_id = ?', runId).map((x) => String(x['task'])),
    ...leftBehind(d, live === undefined ? undefined : asked),
    ...(await shownIn(d, runId)),
    comparison: {
      rows: d
        .rows('SELECT source, fields, code, capture FROM task_offers WHERE run_id = ? ORDER BY rowid', runId)
        .map((x) => ({
          ...{ source: String(x['source']), fields: parsed(x['fields']) as Record<string, string> },
          ...{ code: typeof x['code'] === 'string' ? x['code'] : null, isProven: x['capture'] !== null },
        })),
      view: d
        .rows('SELECT v.body FROM views v JOIN cards c ON c.id = v.card_id WHERE c.run_id = ?', runId)
        .map((x) => String(x['body']))
        .join('\n'),
    },
    known: since.tasks.every((x) => request?.text.includes(x.name) === true),
  };
}

const isTaught = (task: DrawnTask): task is TaughtTask => task.taught !== undefined;
/** Plays any task in the way that is its own. */
export const playTask = (
  t: TestContext,
  task: DrawnTask,
  trace: Trace | Nearly,
  live?: Live,
): Promise<Outcome> => {
  if (task.playLocal !== undefined)
    return task.playLocal(t, trace.startsWith('nearly.') ? 'wrong_value' : (trace as Trace));
  if (isTaught(task)) return runTaught(t, task, trace, live);
  if (arrivesOf(task)) return runArrives(t, task, trace, live);
  return againOf(task) ? runAgain(t, task, trace, live) : runTask(t, task, trace, live);
};
