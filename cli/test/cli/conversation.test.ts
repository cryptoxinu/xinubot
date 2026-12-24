import assert from 'node:assert/strict';
import { type AddressInfo, type Socket, connect, createServer } from 'node:net';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { inTwoHalves, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { factsOf, fakeTool } from '../../../daemon/test/support/tool-start.ts';
import { Xinu } from '../support/xinu.ts';

/** The way to the daemon, which a test can cut. While it is cut nobody gets through. */
class Way {
  readonly #open = new Set<Socket>();
  isCut = false;

  /** Gives the address of its near end. */
  async to(t: TestContext, port: number): Promise<string> {
    const server = createServer((near) => {
      if (this.isCut) return void near.destroy();
      const far = connect({ host: '127.0.0.1', port });
      for (const [a, b] of [
        [near, far],
        [far, near],
      ] as const) {
        this.#open.add(a);
        a.on('error', () => undefined);
        a.on('close', () => {
          this.#open.delete(a);
          b.destroy();
        });
        a.pipe(b);
      }
    });
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    t.after(() => {
      this.cut();
      server.close();
    });
    return `127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  cut(): void {
    this.isCut = true;
    for (const s of this.#open) s.destroy();
  }
}

const HALF = 'It is on the board';
const REST = ', and they know when.';

test('cli.conversation: asks, gets a yes from the phone, loses the way in the middle, and stops', async (t) => {
  const payload = new TextEncoder().encode('We meet at noon');
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload })) },
  );
  const modelClock = new FakeClock();
  const way = new Way();
  const d = await wholeDaemon(
    t,
    [
      {
        expect: { lastTextIncludes: 'Tell them' },
        events: [
          { text: 'I put it on the board.', chunks: 4 },
          { tool_call: { name: 'post', args: { op: 'send', text: 'We meet at noon' } } },
          { stop: 'tool_calls' },
        ],
      },
      inTwoHalves(HALF, REST),
      { events: [{ text: 'Once upon a time' }, { stall_ms: 60_000 }, { stop: 'end' }] },
    ],
    { tools: [post], modelClock, name: (port) => way.to(t, port) },
  );
  const why = (): string => d.lines.slice(-8).join('');
  const xinu = new Xinu(t);
  const cli = await xinu.pair(d.host.port('pairing').begin().qr);
  const thread = (await xinu.run(['new', 'primary', 'personal'])).out.trim();

  const chat = xinu.start('chat', thread);
  const says = (words: string): Promise<void> =>
    until(() => {
      if (chat.process.exitCode !== null) throw new Error(`the chat has ended: ${chat.out()}`);
      return chat.out().includes(words);
    }, `"${words}" in the chat (${chat.out()})`);
  const runs = (): unknown[] => d.rows('SELECT state FROM runs ORDER BY id').map((r) => r['state']);

  // It sends, reads along, and is told that something waits which it cannot approve itself.
  chat.write('Tell them that we meet at noon\n');
  await says('answer it in the app');
  await until(() => runs()[0] === 'needs_owner', 'the run waits');
  assert.equal(post.ran.length, 0, 'nothing goes out before the yes');
  const [asked] = d.rows('SELECT device_id, origin, blocks FROM messages ORDER BY id');
  assert.deepEqual([asked?.['device_id'], asked?.['origin']], [cli, 'owner']);
  assert.deepEqual(JSON.parse(String(asked?.['blocks'])), [
    { type: 'text', text: 'Tell them that we meet at noon', inputKind: 'typed' },
  ]);

  // The yes comes from the phone. The answer begins, and the way is cut in the middle of a word.
  await d.approve();
  await says(HALF);
  assert.equal(post.ran.length, 1);
  way.cut();
  await says('the connection is lost');
  await modelClock.advance(1000);
  await until(() => runs()[0] === 'succeeded', `the end of the run ${why()}`);
  assert.ok(!chat.out().includes(REST), 'nothing gets through');
  way.isCut = false;
  await says(REST);

  // A stop word ends what is at work, and starts nothing.
  chat.write('Tell me a story\n');
  await says('Once upon a time');
  chat.write('Stop!\n');
  await until(() => runs()[1] === 'cancelled', `the stop ${why()}`);
  await until(() => /^\(\S+\)$/m.test(chat.out()), 'why it ended');
  chat.process.stdin?.end();
  const { exit, out, err } = await chat.ended;
  assert.equal(exit, 0, err);
  assert.deepEqual(runs(), ['succeeded', 'cancelled']);
  assert.equal(post.ran.length, 1);
  d.script.check();

  // Each thing that was said is there once, whatever happened to the connection.
  for (const words of ['I put it on the board.', HALF, REST, 'answer it in the app', 'Once upon a time'])
    assert.equal(out.split(words).length - 1, 1, `${words} in ${out}`);
  const read = await xinu.run(['read', thread, '--json']);
  assert.deepEqual(
    read.json.map((m) => [m['role'], ((m['blocks'] as JsonObject[])[0] ?? {})['text']]),
    [
      ['owner', 'Tell them that we meet at noon'],
      ['bot', 'I put it on the board.'],
      ['bot', `${HALF}${REST}`],
      ['owner', 'Tell me a story'],
      ['owner', 'Stop!'],
      // What it had said is stored when the run ends.
      ['bot', 'Once upon a time'],
    ],
  );
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
});
