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
interface Guess {
  kind: string;
  make(line: string | null): Candidate | null;
}
interface Ports {
  attentionModule(): DaemonModule;
  findersModule(): DaemonModule;
  Finds: new (host: object) => Lab['finds'];
  findsWhere(r: object, where: string, params: string[]): Find[];
  MailLook: new (parts: object) => { run(): Promise<void> };
  readOf(input: object): object;
  guessesIn(read: object): Guess[];
  decided(options: object): { chosen: { guess: Guess; line: string | null }[] };

  conflictsIn(events: object[], clock: object): Candidate[];
  birthdayOf(e: object, clock: object): Candidate | null;
  repeats(samples: object[], space: string, now: number, zone: string): Candidate[];
  changed(tx: Tx, finds: Lab['finds'], account: string, space: string, events: object[], clock: object): void;
}
const paths = [
  'test/finders/support/read',
  'src/attention/module',
  'src/finders/module',
  'src/finders/rows',
  'src/finders/book',
  'src/finders/kinds/mail',
  'src/finders/look-mail',
  'src/finders/kinds/calendar',
  'src/finders/changes',
  'src/finders/repeats',
].map((file) => new URL('../../daemon/' + file + '.ts', import.meta.url));
const account = ACCOUNTS.calendar;
function event(p: Plant, id: string, offset: number, birthday = false) {
  const day = days[p.day] ?? assert.fail();
  const startUtc = at(day, birthday ? 0 : 13) + offset;
  return {
    space: 'personal',
    e: {
      id: id + p.index,
      accountId: account,
      calendarId: 'calendar',
      isMine: true,
      title: birthday ? 'Robin ' + p.index + ' birthday' : id + ' ' + p.index,
      start: { kind: birthday ? 'day' : 'timed' },
      startUtc,
      endUtc: startUtc + HOUR,
    },
  };
}
function candidates(p: Plant, api: Ports, lab: Lab): Candidate[] {
  const { time: now, index, kind, day } = p,
    clock = { now, zone };
  const mail = letter(p);
  if (mail) {
    const r = { ...api.readOf({ ...mail, account: ACCOUNTS.mail }), ...clock, today: days[day]?.toString() };
    // Never pass the expected kind to the decision. Both runs include the keyless check.
    return api
      .decided({ guesses: api.guessesIn(r), verdict: null })
      .chosen.flatMap(({ guess, line }) => guess.make(line) ?? []);
  }
  if (kind === 'conflict')
    return api.conflictsIn([event(p, 'Workshop', 0), event(p, 'Reading', HOUR / 2)], clock);
  if (kind === 'birthday') {
    const c = api.birthdayOf(event(p, 'Birthday', 0, true), clock);
    return c ? [c] : [];
  }
  if (kind === 'repeat') {
    const d = days[day] ?? assert.fail();
    const samples = [2, 1, 0].map((n) => ({
      kind: 'ask',
      text: 'Check garden ' + String.fromCharCode(65 + index),
      at: at(d.subtract({ days: n }), 9),
    }));
    return api.repeats(samples, 'personal', now, zone);
  }
  assert.equal(kind, 'change');
  lab.lab.b.tx((tx) => {
    for (const offset of [0, HOUR])
      api.changed(tx, lab.finds, account, 'personal', [event(p, 'Tour', offset)], clock);
  });
  return [];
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

/** Deliver the receipt through MailLook, including the real cursor and the normal automatic closure. */
async function deliver(api: Ports, x: Lab, plant: Plant) {
  const { b } = x.lab;
  const read = api.readOf({
    ...letter(plant),
    account: ACCOUNTS.mail,
    at: b.clock.now() + 1,
    text: 'Thank you for your payment of €49.00 for invoice INV-' + (20930 + plant.index) + '.',
  }) as { w: { id: string }; m: object };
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
    search: () => Promise.resolve([read.w]),
    sentHeads: () => [],
    message: () => Promise.resolve(read.w),
    thread: empty,
    sentTo: empty,
    newestFrom: () => Promise.resolve(null),
  };
  const mail = {
    accounts: (space: string) => (space === 'personal' ? [account] : []),
    message: () => read.m,
    at: (_a: object, fn: (b: object, c: object) => unknown) => fn(box, {}),
  };
  const h = b.f.host ?? assert.fail();
  const look = new api.MailLook({
    clock: b.clock,
    store: () => h.store,
    log: () => h.log,
    finds: x.finds,
    mail: () => mail,
    judge: empty,
    isOn: () => true,
  });
  await look.run();
}
export function findMonth(t: TestContext, api: Ports, lab: SchedulerLab, scripted: boolean) {
  const { b } = lab;
  const rows: Seen[] = [];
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
        const candidatesFound = candidates(plant, api, x);
        b.tx((tx) => {
          for (const c of candidatesFound) x.finds.offer(tx, c);
        });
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
            await deliver(api, x, plant);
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
