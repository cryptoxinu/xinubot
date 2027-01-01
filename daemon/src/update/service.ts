import type {
  Labels,
  OwnerBody,
  OwnerSigned,
  ReleaseEntry,
  UpdateAdded,
  UpdateAside,
  UpdatePrevious,
  UpdateSeen,
  UpdateState,
  UpdateStatus,
} from '@xinu/proto';
import { existsSync } from 'node:fs';
import { forMorning, notInMorning } from '../attention/morning.ts';
import { spacesOfName } from '../bots/file-spaces.ts';
import { COMMIT } from '../build-info.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { faultAt } from '../engine/fault.ts';
import {
  EXPECTED_BACK,
  WAY_BACK,
  holdsOf,
  isHeldBy,
  isPaused,
  isPausedForUpdate,
  meta,
} from '../engine/rows.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { RestoreFiles } from '../restore/journal.ts';
import { RESTORE_UNREAD, restoreToRead } from '../restore/restored.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import { shippedMigrations } from '../store/migrate.ts';
import type { Health } from '../works.ts';
import { addedSince, asideOf, asidesIn, dropAside, handWorkIn, notePurge, writeAside } from './aside.ts';
import { type Releases, freeBytes, isRepository } from './fetch.ts';
import { sizeOf } from './folders.ts';
import { handWords, leftWords } from './hand-words.ts';
import { type BackJournal, UpdateFiles, type UpdateJournal } from './journal.ts';
import type { Waits } from './listener.ts';
import { layToTry } from './lay.ts';
import { leftOrAll } from './left.ts';
import { CALLS_UNDER_WAY, type Night, isQuiet, nightAfter } from './night.ts';
import { KEPT_MS, verifyLive } from './live-proof.ts';
import type { ProvenanceCheck } from './provenance.ts';
import { FORGED, WHY, type Why, because, isWhy, waitsForWord, whyOf } from './release.ts';
import {
  type Left,
  dropEarlier,
  dropOlder,
  dropSnapshot,
  keepSnapshotOf,
  leftBehind,
  leftNow,
  makeSnapshot,
  snapshotNote,
  snapshotSize,
} from './snapshot.ts';
import * as rows from './state.ts';
import { type TakeAgain, TakesAgain } from './take-again.ts';
import { ALL, type TakenKind } from './taken.ts';
import { isNewer } from './versions.ts';
import { wentWords } from './went.ts';

const MINUTE = 60_000;
/** How long a run that is at work may go on before the pause ends it. */
const LAST_WORD_MS = 2 * MINUTE;
/** The owner has the page open: it is looked again, but not more often than this. */
const LOOK_AGAIN_MS = 10 * MINUTE;
/** A look that failed is tried again sooner. */
const AFTER_FAILURE_MS = MINUTE;
/** What every device is told: the longest that a good update takes, and one that goes back. It is told anew when that is over. */
const AWAY_MS = 5 * MINUTE;
/** The bots have to work on a new build for so long before it counts as good (R-542). */
export const TRIAL_MS = 10 * MINUTE;
/** A new build that was started more often than this has fallen each time. */
const MOST_STARTS = 5;
const SELDOM_MS = 5_000;
const DISPATCH_MS = 30_000;
/** Longer than the longest call. */
const LAST_CALL_MS = 15 * MINUTE;
const POLL_MS = 500;
/** Xinu Host ends this process within a few seconds of its yes. After so long it will not. */
const HANDOVER_MS = 2 * MINUTE;
/** What stays free beside the image and the copy. */
const FLOOR = 2 * 1000 ** 3;

const UNREAD =
  ' What you removed from your home, moved into the vault, put away or switched off after the update may be back, as this could not be read: look through it.';
const ALL_OFF = ' What is on trial is switched off. You can switch it on again on the page "Update".';
const HOLDS_COPY =
  'What you removed is gone from everything that Xinu Bot works with. The copy of your data from before the update still has it, because the way back needs that copy. It goes when the update is over, and if your data comes back from it, the same things are removed again.';
const HOLDS_ASIDE =
  'What you removed is gone from everything that Xinu Bot works with. The data that was put aside when you went back to an earlier version may still have it. Nothing deletes that but you: open "Update" to do it.';
const NEW_KEY =
  'Your vault has a new key, which the data from before the update does not know. So you can no longer go back to the version before.';
const OLD_KEY =
  'Your vault has its former key again, as your data is from before the update. Change the key once more.';

export interface UpdateParts {
  host: () => Host;
  root: string;
  database: string;
  blobs: string;
  /** The version of Xinu Host that started this process. The daemon has no other one: they are one release. */
  version: () => string;
  /** The parts by which a new build is judged: those that work while the system is paused, and in its trial all. */
  judged: (inTrial: boolean) => readonly string[];
  /** How long the trial is. */
  trialMs: number;
  releases: () => Releases;
  proves: ProvenanceCheck;
  shutdown: () => void;
  free?: () => Promise<number>;
  /** Set when a newer build has changed the database and did not come up. */
  waits: Waits | null;
}
/** The word was for the night, so nothing changes once it is over. Without an end the owner has signed for now. */
const nightOver = (night: Pick<UpdateJournal, 'until'> | null, now: number): boolean =>
  night?.until !== undefined && now >= night.until;
function stillNight(night: Night | null, now: number): void {
  if (nightOver(night, now)) throw because('no_quiet');
}
const ofSpace = (space: string): Labels => ({
  ...{ spaces: [space], private: false, untrusted: false, privateSources: [] },
});
type Release = Extract<OwnerBody, { kind: 'release' }>;
type Rollback = Extract<OwnerBody, { kind: 'rollback' }>;

const running = (): XinuError =>
  new XinuError('conflict', 'an update is under way', { reason: 'update_running' });
const other = (): XinuError =>
  new XinuError('approval_mismatch', 'this is not the build that is offered now. Look again');

/** An update of Xinu Host with this daemon, and the way back. Nothing here begins without the owner's signature. */
export class Updates {
  readonly files: UpdateFiles;
  readonly #p: UpdateParts;
  readonly #stop = new AbortController();
  #seen: UpdateSeen | null = null;
  #lookedAt: number | null = null;
  #work: Promise<void> | null = null;
  /** The trial of the build that runs: how long the bots have worked in it, and how it ended. Null: it has none. */
  #trial: { worked: number; verdict: 'open' | 'good' | 'failed'; why?: string } | null = null;
  /** The owner has signed the way back in the middle of the trial. */
  #leaves = false;
  #canRead = false;
  /** What the data that a newer build left behind has more than the copy. It does not change any more. */
  #left: UpdateAdded | undefined;

  readonly #again = new TakesAgain({
    host: () => this.#h,
    wait: (ms) => this.#wait(ms),
    isOver: () => this.#stop.signal.aborted,
  });

  constructor(p: UpdateParts) {
    this.#p = p;
    this.files = new UpdateFiles(p.waits?.root ?? p.root);
  }
  get #h(): Host {
    return this.#p.host();
  }

  // -- What the owner sees

  /** Asks Xinu Host again, for `ways` and for where an update stands. */
  async see(): Promise<UpdateSeen | null> {
    try {
      this.#seen = await this.#h.port('helper').call('system.update.state', {});
    } catch (e) {
      this.#h.log.error('update.state', e);
      this.#seen = null;
    }
    return this.#seen;
  }
  #ways(): UpdateStatus['ways'] {
    if (this.#seen?.updater !== true) return 'no_updater';
    return this.#canRead && isRepository(this.#seen.repository) ? 'ready' : 'no_source';
  }

  status(r: Reader): UpdateStatus {
    const { version, waits } = this.#p;
    const at = rows.checkedAt(r);
    const state = rows.stateIn(r);
    const offer = waits === null ? rows.offerIn(r) : null;
    const previous = this.#previous(r);
    const aside = this.#asides();
    const again = this.#newer();
    return {
      current: { version: version(), commit: COMMIT },
      ...(offer === null || !isNewer(offer.version, version())
        ? {}
        : {
            available: {
              ...{ version: offer.version, commit: offer.commit, digest: offer.sha256 },
              notes: offer.notes ?? '',
            },
          }),
      ...(previous === null ? {} : { previous: this.#counted(r, previous) }),
      ...(this.#hasOldCopy(this.files.journal()) ? { noPrevious: 'vault_key' as const } : {}),
      ...(again === null ? {} : { again }),
      ...(state === null ? {} : { state }),
      ...(at === null ? {} : { checkedAt: at }),
      ways: this.#ways(),
      ...(this.#seen?.updaterVersion === undefined ? {} : { updater: this.#seen.updaterVersion }),
      ...(aside.length === 0 ? {} : { aside }),
    };
  }
  /** With what came since the copy, when that would go aside. It is no part of what the owner signs: it grows meanwhile. */
  #counted(r: Reader, to: UpdatePrevious): UpdatePrevious {
    const { waits } = this.#p;
    if (to.dataFrom === undefined) return to;
    if (waits === null) return { ...to, added: addedSince(r, to.dataFrom) };
    this.#left ??= leftBehind(waits.root, waits.database, to.dataFrom)?.added ?? {};
    return { ...to, added: this.#left };
  }
  #asides(): UpdateAside[] {
    return asidesIn(this.files.root).map(({ id, from, dataFrom, added, size, holdsPurged }) => ({
      ...{ id, at: Number(id), added, size },
      ...(from === undefined ? {} : { from }),
      ...(dataFrom === undefined ? {} : { dataFrom }),
      ...(holdsPurged === undefined ? {} : { holdsPurged }),
    }));
  }
  /** The owner needs what a way back has put aside no longer. */
  dropAside(t: Tx, id: string): void {
    const { root } = this.files;
    const found = asidesIn(root).find((a) => a.id === id);
    if (found === undefined)
      throw new XinuError('not_found', 'nothing of this name was put aside', { reason: 'no_aside' });
    this.#audit(t, { what: 'aside_deleted', id, version: found.from ?? '' });
    openOf(t).afterCommit.push(() => {
      const left = dropAside(root, id) ?? [];
      if (left.length > 0) this.#tellLeft(id, left);
    });
  }
  #tellLeft(id: string, left: readonly string[]): void {
    const { store } = this.#h;
    store.tx((t) => {
      const threadId = noticeThread(t);
      if (threadId === null) return;
      const { first, spacesOf } = this.#naming(t, threadId);
      const mayName = (path: string): boolean =>
        !path.startsWith('home/') || (spacesOf(path.slice('home/'.length))?.includes(first) ?? true);
      putNotice(t, {
        ...{ code: 'update_aside_left', text: leftWords(id, left, mayName), threadId },
        labels: ofSpace(first),
      });
    });
  }
  /** The space of this conversation, and those that a name in `home/` belongs to. */
  #naming(t: Tx, threadId: string): { first: string; spacesOf: (path: string) => readonly string[] | null } {
    const parts = { home: this.#h.port('homeRepo'), roster: this.#h.port('roster') };
    return {
      first: String(t.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space']),
      spacesOf: (path) => spacesOfName(t, parts, path),
    };
  }

  /** Where the way back leads, and from when on data is lost with it. Null: there is none. */
  #previous(r: Reader): UpdatePrevious | null {
    const { waits } = this.#p;
    if (waits !== null)
      return { version: this.#p.version(), until: waits.note.at + KEPT_MS, dataFrom: waits.note.at };
    const kept = this.#keptNow(r);
    // Only Xinu Host knows whether that build still lies there (R-542).
    if (kept === null || kept.until <= this.#h.clock.now() || this.#seen?.previous !== kept.version)
      return null;
    const { version, until, newSchema } = kept;
    if (!newSchema) return { version, until };
    if (this.files.hasNewKey()) return null;
    const note = snapshotNote(this.#p.root);
    return note?.version === version ? { version, until, dataFrom: note.at } : null;
  }

  /** The newer build, while this one waits and Xinu Host still has it. */
  #newer(): string | null {
    const to = this.#p.waits?.journal.to;
    return to !== undefined && this.#seen?.state === 'returned' && this.#seen.again === to ? to : null;
  }

  #keptNow(r: Reader): rows.Kept | null {
    const j = this.files.journal();
    if (j?.step !== 'trial' || j.to !== this.#p.version()) return rows.keptIn(r);
    return { version: j.from, until: j.startedAt + KEPT_MS, newSchema: isNewSchema(j) };
  }

  /** The row `update` of the health window. By it Xinu Host judges a build that it has just put in place. */
  health(): { state: string; detail?: string } {
    if (this.#p.waits !== null) return { state: 'waits_for_owner' };
    const j = this.files.journal();
    if (j === null || j.step === 'preparing') return { state: 'ok' };
    // The build before, which has not yet settled what became of the new one.
    if (j.to !== this.#p.version()) return { state: 'starting' };
    if ((j.starts ?? 0) > MOST_STARTS)
      return { state: 'failed', detail: `It fell ${MOST_STARTS} times and never came through its trial.` };
    const off = this.#parts(j, false).find((p) => p.state === 'degraded');
    if (off !== undefined) return { state: 'failed', detail: off.reason ?? off.module };
    if (this.#trial === null) return { state: 'starting' };
    const { verdict, why } = this.#trial;
    if (verdict === 'failed') return { state: 'failed', ...(why === undefined ? {} : { detail: why }) };
    return { state: verdict === 'good' ? 'ok' : 'trial' };
  }
  /** Those that worked before, or were not looked at then. */
  #parts(j: UpdateJournal, inTrial: boolean): Health[] {
    const judged = this.#p.judged(inTrial);
    return this.#h.health().filter((p) => judged.includes(p.module) && !j.off.includes(p.module));
  }

  // -- Looking for a release

  /** The owner looks at the page: what is known goes out now, and what is new comes with the next look. */
  lookSoon(): void {
    const { clock, log } = this.#h;
    const last = this.#lookedAt ?? (this.#canRead ? this.#h.store.readTx((r) => rows.checkedAt(r)) : null);
    // Hosted installations also read offers. Their operator places the build after the owner agrees.
    if (
      this.#p.waits !== null ||
      this.#seen === null ||
      !isRepository(this.#seen.repository) ||
      this.#work !== null
    )
      return;
    if (last !== null && last <= clock.now() && clock.now() - last < LOOK_AGAIN_MS) return;
    void this.look(true).catch((e: unknown) => {
      this.#lookedAt = clock.now() - LOOK_AGAIN_MS + AFTER_FAILURE_MS;
      log.error('update.look', e);
    });
  }

  /** One authenticated request. It fetches a list and no build. `asked`: the owner looks, so a pause does not count. */
  async look(asked = false): Promise<void> {
    this.#lookedAt = this.#h.clock.now();
    const found = await this.#newest(asked);
    if (found !== null) this.#h.store.tx((t) => this.#take(t, found));
  }
  /** The same request once a day. Only a repair of a fault in safety comes of it, and all else keeps its week (R-568). */
  async lookForSafety(): Promise<void> {
    const found = await this.#newest(false).catch((e: unknown) => {
      // The look of the week is the one that tells the owner when nothing can be reached for long.
      this.#h.log.error('update.safety', e);
      return null;
    });
    if (found === null) return;
    this.#h.store.tx((t) => {
      if (this.#repairs(t, found) !== null) this.#take(t, found);
    });
  }
  /** Null: this Mac cannot ask, or everything is paused. */
  async #newest(asked: boolean): Promise<ReleaseEntry | null> {
    const seen = await this.see();
    if (seen === null || this.#p.waits !== null || !isRepository(seen.repository)) return null;
    if (!asked && this.#h.store.readTx(isPaused)) return null;
    const found = await this.#p
      .releases()
      .newest(seen.repository, this.#stop.signal, asked)
      .catch((error: unknown) => {
        this.#canRead = false;
        throw error;
      });
    this.#canRead = true;
    if (found === null)
      this.#h.store.tx((t) => {
        rows.putChecked(t, this.#h.clock.now());
        rows.putOffer(t, null, this.#h.clock.now());
      });
    return found;
  }
  #take(t: Tx, found: ReleaseEntry): void {
    const now = this.#h.clock.now();
    rows.putChecked(t, now);
    // What the owner has signed for is not changed under them.
    if (rows.isUnderWay(rows.stateIn(t)) || rows.nightIn(t) !== null) return;
    const before = rows.offerIn(t);
    if (!isNewer(found.version, this.#p.version())) return rows.putOffer(t, null, now);
    rows.putOffer(t, found, now);
    this.#tellOf(t, found, before?.version === found.version, now);
  }
  /** The version that repaired a fault in safety which this build still has, until the owner was told of it. */
  #repairs(r: Reader, { safety }: ReleaseEntry): string | null {
    if (safety === undefined || !isNewer(safety, this.#p.version())) return null;
    return rows.safetyTold(r) === safety ? null : safety;
  }
  /**
   * A release that waits is one line in the next morning card, told once for each version. Only a repair of a fault in
   * safety may speak by itself, once as well (R-568).
   */
  #tellOf(t: Tx, found: ReleaseEntry, isKnown: boolean, now: number): void {
    const { version } = found;
    const safety = this.#repairs(t, found);
    if (safety !== null) {
      rows.putSafetyTold(t, safety, now);
      notInMorning(t, 'update');
      const text = `Version ${version} of Xinu Bot repairs a fault in its safety. Open "Update" to install it.`;
      putNotice(t, { code: 'update_safety', text });
    } else if (!isKnown) {
      const title = `Version ${version} of Xinu Bot is there`;
      const text =
        'Open "Update" to see what it brings. With "Tonight" your Mac puts it in place while you sleep.';
      forMorning(t, 'update', { title, text }, now);
    }
  }

  // -- One that is only tried

  /** The release that is offered, for whoever tries it before it is installed. */
  offered(r: Reader, version: string): ReleaseEntry {
    const offer = this.#p.waits === null ? rows.offerIn(r) : null;
    if (offer?.version !== version || !isNewer(version, this.#p.version())) throw other();
    return offer;
  }
  /** Lays the app of it in this folder, checked. The owner has asked for that, so a pause does not stand in its way. */
  async layToTry(release: ReleaseEntry, folder: string, signal: AbortSignal): Promise<void> {
    const seen = await this.see();
    if (seen === null || !isRepository(seen.repository)) throw because('not_reached');
    await layToTry({
      ...{ release, folder, signal, repository: seen.repository, proves: this.#p.proves },
      ...{ releases: this.#p.releases(), helper: this.#h.port('helper') },
    });
  }

  /** A hosted owner signs the same offer. Only the operator has a placer. */
  forOperator(t: Tx, body: Release): void {
    this.#free(t);
    if (body.tonight === true || restoreToRead(t) !== undefined) throw other();
    const offer = this.offered(t, body.version);
    if (offer.commit !== body.commit || offer.sha256 !== body.digest) throw other();
  }

  async confirmForOperator(
    expected: { version: string; digest: string; commit?: string },
    copied: boolean,
  ): Promise<void> {
    const r = this.#h.store.readTx((t) => this.offered(t, expected.version));
    if (r.commit !== expected.commit || r.sha256 !== expected.digest) throw other();
    const seen = await this.see();
    if (seen === null || !isRepository(seen.repository)) throw because('not_reached');
    await this.#prove(seen.repository, r);
    if (copied) {
      const snapshot = snapshotNote(this.#p.root);
      if (snapshot?.version !== this.#p.version() || this.#h.clock.now() - snapshot.at >= KEPT_MS)
        throw because('no_copy');
    }
  }

  // -- An update

  /** In the transaction that spends the signature. The work begins after it. */
  accept(t: Tx, body: Release, authority: OwnerSigned): void {
    const offer = rows.offerIn(t);
    this.#free(t);
    if (this.#p.waits !== null) throw waitsForWord();
    // Else its way back could lie over a restore that nobody has read of.
    if (restoreToRead(t) !== undefined)
      throw new XinuError('conflict', RESTORE_UNREAD.text, { reason: RESTORE_UNREAD.reason });
    if (this.#ways() === 'no_updater') throw because('updater_missing', 'unsupported');
    if (offer === null || !isNewer(offer.version, this.#p.version())) throw other();
    if (body.version !== offer.version || body.commit !== offer.commit || body.digest !== offer.sha256)
      throw other();
    const now = this.#h.clock.now();
    const night = body.tonight === true ? { release: offer, ...nightAfter(t, now) } : null;
    const { version, sha256: digest } = offer;
    const { keyId } = authority;
    this.#audit(t, { what: 'signed', version, digest, keyId, tonight: night !== null });
    // Signed once more for now, what waited for the night is that very build.
    rows.putNight(t, night, now);
    if (night === null) this.#say(t, { state: 'checking', version });
    else this.#say(t, { state: 'tonight', version, from: night.from });
    openOf(t).afterCommit.push(() =>
      this.#begin(() =>
        night === null ? this.#update(offer, authority) : this.#orderForNight(night, authority),
      ),
    );
  }

  // -- Tonight

  /**
   * The word lives for minutes, so Xinu Host has it at once. All else waits for the night. Its end goes along: the Mac may
   * sleep after our last look at the clock. A Xinu Host that does not know the field takes no such order.
   */
  async #orderForNight({ release, until }: Night, authority: OwnerSigned): Promise<void> {
    try {
      if ((await this.see())?.updater !== true) throw because('updater_missing');
      await this.#h.port('helper').call('system.update.order', { authority, release, until });
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      this.#h.log.error('update.night', e);
      this.#noNight(whyOf(e, 'not_placed'));
    }
  }
  /** Each few minutes, and at a start: once the night has come and all is quiet, what was signed for it begins. */
  async night(): Promise<void> {
    const { store, clock } = this.#h;
    const read = (): Night | null =>
      this.#work === null && this.#p.waits === null ? store.readTx(rows.nightIn) : null;
    if (read() === null) return;
    // Whether the word still counts is said as soon as it is known, and not in the night.
    const seen = await this.see();
    const night = read();
    if (seen === null || night === null) return;
    if (seen.ordered !== night.release.sha256) return this.#noNight('order_gone');
    const now = clock.now();
    if (now >= night.until) return this.#noNight('no_quiet');
    if (now < night.from) return;
    store.tx((t) => {
      if (!isQuiet(t, now) || !this.#mayBegin(t)) return;
      // Keep the signed window until handover. A restart during preparation can still honour it.
      this.#say(t, { state: 'checking', version: night.release.version });
      openOf(t).afterCommit.push(() => this.#begin(() => this.#update(night.release, null, night)));
    });
  }
  /** What stands in the way may be over before the night is. */
  #mayBegin(t: Tx): boolean {
    try {
      this.#free(t);
    } catch {
      return false;
    }
    return restoreToRead(t) === undefined;
  }
  #noNight(why: Why): void {
    const { store, clock } = this.#h;
    store.tx((t) => {
      const night = rows.nightIn(t);
      if (night === null) return;
      const { version } = night.release;
      rows.putNight(t, null, clock.now());
      this.#say(t, { state: 'refused', version, reason: why });
      this.#audit(t, { what: 'refused', version, reason: why });
      const text = `Version ${version} was not installed. ${WHY[why]} Nothing was changed.`;
      putNotice(t, { code: 'update_refused', text });
    });
    this.files.dropStaging();
  }
  /** The owner has thought better of it. */
  notTonight(t: Tx): void {
    const night = rows.nightIn(t);
    if (night === null || rows.isUnderWay(rows.stateIn(t)))
      throw new XinuError('not_found', 'no update waits for the night', { reason: 'not_tonight' });
    const now = this.#h.clock.now();
    rows.putNight(t, null, now);
    rows.clearState(t, now);
    this.#audit(t, { what: 'not_tonight', version: night.release.version });
    openOf(t).afterCommit.push(() => {
      // The word may still be on its way there, and would come after this.
      const before = this.#work;
      this.#begin(async () => {
        await before;
        this.files.dropStaging();
        await this.#h.port('helper').call('system.update.forget', {});
      });
    });
  }
  /** The Mac is about to go down, which would cut a change of the build off in the middle (R-665). */
  #macStays(t: Tx): void {
    if (isHeldBy(t, 'restart'))
      throw new XinuError(
        'conflict',
        'the Mac is about to be restarted: do this after it, or say first that it is not restarted',
        { reason: 'restart' },
      );
  }
  #free(t: Tx): void {
    this.#macStays(t);
    const busy = this.#work !== null || rows.isUnderWay(rows.stateIn(t));
    if (busy || this.files.back() !== null) throw running();
    // Its files and ours would be of two times.
    if (new RestoreFiles(this.files.root).journal() !== null)
      throw new XinuError('conflict', 'a restore is under way', { reason: 'restore_running' });
  }
  #begin(work: () => Promise<void>): void {
    const now = work()
      .catch((e: unknown) => this.#h.log.error('update.failed', e))
      .finally(() => {
        if (this.#work === now) this.#work = null;
      });
    this.#work = now;
  }

  /** `night`: Xinu Host has the word of the owner already, and the change waits until all is quiet. */
  async #update(r: ReleaseEntry, authority: OwnerSigned | null, night: Night | null = null): Promise<void> {
    const { files } = this;
    const { root, database, releases, version } = this.#p;
    const signal = this.#stop.signal;
    const helper = this.#h.port('helper');
    const health = this.#h.port('hostStatus').health();
    const j: UpdateJournal = {
      ...{ v: 1, step: 'preparing', startedAt: this.#h.clock.now() },
      ...{ from: version(), to: r.version, digest: r.sha256, migrations: shippedMigrations().length },
      ...(night === null ? {} : { until: night.until }),
      // Also what was not tried, as in a pause: nobody knows whether it would have worked.
      off: this.#h.health().flatMap((p) => (p.state === 'ready' ? [] : [p.module])),
      allowed: (health?.namespaces ?? []).flatMap((n) => (n.permission === 'ok' ? [n.name] : [])),
    };
    let otherwise: Why = 'not_placed';
    let asked = false;
    try {
      // An earlier try of this night may have it already.
      files.emptyStaging(r.sha256);
      files.write(j);
      const seen = await this.see();
      if (seen?.updater !== true) throw because('updater_missing');
      const free = (await (this.#p.free ?? (() => freeBytes(root)))()) + sizeOf(files.staging);
      if (free < r.size * 2 + snapshotSize(database) * 2 + FLOOR) throw because('disk_low');
      // At once: the word lives for minutes. What counts from here on is the digest in it, however long the line takes.
      FAULT: await faultAt('before_update_ordered');
      if (authority !== null) await helper.call('system.update.order', { authority, release: r });
      FAULT: await faultAt('after_update_ordered');
      otherwise = 'not_reached';
      FAULT: await faultAt('before_update_fetched');
      await releases().image(seen.repository, r, files.image(r.sha256), signal);
      FAULT: await faultAt('after_update_fetched');
      await this.#prove(seen.repository, r);
      const checked = this.#h.clock.elapsed();
      otherwise = 'not_placed';
      FAULT: await faultAt('before_update_verified');
      await helper.call('system.update.verify', { digest: r.sha256 });
      signal.throwIfAborted();
      this.#h.store.tx((t) => this.#say(t, { state: 'verified', version: r.version }));
      FAULT: await faultAt('after_update_verified');
      // The bots go on during the backup, which may take hours. They stand still for the copy and the change alone.
      otherwise = 'backup_failed';
      FAULT: await faultAt('before_update_backed_up');
      await this.#backUp();
      FAULT: await faultAt('after_update_backed_up');
      signal.throwIfAborted();
      if (night !== null) await this.#quietIn(night);
      otherwise = 'snapshot_failed';
      await this.#still();
      stillNight(night, this.#h.clock.now());
      FAULT: await faultAt('before_update_copied');
      await this.#away(this.#copy());
      FAULT: await faultAt('after_update_copied');
      signal.throwIfAborted();
      otherwise = 'not_placed';
      // The copy may take long too. After this it is a matter of a moment.
      stillNight(night, this.#h.clock.now());
      this.#h.store.tx((t) => this.#say(t, { state: 'installing', version: r.version }));
      otherwise = 'not_reached';
      await this.#prove(seen.repository, r, checked);
      stillNight(night, this.#h.clock.now());
      otherwise = 'not_placed';
      FAULT: await faultAt('before_update_asked');
      signal.throwIfAborted();
      files.write({ ...j, step: 'installing' });
      if (night !== null) this.#h.store.tx((t) => rows.putNight(t, null, this.#h.clock.now()));
      asked = true;
      await helper.call('system.update.install', { digest: r.sha256 });
      FAULT: await faultAt('after_update_asked');
    } catch (e) {
      if (signal.aborted) return;
      this.#h.log.error('update.stopped', e, { version: r.version });
      // The answer was lost, not the yes: where it stands says Xinu Host.
      if (!(asked && e instanceof XinuError && e.code === 'outcome_unknown'))
        return this.#endOf(whyOf(e, otherwise), r.version, night);
    }
    await this.#follow({ ...j, step: 'installing' }, HANDOVER_MS);
  }

  #prove(repository: string, r: ReleaseEntry, checked?: number): Promise<void> {
    return verifyLive(this.#p.releases(), this.#p.proves, repository, r, this.#stop.signal, () =>
      checked === undefined ? Infinity : this.#h.clock.elapsed() - checked,
    );
  }

  /** A line that is down may be up again before the night is over. What has come whole by then stays for that. */
  async #endOf(why: Why, version: string, night: Night | null): Promise<void> {
    const { clock } = this.#h;
    if (night === null || why !== 'not_reached' || clock.now() >= night.until)
      return this.#giveUp(why, version);
    await this.#resumeNight(night);
  }

  async #resumeNight(night: Night): Promise<void> {
    await this.#withoutSwitch((t) => {
      rows.putNight(t, night, this.#h.clock.now());
      this.#say(t, { state: 'tonight', version: night.release.version, from: night.from });
    });
    this.#over('and goes on');
  }
  /** The bots worked on during the download and the backup. Nobody of them is cut off for a change that can wait. */
  async #quietIn(night: Night): Promise<void> {
    const { clock, store } = this.#h;
    for (;;) {
      // Also when all is quiet: the backup may have taken the rest of the night.
      stillNight(night, clock.now());
      if (store.readTx((r) => isQuiet(r, clock.now()))) return;
      await this.#wait(MINUTE);
      this.#stop.signal.throwIfAborted();
    }
  }

  /** Nothing is under way any more: what runs has ended, and what went out has its answer or is known to have none. */
  async #still(): Promise<void> {
    const { clock } = this.#h;
    // Give runs and file work time to finish. The restart barrier parks the remaining runs.
    await this.#none(
      `SELECT EXISTS (SELECT 1 FROM runs WHERE state = 'running')
          OR EXISTS (SELECT 1 FROM file_jobs WHERE ended_at IS NULL AND state = 'running') AS n`,
      LAST_WORD_MS,
    );
    // A pause would cut off somebody who is on the telephone.
    await this.#none(CALLS_UNDER_WAY, LAST_CALL_MS);
    FAULT: await faultAt('before_update_paused');
    await this.#h.port('engine').pause('update', clock.now() + AWAY_MS);
    await this.#none("SELECT count(*) AS n FROM actions WHERE state = 'dispatched'", DISPATCH_MS);
    FAULT: await faultAt('after_update_paused');
  }
  /** While this takes its time, every device hears the true one. */
  async #away(work: Promise<void>): Promise<void> {
    let isOver = false;
    const done = work.finally(() => (isOver = true));
    done.catch(() => undefined);
    while (!isOver && !this.#stop.signal.aborted) {
      await Promise.race([done.catch(() => undefined), this.#wait(SELDOM_MS)]);
      if (!isOver) await this.#stillAway();
    }
    return done;
  }
  /** The time that was told is almost over, and the pause is ours: a new time. */
  async #stillAway(): Promise<void> {
    const { clock, store } = this.#h;
    const [isOurs, back] = store.readTx((r) => [isPausedForUpdate(r), Number(meta(r, EXPECTED_BACK) ?? 0)]);
    if (isOurs && back < clock.now() + MINUTE)
      await this.#h.port('engine').pause('update', clock.now() + AWAY_MS);
  }

  /** Until this counts nothing, or for so long. */
  async #none(sql: string, limit: number): Promise<void> {
    const { clock, store } = this.#h;
    const until = clock.elapsed() + limit;
    const count = (): number => Number(store.readTx((r) => r.prepare(sql).get())?.['n']);
    while (!this.#stop.signal.aborted && clock.elapsed() < until && count() > 0) await this.#wait(POLL_MS);
    this.#stop.signal.throwIfAborted();
  }

  /** An owner without a backup disk still gets the copy on this Mac, and hears each week that there is no backup. */
  async #backUp(): Promise<void> {
    const backups = this.#h.optional('backupService');
    if (backups === null || backups.state() === 'not_configured') {
      this.#h.log.info('update.no_backup');
      return;
    }
    if (backups.running) await backups.idle();
    await backups.run('pre_update');
  }

  /** On the computer of another person nothing here changes the build, but its way back needs the same copy (R-254). */
  makeWayBack(): Promise<void> {
    return this.#copy();
  }
  async #copy(): Promise<void> {
    await this.#h.need('bots');
    try {
      // What the owner has just changed by hand gets its question, and a value in it goes into the vault.
      await this.#h.port('outsideEdits').look();
    } catch (e) {
      this.#h.log.error('update.look_outside', e);
    }
    const { root, blobs, version } = this.#p;
    const { store, clock } = this.#h;
    const history = (commit: string): Promise<Uint8Array> => this.#h.port('homeRepo').exportAt(commit, true);
    await makeSnapshot({ root, blobs, store, history, now: clock.now(), version: version() });
  }

  // -- How it ends

  /**
   * The build before waits for what becomes of the new one. `patience`: how long a yes of Xinu Host may stay without a
   * deed. At a start there is none to wait for.
   */
  async #follow(j: UpdateJournal, patience: number): Promise<void> {
    const { clock } = this.#h;
    const until = clock.elapsed() + patience;
    while (!this.#stop.signal.aborted) {
      const seen = await this.see();
      const about = seen?.to === j.to ? seen.state : 'none';
      if (about === 'back' || about === 'returned')
        return this.#wentBack(j, isWhy(seen?.reason) ? seen.reason : 'not_good');
      const isOpen = about === 'placing' || about === 'watching' || about === 'rescue';
      if (seen !== null && !isOpen && clock.elapsed() >= until) {
        // Xinu Host does not begin after the night, also when it had said yes before.
        const why = nightOver(j, clock.now()) ? 'no_quiet' : patience === 0 ? 'interrupted' : 'not_placed';
        return this.#giveUp(isWhy(seen.reason) ? seen.reason : why, j.to);
      }
      await this.#stillAway();
      await this.#wait(POLL_MS);
    }
  }

  /**
   * The new build runs. When its parts are ready the bots go on, and only after they have worked for ten minutes it says
   * that it is well; then Xinu Host calls it good (R-542). While the owner has it paused that time stands still.
   */
  async #tryOut(j: UpdateJournal): Promise<void> {
    const { clock, store } = this.#h;
    let last = clock.elapsed();
    while (!this.#stop.signal.aborted && !this.#leaves) {
      const seen = await this.see();
      const about = seen?.to === j.to ? seen.state : 'none';
      // None: somebody has put this very build here by hand while the journal lay. It runs, and it is the one. Where the
      // program of root does not answer nobody knows that: then the trial takes its time, and the copy stays for its own.
      const isByHand = about === 'none' && (seen?.updater === true || clock.now() >= j.startedAt + KEPT_MS);
      if (seen !== null && (about === 'good' || isByHand)) return this.#isGood(j, seen);
      // Nothing else runs any more, so nothing is won by counting what fell before.
      if (about === 'rescue') this.files.forgetStarts(j.to);
      const now = clock.elapsed();
      if (this.#trial === null) {
        if (this.#parts(j, false).every((p) => p.state === 'ready')) await this.#beginTrial(j);
        await this.#stillAway();
      } else if (!store.readTx(isPaused)) this.#judge(j, now - last);
      last = now;
      await this.#wait(this.#trial?.verdict === 'open' ? Math.min(SELDOM_MS, this.#p.trialMs / 3) : POLL_MS);
    }
  }
  #judge(j: UpdateJournal, worked: number): void {
    const trial = this.#trial;
    if (trial?.verdict !== 'open') return;
    trial.worked += worked;
    if (trial.worked < this.#p.trialMs) return;
    const parts = this.#parts(j, true);
    const off = parts.find((p) => p.state === 'degraded');
    if (off !== undefined) this.#trial = { ...trial, verdict: 'failed', why: off.reason ?? off.module };
    else if (parts.every((p) => p.state === 'ready')) {
      this.#trial = { ...trial, verdict: 'good' };
      this.files.forgetStarts(j.to);
    }
  }
  async #beginTrial(j: UpdateJournal): Promise<void> {
    FAULT: await faultAt('before_update_tried');
    this.files.write({ ...(this.files.journal() ?? j), step: 'trial' });
    // It is whole, so the way back leads here and no longer to the build before that one.
    dropEarlier(this.#p.root);
    this.#h.store.tx((t) => {
      this.#say(t, { state: 'trial', version: j.to });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
    if (this.#hasOldCopy(j)) this.#tell('update_new_key', NEW_KEY);
    this.#trial = { worked: 0, verdict: 'open' };
    this.#h.log.info('update.trial', { version: j.to });
    FAULT: await faultAt('after_update_tried');
  }

  async #giveUp(why: Why, version: string): Promise<void> {
    const isByHand = why === 'by_hand';
    await this.#withoutSwitch((t) => {
      rows.putNight(t, null, this.#h.clock.now());
      if (why === 'withdrawn') rows.putOffer(t, null, this.#h.clock.now());
      if (isByHand) rows.putKept(t, null, this.#h.clock.now());
      this.#say(t, { state: 'refused', version, reason: why });
      this.#audit(t, { what: 'refused', version, reason: why });
      const text = FORGED.has(why)
        ? `A build that called itself version ${version} was refused. ${WHY[why]} Nothing was changed.`
        : isByHand
          ? `Version ${version} is not there any more. ${WHY[why]}`
          : `Version ${version} was not installed. ${WHY[why]} Nothing was changed.`;
      putNotice(t, { code: FORGED.has(why) ? 'update_forged' : 'update_refused', text });
      if (FORGED.has(why))
        t.append({ type: 'health.changed', payload: { component: 'update', state: 'refused', detail: why } });
    });
    if (isByHand) this.files.keep(null);
    keepSnapshotOf(this.#p.root, this.files.kept()?.from);
    this.#over();
  }

  /** A retry waits without holding any work. File and audit errors must not strand a parked run either. */
  async #withoutSwitch(record: (t: Tx) => void): Promise<void> {
    const { store } = this.#h;
    try {
      store.tx((t) => {
        record(t);
        this.#goOn(t);
      });
    } finally {
      try {
        if (store.readTx((r) => isHeldBy(r, 'update')))
          store.tx((t) => {
            // A failed refusal transaction must not leave the resume guard at "installing".
            if (rows.stateIn(t)?.state === 'installing') rows.clearState(t, this.#h.clock.now());
            this.#goOn(t);
          });
      } finally {
        await this.#h.port('pauseSwitch').after();
      }
    }
  }
  /** The bots work again already, so a purge may have come in the last moment: nothing may lie between the two. */
  #over(how?: 'and goes on'): void {
    if (this.#owesCopy()) {
      dropSnapshot(this.#p.root);
      this.#wayGone();
    }
    this.files.done('journal', how);
  }

  async #wentBack(j: UpdateJournal, why: Why): Promise<void> {
    dropSnapshot(this.#p.root);
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      rows.putNight(t, null, now);
      this.#say(t, { state: 'went_back', version: j.to, reason: why });
      this.#audit(t, { what: 'went_back', version: j.from, from: j.to, reason: why });
      // The build before this one went when the new one was put in place.
      rows.putKept(t, null, now);
      notInMorning(t, 'update');
      const text = `Version ${j.to} did not stay, so ${j.from} runs again and nothing was lost. ${WHY[why]}`;
      putNotice(t, { code: 'update_went_back', text });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
    this.files.keep(null);
    this.#over();
  }

  async #isGood(j: UpdateJournal, seen: UpdateSeen): Promise<void> {
    const newSchema = isNewSchema(j);
    // What was purged meanwhile is still in the copy, or the vault has a key that the copy does not know. It goes now, and
    // a way back that needs it goes too.
    const owes = this.#owesCopy();
    const hasWay = seen.previous === j.from && !(owes && newSchema);
    const allowed = this.#h.port('hostStatus').health()?.namespaces ?? [];
    const lost = j.allowed.filter((name) => allowed.some((n) => n.name === name && n.permission !== 'ok'));
    FAULT: await faultAt('before_update_settled');
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      this.#say(t, { state: 'good', version: j.to });
      this.#audit(t, { what: 'good', version: j.to, from: j.from, newSchema, lost });
      rows.putKept(t, hasWay ? { version: j.from, until: now + KEPT_MS, newSchema } : null, now);
      rows.putOffer(t, null, now);
      this.#tellWhatIsNew(t, j.to, now);
      if (lost.length > 0) {
        const text = `macOS no longer allows this after the update: ${lost.join(', ')}. These parts are off until you allow them again at the Mac.`;
        putNotice(t, { code: 'update_grants_lost', text });
      }
      this.#goOn(t);
    });
    FAULT: await faultAt('after_update_settled');
    await this.#h.port('pauseSwitch').after();
    if (owes || !hasWay) dropSnapshot(this.#p.root);
    else dropEarlier(this.#p.root);
    this.files.keep(hasWay ? { ...j, newSchema } : null);
    this.#trial = null;
    this.#h.log.info('update.good', { version: j.to, ms: this.#h.clock.now() - j.startedAt });
    this.#over();
  }

  /** One line in the next morning card. Each note and what each bot got stands on the page. */
  #tellWhatIsNew(t: Tx, version: string, now: number): void {
    const news = this.#h
      .optional('botUpdates')
      ?.said(t)
      .news.find((n) => n.version === version);
    const first = news?.notes[0];
    const words =
      first === undefined ? '' : `${first.name === undefined ? '' : `${first.name}: `}${first.text} `;
    const text = `${words}"Update" has all that is new.`;
    forMorning(t, 'update', { title: `Version ${version} of Xinu Bot is in place`, text }, now);
  }

  /** The update holds it no longer. What the owner or the Mac holds stays so. */
  #goOn(t: Tx): void {
    const own = holdsOf(t).find((h) => h.holder === 'update');
    if (own === undefined) return;
    try {
      t.savepoint(() => this.#h.port('pauseSwitch').write(t, false, own.by));
    } catch (e) {
      this.#h.log.error('update.resume', e);
    }
  }

  // -- The way back

  acceptBack(t: Tx, body: Rollback, authority: OwnerSigned): void {
    // In its trial a build may be left at any time. What watches it then lets go.
    const isTrial = this.#trial !== null && !this.#leaves && this.files.back() === null;
    if (isTrial) this.#macStays(t);
    else this.#free(t);
    const to = this.#previous(t);
    if (to === null)
      throw new XinuError('not_found', 'there is no build to go back to', { reason: 'no_previous' });
    // What the owner loses is part of what was signed.
    if (body.version !== to.version || body.dataFrom !== to.dataFrom) throw other();
    if (this.#p.waits === null) this.#say(t, { state: 'installing', version: to.version });
    this.#audit(t, {
      what: 'back_signed',
      version: to.version,
      keyId: authority.keyId,
      dataFrom: to.dataFrom ?? 0,
    });
    openOf(t).afterCommit.push(() => {
      const watch = this.#work;
      this.#leaves = true;
      this.#begin(async () => {
        await watch;
        await this.#back(to.version, to.dataFrom, authority);
        // It was not taken, so the trial goes on.
        this.#leaves = false;
        const j = this.files.journal();
        if (isTrial && j !== null && !this.#stop.signal.aborted) await this.#tryOut(j);
      });
    });
  }

  /** The build before waits, and the newer one gets one more try. That costs no data, so it needs no signature. */
  acceptAgain(t: Tx): void {
    const version = this.#newer();
    if (version === null)
      throw new XinuError('not_found', 'there is no newer build to try again', { reason: 'no_previous' });
    this.#free(t);
    this.#say(t, { state: 'installing', version });
    this.#audit(t, { what: 'again', version });
    openOf(t).afterCommit.push(() => this.#begin(() => this.#tryAgain()));
  }
  async #tryAgain(): Promise<void> {
    let why: Why = 'not_placed';
    try {
      await this.#h.port('helper').call('system.update.again', {});
      await this.#wait(HANDOVER_MS);
    } catch (e) {
      this.#h.log.error('update.again', e);
      why = whyOf(e, why);
      if (e instanceof XinuError && e.code === 'outcome_unknown') await this.#wait(HANDOVER_MS);
    }
    if (!this.#stop.signal.aborted) this.sayWaits(why);
  }

  async #back(to: string, dataFrom: number | undefined, authority: OwnerSigned): Promise<void> {
    const { waits, version } = this.#p;
    const { clock } = this.#h;
    const swaps = waits === null;
    try {
      if (swaps) await this.#h.port('engine').pause('rollback', clock.now() + AWAY_MS);
      const { epoch, ...left } = this.#leftBy(dataFrom);
      const j: BackJournal = {
        ...{ v: 1, step: 'asked', startedAt: clock.now(), swaps },
        ...{ from: waits?.journal.to ?? version(), to, minEpoch: epoch + 1 },
        ...(dataFrom === undefined ? {} : { dataFrom, ...left }),
      };
      FAULT: await faultAt('before_update_back_asked');
      this.files.writeBack(j);
      FAULT: await faultAt('after_update_back_asked');
      await this.#h.port('helper').call('system.update.back', { authority });
      if (!swaps) {
        FAULT: await faultAt('before_update_back_agreed');
        this.files.writeBack({ ...j, step: 'agreed' });
        FAULT: await faultAt('after_update_back_agreed');
        // The next start puts the data back, before anything reads it.
        return this.#p.shutdown();
      }
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      this.#h.log.error('update.back', e);
      if (!(e instanceof XinuError && e.code === 'outcome_unknown' && swaps))
        return this.#surelyStays(to, whyOf(e, 'not_placed'));
    }
    await this.#wait(HANDOVER_MS);
    if (!this.#stop.signal.aborted) await this.#surelyStays(to, 'not_placed');
  }
  /**
   * The bots stand still and nothing else may begin until this is written down, and a trial would wait for ever. So what
   * cannot be written now is written later.
   */
  async #surelyStays(version: string, why: Why): Promise<void> {
    while (!this.#stop.signal.aborted) {
      try {
        return await this.#stays(version, why);
      } catch (e) {
        this.#h.log.error('update.back_stays', e);
        await this.#wait(MINUTE);
      }
    }
  }

  /** What has to be known of the data that goes, while it can still be read. */
  #leftBy(dataFrom: number | undefined): Left {
    const { waits, root } = this.#p;
    const { store, clock } = this.#h;
    if (waits !== null) return leftOrAll(waits.root, waits.database, waits.note);
    return store.readTx((r) => leftNow(r, root, store.head().epoch, dataFrom ?? clock.now()));
  }

  /** The owner's way back was not taken, and what runs goes on. */
  async #stays(version: string, why: Why): Promise<void> {
    this.files.done('back');
    if (this.#p.waits !== null) return this.sayWaits();
    this.#h.store.tx((t) => {
      this.#say(t, { state: 'refused', version, reason: why });
      this.#audit(t, { what: 'back_refused', version, reason: why });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
  }

  // -- At a start

  sayWaits(why?: Why): void {
    const { waits } = this.#p;
    if (waits === null) return;
    const reason = why ?? (isWhy(this.#seen?.reason) ? this.#seen.reason : 'not_good');
    this.#h.store.tx((t) => this.#say(t, { state: 'waits_for_owner', version: waits.journal.to, reason }));
  }

  /** What the last process left. It is judged by what lies on the disk and what Xinu Host says, never by a guess. */
  async settle(): Promise<void> {
    await this.see();
    // This is a later try, and what lies there now is of this process.
    if (this.#work !== null) return;
    const back = this.files.back();
    if (this.#p.waits !== null) {
      // The one that was asked for before this start had no yes that is known: the owner signs again.
      if (back !== null) this.files.done('back');
      return this.sayWaits();
    }
    this.files.dropListener();
    if (back !== null) {
      if (!isTaken(back, this.#p.version())) await this.#stays(back.to, 'interrupted');
      else this.#isBack(back);
    }
    this.takeAgain();
    const j = this.files.journal();
    // The new build was good, and then it fell and fell: Xinu Host has put this one back.
    const kept = this.files.kept();
    const { to, state: about, reason } = this.#seen ?? {};
    const isLeft = (about === 'returned' || about === 'back') && reason !== undefined && to === kept?.to;
    if (kept !== null && isLeft && kept.from === this.#p.version())
      return this.#wentBack(kept, isWhy(reason) ? reason : 'not_good');
    const state = this.#h.store.readTx(rows.stateIn);
    const night = this.#h.store.readTx(rows.nightIn);
    // Only before the handover can the original order still be here. night() checks Xinu Host,
    // the deadline and quiet hours again after the hold has been released.
    if (
      night !== null &&
      state?.version === night.release.version &&
      (j === null
        ? rows.isUnderWay(state)
        : j.step !== 'trial' &&
          j.from === this.#p.version() &&
          j.digest === night.release.sha256 &&
          j.until === night.until)
    )
      return this.#resumeNight(night);
    if (j !== null && j.step !== 'preparing')
      return this.#begin(() => (j.to === this.#p.version() ? this.#tryOut(j) : this.#follow(j, 0)));
    if (j !== null || rows.isUnderWay(state))
      await this.#giveUp('interrupted', j?.to ?? state?.version ?? '');
  }

  #isBack(back: BackJournal): void {
    const { root } = this.#p;
    const { dataFrom, added = {}, went, taken = {}, unread = [] } = back;
    // The bots wait for what comes below, and nothing here is worth that: `tidy` drops the copy, and the page shows what
    // lies aside also without a note.
    const mayFail = (does: () => void): void => {
      try {
        does();
      } catch (e) {
        this.#h.log.error('update.back_note', e);
      }
    };
    mayFail(() => {
      dropSnapshot(root);
    });
    const id = String(back.startedAt);
    const isAside = dataFrom !== undefined && existsSync(asideOf(root, id));
    // The newer build may have fallen before a purge had gone through its database.
    const holds = isAside && this.files.owesPurge();
    if (isAside)
      mayFail(() => {
        writeAside(root, {
          ...{ v: 1, id, from: back.from, dataFrom, added, size: sizeOf(asideOf(root, id)) },
          ...(holds ? { holdsPurged: true as const } : {}),
        });
      });
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      rows.putNight(t, null, now);
      this.#say(t, { state: 'went_back', version: back.from });
      this.#audit(t, { what: 'back', version: back.to, from: back.from, dataFrom: back.dataFrom ?? 0 });
      rows.putKept(t, null, now);
      rows.addAgain(t, taken, now);
      if (isAside) {
        const text = `Your data is as it was before version ${back.from}. What came after that is not lost: it lies aside on this Mac until you delete it. "Update" says how much it is.${wentWords(went, ownerZone(t))}${unread.some((kind) => kind !== 'features') ? UNREAD : ''}${taken.features?.includes(ALL) === true ? ALL_OFF : ''}`;
        putNotice(t, { code: 'update_aside', text });
        try {
          t.savepoint(() => this.#tellHandWork(t, back));
        } catch (e) {
          // It ends what the owner has signed, and that does not hang on a card.
          this.#h.log.error('update.hand_work', e);
        }
        if (holds) putNotice(t, { code: 'update_holds_aside', text: HOLDS_ASIDE });
        if (this.files.hasNewKey())
          putNotice(t, {
            ...{ code: 'update_old_key', text: OLD_KEY, actions: ['open', 'ack'] },
            opens: { place: 'lost_device' },
          });
      }
      // It always starts paused, and only the owner ends that.
      this.#h.port('pauseSwitch').write(t, true, WAY_BACK);
    });
    this.files.keep(null);
    this.files.done('journal');
    this.files.done('back');
  }

  /** What the owner had changed by hand has a card of its own, in each chat with the names that may stand there. */
  #tellHandWork(t: Tx, { startedAt, edits = [], lies = [] }: BackJournal): void {
    const id = String(startedAt);
    const found = handWorkIn(asideOf(this.#p.root, id));
    const thread = noticeThread(t);
    if (thread === null) return;
    const { first, spacesOf } = this.#naming(t, thread);
    const texts = handWords({ found, id, first, edits, lies }, spacesOf);
    for (const [space, text] of texts) {
      const threadId = space === first ? thread : noticeThread(t, [space]);
      if (threadId !== null)
        putNotice(t, { code: 'update_hand_work', text, threadId, labels: ofSpace(space) });
    }
  }

  /** A module says how a kind of its own is taken away again. */
  onAgain(kind: TakenKind, fn: TakeAgain): void {
    this.#again.on(kind, fn);
  }
  takeAgain(): void {
    this.#again.begin();
  }
  /** What is still to be put to rest after a way back, in words for the owner. Null: nothing holds "Resume" up. */
  restHoldsUp(r: Reader): string | null {
    const held = this.#again.holdsUp(r);
    if (held !== null) return held;
    // Until this is read nobody knows what there is to put to rest.
    return this.files.back() === null ? null : 'The way back is not finished yet. Try it again in a minute';
  }

  /** Each hour: the time of the build before is over, or a copy lies there that nothing needs. */
  tidy(): void {
    if (this.#p.waits === null) this.takeAgain();
    const { store, clock } = this.#h;
    if (this.#work !== null) return;
    const { files } = this;
    // Whatever ended an update, nothing stays held in its name once there is none.
    const isOver = files.journal() === null && files.back() === null;
    if (this.#p.waits === null && isOver && store.readTx((r) => isHeldBy(r, 'update'))) {
      store.tx((t) => this.#goOn(t));
      this.#h
        .port('pauseSwitch')
        .after()
        .catch((e: unknown) => this.#h.log.error('update.resume', e));
    }
    const isNeeded = [files.kept(), files.journal(), files.back()].some((j) => j !== null);
    if (this.#p.waits === null && !isNeeded) {
      // No journal here says when the operator puts the next build in place, so there the copy has its week.
      if (this.#isHosted()) dropOlder(files.root, clock.now() - KEPT_MS);
      else dropSnapshot(files.root);
    }
    const kept = store.readTx((r) => rows.keptIn(r));
    if (kept === null || kept.until > clock.now()) return;
    if (snapshotNote(this.#p.root)?.version === kept.version) dropSnapshot(this.#p.root);
    this.files.keep(null);
    store.tx((t) => rows.putKept(t, null, clock.now()));
  }

  /**
   * What was purged is gone from here too, and a way back that needs the copy is then no longer offered (L33, rule 9).
   * While an update is under way its way back is not taken from it: the copy goes when that is over, and if it is used
   * instead, the ledger takes the same things out of it again (R-542). The owner hears that.
   */
  purged(tombstoneId: string): void {
    const { files } = this;
    if (this.#again.isOurs(tombstoneId)) return;
    if (notePurge(files.root)) this.#tell('update_holds_aside', HOLDS_ASIDE);
    if (files.journal() === null) {
      dropSnapshot(files.root);
      if (this.#p.waits === null) this.#wayGone();
      return;
    }
    if (files.owesPurge()) return;
    files.owePurge();
    this.#tell('update_holds_copy', HOLDS_COPY);
  }
  /** Whether the copy goes when the update is over, as it holds what it should not or lacks what it needs. */
  #owesCopy(): boolean {
    return this.files.owesPurge() || this.files.hasNewKey();
  }
  /** In this build, whose way back would need the copy. */
  #hasOldCopy(j: UpdateJournal | null): boolean {
    return j !== null && isNewSchema(j) && this.#p.waits === null && this.files.hasNewKey();
  }

  /**
   * Whether the vault may get another key now. The data from before an update does not know a later one, so while an
   * update is under way the change waits until that has settled. `isUrgent`: somebody has the key who may no longer open
   * the vault. That waits for nothing but a way back that the owner has signed, or has still to choose.
   */
  keyMayChange(r: Reader, isUrgent: boolean): boolean {
    const { files } = this;
    if (this.#p.waits !== null || this.#leaves || files.back() !== null) return false;
    return isUrgent || (this.#work === null && files.journal() === null && !rows.isUnderWay(rows.stateIn(r)));
  }
  /** In the step that keeps the new key, before Xinu Host takes it: from here on nothing leads back to older data. */
  keyChanges(r: Reader, isUrgent: boolean): void {
    const { files } = this;
    if (!this.keyMayChange(r, isUrgent))
      throw new XinuError('conflict', 'This can be changed once the update has settled.', {
        reason: 'update_unsettled',
      });
    const j = files.journal();
    if (j !== null) {
      const isKnown = files.hasNewKey();
      files.noteNewKey();
      if (!isKnown && j.step === 'trial' && this.#hasOldCopy(j)) this.#tell('update_new_key', NEW_KEY);
      return;
    }
    const kept = files.kept();
    if (!this.#isHosted() && (kept === null || !isNewSchema(kept))) return;
    dropSnapshot(files.root);
    if (kept === null) return;
    this.#wayGone();
    this.#tell('update_new_key', NEW_KEY);
  }
  /** The caller may be in the middle of its own transaction. */
  #tell(code: string, text: string): void {
    queueMicrotask(() => {
      try {
        this.#h.store.tx((t) => putNotice(t, { code, text }));
      } catch (e) {
        this.#h.log.error('update.purge', e);
      }
    });
  }
  #isHosted(): boolean {
    return this.#h.optional('installation')?.hosted() === true;
  }
  /** Without its copy a build that reads another schema cannot come back by itself. */
  #wayGone(): void {
    const kept = this.files.kept();
    if (kept !== null && isNewSchema(kept)) this.files.keep(null);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#work;
    await this.#again.over();
    try {
      this.#looksOnceMore();
    } catch (e) {
      // What was written down when the owner signed stands.
      this.#h.log.error('update.back_last_look', e);
    }
  }
  /** The owner could still change something between their word and the end of this build, which the older one would lose. */
  #looksOnceMore(): void {
    const back = this.files.back();
    if (back?.dataFrom === undefined || !back.swaps || back.from !== this.#p.version()) return;
    const { epoch, ...left } = this.#leftBy(back.dataFrom);
    this.files.writeBack({ ...back, minEpoch: epoch + 1, ...left });
  }

  // -- Parts

  #say(t: Tx, s: Omit<UpdateState, 'at'>): void {
    rows.putState(t, { ...s, at: this.#h.clock.now() });
  }
  #audit(t: Tx, body: Parameters<ReturnType<typeof auditOf>['append']>[1]['body']): void {
    auditOf(this.#h).append(t, { kind: 'update', body });
  }
  #wait(ms: number): Promise<void> {
    const { signal } = this.#stop;
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const timer = this.#h.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', stop);
        resolve();
      });
      const stop = (): void => {
        timer.cancel();
        resolve();
      };
      signal.addEventListener('abort', stop, { once: true });
    });
  }
}
/** Of the build that has just come: whether it has changed the database. */
const isNewSchema = (j: UpdateJournal): boolean => shippedMigrations().length !== j.migrations;
const auditOf = (h: Host) => h.port('audit');

/** Whether Xinu Host has agreed: it said so, or the build that was asked for runs. */
export const isTaken = (b: BackJournal, version: string): boolean =>
  b.step !== 'asked' || (b.swaps && b.to === version);
