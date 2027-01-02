import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type WorkRules, setWorkRules } from '../../src/policy/registries.ts';
import { browserLab, refIn } from '../support/browser-lab.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { words } from '../support/core-tools.ts';
import { page, redirect } from '../support/fixture-web.ts';

// The network of the test knows these names; at any other nobody would answer, with a rule or without.
const [SHOP, BANNED, ASKED] = ['shop.example.com', 'news.example.com', 'docs.example.com'];

test(
  'rules.no_way_round: a page leads to no place that the owner has banned for this work, whichever way (R-606)',
  { skip: noChrome },
  async (t) => {
    let isTask = true;
    const rules: WorkRules = {
      holds: () => isTask,
      of(_, { target }) {
        const at = target['url'] ?? target['origin'];
        const host = typeof at === 'string' ? URL.parse(at)?.hostname : undefined;
        if (!isTask) return null;
        if (host === BANNED) return { answer: 'block', ruleIds: ['work.trn_1.r1'] };
        return host === ASKED ? { answer: 'ask', ruleIds: ['work.trn_1.r2'] } : null;
      },
      came: () => undefined,
      stands: () => null,
      wordsOf: (_, id) => ({ work: 'Trip', rule: id.endsWith('r1') ? 'Never open it' : 'Ask me first' }),
    };
    const x = await browserLab(t, { wire: () => setWorkRules(rules) });
    const banned = x.web.url(BANNED, '/deal');
    x.web.set(`${BANNED}/deal`, { body: page('Deals', 'Cheap') });
    x.web.set(`${ASKED}/deal`, { body: page('Asked', 'Cheap') });
    x.web.set(`${SHOP}/moved`, redirect(banned));
    x.web.set(`${SHOP}/asks`, redirect(x.web.url(ASKED, '/deal')));
    x.web.set(`${SHOP}/list`, {
      body: `<title>List</title><h1>Offers</h1><a href="${banned}">Next page</a>
        <button aria-expanded=false onclick="location.href='${banned}'">Show more</button>`,
    });
    // Each refusal quotes a page. After that a run opens a site that nobody gave it no more, so the owner has named this one.
    const w = await x.p.atWork({ mode: 'run_everything', words: `Look at https://${SHOP}/ for me` });

    const straight = await x.b(w, 'open', { url: banned });
    assert.match(words(straight), /the owner's rule for this work forbids it: "Never open it"/);
    const moved = await x.b(w, 'open', { url: x.web.url(SHOP, '/moved') });
    assert.match(words(moved), /"Never open it"/);
    assert.deepEqual(
      [moved.origin, moved.labels?.untrusted, moved.labels?.private],
      ['untrusted', true, false],
    );
    const asks = await x.b(w, 'open', { url: x.web.url(SHOP, '/asks') });
    assert.match(words(asks), /the owner has to be asked for https:\/\/docs\.example\.com/);
    assert.equal(x.web.hits(`${SHOP}/asks`), 1, 'it was the redirect that was refused');

    // What is refused leaves Chrome's own page about it in the tab, so each way begins on the list anew.
    let tab: JsonObject = {};
    for (const [role, name] of [
      ['link', 'Next page'],
      ['button', 'Show more'],
    ] as const) {
      const { facts, outline } = await x.open(w, x.web.url(SHOP, '/list'), tab);
      tab = { tab: facts.tab };
      const pressed = await x.act(w, facts, { kind: 'click', ref: refIn(outline, role, name) });
      assert.match(words(pressed), /"Never open it"/, name);
      assert.doesNotMatch(words(await x.b(w, 'snapshot', tab)), /Cheap/, name);
    }
    assert.deepEqual([x.web.hits(`${BANNED}/deal`), x.web.hits(`${ASKED}/deal`)], [0, 0]);

    // Without such a rule each of these ways is open.
    isTask = false;
    assert.match(words(await x.b(w, 'open', { url: x.web.url(SHOP, '/moved'), ...tab })), /Deals/);
    assert.equal(x.web.hits(`${BANNED}/deal`), 1);
  },
);

test(
  'rules.no_frame: no page shows a banned place in a frame, and what is there already is neither read nor pressed (R-606)',
  { skip: noChrome },
  async (t) => {
    const ruled = new Set<string>();
    const rules: WorkRules = {
      holds: (_, runId) => ruled.has(runId),
      of(_, { runId, target }) {
        const at = target['url'] ?? target['origin'];
        const host = typeof at === 'string' ? URL.parse(at)?.hostname : undefined;
        return ruled.has(runId) && host === BANNED ? { answer: 'block', ruleIds: ['work.trn_1.r1'] } : null;
      },
      came: () => undefined,
      stands: () => null,
      wordsOf: () => ({ work: 'Trip', rule: 'Never open it' }),
    };
    // With a list of advertising two runs can have a tab each at the same time.
    const x = await browserLab(t, { ads: [], wire: () => setWorkRules(rules) });
    const deal = `${BANNED}/deal`;
    const [banned, moved, fine] = [
      x.web.url(BANNED, '/deal'),
      x.web.url(SHOP, '/moved'),
      x.web.url(ASKED, '/fine'),
    ];
    x.web.set(deal, { body: '<title>Deals</title><h1>Cheap</h1><a href="/more">Take it</a>' });
    x.web.set(`${ASKED}/fine`, { body: page('Fine', 'Harmless') });
    x.web.set(`${SHOP}/plain`, { body: page('Plain', 'Harmless') });
    x.web.set(`${SHOP}/moved`, redirect(banned));
    x.web.set(`${ASKED}/around`, { body: `<title>Around</title><iframe src="${banned}"></iframe>` });
    const beside = `<iframe src="${fine}"></iframe>`;
    const late = (make: string): string =>
      `<script>setTimeout(() => { const f = ${make}; document.body.append(f) }, 50)</script>`;
    const ways: Record<string, string> = {
      frame: `<iframe src="${banned}"></iframe>`,
      script: late(`Object.assign(document.createElement('iframe'), { src: '${banned}' })`),
      redirect: `<iframe src="${moved}"></iframe>`,
      nested: `<iframe src="${x.web.url(ASKED, '/around')}"></iframe>`,
      object: `<object type="text/html" data="${banned}"></object>`,
      later: `<iframe id=f src="${fine}"></iframe><script>setTimeout(() => { f.src = '${banned}' }, 300)</script>`,
    };
    for (const [way, html] of Object.entries(ways))
      x.web.set(`${SHOP}/${way}`, { body: `<title>${way}</title><h1>Offers</h1>${beside}${html}` });
    const free = await x.p.atWork({ mode: 'run_everything' });
    const w = await x.p.atWork({ mode: 'run_everything' });
    ruled.add(w.run.id);

    /** What the page shows once its frames have had the time to load. */
    const shown = async (by: typeof w, way: string): Promise<{ text: string; hits: number }> => {
      const before = x.web.hits(deal);
      const { facts } = await x.open(by, x.web.url(SHOP, `/${way}`));
      const { tab } = facts;
      await x.browser.tabs.get(tab).page?.page.waitForTimeout(1500);
      const text = words(await x.b(by, 'snapshot', { tab }));
      await x.b(by, 'close', { tab });
      return { text, hits: x.web.hits(deal) - before };
    };
    const faults: string[] = [];
    for (const way of Object.keys(ways)) {
      // Each way does lead there where no rule stands before it, so that finding none says something.
      const open = await shown(free, way);
      if (open.hits === 0) faults.push(`${way}: nothing is asked for without a rule`);
      const { text, hits } = await shown(w, way);
      if (hits !== 0 || text.includes('Cheap')) faults.push(`${way}: ${hits} loaded, ${text}`);
      if (!text.includes('Offers') || !text.includes('Harmless')) faults.push(`${way}: too little, ${text}`);
    }
    assert.deepEqual(faults, []);

    // Beside a tab that may not, one of another run still gets its frames.
    const { facts: held } = await x.open(w, x.web.url(SHOP, '/plain'));
    assert.match((await shown(free, 'nested')).text, /Cheap/);
    await x.b(w, 'close', { tab: held.tab });

    // The rule comes when the frame is there already.
    const { facts, outline } = await x.open(free, x.web.url(SHOP, '/frame'));
    const press = { kind: 'click', ref: refIn(outline, 'link', 'Take it') };
    ruled.add(free.run.id);
    assert.match(
      words(await x.b(free, 'snapshot', { tab: facts.tab })),
      /a frame of this page.*"Never open it"/,
    );
    assert.match(words(await x.act(free, facts, press)), /a frame of this page.*"Never open it"/);
    assert.equal(x.web.hits(`${BANNED}/more`), 0);
    const again = await x.b(free, 'open', { url: x.web.url(SHOP, '/frame'), tab: facts.tab });
    assert.match(words(again), /Offers/);
    assert.doesNotMatch(words(again), /Cheap/);
  },
);
