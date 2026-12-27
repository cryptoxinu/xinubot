import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { sha256 } from '../../src/tools/files/hash.ts';
import { openPdf } from '../../src/documents/pdf/read.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { textPdf } from '../file-jobs/support/pdfs.ts';
import { CONTRACT, ROW, cell, docLab, found } from './support/lab.ts';

const para = (id: string, ...text: Json[]): JsonObject => ({ id, t: 'para', text });
const textOf = async (bytes: Buffer): Promise<string> => {
  const file = await openPdf(bytes);
  const all: string[] = [];
  for (let i = 0; i < file.count; i++) all.push((await file.unit(i)).text);
  return all.join('\n').replaceAll(/\s+/g, ' ');
};

describe('artifact.contract', () => {
  it('is built from its template, shown, changed in one field, saved by its digest and restored', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    const one = await x.doc(w, 'render', { docId, version: 1 });
    assert.deepEqual([said(one)['finished'], said(one)['pages']], [true, 2], words(one));
    const [card] = x.p.cards('document');
    const { body } = card ?? assert.fail('no card');
    assert.deepEqual([body['finished'], body['digest']], [true, said(one)['sha256']]);
    assert.deepEqual(
      (body['fields'] as JsonObject[]).map((f) => [f['name'], f['value']]),
      [
        ['client', 'Heron Works'],
        ['start_date', '1 February 2027'],
        ['end_date', '31 December 2027'],
        ['fee', '4800.00 EUR'],
      ],
    );
    await x.doc(w, 'render', { docId, version: 1 });
    assert.equal(x.p.cards('document').length, 1, 'each version has one card');

    x.p.say(w.run.threadId, 'Change the start date to 3 March');
    const source = { ownerWords: { quote: '3 March' } };
    const two = said(await x.doc(w, 'set_field', { docId, base: 1, field: 'start_date', source }));
    assert.deepEqual([two['version'], two['finished'], two['changed']], [2, true, ['start_date']]);
    assert.deepEqual(two['pagesChanged'], [1]);
    const diff = said(await x.doc(w, 'compare', { docId, a: 1, b: 2 }));
    assert.deepEqual(diff['fields'], [{ name: 'start_date', was: '1 February 2027', is: '3 March 2027' }]);
    assert.deepEqual(diff['blocks'], []);

    // Not before the owner has seen it.
    const to = 'Agreement.pdf';
    refusedWith(await x.doc(w, 'deliver', { docId, version: 2, to }), 'conflict', /has not seen/);
    await x.doc(w, 'render', { docId, version: 2 });
    const given = await x.doc(w, 'deliver', { docId, version: 2, to });
    assert.notEqual(given.isError, true, words(given));
    const bytes = readFileSync(x.ws(w, 'Agreement v2.pdf'));
    assert.equal(sha256(bytes), two['sha256']);
    const text = await textOf(bytes);
    assert.match(text, /begins on 3 March 2027 and ends on 31 December 2027\./);
    assert.match(text, /This limit is 10% of the fee/);
    assert.deepEqual(x.rows('SELECT state FROM documents'), [{ state: 'delivered' }]);

    const back = said(await x.doc(w, 'restore', { docId, version: 1 }));
    assert.deepEqual([back['version'], back['sameAs'], back['finished']], [3, 1, true]);
    const [first, , third] = x.rows('SELECT sha256 FROM doc_versions ORDER BY n');
    assert.deepEqual(third, first);
  });
});

describe('fields.from_source', () => {
  it('takes a value from a tracker, a file and the words of the owner, and none that does not stand there', async (t) => {
    const x = await docLab(t);
    let w = await x.p.atWork({ words: 'Offer them 1500 EUR, please' });
    x.row(w.run.space);
    const mail = await textPdf(['We are Heron Works', 'Signed 13 March 2027']);
    await x.placed(w, 'mail.pdf', mail);
    const { docId } = said(await x.doc(w, 'start', { kind: 'letter', title: 'Offer' })) as { docId: string };
    const tree = [para('a', { field: 'who' }, ' gets ', { field: 'sum' }, ' from ', { field: 'day' })];
    const write = (day: Json): ReturnType<typeof x.doc> =>
      x.doc(w, 'write', {
        ...{ docId, base: 0, tree },
        fields: [
          { name: 'who', source: cell('firm') },
          { name: 'sum', source: { ownerWords: { quote: '1500 EUR' } } },
          { name: 'day', source: day },
        ],
      });
    const file = { path: 'mail.pdf' };
    for (const [source, code, why] of [
      [{ file, quote: '3 March 2027' }, 'invalid_argument', /does not stand/],
      [{ file, quote: '14 March 2027' }, 'invalid_argument', /does not stand/],
      [{ file: { ...file, page: 1 }, quote: '13 March 2027' }, 'invalid_argument', /does not stand/],
      [{ ownerWords: { quote: '1600 EUR' } }, 'invalid_argument', /has not written this/],
      [cell('start', 7), 'conflict', /at revision 1/],
      [cell('nothing'), 'invalid_argument', /no field nothing/],
      [{ ...cell('start'), quote: 'x' }, 'invalid_argument', /a source is/],
    ] as const) {
      refusedWith(await write(source), code, why);
      w = await x.goesOn(w);
      await x.placed(w, 'mail.pdf', mail);
    }
    assert.deepEqual(x.rows('SELECT * FROM doc_versions'), []);

    const made = await write({ file, quote: '13 March 2027' });
    assert.deepEqual(found(made), [], words(made));
    const { fields } = said(await x.doc(w, 'render', { docId, version: 1 })) as { fields: JsonObject[] };
    assert.deepEqual(
      fields.map((f) => f['value']),
      ['Heron Works', '1500 EUR', '13 March 2027'],
    );
    assert.equal(fields[2]?.['from'], 'mail.pdf, page 2');
    // What came from the file marks the document, its card and its file.
    assert.equal(made.labels?.untrusted, true);
  });
  it('a figure that the model wrote itself keeps the document from being finished', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const { docId } = said(await x.doc(w, 'start', { kind: 'letter', title: 'Offer' })) as { docId: string };
    const c = await x.doc(w, 'write', { docId, base: 0, tree: [para('a', 'It costs 900 EUR.')] });
    assert.deepEqual([said(c)['finished'], found(c)], [false, ['unsourced_figure']]);
    await x.doc(w, 'render', { docId, version: 1 });
    // finished.only_checked: no way gives out such a version, also not one that was shown or restored.
    refusedWith(await x.doc(w, 'deliver', { docId, version: 1, to: 'a.pdf' }), 'conflict', /not finished/);
    assert.equal(said(await x.doc(w, 'restore', { docId, version: 1 }))['finished'], false);
    refusedWith(await x.doc(w, 'deliver', { docId, version: 2, to: 'a.pdf' }), 'conflict', /not finished/);
    assert.deepEqual(x.rows('SELECT DISTINCT finished FROM doc_versions'), [{ finished: 0 }]);
  });
});

describe('set_field.only_that', () => {
  it('refuses a date that can be read in two ways, and words that fit two fields', async (t) => {
    const x = await docLab(t);
    let w = await x.p.atWork();
    const docId = await x.contract(w);
    const set = (field: string, quote: string): ReturnType<typeof x.doc> =>
      x.doc(w, 'set_field', { docId, base: 1, field, source: { ownerWords: { quote } } });
    x.p.say(w.run.threadId, 'The start date is 03/04/2027');
    refusedWith(await set('start_date', '03/04/2027'), 'ambiguous_target', /two ways/);
    x.p.say(w.run.threadId, 'Change the date to 5 March 2027');
    refusedWith(await set('start_date', '5 March 2027'), 'ambiguous_target', /more than one field/);
    w = await x.goesOn(w);
    x.p.say(w.run.threadId, 'The fee is 1.500 EUR');
    refusedWith(await set('fee', '1.500 EUR'), 'ambiguous_target', /two ways/);
    x.p.say(w.run.threadId, 'The start date is 6 March 2027 and the end date is 7 May 2027');
    refusedWith(await set('start_date', '7 May 2027'), 'ambiguous_target', /more than one field/);
    refusedWith(await set('nobody', '7 May 2027'), 'invalid_argument', /no field nobody/);
    assert.equal(x.rows('SELECT * FROM doc_versions').length, 1);
    w = await x.goesOn(w);
    const c = await set('end_date', '7 May 2027');
    assert.deepEqual(said(c)['changed'], ['end_date'], words(c));
  });
  it('changes nothing else in 10 updates in a row', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    for (let i = 1; i <= 10; i++) {
      x.row(w.run.space, { ...ROW, start: `2027-02-${String(i + 10)}` }, i + 1);
      const args = { docId, base: i, field: 'start_date', source: cell('start', i + 1) };
      assert.equal(said(await x.doc(w, 'set_field', args))['finished'], true);
      const diff = said(await x.doc(w, 'compare', { docId, a: i, b: i + 1 }));
      assert.deepEqual(
        [(diff['fields'] as JsonObject[]).map((f) => f['name']), diff['blocks'], diff['pages']],
        [['start_date'], [], [1]],
      );
    }
  });
});

describe('pins.hold', () => {
  it('a changed template or row does not reach a document, and a change of an old version is refused', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    const path = `spaces/${w.run.space}/templates/service/template.yaml`;
    x.home.set(path, CONTRACT.replace('Neither side is', 'Both sides are'));
    x.row(w.run.space, { ...ROW, firm: 'Another firm' }, 2);
    const args = { docId, base: 1, field: 'end_date', source: cell('end', 2) };
    assert.equal(said(await x.doc(w, 'set_field', args))['version'], 2);
    const [, second] = x.rows('SELECT sha256 FROM doc_versions ORDER BY n');
    const kept = Buffer.concat(await Array.fromAsync(x.p.port('blobs').open(String(second?.['sha256']))));
    assert.match(await textOf(kept), /made with Heron Works\..*Neither side is liable/);
    refusedWith(await x.doc(w, 'set_field', args), 'conflict', /at version 2/);
  });
  it('a tree cannot leave out, double or move a fixed block, nor drop a field', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    const [row] = x.rows('SELECT tree FROM doc_versions');
    const tree = JSON.parse(String(row?.['tree'])) as JsonObject[];
    const write = (all: JsonObject[]): ReturnType<typeof x.doc> =>
      x.doc(w, 'write', { docId, base: 1, tree: all });
    const [law] = tree.filter((b) => b['id'] === 'law');
    const rest = tree.filter((b) => b['id'] !== 'law');
    for (const all of [rest, [...tree, { ...law, id: 'again' }], [law ?? {}, ...rest]])
      refusedWith(await write(all), 'invalid_argument', /stand each once and in this order/);
    refusedWith(
      await write(tree.map((b) => (b['id'] === 'parties' ? para('parties', 'With Heron Works.') : b))),
      'invalid_argument',
      /the field client is missing/,
    );
    assert.equal(x.rows('SELECT * FROM doc_versions').length, 1);
  });
});

describe('deliver.digest', () => {
  it('asks before it writes outside, says what it is, and replaces nothing', async (t) => {
    const x = await docLab(t);
    await x.addFolder(x.owner, 'write');
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    const { sha256: digest } = said(await x.doc(w, 'render', { docId, version: 1 }));
    const to = join(x.owner, 'Agreement.pdf');
    const save = (): ReturnType<typeof x.doc> => x.doc(w, 'deliver', { docId, version: 1, to });
    const waits = await save();
    assert.equal(waits.wait?.needs, 'approval', words(waits));
    assert.match(JSON.stringify(x.p.card(x.actionOf(waits).id).body), /version 1, as its card showed it/);
    assert.deepEqual(
      readdirSync(x.owner).filter((n) => n.endsWith('.pdf')),
      [],
    );
    const first = await x.answer(w, waits);
    assert.notEqual(first.isError, true, words(first));
    assert.equal(sha256(readFileSync(join(x.owner, 'Agreement v1.pdf'))), digest);
    refusedWith(await save(), 'conflict', /is there already/);
    assert.deepEqual(
      readdirSync(x.owner).filter((n) => n.endsWith('.pdf')),
      ['Agreement v1.pdf'],
    );
  });
});

describe('sign_here.empty', () => {
  it('is a box with a name and nothing in it, and no form of a tree puts something there', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const { docId } = said(await x.doc(w, 'start', { kind: 'letter', title: 'Yes' })) as { docId: string };
    const sign = { id: 'sign', t: 'sign_here', who: 'For the client' };
    for (const more of [{ text: ['Heron'] }, { items: [['Heron']] }])
      refusedWith(
        await x.doc(w, 'write', { docId, base: 0, tree: [{ ...sign, ...more }] }),
        'invalid_argument',
        /takes no/,
      );
    const c = await x.doc(w, 'write', { docId, base: 0, tree: [para('a', 'We agree.'), sign] });
    assert.deepEqual(found(c), [], words(c));
    const [row] = x.rows('SELECT sha256 FROM doc_versions');
    const bytes = Buffer.concat(await Array.fromAsync(x.p.port('blobs').open(String(row?.['sha256']))));
    assert.equal((await textOf(bytes)).trim(), 'We agree. For the client');
  });
});

describe('document.start', () => {
  it('says of a deck and a form that they are not built, and knows no template that is not in force', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    for (const kind of ['deck', 'form']) {
      const c = await x.doc(w, 'start', { kind, title: 'A' });
      assert.deepEqual([c.unsupported?.kind, c.unsupported?.lane], ['not_built', 'L51b']);
    }
    const args = { kind: 'contract', title: 'A', template: 'service' };
    refusedWith(await x.doc(w, 'start', args), 'not_found', /no such template/);
    x.home.set(`spaces/${w.run.space}/templates/service/template.yaml`, 'kind: contract\nblocks: 3\n');
    refusedWith(await x.doc(w, 'start', args), 'invalid_argument', /cannot be used/);
    assert.deepEqual(x.rows('SELECT * FROM documents'), []);
  });
  it('the documents of this conversation can be asked for, and one of another is not there', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    const listed = { docId, title: 'Agreement', kind: 'contract', current: 1, state: 'finished' };
    // A later session of the conversation no longer sees the id, and finds the document by asking.
    const later = await x.goesOn(w);
    assert.deepEqual(said(await x.doc(later, 'versions', {})), { documents: [listed] });
    const { tree } = said(await x.doc(later, 'versions', { docId }));
    assert.deepEqual(
      (tree as JsonObject[]).map((b) => b['id']),
      ['title', 'parties', 'term', 'liability', 'turn', 'pay_head', 'pay', 'law', 'sign'],
    );
    await later.end();
    const other = await x.p.atWork();
    refusedWith(await x.doc(other, 'versions', { docId }), 'not_found', /in this conversation/);
    assert.deepEqual(said(await x.doc(other, 'versions', {})), { documents: [] });
  });
});
