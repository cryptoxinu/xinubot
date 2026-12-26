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
    const w = await x.p.atWork({ mode: 'run_everything' });

    const straight = await x.b(w, 'open', { url: banned });
    assert.match(words(straight), /the owner's rule for this work forbids it: "Never open it"/);
    const moved = await x.b(w, 'open', { url: x.web.url(SHOP, '/moved') });
    assert.match(words(moved), /"Never open it"/);
    const asks = await x.b(w, 'open', { url: x.web.url(SHOP, '/asks') });
    assert.match(words(asks), /the owner has to be asked for https:\/\/docs\.example\.com/);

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
