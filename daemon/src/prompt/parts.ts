import { Registry } from '../registry.ts';
import type { PromptSources } from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    /** All parts together, as the loop reads them. */
    promptSources: PromptSources;
  }
}

type Part = keyof PromptSources;
type Field<K extends Part> = keyof Awaited<ReturnType<PromptSources[K]>> & string;
/** What one module gives of a part: all of its fields or some of them. */
export type PartOf<K extends Part> = (
  ...a: Parameters<PromptSources[K]>
) => PartialResult<ReturnType<PromptSources[K]>>;
type PartialResult<R> = R extends Promise<infer V> ? Promise<Partial<V>> : Partial<R>;

export const FIELDS: { readonly [K in Part]: readonly Field<K>[] } = {
  tools: ['core', 'pinned'],
  owner: ['profile', 'standing', 'labels'],
  bot: ['soul', 'voiceCard', 'model', 'labels'],
  memory: ['memory', 'spaceIndex', 'labels'],
  indexes: ['skills', 'connectors', 'labels'],
  volatile: [
    'task',
    'mandate',
    'skills',
    'recall',
    'openLoops',
    'capture',
    'house',
    'meeting',
    'ways',
    'accounts',
    'labels',
  ],
  opening: ['text', 'labels', 'throughTseq'],
  kept: ['text', 'labels'],
};

export type GivenPart = (...a: never[]) => unknown;
export const givenParts = new Registry<`${Part}.${string}`, GivenPart>('prompt part');

/**
 * Replaces a part of the built-in prompt sources, or the fields named, in `wire` only. A field has one owner: a second
 * one stops the start. The part of a module that is off gives an empty text, and without the models of a bot there is no turn.
 */
export function promptPart<K extends Part>(
  k: K,
  fn: PartOf<K>,
  fields: readonly Field<K>[] = FIELDS[k],
): void {
  for (const f of fields) givenParts.add(`${k}.${f}`, fn);
}
