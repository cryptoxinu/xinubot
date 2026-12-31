import { StoredCorrespondents } from '../../daemon/src/policy/correspondents.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { TestContext } from 'node:test';
import type { DaemonModule } from '../../daemon/src/host.ts';
import type { Tx } from '../../daemon/src/store/index.ts';
import { HOUR, type SchedulerLab } from '../../daemon/test/support/scheduler-lab.ts';
import { ACCOUNTS } from '../../daemon/test/support/triggers-lab.ts';
import { at, days, zone } from './calendar.ts';
import { type Plant, type Seen, checkSignals, letter, plants, measured } from './signals.ts';

// The contracts on wave28/today-rest. The base predates the finder modules. Resolve these at run time so
// that absence can be reported and a present but broken module fails the test.
interface Candidate {
  kind: string;
  fields: { day?: string; amount?: { minor: number } };
}
interface Find extends Candidate {
  id: string;
  state: string;
  cardId: string | null;
}
interface Lab {
  lab: SchedulerLab;
  all(): Find[];
  sweep(): void;
  finds: {
    offer(tx: Tx, c: Candidate): string;
    sweep(tx: Tx): void;

    act(tx: Tx, id: string, what: { state: 'undo' }, by: { who: 'owner' }): { find: Find };
  };
}
interface Ports {
  attentionModule(): DaemonModule;
  findersModule(): DaemonModule;
  Finds: new (host: object) => Lab['finds'];
  findsWhere(r: object, where: string, params: string[]): Find[];
  MailLook: new (parts: object) => { run(): Promise<void> };
  readOf(input: object): object;

  CalendarLook: new (parts: object) => { run(): Promise<void> };
  repeats(samples: object[], space: string, now: number, zone: string): Candidate[];
}
const paths = [
  'test/finders/support/read',
  'src/attention/module',
  'src/finders/module',
  'src/finders/rows',
  'src/finders/book',
  'src/finders/kinds/mail',
  'src/finders/look-mail',
  'src/finders/look-calendar',
  'src/finders/repeats',
].map((file) => new URL('../../daemon/' + file + '.ts', import.meta.url));
const account = ACCOUNTS.calendar;
function event(p: Plant, id: string, offset: number, birthday = false) {
  const day = days[p.day] ?? assert.fail();
  const startUtc = at(day.add({ days: 2 }), birthday ? 0 : id === 'Tour' ? 17 : 13) + offset;
  return {
    space: 'personal',
    e: {
      id: id + p.index,
      accountId: account,
      calendarId: 'calendar',
      isMine: true,
      attendees: [],
      status: 'confirmed',
      title: birthday ? 'Robin ' + p.index + ' birthday' : id + ' ' + p.index,
      start: { kind: birthday ? 'day' : 'timed' },
      startUtc,
      endUtc: startUtc + HOUR,
    },
  };
}
type Event = ReturnType<typeof event>['e'];
async function calendarLook(api: Ports, x: Lab, events: Map<string, Event>, ...added: Event[]) {
  const { b } = x.lab;
  const h = b.f.host ?? assert.fail();
  for (const e of added) events.set(e.id, e);
  const calendar = {
    zone: () => zone,
    accounts: (space: string) => (space === 'personal' ? [{ id: account, space, config: {} }] : []),
    list: (_a: object, q: { start: number; end: number }) =>
      Promise.resolve({
        isWhole: true,
        failed: [],
        partly: [],
        events: [...events.values()].filter((e) => e.endUtc > q.start && e.startUtc < q.end),
      }),
  };
  await new api.CalendarLook({
    clock: b.clock,
    store: () => h.store,
    log: () => h.log,
    finds: x.finds,
    calendar: () => calendar,
    mail: () => null,
    isOn: () => true,
  }).run();
}
async function offer(api: Ports, x: Lab, p: Plant, events: Map<string, Event>) {
  if (p.kind === 'conflict')
    return calendarLook(api, x, events, event(p, 'Workshop', 0).e, event(p, 'Reading', HOUR / 2).e);
  if (p.kind === 'birthday') return calendarLook(api, x, events, event(p, 'Birthday', 0, true).e);
  if (p.kind === 'change') {
    for (const offset of [0, HOUR]) await calendarLook(api, x, events, event(p, 'Tour', offset).e);
    return;
  }
  assert.equal(p.kind, 'repeat');
  const d = days[p.day] ?? assert.fail();
  const samples = [2, 1, 0].map((n) => ({
    kind: 'ask',
    text: 'Check garden ' + String.fromCharCode(65 + p.index),
    at: at(d.subtract({ days: n }), 9),
  }));
  const repeats = api.repeats(samples, 'personal', p.time, zone);
  x.lab.b.tx((tx) => {
    for (const c of repeats) x.finds.offer(tx, c);
  });
}
export async function finderModules() {
  if (!existsSync(paths.find((p) => p.pathname.endsWith('/finders/module.ts')) ?? assert.fail()))
    return undefined;
  const api = Object.assign(
    {},
    ...(await Promise.all(paths.map((p) => import(p.href) as Promise<object>))),
  ) as Ports;
  return { api, modules: () => [api.attentionModule(), api.findersModule()] };
}

/** Deliver incoming and outgoing messages through MailLook, including the real cursor and the normal automatic closure. */
interface Read {
  w: { id: string; date: number; sent: boolean };
  m: object;
}
interface Item {
  may: string[];
  lines: string[];
  promised?: string;
}
function scriptedDecision(item: Item) {
  if (item.promised) return { isKept: false };
  const lines = item.lines.join(' ');
  const matches: Record<string, RegExp> = {
    promise: /I'll send you/,
    waits_for_you: /Can you look at page/,
    no_answer: /Could we meet/,
    bill: /Amount due: €49/,
    renewal: /renews on/,
    expiry: /passport expires/,
    delivery: /is arriving on/,
  };
  return {
    kinds: item.may
      .filter((k) => matches[k]?.test(lines))
      .map((is) => ({ is, line: item.lines.find((l) => matches[is]?.test(l)) ?? null })),
  };
}
async function deliver(
  api: Ports,
  x: Lab,
  plant: Plant,
  mailbox: Map<string, Read>,
  scripted: boolean,
  receipt = false,
) {
  const { b } = x.lab;
  const read = api.readOf({
    ...letter(plant),
    account: ACCOUNTS.mail,
    ...(receipt
      ? {
          at: plant.time + 10000,
          text: 'Thank you for your payment of €49.00 for invoice INV-' + (20930 + plant.index) + '.',
        }
      : {}),
  }) as Read;
  mailbox.set(read.w.id, read);
  const h = b.f.host ?? assert.fail();
  if (plant.kind === 'waits_for_you')
    b.tx((tx) =>
      new StoredCorrespondents(() => h.store, b.clock).record(
        tx,
        ACCOUNTS.mail,
        'dana@firm.example',
        plant.time - 86400000,
        'owner',
      ),
    );
  const account = {
    id: ACCOUNTS.mail,
    space: 'personal',
    state: 'ok',
    paused: false,
    config: { address: 'sam@home.example' },
  };
  const empty = () => Promise.resolve([]);
  const box = {
    position: () => Promise.resolve(read.w.id),
    changes: () => Promise.resolve({ ids: [read.w.id], position: read.w.id }),
    search: (_c: object, q: { before?: string; from?: string }) =>
      Promise.resolve(
        q.before
          ? [{ ...read.w, id: 'earlier-' + read.w.id, date: read.w.date - 86400000 }]
          : q.from
            ? []
            : [read.w],
      ),
    sentHeads: () => (read.w.sent ? [read.w] : []),
    message: (_c: object, id: string) =>
      Promise.resolve(mailbox.get(id)?.w ?? assert.fail('unknown message')),
    thread: empty,
    sentTo: empty,
    newestFrom: () => Promise.resolve(null),
  };
  const mail = {
    accounts: (space: string) => (space === 'personal' ? [account] : []),
    message: (_a: object, w: Read['w']) => mailbox.get(w.id)?.m ?? assert.fail('unknown mail'),
    at: (_a: object, fn: (b: object, c: object) => unknown) => fn(box, {}),
  };
  const look = new api.MailLook({
    clock: b.clock,
    store: () => h.store,
    log: () => h.log,
    finds: x.finds,
    mail: () => mail,
    judge: (_space: string, items: Item[]) =>
      Promise.resolve(items.map((i) => (scripted ? scriptedDecision(i) : null))),
    isOn: () => true,
  });
  await look.run();
}
export function findMonth(t: TestContext, api: Ports, lab: SchedulerLab, scripted: boolean) {
  const { b } = lab;
  const rows: Seen[] = [];
  const mailbox = new Map<string, Read>();
  const events = new Map<string, Event>();
  let closed = 0;
  return {
    async day(i: number) {
      const h = b.f.host ?? assert.fail();
      for (const name of ['attention', 'finders']) assert.equal(await h.need(name), 'ready');
      const finds = new api.Finds(h);
      const x: Lab = {
        lab,
        finds,
        all: () => b.read((r) => api.findsWhere(r, '1 ORDER BY created_at, id', [])),
        sweep: () => b.tx((tx) => finds.sweep(tx)),
      };
      for (const plant of plants.filter((p) => p.day === i)) {
        const seen = new Set(x.all().map((f) => f.id));
        if (letter(plant)) await deliver(api, x, plant, mailbox, scripted);
        else await offer(api, x, plant, events);
        x.sweep();
        const found = x.all().filter((f) => !seen.has(f.id));
        rows.push({
          plant,
          found: found.map((f) => f.kind),
          cards: found.filter((f) => f.cardId !== null).length,
        });
        for (const f of found) {
          if (f.kind === 'bill' && plant.kind === 'bill') {
            assert.equal(f.fields.amount?.minor, 4900);
            assert.equal(f.fields.day, '2027-04-20');
            await deliver(api, x, plant, mailbox, scripted, true);
            assert.equal(x.all().find((row) => row.id === f.id)?.state, 'closed');
            const undone = b.tx((tx) => x.finds.act(tx, f.id, { state: 'undo' }, { who: 'owner' }));
            assert.equal(undone.find.state, f.state);
            closed++;
          }
        }
      }
    },
    finish() {
      t.diagnostic((scripted ? 'scripted' : 'no key') + ' found/missed/false by kind: ' + measured(rows));
      t.diagnostic(checkSignals(rows, scripted));
      assert.ok(closed >= 8, 'at least eight of nine linked receipts, each reversible');
    },
  };
}
