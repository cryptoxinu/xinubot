import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mark } from '../../src/ways/known.ts';
import { answerSigns, pricesIn } from '../../src/ways/signs.ts';
import { keyText } from '../../src/ways/types.ts';
import { sentence } from '../../src/ways/words.ts';
import { DAY, PHONE, STRANGE, type WaysLab, waysLab } from './support/lab.ts';

const told = (s: WaysLab, space?: string): string[] => {
  const { ways } = s.known(space);
  return s.look((_, __, nameOf) => ways.map((w) => sentence(w, 'you', nameOf) ?? '-').toSorted(), space);
};
const EARLY = 'You take no meetings before 10:00.';
/** Tuesdays to Thursdays, so that no day stands out. */
const morning = (s: WaysLab, n: number, o: Partial<Parameters<WaysLab['event']>[0]> = {}): string[] =>
  Array.from({ length: n }, (_, i) =>
    s.event({ at: `2026-01-0${6 + (i % 3)}T09:00`, decision: 'deny', daysAgo: i, ...o }),
  );
const later = (s: WaysLab, n: number): string[] =>
  Array.from({ length: n }, (_, i) =>
    s.event({ at: `2026-01-0${6 + (i % 3)}T10:00`, decision: 'once', daysAgo: i }),
  );

test('ways.signs: signed and declined cards teach times, and a purge takes that back at once', (t) => {
  const s = waysLab(t);
  const no = morning(s, 6);
  later(s, 6);
  assert.ok(told(s).includes(EARLY));
  assert.ok(told(s).includes('You make meetings 30 minutes long.'));
  s.store.tx((tx) => {
    const purge = tx.prepare(`UPDATE actions SET target = '{"purged":true}' WHERE id = ?`);
    for (const id of no) purge.run([id]);
  });
  assert.ok(!told(s).includes(EARLY));
});

test('ways.signs: only the owner teaches: no strange device, no private chat, no other space, no bot alone', (t) => {
  const s = waysLab(t);
  later(s, 6);
  morning(s, 6, { by: STRANGE });
  morning(s, 6, { chat: s.chat({ privateTo: PHONE }) });
  morning(s, 6, { space: 'personal' });
  const alone = s.chat();
  for (let i = 0; i < 6; i += 1)
    s.put('actions', {
      ...{
        id: s.newId('act'),
        run_id: alone.runId,
        bot: 'main',
        space: 'work',
        tool: 'calendar',
        operation: 'create',
      },
      target: { act: 'create', after: { start: { kind: 'timed', at: '2026-01-06T07:00', timeZone: 'UTC' } } },
      ...{ state: 'confirmed', authorised_by: 'policy' },
    });
  assert.ok(!told(s).includes(EARLY));
  assert.ok(told(s, 'personal').some((x) => x.startsWith('You take no meetings before')));
  // The owner takes the word back that a device is theirs, and what it did is no act of theirs from then on.
  morning(s, 6);
  assert.ok(told(s).includes(EARLY));
  s.sql('UPDATE devices SET disowned_at = 1 WHERE id = ?', PHONE);
  assert.deepEqual(told(s), []);
});

test('ways.signs: a press on Undo turns the yes before it into a no', (t) => {
  const s = waysLab(t);
  const made = later(s, 5);
  assert.ok(told(s).includes('You say yes when a bot wants to add an event.'));
  for (const id of made) {
    const { threadId } = s.chat();
    const card = s.newId('crd');
    s.put('cards', {
      ...{ id: card, thread_id: threadId, kind: 'notice', state: 'resolved', created_by: 'engine' },
      action_id: id,
    });
    s.put('way_presses', { ref: card, kind: 'undo', device_id: PHONE });
  }
  assert.ok(told(s).includes('You say no when a bot wants to add an event.'));
});

test('ways.signs: people are found by their address, and one who is gone is spoken of no more', (t) => {
  const s = waysLab(t);
  const ilse = s.person('Ilse Brandt', 'ilse@example.com');
  for (let i = 0; i < 5; i += 1)
    s.event({ at: `2026-01-0${5 + i}T1${i}:00`, decision: 'once', with: ['ilse@example.com'] });
  assert.ok(told(s).includes('You take the meetings with Ilse Brandt.'));
  s.sql("UPDATE entities SET name = 'Ilse Kern' WHERE id = ?", ilse);
  assert.ok(told(s).includes('You take the meetings with Ilse Kern.'));
  s.sql('DELETE FROM entities WHERE id = ?', ilse);
  assert.ok(!told(s).some((x) => x.includes('Ilse')));
});

test('ways.signs: past mails count only while their account is there', (t) => {
  const s = waysLab(t);
  const omar = s.person('Omar Haddad', 'omar@example.com');
  const account = s.newId('acc');
  s.put('accounts', { id: account, space: 'work', kind: 'mail', label: 'Mail', state: 'ok' });
  for (let i = 0; i < 5; i += 1)
    s.put('way_past', {
      account_id: account,
      ref: `r${i}`,
      space: 'work',
      entity_id: omar,
      took_ms: 600_000,
    });
  assert.deepEqual(told(s), ['You answer Omar Haddad within the hour.']);
  s.sql("UPDATE accounts SET state = 'removing'");
  assert.deepEqual(told(s), []);
});

test('ways.signs: an area that is off is not read, and what was removed is marked', (t) => {
  const s = waysLab(t);
  morning(s, 6);
  later(s, 6);
  s.store.tx((tx) => mark(tx, { space: 'work', key: 'scheduling', state: 'off' }, s.clock.now()));
  const { signs, ways } = s.known();
  assert.ok(signs.every((x) => x.key.name === 'do' || x.key.name === 'each'));
  assert.ok(ways.every((w) => w.key.name === 'do' || w.key.name === 'each'));
});

test('ways.signs: options with prices, times and lengths, and only what code reads for certain', () => {
  const by = { at: DAY, ref: 'crd_1', threadId: 'thr_1' };
  const signs = (prompt: string, options: string[], answer: string): string[] =>
    answerSigns({ prompt, options, answer }, by).map((x) =>
      `${keyText(x.key)} ${x.side} ${x.n ?? ''}`.trim(),
    );
  const trains = ['Slow, €19', 'Fast, €49.50', 'First class, 1.129,00 €'];
  assert.deepEqual(signs('Which train?', trains, 'Slow, €19'), ['price low']);
  assert.deepEqual(signs('Which train?', trains, 'Fast, €49.50'), ['price middle']);
  assert.deepEqual(signs('Which train?', trains, 'First class, 1.129,00 €'), ['price high']);
  assert.deepEqual(signs('Which train?', trains, 'None of them'), []);
  assert.deepEqual(signs('Which?', ['A, €5', 'B, $5'], 'A, €5'), [], 'two currencies are no comparison');
  assert.deepEqual(signs('It costs €80. Shall I book it?', ['Yes', 'No'], 'No'), ['amount:eur no 80']);
  assert.deepEqual(signs('€80 now or €90 later?', ['Yes', 'No'], 'No'), []);
  assert.deepEqual(signs('When shall we meet?', ['9:00', '14:30'], '14:30'), [
    'start no 540',
    'end no 540',
    'start yes 870',
    'end yes 870',
  ]);
  assert.deepEqual(signs('How long is the meeting?', ['25 minutes', '1 hour'], '25 minutes'), ['length 25']);
  assert.deepEqual(signs('Which film?', ['9:00', '14:30'], '14:30'), [], 'no meeting');
  assert.deepEqual(pricesIn('$1,299.50, 1.299,50 EUR and 12 eggs'), [
    { n: 1299.5, currency: 'usd' },
    { n: 1299.5, currency: 'eur' },
  ]);
});
