import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { browserComputers } from '../../src/browser/computer.ts';
import { browserModule } from '../../src/browser/module.ts';
import type { Browser } from '../../src/browser/service.ts';
import { type OpenTab, type PageView, computerOf } from '../../src/browser/tabs.ts';
import type { Helper } from '../../src/helper/client.ts';
import { putAdList } from '../support/browser-lab.ts';
import { words } from '../support/core-tools.ts';
import { rest, until } from '../support/engine-start.ts';
import { codeIs } from '../support/temp-store.ts';
import { SPACE, webLab } from '../support/web-lab.ts';

const MINUTE = 60_000;
const { signal } = new AbortController();

/** The real engine, its leases and the module of the browser, on a clock that a test moves. No Chrome is started. */
async function lab(t: TestContext, { hasAds = false } = {}) {
  const asked: string[] = [];
  const call = (what: string): Promise<null> => Promise.resolve(asked.push(what)).then(() => null);
  const x = await webLab(t, {
    wire: (h) => h.provide('helper', { call } as unknown as Helper),
    more: (root, web) => {
      if (hasAds) putAdList(root, []);
      return [browserModule({ folder: root, ca: web.ca, app: () => '/no/Chrome.app' })];
    },
  });
  const browser = x.p.port('browser') as Browser;
  const { tabs } = browser;
  const w = await x.p.atWork();
  const closed: string[] = [];
  /** A tab of the run, with a page that says when it is closed. */
  const lease = async (wait: boolean): Promise<OpenTab> => {
    const about = { runId: w.run.id, space: SPACE, as: 'public', chrome: SPACE } as const;
    await browser.begin();
    const o = await tabs.lease(about, { wait, signal });
    const page = {
      isClosed: () => closed.includes(o.id),
      close: () => Promise.resolve(void closed.push(o.id)),
      bringToFront: () => Promise.resolve(),
    };
    o.page = { page, url: 'https://shop.example.com/tents' } as unknown as PageView;
    return o;
  };
  const pass = async (ms: number): Promise<void> => {
    await x.p.clock.advance(ms);
    await rest();
  };
  const rows = () => x.p.read((r) => r.prepare("SELECT id FROM leases WHERE kind = 'tab'").all()).length;
  return { p: x.p, tools: () => x.tools.all(), browser, asked, tabs, w, closed, lease, pass, rows };
}

test('walk.held: the owner gets a tab whose page fails while it is handed over', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  let asked = 0;
  Object.assign(o.page ?? assert.fail(), {
    letGo: () => Promise.reject(new Error(`it is gone ${++asked}`)),
  });
  const held = await x.browser.hold(o.id, 'owner');
  assert.deepEqual([asked, o.hold], [1, 'owner']);
  await held.release();
  assert.equal(o.hold, null);
});

test('walk.held: whoever takes a tab during the last look before a press stops the press', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  let [looks, presses] = [0, 0];
  Object.assign(o.page ?? assert.fail(), {
    letGo: () => Promise.resolve(),
    judgedNow: () => Promise.resolve({ class: 'write' }),
    act: async (...[, , , again]: [string, object, string[], () => Promise<void>]) => {
      await again();
      presses += 1;
    },
  });
  const holding = Promise.withResolvers<void>();
  const check = (): Promise<void> => {
    looks += 1;
    // Once the pointer is there somebody takes the tab. It is theirs when this act is over.
    if (looks === 2) void x.browser.hold(o.id, 'owner_sign_in').then(() => holding.resolve());
    return Promise.resolve();
  };
  const press = x.browser.press(
    x.tabs.view(o),
    'snp',
    { kind: 'click', ref: 'e1' },
    { check, sends: true, signal },
  );
  await assert.rejects(press, codeIs('lease_limit'));
  assert.deepEqual([looks, presses], [2, 0]);
  await holding.promise;
  assert.equal(o.hold, 'owner_sign_in');
});

test('lifecycle.closing: a run waits for its own closing tab, but never for one it still holds', async (t) => {
  const x = await lab(t);
  const first = await x.lease(false);
  const runId = x.w.run.id;
  const take = () => x.browser.take({ runId, space: SPACE, as: 'public' });
  // Without the advertising list there is just one place.
  await assert.rejects(take(), codeIs('lease_limit'));
  const gate = Promise.withResolvers<void>();
  Object.assign(first.page?.page ?? assert.fail(), { close: () => gate.promise });
  const closing = x.browser.drop(first);
  let ended = false;
  const next = take().then(
    (tab) => {
      ended = true;
      return tab;
    },
    (error: unknown) => {
      ended = true;
      return error;
    },
  );
  try {
    await until('the next tab is requested', () => ended || x.browser.line(runId) !== null);
    assert.equal(ended, false, 'the request must wait for the close');
    assert.deepEqual(x.tabs.line.ofRun(runId), [first.id]);
  } finally {
    gate.resolve();
    await closing;
  }
  const tab = await next;
  assert.equal(tab, x.tabs.ofRun(runId)[0]);
  assert.equal(x.rows(), 1);
  await x.w.end();
});

test('lifecycle.idle: a tab that nobody uses closes under a run that goes on, and the next one gets its place', async (t) => {
  const x = await lab(t);
  const a = await x.lease(false);
  // Without a list of advertising there is one tab at a time.
  let b: OpenTab | null = null;
  const second = x.lease(true).then((o) => (b = o));

  // Something that takes long is no rest, and what waits in the line is not idle either.
  const gate = Promise.withResolvers<void>();
  const job = x.tabs.use(a, () => gate.promise);
  await x.pass(7 * MINUTE);
  assert.deepEqual([x.tabs.get(a.id), x.closed, b], [a, [], null]);
  gate.resolve();
  await job;
  await x.pass(2 * MINUTE - 1000);
  assert.deepEqual([x.tabs.get(a.id), b], [a, null]);
  await x.pass(1000);
  assert.throws(() => x.tabs.get(a.id), codeIs('not_found'));
  await assert.rejects(
    x.tabs.use(a, () => Promise.resolve()),
    /it was at https:\/\/shop\.example\.com\/tents/,
  );
  assert.deepEqual([x.closed, x.rows()], [[a.id], 1]);
  assert.equal(await second, b);

  // One that is pinned stays until the end of its pin, and no longer.
  const c = await second;
  x.tabs.pin(c.id, x.p.clock.now() + 20 * MINUTE, 'challenge');
  await x.pass(19 * MINUTE);
  assert.equal(x.tabs.get(c.id), c);
  await x.pass(MINUTE);
  assert.throws(() => x.tabs.get(c.id), codeIs('not_found'));
  assert.deepEqual([x.closed, x.rows(), x.tabs.inUse], [[a.id, c.id], 0, false]);
  assert.equal(x.p.run(x.w.run.id).state, 'running');
  await x.w.end();
});

test('lifecycle.awake: a check that waits for the owner keeps no computer awake, and work in a tab does', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  let looks = 0;
  const snapshot = () => {
    looks += 1;
    return Promise.resolve({ challenge: { kind: 'wall', solved: false } });
  };
  Object.assign(o.page ?? {}, { snapshot, isUnsolved: () => Promise.resolve(true) });
  await x.browser.byOwner(o);
  const awake = () => x.asked.filter((a) => a === 'system.keep_awake').length;
  x.asked.length = 0;
  await x.pass(5 * MINUTE);
  assert.ok(looks > 10, `${looks} looks`);
  assert.equal(awake(), 0);
  await x.browser.isStillUnsolved(o);
  assert.equal(awake(), 1);
  await x.w.end();
});

test('lifecycle.solved: what the owner solved stays for the run until it has looked at it, and then it is a tab like others', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  let isSolved = false;
  const snapshot = () => Promise.resolve(isSolved ? {} : { challenge: { kind: 'wall', solved: false } });
  Object.assign(o.page ?? {}, { snapshot, isUnsolved: () => Promise.resolve(!isSolved) });
  const { cardId } = await x.browser.byOwner(o);
  isSolved = true;
  await x.pass(5_000);
  assert.equal(x.browser.challenges.endOf(cardId), 'solved');
  // Past the two-minute idle time, within the run's own deadline.
  await x.pass(10 * MINUTE);
  assert.equal(x.p.run(x.w.run.id).state, 'running');
  assert.equal(o.pin?.why, 'solved', 'the solved tab must remain pinned while the run is busy');
  assert.equal(x.tabs.get(o.id), o);
  await x.browser.isStillUnsolved(o);
  assert.equal(o.pin, null);
  await x.pass(2 * MINUTE);
  assert.throws(() => x.tabs.get(o.id), codeIs('not_found'));
  await x.w.end();
});

test('lifecycle.left: a page that an errand has left to the owner outlives its run, until it is let go', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  x.tabs.pin(o.id, x.p.clock.now() + 60 * MINUTE, 'errand');
  assert.equal(x.browser.isLeft(o), false);
  await x.w.end();
  await x.pass(20 * MINUTE);
  assert.deepEqual([x.tabs.get(o.id), x.closed, x.browser.isLeft(o)], [o, [], true]);
  // The errand lets go of it, as it does when the owner closes its card.
  x.tabs.unpin(o.id);
  await x.pass(1);
  assert.throws(() => x.tabs.get(o.id), codeIs('not_found'));
  assert.deepEqual([x.closed, x.rows()], [[o.id], 0]);
});

test('lifecycle.left: with only such a page open no bot is at work, and the owner can stop the browser', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  x.tabs.pin(o.id, x.p.clock.now() + 60 * MINUTE, 'errand');
  const pcs = browserComputers({
    ...{ browser: x.browser, clock: x.p.clock },
    spaces: () => [{ id: SPACE, name: 'Mine' }],
  });
  assert.equal(pcs.list()[0]?.work?.runId, x.w.run.id);
  await assert.rejects(pcs.stop(computerOf(SPACE)), codeIs('conflict'));
  await x.w.end();
  await rest();
  assert.equal(x.tabs.get(o.id), o);
  assert.equal(pcs.list()[0]?.work, undefined);
  await pcs.stop(computerOf(SPACE));
  assert.deepEqual([x.closed, x.rows()], [[o.id], 0]);
});

test('lifecycle.left: such a page gives its place to whoever needs one, but not while the owner looks', async (t) => {
  const x = await lab(t);
  const o = await x.lease(false);
  x.tabs.pin(o.id, x.p.clock.now() + 60 * MINUTE, 'errand');
  await x.w.end();
  const isOver = x.browser.watch();
  const w = await x.p.atWork();
  // Without the advertising list there is just one place.
  const next = x.browser.take({ runId: w.run.id, space: SPACE, as: 'public' });
  await until('the next one waits', () => x.browser.line(w.run.id) !== null);
  assert.deepEqual([x.tabs.get(o.id), x.closed], [o, []]);
  isOver();
  const tab = await next;
  assert.deepEqual([x.closed, x.tabs.all], [[o.id], [tab]]);
  await w.end();
});

test('lifecycle.left: a third form takes the place of the oldest page that was left, and never of one in work', async (t) => {
  const x = await lab(t, { hasAds: true });
  await x.w.end();
  const until24 = x.p.clock.now() + 24 * 60 * MINUTE;
  const form = async (): Promise<{ o: OpenTab; w: Awaited<ReturnType<typeof x.p.atWork>> }> => {
    const w = await x.p.atWork();
    const o = await x.browser.take({ runId: w.run.id, space: SPACE, as: 'public' });
    return { o, w };
  };
  const [a, b, c] = [await form(), await form(), await form()];
  x.browser.pin(a.o.id, until24, 'errand');
  x.browser.pin(b.o.id, until24, 'errand');
  // Both are in work, so the third is told so.
  assert.throws(() => x.browser.pin(c.o.id, until24, 'errand'), codeIs('lease_limit'));
  await a.w.end();
  await b.w.end();
  x.browser.pin(c.o.id, until24, 'errand');
  assert.deepEqual(x.tabs.all, [b.o, c.o]);
  await c.w.end();
});

test('lifecycle.idle: a tab that is taken before the module had its turn keeps its lease, and closes with it', async (t) => {
  const x = await lab(t);
  const o = await x.browser.take({ runId: x.w.run.id, space: SPACE, as: 'public' });
  await x.pass(MINUTE);
  assert.deepEqual([x.tabs.get(o.id), x.rows()], [o, 1]);
  await x.pass(MINUTE);
  assert.throws(() => x.tabs.get(o.id), codeIs('not_found'));
  assert.equal(x.rows(), 0);
  await x.w.end();
});

test('restart.lost_challenge: after a restart a press is told as one that may have been made', async (t) => {
  const x = await lab(t);
  const tool = x.tools().find((y) => y.name === 'browser');
  const told = async (op: string): Promise<string> => {
    const wait = { needs: 'challenge', card: 'crd_gone', expiresAt: 0 } as const;
    const end = { stepId: 'stp_gone', by: 'answer', wait, asked: ['crd_gone'] } as const;
    return words((await tool?.resume?.(op, {}, {} as never, end)) ?? { content: [] });
  };
  assert.match(await told('act'), /^challenge_lost: .*may have been made.*do not press it again/);
  assert.doesNotMatch(await told('act'), /nothing|open the address again/);
  assert.match(await told('open'), /^challenge_lost: .*sent nothing; open the address again/);
  await x.w.end();
});
