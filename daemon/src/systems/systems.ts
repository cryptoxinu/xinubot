import type { Labels } from '@xinu/proto';
import type { HomeChange } from '../bots/home-repo.ts';
import { putNotice } from '../engine/health.ts';
import { type Audience, audienceOfThreads, keepSystemAudience } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import { FREE_A_DAY, countFree, freeMade } from '../scheduler/free-count.ts';
import { automationsWhere } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { audienceOf, isHeard, isShared, isVersionHeard, privateTalkOf } from './audience.ts';
import type { MovedAway } from './failed.ts';
import { healthOf } from './health.ts';
import { oweHistory, systemOf } from './history.ts';
import { SYSTEM_JOB, paramsOf } from './job.ts';
import { MANIFEST, automationSlug, folderOf, manifestText } from './manifest.ts';
import { dropLostPages, dropPages } from './page-rows.ts';
import type { SystemParts } from './parts.ts';
import { hasAccess, isBare, isSignedFor, reachOf, readsTheirs, wouldLeave } from './reach.ts';
import {
  type Right,
  type State,
  type Stored,
  type SystemId,
  type Version,
  dropRows,
  findSystem,
  findVersion,
  putSystem,
  systemsWhere,
  versionsOf,
} from './rows.ts';
import { dropSigned, signedBefore } from './signed.ts';
import { plain } from './words.ts';

/** A removed system can be brought back for so long. */
const KEPT_MS = 30 * 24 * 3_600_000;
/** Runs are kept so long, for "what was it last year". */
const RUNS_KEPT_MS = 400 * 24 * 3_600_000;
export const CHANGED = 'system_changed';
/** Something in its code is in the vault now, and was taken out. */
export const CLEANED = 'system_cleaned';

/** Who puts a version in force or changes how it stands. */
export interface By {
  by: 'owner' | 'bot' | 'code';
  deviceId?: string;
  runId?: string;
  /** The owner has read that a device had a part in it that was never theirs, and wants it all the same. */
  evenSo?: boolean;
}

/** What is in force, and everything that hangs on it: its files, its steps and its rows, always in one transaction. */
export class Systems {
  readonly p: SystemParts;
  /** Set in `wire`: what else ends with a system. */
  onRemoved: (t: Tx, id: SystemId) => void = () => undefined;
  /** Another version is in force than before, or the first one. */
  onVersion: (t: Tx, now: Stored, v: Version, was: Stored | null) => void = () => undefined;
  onRestored: (t: Tx, id: SystemId, removedAt: number) => void = () => undefined;
  /**
   * It is in force and at work: what it still lacks from the owner is asked for. `isAnew`: this is another version, or the
   * owner has let it go on, so what they did not want to give before is asked for once more.
   */
  onReady: (t: Tx, s: Stored, v: Version, isAnew: boolean) => void = () => undefined;
  /** In the transaction that forgets old systems, before what is remembered of them goes. */
  onForgotten: (t: Tx) => void = () => undefined;
  /** The button of this card lets it go on, with this version. */
  onOffered: (t: Tx, s: Stored, cardId: string) => void = () => undefined;
  constructor(p: SystemParts) {
    this.p = p;
  }

  /**
   * By what right this version may run without the owner's signature. Null: they are asked. Free: each address was given
   * to its chat unchanged, and it reaches nothing else. Covered: all of it stood on a sheet that they signed, of an earlier
   * version or of this one before its tests held. Full access gives what is the owner's own.
   */
  rightOf(r: Reader, v: Version): Right | null {
    if (v.disowned === true) return null;
    const now = findSystem(r, v);
    const signed = now === null || now.state === 'removed' ? undefined : now.authority;
    if (isSignedFor(signed, v.draft)) return signed;
    const before = signedBefore(r, v, this.p.clock.now());
    if (isSignedFor(before, v.draft)) return before;
    const isNew = now === null || now.state === 'removed';
    if (isNew && freeMade(r, v.bot, this.p.clock.now()) >= FREE_A_DAY) return null;
    return this.#unsigned(r, v);
  }
  /** What needs nobody's name: addresses that were given, and what full access opens. */
  #unsigned(r: Reader, v: Version): Right | null {
    if (!v.draft.system.inputs.every((x) => v.given.some((g) => g.url === x))) return null;
    const reach = reachOf(v.draft);
    if (isBare(reach)) return { by: 'free' };
    return hasAccess(r, v.bot, reach) ? { by: 'access' } : null;
  }
  /** Throws for one that would carry something out of a space that is for this Mac only. */
  requireInside(r: Reader, v: Pick<Version, 'bot' | 'slug' | 'space' | 'draft'>): void {
    if (!wouldLeave(r, v)) return;
    throw new XinuError(
      'policy_blocked',
      readsTheirs(reachOf(v.draft))
        ? 'nothing leaves this space, so a system of it that reads something of the owner’s asks no site by itself'
        : 'nothing leaves this space, and this system has kept what it made from things of the owner’s, so no version of it asks a site by itself. One under another short name begins with nothing',
      { field: 'manifest.uses' },
    );
  }
  /**
   * Throws for a name that cannot be used, in words for the bot. `there`: who reads along. What is not for them is not
   * named, and neither is why: one of another space, and one of a private talk, sound the same.
   */
  requireName(r: Reader, id: SystemId, space: string, there?: Audience): void {
    const now = findSystem(r, id);
    const isStrange =
      (now !== null && (now.space !== space || (there !== undefined && !isHeard(r, there, now)))) ||
      (there !== undefined && versionsOf(r, id).some((v) => !isVersionHeard(r, there, v)));
    if (isStrange)
      throw new XinuError('conflict', 'this short name cannot be used. Use another', {
        field: 'manifest.slug',
      });
    if (now === null) return;
    // One that the owner cannot bring back without a signature gets it as any other version does.
    if (now.state === 'removed' && !this.#isUnsigned(r, now))
      throw new XinuError(
        'conflict',
        'a system with this short name was removed. The owner can bring it back for 30 days. For a new one use another name',
        {
          field: 'manifest.slug',
        },
      );
  }

  /** Puts a version in force. `isOn`: the owner says so now, so whatever had stopped it is over. */
  install(t: Tx, v: Version, right: Right, by: By, { isOn = by.by === 'owner' } = {}): Stored {
    this.requireName(t, v, v.space);
    this.requireInside(t, v);
    const now = this.p.clock.now();
    const was = findSystem(t, v);
    if (was === null && right.by !== 'signed') countFree(t, v.bot, now);
    const isSame = was?.digest === v.digest;
    const next = Number(
      t
        .prepare('SELECT ifnull(max(version), 0) + 1 AS n FROM system_versions WHERE bot = ? AND slug = ?')
        .get([v.bot, v.slug])?.['n'],
    );
    const version = v.version ?? next;
    // Whoever puts it in force now answers for it, so what was said of another device is over.
    t.prepare(
      `UPDATE system_versions SET version = ?, key_id = ?, device_id = ?, disowned = 0
       WHERE bot = ? AND slug = ? AND digest = ?`,
    ).run([
      ...[version, right.by === 'signed' ? (right.keyId ?? null) : null, by.deviceId ?? null],
      ...[v.bot, v.slug, v.digest],
    ]);
    const state: State = was === null || isOn ? 'on' : was.state;
    const s: Stored = {
      ...{ bot: v.bot, slug: v.slug, space: v.space, version, digest: v.digest, authority: right },
      previousDigest: isSame ? was.previousDigest : (was?.digest ?? null),
      ...{ state, reason: state === 'held' ? (was?.reason ?? null) : null, labels: v.labels },
      ...{ threadId: this.#talk(t, was, v), since: was?.state === state ? was.since : now },
      ...{ removedAt: null, createdAt: was?.createdAt ?? now },
    };
    // The other devices look again, and it is not there.
    if (was !== null && isShared(t, was) && s.threadId !== was.threadId) this.announce(t, was);
    this.#files(t, v, by);
    putSystem(t, s);
    keepSystemAudience(t, s, now);
    this.#steps(t, s, v, isOn);
    if (!isSame) this.onVersion(t, s, v, was);
    if (s.state === 'on') this.onReady(t, s, v, !isSame || isOn);
    dropSigned(t, s);
    if (typeof was?.removedAt === 'number') this.onRestored(t, s, was.removedAt);
    this.announce(t, s);
    return s;
  }
  /** A shared one that a private talk has changed is of that talk from now on: it holds what was said there. */
  #talk(r: Reader, was: Stored | null, v: Version): string {
    if (was === null || was.threadId === null) return v.threadId;
    const isMoved = isShared(r, was) && audienceOfThreads(r, [v.threadId]) !== 'space';
    return isMoved ? v.threadId : was.threadId;
  }
  #files(t: Tx, v: Version, by: By): void {
    const folder = folderOf(v);
    const wanted = new Map([
      [`${folder}/${MANIFEST}`, manifestText(v.draft.system)],
      ...Object.entries(v.draft.files).map(([path, text]) => [`${folder}/${path}`, text] as const),
    ]);
    const there = this.p.home().view(t)?.list(folder) ?? [];
    const files = [
      ...[...wanted].map(([path, text]) => ({ path, text })),
      ...there.filter((path) => !wanted.has(path)).map((path) => ({ path, text: null })),
    ];
    this.p.home().commitIn(t, {
      ...{ verb: there.length === 0 ? 'create' : 'edit', files, actor: actorOf(v.bot, by) },
      origin: v.labels.untrusted ? 'untrusted' : by.by === 'owner' ? 'owner' : 'agent',
    });
  }
  /** Each step has its automation, and one that the version does not have any more has none. */
  #steps(t: Tx, s: Stored, v: Version, isAsked: boolean): void {
    const wanted = new Set(v.draft.system.steps.map((x) => automationSlug(s.slug, x.name)));
    for (const id of this.#automations(t, s)) if (!wanted.has(id.slug)) this.p.jobs().drop(t, id);
    if (s.state !== 'on') return;
    for (const step of v.draft.system.steps)
      this.p.jobs().put(t, SYSTEM_JOB, paramsOf(s, step.name), {
        ...{ isAsked, bot: s.bot },
        ...(s.threadId === null ? {} : { threadId: s.threadId }),
      });
  }
  #automations(r: Reader, { bot, slug }: SystemId): AutomationId[] {
    return automationsWhere(r, "bot = ? AND provenance = 'system' AND slug GLOB ?", [
      bot,
      `sys-${slug}-*`,
    ]).filter(
      // `sys-a-b` is a step of `a`, and `sys-a-b-c` one of `a-b`.
      (x) => /^[a-z0-9]+$/.test(x.slug.slice(`sys-${slug}-`.length)),
    );
  }
  /** One that is private is told of in its talk, so no other device hears its name. */
  announce(t: Tx, s: Stored): void {
    const threadId = privateTalkOf(t, s);
    if (threadId === null && !isShared(t, s)) return;
    const { health } = healthOf(this.p, t, s);
    t.append({
      type: 'system.changed',
      ...(threadId === null ? {} : { threadId }),
      payload: { bot: s.bot, slug: s.slug, version: s.version, digest: s.digest, state: s.state, health },
    });
  }

  read(r: Reader, id: SystemId): Stored {
    const s = findSystem(r, id);
    if (s === null) throw new XinuError('not_found', 'no such system');
    return s;
  }
  #move(t: Tx, s: Stored, state: State, reason: string | null = null): Stored {
    const now = this.p.clock.now();
    const next = {
      ...{ ...s, state, reason, since: s.state === state ? s.since : now },
      removedAt: state === 'removed' ? now : null,
    };
    putSystem(t, next);
    return next;
  }

  /** Nothing of it starts any more, and what is at work now tells nothing. */
  halt(t: Tx, id: SystemId, state: 'paused' | 'stopped' | 'held', reason: string | null = null): Stored {
    const s = this.read(t, id);
    if (s.state === 'removed') throw new XinuError('conflict', 'this system was removed');
    if (s.state === state) return s;
    const next = this.#move(t, s, state, reason);
    for (const a of this.#automations(t, s)) this.p.halts(t, a);
    this.announce(t, next);
    return next;
  }
  /** The owner lets it go on, whatever had stopped it or one of its steps. */
  resume(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    if (s.state === 'removed')
      throw new XinuError('conflict', 'this system was removed: bring it back first');
    const v = this.#version(t, s, s.digest);
    // A tap lets go on what it may do by itself. For keys, sites and what is the owner's its right has to stand still.
    const right = isBare(reachOf(v.draft)) ? s.authority : this.#rightAgain(t, s, v);
    if (right === null)
      throw new XinuError('conflict', 'it needs your signature again: ask your bot to put it to work', {
        reason: 'needs_signature',
      });
    return this.install(t, v, right, by, { isOn: true });
  }
  #version(r: Reader, id: SystemId, digest: string | null): Version {
    const v = digest === null ? null : findVersion(r, id, digest);
    if (v === null)
      throw new XinuError('conflict', 'this version is not there any more', { reason: 'changed_since' });
    return v;
  }
  /** The same, to be put in force again. One that a stranger had a part in waits for the hand of the owner. */
  #ownVersion(r: Reader, id: SystemId, digest: string | null, by: By): Version {
    const v = this.#version(r, id, digest);
    if (v.disowned === true && !(by.by === 'owner' && by.evenSo === true))
      throw new XinuError(
        'conflict',
        'a device that was never the owner’s had a part in that version. Only the owner can put it in force again, on the page of the system',
        { reason: 'device' },
      );
    return v;
  }
  /** By what right it may read again what this version of it reads. Null: the owner has to sign for that. */
  #rightAgain(r: Reader, { authority }: Pick<Stored, 'authority'>, v: Version): Right | null {
    return isSignedFor(authority, v.draft) ? authority : this.#unsigned(r, v);
  }
  #isUnsigned(r: Reader, s: Stored): boolean {
    const v = findVersion(r, s, s.digest);
    return v !== null && this.#rightAgain(r, s, v) === null;
  }
  /** Back to the version before. The same again takes that back. */
  rollBack(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    const v = this.#ownVersion(t, s, s.previousDigest, by);
    const right = this.#rightAgain(t, s, v);
    if (right === null)
      throw new XinuError('conflict', 'the version before reaches things that need your signature again', {
        reason: 'needs_signature',
      });
    return this.install(t, v, right, by, { isOn: false });
  }
  remove(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    if (s.state === 'removed') return s;
    const next = this.#move(t, s, 'removed');
    this.#clear(t, s, by);
    this.onRemoved(t, s);
    this.announce(t, next);
    return next;
  }
  #clear(t: Tx, s: SystemId, by: By): void {
    for (const a of this.#automations(t, s)) this.p.jobs().drop(t, a);
    const files = (this.p.home().view(t)?.list(folderOf(s)) ?? []).map((path) => ({ path, text: null }));
    if (files.length > 0)
      this.p.home().commitIn(t, { verb: 'remove', files, actor: actorOf(s.bot, by), origin: 'owner' });
  }
  restore(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    if (s.state !== 'removed') return s;
    const v = this.#ownVersion(t, s, s.digest, by);
    const right = this.#rightAgain(t, s, v);
    if (right === null)
      throw new XinuError(
        'conflict',
        'it reaches things that need your signature again: ask your bot to put it to work, and you get them to sign',
        { reason: 'needs_signature' },
      );
    this.#move(t, s, 'stopped');
    const back = this.install(t, v, right, by, { isOn: true });
    this.onRestored(t, s, s.removedAt ?? 0);
    return back;
  }

  /** Its files are not the ones that were checked. It stands still, and the owner is told once. */
  changedOnDisk(t: Tx, id: SystemId): void {
    const s = this.read(t, id);
    if (s.state !== 'on') return;
    this.halt(t, s, 'held', 'changed');
    this.#tell(
      t,
      s,
      'waits for you: its files were changed after they were checked. Say first whether that change stays, then let it go on: it runs as it was checked.',
    );
  }
  /** Of a page that is somewhere else now, once for each place that it is sent on to. */
  movedAway(t: Tx, id: SystemId, { from, to }: MovedAway): void {
    const s = this.read(t, id);
    const log = `${from} sends on to ${to}`;
    const isTold = t
      .prepare('SELECT 1 AS n FROM system_runs WHERE bot = ? AND slug = ? AND digest = ? AND log = ? LIMIT 1')
      .get([s.bot, s.slug, s.digest, log]);
    if (isTold !== undefined) return;
    this.#tell(
      t,
      s,
      `got no page: ${plain(from)} sends on to ${plain(to)}. That is another site, and you have not signed it, so nothing was read there. Ask your bot to read that address from now on, and you get it to sign.`,
      { ...s.labels, untrusted: true },
    );
  }
  /** `offers`: what the button says that lets it go on. */
  #tell(t: Tx, s: Stored, what: string, labels: Labels = s.labels, offers?: string): void {
    const name = findVersion(t, s, s.digest)?.draft.system.name ?? s.slug;
    const own = s.threadId !== null && isOpen(t, s.threadId) ? s.threadId : null;
    // The notices that everybody sees are no place for one that is private.
    const threadId = own ?? (isShared(t, s) ? null : this.#talkOfStep(t, s));
    if (threadId === null && !isShared(t, s)) return;
    const card = putNotice(t, {
      ...{ text: `“${name}” ${what}`, labels },
      ...(offers === undefined
        ? { code: CHANGED, actions: ['open', 'ack'] }
        : { code: CLEANED, actions: ['other', 'ack'], other: { label: offers } }),
      ...(threadId === null ? {} : { threadId }),
    });
    if (offers !== undefined && card !== null) this.onOffered(t, s, card);
  }
  /** Where a step of it reports. */
  #talkOfStep(t: Tx, s: Stored): string | null {
    const [step] = this.#automations(t, s);
    return step === undefined ? null : this.p.talkOf(t, step);
  }

  /**
   * After a start, and after whatever may have taken something away: a system whose version is gone ends with it, a step
   * without its automation gets it, and an automation or a folder without its system goes. Each in a transaction of its
   * own.
   */
  settle(): void {
    const store = this.p.store();
    const each = (fn: (t: Tx) => void): void => {
      try {
        store.tx(fn);
      } catch (e) {
        this.p.log().error('systems.settle', e);
      }
    };
    const [all, orphans] = store.readTx((r) => {
      const all = systemsWhere(r);
      const own = new Set(all.flatMap((s) => this.#automations(r, s)).map((x) => `${x.bot}/${x.slug}`));
      const jobs = automationsWhere(r, "provenance = 'system' AND slug GLOB 'sys-*'");
      return [all, jobs.filter((x) => !own.has(`${x.bot}/${x.slug}`))];
    });
    for (const id of orphans) each((t) => this.p.jobs().drop(t, id));
    for (const id of this.#folders()) each((t) => this.#forget(t, id));
    for (const { bot, slug } of all) {
      const [s, v, cleaned] = store.readTx((r) => {
        const s = findSystem(r, { bot, slug });
        if (s === null) return [null, null, null];
        const v = findVersion(r, s, s.digest);
        // `cleanVersion` leaves it its number.
        return [s, v, v === null ? versionsOf(r, s).find((x) => x.version === s.version) : null];
      });
      if (s === null) continue;
      if (cleaned != null) each((t) => this.#cleaned(t, s, cleaned));
      else if (v === null) each((t) => this.#endOfVersion(t, s));
      else if (store.readTx((r) => s.threadId !== null && !isThere(r, s.threadId)))
        each((t) => this.#rehouse(t, s, v));
      else if (s.state === 'on' && this.#lacks(s, v))
        each((t) => {
          // From another device the owner has ended all the private work of one that is theirs no more.
          if (isLeft(t, s)) this.remove(t, s, { by: 'code' });
          else this.#steps(t, s, v, false);
        });
    }
  }
  /**
   * Something in its code is in the vault now and was taken out of it. What is left was never tried, so one that ran waits
   * for one tap of the owner, and nothing of it is lost.
   */
  #cleaned(t: Tx, was: Stored, v: Version): void {
    oweHistory(t, this.p.clock.now());
    const s: Stored = { ...was, digest: v.digest };
    putSystem(t, s);
    dropLostPages(t, this.p.blobs());
    if (s.state === 'removed') return;
    this.#files(t, v, { by: 'code' });
    if (s.state !== 'on') {
      this.#tell(t, s, 'had something in its code that is in your vault now. It was taken out of the code.');
      return this.announce(t, s);
    }
    const held = this.halt(t, s, 'held', 'secret');
    this.#tell(
      t,
      held,
      'waits for you: something in its code is in your vault now and was taken out. It can go on without that.',
      s.labels,
      'Go on without it',
    );
  }
  /** Without the version in force it cannot run. The owner is told, with the way on from there. */
  #endOfVersion(t: Tx, was: Stored): void {
    oweHistory(t, this.p.clock.now());
    this.#end(t, was);
    if (was.state === 'removed') return;
    const why = 'has ended: something that is in your vault now stood in the way it was built.';
    const s = findSystem(t, was);
    const v = s === null ? null : findVersion(t, s, s.digest);
    if (s !== null && v !== null && v.disowned !== true && this.#rightAgain(t, s, v) !== null)
      this.#tell(t, s, `${why} The version before does not have it.`, s.labels, 'Use the version before');
    else this.#tell(t, s ?? was, `${why} Ask your bot to build it again without that.`);
  }
  /** The owner has tapped the button of such a line. */
  goOn(t: Tx, id: SystemId, digest: string, by: By): void {
    const s = findSystem(t, id);
    if (s?.digest !== digest || (s.state !== 'removed' && s.state !== 'held'))
      throw new XinuError('conflict', 'it has changed since', { reason: 'changed_since' });
    if (s.state === 'removed') this.restore(t, s, by);
    else this.resume(t, s, by);
  }
  /** Those that a purge has left: it takes the rows and knows nothing of the folder. */
  #folders(): SystemId[] {
    return this.p.store().readTx((r) => {
      const found = (this.p.home().view(r)?.list('bots') ?? []).flatMap((path) => systemOf(path) ?? []);
      const each = new Map(found.map((id) => [`${id.bot}/${id.slug}`, id]));
      return [...each.values()].filter((id) => findSystem(r, id) === null);
    });
  }
  #forget(t: Tx, id: SystemId): void {
    if (findSystem(t, id) !== null) return;
    this.onRemoved(t, id);
    this.#clear(t, id, { by: 'code' });
    this.#leave(t, id);
  }
  /**
   * The version in force went with its talk. One before it, of another talk, is not taken with it: it counts as removed, and
   * the owner can bring it back.
   */
  #leave(t: Tx, id: SystemId, was?: Right): void {
    const [v] = versionsOf(t, id)
      .filter((x) => x.version !== null)
      .sort((a, b) => Number(b.version) - Number(a.version));
    if (v === undefined) return this.#dropAll(t, id);
    const now = this.p.clock.now();
    const s: Stored = {
      ...{ bot: v.bot, slug: v.slug, space: v.space, version: Number(v.version), digest: v.digest },
      // Else it ran under a signature, and the sheet of that signature is gone.
      authority: this.#unsigned(t, v) ?? (was?.by === 'signed' ? was : { by: 'signed', inputs: [] }),
      ...{ previousDigest: null, state: 'removed', reason: null, labels: v.labels, threadId: v.threadId },
      ...{ since: now, removedAt: now, createdAt: v.createdAt },
    };
    putSystem(t, s);
    dropLostPages(t, this.p.blobs());
    this.announce(t, s);
  }
  #dropAll(t: Tx, id: SystemId): void {
    dropPages(t, this.p.blobs(), 'bot = ? AND slug = ?', [id.bot, id.slug]);
    dropRows(t, id);
  }
  /** The talk that made it is gone, and the version in force is of another one: it goes on there. */
  #rehouse(t: Tx, was: Stored, v: Version): void {
    const s: Stored = { ...was, threadId: v.threadId };
    putSystem(t, s);
    const stood = this.#automations(t, s).filter((id) => this.p.jobs().isStopped(t, id));
    for (const a of this.#automations(t, s)) this.p.jobs().drop(t, a);
    this.#steps(t, s, v, true);
    // What the owner had stopped by itself still stands.
    if (s.state === 'on') for (const a of stood) this.p.jobs().halt(t, a);
    this.announce(t, s);
  }
  #lacks(s: Stored, v: Version): boolean {
    return this.p.store().readTx((r) => {
      const there = new Set(this.#automations(r, s).map((x) => x.slug));
      return v.draft.system.steps.some((x) => !there.has(automationSlug(s.slug, x.name)));
    });
  }
  #end(t: Tx, s: Stored): void {
    if (s.state !== 'removed') this.onRemoved(t, s);
    this.#clear(t, s, { by: 'code' });
    if (findVersion(t, s, s.digest) === null && s.state !== 'removed') {
      t.prepare('DELETE FROM systems WHERE bot = ? AND slug = ?').run([s.bot, s.slug]);
      this.#leave(t, s, s.authority);
    } else this.#dropAll(t, s);
  }
  /** What is kept for a time only: a removed system, a draft that nobody kept, and very old runs. */
  upkeep(): void {
    const now = this.p.clock.now();
    this.p.store().tx((t) => {
      for (const s of systemsWhere(t, "state = 'removed' AND removed_at < ?", [now - KEPT_MS]))
        this.#end(t, s);
      t.prepare(
        `DELETE FROM system_versions WHERE created_at < ? AND (version IS NULL OR NOT EXISTS (
           SELECT 1 FROM systems s WHERE s.bot = system_versions.bot AND s.slug = system_versions.slug))`,
      ).run([now - KEPT_MS]);
      dropLostPages(t, this.p.blobs());
      t.prepare('DELETE FROM system_runs WHERE created_at < ?').run([now - RUNS_KEPT_MS]);
      this.onForgotten(t);
      // What a button or a talk remembers of a draft that is gone.
      t.prepare(
        `DELETE FROM cursors WHERE account_id GLOB 'sys:*' AND NOT EXISTS (
           SELECT 1 FROM system_versions v WHERE cursors.account_id = 'sys:' || v.bot || '/' || v.slug)`,
      ).run();
    });
  }

  /**
   * What a device that was never the owner's had to do with it stands still: each version that it asked for, signed or
   * kept, also one before the one in force and one of a system that was removed, so that no way back leads there. The names
   * of the systems that stood in force by it. One of a private talk is told of there alone.
   */
  takeBack(t: Tx, d: { devices: readonly string[]; runs: readonly string[] }): string[] {
    const keys = new Set(
      t
        .prepare('SELECT key_id FROM approval_keys WHERE device_id IN (SELECT value FROM json_each(?))')
        .all([JSON.stringify(d.devices)])
        .map((x) => String(x['key_id'])),
    );
    const listed = [d.runs, [...keys], d.devices].map((x) => JSON.stringify(x));
    t.prepare(
      `UPDATE system_versions SET disowned = 1 WHERE run_id IN (SELECT value FROM json_each(?1))
         OR key_id IN (SELECT value FROM json_each(?2)) OR device_id IN (SELECT value FROM json_each(?3))`,
    ).run(listed);
    dropSigned(t, null, keys);
    return systemsWhere(t).flatMap((x) => {
      const isSigned =
        x.authority.by === 'signed' && x.authority.keyId !== undefined && keys.has(x.authority.keyId);
      // Its sheet covers nothing any more, for this version or a later one.
      const s: Stored = isSigned ? { ...x, authority: { by: 'signed', inputs: [] } } : x;
      if (isSigned) putSystem(t, s);
      const v = findVersion(t, s, s.digest);
      if (s.state === 'removed' || v === null || (v.disowned !== true && !isSigned)) return [];
      this.halt(t, s, 'held', 'device');
      if (isShared(t, s)) return [`“${v.draft.system.name}” of ${s.bot}`];
      this.#tell(t, s, 'waits for you: a device that was never yours had a part in it.');
      return [];
    });
  }
}
const actorOf = (bot: string, { by, deviceId, runId }: By): HomeChange['actor'] =>
  by === 'owner' && deviceId !== undefined
    ? { kind: 'owner', deviceId }
    : by === 'bot' && runId !== undefined
      ? { kind: 'bot', bot, runId }
      : { kind: 'system', job: 'systems' };
/** It was for a device alone, and that one was removed. */
function isLeft(r: Reader, s: Stored): boolean {
  const its = audienceOf(r, s);
  if (typeof its !== 'object') return false;
  const was = r.prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state <> 'enrolled'");
  return was.get([its.device]) !== undefined;
}
const isThere = (r: Reader, id: string): boolean =>
  r.prepare('SELECT 1 AS n FROM threads WHERE id = ?').get([id]) !== undefined;
const isOpen = (t: Tx, id: string): boolean =>
  t.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND archived_at IS NULL').get([id]) !== undefined;
