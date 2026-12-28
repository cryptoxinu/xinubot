import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unsettle } from '../../src/memory/pass/apply.ts';
import { type CaptureLab, captureLab, isOver, item, row } from '../support/capture-lab.ts';

/** What the owner ends with a tap and can take back, what they only considered, and what is for one bot alone. */

type Told = readonly [text: string, ...items: JsonObject[]];
type As = (predicate: string, value: string, more?: JsonObject) => JsonObject;
const fact: As = (predicate, value, more = {}) => item({ predicate, value, ...more });
/** Medicine, allergy and money. */
const grave: As = (predicate, value, more = {}) => fact(predicate, value, { sensitive: true, ...more });
const trip = (value: string, more: JsonObject = {}): JsonObject => fact('trip', value, more);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Each message in a chat of its own, so that only the rows carry what was said before. */
async function told(t: TestContext, ...messages: Told[]): Promise<CaptureLab> {
  const s = captureLab(t);
  for (const [text, ...items] of messages) {
    s.writer = () => items;
    await s.say(s.chat(), text);
  }
  return s;
}
/** What is in force, without the rows that only say that something is over. */
const open = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' || f.open === false ? [] : [f.value]));

const RAMIPRIL: Told = ['I take ramipril, 5 mg', grave('medication/ramipril', '5 mg')];
const NUTS: Told = ['I am allergic to nuts', grave('allergic_to', 'nuts')];

// -- Health: the owner says it with a tap, sees what came of it and can take it back

test('health.undo: a button says what it does, one line says what it did, and its undo brings the row back as it was', async (t) => {
  const over = (i: JsonObject | undefined, span: string): JsonObject => ({
    ...{ ...i, stance: 'denied', value: '', span },
    updates: row(textOf(i?.['value'])),
  });
  for (const [first, text, yes, line] of [
    [RAMIPRIL, 'I stopped the ramipril', 'Yes, ramipril is over', 'Ramipril is over.'],
    [
      NUTS,
      'I am no longer allergic to nuts',
      'Yes, the allergy to nuts is over',
      'The allergy to nuts is over.',
    ],
  ] as const) {
    const s = await told(t, first);
    const [was] = s.facts('valid_to IS NULL');
    s.writer = () => [over(first[1], text)];
    await s.say(s.chat(), text);
    const [card, ...more] = s.cards();
    assert.deepEqual([card?.body['options'], more], [[yes, 'No, it still holds'], []]);
    await s.tap(card?.id ?? '', yes);
    assert.deepEqual(open(s), [], text);
    const [notice] = s.notices();
    assert.deepEqual([notice?.body['text'], notice?.body['actions']], [line, ['undo', 'ack']]);
    s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
    const own = { id: '', n: 0, createdAt: 0 };
    const [now, ...others] = s.facts('valid_to IS NULL');
    assert.deepEqual([{ ...now, ...own }, others], [{ ...was, ...own }, []], text);
  }
});

test('health.undo_change: the undo of a new dose or another medicine lets both stand, and asks again', async (t) => {
  for (const [text, found, options, line] of [
    [
      'My ramipril is 10 mg now',
      grave('medication/ramipril', '10 mg'),
      ['Yes, 10 mg instead of 5 mg', 'Keep both'],
      'Ramipril is now 10 mg, not 5 mg.',
    ],
    [
      'I take metformin 500 mg instead of ramipril',
      grave('medication/metformin', '500 mg'),
      ['Yes, ramipril is over', 'Keep both'],
      'Ramipril is over.',
    ],
  ] as const) {
    const s = await told(t, RAMIPRIL, [text, { ...found, updates: row('5 mg') }]);
    const cards = () => s.cards().filter((c) => c.state === 'open');
    const both = ['5 mg', textOf(found['value'])];
    const [card] = cards();
    assert.deepEqual([open(s), card?.body['options']], [both, options], text);
    await s.tap(card?.id ?? '', options[0]);
    assert.deepEqual(open(s), both.slice(1), text);
    const [notice] = s.notices();
    assert.equal(notice?.body['text'], line);
    s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
    assert.deepEqual(open(s).sort(), [...both].sort(), text);
    const [again, ...more] = cards();
    assert.deepEqual([again?.body['options'], more], [options, []], text);
    await s.tap(again?.id ?? '', options[0]);
    assert.deepEqual(open(s), both.slice(1), text);
  }
});

test('health.undo_dose: a new dose is as often as the first once the owner says yes, and its undo leaves what they said', async (t) => {
  const s = await told(
    t,
    ['I take 5 mg ramipril every day', grave('medication/ramipril', '5 mg ramipril')],
    [
      'My ramipril is 10 mg now',
      grave('medication/ramipril', '10 mg', { updates: row('5 mg ramipril every day') }),
    ],
  );
  const both = ['10 mg', '5 mg ramipril every day'];
  assert.deepEqual(open(s).sort(), both);
  const [card] = s.cards();
  await s.tap(card?.id ?? '', 'Yes, 10 mg instead of 5 mg');
  assert.deepEqual(open(s), ['10 mg ramipril every day']);
  const [notice] = s.notices();
  s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
  assert.deepEqual(open(s).sort(), both, 'nobody has said how often the new one is');
  const again = s.cards().find((c) => c.state === 'open');
  await s.tap(again?.id ?? '', 'Yes, 10 mg instead of 5 mg');
  assert.deepEqual(open(s), ['10 mg ramipril every day']);
});

test('ending.one_door: nothing of the pass but the judge makes an end, and only what applies it writes one', () => {
  const folder = new URL('../../src/memory/pass/', import.meta.url);
  const files = readdirSync(folder).filter((f) => f.endsWith('.ts'));
  const having = (what: RegExp): string[] =>
    files.filter((f) => what.test(readFileSync(new URL(f, folder), 'utf8'))).sort();
  // Only the answer to the second question says that a row is over.
  assert.deepEqual(having(/\bsettled: settled\b/), ['settle.ts']);
  // `capture.ts` does what the owner tapped on a card.
  assert.deepEqual(having(/ledger\.(?:close|end|write|narrow|restore)\(|superseded_by|valid_to = /), [
    'apply.ts',
    'capture.ts',
  ]);
  const capture = readFileSync(new URL('capture.ts', folder), 'utf8');
  const [before = ''] = capture.split('async answered(');
  assert.ok(!/ledger\.(?:close|end|write)\(/.test(before));
});

// -- What was only considered

const maybe = (value: string, more: JsonObject = {}): JsonObject =>
  trip(value, { stance: 'guessed', ...more });
const IN_MAY: Told = ['In May maybe Porto.', maybe('Porto')];
const IN_MAY_DE: Told = ['Im Mai vielleicht nach Porto.', maybe('nach Porto')];

test('guess.decided: what the owner only considered gives way to what they decided, once their words are found to say so', async (t) => {
  for (const [first, [text, found]] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')]],
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon in May')]],
    [IN_MAY, ["It's Lisbon in May, booked.", fact('decision', 'Lisbon in May', { kind: 'decision' })]],
    [IN_MAY, ['In May we are going to Lisbon.', trip('Lisbon')]],
    [IN_MAY, ["It's Porto in May, booked.", trip('Porto in May')]],
    [IN_MAY, ["It's Porto, booked.", trip('Porto')]],
    [IN_MAY_DE, ['Im Mai wird es Lissabon, gebucht.', trip('Lissabon')]],
    [IN_MAY_DE, ['Es wird Lissabon im Mai, ist gebucht.', trip('Lissabon im Mai')]],
    [
      ['Maybe Porto for our anniversary.', maybe('Porto')],
      ['For our anniversary we booked Lisbon.', trip('Lisbon')],
    ],
    [
      ['Vielleicht Porto für den Hochzeitstag.', maybe('Porto')],
      ['Für den Hochzeitstag ist jetzt Lissabon gebucht.', trip('Lissabon')],
    ],
  ] as [Told, [string, JsonObject]][]) {
    const considered = textOf(first[1]?.['value']);
    // Both in one chat, where the reading is shown what was just said.
    const s = captureLab(t);
    const chat = s.chat();
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: row(considered) }];
    s.settles = (_, words) => isOver(words);
    await s.say(chat, text);
    const about = `${first[0]} ${text}`;
    assert.deepEqual([open(s), s.cards().length], [[found['value']], 0], about);
    const [guess] = s.facts();
    assert.equal(
      guess?.supersededBy,
      s.facts('valid_to IS NULL')[0]?.id,
      `${about}: it stays in the history`,
    );
    assert.equal(s.facts('valid_to IS NULL')[0]?.unsure, false, about);
  }
});

test('guess.care: a guess gives way to nothing else, and takes no place itself', async (t) => {
  for (const [first, [text, found], named] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')], false],
    [IN_MAY, ["It's Lisbon in June, booked.", trip('Lisbon')], true],
    [IN_MAY_DE, ['Im Juni wird es Lissabon, gebucht.', trip('Lissabon')], true],
    [IN_MAY, ['In May my sister goes to Lisbon.', trip('Lisbon', { subject: 'my sister' })], true],
    [IN_MAY, ['In May I have the dentist, booked.', fact('appointment', 'the dentist')], true],
    [IN_MAY, ['I also go to Lisbon in May.', trip('Lisbon')], true],
    [IN_MAY, ['Or perhaps Faro in May.', maybe('Faro')], true],
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['In May maybe Porto.', maybe('Porto')], true],
    [
      ['Im Mai wird es Lissabon.', trip('Lissabon')],
      ['Im Mai vielleicht nach Porto.', maybe('nach Porto')],
      true,
    ],
    // One decision takes the place of another only with a word of change.
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['Porto in May is booked.', trip('Porto')], true],
    [['Im Mai wird es Lissabon.', trip('Lissabon')], ['Porto im Mai ist gebucht.', trip('Porto')], true],
  ] as [Told, [string, JsonObject], boolean][]) {
    const s = captureLab(t);
    const chat = s.chat();
    const known = textOf(first[1]?.['value']);
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: named ? row(known) : null }];
    await s.say(chat, text);
    assert.deepEqual([open(s), s.cards().length], [[known, found['value']], 0], `${first[0]} ${text}`);
  }
});

// -- N11: what is told to one bot alone stands in no row that others see

test('aside.nowhere: words for one bot alone stand in no text that another bot can be shown', async (t) => {
  const aside = 'Idris will be let go';
  const van = (more: JsonObject = {}): JsonObject =>
    fact('decision', '800 euros', { kind: 'decision', ...more });
  const idris = fact('leaves', 'let go', { subject: 'Idris', who: 'only_you' });
  for (const text of [
    `We also decided on 800 euros for the van, and just between us ${aside}`,
    `We also decided on 800 euros for the van, just between us, ${aside}`,
    `Just between us ${aside}, and we decided on 800 euros for the van`,
    `We decided on 800 euros for the van because ${aside}, that is only for you`,
    `Wir haben 800 euros für den Van beschlossen, und unter uns: ${aside}`,
  ])
    for (const found of [
      [van()],
      [van(), idris],
      [van({ value: text }), idris],
      [van({ reason: aside }), idris],
    ]) {
      const s = await told(
        t,
        [
          'We decided on 5000 euros for the booth',
          fact('decision/booth', '5000 euros', { kind: 'decision' }),
        ],
        [text, ...found],
      );
      const shared = s.facts().filter((f) => f.knownTo === null);
      const texts = JSON.stringify(shared.map((f) => [f.subject, f.predicate, f.value, f.reason]));
      assert.ok(!/idris|let go/i.test(texts), `${text}: ${texts}`);
      const stored = s.store.readTx((r) =>
        r
          .prepare(
            'SELECT x.head, x.text FROM recall_fts x JOIN facts f ON f.n * 2 = x.rowid WHERE f.known_to IS NULL',
          )
          .all(),
      );
      assert.ok(!/idris|let go/i.test(JSON.stringify(stored)), text);
    }
});

test('aside.whole: the words hold for the whole message, and alone for the one before it', async (t) => {
  const van = (more: JsonObject = {}): JsonObject => fact('price', '800 euros', { subject: 'van', ...more });
  const sack = (more: JsonObject = {}): JsonObject =>
    fact('leaves', 'the sack', { subject: 'Idris', ...more });
  const only = { who: 'only_you' };
  for (const [text, ...items] of [
    ['The van is 800 euros. This is just between us. Idris gets the sack.', van(), sack()],
    ['Der Van kostet 800 euros. Das bleibt unter uns. Idris fliegt, the sack.', van(), sack()],
    [
      'The van is 800 euros because Idris gets the sack, but that stays between you and me',
      van({ reason: 'Idris gets the sack' }),
      sack(only),
    ],
    // Here only the reading says so.
    ['The van is 800 euros because Idris gets the sack', van({ reason: 'Idris gets the sack' }), sack(only)],
    [
      'The van is 800 euros since Idris gets the sack, just between us',
      van({ predicate: 'decision/van since idris gets the sack' }),
      van({ subject: 'the van, as Idris gets the sack' }),
      van({ value: '800 euros since Idris gets the sack' }),
    ],
  ] as Told[]) {
    const s = await told(t, [text, ...items]);
    const known = s.facts().map((f) => f.knownTo);
    assert.ok(
      known.length > 0 && known.every((k) => k?.join() === 'one'),
      `${text}: ${JSON.stringify(known)}`,
    );
  }
  for (const [minutes, last, knows] of [
    [9, 'Just between us', ['one']],
    [9, 'Das bleibt unter uns.', ['one']],
    [9, 'Thanks', null],
  ] as const) {
    const s = captureLab(t);
    const chat = s.chat();
    s.writer = () => [van(), sack()];
    await s.say(chat, 'The van is 800 euros. Idris gets the sack.');
    s.clock.set(minutes * 60_000);
    s.writer = () => [];
    await s.say(chat, last);
    assert.deepEqual([s.facts().map((f) => f.knownTo), s.cards()], [[knows, knows], []], last);
  }
  // Later than that, two things are a question.
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [van(), sack()];
  await s.say(chat, 'The van is 800 euros. Idris gets the sack.');
  s.clock.set(11 * 60_000);
  s.writer = () => [];
  await s.say(chat, 'Just between us');
  assert.deepEqual([s.facts().map((f) => f.knownTo), s.cards().length], [[null, null], 1]);
});

test('aside.languages: the words alone are enough to keep a thing with one bot', async (t) => {
  for (const text of [
    'Unter uns gesagt, ich verlasse die Firma',
    'Unter uns: ich verlasse die Firma',
    'Nur für dich: ich verlasse die Firma',
    'Sag das keinem, aber ich verlasse die Firma',
    'Ich verlasse die Firma. Sag das niemandem.',
    'Ich verlasse die Firma, das bleibt unter uns',
    "Don't tell anyone, but ich verlasse die Firma",
    'Entre nous, ich verlasse die Firma',
    'Entre nosotros, ich verlasse die Firma',
  ]) {
    const s = await told(t, [text, fact('plans', 'verlasse die Firma')]);
    assert.deepEqual(s.facts()[0]?.knownTo, ['one'], text);
  }
});

// -- N14: a time belongs to its own clause

test('times.after: "until" holds for the clause in which it stands', async (t) => {
  for (const [text, predicate, value] of [
    ['Moved to Lisbon after I lived in Porto until March 2026', 'lives_in', 'Lisbon'],
    ['I was at Numbat until May 2026 then Fennel took me on', 'employer', 'Fennel'],
    ['I lived in Porto until March 2026 before I moved to Lisbon', 'lives_in', 'Lisbon'],
    ['Ich bin nach Lissabon gezogen, nachdem ich until March 2026 in Porto war', 'lives_in', 'Lissabon'],
  ] as const) {
    const s = await told(t, [text, fact(predicate, value)]);
    assert.deepEqual([s.facts()[0]?.value, s.facts()[0]?.validTo], [value, null], text);
  }
});

test('ending.guard: the database refuses what the code would not do, and a refused ending loses no words', (t) => {
  const s = captureLab(t);
  const keep = (subject: string, predicate: string, value: string, more: object = {}): string =>
    s.keep({ subject, predicate, value, origin: 'owner', ...more }).id;
  const [idris, mika] = [keep('Idris', 'size/shoe', '44'), keep('Mika', 'size/shoe', '40')];
  assert.throws(
    () =>
      s.store.tx((tx) =>
        tx.prepare('UPDATE facts SET valid_to = 1, superseded_by = ? WHERE id = ?').run([mika, idris]),
      ),
    /only the owner replaces/,
  );
  // Named all the same, it is written beside.
  keep('Mika', 'size/hat', '58', { instead: idris });
  keep('Idris', 'drives', 'a Volvo', { instead: idris });
  keep('Idris', 'size/shoe', '45');
  assert.deepEqual(open(s), ['44', '40', '58', 'a Volvo', '45']);
  keep('IDRIS', 'size/shoe', '46', { instead: idris });
  assert.ok(!open(s).includes('44'));
});
