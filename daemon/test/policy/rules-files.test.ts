import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { GrantBody, JsonObject } from '@xinu/proto';
import { parseDocument, stringify } from 'yaml';
import { jobs } from '../../src/engine/registry.ts';
import { keepState, readState } from '../../src/policy/file-state.ts';
import { RulesFiles, rulesEdits } from '../../src/policy/rules-files.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { SEND, changesStart, confirm, itemOf, setting, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';

const OTHER = '*/*/fixture_other.do';
type File = 'rules' | 'grants';
interface Line {
  key: string;
  text: string;
  ends?: string;
  grant?: GrantBody;
}
interface Waiting {
  pendingId: string;
  diff: string;
  diffDigest: string;
  policyVersion: number;
  file: string;
  fromDisk: boolean;
  lines: Line[];
}

async function start(t: TestContext) {
  const { p } = await changesStart(t);
  const path = (f: File): string => join(p.f.dir.root, 'home', 'rules', `${f}.yaml`);
  const text = (f: File): string => readFileSync(path(f), 'utf8');
  return {
    p,
    path,
    text,
    /** Changes the list of a file as an editor would. */
    edit: (f: File, fn: (list: JsonObject[]) => JsonObject[]): string => {
      const v = parseDocument(text(f)).toJS() as Record<string, JsonObject[]>;
      const name = f === 'rules' ? 'items' : 'grants';
      const now = stringify({ [name]: fn(v[name] ?? []) });
      writeFileSync(path(f), now);
      return now;
    },
    /** The next look of the daemon at its files. */
    look: async (): Promise<void> => {
      await p.clock.advance(10 * 60_000);
      await rest();
    },
  };
}
const waiting = async (p: PolicyTest): Promise<Waiting[]> =>
  (await p.route<{ pending: Waiting[] }>('GET /policy')).pending;
async function only(p: PolicyTest): Promise<Waiting> {
  const [one, ...more] = await waiting(p);
  assert.ok(one !== undefined && more.length === 0, 'one change waits');
  return one;
}
const decline = (p: PolicyTest, id: string, lines?: string[]): Promise<JsonObject> =>
  p.route('POST /policy/pending/{id}/decline', {
    ...{ params: { id }, body: lines === undefined ? {} : { lines } },
  });
const setTo =
  (key: string, value: JsonObject[string]) =>
  (list: JsonObject[]): JsonObject[] => [...list.filter((i) => i['key'] !== key), setting(value, key)];
const unreadable = (p: PolicyTest) =>
  p.cards('notice').filter((c) => c.state === 'open' && c.body['code'] === 'rules_file_unreadable');
const thread = (p: PolicyTest, id: string): Pick<GrantBody, 'tool' | 'operation' | 'subject'> => {
  const { tool, operation, subject } = send(reply(p.mail, id));
  assert.ok(subject !== null);
  return { tool, operation, subject };
};

test('files.way_back: an edit comes along when the older data has the rules that it was made on', async (t) => {
  const { p, path, edit, look } = await start(t);
  await confirm(p, await stage(p, setting(15, 'undo_seconds')));
  const { root } = p.f.dir;
  const store = p.f.store ?? assert.fail();
  await store.snapshotInto(join(root, 'older.db'));
  const older = openDatabase(join(root, 'older.db'), { waitMs: 0, readOnly: true });
  t.after(() => older.close());
  const found = (then: typeof older | null = older): ReturnType<typeof rulesEdits> =>
    store.readTx((r) => rulesEdits(r, then, join(root, 'home')));
  assert.deepEqual(found(), { edits: [], lies: [] });
  edit('rules', setTo('undo_seconds', 12));
  assert.deepEqual(found(), { edits: ['rules.yaml'], lies: [] });
  assert.deepEqual(found(null), { edits: [], lies: ['rules.yaml'] });
  assert.deepEqual(rulesEdits(null, older, join(root, 'home')).edits, []);

  // It is written anew with a rule that the older data does not have. An edit of that file would bring the rule along.
  rmSync(path('rules'));
  await confirm(p, await stage(p, setting('always_ask', OTHER)));
  await look();
  assert.deepEqual(found(), { edits: [], lies: [] });
  edit('rules', setTo('undo_seconds', 12));
  assert.deepEqual(found(), { edits: [], lies: ['rules.yaml'] });
});

test('files.edits', async (t) => {
  await t.test('an edit stays, and a change made in the app is not taken for one', async (t) => {
    const { p, text, edit, look } = await start(t);
    await confirm(p, await stage(p, setting(15, 'undo_seconds')));
    const edited = edit('rules', setTo('undo_seconds', 12));
    await confirm(p, await stage(p, setting('block', OTHER)));
    await look();
    const change = await only(p);
    assert.deepEqual([change.file, change.fromDisk], ['rules.yaml', true]);
    assert.equal(
      change.diff,
      'Changed in the file rules/rules.yaml\nthing_setting undo_seconds: 15 -> 12 (loosens)\nWhat is sent waits 12 seconds, so that you can undo it.',
    );
    assert.equal(text('rules'), edited, 'nothing is written over it');
    // Another change in the app: the edit waits on, over the rules of now.
    await assert.rejects(confirm(p, { ...change, policyVersion: change.policyVersion + 1 }), {
      code: 'conflict',
    });
    await confirm(p, await stage(p, setting('always_ask')));
    await assert.rejects(confirm(p, change), { code: 'conflict' });
    const again = await only(p);
    assert.deepEqual([again.diff, again.policyVersion], [change.diff, change.policyVersion + 1]);
    await confirm(p, again);
    assert.deepEqual(
      [itemOf(p, 'undo_seconds'), itemOf(p, OTHER), itemOf(p, SEND)],
      ['12', '"block"', '"always_ask"'],
    );
    assert.deepEqual(await waiting(p), []);
    for (const s of [/undo_seconds\n\s+value: 12/, /fixture_other/, /fixture_send/])
      assert.match(text('rules'), s);
  });

  await t.test('several edits are one change, and each line can be declined', async (t) => {
    const { p, text, edit, look } = await start(t);
    await confirm(p, await stage(p, setting('block', OTHER), setting(15, 'undo_seconds')));
    edit('rules', (list) => [
      ...setTo('undo_seconds', 5)(list.filter((i) => i['key'] !== OTHER)),
      setting('block'),
      { kind: 'bot_permission', key: 'primary.tools.allow', value: ['fixture_send'] },
    ]);
    await look();
    const change = await only(p);
    assert.equal(change.lines.length, 4);
    assert.deepEqual(
      change.diff.split('\n').slice(1),
      change.lines.flatMap((l) => l.text.split('\n')),
    );
    const keyOf = (part: string): string => change.lines.find((l) => l.key.includes(part))?.key ?? '';
    for (const lines of [[], ['made up'], [keyOf('undo'), 'made up']])
      await assert.rejects(decline(p, change.pendingId, lines), { code: 'invalid_argument' });
    await decline(p, change.pendingId, [keyOf('undo'), keyOf('fixture_other')]);
    await assert.rejects(confirm(p, change), { code: 'conflict' });
    const rest = await only(p);
    assert.deepEqual(
      rest.lines.map((l) => l.key),
      [keyOf('fixture_send'), keyOf('primary')],
    );
    await look();
    assert.equal((await only(p)).pendingId, rest.pendingId, 'it is not drawn again');
    await confirm(p, rest);
    assert.deepEqual(await waiting(p), []);
    assert.deepEqual([itemOf(p, OTHER), itemOf(p, 'undo_seconds')], ['"block"', '15']);
    assert.match(text('rules'), /value: 15/);
    assert.match(text('rules'), /primary\.tools\.allow/);
    assert.equal(p.auditRows('policy').filter((r) => 'declined' in r.body).length, 1);
  });

  await t.test('all of it declined, and the file is as before', async (t) => {
    const { p, text, edit, look } = await start(t);
    await confirm(p, await stage(p, setting('block')));
    const before = text('rules');
    edit('rules', () => []);
    await look();
    await decline(p, (await only(p)).pendingId);
    assert.deepEqual([text('rules'), await waiting(p)], [before, []]);
    // A change that came from a device is put away the same way, as a whole.
    const { pendingId } = await stage(p, setting('allow'));
    await assert.rejects(decline(p, pendingId, ['x']), { code: 'invalid_argument' });
    await decline(p, pendingId);
    await assert.rejects(decline(p, pendingId), { code: 'conflict' });
    assert.deepEqual([await waiting(p), itemOf(p, SEND)], [[], '"block"']);
  });

  await t.test('more than one change shows comes after it', async (t) => {
    const { p, edit, look } = await start(t);
    await confirm(p, await stage(p, setting('block')));
    edit('rules', (list) => [
      ...list,
      ...Array.from({ length: 23 }, (_, i) => setting('block', `*/*/tool${i}.do`)),
    ]);
    await look();
    const first = await only(p);
    assert.equal(first.lines.length, 20);
    await confirm(p, first);
    const second = await only(p);
    assert.equal(second.lines.length, 3);
    await confirm(p, second);
    assert.deepEqual([await waiting(p), itemOf(p, '*/*/tool22.do')], [[], '"block"']);
  });
  await t.test('it waits longer than a change that a device began', async (t) => {
    const { p, edit, look } = await start(t);
    await confirm(p, await stage(p, setting('block')));
    edit('rules', () => []);
    await look();
    await stage(p, setting('allow'));
    assert.equal((await waiting(p)).length, 2);
    p.tx((t) => t.prepare('UPDATE proposals SET created_at = created_at - ?').run([8 * 24 * 60 * 60_000]));
    await jobs.get('policy.renewal')?.fn();
    assert.equal((await only(p)).fromDisk, true);
  });
});

test('files.unreadable', async (t) => {
  const { p, path, text, edit, look } = await start(t);
  await confirm(p, await stage(p, setting('block')));
  const good = text('rules');
  for (const bad of ['items: [', good.replace('block', 'sometimes'), `${good}more: 1\n`]) {
    writeFileSync(path('rules'), bad);
    await look();
    await look();
    await confirm(p, await stage(p, setting(bad.length % 30, 'undo_seconds')));
    assert.equal(text('rules'), bad, 'it stays as it is');
    assert.equal(unreadable(p).length, 1);
    assert.match(unreadable(p)[0]?.body['text'] as string, /rules\/rules\.yaml .* cannot be used/);
  }
  // The notice says where, and what is wrong there.
  const item = (key: string, value: string, more = ''): string =>
    `  - kind: thing_setting\n    key: '${key}'\n    value: ${value}\n${more}`;
  const first = `items:\n${item(SEND, 'block')}`;
  const wrong: [string, string][] = [
    [first + item(OTHER, 'sometimes'), 'line 7: a setting is allow, always_ask or block'],
    [`${first}    note: x\n`, 'line 5: an entry has only kind, key and value'],
    [`${first}  - kind: limit\n    key: day\n`, 'line 5: a file cannot change an entry of this kind'],
    ['items:\n  - kind: thing_setting\n    value: block\n', 'line 2: the entry has no key'],
    [first + item(SEND, 'allow'), 'line 5: this entry is there twice'],
    [`${first}  - just words\n`, 'line 5: this is no entry'],
    [`${first}more: 1\n`, 'line 5: the file holds only the list "items"'],
    ['items: all\n', 'line 1: "items" is no list'],
    ['# mine\n- a\n', 'line 2: the file holds only the list "items"'],
    [`${first}    key: other\n`, 'line 5: a name is there twice'],
    ['items:\n  - kind: "thing\n', 'line 3: a sign is missing, such as a quote, a bracket or a colon'],
    ['items:\n\t- kind: x\n', 'line 2: a tab stands where only spaces may'],
    [first.replaceAll("'", ''), 'line 3: a word that begins with "*" needs quotes'],
    [`items:\n${item('x', '!own y')}`, 'line 4: a tag is not allowed here'],
  ];
  for (const [bad, why] of wrong) {
    writeFileSync(path('rules'), bad);
    await look();
    const said = unreadable(p)[0]?.body['text'] as string;
    assert.ok(said.includes(`cannot be used: ${why}. The rules are as they were.`), `${bad}\n${said}`);
  }
  assert.deepEqual(await waiting(p), []);
  // Once the owner has read the notice it does not come back for the same text.
  p.tx((t) => t.updateCard(unreadable(p)[0]?.id ?? '', { state: 'resolved', resolvedBy: p.phone.deviceId }));
  await look();
  assert.equal(unreadable(p).length, 0);
  // Corrected, what it says is taken up again.
  writeFileSync(path('rules'), good.replace('block', 'allow'));
  await look();
  assert.deepEqual(
    (await only(p)).lines.map((l) => l.text.split('\n')[0]),
    [`thing_setting ${SEND}: "block" -> "allow" (loosens)`],
  );
  // Deleted, a new copy is written, and nothing is taken out of force by it.
  rmSync(path('rules'));
  await look();
  assert.deepEqual([await waiting(p), itemOf(p, SEND)], [[], '"block"']);
  assert.match(text('rules'), /undo_seconds/);
  edit('rules', (l) => l);
  await look();
  assert.deepEqual([await waiting(p), unreadable(p).length], [[], 0], 'another form of the same is no edit');
});

test('files.crash', async (t) => {
  await t.test('after the new file and before the note of it', async (t) => {
    const { p, text } = await start(t);
    await confirm(p, await stage(p, setting('block')));
    const { written: first } = p.read((r) => readState(r, 'rules.yaml'));
    await confirm(p, await stage(p, setting('block', OTHER)));
    const { written: second } = p.read((r) => readState(r, 'rules.yaml'));
    assert.ok(first !== null && second !== null);
    p.tx((t) => keepState(t, 'rules.yaml', { written: first, next: second, settled: {} }, 0));
    await p.crash((db) => db.prepare('DELETE FROM policy_items WHERE key = ?').run(OTHER));
    await rest();
    assert.deepEqual(await waiting(p), [], 'its own text is no edit');
    assert.doesNotMatch(text('rules'), /fixture_other/);
  });
  await t.test('an edit made while the file is written is not lost', async (t) => {
    const { p } = await start(t);
    const folder = mkdtempSync(join(p.f.dir.root, 'rules-'));
    const file = join(folder, 'grants.yaml');
    const store = p.f.store;
    assert.ok(store !== null);
    let meanwhile: string | null = 'grants: []\n# mine\n';
    const files = new RulesFiles({
      ...{
        store: () => store,
        clock: p.clock,
        log: p.f.log,
        folder,
      },
      changes: {
        proposeFile: (_: unknown, f: string) => {
          if (f === 'grants.yaml' && meanwhile !== null) writeFileSync(file, meanwhile);
        },
      } as never,
    });
    files.sync();
    assert.equal(readFileSync(file, 'utf8'), meanwhile);
    meanwhile = null;
    files.sync();
    assert.match(readFileSync(file, 'utf8'), /^# A copy to read/);
    assert.deepEqual(readdirSync(folder).sort(), ['grants.yaml', 'rules.yaml']);
  });
});

test('files.grants', async (t) => {
  const { p, path, text, edit, look } = await start(t);
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, send(reply(p.mail)));
  await t.test('one made with "Always" is in the file, and gone when it ends', async () => {
    p.decide(action?.id ?? '', 'always');
    await rest();
    assert.match(text('grants'), /conversation: th-1/);
    const extra = p.grant(thread(p, 'th-9'));
    await look();
    assert.match(text('grants'), /th-9/);
    await p.route('POST /grants/{id}/revoke', { params: { id: extra }, body: {} });
    await rest();
    assert.doesNotMatch(text('grants'), /th-9/);
    const written = text('grants');
    p.tx((t) => t.prepare('UPDATE grants SET uses = uses + 1').run([]));
    await look();
    assert.equal(text('grants'), written);
  });

  const inForce = (): string[] =>
    p
      .read((r) => r.prepare("SELECT id FROM grants WHERE state = 'in_force' ORDER BY id").all())
      .map((g) => String(g['id']));
  await t.test('a term is not asked for here, nor changed', async () => {
    const [old] = inForce();
    const written = text('grants');
    for (const more of [
      (list: JsonObject[]) =>
        list.map((g) => ({ ...g, subject: { ...(g['subject'] as JsonObject), conversation: 'th-2' } })),
      (list: JsonObject[]) => list.map((g) => ({ ...g, coversTainted: true })),
      (list: JsonObject[]) => list.map((g) => ({ ...g, perDay: 900 })),
      (list: JsonObject[]) => list.map((g) => ({ ...g, covers: ['first_contact'] })),
    ]) {
      const bad = edit('grants', more);
      await look();
      assert.deepEqual([await waiting(p), inForce(), text('grants')], [[], [old], bad]);
      assert.match(
        JSON.stringify(unreadable(p)[0]?.body['text']),
        /term of a mandate, which is changed in the app/,
      );
    }
    writeFileSync(path('grants'), written);
    await look();
    assert.equal(unreadable(p).length, 0);
  });

  await t.test('one that is taken out ends, once the owner has signed that', async () => {
    const [id] = inForce();
    edit('grants', () => []);
    await look();
    const change = await only(p);
    assert.deepEqual(
      change.lines.map((l) => [l.key, l.ends]),
      [[id, id]],
    );
    assert.deepEqual(inForce(), [id]);
    await confirm(p, change);
    assert.deepEqual([inForce(), await waiting(p)], [[], []]);
  });

  await t.test('what a file cannot say of a grant', async () => {
    const id = p.grant(thread(p, 'th-5'));
    await look();
    const { subject, tool, operation } = thread(p, 'th-6');
    const entry = { tool, operation, subject, bot: 'primary', space: 'work' } as unknown as JsonObject;
    const written = text('grants');
    const cases: Record<string, (l: JsonObject[]) => JsonObject[]> = {
      'another end': (l) => l.map((g) => ({ ...g, until: '2099-01-01' })),
      'the same twice': (l) => [...l, ...l],
      'no id': (l) => l.map((g) => ({ ...g, id: 'grt_1' })),
      'more fields': (l) => l.map((g) => ({ ...g, maxUses: 1 })),
      'a bot that is not there': (l) => [...l, { ...entry, bot: 'nobody' }],
    };
    for (const [what, fn] of Object.entries(cases)) {
      const bad = edit('grants', fn);
      await look();
      assert.deepEqual([await waiting(p), unreadable(p).length, text('grants')], [[], 1, bad], what);
    }
    writeFileSync(path('grants'), written);
    await look();
    assert.deepEqual([unreadable(p).length, inForce(), existsSync(path('grants'))], [0, [id], true]);
  });
});
