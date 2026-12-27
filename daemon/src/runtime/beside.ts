import type { Run } from '../engine/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Part } from './history.ts';

type Reader = Pick<Tx, 'prepare'>;

/** What code tells a bot at the beginning of a run, beside what the owner wrote: clean text of the kind `told`. */
export type Beside = (r: Reader, run: Run) => Part[];
const all = new Registry<string, Beside>('note beside the input');

/** In `wire` only. */
export function registerBeside(name: string, fn: Beside): void {
  all.add(name, fn);
}
export const besideOf = (r: Reader, run: Run): Part[] =>
  all.keys().flatMap((name) => all.get(name)?.(r, run) ?? []);
