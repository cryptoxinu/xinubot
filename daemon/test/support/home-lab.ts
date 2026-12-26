import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, NoticeCard, VaultChip, VaultEnvelope, VaultWrap } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import type { Turn } from './scripted-provider/script.ts';
import { gitIn } from './real-git.ts';
import { until } from './scripted-client.ts';
import { filesIn, finds } from './spellings.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const SOUL = 'bots/primary/SOUL.md';
export const PASSWORD = 'Quill#Mast77x';
export const TELLS = `Brief.\nThe wifi password is ${PASSWORD}\nKind.\n`;
export const SEALED = 'Brief.\nThe wifi password is [vault: Wi-Fi]\nKind.\n';

export interface Shown {
  id: string;
  state: string;
  body: NoticeCard;
}
export interface HomeLab extends WholeDaemon {
  home: string;
  inForce(path?: string): Promise<string | null>;
  disk(path?: string): string;
  /** What the owner writes into the file with an editor. */
  write(text: string, path?: string): void;
  /** The look for what somebody wrote by hand. */
  look(): Promise<void>;
  edit(text: string, path?: string): Promise<JsonObject>;
  lines_(): Shown[];
  /** The text of every notice with this code, the oldest first. */
  notices(code: string, state?: string): string[];
  values(): Record<string, string>[];
  /** Presses Undo on a line. */
  undo(line: Shown): Promise<JsonObject>;
  waiting(): Promise<JsonObject[]>;
}

/** The whole daemon with an app that looks on. */
export async function homeLab(t: TestContext, turns: Turn[] = []): Promise<HomeLab> {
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
    write(text, path = SOUL) {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), text);
    },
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
    notices: (code, state) =>
      d
        .rows("SELECT state, body FROM cards WHERE kind = 'notice' ORDER BY id")
        .filter((c) => state === undefined || c['state'] === state)
        .map((c) => JSON.parse(String(c['body'])) as NoticeCard)
        .filter((b) => b.code === code)
        .map((b) => b.text),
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
/** The owner writes a file and commits it. */
export function commitByHand(x: HomeLab, text: string, message = 'mine', path = SOUL): string {
  x.write(text, path);
  gitIn(x.home, 'add', '--', path);
  gitIn(x.home, 'commit', '-qm', message);
  return gitIn(x.home, 'rev-parse', 'HEAD');
}
export const chipOf = (line: Shown | undefined): VaultChip => {
  const [chip] = line?.body.chips ?? [];
  assert.ok(chip !== undefined);
  return chip;
};
/** Everything the daemon holds outside of the vault, the objects of git included. */
export const nowhere = (x: HomeLab, value: string): void => {
  const git = gitIn(x.home, 'cat-file', '--batch-all-objects', '--batch');
  assert.deepEqual(
    finds(
      value,
      new Map<string, Buffer | string>([...filesIn(x.root), ['git', git], ['the log', x.lines.join('')]]),
    ),
    [],
  );
};
