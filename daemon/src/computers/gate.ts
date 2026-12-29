import type { ChangeNote, InputAnswer, InputBatch, InputEvent, LookCheck, OwnerSigned } from '@xinu/proto';
import { randomUUID } from 'node:crypto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { Control, LOST_MS, stale } from './control.ts';
import type { Recording } from './record.ts';
import type { ComputerId, ComputerInfo, ComputerSource, ControlState, NarrowScope, Viewer } from './types.ts';

/** What the owner says when they give a computer back. */
export interface HandBack {
  /** Their own words to the bot. */
  line?: string;
  /** Their answer to what is still there: the bot may see it, or it is closed first. */
  see?: boolean;
  close?: boolean;
}
export type Why = 'background' | 'lock' | 'gone' | 'source' | 'shutdown';

/** What a change has to write, in one transaction. */
export interface Change {
  state: ControlState;
  barred: boolean;
  /** The owner's time begins, and this run stands still until it is over. */
  holds?: string;
  back?: { note: ChangeNote; line: string | undefined };
}
export interface GateParts {
  id: ComputerId;
  source: ComputerSource;
  info: () => ComputerInfo | null;
  clock: Clock;
  log: () => Logger;
  /** What was true when the daemon stopped. */
  from: { gen: number; since: number; barred: boolean; thawPending?: true };
  thawed(gen: number): void;
  /** Checks what the owner signed and spends its number, then runs `then` in the same transaction. */
  signed(v: Viewer, s: OwnerSigned, then: (b: Parameters<Control['take']>[1]) => Change): void;
  write(c: Change): void;
  recording: Recording;
  proves(o: { resumeHash: string; proof: string; fresh: string; takeId: string; gen: number }): boolean;
  /** Something has changed: who gets a picture, and what the screens say. */
  changed(): void;
  /** Nobody holds it, and the bot still waits. Once for each such time. */
  ask(): void;
}

/**
 * One computer: who holds it, whose input reaches it and whether the bot may look. `Control` judges, and this carries it
 * out: what the judge says holds at once, before anything is waited for.
 */
export class Gate {
  readonly #p: GateParts;
  #control: Control;
  /** Everything that touches the computer for the owner, one after the other. */
  #line: Promise<unknown> = Promise.resolve();
  /** Resolves when nothing of the bot's is under way any more. */
  #frozen: Promise<void> = Promise.resolve();
  #scope: { kind: NarrowScope; at: string | undefined; key: string } | null = null;
  /** What the owner has been shown of what is still there. */
  #shown: LookCheck['why'] = [];
  #isGivingBack = false;
  #timer: { cancel(): void } | null = null;
  #askTimer: { cancel(): void } | null = null;
  /** The number under which the owner began. */
  #tookAt: number;

  constructor(p: GateParts) {
    this.#p = p;
    this.#control = new Control(p.id, p.from);
    this.#tookAt = p.from.gen;
  }

  state(): ControlState {
    return this.#control.state();
  }
  /** Whether every picture but that of the one in control is held back. */
  get isClosed(): boolean {
    return this.#control.isClosed;
  }
  get barred(): boolean {
    return this.#control.barred;
  }
  /** The session of the device in control, or null while its line is lost or nobody has control. */
  get session(): string | null {
    return this.#control.held?.sessionId ?? null;
  }
  /** What this device sees of it now (rules 2, 17 and 35). */
  sees(v: Viewer): 'all' | 'challenge' | 'none' {
    if (!this.isClosed) return 'all';
    if (!this.isMine(v)) return 'none';
    return this.#scope?.kind === 'challenge' ? 'challenge' : 'all';
  }
  /** Which tab it is shown. The one in control sees the tab that its input reaches, whatever it asks for (rule 42). */
  tabFor(v: Viewer, asked: string | undefined): string | undefined {
    return this.isMine(v) ? this.#scope?.at : asked;
  }
  isMine(v: Viewer): boolean {
    return this.#control.isMine(v);
  }
  answered(): InputAnswer {
    return this.#control.answer();
  }

  /** After a start of the daemon, when the owner had the computer: the source is told, and they are asked in time. */
  begin(): void {
    if (!this.#control.barred) {
      if (this.#p.from.thawPending) this.#thaw();
      return;
    }
    this.#freeze(null);
    this.#askLater(this.#p.clock.now());
  }
  stop(): void {
    this.#timer?.cancel();
    this.#askTimer?.cancel();
  }

  // -- Taking over

  take(v: Viewer, signed: OwnerSigned, at?: string): ControlState {
    this.#mustBeAwake();
    const { clock, recording } = this.#p;
    const before = this.#control.copy();
    let key: string | null = null;
    try {
      this.#p.signed(v, signed, (b) => {
        if (b.scope === 'challenge') {
          key = this.#p.source.scopeKey(this.#p.id, 'challenge', at);
          if (key === null) throw new XinuError('challenge_lost', 'the check is not there any more');
        }
        if (b.record) recording.mustBeThere();
        this.#control.take(v, b, clock.now());
        return this.#began(b.scope === 'full' ? this.#p.info()?.work?.runId : undefined);
      });
    } catch (e) {
      this.#control = before;
      throw e;
    }
    this.#start(v, key === null ? null : { kind: 'challenge', at, key }, at);
    return this.state();
  }

  solve(v: Viewer, scope: NarrowScope, at?: string): ControlState {
    this.#mustBeAwake();
    const { id, source, clock } = this.#p;
    const key = source.scopeKey(id, scope, at);
    if (key === null)
      throw scope === 'challenge'
        ? new XinuError('challenge_lost', 'the check is not there any more')
        : new XinuError('needs_approval', 'this page needs your signature');
    if (scope === 'challenge' && source.challenge?.(id, at)?.signed !== false)
      throw new XinuError(
        'needs_approval',
        'this check stands in a page with a sign-in, so it needs your signature',
      );
    this.#write((c) => {
      c.solve(v, scope, `solve-${randomUUID()}`, clock.now());
      return this.#began();
    });
    this.#start(v, { kind: scope, at, key });
    return this.state();
  }

  resume(v: Viewer, o: { takeId: string; proof: string; fresh: string }): ControlState {
    const { gen } = this.state();
    this.#write((c) => {
      c.resume(v, o.takeId, (resumeHash) => this.#p.proves({ ...o, resumeHash, gen }), this.#p.clock.now());
      return this.#began();
    });
    this.#watch();
    this.#p.changed();
    return this.state();
  }

  #mustBeAwake(): void {
    if (this.#p.info()?.state !== 'awake') throw new XinuError('conflict', 'this computer is not awake');
  }
  #began(holds?: string): Change {
    return {
      ...{ state: this.state(), barred: this.#control.barred },
      ...(holds === undefined ? {} : { holds }),
    };
  }
  /** What is judged and what is written hold together or not at all. */
  #write(fn: (c: Control) => Change): void {
    const before = this.#control.copy();
    try {
      this.#p.write(fn(this.#control));
    } catch (e) {
      this.#control = before;
      throw e;
    }
  }

  /** `at`: the tab in which a recording begins. */
  #start(
    v: Viewer,
    scope: { kind: NarrowScope; at: string | undefined; key: string } | null,
    at?: string,
  ): void {
    const { recording } = this.#p;
    const { held } = this.#control;
    recording.end('lost');
    // Before anybody is told, so that the sign of it is there with the take.
    if (held?.record === true) recording.begin({ takeId: held.takeId, at: at ?? '' });
    this.#scope = scope;
    this.#shown = [];
    this.#tookAt = this.state().gen;
    this.#askTimer?.cancel();
    this.#askTimer = null;
    this.#p.changed();
    this.#freeze(v);
    this.#watch();
  }

  /** The bot stands still. When that cannot be had, the owner is told and does not go on beside it. */
  #freeze(keep: Viewer | null): void {
    const { id, source, log } = this.#p;
    const { gen } = this.state();
    const frozen = Promise.try(async () => {
      await source.freeze(id, gen, keep);
      await source.releaseAll(id);
    });
    this.#frozen = frozen;
    frozen.catch((e: unknown) => {
      log().error('computers.freeze', e);
      if (this.#frozen === frozen && this.#control.held !== null) this.#drop();
    });
  }

  // -- The end of the owner's time

  /** "Stop" of a recording. The take goes on (rule 46). */
  recordStop(v: Viewer): void {
    if (this.#control.isMine(v)) this.#p.recording.end('stop');
  }
  beat(v: Viewer): void {
    this.#control.beat(v, this.#p.clock.now());
  }
  /** The app has left the foreground, or its device is locked or cut off. */
  end(v: Viewer, why: Why): ControlState {
    this.#p.log().info('computers.end', { why });
    if (this.#control.isMine(v)) this.#drop();
    return this.state();
  }
  /** The line to this session is gone. A signed take can be resumed for ten minutes (rule 31). */
  lose(v: Viewer): void {
    if (!this.#control.isMine(v)) return;
    const { clock } = this.#p;
    this.#control.lose(v.sessionId, clock.now());
    if (this.#control.held === null) this.#dropped();
    else {
      this.#letGo();
      this.#watch();
      this.#p.changed();
    }
  }
  /** The computer itself began anew or went away, or the daemon ends. */
  over(): void {
    if (this.#control.held !== null) this.#drop();
  }

  #drop(): void {
    this.#control.drop(this.#p.clock.now());
    this.#dropped();
  }
  /** Nothing of the owner's reaches the computer any more. After a narrow scope the bot goes on by itself. */
  #dropped(o: { isLate?: true } = {}): void {
    const { clock, log } = this.#p;
    try {
      this.#p.write(this.#began());
    } catch (e) {
      // It holds here all the same, and after a start of the daemon too: what was written before says that the owner has it.
      log().error('computers.end', e);
    }
    this.#p.recording.end('lost');
    this.#scope = null;
    this.#timer?.cancel();
    this.#letGo();
    if (this.#control.barred) this.#askLater(o.isLate === true ? clock.now() - LOST_MS : clock.now());
    else {
      this.#thaw();
      this.look();
    }
    this.#p.changed();
  }
  #letGo(): void {
    const { id, source, log } = this.#p;
    const up = (): Promise<void> =>
      source.releaseAll(id).catch((e: unknown) => log().error('computers.release', e));
    // At once, and again behind an event that is on its way.
    this.#line = Promise.all([this.#line.catch(() => undefined), up()]).then(up);
  }
  /** Behind the last event of the owner's. */
  #thaw(): void {
    const { id, source, log } = this.#p;
    const { gen } = this.state();
    this.#line = this.#line
      .then(async () => {
        await this.#frozen.catch(() => undefined);
        if (this.#control.isClosed) return;
        if (source.source !== 'mac') await source.thaw(id, gen);
        else if (this.state().gen === gen) await source.thaw(id, gen, () => this.#p.thawed(gen));
      })
      .catch((e: unknown) => log().error('computers.thaw', e));
  }

  #watch(): void {
    this.#timer?.cancel();
    const { clock } = this.#p;
    const due = this.#control.due();
    if (due === null) return;
    this.#timer = clock.setTimer(Math.max(0, due - clock.now()), () => {
      const said = this.#control.tick(clock.now());
      if (said === 'ended') return this.#dropped({ isLate: true });
      if (said === 'lost') {
        this.#letGo();
        this.#p.changed();
      }
      this.#watch();
    });
  }
  /** One question after ten minutes, and nothing but the owner's answer ends this. */
  #askLater(from: number): void {
    this.#askTimer?.cancel();
    const { clock } = this.#p;
    this.#askTimer = clock.setTimer(Math.max(0, from + LOST_MS - clock.now()), () => {
      if (this.#control.barred && this.#control.held === null) this.#p.ask();
    });
  }

  // -- Giving it back

  /** What is still there holds it back until the owner has said what becomes of it (rules 33 to 36). */
  async handBack(v: Viewer, o: HandBack): Promise<ControlState | LookCheck> {
    this.#control.mayHandBack(v);
    // The end of a narrow scope needs no look: nothing but a check or a page without a sign-in was within reach.
    if (this.#control.held !== null && this.#control.held.scope !== 'full') return this.end(v, 'gone');
    if (this.#isGivingBack) throw new XinuError('conflict', 'it is being given back already');
    this.#isGivingBack = true;
    try {
      const { id, source, clock } = this.#p;
      const { gen } = this.state();
      this.#letGo();
      await this.#line;
      await this.#frozen.catch(() => undefined);
      let check = await this.#look();
      const knows = (): boolean => check.why.every((w) => this.#shown.includes(w));
      // In one that is not awake nothing can be closed. What stands there waits for the owner's word.
      if (!check.ok && o.close === true && knows() && this.#p.info()?.state === 'awake') {
        await source.closeOwnerItems(id);
        check = await this.#look();
      }
      if (!check.ok && !(o.see === true && knows())) {
        this.#shown = check.why;
        return check;
      }
      const note = await this.#note();
      if (this.state().gen !== gen) throw stale();
      this.#write((c) => {
        const { work } = this.#p.info() ?? {};
        c.handBack(v, work === undefined ? 'none' : 'agent', clock.now());
        const back = { note: { ...note, toGen: this.state().gen }, line: o.line };
        return { ...this.#began(), back };
      });
      this.#p.recording.end('hand_back');
      this.#shown = [];
      this.#timer?.cancel();
      this.#askTimer?.cancel();
      this.#thaw();
      await this.#line;
      this.#p.changed();
      return this.state();
    } finally {
      this.#isGivingBack = false;
    }
  }
  async #look(): Promise<LookCheck> {
    const { id, source, info, log } = this.#p;
    if (info()?.state !== 'awake') return source.leftOver?.(id) ?? { ok: true, why: [] };
    try {
      return await source.lookCheck(id);
    } catch (e) {
      log().error('computers.look', e);
      // Nobody knows what is there, so the owner decides as if something were.
      return { ok: false, why: ['filled_field'] };
    }
  }
  async #note(): Promise<ChangeNote> {
    const { id, source, info, log } = this.#p;
    const nothing = { fromGen: this.#tookAt, toGen: this.state().gen, before: [], after: [] };
    if (info()?.state !== 'awake') return nothing;
    try {
      const { before, after } = await source.note(id, this.#tookAt);
      const names = (all: string[]): string[] => all.slice(0, 20).map((x) => x.slice(0, 300));
      return { ...nothing, before: names(before), after: names(after) };
    } catch (e) {
      log().error('computers.note', e);
      return nothing;
    }
  }

  // -- The owner's input

  async ownerInput(v: Viewer, b: InputBatch): Promise<InputAnswer> {
    const isNew = this.#control.batch(v, b).kind === 'new';
    const run = this.#line.catch(() => undefined).then(() => (isNew ? this.#apply(v, b) : undefined));
    this.#line = run;
    await run;
    if (this.#control.held?.takeId === b.takeId) return this.#control.answer();
    // The take ended while it was on its way.
    return { applied: b.seq, refused: [b.seq] };
  }

  async #apply(v: Viewer, b: InputBatch): Promise<void> {
    const { id, source, log } = this.#p;
    const isOn = (): boolean =>
      this.#control.held?.takeId === b.takeId &&
      this.#control.isMine(v) &&
      this.#control.held.lostAt === null;
    try {
      await this.#frozen;
      for (const e of b.events) {
        if (!isOn() || !(await this.#mayReach(e)) || !isOn()) throw new Refused();
        const target = await this.#p.recording.targetOf(e);
        if (!isOn()) throw new Refused();
        await source.input(id, e);
        this.#p.recording.applied(e, target);
      }
    } catch (e) {
      // What of it was done is not known to the owner's device, so nothing of it is sent again.
      this.#control.refuse(b.takeId, b.seq);
      if (!(e instanceof Refused)) log().error('computers.input', e);
      await source.releaseAll(id).catch((x: unknown) => log().error('computers.release', x));
    }
    if (isOn()) this.look();
  }
  async #mayReach(e: InputEvent): Promise<boolean> {
    const scope = this.#scope;
    if (scope === null) return this.#control.held?.scope === 'full';
    if (this.#isOther()) return false;
    const { at, kind } = scope;
    const { signed = false } = this.#control.held ?? {};
    const may = await this.#p.source.allowed(this.#p.id, kind, e, {
      ...(at === undefined ? {} : { at }),
      signed,
    });
    return may && this.#scope === scope && !this.#isOther();
  }
  /** The page or the check that a narrow scope was given for is gone. */
  #isOther(): boolean {
    const s = this.#scope;
    return s !== null && this.#p.source.scopeKey(this.#p.id, s.kind, s.at) !== s.key;
  }

  // -- The computer and the bot

  /** After whatever the source tells of: a scope whose page is gone ends, and the list shows who is at work. */
  look(): void {
    const info = this.#p.info();
    if (this.#control.held !== null && (info?.state !== 'awake' || this.#isOther())) return this.#drop();
    const before = this.#control.copy();
    if (!this.#control.works(info?.work !== undefined && info.state === 'awake', this.#p.clock.now())) return;
    try {
      this.#p.write(this.#began());
    } catch (e) {
      this.#control = before;
      this.#p.log().error('computers.works', e);
    }
  }

  /** An act that was begun and could not be watched to its end is unknown, and nobody sends it again (rule 18). */
  async agentAct<T>(gen: number, act: () => Promise<T>): Promise<T> {
    this.#control.mayAct(gen);
    const value = await act();
    if (this.state().gen !== gen)
      throw new XinuError('outcome_unknown', 'the owner took the computer while this was under way');
    return value;
  }
  /** Nothing that was seen reaches the bot when the owner came meanwhile. */
  async agentObserve<T>(read: () => Promise<T>): Promise<{ gen: number; value: T }> {
    this.#control.mayLook();
    const { gen } = this.state();
    const value = await read();
    this.#control.mayAct(gen);
    return { gen, value };
  }
}

class Refused extends Error {}
