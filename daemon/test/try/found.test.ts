import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, TryStatus } from '@xinu/proto';
import type { Need, Piece } from '../../src/engine/types.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { TryChild } from '../../src/try/child.ts';
import { Door } from '../../src/try/door.ts';
import { TRY_MS, TryFolder, type TryNote } from '../../src/try/folder.ts';
import type { TryOut } from '../../src/try/out.ts';
import { wantedIn } from '../../src/try/wanted.ts';
import { until } from '../support/model-lab.ts';
import { TRIES, copyOf, inTry, refused, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { again, gone, used } from '../support/try-used.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/* What two reviews of the try-out have found, each through the whole daemon. */

const GB = 1024 ** 3;
const noteOf = (d: WholeDaemon): TryNote => new TryFolder(d.root).note() ?? assert.fail('there is no copy');
/** Once nothing is under way any more. */
async function rests(d: WholeDaemon): Promise<TryStatus> {
  for (const end = performance.now() + 60_000; performance.now() < end;) {
    const now = await tryStatus(d.phone);
    if (now.state !== 'making' && now.state !== 'removing') return now;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return assert.fail('it does not come to rest');
}
const deleted = (d: WholeDaemon, body: JsonObject = {}, by = d.phone): Promise<JsonObject> =>
  by.change('DELETE', '/try', body);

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

test('try.found: a late repeat of a request neither ends the next copy nor makes one', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  await until('the bots', () => d.rows("SELECT 1 FROM meta WHERE key = 'home_commit'").length > 0);
  const makes = { clientOpId: randomUUID(), model: false };
  await d.phone.change('POST', '/try', makes);
  await tryIsOn(d);
  const ends = { clientOpId: randomUUID() };
  await deleted(d, ends);
  await tryIsGone(d);
  // The answer to the first request was lost, so the phone sends it again. The copy it made is long over.
  await d.phone.change('POST', '/try', makes);
  assert.equal((await rests(d)).state, 'none');

  const other = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  await other.change('POST', '/try', { model: false });
  const { id } = await tryIsOn(d);
  await deleted(d, ends);
  assert.equal((await tryStatus(d.phone)).id, id);
  // The page of the phone still showed an earlier copy.
  assert.deepEqual(await deleted(d, { id: '00000000' }), { deleted: false });
  assert.equal((await tryStatus(d.phone)).id, id);
  assert.deepEqual(await deleted(d, { id: id ?? '' }), { deleted: true });
  await tryIsGone(d);
});

/** The host needed the memory. It is free again, but only the owner can start this copy again. */
async function stoppedCopy(d: WholeDaemon, id: string): Promise<TryStatus> {
  const own = d.host.port('tryOut') as TryOut;
  own.short();
  await until('the copy has stopped', () => own.status().fault === 'no_memory');
  const stopped = await tryStatus(d.phone);
  assert.deepEqual([stopped.id, stopped.state, stopped.fault], [id, 'stopped', 'no_memory']);
  return stopped;
}

for (const why of ['short', 'fell'])
  test(`try.lifecycle: the seven days still end on time after the child stopped (${why})`, async (t) => {
    const d = await used(t);
    const own = d.host.port('tryOut') as TryOut;
    const { id } = noteOf(d);
    // The hourly job is not due at the deadline.
    t.mock.method(own, 'tidy', () => Promise.resolve());
    if (why === 'short') await stoppedCopy(d, id);
    else {
      execFileSync('pkill', ['-KILL', '-f', `data .*${copyOf(d.root)}`]);
      await until('the child fell', () => own.status().fault === 'fell');
    }
    await d.waited(TRY_MS);
    assert.notEqual(own.status().state, 'stopped');
    await gone(d);
    await refused(d.phone.change('POST', '/try', { id, model: false }), 'not_found', 'no_try');
  });

test('try.lifecycle: a restart cannot run an expired copy before its timer fires', async (t) => {
  const d = await used(t);
  const { id } = noteOf(d);
  await stoppedCopy(d, id);
  const starts = t.mock.method(TryChild.prototype, 'isUp').mock;
  d.setClock(TRY_MS);
  await refused(d.phone.change('POST', '/try', { id, model: false }), 'not_found', 'no_try');
  assert.equal(starts.callCount(), 0);
});

for (const wait of ['memory', 'door'])
  for (const end of ['delete', 'purge', 'expiry'])
    test(`try.lifecycle: ${end} while waiting for the ${wait} prevents launch`, async (t) => {
      const d = await used(t);
      const { id } = noteOf(d);
      await stoppedCopy(d, id);
      const own = d.host.port('tryOut') as TryOut;
      const held = Promise.withResolvers<void>();
      let waiting = false;
      const hold = async (at: string): Promise<void> => {
        if (wait !== at) return;
        waiting = true;
        await held.promise;
      };
      const pieces = d.host.port('bigPieces');
      const take = pieces.take.bind(pieces);
      let returned = 0;
      t.mock.method(pieces, 'take', async (piece: Piece, need: Need) => {
        const release = await take(piece, need);
        if (piece !== 'try') return release;
        await hold('memory');
        return () => {
          returned += 1;
          release();
        };
      });
      const listens = t.mock.method(Door.prototype, 'listen', async function (this: Door) {
        listens.mock.restore();
        await this.listen();
        await hold('door');
      });
      const closes = t.mock.method(Door.prototype, 'close').mock;
      const starts = t.mock.method(TryChild.prototype, 'isUp').mock;
      let removal: Promise<JsonObject> | undefined;
      try {
        await d.phone.change('POST', '/try', { id, model: false });
        await until('the restart is waiting', () => waiting);
        if (end === 'delete') {
          removal = deleted(d, { id });
          await until('delete has begun', () => own.status().state === 'removing');
        } else if (end === 'purge') await own.purged();
        else {
          assert.equal((await tryStatus(d.phone)).state, 'making');
          d.setClock(TRY_MS);
          assert.equal((await tryStatus(d.phone)).state, 'removing', 'expiry during restart');
          assert.equal(d.store.readTx(wantedIn), null);
        }
      } finally {
        held.resolve();
      }
      await removal;
      const now = await rests(d);
      assert.equal(starts.callCount(), 0, 'no child started');
      assert.equal(listens.mock.callCount(), wait === 'memory' ? 0 : 1);
      assert.equal(closes.callCount(), 1);
      assert.equal(returned, 1);
      assert.equal(now.state, 'none');
      await gone(d);
    });

for (const look of ['tidy', 'watch'])
  test(`try.lifecycle: a late disk result from ${look} leaves the replacement running`, async (t) => {
    const held = Promise.withResolvers<number>();
    let delay = false;
    const free = (): Promise<number> => {
      if (!delay) return TRIES.free();
      delay = false;
      return held.promise;
    };
    const d = await used(t, { tries: { ...TRIES, free } });
    const own = d.host.port('tryOut') as TryOut;
    const { id } = noteOf(d);
    delay = true;
    const checked = look === 'tidy' ? own.tidy() : d.waited(1000);
    if (look === 'watch') await checked;
    assert.equal(delay, false);
    await deleted(d, { id });
    await tryIsGone(d);
    const next = await tryOut(d);
    held.resolve(GB);
    await checked;
    const now = await tryStatus(d.phone);
    assert.deepEqual([now.id, now.state, now.fault], [next.id, 'on', undefined]);
    await d.phone.call('GET', inTry(d, '/snapshot', next.id));
  });

test('try.found: a repeated start leaves the replacement stopped until its own restart', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  await until('the bots', () => d.rows("SELECT 1 FROM meta WHERE key = 'home_commit'").length > 0);
  const makes = { clientOpId: randomUUID(), model: false };
  const answer = await d.phone.change('POST', '/try', makes);
  const { id: first } = await tryIsOn(d);
  assert.ok(first && answer['id'] === first);
  assert.deepEqual(await deleted(d, { id: first }), { deleted: true });
  await tryIsGone(d);

  const { id } = await tryOut(d);
  assert.ok(id && id !== first);
  const stopped = await stoppedCopy(d, id);
  const later = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  assert.deepEqual(await d.phone.change('POST', '/try', makes), answer);
  assert.deepEqual(await tryStatus(d.phone), stopped);

  await d.phone.change('POST', '/try', { id, model: false });
  assert.equal((await tryIsOn(d)).id, id);
  await d.phone.call('GET', inTry(d, '/snapshot', id));
  await refused(later.call('GET', inTry(d, '/snapshot', id)), 'conflict', 'not_in_try');
  assert.deepEqual(await deleted(d, { id }), { deleted: true });
  await tryIsGone(d);
  await gone(d);
});

for (const request of ['stale', 'repeated false', 'repeated true'])
  test(`try.found: a ${request} delete leaves the replacement stopped`, async (t) => {
    const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
    const { id: first } = await tryOut(d);
    assert.ok(first);
    const original = { id: first, clientOpId: randomUUID() };
    assert.deepEqual(await deleted(d, original), { deleted: true });
    await tryIsGone(d);
    assert.deepEqual(await deleted(d, { id: first }), { deleted: true });

    const { id } = await tryOut(d);
    assert.ok(id && id !== first);
    const late = { id: first, clientOpId: randomUUID() };
    if (request === 'repeated false') assert.deepEqual(await deleted(d, late), { deleted: false });

    const stopped = await stoppedCopy(d, id);
    const replay = request === 'repeated true';
    assert.deepEqual(await deleted(d, replay ? original : late), { deleted: replay });
    assert.deepEqual(await tryStatus(d.phone), stopped);
    assert.deepEqual(await deleted(d, { id }), { deleted: true });
    await tryIsGone(d);
    await gone(d);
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
  await until('it is half made', () => looks === at);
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
