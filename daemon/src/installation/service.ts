import type { HelperParams, InstallationView, OperatorActLine } from '@xinu/proto';
import { installIdIn, metaOf, putMeta } from '../backup/claim.ts';
import { parseBundle } from '../backup/recovery-key.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { daemonKeyHash } from '../gateway/identity.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { actsIn, actsSeen, noteActs } from './acts.ts';
import { endAccounts, hasEnded } from './ending.ts';
import type { HostedClosed, HostedSeen, HostLevel, Installation, Joined, NoticeState } from './index.ts';
import { BUSY, FOR_PARTS, HeavyTurns, isWorse, readLevel } from './level.ts';
import { type Here, NOTICE, beforeNotice, noticeIn } from './notice.ts';
import { checkedReady, readyIn } from './ready.ts';
import { readRecord } from './record.ts';
import { carriedIn } from './relay.ts';
import { retireIn } from './retire.ts';

type Report = HelperParams['system.installation_report'];
/** How often a hosted installation looks by itself. Xinu Host says each change at once; this is for one that was lost. */
const LOOK_MS = 60_000;
/** While it is being removed the operator waits for its last word. */
const LAST_LOOK_MS = 2000;
const HAS_KEY = 'recovery_key_at';

/** Before Xinu Host has been asked whose computer this is, nothing here answers: it would answer for the owner's own. */
type State = { record: HostedSeen | null } | null;

/** Whose computer this runs on, and what follows from it (L70). */
export class InstallationService implements Installation {
  readonly #h: Host;
  readonly #heavy: HeavyTurns;
  #state: State = null;
  #level: HostLevel = 'green';
  #lastReport = '';
  #timer: { cancel(): void } | null = null;
  #isOver = false;
  /** What the operator's list says now, and never what a copy of the store says: that could be of another computer. */
  #isLeaving = false;
  /** One look after the other. */
  #work: Promise<unknown> = Promise.resolve();
  #beside: Promise<unknown> = Promise.resolve();

  constructor(h: Host) {
    this.#h = h;
    this.#heavy = new HeavyTurns({
      ...{ helper: () => h.port('helper'), clock: h.clock, level: () => this.level() },
      isOwn: () => !this.hosted(),
    });
  }

  get #here(): Here {
    return { record: this.record(), daemonKeyHash: daemonKeyHash(this.#h.port('identity')) };
  }

  hosted(): boolean {
    return this.record() !== null;
  }
  record(): HostedSeen | null {
    if (this.#state === null) throw new XinuError('timeout', 'Xinu Bot is still starting');
    return this.#state.record;
  }
  level(): HostLevel {
    return this.#level;
  }
  notice(r?: Reader): NoticeState {
    if (!this.hosted()) return 'none';
    return r === undefined
      ? this.#h.store.readTx((own) => noticeIn(own, this.#here))
      : noticeIn(r, this.#here);
  }
  beforeNotice(route: string): boolean {
    return beforeNotice(route);
  }
  /** All of them are out alike in the first delivery (R-250), so nothing is asked of which. */
  offered: Installation['offered'] = () => !this.hosted();
  operatorActs(since: number): OperatorActLine[] {
    return this.#h.store.readTx((r) => actsIn(r, since));
  }
  closes(r: Reader): HostedClosed | null {
    if (!this.hosted()) return null;
    return noticeIn(r, this.#here) === 'signed' ? (this.#level === 'green' ? null : 'level') : 'notice';
  }

  joined(r: Reader): Joined {
    const record = this.record();
    if (record === null) return {};
    return {
      ...{ hosted: true, fresh: isFresh(r) },
      ...{ operatorName: record.operatorName, noticeVersion: NOTICE.version },
    };
  }
  needsProof(r: Reader): boolean {
    return this.hosted() && hadDevice(r);
  }
  async proofKey(): Promise<Uint8Array | null> {
    try {
      const { value } = await this.#h.port('helper').call('system.secret_get', { name: 'backup.key' });
      return Buffer.from((await parseBundle(value)).macKey, 'base64url');
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
  async checkKey(value: string): Promise<void> {
    if (!this.hosted())
      throw new XinuError('policy_blocked', 'the recovery key is made at Xinu Host on your Mac');
    try {
      await parseBundle(value);
    } catch {
      // What was wrong with it could quote it.
      throw new XinuError('invalid_argument', 'this is no working key of a recovery key');
    }
  }
  tookKey(t: Tx): void {
    if (!this.hosted()) return;
    const now = this.#h.clock.now();
    putMeta(t, HAS_KEY, now, now);
    this.changed(t);
  }
  hasKey(r: Reader): boolean {
    return metaOf(r, HAS_KEY) !== null;
  }
  heavy(): Promise<(() => void) | null> {
    return this.#heavy.take();
  }

  // -- What Xinu Host says

  /** Before any other part begins. An error ends the start (R-242). */
  async ask(): Promise<void> {
    this.#state = { record: await readRecord(this.#h.port('helper')) };
  }

  begin(): void {
    if (!this.hosted()) return;
    this.look();
  }
  stop(): void {
    this.#isOver = true;
    this.#timer?.cancel();
  }

  /** The level, the acts of the operator and what we say of ourselves. Nobody waits for it. */
  look(): void {
    if (!this.hosted() || this.#isOver) return;
    this.#work = this.#work
      .then(() => this.#look())
      .catch((e: unknown) => this.#h.log.error('installation.look', e))
      .finally(() => {
        this.#timer?.cancel();
        if (!this.#isOver)
          this.#timer = this.#h.clock.setTimer(this.#isLeaving ? LAST_LOOK_MS : LOOK_MS, () => this.look());
      });
  }
  /** When the looks that were asked for are over, and what works beside them. */
  async idle(): Promise<void> {
    await this.#work;
    await this.#beside;
  }
  also(work: Promise<void>): void {
    this.#beside = Promise.all([this.#beside, work]).catch((e: unknown) =>
      this.#h.log.error('installation.beside', e),
    );
  }
  /** Something of the view is another now: the screens hear it, and so does Xinu Host. */
  async settled(): Promise<void> {
    this.#h.store.tx((t) => this.changed(t));
    await this.report();
  }

  async #look(): Promise<void> {
    if (this.#isOver) return;
    await this.#readLevel();
    const placing = await this.#readActs();
    if (this.#isLeaving) this.#end();
    await this.report(placing);
  }

  async #readLevel(): Promise<void> {
    const level = await readLevel(this.#h.port('helper'));
    const before = this.#level;
    if (level === before) return;
    this.#level = level;
    this.#h.optional('bigPieces')?.give(FOR_PARTS[level]);
    this.#h.log.info('installation.level', { level });
    this.#h.store.tx((t) => {
      if (isWorse(level, before) && this.notice(t) === 'signed')
        putNotice(t, { code: 'computer_busy', text: BUSY });
      this.changed(t);
    });
  }

  /** When Connections is off no service can be told, and the operator hears the rest all the same. */
  #end(): void {
    const connections = this.#h.optional('connections');
    if (connections !== null) this.#h.store.tx((t) => endAccounts(t, connections));
  }

  async #readActs(): Promise<boolean> {
    const { store, clock } = this.#h;
    // The last one once more: after a start it says whether this is being removed.
    const after = Math.max(0, store.readTx((r) => actsSeen(r)) - 1);
    const { acts } = await this.#h.port('helper').call('system.operator_acts', { after });
    this.#isLeaving = acts.at(-1)?.kind === 'removing';
    if (acts.length === 0) return false;
    store.tx((t) => {
      const tells = this.notice(t) === 'signed';
      const count = noteActs(t, acts, { audit: this.#h.port('audit'), tells, now: clock.now() });
      if (count > 0) this.changed(t);
    });
    const last = acts.at(-1);
    return last?.kind === 'placed' && last.appliedAt === undefined && clock.now() - last.askedAt < 5 * 60_000;
  }

  /** Only what changed goes there. Xinu Host writes the file again by itself. */
  async report(placing = false): Promise<void> {
    if (!this.hosted()) return;
    const report = this.#h.store.tx((t) => this.#report(t));
    const text = JSON.stringify(report);
    if (text === this.#lastReport && (!placing || report.ready === undefined)) return;
    if (report.ready !== undefined && !(await checkedReady(this.#h, report.ready, (t) => this.changed(t)))) {
      // Hold back just the digest. A retained approval differs from this report on the next minute's look.
      this.#lastReport = '';
      delete report.ready;
    }
    await this.#h.port('helper').call('system.installation_report', report);
    this.#lastReport = JSON.stringify(report);
  }
  #report(t: Tx): Report {
    const carried = carriedIn(t);
    const ready = readyIn(t);
    const retire = retireIn(t);
    const from = metaOf(t, 'restored_install');
    return {
      ...{ installId: installIdIn(t, this.#h.clock.now()), daemonKeyHash: this.#here.daemonKeyHash },
      ...{ fresh: isFresh(t), actsWritten: actsSeen(t) },
      ...(carried === null ? {} : { carriedAt: carried.at }),
      ...(ready?.state === 'ready' && retire === null ? { ready: ready.digest } : {}),
      ...(retire === null ? {} : { retire }),
      ...(from === null ? {} : { restoredFrom: from }),
      ...(this.#isLeaving && hasEnded(t) ? { ended: true } : {}),
    };
  }

  // -- What the person sees

  view(t: Tx): InstallationView {
    const record = this.record();
    const versions = { noticeVersion: NOTICE.version, minNoticeVersion: NOTICE.min };
    if (record === null)
      return {
        ...{ hosted: false, fresh: isFresh(t), notice: 'none', ...versions },
        ...{ push: this.#push(t), operatorActs: [] },
      };
    const carried = carriedIn(t);
    const ready = readyIn(t);
    return {
      ...{ hosted: true, fresh: isFresh(t), notice: this.notice(t), ...versions },
      ...{ operatorName: record.operatorName, level: this.#level, push: this.#push(t) },
      recoveryKey: this.hasKey(t),
      ...(carried === null ? {} : { carriedAt: carried.at }),
      ...(retireIn(t) === null ? {} : { retiring: true }),
      ...(ready === null
        ? {}
        : {
            ready: {
              ...{ version: ready.version, state: ready.state },
              ...(ready.reason === undefined ? {} : { reason: ready.reason }),
            },
          }),
      operatorActs: actsIn(t),
    };
  }
  #push(r: Reader): 'on' | 'off' {
    if (this.#h.optional('pushStatus')?.trouble() !== null) return 'off';
    return r.prepare('SELECT 1 FROM push_tokens LIMIT 1').get() === undefined ? 'off' : 'on';
  }

  changed(t: Tx): void {
    t.append({
      type: 'installation.changed',
      payload: {
        notice: this.notice(t),
        ...(this.hosted() ? { level: this.#level } : {}),
        push: this.#push(t),
      },
    });
  }
}

/** A node is no device of an owner. */
const hadDevice = (r: Reader): boolean =>
  r.prepare("SELECT 1 FROM devices WHERE kind <> 'node' LIMIT 1").get() !== undefined;
/** Nobody has ever joined, and nothing was ever said. */
const isFresh = (r: Reader): boolean =>
  !hadDevice(r) && r.prepare('SELECT 1 FROM threads LIMIT 1').get() === undefined;
