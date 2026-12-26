import type { Labels } from '@xinu/proto';

import type { BrowserAct, ControlClass, PaymentFacts, SiteRule } from './classify.ts';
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
  /** What the page had set. Empty for a secret. */
  value: string;
}
export interface FormFacts {
  url: string;
  origin: string;
  sendsTo: string[];
  stepText?: string;
  /** Origins of the documents that hold fields, frames too. */
  documents: string[];
  /** Origins of the other scripts that are loaded in those documents. */
  scripts: string[];
  fields: FormField[];
  controls: { ref: string; name: string; class: ControlClass; submits: boolean }[];
  payment: PaymentFacts;
  /** The form's own request after a press. */
  lastRequest?: { status: number; method: string };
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
  | 'codes_spent'
  /** The site asks for no login any more and says no name: the owner has to say that it is them. */
  | 'to_confirm'
  | 'not_kept_yet';
export type SignInResult =
  { ok: true; how: 'already_signed_in' | 'owner' | 'broker' } | { ok: false; reason: SignInFailure };
export type HoldReason = 'fill' | 'owner_sign_in' | 'owner';
/** `owner`: the owner has taken the browser over. */
export type PinReason = 'challenge' | 'approval' | 'sign_in' | 'errand' | 'owner';
export type ChallengeEnd = 'solved' | 'lost' | 'expired';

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
  screenshot(l: TabLease, at?: RefAt): Promise<BlobRef>;
  download(l: TabLease, at: RefAt): Promise<QuarantinedFile>;
  state(space: string): 'active' | 'grace' | 'stopped';
  pin(leaseId: string, until: number, why: PinReason): void;
  unpin(leaseId: string): void;
  form(l: TabLease): Promise<FormFacts>;
  capture(l: TabLease): Promise<BlobRef>;
  showChallenge(l: TabLease, o: { cardId?: string; until: number }): Promise<ChallengeEnd>;
  hold(leaseId: string, why: HoldReason): Promise<{ release(): Promise<void> }>;
  clearProfile(space: string): Promise<void>;
  registerSiteRules(fn: (runId: string, origin: string) => SiteRule | null): void;
  registerPlanned(fn: (runId: string, origin: string, text: string) => boolean): void;
  locate(l: TabLease, by: { role: string; name: string; within?: string }): Promise<RefAt[]>;
  text(l: TabLease, at: RefAt): Promise<{ text: string; labels: Labels }>;
  line(runId: string): { place: number; since: number } | null;
  /**
   * The connection of a site, made where there is none, for a run whose owner wrote an address of it or keeps a login
   * for it (R-498). Null: neither holds. It is never signed in by this.
   */
  ensureSite(space: string, origin: string, by: { runId: string }): string | null;
  holdAccount(account: string, runId: string): Promise<{ release(): Promise<void> }>;
}
