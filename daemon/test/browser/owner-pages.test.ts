import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { SignInAnswer, SignInCard } from '@xinu/proto';
import { type CardEnd, Challenges } from '../../src/browser/challenges.ts';
import { OwnerPages, type OwnerPagesParts } from '../../src/browser/owner-pages.ts';
import type { Seen, Site } from '../../src/browser/sites.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import { XinuError } from '../../src/errors.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const ACCOUNT = 'acc_01JZ0000000000000000000001';
const SHOP = 'https://shop.example.org';
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The real cards on the real store. The pages of the browser are played. */
function lab(t: TestContext, { hasTalk = true }: { hasTalk?: boolean } = {}) {
  const s = tempStore(t);
  const { clock, store } = s;
  store.tx((x) => {
    x.prepare(
      `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'work', 'site', 'Shop', ?, 'needs_sign_in', 0, 3, 1, 1, '{}', 1)`,
    ).run([ACCOUNT, SHOP]);
  });
  if (hasTalk) s.thread();
  const claimed: Seen[] = [];
  const x = {
    ...{ s, clock, store, claimed, taken: 0, dropped: [] as string[], failures: [] as string[] },
    seen: { account: ACCOUNT, binding: 3, who: null } as Seen,
    site: { account: ACCOUNT, label: 'Shop', origin: SHOP, identity: null, hadSomebody: false } as Site,
    /** While the page is on its way. */
    opens: (() => Promise.resolve()) as (signal: AbortSignal) => Promise<void>,
    pins: (): void => undefined,
  };
  const challenges = new Challenges({
    ...{ clock, store: () => store, unpin: () => undefined, pin: () => x.pins() },
    isOver: () => Promise.resolve(x.seen),
    claim: (_t, seen) => claimed.push(seen) > 0,
  });
  const tabs: OpenTab[] = [];
  const browser = {
    challenges,
    sites: { requireOpen: () => undefined },
    siteFor: () => x.site,
    take({ runId, space, as }: Pick<OpenTab, 'runId' | 'space' | 'as'>) {
      x.taken += 1;
      const tab = { id: s.newId('lse'), runId, space, as, address: '', page: null } as unknown as OpenTab;
      tabs.push(tab);
      return Promise.resolve(tab);
    },
    async bySignIn(tab: OpenTab, site: Site, signal: AbortSignal) {
      await x.opens(signal);
      return challenges.signIn(tab, site);
    },
    drop(tab: OpenTab) {
      x.dropped.push(tab.id);
      challenges.lost(tab.id);
      return Promise.resolve();
    },
  } as unknown as OwnerPagesParts['browser'];
  const pages = new OwnerPages({
    ...{ clock, store: () => store, browser },
    failed: (what) => void x.failures.push(what),
  });
  const card = (id: string) => {
    const row = store.readTx((r) =>
      r.prepare('SELECT thread_id, run_id, state, body FROM cards WHERE id = ?').get([id]),
    );
    return { ...row, body: JSON.parse(String(row?.['body'])) as SignInCard };
  };
  const open = async () => {
    const answer = await pages.open(ACCOUNT);
    assert.equal(answer.status, 'on_page');
    return answer as Required<Pick<SignInAnswer, 'status' | 'card' | 'site' | 'until'>>;
  };
  return Object.assign(x, { pages, challenges, tabs, card, open });
}

void test('owner_pages.one: two devices that ask at once get one page, and its card stands in a talk without a run', async (t) => {
  const x = lab(t);
  const go = Promise.withResolvers<void>();
  x.opens = () => go.promise;
  assert.equal(await x.pages.shown(ACCOUNT), null, 'nobody has asked');
  const [first, second, again] = [x.open(), x.open(), x.pages.shown(ACCOUNT)];
  go.resolve();
  const answer = await first;
  assert.deepEqual([await second, await again, await x.open()], [answer, answer, answer]);
  assert.equal(x.taken, 1);
  const { body, ...row } = x.card(answer.card);
  assert.deepEqual([row.state, row.run_id, typeof row.thread_id], ['open', null, 'string']);
  assert.deepEqual([body.of, body.accountId, body.site], ['site', ACCOUNT, answer.site]);
  assert.deepEqual([answer.site.address, answer.until], [SHOP, answer.site.until]);
  assert.equal(answer.site.asksSame, undefined, 'nobody was there before');

  assert.equal(await x.challenges.look(x.tabs[0]?.id ?? '', { asked: 'owner', isSame: false }), true);
  await turn();
  assert.deepEqual([x.card(answer.card).state, x.dropped], ['resolved', [x.tabs[0]?.id]], 'its page is closed');
  assert.deepEqual([x.claimed, await x.pages.shown(ACCOUNT)], [[x.seen], null]);
});

void test('owner_pages.same: only a site without a name asks, and the last word of the owner goes with what was seen', async (t) => {
  const x = lab(t);
  x.site = { ...x.site, hadSomebody: true };
  const { card, site } = await x.open();
  assert.equal(site.asksSame, true);
  const tab = x.tabs[0]?.id ?? '';
  const { seen } = x;
  const ends: CardEnd['by'][] = [];
  x.challenges.onEnd((_t, e) => {
    ends.push(e.by);
    return null;
  });
  assert.equal(await x.challenges.look(tab, { asked: 'owner', isSame: true }), true);
  assert.deepEqual([x.claimed, ends], [[{ ...seen, isSame: true }], ['owner']]);
  assert.equal(x.card(card).state, 'resolved');

  x.site = { ...x.site, identity: { url: `${SHOP}/me`, selector: '#who' } };
  assert.equal((await x.open()).site.asksSame, undefined, 'code sees who it is');
  await x.challenges.look(x.tabs[1]?.id ?? '', { asked: 'run' });
  assert.deepEqual(x.claimed.at(-1), seen, 'what nobody said is not told');
});

void test('owner_pages.not: a page that does not open leaves no tab and no card, and the owner reads why', async (t) => {
  const none = lab(t, { hasTalk: false });
  await assert.rejects(none.pages.open(ACCOUNT), codeIs('conflict'));
  assert.equal(none.taken, 0, 'nobody could say there that they are done');

  const x = lab(t);
  await assert.rejects(x.pages.open('acc_01JZ0000000000000000000009'), codeIs('not_found'));
  x.opens = () => Promise.reject(new XinuError('tool_failed', 'the site is away'));
  await assert.rejects(x.pages.open(ACCOUNT), codeIs('tool_failed'));
  assert.deepEqual([x.taken, x.dropped.length], [1, 1]);

  x.opens = () => Promise.resolve();
  x.pins = () => {
    throw new XinuError('lease_limit', 'two tabs wait for the owner already', { reason: 'pin_limit' });
  };
  await assert.rejects(
    x.pages.open(ACCOUNT),
    (e: XinuError) => e.code === 'conflict' && e.details?.['reason'] === 'pin_limit',
  );
  x.pins = () => undefined;

  x.opens = (signal) =>
    new Promise((_, no) => {
      signal.addEventListener('abort', () => {
        no(new Error('cut'));
      });
    });
  const late = assert.rejects(x.pages.open(ACCOUNT), codeIs('timeout'));
  await turn();
  await x.clock.advance(90_000);
  await late;
  assert.equal(x.dropped.length, x.taken);
  assert.equal(x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM cards').get())?.['n'], 0);
  x.opens = () => Promise.resolve();
  assert.equal((await x.open()).status, 'on_page', 'and then it does');
  assert.deepEqual(x.failures, []);
});

void test('owner_pages.restart: a card whose page went with the daemon waits for nobody', async (t) => {
  const x = lab(t);
  const { card } = await x.open();
  x.challenges.stop();
  const next = new Challenges({
    ...{ clock: x.clock, store: () => x.store, pin: () => undefined, unpin: () => undefined },
    ...{ isOver: () => Promise.resolve(false), claim: () => true },
  });
  next.begin();
  assert.notEqual(x.card(card).state, 'open');
});
