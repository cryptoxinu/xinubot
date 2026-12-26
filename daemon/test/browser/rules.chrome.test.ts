import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type WorkRules, setWorkRules } from '../../src/policy/registries.ts';
import { browserLab, factsOf, outlineOf, refIn } from '../support/browser-lab.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { words } from '../support/core-tools.ts';
import { page, redirect } from '../support/fixture-web.ts';

const [SHOP, BANNED, ASKED] = ['shop.example.com', 'banned.example.com', 'asked.example.com'];

test(
  'rules.no_way_round: a page leads to no place that the owner has banned for this work, whichever way (R-606)',
  { skip: noChrome },
  async (t) => {
    let isTask = true;
    const rules: WorkRules = {
      holds: () => isTask,
      of(_, { target }) {
        const host = URL.parse(String(target['url'] ?? target['origin']))?.hostname;
        if (!isTask) return null;
        if (host === BANNED) return { answer: 'block', ruleIds: ['work.trn_1.r1'] };
        return host === ASKED ? { answer: 'ask', ruleIds: ['work.trn_1.r2'] } : null;
      },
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
        <button type=button onclick="location.href='${banned}'">Show more</button>`,
    });
    const w = await x.p.atWork({ mode: 'run_everything' });

    const straight = await x.b(w, 'open', { url: banned });
    assert.match(words(straight), /the owner's rule for this work forbids it: "Never open it"/);
    const moved = await x.b(w, 'open', { url: x.web.url(SHOP, '/moved') });
    assert.match(words(moved), /"Never open it"/);
    const asks = await x.b(w, 'open', { url: x.web.url(SHOP, '/asks') });
    assert.match(words(asks), /the owner has to be asked for https:\/\/asked\.example\.com/);

    const { facts, outline } = await x.open(w, x.web.url(SHOP, '/list'));
    const link = await x.act(w, facts, { kind: 'click', ref: refIn(outline, 'link', 'Next page') });
    assert.match(words(link), /"Never open it"/);
    const now = await x.b(w, 'snapshot', { tab: facts.tab });
    const button = refIn(outlineOf(now), 'button', 'Show more');
    await x.act(w, factsOf(now), { kind: 'click', ref: button });
    const after = await x.b(w, 'snapshot', { tab: facts.tab });
    assert.doesNotMatch(words(after), /Cheap/);
    assert.deepEqual([x.web.hits(`${BANNED}/deal`), x.web.hits(`${ASKED}/deal`)], [0, 0]);

    // Without such a rule each of these ways is open.
    isTask = false;
    assert.match(words(await x.b(w, 'open', { url: x.web.url(SHOP, '/moved') })), /Deals/);
    assert.equal(x.web.hits(`${BANNED}/deal`), 1);
  },
);
