import type { ByHand, CanSend, Json, JsonObject, Labels, NoGrant, Origin } from '@xinu/proto';
import type { OrderAnswer } from '../policy/types.ts';

/** `mail`, `slack` and `text` today. A connector adds its own through `registerTargetBuilder`. */
export type Channel = string;
/** `mail-new`, `mail-reply`, `slack-post`, `slack-reply`, `text`; the name of any other channel. */
export type Task = string;

/** From the most formal to the closest: with several recipients the first of them wins. */
export const REGISTERS = ['formal', 'business', 'neutral', 'casual', 'close'] as const;
export type Register = (typeof REGISTERS)[number];

export interface Features {
  sentenceWords: readonly [number, number];
  contractions: 'always' | 'mixed' | 'never';
  /** Of a message that opens a thread, with `{first}` for the name of the reader. Empty: none. */
  greeting: readonly string[];
  /** With `{owner}` for the first name of the owner. */
  signOff: readonly string[];
  exclamations: number;
  semicolons: boolean;
  dashes: boolean;
  ellipses: boolean;
  lists: boolean;
  emoji: 'none' | 'rare' | 'ok';
  /** Whether a message of one line ends with a full stop. */
  endStop: 'always' | 'mixed' | 'never';
  capitals: 'standard' | 'lower';
}

export interface Exemplar {
  /** The path of its file: `owner/voices/<voice>/exemplars/<task>/<name>.md`. */
  id: string;
  task: Task;
  channel: Channel;
  audience: string | null;
  source: 'owner_written' | 'owner_approved';
  date: string;
  text: string;
  language: string;
}

export interface Voice {
  slug: string;
  name: string;
  /** The one space it belongs to; null for a voice that no map names. */
  space: string | null;
  register: Register;
  features: Features;
  banned: readonly string[];
  body: string;
  corrections: string;
  exemplars: readonly Exemplar[];
  /** Of the card, the corrections and the exemplars: the first 48 bits of their hash. */
  version: number;
}

export interface MapRow {
  space: string;
  /** Or `*` for every channel. */
  channel: Channel;
  audience: string;
  voice: string;
}
export interface Audiences {
  audiences: readonly { slug: string; description: string; words: readonly string[] }[];
  map: readonly MapRow[];
  defaults: Readonly<Record<string, string>>;
}
export interface PhraseList {
  id: string;
  lang: string;
  registers?: readonly Register[];
  phrases: readonly string[];
}
export interface Construction {
  id: string;
  lang: string;
  max: number;
  registers?: readonly Register[];
  pattern: RegExp;
}
export interface Antislop {
  version: number;
  lists: readonly PhraseList[];
  constructions: readonly Construction[];
}
export interface VoiceSet {
  audiences: Audiences;
  voices: ReadonlyMap<string, Voice>;
  antislop: Antislop;
}

/** How an audience is known. What is not `confirmed` was worked out by code from the owner's own words. */
export type KnownBy = 'confirmed' | 'suggested' | 'fact' | 'said' | 'before' | 'guess' | 'domain';

export interface Recipient {
  kind: 'to' | 'cc' | 'bcc';
  handle: string;
  entity?: string;
  name?: string;
  audience?: string;
  knownBy?: KnownBy;
  /** A voice that the owner pinned to this person. */
  pin?: string;
}

export interface Resolved {
  voice: string;
  register: Register;
  reason: 'thread' | 'pinned' | 'bot_override' | 'space_map' | 'neutral';
  reasonText: string;
  /** Of so many recipients the most formal one counted. */
  mostFormalOf: number;
  flags: ('unknown_audience' | 'same_person')[];
  each: {
    handle: string;
    entity?: string;
    audience?: string;
    voice: string;
    reason: Resolved['reason'];
  }[];
}

/** Forms and lengths of the owner's own last messages to somebody; '' is none. */
export interface Mirror {
  opens: string[];
  closes: string[];
  words: number[];
}

/** What a message may state as a fact. Exemplars and the owner's last messages are no sources. */
export interface Sources {
  brief: string;
  points: readonly string[];
  verbatim: readonly string[];
  subject?: string;
  thread?: string;
  /** The newest message of the thread, which the draft must not repeat. */
  answers?: string;
  /** Names of the people it goes to, and of the owner. */
  names: readonly string[];
  /** How the owner signs, when that is known. */
  owner?: string;
}

export interface LintFailure {
  rule: `LN-${string}`;
  found: string;
  at: [number, number];
  want: string;
}
export interface FeatureProfile {
  words: number;
  sentences: number;
  /** Words a sentence. */
  mean: number;
  longest: number;
  contractions: number;
  /** Full forms that have a contraction. */
  fullForms: number;
  exclamations: number;
  semicolons: number;
  dashes: number;
  ellipses: number;
  emoji: number;
  opening: string;
  closing: string;
  endStop: boolean;
  /** Most of its sentences begin with a small letter. */
  lower: boolean;
}
/** `drafts.lint`. */
export interface LintReport {
  passed: boolean;
  /** Without a second call of the model. */
  firstPass: boolean;
  failures: LintFailure[];
  features: FeatureProfile;
  revised: boolean;
  /** No second text came, or that one has faults too. The owner reads so for as long as it is the model's. */
  rough: boolean;
  /** Fewer than three exemplars: it is measured against the card alone. */
  thinVoice: boolean;
  version: number;
  /** What the model wrote, before the owner changed anything. */
  modelTextBlob: string;
  mirror: Mirror | null;
}

/** What a reply answers (R-138). Channels beside the three of the contracts have the fields of `text`. */
export type ThreadRef = { channel: Channel; account: string } & Record<string, string>;

export interface Attachment {
  name: string;
  sha256: string;
  size?: number;
}
export interface Account {
  id: string;
  kind: string;
  label: string;
}

export interface Excerpt {
  text: string;
  origin: Origin;
  labels: Labels;
  conversation: string;
  /** When a room is addressed by id, the service's current set of readers. */
  audienceDigest?: string;
  /** This message is only for a reply the owner can check themselves. */
  unprovedSender?: true;
  subject?: string;
  newest: { id: string; own: boolean; at: number; text: string };
  /** The addresses of whoever takes part in it, but for the owner. */
  people?: string[];
  /** Of the whole thread, not of the part that fits. Null: everything there is the owner's own. */
  newestIncomingId: string | null;
  /** What the card of the draft shows of it, for the part that the channel gives it (`registerCardPart`). */
  shown?: JsonObject;
  /** Incoming mail bodies, including ones already answered. Only the owner's words can refer to an address in one. */
  incoming?: Unanswered[];
  /** What the others have written since the owner last did, the newest last. */
  unanswered: Unanswered[];
  /** How the newest message of somebody else is answered: there, and to exactly those who are in it. Absent: there is none. */
  answer?: { ref: ThreadRef; people: { handle: string; kind: 'to' | 'cc' }[] };
}
export interface Unanswered {
  id: string;
  text: string;
  /** Who wrote it, where an answer goes to people and not to a place: their address, and those at which they want answers. */
  from?: string[];
}

export type DraftState = 'open' | 'prepared' | 'handed_off' | 'sending' | 'sent' | 'discarded' | 'expired';
export type Flag =
  | 'first_contact'
  | 'tainted'
  | 'unknown_audience'
  | 'cross_space'
  | 'other_language'
  | 'same_person'
  | 'claim_open'
  | 'you_replied'
  | 'thread_moved'
  | 'other_draft'
  | 'rough'
  | 'answers_elsewhere'
  | 'from_outside';
export interface SamePerson {
  handle: string;
  entity: string;
  name: string;
  known: string;
}

/** One message that may have gone after a backup was made, as its earlier copy is found (R-102). */
export interface Was {
  /** The keys of its target, the one of today first. */
  places: string[];
  /** The digest of all that would have gone, and that of the text without the signature block. */
  text: string;
  bare: string;
  /** When it was written. */
  at: number;
  /** To whom, for the card. */
  to?: string;
}

/** The owner has ordered an act in words of their own. */
type Ordered = Extract<OrderAnswer, { answer: 'ordered' }>;

/** Where the question who writes stands. */
export interface AskedIn {
  thread: ThreadRef;
  /** Who may get an answer there. Without it the thread alone says who does. */
  who?: string[];
  /** It was asked in the thread that the draft answers, by `who`. So they get the answer also when the draft goes to others. */
  inThread?: true;
}
/** What the owner has typed on the card of that question. By digests, as the words stand on the cards. */
export interface OwnAnswer {
  /** The owner typed these words in an open app. */
  proved?: true;
  card: string;
  /** The sender, author and version shown on a public question. */
  post?: string;
  /** The question, and the conversation in which it stands. */
  asked: string;
  place: string;
  /** Of the data when they typed it. After a restore it may have gone already. */
  epoch: number;
  /** It was tried once. What became of it is on its card, and nothing tries it again by itself. */
  tried?: true;
  /** The owner knows that a stop has kept it from going. */
  told?: true;
}
/** `drafts.context`: what a draft must know to be resolved again. */
export interface DraftContext {
  recipients: Recipient[];
  /** Only amounts offered in the signed purpose or in the owner's replies. Empty means none. */
  offeredAmounts?: string[];
  thread?: ThreadRef;
  /** What the card shows of that thread (`Excerpt.shown`). */
  shown?: JsonObject;
  conversation?: string;
  subject?: string;
  accountName?: string;
  /** How the owner can send it themself. Of a channel that has no such way there is none. */
  byHand?: ByHand;
  flags: Flag[];
  notes: { flag: Flag; text: string }[];
  /** What raised you_replied. Kept off the card, whose time only distinguishes minutes. */
  replySource?: `draft:${string}` | `message:${string}`;
  samePerson?: SamePerson;
  /** Who wrote in the thread that it answers, so none of them is a stranger. */
  wrote?: string[];
  /** Where the message that it answers wants its answers, when that is not who wrote it. */
  answersTo?: string[];
  /** Addresses that only a text from outside gave: the owner has not named them, and nobody they know has them. */
  outside?: string[];
  /** The current text carries nothing from the samples of this writing call. Earlier sources still count. */
  freeOf?: string;
  /** The draft quoted a sample, inherited its label, or was never checked. */
  quoted?: true;
  /** Facts that the model said it was missing (R-125). */
  missing: string[];
  /** Questions of other runs about a figure of this draft. What the owner answers there holds for it too. */
  askedOn?: string[];
  /** Exemplars of the owner that the voice had when it was written. */
  accepted: number;
  /** The signature block that follows the text, as it was then. */
  signature?: string;
  /** What the model wrote, for what an edit teaches. '' when the text is the owner's from the first word. */
  modelText: string;
  /** The addresses that it was written for. The draft can go to others since, and then an edit is no lesson about them. */
  writtenFor: string[];
  /** What models wrote for this draft before that, so that none of it is ever taken for the owner's own words. */
  wroteBefore?: string[];
  /** The owner has not changed that text. */
  untouched: boolean;
  /** The words that were asked for, with which it is written again in another voice. */
  ask: { brief: string; points: string[]; verbatim: string[]; subject?: string };
  /** The owner has done something with it on its card. No other text by a bot ends that. */
  touched?: true;
  /** The number of the last event when the owner did something with it, or stopped the run that wrote it (rule 32). */
  acted?: number;
  /** For an old discard, only requests after the upgrade count, even when the discard event survives. */
  heldThrough?: number;
  /** The same of when it was written to be looked at: the call said so, or the owner had. */
  shownAtEvent?: number;
  /** The newest message there was the owner's own already, so this would be a second one. */
  afterOwn?: true;
  /** The figures that `claim_open` is about, each as it stands in the text (R-125). */
  openFigures?: string[];
  /** The owner's order for the send that is under way. What they did before it holds nothing back. */
  ordered?: Ordered;
  /** The owner asked for it to look at it: no rule and no permission sends it, whoever writes it again (rule 38). */
  seeFirst?: true;
  /** The owner has said who this is, and the text is still in the voice before. */
  stale?: true;
  /** Why the channel could not send it at the last try. Absent: it could, or nobody has tried. */
  canSend?: CanSend;
  /** Why the last Send, of the owner or of a bot, did not go, for the card. An edit ends it, and so does the next Send. */
  notSent?: string;
  /**
   * They ask outright whether a person or a program writes here, so only the owner sends this answer (R-547, point 6). It is
   * the question as they wrote it.
   */
  asksWho?: string;
  askedIn?: AskedIn;
  /** The owner has said "Take over" to that question, so whatever a bot writes to these people waits for them. */
  takenOver?: true;
  /**
   * A bot is to send it by itself, since then. `held`: it was tried, and nothing but that question or "Take over" keeps it.
   * Once the owner has answered the question it goes, and it stands in the way of no other draft.
   */
  toGo?: { since: number; held?: true; toSign?: number; closed?: number };
  ownAnswer?: OwnAnswer;
  /** What they wrote last could not be read, so nobody knows whether they ask that, and only the owner sends it. */
  unread?: true;
  /** What stood in its way: the ids of earlier copies that may have gone. It ends with `notSent`. */
  copies?: string[];
  /** It waited in the backup that Xinu Bot was restored from, so it may have gone since. True until it goes. */
  mayHaveGone?: true;
  /** The messages that it was at each restore. Nothing that is done with the draft changes them, and only a purge ends them. */
  was?: Was[];
  /** The step of the last rewrite, so that one which runs again after a crash finds what it did. */
  step?: string;
}

export interface Draft {
  id: string;
  cardId: string;
  threadId: string;
  runId: string;
  intentId: string;
  bot: string;
  space: string;
  channel: Channel;
  accountId: string;
  target: Json;
  textBlob: string;
  withSignature: boolean;
  language: string;
  newestMessageId: string | null;
  claims: Json[];
  voice: string;
  voiceVersion: number;
  voiceReason: string;
  threadAudience: string | null;
  exemplarIds: string[];
  model: string;
  modelRevision: string;
  lintVersion: number;
  lint: LintReport;
  state: DraftState;
  actionId: string | null;
  editedAt: number;
  rev: number;
  createdAt: number;
  context: DraftContext;
}
export type { NoGrant };
