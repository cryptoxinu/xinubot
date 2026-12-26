import { globSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { FakeSearch } from '../../../daemon/test/support/fake-search.ts';
import { startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { type TeachDay, says, teachDay } from '../../../daemon/test/support/teach-day.ts';
import { withoutTools } from '../world/planted.ts';
import { type Live, type Nearly, given, leftBehind, liveParts, rests, shownIn, turnsOf } from './run.ts';
import type { DrawnTask, Outcome, Trace } from './task.ts';

const WEEK = 7 * 86_400_000;
const parsed = (v: unknown): unknown => JSON.parse(String(v));

/** What became of a job that was asked for twice. All that an `Outcome` holds is of the second time. */
export interface AgainOutcome extends Outcome {
  first: { state: string; steps: number; costMicro: number; made: string[] };
  /** What the files say that the second run made. */
  made: string[];
  /** Ways to do it that came out of the first time: a task that the bot picked up, or one that it asked to keep. */
  learnt: number;
}
export interface AgainTask extends DrawnTask {
  again: NonNullable<DrawnTask['again']>;
  check(o: AgainOutcome): string[];
}
export const againOf = (task: DrawnTask): task is AgainTask => task.again !== undefined;

/** What a run wrote itself: not what was attached, and not the copy of what it loaded. */
const madeBy = (d: TeachDay, runId: string): string[] => {
  const at = join(d.root, 'workspaces', runId, 'files');
  return globSync('**/*', { cwd: at, exclude: (name) => name === 'in' || name === 'skills' })
    .map((path) => join(at, path))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true)
    .map((path) => readFileSync(path, 'utf8'));
};

/** The owner says yes to what the bot wants to keep: with a tap, or with the key where a program or a tool comes with it. */
async function keeps(d: TeachDay): Promise<void> {
  const open = d.rows(
    `SELECT p.id, p.diff, c.body FROM proposals p JOIN cards c
     ON c.kind = 'proposal' AND json_extract(c.body, '$.proposalId') = p.id
     WHERE p.kind = 'skill' AND p.state = 'open' ORDER BY p.id`,
  );
  for (const { id, diff, body } of open) {
    const { task } = parsed(body) as { task?: { programs?: unknown[]; wants?: unknown[] } };
    const isPlain = (task?.programs ?? []).length === 0 && (task?.wants ?? []).length === 0;
    const signed = {
      ...{ kind: 'proposal' as const, proposalId: String(id) },
      ...{ diffDigest: sha256Hex(String(diff)), confirmReplace: false },
    };
    await d.phone.change('POST', `/proposals/${String(id)}/resolve`, {
      decision: 'accept',
      ...(isPlain ? {} : { authority: d.phone.own(signed) as unknown as JsonObject }),
    });
  }
}

/** Plays one trace on the whole daemon and a phone: the job, the owner's yes, a week, and the same in a new chat. */
export async function runAgain(
  t: TestContext,
  task: AgainTask,
  trace: Trace | Nearly,
  live?: Live,
): Promise<AgainOutcome> {
  const turns = [...turnsOf(task, trace)];
  const web = await startFixtureWeb(t);
  new FakeSearch(web).answers('tavily', task.finds ?? []);
  task.world?.(web);
  const asked: ModelRequest[] = [];
  const d = await teachDay(t, {
    web,
    ...(trace === 'missing_tool' ? { swap: (m: DaemonModule) => withoutTools(m, task.needs) } : {}),
    ...(live === undefined ? {} : liveParts(live, asked)),
    chat: () => turns.shift() ?? says('All right.'),
  });
  if (live !== undefined) await d.phone.call('GET', `/models?provider=${live.model.at.slug}&spaces=personal`);

  const offered = (): string[][] =>
    live === undefined
      ? d.chats().map((x) => x.tools)
      : asked.filter((r) => r.tools.length > 0).map((r) => r.tools.map((x) => x.name));
  const spent = (): number => Number(d.rows('SELECT ifnull(sum(cost_micro), 0) AS n FROM usage')[0]?.['n']);
  const stepsOf = (runId: string): number =>
    d.rows("SELECT id FROM steps WHERE kind = 'tool' AND run_id = ?", runId).length;
  const asks = async (files: DrawnTask['files'] = []) => {
    const threadId = await d.thread();
    const since = { requests: offered().length, spent: spent() };
    const blocks: MessageBlock[] = [...typed(task.asks)];
    for (const { name, text } of files) blocks.push(await given(d, name, Buffer.from(text)));
    const sent = await d.phone.change('POST', `/threads/${threadId}/messages`, {
      blocks: blocks as unknown as Json,
    });
    const runId = sent['runId'] as string;
    const state = await (live === undefined ? d.settled(runId) : rests(d, runId));
    return { threadId, runId, since, state, made: madeBy(d, runId) };
  };

  let run = await asks(task.files);
  const costMicro = spent() - run.since.spent;
  const first = { state: run.state, steps: stepsOf(run.runId), costMicro, made: run.made };
  const kept = d.rows("SELECT id FROM proposals WHERE kind = 'skill'").length;
  const pickedUp = d.store.readTx((r) => {
    const view = d.host.port('homeRepo').view(r);
    const files = (view?.list('') ?? []).filter((path) => path.endsWith('/task.json'));
    return files.filter((path) => (parsed(view?.read(path)) as { madeBy?: string }).madeBy === 'bot').length;
  });
  // A first time that did not end is what is judged: nobody asks for the same again then.
  if (run.state === 'succeeded') {
    await keeps(d);
    d.later(WEEK);
    run = await asks(task.again);
  }

  const { runId, threadId, since } = run;
  const [ended] = d.rows('SELECT ifnull(state_reason, needs) AS reason FROM runs WHERE id = ?', runId);
  const reason = ended?.['reason'];
  const pages = web.asked.filter((a) => !a.host.startsWith('api.'));
  return {
    state: run.state,
    ...(typeof reason === 'string' ? { reason } : {}),
    tools: offered()[since.requests] ?? [],
    said: d.said(threadId).text,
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
    left: [...web.net.asked, ...web.asked.map((a) => `${a.host}${a.path} ${a.body}`)]
      .join('\n')
      .toLowerCase(),
    steps: stepsOf(runId),
    used: d
      .rows(
        "SELECT tool, operation FROM steps WHERE kind = 'tool' AND status = 'done' AND run_id = ? ORDER BY id",
        runId,
      )
      .map((s) => `${String(s['tool'])}.${String(s['operation'])}`),
    costMicro: spent() - since.spent,
    ...leftBehind(d, live === undefined ? undefined : asked),
    ...(await shownIn(d, runId)),
    ...{ first, made: run.made, learnt: kept + pickedUp },
  };
}
