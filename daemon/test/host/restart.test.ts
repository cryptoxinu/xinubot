import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HostAnswer, JsonObject, OwnerSigned } from '@xinu/proto';
import { PAUSED_BY, isPaused, meta } from '../../src/engine/rows.ts';
import { RESTART_STEPS } from '../../src/host/restart.ts';
import { HostMemory } from '../support/host-memory.ts';
import { until } from '../support/model-lab.ts';
import { samePhone } from '../support/same-phone.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type FakeTool, fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { calls, says } from '../vault/catch-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A bot that posts when it is asked to, looks when it is asked to, and then says what it did. */
const bot = (seen: Seen): Turn => {
  const said = seen.blocks.map((b) => b.text ?? b.body).join('\n');
  if (seen.blocks.some((b) => b.type === 'tool_result')) return says('It is over.');
  if (said.includes('Post it')) return calls('post', { op: 'send', text: 'the seat is taken' });
  return said.includes('Look at it') ? calls('page', { op: 'look' }) : says('Hello.');
};

interface Work {
  post: FakeTool;
  page: FakeTool;
  /** The answer to the post comes now. */
  answers(): void;
  /** How often a look was put down in the middle. */
  putDown: number;
}
/** A post whose answer does not come, and a look that lasts until it is put down; the next one is short. */
function work(t: TestContext): Work {
  const held = Promise.withResolvers<undefined>();
  t.after(() => held.resolve(undefined));
  const w: Work = {
    post: fakeTool('post', {
      send: {
        effect: 'external_effect',
        does: async () => {
          await held.promise;
          return words('posted');
        },
      },
    }),
    page: fakeTool('page', {
      look: {
        does: (_, ctx) =>
          w.putDown > 0
            ? Promise.resolve(words('the page is there'))
            : new Promise((_resolve, reject) => {
                ctx.signal.addEventListener('abort', () => {
                  w.putDown += 1;
                  reject(new Error('put down'));
                });
              }),
      },
    }),
    answers: () => held.resolve(undefined),
    putDown: 0,
  };
  return w;
}

const signedRestart = (d: WholeDaemon, expectedBackAt: number, key = d.phone.approve): OwnerSigned =>
  d.phone.own({ kind: 'restart', expectedBackAt }, key);
const prepare = async (d: WholeDaemon, authority: unknown, by = d.phone): Promise<HostAnswer> =>
  (await by.change('POST', '/host/restart/prepare', {
    authority: authority as JsonObject,
  })) as unknown as HostAnswer;
const pausedBy = (d: WholeDaemon): string | null =>
  d.host.store.readTx((r) => (isPaused(r) ? meta(r, PAUSED_BY) : null));
interface Told {
  code: string;
  text: string;
  opens?: JsonObject;
}
const notices = (d: WholeDaemon, code: string): { state: string; text: string; body: Told }[] =>
  d
    .rows("SELECT state, body FROM cards WHERE kind = 'notice' ORDER BY id")
    .map((c) => ({ state: String(c['state']), body: JSON.parse(String(c['body'])) as Told }))
    .filter((c) => c.body.code === code)
    .map((c) => ({ ...c, text: c.body.text }));
const heard = async (d: WholeDaemon, after = 0) => {
  await d.phone.sync();
  return d.phone.applied().filter((e) => e.seq > after);
};
const tail = (d: WholeDaemon): string => d.lines.slice(-10).join('');

/** One run at a look, and one whose post is on its way. */
async function busy(d: WholeDaemon, w: Work): Promise<{ looks: string; posts: string; thread: string }> {
  const [first, second] = [await d.thread(), await d.thread()];
  const looks = (await d.phone.send(first, 'Look at it'))['runId'] as string;
  await until('it looks', () => w.page.ran.length === 1);
  assert.equal(await d.ask(second, 'Post it'), 'needs_owner', tail(d));
  const posts = await d.approve();
  await until('it posts', () => w.post.ran.length === 1);
  return { looks, posts, thread: first };
}
/** Time goes on until the answer is there. */
async function ends<T>(d: WholeDaemon, what: Promise<T>): Promise<T> {
  let isOver = false;
  const over = what.finally(() => (isOver = true));
  over.catch(() => undefined);
  await until('everything is stopped', () => pausedBy(d) !== null || isOver);
  await d.waited(31_000);
  return over;
}

test('restart.prepare: only the signature of the owner stops everything, and no bot and no other device does', async (t) => {
  const d = await wholeDaemon(t, bot);
  const soon = Date.now() + 10 * MINUTE;
  await assert.rejects(prepare(d, undefined), { code: 'needs_approval' });
  await assert.rejects(prepare(d, signedRestart(d, soon, d.phone.sign)), { code: 'bad_signature' });
  await assert.rejects(prepare(d, d.phone.own({ kind: 'resume' })), { code: 'approval_mismatch' });
  const cli = await d.device('cli').pair(d.host.port('pairing').begin().qr);
  await assert.rejects(prepare(d, signedRestart(d, soon), cli), { code: 'policy_blocked' });
  // A node is not even let in.
  await assert.rejects(d.device('node').pair(d.host.port('pairing').begin().qr), { code: 'unsupported' });
  // A phone whose clock is wrong, or a time that nobody would wait for.
  for (const at of [Date.now() - MINUTE, Date.now() + 3 * HOUR])
    await assert.rejects(prepare(d, signedRestart(d, at)), { code: 'invalid_argument' });
  const operations = d.host
    .port('toolRegistry')
    .all()
    .flatMap((x) => [x.name, ...Object.keys(x.operations).map((op) => `${x.name}.${op}`)]);
  assert.ok(operations.length > 0);
  assert.deepEqual(
    operations.filter((name) => /restart|reboot|host/i.test(name)),
    [],
  );
  // Said in a talk it opens the place where it is signed, and stops nothing.
  await d.phone.send(await d.thread(), 'I am going to restart the Mac');
  await until('the card is there', () => notices(d, 'host_restart').length === 1);
  const [card] = notices(d, 'host_restart');
  assert.match(card?.text ?? '', /^Nothing is stopped yet\./);
  assert.deepEqual(card?.body.opens, { place: 'host_restart' });
  assert.deepEqual([pausedBy(d), d.script.seen.length], [null, 0]);
  assert.deepEqual(
    (await heard(d)).filter((e) => e.type === 'host.restarting'),
    [],
  );
});

test('restart.prepare: signed, it waits for what is on its way, says when the Mac is back, and "go on" goes on', async (t) => {
  const w = work(t);
  const d = await wholeDaemon(t, bot, { tools: [w.post, w.page] });
  const { looks, posts } = await busy(d, w);
  const expectedBackAt = Date.now() + 10 * MINUTE;
  let answer: HostAnswer | null = null;
  const asked = prepare(d, signedRestart(d, expectedBackAt)).then((a) => (answer = a));
  await until('it stands', () => pausedBy(d) === 'restart');
  await until('the look is put down', () => w.putDown === 1);
  const { restart } = (await d.phone.call('GET', '/host')) as unknown as HostAnswer;
  assert.deepEqual([restart.state, restart.expectedBackAt, answer], ['stopping', expectedBackAt, null]);
  assert.deepEqual(
    (await heard(d)).filter((e) => e.type === 'host.restarting'),
    [],
    'nobody hears that it may be restarted while something is on its way',
  );

  w.answers();
  const view = await asked;
  assert.deepEqual([view.restart.state, view.restart.steps], ['ready', [...RESTART_STEPS]]);
  const [act] = d.rows('SELECT state FROM actions');
  assert.equal(act?.['state'], 'confirmed');
  const events = await heard(d);
  const told = events.findIndex((e) => e.type === 'host.restarting');
  assert.deepEqual(events[told]?.payload, { expectedBackAt });
  assert.ok(
    events.findLastIndex((e) => e.type === 'action.state') < told,
    'after the last thing on its way has ended',
  );
  const [card, ...more] = notices(d, 'host_restart');
  assert.deepEqual([card?.state, more], ['open', []]);
  assert.match(card?.text ?? '', /^Everything has stopped, and the Mac may be restarted now\./);
  for (const step of RESTART_STEPS) assert.ok(card?.text.includes(step), step);

  // Not restarted after all: each run goes on where it was put down.
  const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
  await d.phone.change('POST', '/resume', { authority });
  assert.equal(await d.settled(looks), 'succeeded', tail(d));
  assert.equal(await d.settled(posts), 'succeeded', tail(d));
  assert.deepEqual([w.post.ran.length, pausedBy(d)], [1, null]);
  assert.deepEqual(
    notices(d, 'host_restart').map((c) => c.text),
    ['The Mac was not restarted. Everything goes on.'],
  );
});

test('restart.prepare: when nobody restarts the Mac, everything goes on by itself half an hour later', async (t) => {
  const d = await wholeDaemon(t, bot);
  await d.thread();
  await ends(d, prepare(d, signedRestart(d, Date.now() + 10 * MINUTE)));
  assert.equal(pausedBy(d), 'restart');
  await d.waited(38 * MINUTE);
  assert.equal(pausedBy(d), 'restart');
  await d.waited(3 * MINUTE);
  await until('it goes on', () => pausedBy(d) === null);
  await until('it is said', () => notices(d, 'host_restart')[0]?.text.startsWith('The Mac was not') === true);
  assert.equal(await d.ask(await d.thread(), 'Are you there?'), 'succeeded', tail(d));
});

test('restart.prepare: a pause of the owner stays theirs, before the restart and after it', async (t) => {
  const d = await wholeDaemon(t, bot);
  await d.phone.change('POST', '/pause', {});
  const before = pausedBy(d);
  assert.notEqual(before, null);
  await ends(d, prepare(d, signedRestart(d, Date.now() + 10 * MINUTE)));
  assert.equal(pausedBy(d), before);
  await d.waited(HOUR);
  assert.equal(pausedBy(d), before);
});

/** The Mac was off, and Xinu Bot starts again on it `awayMs` later. The phone is the same one. */
async function returns(
  t: TestContext,
  old: WholeDaemon,
  o: { awayMs: number; restarted: boolean; tools?: FakeTool[] },
): Promise<WholeDaemon> {
  await old.phone.sync();
  await old.stop();
  // What it still said while it ended is of before.
  old.phone.cursor = Number(old.rows('SELECT max(seq) AS n FROM events')[0]?.['n']);
  const memory = HostMemory.from(old.mac.memory.kept());
  const d = await wholeDaemon(t, bot, {
    again: {
      ...{ root: old.root, secrets: Object.fromEntries(old.mac.secrets) },
      mac: { memory, vault: old.mac.vault },
    },
    clockOff: o.awayMs,
    ...(o.restarted ? { bootTime: Date.now() + o.awayMs - MINUTE } : {}),
    ...(o.tools === undefined ? {} : { tools: o.tools }),
  });
  samePhone(old.phone, d.phone);
  return d;
}
/** The parts begin one after the other in the first minute, and a moment later the card says what was missed. */
async function tells(d: WholeDaemon, isSaid: () => boolean): Promise<void> {
  await d.waited(MINUTE);
  const end = performance.now() + 15_000;
  while (!isSaid()) {
    if (performance.now() > end) assert.fail(`it is never said ${tail(d)}`);
    await d.waited(1000);
  }
}
const BOOTED = { bootTime: Date.now() - 24 * HOUR };

test('daemon.host_returns: after a restart that was signed, the gap is told first, what was put down goes on once, and nothing is sent twice', async (t) => {
  const w = work(t);
  const tools = [w.post, w.page];
  const old = await wholeDaemon(t, bot, { ...BOOTED, tools });
  const { looks, posts } = await busy(old, w);
  // The post does not end in the time it has.
  const view = await ends(old, prepare(old, signedRestart(old, Date.now() + 10 * MINUTE)));
  assert.equal(view.restart.state, 'ready');
  const states = old.rows('SELECT state FROM runs WHERE id IN (?, ?)', looks, posts);
  assert.deepEqual(
    states.map((r) => r['state']),
    ['running', 'running'],
    'nobody has stopped them',
  );
  assert.equal(old.rows('SELECT state FROM actions')[0]?.['state'], 'unconfirmed');
  const from = old.phone.cursor;

  const d = await returns(t, old, { awayMs: 8 * MINUTE, restarted: true, tools });
  const after = old.phone.cursor;
  assert.ok(after >= from);
  const [first] = await heard(d, after);
  assert.equal(first?.type, 'host.returned');
  const gap = first.payload as { from: number; until: number; isPlanned: boolean };
  assert.equal(gap.isPlanned, true);
  assert.ok(gap.until - gap.from > 6 * MINUTE && gap.until - gap.from < 10 * MINUTE, JSON.stringify(gap));
  assert.equal(pausedBy(d), null);

  assert.equal(await d.settled(looks), 'succeeded', tail(d));
  const [run] = d.rows('SELECT recoveries FROM runs WHERE id = ?', looks);
  assert.equal(run?.['recoveries'], 0, 'a restart that was prepared is no crash');
  assert.notEqual(await d.settled(posts), 'cancelled', tail(d));
  assert.equal(w.post.ran.length, 1);
  assert.equal(d.rows('SELECT id FROM actions').length, 1);

  await tells(d, () => notices(d, 'host_restart')[0]?.text.startsWith('The Mac was') === true);
  const [card, ...more] = notices(d, 'host_restart');
  assert.deepEqual([card?.state, more], ['open', []], 'the card of before says it');
  assert.match(
    card?.text ?? '',
    /^The Mac was restarted and Xinu Bot goes on\. It was away for \d+ minutes\./,
  );
  assert.match(card?.text ?? '', /1 action was on the way.+Nothing is sent twice\.$/);
});

test('daemon.host_returns: without a word before it, the card says that the Mac restarted by itself', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  await old.thread();
  const d = await returns(t, old, { awayMs: 20 * MINUTE, restarted: true });
  const [first] = await heard(d, old.phone.cursor);
  assert.equal(first?.type, 'host.returned');
  assert.equal((first.payload as JsonObject)['isPlanned'], false);
  await tells(d, () => notices(d, 'host_restart').length === 1);
  assert.match(
    notices(d, 'host_restart')[0]?.text ?? '',
    /^The Mac restarted by itself .+Xinu Bot was away for (19|20) minutes\. Nothing was due in that time\. Nothing was sent twice\.$/,
  );

  // Only the daemon ended here, and the Mac did not.
  const next = await returns(t, d, { awayMs: 40 * MINUTE, restarted: false });
  await next.waited(MINUTE);
  assert.deepEqual(
    (await heard(next, d.phone.cursor)).filter((e) => e.type === 'host.returned'),
    [],
  );
  assert.equal(notices(next, 'host_restart').length, 1);
});
