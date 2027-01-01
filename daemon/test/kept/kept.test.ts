import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { scanText } from '../../../tools/src/leaks.ts';
import { INSTALLATION, releasesIn } from '../../../tools/src/released/folder.ts';
import { textsOfKeep } from '../../../tools/src/released/words.ts';
import { MAX_KEPT_BYTES, readKeep } from '../../../tools/src/released/xkeep.ts';
import { scanPieces } from '../../../tools/src/secrets.ts';
import { tempRoot } from '../support/temp-store.ts';
import { hitsIn, withoutTemp } from './hits.ts';
import { makeInstallation, openInstallation, unpacked } from './installation.ts';
import type { Letter, World } from './part.ts';
import { sendsOldDraft } from './parts/mail.ts';
import { tripOf } from './parts/tasks.ts';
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
  { letter: 'b', part: 'trackers', does: 'DELETE FROM contact_times' },
  { letter: 'b', part: 'trackers', does: 'DELETE FROM extracted_items' },
  { letter: 'b', part: 'trackers', does: 'DELETE FROM aims' },
  { letter: 'c', part: 'drafts', does: 'DELETE FROM handoffs' },
  // A task is a file and no row, so the new build itself takes it away.
  { letter: 'c', part: 'tasks', does: async (w) => w.d.phone.change('DELETE', await tripOf(w)) },
  {
    letter: 'd',
    part: 'rules',
    does: `UPDATE policy_items SET value = '"allow"' WHERE key = '*/*/post.shout'`,
  },
  { letter: 'b', part: 'rivals', does: 'DELETE FROM fact_rivals' },
  // Without it a split can give back nothing of who they were.
  { letter: 'b', part: 'people', does: 'UPDATE entities SET own_record = NULL, join_state = NULL' },
  // The row lives beside the message, so no answer of the vault shows that it is gone.
  { letter: 'b', part: 'vault', does: 'DELETE FROM vault_kept' },
  { letter: 'b', part: 'exports', does: 'DELETE FROM exports' },
  { letter: 'b', part: 'made pictures', does: 'DELETE FROM made_pictures' },
  // By these two nobody brings back an old conversation that the owner has had removed.
  {
    letter: 'b',
    part: 'earlier',
    does: ({ d }) =>
      Promise.resolve(
        d.store.tx((tx) => {
          for (const table of ['imported_chats_gone', 'import_items'])
            tx.prepare(`DELETE FROM ${table}`).run([]);
        }),
      ),
  },
  // What an edit online has left is known here alone, so without it nothing can be put back.
  { letter: 'b', part: 'online-sheets', does: 'UPDATE doc_edits SET online = NULL WHERE online IS NOT NULL' },
  // An older version can be put back, and a change of one value starts from the newest.
  { letter: 'b', part: 'composed documents', does: 'DELETE FROM doc_versions' },
  // By these two alone it is known which sheet a tracker can be kept in step with.
  {
    letter: 'b',
    part: 'followed-online',
    does: "UPDATE sheet_links SET file_id = '' WHERE file_id IS NOT NULL",
  },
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
  { letter: 'e', part: 'errands', does: "UPDATE errands SET state = 'closed' WHERE state = 'unconfirmed'" },
  { letter: 'e', part: 'errands', does: 'UPDATE errands SET app_key = id, form_digest = id' },
  { letter: 'e', part: 'errands', does: "DELETE FROM cards WHERE kind = 'errand'" },
  { letter: 'e', part: 'calls', does: "UPDATE calls SET state = 'closed' WHERE state = 'offered'" },
  { letter: 'e', part: 'calls', does: 'DELETE FROM call_callbacks' },
  { letter: 'b', part: 'meetings', does: 'DELETE FROM meeting_lines WHERE n = 2' },
  { letter: 'b', part: 'meetings', does: 'UPDATE meetings SET notes = NULL' },
  // One job is done, and one was cut off.
  {
    letter: 'e',
    part: 'file jobs',
    does: `UPDATE file_jobs SET outputs = '{"files":[],"notes":[]}' WHERE state = 'done'`,
  },
  { letter: 'e', part: 'file jobs', does: 'DELETE FROM file_jobs WHERE ended_at IS NULL' },
  // The interrupted job claims to have finished, but has given the owner no page.
  {
    letter: 'e',
    part: 'file jobs',
    does: "UPDATE file_jobs SET state = 'done', ended_at = created_at WHERE ended_at IS NULL",
  },
  // Without its row the phone would be asked for an alarm that it has.
  { letter: 'e', part: 'alarms', does: 'DELETE FROM alarms' },
  { letter: 'e', part: 'schedule', does: 'UPDATE system_jobs SET next_due_at = next_due_at + 172800000' },
];

/** Offline, any kept folder could be a published release. Open each in turn, including the drafts. */
function* installations(root: string, today: Buffer): Generator<{ version: string; packed: Buffer }> {
  const all = releasesIn(root);
  if (all.length === 0) yield { version: 'today', packed: today };
  for (const version of all)
    yield { version, packed: readFileSync(join(root, 'releases', version, INSTALLATION)) };
}

test('kept.predecessors: drafts cannot displace a published installation from the upgrade test', (t) => {
  const root = tempRoot(t);
  const today = Buffer.from('today');
  assert.deepEqual([...installations(root, today)], [{ version: 'today', packed: today }]);
  const drafts = ['0.5.0', '0.4.0'];
  const published = ['0.3.0', '0.2.0', '0.1.0'];
  const versions = [...drafts, ...published];
  for (const version of versions) {
    const folder = join(root, 'releases', version);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, INSTALLATION), version);
  }
  assert.deepEqual(
    [...installations(root, today)],
    versions.map((version) => ({ version, packed: Buffer.from(version) })),
  );
});

test('kept: every release is opened by the build of today, and works there as it did', async (t) => {
  const today = await makeInstallation(t, '0.0.1');

  for (const { version, packed } of installations(ROOT, today))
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
    const temp = realpathSync.native(tmpdir());
    const texts = (textsOfKeep(today) ?? assert.fail('it is not whole')).map((f) => ({
      ...f,
      text: withoutTemp(f.text, temp),
    }));
    const db = new DatabaseSync(unpacked(one, today).database);
    const hits = hitsIn(texts, db);
    db.close();
    assert.deepEqual(hits, []);
    // What `scanKeep` finds in one that lies in the repository.
    assert.deepEqual(
      texts.filter((f) => !f.isRead).map((f) => f.path),
      [],
    );
    assert.deepEqual(
      texts.flatMap(({ path, text }) => scanText(text, { file: path })),
      [],
    );
    assert.deepEqual(
      scanPieces(
        texts.map(({ path, text }) => ({ content: text, at: { file: path }, lines: false, isMadeUp: true })),
      ),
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
