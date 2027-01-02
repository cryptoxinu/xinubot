import type { ModelEffort } from '@xinu/proto';
import type { Only } from '../bots/bot-file.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import type { Strength } from '../models/vendor-list.ts';

/** What a model is chosen for. */
export const ROLES = ['talk', 'write_out', 'background', 'vision'] as const;
export type Role = (typeof ROLES)[number];

/** Whose choice it is, narrow to wide (R-148). That of an automation is in its file, and signed with it. */
export const SCOPES = ['message', 'thread', 'bot', 'space', 'everyone'] as const;
export type Scope = (typeof SCOPES)[number];

/** Models in the order in which they are asked, or by turns. */
export interface Selection {
  effort?: ModelEffort;
  refs: ModelRef[];
  /**
   * `balanced`: the one with the most room first, and one that has less than `headroomPct` left goes last. `automatic`:
   * the daemon chooses by the task (R-563), and `refs` is empty.
   */
  mode: 'fixed' | 'balanced' | 'automatic';
  headroomPct?: number;
}
/** Whose models Automatic may take: of the one sign-in that the bot is kept to, or of a company that was named. */
export interface Within {
  only?: Only;
  vendor?: string;
  /** With none of them to be had, those behind it are asked. */
  goesOn?: true;
  /** Only one that sees pictures, as the message that names them has one. */
  seesPictures?: true;
}
/** One choice that counts somewhere, with the place that it comes from. */
export interface Layer {
  from: From;
  role: Role;
  choice: Selection;
  within?: Within;
  /** The owner named it in their message, so nobody stands behind it. */
  isNamed?: true;
  /** They gave it an order that another one had turned down, so no other account of it stands in either. */
  isGiven?: true;
}
/** Where a choice stands. `id`: a thread, a bot, a space, or a message as `<device>:<operation>`; '' for everyone. */
export interface Place {
  scope: Scope;
  id: string;
  role: Role;
}

/** Where a model is wanted. What is not known here has no say. */
export interface Where {
  space: string;
  bot?: string;
  threadId?: string;
  /** The run, whose messages can have a choice of their own. */
  runId?: string;
  /** It is for the work of the run itself, and not for what looks after it. */
  itself?: true;
  /** What the run has read is done with, and it goes on with what waits for it. */
  isNext?: boolean;
  /** Only this message, in the place of those of a run. */
  messageId?: string;
  /**
   * Work that will begin by itself and has no run yet, for the sheet that names whom it will ask. `plans`: a signed leave
   * covers it (R-637). `budgetMicro`: what each of its runs may take.
   */
  alone?: { plans: boolean; budgetMicro: number };
}
/** `set_up`: what the owner's set-up of the space names, when nobody chose anything. */
export type From = Scope | 'set_up';
export interface Resolved {
  effort?: ModelEffort;
  /**
   * `none`: nothing is set up. `not_allowed`: this space may use none of them. `exhausted`: none can be used now.
   */
  outcome: 'ok' | 'none' | 'not_allowed' | 'exhausted';
  /** All that may be asked, in order, each with its sign-in: the choice first, then what is wider. */
  chain: ModelRef[];
  /** The part of it that was chosen. */
  chosen: ModelRef[];
  /** Whose choice that is: `talk` when nothing was chosen for the role itself. */
  role: Role;
  from: From;
  mode: Selection['mode'];
  headroomPct?: number;
  /** The one that would answer now. */
  now?: ModelRef;
  /** A sentence for the owner. */
  why: string;
  /** Those of the chain that would be passed over now. */
  skipped: Skipped[];
  /** Of a choice of Automatic's: what the talk keeps with the answer. */
  automatic?: ByAutomatic;
  /** Nobody but these may be asked (R-736), so that with an empty chain the owner reads `why`. */
  isKept?: true;
  /** The owner named it for this answer: nobody stands in, for a picture neither. */
  isNamed?: true;
  /** Of the work of a run itself. */
  answers?: Answers;
}
/** What a model was found for. */
export interface Answers {
  /** The messages of the owner that it is to answer. */
  ids: string[];
  /**
   * They are an order that was turned down, and the owner has given it to this model with a tap. So nothing that its words
   * say of another one speaks for this one.
   */
  isGiven?: true;
}
/** How hard the work was, and the line under the answer, as it follows the name of the model. */
export interface ByAutomatic {
  work: Strength;
  because: string;
  offer?: 'strong_today';
}
export const AUTOMATIC: Selection = { refs: [], mode: 'automatic' };
/**
 * Whichever of these answers, nothing has to be said: the first, or each of those that take turns. None with Automatic,
 * whose line under each answer says who gave it.
 */
export const meant = ({ mode, chosen }: Pick<Resolved, 'mode' | 'chosen'>): ModelRef[] =>
  mode === 'automatic' ? [] : mode === 'fixed' ? chosen.slice(0, 1) : chosen;
