import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { ownerRoot } from '../support/folders.ts';
import { openFolder } from '../support/open-folder.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { screen } from '../support/screen.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { makeWord, para, run } from '../fixtures/workbooks/docs.ts';
import { DEARER, PRICES, isDearer } from './support/edits.ts';
import { wholeOf } from './support/hands.ts';
import { certificate, partsOf, signedBy } from './support/signed-office.ts';
import { officeForm, signedForm, signer } from './support/signed.ts';
import { calls, seen, watch } from './support/talk.ts';

const OLD = 'Item,Price\nTea,4\nBread,6\n';

/** On a Mac alone: the daemon that is killed is a process with the parser in the real sandbox. */
test(
  'edit.daemon_killed: a daemon that dies after it changed a table finds out, tells of it once and can still undo',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const path = join(folder, 'prices.csv');
    writeFileSync(path, OLD);
    const d = await wholeDaemon(t, [
      calls('sheet', { op: 'describe', source: { path } }),
      calls('sheet', {
        ...{ op: 'edit', source: { path }, baseTag: sha256(Buffer.from(OLD)) },
        changes: [{ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'B2', value: { n: '5' } }] }],
      }),
      { events: [{ text: 'Tea costs 5 now.' }, { stop: 'end' }] },
    ]);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);

    phone.drop();
    const first = await d.asProcess({ XINU_FAULT: 'doc_written:1' });
    const runId = textAt(await phone.send(thread, 'Tea costs 5 from today.'), 'runId');
    const isOver = see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
    const end = await Promise.race([first.ended, isOver.catch(() => first.ended)]);
    assert.deepEqual(end, { code: null, signal: 'SIGKILL' }, 'it ended where it was told to');
    assert.equal(readFileSync(path, 'utf8'), 'Item,Price\nTea,5\nBread,6\n');

    phone.drop();
    const second = await d.asProcess();
    await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
    await see.shows('what was changed', () => see.cards('notice', 'files_changed').length === 1);
    assert.deepEqual(see.cards('approval'), [], 'nobody was asked');
    await phone.answer(see.cards('notice', 'files_changed')[0]?.id ?? '', { action: 'undo' });
    await see.shows('how the undo went', () => see.cards('notice', 'files_put_back').length === 1);
    assert.equal(readFileSync(path, 'utf8'), OLD);
    assert.deepEqual(readdirSync(folder), ['prices.csv']);

    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    assert.deepEqual(
      d.rows("SELECT state FROM actions WHERE tool = 'sheet'").map((a) => a['state']),
      ['confirmed'],
      'it was not done twice',
    );
    assert.equal(d.rows('SELECT id FROM doc_edits').length, 1);
    d.script.check();
  },
);

/** With the switch as it is shipped. When E20 has passed, this expects the workbook itself to be changed. */
test(
  'edit.as_shipped: a workbook is changed in a copy beside it, a form of an office is filled in a copy, and nobody is asked',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const path = join(folder, 'prices.xlsx');
    writeFileSync(path, PRICES);
    const [form, filled] = [join(folder, 'form.pdf'), join(folder, 'form filled.pdf')];
    const blank = await officeForm(signer(t));
    writeFileSync(form, blank);
    const d = await wholeDaemon(t, [
      calls('sheet', { op: 'describe', source: { path } }),
      calls('sheet', { op: 'edit', source: { path }, baseTag: sha256(PRICES), ...DEARER }),
      { events: [{ text: 'It is in a copy.' }, { stop: 'end' }] },
      calls('doc', { op: 'read', source: { path: form }, part: 'form' }),
      calls('doc', { op: 'pdf', source: { path: form }, to: filled, fields: { name: 'Robin Example' } }),
      { events: [{ text: 'It is filled in, but for the signature.' }, { stop: 'end' }] },
    ]);
    watch(d.script);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);
    for (const words of ['Tea costs 5 from today.', 'Now fill in the form.']) {
      const runId = textAt(await phone.send(thread, words), 'runId');
      await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
    }
    assert.deepEqual(see.cards('approval'), []);
    assert.deepEqual(readFileSync(path), PRICES);
    const copy = readdirSync(folder).filter((n) => n.startsWith('prices ('));
    assert.match(copy.join(), /^prices \(edited \d{4}-\d\d-\d\d\)\.xlsx$/);
    assert.ok(await isDearer(readFileSync(join(folder, copy.join()))));
    assert.match(seen(), /not been checked by hand in Excel and Numbers yet/, 'the bot can say why');
    assert.deepEqual(readFileSync(form), blank);
    assert.equal((await valuesIn(readFileSync(filled))).get('name'), 'Robin Example');
    assert.match(seen(), /The publisher’s own signature is not in the copy.*Nothing was signed/);
    d.script.check();
  },
);

test(
  'edit.signed_form: a signed form is left alone until the owner orders a change, which is then a copy to be signed again',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const [form, copy] = [join(folder, 'form.pdf'), join(folder, 'form new name.pdf')];
    const signed = await signedForm(signer(t), { as: 'person', isSeen: true });
    writeFileSync(form, signed);
    const fills = { op: 'pdf', source: { path: form }, to: copy, fields: { name: 'Robin Example' } };
    const reads = (path: string) => calls('doc', { op: 'read', source: { path }, part: 'form' });
    const d = await wholeDaemon(t, [
      reads(form),
      calls('doc', fills),
      { events: [{ text: 'The form is signed, so I left it as it is.' }, { stop: 'end' }] },
      calls('doc', { ...fills, signed: 'take_out' }),
      { events: [{ text: 'It is in a copy, which has to be signed again.' }, { stop: 'end' }] },
      // What takes the form by its name afterwards gets the form.
      reads(form),
      { events: [{ text: 'The form itself still bears the signature.' }, { stop: 'end' }] },
    ]);
    watch(d.script);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);
    const says = async (words: string): Promise<string> => {
      const before = seen().length;
      const runId = textAt(await phone.send(thread, words), 'runId');
      await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
      return seen().slice(before);
    };

    assert.match(await says('What is in the form?'), /This file is signed/);
    assert.deepEqual(readdirSync(folder), ['form.pdf'], 'without an order nothing is made');

    const told = await says('Change the name in the signed form to Robin Example.');
    assert.match(told, /has to be signed again by Example Office/);
    assert.deepEqual(see.cards('approval'), [], 'nobody was asked');
    assert.deepEqual(readdirSync(folder).sort(), ['form new name.pdf', 'form.pdf']);
    const made = readFileSync(copy);
    assert.equal((await valuesIn(made)).get('name'), 'Robin Example');
    assert.doesNotMatch(await wholeOf(made), /ByteRange|Example Office/);

    const again = await says('Is the form still signed?');
    assert.deepEqual(readFileSync(form), signed, 'the original is what it was, byte for byte');
    assert.ok(again.includes(`"tag":"${sha256(signed)}"`), 'the form, and not its copy');
    d.script.check();
  },
);

test(
  'edit.signed_office: a signed letter and a signed workbook are changed in a copy without the signature, by an order',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const cert = certificate(t);
    const [letter, book] = [join(folder, 'letter.docx'), join(folder, 'prices.xlsx')];
    const [signedLetter, signedBook] = [
      signedBy(makeWord({ body: para(run('We pay 900.')) }), cert),
      signedBy(PRICES, cert),
    ];
    writeFileSync(letter, signedLetter);
    writeFileSync(book, signedBook);
    const inLetter = {
      ...{ op: 'edit', source: { path: letter }, baseTag: sha256(signedLetter) },
      edits: [{ find: '900', replace: '950' }],
    };
    const inBook = { op: 'edit', source: { path: book }, baseTag: sha256(signedBook), ...DEARER };
    const d = await wholeDaemon(t, [
      calls('doc', { op: 'read', source: { path: letter } }),
      calls('sheet', { op: 'describe', source: { path: book } }),
      calls('doc', inLetter),
      calls('sheet', inBook),
      { events: [{ text: 'Both are signed, so I left them as they are.' }, { stop: 'end' }] },
      calls('doc', { ...inLetter, signed: 'take_out' }),
      calls('sheet', { ...inBook, signed: 'take_out' }),
      { events: [{ text: 'Both are in copies, which have to be signed again.' }, { stop: 'end' }] },
    ]);
    watch(d.script);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);
    const says = async (words: string): Promise<string> => {
      const before = seen().length;
      const runId = textAt(await phone.send(thread, words), 'runId');
      await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
      return seen().slice(before);
    };

    const first = await says('What do they say?');
    assert.match(first, /The file is signed: [^"]*Ana Example/, 'known before anything is tried');
    assert.match(first, /This file is signed/);
    assert.deepEqual(readdirSync(folder).sort(), ['letter.docx', 'prices.xlsx']);

    const told = await says('Change the rent to 950 and tea to 5, in both signed files.');
    assert.match(told, /has to be signed again by Ana Example/);
    assert.deepEqual(see.cards('approval'), []);
    const copies = readdirSync(folder).filter((n) => n.includes('(edited'));
    assert.equal(copies.length, 2);
    for (const name of copies)
      assert.ok(![...partsOf(readFileSync(join(folder, name))).keys()].some((n) => /signature/i.test(n)));
    assert.deepEqual([readFileSync(letter), readFileSync(book)], [signedLetter, signedBook]);
    d.script.check();
  },
);
