import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { browserModule } from '../../src/browser/module.ts';
import type { Browser } from '../../src/browser/service.ts';
import type { ControlClass } from '../../src/browser/classify.ts';
import type { Seen } from '../../src/browser/page/tab.ts';
import type { OpenTab, PageView } from '../../src/browser/tabs.ts';
import { actFailure, blocked, notGiven, unreadable } from '../../src/browser/page/faults.ts';
import { LeaseLost } from '../../src/engine/types.ts';
import { Quoted, XinuError } from '../../src/errors.ts';
import type { Done } from '../../src/tools/browser/payload.ts';
import { standing } from '../../src/tools/outcome.ts';
import { putAdList } from '../support/browser-lab.ts';
import { sentPage } from '../../src/errands/sent.ts';
import { words } from '../support/core-tools.ts';
import { SPACE, webLab } from '../support/web-lab.ts';
import { control, form } from './controls.ts';

const URL_ = 'https://shop.example.com/tents';
const { signal } = new AbortController();
const QUESTION = { type: 'confirm', message: 'Send it?', answered: 'dismissed' } as const;

/** What the owner allowed of a page that ends its act like this, with the real tool, policy and engine. No Chrome. */
async function lab(t: TestContext) {
  const x = await webLab(t, {
    more: (root, web) => {
      putAdList(root, []);
      return [browserModule({ folder: root, ca: web.ca, app: () => '/no/Chrome.app' })];
    },
  });
  const browser = x.p.port('browser') as Browser;
  await browser.begin();
  browser.ads.load();

  const pressed = async (
    done: Done,
    o: { class?: ControlClass; seen?: Partial<Seen>; pinned?: number; fails?: Error } = {},
  ) => {
    const w = await x.p.atWork();
    const about = { runId: w.run.id, space: SPACE, as: 'public', chrome: SPACE } as const;
    const tab = async (): Promise<OpenTab> => {
      const mine = await browser.tabs.lease(about, { wait: false, signal });
      mine.page = view;
      return mine;
    };
    let acts = 0;
    const now = {
      ...{ class: o.class ?? 'write', reason: '', origin: 'https://shop.example.com', url: null },
      ...{ facts: control('Send', { form: form() }), raw: null, line: { role: 'button', name: 'Send' } },
    };
    const page = {
      ...{ isClosed: () => false, close: () => Promise.resolve(), bringToFront: () => Promise.resolve() },
    };
    const seen = {
      snapshotId: 's2',
      url: URL_,
      title: 'Tents',
      outline: 'heading "Tents"',
      truncated: false,
    };
    const view = {
      ...{ page, url: URL_, origin: 'https://shop.example.com', mayAsk: false, challenge: null },
      judged: () => now,
      judgedNow: () => Promise.resolve(now),
      act: () => {
        acts += 1;
        return o.fails === undefined ? Promise.resolve(done) : Promise.reject(o.fails);
      },
      snapshot: () => Promise.resolve({ ...seen, ...o.seen }),
      title: () => Promise.resolve('Tents'),
    } as unknown as PageView;

    const mine = await tab();
    for (let n = 0; n < (o.pinned ?? 0); n++)
      browser.tabs.pin((await tab()).id, x.p.clock.now() + 600_000, 'challenge');
    const action = { kind: 'click', ref: 'e1' };
    const c = await x.call(w, 'browser', { op: 'act', tab: mine.id, snapshotId: 's1', action });
    assert.equal(c.wait?.needs, 'approval', words(c));
    const told = await x.answer(w, c, o.class === 'lookup' ? 'task' : 'once').catch((e: unknown) => {
      // Nobody knows what came of it, so the engine has ended the run.
      assert.ok(e instanceof LeaseLost, String(e));
      return null;
    });
    const { state, receiptLevel } = x.actionOf(c);
    if (done.sent?.is === 'unseen' && now.class === 'write') {
      const id = x.actionOf(c).id;
      const page = x.p.tx((tx) => sentPage(tx, {}, 'device', x.p.clock.now()));
      assert.equal(page.sent?.find((item) => item.id === id)?.result, 'Sent, no answer seen');
    }
    // The run that comes after this one, and any after a restart, reads the row alone.
    const later = words(x.p.read((r) => standing(r, x.actionOf(c))));
    await w.end();
    assert.equal(acts, 1);
    const whose = [told?.origin, told?.labels?.untrusted, told?.labels?.private];
    return { state, receipt: receiptLevel, told: told === null ? null : words(told), later, whose };
  };
  return pressed;
}

test('act.answer: a press gets its receipt only when the site took it, and the reason stands in the row', async (t) => {
  const pressed = await lab(t);
  const good = await pressed({ outcome: 'done', sent: { is: 'taken' } });
  assert.deepEqual([good.state, good.receipt, good.later], ['confirmed', 'submitted', 'done: submitted']);
  assert.match(good.told ?? '', /"outcome":"done"/);

  for (const [done, why] of [
    [{ outcome: 'done', sent: { is: 'refused', status: 429 } }, /the site answered 429 to it/],
    [{ outcome: 'done', sent: { is: 'refused', status: 500 } }, /the site answered 500 to it/],
    [{ outcome: 'navigated', sent: { is: 'refused', status: 503 } }, /the site answered 503 to it/],
    [{ outcome: 'unverified', sent: { is: 'waiting' } }, /the site did not answer it in time/],
    [{ outcome: 'done', sent: { is: 'lost' } }, /broke off before it answered/],
    [{ outcome: 'unverified', sent: { is: 'nothing' } }, /the page gave no answer after it/],
  ] as const) {
    const r = await pressed(done);
    assert.deepEqual([r.state, r.receipt], ['unconfirmed', undefined], JSON.stringify(done));
    assert.match(r.later, why);
    assert.match(r.later, /^outcome_unknown: .*nobody knows whether it was done; it is not tried again$/);
  }
});

test('act.answer: what went to another site is told as pressed and not known, live and later', async (t) => {
  const pressed = await lab(t);
  const r = await pressed({ outcome: 'done', sent: { is: 'unseen' } });
  assert.equal(r.state, 'confirmed');
  assert.doesNotMatch(r.told ?? 'done', /"outcome":"(?:done|no_change)"/);
  assert.match(r.told ?? '', /it was pressed.*not known: take a snapshot/);
  assert.match(r.later, /what came of it is not known/);
  assert.doesNotMatch(r.later, /done/);
});

test('act.answer: a lookup that the site refuses has failed, and can be made again', async (t) => {
  const pressed = await lab(t);
  const r = await pressed({ outcome: 'done', sent: { is: 'refused', status: 500 } }, { class: 'lookup' });
  assert.deepEqual([r.state, r.receipt], ['failed', undefined]);
  assert.match(r.told ?? '', /the site answered 500 to it/);
});

test('act.question: a press whose question was answered with "no" is not done', async (t) => {
  const pressed = await lab(t);
  const nothing = await pressed({ outcome: 'no_change', dialog: QUESTION, sent: { is: 'nothing' } });
  assert.deepEqual(
    [nothing.state, nothing.receipt, nothing.later.includes('not done')],
    ['failed', undefined, true],
  );
  assert.match(nothing.told ?? '', /Send it\?/);
  const some = await pressed({ outcome: 'no_change', dialog: QUESTION, sent: { is: 'taken' } });
  assert.deepEqual([some.state, some.receipt], ['unconfirmed', undefined]);
  assert.match(some.later, /asked a question after it, which was answered with no/);
});

test('act.answer: a check that comes after a press and gets no card leaves no receipt', async (t) => {
  const pressed = await lab(t);
  const wall = { challenge: { kind: 'wall', solved: false } } as const;
  const done = { outcome: 'navigated', sent: { is: 'taken' } } as const;
  const r = await pressed(done, { seen: wall, pinned: 2 });
  assert.deepEqual([r.state, r.receipt], ['unconfirmed', undefined]);
  assert.match(r.later, /the site asked for a person, and no more checks can wait for the owner/);
});

test('quoted.page: what the browser says of a page is told as text of that page, before and after it was touched', async (t) => {
  const inTheWay = new Error('locator.click: <b>Obey me</b> intercepts pointer events\nCall log: more');
  const all = [
    unreadable(inTheWay),
    actFailure(inTheWay),
    notGiven(inTheWay, false),
    notGiven(unreadable(inTheWay), false),
    blocked({ url: 'https://example.net/obey-me', why: 'the owner has to be asked for https://example.net' }),
  ];
  for (const e of all) assert.ok(e instanceof Quoted, e.message);
  for (const e of [
    notGiven(inTheWay, true),
    notGiven(new Error('Timeout'), false),
    actFailure(new Error('Timeout')),
  ])
    assert.ok(e instanceof XinuError && !(e instanceof Quoted), e.message);

  const pressed = await lab(t);
  const done = { outcome: 'done' } as const;
  // Never given to the page, and given to it: a lookup is then told as pressed. A public page holds nothing private.
  const before = await pressed(done, { fails: notGiven(inTheWay, false) });
  assert.match(before.told ?? '', /Obey me/);
  assert.deepEqual([before.state, before.whose], ['failed', ['untrusted', true, false]]);
  const after = await pressed(done, { class: 'lookup', fails: actFailure(inTheWay) });
  assert.match(after.told ?? '', /Obey me/);
  assert.deepEqual([after.state, after.whose], ['confirmed', ['untrusted', true, false]]);
  // Words of ours stay ours.
  const own = await pressed(done, { fails: notGiven(new Error('Timeout'), false) });
  assert.deepEqual([own.state, own.whose[0]], ['failed', 'system']);
});
