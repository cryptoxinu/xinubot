import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backUpBoth,
  bad,
  credentials,
  fetchBoth,
  fillBoth,
  judged,
  keysApart,
  mailBoth,
  places,
  pushBoth,
  relayed,
  talkBoth,
  untouched,
} from './support/cases.ts';
import { count } from './support/marks.ts';
import { twoInstallations } from './support/installation.ts';
import { KINDS, type Read, coverage } from './support/places.ts';
import { sinks } from './support/sweep.ts';
import { WAITING } from './support/waiting.ts';

test('isolation.hermetic: the own installation and a hosted one, both at work, show each other nothing', async (t) => {
  const pair = await twoInstallations(t, { hosted: true });
  const { a, b } = pair;
  await fillBoth(pair);
  await talkBoth(pair);
  assert.deepEqual(await fetchBoth(pair), []);
  assert.deepEqual(await mailBoth(pair), []);
  await pushBoth(pair);
  assert.deepEqual(await backUpBoth(pair), []);
  const reads: Read[] = [];

  await t.test('keys: what proves who each one is belongs to it alone', () => {
    assert.deepEqual(keysApart(pair), []);
  });
  await t.test(
    'routes: no credential of the one opens anything at the other, and none changes it',
    async () => {
      const findings = await untouched([a, b], async () => {
        const found = await credentials(pair);
        reads.push(...found.reads);
        return found.findings;
      });
      assert.deepEqual(findings, []);
    },
  );
  await t.test(
    'places: no file, log, stream, notice, request or answer of the one holds the other',
    async () => {
      await Promise.all([a.allBegun(), b.allBegun()]);
      const found = await places(pair);
      reads.push(...found.reads);
      assert.deepEqual(found.findings, []);
    },
  );
  await t.test('relay: what the person of the hosted one carries away opens for nobody else', async () => {
    const found = await relayed(pair);
    reads.push(...found.reads);
    assert.deepEqual(found.findings, []);
  });
  await t.test('coverage: every place of the inventory was marked in both and tried in both', () => {
    for (const { seeded } of [a, b])
      assert.deepEqual(
        coverage(
          judged,
          seeded,
          reads.map((r) => r.place),
        ),
        { unseeded: [], unswept: [] },
      );
    const tried = [...reads.map((r) => r.place.kind), 'lock']; // The lock is what `clash.test.ts` tries.
    const waits = WAITING.flatMap((w) => w.kinds ?? []);
    assert.deepEqual(
      KINDS.filter((k) => !tried.includes(k) && !waits.includes(k)),
      [],
      'nobody tries these places, and no lane is named that will',
    );
    assert.deepEqual(
      waits.filter((k) => tried.includes(k)),
      [],
      'these are tried, so nothing waits for them any more',
    );
  });
  await t.test('control: the same search finds what each one holds of its own', async () => {
    for (const i of [a, b]) {
      const own = await sinks(i, i);
      const places = new Set(own.filter((r) => r.marks > 0).map((r) => `${r.place.kind} ${r.place.name}`));
      for (const name of [
        'table messages',
        'table messages_fts',
        'file blobs/',
        'stream frames',
        'model requests',
        'egress requests',
        'egress log',
        'connector requests',
        'backup sets',
        'secret secrets',
        'push opened by the app',
        'route GET /snapshot',
        'route GET /threads/{id}/events',
        'route GET /blobs/{sha}',
      ])
        assert.ok(places.has(name), `${name} shows nothing of ${i.id}`);
      assert.ok(bad(own).length > 0);
      // SEC-150: ids and digests, never content, whoever reads it.
      assert.equal(count(i.lines.join('\n'), i.mark), 0, 'the log holds content');
    }
  });
});
