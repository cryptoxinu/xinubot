import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { scanKeep } from '../../../tools/src/leaks.ts';
import { INSTALLATION, releasesIn } from '../../../tools/src/released/folder.ts';
import { textsOfKeep } from '../../../tools/src/released/words.ts';
import { MAX_KEPT_BYTES, readKeep } from '../../../tools/src/released/xkeep.ts';
import { scanPieces } from '../../../tools/src/secrets.ts';
import { EMPTY, isLater } from './empty.ts';
import { hitsIn } from './hits.ts';
import { makeInstallation, openInstallation, unpacked } from './installation.ts';
import { UNDONE, UNMADE, routesOf, saidWhileMade, typesOf } from './more.ts';
import type { Letter, World } from './part.ts';
import { sendsOldDraft } from './parts/mail.ts';
import { tripOf } from './parts/tasks.ts';
import { DONE, EVENTS, LATER, type Said, TYPED, UNASKED, pathsOf, whatIsSaid } from './said.ts';
import { triesParts, triesTables } from './tries.ts';

const ROOT = join(import.meta.dirname, '../../..');
/**
 * What `pnpm kept make` gave with the program as it was before a draft named its sender (ccf670a65). It is not made anew: nothing of
 * today can make it. Its backup is left out, as it is large and no part that is tried here reads it.
 */
const BEFORE_MAIL = join(import.meta.dirname, 'before-mail.xkeep');

/**
 * What a wrong build would do to an installation, one for each thing that has to stay. Each must be found, by the part
 * that is about it.
 */
const FAULTS: { letter: Letter | 'a'; part: string; does: string | ((w: World) => Promise<unknown>) }[] = [
  { letter: 'a', part: 'tables', does: 'ALTER TABLE shipped_parts ADD COLUMN more TEXT' },
  { letter: 'b', part: 'bots', does: "UPDATE threads SET bot = 'primary' WHERE bot = 'travel'" },
  // What was given to a bot has to stay known (R-567), and of which release it was.
  { letter: 'b', part: 'bots', does: "DELETE FROM shipped_parts WHERE bot = 'travel'" },
  // An older number is put right by the next update. With one that is newer than all the bots would never get anything.
  { letter: 'b', part: 'bots', does: "UPDATE shipped_parts SET version = '99999.0.0'" },
  {
    letter: 'b',
    part: 'trackers',
    does: "UPDATE records SET data = json_set(data, '$.status', 'draft')",
  },
  // A task is a file and no row, so the new build itself takes it away.
  { letter: 'c', part: 'tasks', does: async (w) => w.d.phone.change('DELETE', await tripOf(w)) },
  {
    letter: 'd',
    part: 'rules',
    does: `UPDATE policy_items SET value = '"allow"' WHERE key = '*/*/post.shout'`,
  },
  // The row lives beside the message, so no answer of the vault shows that it is gone.
  { letter: 'b', part: 'vault', does: 'DELETE FROM vault_kept' },
  { letter: 'e', part: 'sends', does: "UPDATE actions SET state = 'superseded' WHERE state = 'proposed'" },
  { letter: 'e', part: 'automations', does: "UPDATE automations SET holds = '[]' WHERE slug = 'tide'" },
  // The one that is paused, which nothing but its row tells of.
  {
    letter: 'e',
    part: 'reminders',
    does: "UPDATE automations SET enabled = 0 WHERE slug LIKE 'r-%' AND holds LIKE '%\"owner\"%'",
  },
  { letter: 'e', part: 'reminders', does: "UPDATE automations SET holds = '[]' WHERE slug LIKE 'r-%'" },
  { letter: 'e', part: 'mail', does: "UPDATE cards SET state = 'superseded' WHERE kind = 'draft'" },
  {
    letter: 'e',
    part: 'mail',
    does: "UPDATE actions SET state = 'expired', state_reason = NULL WHERE state = 'approved'",
  },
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
  // One job is done, and one was cut off.
  {
    letter: 'e',
    part: 'file jobs',
    does: `UPDATE file_jobs SET outputs = '{"files":[],"notes":[]}' WHERE state = 'done'`,
  },
  { letter: 'e', part: 'file jobs', does: 'DELETE FROM file_jobs WHERE ended_at IS NULL' },
  { letter: 'e', part: 'schedule', does: 'UPDATE system_jobs SET next_due_at = next_due_at + 172800000' },
];

/** The oldest and the two newest, and before the first release the one of today. */
function installations(today: Buffer): { version: string; packed: Buffer }[] {
  const all = releasesIn(ROOT);
  const some = all.filter((_, i) => i < 2 || i === all.length - 1);
  if (some.length === 0) return [{ version: 'today', packed: today }];
  return some.map((version) => ({
    version,
    packed: readFileSync(join(ROOT, 'releases', version, INSTALLATION)),
  }));
}

test('kept: every release is opened by the build of today, and works there as it did', async (t) => {
  // What the build of today fills and says is asked of its own installation: an older one knows no table that is new.
  let saidThen: Promise<Said[]> = Promise.resolve([]);
  const today = await makeInstallation(t, '0.0.1', async (w) => {
    saidThen = saidWhileMade(w);
    // Whatever went wrong is told below, by the test that is about it.
    await saidThen.catch(() => undefined);
  });

  for (const { version, packed } of installations(today))
    await t.test(`kept.upgrade ${version}`, async (one) => {
      const opened = await openInstallation(one, packed);
      const known = version === 'today' ? {} : { version };
      const faults = [...(await triesParts(opened, known)), ...(await triesTables(one, opened))];
      assert.deepEqual(faults, []);
    });

  await t.test(
    'kept.older_mail: an installation from before a draft named its sender is whole, and sends',
    async (one) => {
      const opened = await openInstallation(one, readFileSync(BEFORE_MAIL));
      assert.deepEqual(Object.keys(opened.found['mail'] ?? {}).sort(), ['account', 'card', 'gone']);
      assert.deepEqual(await triesParts(opened, { only: ['mail'] }), []);
      await sendsOldDraft(opened.w, opened.found['mail'] as unknown as { account: string; card: string });
      assert.deepEqual(await triesTables(one, opened), []);
    },
  );

  await t.test(
    'kept.first_mail: an installation of the first versions tells of the account and the draft alone, and is whole',
    async (one) => {
      const { w, found } = await openInstallation(one, readFileSync(BEFORE_MAIL));
      const { account, card } = found['mail'] ?? {};
      assert.ok(typeof account === 'string' && typeof card === 'string');
      assert.deepEqual(await triesParts({ w, found: { mail: { account, card } } }, { only: ['mail'] }), []);
    },
  );

  await t.test('kept.every_table: a part fills it, or there is a reason', (one) => {
    const db = new DatabaseSync(unpacked(one, today).database);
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
      const { w } = await openInstallation(one, today);
      const said = [...(await whatIsSaid(w)), ...(await saidThen)];
      // Each is there or has its reason, and none has a reason and is there.
      const whole = (seen: string[], reasons: Readonly<Record<string, string>>): string[] =>
        [...seen, ...Object.keys(reasons)].sort();
      assert.deepEqual(
        { routes: whole(routesOf(said), { ...UNASKED, ...UNDONE }), events: whole(typesOf(said), UNMADE) },
        { routes: [...TYPED, ...DONE].sort(), events: [...EVENTS].sort() },
        'what is new needs a call in more.ts or a part, or a reason',
      );
      for (const [route] of Object.entries(UNASKED).filter(([, why]) => why === LATER))
        await assert.rejects(w.d.phone.call('GET', route.slice('GET '.length)), `${route} is there now`);
      assert.throws(() => pathsOf('GET /tasks/{bot}', {}), /no path for GET \/tasks\/\{bot\}/);
    },
  );

  await t.test('kept.small: it takes little room in the repository', () => {
    const largest = readKeep(today)
      .map(({ path, content }) => ({ path, packed: gzipSync(content).length, open: content.length }))
      .sort((a, b) => b.packed - a.packed)
      .slice(0, 12);
    const why =
      'When the program has grown, raise MAX_KEPT_BYTES and say why there. Leave no part out for it';
    const size = `${today.length} bytes. ${why}. ${JSON.stringify(largest)}`;
    assert.ok(today.length <= MAX_KEPT_BYTES, size);
  });

  await t.test('kept.public: nothing private or secret is in it, and nothing that nobody can read', (one) => {
    const texts = textsOfKeep(today) ?? assert.fail('it is not whole');
    const db = new DatabaseSync(unpacked(one, today).database);
    const hits = hitsIn(texts, db);
    db.close();
    assert.deepEqual(hits, []);
    assert.deepEqual(scanKeep('kept', today, { file: 'kept' }), []);
    assert.deepEqual(
      scanPieces(texts.map(({ path, text }) => ({ content: text, at: { file: path }, lines: false }))),
      [],
    );
  });

  for (const { letter, part, does } of FAULTS)
    await t.test(`kept.planted (${letter}): ${part}`, async (one) => {
      const isRow = typeof does === 'string';
      const opened = await openInstallation(one, today, isRow ? does : undefined);
      if (!isRow) await does(opened.w);
      const faults = await (part === 'tables'
        ? triesTables(one, opened)
        : triesParts(opened, { only: [part] }));
      assert.deepEqual([...new Set(faults.map((f) => f.letter))], [letter], 'nobody has noticed it');
    });
});
