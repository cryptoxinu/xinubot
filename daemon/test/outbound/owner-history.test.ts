import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { migrate, shippedMigrations } from '../../src/store/migrate.ts';
import { actsOn, lastEvent } from '../../src/voices/owner-acts.ts';
import { UNDO_MS, outboundStart } from '../support/outbound-start.ts';

test('owner.history: decisions from before the upgrade come after all the old requests', () => {
  const sql = shippedMigrations().find((m) => m.version === 177)?.sql;
  assert.ok(sql);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE drafts (state TEXT, context TEXT);
      CREATE TABLE events (seq INTEGER PRIMARY KEY);
      INSERT INTO events VALUES (5), (42);
      INSERT INTO drafts VALUES
        ('open', '{"untouched":true}'),
        ('open', '{"untouched":false}'),
        ('open', '{"untouched":true,"touched":true}'),
        ('discarded', '{"untouched":true}'),
        ('handed_off', '{"untouched":true}');
    `);
    db.exec(sql);
    db.exec('INSERT INTO events VALUES (43)');
    const rows = db.prepare("SELECT context ->> 'acted' AS n FROM drafts ORDER BY rowid").all();
    assert.deepEqual(
      rows.map((r) => r['n']),
      [null, 42, 42, 42, 42],
    );
  } finally {
    db.close();
  }
});

// The published build at f1f8e9b32f ended at 0072. Six lower numbers joined after it.
const later = [26, 49, 55, 56, 64, 66];

for (const last of [
  'discard',
  'approval',
  'unchanged',
  'unknown',
  'undo',
  'missing discard',
  'missing approval',
  'missing event',
  'tied',
] as const)
  test(`owner.upgrade: the last decision counts across 0177 (${last})`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    const first = await x.mail();
    const second = await x.mail();
    assert.ok(first.id < second.id);
    // The older draft gets the last tap. When evidence is lost the newer id belongs to the send.
    const yes = last === 'approval' || last === 'unchanged' || last === 'missing event';
    const signLast = yes || last === 'missing approval' || last === 'tied';
    const [sent, discarded] = signLast ? [first, second] : [second, first];
    const discard = () => x.tap(discarded, { action: 'discard', rev: discarded.rev });
    if (signLast) await discard();
    const edit = { text: 'The plan will be ready tomorrow.' };
    if (last === 'undo') {
      x.sign(await x.prepare(sent, edit));
      await discard();
      await x.wait(UNDO_MS);
    } else {
      await x.send(sent, last === 'unchanged' ? {} : edit);
      if (!signLast) await discard();
    }
    assert.deepEqual([x.now(sent).state, x.now(discarded).state], ['sent', 'discarded']);
    const next = await x.mail();
    await x.f.stop();

    const db = openDatabase(':memory:', { waitMs: 0 });
    try {
      const all = shippedMigrations();
      migrate(
        db,
        all.filter((m) => m.version <= 72 && !later.includes(m.version)),
        0,
      );
      // Use the actual approval and discard events. The old editor had untouched, but no touched or acted.
      db.prepare('ATTACH ? AS sample').run([x.dir.database]);
      db.exec(`
        INSERT INTO threads SELECT * FROM sample.threads;
        INSERT INTO actions SELECT * FROM sample.actions;
        INSERT INTO approvals SELECT * FROM sample.approvals;
        INSERT INTO drafts SELECT * FROM sample.drafts;
        INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at)
        SELECT seq, thread_id, tseq, type, payload, at, created_at FROM sample.events;
        DETACH sample;
        UPDATE drafts SET context = json_remove(context, '$.touched', '$.acted', '$.shown');
      `);
      if (last === 'unknown' || last === 'missing approval') db.exec('DELETE FROM approvals');
      if (last === 'tied')
        db.exec(`UPDATE approvals SET seq = (SELECT max(seq) FROM events
          WHERE type = 'draft.changed' AND payload ->> 'state' = 'discarded')`);
      if (last === 'unknown' || last === 'missing event')
        db.exec(
          "UPDATE events SET payload = '{}' WHERE type = 'action.state' AND payload ->> 'state' = 'approved'",
        );
      if (last === 'missing discard')
        db.exec(
          "UPDATE events SET payload = '{}' WHERE type = 'draft.changed' AND payload ->> 'state' = 'discarded'",
        );
      const boundary = lastEvent(db);
      migrate(
        db,
        all.filter((m) => m.version <= 177),
        1,
      );
      const tied = db
        .prepare("SELECT count(*) AS n FROM drafts WHERE context ->> 'acted' = ?")
        .get([boundary]);
      assert.equal(tied?.['n'], last === 'unchanged' ? 1 : 2);
      migrate(db, all, 2);
      assert.deepEqual(
        actsOn(db, next).map((a) => [a.draftId, a.n]),
        yes ? [] : [[discarded.id, boundary]],
      );
    } finally {
      db.close();
    }
  });
