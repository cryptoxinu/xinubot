import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { idMaker } from '../../src/ids.ts';
import { confirm } from '../../src/voices/people-rows.ts';
import { item } from '../support/capture-lab.ts';
import { type ImportLab, importStart, purge } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { lineOf, values } from '../support/take-back-lab.ts';
import { BACKGROUND } from '../support/whole-daemon.ts';

// What the owner says of a thing that an import had with more words is theirs, and holds once the import is taken back
// (L15, rule 39).

const statement = (kind: string, name: string, amount = ''): JsonObject => ({
  kind,
  whose: 'owner',
  name,
  name_words: name,
  only: false,
  amount,
  schedule: '',
  is: 'now',
  how: 'all',
});

// The second reader sees the message alone. Its answer must not come from the first reader's items.
const second = new Map([
  ['I take ramipril.', statement('medication', 'ramipril')],
  ['I take the ramipril with breakfast.', statement('medication', 'ramipril')],
  ['I take 5 mg of ramipril.', statement('medication', 'ramipril', '5 mg')],
  ['I take 10 mg of ramipril.', statement('medication', 'ramipril', '10 mg')],
  ['I am allergic to peanuts.', statement('allergic_to', 'peanuts')],
  ['I have asthma.', statement('condition', 'asthma')],
]);

/** An import on a daemon that reads what the owner says. `say`: a message, and what the reading finds in it. */
async function talking(t: TestContext) {
  let found: JsonObject[] = [];
  const judged: (string | undefined)[] = [];
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const answers = (seen: Seen): Turn => {
    if (seen.model !== BACKGROUND) return says('Fine.');
    const body = seen.blocks.map((b) => b.text ?? '').join('\n');
    const words = /<owner_said>\n([\s\S]*?)\n<\/owner_said>/.exec(body)?.[1];
    // The provider can receive the schema natively or in a final text block.
    if ((seen.schema === null ? body : JSON.stringify(seen.schema)).includes('"statements"')) {
      judged.push(words);
      const answer = second.get(words ?? '');
      return says(JSON.stringify({ statements: answer === undefined ? [] : [answer] }));
    }
    return says(JSON.stringify({ items: words === undefined ? [] : found }));
  };
  const x = await importStart(t, { background: true, answers });
  const { d } = x;
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const say = async (words: string, reading: JsonObject, dose?: string): Promise<string> => {
    const first = item({ sensitive: true, ...reading });
    // In "5 mg of ramipril", "of" is not a schedule.
    found = [dose === undefined ? first : { ...first, care: statement('medication', 'ramipril', dose) }];
    judged.length = 0;
    const run = (await d.phone.send((thread as { id: string }).id, words))['runId'] as string;
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
    assert.deepEqual(judged, [words]);
    found = [];
    return run;
  };
  const bring = async (line: string, word: string): Promise<string> => {
    const { id } = await x.bring({ root: oldFolder(t, { 'MEMORY.md': `- ${line}\n` }) });
    await x.accept(lineOf((await x.list(id)).known, word).proposalId, { confirmReplace: true });
    return id;
  };
  return { x, say, bring };
}
/** What holds with this word in it, and whether the owner has said it themselves. */
const holding = (x: ImportLab, word: string): [string, boolean][] =>
  x.d
    .rows(
      `SELECT value, origin = 'owner' AND source_msg GLOB 'msg_*' AS own FROM facts
         WHERE valid_to IS NULL AND value LIKE ? ORDER BY value`,
      `%${word}%`,
    )
    .map((r) => [String(r['value']), r['own'] === 1]);

const CASES = [
  {
    ...{ name: 'medicine', line: 'The user takes 5 mg of ramipril every morning.', word: 'ramipril' },
    ...{ detail: /5 mg/, words: 'I take ramipril.', predicate: 'medication/ramipril' },
  },
  {
    ...{ name: 'allergy', line: 'Allergic to: peanuts, carries an EpiPen', word: 'peanuts' },
    ...{ detail: /EpiPen/, words: 'I am allergic to peanuts.', predicate: 'allergic_to' },
  },
  {
    ...{ name: 'illness', line: 'Diagnosed with: asthma, worse in winter', word: 'asthma' },
    ...{ detail: /winter/, words: 'I have asthma.', predicate: 'condition' },
  },
];
for (const { name, line, word, detail, words, predicate } of CASES)
  test(`take_back.health: ${name}: what the owner has named themselves holds without what the import knew of it`, async (t) => {
    const { x, say, bring } = await talking(t);
    const id = await bring(line, word);
    await say(words, { predicate, value: word, span: word });
    // Until then nothing that was known of it is lost by their shorter word.
    assert.ok(
      holding(x, word).some(([v]) => detail.test(v)),
      JSON.stringify(holding(x, word)),
    );

    await purge(x, id);
    const [left, ...more] = holding(x, word);
    assert.deepEqual([left?.[1], more], [true, []], JSON.stringify(left));
    assert.doesNotMatch(left?.[0] ?? '', detail);
    assert.equal(x.count('SELECT count(*) FROM facts WHERE value LIKE ?', '%EpiPen%'), 0);
  });

const RAMIPRIL = { predicate: 'medication/ramipril', span: 'ramipril' };

test('import.measured: only a named amount with its registered relation is proposed under that key', async (t) => {
  const x = await importStart(t);
  const plain = [
    'The user takes the ferry.',
    'The user takes £5 for the fare.',
    'The user takes 180 EUR for the ferry.',
    'The user takes EUR 180 for the ferry.',
    'The box holds 5 mg of gold.',
    'No one takes 5 mg of Quokkaril.',
    'The user takes 5 mg of one and 10 mg of another.',
  ];
  const lines = ['The user takes 5 mg of ramipril every morning.', ...plain];
  const { id } = await x.bring({
    root: oldFolder(t, { 'MEMORY.md': lines.map((s) => '- ' + s).join('\n') }),
  });
  const { known } = await x.list(id);
  const dose = lineOf(known, 'ramipril');
  assert.equal(dose.text, 'Your medication: 5 mg of ramipril every morning');
  assert.deepEqual([dose.sensitive, dose.ticked], [true, false]);
  for (const text of plain) assert.equal(lineOf(known, text).text, text);
  assert.deepEqual(values(x), []);
});

test('take_back.health: the dose of an import stays the one that holds, once, however often the owner names the medicine', async (t) => {
  const { x, say, bring } = await talking(t);
  await bring('The user takes 5 mg of ramipril every morning.', 'ramipril');
  const before = holding(x, 'ramipril');
  assert.equal(before.length, 1);
  await say('I take ramipril.', { ...RAMIPRIL, value: 'ramipril' });
  await say('I take the ramipril with breakfast.', { ...RAMIPRIL, value: 'ramipril' });
  assert.deepEqual(holding(x, 'ramipril'), before);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE kind = 'question'"), 0);
  // Their own word stands behind it, once, and is told to nobody as a medicine that is over.
  assert.equal(x.count("SELECT count(*) FROM memory_audit WHERE op = 'said_short'"), 1);
  const page = await x.d.phone.call('GET', '/memory/search?space=work');
  const { items } = page as unknown as { items: { value: string; closed?: true }[] };
  assert.deepEqual(
    items.filter((i) => i.value.includes('ramipril')).map((i) => [i.value, i.closed]),
    [[before[0]?.[0], undefined]],
  );
});

for (const dose of ['5 mg', '10 mg'])
  test(`take_back.health: ${dose} beside the dose of an import is asked on one card, changes nothing by itself, and is theirs`, async (t) => {
    const { x, say, bring } = await talking(t);
    const id = await bring('The user takes 5 mg of ramipril every morning.', 'ramipril');
    const [brought] = holding(x, 'ramipril');
    const value = `${dose} of ramipril`;
    const sentence = `I take ${value}.`;
    const run = await say(sentence, { ...RAMIPRIL, value, span: value }, dose);
    const now = holding(x, 'ramipril');
    assert.equal(now.length, 2, JSON.stringify(now));
    assert.ok(now.some(([v]) => v === brought?.[0]) && now.some(([v, own]) => own && v === sentence));
    assert.equal(
      x.count("SELECT count(*) FROM facts WHERE valid_to IS NULL AND predicate LIKE 'medication/%'"),
      1,
    );
    assert.equal(x.count("SELECT count(*) FROM cards WHERE kind = 'question' AND state = 'open'"), 1);
    const [question] = x.d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
    const recalled = await x.d.host.port('retriever').search({
      ctx: x.d.host.port('spaceContext').of(run),
      text: 'What is my dose of ramipril?',
      kinds: ['fact'],
      purpose: 'tool',
      limit: 10,
      maxTokens: 4_000,
    });
    const [only, ...others] = recalled.filter((f) => f.value.includes('ramipril'));
    assert.deepEqual(others, []);
    assert.equal(only?.unsettled?.asks, 'card');
    assert.equal(only?.unsettled?.cardId, question?.['id']);
    assert.deepEqual(only?.unsettled?.sides.map((s) => s.value).sort(), now.map(([v]) => v).sort());
    // Fewer words after it take nothing of that away.
    await say('I take ramipril.', { ...RAMIPRIL, value: 'ramipril' });
    assert.deepEqual(holding(x, 'ramipril'), now);
    assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'"), [question]);

    await purge(x, id);
    const [left, ...more] = holding(x, 'ramipril');
    assert.deepEqual([left?.[1], more], [true, []]);
    assert.equal(left?.[0], sentence);
    assert.doesNotMatch(left?.[0] ?? '', /morning/);
  });

test('take_back.health: an import with many medicines, allergies and illnesses is one list, and what is not tapped waits in it', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const names = Array.from({ length: 10 }, (_, n) => `quokka${String.fromCodePoint(97 + n)}`);
  const lines = names.flatMap((n) => [
    `- The user takes 5 mg of ${n}ril.`,
    `- Allergic to: ${n}nuts`,
    `- Diagnosed with: ${n}itis`,
  ]);
  const { id } = await x.bring({ root: oldFolder(t, { 'MEMORY.md': `${lines.join('\n')}\n` }) });
  const cards = (): unknown[] =>
    x.d
      .rows("SELECT kind FROM cards WHERE kind NOT IN ('file') AND state = 'open' ORDER BY kind")
      .map((c) => c['kind']);
  const shown = cards();
  assert.equal(shown.filter((k) => k === 'proposal' || k === 'question').length, 0);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body ->> '$.opens.values.import' = ?", id), 1);
  const { known } = await x.list(id);
  assert.equal(known.length, lines.length);
  assert.ok(known.every((k) => k.sensitive === true && !k.ticked));
  assert.deepEqual(values(x), []);

  await x.accept(lineOf(known, 'quokkaanuts').proposalId);
  assert.deepEqual(values(x), ['quokkaanuts']);
  const left = (await x.list(id)).known;
  assert.deepEqual(
    left.map((k) => k.text),
    known.filter((k) => !k.text.includes('quokkaanuts')).map((k) => k.text),
  );
  assert.deepEqual(cards(), shown);
});

test('take_back.health: two imports had other doses, and once both are taken back the owner’s word is left', async (t) => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const { x, say, bring } = await talking(t);
    const ids = [await bring('The user takes 5 mg of ramipril.', 'ramipril')];
    await say('I take ramipril.', { ...RAMIPRIL, value: 'ramipril' });
    ids.push(await bring('The user takes 10 mg of ramipril.', 'ramipril'));
    assert.match(holding(x, 'ramipril')[0]?.[0] ?? '', /10 mg/);
    for (const n of order) await purge(x, ids[n] ?? assert.fail());
    assert.deepEqual(holding(x, 'ramipril'), [['ramipril', true]], `in the order ${order.join()}`);
  }
});

test('take_back.health: who wants the medicine itself gone has their own short word of it gone as well', async (t) => {
  const { x, say, bring } = await talking(t);
  await bring('The user takes 5 mg of ramipril every morning.', 'ramipril');
  await say('I take ramipril.', { ...RAMIPRIL, value: 'ramipril' });
  const [row] = x.d.rows("SELECT id FROM facts WHERE valid_to IS NULL AND value LIKE '%ramipril%'");
  await purge(x, String(row?.['id']));
  assert.deepEqual(values(x), []);
  assert.equal(x.count("SELECT count(*) FROM facts WHERE value LIKE '%ramipril%'"), 0);
});

test('take_back.audience: who somebody is stays when the owner has said it again themselves, and else goes with the import', async (t) => {
  const people = [
    { name: 'Nora Blum', handle: 'nora@acorn.example' },
    { name: 'Otto Lind', handle: 'otto@acorn.example' },
    { name: 'Petra Wolf', handle: 'petra@acorn.example' },
  ];
  const x = await importStart(t);
  const ids = people.map(({ name, handle }) => x.person({ name, handles: [handle] }));
  const text = people.map((p) => `## ${p.name}\n${p.handle}, a customer\n`).join('\n');
  const { id } = await x.bring({ root: oldFolder(t, { 'PEOPLE.md': `# People\n\n${text}` }) });
  const asked = (await x.list(id)).people;
  assert.equal(asked.length, 3);
  for (const p of asked) await x.accept(p.proposalId);
  const known = (): unknown[] =>
    ids.map((e) =>
      Object.values(
        x.d.rows('SELECT audience, audience_confirmed AS sure FROM entities WHERE id = ?', e)[0] ?? {},
      ),
    );
  assert.deepEqual(known(), [
    ['customer', 1],
    ['customer', 1],
    ['customer', 1],
  ]);
  // As the answer on the card of a draft does it.
  const o = { clock: x.d.host.clock, newId: idMaker(x.d.host.clock), people: () => null };
  x.d.store.tx((tx) =>
    confirm(tx, o, { space: 'work', handle: people[0]?.handle ?? '', audience: 'customer' }),
  );
  const full = { ...o, people: () => x.d.host.port('people') };
  x.d.store.tx((tx) =>
    confirm(tx, full, { space: 'work', handle: people[2]?.handle ?? '', audience: 'customer' }),
  );

  await purge(x, id);
  assert.deepEqual(known(), [
    ['customer', 1],
    [null, 0],
    ['customer', 1],
  ]);
});
