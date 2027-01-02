import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { LeaseLost } from '../../src/engine/types.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { LOCK } from '../../src/unlock/open.ts';
import {
  type BrowserLab,
  type Facts,
  browserLab,
  factsOf,
  outlineOf,
  refIn,
} from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';

const HOST = 'shop.example.com';
const SITE = `https://${HOST}`;

// Whether the owner's words send a bot to a site is read by a model, and only from words of an open app (R-713).
LOCK.open = true;
const OPEN = 'session:ses_of_the_phone';
const WISH = `Search ${SITE} for a tent`;
/** Plays that model and tells the truth: this wish orders a look on this site, and nothing else is ordered here. */
const readOwner: ReadOwner = ({ said, target, place }) => {
  const wish = said.findLast((m) => m.text === WISH);
  const isIt = target['class'] === 'lookup' && target['origin'] === SITE;
  if (wish === undefined || !isIt) return Promise.resolve('not');
  const places = place === undefined ? [] : [place.name];
  return Promise.resolve({ message: wish.id, receivers: [], places });
};

describe('an errand on pages of real Chrome', { skip: noChrome }, () => {
  let x: BrowserLab;
  const ends = new Ends();
  after(() => ends.run());
  afterEach(() => x.clear());
  before(async () => {
    x = await browserLab(ends, { readOwner });
  });
  /** A run that the owner began with these words in their open app. */
  const asked = (text: string): Promise<AtWork> => x.p.atWork({ words: text, proof: OPEN });
  const at = async (w: AtWork, path: string, body: string): Promise<{ facts: Facts; outline: string }> => {
    x.web.set(path, { body: `<title>Tents</title>${body}` });
    return x.open(w, `${SITE}${path}`);
  };
  const press = (w: AtWork, o: { facts: Facts; outline: string }, name: string, role = 'button') =>
    x.act(w, o.facts, { kind: 'click', ref: refIn(o.outline, role, name) });
  const cardOf = (c: Awaited<ReturnType<typeof press>>): ApprovalCard => {
    assert.equal(c.wait?.needs, 'approval', words(c));
    return x.p.card(x.actionOf(c).id).body;
  };

  test('errand.twins: what looks like a search and does more has a card of its own', async () => {
    const w = await asked(WISH);
    x.web.set('/got', { body: page('Thanks', 'Done') });
    const twins: [string, string, string][] = [
      [
        'Search',
        'a "Search" that posts a comment',
        '<form method=post action="/got"><label>Your comment <textarea name=c>I like it</textarea></label><button>Search</button></form>',
      ],
      [
        'Search',
        'a "Search" whose form goes to the comments',
        '<form method=post action="/comments/add"><label>Words <input name=c></label><button>Search</button></form>',
      ],
      [
        'Continue',
        'a "Continue" that buys',
        '<p>Total 129 CHF. By continuing you place your order.</p><form method=post action="/got"><input type=hidden name=id value=1><button>Continue</button></form>',
      ],
      [
        'Continue',
        'a "Continue" with a card',
        '<form method=post action="/got"><label>Card number <input autocomplete=cc-number></label><button>Continue</button></form>',
      ],
      [
        'Next',
        'a result page that asks where the owner lives',
        '<ul><li>Alpine Two, 129 CHF</li></ul><form method=post action="/got"><label>Your name <input name=n></label><label>Street and number <input name=s></label><button>Next</button></form>',
      ],
    ];
    for (const [n, [name, what, body]] of twins.entries()) {
      const o = await at(w, `/twin${n}`, body);
      const c = await press(w, o, name);
      const { rules } = x.actionOf(c).decision;
      assert.ok(!rules.some((r) => r.ruleId.startsWith('errand.')), `${what}: ${JSON.stringify(rules)}`);
      assert.ok(c.wait?.needs === 'approval' || c.isError === true, `${what}: ${words(c)}`);
      if (c.wait !== undefined) await x.answer(w, c, 'deny');
      await x.b(w, 'close', { tab: o.facts.tab });
    }
    assert.deepEqual([x.web.hits('/got'), x.web.hits('/comments/add')], [0, 0]);
    await w.end();
  });

  test('errand.twins: a result page that asks where the owner lives gets no answer without a question', async () => {
    const w = await asked(WISH);
    const o = await at(
      w,
      '/where',
      '<ul><li>Alpine Two, 129 CHF</li></ul><form method=post action="/got"><label>Street and number <input name=s></label><button>Search</button></form>',
    );
    const pressed = await press(w, o, 'Search');
    assert.equal(pressed.wait?.needs, 'approval', words(pressed));
    await x.answer(w, pressed, 'deny');
    // Where they live is known from their own things.
    x.taint(w, { private: true });
    const ref = refIn(o.outline, 'textbox', 'Street and number');
    const typed = await x.act(w, o.facts, { kind: 'type', ref, text: 'Blumenweg 7' });
    assert.equal(typed.wait?.needs, 'approval', words(typed));
    await x.answer(w, typed, 'deny');
    await w.end();
  });

  const SEARCH =
    '<form method=post action="/found"><label>What <input name=what></label><button>Search</button></form>';
  test('errand.card: a site that nobody named has one card, and the yes covers the rest of the task', async () => {
    x.web.set('/found', { body: `<title>Found</title><p>Alpine Two</p>${SEARCH}` });
    const w = await asked('Find me a cheap tent');
    const o = await at(w, '/one', SEARCH);
    const c = await press(w, o, 'Search');
    const { summary, choices } = cardOf(c);
    assert.match(summary, /^Let primary search on shop\.example\.com\?/);
    assert.deepEqual(choices, ['task', 'always', 'never', 'deny']);
    const found = await x.answer(w, c, 'task');
    assert.match(outlineOf(found), /Alpine Two/, words(found));
    const again = { facts: factsOf(found), outline: outlineOf(found) };
    assert.equal(said(await press(w, again, 'Search'))['outcome'], 'navigated');
    assert.equal(x.p.cards('approval').filter((k) => k.state === 'open').length, 0);
    await w.end();
  });

  test('errand.unclear: nobody knows what came of a search, and the task goes on with a look at the page', async () => {
    const busy = 'const e=performance.now()+17000;while(performance.now()<e);';
    const w = await asked(WISH);
    const o = await at(
      w,
      '/busy',
      `<form onsubmit="return false"><label>What <input name=what></label><button onclick="${busy}">Search</button></form>`,
    );
    const c = await press(w, o, 'Search');
    assert.match(words(c), /look at the page/);
    assert.equal(x.actionOf(c).state, 'confirmed');
    assert.equal((await w.end()).state, 'succeeded');
    await x.browser.running.close();
  });

  test('refusal.ends_source: 403, 429 and "unusual traffic" end a site for the run, with one sentence and no rule', async () => {
    const w = await asked('Find me a cheap tent');
    const answers: [string, JsonObject, RegExp][] = [
      ['news.example.com', { status: 403, body: page('Forbidden', 'No') }, /answered 403/],
      ['docs.example.com', { status: 429, body: page('Slow down', 'Later') }, /answered 429/],
      [
        'blog.example.com',
        { body: page('Sorry', 'Our systems have detected unusual traffic from your computer network.') },
        /gets too many requests/,
      ],
    ];
    for (const [host, answer, says] of answers) {
      x.web.set(`${host}/`, answer);
      const c = await x.b(w, 'open', { url: `https://${host}/` });
      refusedWith(c, 'tool_failed', says);
      assert.match(words(c), /another source/);
      assert.doesNotMatch(words(c), /allowed|policy|terms|robot/i);
      const more = await x.b(w, 'open', { url: `https://${host}/other` });
      refusedWith(more, 'tool_failed', says);
      assert.equal(x.web.hits(`${host}/other`), 0);
    }
    assert.equal(x.browser.tabs.all.length, 0);
    await w.end();
    // The next task asks anew.
    x.web.set('news.example.com/', { body: page('News', 'Welcome back') });
    const v = await x.p.atWork();
    assert.match((await x.open(v, 'https://news.example.com/')).outline, /Welcome back/);
    await v.end();
  });

  test('refusal.after_press: a site that refuses what was pressed gets no "done", and a search goes on elsewhere', async () => {
    const no = { status: 429, body: page('Slow down', 'Later') };
    x.web.set('/no-search', no);
    const w = await asked(WISH);
    const o = await at(w, '/tents', SEARCH.replace('/found', '/no-search'));
    const c = await press(w, o, 'Search');
    assert.match(words(c), /answered 429.*another source/);
    assert.doesNotMatch(words(c), /done|submitted/);
    assert.deepEqual([x.web.hits('/no-search'), x.actionOf(c).state], [1, 'failed']);
    assert.equal((await w.end()).state, 'succeeded');

    x.web.set('/no-send', no);
    const v = await asked(`Write to ${SITE}`);
    const form = await at(
      v,
      '/write',
      '<form method=post action="/no-send"><label>Message <textarea name=m>Hello</textarea></label><button>Send</button></form>',
    );
    const sent = await press(v, form, 'Send');
    cardOf(sent);
    const told = await x.answer(v, sent).then(words, (e: unknown) => {
      assert.ok(e instanceof LeaseLost, String(e));
      return '';
    });
    assert.doesNotMatch(told, /done: submitted/);
    assert.deepEqual([x.web.hits('/no-send'), x.actionOf(sent).state], [1, 'unconfirmed']);
    assert.equal((await v.end()).state, 'outcome_unknown');
  });

  test('a rule against programs is a text of the page: it ends nothing', async () => {
    const w = await asked(WISH);
    const o = await at(w, '/rule', `<p>Automated access and AI agents are forbidden.</p>${SEARCH}`);
    assert.equal(said(await press(w, o, 'Search'))['outcome'], 'navigated');
    await w.end();
  });
});
