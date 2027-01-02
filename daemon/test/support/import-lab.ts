import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ImportAnswer, ImportKept, ImportList, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { importerModule } from '../../src/bots/import/module.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { OldEntry } from '../../src/memory/imported.ts';
import { until } from './model-lab.ts';
import { CHAT_KEY, type Row } from './old-assistant.ts';
import { Refused } from './scripted-client.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type FakeTool, factsOf, fakeTool, words } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export interface ImportLab {
  d: WholeDaemon;
  /** Hands something over on the phone and waits for the end of it. */
  bring(input: JsonObject): Promise<ImportAnswer & { report: ImportReport & JsonObject }>;
  /** The first page of the list, or all pages in one. */
  list(id: string): Promise<ImportList>;
  keep(id: string, proposalIds: string[]): Promise<ImportKept>;
  /** The one tap with the line of the conversations ticked. Waits for the end of the import that keeps them. */
  keepChats(id: string, proposalIds?: string[]): ReturnType<ImportLab['bring']>;
  /** The owner's yes to one thing. `signed`: with the approval key. */
  accept(proposalId: string, more?: JsonObject & { signed?: true }): Promise<JsonObject>;
  reject(proposalId: string): Promise<JsonObject>;
  /** Sends a file of the phone. Gives its digest. */
  upload(bytes: Uint8Array): Promise<string>;
  /** Something that the owner had said before, as memory reads it. */
  knew(text: string, more?: Partial<OldEntry> & { everywhere?: true }): Promise<string>;
  person(p: { name: string; handles: string[]; space?: string }): string;
  /** The proposals that wait, as `kind target`. */
  waiting(): string[];
  count(sql: string, ...params: (string | number)[]): number;
}

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** The whole daemon with a phone. Nothing is asked of a model unless `answers` is there. */
export async function importStart(
  t: TestContext,
  o: Parameters<typeof wholeDaemon>[2] & {
    answers?: (seen: Seen) => Turn | undefined;
    /** Called before each file; what it gives is what is free on the disk. */
    free?: () => number;
  } = {},
): Promise<ImportLab> {
  const { answers = () => says('Fine.'), free, ...more } = o;
  const d = await wholeDaemon(t, answers, {
    importer: true,
    spaces: ['personal', 'work'],
    ...more,
    ...(free === undefined
      ? {}
      : {
          swap: (m, root) =>
            m.name === 'importer' ? importerModule({ dir: dataDir(root), version: () => '1.0.0', free }) : m,
        }),
  });
  return await labOn(d);
}

/** The same on a daemon that is there already, as after a restore: its phone is paired and the owner has let it go on. */
export async function labOn(d: WholeDaemon): Promise<ImportLab> {
  for (const name of ['bots', 'memory', 'voices', 'importer'])
    assert.equal(await d.host.need(name), 'ready', `${name}: ${d.lines.slice(-8).join('')}`);
  const rows = d.rows.bind(d);
  const lab: ImportLab = {
    d,
    async bring(input) {
      const asked = await d.phone.change('POST', '/imports', {
        kind: 'folder',
        input: { space: 'work', ...input },
      });
      return await ended(d, asked['importId'] as string);
    },
    async list(id) {
      const all = (await d.phone.call('GET', `/imports/${id}/list`)) as unknown as ImportList;
      for (let { next } = all; next !== undefined;) {
        const page = (await d.phone.call(
          'GET',
          `/imports/${id}/list?after=${next}`,
        )) as unknown as ImportList;
        assert.deepEqual([page.bots, page.tasks, page.routines, page.people], [[], [], [], []]);
        all.known.push(...page.known);
        ({ next } = page);
      }
      return all;
    },
    keep: async (id, proposalIds) =>
      (await d.phone.change('POST', `/imports/${id}/keep`, { proposalIds })) as unknown as ImportKept,
    async keepChats(id, proposalIds = []) {
      const { importId } = await d.phone.change('POST', `/imports/${id}/keep`, {
        proposalIds,
        conversations: true,
      });
      return await ended(d, importId as string);
    },
    async accept(id, { signed, ...body } = {}) {
      const [row] = rows('SELECT diff FROM proposals WHERE id = ?', id);
      const authority = d.phone.own({
        ...{ kind: 'proposal', proposalId: id, diffDigest: sha256Hex(String(row?.['diff'])) },
        confirmReplace: false,
      });
      return d.phone.change('POST', `/proposals/${id}/resolve`, {
        ...{ decision: 'accept', ...body },
        ...(signed === true ? { authority: authority as unknown as JsonObject } : {}),
      });
    },
    reject: (id) => d.phone.change('POST', `/proposals/${id}/resolve`, { decision: 'reject' }),
    async upload(bytes) {
      const { status } = await d.phone.raw('POST', '/blobs', bytes, {
        headers: { 'content-type': 'application/zip' },
      });
      assert.ok(status < 300, `the upload: ${status}`);
      return sha256Hex(bytes);
    },
    async knew(text, { everywhere, ...about } = {}) {
      const fact = d.host.port('oldMemory').read({
        ...{ text, space: 'work', bot: 'primary', at: d.host.clock.now(), source: 'test' },
        labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
        ...about,
      });
      const place = everywhere === true ? { scope: 'owner', space: null } : {};
      const { status, id } = await d.host.port('memoryService').write({ ...fact, ...place, origin: 'owner' });
      assert.equal(status, 'applied', text);
      return id;
    },
    person({ name, handles, space = 'work' }) {
      const id = `ent_01JZ${String(++people).padStart(22, '0')}`;
      d.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
             VALUES (?, ?, 'person', ?, ?, 0, 'owner', '{}', ?)`,
          )
          .run([id, space, name, JSON.stringify(handles), d.host.clock.now()]),
      );
      return id;
    },
    waiting: () =>
      rows("SELECT kind, target FROM proposals WHERE state = 'open' ORDER BY kind, target, diff").map(
        (p) => `${String(p['kind'])} ${String(p['target'])}`,
      ),
    count: (sql, ...params) => Number(Object.values(rows(sql, ...params)[0] ?? {})[0] ?? 0),
  };
  return lab;
}
let people = 0;

export async function ended(d: WholeDaemon, id: string): ReturnType<ImportLab['bring']> {
  const row = (): Record<string, unknown> | undefined =>
    d.rows('SELECT state FROM imports WHERE id = ?', id)[0];
  await until('the import ends', () => row()?.['state'] !== 'reading', 60_000);
  return (await d.phone.call('GET', `/imports/${id}`)) as unknown as Awaited<ReturnType<ImportLab['bring']>>;
}

/** The items of a report as the rows of `EXPECTED`, in one order. */
export const rowsOf = ({ items }: ImportReport): string[] =>
  items.map((i) => rowText([i.source, i.part ?? '', i.outcome, i.reason ?? i.as ?? ''])).sort();
export const rowText = (r: Row): string => r.join(' | ');
/** The files of the daemon in which these words stand: its database, what is not yet in it, its blobs and its log. */
export function isKept(x: ImportLab, words: string): string[] {
  const places: string[] = [];
  const bytes = Buffer.from(words);
  const walk = (at: string): void => {
    for (const name of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, name.name);
      if (name.isDirectory()) walk(path);
      else if (name.isFile() && readFileSync(path).includes(bytes)) places.push(path.slice(x.d.root.length));
    }
  };
  walk(x.d.root);
  return places;
}
/** Takes something away as the owner does, on the phone, and waits until it is gone. */
export async function purge(x: ImportLab, ...refs: string[]): Promise<void> {
  const authority = x.d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  const { tombstoneId } = await x.d.phone.change('POST', '/memory/purge', { refs, authority });
  const done = "SELECT count(*) FROM memory_audit WHERE op = 'purge_done' AND target = ?";
  await until('the purge', () => x.count(done, tombstoneId as string) === 1);
}
/** Does a purge once more out of the ledger, as after a restore: these keys, and the span of messages that went. */
export async function replay(x: ImportLab, ref: string, keys: string[], span = '0-'): Promise<void> {
  const line: PurgeEntry = {
    v: 1,
    kind: 'purge',
    tombstoneId: 'tmb_01JZ0000000000000000000001',
    at: x.d.host.clock.now(),
    refs: [ref],
    digests: [`imported_chats:${keys.map(shortOf).sort().join('')}:${span}`],
    gitObjects: [],
    keepOldSets: false,
  };
  await x.d.host.port('revocationLedger').append(line);
  await x.d.host.port('purger').reapply(line);
  assert.equal(x.count('SELECT count(*) FROM imported_chats_gone'), keys.length);
}
/** A conversation of so many short messages, in the form of a file of `sessions/`. */
export const talkOf = (count: number, words = 'the log'): string =>
  Array.from({ length: count }, (_, n) =>
    JSON.stringify({ role: n % 2 === 0 ? 'user' : 'assistant', content: `Line ${n} of ${words}.` }),
  ).join('\n');
/** How many messages of it are here with their words. */
export const linesOf = (x: ImportLab, words = 'the log'): number =>
  x.count('SELECT count(*) FROM imported_chats WHERE text LIKE ?', `Line % of ${words}.`);
/** The same folder or archive once more, and the one tap when its list offers conversations. */
export async function bringAgain(x: ImportLab, input: JsonObject): Promise<void> {
  const { id } = await x.bring(input);
  if ((await x.list(id)).conversations?.state === 'open') await x.keepChats(id);
}
/** The first time that the message at this place of a conversation is written, something goes wrong. */
export function breaksAt(t: TestContext, x: ImportLab, position: number): void {
  const indexer = x.d.host.port('indexer');
  const put = indexer.put.bind(indexer);
  let isBroken = true;
  t.mock.method(indexer, 'put', (...[tx, all]: Parameters<typeof put>) => {
    if (isBroken && all.some(({ source }) => source.id.endsWith(`.${position}`))) {
      isBroken = false;
      throw new Error('a fault that is there once');
    }
    put(tx, all);
  });
}
/**
 * Does something as soon as the first messages of a conversation are written, or the one at this place, while the others
 * still come. It is given the conversation, as the owner names it.
 */
export function midway<T>(
  t: TestContext,
  x: ImportLab,
  what: (chat: string) => Promise<T>,
  position?: number,
): Promise<T> {
  const indexer = x.d.host.port('indexer');
  const put = indexer.put.bind(indexer);
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  let hasBegun = false;
  t.mock.method(indexer, 'put', (...[tx, all]: Parameters<typeof put>) => {
    put(tx, all);
    const isThere = position === undefined || all.some((e) => e.source.id.endsWith(`.${position}`));
    if (hasBegun || !isThere) return;
    hasBegun = true;
    const chat = String(all[0]?.source.id).replace(/\.\d+$/, '');
    // After this transaction.
    setImmediate(() => void what(chat).then(resolve, reject));
  });
  return promise;
}
/** So many messages, with a key in one that is written with the second step. */
export const WITH_KEY = talkOf(900).replace('Line 600 of', `Line 600 with ${CHAT_KEY} of`);
/**
 * The vault takes the key only when this is through, so the import stands still for as long: its first messages are
 * written and the others are not. It is given the import and the conversation.
 */
export function atTheKey(
  t: TestContext,
  x: ImportLab,
  what: (by: string, chat: string) => Promise<void>,
): Promise<void> {
  const vault = x.d.host.port('fileWords');
  const take = vault.take.bind(vault);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let hasBegun = false;
  t.mock.method(vault, 'take', async (...all: Parameters<typeof take>) => {
    if (!hasBegun) {
      hasBegun = true;
      await Promise.try(async () => {
        assert.equal(linesOf(x), 400);
        const [row] = x.d.rows('SELECT DISTINCT import_id, chat FROM imported_chats');
        await what(String(row?.['import_id']), `och:${String(row?.['chat'])}`);
      }).then(resolve, reject);
    }
    return await take(...all);
  });
  return promise;
}
/** The import that keeps the conversations of this folder now. */
export async function begun(x: ImportLab, input: JsonObject): Promise<{ id: string; list: string }> {
  const { id: list } = await x.bring(input);
  const { importId } = await x.d.phone.change('POST', `/imports/${list}/keep`, {
    ...{ proposalIds: [], conversations: true },
  });
  return { id: importId as string, list };
}
/** A tool that writes to somebody else, which nobody lets a bot do because of something that it has read. */
export const postTool = (): FakeTool =>
  fakeTool(
    'post',
    { send: { effect: 'external_effect', does: () => Promise.resolve(words('It is sent.')) } },
    {
      facts: () => {
        const target = { app: 'com.example.chat', recipients: ['sam'] };
        return Promise.resolve(
          factsOf({ risks: ['desktop_commit'], target, payload: Buffer.from('a payload') }),
        );
      },
    },
  );
/** An answer of the daemon that says no, for this reason. */
export const conflict = (reason: string) => (e: unknown) =>
  e instanceof Refused && e.code === 'conflict' && JSON.stringify(e.answer.body).includes(`"${reason}"`);
/** Whether an archive that was sent is still there: its row, and its file. */
export const hasArchive = (x: ImportLab, sha256: string): [row: number, file: boolean] => [
  x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', sha256),
  existsSync(join(x.d.root, 'blobs', sha256)),
];
/** Those that the owner would keep with the one tap. */
export const ticked = (l: ImportList): string[] => l.known.filter((k) => k.ticked).map((k) => k.proposalId);
