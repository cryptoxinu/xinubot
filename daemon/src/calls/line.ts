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
  /** What the called side sees and can call back. */
  callback: string;
  /** Spoken by code before anything else, as it stands. */
  opening: string;
  mostSeconds: number;
  /** For the line alone. */
  mostMicro: number;
  recording: 'off';
}

export type CallNews =
  /** `connected`: somebody has answered. */
  | { is: 'under_way'; connected: boolean }
  | {
      is: 'over';
      how: 'done' | 'busy' | 'no_answer' | 'failed';
      seconds: number;
      /** What the service charges for it, when it says so. */
      costMicro?: number;
      /** The called side does not want to be called again. */
      wantsNoCalls?: true;
    }
  | { is: 'not_known' };

/** Thrown by `dial` when it is certain that the service took no order. Any other error leaves that open. */
export class NotTaken extends Error {}

/**
 * A line to the telephone network. No adapter ships: a service is a purchase of the owner, and a lawyer's look comes
 * before the first real call (R-643). Only a test hands one in.
 */
export interface PhoneLine {
  service(signal: AbortSignal): Promise<LineService>;
  lookUp(number: string, signal: AbortSignal): Promise<NumberFacts>;
  /** Asked once for a signature. Resolves with the service's own id as soon as it has taken the order. */
  dial(order: DialOrder): Promise<{ id: string }>;
  /** What is known now of a call, by the service's own id. */
  ended(id: string): Promise<CallNews>;
  /**
   * What the service has under our own id: the call by its id, `none`, or `cannot` when it cannot be asked by it. Asked
   * after a start and after a lost answer, and never a reason to dial again.
   */
  ofAction(actionId: string): Promise<{ id: string } | 'none' | 'cannot'>;
  hangUp(id: string): Promise<void>;
  /** Tells the owner this code at a number that they say is theirs. */
  sendCode(o: { number: string; code: string }): Promise<void>;
}

/**
 * Who talks on the line (L26). Its cost and its recording are part of what the owner signs. It says what was signed and
 * nothing else, and it hears the call without keeping a word of it.
 */
export interface PhoneVoice {
  service(
    signal: AbortSignal,
  ): Promise<{ provider: string; model: string; recording: 'off' | 'on' | 'unknown' }>;
  /** The most that it can use in so many seconds. */
  most(seconds: number): Parameters<Prices['worstCase']>[1];
  /** What it has used in this call up to now. Code asks while the call runs. */
  used(actionId: string): Promise<TokenUsage>;
  /** What came of the call, in a sentence or two of its own, once it is over. Null: it has nothing to say. */
  note(actionId: string): Promise<string | null>;
}

/** The two halves of a call. */
export interface Phone {
  line: PhoneLine;
  voice: PhoneVoice;
}
