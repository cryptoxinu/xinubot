import type { InputAnswer, InputBatch, OwnerTakeover } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { ComputerId, ControlState, NarrowScope, Scope, Viewer } from './types.ts';

/** Two beats are missed (rule 30). */
export const SILENT_MS = 10_000;
/** How long a lost line may come back before the owner is asked (rules 31 and 32). */
export const LOST_MS = 10 * 60_000;
/** The numbers of one answer that are named as refused go back this far. */
export const REFUSED_BACK = 1000;

type TakeBody = Pick<
  OwnerTakeover,
  'computer' | 'deviceId' | 'takeId' | 'gen' | 'resumeHash' | 'force' | 'scope' | 'record'
>;
/** The owner's time: one take, or one narrow scope. */
interface Held {
  scope: Scope;
  /** Whether the owner signed for it. */
  signed: boolean;
  deviceId: string;
  /** Null: the line is lost. */
  sessionId: string | null;
  takeId: string;
  resumeHash: string | null;
  record: boolean;
  heardAt: number;
  lostAt: number | null;
  /** The highest number that was dealt with. */
  applied: number;
  refused: number[];
}
export type Batch =
  /** It was dealt with before, and nothing of it is done again. */
  { kind: 'known' } | { kind: 'new' };

export const stale = (): XinuError =>
  new XinuError('stale_control', 'control has changed since; look at the computer again');

/**
 * Who holds one computer: the one judge, without any clock, source or store of its own, so that the cases of
 * `proto/vectors/control-v1.json` hold for a copy in another language too.
 *
 * `barred`: nobody holds it and the bot may not either, until the owner gives it back (rule 32).
 */
export class Control {
  readonly #id: ComputerId;
  #gen: number;
  #since: number;
  #holder: 'agent' | 'none';
  #barred: boolean;
  #held: Held | null = null;

  constructor(id: ComputerId, from: { gen: number; since: number; barred: boolean }) {
    this.#id = id;
    this.#gen = from.gen;
    this.#since = from.since;
    this.#holder = 'none';
    this.#barred = from.barred;
  }

  /** As it is now, for when what follows from a change cannot be written down. */
  copy(): Control {
    const c = new Control(this.#id, { gen: this.#gen, since: this.#since, barred: this.#barred });
    c.#holder = this.#holder;
    c.#held = structuredClone(this.#held);
    return c;
  }

  state(): ControlState {
    const h = this.#held;
    return {
      ...{ holder: h === null ? this.#holder : 'owner', gen: this.#gen, since: this.#since },
      ...(h === null ? {} : { deviceId: h.deviceId, takeId: h.takeId, scope: h.scope }),
    };
  }
  #inControl(): XinuError {
    const { deviceId } = this.#held ?? {};
    return new XinuError('owner_in_control', 'the owner has this computer', {
      ...{ computer: this.#id, ...(deviceId === undefined ? {} : { deviceId }) },
    });
  }
  get barred(): boolean {
    return this.#barred;
  }
  get held(): Readonly<Held> | null {
    return this.#held;
  }
  /** Whether all that is not the owner's has to stand still. */
  get isClosed(): boolean {
    return this.#held !== null || this.#barred;
  }
  isMine(v: Viewer): boolean {
    return this.#held?.sessionId === v.sessionId;
  }

  #next(now: number): void {
    this.#gen += 1;
    this.#since = now;
  }

  /** The signature has been checked and its number spent. */
  take(v: Viewer, b: TakeBody, now: number): void {
    if (b.computer !== this.#id || b.deviceId !== v.deviceId)
      throw new XinuError('approval_mismatch', 'this was signed for another computer or device');
    if (b.gen !== this.#gen) throw stale();
    const h = this.#held;
    if (h !== null && h.deviceId !== v.deviceId && !b.force) throw this.#inControl();
    if (b.scope === 'challenge') this.#mayBeNarrow();
    this.#hold(v, {
      ...{ scope: b.scope, signed: true, takeId: b.takeId, resumeHash: b.resumeHash, record: b.record },
      now,
    });
  }

  /** Without a signature, and never more than its scope. */
  solve(v: Viewer, scope: NarrowScope, takeId: string, now: number): void {
    const h = this.#held;
    if (h !== null && h.deviceId !== v.deviceId) throw this.#inControl();
    this.#mayBeNarrow();
    this.#hold(v, { scope, signed: false, takeId, resumeHash: null, record: false, now });
  }

  /** The end of a narrow scope gives the bot back its computer, so none begins where the owner has to do that himself. */
  #mayBeNarrow(): void {
    if (this.#barred || this.#held?.scope === 'full') throw this.#inControl();
  }

  #hold(
    v: Viewer,
    { now, ...o }: Pick<Held, 'scope' | 'signed' | 'takeId' | 'resumeHash' | 'record'> & { now: number },
  ): void {
    this.#held = {
      ...o,
      ...{ deviceId: v.deviceId, sessionId: v.sessionId, heardAt: now, lostAt: null },
      ...{ applied: 0, refused: [] },
    };
    // Whatever becomes of a whole take, only an act of the owner's lets the bot in again.
    this.#barred = o.scope === 'full';
    this.#holder = 'none';
    this.#next(now);
  }

  /** `proves`: whether the device has the secret of its take. */
  resume(v: Viewer, takeId: string, proves: (resumeHash: string) => boolean, now: number): void {
    const h = this.#held;
    if (h?.resumeHash == null || h.takeId !== takeId || h.deviceId !== v.deviceId) throw stale();
    if (!proves(h.resumeHash)) throw new XinuError('bad_signature', 'this is not the device that took it');
    h.sessionId = v.sessionId;
    h.heardAt = now;
    h.lostAt = null;
    this.#next(now);
  }

  /** The app is no longer in front, the device is locked or gone, the source or the daemon began anew. */
  drop(now: number): void {
    if (this.#held === null) return;
    this.#held = null;
    this.#next(now);
  }
  /** The line to the device in control is gone, or silent. */
  lose(sessionId: string, now: number): void {
    const h = this.#held;
    if (h?.sessionId !== sessionId) return;
    if (h.resumeHash === null) return this.drop(now);
    h.sessionId = null;
    h.lostAt = now;
  }
  beat(v: Viewer, now: number): void {
    if (this.#held !== null && this.isMine(v)) this.#held.heardAt = now;
  }
  /** What time alone brings: a silent line is lost, and one that stays lost ends the take. */
  tick(now: number): 'lost' | 'ended' | null {
    const h = this.#held;
    if (h === null) return null;
    if (h.sessionId !== null && now - h.heardAt >= SILENT_MS) {
      this.lose(h.sessionId, now);
      return this.#held === null ? 'ended' : 'lost';
    }
    if (h.lostAt !== null && now - h.lostAt >= LOST_MS) {
      this.drop(now);
      return 'ended';
    }
    return null;
  }
  /** When `tick` has something to say next. */
  due(): number | null {
    const h = this.#held;
    if (h === null) return null;
    return h.lostAt === null ? h.heardAt + SILENT_MS : h.lostAt + LOST_MS;
  }

  /** The owner's own act: "I'm done", or "Yes" to the question whether it goes back. */
  handBack(v: Viewer, to: 'agent' | 'none', now: number): void {
    this.mayHandBack(v);
    this.#held = null;
    this.#barred = false;
    this.#holder = to;
    this.#next(now);
  }
  mayHandBack(v: Viewer): void {
    if (this.#held !== null && this.#held.deviceId !== v.deviceId) throw this.#inControl();
    if (this.#held !== null && !this.isMine(v)) throw stale();
    if (!this.isClosed) throw new XinuError('conflict', 'nobody has to give this computer back');
  }

  // -- The owner's input

  /** Whether a batch is new. The numbers that it leaves out have been lost on the way, and count as refused. */
  batch(v: Viewer, b: Pick<InputBatch, 'gen' | 'takeId' | 'seq'>): Batch {
    const h = this.#held;
    if (h?.takeId !== b.takeId || !this.isMine(v)) throw stale();
    // It says that the numbers before are not lost: the same ones come again under the number that holds now.
    if (b.gen !== this.#gen) throw stale();
    if (b.seq <= h.applied) return { kind: 'known' };
    if (b.seq - h.applied > REFUSED_BACK) throw new XinuError('invalid_argument', 'numbers are missing');
    for (let n = h.applied + 1; n < b.seq; n++) h.refused.push(n);
    h.applied = b.seq;
    return { kind: 'new' };
  }
  refuse(takeId: string, seq: number): void {
    if (this.#held?.takeId === takeId) this.#held.refused.push(seq);
  }
  answer(): InputAnswer {
    const { applied = 0, refused = [] } = this.#held ?? {};
    return {
      applied,
      refused: refused.filter((n) => n > applied - REFUSED_BACK).toSorted((a, b) => a - b),
    };
  }

  // -- The bot

  /** For what the bot does with what it saw under this number. */
  mayAct(gen: number): void {
    if (this.isClosed) throw this.#inControl();
    if (gen !== this.#gen) throw stale();
  }
  mayLook(): void {
    if (this.isClosed) throw this.#inControl();
  }
  /** Whether a bot is at work in it. It holds nothing against the owner, so this only says how things stand. */
  works(isAtWork: boolean, now: number): boolean {
    const to = isAtWork ? 'agent' : 'none';
    if (this.isClosed || this.#holder === to) return false;
    this.#holder = to;
    this.#next(now);
    return true;
  }
}
