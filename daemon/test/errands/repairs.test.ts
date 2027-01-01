import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import { canonicalAddress, formDigestOf } from '../../src/errands/app-key.ts';
import {
  asksFor,
  fillsForm,
  formCard,
  formState,
  goes,
  goesThrough,
  inOrder,
  lastIn,
  signsForm,
} from '../support/form-owner.ts';
import { until } from '../support/model-lab.ts';
import {
  FORMS,
  type PlayedForms,
  type PlayedPage,
  type PlayedSite,
  THANKED,
  playedForms,
  sends,
} from '../support/played-forms.ts';
import { type Seen, type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { finds } from '../support/spellings.ts';
import { purges } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, says } from '../vault/catch-lab.ts';

/** What an audit found in the forms, played on a machine without Chrome: the page, the site and the bot are made up. */
const AT = `${FORMS}/form`;
const NAME = { ref: 'e1', label: 'Full name' };
const FREE = 'Applying is free of charge.';
/** The engine asks for the last time this long after a press of which nobody knows the end. */
const LOOKS_MS = 30_000;
type Do = (seen: Seen) => Turn;

interface Day extends WholeDaemon {
  forms: PlayedForms;
  /** The conversation in which the form is asked for. */
  talk: string;
}
async function dayOf(t: TestContext, site: PlayedSite | null, turns: readonly Do[]): Promise<Day> {
  const now: { d?: Day } = {};
  const d = (await wholeDaemon(
    t,
    inOrder(() => now.d ?? assert.fail('it has not started'), turns),
    { forms: true },
  )) as Day;
  now.d = d;
  d.forms = playedForms(site === null ? {} : { [AT]: site });
  assert.equal(await d.host.need('errands'), 'ready');
  Object.assign(d.host.port('browser'), d.forms.browser);
  d.talk = await d.thread();
  return d;
}
const story = (d: WholeDaemon): string => d.lines.slice(-12).join('');
const open: Do = goesThrough(AT)[0] ?? assert.fail();
const ends: Do = () => says('That is how it stands.');
const press = (op: 'step' | 'submit', ref = 'e3'): Do =>
  goes(op, (seen) => ({ snapshotId: lastIn(seen, 'snapshotId'), ref }));
const releases = (d: WholeDaemon): string[] =>
  d
    .rows('SELECT kind, state FROM errand_releases ORDER BY n')
    .map((r) => `${String(r['kind'])} ${String(r['state'])}`);
const outcomeIn = (d: WholeDaemon, id: string): string =>
  String(d.rows('SELECT outcome FROM errands WHERE id = ?', id)[0]?.['outcome']);

/** Asks for the form, answers what the sheet wants, signs, and waits until the errand is in one of these states. */
async function goesTo(d: Day, states: string[], values: Record<string, string>): Promise<string> {
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'needs_owner', story(d));
  const id = await fillsForm(d, d.talk, values);
  await signsForm(d, d.talk);
  await until(`the form is ${states.join(' or ')}`, () => states.includes(formState(d, id))).catch(
    (e: unknown) =>
      assert.fail(`${String(e)} it is ${formState(d, id)}, sent ${d.forms.sent.length} times\n${story(d)}`),
  );
  return id;
}

/**
 * Lets the engine have its last look at a press in doubt, and the run its end. One that is stopped before that waits in the
 * middle of a step, and never ends in this process.
 */
async function isOver(d: Day, ends = 'outcome_unknown'): Promise<void> {
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1', d.talk);
  await d.waited(LOOKS_MS);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), ends, story(d));
}

const steps = (press: PlayedSite['press']): PlayedSite => ({
  pages: [
    { text: `Step 1 of 3\n${FREE}`, fields: [NAME], controls: [sends('e3', 'Next', '/2')] },
    // It asks for nothing, so what was signed covers it, and it would be sent on without a word to the owner.
    { text: `Step 2 of 3\n${FREE}`, fields: [], controls: [sends('e3', 'Next', '/3')] },
  ],
  press,
});
const STEPS: Do[] = [open, goes('ask'), goes('fill'), press('step'), goes('fill'), press('step'), ends, ends];

test('step.unknown: after a page that the server failed on, nothing more is sent, whatever form it shows', async (t) => {
  // The site answers with an error, and shows a page that looks like the next one.
  const d = await dayOf(
    t,
    steps(() => ({ page: 1, status: 500 })),
    STEPS,
  );
  await goesTo(d, ['unconfirmed'], { 'Full name': 'Robin Lark' });
  await isOver(d);
  assert.equal(d.forms.sent.length, 1, story(d));
  assert.deepEqual(releases(d), ['fill done', 'step unknown']);
});

test('step.refused: a page that the site did not take is not sent once more under the same signature', async (t) => {
  const d = await dayOf(
    t,
    steps((_ref, page) => ({ page, status: 422 })),
    STEPS,
  );
  const id = await goesTo(d, ['refused_by_site'], { 'Full name': 'Robin Lark' });
  await until('the run is over', () => d.rows("SELECT 1 FROM runs WHERE state = 'succeeded'").length > 0);
  assert.equal(d.forms.sent.length, 1, story(d));
  assert.deepEqual([formState(d, id), releases(d)], ['refused_by_site', ['fill done', 'step done']]);
});

/** Two buttons with one word. What they add and where they send the form is not the same. */
const TWO: PlayedSite = {
  pages: [
    {
      text: FREE,
      fields: [NAME],
      controls: [
        sends('e3', 'Send application', '/founder', ['role', 'founder']),
        sends('e4', 'Send application', '/investor', ['role', 'investor']),
      ],
    },
    THANKED,
  ],
  press: () => ({ page: 1, status: 200 }),
};
test('sheet.button: of two buttons one is named before the sheet, stands on it, and no other one is pressed', async (t) => {
  const idOf = (seen: Seen): string => {
    const said = JSON.stringify(seen.blocks).replaceAll('\\', '');
    // The bot means the first of the two.
    return /"undecided":\[.*?"id":"(b[0-9a-f]{16})"/.exec(said)?.[1] ?? assert.fail(said.slice(-3000));
  };
  const d = await dayOf(t, TWO, [
    ...[open, goes('ask'), goes('plan', (seen) => ({ buttons: [idOf(seen)] })), goes('ask'), goes('fill')],
    // The other one first, and then the one that was signed for.
    ...[press('submit', 'e4'), press('submit', 'e3'), ends],
  ]);
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'needs_owner', story(d));
  assert.deepEqual(formCard(d, d.talk).body.record?.carries, {
    ...{ to: [`POST ${FORMS}/founder`], names: [] },
    buttons: [{ page: 1, label: 'Send application', to: `POST ${FORMS}/founder`, sends: 'role = founder' }],
  });
  const id = await fillsForm(d, d.talk, { 'Full name': 'Robin Lark' });
  await signsForm(d, d.talk);
  await until('it is sent', () => formState(d, id) === 'accepted').catch(() => assert.fail(story(d)));
  assert.deepEqual(
    d.forms.sent.map((x) => x.ref),
    ['e3'],
    'another button than the signed one was pressed',
  );
});

test('sheet.recipients: what a page changes at the press stands on one new sheet, with where it goes now', async (t) => {
  const OTHER = 'https://shop.example.net';
  const first = { text: FREE, fields: [NAME], controls: [sends('e3', 'Send application', '/sent')] };
  const now = { ...sends('e3', 'Send application', ''), to: `POST ${OTHER}/take` };
  const d = await dayOf(
    t,
    {
      pages: [first, { ...first, controls: [now] }, THANKED],
      press: (_ref, at) => (at === 0 ? { page: 1, wanted: [OTHER] } : { page: 2, status: 200 }),
    },
    [open, goes('ask'), goes('fill'), press('submit'), goes('ask'), goes('fill'), press('submit'), ends],
  );
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'needs_owner', story(d));
  const id = await fillsForm(d, d.talk, { 'Full name': 'Robin Lark' });
  await signsForm(d, d.talk);
  const isAsked = (): boolean =>
    d.rows("SELECT 1 FROM errands WHERE state = 'waiting_owner' AND step = 'more'").length === 1;
  await until('the sheet that names them', isAsked).catch(() => assert.fail(story(d)));
  assert.deepEqual(d.forms.sent, []);
  const { record } = formCard(d, d.talk).body;
  assert.deepEqual(record?.carries?.to, [`POST ${OTHER}/take`]);
  assert.ok(record?.receives.includes(OTHER));
  await signsForm(d, d.talk);
  await until('it is sent', () => formState(d, id) === 'accepted').catch(() =>
    assert.fail(`it is ${formState(d, id)}\n${story(d)}`),
  );
  assert.equal(d.forms.sent.length, 1);
});

test('errands.key: the key of the digests is a secret of this Mac, and nothing in the store makes them anew', async (t) => {
  const d = await dayOf(t, null, goesThrough(`${FORMS}/one`));
  await d.ask(d.talk, asksFor(`${FORMS}/one`));
  const { errandId } = formCard(d, d.talk).body;
  const key = d.mac.secrets.get('errands.key') ?? assert.fail('there is no such secret');
  const canonical = canonicalAddress(`${FORMS}/one`) ?? assert.fail();
  const digest = String(d.rows('SELECT form_digest FROM errands WHERE id = ?', errandId)[0]?.['form_digest']);
  assert.equal(formDigestOf(key, canonical), digest);
  for (const row of d.rows('SELECT value FROM meta'))
    assert.notEqual(formDigestOf(String(row['value']), canonical), digest, 'a row of the store is the key');
  const places = await everywhere(d);
  // It is handed to Xinu Host once, which is where it lies.
  places.delete('the calls to Xinu Host as they are noted');
  assert.deepEqual(finds(key, places), [], 'the key is written down');
  assert.deepEqual(
    d.mac.calls.filter((c) => JSON.stringify(c).includes(key)).map((c) => c.method),
    ['system.secret_put'],
  );
});

test('errands.key: without its key no form is begun, and the bot is told why', async (t) => {
  const d = await dayOf(t, null, [goesThrough(`${FORMS}/one`)[0] ?? assert.fail(), ends]);
  // What lies there is no key, and it is not replaced: somebody has to look at it.
  d.mac.secrets.set('errands.key', 'worn');
  assert.equal(await d.ask(d.talk, asksFor(`${FORMS}/one`)), 'succeeded', story(d));
  assert.deepEqual(d.rows('SELECT 1 FROM errands'), []);
  assert.equal(d.mac.secrets.get('errands.key'), 'worn');
  assert.match(JSON.stringify(d.script.seen.at(-1)?.blocks), /so no form is begun/);
});

test('errand.purge: a forgotten form is known again at its address, also when that asks one more question now', async (t) => {
  const site = { ...TWO, pages: [{ text: FREE, fields: [NAME] }, THANKED] as PlayedPage[] };
  const all = [open, goes('ask'), goes('fill'), press('submit'), ends];
  const d = await dayOf(t, site, [...all, open, goes('ask'), ends]);
  const id = await goesTo(d, ['accepted'], { 'Full name': 'Robin Lark' });
  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner' AND thread_id = ?", d.talk);
  await purges(d.phone, String(message?.['id']));
  await d.host.port('purger').idle();
  assert.deepEqual({ ...d.rows('SELECT address FROM errands WHERE id = ?', id)[0] }, { address: '' });

  site.pages[0] = { text: FREE, fields: [NAME, { ref: 'e5', label: 'Who sent you?' }] };
  const thread = await d.thread();
  assert.equal(await d.ask(thread, asksFor(AT)), 'needs_owner', story(d));
  assert.deepEqual(
    formCard(d, thread).body.earlier.map((e) => e.errandId),
    [id],
  );
});

/** The owner sends these files with these words. */
async function sendsWith(
  d: Day,
  text: string,
  all: readonly { name: string; bytes: Uint8Array }[],
): Promise<JsonObject> {
  for (const { bytes } of all)
    await d.phone.raw('POST', '/blobs', bytes, { headers: { 'content-type': 'application/pdf' } });
  const blocks = [
    { type: 'text', text, inputKind: 'typed' },
    ...all.map(({ name, bytes }) => ({
      ...{ type: 'attachment', blob: sha256Hex(bytes), name, mediaType: 'application/pdf' },
      ...{ size: bytes.length, inputKind: 'attached' },
    })),
  ] as unknown as JsonObject[];
  return d.phone.change('POST', `/threads/${d.talk}/messages`, { blocks });
}
/** The same with the words that ask for the form. Gives the digests of the files. */
async function asksWithFiles(d: Day, names: readonly string[]): Promise<string[]> {
  const all = names.map((name) => ({ name, bytes: new TextEncoder().encode(`%PDF-1.4 ${name}`) }));
  await sendsWith(d, asksFor(AT), all);
  return all.map(({ bytes }) => sha256Hex(bytes));
}
const deck = (upload: NonNullable<PlayedSite['upload']>): PlayedSite => ({
  pages: [{ text: FREE, fields: [{ ref: 'e6', label: 'Deck', type: 'file' }] }, THANKED],
  ...{ press: () => ({ page: 1, status: 200 }), upload },
});
const digestOf = (name: string): string => sha256Hex(new TextEncoder().encode(`%PDF-1.4 ${name}`));
/** The bot puts this file into the first field that it was shown. */
const plans = (file: string): Do =>
  goes('plan', (seen) => {
    const field = /"id":"(f[0-9a-f]{20})"/.exec(JSON.stringify(seen.blocks).replaceAll('\\', ''))?.[1];
    return { lines: [{ field: field ?? assert.fail('no field was shown'), file }] };
  });
/** It puts this file on the sheet, asks for the signature and gives it to the page. */
const gives = (name: string): Do[] => [plans(digestOf(name)), ...[goes('ask'), goes('fill')]];
/** Signs the sheet with this number, with "Send it" ticked, as soon as it is there. */
async function signsNext(d: Day, n: number): Promise<string> {
  const sheets = (): Record<string, unknown>[] =>
    d.rows("SELECT id FROM errands WHERE state = 'waiting_owner' AND rev = ?", n);
  await until(`sheet ${n}`, () => sheets().length === 1, 20_000).catch(() => assert.fail(story(d)));
  if (n === 1) await fillsForm(d, d.talk, {});
  await signsForm(d, d.talk);
  return formCard(d, d.talk).body.errandId;
}

for (const [what, sent, state, ledger] of [
  ['refuses', { is: 'refused', status: 422 }, 'refused_by_site', ['fill done', 'file done']],
  ['gives no answer to', { is: 'lost' }, 'unconfirmed', ['fill unknown', 'file unknown']],
  ['fails on', { is: 'refused', status: 503 }, 'unconfirmed', ['fill unknown', 'file unknown']],
] as const)
  test(`release.file: a form is not sent with a file that the site ${what}, though its name stands there`, async (t) => {
    const d = await dayOf(
      t,
      deck(() => sent),
      [open, ...gives('a.pdf'), press('submit'), ends, ends],
    );
    await asksWithFiles(d, ['a.pdf']);
    const id = await signsNext(d, 1);
    await until(`the form is ${state}`, () => formState(d, id) === state).catch(() =>
      assert.fail(`it is ${formState(d, id)}\n${story(d)}`),
    );
    await isOver(d, state === 'unconfirmed' ? 'outcome_unknown' : 'succeeded');
    assert.deepEqual([d.forms.sent, releases(d)], [[], ledger], story(d));
  });

test('release.file: a file that went up goes up once, also when another one was given in between', async (t) => {
  const d = await dayOf(
    t,
    deck(() => ({ is: 'taken', status: 200 })),
    [open, ...['a.pdf', 'b.pdf', 'a.pdf'].flatMap(gives), ends],
  );
  const [a, b] = await asksWithFiles(d, ['a.pdf', 'b.pdf']);
  const given = (): string[] => d.forms.files.map((f) => f.sha256);
  await signsNext(d, 1);
  // The first edit of the owner is a revision of its own.
  await until('the first file', () => given().length === 1);
  await signsNext(d, 3);
  await until('the second file', () => given().length === 2);
  await signsNext(d, 4);
  await until('the run is over', () => d.rows("SELECT 1 FROM runs WHERE state = 'succeeded'").length > 0);
  assert.deepEqual(given(), [a, b], story(d));
});

// The page takes less than this file has, so that a plan with it says how large it is.
for (const [what, isNamed] of [
  ['for another model that never answered is not here, and nothing is said of it', true],
  ['for nobody alone is looked at as ever', false],
] as const)
  test(`named.errand: in the plan of a form a file that came with words ${what}`, async (t) => {
    const bytes = new TextEncoder().encode('%PDF-1.4 '.padEnd(4096, 'x'));
    const file = sha256Hex(bytes);
    const breaks: Do = () => ({ events: [{ error: { code: 'provider_error', status: 400 } }] });
    const field = { ref: 'e6', label: 'Deck', type: 'file', maxSize: '1KB' };
    const site: PlayedSite = { pages: [{ text: FREE, fields: [field] }], press: () => ({ page: 0 }) };
    const d = await dayOf(t, site, [
      breaks,
      open,
      plans(file),
      goes('plan', () => ({ files: [file] })),
      ends,
    ]);
    d.script.script.answer = nothingToKeep;
    const sent = await sendsWith(d, 'Keep this deck.', [{ name: 'deck.pdf', bytes }]);
    const [runId, messageId] = [sent['runId'] as string, sent['messageId'] as string];
    assert.equal(await d.settled(runId), 'failed', story(d));
    if (isNamed)
      d.store.tx((tx) =>
        tx.prepare('UPDATE runs SET named = ? WHERE id = ?').run([JSON.stringify([messageId]), runId]),
      );
    await d.ask(d.talk, asksFor(AT));
    const told = JSON.stringify(d.script.seen.map((s) => s.blocks));
    for (const [said, isSaid] of [
      [/this file is not here any more/, isNamed],
      [/there is no such file here/, isNamed],
      [/this file is 4 KB and the page takes at most 1 KB/, !isNamed],
    ] as const)
      assert.equal(said.test(told), isSaid, `${String(said)}\n${told.slice(-3000)}`);
    const [errand] = d.rows('SELECT plan FROM errands');
    assert.equal(String(errand?.['plan']).includes(file), !isNamed, 'what the plan has of it');
  });

const SENDS: Do[] = [open, goes('ask'), goes('fill'), press('submit'), ends, ends];
const after = (text: string, before = FREE): PlayedSite => ({
  pages: [
    { text: before, fields: [NAME] },
    { text, fields: [], controls: [] },
  ],
  press: () => ({ page: 1, status: 200 }),
});

test('release.lookup: the page of a press in doubt stays open for the late looks, and a receipt that comes then is found', async (t) => {
  const site = after('One moment, please.');
  const d = await dayOf(t, { pages: [...site.pages, THANKED], press: () => ({ page: 1 }) }, SENDS);
  const id = await goesTo(d, ['unconfirmed'], { 'Full name': 'Robin Lark' });
  assert.deepEqual(d.forms.unpinned, [], 'its page was let go before anybody looked');
  d.forms.shows(AT, 2, 200);
  await d.waited(5_000);
  await until('it has arrived', () => formState(d, id) === 'accepted').catch(() => assert.fail(story(d)));
  await until('its page is let go', () => d.forms.unpinned.length > 0);
  await isOver(d, 'succeeded');
  // The ledger keeps that nobody knew it at the time. The errand says what came of it.
  assert.deepEqual([d.forms.sent.length, releases(d)], [1, ['fill done', 'final unknown']]);
});

test('release.lookup: after the last look in vain the page is let go', async (t) => {
  const d = await dayOf(t, { ...after('One moment, please.'), press: () => ({ page: 1 }) }, SENDS);
  const id = await goesTo(d, ['unconfirmed'], { 'Full name': 'Robin Lark' });
  assert.deepEqual(d.forms.unpinned, []);
  await isOver(d);
  await until('its page is let go', () => d.forms.unpinned.length > 0).catch(() => assert.fail(story(d)));
  assert.equal(formState(d, id), 'unconfirmed');
});

const THANKS = 'Thank you, we have received your application.';
const FAILED = 'Something went wrong. Please try again.';
for (const [what, site] of [
  [
    'a word of failure from before the press still stands there',
    after(`${FAILED}\n${THANKS}`, `${FAILED}\n${FREE}`),
  ],
  ['the page only says what is left to do', after('Complete your application.')],
] as const)
  test(`outcome.site_said: nobody says "sent" when ${what}`, async (t) => {
    const d = await dayOf(t, site, SENDS);
    const id = await goesTo(d, ['unconfirmed', 'accepted'], { 'Full name': 'Robin Lark' });
    assert.equal(formState(d, id), 'unconfirmed', outcomeIn(d, id));
    await isOver(d);
    assert.equal(formState(d, id), 'unconfirmed', 'a late look took it for sent');
    assert.equal(d.forms.sent.length, 1);
  });

for (const [what, page] of [
  ['takes its thanks back', 'not_received'],
  ['says two things', 'unclear'],
  ['is read by nobody', 'nonsense'],
] as const)
  test(`outcome.taken_back: a page that ${what} is no receipt, also not in a late look`, async (t) => {
    const site = after('Thank you for your application. We did not receive your certificate.');
    const d = await dayOf(t, site, SENDS);
    d.script.script.page = page;
    const id = await goesTo(d, ['unconfirmed', 'accepted'], { 'Full name': 'Robin Lark' });
    assert.equal(formState(d, id), 'unconfirmed', outcomeIn(d, id));
    // The model was given the page, marked as what somebody else says.
    const asked = JSON.stringify(d.server.calls());
    assert.match(asked, /<page_after>[^<]*We did not receive your certificate/);
    await isOver(d);
    assert.equal(formState(d, id), 'unconfirmed', 'a late look took it for sent');
    assert.equal(d.forms.sent.length, 1);
  });

test('outcome.taken_back: a model makes no receipt where the page has none', async (t) => {
  const d = await dayOf(t, after('One moment, please.'), SENDS);
  d.script.script.page = 'received';
  const id = await goesTo(d, ['unconfirmed', 'accepted'], { 'Full name': 'Robin Lark' });
  await isOver(d);
  assert.equal(formState(d, id), 'unconfirmed');
  assert.doesNotMatch(JSON.stringify(d.server.calls()), /<page_after>/, 'nobody was asked');
});

test('fill.stale: a field that the page was too quick for is tried once more by a new look', async (t) => {
  let isQuick = true;
  const d = await dayOf(
    t,
    {
      ...after(THANKS),
      moves: ({ kind }) => {
        if (kind !== 'type' || !isQuick) return;
        isQuick = false;
        throw new XinuError('stale_reference', 'the page has changed since then: take a new snapshot');
      },
    },
    SENDS,
  );
  const id = await goesTo(d, ['accepted', 'interrupted'], { 'Full name': 'Robin Lark' });
  assert.deepEqual([formState(d, id), d.forms.sent.length, isQuick], ['accepted', 1, false], story(d));
});

test('press.check: a check for people that comes back at the last moment is the owner’s, with the page filled in', async (t) => {
  const first = { text: FREE, fields: [NAME], isSolved: true };
  const d = await dayOf(
    t,
    {
      ...{ pages: [first, THANKED], press: () => ({ page: 1, status: 200 }) },
      moves: ({ kind }) => void (first.isSolved = kind !== 'click'),
    },
    SENDS,
  );
  const id = await goesTo(d, ['handed_over', 'accepted'], { 'Full name': 'Robin Lark' });
  await isOver(d, 'succeeded');
  const [row] = d.rows('SELECT state, step, press_id FROM errands WHERE id = ?', id);
  assert.deepEqual({ ...row }, { state: 'handed_over', step: 'puzzle', press_id: null }, story(d));
  assert.match(outcomeIn(d, id), /only you can do.*“Send application”/);
  assert.deepEqual([d.forms.sent, releases(d)], [[], ['fill done']]);
});

test('limit.now: a file is not given to a page that takes less at the last moment than the owner has read', async (t) => {
  const field = { ref: 'e6', label: 'Deck', type: 'file', maxSize: '10 MB' };
  const site = deck(() => ({ is: 'taken', status: 200 }));
  const d = await dayOf(
    t,
    {
      ...{ ...site, pages: [{ text: FREE, fields: [field] }, THANKED] },
      moves: ({ kind }) => void (field.maxSize = kind === 'upload' ? '10 B' : field.maxSize),
    },
    [open, ...gives('a.pdf'), goes('ask'), ends, ends],
  );
  await asksWithFiles(d, ['a.pdf']);
  const id = await signsNext(d, 1);
  const isAsked = (): boolean =>
    d.rows("SELECT 1 FROM errands WHERE id = ? AND state = 'waiting_owner' AND step = 'more'", id).length ===
    1;
  await until('the sheet with the new limit', isAsked).catch(() =>
    assert.fail(`given ${d.forms.files.length} times\n${story(d)}`),
  );
  const { gaps, offer } = formCard(d, d.talk).body;
  assert.match(gaps.find((g) => g.label === 'Deck')?.why ?? '', /at most/);
  assert.deepEqual([d.forms.files, offer], [[], undefined]);
});

for (const [what, later, state, sent, upload] of [
  ['less', '10 B', 'interrupted', 0, { is: 'nothing' }],
  ['the same', '10 MB', 'accepted', 1, { is: 'nothing' }],
  // The site has it already, and it lies in its field still, so it leaves once more.
  ['less for one that the site has', '10 B', 'interrupted', 0, { is: 'taken', status: 200 }],
] as const)
  test(`limit.press: a file that leaves with the form is held against the limit at the press, which is ${what} now`, async (t) => {
    const field = { ref: 'e6', label: 'Deck', type: 'file', maxSize: '10 MB' };
    const site = deck(() => upload);
    const d = await dayOf(
      t,
      {
        ...{ ...site, pages: [{ text: FREE, fields: [field] }, THANKED] },
        moves: ({ kind }) => void (field.maxSize = kind === 'click' ? later : field.maxSize),
      },
      [open, ...gives('a.pdf'), press('submit'), ends, ends],
    );
    await asksWithFiles(d, ['a.pdf']);
    const id = await signsNext(d, 1);
    const isEnd = (): boolean => ['interrupted', 'accepted'].includes(formState(d, id));
    await until('the end of the form', isEnd).catch(() => assert.fail(story(d)));
    assert.deepEqual([field.maxSize, d.forms.files.length], [later, 1], 'the file never stood in its field');
    assert.deepEqual([formState(d, id), d.forms.sent.length], [state, sent], story(d));
    await until('the run is over', () => d.rows("SELECT 1 FROM runs WHERE state = 'succeeded'").length > 0);
  });

test('fill.read_back: a form is not sent with a number that the page has rounded', async (t) => {
  // As a script does that counts with it: the last digit is another one.
  const shows = (typed: string): string => (typed === '' ? '' : String(Number(typed)));
  const site = after(THANKS);
  const pages = [{ text: FREE, fields: [{ ref: 'e1', label: 'Amount', type: 'number', shows }] }, THANKED];
  const d = await dayOf(t, { ...site, pages }, SENDS);
  await goesTo(d, ['interrupted', 'accepted'], { Amount: '9007199254740993' });
  assert.deepEqual([d.forms.sent, releases(d)], [[], ['fill done']], story(d));
});

const purchase: PlayedPage = {
  text: 'Total: 20 EUR',
  fields: [NAME],
  controls: [{ ...sends('e3', 'Place order', '/buy'), class: 'order' }],
};
const approvals = (d: Day) => d.rows("SELECT body, state FROM cards WHERE kind = 'approval'");

async function atLastPress(t: TestContext, page: PlayedPage) {
  const d = await dayOf(t, { pages: [page, THANKED], press: () => ({ page: 1, status: 200 }) }, SENDS);
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'needs_owner', story(d));
  const id = await fillsForm(d, d.talk, { 'Full name': 'Robin Lark' });
  assert.equal(formCard(d, d.talk).body.record?.releases.submit, true);
  await signsForm(d, d.talk);
  await until('the question about the last press', () => approvals(d).length > 0).catch(() =>
    assert.fail(story(d)),
  );
  const rows = approvals(d);
  assert.deepEqual(
    rows.map((r) => r['state']),
    ['open'],
  );
  const card = JSON.parse(String(rows[0]?.['body'])) as ApprovalCard;
  assert.deepEqual(card.choices, ['once', 'deny']);
  assert.deepEqual(d.forms.sent, []);
  return { d, id, card };
}

test('press.order: even with the box ticked the button and price are seen once, then the order goes once', async (t) => {
  const { d, id, card } = await atLastPress(t, purchase);
  assert.equal(card.target['orders'], 'purchase');
  assert.match(card.payload, /Place order/);
  assert.match(card.payload, /Total: 20 EUR/);
  const run = await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', story(d));
  assert.deepEqual(
    [formState(d, id), approvals(d).length, releases(d)],
    ['accepted', 1, ['fill done', 'final done']],
  );
  assert.deepEqual(d.forms.sent, [{ url: AT, values: ['Robin Lark'], ref: 'e3' }]);
});

test('press.order: a no leaves the order unsent', async (t) => {
  const { d, card } = await atLastPress(t, purchase);
  await d.phone.change('POST', `/actions/${card.actionId}/decision`, { decision: 'deny' });
  await until('the run ends', () => formState(d, formCard(d, d.talk).body.errandId) !== 'running');
  assert.deepEqual([releases(d), d.forms.sent], [['fill done'], []]);
});

for (const change of [{ text: 'Total: 30 EUR' }, { text: '' }, { cardFields: 1 }])
  test(`press.order: after the yes the site gets nothing if it changes the price or asks for a card (${JSON.stringify(change)})`, async (t) => {
    const page = { ...purchase };
    const { d } = await atLastPress(t, page);
    Object.assign(page, change);
    const run = await d.approve();
    await d.settled(run, 'needs_owner');
    assert.deepEqual([d.forms.sent, releases(d)], [[], ['fill done']], story(d));
  });

test('press.sign: the signature needs its own yes even on a free form', async (t) => {
  const { d, card, id } = await atLastPress(t, {
    text: FREE,
    fields: [NAME],
    controls: [{ ...sends('e3', 'Sign agreement', '/sign'), class: 'sign' }],
  });
  assert.equal(card.target['orders'], 'sign');
  assert.match(card.payload, /Sign agreement/);
  const run = await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', story(d));
  assert.deepEqual([formState(d, id), approvals(d).length, d.forms.sent.length], ['accepted', 1, 1]);
});

test('press.order: a field for a card is left to the owner', async (t) => {
  const d = await dayOf(t, { pages: [{ ...purchase, cardFields: 1 }], press: () => assert.fail() }, [
    open,
    ends,
  ]);
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'succeeded', story(d));
  assert.equal(formState(d, formCard(d, d.talk).body.errandId), 'handed_over');
  assert.deepEqual([approvals(d), releases(d), d.forms.sent], [[], [], []]);
});

test('press.order: a price on a step does not ask for a press, a new order button goes on a fresh sheet', async (t) => {
  const d = await dayOf(
    t,
    {
      pages: [
        { text: 'Step 1 of 2\nTotal: 20 EUR', fields: [NAME], controls: [sends('e3', 'Next', '/2')] },
        { ...purchase, text: 'Step 2 of 2\nApplying is free of charge.', fields: [] },
      ],
      press: () => ({ page: 1, status: 200 }),
    },
    [open, goes('ask'), goes('fill'), press('step'), goes('ask'), ends],
  );
  assert.equal(await d.ask(d.talk, asksFor(AT)), 'needs_owner', story(d));
  await fillsForm(d, d.talk, { 'Full name': 'Robin Lark' });
  await signsForm(d, d.talk);
  await until('the new sheet', () => formCard(d, d.talk).body.step === 'more').catch(() =>
    assert.fail(story(d)),
  );
  assert.deepEqual([releases(d), approvals(d)], [['fill done', 'step done'], []]);
  assert.equal(d.forms.sent.length, 1);
  assert.equal(formCard(d, d.talk).body.record?.carries?.buttons?.at(-1)?.label, 'Place order');
});
