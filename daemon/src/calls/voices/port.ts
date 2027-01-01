import type { CallVoice } from '@xinu/proto';
import type { VoiceMost, VoiceUsed } from '../line.ts';
import type { Lent } from '../lines/carrier.ts';
import type { PriceSet } from '../../models/prices.ts';

/** What was spoken in answer to one question. The sound has the rate of the line. */
export interface Spoken {
  /** The words, as the service itself wrote down what it spoke. */
  words: string;
  sound: Uint8Array;
  /** What it gave into the function `notes`. */
  more: Record<string, unknown>;
}

/**
 * One question, one spoken answer, and then it is over. Each has a session of its own: nothing of a call piles up at the
 * service, so an answer late in a call costs no more than the first one.
 */
export interface OneTurn {
  ask(text: string, signal: AbortSignal): Promise<Spoken>;
  close(): void;
}

/** Writes down what one side says. Where a sentence begins and ends is told by the room, which hears the pauses. */
export interface Ear {
  begins(): void;
  hears(pcm: Uint8Array): void;
  ends(): void;
  close(): void;
}
export interface EarOrder {
  /** All of the sentence as it is known now. `isWhole`: nothing of it changes any more; without a word it was a noise. */
  heard(text: string, isWhole: boolean): void;
  /** The connection was lost. */
  lost(): void;
  /** Names that it may hear. */
  names: readonly string[];
}
export type Counts = (used: VoiceUsed) => void;

/** A voice. Another service is one more file with this in it, one connection and its prices. */
export interface VoiceMaker {
  id: CallVoice;
  name: string;
  /** Under which its prices stand, and the name of what speaks. */
  provider: string;
  model: string;
  /** From the page of the service. */
  prices: Readonly<Record<string, PriceSet>>;
  keyPage: string;
  /** What the owner has to know before they give a key. */
  note: string;
  /** Whether the service takes this key. */
  isGood(l: Lent): Promise<boolean>;
  opens(l: Lent, counts: Counts): Promise<OneTurn>;
  listens(l: Lent, o: EarOrder, counts: Counts): Promise<Ear>;
  /** The most that it can use in so many seconds of a call. */
  most(seconds: number): VoiceMost[];
}

/** What goes beside the spoken words. It is the form of `talk/reply.ts` without `say`. */
export const NOTES = {
  name: 'notes',
  description: 'What nobody on the line hears. Call it first, and only when one of these is needed.',
  parameters: {
    type: 'object',
    properties: {
      keys: { type: 'string', description: 'Only for a menu that asks for a key: the key.' },
      agrees: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            line: { type: 'integer', description: 'The number of the line under "You may agree to".' },
            what: { type: 'string', description: 'What was agreed, in a few words.' },
          },
          required: ['line', 'what'],
        },
      },
      left: {
        type: 'array',
        items: { type: 'string' },
        description: 'What came up that you may not settle.',
      },
      caller: {
        type: 'object',
        properties: { name: { type: 'string' }, wants: { type: 'string' } },
        description: 'How they call themselves, and what they want.',
      },
      promise: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['message', 'call_back', 'appointment', 'move'] },
          what: { type: 'string', description: 'In a few words.' },
          slot: { type: 'integer', description: 'The number of the free time.' },
          from: { type: 'string', description: 'For a move: when it is now, as 2027-01-05T10:30.' },
        },
        required: ['kind', 'what'],
      },
      flag: {
        type: 'string',
        enum: ['who', 'urgent', 'asked', 'stop', 'spam'],
        description:
          '"who": they ask who or what is speaking and mean a person or a machine. "urgent": an emergency, or somebody who is upset. "asked": they want the owner on the line. "stop": they do not want such calls. "spam": somebody who sells or deceives.',
      },
      waits: { type: 'boolean', description: 'You say nothing now and wait.' },
      ends: { type: 'boolean', description: 'Everything is said, and what you say now are your last words.' },
    },
  },
} as const;
/** In the place of the written form of an answer, for a voice that speaks at once. */
export const SPEAKS = `Answer by speaking: one or two short sentences, and they hear every word of it. What is not for their ears goes into the function "notes", which you call before you speak, and only when one of its fields is needed.`;
export const READS = (text: string): string =>
  `Read these words out, exactly as they stand, in a friendly and natural voice. Say nothing before them and nothing after them.\n\n${text}`;

/** After these there is nothing to say: code speaks. */
export const isSilent = (more: Record<string, unknown>): boolean =>
  more['waits'] === true || typeof more['flag'] === 'string';

export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
export const asObject = (x: unknown): Record<string, unknown> => (isObject(x) ? x : {});
export function parsed(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string') return {};
  try {
    return asObject(JSON.parse(text));
  } catch {
    return {};
  }
}
export const countOf = (x: unknown): number => (typeof x === 'number' && x > 0 ? Math.ceil(x) : 0);

/** So many tokens go out with one question at most: what is written there is cut before it. */
export const MOST_ASKED = 5000;
/** The other side is never spoken to more often than this in one call, counting what was never heard. */
export const turnsIn = (seconds: number): number => Math.ceil(seconds / 5) + 1;
