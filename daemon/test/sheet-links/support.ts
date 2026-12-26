import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { FolderPlace, Looked } from '../../src/documents/files.ts';
import { DocFault } from '../../src/documents/limits.ts';
import type { WholeCell, WholeTable } from '../../src/documents/query/whole.ts';
import type { Whole } from '../../src/documents/reader.ts';
import { jobs } from '../../src/engine/registry.ts';
import { type OnDisowned, noticeActs } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { DaemonModule, PortMap } from '../../src/host.ts';
import { type Link, linkOf } from '../../src/sheet-links/link.ts';
import { sheetLinksModule } from '../../src/sheet-links/module.ts';
import type { Values } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { type TrackerLab, trackerLab } from '../trackers/support/lab.ts';

/** A cell of an invented sheet. `undefined` stands for one that nobody can read, as a formula with an error. */
export type Cell = string | number | null | undefined;
export const PLACE: FolderPlace = { folderId: `fld_${'0'.repeat(26)}`, relPath: 'lists/pipeline.csv' };
const OF_FOLDER: Labels = {
  ...{ ...NO_LABELS, private: true, untrusted: true, ownFiles: true, spaces: ['work'] },
  privateSources: [`folder:${PLACE.folderId}`],
};

const cellOf = (v: Cell): WholeCell =>
  v === undefined
    ? { value: '#REF!', shown: '#REF!', status: 'error' }
    : { value: typeof v === 'number' ? { n: String(v) } : v, shown: String(v ?? ''), status: 'ok' };
/** The table that the reader makes of these lines, the names of its columns first. */
export const tableOf = ([names = [], ...lines]: readonly (readonly Cell[])[]): WholeTable => ({
  ...{ id: 'Sheet1!A1:Z99', columns: names.map((n) => String(n ?? '')), leftOut: 0, notes: [] },
  rows: lines.map((cells, i) => ({ line: i + 2, cells: cells.map(cellOf) })),
});

/** The file of the owner, without a disk: what stands in it, when it was written, and what is wrong with it. */
export class FakeSheet {
  lines: Cell[][] = [];
  at = 0;
  /** `busy`: an app is writing it. */
  fault: DocFault | null = null;
  gone: 'gone' | 'away' | 'closed' | null = null;
  labels: Labels = OF_FOLDER;
  place: FolderPlace | null = PLACE;
  /** How often it was read. */
  reads = 0;
  readonly #now: () => number;
  constructor(now: () => number) {
    this.#now = now;
  }
  write(lines: Cell[][]): void {
    this.lines = lines;
    this.at = this.#now();
  }
  get tag(): string {
    return sha256Hex(Buffer.from(JSON.stringify(this.lines, (_, v: unknown) => (v === undefined ? '#' : v))));
  }
  read(): Whole {
    this.reads++;
    const known = { origin: 'untrusted' as const, labels: this.labels };
    return this.fault !== null
      ? { known, fault: this.fault }
      : {
          ...{ known, tag: this.tag, table: tableOf(this.lines) },
          ...(this.place === null ? {} : { place: this.place }),
        };
  }
  look(): Looked {
    const size = JSON.stringify(this.lines).length;
    return this.gone ?? { real: `/lists/${PLACE.relPath}`, size, writtenAt: this.at };
  }
}
export const busy = (): DocFault => new DocFault('conflict', 'the file is being written');
export const locked = (): DocFault => new DocFault('unsupported', 'the file has a password');

const documents = (sheet: () => FakeSheet): DaemonModule => ({
  ...{ name: 'documents', core: false, requires: [] },
  wire(h) {
    h.provide('workbooks', {
      ask: () => Promise.reject(new Error('no test asks')),
      rows: () => Promise.resolve(sheet().read()),
      look: () => sheet().look(),
      rowsAt: () => Promise.resolve(sheet().read()),
    });
  },
});

/** Stands for the list of devices, and tells who listens that some were never the owner's. */
const devices = (heard: OnDisowned[]): DaemonModule => ({
  ...{ name: 'devices', core: false, requires: [] },
  wire(h) {
    h.provide('devices', {
      onDisowned: (fn: OnDisowned) => void heard.push(fn),
      ...{ onRevoked: () => undefined, onVouched: () => undefined, retell: () => [] },
    } as unknown as PortMap['devices']);
    // What the bots take back looks at the automations that are held.
    h.provide('holds', { add: () => undefined, nameOf: () => null } as unknown as PortMap['holds']);
  },
});

export interface SheetLab extends TrackerLab {
  sheet: FakeSheet;
  /** The chat in which the owner has asked for the list. */
  talk: string;
  /** The list comes in, and the tracker follows it. */
  followed(lines: Cell[][]): Promise<void>;
  /** The owner writes the file, and the next look finds it. */
  steps(lines?: Cell[][]): Promise<void>;
  look(): Promise<void>;
  link(): Link | null;
  /** The rows that are there, by their first key. */
  now(): Record<string, Values>;
  /** The open notices with this code. */
  notices(code: string): { id: string; text: string; actions: string[] }[];
  taps(id: string, action: 'undo' | 'follow' | 'unfollow' | 'use_now'): Promise<void>;
  /** The owner says that a device was never theirs. What is told of it. */
  disowns(d: { devices?: string[]; runs?: string[] }): string[];
  /** Somebody else than the sheet writes in a row. */
  hand(firm: string, values: Values): Promise<void>;
}

export const HEAD = ['Company', 'Contact', 'Stage', 'Next step'];
const MINUTE = 60_000;

/** `text`: the tracker, when it is another one. In the usual one `stage` is protected. */
export async function sheetLab(t: TestContext, text?: string): Promise<SheetLab> {
  let sheet: FakeSheet | null = null;
  const heard: OnDisowned[] = [];
  const its = (): FakeSheet => sheet ?? assert.fail('there is no sheet yet');
  const x = (await trackerLab(t, {
    modules: [documents(its), devices(heard), sheetLinksModule()],
  })) as SheetLab;
  sheet = new FakeSheet(() => x.clock.now());
  x.sheet = sheet;
  const isReady = async (): Promise<void> => {
    for (const part of ['documents', 'sheet-links']) assert.equal(await x.h.need(part), 'ready', part);
  };
  await isReady();
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
  };
  x.tracker('pipeline', text);
  x.talk = x.chat();
  x.look = async () => {
    // The time of day alone moves, so that no timer of the engine looks as well.
    x.clock.set(MINUTE);
    await (jobs.get('sheet-links.look') ?? assert.fail('nobody looks')).fn();
  };
  x.steps = async (lines) => {
    if (lines !== undefined) its().write(lines);
    await x.look();
  };
  x.followed = async (lines) => {
    its().write(lines);
    await x.tell(x.talk, 'Put this list into the pipeline and keep it in step.');
    await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
    await x.use(x.talk, 'link', { collection: 'pipeline' });
    await x.look();
    assert.equal(x.link()?.state, 'on');
  };
  x.link = () => x.store.readTx((r) => linkOf(r, 'work', 'pipeline'));
  x.now = () =>
    Object.fromEntries(
      x
        .records()
        .filter((r) => r.deletedAt === null)
        .map(({ data }) => [data['firm'] as string, data]),
    );
  x.notices = (code) =>
    x
      .openCards('notice')
      .filter((c) => c.body['code'] === code)
      .map(({ id, body }) => ({ id, text: body['text'] as string, actions: body['actions'] as string[] }));
  x.taps = async (id, action) => {
    x.tx((tx) => {
      const card = visibleCard(tx, id, DEVICE);
      if (card.kind !== 'notice') assert.fail('it is no notice');
      const became = noticeActs
        .get(card.body.code)
        ?.act(tx, card, action, { deviceId: DEVICE, kind: 'mac', epoch: 1 });
      if (became !== 'stays') tx.updateCard(id, { state: 'resolved', resolvedBy: DEVICE });
    });
    await x.wait(1);
  };
  x.disowns = ({ devices: gone = [], runs = [] }) =>
    x.tx((tx) => heard.flatMap((fn) => fn(tx, { devices: gone, runs, by: DEVICE, deeds: [] })));
  x.hand = async (firm, values) => {
    const row = x.records().find((r) => r.deletedAt === null && r.data['firm'] === firm);
    assert.ok(row, firm);
    await x.edit({ type: 'upsert', recordId: row.id, rev: row.rev, values });
  };
  return x;
}
