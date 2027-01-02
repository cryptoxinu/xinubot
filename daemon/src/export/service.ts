import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ExportLocks, ExportPreview, ExportState } from '@xinu/proto';
import { reasonOf, trouble } from '../backup/destination.ts';
import { exportPubOf } from '../backup/known.ts';
import type { Aside, BackupRunner } from '../backup/service.ts';
import { SPACE_NAMES, isSpace } from '../bots/names.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { DataDir } from '../store/datadir.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import type { Works } from './notes.ts';
import {
  type ExportRow,
  type Why,
  addExport,
  endExport,
  exportById,
  exportsOf,
  forgottenMark,
  nowMaking,
  nowReady,
  openExportIn,
  stateOf,
  waitAgain,
} from './rows.ts';

FAULT: defineFaultPoints('export', ['before_export_made', 'after_export_made', 'after_export_ready']);

/** So long the signature covers it, however often it has to be made (E7, E9 and E11). */
const LASTS_MS = 24 * 60 * 60 * 1000;
/** What was written is thrown away so many times at most. */
const TRIES = 3;
/** With years of data a look can take longer than a device waits for an answer. It asks again and gets this one. */
const LOOK_LASTS_MS = 60_000;

export interface ExportParts {
  clock: Clock;
  log: Logger;
  newId: NewId;
  dir: DataDir;
  store: () => Store;
  runner: () => Pick<BackupRunner, 'aside'>;
  works: (r: Reader) => Works;
  /** A restore that the owner has not let go on yet. */
  waitsAfterRestore: () => boolean;
  /** The bytes that are free on the disk of the data. */
  free: () => Promise<number>;
  /** The ledger may lack a purge that only a device knows of (S2). */
  ledgerLacks: () => boolean;
}
/** The sealed file of one, for the device that signed. */
export interface ExportFile {
  path: string;
  size: number;
  sha256: string;
  /** Whether it may still go on. */
  isGood: () => boolean;
}

const none = (): never => {
  throw new XinuError('not_found', 'there is no such export');
};
/** Something was purged or forgotten since the copy was taken. */
class Stale extends Error {}

/**
 * The exports of the owner (E6 to E12): one at a time, never beside a backup, made from the same cleaned copy as a set. A
 * file lies here until the device that signed has it, for a day at most.
 */
export class Exports {
  readonly #p: ExportParts;
  #work: Promise<void> | null = null;
  #closed = false;
  /** Of the one that is made or ready: what was forgotten when its copy was taken. */
  #mark: string | null = null;
  /** Of the one that is made. */
  #now: { aside: Aside; part: string; size: number | null } | null = null;
  #timer: { cancel(): void } | null = null;
  #looks: Promise<unknown> = Promise.resolve();
  #looked: { of: string; at: number; found: Promise<ExportPreview> } | null = null;
  #attempt = 0;

  constructor(p: ExportParts) {
    this.#p = p;
  }
  get #folder(): string {
    return join(this.#p.dir.root, 'exports');
  }
  #fileOf(id: string): string {
    return join(this.#folder, `${id}.tar.age`);
  }

  // -- What a device asks for

  /** What an export of the space would hold, from a copy, as nobody else can read the database that is in use. */
  preview(space: string, device: string): Promise<ExportPreview> {
    this.#mayBegin();
    this.#checkSpace(space);
    const { clock, store } = this.#p;
    const of = `${space} ${device} ${store().readTx(exportPubOf) ?? ''}`;
    const last = this.#looked;
    if (last?.of === of && clock.now() - last.at < LOOK_LASTS_MS) return last.found;
    // One after another: each needs room for a copy.
    const found = this.#looks.then(() => this.#look(space, device));
    const look = { of, at: Infinity, found };
    this.#looked = look;
    this.#looks = found.then(
      () => (look.at = clock.now()),
      () => {
        if (this.#looked === look) this.#looked = null;
      },
    );
    return found;
  }
  async #look(space: string, device: string): Promise<ExportPreview> {
    const folder = this.#attemptFolder('look');
    const { look, short } = await this.#p.runner().aside({ folder, waits: false }, async (a) => {
      await this.#needs(statSync(this.#p.dir.database).size);
      const database = join(folder, 'db.sqlite');
      await a.copyInto(database);
      const works = this.#p.store().readTx(this.#p.works);
      const at = this.#p.clock.now();
      const from = { database, root: this.#p.dir.root, space, device, works, at };
      const look = await a.worker.do('lookAtExport', from);
      // As in #make, the archive needs room while the database copy is still here.
      return { look, short: await this.#short(look.size) };
    });
    const { counts, size, leftOut } = look;
    const recovery = this.#p.store().readTx(exportPubOf);
    return {
      ...{ ...counts, size, leftOut },
      ...(short === 0 ? {} : { short }),
      ...(recovery === null ? {} : { recovery }),
    };
  }

  /** In the transaction that uses up the signature. */
  begin(t: Tx, o: { space: string; recipients: ExportLocks }, deviceId: string): string {
    this.#mayBegin();
    this.#checkSpace(o.space);
    const recovery = exportPubOf(t) ?? undefined;
    // Another one is that of an older recovery key, and none would leave the owner without the one on their paper.
    if (o.recipients.recovery !== recovery)
      throw new XinuError('conflict', 'the recovery key is another one now', { reason: 'other_recovery' });
    if (openExportIn(t) !== null)
      throw new XinuError('conflict', 'another export is not over yet', { reason: 'export_running' });
    const id = this.#p.newId('exp');
    addExport(t, { id, space: o.space, deviceId, locks: o.recipients, at: this.#p.clock.now() });
    openOf(t).afterCommit.push(() => this.#go());
    return id;
  }

  state(r: Reader, id: string, deviceId: string): ExportState {
    return this.#told(this.#own(r, id, deviceId));
  }
  /** A device that was closed finds its own again. */
  list(r: Reader, deviceId: string): ExportState[] {
    return exportsOf(r, deviceId).map((e) => this.#told(e));
  }
  #told(e: ExportRow): ExportState {
    return stateOf(e, e.state === 'making' ? this.#done() : undefined);
  }

  /** The device has written the file, and read it back. */
  saved(t: Tx, id: string, deviceId: string, sha256: string): ExportState {
    const e = this.#own(t, id, deviceId);
    if (e.state !== 'saved') {
      if (e.state !== 'ready' || this.#mark !== forgottenMark(t))
        throw new XinuError('conflict', 'it is not ready', { reason: 'export_not_ready' });
      if (e.sha256 !== sha256)
        throw new XinuError('conflict', 'that is another file', { reason: 'other_file' });
      endExport(t, id, { state: 'saved' }, this.#p.clock.now());
      openOf(t).afterCommit.push(() => this.#remove(id));
    }
    return stateOf(this.#own(t, id, deviceId));
  }

  /** The owner does not want it any more. */
  end(t: Tx, id: string, deviceId: string): ExportState {
    const e = this.#own(t, id, deviceId);
    if (e.state === 'waiting' || e.state === 'making' || e.state === 'ready') this.#stop(t, e, 'owner');
    return stateOf(this.#own(t, id, deviceId));
  }

  file(id: string, deviceId: string): ExportFile {
    this.look();
    const { store } = this.#p;
    const { size, sha256, state } = store().readTx((r) => this.#own(r, id, deviceId));
    if (state !== 'ready' || size === null || sha256 === null)
      throw new XinuError('conflict', 'it is not ready', { reason: 'export_not_ready' });
    return {
      ...{ path: this.#fileOf(id), size, sha256 },
      isGood: () =>
        store().readTx((r) => {
          const now = exportById(r, id);
          return (
            now?.sha256 === sha256 &&
            now.state !== 'stopped' &&
            now.state !== 'failed' &&
            isPaired(r, deviceId)
          );
        }),
    };
  }

  /** Nobody but the device that signed is told of it. */
  #own(r: Reader, id: string, deviceId: string): ExportRow {
    const e = exportById(r, id);
    return e === null || e.deviceId !== deviceId ? none() : e;
  }
  #checkSpace(space: string): void {
    if (!isSpace(space))
      throw new XinuError('invalid_argument', 'there is no such space', { field: 'space' });
  }
  #mayBegin(): void {
    if (this.#p.waitsAfterRestore())
      throw new XinuError('conflict', 'this Mac came back from a backup, and the owner has not resumed yet', {
        reason: 'restore',
      });
    if (this.#p.ledgerLacks())
      throw new XinuError('conflict', 'a paired device may know of something that was removed', {
        reason: 'ledger_missing',
      });
  }

  // -- At a start and a stop

  /** What lies here at a start is half or was for a process that is gone. What was under way begins again (E9). */
  start(): void {
    rmSync(this.#folder, { recursive: true, force: true });
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const { store } = this.#p;
    store().onCommit(() => this.look());
    store().tx((t) => {
      const open = openExportIn(t);
      if (open === null || open.state === 'waiting') return;
      // One that brings the daemon down each time must not do so for a day.
      const counts = open.state === 'making';
      if (counts && open.again >= TRIES) this.#fail(t, open, 'error');
      else waitAgain(t, open.id, counts);
    });
    this.look();
    this.#go();
  }
  async close(): Promise<void> {
    this.#closed = true;
    this.#timer?.cancel();
    this.#now?.aside.end();
    // One that waits for its turn ends with the backups, which stop after this.
    if (this.#now !== null) await this.#work;
  }
  async idle(): Promise<void> {
    await this.#work;
  }

  /** After each change here: whether the one that is open may go on (E7 and E11). */
  look(): void {
    if (this.#closed) return;
    const { store, clock } = this.#p;
    const found = store().readTx((r) => {
      const e = openExportIn(r);
      return e === null ? null : { e, isPaired: isPaired(r, e.deviceId), mark: forgottenMark(r) };
    });
    this.#timer?.cancel();
    this.#timer = null;
    if (found === null) return;
    const { e, mark } = found;
    const left = e.at + LASTS_MS - clock.now();
    if (left <= 0 || !found.isPaired) {
      store().tx((t) => this.#stop(t, e, left <= 0 ? 'expired' : 'owner'));
      return;
    }
    this.#timer = clock.setTimer(left, () => this.look());
    if (e.state === 'waiting' || this.#mark === null || mark === this.#mark) return;
    // It may hold what is forgotten by now.
    if (e.state === 'making') this.#now?.aside.end();
    else {
      this.#remove(e.id);
      store().tx((t) => this.#onceMore(t, e));
      this.#go();
    }
  }

  // -- Making

  #go(): void {
    if (this.#closed) return;
    this.#work ??= Promise.resolve()
      .then(() => this.#all())
      .catch((e: unknown) => this.#p.log.error('export.work', e));
  }
  /** Whoever comes after its last look begins the work anew, so none is left waiting. */
  async #all(): Promise<void> {
    try {
      while (!this.#closed) {
        const e = this.#p.store().readTx(openExportIn);
        if (e === null || e.state === 'ready') return;
        await this.#one(e);
      }
    } finally {
      this.#work = null;
    }
  }

  async #one(e: ExportRow): Promise<void> {
    const { store, log } = this.#p;
    const folder = this.#attemptFolder(e.id);
    try {
      await this.#p.runner().aside({ folder, waits: true }, async (a) => {
        if (this.#closed) return;
        const isOpen = store().tx((t) => {
          const now = exportById(t, e.id);
          if (now?.state !== 'waiting' && now?.state !== 'making') return false;
          this.#mark = forgottenMark(t);
          if (now.state === 'waiting') nowMaking(t, e.id);
          return true;
        });
        if (isOpen) await this.#make(e, a, folder);
      });
    } catch (error) {
      if (this.#closed) return;
      const mark = this.#mark;
      store().tx((t) => {
        const now = exportById(t, e.id);
        if (now?.state !== 'waiting' && now?.state !== 'making') return;
        if (error instanceof Stale || (mark !== null && mark !== forgottenMark(t))) this.#onceMore(t, now);
        else if (reasonOf(error) === 'stopped') waitAgain(t, now.id, false);
        else {
          const why = whyOf(error);
          if (why === 'error') log.error('export.failed', error, { export: now.id });
          this.#fail(t, now, why, shortOf(error));
        }
      });
    } finally {
      this.#now = null;
    }
  }

  async #make(e: ExportRow, aside: Aside, folder: string): Promise<void> {
    const { store, clock, dir, log } = this.#p;
    const [database, part] = [join(folder, 'db.sqlite'), join(folder, 'export.part')];
    this.#now = { aside, part, size: null };
    await this.#needs(statSync(dir.database).size);
    await aside.copyInto(database);
    // The online copy can include commits made between steps. Purge warnings need the end of that window.
    const at = clock.now();
    const works = store().readTx(this.#p.works);
    const from = { database, root: dir.root, space: e.space, device: e.deviceId, works, at };
    const look = await aside.worker.do('lookAtExport', from);
    this.#now.size = look.size;
    await this.#needs(roomFor(look.size));
    FAULT: await faultAt('before_export_made');
    const recipients = [e.locks.key, ...(e.locks.recovery === undefined ? [] : [e.locks.recovery])];
    const made = await aside.worker.do('makeExport', { ...from, to: part, recipients });
    FAULT: await faultAt('after_export_made');
    if (aside.signal.aborted) throw trouble('stopped');
    // From here to the end nothing waits: whoever ended it a moment ago finds no trace of it.
    const file = this.#fileOf(e.id);
    renameSync(part, file);
    try {
      // Before anybody hears that it is ready: the plain copy it was made from.
      rmSync(folder, { recursive: true, force: true });
      store().tx((t) => {
        if (exportById(t, e.id)?.state !== 'making') throw trouble('stopped');
        if (this.#mark !== forgottenMark(t)) throw new Stale();
        nowReady(t, e.id, { takenAt: at, size: made.size, sha256: made.sha256, leftOut: made.leftOut });
        const space = SPACE_NAMES[e.space] ?? e.space;
        putNotice(t, {
          code: 'export_ready',
          text: `Your export of ${space} is ready. Save it within a day, on the device where you asked for it.`,
        });
      });
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
    log.info('export.ready', { export: e.id, bytes: made.size });
    FAULT: await faultAt('after_export_ready');
  }

  /** Of a hundred. The estimate is rather too large, so it never says that it is over while it is not. */
  #done(): number {
    const now = this.#now;
    if (now === null || now.size === null || now.size === 0) return 0;
    const written = statSync(now.part, { throwIfNoEntry: false })?.size ?? 0;
    return Math.min(99, Math.floor((100 * written) / now.size));
  }

  // -- How it ends

  #stop(t: Tx, e: ExportRow, why: 'owner' | 'expired'): void {
    endExport(t, e.id, { state: 'stopped', why }, this.#p.clock.now());
    openOf(t).afterCommit.push(() => {
      this.#now?.aside.end();
      this.#remove(e.id);
    });
  }
  #onceMore(t: Tx, e: ExportRow): void {
    if (e.again >= TRIES) this.#fail(t, e, 'purged');
    else waitAgain(t, e.id, true);
  }
  #fail(t: Tx, e: ExportRow, why: Why, short?: number): void {
    endExport(
      t,
      e.id,
      { state: 'failed', why, ...(short === undefined ? {} : { short }) },
      this.#p.clock.now(),
    );
    const space = SPACE_NAMES[e.space] ?? e.space;
    putNotice(t, { code: 'export_failed', text: `There is no export of ${space}. ${FAILED[why]}` });
  }
  #remove(id: string): void {
    rmSync(this.#fileOf(id), { force: true });
  }
  /** Each try has a folder of its own, so that one that is still being emptied is in nobody's way. */
  #attemptFolder(name: string): string {
    if (!existsSync(this.#folder)) mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    return join(this.#folder, `${name}-${++this.#attempt}`);
  }

  // -- Room

  async #needs(bytes: number): Promise<void> {
    const short = bytes + DISK_FLOOR - (await this.#p.free());
    if (short > 0) throw new XinuError('disk_low', 'there is no room for an export', { short });
  }
  async #short(size: number): Promise<number> {
    return Math.max(0, Math.ceil(roomFor(size) + DISK_FLOOR - (await this.#p.free())));
  }
}

/** Half as much again as it is thought to be (E10). */
const roomFor = (size: number): number => Math.ceil(1.5 * size);
const isPaired = (r: Reader, deviceId: string): boolean =>
  r.prepare("SELECT 1 FROM devices WHERE id = ? AND state = 'enrolled'").get([deviceId]) !== undefined;

function whyOf(e: unknown): Why {
  if (e instanceof XinuError && e.code === 'disk_low') return 'disk_full';
  return ['copy_damaged', 'database_damaged'].includes(reasonOf(e) ?? '') ? 'damaged' : 'error';
}
const shortOf = (e: unknown): number | undefined => {
  const short = e instanceof XinuError ? e.details?.['short'] : undefined;
  return typeof short === 'number' ? short : undefined;
};
const FAILED: Readonly<Record<Why, string>> = {
  disk_full: 'There is not enough room on this Mac.',
  purged: 'Something was removed each time while it was made. Ask for it again when that is over.',
  damaged: 'The data on this Mac is damaged. The backups are still there.',
  error: 'It did not work. Ask for it again.',
  // These end one without a word: the owner did it, or the day was over.
  ...{ expired: '', owner: '', restored: '' },
};
