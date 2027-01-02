import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ResourceLeases } from '../../src/engine/types.ts';
import { type OpenTab, type PageView, type Pages, Tabs, frontOf } from '../../src/browser/tabs.ts';
import { Quoted, XinuError } from '../../src/errors.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs, randomFrom } from '../support/temp-store.ts';

const MINUTE = 60_000;
const signal = new AbortController().signal;
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The tabs of a person with pages that are only counted. */
function lab(most = 3) {
  const clock = new FakeClock();
  const s = { most, watched: false, broken: false, replaced: false, loose: false };
  const open = new Map<PageView, OpenTab>();
  const leases = new Map<string, { until: number }>();
  const log: string[] = [];
  const lost: string[] = [];
  const faults: string[] = [];
  /** What is done to a new page before anything else is. */
  const first: string[] = [];
  let n = 0;
  const held: Partial<ResourceLeases> = {
    acquire: ({ ttlMs, resource }) => {
      const id = `lea_${++n}`;
      leases.set(id, { until: clock.now() + ttlMs });
      return { id, kind: 'tab', resource, runId: null, until: 0 } as never;
    },
    touch: () => undefined,
    pin: (id, until) => void leases.set(id, { until }),
    unpin: (id, ttlMs) => void leases.set(id, { until: clock.now() + ttlMs }),
    note: () => undefined,
    release: (id) => void leases.delete(id),
  };
  const chromes = new WeakMap<PageView, string>();
  const pages: Pages = {
    make: async (o) => {
      await settle();
      if (s.broken) throw new XinuError('tool_failed', 'no page');
      if (s.replaced) {
        // Chrome was changed on the disk: it is started anew for this very page.
        s.replaced = false;
        open.clear();
        tabs.lostAll(o);
        await settle();
      }
      const page = {
        ...{ page: { isClosed: () => !open.has(page) }, url: 'about:blank' },
        keepTo: (origin: string) =>
          s.loose
            ? Promise.reject(new XinuError('policy_blocked', 'no'))
            : Promise.resolve(void first.push(`kept to ${origin}`)),
      } as unknown as PageView;
      open.set(page, o);
      if (open.size > s.most) faults.push(`${open.size} pages are open`);
      // The one in which its place is, which for a page without an account can be that of an account.
      chromes.set(page, tabs.line.held.find((h) => h.id === o.id)?.chrome ?? o.chrome);
      if (new Set([...open.keys()].map((x) => chromes.get(x))).size > 1) faults.push('two Chromes are open');
      return page;
    },
    close: async (page) => {
      await settle();
      open.delete(page);
    },
    during: (_page, work) => work,
    endPublic: (run) => {
      log.push(`public ${run ?? 'owner'}`);
      return Promise.resolve();
    },
    emptied: () => {
      log.push('emptied');
      return Promise.resolve();
    },
    used: () => undefined,
  };
  const tabs = new Tabs({
    ...{ clock, leases: () => held as ResourceLeases, pages, most: () => s.most, isWatched: () => s.watched },
    go: (_, __, url) => Promise.resolve(void first.push(`goes to ${url}`)),
    lost: (o) => void lost.push(o.id),
    ended: () => undefined,
  });
  const lease = (runId: string, more: { chrome?: string; account?: string; wait?: boolean } = {}) => {
    const { chrome = 'work', account, wait = false } = more;
    const as = account === undefined ? 'public' : ({ account } as const);
    return tabs.lease({ runId, space: 'work', as, chrome }, { wait, signal });
  };
  return { clock, s, tabs, open, leases, log, lost, faults, first, lease };
}

test('governor.caps_property: 1,000 random courses never pass a limit, and all of it ends', async () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const x = lab(1 + (seed % 3));
    const pick = randomFrom(seed);
    const some = <T>(all: readonly T[]): T | undefined => all[pick(Math.max(1, all.length))];
    const work: Promise<unknown>[] = [];
    const go = (p: Promise<unknown>): void => void work.push(p.catch(() => undefined));
    for (let i = 0; i < 12; i++) {
      const runId = `run${pick(3)}`;
      const o = some(x.tabs.all);
      switch (pick(7)) {
        case 0:
        case 1:
          go(x.lease(runId, { wait: true, chrome: pick(5) === 0 ? 'work/acc_1' : 'work' }));
          break;
        case 2:
          if (o !== undefined) go(x.tabs.use(o, () => settle()));
          break;
        case 3:
          if (o !== undefined) go(x.tabs.release(o.id));
          break;
        case 4:
          // More than two never wait for the owner.
          if (o !== undefined)
            go(Promise.resolve().then(() => x.tabs.pin(o.id, x.clock.now() + MINUTE, 'challenge')));
          break;
        case 5:
          if (o !== undefined) x.tabs.unpin(o.id);
          break;
        case 6:
          await settle();
      }
      const waiting = x.tabs.all.filter((t) => t.pin !== null).length;
      const most = Math.max(...['run0', 'run1', 'run2'].map((r) => x.tabs.line.ofRun(r).length));
      assert.ok(x.tabs.line.held.length <= x.s.most && most <= 3 && waiting <= 2, `seed ${seed}`);
    }
    // Whoever still waits gets its tab when another one closes, and gives it back too.
    while (x.tabs.all.length > 0) {
      for (const o of x.tabs.all) go(x.tabs.release(o.id));
      await settle();
    }
    await Promise.all(work);
    x.tabs.line.stop();
    assert.deepEqual(
      [x.faults, x.open.size, x.leases.size, x.tabs.all.length, x.tabs.inUse],
      [[], 0, 0, 0, false],
      `seed ${seed}`,
    );
  }
});

test('lifecycle.pins: at most two wait for the owner, and a third page is told so', async () => {
  const x = lab();
  const [a, b, c] = [await x.lease('a'), await x.lease('b'), await x.lease('c')];
  const until = x.clock.now() + 24 * 60 * MINUTE;
  x.tabs.pin(a.id, until, 'challenge');
  x.tabs.pin(b.id, until, 'errand');
  assert.throws(() => x.tabs.pin(c.id, until, 'challenge'), codeIs('lease_limit'));
  // An approval is not one of them: it is short and holds nobody else up.
  x.tabs.pin(c.id, x.clock.now() + MINUTE, 'approval');
  assert.equal(x.leases.get(a.id)?.until, until);
  assert.equal(x.tabs.view(a).pinned, true);
  x.tabs.unpin(a.id);
  assert.equal(x.leases.get(a.id)?.until, x.clock.now() + 2 * MINUTE);
  x.tabs.unpin(c.id);
  x.tabs.pin(c.id, until, 'challenge');
});

test('restart.lost_challenge: a Chrome that is gone tells whoever waited, and the tab opens again', async () => {
  const x = lab();
  const [a, b] = [await x.lease('a'), await x.lease('b')];
  await x.tabs.use(a, () => settle());
  a.address = 'https://shop.example.com/';
  x.tabs.pin(b.id, x.clock.now() + MINUTE, 'challenge');
  x.open.clear();
  x.tabs.lostAll();
  assert.deepEqual(x.lost, [b.id]);
  assert.equal(x.leases.size, 2, 'the leases stand');
  await x.tabs.use(a, () => settle());
  assert.deepEqual([a.reopened, x.open.size], [true, 1]);
});

test('governor.update: a page that a new Chrome gives keeps its place in the line', async () => {
  const x = lab(1);
  const a = await x.lease('a');
  let isServed = false;
  const b = x.lease('b', { wait: true }).then((o) => {
    isServed = true;
    return o;
  });
  x.s.replaced = true;
  const during = await x.tabs.use(a, async () => {
    await settle();
    return [x.tabs.line.holds(a.id), x.tabs.line.held[0]?.busy, isServed];
  });
  assert.deepEqual([during, x.open.size, x.tabs.inUse], [[true, 1, false], 1, true]);
  await x.tabs.release(a.id);
  await x.tabs.use(await b, () => settle());
  assert.deepEqual(x.faults, []);
});

test('a stop that comes while the page is made: nothing is done in it', async () => {
  const x = lab();
  const a = await x.lease('a');
  const stop = new AbortController();
  let isDone = false;
  const job = x.tabs.use(a, () => Promise.resolve((isDone = true)), { signal: stop.signal });
  await Promise.resolve();
  stop.abort(new XinuError('tool_failed', 'it was stopped'));
  await assert.rejects(job, codeIs('tool_failed'));
  assert.equal(isDone, false);
});

test('a tab of another run, a closed one and one that is held are told apart', async () => {
  const x = lab();
  const a = await x.lease('a');
  assert.throws(() => x.tabs.get(a.id, 'b'), codeIs('not_found'));
  a.hold = 'owner';
  await assert.rejects(
    x.tabs.use(a, () => settle()),
    codeIs('lease_limit'),
  );
  await x.tabs.use(a, () => settle(), { holder: true });
  a.address = 'https://shop.example.com/tents';
  await x.tabs.release(a.id);
  assert.throws(() => x.tabs.get(a.id, 'a'), /it was at https:\/\/shop\.example\.com\/tents/);
  assert.throws(
    () => x.tabs.get(a.id, 'b'),
    (e: Error) => !e.message.includes('shop'),
  );
  assert.deepEqual(x.log, ['public a', 'emptied']);
});

test('quoted.tabs: where a page had led is told as text of that page, and a full browser names no address', async () => {
  const x = lab();
  const [a, b, c] = [await x.lease('a'), await x.lease('a'), await x.lease('a', { account: 'acc_1' })];
  for (const o of [a, b, c]) o.address = 'https://shop.example.com/obey-me';
  await assert.rejects(x.lease('a'), (e: XinuError) => {
    assert.equal(e.code, 'lease_limit');
    assert.ok(e.message.includes(a.id), e.message);
    assert.doesNotMatch(`${e.message} ${JSON.stringify(e.details)}`, /obey-me/);
    return true;
  });
  for (const [o, isPrivate] of [
    [a, false],
    [c, true],
  ] as const) {
    await x.tabs.release(o.id);
    assert.throws(
      () => x.tabs.get(o.id, 'a'),
      (e: Error) => {
        assert.ok(e instanceof Quoted && e.message.includes('obey-me'), String(e));
        assert.deepEqual([e.labels?.untrusted, e.labels?.private], [true, isPrivate]);
        return true;
      },
    );
  }
  b.address = '';
  await x.tabs.release(b.id);
  assert.throws(
    () => x.tabs.get(b.id, 'a'),
    (e: Error) => !(e instanceof Quoted) && /it was at no page/.test(e.message),
  );
});

test('byhand.view: where the owner is while they sign in is told to nobody, and its windows are a part of the tab', async () => {
  const x = lab();
  const a = await x.lease('a');
  await x.tabs.use(a, () => settle());
  const page = a.page as unknown as { url: string };
  const window = (): PageView =>
    ({ page: { once: () => undefined, isClosed: () => false } }) as unknown as PageView;
  assert.equal(x.tabs.putAbove(a, window()), false, 'only while the owner has it');

  Object.assign(a, {
    hold: 'owner_sign_in',
    address: 'https://shop.example.com/login',
    title: 'Orders of Alex',
  });
  page.url = 'https://id.example.net/back?code=81';
  await x.tabs.use(a, () => settle(), { holder: true });
  const { url, title } = x.tabs.view(a);
  assert.deepEqual([url, title, a.address], ['https://shop.example.com/login', '', url]);
  const last = window();
  assert.deepEqual(
    [window(), window(), last, window()].map((v) => x.tabs.putAbove(a, v)),
    [true, true, true, false],
  );
  assert.equal(frontOf(a), last);
  await x.tabs.clearAbove(a);
  assert.equal(frontOf(a), a.page);

  a.hold = null;
  await x.tabs.use(a, () => settle());
  assert.equal(x.tabs.view(a).url, page.url);
});

test('windows of a page: within the limit they stay, and what is too many is closed and counted', async () => {
  const x = lab(2);
  const a = await x.lease('a');
  const make = (): Promise<PageView> =>
    Promise.resolve({ page: { isClosed: () => false } } as unknown as PageView);
  assert.deepEqual([await x.tabs.adopt(a, make), await x.tabs.adopt(a, make)], [true, false]);
  assert.deepEqual([a.opened.length, a.closed], [1, 1]);
  const no = lab();
  const b = await no.lease('b');
  assert.equal(await no.tabs.adopt(b, () => Promise.reject(new Error('it may not stay'))), false);
  assert.deepEqual([no.tabs.all.length, no.leases.size], [1, 1]);
});

test('popup.named: a window has its name before its document is there, and each name is told once', async () => {
  const x = lab();
  const a = await x.lease('a');
  const gate = Promise.withResolvers<PageView>();
  const adopting = x.tabs.adopt(a, () => gate.promise);
  await settle();
  const [id = ''] = x.tabs.windows(a).popups ?? [];
  assert.deepEqual(x.tabs.windows(a), {});
  // Whoever goes there waits for that document, and makes no page beside it.
  const child = x.tabs.get(id, 'a');
  const read = x.tabs.use(child, (page) => Promise.resolve(page));
  await settle();
  const page = { page: { isClosed: () => !x.open.has(page) }, url: 'about:blank' } as unknown as PageView;
  x.open.set(page, child);
  gate.resolve(page);
  assert.deepEqual([await adopting, await read, x.open.size], [true, page, 1]);
});

test('popup.named: a window that is closed before its document is there leaves no page, lease or place', async () => {
  const x = lab();
  const a = await x.lease('a');
  const gate = Promise.withResolvers<PageView>();
  const adopting = x.tabs.adopt(a, () => gate.promise);
  await settle();
  const [id = ''] = a.opened;
  const closing = x.tabs.release(id);
  const page = { page: { isClosed: () => !x.open.has(page) }, url: 'about:blank' } as unknown as PageView;
  x.open.set(page, a);
  gate.resolve(page);
  assert.equal(await adopting, false);
  await closing;
  assert.deepEqual(
    [x.open.size, [...x.leases.keys()], x.tabs.line.held.map((h) => h.id)],
    [0, [a.id], [a.id]],
  );
  assert.deepEqual([x.tabs.windows(a), x.tabs.all], [{}, [a]]);
});

test('line.accounts: one run at a time acts in the session of an account', async () => {
  const x = lab();
  const mine = await x.tabs.line.keepAccount('acc_1', 'a');
  const order: string[] = [];
  const b = x.lease('b', { account: 'acc_1', wait: true }).then(() => order.push('b'));
  const other = await x.lease('b', { account: 'acc_2' });
  await x.lease('a', { account: 'acc_1' }).then((o) => x.tabs.release(o.id));
  await settle();
  assert.deepEqual(order, []);
  await mine.release();
  await b;
  assert.deepEqual(order, ['b']);
  await x.tabs.release(other.id);
  const late = x.tabs.line.keepAccount('acc_1', 'c');
  const refused = assert.rejects(late, codeIs('lease_limit'));
  await x.clock.advance(15 * MINUTE);
  await refused;
});

test('code-stays: a tab with a code that lost its page gets one that is kept to its site before it goes anywhere', async () => {
  const x = lab();
  const o = await x.lease('a');
  await x.tabs.use(o, () => settle());
  assert.deepEqual(x.first, [], 'a tab without one is kept nowhere');
  Object.assign(o, { codeAt: 'https://shop.example.com', address: 'https://shop.example.com/found?code=K1' });
  x.open.clear();
  x.tabs.lostAll();
  await x.tabs.use(o, () => settle());
  assert.deepEqual(x.first, [
    'kept to https://shop.example.com',
    'goes to https://shop.example.com/found?code=K1',
  ]);

  // One that cannot be kept there is closed again, and its address is not opened.
  x.open.clear();
  x.tabs.lostAll();
  x.first.length = 0;
  x.s.loose = true;
  await assert.rejects(
    x.tabs.use(o, () => settle()),
    codeIs('policy_blocked'),
  );
  assert.deepEqual([x.first, x.open.size, o.page], [[], 0, null]);
});
