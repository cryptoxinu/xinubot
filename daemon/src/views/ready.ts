import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { Registry } from '../registry.ts';
import type { EventRow } from '../store/index.ts';
import { textOf } from './rows.ts';

/**
 * Views that a part of the daemon composes itself, such as the one of the owner's money. A bot asks for one by its name,
 * `{"ready": "money"}`, and types nothing of it. When somebody looks at it, it is composed again: a list that had no rows
 * when it was made is there as soon as it has some (R-620).
 */
export interface Reads {
  bot: string;
  space: string;
}
export interface ReadyView {
  /** As a bot might send it. `none`: words for the bot when there is nothing to show yet. */
  make(
    r: Reader,
    at: Reads,
  ): {
    view: JsonObject;
    none?: string;
    /** Of what it has read itself. What comes through a source of the view has its labels from there. */
    labels?: Labels;
  };
  /** Whether this event is about what it shows, also where it has shown nothing of it so far. */
  touches(e: Pick<EventRow, 'type' | 'payload'>, at: Reads): boolean;
}

export const readyViews = new Registry<string, ReadyView>('ready view');
export const registerReadyView = (name: string, view: ReadyView): void => readyViews.add(name, view);

/** The ready view that is asked for, or none. */
export function askedReady(given: unknown): { name: string; ready: ReadyView } | undefined {
  const name =
    typeof given === 'object' && given !== null && 'ready' in given ? textOf(given.ready as Json) : '';
  const ready = readyViews.get(name);
  return ready === undefined ? undefined : { name, ready };
}
