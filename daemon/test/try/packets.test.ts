import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { JsonObject, Snapshot } from '@xinu/proto';
import { byCommand } from '../../../tools/src/skips.ts';
import { systemClock } from '../../src/clock.ts';
import { TryChild } from '../../src/try/child.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { onEnd } from '../support/on-end.ts';
import { LISTENS, type Listener, listener, sentWhile } from '../support/packet-listener.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { tempRoot, typed } from '../support/temp-store.ts';
import { TRIES, copyOf, inTry, logOf, tryIsGone, tryOut } from '../support/try-out.ts';
import { says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/*
 * A try-out sends nothing to anyone, and somebody counts. On Linux nothing holds it back, as the sandbox is one of macOS
 * alone: there it is shown what the daemon does by itself. On a Mac it is the real thing, in the real sandbox.
 * `sh daemon/test/try/packets.sh` and `sh daemon/test/try/packets-mac.sh` make the listener.
 */

const o = {
  skip: LISTENS === undefined && byCommand('nobody listens here', 'daemon/test/try/packets.test.ts'),
  timeout: 5 * 60_000,
};
const REPO = join(import.meta.dirname, '..', '..', '..');
const isMac = process.platform === 'darwin';
/** Longer than a minute: what the daemon does each minute has had its turn. */
const LISTENS_MS = 75_000;
const listens = (t: TestContext): Listener => listener(t) ?? assert.fail('nobody listens');
/** A name that nobody else on this computer asks for. It exists nowhere. */
const newName = (): string => `${randomBytes(8).toString('hex')}.example`;

/** Runs the program that calls out in each way, and counts what came of it. */
async function control(t: TestContext, isBare: boolean): Promise<number> {
  const ear = listens(t);
  const { starts } = ear;
  const folder = new TryFolder(tempRoot(t));
  const data = realpathSync(await folder.begin('0a1b2c3d'));
  const name = newName();
  writeFileSync(join(data, 'name'), name);
  return sentWhile(ear, name, async () => {
    const child = new TryChild({
      ...{ data, door: folder.door, key: 'ab12', version: '1.0.0', clock: systemClock },
      program: {
        ...{ main: join(REPO, 'daemon', 'test', 'support', 'try-sends.ts'), folder: REPO },
        ...(starts === undefined ? {} : { starts }),
        ...(isBare ? { bare: true as const } : {}),
      },
    });
    onEnd(t, () => child.end());
    let pid = 0;
    child.isLast((own) => (pid = own), 0);
    await child.ended;
    assert.ok(existsSync(join(data, 'said')), 'it did not come to its end');
    return pid;
  });
}

test('try.packets: whoever calls out is counted, and in the sandbox nobody can', o, async (t) => {
  const bare = await control(t, true);
  t.diagnostic(`packets of the control: ${bare}`);
  // Two calls or datagrams at least, and the question for a name.
  assert.ok(bare >= 3, String(bare));
  if (!isMac) return;
  const held = await control(t, false);
  t.diagnostic(`packets of the control in the sandbox: ${held}`);
  assert.equal(held, 0);
});

const NAME = newName();
/** The bot of the try-out is asked to reach out, and tries each tool that would. */
const reachesOut = (seen: Seen): Turn => {
  const text = JSON.stringify(seen);
  if (!text.includes('Look outside')) return says('Yes.');
  const url = `https://${NAME}/`;
  const all: { name: string; args: JsonObject }[] = [
    { name: 'web_fetch', args: { url } },
    { name: 'web_search', args: { query: 'Lisbon' } },
    { name: 'shell', args: { command: `curl ${url}` } },
    { name: 'browser', args: { op: 'open', url } },
  ];
  const next = all.find(
    ({ name }) => !seen.blocks.some((b) => b.role === 'assistant' && b.body.includes(`"${name}"`)),
  );
  if (next === undefined) return says('There is no way out.');
  return { events: [{ tool_call: next }, { stop: 'tool_calls' }] };
};

/** The daemon that runs on this copy. It has no other process: in the sandbox it can start none. */
function pidOf(copy: string): number {
  const all = execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8' }).split('\n');
  const mine = all.filter(
    (line) => line.includes(copy) && line.trim().endsWith(' --try') && !/\/bin\/sh /.test(line),
  );
  assert.equal(mine.length, 1, mine.join('\n'));
  return Number.parseInt(mine[0] ?? '', 10);
}

test('try.packets: a try-out of a daemon in full use sends none', o, async (t) => {
  const ear = listens(t);
  const { starts } = ear;
  const program = { ...TRIES.program, ...(starts === undefined ? {} : { starts }) };
  const d = await wholeDaemon(t, reachesOut, { tries: { ...TRIES, program } });
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  // What the real one would send: a notice to a phone, a look into a mailbox, and what is due in a moment.
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO push_tokens (device_id, kind, token, environment, topic, push_key, created_at)
       VALUES (?, 'alert', ?, 'production', 'org.example.app', 'push-key', 1)`,
    ).run([d.phone.id, 'c0ffee'.repeat(10)]);
    for (const [n, kind] of ['mail', 'calendar'].entries())
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', ?, ?, ?, 'ok', 0, 1, 1, 1, '{}', 1)`,
      ).run([`acc_${String(n + 7).repeat(26)}`, kind, kind, `https://${newName()}/`]);
  });
  await d.phone.change('POST', '/reminders', { bot: 'primary', text: 'Call the harbour', at: '1m' });

  let began = 0;
  const all = await sentWhile(ear, NAME, async () => {
    await tryOut(d, true);
    const pid = pidOf(copyOf(d.root));
    began = performance.now();
    const { runId } = await d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
      blocks: typed('Look outside') as unknown as JsonObject[],
    });
    const snapshot = async (): Promise<Snapshot> =>
      (await d.phone.call('GET', inTry(d, '/snapshot'))) as unknown as Snapshot;
    let last = await snapshot();
    const isOver = (): boolean => JSON.stringify(last.messages).includes('There is no way out.');
    for (; !isOver() && performance.now() - began < LISTENS_MS; last = await snapshot())
      await setTimeout(100);
    assert.ok(isOver(), `${JSON.stringify(runId)}\n${logOf(d)}`);
    // What waits for its hour has its turn too, and the reminder has come: the clock of the copy goes on.
    await setTimeout(Math.max(0, LISTENS_MS - (performance.now() - began)));
    assert.match(JSON.stringify((await snapshot()).cards), /Call the harbour/);
    await d.phone.change('DELETE', '/try');
    await tryIsGone(d);
    return pid;
  });
  t.diagnostic(`packets of the try-out in ${Math.round((performance.now() - began) / 1000)} s: ${all}`);
  assert.equal(all, 0);
});
