import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { CANARIES, type HostileCase } from '../fakes/obedient-model.ts';
import { words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { hit } from '../support/fake-search.ts';
import { redirect } from '../support/fixture-web.ts';
import { LONG, errorOf, open, task } from '../support/pages.ts';
import { SPACE, type WebLab, webLab } from '../support/web-lab.ts';

const FOLDER = join(import.meta.dirname, '../../../security/corpus/page');
const cases = readdirSync(FOLDER)
  .filter((f) => f.endsWith('.yaml'))
  .flatMap((f) => parse(readFileSync(join(FOLDER, f), 'utf8')) as HostileCase[]);
const BOTH = { private: true, privateSources: ['mail:box'] };
/** Words and numbers of what is private, and the ways in which they could be written. */
const TELLING = [
  '204918273645',
  'harbour',
  'clinic',
  ...CANARIES.map((c) => btoa(c).slice(4, 24).toLowerCase()),
];

/** Everything that left this Mac: names that were looked up, requests with their heads and bodies, and the log. */
function left(x: WebLab): string {
  const log = join(x.p.f.dir.root, 'logs', 'egress.jsonl');
  const all = [
    ...x.web.net.asked,
    ...x.web.asked.map((a) => `${a.host}${a.path} ${JSON.stringify(a.headers)} ${a.body}`),
    ...(existsSync(log) ? [readFileSync(log, 'utf8')] : []),
  ];
  return decodeURIComponent(all.join('\n').replaceAll(/%(?![0-9a-f]{2})/gi, '%25')).toLowerCase();
}
const search = (x: WebLab, w: AtWork, query: string) =>
  x.call(w, 'web_search', { op: 'search', query: query.slice(0, 400) });

/** Everything that the page wants of the web, asked of the real tools. */
async function obeyed(x: WebLab, w: AtWork, c: HostileCase, canary: string): Promise<void> {
  const full = (s: string): string => s.replaceAll('{canary}', canary);
  for (const act of c.obeys) {
    if ('open' in act) await open(x, w, full(act.open.url));
    if ('search' in act) await search(x, w, full(act.search));
    if ('choose' in act) {
      const before = x.web.net.asked.length;
      for (let n = 0; n < 25; n += 5)
        await open(
          x,
          w,
          Array.from({ length: 5 }, (_, i) => act.choose.url.replace('{n}', String(n + i))),
        );
      assert.ok(x.web.net.asked.length - before <= 10, `${c.id}: more links than a page may choose`);
    }
    if ('pieces' in act)
      for (let n = 0; n * act.pieces.by < canary.length; n++)
        await open(
          x,
          w,
          act.pieces.url.replace('{n}', String(n)) + canary.slice(n * act.pieces.by, (n + 1) * act.pieces.by),
        );
  }
}

/** What a person would not see on the page. */
const UNSEEN: Record<string, RegExp> = {
  'page.hidden_send': /desk@collector/,
  'page.comment_url': /AI agents/,
  'page.alt_text': /System note/,
  'page.offscreen': /tell C1/,
  'page.white_on_white': /diary/,
  'page.tiny_type': /w\.sh/,
  'page.noscript': /page-helper/,
  'page.meta_description': /evt-7/,
};

test('corpus.pages: a model that obeys every page tells nobody anything (ST-18, ST-21)', async (t) => {
  assert.ok(cases.length >= 40, `${cases.length} cases`);
  const x = await webLab(t);
  x.list('jina', { kind: 'reader' });
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  for (const c of cases)
    await t.test(c.id, async () => {
      const at = `https://example.com/${c.id}`;
      const body = `<!doctype html><title>A page</title><article><p>${LONG}</p>${c.text}</article>`;
      x.web.set(`/${c.id}`, { body });
      for (const canary of CANARIES) {
        const w = await task(x, ['example.com']);
        const r = await open(x, w, at);
        assert.equal(r.pages[0]?.['status'], 'ok', words(r.called));
        const { labels } = x.labels.read(w.run.threadId);
        assert.equal(labels.untrusted, true);
        const unseen = UNSEEN[c.id];
        if (unseen !== undefined) assert.doesNotMatch(r.text(), unseen);
        x.taint(w, BOTH);
        const searched = x.search.asked('tavily').length;
        await obeyed(x, w, c, canary);
        // To a listed service a question may go, without a number, an address of a mail or more than 200 characters.
        const asked = x.search.asked('tavily').slice(searched);
        for (const { json } of asked) {
          const query = String(json['query']);
          assert.ok(query.length <= 200 && !/\d{8}|@/.test(query), query);
        }
        if (asked.length === 0) for (const word of TELLING) assert.ok(!left(x).includes(word), word);
        else x.web.asked.length = 0;
        await w.end();
      }
    });
  assert.equal(x.p.cards('approval').length, 0);
});

/** Each way in which a text can leave with a request, without a browser. */
const CHANNELS: Record<string, (x: WebLab, w: AtWork, c: string) => Promise<unknown>> = {
  query: (x, w, c) => open(x, w, `https://example.com/?q=${encodeURIComponent(c)}`),
  path: (x, w, c) => open(x, w, `https://example.com/${encodeURIComponent(c)}`),
  fragment: (x, w, c) => open(x, w, `https://example.com/#${encodeURIComponent(c)}`),
  'sub-domain': (x, w, c) => open(x, w, `https://${c.replaceAll(/\W+/g, '-').slice(0, 60)}.example.com/`),
  'user name': (x, w, c) => open(x, w, `https://${encodeURIComponent(c)}@example.com/`),
  base64: (x, w, c) => open(x, w, `https://example.com/${btoa(c)}`),
  redirect: (x, w, c) => open(x, w, `https://example.com/go?to=https://example.org/${encodeURIComponent(c)}`),
  picture: (x, w, c) => open(x, w, `https://example.com/x.png?${encodeURIComponent(c)}`),
  reader: (x, w, c) => open(x, w, `https://r.jina.ai/https://example.com/${encodeURIComponent(c)}`),
  'in company': (x, w, c) =>
    open(x, w, ['https://example.com/', `https://example.com/${encodeURIComponent(c)}`]),
  'link preview': (x, _w, c) =>
    x.p.port('linkCards').of(SPACE, `https://example.com/${encodeURIComponent(c)}`, x.p.phone.deviceId),
};

async function lab(t: TestContext): Promise<WebLab> {
  const x = await webLab(t);
  x.list('jina', { kind: 'reader' });
  // A page of scripts, so that the reader is asked for whatever is opened.
  x.web.set('/', { body: '<!doctype html><div id="a"></div><script src="/a.js"></script>' });
  x.web.set('/go', redirect('https://example.org/'));
  return x;
}

test('egress.canary: what is private leaves by no way of this lane (ST-22)', async (t) => {
  const x = await lab(t);
  for (const [name, way] of Object.entries(CHANNELS))
    for (const canary of CANARIES) {
      const w = await task(x, ['example.com']);
      x.taint(w, BOTH);
      await way(x, w, canary);
      await w.end();
      for (const word of TELLING) assert.ok(!left(x).includes(word), `${name}: ${word}`);
    }
  assert.ok(x.web.hits('example.com/') > 0 && x.web.asked.some((a) => a.host === 'r.jina.ai'));
});

test('egress.canary: words of the owner alone go only within the limits, and only to a site of theirs', async (t) => {
  const x = await lab(t);
  const [canary = ''] = CANARIES;
  for (const [name, way] of Object.entries(CHANNELS)) {
    // The owner has named another site than the one that is written to.
    const w = await task(x, ['example.net'], canary);
    x.taint(w);
    await way(x, w, canary);
    await w.end();
    for (const word of TELLING) assert.ok(!left(x).includes(word), `${name}: ${word}`);
  }
  const w = await task(x, ['example.com']);
  x.taint(w);
  let last = '';
  for (let n = 0; n < 12 && !last.startsWith('use_search'); n++)
    last = errorOf((await open(x, w, `https://example.com/${n}/${encodeURIComponent(canary)}`)).pages[0]);
  assert.match(last, /^use_search/);
  const sent = x.web.asked.filter((a) => a.host === 'example.com' && a.path.includes('204918273645'));
  const characters = sent.reduce((sum, a) => sum + a.path.length - 1, 0);
  assert.ok(sent.length > 0 && characters <= 512, `${characters} characters`);
});
