import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Draft } from '../../src/voices/types.ts';
import { columnsWith, traces } from '../support/canary.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';

const MIRA = { handle: 'mira@holt.example', kind: 'to' };
const NOTE = 'bots/primary/notes/shop.md';
const HEAD = '---\nspace: work\n---\n';

async function start(t: TestContext): Promise<VoicesTest> {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [MIRA.handle], audience: 'customer' });
  return x;
}
interface Purge {
  /** The places that the card lists. */
  places: string[];
  /** All that went, whichever part of it the owner named. */
  went: string[];
  mayHold: { ref: string; preview: string }[];
  notice: string;
}
/** The ids are others in each store. */
const kindOf = (ref: string): string => ref.replace(/[_:].*$/, '');
/** The owner purges these, with every place that the card lists. */
async function purge(x: VoicesTest, refs: string[]): Promise<Purge> {
  const p = x.port('purger');
  const card = await p.card(refs, '');
  const g = await p.gather([...refs, ...card.places.map((i) => i.ref)]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  const notice = x.openCards('notice').find((c) => c.body['code'] === 'purge_done')?.body['text'];
  return {
    places: card.places.map((i) => kindOf(i.ref)).sort(),
    went: g.match.refs.map(kindOf).sort(),
    mayHold: card.mayHold,
    notice: typeof notice === 'string' ? notice : JSON.stringify(notice),
  };
}
const messageOf = (x: VoicesTest, d: Draft): string =>
  String(
    x.store.readTx((r) =>
      r
        .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY rowid")
        .get([d.threadId]),
    )?.['id'],
  );
const mail = (brief: string, more: object = {}): object => ({
  ...{ channel: 'mail', recipients: [MIRA], brief, subject: 'plan' },
  ...more,
});

test('purge.draft_notes: words that a draft shares with a note are no reason to take the line', async (t) => {
  const innocent = [
    'Every customer gets two keys.',
    'The wedding is confirmed for May.',
    'The floor plan is in the blue box.',
    'Thanks to Eva for the bread.',
    'Mira Holt likes tea.',
  ];
  for (const byDraft of [false, true]) {
    const x = await start(t);
    x.put({ [NOTE]: `${HEAD}The quokkatown key hangs by the door.\n${innocent.join('\n')}\n` });
    x.writes({ text: 'The quokkatown key is ready for you to collect.\n\nThanks', subject: 'plan' });
    const d = await x.draft(mail('the quokkatown key is ready', { points: ['two keys', 'quokkatown key'] }), {
      said: 'quokkatown key',
    });
    await purge(x, byDraft ? [d.id] : [messageOf(x, d), d.id]);
    assert.throws(() => x.port('drafts').get(d.id));
    const left = x.file(NOTE);
    for (const line of innocent) assert.ok(left.includes(`${line}\n`), line);
    // Not even where the message was these two words.
    assert.ok(left.includes('hangs by the door'));
  }
});

test('purge.draft_notes: twenty drafts take none of two hundred lines, and one that is theirs goes', async (t) => {
  const x = await start(t);
  const things = 'plan key order invoice oven table window bread flour tray'.split(' ');
  const says = [
    (a: string) => `The ${a} is ready.`,
    (a: string) => `Thanks for the ${a}.`,
    (a: string, b: string) => `Ask Mira Holt about the ${a} and the ${b}.`,
    (a: string) => `Every customer gets one ${a}.`,
    (a: string, b: string) => `${a} and ${b} on Monday`,
  ];
  const lines = Array.from({ length: 200 }, (_, i) => {
    const [a = '', b = ''] = [things[i % 10], things[Math.floor(i / 10) % 10]];
    return `${says[i % 5]?.(a, b)} (${Math.floor(i / 20)})`;
  });
  const own = 'The oven comes on the ninth of March, so please keep the back door of the bakery free.';
  x.put({ [NOTE]: `${HEAD}${lines.join('\n')}\n${own}\n` });
  const drafts: Draft[] = [];
  for (let i = 0; i < 20; i += 1) {
    const [a = '', b = ''] = [things[i % 10], things[(i + 3) % 10]];
    x.writes({
      text: i === 7 ? `Hi Mira,\n\n${own}\n\nThanks` : `The ${a} is ready.\n\nThanks for the ${b}.`,
      subject: a,
    });
    drafts.push(await x.draft(mail(`the ${a} is ready`, { subject: a, points: [a, `one ${b}`] })));
  }
  const { mayHold } = await purge(
    x,
    drafts.map((d) => d.id),
  );
  const left = x.file(NOTE);
  assert.deepEqual(
    lines.filter((line) => !left.includes(`${line}\n`)),
    [],
  );
  assert.ok(!left.includes(own));
  // What only might be theirs is said, and stays.
  assert.ok(
    mayHold.some((i) => /is ready/.test(i.preview)),
    JSON.stringify(mayHold),
  );
});

const AROUND = [
  'Thanks to Eva for the bread.',
  'The shop is open from nine to five.',
  'Mira likes tea.',
  'The floor plan is in the blue box.',
];
const allOf = async (x: VoicesTest): Promise<string[]> => {
  const found: string[] = [];
  for await (const v of x.port('homeRepo').versions()) if (v.path === NOTE) found.push(v.text);
  return found;
};

test('purge.draft_lines: a note that has the draft over several lines loses these and no other', async (t) => {
  const x = await start(t);
  const text = ['Hi Mira,', 'The quokkatown key is ready.', 'Thanks'];
  x.put({ [NOTE]: `${HEAD}${AROUND.join('\n')}\n` });
  x.put({ [NOTE]: `${HEAD}${[...AROUND.slice(0, 2), ...text, ...AROUND.slice(2)].join('\n')}\n` });
  x.writes(text.join('\n'));
  const d = await x.draft(mail('it is ready'));
  const card = await x.port('purger').card([d.id], '');
  assert.deepEqual(
    card.places.map((i) => i.place),
    ['home/'],
  );
  await purge(x, [d.id]);
  assert.equal(x.file(NOTE), `${HEAD}${AROUND.join('\n')}\n`);
  for (const one of await allOf(x)) {
    assert.doesNotMatch(one, /quokkatown/);
    for (const line of AROUND) assert.ok(one.includes(`${line}\n`), line);
  }
});

test('purge.draft_lines: a message of several lines that goes along takes the one line that is the draft', async (t) => {
  const x = await start(t);
  const words = 'The quokkatown key is ready for you at the bakery.';
  x.put({ [NOTE]: `${HEAD}${words}\n${AROUND.join('\n')}\n` });
  x.writes(words);
  const d = await x.draft(mail('it is ready'), { said: `Write to Mira:\n${words}\nThanks` });
  const { went } = await purge(x, [d.id]);
  assert.ok(went.includes('msg'));
  assert.equal(x.file(NOTE), `${HEAD}${AROUND.join('\n')}\n`);
});

test('purge.draft_lines: what the card says stays is there afterwards, whatever the note has', async (t) => {
  const x = await start(t);
  const parts = ['Hi Mira,', 'The quokkatown key is ready.', 'Come by on Friday morning.', 'Thanks'];
  const long = 'The quokkatown oven comes on the ninth of March, so keep the back door free.';
  const pieces = [
    ...[...parts, long, ...AROUND, `He said: ${parts[1]}`, `${parts[1]} ${parts[2]}`, 'Come by on Friday.'],
    ...['Thanks!', '- the quokkatown key is ready', 'Ready.'],
  ];
  // The same notes in every run: a small generator with a fixed start.
  let seed = 7;
  const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const notes = Array.from({ length: 40 }, (_, i) => {
    const lines = Array.from({ length: 2 + next(9) }, () => pieces[next(pieces.length)] ?? '');
    const at = next(lines.length);
    return {
      path: `bots/primary/notes/n${i}.md`,
      lines: i % 3 === 0 ? [...lines.slice(0, at), ...parts, ...lines.slice(at)] : lines,
    };
  });
  x.put(Object.fromEntries(notes.map((n) => [n.path, `${HEAD}${n.lines.join('\n')}\n`])));
  x.writes([...parts.slice(0, 3), long, parts[3]].join('\n'));
  const d = await x.draft(mail('it is ready'), { said: `Write to Mira:\n${parts.join('\n')}\n${long}` });
  const card = await x.port('purger').card([d.id], '');
  const stays = card.mayHold.filter((i) => i.place === 'home/');
  assert.ok(stays.length > 20 && card.places.length > 10, `${stays.length} ${card.places.length}`);
  const { notice } = await purge(x, [d.id]);
  for (const n of notes) {
    const left = x.file(n.path).slice(HEAD.length).split('\n');
    // Nothing that has none of the words, and nothing that the card called one that stays.
    for (const line of n.lines)
      if (AROUND.includes(line) || ['Ready.', 'Come by on Friday.'].includes(line))
        assert.ok(left.includes(line), `${n.path}: ${line}`);
    for (const i of stays.filter((s) => s.title === `A line in ${n.path.split('/').at(-1)}`))
      assert.ok(left.includes(i.preview), `${n.path}: ${i.preview}`);
    assert.ok(!left.includes(long), n.path);
  }
  assert.match(notice, new RegExp(`still stand in ${stays.length} other places`));
});

test('purge.draft_told: at the end the owner hears that some of the words are still there', async (t) => {
  const x = await start(t);
  const words = 'The quokkatown key is ready.';
  x.put({ [NOTE]: `${HEAD}Tell her: ${words}\n${words}\n` });
  x.writes(`Hi Mira,\n\n${words}\n\nThanks`);
  const d = await x.draft(mail('ready'));
  const { places, mayHold, notice } = await purge(x, [d.id]);
  assert.deepEqual([places, mayHold.length], [[], 2]);
  assert.doesNotMatch(notice, /^Purged from this Mac\./);
  assert.match(notice, /Some of its words still stand in 2 other places\. That may be something else/);
});

test('purge.draft_names: the card names a draft by who it is for, and shows its words', async (t) => {
  const x = await start(t);
  x.writes('The oven comes on Friday.');
  const d = await x.draft(mail('the oven comes on Friday'));
  const two = await x.draft(
    mail('the oven', { recipients: [MIRA, { handle: 'kim@holt.example', kind: 'cc' }] }),
  );
  const card = await x.port('purger').card([d.id, two.id], '');
  const of = (ref: string) => card.items.find((i) => i.ref === ref);
  assert.deepEqual(
    [of(d.id)?.title, of(two.id)?.title],
    ['Draft to Mira Holt', 'Draft to Mira Holt and 1 more'],
  );
  assert.equal(of(d.cardId)?.title, 'Draft to Mira Holt');
  for (const ref of [d.id, d.cardId]) assert.match(of(ref)?.preview ?? '', /The oven comes on Friday/);
  assert.doesNotMatch(JSON.stringify(card.items.map((i) => [i.title, i.preview])), /draftId|drf_|"was"/);
});

test('purge.draft_ways: by its id, its card or the message, the same goes, and the same is said', async (t) => {
  const words = 'The quokkatown ledger is closed for the year, and nobody else has seen it yet.';
  const told: Purge[] = [];
  for (const way of ['draft', 'card', 'message'] as const) {
    const x = await start(t);
    x.writes(`${words} I will bring it on Friday.`);
    const d = await x.draft(mail(words), { said: words });
    await x.tap(d, { action: 'edit', rev: 1, text: `${words} I will bring it on Monday.` });
    const ref = { draft: d.id, card: d.cardId, message: messageOf(x, d) }[way];
    told.push(await purge(x, [ref]));
    assert.deepEqual(columnsWith(x), [], way);
    x.store.close();
    assert.deepEqual(traces(x.dir.root), [], way);
  }
  const [byId, byCard, byMessage] = told;
  assert.deepEqual([byId?.places, byCard?.places, byMessage?.places], [['msg'], ['msg'], ['crd']]);
  assert.match(byId?.notice ?? '', /^Purged from this Mac\./);
  for (const one of [byCard, byMessage])
    assert.deepEqual([one?.went, one?.notice], [byId?.went, byId?.notice]);
});

test('purge.draft_ways: a short text that nobody could look for goes from the files of its own steps', async (t) => {
  const x = await start(t);
  x.writes('Quokkatown, then.');
  const d = await x.draft(mail('quokkatown'));
  await purge(x, [d.id]);
  assert.deepEqual(columnsWith(x), []);
  x.store.close();
  assert.deepEqual(traces(x.dir.root), []);
});

test('purge.draft_forms: another apostrophe, a dash or a second space is the same text', async (t) => {
  for (const [written, asked] of [
    ['Karl’s quokkatown  ledger is closed.', "Karl's quokkatown ledger"],
    ['The quokkatown—ledger is closed.', 'the quokkatown - ledger'],
    ['The cafe\u0301 “quokkatown” is closed.', 'The caf\u00e9 quokkatown'],
  ] as const) {
    const x = await start(t);
    x.writes(`${written} We meet on Friday at the bakery.`);
    const d = await x.draft(mail('we meet on Friday'), { said: `Purge ${asked}` });
    await x.tap(d, { action: 'edit', rev: 1, text: 'We meet on Friday at the bakery.' });
    const p = x.port('purger');
    const place = p.given().find((g) => g.name === 'drafts.context');
    assert.deepEqual(
      (await place?.find(asked))?.map((i) => i.ref),
      [d.id],
      asked,
    );
  }
});
