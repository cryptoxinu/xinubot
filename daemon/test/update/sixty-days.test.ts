import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DateRow, HealthResult, Json, JsonObject } from '@xinu/proto';
import { ROOT } from '../../../tools/src/lib.ts';
import type { Have } from '../../../tools/src/upkeep/have.ts';
import { writeIssue } from '../../../tools/src/upkeep/issue.ts';
import { readList } from '../../../tools/src/upkeep/list.ts';
import { type Ask, lookAround } from '../../../tools/src/upkeep/look.ts';
import { parsed } from '../../../tools/src/workflows.ts';
import { issues } from '../../../tools/test/upkeep/issues.ts';
import { morningItems, morningTold } from '../../src/attention/morning.ts';
import { registerConnection } from '../../src/connections/registry.ts';
import { insertRow } from '../../src/connections/rows.ts';
import type { Known } from '../../src/update/ages.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
import { updating } from '../support/updating.ts';
import { says } from '../support/used-daemon.ts';

const DAY = 24 * 60 * 60_000;
/** The third of a month comes three times in the 60 days after it. */
const BEGINS = Date.parse('2027-02-02T12:00:00Z');
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The day of the month on which GitHub begins the look. */
function dayOfTheLook(): number {
  const flow = parsed(readFileSync(join(ROOT, '.github/workflows/upkeep.yml'), 'utf8')) as {
    on: { schedule: { cron: string }[] };
  };
  const [cron = ''] = flow.on.schedule.map((s) => s.cron);
  const [, , day, month, weekday] = cron.split(' ');
  assert.deepEqual([month, weekday], ['*', '*'], 'once a month');
  return Number(day);
}

test('60 days: each date that ends is said once and in time, there is one issue, and a usual release sends nothing', async (t) => {
  const k: Known = {
    ages: { node: { major: 26, ends: '' }, models: [] },
    proofEnds: 0,
    listsRead: 0,
    builtAt: 0,
  };
  const ofTheMac: DateRow[] = [];
  let epochNow = (): number => 0;
  const apple = await new FakePush().open(t);
  const u = await updating(t, [says('Here I am.')], {
    clockOff: BEGINS - Date.now(),
    ages: () => k,
    apple: apple.options,
    secrets: { 'push.apns': PUSH_SECRET },
    fixtures: {
      'system.health': (): Json => {
        const health: HealthResult = {
          ...{ schemaVersion: 1, appVersion: '1.0.0', macosBuild: 'fake', bootTime: 0, epoch: epochNow() },
          ...{
            namespaces: [],
            posture: [],
            dates: ofTheMac,
            loadPerCore: 0.1,
            freeDiskBytes: 100 * 1000 ** 3,
          },
        };
        return health as unknown as Json;
      },
    },
    rules: () =>
      registerConnection({
        ...{ id: 'plain', name: 'Plain', group: 'other', accountKind: 'mcp', route: 'built_in' },
        ...{ signIn: 'none', can: { reads: ['your notes'], asks: [] }, removeBy: 'do nothing.' },
        identity: () => Promise.resolve(null),
        proof: () => Promise.resolve({ account: 'x', item: 'x' }),
        health: () => Promise.resolve(null),
      }),
  });
  const { d, shelf } = u;
  epochNow = () => d.mac.memory.epoch ?? 0;
  await d.ask(await d.thread(), 'Are you there?');

  // One end for every source that the running daemon has, each in the middle of a day.
  const from = d.host.clock.now();
  const on = (day: number): number => from + (day - 0.5) * DAY;
  const action = 'Do it.';
  Object.assign(k.ages.node, { ends: dayOf(from + 70 * DAY) });
  k.ages.models.push({ maker: 'One', ends: [{ on: dayOf(from + 30 * DAY), ids: ['main'] }] });
  Object.assign(k, { proofEnds: on(50), listsRead: from - 60 * DAY, builtAt: from - 100 * DAY });
  ofTheMac.push(
    { kind: 'mac_profile', name: 'Mac profile', at: on(24), action },
    { kind: 'network_key', name: 'Private-network key', at: on(40), action },
    { kind: 'membership', name: 'Developer membership', at: on(60), action },
  );
  const box = new PhoneBox();
  await d.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    ...{ pushKey: box.pushKey, buildExpiresAt: on(55) },
  });
  const relay = d.phone.own({ kind: 'link_relay', url: 'https://relay.example/', billDay: 14 });
  await d.phone.change('PUT', '/link/relay', { authority: relay as unknown as JsonObject });
  d.store.tx((tx) =>
    insertRow(tx, d.host.clock, {
      ...{ id: `acc_${'7'.repeat(26)}`, space: 'personal', kind: 'mcp', label: 'Notes', config: {} },
      state: 'ok',
      connection: {
        ...{ service: 'plain', inForce: 1, since: from },
        deadlines: [{ kind: 'sign_in', at: on(48) }],
      },
    }),
  );

  // Each day the daemon looks through its dates by its own timer, and this only listens.
  const dates = d.host.port('dates');
  const read = t.mock.method(dates, 'read');
  const looks = (): number => read.mock.calls.filter((c) => c.arguments[0] === 'announced').length;
  const cards = (what: string): Record<string, unknown>[] =>
    d.rows(`SELECT id, json_extract(body, '$.text') AS text FROM cards WHERE ${what} ORDER BY rowid`);

  /** The next due time is written before a job runs, and they run one by one: none is due, so all but the last have ended. */
  const areDue = (): boolean =>
    d.rows(
      "SELECT 1 FROM system_jobs WHERE next_due_at <= ? AND (schedule GLOB 'daily*' OR schedule GLOB 'weekly*')",
      d.host.clock.now(),
    ).length > 0;

  /** What rings has to be gone before the day is: it is worth telling for a day alone. */
  const isOut = (): boolean =>
    apple.busy === 0 &&
    d.rows(
      "SELECT 1 FROM pushes WHERE state = 'sending' OR state = 'waiting' AND due_at <= ?",
      d.host.clock.now(),
    ).length === 0;

  const theLook = dayOfTheLook();
  const { send, there, sent } = issues();
  const have = (): Have => ({
    ...{ node: '26.15.0', systems: [], xcode: '', actions: [], swift: [], programs: [] },
    packages: [{ name: '@some/thing', have: '1.0.0' }],
    roots: { a: [{ rawBytes: 'one' }] },
    ends: [
      { name: 'node', have: '26', on: k.ages.node.ends },
      ...k.ages.models.flatMap((m) =>
        m.ends.flatMap((e) => e.ids.map((name) => ({ name, have: 'listed', on: e.on }))),
      ),
    ],
    read: [{ file: 'daemon/data/vendor-models.json', on: dayOf(k.listsRead) }],
  });
  const ask: Ask = (url) => {
    if (url.endsWith('README.md')) return Promise.resolve('Ask for `ubuntu-24.04`.');
    const pages: [string, object][] = [
      ['trusted_root.json', { a: [{ rawBytes: 'one' }] }],
      ['index.json', [{ version: 'v26.15.0', date: dayOf(from - 30 * DAY), security: false }]],
      ['@some%2fthing', { time: { '1.0.0': dayOf(from - 90 * DAY), '1.1.0': dayOf(from - 20 * DAY) } }],
    ];
    const page = pages.find(([end]) => url.endsWith(end))?.[1];
    return page === undefined ? Promise.reject(new Error(url)) : Promise.resolve(JSON.stringify(page));
  };

  const known = new Set(cards("json_extract(body, '$.code') = 'date_near'").map((c) => c['id']));
  const [said, signIns, lines]: [[number, string][], number[], string[]] = [[], [], []];
  const months: string[] = [];
  for (let day = 1; day <= 60; day += 1) {
    if (day === 12) shelf.put('1.2.0');
    if (day === 33) shelf.put('1.3.0');
    const before = looks();
    await d.waited(DAY);
    await until(`the look of day ${day}`, () => looks() > before && !areDue());
    if (day === 45) await until('the card of the sign-in', () => cards("kind = 'sign_in'").length > 0);
    for (const { id, text } of cards("json_extract(body, '$.code') = 'date_near'")) {
      if (known.has(id)) continue;
      known.add(id);
      said.push([day, String(text)]);
    }
    if (cards("kind = 'sign_in'").length > signIns.length) signIns.push(day);
    await until(`all of day ${day} has gone out`, isOut);
    const morning = d.store.readTx(morningItems).map((i) => i.title);
    if (morning.length > 0) d.store.tx(morningTold);
    lines.push(...morning);
    const now = d.host.clock.now();
    if (new Date(now).getUTCDate() === theLook) {
      const list = await lookAround({ have: have(), ask, faults: () => Promise.resolve([]), now });
      assert.deepEqual(list.unread, []);
      await writeIssue(send, readList(JSON.stringify(list)));
      months.push(there[0]?.body ?? '');
    }
    if (day === 9)
      assert.deepEqual(
        (await u.status()).upkeep?.map((r) => r.kind),
        ['mac_profile', 'model_end', 'update_proof', 'phone build', 'membership'],
        'they stand on the page before anybody is told',
      );
  }

  assert.equal(looks(), 60, 'one look a day');
  const near = (name: string): string => `${name}: the date is in 14 days.`;
  const begins: [number, string][] = [
    [10, near('Mac profile')],
    [16, near('The model main')],
    [20, 'Nobody has looked after Xinu Bot since October 2026. It still works'],
    [26, near('Private-network key')],
    [36, near('What proves where an update comes from')],
    [41, near('Xinu Bot on A phone')],
    [46, near('Developer membership')],
    [56, near('Node, on which Xinu Bot runs')],
  ];
  assert.deepEqual(
    said.map(([day, text], i) => [day, text.slice(0, begins[i]?.[1].length)]),
    begins,
  );
  assert.deepEqual(signIns, [45], 'the end of a sign-in has a card of its own, three days ahead');
  const { rows, notKnown } = dates.read();
  assert.deepEqual(notKnown, []);
  const kinds = new Set(rows.map((r) => r.kind));
  // Each month the bill stands in the list, and nobody is told of it.
  for (const kind of ['relay_bill', 'price_list', 'connection']) assert.ok(kinds.has(kind), kind);

  // GitHub has begun three times, and there is one issue, which says what is so on that day.
  assert.equal(months.length, 3);
  assert.deepEqual([there.length, there[0]?.state], [1, 'open']);
  assert.equal(sent.filter((s) => s.startsWith('POST')).length, 1);
  assert.match(months[0] ?? '', /`main` ends on /);
  assert.doesNotMatch(months[0] ?? '', /`node` ends on /);
  assert.match(months[2] ?? '', /`node` ends on /);

  // The daemon has found both releases by itself. Nothing rang for them, and each is one line for the morning.
  const rang = await Promise.all(apple.alerts.map((p) => box.open(d.phone.id, p.payload)));
  assert.deepEqual(
    rang.map((p) => p.kind),
    ['sign_in'],
    JSON.stringify(rang),
  );
  assert.deepEqual(cards("json_extract(body, '$.code') LIKE 'update%'"), []);
  assert.deepEqual(
    lines,
    ['1.1.0', '1.2.0', '1.3.0'].map((v) => `Version ${v} of Xinu Bot is there`),
  );
});
