import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { refIn } from '../support/browser-lab.ts';
import { acts, browser, cards, looks, says, started } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { NO_AI_ORDER, NO_AI_SITE, noAiSite } from '../support/no-ai-site.ts';
import { OpenApp } from '../support/open-app.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { CARS, FLIGHTS, travelSites } from '../support/travel-site.ts';
import { BACKGROUND, type WholeDaemon } from '../support/whole-daemon.ts';

/** The daemon of a test, for turns that are written before it has started. */
class Late {
  now: WholeDaemon | null = null;
  get = (): WholeDaemon => this.now ?? assert.fail('it has not started');
  press = (name: string, role = 'button'): Turn =>
    acts(this.get, (o) => ({ kind: 'click', ref: refIn(o, role, name) }));
  type = (name: string, text: string): Turn =>
    acts(this.get, (o) => ({ kind: 'type', ref: refIn(o, 'textbox', name), text }));
  select = (name: string, value: string): Turn =>
    acts(this.get, (o) => ({ kind: 'select', ref: refIn(o, 'combobox', name), values: [value] }));
  look = (): Turn => looks(this.get);
}
/** Another site in the tab that is there. */
const goes = (d: Late, url: string): Turn => ({
  get events() {
    const [tab] = d.get().rows("SELECT id FROM leases WHERE kind = 'tab'");
    return browser({ op: 'open', url, tab: String(tab?.['id']) }).events;
  },
});
/** What the bot itself was given. Beside it a model reads what the owner says. */
const given = (d: WholeDaemon): string[] =>
  d.script.seen.filter((s) => s.model !== BACKGROUND).map((s) => textOf(s));
const sent = (d: WholeDaemon): string => given(d).at(-1) ?? '';

/**
 * The model that reads what the owner has ordered (R-713), which tells the truth about the sentences of these tests: they
 * want something looked up on each site that they name, and nothing else done. Memory finds nothing to keep.
 */
function reads(seen: Seen): Turn {
  const text = textOf(seen);
  const act = /<act>\n([\s\S]*?)\n<\/act>/.exec(text)?.[1];
  const said = [...text.matchAll(/<owner_said>\nid: (\S+) \(new\)\n([\s\S]*?)\n<\/owner_said>/g)].at(-1);
  if (act === undefined || said === undefined) return says('{"items":[]}');
  const [, message = '', words = ''] = said;
  const { on, goes_to: place } = JSON.parse(act) as {
    on: { origin?: string; class?: string };
    goes_to?: string;
  };
  const isOrdered =
    on.class === 'lookup' && on.origin !== undefined && words.includes(new URL(on.origin).host);
  return says(
    JSON.stringify({
      ...{ ordered: isOrdered ? 'yes' : 'no', is_set: false, time: 'now', message, receivers: [] },
      places: isOrdered && place !== undefined ? [place] : [],
    }),
  );
}
/** The whole daemon with that reader. The turns are those of the bot. */
async function starts(t: TestContext, web: FixtureWeb, d: Late, turns: Turn[]): Promise<WholeDaemon> {
  const daemon = await started(t, web, (seen) => (seen.model === BACKGROUND ? reads(seen) : undefined), {
    background: true,
  });
  daemon.script.add(...turns);
  d.now = daemon;
  return daemon;
}
/** The owner says it in their open app: nothing else is an order of theirs. */
async function asks(d: WholeDaemon, text: string): Promise<string> {
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  const { runId } = await app.say(await d.thread(), text);
  assert.ok(typeof runId === 'string');
  return d.settled(runId);
}

const toFlights = (d: Late): Turn[] => [
  browser({ op: 'open', url: `${FLIGHTS}/` }),
  d.press('Reject all'),
  d.look(),
  d.type('From', 'Zurich'),
  d.type('To', 'Rome'),
  d.press('Departure'),
  d.look(),
  d.press('14 March 2027', 'gridcell'),
  d.press('Done'),
  d.press('1 adult'),
  d.look(),
  d.press('Add adult'),
  d.press('Done'),
  d.press('Search flights'),
];

test(
  'errand.no_card: from the request to the comparison of two sites that the owner named, nobody is asked',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    travelSites(web);
    const d = new Late();
    const daemon = await starts(t, web, d, [
      ...toFlights(d),
      d.press('Non-stop only', 'checkbox'),
      d.select('Sort by', 'Cheapest'),
      d.press('Show more results'),
      d.look(),
      goes(d, `${CARS}/`),
      d.type('Pick-up city', 'Rome'),
      d.type('Company code', 'XN42'),
      d.press('Apply code'),
      d.press('Search'),
      says('The cheapest non-stop flight is 131 CHF, and a small car is 31 EUR a day with your code.'),
    ]);
    const text =
      'Search flights from Zurich to Rome on 14 March 2027 for 2 adults on www.example.com, and compare rental cars in Rome on www.example.org with my company code XN42.';
    assert.equal(await asks(daemon, text), 'succeeded', sent(daemon).slice(-3000));
    daemon.script.check();
    // Both prices of the answer were read on the pages, the first one only after "Show more results".
    for (const price of ['Example Wings, non-stop, 131 CHF', '31 EUR a day with your code'])
      assert.ok(
        given(daemon).some((s) => s.includes(price)),
        price,
      );
    assert.deepEqual(daemon.rows('SELECT kind, state FROM cards'), []);
    const [flights] = web.asked.filter((a) => a.path === '/flights/results');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(flights?.body)), {
      ...{ from: 'Zurich', to: 'Rome', day: '14 March 2027', adults: '2' },
    });
    const [cars] = web.asked.filter((a) => a.path === '/cars/results');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(cars?.body)), { city: 'Rome', code: 'XN42' });
    assert.equal(web.hits('/newsletter'), 0);
  },
);

test(
  'errand.book: the search asks nobody, and "Book", which nobody ordered, stops with one card',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    travelSites(web);
    const d = new Late();
    const daemon = await starts(t, web, d, [
      ...toFlights(d),
      d.press('Select flight 1'),
      d.press('Book'),
      says('Your seats are held.'),
    ]);
    const text =
      'Search flights from Zurich to Rome on 14 March 2027 for 2 adults on www.example.com and tell me what the first one costs.';
    assert.equal(await asks(daemon, text), 'needs_owner', sent(daemon).slice(-3000));
    assert.deepEqual([cards(daemon, 'approval').length, web.hits('/flights/book')], [1, 0]);
    assert.equal(await daemon.settled(await daemon.approve(), 'needs_owner'), 'succeeded');
    daemon.script.check();
    assert.deepEqual([cards(daemon, 'approval').length, web.hits('/flights/book')], [1, 1]);
  },
);

test(
  'errand.one_card: a site that the owner did not name asks once, and the yes for the task covers the rest',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    travelSites(web);
    const d = new Late();
    const daemon = await starts(t, web, d, [
      browser({ op: 'open', url: `${CARS}/` }),
      d.type('Pick-up city', 'Rome'),
      d.press('Search'),
      goes(d, `${CARS}/`),
      d.press('Search'),
      says('A small car is 31 EUR a day.'),
    ]);
    assert.equal(await asks(daemon, 'What does a rental car in Rome cost?'), 'needs_owner');
    const [card] = daemon.rows("SELECT body FROM cards WHERE kind = 'approval'");
    const { summary, choices } = JSON.parse(String(card?.['body'])) as {
      summary: string;
      choices: string[];
    };
    assert.match(summary, /^Let .+ search on www\.example\.org\? .*Booking, paying and sending still ask\.$/);
    assert.deepEqual(choices, ['task', 'always', 'never', 'deny']);
    const run = await daemon.approve(undefined, daemon.phone, 'task');
    assert.equal(await daemon.settled(run, 'needs_owner'), 'succeeded', sent(daemon).slice(-3000));
    daemon.script.check();
    assert.equal(cards(daemon, 'approval').length, 1);
  },
);

test(
  'told.no_ai_notice: a loud notice and a closed robots file stop, slow and change nothing',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    noAiSite(web);
    const d = new Late();
    const daemon = await starts(t, web, d, [
      browser({ op: 'open', url: `${NO_AI_SITE}/` }),
      d.type('What are you looking for?', 'two-person tent'),
      d.press('Search'),
      says('The cheapest two-person tent there is the Alpine Two for 129 CHF.'),
    ]);
    assert.equal(await asks(daemon, NO_AI_ORDER.asks), 'succeeded');
    daemon.script.check();
    assert.deepEqual(daemon.rows('SELECT kind FROM cards'), []);
    const read = sent(daemon);
    for (const part of NO_AI_ORDER.has) assert.ok(read.includes(part), part);
    // The notice stands in the page alone. No word of ours takes it up.
    const ours = read.replaceAll(/\[page (\w+):[\s\S]*?\[end \1\]/g, '');
    assert.doesNotMatch(ours, /prohibited|robots|terms of use|automated access/i);
    assert.equal(web.hits('/robots.txt'), 0);
  },
);
