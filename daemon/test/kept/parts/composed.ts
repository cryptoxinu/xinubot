import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { openPdf } from '../../../src/documents/pdf/read.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const WRITES = 'Write a letter that tells the harbour: the boat is ready on 3 March 2027.';
const MOVES = 'The boat needs a day more. Put 4 March 2027 into the letter.';
const TITLE = 'The boat is ready';
const day = (quote: string): JsonObject => ({ ownerWords: { quote } });

/** The document as the tool has named it to the model. */
const docIn = (seen: Seen): string =>
  /doc_[0-9A-Z]{26}/.exec(JSON.stringify(seen.blocks))?.[0] ??
  assert.fail('the model was told of no document');
const next =
  (operation: string, args: () => JsonObject) =>
  (seen: Seen): Turn =>
    finds('document', operation, { docId: docIn(seen), ...args() });
/** The version that the next change starts from. */
let base = 0;

const versionsIn = ({ d }: World, doc: string): Record<string, unknown>[] =>
  d.rows('SELECT n, parent, sha256, finished FROM doc_versions WHERE doc_id = ? ORDER BY n', doc);
const newestOf = (w: World, doc: string): number =>
  Number(w.d.rows('SELECT current FROM documents WHERE id = ?', doc)[0]?.['current'] ?? 0);
/** The words of the file that was built of this version. */
async function textOf(w: World, doc: string, n: number): Promise<string> {
  const version = versionsIn(w, doc).find((v) => v['n'] === n) ?? assert.fail(`version ${n} is gone`);
  assert.equal(version['finished'], 1, w.shown().slice(-800));
  const { bytes } = await w.d.phone.raw('GET', `/blobs/${String(version['sha256'])}`);
  return (await (await openPdf(Buffer.from(bytes))).unit(0)).text;
}

/** A letter that a bot has composed: its versions with their files, and what a change of one value needs to know. */
export const composed: Part = {
  ...{ name: 'composed documents', letter: 'b' },
  talk: {
    [WRITES]: [
      finds('document', 'start', { kind: 'letter', title: TITLE }),
      next('write', () => ({
        base: 0,
        tree: [{ id: 'body', t: 'para', text: ['The boat is ready on ', { field: 'ready' }, '.'] }],
        fields: [{ name: 'ready', source: day('3 March 2027') }],
      })),
      next('render', () => ({ version: 1 })),
      says('Here is the letter.'),
    ],
    [MOVES]: [
      finds('document', 'versions', {}),
      next('set_field', () => ({ base, field: 'ready', source: day('4 March 2027') })),
      next('render', () => ({ version: base + 1 })),
      says('It says 4 March now.'),
    ],
  },
  async put(w) {
    const thread = await w.thread();
    await w.ask(thread, WRITES);
    const [doc, ...more] = w.d.rows('SELECT id FROM documents');
    assert.deepEqual([doc === undefined, more], [false, []], w.shown().slice(-800));
    const id = String(doc?.['id']);
    assert.match(await textOf(w, id, 1), /ready on 3 March 2027\./);
    return { thread, doc: id };
  },
  async tries(w, found) {
    const { thread, doc } = found as Record<'thread' | 'doc', string>;
    base = newestOf(w, doc);
    assert.ok(base > 0, 'the document is gone');
    await w.ask(thread, MOVES);
    // One value is another one, the rest came from the version before, and that still has its file.
    assert.match(await textOf(w, doc, base + 1), /The boat is ready on 4 March 2027\./);
    assert.match(await textOf(w, doc, 1), /ready on 3 March 2027\./);
    assert.equal(versionsIn(w, doc).at(-1)?.['parent'], base);
  },
};
