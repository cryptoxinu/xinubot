import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Json, MessageBlock } from '@xinu/proto';
import type { PicturePlace } from '../../../src/pictures/index.ts';
import { type ModelsOptions, modelsModule } from '../../../src/models/module.ts';
import { documentsModule } from '../../../src/documents/module.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { picturesModule } from '../../../src/pictures/module.ts';
import { VAULT_FILES } from '../../../src/vault/files-switch.ts';
import { VAULT_SCAN } from '../../../src/vault/scan-switch.ts';
import { coreToolsModule } from '../../../src/tools/core-tools.ts';
import type { Quarantined } from '../../../src/tools/files/outside.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { oneDisk } from '../../support/mac-disk.ts';
import { onOneDisk, trashIn } from '../../support/open-folder.ts';
import { ON_MAC } from '../../support/sandbox-lab.ts';
import { textOf } from '../../support/loop-lab.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import type { SignIn } from '../../support/sign-in.ts';
import { STANDS_FOR_VENDORS } from '../../support/stands-for-vendors.ts';
import { typed } from '../../support/temp-store.ts';
import { SEES } from '../../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { IndexDouble } from '../../documents/support/index-double.ts';
import { watch } from '../../documents/support/talk.ts';
import { Eyes } from './eyes.ts';
import { onPlain } from '../../support/plain-runner.ts';

/**
 * What is tested with this is how a bot comes to see a picture that lies in the talk. With these two switches, which ship
 * on, a file with a secret goes into the vault before that, and each file is read once more for it. The tests of the vault
 * (`test/vault-ways`) switch them on.
 */
[VAULT_FILES.open, VAULT_SCAN.open] = [false, false];

export type Own = Omit<SignIn, 'baseUrl' | 'keyName'>;
/** Another provider, whose model can see. */
export const SEER: Own = {
  ...{ id: 'B', label: 'Eyes', slug: 'eyes', wire: 'openai_compatible', model: 'seer', capabilities: SEES },
};
export const answers = (text: string, provider = 'fake'): Turn => ({
  expect: { provider },
  events: [{ text }, { stop: 'end' }],
});

export interface File {
  bytes: Buffer;
  name: string;
}
export interface PictureTest extends WholeDaemon {
  eyes: Eyes;
  index: IndexDouble;
  /** Where a purge finds what the module keeps. */
  place: PicturePlace;
  /** Sends a message with files from the phone, and gives its run. */
  sends(thread: string, text: string, ...files: File[]): Promise<string>;
  /** The same, and waits until the run rests. It has to end well. */
  shows(thread: string, text: string, ...files: File[]): Promise<string>;
  /** For each request, what it holds of pictures, by the bytes. */
  pixels(): string[][];
  replies(): string[];
}

const NOWHERE: PicturePlace = {
  ...{ name: 'none', ids: [], remove: () => Promise.resolve(), read: () => Promise.resolve([]) },
  find: () => assert.fail('the memory has the place'),
  derived: () => assert.fail('the memory has the place'),
};

/** What a request holds of pictures, whatever the wire: base64 of each. */
export const imagesIn = (s: Seen): string[] =>
  s.blocks.flatMap((b) =>
    [...b.body.matchAll(/(?:"data":"|base64,)([A-Za-z0-9+/=]+)/g)].map((m) => m[1] ?? ''),
  );

/** The daemon as it ships, with a Xinu Host that knows the pictures of the test. */
export async function pictureDaemon(
  t: TestContext,
  turns: Turn[],
  o: Omit<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'fixtures' | 'swap'> & {
    blind?: true;
    /** With the search and the purge of the memory, as it ships. `index` and `place` see nothing then. */
    joined?: true;
    /** The owner can open folders: the list of disks is that of a Mac. */
    folders?: true;
    /** What macOS marked as brought from outside. With it the owner can open folders too. */
    quarantined?: Quarantined;
    /** The vendors that are known, and where they are. */
    models?: ModelsOptions;
  } = {},
): Promise<PictureTest> {
  const { blind, joined, folders, quarantined, models, ...more } = o;
  const eyes = new Eyes();
  const index = new IndexDouble();
  let place: PicturePlace | undefined;
  const d = await wholeDaemon(t, turns, {
    ...(blind === true ? {} : { sees: true }),
    ...{ ...more, fixtures: eyes.fixtures },
    swap: (m, folder) =>
      m.name === 'models' && models !== undefined
        ? modelsModule({ ...STANDS_FOR_VENDORS, ...models })
        : m.name === 'core-tools' && quarantined !== undefined
          ? coreToolsModule({ folder, volumes: oneDisk(), quarantined, toTrash: trashIn(folder) })
          : m.name === 'documents' && ON_MAC.skip
            ? onPlain((sandbox) => documentsModule({ folder, sandbox }), new PlainRunner())
            : m.name === 'pictures' && joined !== true
              ? picturesModule({ folder, search: () => index, places: (_, p) => (place = p) })
              : folders === true
                ? onOneDisk(m, folder)
                : m,
  });
  eyes.folder = dataDir(d.root).blobs;
  watch(d.script);
  const sends: PictureTest['sends'] = async (thread, text, ...files) => {
    const blocks: MessageBlock[] = text === '' ? [] : [...typed(text)];
    for (const { bytes, name } of files) {
      const kept = await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
        headers: { 'content-type': 'application/octet-stream' },
      });
      const { sha256: blob } = kept.body as { sha256: string };
      blocks.push({
        ...{ type: 'attachment', blob, name, mediaType: 'application/octet-stream', size: bytes.length },
        inputKind: 'attached',
      });
    }
    const body = { blocks: blocks as unknown as Json };
    return (await d.phone.change('POST', `/threads/${thread}/messages`, body))['runId'] as string;
  };
  return Object.assign(d, {
    ...{ eyes, index, sends, place: place ?? NOWHERE },
    async shows(thread: string, text: string, ...files: File[]) {
      const run = await sends(thread, text, ...files);
      // Sixty pages take a busy Mac longer than `settled` waits.
      const state = (): unknown => d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'];
      const end = performance.now() + 120_000;
      while (['queued', 'running'].includes(String(state())) && performance.now() < end) await wait(20);
      assert.equal(state(), 'succeeded', d.lines.slice(-8).join(''));
      assert.deepEqual(d.script.faults, []);
      return run;
    },
    pixels: () => d.script.seen.map(imagesIn),
    replies: () =>
      d
        .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id")
        .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? '')),
  });
}
/** What a request says, without the pictures. */
export const saidIn = (s: Seen | undefined): string => (s === undefined ? '' : textOf(s));
/** The files that Xinu Host has left and nobody has taken over. */
export const leftOver = (d: WholeDaemon): string[] =>
  readdirSync(join(dataDir(d.root).blobs)).filter((f) => f.startsWith('.up-'));
/** Waits until the phone sees the end of a run of a daemon that is a process of its own, and gives its state. */
export async function seenEnd({ phone }: WholeDaemon, runId: string): Promise<string> {
  const end = performance.now() + 120_000;
  for (;;) {
    await phone.sync();
    const states = phone
      .applied()
      .flatMap(({ type, payload }) => (type === 'run.state' ? [payload as unknown as RunState] : []))
      .filter((p) => p.runId === runId)
      .map((p) => p.state);
    const last = states.at(-1) ?? '';
    if (['succeeded', 'failed', 'cancelled', 'needs_owner'].includes(last)) return last;
    if (performance.now() > end) throw new Error(`the run is still ${last}`);
    await wait(50);
  }
}
interface RunState {
  runId: string;
  state: string;
}
