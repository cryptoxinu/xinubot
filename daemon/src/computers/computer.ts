import type {
  ComputerControl,
  ComputerInfo as ComputerView,
  ComputerStatus,
  ControlState as ControlView,
  Labels,
  RunState,
} from '@xinu/proto';
import { ACTIVE } from '../engine/rows.ts';
import type { EngineSignals } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { ownerPressed } from '../gateway/owner-act.ts';
import type { OwnerSignedCheck } from '../gateway/ports.ts';
import { Visibility } from '../gateway/private.ts';
import type { Logger } from '../log.ts';
import type { Clock, EngineControl, Redactor } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { GIVEN_BACK } from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';
import { Gate, type Change } from './gate.ts';
import { proves } from './proof.ts';
import { Recording } from './record.ts';
import { type ComputerRow, writeRow } from './rows.ts';
import { nextOf, plainLine, taskOf } from './status.ts';
import { PICTURE_BYTES, Steps } from './steps.ts';
import { Hub } from './stream.ts';
import type { ComputerId, ComputerInfo, ComputerSource } from './types.ts';

type Reader = Pick<Tx, 'prepare'>;
/** What the owner may say to the bot when they give it back. */
const LINE = 1000;
const STEP_EDGE = 480;

/** The one push that asks whether a computer goes back (rule 32). */
export interface AskBack {
  computer: ComputerId;
  gen: number;
  space: string;
  bot: string | null;
}
export interface ComputerParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  engine: () => Pick<EngineControl, 'cancel'>;
  signals: () => Pick<EngineSignals, 'handedBack' | 'takenOver'>;
  labels: () => Pick<LabelStore, 'add'>;
  signed: () => OwnerSignedCheck;
  redactor: () => Pick<Redactor, 'redact'>;
  ask: (o: AskBack) => void;
}
/** An open socket: it says how things stand when it is told, and only what is new to it. */
export interface Listener {
  told(): void;
}

/** Who asked for the owner at this computer has been helped, or nobody can help there any more. */
export function helped(t: Tx, computer: ComputerId, state: 'resolved' | 'superseded' = 'resolved'): void {
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'screen_help' AND state = 'open' AND json_extract(body, '$.computer') = ?`,
    )
    .all([computer]);
  for (const { id } of open)
    t.updateCard(String(id), state === 'resolved' ? { state, resolvedBy: null } : { state });
}

/** One computer with its gate, its pictures and what the owner is told of it. */
export class Computer {
  readonly id: ComputerId;
  readonly source: ComputerSource;
  readonly gate: Gate;
  readonly hub: Hub;
  readonly steps: Steps;
  readonly #p: ComputerParts;
  readonly #recording: Recording;
  readonly #listeners = new Set<Listener>();
  #row: ComputerRow;
  #state: ComputerInfo['state'] | null;
  /** The run whose steps are kept, and its present one. */
  #steps: { runId: string; now: string | null } | null = null;

  constructor(o: { id: ComputerId; source: ComputerSource; row: ComputerRow; parts: ComputerParts }) {
    const { id, source, row, parts } = o;
    const { clock, log } = parts;
    this.id = id;
    this.source = source;
    this.#p = parts;
    this.#row = row;
    this.#state = this.info()?.state ?? null;
    this.hub = new Hub({
      ...{ id, source, clock, log },
      gen: () => this.gate.state().gen,
      may: (v) => (this.info()?.state === 'awake' ? this.gate.sees(v) : 'none'),
      tab: (v, asked) => this.gate.tabFor(v, asked),
    });
    this.steps = new Steps({ clock, still: () => this.#still() });
    this.#recording = new Recording({
      ...{ computer: id, log },
      space: () => this.info()?.space ?? '',
      target: async (at, e) => (await source.target?.(id, at === '' ? undefined : at, e)) ?? null,
      shown: () => this.hub.originFor(this.gate.session),
    });
    this.gate = new Gate({
      ...{ id, source, clock, log, from: row, recording: this.#recording },
      info: () => this.info(),
      signed: (v, s, then) =>
        this.#keep((t) => {
          const change = then(parts.signed().check(t, s, ['takeover'], v.deviceId));
          if (change.holds !== undefined)
            ownerPressed(t, { kind: 'takeover', ref: change.holds, deviceId: v.deviceId });
          return this.#put(t, change);
        }),
      write: (c) => this.#keep((t) => this.#put(t, c)),
      thawed: (gen) => {
        if (!this.#row.thawPending || this.#row.gen !== gen) return;
        this.#keep(() => {
          const row = { ...this.#row };
          delete row.thawPending;
          return row;
        });
      },
      proves: (p) => proves(id, p),
      changed: () => {
        this.steps.clear();
        this.hub.again();
        this.tell();
      },
      ask: () => {
        if (this.#row.asked === true) return;
        this.#keep(() => ({ ...this.#row, asked: true }));
        const { gen } = this.gate.state();
        parts.ask({ computer: id, gen, space: this.info()?.space ?? '', bot: this.#row.bot ?? null });
      },
    });
  }

  info(): ComputerInfo | null {
    return this.source.list().find((c) => c.id === this.id) ?? null;
  }

  // -- What is written down

  /** What holds in memory is what was committed, and nothing else. */
  #keep(fn: (t: Tx) => ComputerRow): void {
    const next = this.#p.store().tx((t) => {
      const row = fn(t);
      writeRow(t, this.id, row, this.#p.clock.now());
      return row;
    });
    this.#row = next;
    this.tell();
  }

  #put(t: Tx, { state, barred, holds, back }: Change): ComputerRow {
    const info = this.info();
    const before = this.#row;
    const closed = barred || state.holder === 'owner';
    let { runs, paused } = before;
    if (holds !== undefined) {
      this.#p.signals().takenOver(t, holds);
      runs = [...new Set([...runs, holds])];
    }
    if (!closed) {
      // The owner's hand-back is their word that the bot goes on, also for a run that they had paused before.
      if (back !== undefined) paused = undefined;
      for (const run of runs) if (run !== paused) this.#goOn(t, run, back);
      runs = paused === undefined ? [] : [paused];
      if (before.closed) helped(t, this.id);
    }
    this.#announce(t, state);
    // Commit the pending hand-back with the owner's decision. A new take supersedes it.
    const thawPending = this.source.source === 'mac' && !closed && (before.closed || before.thawPending);
    const bot = info?.work?.bot ?? (closed ? before.bot : undefined);
    return {
      ...{ gen: state.gen, since: state.since, barred, closed, runs, name: info?.name ?? before.name },
      ...(thawPending ? { thawPending: true as const } : {}),
      ...(paused === undefined ? {} : { paused }),
      ...(closed && state.holder !== 'owner' && before.asked === true ? { asked: true as const } : {}),
      ...(bot === undefined ? {} : { bot }),
    };
  }
  #announce(t: Tx, { holder, gen, deviceId }: ControlView): void {
    const state = this.info()?.state ?? 'unavailable';
    t.append({
      type: 'computer.changed',
      payload: { id: this.id, state, holder, gen, ...(deviceId === undefined ? {} : { deviceId }) },
    });
  }

  /**
   * In the transaction that gives it back. The note is a result of the computer and no word of the owner's, so what it
   * marks the conversation with stands there before the run reads it (OM-13).
   */
  #goOn(t: Tx, runId: string, back: Change['back']): void {
    const run = t.prepare('SELECT thread_id, state FROM runs WHERE id = ?').get([runId]);
    if (run === undefined || !ACTIVE.includes(run['state'] as RunState)) return;
    if (back === undefined) return this.#p.signals().handedBack(t, runId);
    const threadId = String(run['thread_id']);
    const { space = '', name = this.#row.name } = this.info() ?? {};
    const labels: Labels = {
      ...{ spaces: space === '' ? [] : [space], private: true, untrusted: true },
      privateSources: [`computer:${this.id}`],
    };
    const step = t.prepare('SELECT id FROM steps WHERE run_id = ? ORDER BY n DESC LIMIT 1').get([runId]);
    this.#p.labels().add(t, threadId, labels, String(step?.['id'] ?? ''), GIVEN_BACK);
    const line = back.line?.trim().slice(0, LINE) ?? '';
    const said = line === '' ? '' : this.#p.redactor().redact(line, 'store', { thread: threadId }).text;
    this.#p.signals().handedBack(t, runId, {
      ...{ computer: this.id, name, note: back.note, labels },
      ...(said === '' ? {} : { line: said }),
    });
  }

  // -- The runs

  stands(runId: string): boolean {
    return this.#row.runs.includes(runId);
  }
  /** For a run that has met a computer which the owner has: it stands still as well. False: nobody has it any more. */
  joins(runId: string): boolean {
    if (!this.gate.isClosed) return false;
    if (!this.stands(runId))
      this.#keep((t) => {
        this.#p.signals().takenOver(t, runId);
        return { ...this.#row, runs: [...this.#row.runs, runId] };
      });
    return true;
  }
  pause(): void {
    const runId = this.info()?.work?.runId;
    if (runId === undefined) throw new XinuError('conflict', 'nobody is at work in this computer');
    if (this.#row.paused === runId) return;
    this.#keep((t) => {
      this.#p.signals().takenOver(t, runId);
      return { ...this.#row, paused: runId, runs: [...new Set([...this.#row.runs, runId])] };
    });
  }
  goOn(): void {
    const { paused } = this.#row;
    if (paused === undefined) return;
    this.#keep((t) => {
      const next = { ...this.#row };
      delete next.paused;
      // While the owner has the computer it stands still all the same.
      if (this.gate.isClosed) return next;
      this.#goOn(t, paused, undefined);
      return { ...next, runs: next.runs.filter((r) => r !== paused) };
    });
  }
  /** Ends the run. The computer stays as it is. */
  stopRun(by: string): void {
    const runId = this.#row.paused ?? this.info()?.work?.runId ?? this.#row.runs[0];
    if (runId === undefined) throw new XinuError('conflict', 'nobody is at work in this computer');
    this.#p.engine().cancel(runId, by);
  }
  runEnded(runId: string): void {
    if (this.#steps?.runId === runId) {
      this.#steps = null;
      this.steps.clear();
    }
    if (this.stands(runId))
      this.#keep(() => {
        const next = { ...this.#row, runs: this.#row.runs.filter((r) => r !== runId) };
        if (next.paused === runId) delete next.paused;
        return next;
      });
  }

  // -- Steps and state

  /** A line of code about an act of this run. One of another tool ends the step in this computer. */
  progress(runId: string, tool: string | null, line: string): void {
    if (this.gate.isClosed || this.info()?.work?.runId !== runId) return;
    const label = tool !== null && this.source.tools.includes(tool) ? plainLine(line, 160) : null;
    if (this.#steps !== null && this.#steps.runId !== runId) this.steps.clear();
    this.#steps = { runId, now: label };
    this.steps.line(runId, label);
    this.tell();
  }
  async #still(): Promise<Uint8Array | null> {
    if (this.hub.viewers === 0 || this.gate.isClosed) return null;
    const { id, source } = this;
    const { gen } = this.gate.state();
    const picture = (await source.still?.(id, { maxEdge: STEP_EDGE, maxBytes: PICTURE_BYTES })) ?? null;
    return this.gate.state().gen === gen ? picture : null;
  }

  /** The source has told of something. */
  changed(): void {
    this.gate.look();
    const state = this.info()?.state ?? null;
    if (state !== this.#state) {
      this.#state = state;
      if (state !== 'awake') this.steps.clear();
      this.hub.again();
      try {
        this.#p.store().tx((t) => this.#announce(t, this.gate.state()));
      } catch (e) {
        this.#p.log().error('computers.changed', e);
      }
    }
    this.tell();
  }
  listen(l: Listener): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  tell(): void {
    for (const l of [...this.#listeners]) l.told();
  }

  // -- What a device is told

  /** Which number a take has is for the device alone that holds it. */
  #controlFor(deviceId: string): ControlView {
    const state: ControlView = { ...this.gate.state() };
    if (state.deviceId !== deviceId) delete state.takeId;
    if (this.gate.barred && state.holder === 'none') state.waits = true;
    return state;
  }
  viewFor(r: Reader, deviceId: string): ComputerView | null {
    const info = this.info();
    if (info === null) return null;
    const { work, ...rest } = info;
    const seen = work === undefined ? undefined : this.#workFor(r, work, deviceId);
    return {
      ...rest,
      control: this.#controlFor(deviceId),
      ...(seen === undefined ? {} : { work: seen }),
    };
  }
  /** What a talk that is private to another device is about is not told to this one. */
  #workFor(
    r: Reader,
    work: NonNullable<ComputerInfo['work']>,
    deviceId: string,
  ): NonNullable<ComputerView['work']> {
    const task = this.#isOpenTo(r, work.runId, deviceId) ? taskOf(r, work.runId) : undefined;
    return { ...work, ...(task === undefined ? {} : { task }) };
  }
  #isOpenTo(r: Reader, runId: string, deviceId: string): boolean {
    const thread = r.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'];
    return thread !== undefined && new Visibility(r, deviceId).thread(String(thread));
  }

  statusFor(r: Reader, deviceId: string): Omit<ComputerStatus, 'kind'> {
    const info = this.info();
    const { state = 'unavailable', reason, startsWithinMs, work } = info ?? {};
    const step = this.gate.isClosed ? null : (this.#steps?.now ?? null);
    const next =
      work !== undefined && this.#isOpenTo(r, work.runId, deviceId) ? nextOf(r, work.runId) : undefined;
    return {
      state,
      ...(reason === undefined ? {} : { reason }),
      ...(startsWithinMs === undefined || state !== 'starting' ? {} : { startsWithinMs }),
      ...(work === undefined ? {} : { work: this.#workFor(r, work, deviceId) }),
      ...(this.#row.paused === undefined ? {} : { paused: true }),
      ...(step === null || this.#steps?.runId !== work?.runId ? {} : { step }),
      ...(next === undefined ? {} : { next }),
    };
  }
  /** `at`: the tab that the device is shown. */
  controlFor(r: Reader, deviceId: string, at: string | undefined): Omit<ComputerControl, 'kind'> {
    const control = this.#controlFor(deviceId);
    const awake = this.info()?.state === 'awake';
    const isWhole = control.holder === 'owner' && control.scope === 'full';
    // The owner solves it himself then, and nobody else sees what is there.
    const challenge =
      awake && !isWhole && !this.gate.barred ? (this.source.challenge?.(this.id, at) ?? null) : null;
    const also = awake && !this.gate.isClosed ? (this.source.also?.(this.id, at) ?? []) : [];
    const name =
      control.deviceId === undefined
        ? undefined
        : r.prepare('SELECT name FROM devices WHERE id = ?').get([control.deviceId])?.['name'];
    return {
      control,
      ...(typeof name === 'string' ? { device: name.slice(0, 120) } : {}),
      ...(challenge === null ? {} : { challenge }),
      ...(also.length === 0 ? {} : { also: also.slice(0, 20) }),
      ...(this.#recording.isOn ? { recording: true } : {}),
    };
  }

  close(): void {
    this.gate.over();
    this.gate.stop();
    this.hub.close();
    this.steps.clear();
  }
}
