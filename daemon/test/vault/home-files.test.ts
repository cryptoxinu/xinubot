import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, NoticeCard, VaultChip, VaultEnvelope, VaultWrap } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import { givenParts } from '../../src/prompt/parts.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { gitIn } from '../support/real-git.ts';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { codeIs } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SOUL = 'bots/primary/SOUL.md';
const PASSWORD = 'Quill#Mast77x';
const TELLS = `Brief.\nThe wifi password is ${PASSWORD}\nKind.\n`;
const SEALED = 'Brief.\nThe wifi password is [vault: Wi-Fi]\nKind.\n';

interface Shown {
  id: string;
  state: string;
  body: NoticeCard;
}
interface HomeLab extends WholeDaemon {
  home: string;
  inForce(path?: string): Promise<string | null>;
  disk(path?: string): string;
  /** What the owner writes into the file with an editor. */
  write(text: string, path?: string): void;
  /** The look for what somebody wrote by hand. */
  look(): Promise<void>;
  edit(text: string, path?: string): Promise<JsonObject>;
  lines_(): Shown[];
  values(): Record<string, string>[];
  /** Presses Undo on a line. */
  undo(line: Shown): Promise<JsonObject>;
  waiting(): Promise<JsonObject[]>;
}

/** The whole daemon with an app that looks on. */
async function homeLab(t: TestContext, turns: Turn[] = []): Promise<HomeLab> {
  const d = await wholeDaemon(t, turns);
  assert.equal(await d.host.need('bots'), 'ready');
  await d.thread();
  await d.phone.sync();
  await d.phone.connect();
  d.phone.presence('active');
  await until(() => d.host.port('presence').active().length > 0, 'the app is active');
  const home = join(d.root, 'home');
  const file = async (path: string): Promise<JsonObject> =>
    d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`);
  const x: HomeLab = {
    ...d,
    home,
    inForce: async (path = SOUL) => (await file(path))['text'] as string,
    disk: (path = SOUL) => readFileSync(join(home, path), 'utf8'),
    write: (text, path = SOUL) => writeFileSync(join(home, path), text),
    look: async () => jobs.get('bots.outside_edits')?.fn(),
    async edit(text, path = SOUL) {
      const head = gitIn(home, 'rev-parse', 'main');
      const { commit } = await file(path).catch((): JsonObject => ({ commit: head }));
      return d.phone.change('POST', '/home/file', { path, text, baseCommit: commit ?? head });
    },
    lines_: () =>
      d
        .rows("SELECT id, state, body FROM cards WHERE kind = 'notice' ORDER BY id")
        .map((c) => ({
          id: String(c['id']),
          state: String(c['state']),
          body: JSON.parse(String(c['body'])) as NoticeCard,
        }))
        .filter((c) => c.body.code === 'vault_moved'),
    values: () =>
      d
        .rows('SELECT envelope, host_wrap FROM vault_versions ORDER BY item_id')
        .map((v) =>
          d.mac.vault.read(
            JSON.parse(String(v['envelope'])) as VaultEnvelope,
            JSON.parse(String(v['host_wrap'])) as VaultWrap,
          ),
        ),
    undo: (line) => d.phone.change('POST', `/vault/items/${chipOf(line).item}/put-back`, { cardId: line.id }),
    waiting: async () => (await d.phone.call('GET', '/proposals'))['proposals'] as JsonObject[],
  };
  return x;
}
const chipOf = (line: Shown | undefined): VaultChip => {
  const [chip] = line?.body.chips ?? [];
  assert.ok(chip !== undefined);
  return chip;
};
/** Everything the daemon holds outside of the vault, the objects of git included. */
const nowhere = (x: HomeLab, value: string): void => {
  const git = gitIn(x.home, 'cat-file', '--batch-all-objects', '--batch');
  assert.deepEqual(
    finds(
      value,
      new Map<string, Buffer | string>([...filesIn(x.root), ['git', git], ['the log', x.lines.join('')]]),
    ),
    [],
  );
};
const bySettled = codeIs('invalid_argument');

for (const route of ['/home/file', '/bots/primary/files'])
  test(`home.sealed: a value in a file that the owner writes goes to the vault, ${route}`, async (t) => {
    const x = await homeLab(t);
    const { commit } = await x.phone.call('GET', `/home/file?path=${encodeURIComponent(SOUL)}`);
    await x.phone.change('POST', route, { path: SOUL, text: TELLS, baseCommit: commit as string });
    assert.equal(await x.inForce(), SEALED);
    assert.equal(x.disk(), SEALED);
    assert.deepEqual(x.values(), [{ password: PASSWORD }]);
    const [line, more] = x.lines_();
    assert.equal(more, undefined);
    assert.equal(line?.body.text, 'I moved a password from SOUL.md to the vault.');
    nowhere(x, PASSWORD);
  });

test('home.put_back: Undo brings the words back, in force and on the disk, and they stay', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  assert.equal(await x.inForce(), TELLS);
  assert.equal(x.disk(), TELLS);
  assert.equal(x.lines_()[0]?.state, 'resolved');
  assert.deepEqual(x.rows("SELECT id FROM vault_items WHERE state <> 'removed'"), []);
  // Neither the next edit of the file nor the next look takes it again; another file is another place.
  await x.edit(`${TELLS}More.\n`);
  await x.look();
  assert.equal(await x.inForce(), `${TELLS}More.\n`);
  await x.edit(TELLS, 'bots/primary/notes/one.md');
  assert.match((await x.inForce('bots/primary/notes/one.md')) ?? '', /\[vault: /);
});

test('home.forget: what goes from the vault leaves its place in the file marked', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  await x.phone.change('POST', `/vault/items/${chipOf(x.lines_()[0]).item}/forget`);
  assert.equal(await x.inForce(), SEALED.replace('[vault: Wi-Fi]', '[vault: removed]'));
  assert.deepEqual(x.rows('SELECT item_id FROM vault_files'), []);
});

test('home.by_hand: a value written with an editor is sealed at the next look, and the file asks without it', async (t) => {
  const x = await homeLab(t);
  const was = await x.inForce();
  x.write(TELLS);
  await x.look();
  assert.equal(x.disk(), SEALED);
  assert.equal(await x.inForce(), was, 'an edit by hand waits for the yes');
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  assert.equal(x.lines_()[0]?.body.text, 'I moved a password from SOUL.md to the vault.');
  assert.equal((await x.waiting()).length, 1);
  nowhere(x, PASSWORD);
  await x.look();
  assert.equal(x.lines_().length, 1, 'told once');

  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  assert.equal(x.disk(), TELLS);
  await x.look();
  assert.equal(x.disk(), TELLS, 'it stays as the owner wants it');
  assert.equal((await x.waiting()).length, 1);
});

test('home.by_hand: without Xinu Host the edit waits, nobody is asked, and no prompt holds it', async (t) => {
  const x = await homeLab(t);
  x.mac.exit();
  x.write(TELLS);
  await x.look();
  assert.equal(x.disk(), TELLS);
  assert.deepEqual([await x.waiting(), x.lines_()], [[], []]);
  assert.ok(!x.lines.join('').includes(PASSWORD));
});

test('home.by_hand: what could not be sealed is sealed at the next look', async (t) => {
  const x = await homeLab(t);
  const { vault } = x.mac;
  const seal = vault.seal.bind(vault);
  vault.seal = () => {
    vault.seal = seal;
    throw new Error('not now');
  };
  x.write(TELLS);
  await x.look();
  assert.deepEqual([x.disk(), await x.waiting()], [TELLS, []]);
  await x.look();
  assert.equal(x.disk(), SEALED);
  assert.equal(x.lines_().length, 1);
  nowhere(x, PASSWORD);
});

test('home.not_written: an error after the seal takes the item back and leaves the file as it was', async (t) => {
  const x = await homeLab(t);
  const was = await x.inForce();
  const audit = x.host.port('audit');
  const append = audit.append.bind(audit);
  audit.append = () => {
    throw new Error('no room');
  };
  await assert.rejects(x.edit(TELLS));
  audit.append = append;
  assert.equal(await x.inForce(), was);
  assert.deepEqual(x.rows('SELECT id FROM vault_items'), []);
  assert.equal(x.mac.vault.forgets.length, 1);
  nowhere(x, PASSWORD);
});

test('home.history_stays: when the history cannot be written anew, the line says so', async (t) => {
  const x = await homeLab(t);
  x.write(TELLS);
  gitIn(x.home, 'add', '--', SOUL);
  gitIn(x.home, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'mine');
  const home = x.host.port('homeRepo');
  const rebuild = home.rebuildHistory.bind(home);
  home.rebuildHistory = () => Promise.reject(new Error('no room'));
  t.after(() => void (home.rebuildHistory = rebuild));
  await x.look();
  assert.equal(
    x.lines_()[0]?.body.text,
    'I moved a password from SOUL.md to the vault. An older commit in the history of home/ still holds it.',
  );
  assert.equal(x.disk(), SEALED);
});

test('home.commit_by_hand: the history is written anew without the value', async (t) => {
  const x = await homeLab(t);
  await x.edit('Brief.\n');
  x.write(TELLS);
  gitIn(x.home, 'add', '--', SOUL);
  gitIn(x.home, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'mine');
  await x.look();
  assert.equal(x.lines_()[0]?.body.text, 'I moved a password from SOUL.md to the vault.');
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  nowhere(x, PASSWORD);
  assert.equal((await x.waiting()).length, 1);
});

test('home.proposal: what the owner changes in a proposal is sealed, and a bot proposes no value', async (t) => {
  const x = await homeLab(t);
  x.write('Brief.\nKind.\n');
  await x.look();
  const [p] = await x.waiting();
  await x.phone.change('POST', `/proposals/${p?.['id'] as string}/resolve`, {
    decision: 'accept',
    editedText: TELLS,
  });
  assert.equal(await x.inForce(), SEALED);
  assert.deepEqual(x.values(), [{ password: PASSWORD }]);
  nowhere(x, PASSWORD);
});

test('home.no_value: no writer but the owner puts one into a file', async (t) => {
  const x = await homeLab(t);
  const write = () =>
    x.store.tx((tx) =>
      x.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', files: [{ path: SOUL, text: TELLS }], origin: 'owner' },
        actor: { kind: 'system' },
      } as never),
    );
  assert.throws(write, bySettled);
  assert.throws(write, (e: Error) => !e.message.includes(PASSWORD));
});

test('home.settings: a stand-in in a file of settings leaves the file whole', async (t) => {
  const x = await homeLab(t);
  const at = 'spaces/personal/trackers/club.yaml';
  await x.edit(`name: club\nnote: the wifi password is ${PASSWORD}\n`, at);
  assert.match((await x.inForce(at)) ?? '', /^name: club\nnote: ".*\[vault: Wi-Fi\]"\n$/);
});

test('home.start: what the owner put back is known after a new start', async (t) => {
  const x = await homeLab(t);
  await x.edit(TELLS);
  const [line] = x.lines_();
  assert.ok(line !== undefined);
  await x.undo(line);
  const { keptInFiles } = await import('../../src/vault/files.ts');
  const { PatternRedactor } = await import('../../src/redact/pattern-redactor.ts');
  const fresh = new PatternRedactor();
  for (const words of x.store.readTx((r) => keptInFiles(r))) fresh.keep(words);
  const { valuesIn } = await import('../../src/vault/file-text.ts');
  assert.deepEqual(valuesIn(fresh, SOUL, TELLS), []);
  assert.equal(valuesIn(fresh, 'bots/primary/notes/one.md', TELLS).length, 1);
});

test('home.prompt: a prompt names a value and does not say it', async (t) => {
  const x = await homeLab(t);
  const { masked } = await import('../../src/vault/file-text.ts');
  const none = { isKept: () => false };
  assert.equal(masked(none, SOUL, TELLS), TELLS.replace(PASSWORD, 'a password'));
  await x.edit(TELLS);
  const soul = givenParts.get('bot.soul') as (...a: string[]) => Promise<{ soul?: string }>;
  assert.ok(JSON.stringify(await soul('primary', 'personal')).includes('[vault: Wi-Fi]'));
});
