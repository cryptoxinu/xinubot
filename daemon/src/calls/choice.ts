import type { CallVoice, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';

/** What the owner has chosen for all calls. None of it allows a call: that takes a signature each. */
export interface CallsChosen {
  /** Whether the text of a call stays when it is over. */
  keepText: boolean;
  /** How the owner takes a call over. */
  takes: 'app' | 'phone';
  /** `says_it`: the first words say that the call is automated. */
  opening: 'plain' | 'says_it';
  voice: CallVoice;
}
const FIRST: CallsChosen = { keepText: false, takes: 'app', opening: 'plain', voice: 'gemini' };

export const chosenOf = (r: Reader): CallsChosen => ({
  ...FIRST,
  ...readMeta<JsonObject>(r, 'calls_choice', {}),
});
export function choose(t: Tx, change: Partial<CallsChosen>, now: number): void {
  writeMeta(t, 'calls_choice', { ...chosenOf(t), ...change } as never, now);
}
