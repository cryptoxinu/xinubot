import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import { TRIES, inTry, refused, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { deleted, gone, rests, stoppedCopy } from '../support/try-used.ts';
import { says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/* A late or repeated request for an earlier copy does nothing to the one in its place, each through the whole daemon. */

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
