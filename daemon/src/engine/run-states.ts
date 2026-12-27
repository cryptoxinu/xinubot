import type { Needs, RunState } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { SqlValue, Tx } from '../store/index.ts';
import { isActive, readRun } from './rows.ts';
import type { GivenBack, InputEvent, Run } from './types.ts';

const ENDED = [
  'succeeded',
  'nothing_to_do',
  'failed',
  'cancelled',
  'outcome_unknown',
  'out_of_budget',
] as const;
export type EndState = (typeof ENDED)[number];

/** Every transition of a run. `running` to `running` is a new generation. A state that has ended never changes. */
export const RUN_MOVES: Readonly<Record<RunState, readonly RunState[]>> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['running', 'needs_owner', ...ENDED],
  needs_owner: ['running', 'cancelled', 'outcome_unknown', 'out_of_budget', 'failed'],
  succeeded: [],
  nothing_to_do: [],
  failed: [],
  cancelled: [],
  outcome_unknown: [],
  out_of_budget: [],
};

/**
 * The only writer of `runs.state`. It checks that the run is still in the state the caller saw, under the same
 * generation, and appends `run.state` in the same transaction.
 */
export function moveRun(
  t: Tx,
  run: Run,
  to: RunState,
  o: { reason?: string; needs?: Needs; until?: number; set?: Readonly<Record<string, SqlValue>> } = {},
): Run {
  if (!RUN_MOVES[run.state].includes(to))
    throw new XinuError('conflict', `a run that is ${run.state} does not become ${to}`);
  const set: Record<string, SqlValue> = {
    state: to,
    state_reason: o.reason ?? null,
    needs: o.needs ?? null,
    ...o.set,
  };
  const columns = Object.keys(set);
  const { changes } = t
    .prepare(
      `UPDATE runs SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND state = ? AND generation = ?`,
    )
    .run([...Object.values(set), run.id, run.state, run.generation]);
  if (changes !== 1) throw new XinuError('conflict', 'the run has moved on');
  t.append({
    type: 'run.state',
    threadId: run.threadId,
    payload: {
      ...{ runId: run.id, state: to },
      ...(o.reason === undefined ? {} : { reason: o.reason }),
      ...(o.needs === undefined ? {} : { needs: o.needs }),
      ...(o.until === undefined ? {} : { until: o.until }),
    },
  });
  return readRun(t, run.id);
}

/**
 * What waits to be read beside the owner's messages. Three are for the engine alone: `limit`, the request that was refused,
 * `handed_back`, when the owner has given a computer back, and `go_on`, their word that long work may take one more leg.
 */
export type StoredInput =
  ForWorker | { kind: 'limit'; limit: string; amountMicro: number } | HandedBack | { kind: 'go_on' };
/** `past`: the owner has the computer again since, so it ends no wait any more. The run still reads what it says. */
export interface HandedBack {
  kind: 'handed_back';
  back?: GivenBack;
  past?: true;
}
type ForWorker = Exclude<InputEvent, { kind: 'owner_message' }>;
export const forWorker = (i: StoredInput): i is ForWorker =>
  i.kind !== 'limit' && i.kind !== 'handed_back' && i.kind !== 'go_on';

export function storedInputs(t: Pick<Tx, 'prepare'>, runId: string): StoredInput[] {
  const row = t.prepare('SELECT inputs FROM runs WHERE id = ?').get([runId]);
  return row === undefined ? [] : (JSON.parse(String(row['inputs'])) as StoredInput[]);
}

export function writeInputs(t: Tx, runId: string, inputs: readonly StoredInput[]): void {
  t.prepare('UPDATE runs SET inputs = ? WHERE id = ?').run([JSON.stringify(inputs), runId]);
}

/** Leaves something for an active run to read at its next step. One that has ended reads nothing more. */
export function pushInput(t: Tx, run: Run | null, input: StoredInput): void {
  if (run === null || !isActive(run.state)) return;
  writeInputs(t, run.id, [...storedInputs(t, run.id), input]);
}
