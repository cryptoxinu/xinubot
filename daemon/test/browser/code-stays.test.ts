import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { BrowserContext, Page } from 'playwright-core';
import { ChromePages, type ChromePagesParts } from '../../src/browser/chrome-pages.ts';
import { contextWithoutWorkers, hasNoWorkers } from '../../src/browser/chrome/no-workers.ts';
import type { BrowserAct } from '../../src/browser/classify.ts';
import { CodeSites } from '../../src/browser/code-sites.ts';
import { browserModule } from '../../src/browser/module.ts';
import { BESIDE_CODE, Guard, STAYS_THERE, isElsewhere, policyFor } from '../../src/browser/page/guard.ts';
import { type Judged, Tab } from '../../src/browser/page/tab.ts';
import type { Browser, Order } from '../../src/browser/service.ts';
import type { OpenTab, PageView } from '../../src/browser/tabs.ts';
import type { Helper } from '../../src/helper/client.ts';
import { browserTool } from '../../src/tools/browser/browser-tool.ts';
import type { VaultUsePort } from '../../src/vault/use/port.ts';
import { putAdList } from '../support/browser-lab.ts';
import { filesWith } from '../support/computer-lab.ts';
import { refusedWith, words } from '../support/core-tools.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';
import { SPACE, webLab } from '../support/web-lab.ts';
import { control, form } from './controls.ts';

// A tab in which a code of the owner was typed: nothing of it leaves for another site, and nothing that is kept holds it.

const SITE = 'https://shop.example.com';
const OTHER = 'https://other.example';
const CODE = 'QUILL-4471-ZX';

interface Place {
  /** A context like the one where somebody is signed in, in which a worker of the site can begin. */
  isOpen?: true;
  /** The workers of the site that are there. */
  there?: object[];
  /** What this Chrome does not know. */
  fails?: string;
  /** Everything that Chrome has open. */
  targets?: object[];
  /** What a document says, piece by piece as Chrome hands it over. Null: that was all. */
  reads?: (n: number, requestId: string) => Piece | null | Promise<Piece | null>;
}
interface Piece {
  data: string;
  base64Encoded: boolean;
}
const FOUND: Piece = { data: '<h1>Found</h1>', base64Encoded: false };
/** A document of these pieces. */
const madeOf =
  (...pieces: Piece[]) =>
  (n: number): Piece | null =>
    pieces[n] ?? null;
const PIECE = 128 * 1024;
const LONG: Piece = { data: 'a'.repeat(PIECE), base64Encoded: false };
/** What Chrome says of the page itself. */
const OWN = { targetId: 'top', type: 'page', browserContextId: 'run' };
/** Where a page stands: nothing that several pages share can begin there, unless the test says otherwise. */
async function placeOf(
  cdp: object,
  { isOpen, there = [], targets = [OWN] }: Place = {},
): Promise<BrowserContext> {
  const asks = {
    send: (method: string) => {
      assert.equal(method, 'Target.getTargets');
      return Promise.resolve({ targetInfos: targets });
    },
    detach: () => Promise.resolve(),
  };
  const made = {
    ...{ newCDPSession: () => Promise.resolve(cdp), serviceWorkers: () => there },
    browser: () => ({ newBrowserCDPSession: () => Promise.resolve(asks) }),
  } as unknown as BrowserContext;
  return isOpen === true
    ? made
    : await contextWithoutWorkers({ newContext: () => Promise.resolve(made) }, {});
}

/** The guard of a page whose Chrome only writes down what it is told. */
async function guarded(why: (url: URL) => string | null = () => null, place: Place = {}) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const hears = new Map<string, (e: unknown) => void>();
  const reads = place.reads ?? madeOf(FOUND);
  /** How many pieces of each document were handed over. */
  const handed = new Map<string, number>();
  const cdp = {
    on: (name: string, does: (e: unknown) => void) => void hears.set(name, does),
    send: async (method: string, params: Record<string, unknown> = {}): Promise<object> => {
      sent.push({ method, params });
      if (method === place.fails) throw new Error('it is not known here');
      if (method === 'Fetch.takeResponseBodyAsStream') {
        handed.set(String(params['requestId']), 0);
        return { stream: params['requestId'] };
      }
      if (method === 'IO.read') {
        const of = String(params['handle']);
        const n = handed.get(of) ?? assert.fail('this was never taken');
        handed.set(of, n + 1);
        const piece = await reads(n, of);
        return { ...(piece ?? { data: '', base64Encoded: false }), eof: piece === null };
      }
      return { frameTree: { frame: { id: 'top' } } };
    },
  };
  const context = await placeOf(cdp, place);
  const page = { context: () => context, on: () => undefined };
  const guard = await Guard.on(page as unknown as Page, { why });
  /** What becomes of something that is about to leave the page, or of an answer that has come. */
  const pauses = (url: string, more: Record<string, unknown> = {}) => {
    sent.length = 0;
    hears.get('Fetch.requestPaused')?.({
      ...{ requestId: 'r1', frameId: 'top', resourceType: 'Fetch', request: { url, method: 'GET' } },
      ...more,
    });
    return sent[0] ?? assert.fail('Chrome was told nothing, so it waits for ever');
  };
  const goes = (url: string, more?: Record<string, unknown>): string => {
    const { method, params } = pauses(url, more);
    return method === 'Fetch.fulfillRequest' ? `stays ${String(params['responseCode'])}` : method.slice(6);
  };
  /** All that Chrome is told of a document that has come. */
  const comes = async (more: Record<string, unknown>) => {
    pauses(`${SITE}/found`, { ...doc(), ...more });
    await settle();
    return [...sent];
  };
  return { guard, sent, pauses, goes, comes };
}
const doc = (frameId = 'top') => ({ resourceType: 'Document', frameId });

test('code-stays: from a page with a code nothing reaches another origin, whatever carries it and however it is spelt', async () => {
  const x = await guarded();
  assert.equal(x.goes(`${OTHER}/pixel?c=${CODE}`), 'continueRequest', 'a page without a code is left alone');
  await x.guard.keepTo(SITE);
  const watched = x.sent.at(-1) ?? assert.fail();
  assert.equal(watched.method, 'Fetch.enable');
  assert.deepEqual((watched.params['patterns'] as object[])[0], { urlPattern: '*' }, 'not all is looked at');

  const spelt = [CODE, Buffer.from(CODE).toString('base64url'), [...CODE].toReversed().join(''), ''];
  const stopped = (): void => {
    for (const code of spelt)
      for (const resourceType of ['Fetch', 'XHR', 'Image', 'Ping', 'Script', 'Stylesheet', 'Font', 'Other'])
        assert.equal(x.goes(`${OTHER}/a?c=${code}`, { resourceType }), 'failRequest', resourceType);
    // The page stays as it is, with all that stands in it.
    assert.equal(x.goes(`${OTHER}/results`, doc()), 'stays 204');
    assert.equal(x.goes(`${OTHER}/frame`, doc('inner')), 'stays 204');
    // One that the own site leads on, and one whose name only looks like that of the site.
    assert.equal(x.goes(`${OTHER}/on`, { redirectedRequestId: 'r0' }), 'failRequest');
    for (const near of [
      'https://www.shop.example.com',
      'http://shop.example.com',
      `${SITE}:8443`,
      `${SITE}.other.example`,
    ])
      assert.equal(x.goes(`${near}/a`), 'failRequest', near);
    assert.equal(x.goes(`${SITE}/search?c=${CODE}`), 'continueRequest');
    assert.equal(x.goes(`${SITE}/search?c=${CODE}`, doc()), 'continueRequest');
    assert.equal(x.goes('data:image/png;base64,AA=='), 'continueRequest');
  };
  stopped();
  // A form that is filled in here and let go again changes nothing of that.
  await x.guard.hold(() => true);
  stopped();
  await x.guard.letGo();
  assert.deepEqual((x.sent.at(-1)?.params['patterns'] as object[])[0], { urlPattern: '*' });
  stopped();
  await assert.rejects(x.guard.keepTo(OTHER), codeIs('policy_blocked'));
  assert.equal(x.guard.bound, SITE);
});

test('code-stays: each later document of the page is told so before its scripts run, as a line that stays open is no request', async () => {
  const x = await guarded();
  await x.guard.keepTo(SITE);
  const { patterns } = (x.sent.at(-1) ?? assert.fail()).params as { patterns: object[] };
  assert.deepEqual(patterns[1], { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' });
  const own = { name: 'Content-Security-Policy', value: "img-src 'self'" };
  const word = { name: 'Content-Security-Policy', value: policyFor(SITE) };
  const packed = [
    ...[
      { name: 'Content-Encoding', value: 'br' },
      { name: 'content-length', value: '9' },
    ],
    { name: 'Set-Cookie', value: 'seen=1' },
  ];
  // Chrome reads no policy out of headers that are changed on an answer which goes on as it came, so it gets a new one.
  assert.deepEqual(await x.comes({ responseStatusCode: 200, responseHeaders: [own, ...packed] }), [
    { method: 'Fetch.takeResponseBodyAsStream', params: { requestId: 'r1' } },
    { method: 'IO.read', params: { handle: 'r1', size: PIECE } },
    { method: 'IO.read', params: { handle: 'r1', size: PIECE } },
    { method: 'IO.close', params: { handle: 'r1' } },
    {
      method: 'Fetch.fulfillRequest',
      params: {
        ...{ requestId: 'r1', responseCode: 200, responseHeaders: [own, word] },
        body: Buffer.from(FOUND.data).toString('base64'),
      },
    },
  ]);
  assert.match(policyFor(SITE), /connect-src https:\/\/shop\.example\.com wss:\/\/shop\.example\.com;/);
  const to = (value: string) => ({ responseHeaders: [{ name: 'Location', value }] });
  for (const answer of [
    { responseStatusCode: 302, ...to('/on') },
    { responseStatusCode: 204 },
    { responseErrorReason: 'Failed' },
  ])
    assert.deepEqual(await x.comes(answer), [
      { method: 'Fetch.continueRequest', params: { requestId: 'r1' } },
    ]);
  // Each of these is shown like any page, so each has to be told too.
  for (const answer of [
    { responseStatusCode: 300, ...to('/on') },
    { responseStatusCode: 302 },
    { responseStatusCode: 302, ...to('') },
    { responseStatusCode: 404 },
  ]) {
    const last = (await x.comes(answer)).at(-1);
    assert.equal(last?.method, 'Fetch.fulfillRequest', JSON.stringify(answer));
    assert.deepEqual((last.params['responseHeaders'] as object[]).at(-1), word, JSON.stringify(answer));
  }
  assert.deepEqual(
    [`${SITE}/a`, 'about:blank', 'data:,a', `${OTHER}/`, 'wss://shop.example.com/', 'no address'].map((a) =>
      isElsewhere(a, SITE),
    ),
    [false, false, false, true, true, true],
  );
});

const SHUTS = ['keepTo', 'keepWithin'] as const;

test('code-stays: a place without workers of a site is made as one, and no other place counts as one', async () => {
  const made: object[] = [];
  const context = { serviceWorkers: () => [] } as unknown as BrowserContext;
  const browser = {
    newContext: (o?: object) => {
      made.push(o ?? {});
      return Promise.resolve(context);
    },
  };
  assert.equal(hasNoWorkers(context), false, 'nobody has said so yet');
  assert.equal(await contextWithoutWorkers(browser, { acceptDownloads: true }), context);
  assert.deepEqual(made, [{ acceptDownloads: true, serviceWorkers: 'block' }]);
  assert.equal(hasNoWorkers(context), true);
});

test('code-stays: where a worker of the site can begin, or one is there, no page is kept, so no code comes and no way is gone', async () => {
  const PLACES: [string, Place][] = [
    ['one can begin', { isOpen: true }],
    ['one is there', { there: [{}] }],
  ];
  for (const [what, place] of PLACES)
    for (const shuts of SHUTS) {
      const x = await guarded(undefined, place);
      x.sent.length = 0;
      await assert.rejects(x.guard[shuts](SITE), codeIs('policy_blocked'), `${shuts}: ${what}`);
      assert.deepEqual([x.sent, x.guard.bound], [[], null], `${shuts}: ${what}`);
    }
});

test('code-stays: Chrome is told to ask no worker of the site for a page that is kept, and one that cannot is not enough', async () => {
  const bypass = 'Network.setBypassServiceWorker';
  for (const shuts of SHUTS) {
    const x = await guarded();
    x.sent.length = 0;
    await x.guard[shuts](SITE);
    assert.deepEqual(
      x.sent.map((s) => s.method),
      ['Network.enable', bypass, 'Fetch.enable'],
      shuts,
    );
    assert.deepEqual(x.sent[1]?.params, { bypass: true });
    const old = await guarded(undefined, { fails: bypass });
    await assert.rejects(old.guard[shuts](SITE), /it is not known here/, shuts);
  }
});

const FAILS = { method: 'Fetch.failRequest', params: { requestId: 'r1', errorReason: 'BlockedByClient' } };
const CLOSES = { method: 'IO.close', params: { handle: 'r1' } };

test('code-stays: a document whose text Chrome does not hand over is not shown, and one that is no text stays as it is', async () => {
  for (const method of ['Fetch.takeResponseBodyAsStream', 'IO.read']) {
    const fails = await guarded(undefined, { fails: method });
    await fails.guard.keepTo(SITE);
    const told = await fails.comes({ responseStatusCode: 200 });
    assert.deepEqual(told.at(-1), FAILS, method);
    assert.equal(told.filter((x) => x.method === 'IO.close').length, method === 'IO.read' ? 1 : 0);
  }
  const bytes = (...all: number[]): Piece => ({
    data: Buffer.from(all).toString('base64'),
    base64Encoded: true,
  });
  const DOCUMENTS: [Piece[], Buffer][] = [
    [[{ data: 'iVBORw0KGgo=', base64Encoded: true }], Buffer.from('iVBORw0KGgo=', 'base64')],
    [[], Buffer.alloc(0)],
    // "né" and "ü": the first piece ends within a letter.
    [[bytes(0x6e, 0xc3), bytes(0xa9), { data: 'ü', base64Encoded: false }], Buffer.from('néü')],
  ];
  for (const [pieces, whole] of DOCUMENTS) {
    const x = await guarded(undefined, { reads: madeOf(...pieces) });
    await x.guard.keepTo(SITE);
    // An answer without this field would go on as it came, and without its policy.
    const body = (await x.comes({ responseStatusCode: 200 })).at(-1)?.params['body'];
    assert.equal(body, whole.toString('base64'));
  }
});

test('code-stays: a document that is too long is not shown, whatever it says of its length, and it is read no further', async () => {
  const x = await guarded(undefined, { reads: (_, id) => (id === 'r1' ? LONG : null) });
  await x.guard.keepTo(SITE);
  const length = (value: string) => [{ name: 'Content-Length', value }];
  // One that says so itself is not even asked for.
  const said = await x.comes({ responseStatusCode: 200, responseHeaders: length(String(400 * 1024 ** 2)) });
  assert.deepEqual(said, [FAILS]);
  // One without an end: it says nothing of that, or the length of what was packed.
  const packed = [...length('900'), { name: 'Content-Encoding', value: 'br' }];
  for (const responseHeaders of [[], length('no number'), packed]) {
    const told = await x.comes({ responseStatusCode: 200, responseHeaders });
    assert.equal(told.filter((s) => s.method === 'IO.read').length, (16 * 1024 ** 2) / PIECE);
    // The stream is closed before Chrome is told what becomes of the answer.
    assert.deepEqual(told.slice(-2), [CLOSES, FAILS]);
  }
  // Nothing of them is held any more, so the next one is shown.
  const next = await x.comes({ requestId: 'r2', responseStatusCode: 200 });
  assert.equal(next.at(-1)?.method, 'Fetch.fulfillRequest');
});

test('code-stays: the documents of one page share what may be held, so many at once are no way around it', async () => {
  const goesOn = Promise.withResolvers<null>();
  const x = await guarded(undefined, {
    reads: (n, id) => (n < (id === 'first' ? 100 : 40) ? LONG : id === 'first' ? goesOn.promise : null),
  });
  await x.guard.keepTo(SITE);
  const last = async (requestId: string) => (await x.comes({ requestId, responseStatusCode: 200 })).at(-1);
  assert.equal((await last('first'))?.method, 'IO.read', 'it is not whole yet');
  const refused = { requestId: 'second', errorReason: 'BlockedByClient' };
  assert.deepEqual(await last('second'), { method: 'Fetch.failRequest', params: refused });
  goesOn.resolve(null);
  await settle();
  const first = x.sent.at(-1);
  assert.deepEqual([first?.method, first?.params['requestId']], ['Fetch.fulfillRequest', 'first']);
  assert.equal((await last('third'))?.method, 'Fetch.fulfillRequest');
});

test('code-stays: a file goes nowhere and is not read, and what only looks like one is told like any document', async () => {
  const x = await guarded();
  await x.guard.keepTo(SITE);
  const comes = (...values: string[]) =>
    x.comes({
      responseStatusCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html' },
        ...values.map((value) => ({ name: 'content-Disposition', value })),
      ],
    });
  // Chrome saves each of these, a way that it does not know as well.
  for (const value of [
    'attachment',
    'attachment; filename="a.html"',
    ' ATTACHMENT ;x=1',
    'form-data; name=a',
  ])
    assert.deepEqual(
      await comes(value),
      [{ method: 'Fetch.fulfillRequest', params: { requestId: 'r1', responseCode: 204 } }],
      value,
    );
  // And it shows each of these.
  for (const values of [
    ...[['inline'], ['Inline; filename="attachment"'], ['filename=attachment'], ['; attachment'], ['']],
    ...[['"attachment"'], ['inline', 'attachment'], ['attachment', 'inline']],
  ]) {
    const { method, params } = (await comes(...values)).at(-1) ?? assert.fail();
    assert.deepEqual([method, params['responseCode']], ['Fetch.fulfillRequest', 200], values.join());
    assert.deepEqual(
      (params['responseHeaders'] as object[]).at(-1),
      { name: 'Content-Security-Policy', value: policyFor(SITE) },
      values.join(),
    );
  }
});

/** A page with these parts beside itself, each by the origin that it says it has. */
async function partedAt(place: Place, ...parts: string[]) {
  const did: string[] = [];
  const hears = new Map<string, (e: unknown) => void>();
  const partOf = (its: string) => ({
    isDetached: () => did.includes(`removed ${its}`),
    evaluate: (_: unknown, policy: string) => {
      assert.equal(policy, policyFor(SITE));
      did.push(`told ${its}`);
      return Promise.resolve(its);
    },
    frameElement: () => Promise.resolve({ evaluate: () => Promise.resolve(void did.push(`removed ${its}`)) }),
  });
  const main = partOf(SITE);
  const workers: object[] = [];
  workers.push({
    evaluate: () => {
      did.push('worker ended');
      workers.length = 0;
      return Promise.resolve();
    },
  });
  const cdp = {
    on: () => undefined,
    send: (method: string) => {
      if (method === 'Fetch.enable') did.push('guarded');
      return Promise.resolve({ frameTree: { frame: { id: 'top' } } });
    },
  };
  const context = await placeOf(cdp, place);
  const page = {
    context: () => context,
    on: (name: string, does: (e: unknown) => void) => void hears.set(name, does),
    ...{ url: () => `${SITE}/`, mainFrame: () => main, frames: () => [main, ...parts.map(partOf)] },
    ...{ workers: () => [...workers], close: () => Promise.resolve(void did.push('closed')) },
  };
  const tab = await Tab.on(
    page as unknown as Page,
    { clock: new FakeClock(), rules: { why: () => null } } as unknown as Parameters<typeof Tab.on>[1],
  );
  did.length = 0;
  const line = (url: string) => hears.get('websocket')?.({ url: () => url, on: () => undefined });
  return { tab, did, line };
}
const parted = (...parts: string[]) => partedAt({}, ...parts);

test('code-stays: while a worker that pages share is at work beside the page, it is not kept and gets nothing', async () => {
  const shared = (more: object) => ({ targetId: 'w1', type: 'shared_worker', ...more });
  const REFUSED: [string, object[]][] = [
    ['one in this run', [OWN, shared({ browserContextId: 'run' })]],
    ['one of which nobody says where it is', [OWN, shared({})]],
    ['a page that Chrome does not name', []],
  ];
  for (const [what, targets] of REFUSED)
    for (const shuts of SHUTS) {
      const x = await partedAt({ targets });
      await assert.rejects(x.tab[shuts](SITE), codeIs('policy_blocked'), `${shuts}: ${what}`);
      assert.equal(x.tab.keptTo, null, what);
      assert.equal(x.did.at(-1), 'worker ended', 'it was asked before all of the page had its policy');
    }
  const beside = await partedAt({ targets: [OWN, shared({ browserContextId: 'another run' })] });
  await beside.tab.keepTo(SITE);
  assert.equal(beside.tab.keptTo, SITE);
});

test('code-alone: Chrome names every other page of the run, and where it cannot say nothing counts as alone', async () => {
  const page = (targetId: string, more: object = { browserContextId: 'run' }) => ({
    ...{ targetId, type: 'page' },
    ...more,
  });
  const targets = [
    ...[OWN, page('window'), page('elsewhere', { browserContextId: 'another run' }), page('unsaid', {})],
    { targetId: 'part', type: 'iframe', browserContextId: 'run' },
  ];
  const x = await partedAt({ targets });
  assert.deepEqual([x.tab.name, await x.tab.others()], ['top', ['window', 'unsaid']]);
  const unnamed = await partedAt({ targets: [page('window')] });
  await assert.rejects(unnamed.tab.others(), codeIs('policy_blocked'));
});

test('code-stays: parts of another site leave the page before the code comes, as do workers, and no line stays open', async () => {
  const x = await parted(SITE, OTHER, 'null');
  assert.deepEqual([x.tab.refuseWindow(), x.tab.keptTo], [false, null]);
  x.line('wss://shop.example.com/live');
  await x.tab.keepTo(SITE);
  assert.equal(x.did[0], 'guarded', 'the guard comes first');
  assert.equal(x.tab.keptTo, SITE);
  assert.deepEqual(x.did.slice(1), [
    ...[`told ${SITE}`, `told ${SITE}`, `told ${OTHER}`, `removed ${OTHER}`, 'told null', 'removed null'],
    'worker ended',
  ]);
  assert.equal(x.tab.refuseWindow(), true, 'another window would be watched by nobody');
  x.line('wss://other.example/live');
  assert.equal(x.did.at(-1), 'closed');

  const talks = await parted();
  talks.line('wss://other.example/live');
  await assert.rejects(talks.tab.keepTo(SITE), codeIs('policy_blocked'));
  assert.equal(talks.tab.keptTo, null, 'it counts as kept, and a part of it goes on');
});

type Fields = { label: string; value: string | null; isFilled: boolean }[];
/** A control of the page, inside a form of its own site unless the test says otherwise. */
const judged = (
  o: { origin?: string; to?: string; url?: string; name?: string; fields?: Fields } = {},
): Judged =>
  ({
    ...{ class: 'write', reason: '', origin: o.origin ?? SITE, url: o.url ?? null },
    ...{ line: { role: 'button', name: o.name ?? 'Send' } },
    facts: control(o.name ?? 'Send', { form: form({ actionOrigin: o.to ?? SITE }) }),
    raw: { form: { fields: o.fields ?? [], hidden: [] } },
  }) as unknown as Judged;

type Played = ReturnType<typeof stateOf>;
const stateOf = (url: string) => ({
  ...{ now: judged(), keeps: true, url, title: 'Tents', outline: '' },
  ...{ keptTo: null as string | null, name: `page at ${url}` },
  /** What Chrome has beside the page, and when the page is gone once it is closed. */
  ...{ others: [] as string[], gone: Promise.resolve() },
  /** What the page opens while it is being kept. */
  opens: [] as string[],
});
/** A page that only writes down what is done in it. */
function played(state: Played, log: string[]): PageView {
  const notes = <T>(what: string, value: T): Promise<T> => {
    log.push(what);
    return Promise.resolve(value);
  };
  return {
    page: { isClosed: () => false, close: () => state.gone, bringToFront: () => Promise.resolve() },
    get url() {
      return state.url;
    },
    get origin() {
      return new URL(state.url).origin;
    },
    get keptTo() {
      return state.keptTo;
    },
    ...{ challenge: null, mayAsk: false, frameUrls: [], name: state.name },
    others: () => Promise.resolve([...state.others]),
    title: () => Promise.resolve(state.title),
    judged: () => state.now,
    judgedNow: () => Promise.resolve(state.now),
    keepTo: (origin: string) => {
      log.push(`kept to ${origin}`);
      state.others.push(...state.opens);
      if (!state.keeps) return Promise.reject(new Error('it goes on'));
      state.keptTo = origin;
      return Promise.resolve();
    },
    keepWithin: (origin: string) => {
      log.push(`kept within ${origin}`);
      state.others.push(...state.opens);
      return state.keeps ? Promise.resolve() : Promise.reject(new Error('it goes on'));
    },
    letOut: () => notes('let out', undefined),
    act: async (_: string, act: BrowserAct, __: string[], again: () => Promise<void>) => {
      await again();
      return notes(act.kind, { outcome: 'done' });
    },
    open: (url: string) => {
      state.url = url;
      return notes(`opens ${url}`, undefined);
    },
    letGo: () => Promise.resolve(),
    asksForPassword: () => Promise.resolve(false),
    snapshot: () =>
      Promise.resolve({
        ...{ snapshotId: 'snp_2', url: state.url, title: state.title },
        ...{ outline: state.outline, truncated: false },
      }),
    picture: () => notes('picture', Buffer.from('a picture')),
    print: () => notes('print', { bytes: Buffer.from('a page'), mediaType: 'image/png' }),
  } as unknown as PageView;
}

/** The real browser of the daemon with a played page, and Xinu Host as far as it takes a code out of texts. */
async function lab(t: TestContext) {
  const host = { answers: true };
  const vault: VaultUsePort = {
    isOpen: () => true,
    uses: () => undefined,
    giver: () => assert.fail('nothing is given out here'),
    fill: (text) => text,
    isRead: () => false,
    isUse: () => false,
    beforeCard: () => Promise.resolve(),
    shown: () => null,
    allowed: () => undefined,
    holds: () => true,
    scrub: (_, content) =>
      Promise.resolve(
        host.answers
          ? content.map((b) =>
              b.type === 'text' ? { ...b, text: b.text.replaceAll(CODE, '[vault: Shop code]') } : b,
            )
          : [{ type: 'text' as const, text: '[held back]' }],
      ),
  };
  const x = await webLab(t, {
    wire: (h) => {
      h.provide('helper', { call: () => Promise.resolve(null) } as unknown as Helper);
      h.provide('vaultUse', vault);
    },
    more: (root, web) => {
      putAdList(root, []);
      return [browserModule({ folder: root, ca: web.ca, app: () => '/no/Chrome.app' })];
    },
  });
  const browser = x.p.port('browser') as Browser;
  const w = await x.p.atWork();
  await browser.begin();
  browser.ads.load();
  const about = { runId: w.run.id, space: SPACE, as: 'public', chrome: SPACE } as const;
  const tabAt = async (url: string) => {
    const o: OpenTab = await browser.tabs.lease(about, { wait: false, signal: new AbortController().signal });
    const [log, state] = [[] as string[], stateOf(url)];
    o.page = played(state, log);
    return { o, log, state };
  };
  const { o, log, state } = await tabAt(`${SITE}/tents`);
  const carries = (act: BrowserAct, more: Partial<Order> = {}) =>
    browser.carry(o, { id: 'snp_1', act, check: () => void log.push('looks'), ...more });
  /** As the sink of the vault does it. */
  const gives = () => carries({ kind: 'type', ref: 'e1', text: CODE, replace: true }, { only: SITE });
  const does = (args: JsonObject) => x.call(w, 'browser', { tab: o.id, ...args });
  const presses = () => does({ op: 'act', snapshotId: 'snp_1', action: { kind: 'click', ref: 'e2' } });
  return { x, w, browser, o, log, state, host, tabAt, carries, gives, does, presses };
}
const press: BrowserAct = { kind: 'click', ref: 'e2' };

test('code-stays: the tab is kept to the site before the first letter, and a page that cannot be kept gets none', async (t) => {
  const d = await lab(t);
  d.state.keeps = false;
  await assert.rejects(d.gives());
  assert.deepEqual(d.log.splice(0), ['looks', `kept to ${SITE}`], 'it was typed all the same');
  d.state.keeps = true;
  await d.gives();
  assert.deepEqual(d.log.splice(0), ['looks', `kept to ${SITE}`, 'looks', 'type']);
  assert.equal(d.o.codeAt, SITE);
  await d.w.end();
});

test('code-stays: a field or a form that leads to another site gets no code', async (t) => {
  const d = await lab(t);
  for (const now of [judged({ to: OTHER }), judged({ origin: OTHER }), judged({ url: `${OTHER}/a` })]) {
    d.state.now = now;
    await assert.rejects(d.gives(), codeIs('policy_blocked'));
  }
  // The field stands in a part of the right site, and the page around it is of somebody else.
  [d.state.now, d.state.url] = [judged(), `${OTHER}/around`];
  await assert.rejects(d.gives(), codeIs('policy_blocked'));
  assert.deepEqual([d.log, d.o.codeAt], [[], null]);
  await d.w.end();
});

test('code-stays: with a code in the tab a search is sent to its own site alone, and no other address is opened there', async (t) => {
  const d = await lab(t);
  d.state.now = judged({ to: OTHER });
  await d.carries(press);
  assert.deepEqual(d.log.splice(0), ['looks', 'looks', 'click'], 'a tab without a code is left alone');
  d.state.now = judged();
  await d.gives();
  d.log.length = 0;
  for (const now of [judged({ to: OTHER }), judged({ url: `${OTHER}/a` })]) {
    d.state.now = now;
    await assert.rejects(d.carries(press), codeIs('policy_blocked'));
    await assert.rejects(d.browser.fetch(d.o, { id: 'snp_1', act: press, check: () => undefined }));
  }
  await assert.rejects(d.browser.visit(d.o, `${OTHER}/`), codeIs('policy_blocked'));
  assert.deepEqual(d.log, [], 'something was pressed or opened');
  d.state.now = judged();
  await d.carries(press);
  await d.browser.visit(d.o, `${SITE}/again`);
  assert.deepEqual(d.log, ['looks', 'looks', 'click', `opens ${SITE}/again`]);
  await d.w.end();
});

test('code-unseen: no picture is made of a tab with a code, and that is said before one is taken', async (t) => {
  const d = await lab(t);
  await d.browser.shoot(d.o);
  assert.deepEqual(d.log.splice(0), ['picture'], 'a tab without a code has its picture');
  await d.gives();
  d.log.length = 0;
  refusedWith(await d.does({ op: 'screenshot' }), 'policy_blocked', /no picture/);
  await assert.rejects(d.browser.shoot(d.o), codeIs('policy_blocked'));
  await assert.rejects(d.browser.capture(d.browser.tabs.view(d.o)), codeIs('policy_blocked'));
  assert.deepEqual(d.log, []);
  await d.w.end();
});

test('code-unseen: what is frozen, asked and kept of a later act holds no code, and the act is still the one that was allowed', async (t) => {
  const d = await lab(t);
  await d.gives();
  // What the site makes of the search: the code stands in the address, in the title, in a name and in a field.
  Object.assign(d.state, {
    ...{ url: `${SITE}/found?code=${CODE}`, title: `Rates for ${CODE}`, outline: `text: Rate ${CODE}` },
    now: judged({
      ...{ name: `Ask for the rate of ${CODE}` },
      fields: [{ label: 'Company code', value: CODE, isFilled: true }],
    }),
  });
  assert.doesNotMatch(words(await d.does({ op: 'snapshot' })), new RegExp(CODE));
  d.log.length = 0;
  const asked = await d.presses();
  const action = d.x.actionOf(asked);
  assert.deepEqual(d.log, [], 'it was pressed before the owner had said anything');
  assert.match(JSON.stringify(action.target), /\[vault: Shop code\]/);
  const parts: Uint8Array[] = [];
  for await (const part of d.x.p.port('blobs').open(action.payloadBlob)) parts.push(part);
  const payload = Buffer.concat(parts).toString();
  assert.match(payload, /^Page: https:\/\/shop\.example\.com\/found\?code=\[vault: Shop code\]$/m);
  assert.match(payload, /“Company code”: “\[vault: Shop code\]”/);

  const done = await d.x.answer(d.w, asked);
  assert.notEqual(done.isError, true, words(done));
  assert.deepEqual(d.log, ['click']);
  for (const text of [payload, JSON.stringify(action), words(asked), words(done)])
    assert.ok(!text.includes(CODE), text);
  await d.w.end();
  assert.deepEqual(filesWith(d.x.p.f.dir.root, CODE), [], 'it stands in a file of the data folder');
});

test('code-unseen: while Xinu Host cannot look for the code nothing of the page is frozen, and nothing is pressed', async (t) => {
  const d = await lab(t);
  await d.gives();
  d.log.length = 0;
  d.state.now = judged({ fields: [{ label: 'Company code', value: CODE, isFilled: true }] });
  d.host.answers = false;
  const said = await d.presses();
  assert.equal(said.isError, true);
  const rows = d.x.p.read((r) => r.prepare('SELECT id FROM actions WHERE step_id = ?').all([said.stepId]));
  assert.deepEqual([d.log, rows], [[], []]);
  await d.w.end();
});

test('code-unseen: where a control leads and what is typed beside it are written down without the code too', async () => {
  const at = `${SITE}/found?code=${CODE}`;
  const asked: string[] = [];
  const tab = { id: 'tab_1', as: 'public', address: at, codeAt: SITE as string | null };
  const tool = browserTool({
    browser: {
      tabs: { get: () => tab },
      judge: () => Promise.resolve(judged({ name: `More at ${CODE}`, url: `${SITE}/more?code=${CODE}` })),
    },
    withoutVault: (_: string, texts: string[]) =>
      Promise.resolve(texts.map((text) => text.replaceAll(CODE, '[vault: Shop code]'))),
    addresses: () => ({
      facts: (_: string, url: string) => Promise.resolve(void asked.push(url)).then(() => ({ url })),
    }),
  } as never);
  const args = { tab: 'tab_1', snapshotId: 'snp_1', action: { kind: 'click', ref: 'e2' } };
  const stated = async (): Promise<string> => {
    const facts =
      (await tool.facts?.('act', args, { runId: 'run_1', threadId: 'thr_1' } as never)) ?? assert.fail();
    return `${JSON.stringify({ ...facts, payload: '' })}\n${Buffer.from(facts.payload).toString()}`;
  };
  const said = await stated();
  assert.ok(!said.includes(CODE), said);
  assert.deepEqual(asked, [`${SITE}/more?code=[vault: Shop code]`]);
  assert.match(said, /^Leads to: https:\/\/shop\.example\.com\/more\?code=\[vault: Shop code\]$/m);
  // Without a code in the tab the owner reads the page as it is.
  tab.codeAt = null;
  assert.ok((await stated()).includes(`Page: ${at}`));
});

test('code-alone: no code is typed while another tab could take it along, and a later one there is kept to the site first', async (t) => {
  const d = await lab(t);
  const near = await d.tabAt(`${SITE}/help`);
  await assert.rejects(d.gives(), codeIs('policy_blocked'));
  assert.deepEqual([d.log.splice(0), d.o.codeAt], [['looks'], null], 'it was typed all the same');
  assert.throws(
    () => d.browser.requireAlone(d.o, SITE),
    codeIs('policy_blocked'),
    'the owner was asked for it',
  );

  await d.browser.drop(near.o);
  await d.gives();
  assert.equal(d.log.at(-1), 'type');
  const later = await d.tabAt(`${OTHER}/`);
  await d.browser.visit(later.o, `${SITE}/again`);
  assert.deepEqual(later.log, [`kept to ${SITE}`, `opens ${SITE}/again`]);
  await assert.rejects(d.browser.visit(later.o, `${OTHER}/`), codeIs('policy_blocked'));
  // One that cannot be kept there does not open it.
  const loose = await d.tabAt(`${OTHER}/`);
  loose.state.keeps = false;
  await assert.rejects(d.browser.visit(loose.o, `${SITE}/again`));
  assert.deepEqual(loose.log, [`kept to ${SITE}`]);
  await d.w.end();
});

test('code-alone: a page of another site can have asked for this one already, so beside it no code is typed and no way begins', async (t) => {
  const d = await lab(t);
  const near = await d.tabAt(`${OTHER}/`);
  // It was let go when nothing spoke against it, and its answer comes as soon as something is put in here.
  const isBeside = d.browser.isAloneAt(d.o, SITE);
  const goes = async (): Promise<void> => {
    near.state.url = `${SITE}/late`;
    await d.carries({ kind: 'type', ref: 'e1', text: 'Lisbon', replace: true });
  };
  const way = await d.browser.within(d.o, SITE, goes).then(
    () => 'gone',
    (e: unknown) => codeIs('policy_blocked')(e),
  );
  assert.deepEqual([isBeside, way, near.state.url, d.log], [false, true, `${OTHER}/`, []], 'it was begun');
  const code = await d.gives().then(
    () => 'typed',
    (e: unknown) => codeIs('policy_blocked')(e),
  );
  assert.deepEqual([code, d.log.includes('type'), d.o.codeAt], [true, false, null]);
  await d.w.end();
});

test('code-alone: a page that only Chrome knows of stops a code and a way as well, and one that is kept there does not', async (t) => {
  const d = await lab(t);
  const near = await d.tabAt(`${SITE}/help`);
  near.state.keptTo = SITE;
  const goes = (): Promise<void> => Promise.resolve(void d.log.push('goes'));
  d.state.others = [near.state.name];
  await d.browser.within(d.o, SITE, goes);
  assert.ok(d.log.splice(0).includes('goes'), 'it has not begun beside a page that is kept there');

  d.state.others = [near.state.name, 'a window that has just come'];
  const isRefused = (work: Promise<unknown>): Promise<boolean> =>
    work.then(
      () => false,
      (e: unknown) => codeIs('policy_blocked')(e),
    );
  assert.equal(await isRefused(d.browser.within(d.o, SITE, goes)), true, 'the way was begun');
  assert.equal(await isRefused(d.gives()), true, 'the code was typed');
  assert.deepEqual(
    d.log.filter((x) => x === 'goes' || x === 'type'),
    [],
  );
  d.state.others = [near.state.name];
  await d.gives();
  assert.equal(d.log.at(-1), 'type');
  await d.w.end();
});

test('code-alone: a window that the page opens while it is being kept is seen before anything is put in', async (t) => {
  const d = await lab(t);
  d.state.opens = ['a window'];
  const put = async (work: Promise<unknown>): Promise<string[]> => {
    await work.catch((e: unknown) => assert.ok(codeIs('policy_blocked')(e), String(e)));
    return d.log.splice(0).filter((x) => x === 'goes' || x === 'type');
  };
  const goes = (): Promise<void> => Promise.resolve(void d.log.push('goes'));
  assert.deepEqual(await put(d.browser.within(d.o, SITE, goes)), [], 'the way was begun');
  d.state.others = [];
  assert.deepEqual(await put(d.gives()), [], 'the code was typed');
  [d.state.others, d.state.opens] = [[], []];
  assert.deepEqual(await put(d.gives()), ['type']);
  await d.w.end();
});

test('code-alone: from when a code is to come the page opens no window, also before the page is kept', async () => {
  const hears = new Map<string, (e: unknown) => void>();
  const [answers, adopted, closed] = [[] as string[], [] as string[], [] as string[]];
  const window = { targetId: 'window', type: 'page', browserContextId: 'run', openerId: 'top' };
  const browser = {
    on: (name: string, does: (e: unknown) => void) => void hears.set(name, does),
    send: (method: string) => {
      if (/^Fetch\.(continue|fail)Request$/.test(method)) answers.push(method.slice(6));
      return Promise.resolve({ targetInfos: [OWN, window] });
    },
  };
  const sessionOf = (targetInfo: { targetId: string }) => ({
    ...{ on: () => undefined, detach: () => Promise.resolve() },
    send: () => Promise.resolve({ frameTree: { frame: { id: targetInfo.targetId } }, targetInfo }),
  });
  const page = new EventEmitter();
  const context = Object.assign(new EventEmitter(), {
    newPage: () => Promise.resolve(page),
    newCDPSession: (of: unknown) => Promise.resolve(sessionOf(of === page ? OWN : window)),
  });
  Object.assign(page, { context: () => context, isClosed: () => false });
  const chrome = {
    whileOpen: (work: Promise<unknown>) => work,
    publicFor: () => Promise.resolve(context),
    profile: { browser: () => ({ newBrowserCDPSession: () => Promise.resolve(browser) }) },
  };
  const pages = new ChromePages({
    ...{ clock: new FakeClock(), chromeOf: () => SPACE, why: () => null, born: () => undefined },
    running: { chrome, need: () => Promise.resolve(chrome) },
    adopt: (from: OpenTab) => Promise.resolve(adopted.push(from.id) > 0),
  } as unknown as ChromePagesParts);
  const o = {
    ...{ id: 'tab_1', runId: 'run_1', as: 'public', hold: null, page: null as PageView | null },
    ...{ within: null, codeAt: null as string | null },
  };
  o.page = await pages.make(o as unknown as OpenTab, () => true);
  /** What becomes of the address of a window, and of the window itself. */
  const opens = async (): Promise<string[]> => {
    const its = { requestId: 'r1', frameId: 'window', request: { url: `${SITE}/window` } };
    hears.get('Fetch.requestPaused')?.(its);
    const made = Object.assign(new EventEmitter(), {
      ...{ context: () => context, opener: () => Promise.resolve(page), isClosed: () => false },
      close: () => Promise.resolve(void closed.push('closed')),
    });
    context.emit('page', made);
    await settle();
    return [answers, adopted, closed].flatMap((all) => all.splice(0));
  };
  assert.deepEqual(await opens(), ['continueRequest', 'tab_1'], 'a tab without a code is left alone');
  o.codeAt = SITE;
  assert.deepEqual([o.page.keptTo, o.page.refuseWindow()], [null, false], 'the page is kept already');
  assert.deepEqual(await opens(), ['failRequest', 'closed']);
});

test('code-alone: the page of a tab that was just closed is waited for until it is gone', async (t) => {
  const d = await lab(t);
  const near = await d.tabAt(`${OTHER}/`);
  const gone = Promise.withResolvers<void>();
  near.state.gone = gone.promise;
  d.state.others = [near.state.name];
  const dropped = d.browser.drop(near.o);
  const way = d.browser
    .within(d.o, SITE, () => Promise.resolve(void d.log.push('goes')))
    .then(
      () => 'gone',
      () => 'refused',
    );
  await new Promise((done) => setImmediate(done));
  assert.equal(d.log.length, 0, 'it did not wait');
  d.state.others = [];
  gone.resolve();
  await dropped;
  assert.equal(await way, 'gone');
  assert.ok(d.log.includes('goes'));
  await d.w.end();
});

test('code-alone: what shares cookies, storage or an opener with the tab counts, and nothing else does', () => {
  let n = 0;
  type View = { url: string; frameUrls?: string[]; keptTo?: string | null };
  const view = (v: View) => ({ frameUrls: [], keptTo: null, ...v });
  const tab = (v: View | null, more: object = {}): OpenTab => {
    n += 1;
    return {
      ...{ id: `tab_${n}`, group: `tab_${n}`, runId: 'run_1', as: 'public', chrome: SPACE, codeAt: null },
      within: null,
      ...{ page: v === null ? null : view(v), above: [], ...more },
    } as unknown as OpenTab;
  };
  const own = tab({ url: `${SITE}/tents` });
  const isRefused = (...others: OpenTab[]): boolean => {
    try {
      new CodeSites(() => [own, ...others]).requireAlone(own, SITE);
      return false;
    } catch (e) {
      assert.ok(codeIs('policy_blocked')(e), String(e));
      return true;
    }
  };
  const at = { url: `${SITE}/help` };
  const TAKES: [string, OpenTab][] = [
    ['the same site', tab(at)],
    ['another host of the site', tab({ url: 'https://help.shop.example.com/' })],
    ['a part of the site in another page', tab({ url: `${OTHER}/`, frameUrls: [`${SITE}/part`] })],
    ['a page that the site has made for itself', tab({ url: `blob:${SITE}/1` })],
    ['another site', tab({ url: `${OTHER}/` })],
    ['the page that opened it, which comes anew', tab(null, { group: own.group })],
    ['a window over a kept page', tab({ ...at, keptTo: SITE }, { above: [view(at)] })],
  ];
  for (const [what, other] of TAKES) assert.equal(isRefused(other), true, what);
  const FREE: [string, OpenTab][] = [
    ['the same site in another run', tab(at, { runId: 'run_2' })],
    ['the same site with an account', tab(at, { as: { account: 'acc_1' }, chrome: 'work/acc_1' })],
    ['one that is kept to its site as well', tab({ ...at, keptTo: SITE })],
    ['one without a page', tab(null)],
  ];
  for (const [what, other] of FREE) assert.equal(isRefused(other), false, what);

  // After the code: where a tab that is kept nowhere does not come by any link, script or redirect.
  const there = [own, tab({ url: `${OTHER}/` }), tab(at, { runId: 'run_2' })];
  const [, beside, elsewhere] = there;
  assert.ok(beside && elsewhere);
  const codes = new CodeSites(() => there);
  assert.equal(codes.why(beside, new URL(SITE)), null);
  codes.add(own, SITE);
  own.codeAt = SITE;
  const why = (o: OpenTab, url: string): string | null => codes.why(o, new URL(url));
  assert.deepEqual([why(own, `${SITE}/a`), why(own, `${OTHER}/a`)], [null, STAYS_THERE]);
  for (const url of [`${SITE}/a`, 'https://help.shop.example.com/a'])
    assert.equal(why(beside, url), BESIDE_CODE);
  assert.deepEqual([why(beside, `${OTHER}/a`), why(elsewhere, `${SITE}/a`)], [null, null]);
  // What the site keeps is there for as long as the run goes on, or one of its tabs is open.
  there.shift();
  codes.tidy();
  assert.equal(why(beside, `${SITE}/a`), BESIDE_CODE);
  codes.over('run_1');
  assert.equal(why(beside, `${SITE}/a`), BESIDE_CODE, 'a tab of it is still open');
  there.shift();
  codes.tidy();
  assert.equal(why(beside, `${SITE}/a`), null);
});

test('code-unseen: no file is taken from a tab with a code, and that is said before anything is asked for', async (t) => {
  const d = await lab(t);
  await d.gives();
  d.log.length = 0;
  // Whoever comes this far would wait for a file that this page never sends.
  const check = (): void => {
    d.log.push('looks');
    throw new Error('the file was asked for');
  };
  await assert.rejects(d.browser.fetch(d.o, { id: 'snp_1', act: press, check }), codeIs('policy_blocked'));
  assert.deepEqual(d.log, [], 'the file was on its way');
  const said = await d.does({ op: 'download', snapshotId: 'snp_1', ref: 'e2' });
  refusedWith(said, 'policy_blocked', /no file/);
  assert.deepEqual(d.log, []);
  await d.w.end();
});

test('learned.within: while code goes a learned way the tab opens no other origin, and afterwards it may again', async (t) => {
  const d = await lab(t);
  await d.browser.within(d.o, SITE, async () => {
    for (const url of [`${OTHER}/`, 'https://www.shop.example.com/'])
      await assert.rejects(d.browser.visit(d.o, url), codeIs('policy_blocked'), url);
    await d.browser.visit(d.o, `${SITE}/again`);
  });
  const shut = `kept within ${SITE}`;
  assert.deepEqual(d.log.splice(0), [shut, shut, `opens ${SITE}/again`, 'let out']);
  await assert.rejects(d.browser.within(d.o, SITE, () => Promise.reject(new Error('the way is gone'))));
  await d.browser.visit(d.o, `${OTHER}/`);
  assert.deepEqual(
    d.log.splice(0),
    [shut, 'let out', `opens ${OTHER}/`],
    'it stays shut after a way that failed',
  );
  // A page that something of another site can still hear is filled in by nobody.
  d.state.keeps = false;
  const goes = (): Promise<void> => Promise.resolve(void d.log.push('goes'));
  await assert.rejects(d.browser.within(d.o, SITE, goes));
  assert.deepEqual(d.log, [shut, 'let out']);
  await d.w.end();
});

test('learned.within: where somebody is signed in code goes no learned way, and the page is not touched', async (t) => {
  const d = await lab(t);
  const own = { ...d.o, as: { account: 'acc_1' } };
  let isGone = false;
  const goes = (): Promise<void> => Promise.resolve(void (isGone = true));
  await assert.rejects(d.browser.within(own, SITE, goes), codeIs('policy_blocked'));
  assert.deepEqual([isGone, d.log, own.within], [false, [], null]);
  await d.w.end();
});

test('learned.peers: code goes no way beside another page of the site, and while it goes one no other tab opens there', async (t) => {
  const d = await lab(t);
  const near = await d.tabAt(`${SITE}/help`);
  const goes = (): Promise<void> => Promise.resolve(void d.log.push('goes'));
  assert.equal(d.browser.isAloneAt(d.o, SITE), false);
  await assert.rejects(d.browser.within(d.o, SITE, goes), codeIs('policy_blocked'));
  assert.deepEqual([d.log, d.o.within], [[], null], 'the way was begun');

  await d.browser.drop(near.o);
  assert.equal(d.browser.isAloneAt(d.o, SITE), true);
  const later = await d.browser.within(d.o, SITE, async () => {
    const other = await d.tabAt(`${OTHER}/`);
    for (const url of [`${SITE}/help`, 'https://help.shop.example.com/'])
      await assert.rejects(d.browser.visit(other.o, url), codeIs('policy_blocked'), url);
    await d.browser.visit(other.o, `${OTHER}/more`);
    await d.carries(press);
    // However it came there, nothing more is put in beside it.
    other.state.url = `${SITE}/late`;
    await assert.rejects(d.carries(press), codeIs('policy_blocked'));
    return other;
  });
  assert.equal(d.log.filter((x) => x === 'click').length, 1, 'it was pressed beside the other page');
  await d.browser.visit(later.o, `${SITE}/again`);
  assert.deepEqual(later.log, [`opens ${OTHER}/more`, `opens ${SITE}/again`]);
  await d.w.end();
});

test('learned.peers: what shares cookies, storage or an opener counts, unless it is kept to the very origin of the way', () => {
  let n = 0;
  const tab = (
    url: string,
    { keptTo = null, ...more }: { keptTo?: string | null; [more: string]: unknown },
  ) => {
    n += 1;
    return {
      ...{ id: `tab_${n}`, group: `tab_${n}`, runId: 'run_1', as: 'public', chrome: SPACE, codeAt: null },
      ...{ page: { url, frameUrls: [], keptTo }, above: [], within: null, ...more },
    } as unknown as OpenTab;
  };
  const own = tab(`${SITE}/tents`, {});
  const HELP = 'https://help.shop.example.com';
  const CASES: [string, boolean, OpenTab][] = [
    ['the same site', false, tab(`${SITE}/help`, {})],
    ['another host of the site', false, tab(`${HELP}/`, {})],
    ['one that is kept to another host of the site', false, tab(`${HELP}/`, { keptTo: HELP })],
    ['one without a page that will be there again', false, tab('', { page: null, codeAt: HELP })],
    ['the page that opened it', false, tab(`${OTHER}/`, { group: own.group })],
    ['one that is kept to the same origin', true, tab(`${SITE}/help`, { keptTo: SITE })],
    ['another site, which can have asked for this one', false, tab(`${OTHER}/`, {})],
    ['one that has no page yet', true, tab('', { page: null })],
    ['the same site in another run', true, tab(`${SITE}/help`, { runId: 'run_2' })],
  ];
  for (const [what, isAlone, other] of CASES)
    assert.equal(new CodeSites(() => [own, other]).isAloneOnWay(own, SITE), isAlone, what);
  const held = tab(`${SITE}/tents`, { above: [{ url: `${SITE}/window`, frameUrls: [], keptTo: null }] });
  assert.equal(new CodeSites(() => [held]).isAloneOnWay(held, SITE), false, 'a window above the page itself');
});

test('learned.within: a redirect of the site itself is asked about like any other address', async () => {
  const x = await guarded((url) => (url.origin === SITE ? null : 'it is another site'));
  const led = { ...doc(), redirectedRequestId: 'r0' };
  assert.equal(x.goes(`${SITE}/found`, led), 'continueRequest');
  assert.notEqual(x.goes(`${OTHER}/found`, led), 'continueRequest');
});

test('learned.within: nothing that a script sends in the meantime reaches another origin, and afterwards it does again', async () => {
  const x = await guarded();
  const kinds = ['Fetch', 'XHR', 'Image', 'Ping', 'Script', 'Stylesheet', 'Font', 'Other'];
  const stopped = (): void => {
    for (const resourceType of kinds)
      assert.equal(x.goes(`${OTHER}/a?to=Lisbon`, { resourceType }), 'failRequest', resourceType);
    assert.equal(x.goes(`${OTHER}/on`, { redirectedRequestId: 'r0' }), 'failRequest');
    assert.equal(x.goes(`${OTHER}/results`, doc()), 'stays 204');
    assert.equal(x.goes(`${OTHER}/frame`, doc('inner')), 'stays 204');
    assert.equal(x.goes(`${SITE}/search?to=Lisbon`), 'continueRequest');
  };
  assert.equal(x.goes(`${OTHER}/a`), 'continueRequest');
  await x.guard.keepWithin(SITE);
  assert.deepEqual(
    (x.sent.at(-1)?.params['patterns'] as object[])[0],
    { urlPattern: '*' },
    'not all is looked at',
  );
  stopped();
  const told = (await x.comes({ responseStatusCode: 200, responseHeaders: [] })).at(-1);
  assert.deepEqual(told?.params['responseHeaders'], [
    { name: 'Content-Security-Policy', value: policyFor(SITE) },
  ]);
  await x.guard.letOut();
  assert.deepEqual(x.sent.at(-1)?.params['patterns'], [{ urlPattern: '*', resourceType: 'Document' }]);
  assert.equal(x.goes(`${OTHER}/a`), 'continueRequest');

  // Where a code was typed the end of a way opens nothing.
  await x.guard.keepTo(SITE);
  await x.guard.keepWithin(SITE);
  await x.guard.letOut();
  stopped();
  await assert.rejects(x.guard.keepWithin(OTHER), codeIs('policy_blocked'));
});

test('learned.within: parts of another site leave the page before it is filled in, as do workers and open lines', async () => {
  const x = await parted(OTHER);
  await x.tab.keepWithin(SITE);
  assert.deepEqual(x.did, ['guarded', `told ${SITE}`, `told ${OTHER}`, `removed ${OTHER}`, 'worker ended']);
  assert.deepEqual([x.tab.refuseWindow(), x.tab.keptTo], [true, null], 'it is kept there for a while only');
  await x.tab.letOut();
  assert.equal(x.tab.refuseWindow(), false);
  const talks = await parted();
  talks.line('wss://other.example/live');
  await assert.rejects(talks.tab.keepWithin(SITE), codeIs('policy_blocked'));
});

test('code-signed-in: no code is typed where somebody is signed in, for what the site keeps of it outlasts the run', () => {
  const at = {
    page: { url: `${SITE}/tents`, frameUrls: [], keptTo: null },
    above: [],
    codeAt: null,
    within: null,
  };
  const tab = (more: object): OpenTab =>
    ({ ...at, id: 'tab_1', group: 'tab_1', runId: 'run_1', ...more }) as unknown as OpenTab;
  const own = tab({ as: { account: 'acc_1' }, chrome: 'work/acc_1' });
  assert.throws(() => new CodeSites(() => [own]).requireAlone(own, SITE), codeIs('policy_blocked'));
  const guest = tab({ as: 'public', chrome: SPACE });
  assert.doesNotThrow(() => new CodeSites(() => [guest]).requireAlone(guest, SITE));
});
