import { createHash } from 'node:crypto';
import type { ClientEntry, MissedEntry, Proof } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { metaOf, putMeta } from '../backup/claim.ts';
import { reasonOf } from '../backup/destination.ts';
import { Said } from '../backup/health.ts';
import { RUNS_AFTER_REBUILD, noteRemovesNothing, placeOf } from '../backup/known.ts';
import type { SealedPlace } from '../backup/place.ts';
import type { PurgeLine } from '../backup/retention.ts';
import type { LedgerSide } from '../backup/service.ts';
import { defineFaultPoints, fault, faultAt } from '../engine/fault.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { proofHolds, signProof } from '../gateway/identity.ts';
import { formerKeys } from '../gateway/meta.ts';
import type { IdentityKey, LedgerPort } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock, PurgeEntry, Purger, ServiceDeleteEntry, TombstoneEntry } from '../ports.ts';
import { mustReplayAll, replayedAll } from '../restore/restored.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import { Clients } from './clients.ts';
import { type Copy, readCopy, writeCopy } from './copy.ts';
import {
  type LedgerEntry,
  type LedgerLine,
  type SwitchEntry,
  type TrustEntry,
  entryOf,
  idOf,
  isSwitch,
  nameOf,
  proofBodyOf,
} from './entries.ts';
import { type FileState, LedgerFile, type NewLine } from './file.ts';
import type { LedgerState, PurgeOf, Replayed, Revocations } from './port.ts';
import { keepLetOn, letOn, letOnIn, spacesOf, tellDone, tellOpen } from './open-lines.ts';
import { type StopAgain, trustIn } from './trust.ts';

FAULT: defineFaultPoints('ledger', [
  ...['before_ledger_append', 'after_ledger_append', 'before_ledger_copy', 'after_ledger_copy'],
]);

const NOTED = 'ledger_n';
const SYNCED = 'ledger_synced';
/** The highest number that was ever used, where the file made anew ends before it. */
const LAST = 'ledger_last';
/** The switches above `ledger_n` whose line this database has done, by name. */
const SWITCHED = 'ledger_switches';
/** The kinds that a client keeps too, each with the daemon's word. */
const PROVEN = new Set(['purge', 'device', 'key'] as const);
const AGAIN_MS = 30_000;
/** Of a line that is not done, and that the owner lets go on all the same. */
const NOWHERE: ReadonlySet<string> = new Set();

export interface LedgerParts {
  clock: Clock;
  log: Logger;
  /** Of the file. */
  path: string;
  store: () => Store;
  identity: () => IdentityKey;
  audit: () => AuditSink;
  purger: () => Pick<Purger, 'entries' | 'reapply'> | null;
  /**
   * The database is only a copy, on which a daemon waits for the owner's word (L86). Nobody can read content there, and it
   * goes: what a line removes is removed from the data itself, when that is back.
   */
  isCopy: boolean;
  /** Does what a line on trust says, where the database lacks it. */
  end: (t: Tx, e: TrustEntry) => void;
  backups: () => { halt(): Promise<void>; copyLedger(): Promise<void> } | null;
  /** The copy of the data that is kept for the way back from an update (L86). */
  updates: () => { purged(tombstoneId: string): void } | null;
  pause: () => Promise<void>;
  /** After a restore, in the transaction that ends going through all of it. */
  whole: (t: Tx) => void;
  /** A space that was closed may go on. */
  opened: () => void;
}

/**
 * What was purged, forgotten and revoked. A line is on the disk before anything goes, and a start does again what the
 * database does not have, so that an older copy of the database never brings back what was taken away.
 */
export class Ledger implements Revocations, LedgerPort, LedgerSide {
  readonly #p: LedgerParts;
  readonly #at: LedgerFile;
  /** How the file was when it was first read. */
  #found: FileState | null = null;
  readonly #said: Said;
  readonly #clients: Clients;
  /** Lines whose change is not in the database yet. `ledger_n` stays below the first of them. */
  readonly #owed = new Set<number>();
  /** Of those, the ones that could not be done, each with the spaces that it may be about. Nothing runs there meanwhile. */
  readonly #shut = new Map<number, ReadonlySet<string> | 'all'>();
  /** What is being done again now, by name: whoever does it may ask for its line once more. */
  readonly #doing = new Set<string>();
  readonly stops = new Map<string, StopAgain>();
  /** By the first letters of their ids. */
  readonly #purges = new Map<string, PurgeOf>();
  #settling: Promise<unknown> = Promise.resolve();
  #copying: Promise<unknown> = Promise.resolve();
  #copyWaits: Promise<'copied' | 'pending'> | null = null;
  #again: { cancel(): void } | null = null;
  #reconciled = false;
  #corrupt = false;
  #closed = false;
  #replayed: Replayed = { applied: 0, remaining: [], unresolved: [] };

  constructor(p: LedgerParts) {
    this.#p = p;
    this.#at = new LedgerFile(p.path);
    this.#said = new Said(p.store);
    this.#clients = new Clients({ clock: p.clock, audit: p.audit });
  }

  /** Xinu Host can say at a start that a device has ended, before `reconcile`: whoever comes first reads the file. */
  get #file(): LedgerFile {
    this.#found ??= this.#at.open();
    return this.#at;
  }

  // -- Adding

  /** Only for what has a tombstone in the database already: a kill after the line would lose anything else. */
  async append(e: TombstoneEntry): Promise<number> {
    const known = this.#file.find(e);
    if (known !== null && this.#doing.has(nameOf(e))) return known;
    const n = this.#add({ entry: e }, this.#p.store().readTx(notedIn));
    if (e.kind === 'purge') await this.#p.backups()?.halt();
    this.#p.store().tx((t) => this.#note(t));
    if (known === null) void this.copyOut();
    return n;
  }

  /** The line first, and it is on the disk when this returns. One that says the same adds none. */
  #add(line: NewLine, noted: number): number {
    const known = this.#file.find(line.entry);
    if (known !== null) return known;
    // Before the line: a kill between the two then costs the way back from an update, and never leaves what was purged.
    if (line.entry.kind === 'purge') this.#p.updates()?.purged(line.entry.tombstoneId);
    this.#file.startAfter(noted);
    FAULT: fault('before_ledger_append');
    const body = proofBodyOf(line.entry);
    const proof = line.proof ?? (body === null ? undefined : signProof(this.#p.identity(), body));
    const n = this.#file.add({ entry: line.entry, ...(proof === undefined ? {} : { proof }) });
    FAULT: fault('after_ledger_append');
    return n;
  }

  /** In the caller's transaction: the line stays when that is undone, and then the change is made by itself (rule 39). */
  #inTx(t: Tx, entry: TrustEntry | PurgeEntry | ServiceDeleteEntry): void {
    const known = this.#file.find(entry);
    const n = this.#add({ entry }, notedIn(t));
    // Before anything else can fail: from here on the line is on the disk.
    if (known === null) {
      const open = openOf(t);
      open.afterRollback.push(() => {
        this.#owed.add(n);
        queueMicrotask(() => void this.settle());
      });
      open.afterCommit.push(() => void this.copyOut());
    }
    this.#note(t);
  }
  deviceRevoked(t: Tx, deviceId: string, keyIds: string[], notMe?: readonly string[]): void {
    this.#inTx(t, {
      ...{ v: 1, kind: 'device', at: this.#p.clock.now(), deviceId, keyIds },
      ...(notMe === undefined ? {} : { notMe: [...notMe] }),
    });
  }
  keyRetired(t: Tx, deviceId: string, keyId: string, why: 'dropped' | 'replaced'): void {
    this.#inTx(t, { v: 1, kind: 'key', at: this.#p.clock.now(), keyId, deviceId, why });
  }
  serviceDeleted(
    t: Tx,
    { id, account, digests }: Pick<ServiceDeleteEntry, 'id' | 'account' | 'digests'>,
  ): void {
    // Before an upgrade the same delivery could name only the messages still on this Mac.
    // Keep that line and append just what was missing, once even if the service changes the order.
    const n = this.#file.numberOf('service_delete', id);
    const old = n === null ? null : this.#file.line(n);
    if (old?.kind === 'service_delete') {
      const kept = new Set(old.account === account ? old.digests : []);
      const more = [...new Set(digests)].filter((d) => !kept.has(d)).sort();
      if (more.length > 0) {
        const suffix = createHash('sha256')
          .update(JSON.stringify([account, more]))
          .digest('hex');
        this.#inTx(t, {
          v: 1,
          kind: 'service_delete',
          id: `${id}:${suffix}`,
          at: this.#p.clock.now(),
          account,
          digests: more,
        });
        return;
      }
    }
    this.#inTx(t, { v: 1, kind: 'service_delete', id, at: this.#p.clock.now(), account, digests });
  }
  /** What the caller removes in this transaction. A run of the backup that has a plain copy of it ends. */
  purged(t: Tx, tombstoneId: string, refs: string[]): { n: number; proof: Proof } {
    const entry: PurgeEntry = {
      ...{ v: 1, kind: 'purge', tombstoneId, at: this.#p.clock.now(), refs },
      ...{ digests: [], gitObjects: [], keepOldSets: false },
    };
    this.#inTx(t, entry);
    openOf(t).afterCommit.push(() => void this.#p.backups()?.halt());
    return this.#lineOf(entry);
  }
  #lineOf(e: PurgeEntry): { n: number; proof: Proof } {
    return { n: this.#file.find(e) ?? 0, proof: this.proof(e.tombstoneId) };
  }
  onPurged(prefix: string, by: PurgeOf): void {
    this.#purges.set(prefix, by);
  }
  /** Who removes such things by itself; null: the purger of memory does. */
  #ownerOf({ refs }: PurgeEntry): PurgeOf | null {
    for (const [prefix, by] of this.#purges)
      if (refs.length > 0 && refs.every((ref) => ref.startsWith(prefix))) return by;
    return null;
  }
  hostApprovalOff(t: Tx, itemId: string): void {
    this.#off(t, { v: 1, kind: 'host_approval', at: this.#p.clock.now(), id: itemId });
  }
  stopped(t: Tx, thing: string, id: string): void {
    this.#off(t, { v: 1, kind: 'stopped', at: this.#p.clock.now(), thing, id });
  }
  onStopped(thing: string, again: StopAgain): void {
    this.stops.set(thing, again);
  }
  /** Each time is a line of its own, as the owner can switch it on again in between. */
  #off(t: Tx, entry: SwitchEntry): void {
    while (this.#file.find(entry) !== null) entry.at += 1;
    this.#inTx(t, entry);
  }

  /** How far this database knows the ledger: up to the first line whose change it lacks. */
  #note(t: Tx): void {
    if (!this.#reconciled) return;
    const n = this.#owed.size === 0 ? this.#file.head() : Math.min(...this.#owed) - 1;
    if (n !== notedIn(t)) putMeta(t, NOTED, n, this.#p.clock.now());
    const done = [...this.#file.lines(n)].filter((l) => isSwitch(l) && !this.#owed.has(l.n)).map(nameOf);
    const text = done.length === 0 ? null : JSON.stringify(done);
    if (text !== metaOf(t, SWITCHED)) putMeta(t, SWITCHED, text, this.#p.clock.now());
  }

  // -- Reading

  head(): number {
    return this.#file.head();
  }
  lines(): LedgerLine[] {
    return [...this.#file.lines()];
  }
  purges(): PurgeLine[] {
    return this.#file.purges();
  }
  revoked(deviceId: string, keyId: string): boolean {
    return this.#file.names(deviceId) || this.#file.names(keyId);
  }
  proof(id: string): Proof {
    for (const kind of PROVEN) {
      const n = this.#file.numberOf(kind, id);
      const line = n === null ? null : this.#file.line(n);
      if (line !== null) return this.#proofOf(line);
    }
    throw new XinuError('not_found', 'the ledger has no such line');
  }
  /** One by a key from before a restore is signed again: a client that paired since knows only the present key. */
  #proofOf(line: LedgerLine): Proof {
    const key = this.#p.identity();
    const body = proofBodyOf(line);
    if (body === null) throw new XinuError('not_found', 'such a line has no proof');
    return line.proof?.keyId === keyIdOf(key.publicKey()) ? line.proof : signProof(key, body);
  }
  since(after: number, upTo: number, limit: number): MissedEntry[] {
    const found: MissedEntry[] = [];
    for (const line of this.#file.lines(after, upTo, PROVEN)) {
      if (found.length >= limit) break;
      const body = proofBodyOf(line);
      if (body !== null)
        found.push({ kind: body.kind, id: body.id, refs: body.refs, proof: this.#proofOf(line), n: line.n });
    }
    return found;
  }

  // -- At a start

  /** Before anything listens: the file made whole, and everything done again that this database lacks (rule 20). */
  async reconcile(told?: (done: Replayed) => Promise<void>): Promise<Replayed> {
    const { store, log, clock } = this.#p;
    const { noted, last, switched, all, own } = store().readTx((r) => ({
      ...{ noted: notedIn(r), last: Number(metaOf(r, LAST) ?? 0) },
      ...{ switched: switchedIn(r), all: mustReplayAll(r) },
      own: [...trustIn(r), ...[...this.#purges.values()].flatMap((by) => by.entries(r))],
    }));
    const known: NewLine[] = [...(this.#p.purger()?.entries() ?? []), ...own]
      .sort((a, b) => a.at - b.at)
      .map((entry) => this.#signed(entry))
      .filter((line) => {
        // One row that says nothing usable keeps nothing gone, and must not keep the daemon down either.
        if (LedgerFile.fits(line)) return true;
        log.error('ledger.unusable', new Error('a row makes no line'), {
          kind: line.entry.kind,
          id: idOf(line.entry),
        });
        return false;
      });
    // Data from a backup comes with an older word of the owner, so they are asked anew.
    if (all) store().tx((t) => keepLetOn(t, [], clock.now()));
    this.#file.startAfter(Math.max(noted, last));
    const found = this.#found;
    const isShort = this.#file.head() < noted;
    const isFirst = found === 'missing' && noted === 0;
    // After a restore the numbers of the copy count, and the system is paused already.
    const isDamaged = !all && !isFirst && (found === 'broken' || isShort);
    if (isDamaged) {
      log.error('ledger.damaged', new Error('the ledger is not whole'), { found, noted });
      this.#corrupt = true;
      await this.#p.pause();
    }
    if (found === 'missing' || found === 'broken' || isShort) {
      // Before the file is whole again: killed in between, the next start would see nothing wrong with it.
      if (!isFirst) store().tx((t) => noteRemovesNothing(t, RUNS_AFTER_REBUILD, clock.now()));
      const kept = LedgerFile.salvage(this.#p.path).filter((l) => this.#isOurs(l));
      // Of a broken one nothing stays, not even when no line of it can be read.
      if (found === 'broken' || kept.length + known.length > 0) this.#file.rewrite([...kept, ...known]);
      if (this.#file.head() < noted) store().tx((t) => putMeta(t, LAST, Math.max(noted, last), clock.now()));
    } else for (const line of known) if (this.#file.find(line.entry) === null) this.#file.add(line);

    const from = all || isDamaged || found === 'missing' ? 0 : noted;
    const done: Replayed = { applied: 0, remaining: [], unresolved: [] };
    for (const line of this.#file.lines(from)) {
      // A switch that the owner signed on again after its line stands.
      if (isSwitch(line) && (line.n <= noted || switched.has(nameOf(line)))) continue;
      const did = await this.#doOrClose(line);
      if (did === null) continue;
      const { remaining, unresolved } = did;
      done.applied += 1;
      done.remaining.push(...remaining);
      done.unresolved.push(...unresolved);
    }
    this.#reconciled = true;
    // Only what has been told is over: killed before that, the next start goes through all of it once more.
    await told?.(done);
    store().tx((t) => {
      this.#note(t);
      this.#told(t);
      replayedAll(t, clock.now());
      if (all) this.#p.whole(t);
    });
    if (done.applied > 0) log.info('ledger.replayed', { applied: done.applied });
    this.#replayed = done;
    return done;
  }
  last(): Replayed {
    return this.#replayed;
  }

  #signed(entry: LedgerEntry): NewLine {
    const body = proofBodyOf(entry);
    return body === null ? { entry } : { entry, proof: signProof(this.#p.identity(), body) };
  }
  /** Of a damaged file: a line with a proof says what was signed, or it is not taken. */
  #isOurs({ entry, proof }: NewLine): boolean {
    const body = proofBodyOf(entry);
    if (body === null) return true;
    const keys = [this.#p.identity().publicKey(), ...this.#p.store().readTx(formerKeys)];
    return proof !== undefined && proofHolds(body, proof, keys);
  }

  /**
   * A line of the purger that cannot be done must not keep the daemon down: the owner needs it most on the day of a
   * restore. It stays owed, what it is about stays closed, and it is tried again. Null: it is still to be done. Trust is
   * another matter: nothing listens before every line of that kind is done.
   */
  async #doOrClose(line: LedgerLine): Promise<{ remaining: string[]; unresolved: string[] } | null> {
    const { entry } = entryOf(line);
    // "Forget" and the undo of it: the second one is done after the first, or not at all.
    const waits = [...this.#shut.keys()].some((n) => {
      const before = n < line.n ? this.#file.line(n) : null;
      return before !== null && idOf(entryOf(before).entry) === idOf(entry);
    });
    const isMemory = !['device', 'key', 'host_approval', 'stopped'].includes(entry.kind);
    try {
      if (waits) throw new XinuError('conflict', 'an earlier line about the same is still to be done');
      const did = await this.#do(line);
      if (this.#shut.delete(line.n)) this.#p.opened();
      return did;
    } catch (e) {
      if (!isMemory) throw e;
      const spaces = this.#p
        .store()
        .readTx((r) => (letOnIn(r).has(nameOf(entry)) ? NOWHERE : spacesOf(r, entry)));
      if (!this.#shut.has(line.n)) {
        this.#p.log.error('ledger.line_open', e, { line: line.n, kind: line.kind, id: idOf(entry) });
        if (spaces !== NOWHERE) this.#p.store().tx((t) => tellOpen(t, spaces));
      }
      this.#owed.add(line.n);
      this.#shut.set(line.n, spaces);
      return null;
    }
  }
  /** What the notice says is over with the last such line, and so is the owner's word about one that is done. */
  #told(t: Tx): void {
    if (this.#shut.size === 0) tellDone(t);
    keepLetOn(t, this.#shutNames(), this.#p.clock.now());
  }
  #shutNames(): string[] {
    return [...this.#shut.keys()].flatMap((n) => {
      const line = this.#file.line(n);
      return line === null ? [] : [nameOf(entryOf(line).entry)];
    });
  }
  /**
   * The owner lets everything go on although these lines are not done (LC-35), also after a restart. Each of them stays
   * owed and is tried again as before.
   */
  goOn(t: Tx): void {
    letOn(t, this.#shutNames(), this.#p.clock.now());
    const open = [...this.#shut.keys()];
    openOf(t).afterCommit.push(() => {
      for (const n of open) if (this.#shut.has(n)) this.#shut.set(n, NOWHERE);
      this.#p.opened();
    });
  }
  /** Something that the owner had removed may still stand in this space. */
  isClosed(space: string): boolean {
    return [...this.#shut.values()].some((s) => s === 'all' || s.has(space));
  }

  /** Does what a line says. A repeat changes nothing. */
  async #do(line: LedgerLine): Promise<{ remaining: string[]; unresolved: string[] }> {
    const { entry } = entryOf(line);
    const name = nameOf(entry);
    this.#doing.add(name);
    try {
      if (entry.kind === 'device' || entry.kind === 'key' || isSwitch(entry)) {
        this.#p.store().tx((t) => this.#p.end(t, entry));
        return { remaining: [], unresolved: [] };
      }
      const by = entry.kind === 'purge' ? this.#ownerOf(entry) : null;
      if (by !== null && entry.kind === 'purge') {
        this.#p.store().tx((t) => by.again(t, entry, this.#lineOf(entry)));
        return { remaining: [], unresolved: [] };
      }
      if (this.#p.isCopy) return { remaining: [], unresolved: [] };
      const purger = this.#p.purger();
      if (purger === null) throw new XinuError('unsupported', 'nobody here can remove anything');
      return await purger.reapply(entry);
    } catch (e) {
      const why = e instanceof Error ? e.message : 'unknown';
      const code = e instanceof XinuError ? e.code : 'tool_failed';
      throw new XinuError(
        code,
        `line ${line.n} of the ledger (${line.kind} ${idOf(entry)}) was not done: ${why}`,
      );
    } finally {
      this.#doing.delete(name);
    }
  }

  // -- Lines that came by another way than the change itself

  /** Does what is owed. What fails stays owed: it is tried again soon, and at the next start before anything listens. */
  settle(o: { inRun?: boolean } = {}): Promise<void> {
    const work = this.#settling.then(async () => {
      if (this.#owed.size === 0) return;
      // No plain copy may stay behind what goes now. A run that asks for this has none yet.
      if (o.inRun !== true) await this.#p.backups()?.halt();
      for (const n of [...this.#owed].sort((a, b) => a - b)) {
        const line = this.#file.line(n);
        if (line === null) continue;
        const did = await this.#doOrClose(line);
        if (did === null) continue;
        const { remaining } = did;
        this.#owed.delete(n);
        this.#p.store().tx((t) => {
          this.#note(t);
          this.#told(t);
          this.#clients.settled(t, n, remaining);
        });
      }
    });
    const quiet = work.then(
      () => {
        if (this.#shut.size > 0) this.#later();
      },
      (e: unknown) => {
        this.#p.log.error('ledger.settle', e);
        this.#later();
      },
    );
    this.#settling = quiet;
    return quiet;
  }

  #later(): void {
    this.#again?.cancel();
    this.#again = this.#p.clock.setTimer(AGAIN_MS, () => void this.settle());
  }

  /** Of a restore without the ledger: who may still know of a purge (S2). */
  awaited(r: Reader): string[] {
    return this.#clients.awaited(r, (id) => this.#file.names(id));
  }
  /**
   * Whether something that was removed elsewhere is still to be removed here. Not what could not be done: that closes its
   * spaces, and an owner who waits for it could be locked out for good.
   */
  owes(): boolean {
    return [...this.#owed].some((n) => !this.#shut.has(n));
  }
  lacks(): boolean {
    return this.#p.store().readTx((r) => this.awaited(r)).length > 0;
  }
  pending(deviceId: string): boolean {
    return this.#p.store().readTx((r) => this.#clients.pending(r, deviceId));
  }

  apply(t: Tx, deviceId: string, entries: ClientEntry[]): { applied: string[]; open: string[] } {
    const isFirst = this.#clients.isFirst(t, deviceId);
    const answer = { applied: [] as string[], open: [] as string[] };
    const taken: { n: number; entry: LedgerEntry }[] = [];
    const owed: number[] = [];
    // Before the first line, as a later one may fail: those that are on the disk by then are done all the same.
    const go = (): void => {
      if (taken.length === 0) return;
      void this.settle();
      void this.copyOut();
    };
    openOf(t).afterCommit.push(go);
    openOf(t).afterRollback.push(() => {
      if (isFirst) this.#clients.undo(deviceId);
      queueMicrotask(go);
    });
    for (const e of entries) {
      const known = this.#file.numberOf(e.kind, e.id);
      if (known !== null) {
        answer.applied.push(e.id);
        if (this.#owed.has(known)) owed.push(known);
      } else if (!isFirst) answer.open.push(e.id);
      else {
        const entry = this.#clients.entry(e);
        const n = this.#add({ entry, proof: e.proof }, notedIn(t));
        this.#owed.add(n);
        taken.push({ n, entry });
        answer.applied.push(e.id);
      }
    }
    if (isFirst) this.#clients.merge(t, deviceId, taken, owed);
    return answer;
  }
  unproven(t: Tx, deviceId: string, entries: ClientEntry[]): void {
    this.#clients.unproven(t, deviceId, entries);
  }

  // -- The copy at the destination

  /** Soon after each new line. Several that come together go out together. */
  copyOut(): Promise<'copied' | 'pending'> {
    this.#copyWaits ??= (async () => {
      await this.#copying;
      this.#copyWaits = null;
      if (this.#closed) return 'pending';
      const work = this.#sendCopy();
      this.#copying = work;
      return await work;
    })();
    return this.#copyWaits;
  }
  async #sendCopy(): Promise<'copied' | 'pending'> {
    try {
      const backups = this.#p.backups();
      if (backups === null || !this.#p.store().readTx((r) => placeOf(r) !== null)) return 'pending';
      await backups.copyLedger();
      return 'copied';
    } catch (e) {
      if (reasonOf(e) !== 'destination_missing' && reasonOf(e) !== 'stopped')
        this.#p.log.error('ledger.copy', e);
      if (!this.#closed) this.#say();
      return 'pending';
    }
  }

  /** Rule 19. What the destination knows and this Mac does not is done here first. */
  async exchange(place: SealedPlace): Promise<number> {
    const there = await this.#fetch(place);
    const { store, identity, clock } = this.#p;
    const noted = store().readTx(notedIn);
    for (const line of there?.copy.lines ?? []) {
      const taken = entryOf(line);
      if (this.#file.find(taken.entry) === null) this.#owed.add(this.#add(taken, noted));
    }
    await this.settle({ inRun: true });
    const mine = [...store().readTx(formerKeys), identity().publicKey()];
    const keys = [...new Set([...(there?.copy.keys ?? []), ...mine])];
    const head = this.#file.head();
    const text = writeCopy(keys, this.#file.text());
    if (text !== there?.text) {
      FAULT: await faultAt('before_ledger_copy');
      await place.putText('ledger.age', text);
      FAULT: await faultAt('after_ledger_copy');
    }
    this.#corrupt = false;
    store().tx((t) => putMeta(t, SYNCED, head, clock.now()));
    this.#say();
    return head;
  }
  /** One that cannot be opened holds nothing for us: ours is written over it. */
  async #fetch(place: SealedPlace): Promise<{ text: string; copy: Copy } | null> {
    try {
      const text = await place.getText('ledger.age');
      return text === null ? null : { text, copy: readCopy(text) };
    } catch (e) {
      if (!['set_damaged', 'set_forged'].includes(reasonOf(e) ?? '')) throw e;
      this.#p.log.error('ledger.copy_damaged', e);
      return null;
    }
  }

  state(): LedgerState {
    if (this.#corrupt) return 'corrupt';
    return this.#p.store().readTx((r) => {
      if (placeOf(r) === null) return 'ok';
      const synced = metaOf(r, SYNCED);
      return synced === null || Number(synced) < this.#file.head() ? 'behind' : 'ok';
    });
  }
  #say(): void {
    this.#said.say('ledger', this.state());
  }

  /** Once the network may be used. */
  begin(): void {
    this.#say();
    if (this.#shut.size > 0) this.#later();
    if (this.state() !== 'ok') void this.copyOut();
  }
  async close(): Promise<void> {
    this.#closed = true;
    this.#again?.cancel();
    await Promise.all([this.#settling, this.#copying]);
  }
}

const notedIn = (r: Reader): number => Number(metaOf(r, NOTED) ?? 0);
const switchedIn = (r: Reader): ReadonlySet<string> =>
  new Set(JSON.parse(metaOf(r, SWITCHED) ?? '[]') as string[]);
