import type { DraftFact, JsonObject, RecipientName } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { sameJson } from '../policy/case.ts';
import { Registry } from '../registry.ts';
import type { Channel, Draft } from './types.ts';

/** What a connector knows of the place that a draft goes to and of what its text does there. No model has a word in it. */
export interface Stated {
  /** The gravest first. */
  facts: DraftFact[];
  /** To whom it goes, by the address in the target. Without it as the draft names them. */
  to?: RecipientName[];
}
/** `text`: all that would go out. It reads only what is stored, so that it can be asked in the transaction of a send. */
export type StatedOf = (r: Reader, target: JsonObject, text: string) => Stated;

const known = new Registry<Channel, StatedOf>('facts of a draft');
/**
 * A connector that registers one hands the same facts out as `shown` of its `registerSendFacts`. They are compared when the
 * send goes, so a channel that forgets this sends nothing.
 */
export const registerStated = (channel: Channel, fn: StatedOf): void => known.add(channel, fn);

export const statedOf = (r: Reader, d: Pick<Draft, 'channel' | 'target'>, text: string): Stated =>
  known.get(d.channel)?.(r, d.target as JsonObject, text) ?? { facts: [] };

/**
 * Whether what was shown is still so. The yes to a first post itself ends that it is the first one, and nobody has to be
 * asked again for that. That it is one again, as after the conversation was closed, is news.
 */
export function isStillSo(now: readonly DraftFact[], shown: readonly DraftFact[]): boolean {
  const isFirst = now.some((f) => f.kind === 'first_post');
  return sameJson(
    now,
    shown.filter((f) => isFirst || f.kind !== 'first_post'),
  );
}
/** Whether all that the owner or a permission said yes to is still so. */
export const isAsStated = (
  r: Reader,
  d: Pick<Draft, 'channel' | 'target'>,
  text: string,
  shown: readonly DraftFact[] = [],
): boolean => isStillSo(statedOf(r, d, text).facts, shown);

/** For an app that does not know facts: those that are a warning, in words. */
export const warningsIn = (facts: readonly DraftFact[]): string[] =>
  facts.filter((f) => f.kind !== 'readers').map((f) => f.text);
