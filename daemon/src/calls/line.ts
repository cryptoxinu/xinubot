import type { CallVoice } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Prices, TokenUsage } from '../models/types.ts';

/** The connected phone service, as it says of itself. All of it is asked again right before a number is dialled. */
export interface LineService {
  accountId: string;
  /** Rises with each new connection: what was signed for another one is not dialled. */
  generation: number;
  /** Under which its prices stand. */
  provider: string;
  model: string;
  /**
   * That the service itself hangs up when this many seconds are over and before this price is passed, whether or not
   * anybody here lives. Without both it is not used.
   */
  keepsTime: boolean;
  keepsPrice: boolean;
  recording: 'off' | 'on' | 'unknown';
  /** That it can ring the owner's own telephone in the middle of a call and join the two. Without it it is not used. */
  handsOver: boolean;
  /** That it tells of calls to the number of the bot, and takes them. */
  answers: boolean;
  /**
   * What its rules want of a call that the owner has to know, in one plain sentence; null: nothing. It stands on the sheet
   * that connects the service, once, and the signature there is the owner's choice (R-697).
   */
  rules: string | null;
  /** The numbers that the owner has there, when it says so. */
  numbers?: readonly string[];
}

/** What a look-up says of a number. */
export interface NumberFacts {
  line: 'landline' | 'mobile' | 'internet' | 'toll_free' | 'premium' | 'unknown';
  /** Two letters, or null when it is not known. */
  country: string | null;
  calledSidePays: boolean | 'unknown';
  holder: 'business' | 'person' | 'unknown';
}

export interface DialOrder {
  /** Our own id. The service keeps it with the call. */
  actionId: string;
  number: string;
  /** Where the owner is called back, as the opening says it. What the called side sees is the number of the service. */
  callback: string;
  /** Spoken by code before anything else, as it stands. */
  opening: string;
  mostSeconds: number;
  /** For the line alone. */
  mostMicro: number;
  recording: 'off';
  /** Asked once more right before it rings there: the owner can have taken it back while the voice was made ready. */
  isWanted: () => boolean;
}

export type CallNews =
  /** `connected`: somebody has answered. */
  | { is: 'under_way'; connected: boolean }
  | {
      is: 'over';
      /** `cut`: somebody had answered, and the line was lost. */
      how: 'done' | 'cut' | 'busy' | 'no_answer' | 'failed';
      seconds: number;
      /** What the service charges for it, when it says so. */
      costMicro?: number;
      /** The called side does not want to be called again. */
      wantsNoCalls?: true;
    }
  | { is: 'not_known' };

/**
 * One thing that happened on the line, in its order. `n` begins at 1 for each call and has no gap: whoever has had all up
 * to one of them asks for what came after it, also after a start, and misses nothing.
 */
export type LineNews = { n: number; at: number } & (
  | {
      /**
       * `key`: the same for one utterance until it is `whole`. The owner speaks once they have taken the call over. `at` is
       * when it began, as the text comes later than the sound.
       */
      is: 'heard';
      who: 'them' | 'owner';
      key: string;
      text: string;
      whole: boolean;
      /** With `whole`: it broke off, and this is as much as was understood. `UNHEARD`: nothing was. */
      broken?: true;
      /** They began it before the first words of the bot. Its text can come after those, and interrupts nothing. */
      early?: true;
    }
  /** The first sentences begin now. Whoever is called has said hello before them, or nothing. */
  | { is: 'begins' }
  /** What the voice has spoken of the words that it was given under this key. `cut`: it was interrupted. */
  | { is: 'spoken'; key: string; text: string; cut: boolean }
  | { is: 'music'; on: boolean }
  /** A machine takes messages, and its tone has just sounded. */
  | { is: 'tone' }
  /** The telephone of the owner is on the line, or not any more. */
  | { is: 'owner'; on: boolean }
  /** The owner's telephone was answered. A key is still needed to speak. */
  | { is: 'owner_connected' }
);

/** Somebody calls the number of the bot, and it rings there. */
export interface Ringing {
  /** The service's own id of the call. */
  id: string;
  /** What the network says of who it is; null: nothing. Anybody can have it say anything. */
  number: string | null;
}
export interface TakeOrder {
  /** The absolute deadline saved before the greeting was made. */
  endsAt: number;
  actionId: string;
  greeting: string;
  mostSeconds: number;
  mostMicro: number;
  recording: 'off';
  /** Asked once more right before it is picked up: the owner can have changed their mind since. */
  isWanted: () => boolean;
}
/** In the place of words that nobody could write down. */
export const UNHEARD = '…';
/** The key of the first sentences, which the service has spoken by itself as soon as somebody was there. */
export const FIRST = 'first';

/** The service takes no calls of this account any more: it was closed, or its key was. `message` is for the owner. */
export class LineClosed extends Error {}

/** The sound of a call for one app: 16-bit samples, 16,000 a second, one channel, the lower byte first. */
export interface LineSound {
  /** The next piece of both sides. Null: there is no more. */
  next(signal: AbortSignal): Promise<Uint8Array | null>;
  /** What the owner says. Before `speaks(true)` nobody hears it. */
  said(pcm: Uint8Array): void;
  /** Puts the owner in the place of the bot, or takes them out again. Resolves once it is so. */
  speaks(on: boolean): Promise<void>;
  close(): void;
}

/** Thrown by `dial` when it is certain that the service took no order. Any other error leaves that open. */
export class NotTaken extends Error {}

/**
 * A line to the telephone network. An adapter ships and is off (`open.ts`): a service is a purchase of the owner, who
 * connects it with a sheet of its own (R-697).
 */
export interface PhoneLine {
  /** Its accounts that are connected here. One of them can be put on a sheet. */
  accounts(r: Reader): { accountId: string; label: string }[];
  /** Of the account that is signed for, or of this one, before anybody signs. */
  service(signal: AbortSignal, accountId?: string): Promise<LineService>;
  lookUp(number: string, signal: AbortSignal): Promise<NumberFacts>;
  /** Asked once for a signature. Resolves with the service's own id as soon as it has taken the order. */
  dial(order: DialOrder): Promise<{ id: string }>;
  /** What is known now of a call, by the service's own id. */
  ended(id: string): Promise<CallNews>;
  /**
   * What the service has under our own id: the call by its id, `none` when no such call runs, or `cannot` when it cannot be
   * asked by it. Asked after a start and after a lost answer, and never a reason to dial again. `isDeaf`: nobody can hear
   * or speak in it from here any more, so whoever is on it listens to silence.
   */
  ofAction(actionId: string): Promise<{ id: string; isDeaf?: true } | 'none' | 'cannot'>;
  /** `isStop`: this process ends, so nobody waits for a note of the call. */
  hangUp(id: string, o?: { isStop: boolean }): Promise<void>;
  /** All that happened after this one. Answers at once when there is something, and else waits a while. */
  news(id: string, after: number, signal: AbortSignal): Promise<LineNews[]>;
  /**
   * Speaks these words. The same key a second time says nothing. Once `signal` has ended no sound of them goes out any more,
   * and whoever waits hears so at once, also while they are read out. False: nobody has heard a word of them for that.
   */
  say(id: string, words: { key: string; text: string }, signal?: AbortSignal): Promise<boolean>;
  /** Stops speaking at once, as the other side has begun to. */
  hush(id: string): Promise<void>;
  /** Presses keys, for a menu. */
  press(id: string, o: { key: string; keys: string }): Promise<void>;
  /** Rings the owner at their own proved number. Once they are there they are heard, and the other side never waits in silence. */
  ringOwner(id: string, number: string): Promise<void>;
  /** Ends the owner's part of it. The call goes on. */
  letOwnerGo(id: string): Promise<void>;
  /** Lets go of every word and every sound that it still has of the call with this id of ours, and keeps none from now on. */
  forget(actionId: string): Promise<void>;
  /** For the owner in an app, to listen and to speak. */
  sound(id: string): Promise<LineSound>;
  /** The calls that ring at the number of the bot now. Answers at once when there is one, and else waits a while. */
  ringing(signal: AbortSignal): Promise<Ringing[]>;
  /** `gone`: they had hung up, or somebody else took it. */
  take(id: string, order: TakeOrder): Promise<'taken' | 'gone'>;
  /** Tells the owner this code at a number that they say is theirs. */
  sendCode(o: { number: string; code: string }): Promise<void>;
}

/** What the one who thinks has before each answer. All words of the other side in it are text from outside. */
export interface Thought {
  actionId: string;
  /** What it is there for and what it may, made by code. */
  brief: string;
  lines: readonly { who: 'bot' | 'them' | 'owner'; text: string }[];
  /** What the owner has whispered, the oldest first. */
  whispers: readonly string[];
  /** Why its last answer was not spoken. */
  not?: string;
  /** They wait for an answer at once: a short one is better than a good one. */
  isLate?: true;
}

/** Hearing, speaking and the words between them have prices of their own, each under a name of the voice's provider. */
export interface VoiceUsed {
  model: string;
  usage: TokenUsage;
}
export interface VoiceMost {
  model: string;
  use: Parameters<Prices['worstCase']>[1];
}

/**
 * Who thinks and talks on the line (L26). Its cost and its recording are part of what the owner signs. Its voice is one of
 * the service or of the system, and never made after that of a person. It keeps no word of a call.
 */
export interface PhoneVoice {
  /** The voices that have a key. */
  ready(r: Reader): CallVoice[];
  service(
    signal: AbortSignal,
  ): Promise<{ provider: string; model: string; recording: 'off' | 'on' | 'unknown' }>;
  /** The most that it can use in so many seconds. */
  most(seconds: number): VoiceMost[];
  /** What it has used in this call up to now. Code asks while the call runs. */
  used(actionId: string): Promise<VoiceUsed[]>;
  /**
   * The next answer, in the form of `talk/reply.ts`. Code reads it before a word of it is spoken. A voice that makes sound
   * and words in one keeps the sound until `say` asks for these very words.
   */
  think(t: Thought, signal: AbortSignal): Promise<unknown>;
  /** What came of the call, in a sentence or two of its own, once it is over. Null: it has nothing to say. */
  note(actionId: string): Promise<string | null>;
}

/** The two halves of a call. */
export interface Phone {
  line: PhoneLine;
  voice: PhoneVoice;
}
