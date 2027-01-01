import type {
  ErrandAgain,
  ErrandEarlier,
  ErrandFieldKind,
  ErrandFile,
  ErrandInstruction,
  ErrandLimit,
  ErrandMail,
  ErrandObligation,
  ErrandProof,
  ErrandRecord,
  ErrandRelease,
  ErrandScripts,
  ErrandSource,
  ErrandState,
  ErrandStep,
  Labels,
} from '@xinu/proto';
import type { MoneyLines } from '../browser/classify.ts';

export type { ErrandRecord, ErrandSource, ErrandState, ErrandStep };

/** An errand asks for at most so many pages, and stands under so many hours and dollars (rule 13). */
export const MOST_PAGES = 20;
export const MOST_FIELDS = 300;
/** Whom a form may reach, by how many addresses, and what a page may send along, for a sheet that somebody reads. */
export const MOST_RECIPIENTS = 20;
export const MOST_TARGETS = 40;
export const MOST_NAMES = 100;
export const MOST_BUTTONS = 20;
export const LONGEST_MS = 24 * 60 * 60_000;
export const MOST_MICRO = 500_000;

/** A question of the page. `id` is what it is called on the sheet: the same field on the same form has the same one. */
export interface Field {
  id: string;
  ref: string;
  /** Of a group of round buttons: each of them, by the value that it stands for. */
  refs?: Record<string, string>;
  label: string;
  help?: string;
  required: boolean;
  kind: ErrandFieldKind;
  /** The origin of the document that it stands in. */
  origin: string;
  options?: { value: string; text: string }[];
  maxChars?: number;
  pattern?: string;
  accept?: string[];
  /** So large may a file be, where the site says it. */
  maxBytes?: number;
  consent?: 'terms' | 'opt_in';
  /** It takes the password of a new account, which is made here and which only the vault shows. */
  isNew?: true;
  /** What a box sends when it is ticked. */
  mark?: string;
  /** Why no line can be said truly of it. It is never filled in, and one that holds something or has to stops the form. */
  refused?: string;
  link?: string;
  /** The page's own word for a detail of a person (`autocomplete`). */
  token?: string;
  /** What stands in it now. Of a box `true` or `false`, of a file field its name, of a secret only that something does. */
  value: string;
  error?: string;
  /** Why Chrome would not let the form go with what stands in it. */
  invalid?: string;
}
export type ControlKind = 'step' | 'final' | 'order' | 'unknown';
/**
 * A button as it stands on the sheet. `id`: of its page, its word, what it adds and where it sends the page, so that another
 * one beside it, or the same one with something else behind it, is another button.
 */
export interface Button {
  id: string;
  label: string;
  class: ControlKind;
  /** How and to which address it sends the page. Of one that a script answers nobody can say it. */
  to?: string;
  /** What it adds itself, as a sheet says it. */
  sends?: string;
}
export interface Control extends Button {
  ref: string;
  why: string;
  submits: boolean;
  /** Of one that orders: what the owner sees on a sheet of its own before it is pressed (R-711). Without it, it is theirs. */
  orders?: 'purchase' | 'sign';
}
/** One page of a form, as code read it (rule 4). */
export interface PageMap {
  page: number;
  pagesKnown?: number;
  url: string;
  origin: string;
  snapshotId: string;
  /** It and the documents that hold its fields. */
  own: string[];
  /** Whoever gets something of it: those, and whom the button that is pressed sends it to. */
  receives: string[];
  /** How and to which address that button sends it. While nobody knows which one that is, each address of all of them. */
  to: string[];
  /** The one button that is pressed on it, once it is known. */
  button?: Button;
  /** Those that it can be. None: the page has none yet, or none but the owner's. */
  buttons: Button[];
  /** What it sends along by itself, which nobody was ever to see. */
  along: { name: string; digest: string; text?: string }[];
  /** What holds something and cannot be shown to anybody. */
  loose: string[];
  /** Parts of it that did not say what they are. */
  unread: number;
  /** Why nobody can say what it sends, or whether that can be watched. */
  doubt?: string;
  /** What a person reads on it. It is kept nowhere. */
  text: string;
  money: MoneyLines;
  scripts: ErrandScripts;
  fields: Field[];
  /** Fields that nobody can see. They are never filled in. */
  skippedHidden: number;
  controls: Control[];
  puzzle: 'none' | 'embedded' | 'wall';
  errors: { field?: string; text: string }[];
  obligation: ErrandObligation;
  /** `account`: a new one is made here. `password`: one that is there is changed. `card`: the number of one is typed here. */
  wants?: 'account' | 'password' | 'sign_in' | 'code' | 'link' | 'card';
  /** Pages of the same form that a link leads to. */
  steps: string[];
}
/** What is kept of a page for the sheet. References hold for one look at the page only, so none is here. */
export type KeptPage = Omit<
  PageMap,
  'snapshotId' | 'controls' | 'steps' | 'errors' | 'fields' | 'along' | 'loose' | 'unread' | 'doubt' | 'text'
> & {
  fields: Omit<Field, 'ref' | 'refs' | 'error' | 'invalid'>[];
  /** What the page sends along, by its names, with each value that a person can read. */
  names: string[];
  /** The digest and the name of each other value, but for what is made anew for each visit. */
  held?: string[];
  /** Only what has come up on a page that is on the sheet already. */
  isPart?: true;
};
export type KeptField = KeptPage['fields'][number];

/** What is to stand in one field, and where that comes from. */
export interface PlanLine {
  field: string;
  source: ErrandSource;
  /** Of a source of the owner's own words, or of a draft of the bot: the words. */
  text?: string;
}
/** What the owner said of a control of one page. On another page the same word can do something else. */
export interface Classed {
  /** One spelling of the word on it. */
  word: string;
  page: number;
  /** The fields that stood beside it. */
  fields: string[];
  is: 'step' | 'final';
}
export interface ChatLine {
  by: 'me' | 'desk';
  text: string;
  at: number;
  /** It stood in the window when that was first seen, as a greeting does, and is no word of this very conversation. */
  isOld?: true;
}
/** What is kept of a talk with a support desk (R-547). */
export interface Chat {
  /** How often each line stood in the window, by its digest. */
  seen: Record<string, number>;
  /** What was written from here and was not seen there yet, line by line. */
  mine: string[];
  log: ChatLine[];
  /** What the desk has written and the bot has not heard yet. */
  unread: string[];
  /** The open question to the owner. `who`: the desk asks who is writing. `say`: they are to see `text` before it goes. */
  asks?: { card: string; is: 'who' | 'say'; text?: string } | undefined;
  /** To be sent as it stands: the owner has typed it on that card, or has allowed a message of the bot. */
  ready?: { text: string; by: 'owner' | 'bot' } | undefined;
  /** What the owner told the bot on such a card. */
  word?: string | undefined;
  /** All that they have told it so for this chat, which it may say there. */
  given?: string[];
  /** The button that opens the window was pressed, so whatever stands on the page now came by it. */
  isOpened?: true | undefined;
  /** Which documents the window stood in when it was last known for the one that was signed for. */
  window?: string | undefined;
  /** By their digests and in their order: the lines of the window when it was first seen, and those that have come since. */
  opening?: string[];
  exchanged?: string[];
  /** The pieces that the window was made of when the first message was written there, by their digests. */
  places?: string[];
  /** What names this very case, by its digests: in the address, or around the field. */
  cases?: string[];
  /** What stood there from the beginning was looked through for the question who writes. */
  isRead?: true | undefined;
  /** Another conversation stands there since, or nobody can say that it is the same: the owner signs for it first. */
  isOther?: true | undefined;
  /** Since when its cost is counted: a talk of days is signed for more than once. */
  since?: number;
  /** The newest card when the owner signed last. What they answer on a later one is said for this chat. */
  after?: string;
}
/** What the owner is still to decide of the errand, and what was read for it. Kept in one column. */
export interface Plan {
  pages: KeptPage[];
  /** Every page that belongs to the form was read. */
  isWhole: boolean;
  lines: PlanLine[];
  submit: boolean;
  /** An earlier one with the same request, and whether the owner has ticked "Send again". */
  again?: ErrandAgain;
  limit: ErrandLimit;
  /** Of controls that code could not place: what the owner said, for this page alone. */
  classed: Classed[];
  unclear?: { ref: string; label: string; why: string; page: number; fields: string[]; button: Button };
  /** Files that the owner gave once more after they had read that the site may not take them: `field digest limit`. */
  insists?: string[];
  /** Files that a page nobody has seen yet may ask for. */
  files: ErrandFile[];
  /** The account of the owner in which its pages are opened, and how often it had to be signed in to for this form. */
  as?: { account: string; asked: number };
  /** It is a talk with a support desk, and `pages` holds what comes before its window, the window and what may be told. */
  chat?: Chat;
  /** The run of the comparison whose row it began with. */
  fromRun?: string;
  /** The record that the owner signed last, by which a new one says what has changed. */
  signed?: ErrandRecord;
  /** Pages that came after it and ask for nothing that is not signed for (rule 14). They are on no sheet yet. */
  more: KeptPage[];
  /** The page at which the form stands. */
  at: number;
}

export interface Release {
  n: number;
  rev: number;
  kind: ErrandRelease['kind'];
  page: number;
  /** The digest of the value of each field that it lets out. */
  fields: Record<string, string>;
  actionId?: string;
  state: ErrandRelease['state'];
  at: number;
}
export interface Outcome {
  said: string;
  mail?: ErrandMail;
}
export interface Errand {
  id: string;
  space: string;
  bot: string;
  runId: string;
  threadId: string;
  cardId?: string;
  appKey: string;
  formDigest: string;
  address: string;
  origin: string;
  purpose: string;
  forId?: string;
  /** Who named the address: null until the owner has. */
  by: Omit<ErrandInstruction, 'errandId' | 'site' | 'address' | 'purpose' | 'for'> | null;
  proposedBy?: string;
  state: ErrandState;
  step: ErrandStep;
  rev: number;
  mandateId?: string;
  pendingId?: string;
  /** The revision that the owner has signed, and that everything is done by. */
  signedRev?: number;
  leaseId?: string;
  plan: Plan;
  record?: ErrandRecord;
  outcome?: Outcome;
  reference?: string;
  pressedAt?: number;
  pressId?: string;
  resolved?: 'arrived' | 'not_arrived';
  followUpDue?: number;
  proof: ErrandProof;
  labels: Labels;
  createdAt: number;
  updatedAt: number;
}
/** A change of some of it. A field that is given as undefined is taken away. */
export type ErrandPatch = { [K in keyof Errand]?: Errand[K] | undefined };
export type Earlier = ErrandEarlier;

/** It has ended, one way or the other. */
export const OVER: ReadonlySet<ErrandState> = new Set([
  ...(['accepted', 'refused_by_site', 'unconfirmed', 'handed_over', 'closed'] as const),
]);
/** The owner has the next word. */
export const WAITS: ReadonlySet<ErrandState> = new Set(['proposed', 'waiting_owner']);
