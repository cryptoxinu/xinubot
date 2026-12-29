import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallNow } from '@xinu/proto';
import { sam } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';
import { purges } from '../support/strangers.ts';
import { CALLER, type Desk, desk, notes } from './support/desk.ts';

// What the owner forgets is gone from every place, also when the call still runs. The calendar is theirs, and stays.

const WORD = /quokka/i;
/** Every place in the store that still says it. */
function saying(x: Desk): string[] {
  const tables = ['call_ins', 'call_talks', 'call_lines', 'call_lines_now', 'call_promises'];
  return [...tables, 'cards', 'events', 'messages'].filter((table) =>
    WORD.test(JSON.stringify(x.d.rows(`SELECT * FROM ${table}`))),
  );
}
const idOf = (x: Desk): string => String(x.d.rows('SELECT call_id FROM call_ins')[0]?.['call_id']);
const forgets = async (x: Desk, ref: string): Promise<void> => {
  await purges(x.d.phone, ref);
  await x.d.host.port('purger').idle();
};
/** A caller has an appointment, and has hung up. */
async function visited(x: Desk): Promise<void> {
  await x.answers();
  x.line.thinks = () => ({});
  await x.rings();
  await x.free();
  x.line.thinks = () => ({
    ...{ say: 'Good.', caller: { name: 'Ash Bell', wants: 'To see the quokka.' }, ends: true },
    promise: { kind: 'appointment', what: 'The quokka', slot: 1 },
  });
  x.line.they('The first one, please.');
  const body = await x.over();
  assert.equal(body.promises?.[0]?.state, 'made');
  assert.equal(notes(x.d).length, 1);
}

test('forget.live: a call is forgotten while it runs, and what comes after that brings nothing back', async (t) => {
  const x = await desk(t);
  await x.answers({ appointments: false });
  await x.d.phone.change('POST', '/calls/choice', { keepText: true });
  await x.d.phone.resume();
  x.line.thinks = () => ({
    ...{ say: 'I see.', caller: { name: 'Ash Bell', wants: 'The quokka is ill.' } },
    promise: { kind: 'message', what: 'The quokka is ill' },
  });
  await x.rings();
  x.line.they('This is Ash Bell, the quokka is ill.');
  await until('it is written down', () => (x.now().promises ?? []).length === 1);
  await until('it is said', () => x.line.now().said.includes('I see.'));

  // Nothing here is quicker than the purge: the line tells of its end only after it.
  x.line.before = (q) => {
    if (q === 'hangUp') x.line.they('One more word on the quokka.');
  };
  x.line.owner(true);
  await until('the owner took over', () => x.now().live?.owner === 'on');
  await forgets(x, `cli:${idOf(x)}`);
  await until('the line lets go of it', () => x.line.asked.includes('forget'));
  await until('it is hung up', () => x.line.now().isOver);
  const row = (): Record<string, unknown> => x.d.rows('SELECT * FROM call_ins')[0] ?? {};
  await until('it is over', () => row()['cost_micro'] !== null);
  assert.deepEqual([row()['number'], row()['caller'], row()['note']], [null, '{}', null]);
  assert.deepEqual(saying(x), []);
  assert.deepEqual(notes(x.d), [], 'there is no note of it');
  const [talk] = x.d.rows('SELECT owner, owner_by, needs, needs_until, waits FROM call_talks');
  assert.deepEqual({ ...talk }, { owner: null, owner_by: null, needs: null, needs_until: null, waits: 0 });
  const last = (): CallNow | undefined =>
    x.d.phone.frames('call.now').at(-1)?.frame['payload'] as unknown as CallNow | undefined;
  await until('the apps hear that it is over', () => last()?.over === true);
  assert.deepEqual([last()?.before, last()?.lines], [0, []], 'the apps have no word of it left');
});

test('forget.promise: with an appointment go its card, its note and its text, and the calendar keeps it', async (t) => {
  const x = await desk(t);
  await visited(x);
  const [promise] = x.d.rows('SELECT id FROM call_promises');
  await forgets(x, `clp:${String(promise?.['id'])}`);
  assert.deepEqual(saying(x), []);
  assert.equal(x.d.rows('SELECT id FROM call_promises').length, 0);
  const entries = x.calendars.book(sam).entries.filter((e) => !e.gone);
  assert.deepEqual(
    entries.map((e) => e.title),
    ['Ash Bell: Appointment'],
  );
});

test('forget.account: with its calendar goes a call in which times of it were offered', async (t) => {
  const x = await desk(t);
  await visited(x);
  await forgets(x, `from:${x.accountId}`);
  assert.deepEqual(saying(x), []);
  assert.equal(x.d.rows('SELECT caller FROM call_ins')[0]?.['caller'], '{}');
  assert.doesNotMatch(
    JSON.stringify(x.d.rows('SELECT body, fallback FROM cards')),
    new RegExp(CALLER.slice(2)),
  );
});
