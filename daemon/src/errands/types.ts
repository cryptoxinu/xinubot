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

export type { ErrandRecord, ErrandSource, ErrandState, ErrandStep };

/** An errand asks for at most so many pages, and stands under so many hours and dollars (rule 13). */
export const MOST_PAGES = 20;
export const MOST_FIELDS = 300;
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
  consent?: 'terms' | 'opt_in';
  link?: string;
  /** The page's own word for a detail of a person (`autocomplete`). */
  token?: string;
  /** What stands in it now. Of a box `true` or `false`, of a file field its name. */
  value: string;
  error?: string;
}
export type ControlKind = 'step' | 'final' | 'order' | 'unknown';
export interface Control {
  ref: string;
  label: string;
  class: ControlKind;
  why: string;
}
/** One page of a form, as code read it (rule 4). */
export interface PageMap {
  page: number;
  pagesKnown?: number;
  url: string;
  origin: string;
  snapshotId: string;
  receives: string[];
  scripts: ErrandScripts;
  fields: Field[];
  /** Fields that nobody can see. They are never filled in. */
  skippedHidden: number;
  controls: Control[];
  puzzle: 'none' | 'embedded' | 'wall';
  errors: { field?: string; text: string }[];
  obligation: ErrandObligation;
  wants?: 'account' | 'sign_in' | 'code' | 'link';
  /** Pages of the same form that a link leads to. */
  steps: string[];
}
/** What is kept of a page for the sheet. References hold for one look at the page only, so none is here. */
export type KeptPage = Omit<PageMap, 'snapshotId' | 'controls' | 'steps' | 'errors' | 'fields'> & {
  fields: Omit<Field, 'ref' | 'refs' | 'error'>[];
};
export type KeptField = KeptPage['fields'][number];

/** What is to stand in one field, and where that comes from. */
export interface PlanLine {
  field: string;
  source: ErrandSource;
  /** Of a source of the owner's own words: the words. */
  text?: string;
  /** A bot wrote it for a question that nothing answers. It is typed only once the owner has signed it. */
  draft?: true;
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
  /** Of controls that code could not place: what the owner said. By the page's word on them. */
  classed: Record<string, 'step' | 'final'>;
  unclear?: { ref: string; label: string; why: string };
  /** Files that a page nobody has seen yet may ask for. */
  files: ErrandFile[];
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
  formKey: string;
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
