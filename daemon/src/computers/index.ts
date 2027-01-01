import type { ComputerInfo as ComputerView, RunStateChanged, StepProgress } from '@xinu/proto';
import { ACTIVE } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { EventRow, Tx } from '../store/index.ts';
import { Computer, type ComputerParts, helped } from './computer.ts';
import { type ComputerRow, allRows, dropRow, fresh, readRow, writeRow } from './rows.ts';
import type { ComputerId, ComputerSource, ComputerTab } from './types.ts';

export type { AskBack } from './computer.ts';
export { type OwnerAct, type TakeRecorder, registerRecorder } from './record.ts';
export type * from './types.ts';

/** How long a start is waited for, so that a refusal reaches the owner at once. The rest is told as it comes. */
const START_SAYS_MS = 1000;
/** What can change the next line of a bot's plan, or who is at work. */
const OF_INTEREST: ReadonlySet<string> = new Set([
  'card.created',
  'card.updated',
  'run.state',
  'step.progress',
]);

type Reader = Pick<Tx, 'prepare'>;

/** What the executor asks before each call of a run (rules 17 and 19). */
export interface ComputerHolds {
  /** Whether this run stands still: the owner has its computer, or has paused it. */
  stands(runId: string): boolean;
  /** For a call that a computer has refused, as the owner has it: the run stands still from now on. False: it is free again. */
  join(runId: string, computer: string): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    /** L54: every computer of a bot, whatever it is. In `wire`, through `Host.extend`, a source adds itself. */
    computers: Computers;
    computerHolds: ComputerHolds;
  }
}

/** The computers of all sources, each with the one gate that says who has it. */
export class Computers implements ComputerHolds {
  readonly #p: ComputerParts;
  readonly #sources: ComputerSource[] = [];
  readonly #open = new Map<ComputerId, Computer>();
  #undo: (() => void) | null = null;
  /** What was written before this process. Null: not read yet. */
  #stored: Map<ComputerId, ComputerRow> | null = null;

  constructor(p: ComputerParts) {
    this.#p = p;
  }

  /** In `wire` only. */
  add(source: ComputerSource): void {
    if (this.#sources.some((s) => s.source === source.source))
      throw new XinuError('conflict', `the source ${source.source} is there already`);
    this.#sources.push(source);
    source.onChange((c) => this.#one(c.id)?.changed());
  }

  /** Whoever had a computer when the daemon stopped has it no more, and the bot may still not go on (rule 20). */
  begin(): void {
    for (const id of this.#ids()) this.#one(id);
  }
  /**
   * From the first time that anybody asks for a computer. The host begins its modules within a minute after a start, and
   * in that time a run can end and an owner can look already.
   */
  #listen(): void {
    this.#undo ??= this.#p.store().onCommit((rows) => {
      if (rows.some((e) => OF_INTEREST.has(e.type))) this.#saw(rows);
    });
  }
  close(): void {
    this.#undo?.();
    for (const c of this.#open.values()) c.close();
  }

  /**
   * It is there no more and never comes again, such as a Mac that was lent for one work. Nobody can give it back, so whoever
   * stood still because of it goes on, and nobody is asked for a hand in it.
   */
  gone(id: ComputerId): void {
    const { store, signals } = this.#p;
    this.#open.get(id)?.close();
    this.#open.delete(id);
    this.#stored?.delete(id);
    store().tx((t) => {
      helped(t, id, 'superseded');
      const row = readRow(t, id);
      if (row === null) return;
      const isActive = (run: string): boolean =>
        t
          .prepare('SELECT 1 FROM runs WHERE id = ? AND state IN (SELECT value FROM json_each(?))')
          .get([run, JSON.stringify(ACTIVE)]) !== undefined;
      for (const run of row.runs) if (isActive(run)) signals().handedBack(t, run);
      dropRow(t, id);
    });
  }
  /** The owner has helped at the computer itself, and not in the view. */
  helped(id: ComputerId): void {
    this.#p.store().tx((t) => helped(t, id));
  }
  /** Those of which something is written down, by the beginning of their names. */
  written(r: Reader, prefix: string): ComputerId[] {
    return allRows(r).flatMap(([id]) => (id.startsWith(prefix) ? [id] : []));
  }

  // -- Which there are

  #ids(): ComputerId[] {
    return this.#sources.flatMap((s) => s.list().map((c) => c.id));
  }
  #one(id: string): Computer | null {
    const there = this.#open.get(id as ComputerId);
    if (there !== undefined) return there;
    const source = this.#sources.find((s) => s.list().some((c) => c.id === id));
    if (source === undefined) return null;
    const known = id as ComputerId;
    const row = this.#rows().get(known) ?? fresh(this.#p.clock.now());
    const made = new Computer({ id: known, source, row, parts: this.#p });
    this.#open.set(known, made);
    this.#listen();
    made.gate.begin();
    return made;
  }
  get(id: string): Computer {
    const c = this.#one(id);
    if (c === null) throw new XinuError('not_found', 'there is no such computer');
    return c;
  }
  list(r: Reader, deviceId: string): ComputerView[] {
    return this.#ids().flatMap((id) => this.#one(id)?.viewFor(r, deviceId) ?? []);
  }
  /** The computer in which this run is at work. */
  ofRun(runId: string): Computer | null {
    for (const id of this.#ids()) {
      const c = this.#one(id);
      if (c?.info()?.work?.runId === runId) return c;
    }
    return null;
  }

  /** For a card that opens it at the tab of this run. */
  placeOf(runId: string): { computer: ComputerId; at?: ComputerTab['at'] } | null {
    const c = this.ofRun(runId);
    if (c === null) return null;
    const at = c.source.tabOf?.(c.id, runId) ?? null;
    return { computer: c.id, ...(at === null ? {} : { at }) };
  }

  /** The rows as they stood, under new numbers: what was seen or signed under the old ones holds no more. */
  #rows(): Map<ComputerId, ComputerRow> {
    if (this.#stored !== null) return this.#stored;
    const { store, signals, clock } = this.#p;
    const rows = store().tx((t) => {
      const active = new Set(
        t
          .prepare(`SELECT id FROM runs WHERE state IN (SELECT value FROM json_each(?))`)
          .all([JSON.stringify(ACTIVE)])
          .map((r) => String(r['id'])),
      );
      return allRows(t).map(([id, was]): [ComputerId, ComputerRow] => {
        const row = {
          ...was,
          ...{ gen: was.gen + 1, since: clock.now(), closed: was.barred },
          runs: was.runs.filter((run) => active.has(run)),
        };
        if (row.paused !== undefined && !active.has(row.paused)) delete row.paused;
        if (!row.barred) {
          for (const run of row.runs) if (run !== row.paused) signals().handedBack(t, run);
          row.runs = row.paused === undefined ? [] : [row.paused];
        }
        writeRow(t, id, row, clock.now());
        return [id, row];
      });
    });
    this.#stored = new Map(rows);
    return this.#stored;
  }

  // -- The runs

  stands(runId: string): boolean {
    // One whose source is not there any more holds nobody: there is nothing that could be given back.
    return this.#ids().some((id) => this.#one(id)?.stands(runId) === true);
  }
  join(runId: string, computer: string): boolean {
    return this.#one(computer)?.joins(runId) ?? false;
  }

  #saw(rows: readonly EventRow[]): void {
    try {
      for (const { type, payload } of rows) {
        if (type === 'step.progress') {
          const { runId, tool, summary } = payload as unknown as StepProgress;
          for (const c of this.#open.values()) c.progress(runId, tool, summary);
        } else if (type === 'run.state') {
          const { runId, state } = payload as unknown as RunStateChanged;
          if (state === 'running' || state === 'queued') continue;
          for (const c of this.#open.values()) {
            c.progress(runId, null, '');
            if (!ACTIVE.includes(state)) c.runEnded(runId);
          }
        }
      }
      for (const c of this.#open.values()) c.tell();
    } catch (e) {
      this.#p.log().error('computers.events', e);
    }
  }

  // -- What the owner does with it

  async start(id: string): Promise<void> {
    const { source, id: known } = this.get(id);
    const { clock, log } = this.#p;
    const started = source.start(known, 'owner');
    started.catch((e: unknown) => log().error('computers.start', e));
    let timer = { cancel: (): void => undefined };
    const said = new Promise<void>((resolve) => {
      timer = clock.setTimer(START_SAYS_MS, resolve);
    });
    try {
      await Promise.race([started, said]);
    } finally {
      timer.cancel();
    }
  }
  async stop(id: string): Promise<void> {
    const { source, gate, id: known } = this.get(id);
    if (gate.isClosed) throw new XinuError('conflict', 'give the computer back first');
    await source.stop(known);
  }
}
