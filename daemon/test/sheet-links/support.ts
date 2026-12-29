import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, Labels, NoticeAction } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { FolderPlace, Looked } from '../../src/documents/files.ts';
import { DocFault } from '../../src/documents/limits.ts';
import type { WholeCell, WholeTable } from '../../src/documents/query/whole.ts';
import type { Whole } from '../../src/documents/reader.ts';
import { type OnDisowned, noticeActs } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { DaemonModule, PortMap } from '../../src/host.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import type { OwnJobs } from '../../src/scheduler/own-jobs.ts';
import { type JobInput, jobOf } from '../../src/scheduler/registries.ts';
import { sourceOf } from '../../src/scheduler/triggers/port.ts';
import { type Link, linkOf } from '../../src/sheet-links/link.ts';
import { FOLLOW, SOURCE } from '../../src/sheet-links/starts.ts';
import { sheetLinksModule } from '../../src/sheet-links/module.ts';
import type { Values } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { XinuError } from '../../src/errors.ts';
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
      rowsOnline: () => Promise.reject(new Error('this sheet is in a folder')),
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

/** The automations of the links, without a scheduler. They outlive the daemon, as the rows of the real ones do. */
export class FakeJobs implements Pick<OwnJobs, 'begin' | 'end' | 'why' | 'slugs'> {
  readonly made = new Map<string, { a: Automation; state: Json | null }>();
  /** Why each of them stands still. */
  readonly stopped = new Map<string, string>();
  /** What `begin` was asked, one after the other. */
  readonly begun: { isAsked: boolean; bot?: string; threadId?: string }[] = [];
  fails: XinuError | null = null;
  /** The start is cut at the nth of them. */
  cutsAt = 0;

  begin(...[t, runner, params, o]: Parameters<OwnJobs['begin']>): void {
    this.begun.push(o);
    if (this.fails !== null) throw this.fails;
    if (this.cutsAt > 0 && --this.cutsAt === 0) throw new Error('cut');
    const a = jobOf(runner).made?.(t, params) ?? assert.fail('nobody has asked for it');
    if (this.made.has(a.slug) && !(o.isAsked && this.stopped.has(a.slug))) return;
    this.stopped.delete(a.slug);
    this.made.set(a.slug, { a, state: null });
  }
  end(_: unknown, slug: string): void {
    this.made.delete(slug);
    this.stopped.delete(slug);
  }
  why(_: unknown, slug: string): string | null {
    return this.made.has(slug) ? (this.stopped.get(slug) ?? null) : 'Its automation is not there.';
  }
  slugs(): string[] {
    return [...this.made.keys()];
  }
}
/** Stand for the parts that start work by themselves. */
const starters = (own: FakeJobs): DaemonModule[] => [
  {
    ...{ name: 'scheduler', core: false, requires: [] },
    wire: (h) => h.provide('ownJobs', own as Partial<OwnJobs> as OwnJobs),
  },
  { name: 'triggers', core: false, requires: [], wire: () => undefined },
];

export interface SheetLab extends TrackerLab {
  own: FakeJobs;
  sheet: FakeSheet;
  /** The chat in which the owner has asked for the list. */
  talk: string;
  /** The list comes in, and the tracker follows it. */
  followed(lines: Cell[][]): Promise<void>;
  /** The owner writes the file, and the next look finds it. */
  steps(lines?: Cell[][]): Promise<void>;
  /** A minute later, or so much later. */
  look(ms?: number): Promise<void>;
  link(): Link | null;
  /** The rows that are there, by their first key. */
  now(): Record<string, Values>;
  /** The open notices with this code. */
  notices(code: string): { id: string; text: string; actions: string[] }[];
  taps(id: string, action: Exclude<NoticeAction, 'ack' | 'keep' | 'open'>): Promise<void>;
  /** The owner says that a device was never theirs. What is told of it. */
  disowns(d: { devices?: string[]; runs?: string[] }): string[];
  /** Somebody else than the sheet writes in a row. */
  hand(firm: string, values: Values): Promise<void>;
}

/** The system tells nothing of a folder that is not on a disk. */
const quiet = (): { close(): void } => ({ close: () => undefined });
export const HEAD = ['Company', 'Contact', 'Stage', 'Next step'];
const MINUTE = 60_000;

/** Something has changed in the automations, as the scheduler tells it. */
export async function told(x: SheetLab): Promise<void> {
  x.tx((t) =>
    t.append({
      type: 'bot.changed',
      payload: { bot: 'primary', path: 'bots/primary/bot.yaml', commit: '0'.repeat(40) },
    }),
  );
  await x.wait(1);
}

/**
 * `text`: the tracker, when it is another one. In the usual one `stage` is protected. `reads`: what reads sheets in the
 * place of the invented one, as the part `documents` and whatever that needs.
 */
export async function sheetLab(
  t: TestContext,
  text?: string,
  o: { reads?: DaemonModule[] } = {},
): Promise<SheetLab> {
  let sheet: FakeSheet | null = null;
  const heard: OnDisowned[] = [];
  const own = new FakeJobs();
  const its = (): FakeSheet => sheet ?? assert.fail('there is no sheet yet');
  const x = (await trackerLab(t, {
    modules: [
      ...(o.reads ?? [documents(its)]),
      ...[devices(heard), ...starters(own), sheetLinksModule({ watchFolder: quiet })],
    ],
  })) as SheetLab;
  x.own = own;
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
  x.look = async (ms = MINUTE) => {
    // The time of day alone moves, so that no timer of the engine looks as well.
    x.clock.set(ms);
    // As the watcher and the scheduler do it: the source says whether there is news, and the job runs for it.
    for (const [slug, now] of own.made) {
      const { a } = now;
      if (a.trigger.kind !== 'event_source' || own.stopped.has(slug)) continue;
      const w = { bot: 'primary', slug, member: 0, trigger: a.trigger, space: a.delivery.space, a };
      const { signal } = new AbortController();
      const { firings, state } = await sourceOf(`registered:${SOURCE}`).poll(w, now.state, signal);
      now.state = state;
      if (firings.length > 0) await jobOf(FOLLOW).run({} as unknown as JobInput, a.job?.params ?? {}, signal);
    }
  };
  x.steps = async (lines) => {
    if (lines !== undefined) its().write(lines);
    await x.look();
  };
  x.followed = async (lines) => {
    its().write(lines);
    await x.tell(x.talk, 'Put this list into the pipeline and keep it in step.');
    await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
    await x.use(x.talk, 'link', {
      collection: 'pipeline',
      said: 'Put this list into the pipeline and keep it in step.',
    });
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
