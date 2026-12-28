import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { type GitObject, type ObjectType, oidOf } from '../../src/bots/git/objects.ts';
import type { Answer, FixtureWeb } from '../support/fixture-web.ts';

const CALLED = 'application/x-git-upload-pack';
export const greeting = (body: string | Buffer): Answer => ({ type: `${CALLED}-advertisement`, body });
export const answer = (body: string | Buffer): Answer => ({ type: `${CALLED}-result`, body });

/**
 * The real git of this machine gives out the repository in `dir`, as a public server does. `at`: host and path. `opens`:
 * what each answer with files waits for.
 */
export function serveGit(
  web: FixtureWeb,
  at: string,
  dir: string,
  opens: () => Promise<void> = () => Promise.resolve(),
): void {
  const git = (input: Buffer, ...args: string[]): Buffer =>
    execFileSync('git', ['upload-pack', '--stateless-rpc', ...args, dir], {
      env: {
        ...{ PATH: process.env['PATH'], HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        GIT_PROTOCOL: 'version=2',
      },
      ...{ input, maxBuffer: 100_000_000, stdio: 'pipe' },
    });
  web.set(`${at}/info/refs`, () => greeting(git(Buffer.alloc(0), '--advertise-refs')));
  web.set(`${at}/git-upload-pack`, async (_, asked) => {
    if (asked.body.includes('command=fetch')) await opens();
    return answer(git(asked.bytes));
  });
}

const lineOf = (data: string | Buffer): Buffer => {
  const body = Buffer.from(data);
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, '0')), body]);
};
export const lines = (...all: (string | Buffer)[]): Buffer =>
  Buffer.concat([...all.map(lineOf), Buffer.from('0000')]);
export const HELLO = lines('version 2\n', 'ls-refs\n', 'fetch=shallow\n', 'object-format=sha1\n');
/** The answer to a `fetch`: the pack in pieces, with words of the server between them. */
export function packed(pack: Buffer): Buffer {
  const pieces: Buffer[] = [];
  for (let at = 0; at < pack.length; at += 60_000)
    pieces.push(Buffer.concat([Buffer.from([1]), pack.subarray(at, at + 60_000)]));
  return lines('packfile\n', Buffer.from('\x02Counting objects\n'), ...pieces);
}
/** A server of the test's own, which says what it is told to and starts no program. */
export function serveMade(
  web: FixtureWeb,
  at: string,
  o: { refs?: Record<string, string>; pack: () => Buffer },
): void {
  web.set(`${at}/info/refs`, greeting(HELLO));
  web.set(`${at}/git-upload-pack`, (_, asked) =>
    answer(
      asked.body.includes('command=ls-refs')
        ? lines(...Object.entries(o.refs ?? {}).map(([name, oid]) => `${oid} ${name}\n`))
        : packed(o.pack()),
    ),
  );
}

const NUMBER: Readonly<Record<ObjectType, number>> = { commit: 1, tree: 2, blob: 3, tag: 4 };
export type Entry =
  | GitObject
  /** The difference to the object of this name. */
  | { base: string; body: Buffer }
  /** Whatever stands there. */
  | { raw: Buffer };
/** The head of an entry: what it is, and how large it says that it is. */
export function headOf(type: number, size: number): Buffer {
  const bytes: number[] = [];
  let [byte, rest] = [(type << 4) | (size & 15), Math.floor(size / 16)];
  while (rest > 0) {
    bytes.push(byte | 0x80);
    [byte, rest] = [rest & 0x7f, Math.floor(rest / 128)];
  }
  return Buffer.from([...bytes, byte]);
}
/**
 * An object that says it is one byte and is just that, behind so many bytes of blocks that hold nothing. Zlib reads them all
 * before it comes to the byte.
 */
export function behindEmptyBlocks(bytes: number): { raw: Buffer } {
  const empty = Buffer.from([0, 0, 0, 0xff, 0xff]);
  const last = Buffer.from([1, 1, 0, 0xfe, 0xff, 0x78]);
  const sum = Buffer.from([0, 0x79, 0, 0x79]);
  const blocks = Buffer.alloc(bytes - (bytes % empty.length), empty);
  return { raw: Buffer.concat([headOf(NUMBER.blob, 1), Buffer.from([0x78, 1]), blocks, last, sum]) };
}
export function packOf(entries: readonly Entry[], count = entries.length): Buffer {
  const head = Buffer.alloc(12);
  head.write('PACK', 'latin1');
  head.writeUInt32BE(2, 4);
  head.writeUInt32BE(count, 8);
  const all = Buffer.concat([
    head,
    ...entries.map((e) => {
      if ('raw' in e) return e.raw;
      const [type, name] = 'base' in e ? [7, Buffer.from(e.base, 'hex')] : [NUMBER[e.type], Buffer.alloc(0)];
      return Buffer.concat([headOf(type, e.body.length), name, deflateSync(e.body)]);
    }),
  ]);
  return Buffer.concat([all, createHash('sha1').update(all).digest()]);
}

export const blob = (text: string | Buffer): GitObject => ({ type: 'blob', body: Buffer.from(text) });
export const nameOf = (o: GitObject): string => oidOf(o.type, o.body);
/** A folder as git writes it: mode, name and object of each. Git would refuse some of what tests put in. */
export const tree = (...entries: [mode: string, name: string | Buffer, oid: string][]): GitObject => ({
  type: 'tree',
  body: Buffer.concat(
    entries.flatMap(([mode, name, oid]) => [
      Buffer.from(`${mode} `),
      Buffer.from(name),
      Buffer.from([0]),
      Buffer.from(oid, 'hex'),
    ]),
  ),
});
export const commit = (root: GitObject): GitObject => ({
  type: 'commit',
  body: Buffer.from(
    `tree ${nameOf(root)}\nauthor A <a@b.example> 0 +0000\ncommitter A <a@b.example> 0 +0000\n\nx\n`,
  ),
});
/** A difference, written by hand: the sizes before and after, and then what to do. */
export function delta(from: number, to: number, ...steps: number[][]): Buffer {
  const size = (n: number): number[] => (n < 128 ? [n] : [(n & 0x7f) | 0x80, ...size(Math.floor(n / 128))]);
  return Buffer.from([...size(from), ...size(to), ...steps.flat()]);
}
