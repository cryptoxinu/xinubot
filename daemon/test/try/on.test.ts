import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, Snapshot } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { until } from '../support/model-lab.ts';
import { tempRoot, typed } from '../support/temp-store.ts';
import { TRIES, inTry, logOf, refused, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** The real daemon in the place of the try-out would answer these, and the values of the owner are in them. */
const CLOSED: readonly (readonly [string, string])[] = [
  ...['/devices', '/accounts', '/backup', '/restore', '/try', '/update', '/link', '/house'].map(
    (path) => ['GET', path] as const,
  ),
  ...['/exports', '/imports/imp_1', '/computers', '/models/doors', '/errands', '/runtime/status'].map(
    (path) => ['GET', path] as const,
  ),
  ...['/exports', '/imports', '/models/sign-ins/x', '/models/doors/x', '/pause', '/limits/raise'].map(
    (path) => ['POST', path] as const,
  ),
  ...['/hello', '/pair/complete', '/push/register', '/secrets/provider.fake', '/accounts', '/try'].map(
    (path) => ['POST', path] as const,
  ),
  ['POST', '/automations/primary/parcel/hooks/parcel/key'],
  ['GET', '/models/leaves'],
  ['PUT', '/models/leaves'],
  ['POST', '/models/leaves/less'],
];

test('try.on: an app talks to the bots of a try-out over the real daemon, and the real ones hear nothing of it', async (t) => {
  const asked: string[] = [];
  const d = await wholeDaemon(
    t,
    (seen) => {
      const text = JSON.stringify(seen);
      asked.push(text);
      return says(text.includes('And by bus?') ? 'By bus it takes a night.' : 'By train then.');
    },
    { tries: TRIES },
  );
  const { phone } = d;
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  assert.deepEqual(await tryStatus(phone), { state: 'none', limitMicro: 1_000_000 });
  await refused(phone.call('GET', inTry(d, '/snapshot')), 'not_found', 'no_try');
  await assert.rejects(phone.connect({ path: inTry(d, '/stream') }));

  const on = await tryOut(d, true);
  assert.ok(on.model === true && on.spentMicro === 0 && (on.endsAt ?? 0) > (on.at ?? 0));
  const real = JSON.stringify(d.rows('SELECT * FROM messages ORDER BY id'));
  const events = d.rows('SELECT count(*) AS n FROM events');

  // A second mirror, as the app keeps one.
  const copy = (await phone.call('GET', inTry(d, '/snapshot'))) as unknown as Snapshot;
  assert.ok(copy.threads.some((x) => x.id === thread));
  assert.match(JSON.stringify(copy.messages), /By train then/);
  phone.take(copy);
  await phone.connect({ path: inTry(d, '/stream') });
  await phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
    blocks: typed('And by bus?') as unknown as JsonObject[],
  });
  await until(
    'the answer of the try-out',
    () => JSON.stringify(phone.applied()).includes('By bus it takes a night.'),
    30_000,
  ).catch((e: unknown) => {
    // What the second daemon says of itself is gone with the test.
    const heard = JSON.stringify(phone.applied()).slice(-4000);
    throw new Error([String(e), logOf(d), ...d.lines.slice(-10), heard].join('\n'));
  });
  assert.equal(asked.filter((text) => text.includes('And by bus?')).length, 1);
  assert.ok(((await tryStatus(phone)).spentMicro ?? 0) > 0);

  // A long file comes in parts.
  const [part, whole] = [Buffer.from('one '), Buffer.from('one one ')];
  await phone.call('POST', inTry(d, '/blobs/parts'), part);
  const file = { sha256: sha256Hex(whole), size: whole.length, mediaType: 'text/plain' };
  const parts = [sha256Hex(part), sha256Hex(part)];
  await phone.call('POST', inTry(d, '/blobs/join'), { ...file, parts });
  const { bytes } = await phone.raw('GET', inTry(d, `/blobs/${file.sha256}`));
  assert.equal(Buffer.from(bytes).toString(), 'one one ');
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', file.sha256).length, 0);

  assert.equal(JSON.stringify(d.rows('SELECT * FROM messages ORDER BY id')), real);
  assert.deepEqual(d.rows('SELECT count(*) AS n FROM events'), events);
  assert.doesNotMatch(d.lines.join(''), /by bus/i);

  // What is secret, who may come in, and the real installation have no way into it.
  for (const [method, path] of CLOSED) {
    const { status, signed } = await phone.raw(method, inTry(d, path), method === 'GET' ? null : {});
    assert.deepEqual([status, signed], [404, true], `${method} ${path}`);
  }

  // What the owner signs is for the real bots, so a signature goes no further than to the real daemon.
  const authority = phone.own({ kind: 'resume' }) as unknown as JsonObject;
  await refused(phone.change('POST', inTry(d, '/policy/confirm'), { authority }), 'policy_blocked', 'in_try');

  // A device that came later is not in the copy. That must not sound as if it had been removed: an app wipes itself then.
  const later = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  await refused(later.call('GET', inTry(d, '/snapshot')), 'conflict', 'not_in_try');

  // With its end the stream of the app ends, in a way that it can try again.
  await phone.change('DELETE', '/try', { id: on.id ?? '' });
  await until('the stream ends', () => phone.closed !== null);
  assert.equal(phone.closed?.code, 1001);
  assert.equal((await tryIsGone(d)).state, 'none');
});

test('try.on: it comes up wherever the real one does, also where the path of the data has no byte to spare', async (t) => {
  const parent = join(tempRoot(t), '..');
  const way = (root: string): number => Buffer.byteLength(join(root, 'run', 'gateway.sock'));
  // The longest that a socket may have on a Mac, and the real daemon has one there.
  const root = join(realpathSync(parent), 'd'.padEnd(103 - way(realpathSync(parent)) - 1, 'd'));
  assert.equal(way(root), 103);
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES, root, isNew: true });
  await tryOut(d);
  await d.phone.call('GET', inTry(d, '/snapshot'));
  assert.ok(existsSync(join(root, 'try', 'gateway.sock')));
});

test('try.on: with "No model" the bot answers that none does, and the owner pays nothing', async (t) => {
  let asked = 0;
  const d = await wholeDaemon(t, () => ((asked += 1), says('Yes.')), { tries: TRIES });
  const thread = await d.thread();
  await d.ask(thread, 'Are you there?');
  await tryOut(d);
  const before = asked;
  const { runId } = await d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
    blocks: typed('And now?') as unknown as JsonObject[],
  });
  const state = async (): Promise<string> => {
    const { runs = [] } = (await d.phone.call('GET', inTry(d, '/snapshot'))) as unknown as Partial<Snapshot>;
    return runs.find(({ run }) => run.runId === runId)?.run.state ?? 'over';
  };
  for (const end = performance.now() + 30_000; ['queued', 'running'].includes(await state());)
    if (performance.now() > end) assert.fail('the run does not end');
  assert.equal(asked, before);
  assert.equal((await tryStatus(d.phone)).spentMicro, 0);
  // It is the door that said no: the bot knew its model, and asked.
  assert.match(d.lines.join(''), /"try\.not_asked".*"provider_not_allowed"/, logOf(d));
});

test('try.on: it goes on after a start of Xinu Bot, with what was said in it', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  const { at } = await tryOut(d);
  const { thread } = (await d.phone.change('POST', inTry(d, '/threads'), {
    ...{ bot: 'primary', space: 'personal' },
  })) as { thread: { id: string } };
  await d.stop();
  const next = await wholeDaemon(t, () => says('Yes.'), {
    ...{ tries: TRIES, again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) } },
  });
  const { id, sign, approve, epoch, daemonPub } = d.phone;
  Object.assign(next.phone, { id, sign, approve, epoch, daemonPub });
  assert.equal((await tryIsOn(next)).at, at);
  const { threads } = (await next.phone.call('GET', inTry(next, '/snapshot'))) as unknown as Snapshot;
  assert.ok(threads.some((x) => x.id === thread.id));
});
