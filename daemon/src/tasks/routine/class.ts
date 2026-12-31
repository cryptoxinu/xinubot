import type { Labels } from '@xinu/proto';
import type { Audience } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { Registry } from '../../registry.ts';
import type { ResultRow } from '../ends/rows.ts';
import type { Route, TaskJson, TaskSource } from '../schema/types.ts';

/** Where a place of a task is read for a routine. */
export interface SourceAt {
  bot: string;
  space: string;
  source: TaskSource;
  automation?: string;
  /** The rules of the task about other addresses than those of the place itself: why not, or null. */
  mayOpen?: (addresses: readonly string[]) => string | null;
}
/** `audience`: those who read the cards of the routine. What is not for them is to it as if it were not there. */
export interface SourceFor extends Pick<SourceAt, 'bot' | 'space' | 'source'> {
  audience: Audience;
}
/**
 * The rows of a place, or in words for the owner why nobody could look. A failure is thrown. `mayTell`: whether those who
 * read the cards of the routine may be told of this, asked in the transaction that tells them.
 */
export type SourceRead = (
  { is: 'read'; rows: ResultRow[]; labels: Labels; asOf?: string } | { is: 'not_checked'; why: string }
) & { mayTell?: (r: Reader) => boolean };
/** Reads the places of one route by code alone (rule 42). */
export interface SourceReader {
  /** Null when code can read this place now; else why not, as the end of "“Kestrel” …". */
  whyNot(r: Reader, at: SourceFor): string | null;
  read(at: SourceAt, signal: AbortSignal): Promise<SourceRead>;
}
const readers = new Registry<Route, SourceReader>('reader of a place of a task');
/**
 * In `wire`: one for each route. `tool` is here. L89d brings `interface`, and L89f the learned steps of `fetch` and
 * `browser`, whose reader says "is not proved yet" until they are. A place on a list that forbids automated use is refused
 * by the reader that would open it (rule 46).
 */
export const registerSourceReader = (route: Route, reader: SourceReader): void => readers.add(route, reader);
export const readerOf = (route: Route): SourceReader | undefined => readers.get(route);

export interface Class {
  form: 'code' | 'model';
  /** In words for the sheet and the bot. */
  reason: string;
}
const model = (reason: string): Class => ({ form: 'model', reason });
const WHY: Readonly<Record<Route, string>> = {
  interface: 'has no interface here yet',
  fetch: 'is a page that a model has to read',
  browser: 'is read in a browser, whose steps are not proved yet',
  tool: 'has no system behind it',
  by_hand: 'has no address that code can read',
};

/**
 * Whether code alone can do a task (R-166, rule 42). Nobody says it: it follows from the places of the task and the tools of
 * the routine, never from how a step is worded. It is worked out again at each change and at each firing.
 */
export function classOf(
  r: Reader,
  task: TaskJson,
  at: { bot: string; space: string; audience: Audience; hasInputs: boolean; hasTools: boolean },
): Class {
  if (task.sources.length === 0) return model('It names no place that code can read.');
  for (const source of task.sources) {
    if (source.route === 'fetch' && (task.result.fields?.length !== 1 || task.result.fields[0] !== 'price'))
      return model('The page reader checks a single price only.');
    const reader = readerOf(source.route);
    const { bot, space, audience } = at;
    const why = reader === undefined ? WHY[source.route] : reader.whyNot(r, { bot, space, audience, source });
    if (why !== null) return model(`“${source.label}” ${why}.`);
  }
  // How a step is worded says nothing for sure. What does more than read needs a tool, and no code has one.
  if (at.hasTools) return model('It asks for tools, and only a model uses them.');
  if (task.result.form === 'file') return model('It ends with a file, which code does not write.');
  if (at.hasInputs) return model('Code reads its places as they are, and cannot put your words into them.');
  return {
    form: 'code',
    reason:
      'Code reads every place of it and tells what is there, so no model is asked. It does nothing else.',
  };
}
