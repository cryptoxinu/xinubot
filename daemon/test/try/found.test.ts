import assert from 'node:assert/strict';
import { readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { JsonObject } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { until } from '../support/model-lab.ts';
import { TRIES, copyOf, inTry, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { again, deleted, gone, noteOf, rests, used } from '../support/try-used.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/*
 * What two reviews of the try-out have found, each through the whole daemon. What they found of a copy that stands in the
 * place of an earlier one is in `replaced.test.ts`, and of the end of a copy that has stopped in `lifecycle.test.ts`.
 */

const GB = 1024 ** 3;
/** So long at most a copy takes to get half-way. On GitHub's Mac the copy of the database alone takes ten seconds and more. */
const HALF_MS = 60_000;

for (const [what, change] of [
  [
    'its database',
    (copy: string, real: string): void => {
      for (const end of ['', '-wal', '-shm']) rmSync(`${dataDir(copy).database}${end}`, { force: true });
      symlinkSync(dataDir(real).database, dataDir(copy).database);
    },
  ],
  [
    'its folder',
    (copy: string, real: string): void => {
      renameSync(copy, `${copy}.was`);
      symlinkSync(real, copy);
    },
  ],
] as const)
  test(`try.found: a link in the place of ${what} is not followed at the next start, and the copy goes`, async (t) => {
    const d = await used(t);
    const devices = d.rows('SELECT id, sign_pub FROM devices ORDER BY id');
    const copy = copyOf(d.root);
    await d.stop();
    change(copy, d.root);
    const next = await again(t, d);
    const { state, fault } = await rests(next);
    assert.deepEqual([state, fault], ['none', 'not_ours']);
    await gone(next);
    // The phone is still the one that was paired, with its own key.
    assert.deepEqual(next.rows('SELECT id, sign_pub FROM devices ORDER BY id'), devices);
    await next.phone.call('GET', '/snapshot');
  });

test('try.found: what the vault takes out of the messages ends the copy, and a new one can be made at once', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  await d.ask(await d.thread(), 'We say marigoldfield at the harbour.');
  await tryOut(d);
  const first = noteOf(d).id;
  const [m] = d.rows("SELECT id FROM messages WHERE blocks LIKE '%marigoldfield%' AND role = 'owner'");
  await d.phone.change('POST', '/vault/save', { messageId: String(m?.['id']) });
  await tryIsGone(d);
  assert.deepEqual(readdirSync(join(d.root, 'try')), []);
  await tryOut(d);
  assert.notEqual(noteOf(d).id, first);
});

test('try.found: a copy that is older than what was forgotten does not go on at the next start', async (t) => {
  const d = await used(t);
  await d.stop();
  const folder = new TryFolder(d.root);
  folder.write({ ...noteOf(d), forgotten: noteOf(d).forgotten - 1 });
  await gone(await again(t, d));
});

test('try.found: what a question may have cost when the daemon was cut off counts as spent', async (t) => {
  const d = await used(t);
  await d.stop();
  new TryFolder(d.root).write({ ...noteOf(d), spentMicro: 20, heldMicro: 3000 });
  const next = await again(t, d);
  assert.equal((await tryIsOn(next)).spentMicro, 3020);
  assert.deepEqual([noteOf(d).spentMicro, noteOf(d).heldMicro], [3020, 0]);
});

/** One whose making stands still at the look for room number `at`, until `goesOn`. */
async function halfMade(
  t: TestContext,
  at: number,
): Promise<{ d: WholeDaemon; goesOn: () => void; told: () => number }> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  let looks = 0;
  const free = async (): Promise<number> => {
    if ((looks += 1) === at) await promise;
    return 200 * GB;
  };
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: { ...TRIES, free } });
  await d.ask(await d.thread(), 'We say marigoldfield at the harbour.');
  await d.phone.change('POST', '/try', { model: false });
  for (const end = performance.now() + HALF_MS; looks < at; await setTimeout(20)) {
    const now = await tryStatus(d.phone);
    // One that has come to nothing says why at once, and is not waited for.
    if (looks < at && (now.state !== 'making' || performance.now() > end))
      assert.fail(`look ${looks} of ${at}: ${JSON.stringify(now)}\n${d.lines.slice(-10).join('')}`);
  }
  return { d, goesOn: () => resolve(undefined), told: () => looks };
}

for (const at of [2, 3, 4])
  test(`try.found: "Delete" while the copy is made ends it at the next step, and the bots answer meanwhile (${at})`, async (t) => {
    const { d, goesOn, told } = await halfMade(t, at);
    assert.equal(await d.ask(await d.thread(), 'Are you there?'), 'succeeded');
    await deleted(d);
    assert.equal((await tryStatus(d.phone)).state, 'removing');
    goesOn();
    await tryIsGone(d);
    assert.equal(told(), at, 'nothing was begun after the end');
    assert.ok(new TryFolder(d.root).isEmpty());
  });

test('try.found: something forgotten while the copy is made ends it, and the owner reads why', async (t) => {
  const { d, goesOn } = await halfMade(t, 3);
  const [m] = d.rows("SELECT id FROM messages WHERE blocks LIKE '%marigoldfield%' AND role = 'owner'");
  await d.phone.change('POST', '/vault/save', { messageId: String(m?.['id']) });
  goesOn();
  const { state, fault } = await rests(d);
  assert.deepEqual([state, fault], ['none', 'purge_running']);
  assert.ok(new TryFolder(d.root).isEmpty());
});

test('try.found: a disk that runs short ends the copy within seconds, also one that is only being made', async (t) => {
  let free = 200 * GB;
  let looks = 0;
  const tries = { ...TRIES, free: (): Promise<number> => ((looks += 1), Promise.resolve(free)) };
  const d = await used(t, { tries });
  free = GB;
  await d.waited(10_000);
  await gone(d);
  assert.equal((await rests(d)).fault, 'no_room');

  free = 200 * GB;
  const before = looks;
  await d.phone.change('POST', '/try', { model: false });
  await until('it is being made', () => looks > before + 1);
  free = GB;
  assert.equal((await rests(d)).fault, 'no_room');
  assert.ok(new TryFolder(d.root).isEmpty());
});

test('try.found: a limit of the model that a try-out runs into holds back no question of the real bots', async (t) => {
  const asked: string[] = [];
  const d = await wholeDaemon(
    t,
    (seen) => {
      const text = JSON.stringify(seen);
      asked.push(text);
      return text.includes('And by bus?')
        ? { events: [{ error: { code: 'provider_quota', retryAfterMs: 3_600_000 } }] }
        : says('By train then.');
    },
    { tries: TRIES },
  );
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  await tryOut(d, true);
  const health = d.rows("SELECT count(*) AS n FROM events WHERE type = 'health.changed'");
  await d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
    blocks: [{ type: 'text', text: 'And by bus?', inputKind: 'typed' }],
  });
  await until('the try-out has asked', () => asked.some((text) => text.includes('And by bus?')), 30_000);
  await until('it was told', () => noteOf(d).heldMicro === 0);
  const before = asked.length;
  assert.equal(await d.ask(thread, 'And by boat?'), 'succeeded');
  assert.ok(asked.slice(before).some((text) => text.includes('And by boat?')));
  assert.deepEqual(d.rows("SELECT count(*) AS n FROM events WHERE type = 'health.changed'"), health);
});

test('try.found: "Pause everything" ends the question that a try-out has under way, and no later one is asked', async (t) => {
  const asked: string[] = [];
  const d = await wholeDaemon(
    t,
    (seen) => {
      const text = JSON.stringify(seen);
      asked.push(text);
      return text.includes('And by bus?')
        ? { events: [{ text: 'By bus' }, { stall_ms: 60_000 }, { stop: 'end' }] }
        : says('By train then.');
    },
    { tries: TRIES },
  );
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  await tryOut(d, true);
  const asks = (text: string): Promise<JsonObject> =>
    d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
      blocks: [{ type: 'text', text, inputKind: 'typed' }],
    });
  await asks('And by bus?');
  await until('it is asked', () => asked.some((text) => text.includes('And by bus?')), 30_000);
  assert.ok(noteOf(d).heldMicro > 0);
  await d.phone.change('POST', '/pause', {});
  await until('the question is over', () => noteOf(d).heldMicro === 0, 30_000);
  assert.doesNotMatch(spoken(d), /provider_not_allowed/);
  const before = asked.length;
  await asks('And by boat?');
  await until('it was turned down', () => /try\.not_asked.*provider_not_allowed/.test(spoken(d)), 30_000);
  assert.equal(asked.length, before);
});

test('try.found: a model that is allowed for one space alone is not asked while another has something in the copy', async (t) => {
  let asked = 0;
  const d = await wholeDaemon(t, () => ((asked += 1), says('Yes.')), { tries: TRIES });
  const thread = await d.thread();
  await d.ask(thread, 'Are you there?');
  const { thread: work } = (await d.phone.change('POST', '/threads', {
    ...{ bot: 'primary', space: 'work' },
  })) as { thread: { id: string } };
  await d.ask(work.id, 'What did the office say?');
  await tryOut(d, true);
  const before = asked;
  await d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
    blocks: [{ type: 'text', text: 'And now?', inputKind: 'typed' }],
  });
  await until('it was turned down', () => /try\.not_asked.*provider_not_allowed/.test(spoken(d)), 30_000);
  assert.deepEqual([asked, noteOf(d).spentMicro], [before, 0]);
});
/** What the try-out has said of itself. */
const spoken = (d: WholeDaemon): string => d.lines.filter((l) => l.includes('try.')).join('');
