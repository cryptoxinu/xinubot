import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { sameInternet } from '../support/mail-daemon.ts';
import {
  HELLO,
  answer,
  behindEmptyBlocks,
  blob,
  delta,
  greeting,
  nameOf,
  packOf,
  packed,
} from './git-web.ts';
import { lab, newFolder, said } from './support.ts';

/**
 * What may come on top of the size that Xinu Bot has at rest, which differs from machine to machine. A repository may take
 * 50 MB as it comes and 150 MB unpacked, and what one has left goes only while the next one is read. Without the limits it
 * was more than 2,500 MB.
 */
const MOST_MB = 500;
/** The longest that anybody else waits for an answer meanwhile, on a machine that has much else to do. */
const MOST_MS = 2000;
const run = promisify(execFile);
const memoryOf = async (pid: number): Promise<number> =>
  Number((await run('ps', ['-o', 'rss=', '-p', String(pid)])).stdout) / 1024;

test('git.memory: whatever a server sends within the limits, Xinu Bot keeps its size and answers everybody else', async (t) => {
  const web = await startFixtureWeb(t);
  const one = blob('x'.repeat(100));
  const of = (n: number, body: Buffer): Buffer =>
    packOf([one, ...Array.from({ length: n }, () => ({ base: nameOf(one), body }))]);
  const steps = (to: number, bytes: number, step: number[]): Buffer =>
    Buffer.concat([delta(100, to), Buffer.alloc(bytes, Buffer.from(step))]);
  const pieces = (bytes: number, piece: string): Buffer =>
    Buffer.concat([Buffer.from('000dpackfile\n'), Buffer.alloc(bytes, piece)]);
  const zeros = packed(packOf([blob(Buffer.alloc(9_900_000))]));
  const sent: Record<string, { body: Buffer; why: RegExp; isPacked?: true }> = {
    'steps-of-nothing': { body: packed(of(14, steps(100, 9_900_000, [0]))), why: /damaged/ },
    'steps-of-a-byte': {
      body: packed(of(10, steps(4_500_000, 9_000_000, [0x90, 1]))),
      why: /no such commit/,
    },
    'small-files': {
      body: packed(packOf(Array.from({ length: 49_000 }, (_, n) => blob(`file ${n}`)))),
      why: /no such commit/,
    },
    'large-files': {
      body: packed(packOf(Array.from({ length: 14 }, (_, n) => blob(Buffer.alloc(9_900_000, n + 1))))),
      why: /no such commit/,
    },
    // For each byte of it, zlib does as much as for one that brings something.
    'blocks-of-nothing': { body: packed(packOf([behindEmptyBlocks(48_000_000)])), why: /damaged/ },
    'pieces-of-a-byte': { body: pieces(48_000_000, '0006\x01x'), why: /as git does/ },
    'pieces-of-nothing': { body: pieces(48_000_000, '0005\x01'), why: /as git does/ },
    'packed-again': { body: gzipSync(zeros), why: /as git does/, isPacked: true },
  };
  for (const [name, { body, isPacked }] of Object.entries(sent)) {
    web.set(`example.com/bad/${name}/info/refs`, greeting(HELLO));
    web.set(`example.com/bad/${name}/git-upload-pack`, {
      ...answer(body),
      ...(isPacked === undefined ? {} : { headers: { 'content-encoding': 'gzip' } }),
    });
  }
  const { d } = await lab(t, [], { web });
  d.phone.drop();
  const daemon = await d.asProcess(sameInternet(web, newFolder(t)));
  const pid = daemon.child.pid ?? assert.fail('it has no number');
  await d.phone.call('GET', '/state?after=0');
  const before = await memoryOf(pid);

  // All at once, as somebody would who wants to bring it down.
  const ids = await Promise.all(
    Object.keys(sent).map(async (name) => {
      const source = { kind: 'git', url: `https://example.com/bad/${name}`, commit: 'a'.repeat(40) };
      const post = await d.phone.change('POST', '/imports', { kind: 'extension', input: { source } });
      return { name, id: said(post, 'importId') };
    }),
  );
  let isOver = false;
  let most = before;
  const watch = (async () => {
    while (!isOver) most = Math.max(most, await memoryOf(pid));
  })();
  let slowest = 0;
  const ends: { name: string; state: unknown; message: string }[] = [];
  try {
    for (const { name, id } of ids)
      for (;;) {
        const from = performance.now();
        await d.phone.call('GET', '/state?after=0');
        slowest = Math.max(slowest, performance.now() - from);
        const { state, report } = await d.phone.call('GET', `/imports/${id}`);
        if (state === 'reading') continue;
        const { message = '' } = report as { message?: string };
        ends.push({ name, state, message });
        break;
      }
  } finally {
    isOver = true;
    await watch;
  }
  const found = `${Math.round(before)} MB before, ${Math.round(most)} MB at most; the slowest answer took ${Math.round(slowest)} ms`;
  t.diagnostic(found);
  assert.ok(most - before < MOST_MB, found);
  assert.ok(slowest < MOST_MS, found);
  for (const { name, state, message } of ends)
    assert.ok(state === 'failed' && sent[name]?.why.test(message), `${name}: ${message}`);
  await daemon.helper.call('daemon.shutdown', {});
  await daemon.ended;
});
