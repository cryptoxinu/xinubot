import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocFault } from '../../src/documents/limits.ts';
import type { OwnersWord } from '../../src/documents/signed.ts';
import type { Change } from '../../src/documents/work.ts';
import { plain, utf8 } from '../../src/documents/patch/zip.ts';
import { type Case, inCells, inWord } from './support/signed-corpus.ts';
import { changed, partsOf } from './support/signed-office.ts';

const word = (w?: OwnersWord): Change => ({
  ...{ op: 'text', change: { edits: [{ find: '900', replace: '950' }] }, isUntracked: true },
  ...(w === undefined ? {} : { onSigned: w }),
});
const cells = (w?: OwnersWord): Change => ({
  ...{ op: 'cells', formulasAsText: false, ...(w === undefined ? {} : { onSigned: w }) },
  changes: [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B2', value: { n: '5' } }] }],
});

/** All words of a Word file, one after the other, by a way that knows nothing of signatures. */
const wordsIn = (bytes: Buffer): string =>
  [...(partsOf(bytes).get('word/document.xml') ?? '').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)</g)]
    .map(([, t = '']) => plain(utf8(t)))
    .join('');
/** What the cells show, one after the other, but for those that the change is about. */
function cellsIn(bytes: Buffer): string {
  const parts = partsOf(bytes);
  const texts = (xml: string): string =>
    [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)</g)].map(([, t = '']) => plain(utf8(t))).join('');
  const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si\s*\/>|<si>([^]*?)<\/si>/g)].map(
    ([, x = '']) => texts(x),
  );
  const sheet = parts.get('xl/worksheets/sheet1.xml') ?? '';
  return [...sheet.matchAll(/<c\s([^>]*?)(?:\/>|>([^]*?)<\/c>)/g)]
    .flatMap(([, a = '', body = '']) => {
      const ref = /\br="([^"]+)"/.exec(a)?.[1] ?? '';
      if (['B2', 'B3'].includes(ref)) return [];
      const value = /<v>([^<]*)</.exec(body)?.[1] ?? '';
      return [/t="s"/.test(a) ? (shared[Number(value)] ?? '') : value === '' ? texts(body) : value];
    })
    .join('');
}
const pictures = (bytes: Buffer): string[] =>
  [...partsOf(bytes).keys()].filter((n) => n.includes('/media/')).sort();
/** The text without what may go, where each piece is found by the words that stay before it. */
function without(text: string, { gone }: Case): string {
  return gone.reduce((left, piece) => {
    const [before = '', mark = ''] = piece.split('|');
    const at = left.indexOf(`${before}${mark}`);
    assert.ok(at >= 0, `${piece} stands in ${left}`);
    return left.slice(0, at + before.length) + left.slice(at + before.length + mark.length);
  }, text);
}
const notesOf = (answer: { notes?: unknown }): string => ((answer.notes ?? []) as string[]).join('\n');

/** What this file gives without an order and with one, held against what it is. */
async function wrongIn(
  c: Case,
  change: (w?: OwnersWord) => Change,
  textIn: (b: Buffer) => string,
): Promise<string[]> {
  const wrong: string[] = [];
  const say = (is: boolean, what: string): void => void (is || wrong.push(`${c.name}: ${what}`));
  const free = await changed(c.bytes, change()).catch((e: unknown) => {
    if (e instanceof DocFault && e.code === 'conflict') return null;
    throw new Error(c.name, { cause: e });
  });
  say((free === null) === (c.is === 'signed'), free === null ? 'is held as signed' : 'is not held');
  const ordered = await changed(c.bytes, change('take_out')).catch((e: unknown) => String(e));
  if (typeof ordered === 'string') return [...wrong, `${c.name}, by an order: ${ordered}`];
  for (const got of free === null ? [ordered] : [free, ordered]) {
    const notes = notesOf(got.answer);
    const isTold = notes.includes('Nobody can tell from here whether somebody has signed');
    say(isTold === (c.is === 'cannot tell'), isTold ? `is doubted: ${notes}` : 'passes without a word');
    say(notes.includes('signed again') === (c.is === 'signed'), `the notes are: ${notes}`);
    // The property: what goes is one of the sure marks, and every other word is as it was.
    const [was, now] = [without(textIn(c.bytes), c), textIn(got.made)];
    say(now.replace('950', '900') === was, `the text is ${JSON.stringify(now)}`);
    const left = pictures(c.bytes).filter((n) => !c.pictures.some((p) => n.endsWith(`/${p}.png`)));
    say(pictures(got.made).join() === left.join(), `the pictures are ${pictures(got.made).join()}`);
    const out = (got.answer['takenOut'] as string[]).length;
    say(out === c.gone.length + c.pictures.length, `${out} are named as taken out`);
  }
  return wrong;
}
const all = async (cases: readonly Case[], ...how: [typeof word, typeof wordsIn]): Promise<void> => {
  const wrong = [];
  for (const c of cases) wrong.push(...(await wrongIn(c, ...how)));
  assert.deepEqual(wrong, []);
};

test('signed.only_sure.word: an order takes nothing out of a letter but what is surely a signature', () =>
  all(inWord, word, wordsIn));
test('signed.only_sure.cells: an order takes nothing out of a workbook but what is surely a signature', () =>
  all(inCells, cells, cellsIn));
