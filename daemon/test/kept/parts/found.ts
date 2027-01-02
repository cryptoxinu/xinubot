import assert from 'node:assert/strict';
import type { CardRecord, FilesCard, JsonObject } from '@xinu/proto';
import { sends } from '../../documents/support/talk.ts';
import { makePdf } from '../../fixtures/workbooks/docs.ts';
import { until } from '../../support/model-lab.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { finds, says, uses } from '../talk.ts';

const pdf = (text: string): Buffer => makePdf([[[50, 800, text]]]);
const RENT = 'Rent for the flat is 900 a month.';
/** Two that hold what is asked for, twice. No text says the word itself, so that each is found by its name alone. */
const FLAT = { name: 'lease-flat.pdf', bytes: pdf(RENT) };
const PAPERS = [
  FLAT,
  { name: 'lease-garage.pdf', bytes: pdf('The gate is painted green.') },
  { name: 'licence-boat.pdf', bytes: pdf('Valid until June.') },
  { name: 'licence-fishing.pdf', bytes: pdf('Valid until August.') },
];
const [SHOWS, NEEDS] = ['Find the lease for me.', 'What does the licence allow me?'];
const [READS, AGAIN, NEVER] = [
  'What is the rent in the file I chose?',
  'Where was my lease again?',
  'Is the licence somewhere else?',
];
const looks = (word: string, more = {}): Turn =>
  finds('find_file', 'search', { query: { words: [word] }, ...more });

/** Where the chosen file lies for the bot. It learns that from the list of its folder, as every model does. */
let listed = (): string => '';
const reads: Turn = {
  get events() {
    const [name = 'nothing.pdf'] = /lease-flat-[0-9a-f]{6}\.pdf/.exec(listed()) ?? [];
    return finds('doc', 'read', { source: { path: `in/${name}` }, part: 'text' }).events;
  },
};

type Shown = Omit<CardRecord, 'body'> & { body: FilesCard };
/** The card as an app gets it that opens this conversation. */
async function cardIn({ d }: World, thread: string): Promise<Shown> {
  const { events } = (await d.phone.call('GET', `/threads/${thread}/events`)) as unknown as {
    events: { type: string; payload: { card?: CardRecord } }[];
  };
  const card = events.flatMap((e) => e.payload.card ?? []).findLast((c) => c.kind === 'files');
  return card ?? assert.fail('the card with the found files is gone');
}
const namesOn = (card: Shown): string[] => card.body.candidates.map((c) => c.name).sort();
const runOf = ({ d }: World, thread: string): string =>
  String(d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC', thread)[0]?.['id']);

/** The choice that was made: it stands on its card, a bot reads that file, and the next search knows it. */
async function isKnown(w: World, all: JsonObject): Promise<void> {
  const { chosen, flat } = all as Record<'chosen' | 'flat', string>;
  const { d } = w;
  listed = () => w.shown();
  // The card says what was taken, and a bot reads that file in this chat.
  const card = await cardIn(w, chosen);
  assert.deepEqual([card.state, card.body.chosen], ['resolved', flat], 'the choice is not on its card');
  assert.deepEqual(namesOn(card), ['lease-flat.pdf', 'lease-garage.pdf']);
  await w.ask(chosen, READS);
  const read = d.script.seen.findLast((s) => s.model === 'main')?.blocks.at(-1);
  assert.equal(read?.type, 'tool_result');
  assert.ok(
    JSON.stringify(read).includes(RENT),
    `the bot cannot read the file that the owner chose: ${JSON.stringify(read)}`,
  );
  // Another search knows the choice.
  await w.ask(await w.thread('primary', 'work'), AGAIN);
  assert.match(w.shown(), /"name":"lease-flat\.pdf"[^{}]*"chosenOn":/, 'the choice is forgotten');
}

/** Files that a bot has found: one that the owner has chosen and got, and a card on which a run waits for the choice. */
export const found: Part = {
  ...{ name: 'found', letter: 'e' },
  talk: {
    [SHOWS]: [looks('lease'), says('Two leases. Tap the one you mean.')],
    [NEEDS]: [looks('licence', { for: { kind: 'work' } }), says('Then I do not know it.')],
    [READS]: [uses('files', { op: 'list', path: 'in' }), reads, says('It is 900 a month.')],
    [AGAIN]: [looks('lease'), says('Here it is.')],
    [NEVER]: [looks('licence'), says('I did not find another one.')],
  },
  async put(w) {
    const { d } = w;
    // In Work, where no account is, so that a search asks no service that this test does not play.
    const papers = await w.thread('primary', 'work');
    for (const { name, bytes } of PAPERS)
      assert.equal(await d.settled(await sends(d.phone, papers, 'Keep this.', name, bytes)), 'succeeded');

    const chosen = await w.thread('primary', 'work');
    await w.ask(chosen, SHOWS);
    const card = await cardIn(w, chosen);
    assert.deepEqual(namesOn(card), ['lease-flat.pdf', 'lease-garage.pdf']);
    const flat = card.body.candidates.find((c) => c.name === FLAT.name)?.id ?? assert.fail();
    await d.phone.answer(card.id, { action: 'pick', candidate: flat });
    const isHere = (): boolean =>
      d.rows("SELECT 1 FROM cards WHERE thread_id = ? AND kind = 'file'", chosen).length === 1;
    await until('the chosen file is in the chat', isHere);

    const waits = await w.thread('primary', 'work');
    await w.ask(waits, NEEDS, 'needs_owner');
    assert.deepEqual(namesOn(await cardIn(w, waits)), ['licence-boat.pdf', 'licence-fishing.pdf']);
    return { chosen, flat, waits };
  },
  async tries(w, all) {
    const { waits } = all as { waits: string };
    const { d } = w;
    await isKnown(w, all);

    // The other card still waits, and "None of these" goes to the run that waits for it and to every later search.
    const { cards } = (await d.phone.call('GET', '/inbox')) as unknown as { cards: CardRecord[] };
    const open = await cardIn(w, waits);
    assert.ok(
      cards.some((c) => c.id === open.id),
      'the choice waits for the owner no more',
    );
    await d.phone.answer(open.id, { action: 'none' });
    assert.equal(await d.settled(runOf(w, waits), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.match(w.shown(), /"status":"none_of_these"/, 'the run was not told that it is none of them');
    assert.equal((await cardIn(w, waits)).state, 'resolved');
    await w.ask(await w.thread('primary', 'work'), NEVER);
    assert.match(w.shown(), /"found":false/, 'what the owner did not mean is offered again');
  },
  /** The run that waited is over, so its card can no longer be answered. Asked once more, the owner has the choice again. */
  async returns(w, all) {
    const { waits } = all as { waits: string };
    await isKnown(w, all);
    assert.equal((await cardIn(w, waits)).state, 'expired', 'a card asks for a run that is over');
    await w.ask(waits, NEEDS, 'needs_owner');
    const card = await cardIn(w, waits);
    assert.deepEqual([card.state, namesOn(card)], ['open', ['licence-boat.pdf', 'licence-fishing.pdf']]);
  },
};
