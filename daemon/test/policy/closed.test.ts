import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, Mode } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { digestOf } from '../../src/access/manifest.ts';
import { choiceOf } from '../../src/policy/access.ts';
import { isLocalOnly, toolsOf } from '../../src/policy/settings.ts';
import { blankDenial } from '../../src/policy/untold.ts';
import { countingValue, findItem } from '../../src/policy/signed-items.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { fill } from '../helper/fill.ts';
import { RECIPE, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { foldersStart } from '../support/folders.ts';
import { FIXTURES, wireAccess } from '../support/full-access.ts';
import { hostBeside, putBack, rowsOf } from '../support/host-beside.ts';
import type { HostMemory } from '../support/host-memory.ts';
import { SEND, changesStart, confirm, setting, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';
import { codeIs } from '../support/temp-store.ts';

// What the owner takes away without a signature: Xinu Host hears of it all the same, and an old copy gives nothing back.

const rightsOf = (p: PolicyTest, slug: string) =>
  p.read((r) => p.port('roster').find(r, slug)?.rights) ?? { mode: '', spaces: [], primary: false };
const pendingRows = (p: PolicyTest): unknown[] => rowsOf(p).filter((r) => r['state'] === 'pending');

test('policy_closed.bot: a bot that was removed gets nothing back from an old copy', async (t) => {
  const { memory, wire, meets } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  await b.right('ada.mode', 'run_everything');
  await b.right('ada.primary', true);
  const old = rowsOf(b);
  assert.deepEqual([rightsOf(b, 'ada').mode, rightsOf(b, 'ada').primary], ['run_everything', true]);

  await b.right('ben.primary', true);
  await b.route('DELETE /bots/{slug}', {
    params: { slug: 'ada' },
    body: { keepKnowledge: false, clientOpId: 'op' },
  });
  await rest();
  const ofAda = memory.known().rules.filter((x) => x.key.startsWith('ada.') && x.key !== 'ada.*');
  assert.ok(ofAda.length >= 3);
  for (const rule of ofAda) assert.deepEqual([rule.closed, rule.removed], ['bot', false], rule.key);
  assert.deepEqual(pendingRows(b), []);

  await restart(putBack(old));
  for (const { key } of ofAda) {
    assert.equal(b.read((r) => findItem(r, 'bot_permission', key))?.trust, 'old', key);
    assert.notDeepEqual(
      b.read((r) => countingValue(r, 'bot_permission', key)),
      'run_everything',
    );
  }
  assert.equal(rightsOf(b, 'ada').primary, false);
});

test('policy_closed.bot: one that is brought back has what is signed for it now, and misses nothing of before', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask, refused } = await meets(b);
  await b.made('ada');
  await b.right('ada.mode', 'run_everything');
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'ada' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  const back = await b.route<{ pendingId: string }>('POST /home/revert', {
    body: { commit: changeId, clientOpId: 'op' },
  });
  // The owner gives it its space alone, and says nothing of a mode.
  await b.reject(back.pendingId).catch(() => undefined);
  await b.right('ada.spaces', ['work']);
  await ask();
  const { mode, spaces, primary } = rightsOf(b, 'ada');
  assert.deepEqual([mode, spaces, primary], ['ask', ['work'], false]);
  assert.deepEqual(refused(), []);
  await b.right('ada.mode', 'run_everything');
  assert.equal(rightsOf(b, 'ada').mode, 'run_everything');
  assert.equal(memory.known().rules.find((x) => x.key === 'ada.mode')?.closed, undefined);
});

test('policy_closed.first_bot: one that may only read does not ask again when nobody finds its row', async (t) => {
  const { wire, meets } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart, refused } = await meets(b);
  const old = rowsOf(b);
  await b.right('primary.mode', 'read_only');
  await restart(putBack(old));
  assert.equal(rightsOf(b, 'primary').mode, 'read_only');
  assert.deepEqual(
    refused().map((r) => [r['refused'], r['key']]),
    [['missing', 'primary.mode']],
  );
  await b.right('primary.mode', 'ask');
  assert.equal(rightsOf(b, 'primary').mode, 'ask');
});

/** A second phone that the daemon knows, and of which Xinu Host has not heard. */
function lateKey(p: PolicyTest, memory: HostMemory) {
  const second = p.device('A second phone');
  return {
    second,
    learns: (): void => memory.trust(second),
    byIt: async (kind: string, key: string, value: Json): Promise<void> => {
      const sign = async () => confirm(p, await stage(p, { kind, key, value }), {}, second);
      await assert.rejects(sign, { details: { reason: 'not_confirmed' } });
    },
  };
}

// Xinu Host learns the key before it hears that the bot is gone, or after it. What was signed for the bot is gone either
// way; only of a rule that it took once does it know that one is missing.
const LATE_KEYS = [
  { hears: 'after', mode: 'read_only' },
  { hears: 'before', mode: 'ask' },
] as const;
for (const { hears, mode } of LATE_KEYS)
  test(`policy_closed.late_key: what a bot had by a key that was not known yet goes with the bot, heard of ${hears} the key`, (t) =>
    lateKeyOfBot(t, hears, mode));

async function lateKeyOfBot(t: TestContext, hears: 'before' | 'after', mode: Mode): Promise<void> {
  const { memory, wire, meets, mac } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart } = await meets(b);
  await b.made('ada');
  const { learns, byIt } = lateKey(b, memory);
  await byIt('bot_permission', 'ada.mode', 'run_everything');
  const old = rowsOf(b);
  mac.down = hears === 'after';
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'ada' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  await rest();
  mac.down = false;
  learns();
  await restart();
  assert.deepEqual(pendingRows(b), [], 'what was refused has its answer now');
  await b.route('POST /home/revert', { body: { commit: changeId, clientOpId: 'op' } });
  await restart(putBack(old));
  assert.deepEqual([rightsOf(b, 'ada').mode, rightsOf(b, 'ada').spaces], [mode, []]);
  // What the owner signs from now on counts, by either phone.
  await b.right('ada.spaces', ['work']);
  await b.right('ada.mode', 'run_everything');
  assert.deepEqual([rightsOf(b, 'ada').mode, rightsOf(b, 'ada').spaces], ['run_everything', ['work']]);
}

test('policy_closed.late_key: a space stays on this Mac although it was opened by a key that was not known yet', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart } = await meets(p);
  const { learns, byIt } = lateKey(p, memory);
  const local = (): boolean => p.read((r) => isLocalOnly(r, 'work'));
  await stage(p, { kind: 'thing_setting', key: 'local_only.work', value: true });
  await byIt('thing_setting', 'local_only.work', false);
  const old = rowsOf(p);
  await stage(p, { kind: 'thing_setting', key: 'local_only.work', value: true });
  learns();
  await restart(putBack(old));
  assert.equal(local(), true);
  await confirm(p, await stage(p, { kind: 'thing_setting', key: 'local_only.work', value: false }));
  assert.equal(local(), false);
});

test('policy_closed.first_rights: what a new bot began with is older than what was signed after it, also untold', async (t) => {
  const { wire, meets, mac } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask, restart } = await meets(b);
  const { report } = await b.bring({ ...RECIPE, tools: ['fixture_send'] }, 'ada', ['work'], 'Ada');
  // Xinu Host falls silent before the owner accepts the bot, and hears only of what came last.
  mac.down = true;
  await b.accept(report.proposalId);
  await rest();
  const old = rowsOf(b);
  assert.ok(old.some((r) => r['key'] === 'ada.tools.allow'));
  await assert.rejects(b.right('ada.tools.allow', []), codeIs('timeout'));
  mac.down = false;
  await ask();
  await restart(putBack(old));
  assert.deepEqual(
    b.read((r) => toolsOf(r, 'ada')),
    [],
  );
});

test('policy_closed.proposal: a yes beside a silent Xinu Host says that its rights count only later', async (t) => {
  const { wire, meets, mac } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask } = await meets(b);
  const bring = async (slug: string): Promise<string> =>
    (await b.bring({ ...RECIPE, tools: ['fixture_send'] }, slug, ['work'], slug)).report.proposalId;
  const [ada, ben, cleo] = [await bring('ada'), await bring('ben'), await bring('cleo')];
  assert.equal('countsLater' in (await b.accept(ada)), false, 'it has answered');
  assert.deepEqual(rightsOf(b, 'ada').spaces, ['work']);

  mac.down = true;
  const { countsLater, proposal } = await b.accept(ben);
  assert.deepEqual([countsLater, (proposal as { state: string }).state], [true, 'accepted']);
  assert.deepEqual(rightsOf(b, 'ben').spaces, []);
  // A no brings nothing that could wait.
  assert.equal('countsLater' in (await b.reject(cleo)), false);
  mac.down = false;
  await ask();
  assert.deepEqual(rightsOf(b, 'ben').spaces, ['work']);
});

test('policy_closed.primary: the bot that was the primary one before does not become it again', async (t) => {
  const { wire, meets } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  await b.right('ada.primary', true);
  const old = rowsOf(b);
  await b.right('ben.primary', true);
  await restart(putBack(old));
  assert.equal(rightsOf(b, 'ada').primary, false);
});

test('policy_closed.twice: a second closing is told although Xinu Host was still answering the first', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask, restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  await b.right('ada.primary', true);
  const old = rowsOf(b);
  // While the answer to the first closing is on its way, the owner changes their mind twice.
  let arrives = (): void => undefined;
  const closed = memory.closed.bind(memory);
  memory.closed = (what) => {
    mac.late ??= new Promise((resolve) => (arrives = resolve));
    return closed(what);
  };
  const changes: Promise<unknown>[] = [];
  for (const bot of ['ben', 'ada', 'ben']) {
    changes.push(b.right(`${bot}.primary`, true));
    await rest();
  }
  arrives();
  await Promise.allSettled(changes);
  await ask();
  assert.equal(memory.known().rules.find((x) => x.key === 'ada.primary')?.closed, 'rule');
  assert.deepEqual(pendingRows(b), []);
  await restart(putBack(old));
  assert.equal(rightsOf(b, 'ada').primary, false);
});

test('policy_closed.no_room: a bot that comes back keeps what was signed for it, also when its removal is never taken', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask, refused, restart } = await meets(b);
  await b.made('ada');
  await b.right('ada.mode', 'run_everything');
  const old = rowsOf(b);
  fill(memory, 1, { rules: 2000, names: 0 });
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'ada' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  await rest();
  assert.equal(pendingRows(b).length, 1, 'there is no room for the word of it');
  const back = await b.route<{ pendingId: string }>('POST /home/revert', {
    body: { commit: changeId, clientOpId: 'op' },
  });
  await b.reject(back.pendingId).catch(() => undefined);
  await b.right('ada.spaces', ['work']);
  await b.right('ada.mode', 'ask');
  for (const again of [ask, ask, () => restart()]) {
    await again();
    const { mode, spaces } = rightsOf(b, 'ada');
    assert.deepEqual([mode, spaces], ['ask', ['work']]);
  }
  assert.deepEqual(refused(), []);
  await restart(putBack(old));
  assert.notEqual(rightsOf(b, 'ada').mode, 'run_everything');
});

test('policy_closed.dated_ahead: what happened first is told first, whatever a wrong clock has written', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { ask, restart } = await meets(p);
  await confirm(p, await stage(p, setting('allow')));
  await restart((db) => {
    db.exec(`UPDATE policy_items SET created_at = created_at + ${30 * 24 * 60 * 60_000}`);
  });
  const local = (): boolean => p.read((r) => isLocalOnly(r, 'work'));
  const said: string[] = [];
  const [closed, seen] = [memory.closed.bind(memory), memory.seen.bind(memory)];
  memory.closed = (what) => (said.push(`closed ${what.key}`), closed(what));
  memory.seen = (rule) => (said.push(`seen ${rule.key}`), seen(rule));
  // On, and then off by signature, while an earlier answer is still on its way.
  let arrives = (): void => undefined;
  mac.late = new Promise((resolve) => (arrives = resolve));
  const asked = ask();
  await rest();
  const item = { kind: 'thing_setting', key: 'local_only.work' };
  const changes = [stage(p, { ...item, value: true })];
  await rest();
  const off = stage(p, { ...item, value: false }).then((it) => confirm(p, it));
  await rest();
  mac.late = null;
  arrives();
  await Promise.all([asked, ...changes, off]);
  assert.deepEqual(said, ['closed local_only.work', 'seen local_only.work']);
  assert.equal(local(), false);
  await ask();
  assert.equal(local(), false);
  assert.deepEqual(pendingRows(p), []);
});

test('policy_closed.local_only: a space that was kept on this Mac stays there', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused } = await meets(p);
  const local = (): boolean => p.read((r) => isLocalOnly(r, 'work'));
  const set = async (value: Json): Promise<void> => {
    const asked = await stage(p, { kind: 'thing_setting', key: 'local_only.work', value });
    if (asked.inForce !== true) await confirm(p, asked);
  };
  await set(true);
  await set(false);
  assert.equal(local(), false);
  const old = rowsOf(p);
  // It needs no signature, so a silent Xinu Host is no reason to wait. It hears of it after a kill too.
  mac.down = true;
  await set(true);
  assert.equal(local(), true);
  await p.crash();
  assert.equal(local(), true);
  mac.down = false;
  await restart();
  assert.equal(memory.known().rules.find((x) => x.key === 'local_only.work')?.closed, 'rule');
  assert.deepEqual(pendingRows(p), []);
  await restart(putBack(old));
  assert.equal(local(), true);
  // What the old copy holds of it is only that it was off, and that says nothing.
  assert.equal(refused()[0]?.['refused'], 'missing');
  await set(false);
  assert.equal(local(), false);
});

test('policy_closed.access: full access that ended by one tap, or with its bot, does not come back with an old copy', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const b = await botsStart(t, (h) => {
    wire(h);
    wireAccess(h);
  });
  const { restart, refused } = await meets(b);
  for (const slug of ['ada', 'ben']) await b.made(slug);
  const on: Json = { choice: 'on', manifest: digestOf(FIXTURES) };
  const says = async (key: string, value: Json): Promise<void> => {
    const asked = await stage(b, { kind: 'thing_setting', key, value });
    if (asked.inForce !== true) await confirm(b, asked);
  };
  const isOn = (): boolean[] => ['ada', 'ben', 'primary'].map((bot) => b.port('access').on(bot));
  await says('full_access', on);
  await says('ada.full_access', on);
  await says('send.known', 'send');
  assert.deepEqual([isOn(), b.port('access').choice('known')], [[true, true, true], 'send']);
  const old = rowsOf(b);

  // One tap ends that of Ada as well, and Xinu Host hears of both.
  await says('full_access', 'ask_first');
  await says('send.known', 'show');
  await rest();
  const closed = (): string[] =>
    memory
      .known()
      .rules.filter((x) => x.closed !== undefined)
      .map((x) => x.key);
  assert.deepEqual(closed().sort(), ['ada.full_access', 'full_access', 'send.known']);
  assert.deepEqual([isOn(), pendingRows(b)], [[false, false, false], []]);
  await restart(putBack(old));
  assert.deepEqual([isOn(), b.port('access').choice('known')], [[false, false, false], 'show']);
  assert.ok(refused().some((x) => x['refused'] === 'old'));
  // Without its row "Ask first" still stands, in every mode.
  await restart((db) => db.exec("DELETE FROM policy_items WHERE key LIKE '%full_access'"));
  assert.equal(
    b.read((r) => choiceOf(r, 'ben')),
    'ask_first',
  );

  await says('full_access', on);
  await says('ada.full_access', on);
  assert.deepEqual(isOn(), [true, true, true]);
  const again = rowsOf(b);
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'ada' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  await rest();
  const missed = refused().length;
  await b.route('POST /home/revert', { body: { commit: changeId, clientOpId: 'op' } });
  await b.right('ada.spaces', ['work']);
  await restart();
  assert.deepEqual(isOn(), [false, true, true], 'the next bot of the name asks first');
  assert.deepEqual(
    refused()
      .slice(missed)
      .filter(({ key }) => typeof key === 'string' && key.startsWith('ada.')),
    [],
    'and nobody misses a rule there',
  );
  await restart(putBack(again));
  assert.equal(b.port('access').on('ada'), false);
  await says('ada.full_access', null);
  assert.equal(b.port('access').on('ada'), true, 'until the owner says that it does as every bot does');
});

test('policy_closed.folder: one in an open folder stays closed when an old copy has never heard of it', async (t) => {
  const { wire, meets } = hostBeside();
  const { p, folders, make, add } = await foldersStart(t, wire);
  const { restart } = await meets(p);
  const inner = make('papers/private');
  await add(make('papers'), 'write');
  const old = rowsOf(p, 'folders');
  const id = await add(inner, 'write');
  const isClosed = (): boolean =>
    folders.layers('work').some(({ path, folder }) => path === inner && folder === null);
  assert.equal(isClosed(), false);
  p.tx((tx) => folders.revoke(tx, id));
  await rest();
  assert.equal(isClosed(), true);
  await restart(putBack(old, 'folders'));
  assert.equal(folders.list().length, 1, 'the one around it is open');
  assert.equal(isClosed(), true);
  await add(inner, 'read');
  assert.equal(isClosed(), false, 'until the owner signs it again');
});

test('policy_closed.folder: a folder that was closed does not open again', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const { p, folders, make, add } = await foldersStart(t, wire);
  const { ask, restart, refused } = await meets(p);
  const [id, other] = [await add(make('papers'), 'write'), await add(make('more'))];
  p.tx((tx) => folders.revoke(tx, id));
  await rest();
  assert.deepEqual(memory.known().closed, [{ kind: 'folder', key: id, path: make('papers') }]);
  p.tx((tx) => tx.prepare('UPDATE folders SET revoked_at = NULL WHERE id = ?').run([id]));
  assert.deepEqual(
    folders.list().map((f) => f.id),
    [other],
    'without a restart too',
  );
  // An earlier version has told it without its path.
  memory.closedOnes.set(`folder ${id}`, { at: 1 });
  await restart((db) => db.exec('UPDATE folders SET revoked_at = NULL'));
  assert.deepEqual(
    folders.list().map((f) => f.id),
    [other],
  );
  await ask();
  assert.equal(memory.known().closed[0]?.path, make('papers'));
  assert.deepEqual(
    refused().map((b) => [b['refused'], b['kind'], b['key']]),
    [['old', 'folder', id]],
  );
});

test('policy_closed.never: a "Never" whose row is gone still refuses, until the owner takes it back', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused, ask } = await meets(p);
  const w = await p.atWork();
  const asked = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
  assert.ok(asked.action !== null && asked.outcome !== null, JSON.stringify(asked));
  // "Never" only closes, so it holds although Xinu Host is silent.
  mac.down = true;
  await ask();
  p.decide(asked.action.id, 'never');
  const [row] = rowsOf(p, 'denials');
  assert.ok(row !== undefined);
  mac.down = false;
  await ask();
  assert.deepEqual(
    memory.known().closed.map((c) => [c.kind, c.key, c.value?.tool]),
    [['denial', row['id'], 'fixture_send']],
  );

  // Xinu Host has no word of whom it is about.
  const kept = memory.known().closed[0]?.value?.subjectSha256;
  assert.equal(kept, sha256Hex(`${row['id'] as string}\n${row['subject'] as string}`));

  await restart((db) => db.exec('DELETE FROM denials'));
  const back = rowsOf(p, 'denials')[0] ?? {};
  assert.deepEqual([back['id'], back['tool'], back['bot']], [row['id'], row['tool'], row['bot']]);
  assert.deepEqual(JSON.parse(back['subject'] as string), { kind: 'gone', sha256: kept });
  assert.equal(refused()[0]?.['refused'], 'missing');
  const { decision } = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
  assert.deepEqual([decision.answer, ruleIds(decision)], ['block', [`denial.${row['id'] as string}`]]);

  await confirm(p, await stage(p, { kind: 'denial', key: row['id'] as string, value: null }));
  assert.deepEqual([rowsOf(p, 'denials'), memory.known().closed], [[], []]);
  await restart();
  assert.deepEqual(rowsOf(p, 'denials'), []);
});

test('policy_closed.never: a row that somebody changed refuses what it refused before', async (t) => {
  const { wire, meets } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused } = await meets(p);
  const w = await p.atWork();
  const asked = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
  const id = asked.action?.id ?? '';
  p.decide(id, 'never');
  await rest();
  const holds = async (what: string): Promise<void> => {
    const { decision } = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
    assert.deepEqual([decision.answer, ruleIds(decision)], ['block', [`denial.${id}`]], what);
  };
  const other = JSON.stringify({ kind: 'thread', account: p.mail, threadId: 'th-9' });
  const changes = { operation: 'other', tool: 'other', bot: 'ada' };
  for (const [column, value] of [['subject', other], ['subject', 'null'], ...Object.entries(changes)]) {
    const change = `UPDATE denials SET ${column} = '${value}'`;
    // At once, by what Xinu Host has said, and after a start.
    p.tx((tx) => tx.prepare(change).run());
    await holds(`${column} = ${value}`);
    const before = refused().length;
    await restart((db) => db.exec(change));
    await holds(`${column} = ${value}, started`);
    assert.deepEqual(
      refused()
        .slice(before)
        .map((b) => [b['refused'], b['kind'], b['key']]),
      [['changed', 'denial', id]],
    );
    assert.equal(p.read((r) => r.prepare('SELECT count(*) AS n FROM denials').get())?.['n'], 1);
  }
  await confirm(p, await stage(p, { kind: 'denial', key: id, value: null }));
  assert.notEqual((await p.judge(w.ctx, send(reply(p.mail, 'th-1')))).answer, 'block');
});

test('policy_closed.never: a row without a subject holds up nothing else', async (t) => {
  const { wire, meets } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart } = await meets(p);
  await confirm(p, await stage(p, setting('allow')));
  for (const subject of ['null', '1', '[]', '"a"']) {
    await restart((db) => {
      db.exec('DELETE FROM denials');
      db.prepare(
        `INSERT INTO denials (id, tool, operation, subject, bot, reason, created_at)
         VALUES ('act_x', 'fixture_send', 'send', ?, NULL, 'never', 0)`,
      ).run(subject);
    });
    assert.equal(
      p.read((r) => countingValue(r, 'thing_setting', SEND)),
      'allow',
      subject,
    );
    const w = await p.atWork();
    assert.notEqual((await p.judge(w.ctx, send(reply(p.mail, 'th-1')))).answer, 'block', subject);
    await w.end();
  }
});

test('policy_closed.purge: a purge takes whom a "Never" is about, everywhere, and the refusal stays', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused } = await meets(p);
  const w = await p.atWork();
  const [first, other] = [
    await p.propose(w.ctx, send(reply(p.mail, 'th-1'))),
    await p.propose(w.ctx, send(reply(p.mail, 'th-2'))),
  ];
  const id = first.action?.id ?? '';
  p.decide(id, 'never');
  await rest();
  const whom = rowsOf(p, 'denials')[0]?.['subject'] as string;
  assert.equal(memory.known().closed.length, 1);

  p.tx((tx) => blankDenial(tx, id));
  const holds = async (): Promise<void> => {
    const rows = rowsOf(p, 'denials');
    assert.equal(rows.length, 1);
    assert.equal(JSON.stringify([rows, memory.known()]).includes(JSON.stringify(whom).slice(1, -1)), false);
    const { decision } = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
    assert.deepEqual([decision.answer, ruleIds(decision)], ['block', [`denial.${id}`]]);
    assert.equal((await p.judge(w.ctx, send(reply(p.mail, 'th-2')))).answer, other.decision.answer);
  };
  await holds();
  // A second purge finds the digest, and leaves it as it is.
  p.tx((tx) => blankDenial(tx, id));
  await holds();
  await restart();
  await holds();
  assert.deepEqual(refused(), []);

  const asked = await stage(p, { kind: 'denial', key: id, value: null });
  assert.match(asked.diff, new RegExp(`to someone whose details are gone \\(${id}\\) \\(loosens\\)$`, 'm'));
  await confirm(p, asked);
  assert.deepEqual([rowsOf(p, 'denials'), memory.known().closed], [[], []]);
});
