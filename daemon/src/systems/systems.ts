import type { Labels } from '@xinu/proto';
import type { HomeChange } from '../bots/home-repo.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import { FREE_A_DAY, countFree, freeMade } from '../scheduler/free-count.ts';
import { automationsWhere } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { healthOf } from './health.ts';
import { systemOf } from './history.ts';
import { SYSTEM_JOB, paramsOf } from './job.ts';
import { MANIFEST, automationSlug, folderOf, manifestText } from './manifest.ts';
import { dropLostPages, dropPages } from './page-rows.ts';
import type { SystemParts } from './parts.ts';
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
} from './rows.ts';

/** A removed system can be brought back for so long. */
const KEPT_MS = 30 * 24 * 3_600_000;
/** Runs are kept so long, for "what was it last year". */
const RUNS_KEPT_MS = 400 * 24 * 3_600_000;
export const CHANGED = 'system_changed';

/** Who puts a version in force or changes how it stands. */
export interface By {
  by: 'owner' | 'bot' | 'code';
  deviceId?: string;
  runId?: string;
}

/** What is in force, and everything that hangs on it: its files, its steps and its rows, always in one transaction. */
export class Systems {
  readonly p: SystemParts;
  /** Set in `wire`: what else ends with a system. */
  onRemoved: (t: Tx, id: SystemId) => void = () => undefined;
  /** Another version is in force than before, or the first one. */
  onVersion: (t: Tx, now: Stored, v: Version, was: Stored | null) => void = () => undefined;
  onRestored: (t: Tx, id: SystemId, removedAt: number) => void = () => undefined;
  constructor(p: SystemParts) {
    this.p = p;
  }

  /**
   * By what right this version may run without the owner's signature. Null: they are asked. Free: each address was given
   * to its chat unchanged. Covered: each stood on the sheet of an earlier version that they signed.
   */
  rightOf(r: Reader, v: Version): Right | null {
    const now = findSystem(r, v);
    const { inputs } = v.draft.system;
    if (now !== null && now.state !== 'removed' && now.authority.by === 'signed') {
      const { authority } = now;
      if (inputs.every((x) => authority.inputs.includes(x))) return authority;
    }
    if (!inputs.every((x) => v.given.some((g) => g.url === x))) return null;
    const isNew = now === null || now.state === 'removed';
    return isNew && freeMade(r, v.bot, this.p.clock.now()) >= FREE_A_DAY ? null : { by: 'free' };
  }
  /** Throws for a name that is taken, in words for the bot. */
  requireName(r: Reader, id: SystemId, space: string): void {
    const now = findSystem(r, id);
    if (now === null) return;
    if (now.space !== space)
      throw new XinuError('conflict', 'this short name is taken. Use another', { field: 'manifest.slug' });
    if (now.state === 'removed')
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
    const now = this.p.clock.now();
    const was = findSystem(t, v);
    if (was === null && right.by === 'free') countFree(t, v.bot, now);
    const isSame = was?.digest === v.digest;
    const next = Number(
      t
        .prepare('SELECT ifnull(max(version), 0) + 1 AS n FROM system_versions WHERE bot = ? AND slug = ?')
        .get([v.bot, v.slug])?.['n'],
    );
    const version = v.version ?? next;
    t.prepare('UPDATE system_versions SET version = ? WHERE bot = ? AND slug = ? AND digest = ?').run([
      ...[version, v.bot, v.slug, v.digest],
    ]);
    const state: State = was === null || isOn ? 'on' : was.state;
    const s: Stored = {
      ...{ bot: v.bot, slug: v.slug, space: v.space, version, digest: v.digest, authority: right },
      previousDigest: isSame ? was.previousDigest : (was?.digest ?? null),
      ...{ state, reason: state === 'held' ? (was?.reason ?? null) : null, labels: v.labels },
      ...{ threadId: was?.threadId ?? v.threadId, since: was?.state === state ? was.since : now },
      ...{ removedAt: null, createdAt: was?.createdAt ?? now },
    };
    this.#files(t, v, by);
    putSystem(t, s);
    this.#steps(t, s, v, isOn);
    if (!isSame) this.onVersion(t, s, v, was);
    this.announce(t, s);
    return s;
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
  announce(t: Tx, s: Stored): void {
    const { health } = healthOf(this.p, t, s);
    t.append({
      type: 'system.changed',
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
    for (const a of this.#automations(t, s)) this.p.jobs().halt(t, a);
    this.announce(t, next);
    return next;
  }
  /** The owner lets it go on, whatever had stopped it or one of its steps. */
  resume(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    if (s.state === 'removed')
      throw new XinuError('conflict', 'this system was removed: bring it back first');
    return this.install(t, this.#version(t, s, s.digest), s.authority, by, { isOn: true });
  }
  #version(r: Reader, id: SystemId, digest: string | null): Version {
    const v = digest === null ? null : findVersion(r, id, digest);
    if (v === null)
      throw new XinuError('conflict', 'this version is not there any more', { reason: 'changed_since' });
    return v;
  }
  /** Back to the version before. The same again takes that back. */
  rollBack(t: Tx, id: SystemId, by: By): Stored {
    const s = this.read(t, id);
    const v = this.#version(t, s, s.previousDigest);
    const { inputs } = v.draft.system;
    const right =
      s.authority.by === 'signed' &&
      inputs.every((x) => (s.authority as { inputs: string[] }).inputs.includes(x))
        ? s.authority
        : inputs.every((x) => v.given.some((g) => g.url === x))
          ? ({ by: 'free' } as const)
          : null;
    if (right === null)
      throw new XinuError('conflict', 'the version before reads addresses that need your signature again', {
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
    const v = this.#version(t, s, s.digest);
    this.#move(t, s, 'stopped');
    const back = this.install(t, v, s.authority, by, { isOn: true });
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
      'stands still: its files were changed and are not the ones that were checked. Say first whether that change stays, then let it go on: it runs as it was checked.',
    );
  }
  #tell(t: Tx, s: Stored, what: string): void {
    const name = findVersion(t, s, s.digest)?.draft.system.name ?? s.slug;
    const labels: Labels = s.labels;
    putNotice(t, {
      ...{ code: CHANGED, text: `“${name}” ${what}`, actions: ['open', 'ack'], labels },
      ...(s.threadId === null || !isOpen(t, s.threadId) ? {} : { threadId: s.threadId }),
    });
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
      const [s, v] = store.readTx((r) => {
        const s = findSystem(r, { bot, slug });
        return [s, s === null ? null : findVersion(r, s, s.digest)];
      });
      if (s === null) continue;
      if (v === null) each((t) => this.#end(t, s));
      else if (s.state === 'on' && this.#lacks(s, v)) each((t) => this.#steps(t, s, v, false));
    }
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
    this.#dropAll(t, id);
  }
  #dropAll(t: Tx, id: SystemId): void {
    dropPages(t, this.p.blobs(), 'bot = ? AND slug = ?', [id.bot, id.slug]);
    dropRows(t, id);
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
    this.#dropAll(t, s);
  }
  /** What is kept for a time only: a removed system, a draft that nobody kept, and very old runs. */
  upkeep(): void {
    const now = this.p.clock.now();
    this.p.store().tx((t) => {
      for (const s of systemsWhere(t, "state = 'removed' AND removed_at < ?", [now - KEPT_MS]))
        this.#end(t, s);
      t.prepare('DELETE FROM system_versions WHERE version IS NULL AND created_at < ?').run([now - KEPT_MS]);
      dropLostPages(t, this.p.blobs());
      t.prepare('DELETE FROM system_runs WHERE created_at < ?').run([now - RUNS_KEPT_MS]);
    });
  }

  /** What a device that was never the owner's had to do with it stands still. The names of those systems. */
  takeBack(t: Tx, d: { devices: readonly string[]; runs: readonly string[] }): string[] {
    const keys = new Set(
      t
        .prepare('SELECT key_id FROM approval_keys WHERE device_id IN (SELECT value FROM json_each(?))')
        .all([JSON.stringify(d.devices)])
        .map((x) => String(x['key_id'])),
    );
    return systemsWhere(t, "state <> 'removed'").flatMap((s) => {
      const v = findVersion(t, s, s.digest);
      const isTheirs =
        (v !== null && d.runs.includes(v.runId)) ||
        (s.authority.by === 'signed' && s.authority.keyId !== undefined && keys.has(s.authority.keyId));
      if (!isTheirs) return [];
      this.halt(t, s, 'held', 'device');
      return [`“${v?.draft.system.name ?? s.slug}” of ${s.bot}`];
    });
  }
}
const actorOf = (bot: string, { by, deviceId, runId }: By): HomeChange['actor'] =>
  by === 'owner' && deviceId !== undefined
    ? { kind: 'owner', deviceId }
    : by === 'bot' && runId !== undefined
      ? { kind: 'bot', bot, runId }
      : { kind: 'system', job: 'systems' };
const isOpen = (t: Tx, id: string): boolean =>
  t.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND archived_at IS NULL').get([id]) !== undefined;
