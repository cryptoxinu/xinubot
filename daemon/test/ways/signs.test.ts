import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerSigns, pricesIn } from '../../src/ways/answers.ts';
import { mark, removedAll } from '../../src/ways/known.ts';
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

test('ways.signs: "no problem" is a yes, and to take something back says nothing of prices', () => {
  const by = { at: DAY, ref: 'crd_1', threadId: 'thr_1' };
  const said = (prompt: string, answer: string): string[] =>
    answerSigns({ prompt, options: [], answer }, by).map((x) => `${keyText(x.key)} ${x.side}`);
  const costs = 'It costs €80. Shall I book it?';
  for (const yes of ['No problem, book it', 'No worries, go ahead', 'Not a problem', 'Yes', 'Fine'])
    assert.deepEqual(said(costs, yes), ['amount:eur yes'], yes);
  for (const no of ['No', "Don't book it", 'No, too much', 'Leave it'])
    assert.deepEqual(said(costs, no), ['amount:eur no'], no);
  for (const both of ['No, book it for Friday', "Don't worry, go ahead", 'Yes, but not at that price', 'Hm'])
    assert.deepEqual(said(costs, both), [], both);
  for (const back of [
    'Shall I cancel the hotel? It costs €80.',
    'Do you want me to refund the €80?',
    'You get €80 back. Shall I accept it?',
    'Shall I return the shoes for €80?',
  ])
    for (const answer of ['No', 'Yes']) assert.deepEqual(said(back, answer), [], back);
  assert.deepEqual(
    said('A return ticket with free cancellation is €80. Shall I book it?', 'No'),
    ['amount:eur no'],
    'words of a purchase',
  );
  const when = { prompt: 'Which meeting shall I cancel?', options: ['9:00', '14:30'], answer: '9:00' };
  assert.deepEqual(answerSigns(when, by), []);
  const button = { prompt: costs, options: ['Yes', 'Cancel'], answer: 'Yes' };
  assert.equal(answerSigns(button, by).length, 1, '"Cancel" on a button');
});

test('ways.signs: an order of theirs is no yes to something that a bot wanted', (t) => {
  const s = waysLab(t);
  const { runId } = s.chat();
  for (let i = 0; i < 8; i += 1)
    s.put('actions', {
      ...{ id: s.newId('act'), run_id: runId, bot: 'main', space: 'work', state: 'confirmed' },
      ...{ tool: 'files', operation: 'move', facts: { order: 'msg_1' }, authorised_by: 'policy' },
    });
  assert.deepEqual(told(s), []);
});

test('ways.signs: a draft that lapsed says nothing, and one that they threw away does', (t) => {
  const s = waysLab(t);
  s.person('Ilse Brandt', 'ilse@example.com');
  const { threadId, runId } = s.chat();
  const drafts = (state: string): void => {
    for (let i = 0; i < 5; i += 1) {
      const card = s.newId('crd');
      s.put('cards', {
        ...{ id: card, thread_id: threadId, kind: 'draft', state: 'resolved', created_by: 'engine' },
        ...{ resolved_by: PHONE, resolved_at: s.clock.now() },
      });
      s.put('drafts', {
        ...{ id: s.newId('drf'), card_id: card, thread_id: threadId, run_id: runId, space: 'work', state },
        ...{
          channel: 'mail',
          newest_message_id: 'm1',
          context: { recipients: [{ handle: 'ilse@example.com' }] },
        },
      });
    }
  };
  drafts('expired');
  assert.deepEqual(told(s), []);
  drafts('discarded');
  assert.deepEqual(told(s), ['You leave messages from Ilse Brandt without an answer.']);
});

test('ways.signs: after "Remove everything" only what they do since counts', async (t) => {
  const s = waysLab(t);
  morning(s, 6);
  later(s, 6);
  assert.ok(told(s).includes(EARLY));
  s.store.tx((tx) => {
    removedAll(tx, 'work', s.clock.now());
  });
  assert.deepEqual(told(s), []);
  await s.clock.advance(10 * DAY);
  morning(s, 6);
  later(s, 6);
  assert.ok(told(s).includes(EARLY));
});

test('ways.signs: what was done on an old phone still counts, and nothing of one that was lost', (t) => {
  const s = waysLab(t);
  morning(s, 6);
  later(s, 6);
  s.sql("UPDATE devices SET state = 'revoked' WHERE id = ?", PHONE);
  assert.ok(told(s).includes(EARLY));
  s.sql('UPDATE devices SET lost = 1 WHERE id = ?', PHONE);
  assert.deepEqual(told(s), []);
});

test('ways.signs: what was kept of somebody before two entries became one still counts', (t) => {
  const s = waysLab(t);
  const omar = s.person('Omar Haddad', 'omar@example.com');
  const before = s.person('O. Haddad', 'haddad@example.com');
  const account = s.newId('acc');
  s.put('accounts', { id: account, space: 'work', kind: 'mail', label: 'Mail', state: 'ok' });
  for (let i = 0; i < 5; i += 1)
    s.put('way_past', {
      ...{ account_id: account, ref: `r${i}`, space: 'work', entity_id: before, took_ms: 600_000 },
    });
  s.sql('UPDATE entities SET merged_into = ? WHERE id = ?', omar, before);
  assert.deepEqual(told(s), ['You answer Omar Haddad within the hour.']);
});
