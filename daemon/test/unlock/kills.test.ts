import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import type { DaemonProcess } from '../support/daemon-process.ts';
import { calls, says } from '../support/loop-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// R-704: a request of a closed app stands until the owner has settled it, whatever dies between two steps.

const CHILD = join(import.meta.dirname, 'support/child.ts');
const ORDER = 'Write me three lines each evening at nine.';
const ROUTINE = calls({
  name: 'tool_call',
  args: {
    ...{ op: 'call', name: 'schedule', operation: 'create' },
    args: {
      automation: {
        ...{ name: 'Page', slug: 'page', prompt: 'Write three lines.', why: 'It is a daily piece.' },
        trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
      },
    },
  },
});
/** Makes the routine once for each time that the order is read. */
function model(seen: Seen): Turn {
  const all = seen.blocks.map((b) => b.text ?? '');
  if (seen.model === BACKGROUND) {
    const id = /id: (\S+) \(new\)/.exec(all.join('\n'))?.[1];
    const isAsked = id !== undefined && all.join('\n').includes('<act>');
    return says(
      isAsked
        ? JSON.stringify({ ordered: 'yes', time: 'now', is_set: false, message: id, receivers: [] })
        : '{}',
    );
  }
  const last = all.at(-1) ?? '';
  // A run taking up the order gets a note, with the original words still in its history.
  const again = last.includes('the owner wants it done now') || last.includes('Go on where it stopped');
  return last.includes(ORDER) || (again && all.some((text) => text.includes(ORDER)))
    ? ROUTINE
    : says('Fine.');
}

interface Lab {
  d: WholeDaemon;
  thread: string;
  run: string;
  begin: () => Promise<DaemonProcess>;
  waiting: () => Promise<JsonObject[]>;
  /** An app of the owner that was opened just now. */
  opened: () => Promise<OpenApp>;
  /** The state of each run of this talk as the phone hears it. */
  heard: () => Promise<Map<string, string>>;
}
/** The order came while the app was closed, and its sheet waits. */
async function lab(t: TestContext): Promise<Lab> {
  const d = await wholeDaemon(t, model, { background: true });
  assert.equal(await d.host.need('scheduler'), 'ready');
  const opened = async (): Promise<OpenApp> => {
    const app = new OpenApp(d.phone, () => Date.now());
    await app.open();
    return app;
  };
  await opened();
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, ORDER, { way: 'siri' });
  assert.equal(await d.settled(runId as string), 'needs_owner', d.lines.slice(-8).join(''));
  return {
    ...{ d, thread, opened, run: runId as string },
    async begin() {
      d.phone.drop();
      return d.asProcess({}, CHILD);
    },
    waiting: async () => (await d.phone.call('GET', '/lock/requests'))['requests'] as JsonObject[],
    async heard() {
      await d.phone.sync();
      const told = d.phone.applied().flatMap((e) => (e.type === 'run.state' ? [e.payload] : []));
      return new Map(told.map((p) => [p.runId, p.state]));
    },
  };
}
async function kill(p: DaemonProcess): Promise<void> {
  p.child.kill('SIGKILL');
  assert.deepEqual(await p.ended, { code: null, signal: 'SIGKILL' });
}
async function comes(what: string, isSo: () => Promise<boolean>): Promise<void> {
  const end = performance.now() + 60_000;
  while (!(await isSo())) {
    assert.ok(performance.now() < end, what);
    await wait(100);
  }
}
const sheetOf = async ({ d }: Lab): Promise<ApprovalCard> => {
  const { cards } = await d.phone.snapshot();
  const all = cards as unknown as { kind: string; state: string; body: ApprovalCard }[];
  return all.find((c) => c.kind === 'approval' && c.state === 'open')?.body ?? assert.fail('no sheet waits');
};
const routines = ({ d }: Lab): number => d.rows("SELECT 1 FROM automations WHERE slug = 'page'").length;
const words = ({ d }: Lab): unknown[] =>
  d.rows("SELECT proof FROM messages WHERE role = 'owner' ORDER BY n").map((r) => String(r['proof']));

test('unlock.kills: after “It was me” the request stands until its sheet is signed', async (t) => {
  const x = await lab(t);
  const first = await x.begin();
  const [q] = await x.waiting();
  const app = await x.opened();
  await app.mine(q?.['id'] as string, ORDER);
  await kill(first);

  const second = await x.begin();
  const [still, ...more] = await x.waiting();
  assert.deepEqual([still?.['id'], more.length], [q?.['id'], 0]);
  // The app says it once more, and then signs what waits.
  await (await x.opened()).mine(q?.['id'] as string, ORDER);
  await x.d.approve(await sheetOf(x));
  await comes('it is done', async () => (await x.heard()).get(x.run) === 'succeeded');
  assert.deepEqual(await x.waiting(), []);
  await kill(second);
  assert.equal(routines(x), 1);
  assert.deepEqual(words(x), [`held:${app.id}:siri`]);
});

test('unlock.kills: work that had ended goes on with the same words, and does its step once', async (t) => {
  const x = await lab(t);
  const first = await x.begin();
  const [q] = await x.waiting();
  await x.d.phone.change('POST', `/runs/${x.run}/cancel`);
  await comes('its work ends', async () => (await x.heard()).get(x.run) === 'cancelled');
  assert.deepEqual((await x.waiting())[0]?.['actions'], []);
  const app = await x.opened();
  await app.mine(q?.['id'] as string, ORDER);
  await kill(first);

  const second = await x.begin();
  await comes('the new work is done', async () => [...(await x.heard()).values()].includes('succeeded'));
  assert.deepEqual(await x.waiting(), []);
  await kill(second);
  const done = x.d.rows(
    `SELECT a.run_id, r.root_id, r.state, a.facts ->> '$.own.message' AS message, a.authorised_by, a.decision
     FROM actions a JOIN runs r ON r.id = a.run_id
     WHERE a.tool = 'schedule' AND a.operation = 'create' AND a.state = 'confirmed'`,
  );
  assert.equal(done.length, 1);
  const [step] = done;
  assert.notEqual(step?.['run_id'], x.run);
  assert.equal(step?.['root_id'], x.run);
  assert.equal(step?.['state'], 'succeeded');
  assert.equal(step?.['message'], q?.['id']);
  assert.equal(step?.['authorised_by'], 'policy');
  assert.match(String(step?.['decision']), /order\.session/);
  assert.equal(routines(x), 1);
  assert.deepEqual(words(x), [`held:${app.id}:siri`], 'no second message says it again');
});

test('unlock.kills: words of the open app go on in a talk of their own, and the request waits where it was', async (t) => {
  const x = await lab(t);
  const first = await x.begin();
  const app = await x.opened();
  const mine = await app.say(x.thread, 'How are you?');
  await kill(first);
  assert.ok(typeof mine['threadId'] === 'string' && mine['threadId'] !== x.thread);

  const second = await x.begin();
  await comes('it is answered', async () => (await x.heard()).get(mine['runId'] as string) === 'succeeded');
  assert.equal((await x.heard()).get(x.run), 'needs_owner');
  assert.equal((await x.waiting()).length, 1);
  await kill(second);
  const there = x.d.rows("SELECT run_id FROM messages WHERE thread_id = ? AND role = 'owner'", x.thread);
  assert.deepEqual(
    there.map((m) => m['run_id']),
    [x.run],
  );
  assert.equal(routines(x), 0);
});
