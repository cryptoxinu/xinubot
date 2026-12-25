import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Client } from '../../src/client.ts';
import { runtime } from '../../src/commands/runtime.ts';
import { Output } from '../../src/io.ts';

/** A daemon that gives these answers, in this order, and what was asked of it. */
function daemonOf(...answers: JsonObject[]): { client: Client; asked: string[] } {
  const asked: string[] = [];
  const next = (method: string) => (path: string) => {
    asked.push(`${method} ${path}`);
    const answer = answers.shift();
    return answer === undefined
      ? Promise.reject(new Error(`no answer for ${path}`))
      : Promise.resolve(answer);
  };
  return { client: { get: next('GET'), post: next('POST') } as unknown as Client, asked };
}
class Heard extends Output {
  readonly lines: string[] = [];
  override line(text: string): void {
    this.lines.push(text);
  }
}
const page = 'https://auth.openai.com/codex/device';

test('cli.runtime: a sign-in with a plan shows the page and the code once, and waits for its end', async () => {
  const waiting = { done: false, state: 'waiting', program: null, step: `open ${page} and type ABCD-12345` };
  const { client, asked } = daemonOf(waiting, waiting, {
    ...waiting,
    ...{ done: true, state: 'signed_in', step: 'signed in' },
  });
  const out = new Heard(false);
  await runtime(client, out, 'login', 'acc_1');
  assert.deepEqual(asked, [
    'POST /runtime/login/acc_1',
    'GET /runtime/login/acc_1',
    'GET /runtime/login/acc_1',
  ]);
  assert.deepEqual(out.lines, [waiting.step, 'signed in']);
});

test('cli.runtime: a sign-in that was not finished ends with the reason', async () => {
  const { client } = daemonOf({ done: false, state: 'failed', program: null, step: 'the code ran out' });
  await assert.rejects(runtime(client, new Heard(false), 'login', 'acc_1'), /the code ran out/);
});

test('cli.runtime: installs OpenAI’s program, and says why it could not', async () => {
  const at = (step: string, reason: string | null = null): JsonObject => ({ runtime: 'codex', step, reason });
  const done = daemonOf(at('installing'), at('ready'));
  const out = new Heard(false);
  await runtime(done.client, out, 'install', 'codex');
  assert.deepEqual(done.asked, ['POST /runtime/install/codex', 'GET /runtime/status/codex']);
  assert.match(out.lines.at(-1) ?? '', /codex program is installed/);
  const bad = daemonOf(at('installing'), at('failed', 'the bytes differ from the pin'));
  await assert.rejects(
    runtime(bad.client, new Heard(false), 'install', 'codex'),
    /the bytes differ from the pin/,
  );
  await assert.rejects(
    runtime(daemonOf().client, new Heard(false), 'install', 'other'),
    /"claude" and "codex"/,
  );
});
