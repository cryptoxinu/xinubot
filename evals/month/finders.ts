import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { TestContext } from 'node:test';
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
    close(tx: Tx, f: Find, why: string): void;
    act(tx: Tx, id: string, what: { state: 'undo' }, by: { who: 'owner' }): { find: Find };
  };
}
interface Guess {
  kind: string;
  make(line: string | null): Candidate | null;
}
interface Ports {
  findLab(t: TestContext): Promise<Lab>;
  readOf(input: object): object;
  guessesIn(read: object): Guess[];
  decided(options: object): { chosen: { guess: Guess; line: string | null }[] };
  isReceiptOf(read: object, f: Find): boolean;
  conflictsIn(events: object[], clock: object): Candidate[];
  birthdayOf(e: object, clock: object): Candidate | null;
  repeats(samples: object[], space: string, now: number, zone: string): Candidate[];
  changed(tx: Tx, finds: Lab['finds'], account: string, space: string, events: object[], clock: object): void;
}
const paths = [
  'test/finders/support/read',
  'test/finders/support/lab',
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
function candidates(p: Plant, api: Ports, lab: Lab, scripted: boolean): Candidate[] {
  const { time: now, index, kind, day } = p,
    clock = { now, zone };
  const mail = letter(p);
  if (mail) {
    const r = { ...api.readOf({ ...mail, account: ACCOUNTS.mail }), ...clock, today: days[day]?.toString() };
    // The scripted verdict supplies only a classification. Code still has to find the day, amount and source.
    const verdict = scripted
      ? { kinds: kind === 'outside' || kind === 'decoy' ? [] : [{ is: kind, line: null }] }
      : null;
    return api
      .decided({ guesses: api.guessesIn(r), verdict })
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

export async function findMonth(t: TestContext, scripted: boolean) {
  const missing = paths.filter((p) => !existsSync(p));
  if (missing.length) {
    t.diagnostic(
      'WAITING for wave28/today and wave28/today-rest: ' +
        missing.map((p) => p.pathname.split('/').at(-1)).join(', ') +
        '. No finder score.',
    );
    return;
  }
  const api = Object.assign(
    {},
    ...(await Promise.all(paths.map((p) => import(p.href) as Promise<object>))),
  ) as Ports;
  const x = await api.findLab(t);
  const { b } = x.lab;
  b.tx((tx) => {
    for (const kind of ['mail', 'calendar'] as const)
      tx.prepare(
        "INSERT INTO accounts (id,space,kind,label,state,paused,binding,generation,rev,config,created_at) VALUES (?,'personal',?,?,'ok',0,1,1,1,'{}',0)",
      ).run([ACCOUNTS[kind], kind, kind]);
  });
  const rows: Seen[] = [];
  let closed = 0;
  for (const plant of plants) {
    b.clock.set(plant.time - b.clock.now());
    const seen = new Set(x.all().map((f) => f.id));
    const candidatesFound = candidates(plant, api, x, scripted);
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
        const receipt = api.readOf({
          ...letter(plant),
          text: 'Thank you for your payment of €49.00 for invoice INV-' + (20930 + plant.index) + '.',
        });
        if (!api.isReceiptOf(receipt, f)) continue;
        b.tx((tx) => x.finds.close(tx, f, 'Receipt'));
        assert.equal(x.all().find((row) => row.id === f.id)?.state, 'closed');
        const undone = b.tx((tx) => x.finds.act(tx, f.id, { state: 'undo' }, { who: 'owner' }));
        assert.equal(undone.find.state, f.state);
        closed++;
      }
    }
  }
  assert.equal(x.lab.runs().length, 0, 'no model work by the finder');
  assert.equal(b.cards('reminder').length, 0);
  assert.equal(b.read((r) => r.prepare('SELECT count(*) AS n FROM actions').get([]))?.['n'], 0);
  t.diagnostic((scripted ? 'scripted' : 'no key') + ' found/missed/false by kind: ' + measured(rows));
  t.diagnostic(checkSignals(rows, scripted));
  assert.ok(closed >= 8, 'at least eight of nine linked receipts, each reversible');
}
