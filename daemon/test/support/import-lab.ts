import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ImportAnswer, ImportKept, ImportList, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { importerModule } from '../../src/bots/import/module.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { OldEntry } from '../../src/memory/imported.ts';
import { until } from './model-lab.ts';
import type { Row } from './old-assistant.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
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
  await until('the import ends', () => row()?.['state'] !== 'reading');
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
/** Those that the owner would keep with the one tap. */
export const ticked = (l: ImportList): string[] => l.known.filter((k) => k.ticked).map((k) => k.proposalId);
