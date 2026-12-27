import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Labels, MessageBlock } from '@xinu/proto';
import { Decrypter, identityToRecipient } from 'age-encryption';
import { cleanCopy } from '../../src/backup/snapshot.ts';
import { exportIdentity, writeExportKey } from '../../src/export/key.ts';
import { type MadeExport, makeExport } from '../../src/export/make.ts';
import { openExport } from '../../src/export/open.ts';
import { worksOf } from '../../src/export/notes.ts';
import type { LeftOut } from '../../src/export/what.ts';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { type HomeTest, homeStart } from './home-start.ts';
import { insert } from './seed-rows.ts';
import { DEVICE, NO_LABELS, typed } from './temp-store.ts';

export interface OwnKey {
  text: string;
  recipient: string;
}
export async function newExportKey(): Promise<OwnKey> {
  const key = randomBytes(32);
  return { text: writeExportKey(key), recipient: await identityToRecipient(exportIdentity(key)) };
}
export const labelled = (...spaces: string[]): Labels => ({ ...NO_LABELS, spaces });

export interface FactRow {
  value: string;
  space?: string | null;
  /** The message that it was learnt from. */
  from?: string | null;
  subject?: string;
  predicate?: string;
  labels?: Labels;
}
/** What lies in the folder of an opened export: each file by its path. */
export type Files = Map<string, string>;

export interface ExportLab extends HomeTest {
  /** An empty folder outside the data. */
  outside: string;
  /** `from`: it goes on from this message of that chat. */
  chat(
    space: string,
    title: string,
    o?: { labels?: Labels; privateTo?: string; from?: [chat: string, message: string] },
  ): string;
  /** Of the owner, as the app sends it. Gives the id of the message. */
  say(chat: string, text: string, file?: { name: string; data: Buffer; labels?: Labels }): Promise<string>;
  answer(chat: string, blocks: MessageBlock[]): string;
  fact(o: FactRow): string;
  forget(...refs: string[]): void;
  /** A fresh copy of the database, as a backup takes it, and an export of it. */
  make(space: string, o: { to: string; recipients: string[]; device?: string }): Promise<MadeExport>;
  /** Made and opened, with a new key. */
  export(space: string, device?: string): Promise<{ made: MadeExport; files: Files }>;
}

export const filesIn = (folder: string): Files =>
  new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .toSorted()
      .map((path) => [path.slice(folder.length + 1), readFileSync(path, 'utf8')]),
  );
/** By the plain library for age, without a line of ours. */
export async function decrypted(file: string, identity: string): Promise<Uint8Array> {
  const age = new Decrypter();
  age.addIdentity(identity);
  return age.decrypt(new Uint8Array(readFileSync(file)));
}
export const everythingIn = (files: Files): string => [...files].flat().join('\n');
export const leftOutOf = (files: Files): LeftOut[] =>
  (JSON.parse(files.get('inventory.json') ?? '{}') as { leftOut: LeftOut[] }).leftOut;

export async function exportLab(t: TestContext): Promise<ExportLab> {
  const h = homeStart(t);
  const outside = join(dirname(h.dir.root), 'outside');
  mkdirSync(outside);
  let n = 0;
  const lab: ExportLab = Object.assign(h, {
    outside,
    chat(
      space: string,
      title: string,
      o: { labels?: Labels; privateTo?: string; from?: [string, string] } = {},
    ) {
      const id = h.newId('thr');
      insert(h.store, 'threads', [
        {
          ...{ id, bot: 'main', space, title, session_no: 1, taint_sources: '[]' },
          ...{ labels: JSON.stringify(o.labels ?? NO_LABELS), private_to: o.privateTo ?? null },
          ...{ forked_from: o.from?.[0] ?? null, forked_message: o.from?.[1] ?? null },
          created_at: h.clock.now() + ++n,
        },
      ]);
      return id;
    },
    async say(threadId: string, text: string, file?: { name: string; data: Buffer; labels?: Labels }) {
      const blocks: MessageBlock[] = typed(text);
      if (file !== undefined) {
        const mediaType = file.name.endsWith('.png') ? 'image/png' : 'text/plain';
        const { sha256, size } = await h.blobs.put(new Blob([new Uint8Array(file.data)]).stream(), {
          ...{ mediaType, origin: 'owner', labels: file.labels ?? NO_LABELS, maxBytes: 1e6 },
        });
        blocks.push({
          type: 'attachment',
          blob: sha256,
          name: file.name,
          mediaType,
          size,
          inputKind: 'attached',
        });
      }
      h.store.tx((tx) =>
        tx.acceptOwnerMessage({ threadId, clientOpId: `op-${++n}`, deviceId: DEVICE, blocks }),
      );
      const last = h.store.readTx((r) => r.prepare('SELECT id FROM messages ORDER BY n DESC LIMIT 1').get());
      return String(last?.['id']);
    },
    answer(chat: string, blocks: MessageBlock[]) {
      const id = h.newId('msg');
      insert(h.store, 'messages', [
        {
          ...{ id, thread_id: chat, role: 'bot', source: 'bot', blocks: JSON.stringify(blocks) },
          ...{ origin: 'agent', created_at: h.clock.now() },
        },
      ]);
      return id;
    },
    fact(o: FactRow) {
      const id = h.newId('fct');
      const space = o.space ?? null;
      insert(h.store, 'facts', [
        {
          ...{ id, kind: 'fact', scope: space === null ? 'owner' : `space:${space}`, space },
          ...{ subject: o.subject ?? 'owner', predicate: o.predicate ?? `thing_${++n}`, value: o.value },
          ...{ valid_from: h.clock.now(), origin: 'owner', labels: JSON.stringify(o.labels ?? NO_LABELS) },
          ...{ sensitivity: 'normal', known_by: 'rule', unsure: 0, source_msg: o.from ?? null },
          ...{ confidence: 1, search_terms: '', created_at: h.clock.now() },
        },
      ]);
      return id;
    },
    forget(...refs: string[]) {
      h.store.tx((tx) =>
        putTombstone(tx, {
          ...{ id: h.newId('tmb'), kind: 'fact', match: matchOf(tx, refs), reason: 'asked' },
          ...{ mode: 'suppress', at: h.clock.now() },
        }),
      );
    },
    async make(space: string, o: { to: string; recipients: string[]; device?: string }) {
      const database = join(outside, `copy-${++n}.db`);
      await h.store.snapshotInto(database);
      cleanCopy(database);
      try {
        return await makeExport({
          ...{ database, root: h.dir.root, space, device: o.device ?? DEVICE },
          works: h.store.readTx((r) => worksOf(r, h.home.view(r))),
          ...{ to: o.to, recipients: o.recipients, at: h.clock.now() },
        });
      } finally {
        rmSync(database, { force: true });
      }
    },
    async export(space: string, device?: string) {
      const key = await newExportKey();
      const [file, folder] = [join(outside, `${++n}.tar.age`), join(outside, `opened-${n}`)];
      const made = await lab.make(space, {
        ...{ to: file, recipients: [key.recipient] },
        ...(device === undefined ? {} : { device }),
      });
      await openExport({ file, key: key.text, folder, mark: () => Promise.resolve() });
      return { made, files: filesIn(folder) };
    },
  });
  await h.edit({ path: 'spaces/work/notes/plan.md', text: 'the plan of work\n' });
  return lab;
}

/** The file under this name says something else, and has the same size. */
export function spoil(lab: ExportLab, sha256: string): void {
  const path = join(lab.dir.blobs, sha256);
  const data = readFileSync(path);
  data[0] = (data[0] ?? 0) ^ 1;
  // It may be write-protected, so it is made anew.
  rmSync(path, { force: true });
  writeFileSync(path, data, { mode: 0o600 });
}
