import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { documentsModule } from '../../../src/documents/module.ts';
import { Package } from '../../../src/documents/package.ts';
import type { Host } from '../../../src/host.ts';
import { sha256 } from '../../../src/tools/files/hash.ts';
import type { VolumeReader } from '../../../src/tools/files/local-volume.ts';
import type { Publication } from '../../../src/tools/files/safe-write.ts';
import type { Called } from '../../../src/tools/types.ts';
import { said, words } from '../../support/core-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { hostOfFiles } from '../../support/mac-disk.ts';
import { type Papers, papers } from '../../support/papers.ts';
import { swapFiles } from '../../support/swap-files.ts';
import { oneSheet } from '../../fixtures/workbooks/book.ts';
import { PlainRunner } from './runner.ts';

/** Two prices and their sum. */
export const PRICES = oneSheet([
  ['Item', 'Price'],
  ['Tea', 4],
  ['Bread', 6],
  ['Total', { v: 10, f: 'SUM(B2:B3)' }],
]);
/** Tea costs 5 now. */
export const DEARER = {
  changes: [{ op: 'set' as const, sheet: 'Data', cells: [{ ref: 'B2', value: { n: '5' } }] }],
};

/** Whether these bytes hold that edit: the new price, and no old sum. */
export async function isDearer(bytes: Buffer): Promise<boolean> {
  const p = await Package.open(bytes);
  const name = p.names.find((n) => n.endsWith('/sheet1.xml')) ?? assert.fail('no sheet');
  const text = Buffer.concat(await Array.fromAsync(p.stream(name))).toString();
  return text.includes('<v>5</v>') && !text.includes('<v>10</v>');
}

export interface Edits extends Papers {
  runner: PlainRunner;
  /** Reads the file as a bot does before it changes it, and gives its digest. */
  read(w: AtWork, path: string, tool?: 'sheet' | 'doc'): Promise<string>;
  /** Reads a workbook and changes it. */
  edit(w: AtWork, path: string, more?: JsonObject): Promise<Called>;
  /** The rows of `doc_edits`. */
  edits(): Record<string, unknown>[];
  /** What lies in the folder of the owner. */
  names(): string[];
  bytes(name: string): Buffer;
}
/** What happens on the Mac at a moment of an edit. */
export interface Meanwhile {
  /** Before Xinu Host exchanges the two files, and right after. */
  before?: (p: Publication) => void;
  after?: (p: Publication) => void;
  /** In the two seconds before the second look. */
  paused?: () => void;
}

/** One folder that is open for writing, the tools for documents, and other programs that save at the worst moment. */
export async function editTools(
  t: TestContext,
  o: {
    meanwhile?: Meanwhile;
    place?: () => HelperPlace;
    volumes?: VolumeReader;
    workbooksChecked?: boolean;
    wire?: (h: Host) => void;
  } = {},
): Promise<Edits> {
  const { meanwhile = {}, workbooksChecked = true } = o;
  const runner = new PlainRunner();
  let isOut = false;
  const x = await papers(t, {
    canary: () => Promise.resolve([]),
    ...(o.volumes === undefined ? {} : { volumes: o.volumes }),
    ...(o.wire === undefined ? {} : { wire: o.wire }),
    helper: hostOfFiles({
      'system.file_publish': (p: Publication) => {
        meanwhile.before?.(p);
        swapFiles(p);
        isOut = p.replaces;
        meanwhile.after?.(p);
        return { ok: true };
      },
      ...(o.place === undefined ? {} : { 'system.file_place': o.place }),
    }),
    more: (folder) => [documentsModule({ folder, sandbox: runner, workbooksChecked })],
  });
  // The pause before the second look passes at once. What other programs do in it is done first.
  const { clock } = x.p;
  const setTimer = clock.setTimer.bind(clock);
  t.mock.method(clock, 'setTimer', (ms: number, fn: () => void) => {
    if (ms !== 2_000 || !isOut) return setTimer(ms, fn);
    isOut = false;
    meanwhile.paused?.();
    setImmediate(fn);
    return { cancel: () => undefined };
  });
  const read: Edits['read'] = async (w, path, tool = 'sheet') => {
    const op = tool === 'sheet' ? 'describe' : 'read';
    const answer = said(await x.call(w, tool, { op, source: { path } }));
    const tag = tool === 'sheet' ? (answer['file'] as JsonObject)['tag'] : answer['tag'];
    return typeof tag === 'string' ? tag : assert.fail('no tag');
  };
  return Object.assign(x, {
    ...{ runner, read },
    edit: async (w: AtWork, path: string, more: JsonObject = DEARER) => {
      const baseTag = await read(w, path);
      return x.call(w, 'sheet', { op: 'edit', source: { path }, baseTag, ...more });
    },
    edits: () => x.p.read((r) => r.prepare('SELECT * FROM doc_edits ORDER BY created_at, id').all()),
    names: () => readdirSync(x.path('')).sort(),
    bytes: (name: string) => readFileSync(x.path(name)),
  });
}
type HelperPlace = { shared: boolean; othersRead: boolean; copiedBy?: string };

export const digest = (b: Uint8Array): string => sha256(b);
/** The answer of an edit that was made. */
export const made = (c: Called): JsonObject => {
  assert.equal(c.isError, false, words(c));
  assert.equal(c.wait, undefined, 'nobody was asked');
  return said(c);
};
