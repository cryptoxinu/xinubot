import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { freePort, program } from '../../../daemon/test/support/program.ts';
import { GONE, onEnd } from '../../../daemon/test/support/on-end.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.built: the two built programs pair, change something once, and lose nothing in a crash', async (t) => {
  const dist = mkdtempSync(join(tmpdir(), 'xinu-built-'));
  onEnd(t, () => rmSync(dist, GONE));
  await buildBundles({ kind: 'development', outDir: dist });
  const main = join(dist, 'xinud.mjs');
  const data = join(dist, 'data');
  const port = await freePort();
  let daemon = program(t, data, port, { main });
  await daemon.says('"step":"work"');
  const xinu = new Xinu(t, { main: join(dist, 'xinu.mjs') });
  const deviceId = await xinu.pair(await daemon.pair());
  t.diagnostic(`paired as a command line: ${deviceId.slice(0, 4)}…`);

  const thread = (await xinu.run(['new', 'primary', 'work'])).out.trim();
  const chat = xinu.start('chat', thread, '--json');
  const frames = (): {
    type?: string;
    tseq?: number;
    payload: { message?: { role: string; blocks: { text: string }[] } };
  }[] =>
    chat
      .out()
      .split('\n')
      .slice(0, -1)
      .map((l) => JSON.parse(l) as never);
  const texts = (role = 'owner'): (string | undefined)[] =>
    frames()
      .filter((f) => f.type === 'message.created' && f.payload.message?.role === role)
      .map((f) => f.payload.message?.blocks[0]?.text);

  // It must be connected before anything happens, so that all of it comes over the stream.
  for (let there = false; !there;) {
    const { json } = await xinu.run(['devices', '--json']);
    there = json[0]?.['presence'] !== 'offline';
  }

  const send = ['send', thread, '--op', 'op-1', '--json'];
  const first = await xinu.run(send, 'one');
  assert.equal(first.exit, 0, first.out);
  await until(() => texts().length > 0 || chat.process.exitCode !== null, 'the message on the stream');
  assert.deepEqual((await xinu.run(send, 'one')).json, first.json, 'a repeat gives the first answer');

  // The daemon dies while the chat is open. A second start on the same folder has all that was acknowledged.
  daemon.process.kill('SIGKILL');
  await daemon.ended;
  assert.equal((await xinu.run(['send', thread], 'nobody hears this')).exit, 3);
  daemon = program(t, data, port, { main });
  await daemon.says('"step":"work"');
  assert.deepEqual((await xinu.run(send, 'one')).json, first.json, 'after a restart too');
  for (const text of ['two', 'three']) assert.equal((await xinu.run(['send', thread], text)).exit, 0);

  await until(() => texts().includes('three'), 'what came after the crash');
  assert.deepEqual(texts(), ['one', 'two', 'three']);
  // Nothing is set up to talk with here, and the owner is told so.
  await until(() => texts('system').length > 0, 'an answer');
  assert.deepEqual([...new Set(texts('system'))], ['no model is set up to talk with']);
  const seqs = frames().flatMap((f) => (f.tseq === undefined ? [] : [f.tseq]));
  assert.deepEqual(
    seqs,
    seqs.map((_, i) => (seqs[0] ?? 0) + i),
    'no hole and no repeat',
  );
  const read = await xinu.run(['read', thread, '--json']);
  const own = read.json.filter((m) => m['role'] === 'owner');
  assert.equal(own.length, 3);
  t.diagnostic(`${seqs.length} events of the thread, in order, over two lives of the daemon`);

  daemon.process.kill('SIGTERM');
  assert.equal(await daemon.ended, 0);
});
