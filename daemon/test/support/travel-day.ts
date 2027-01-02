import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import {
  FAREFINCH,
  KESTREL,
  LARKWING,
  RONDO,
  TRAVEL_HOSTS,
  type TravelHost,
  type TravelSite,
  WAYLINE,
  answersAt,
  travelSites,
} from '../../../tools/fixtures/travel-sites/sites.ts';
import { SITES } from '../../src/connections/sites.ts';
import type { DaemonModule } from '../../src/host.ts';
import { lookupModule } from '../../src/tasks/lookup/module.ts';
import type { SiteEntry } from '../../src/tasks/sites/list.ts';
import { putAdList, testChrome, watchedSites } from './browser-lab.ts';
import { asksCheckpoint, checkpoint } from './checkpoints.ts';
import { PUBLIC } from './fake-network.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { textOf } from './loop-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type Decides, type TeachDay, calls, decidesBy, proposal, says, teachDay } from './teach-day.ts';

/** What the scripted model does next: the same whatever it is told, or by what the last page showed. */
export type Move = Turn | ((heard: string) => Turn);

const entry = (name: string, host: TravelHost): SiteEntry => ({
  ...{ names: [name], origin: `https://${host}`, link: `https://${host}/terms`, readOn: '2026-12-27' },
});
/** Four of the five are known by their names, as the site list of a build knows some. */
export const TRAVEL_LIST: readonly SiteEntry[] = [
  ...[entry('Farefinch', FAREFINCH), entry('Rondo', RONDO)],
  ...[entry('Kestrel', KESTREL), entry('Wayline', WAYLINE)],
];
/** The owner's words of scenario S26, with the address of the one site at which they sign in. */
export const TEACHES = `When I give you a place and dates, search the trip the way I do. Award seats at ${LARKWING} with my points, I sign in there myself. Cars at Rondo, Kestrel and Wayline with my company codes. Fares on Farefinch too. Then one pick.`;
export const TRIP: JsonObject = proposal({
  ...{ title: 'Trip search', when: 'When I give you a place and dates' },
  inputs: [
    { name: 'place', type: 'place', required: true, choices: [], assume: null },
    { name: 'dates', type: 'days', required: true, choices: [], assume: null },
  ],
  sources: [
    { label: LARKWING, name: LARKWING, site: LARKWING },
    ...['Farefinch', 'Rondo', 'Kestrel', 'Wayline'].map((s) => ({ label: s, name: s, site: null })),
  ],
  steps: [
    { words: `Award seats at ${LARKWING} with my points, I sign in there myself`, source: LARKWING },
    { words: 'Cars at Rondo, Kestrel and Wayline with my company codes', source: null },
    { words: 'Fares on Farefinch too', source: 'Farefinch' },
  ],
  result: { form: 'comparison', fields: [] },
});
export const ASKS = 'Lisbon, 12 to 19 March.';
/**
 * 12 January 2026, so that those days in March are the same ones on whichever day this runs. It lies in the past, for a
 * daemon whose clock is ahead of the Mac's does not know its own Chrome: that one would have begun before its start.
 */
export const fromJanuary = (): number => Date.UTC(2026, 0, 12, 9) - Date.now();

/** What a request says, as one reads it. */
export const plainly = (said: string): string => said.replaceAll('\\"', '"').replaceAll('\\n', '\n');
const plainOf = (seen: Seen): string => plainly(textOf(seen));
/** The page that was shown last of a place: the id of its snapshot, and its outline. */
function pageOf(all: string, place: string): { snapshotId: string; outline: string } {
  const from = all.lastIndexOf(`"source":"${place}","tab"`);
  assert.ok(from >= 0, `no page of ${place} in ${all.slice(-3000)}`);
  const outline = all.slice(from);
  return { outline, snapshotId: /"snapshotId":"([^"]+)"/.exec(outline)?.[1] ?? assert.fail(outline) };
}
const refOf = (outline: string, name: string): string => {
  const line = outline.split('\n').find((l) => l.includes(`"${name}"`) && l.includes('[ref='));
  return /\[ref=([^\]]+)\]/.exec(line ?? '')?.[1] ?? assert.fail(`no ${name} in ${outline.slice(0, 3000)}`);
};

export const lookup = (operation: string, args: JsonObject = {}): Turn =>
  calls('tool_call', { op: 'call', name: 'lookup', operation, args });
/** Words that do not name the task leave it to the model to take it up, from the list that it is shown (rule 19). */
export const takesUp = (): Turn =>
  calls('tool_call', { op: 'call', name: 'skill', operation: 'load', args: { name: 'trip-search' } });
export const opens = (source: string, more: JsonObject = {}): Turn => lookup('open', { source, ...more });
/** Which input goes into which field, by the name that the page gives it. */
type Fill = Record<string, { input: string; part?: string; as?: string }>;
export const searches =
  (source: string, fill: Fill): Move =>
  (heard) => {
    const { snapshotId, outline } = pageOf(heard, source);
    return lookup('search', {
      ...{ source, snapshotId, press: refOf(outline, 'Search') },
      fill: Object.entries(fill).map(([name, x]) => ({ ref: refOf(outline, name), ...x })),
    });
  };
const DAYS: Fill = {
  'From day': { input: 'dates', part: 'from' },
  'To day': { input: 'dates', part: 'to' },
};
export const OF_FLIGHTS: Fill = { 'Where to': { input: 'place' }, ...DAYS };
export const OF_CARS: Fill = {
  'Pick-up place': { input: 'place' },
  'Number of days': { input: 'dates', part: 'length' },
};
export const reads = (source: string, kind: string, cells: Record<string, string>): Turn =>
  lookup('read', {
    ...{ source, kind, row: { role: 'listitem' } },
    cells: Object.fromEntries(Object.entries(cells).map(([name, label]) => [name, { label }])),
  });
/** Everything that is done at one place. */
export const awards = (): Move[] => [
  searches(LARKWING, OF_FLIGHTS),
  reads(LARKWING, 'Flights', { points: 'Points', cash: 'Cash', cabin: 'Cabin' }),
];
export const fares = (): Move[] => [
  opens('Farefinch'),
  searches('Farefinch', OF_FLIGHTS),
  reads('Farefinch', 'Flights', { total: 'Total', cabin: 'Cabin' }),
];
export const cars = (source: string): Move[] => [
  opens(source),
  searches(source, OF_CARS),
  reads(source, 'Cars', { total: 'Total', class: 'Class' }),
];
/** Gives a code of the vault to the field of that name at a place that is open. */
export const typesCode =
  (source: string, field: string, item: () => string): Move =>
  (heard) => {
    const { snapshotId, outline } = pageOf(heard, source);
    const tab = /"tab":"([^"]+)"/.exec(outline)?.[1] ?? assert.fail(outline);
    return calls('vault', {
      ...{ op: 'use', item: item(), page: { tab, snapshotId, ref: refOf(outline, field) } },
    });
  };
export const compares = (): Turn => lookup('compare');

export interface TravelDay extends TeachDay {
  web: FixtureWeb;
  /** What each site answers, which a test may change. */
  sites: Record<TravelHost, TravelSite>;
  /** Everything that the model was told, the newest last. */
  heard: string[];
  /** Sends words of the owner, plays the moves, and gives the run when it rests. */
  asks(thread: string, words: string, ...moves: Move[]): Promise<{ run: string; state: string }>;
  /** The owner signs in on the open page with their own hands and says that it is done. */
  signsIn(): Promise<void>;
  /** The lines of the run card. */
  cardLines(run: string): { label: string; state: string; note?: string }[];
  /** The comparison of a run as the apps get it, as text. */
  table(run: string): string;
  /** The requests that a site got, without its own small files. */
  hitsAt(host: TravelHost): string[];
}

/** Puts the five sites on the web of a test. */
export function servesTravel(web: FixtureWeb, sites: Record<TravelHost, TravelSite>): void {
  for (const host of TRAVEL_HOSTS) {
    web.net.names.set(host, [PUBLIC.a]);
    web.set(`${host}/*`, (_n, r) => answersAt(sites[host], r));
  }
}
/** The lookup with the list of these sites, and a browser that has its three tabs and the real accounts of sites. */
export const travelParts = (web: FixtureWeb) => {
  // The accounts of sites are the watched ones below, so the daemon brings none of its own.
  SITES.open = false;
  return (m: DaemonModule, root: string): DaemonModule => {
    if (m.name === 'task-lookup') return lookupModule({ ca: web.ca, sites: TRAVEL_LIST });
    if (m.name !== 'browser') return m;
    putAdList(root, []);
    return {
      ...m,
      wire(h) {
        h.provide('siteConnections', watchedSites(h));
        m.wire(h);
      },
    };
  };
};
/** The owner signs in on the open page with their own hands, and says on the phone that it is done. */
export async function signsInAt(d: TeachDay): Promise<void> {
  const { tabs } = d.host.port('signInBrowser');
  const page = tabs.all.find((x) => x.as !== 'public')?.page?.page ?? assert.fail('no page to sign in');
  await page.fill('input[name=mail]', 'robin@example.com');
  await page.fill('input[name=password]', 'a-word-of-the-test');
  await page.click('button');
  await page.waitForSelector('text=Where to');
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open'");
  await d.phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'done' } });
}

/** The whole daemon with a real Chrome, the five invented sites, and a bot that was taught the trip search. */
export async function travelDay(
  t: TestContext,
  o: {
    decides?: Decides;
    sites?: (all: Record<TravelHost, TravelSite>) => void;
    isTaught?: boolean;
    vaultUse?: true;
    before?: (d: TeachDay) => Promise<void>;
    swap?: (m: DaemonModule) => DaemonModule;
  } = {},
): Promise<TravelDay> {
  const web = await startFixtureWeb(t);
  const sites = travelSites();
  o.sites?.(sites);
  servesTravel(web, sites);
  const moves: Move[] = [];
  const heard: string[] = [];
  const parts = travelParts(web);
  const swap: typeof parts = (m, root) => parts(o.swap?.(m) ?? m, root);
  const d = await teachDay(t, {
    ...{ web, browser: testChrome(web), swap, writes: () => TRIP, clockOff: fromJanuary() },
    ...(o.vaultUse === undefined ? {} : { vaultUse: o.vaultUse }),
    chat: decidesBy(
      (words) => (words.startsWith('When I give you') ? { as: 'task' } : (o.decides?.(words) ?? null)),
      (seen) => {
        // After five failures in a row the work goes on in a new leg. What was done until then is no move of a test.
        if (asksCheckpoint(seen)) return says(checkpoint('some places were tried', 'the other places'));
        heard.push(plainOf(seen));
        const next = moves.shift();
        return next === undefined
          ? says('All right.')
          : typeof next === 'function'
            ? next(plainOf(seen))
            : next;
      },
    ),
  });
  assert.equal(await d.host.need('browser'), 'ready');
  assert.equal(await d.host.need('task-lookup'), 'ready');
  await o.before?.(d);
  if (o.isTaught !== false) {
    assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-8).join(''));
    const task = d.task('trip-search');
    assert.equal(task?.sources.length, 5, JSON.stringify(task));
  }
  const bodyOf = (kind: string, run: string): JsonObject =>
    JSON.parse(
      d
        .rows('SELECT body FROM cards WHERE kind = ? AND run_id = ?', kind, run)
        .map((x) => String(x['body']))[0] ?? '{}',
    ) as JsonObject;
  return {
    ...{ ...d, web, sites, heard },
    async asks(thread, words, ...given) {
      moves.splice(0, moves.length, ...given);
      const { runId } = (await d.phone.send(thread, words)) as { runId: string };
      return { run: runId, state: await d.settled(runId) };
    },
    signsIn: () => signsInAt(d),
    cardLines: (run) => (bodyOf('progress', run)['steps'] ?? []) as { label: string; state: string }[],
    table: (run) =>
      String(
        d.rows('SELECT v.body FROM views v JOIN cards c ON c.id = v.card_id WHERE c.run_id = ?', run)[0]?.[
          'body'
        ],
      ),
    hitsAt: (host) =>
      web.asked.filter((a) => a.host === host && a.path !== '/favicon.ico').map((a) => a.path),
  };
}
