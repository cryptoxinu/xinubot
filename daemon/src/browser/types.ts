import type { Labels } from '@xinu/proto';

import type { BrowserAct, ControlClass, MoneyLines, PaymentFacts, SiteRule } from './classify.ts';
import type { SiteChoice } from './new-site.ts';
import type { RefusalSeen } from './page/refusals.ts';

export type { BrowserAct, ControlClass, SiteRule };

/** A file in the store of blobs. */
export interface BlobRef {
  sha256: string;
  size: number;
  mediaType: string;
}
export type TabAs = 'public' | { account: string };
export interface TabLease {
  id: string;
  /** Null: the owner opened it, with no run at work (rule 45). */
  runId: string | null;
  space: string;
  as: TabAs;
  url: string;
  title: string;
  pinned: boolean;
  expiresAt: number;
}
/** An element of the snapshot with this id. */
export interface RefAt {
  snapshotId: string;
  ref: string;
}
export interface ChallengeSeen {
  /** `wall`: it stands in front of the page. `embedded`: a frame in a page that has other fields as well. */
  kind: 'embedded' | 'wall';
  frameRef?: string;
  solved: boolean;
}
export interface Snapshot {
  snapshotId: string;
  tab: string;
  url: string;
  title: string;
  outline: string;
  truncated: boolean;
  nextOffset?: number;
  /** The tab was opened anew at its address after the browser had been closed. */
  reopened?: true;
  /** Frames of another origin whose elements are in the outline. */
  frames?: { ref: string; origin: string }[];
  challenge?: ChallengeSeen;
  /** The site has sent the browser away, and is over for this run (R-547). */
  refusal?: RefusalSeen;
  /** What the reader of the outline has to know of it: a part of the page is closed to every reader. */
  note?: string;
  /** As in `ActResult`: windows that were not there yet when the act ended. */
  popups?: string[];
  closedPopups?: number;
}
/**
 * What became of what a press has sent. `taken`: the site answered well. `refused`: with a status of 400 or more.
 * `waiting`: not yet. `lost`: the line broke off. `unseen`: it went to another site, whose answer says nothing here.
 */
export interface Sent {
  is: 'nothing' | 'asked' | 'taken' | 'refused' | 'waiting' | 'lost' | 'unseen';
  status?: number;
}
export interface ActResult {
  outcome: 'done' | 'no_change' | 'navigated' | 'unverified';
  url: string;
  title: string;
  dialog?: { type: string; message: string; answered: 'dismissed' };
  /** Of a press or an upload. */
  sent?: Sent;
  closedPopups?: number;
  /** A tab that the page opened, within the limits. */
  popups?: string[];
}
export interface QuarantinedFile {
  /** In the quarantine; the tool copies it from there. */
  path: string;
  name: string;
  size: number;
  mediaType: string;
  sha256: string;
}
export interface FormField {
  ref: string;
  key: string;
  frameOrigin: string;
  label: string;
  help?: string;
  tag: string;
  inputType?: string;
  /** The word of `autocomplete`. */
  token?: string;
  required: boolean;
  visible: boolean;
  options?: { value: string; text: string }[];
  maxLength?: number;
  pattern?: string;
  accept?: string[];
  /** Of a file field: how large a file may be, as the page declares it. */
  maxSize?: string;
  /** What the page had set. Empty for a secret. */
  value: string;
  /** Of a secret, which is told to nobody: something stands in it. */
  isFilled?: true;
  /** Of a round button: its group, and what that is called. */
  group?: string;
  legend?: string;
  /** What a round button or a box sends when it is ticked. */
  choice?: string;
  /** Its words, its choices or its value are longer than what is told here. */
  isCut?: true;
  /** Several of its choices can go out at once. */
  takesSeveral?: true;
  /** Why Chrome would not let the form go with what stands in it. */
  invalid?: string;
  /** What the page says is wrong with it. */
  error?: string;
  /** Where its label leads. */
  link?: string;
  /** Nothing can be put into it now. */
  isOff?: true;
  /** A click on it sends a form or leads to another page, whatever its role says of it. */
  fires?: true;
}
export interface FormFacts {
  /** The look at the page that every `ref` in it is of. */
  snapshotId: string;
  url: string;
  origin: string;
  sendsTo: string[];
  /** How and to which address each button that sends one sends its form. */
  sendsAt: string[];
  /**
   * What the page sends along by fields that nobody was ever to see. `digest`: of the value. `text`: the value, when it is
   * short enough to be compared with what the owner has signed. What a button adds stands beside that button.
   */
  along: { name: string; digest: string; text?: string }[];
  /** Why nobody can say what is sent, or whether it can be watched: it is the owner's. */
  doubt?: 'two_forms' | 'other_site' | 'window';
  /** Fields that hold something, or that have to, and that nobody can look at or answer here. */
  loose: string[];
  /** Parts and fields that did not say what they are. */
  unread: number;
  stepText?: string;
  /** Pages of the other steps, where they are links of this site. */
  steps?: string[];
  /** Origins of the documents that hold fields, frames too. */
  documents: string[];
  /** Origins of the other scripts that are loaded in those documents. */
  scripts: string[];
  fields: FormField[];
  /** `to`: how and to which address this one sends its form. `sends`: what it adds itself, and only when it is the one pressed. */
  controls: {
    ref: string;
    name: string;
    class: ControlClass;
    submits: boolean;
    to?: string;
    sends?: { name: string; digest: string; text?: string };
  }[];
  payment: PaymentFacts;
  /** What stands there about money. */
  money: MoneyLines;
  /** Every field of its documents that is not hidden by its kind, seen or not. */
  count: number;
  /** What a person reads on it, at most 20,000 characters. */
  text: string;
  /** The same by the document that says it. */
  said: { origin: string; text: string }[];
  challenge?: ChallengeSeen;
  /** A page to sign in at, or one that leads there. */
  signIn?: 'form' | 'link';
  /** Which documents its questions stand in: the same address opened once more is another one. Missing: nobody could say. */
  visit?: string;
  /**
   * Of a page with one field, as the window of a chat is: the pieces that it is made of. One that was put in the place of
   * another has another `n`, also when it says the same, and of `3/1` the last number says how often its text was written
   * anew. A name that the page gives begins with `@`, and `holds` says that it is one of the part around the field. Missing:
   * nobody could tell them apart.
   */
  places?: { n: string; text: string; holds?: true }[];
  /** Whoever a page can talk to through a line that stays open, which nobody can hold back. */
  lines?: string[];
  /**
   * After a press: `nothing` has left the page, it was `held` back whole since it was to go to somebody who is not on the
   * sheet, the answer to the form was `seen`, or nobody can say what came of it.
   */
  pressed: 'nothing' | 'held' | 'seen' | 'unsure';
  /** The answer to the very request that took the form along. */
  lastRequest?: { status: number; method: string };
  /** The form went to one address more than once, with something else in it each time. */
  isRepeated?: true;
  /** Of a message in a chat: nobody has seen that it left once and that the site has answered it. */
  isUntold?: true;
  /**
   * Of a message in a chat: the page wanted to send it to another case than the signed one, or did not say to which. It has not
   * left.
   */
  isAstray?: true;
  /** Whoever the page wanted to send it to, and was not let. */
  strayed?: string;
  /** The same as origins, for a sheet that names them. Empty: it was to go through another window. */
  wanted?: string[];
}
/** Why nobody is signed in now. */
export type SignInFailure =
  | 'denied'
  | 'expired'
  | 'needs_owner'
  | 'challenge_lost'
  | 'wrong_page'
  | 'unsafe_page'
  | 'no_form'
  | 'rejected'
  | 'unconfirmed'
  | 'flow_changed'
  | 'needs_code'
  | 'host_locked'
  /** The owner stopped it, or everything was paused. */
  | 'cancelled'
  /** Another device of the owner's took it over. */
  | 'replaced'
  /** Another document stands there than the one that the owner had in front of them. */
  | 'page_changed'
  | 'account_changed'
  /** The form may make a new account, or a new password. */
  | 'new_account'
  /** The site asks for no login any more and says no name: the owner has to say that it is them. */
  | 'to_confirm'
  | 'not_kept_yet';
export type SignInResult =
  | { ok: true; how: 'already_signed_in' | 'owner' | 'vault' | 'broker' }
  | { ok: false; reason: SignInFailure };
export type HoldReason = 'fill' | 'owner_sign_in' | 'owner';
/** `owner`: the owner has taken the browser over. `solved`: they did their part there, and the run has not looked since. */
export type PinReason = 'challenge' | 'approval' | 'sign_in' | 'errand' | 'owner' | 'solved';
export type ChallengeEnd = 'solved' | 'lost' | 'expired';

/** The page of a tab at one moment, for whoever has the owner's word for exactly one act on it. */
export interface PageNow {
  /** What the control is now. */
  class: ControlClass;
  /** Reads every field anew under the same references. It throws when the page is another one since. */
  form(): Promise<FormFacts>;
}
export interface Press {
  files?: readonly { name: string; data: Uint8Array }[];
  /** The origins that what stands in the form may go to. Until the page is left it goes to no other. */
  to?: readonly string[];
  /** This act is to send the form. With `to` and without this, nothing that it does may send one. */
  sends?: true;
  /**
   * The owner has signed that an account is made here. Only then a new password may be typed, which the field has to hold
   * as it was given, and the button beside it may be pressed.
   */
  makesAccount?: true;
  /** The owner has allowed this very press on a sheet that says that it orders or pays (R-711). */
  orders?: true;
  /**
   * It writes in a chat, or sends what was written there: not a word leaves before the very press that `sends` it. Where the
   * browser cannot hold it, nothing is written, and the error says `sendsItself`. In it stand the numbers of the case, one of
   * which the message has to name where it goes.
   */
  talks?: readonly string[];
  /**
   * Called before the page is touched at all, and again when the pointer is there and nothing has been given to the page
   * yet. What it throws ends the act with the proof that nothing was done.
   */
  check(now: PageNow): Promise<void>;
  signal?: AbortSignal;
}

/** What other lanes ask of the browser. */
export interface BrowserService {
  lease(
    runId: string,
    as: TabAs,
    o?: { wait?: boolean; signal?: AbortSignal; space?: string },
  ): Promise<TabLease>;
  release(leaseId: string): Promise<void>;
  open(l: TabLease, url: string): Promise<Snapshot>;
  snapshot(l: TabLease, o?: { scope?: string; offset?: number }): Promise<Snapshot>;
  act(l: TabLease, snapshotId: string, a: BrowserAct): Promise<ActResult>;
  /** For an errand (L46), whose lines the owner has signed. An order and a password stay the owner's own. */
  press(l: TabLease, snapshotId: string, a: BrowserAct, o: Press): Promise<ActResult>;
  screenshot(l: TabLease, at?: RefAt): Promise<BlobRef>;
  download(l: TabLease, at: RefAt): Promise<QuarantinedFile>;
  state(space: string): 'active' | 'grace' | 'stopped';
  pin(leaseId: string, until: number, why: PinReason): void;
  unpin(leaseId: string): void;
  form(l: TabLease): Promise<FormFacts>;
  /** The owner goes on in this page: nothing holds back any more what it sends. */
  letGo(leaseId: string): Promise<void>;
  capture(l: TabLease): Promise<BlobRef>;
  showChallenge(l: TabLease, o: { cardId?: string; until: number }): Promise<ChallengeEnd>;
  hold(leaseId: string, why: HoldReason): Promise<{ release(): Promise<void> }>;
  clearProfile(space: string): Promise<void>;
  registerSiteRules(fn: (runId: string, origin: string) => SiteRule | null): void;
  registerPlanned(fn: (runId: string, origin: string, text: string) => boolean): void;
  locate(l: TabLease, by: { role: string; name: string; within?: string }): Promise<RefAt[]>;
  /** `entry`: of a list of choices, the words of the chosen one. */
  text(l: TabLease, at: RefAt): Promise<{ text: string; entry?: string; labels: Labels }>;
  line(runId: string): { place: number; since: number } | null;
  /**
   * The account that this run signs in with at a site (R-498): the one that its bot may use, one of several by what the owner
   * said, or a new one, for which the owner's order or their yes is there already (`floor.new_site`). `another`: they want
   * one beside those that there are. `which`: only the owner can say it. Null: nobody of theirs asked, and there is none for
   * this bot. It is never signed in by this. `written`: nobody has judged that order yet, so a new one takes the site in the
   * words that they wrote for this work.
   */
  chooseSite(
    space: string,
    origin: string,
    by: { runId: string; another?: boolean; written?: true },
  ): SiteChoice;
  holdAccount(account: string, runId: string): Promise<{ release(): Promise<void> }>;
}
