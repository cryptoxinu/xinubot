import assert from 'node:assert/strict';
import { cpSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { ClientEntry, JsonObject } from '@xinu/proto';
import { faultPoints } from '../../src/engine/fault.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { gitIn } from '../support/real-git.ts';
import { onNewMac, pairAgain, rested, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const SHEET = 'bots/primary/memory/personal/MEMORY.md';
/** What the owner wrote in the message, in the file that went with it, and what a bot noted of it. */
const WORDS = ['marzipan', 'a list that the owner has sent'];
const STAYS = '- The office opens at nine.';

/** Every byte below the folder, with the objects of git unpacked. */
function everythingIn(root: string): string {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'));
  return [...files, gitIn(join(root, 'home'), 'cat-file', '--batch-all-objects', '--batch')].join('\n');
}
const wordsIn = (text: string): string[] => WORDS.filter((w) => text.includes(w));

function writeSheet(d: WholeDaemon, text: string): void {
  d.store.tx((tx) =>
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', files: [{ path: SHEET, text }], origin: 'owner' },
      actor: { kind: 'system', job: 'test' },
    }),
  );
}

/**
 * As the owner does it: the card says where else the words stand and which lines might belong to it, all of that is
 * ticked, and one signature covers it.
 */
async function purge(d: WholeDaemon): Promise<string> {
  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY created_at, rowid LIMIT 1");
  const id = String(message?.['id']);
  const card = (await d.phone.call('GET', `/memory/search?places=1&refs=${id}`)) as unknown as {
    places: { ref: string; place: string }[];
    mayHold: { ref: string; place: string }[];
  };
  for (const list of [card.places, card.mayHold])
    assert.ok(
      list.some((p) => p.place === 'home/'),
      JSON.stringify(card),
    );
  const refs = [id, ...[...card.places, ...card.mayHold].map((p) => p.ref)];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  const { tombstoneId } = await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until(
    'the purge',
    () =>
      d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done' AND target = ?", tombstoneId as string)
        .length === 1,
  );
  return tombstoneId as string;
}

test('restore.purged: words, file and history that were purged after the set do not come back, killed at every step of the purge', async (t) => {
  let tombstone = '';
  let older = '';
  let ages = '';
  let line: ClientEntry | null = null;
  const {
    d: old,
    key,
    disk,
    set,
  } = await usedDaemon(t, {
    before: (d) => {
      const said = 'remember the word marzipan for the next letter';
      writeSheet(d, `- The owner asks: ${said}\n- Eva: marzipan and nuts please\n${STAYS}\n`);
      writeSheet(d, `${STAYS}\n- Said again: ${said}\n- For Eva, marzipan and nuts please\n`);
    },
    made: async (d, to, its) => {
      const [made = ''] = setsIn(to);
      const { manifest, folder } = await openSet(t, to, its, made);
      assert.deepEqual([manifest.purges, wordsIn(everythingIn(folder))], [[], WORDS]);
      ages = join(dirname(to), 'ages');
      cpSync(to, ages, { recursive: true });
      tombstone = await purge(d);
      const [event] = d.rows("SELECT payload FROM events WHERE type = 'purge.applied'");
      const said = JSON.parse(String(event?.['payload'])) as Pick<ClientEntry, 'refs' | 'proof'>;
      line = { kind: 'purge', id: tombstone, refs: said.refs, proof: said.proof };
      const backups = d.host.port('backupService');
      await backups.idle();
      // The disk as it is with the older set and the line, before the next set takes its place.
      older = join(dirname(to), 'older');
      cpSync(to, older, { recursive: true });

      await d.phone.change('POST', '/backup/run', {});
      await rested(d);
      await backups.idle();
      const newest = setsIn(to).at(-1) ?? '';
      assert.notEqual(newest, made);
      const next = await openSet(t, to, its, newest);
      assert.deepEqual(next.manifest.purges, [tombstone], 'the set says that the purge is over in it');
      assert.deepEqual(wordsIn(everythingIn(next.folder)), []);
    },
  });
  assert.ok(older !== '' && disk !== older);
  assert.deepEqual(wordsIn(everythingIn(old.root)), []);
  assert.ok(setsIn(older).includes(set));

  const mac = newMac(t, { disk: older, key, set });
  const more = { data: mac.root, helper: { fixtures: {}, secrets: mac.secrets, backup: mac.backup } };
  // In the order of a purge, so that each start comes one step further than the one before.
  const points = [
    ...['purge_after_record', 'purge_after_ledger', 'purge_after_places', 'purge_before_rows_commit'],
    ...['purge_after_rows', 'purge_after_undo', 'purge_after_history', 'purge_after_compact'],
  ];
  assert.deepEqual(
    faultPoints()
      .filter((p) => p.startsWith('purge_'))
      .sort(),
    [...points].sort(),
  );
  for (const point of points) {
    const run = await startDaemon(t, { ...more, env: { XINU_FAULT: `${point}:1` } });
    // It must not come to the end of its start: nobody is let in before the purge is done again.
    const went = await run.logged('start.step', { step: 'serve' }).catch(() => run.ended);
    assert.equal(
      (went as { signal?: string }).signal,
      'SIGKILL',
      `${point}: ${run.lines().slice(-20).join('\n')}`,
    );
  }

  const d = await onNewMac(t, mac, []);
  const { report } = (await d.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  assert.deepEqual([report.set, report.ledgerCopy], [set, 'ok']);
  assert.deepEqual(wordsIn(everythingIn(mac.root)), []);
  assert.ok(everythingIn(mac.root).includes(STAYS), 'the line beside it stays');
  const phone = await pairAgain(d, old.phone);
  assert.deepEqual(wordsIn(JSON.stringify(await phone.snapshot())), []);

  await rested({ ...d, phone });
  await d.host.port('backupService').idle();
  const first = await openSet(t, older, key, setsIn(older).at(-1) ?? '');
  assert.equal(first.manifest.epoch, report.epoch);
  assert.deepEqual([first.manifest.purges, wordsIn(everythingIn(first.folder))], [[tombstone], []]);
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
  t.diagnostic(`${points.length} kills`);
  await d.stop();

  // The whole disk went back to before the purge: nothing on it can tell. The phone can, and is heard at once.
  const late = newMac(t, { disk: ages, key, set });
  const l = await onNewMac(t, late, []);
  assert.deepEqual(wordsIn(everythingIn(late.root)), WORDS);
  assert.ok(line !== null);
  const knows = await pairAgain(l, old.phone, [line]);
  assert.deepEqual(wordsIn(JSON.stringify(await knows.snapshot())), []);
  assert.deepEqual(wordsIn(everythingIn(late.root)), []);
  const told = l.rows("SELECT body FROM cards WHERE kind = 'notice'").map((c) => String(c['body']));
  assert.equal(told.filter((b) => b.includes('"ledger_from_client"')).length, 1);
});
