import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { item, namedIn, row } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  POSTS,
  cardAbout,
  letIn,
  notMe,
  pairAtHost,
  posting,
  says,
  setting,
  signs,
  told,
} from '../support/strangers.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested } from '../support/used-daemon.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// "This was not me" in a database that is older than the tap: a start with a copy of it, or a restore (R-541).

const SEND = '*/*/post.send';
const PLACE = { subject: 'the umbrella', predicate: 'place' };
const FINDS = {
  'umbrella is behind': item({ ...PLACE, value: 'behind the door' }),
  'umbrella is in the car': item({ ...PLACE, value: 'in the car', updates: row('behind the door') }),
};
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');
const answers = (seen: Seen): Turn => {
  const text = textOf(seen);
  if (seen.model !== BACKGROUND) return text.includes('Tell the board') ? POSTS : says('Fine.');
  const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(text)?.[1] ?? '';
  const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
  return says(JSON.stringify({ items: namedIn(text, found) }));
};
async function say(d: WholeDaemon, by: ScriptedDevice, text: string): Promise<void> {
  const run = (await by.send(await d.thread(), text))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
}

/** A stranger's phone has loosened a rule, replaced a fact, begun work and let in a Mac, and the owner has not looked yet. */
async function visited(t: TestContext, o: Parameters<typeof wholeDaemon>[2] = {}) {
  const d = await wholeDaemon(t, answers, { background: true, tools: [posting()], ...o });
  assert.equal(await d.host.need('memory'), 'ready');
  await signs(d, d.phone, setting(SEND, 'block'));
  await say(d, d.phone, 'By the way, the umbrella is behind the door.');
  const other = await pairAtHost(d);
  const mac = await letIn(d, other);
  await signs(d, other, setting(SEND, 'always_ask'));
  await say(d, other, 'The umbrella is in the car now.');
  const run = (await other.send(await d.thread(), 'Tell the board.'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  return { d, other, mac, run };
}
type Visited = Awaited<ReturnType<typeof visited>>;

/** What holds of all that. */
const stateOf = (d: WholeDaemon, { other, mac, run }: Omit<Visited, 'd'>): Record<string, unknown> => ({
  devices: [other, mac].map((x) => d.rows('SELECT state FROM devices WHERE id = ?', x.id)[0]?.['state']),
  theirs: d.rows(
    'SELECT count(*) AS n FROM devices WHERE disowned_at IS NOT NULL AND id IN (?, ?)',
    ...[other.id, mac.id],
  )[0]?.['n'],
  rule: d.rows('SELECT value FROM policy_items WHERE key = ?', SEND)[0]?.['value'],
  run: d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'],
  facts: d
    .rows(
      `SELECT f.value FROM facts f WHERE f.valid_to IS NULL AND NOT EXISTS (
         SELECT 1 FROM tombstones t, json_each(t.match, '$.refs') r WHERE r.value = f.id)`,
    )
    .map((f) => f['value']),
  question: d.rows('SELECT state FROM cards WHERE id = ?', cardAbout(d, other))[0]?.['state'],
});
const BACK = {
  ...{ devices: ['revoked', 'revoked'], theirs: 2, rule: '"block"', run: 'cancelled' },
  facts: ['behind the door'],
};
/** The work of the Mac that is gone has ended with it. */
const OVER = { ...BACK, run: 'failed' };
const lineOf = (root: string): Record<string, unknown>[] =>
  readFileSync(join(root, 'ledger', 'revocations.jsonl'), 'utf8')
    .split('\n')
    .flatMap((l) => (l === '' ? [] : [JSON.parse(l) as Record<string, unknown>]))
    .filter((l) => l['kind'] === 'device');

test('again.copy: a start with a database from before the tap does the whole tap again, and once', async (t) => {
  const { d, ...them } = await visited(t);
  const { database } = dataDir(d.root);
  const aside = `${database}.aside`;
  await d.store.snapshotInto(aside);
  await notMe(d, them.other);
  assert.deepEqual(stateOf(d, them), { ...BACK, question: 'resolved' });
  const card = told(d);
  // Each device has its line, with all that ended by the same tap.
  const both = [them.other.id, them.mac.id];
  assert.deepEqual(
    lineOf(d.root).map((l) => [l['deviceId'], l['notMe']]),
    both.map((id) => [id, both]),
  );
  await d.stop();

  for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
  copyFileSync(aside, database);
  const again = (): Promise<WholeDaemon> =>
    wholeDaemon(t, [], {
      ...{ background: true, tools: [posting()] },
      again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
    });
  let now = await again();
  assert.deepEqual(stateOf(now, them), { ...BACK, question: 'superseded' });
  assert.deepEqual(told(now), card, 'the owner reads the same');
  assert.ok(
    !now.lines.some((l) => l.includes('ledger.damaged')),
    'Xinu Host knew of the end before the ledger was read',
  );
  assert.deepEqual(now.rows('SELECT * FROM device_deeds'), []);
  assert.equal(lineOf(d.root).length, 2);
  await now.stop();
  now = await again();
  assert.deepEqual(stateOf(now, them), { ...BACK, question: 'superseded' });
  assert.deepEqual(told(now), card, 'and once');
});

test('again.restore: a set from before the tap comes back without the stranger, and an open question goes to the phone that is paired next', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const { d, ...them } = await visited(t, { backup: { root: disk, key: JSON.stringify(key) } });
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(d)).sets.map((s) => s.name);
  await d.host.port('backupService').idle();
  // The disk as it is when this Mac dies before the owner has looked.
  const before = join(dirname(disk), 'before');
  cpSync(disk, before, { recursive: true });
  await notMe(d, them.other);
  const card = told(d);
  await d.host.port('backupService').idle();
  await until('the ledger is on the disk', () => d.host.port('ledgerCopy').state() === 'ok');
  await d.stop();

  const restored = async (from: string): Promise<{ now: WholeDaemon; phone: ScriptedDevice }> => {
    const mac = newMac(t, { disk: from, key, set });
    const now = await wholeDaemon(t, [], {
      ...{ background: true, tools: [posting()], backup: { root: from, key: JSON.stringify(key) } },
      again: { root: mac.root, secrets: mac.secrets },
    });
    const phone = await now.phone.pair(now.host.port('pairing').begin().qr);
    await phone.call('POST', '/sync/ledger', { entries: [] });
    await phone.snapshot();
    return { now, phone };
  };
  const inbox = async (phone: ScriptedDevice): Promise<unknown[]> =>
    ((await phone.call('GET', '/inbox'))['cards'] as { body: { code?: string; device?: { id: string } } }[])
      .filter((c) => c.body.device !== undefined)
      .map((c) => [c.body.code, c.body.device?.id]);

  // The tap was made after the set: the ledger knows it, and the owner's new phone reads what became of it.
  const after = await restored(disk);
  assert.deepEqual(stateOf(after.now, them), { ...OVER, question: 'superseded' });
  assert.deepEqual(await inbox(after.phone), [['device_ended', them.other.id]]);
  // The restore itself has ended the work.
  assert.deepEqual(
    told(after.now),
    card.filter((l) => !/^(Stopped|Not asked)/.test(l)),
  );
  await after.now.stop();

  // Nobody has tapped yet: the question is still there, for the phone that comes, and its answer does it all.
  const open = await restored(before);
  assert.equal(stateOf(open.now, them)['rule'], '"always_ask"');
  assert.deepEqual((await inbox(open.phone)).toSorted(), [
    ...[them.other.id, them.mac.id].toSorted().map((id) => ['device_enrolled', id]),
  ]);
  await notMe(open.now, them.other);
  assert.deepEqual(stateOf(open.now, them), { ...OVER, question: 'resolved' });
  assert.deepEqual(
    lineOf(open.now.root).map((l) => l['deviceId']),
    [them.other.id, them.mac.id],
  );
});
