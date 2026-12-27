import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import type { Asks, VaultReader } from '../../daemon/src/vault/reader/child.ts';
import { type Said, checkOf, question } from '../../daemon/src/vault/reader/ask.ts';

/*
 * What the reader said, kept by a digest of the question, so that the whole way of a message can be run again without the
 * model. One line for each question: its digest, and the words or the number that came back.
 */
const digest = (kind: 'find' | 'check', words: string): string =>
  createHash('sha256').update(`${kind}\n${words}`).digest('base64url').slice(0, 16);

/** The reader, and every answer of it written to a file. */
export const writtenDown = (reader: VaultReader, file: string): VaultReader => ({
  wake: () => reader.wake(),
  read: (work) =>
    reader.read((q) =>
      work(heard(q, (key, said) => appendFileSync(file, `${key} ${JSON.stringify(said)}\n`))),
    ),
  get why() {
    return reader.why;
  },
});
const heard = (q: Asks, note: (key: string, said: string | number) => void): Asks => ({
  async find(said) {
    const answer = await q.find(said);
    note(digest('find', question(said)), answer);
    return answer;
  },
  async check(said, piece) {
    const sure = await q.check(said, piece);
    note(digest('check', checkOf(said, piece)), sure);
    return sure;
  },
});

/** A reader that says what was written down. `unknown` hears of each question that nobody asked then. */
export function saidAgain(files: readonly string[], unknown: (kind: 'find' | 'check') => void): VaultReader {
  const known = new Map(
    files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line): [string, unknown] => [line.slice(0, 16), JSON.parse(line.slice(17))]),
    ),
  );
  const answer = (kind: 'find' | 'check', words: string): unknown => {
    const said = known.get(digest(kind, words));
    if (said === undefined) unknown(kind);
    return said;
  };
  const asks: Asks = {
    find: (said: Said) => Promise.resolve((answer('find', question(said)) as string | null) ?? 'NONE'),
    check: (said, piece) => Promise.resolve(Number(answer('check', checkOf(said, piece)) ?? 0)),
  };
  return { wake: () => undefined, read: (work) => work(asks), why: null };
}
