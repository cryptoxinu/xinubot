import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { scanText } from '../../../tools/src/leaks.ts';
import { INSTALLATION, releasesIn } from '../../../tools/src/released/folder.ts';
import { textsOfKeep } from '../../../tools/src/released/words.ts';
import { MAX_KEPT_BYTES, readKeep } from '../../../tools/src/released/xkeep.ts';
import { scanPieces } from '../../../tools/src/secrets.ts';
import { EMPTY, isLater } from './empty.ts';
import { makeInstallation, openInstallation, unpacked } from './installation.ts';
import type { Letter, World } from './part.ts';
import { tripOf } from './parts/tasks.ts';
import { LATER, TYPED, UNASKED, whatIsSaid } from './said.ts';
import { triesParts, triesTables } from './tries.ts';

const ROOT = join(import.meta.dirname, '../../..');

/**
 * What a wrong build would do to an installation, one for each thing that has to stay. Each must be found, by the part
 * that is about it.
 */
const FAULTS: { letter: Letter | 'a'; part: string; does: string | ((w: World) => Promise<unknown>) }[] = [
  { letter: 'a', part: 'tables', does: 'ALTER TABLE shipped_parts ADD COLUMN more TEXT' },
  { letter: 'b', part: 'bots', does: "UPDATE threads SET bot = 'primary' WHERE bot = 'travel'" },
  // A task is a file and no row, so the new build itself takes it away.
  { letter: 'c', part: 'tasks', does: async (w) => w.d.phone.change('DELETE', await tripOf(w)) },
  {
    letter: 'd',
    part: 'rules',
    does: `UPDATE policy_items SET value = '"allow"' WHERE key = '*/*/post.shout'`,
  },
  { letter: 'e', part: 'sends', does: "UPDATE actions SET state = 'superseded' WHERE state = 'proposed'" },
  { letter: 'e', part: 'automations', does: "UPDATE automations SET holds = '[]' WHERE slug = 'tide'" },
  { letter: 'e', part: 'mail', does: "UPDATE cards SET state = 'superseded' WHERE kind = 'draft'" },
  { letter: 'e', part: 'mail', does: 'DELETE FROM style_events' },
  { letter: 'e', part: 'mail', does: 'DELETE FROM contacts_sent' },
  { letter: 'e', part: 'mail', does: 'UPDATE entities SET audience = NULL, audience_confirmed = 0' },
  // One choice was made, and one was not.
  {
    letter: 'e',
    part: 'found',
    does: 'UPDATE find_picks SET picked = NULL, picked_at = NULL, used_at = NULL WHERE used_at IS NOT NULL',
  },
  { letter: 'e', part: 'found', does: 'DELETE FROM find_picks WHERE picked_at IS NULL' },
  { letter: 'e', part: 'schedule', does: 'UPDATE system_jobs SET next_due_at = next_due_at + 172800000' },
];

/** The oldest and the two newest, and before the first release one that the build of today has made. */
async function installations(t: TestContext): Promise<{ version: string; packed: Buffer }[]> {
  const all = releasesIn(ROOT);
  const some = all.filter((_, i) => i < 2 || i === all.length - 1);
  if (some.length === 0) return [{ version: 'today', packed: await makeInstallation(t, 'today') }];
  return some.map((version) => ({
    version,
    packed: readFileSync(join(ROOT, 'releases', version, INSTALLATION)),
  }));
}

test('kept: every release is opened by the build of today, and works there as it did', async (t) => {
  const all = await installations(t);
  const [newest] = all;
  assert.ok(newest !== undefined);

  for (const { version, packed } of all)
    await t.test(`kept.upgrade ${version}`, async (one) => {
      const opened = await openInstallation(one, packed);
      const known = version === 'today' ? {} : { version };
      const faults = [...(await triesParts(opened, known)), ...(await triesTables(one, opened))];
      assert.deepEqual(faults, []);
    });

  await t.test('kept.every_table: a part fills it, or there is a reason', (one) => {
    const db = new DatabaseSync(unpacked(one, newest.packed).database);
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE '%VIRTUAL%'
           AND NOT EXISTS (SELECT 1 FROM sqlite_schema v WHERE v.sql LIKE '%VIRTUAL%'
             AND substr(sqlite_schema.name, 1, length(v.name) + 1) = v.name || '_')`,
      )
      .all()
      .map((r) => String(r['name']));
    const isEmpty = (table: string): boolean =>
      db.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get() === undefined;
    const empty = tables.filter(isEmpty);
    db.close();
    assert.deepEqual(
      empty.filter((x) => EMPTY[x] === undefined),
      [],
      'a new table needs a part in daemon/test/kept/parts',
    );
    assert.deepEqual(
      Object.keys(EMPTY).filter((x) => !empty.includes(x)),
      [],
      'these have rows now, so they need no reason',
    );
    const code = globSync('daemon/src/**/*.ts', { cwd: ROOT }).map((f) =>
      readFileSync(join(ROOT, f), 'utf8'),
    );
    const written = Object.keys(EMPTY).filter(
      (x) => isLater(x) && code.some((c) => new RegExp(`INSERT (OR \\w+ )?INTO ${x}\\b`).test(c)),
    );
    assert.deepEqual(written, [], 'code writes these now, so a part has to fill them');
  });

  await t.test(
    'kept.said: every answer that an app reads is there for the app of another release',
    async (one) => {
      const { w } = await openInstallation(one, newest.packed);
      const said = await whatIsSaid(w);
      const routes = new Set(said.flatMap((s) => ('route' in s ? [s.route] : [])));
      assert.deepEqual([...routes, ...Object.keys(UNASKED)].sort(), [...TYPED].sort());
      for (const [route] of Object.entries(UNASKED).filter(([, why]) => why === LATER))
        await assert.rejects(w.d.phone.call('GET', route.slice('GET '.length)), `${route} is there now`);
      const events = new Set(said.flatMap((s) => ('event' in s ? [s.event['type']] : [])));
      for (const type of ['message.created', 'card.created', 'run.state'])
        assert.ok(events.has(type), `no event ${type}`);
    },
  );

  await t.test('kept.small: it takes little room in the repository', () => {
    const largest = readKeep(newest.packed)
      .map(({ path, content }) => ({ path, packed: gzipSync(content).length, open: content.length }))
      .sort((a, b) => b.packed - a.packed)
      .slice(0, 12);
    const size = `${newest.packed.length} bytes: ${JSON.stringify(largest)}`;
    assert.ok(newest.packed.length <= MAX_KEPT_BYTES, size);
  });

  await t.test('kept.public: nothing private or secret is in it', () => {
    const texts = textsOfKeep(newest.packed) ?? assert.fail('it is not whole');
    assert.deepEqual(
      texts.flatMap(({ path, text }) => scanText(text, { file: path })),
      [],
    );
    assert.deepEqual(
      scanPieces(texts.map(({ path, text }) => ({ content: text, at: { file: path }, lines: false }))),
      [],
    );
  });

  for (const { letter, part, does } of FAULTS)
    await t.test(`kept.planted (${letter}): ${part}`, async (one) => {
      const isRow = typeof does === 'string';
      const opened = await openInstallation(one, newest.packed, isRow ? does : undefined);
      if (!isRow) await does(opened.w);
      const faults = await (part === 'tables'
        ? triesTables(one, opened)
        : triesParts(opened, { only: [part] }));
      assert.deepEqual([...new Set(faults.map((f) => f.letter))], [letter], 'nobody has noticed it');
    });
});
