import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { ended, importStart, rowText, rowsOf, ticked } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { CHAT_FILES, EXPECTED, FILES, LINKED, oldFolder } from '../support/old-assistant.ts';
import { tempRoot } from '../support/temp-store.ts';

test('import.idempotent: a second import asks for nothing twice, and brings what is new', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t);
  const first = await x.bring({ root });
  const waiting = x.waiting();
  const again = await x.bring({ root });
  assert.deepEqual(x.waiting(), waiting);
  // The conversations are not kept yet, so the list has their line again.
  const asked = again.report.items.filter((i) => i.outcome === 'proposed');
  assert.deepEqual(asked.map((i) => i.source).sort(), Object.keys(CHAT_FILES).sort());
  assert.equal(again.report.totals.unchanged, first.report.totals.proposed - asked.length);
  await x.keepChats(again.id);

  writeFileSync(join(root, 'memory/2026-03-01.md'), 'We chose the ash for the deck after all.\n');
  writeFileSync(join(root, 'MEMORY.md'), `${String(FILES['MEMORY.md'])}\n- The oars are in the loft.\n`);
  const third = await x.bring({ root });
  assert.equal(third.report.totals.proposed, 2);
  assert.equal(x.waiting().length, waiting.length + 1, 'the older text of a note waits beside the newer one');
  const { known } = await x.list(third.id);
  assert.deepEqual(
    known
      .map((k) => /ash|loft/.exec(k.text)?.[0])
      .filter((w) => w !== undefined)
      .sort(),
    ['ash', 'loft'],
  );
});

test('import.idempotent: what the owner refused or had purged stays away', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, {
    'MEMORY.md': '- The van is green.\n- The gate sticks.\n',
    'memory/2026-03-01.md': 'We chose the oak.\n',
  });
  const { id } = await x.bring({ root });
  const { known } = await x.list(id);
  const idOf = (words: string): string =>
    known.find((k) => k.text.includes(words))?.proposalId ?? assert.fail(words);
  await x.reject(idOf('green'));
  await x.reject(idOf('oak'));
  const refs = [idOf('gate')];
  const authority = x.d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await x.d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done'") === 1);
  const { report } = await x.bring({ root });
  assert.deepEqual(
    report.items.map((i) => i.reason),
    ['previously_rejected', 'forgotten', 'previously_rejected'],
  );
  assert.deepEqual(x.waiting(), []);
});

test('import.idempotent: a stop at any file and a new start end where one run would have ended', async (t) => {
  const files = oldFolder(t);
  const whole = [...EXPECTED, LINKED]
    .filter(([source]) => source !== 'PEOPLE.md')
    .map(rowText)
    .sort();
  let waiting: string[] | undefined;
  for (const at of [Number.POSITIVE_INFINITY, 1, 3, 9, 17]) {
    const root = tempRoot(t);
    let left = at;
    const stopped = Promise.withResolvers<void>();
    const x = await importStart(t, {
      ...{ root, isNew: true },
      free: () => {
        if (left-- === 0) {
          void x.d.stop().then(stopped.resolve, stopped.reject);
        }
        return Number.MAX_SAFE_INTEGER;
      },
    });
    const started = await x.d.phone.change('POST', '/imports', {
      kind: 'folder',
      input: { root: files, space: 'work' },
    });
    const id = started['importId'] as string;
    let y = x;
    if (at === Number.POSITIVE_INFINITY) await ended(x.d, id);
    else {
      await stopped.promise;
      assert.equal(
        x.d.rows('SELECT state FROM imports WHERE id = ?', id)[0]?.['state'],
        'reading',
        `stop ${at}`,
      );
      y = await importStart(t, { root });
    }
    const { report, state } = await ended(y.d, id);
    assert.equal(state, 'ready');
    assert.equal(report.partial, false);
    assert.deepEqual(
      rowsOf(report).filter((r) => !r.startsWith('PEOPLE.md')),
      whole,
      `stop ${at}`,
    );
    waiting ??= y.waiting();
    assert.deepEqual(y.waiting(), waiting, `stop ${at}`);
    await y.d.stop();
  }
});

test('import.idempotent: a full disk or the owner ends it with a report of what was not reached', async (t) => {
  let room = 6;
  const x = await importStart(t, { free: () => (room-- > 0 ? Number.MAX_SAFE_INTEGER : 0) });
  const root = oldFolder(t);
  const { report, state, id } = await x.bring({ root });
  assert.deepEqual([state, report.partial], ['ready', true]);
  assert.ok((report.bySkip.not_reached ?? 0) > 5);
  assert.ok(report.totals.proposed > 0);
  const some = x.waiting().length;
  room = Number.MAX_SAFE_INTEGER;
  const { report: rest } = await x.bring({ root });
  assert.equal(rest.partial, false);
  assert.ok(x.waiting().length > some);
  // One that is over takes no notice.
  await x.d.phone.change('POST', `/imports/${id}/stop`);
  assert.equal((await ended(x.d, id)).state, 'ready');
});

test('import.no_flood: three hundred lines come in pages, wait without a card for each, and lapse when nobody wants them', async (t) => {
  const x = await importStart(t);
  const text = Array.from({ length: 300 }, (_, n) => `The box ${n} stands in row ${n * 7}.`).join('\n');
  const { id } = await x.bring({ text });
  const list = await x.list(id);
  assert.equal(list.known.length, 300);
  assert.equal(((await x.d.phone.call('GET', `/imports/${id}/list`))['known'] as unknown[]).length, 200);
  const cards = "SELECT count(*) FROM cards WHERE kind <> 'file' AND body ->> '$.code' IS NOT 'import_list'";
  assert.equal(x.count(cards), 0, 'a card stands in a chat for one of them');
  await x.keep(id, ticked(list).slice(0, 100));
  await x.keep(id, ticked(list).slice(0, 100));
  assert.equal(x.count('SELECT count(*) FROM facts'), 100, 'the same tap twice');
  assert.deepEqual([(await x.list(id)).kept, (await x.list(id)).known.length], [100, 200]);
  await assert.rejects(x.keep(id, ticked(list)), 'more than a hundred in one call');
});

test('import.idempotent: a pasted text that a full disk cuts off is on the list as far as it came, and goes on later', async (t) => {
  let room = Number.POSITIVE_INFINITY;
  const x = await importStart(t, { free: () => (room-- > 0 ? Number.MAX_SAFE_INTEGER : 0) });
  const text = Array.from({ length: 250 }, (_, n) => `The box ${n} stands in row ${n * 7}.`).join('\n');
  room = 2;
  const { id, state, report } = await x.bring({ text });
  assert.deepEqual([state, report.partial], ['ready', true], JSON.stringify(report).slice(0, 400));
  assert.deepEqual([report.totals.proposed, report.bySkip.not_reached], [200, 50]);
  assert.equal((await x.list(id)).known.length, 200, 'what was asked for is on no list');
  room = Number.POSITIVE_INFINITY;
  const { report: rest } = await x.bring({ text });
  assert.deepEqual([rest.partial, rest.totals.unchanged, rest.totals.proposed], [false, 200, 50]);
});

test('import.idempotent: the owner’s stop holds over a new start, and what was asked for before stays on the list', async (t) => {
  const root = tempRoot(t);
  const cut = Promise.withResolvers<void>();
  const x = await importStart(t, {
    ...{ root, isNew: true },
    // As a stop of the program does it, after the first bot.
    free: () => {
      void x.d.host.port('importers').close().then(cut.resolve, cut.reject);
      return Number.MAX_SAFE_INTEGER;
    },
  });
  const started = await x.d.phone.change('POST', '/imports', {
    kind: 'folder',
    input: { root: oldFolder(t), space: 'work' },
  });
  const id = started['importId'] as string;
  await cut.promise;
  const waiting = x.waiting();
  assert.deepEqual(waiting, ['bot bots/harbour']);
  await x.d.phone.change('POST', `/imports/${id}/stop`);
  assert.equal(x.d.rows('SELECT state FROM imports WHERE id = ?', id)[0]?.['state'], 'reading');
  await x.d.stop();

  const y = await importStart(t, { root });
  const { state, report } = await ended(y.d, id);
  assert.deepEqual([state, report.partial], ['ready', true]);
  assert.ok((report.bySkip.not_reached ?? 0) > 5);
  assert.deepEqual(y.waiting(), waiting, 'it went on after the stop');
  assert.deepEqual(
    (await y.list(id)).bots.map((b) => b.slug),
    ['harbour'],
  );
  await y.d.stop();
});
