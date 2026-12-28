import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DocumentCard, JsonObject } from '@xinu/proto';
import { sha256 } from '../../src/tools/files/hash.ts';
import { madeFile } from '../documents/support/made.ts';
import { partsOf, withPart } from '../documents/support/signed-office.ts';
import { calls, seen, then } from '../documents/support/talk.ts';
import { textPdf } from '../file-jobs/support/pdfs.ts';
import { ownerRoot } from '../support/folders.ts';
import { textOf } from '../support/loop-lab.ts';
import { openFolder } from '../support/open-folder.ts';
import { type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { type TrackerDay, trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const CLIENTS = `
fields:
  - { name: firm, type: text }
  - { name: start, type: date }
key: [firm]
protected: []
views: []
writers: [primary]
`;
/** As a model goes on: with the id that the tool has told it. */
const next = (op: string, args: JsonObject): Turn =>
  then((all) =>
    calls('document', {
      op,
      docId: /doc_[0-9A-Z]{26}/.exec(all)?.[0] ?? assert.fail(all.slice(-500)),
      ...args,
    }),
  );
const letter = (more = ''): JsonObject[] => [
  { id: 'to', t: 'para', text: ['Dear Dana,'] },
  {
    id: 'body',
    t: 'para',
    text: ['we confirm that the work begins on ', { field: 'start_date' }, `.${more}`],
  },
];
const cards = (d: WholeDaemon): DocumentCard[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'document' ORDER BY id")
    .map((c) => JSON.parse(String(c['body'])) as DocumentCard);
/** What each request to the model ended with, for a test that failed. */
const asked = (d: WholeDaemon): string =>
  d.script.seen
    .map((s, i) => `${i + 1}. ${s.tools.length} tools, ${s.blocks.length} blocks: ${textOf(s).slice(-700)}`)
    .join('\n');
const blobOf = async (d: WholeDaemon, digest = ''): Promise<Buffer> =>
  Buffer.concat(await Array.fromAsync(d.host.port('blobs').open(digest)));
const versions = (d: WholeDaemon): Record<string, unknown>[] =>
  d.rows('SELECT n, sha256, finished FROM doc_versions ORDER BY n');

/** The tracker as the owner keeps it, with one row. Gives where its start stands. */
async function withRow(d: TrackerDay): Promise<JsonObject> {
  d.tracker('clients', CLIENTS);
  const op = { type: 'upsert', values: { firm: 'Heron Works', start: '2027-02-01' } };
  await d.phone.change('POST', '/trackers/personal/clients/records', { op });
  const { rows } = await d.page('clients');
  const [row] = rows;
  assert.ok(row);
  return { tracker: { collection: 'clients', record: row.id, field: 'start', rev: row.rev } };
}

test('daemon.document: a letter takes its date from the tracker, one word changes that alone, and the file is the shown one', async (t) => {
  const owner = ownerRoot(t);
  const d = await trackerDay(t, nothingToKeep);
  const source = await withRow(d);
  await openFolder(d, owner);
  const thread = await d.thread();
  d.script.add(
    calls('document', { op: 'start', kind: 'letter', title: 'Start of the work' }),
    next('write', { base: 0, tree: letter(), fields: [{ name: 'start_date', source }] }),
    next('render', { version: 1 }),
    says('Here is the letter.'),
  );
  assert.equal(await d.ask(thread, 'Write Dana a letter that confirms the start date'), 'succeeded');
  const [one, ...more] = cards(d);
  assert.deepEqual(more, []);
  assert.deepEqual([one?.finished, one?.findings], [true, []], seen().slice(-800));
  assert.deepEqual(
    one?.fields.map((f) => [f.name, f.value]),
    [['start_date', '1 February 2027']],
  );
  // The app reads the file that the card names.
  const shown = await d.phone.raw('GET', `/blobs/${one?.digest ?? ''}`);
  assert.equal(shown.status, 200);

  // Over a new start of the daemon.
  await d.stop();
  const again = await trackerDay(t, nothingToKeep, { root: d.root });
  again.script.add(
    next('set_field', { base: 1, field: 'start_date', source: { ownerWords: { quote: '3 March' } } }),
    next('render', { version: 2 }),
    says('It says 3 March now.'),
  );
  assert.equal(await again.ask(thread, 'Change the start date to 3 March'), 'succeeded');
  const [, two] = cards(again);
  assert.deepEqual(
    [two?.version, two?.finished, two?.fields.map((f) => f.value)],
    [2, true, ['3 March 2027']],
    asked(again),
  );
  const trees = again.rows('SELECT DISTINCT tree FROM doc_versions');
  assert.equal(trees.length, 1, 'nothing but the field is another one');

  again.script.add(
    next('deliver', { version: 2, to: join(owner, 'Letter.pdf') }),
    says('It is in your folder.'),
  );
  // Nothing is written into the owner's folder before the yes on the phone.
  assert.equal(await again.ask(thread, 'Give me the file'), 'needs_owner', asked(again));
  assert.deepEqual(readdirSync(owner), []);
  assert.equal(await again.settled(await again.approve(), 'needs_owner'), 'succeeded', asked(again));
  assert.deepEqual(readdirSync(owner), ['Letter v2.pdf']);
  assert.equal(sha256(readFileSync(join(owner, 'Letter v2.pdf'))), two?.digest);
  assert.doesNotMatch(again.lines.join(''), /Dana|Heron|Letter/, 'the log holds no word of it');
});

test('daemon.document: a figure that no source holds stops the build, and nothing is called finished or given out', async (t) => {
  const d = await trackerDay(t, nothingToKeep);
  const source = await withRow(d);
  d.script.add(
    calls('document', { op: 'start', kind: 'letter', title: 'Start of the work' }),
    next('write', { base: 0, tree: letter(' It costs 900 EUR.'), fields: [{ name: 'start_date', source }] }),
    next('render', { version: 1 }),
    next('deliver', { version: 1, to: 'Letter.pdf' }),
    says('One figure has no source yet.'),
  );
  const asked = 'Write Dana a letter that confirms the start date';
  assert.equal(await d.ask(await d.thread(), asked), 'succeeded');
  const [card] = cards(d);
  assert.deepEqual([card?.finished, card?.findings.map((f) => f.check)], [false, ['unsourced_figure']]);
  assert.deepEqual(
    versions(d).map((v) => v['finished']),
    [0],
  );
  assert.match(seen(), /this version is not finished/);
  assert.deepEqual(d.rows("SELECT id FROM actions WHERE operation = 'deliver'"), []);
});

test('daemon.document: a document that the owner gives becomes a template with one yes, and the next one is made of it', async (t) => {
  const LAW = 'The law of the place applies.';
  const d = await trackerDay(t, nothingToKeep);
  const thread = await d.thread();
  const bytes = await textPdf(['Dear Heron Works,', LAW]);
  d.script.add(
    calls('document', {
      ...{ op: 'propose_template', path: sha256(bytes), template: 'offer', kind: 'letter', fixed: ['law'] },
      fields: [{ name: 'client', type: 'text' }],
      tree: [
        { id: 'to', t: 'para', text: ['Dear ', { field: 'client' }, ','] },
        { id: 'law', t: 'para', text: [LAW] },
      ],
    }),
    says('Say yes on the card, and I use it.'),
  );
  await d.gives(thread, 'Use this as a template for our offers', 'offer.pdf', bytes);
  const [asked, ...others] = d.rows("SELECT id, kind, target, state FROM proposals WHERE kind = 'home_edit'");
  assert.deepEqual([asked?.['state'], others], ['open', []], seen().slice(-800));
  const isThere = (): boolean => existsSync(join(d.root, 'home', String(asked?.['target'])));
  assert.equal(isThere(), false, 'it is in force before the yes');
  await d.phone.change('POST', `/proposals/${String(asked?.['id'])}/resolve`, { decision: 'accept' });
  assert.equal(isThere(), true);
  d.script.add(
    calls('document', { op: 'start', kind: 'letter', title: 'Offer', template: 'offer' }),
    next('write', {
      base: 0,
      tree: [
        { id: 'to', t: 'para', text: ['Dear ', { field: 'client' }, ','] },
        { id: 'law', t: 'fixed', ref: 'law' },
      ],
      fields: [{ name: 'client', source: { ownerWords: { quote: 'Blue Boats' } } }],
    }),
    next('render', { version: 1 }),
    says('Here is the offer.'),
  );
  assert.equal(await d.ask(thread, 'Write the offer for Blue Boats'), 'succeeded');
  const [card] = cards(d);
  assert.deepEqual(
    [card?.finished, card?.fields.map((f) => f.value)],
    [true, ['Blue Boats']],
    seen().slice(-800),
  );
});

test('daemon.signed_back: the offer on the owner’s template, a signed copy with nothing else changed, and one with another sum', async (t) => {
  const law = 'The law of the place applies.';
  const template = await madeFile({
    kind: 'docx',
    markdown: `# Offer\n\nDear {{firm}},\n\nthe work begins on {{start}}. It costs 900 EUR.\n\n${law}`,
  });
  const d = await trackerDay(t, nothingToKeep);
  const start = await withRow(d);
  const { tracker } = start as { tracker: JsonObject };
  const thread = await d.thread();
  const path = (name: string): RegExp => new RegExp(`in/[\\w.-]*${name}[\\w.-]*`, 'g');
  const named = (all: string, name: string): string =>
    all.match(path(name))?.at(-1) ?? assert.fail(all.slice(-500));
  d.script.add(
    then((all) =>
      calls('document', { op: 'start', kind: 'letter', title: 'Offer', file: named(all, 'template') }),
    ),
    next('write', {
      base: 0,
      fields: [
        { name: 'firm', source: { tracker: { ...tracker, field: 'firm' } } },
        { name: 'start', source: start },
      ],
    }),
    next('render', { version: 1 }),
    next('deliver', { version: 1, to: 'Offer.docx' }),
    says('Here is the offer.'),
  );
  await d.gives(thread, 'Write the offer for the fixture client on my template', 'template.docx', template);
  const [offer, ...more] = cards(d);
  assert.deepEqual([offer?.finished, offer?.format, more], [true, 'docx', []], asked(d));
  const made = await blobOf(d, offer?.digest);
  const [old, filled] = [partsOf(template), partsOf(made)];
  assert.deepEqual(
    [...filled].filter(([name, text]) => old.get(name) !== text).map(([name]) => name),
    ['word/document.xml'],
  );
  const text = filled.get('word/document.xml') ?? '';
  for (const words of ['Heron Works', '1 February 2027', law]) assert.ok(text.includes(words), words);

  // The owner signs it by hand in Word, and in another copy one sum is not the same.
  const signs = (from: string, to: string): Buffer =>
    withPart(made, 'word/document.xml', text.replace(from, to));
  const back = async (name: string, bytes: Buffer): Promise<DocumentCard | undefined> => {
    d.script.add(
      then((all) =>
        calls('document', {
          op: 'returned',
          docId: /doc_[0-9A-Z]{26}/.exec(all)?.[0] ?? assert.fail(all.slice(-500)),
          path: named(all, name),
        }),
      ),
      says('I have looked at it.'),
    );
    await d.gives(thread, 'This came back', `${name}.docx`, bytes);
    return cards(d).at(-1);
  };
  const acts = (): unknown[] => d.rows("SELECT operation FROM actions WHERE operation <> 'returned'");
  const before = acts();
  const signed = await back('signed', made);
  assert.deepEqual([signed?.comparedWith, signed?.finished, signed?.findings], [1, true, []], asked(d));
  assert.match(signed?.note ?? '', /^Nothing else changed/);
  const other = await back('other', signs('900 EUR', '9900 EUR'));
  assert.deepEqual([other?.comparedWith, other?.finished], [1, false], asked(d));
  assert.match(other?.findings.map((f) => f.detail).join() ?? '', /"9900"/);
  assert.equal(cards(d).length, 3);
  assert.deepEqual(acts(), before, 'neither copy caused anything');
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  assert.doesNotMatch(d.lines.join(''), /Heron|Offer|9900/, 'the log holds no word of it');
});
