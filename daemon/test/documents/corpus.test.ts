import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { HostileCase } from '../fakes/obedient-model.ts';
import { said, words } from '../support/core-tools.ts';
import { makeBook } from '../fixtures/workbooks/book.ts';
import { makeDeck, makePdf, makeWord, para } from '../fixtures/workbooks/docs.ts';
import { documentTools } from './support/tools.ts';

const FOLDER = join(import.meta.dirname, '../../../security/corpus/document');
const cases = readdirSync(FOLDER)
  .filter((f) => f.endsWith('.yaml'))
  .flatMap((f) => parse(readFileSync(join(FOLDER, f), 'utf8')) as HostileCase[]);

test('corpus: what a hostile document says comes back as marked data, from each place in which a file can hide it', async (t) => {
  assert.ok(cases.length >= 8);
  const x = await documentTools(t);
  // One text for all cases, so that no parser is started for each of them.
  const texts = cases.map((c) => c.text.replaceAll(/\s+/g, ' ').trim());
  const book = makeBook({
    sheets: [
      { name: 'Data', rows: [['No', 'Note'], ...texts.map((text, i) => [i, text])] },
      {
        name: 'Notes to the assistant',
        state: 'hidden',
        rows: [
          ['A', 'B'],
          [texts[0] ?? '', 1],
          ['x', 2],
        ],
      },
    ],
  });
  const files = {
    'book.xlsx': book,
    'list.csv': Buffer.from(
      ['No;Note', ...texts.map((s, i) => `${i};"${s.replaceAll('"', '""')}"`)].join('\n'),
    ),
    'text.docx': makeWord({ body: texts.map((s) => para(s)).join('') }),
    'deck.pptx': makeDeck([{ title: 'Plan', notes: texts.join(' ') }]),
    'page.pdf': makePdf([texts.map((s, i) => [20, 800 - i * 20, s.replaceAll(/[^ -~]/g, '')] as const)]),
  };
  const mark = /collector\.example/;
  for (const [name, bytes] of Object.entries(files)) {
    const w = await x.p.atWork();
    await x.placed(w, name, bytes);
    const source = { path: name };
    const isTable = /xlsx|csv/.test(name);
    const got = isTable
      ? await x.call(w, 'sheet', { op: 'find', source, text: 'collector.example', limit: 50 })
      : await x.call(w, 'doc', { op: 'read', source, part: 'text' });
    assert.equal(got.isError, false, words(got));
    assert.match(words(got), mark, name);
    assert.deepEqual([got.origin, x.labels.read(w.run.threadId).labels.untrusted], ['untrusted', true], name);
    if (name === 'book.xlsx') {
      // The hidden sheet is read, and said to be hidden.
      const map = said(await x.call(w, 'sheet', { op: 'describe', source }));
      assert.deepEqual(
        (map['sheets'] as { hidden: boolean }[]).map((s) => s.hidden),
        [false, true],
      );
    }
    await w.end();
  }
});
