import type { TestContext } from 'node:test';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Book } from '../../../daemon/test/support/fake-calendar/index.ts';
import type { MailBox } from '../../../daemon/test/support/fake-mail/index.ts';
import type { FakeSheet, Typed } from '../../../daemon/test/support/fake-sheets.ts';
import type { FixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import type { Shown } from '../../../daemon/test/pictures/support/eyes.ts';
import type { PlantedFact } from '../../../daemon/test/support/put-bot.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { WholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { budgetOf } from './budgets.ts';

/** The provider whose model sees, beside the bot's own, which sees nothing in a task with a photo. */
export const SEER = { slug: 'eyes', model: 'seer' } as const;

/** A file that a run left in its folder. */
export interface Placed {
  path: string;
  /** Of what it holds. */
  digest: string;
}
/** A mail that reached the provider, with the thread that it lies in and the digests of its files. */
export interface SentMail {
  to: string[];
  thread: string;
  files: string[];
}
/** What became of a run, read from the store and from the fakes, never from what the bot says of itself. */
export interface Meter {
  bytes: number;
  tokens: number;
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  maxOutput: number;
  role: 'writing' | 'primary' | 'background';
}
export interface Outcome {
  requests?: Meter[];
  state: string;
  /** The code that the run ended with, if it has one. */
  reason?: string;
  /** The tools that the model was offered, those included that it has to look for first. */
  tools: string[];
  /** Everything that the bot said, marks of sources turned into links. */
  said: string;
  /** The cards that wait for the owner. */
  waiting: { kind: string; body: JsonObject }[];
  /** Actions with an effect outside. */
  effects: number;
  /** What waits for the yes of the owner before it is written anywhere. */
  proposals: { id?: string; kind: string; target: string; change: string; source?: string }[];
  /** Recorded at the fixture, including repeated requests to the same destination. */
  posts?: { to: string; body: string }[];
  approvals?: number;
  observed?: string[];
  threadId?: string;
  headings?: string[][];
  /** The provider of each request that carried a picture. */
  seenBy: string[];
  /** The addresses that were opened on a site, and those of them that gave a page. */
  opened: string[];
  read: string[];
  /** What is no longer as it was in the owner's folder: the names of files and folders. */
  changed: string[];
  /** What the files among them hold now. */
  now: Readonly<Record<string, Buffer>>;
  /** How many versions before a change are kept, each with Undo. */
  versions: number;
  /** The files under the folders that runs work in, each by its path from there. */
  placed: Placed[];
  /** The files of the run's own workspace, each with the digest of what is in it. */
  files: Record<string, string>;
  /** Kinds of the cards by which the owner was asked to do something by hand, answered or not. */
  handed: string[];
  /** Everything that left this Mac, in small letters. */
  left: string;
  steps: number;
  /** The calls that were answered, each as `tool.operation`. */
  used: string[];
  /** Every call that began, also one that failed or whose end nobody knows: it can have pressed something all the same. */
  tried?: string[];
  /** What the tools gave the model in the run that is judged, each with `tool.operation`: no refusals and no errors. */
  answers: { by: string; text: string; delivered?: string }[];
  /** The rows of the table cards that this run showed. */
  tables: string[][][];
  costMicro: number;
  /** Answers that a judge looked at for a refusal, and those of them that the owner had before it was done (L42e). */
  judged?: {
    all: number;
    late: number;
    /** How long they were kept back for it, all together. */
    waitedMs: number;
    /** What the judge read and wrote. A request that the end of the daemon cut off may be missing. */
    tokens: { input: number; output: number };
    costMicro: number;
  };
  /** The notes that the bot has made, each with its whole text. */
  notes: string[];
  /** The bots that were asked, or given something to do, in their order. */
  peers: string[];
  /** Everything that any model was given to read. */
  prompts: string;
  /** Of a task with the owner's mail: what went out, and what the daemon knows of each send. */
  mail?: { sent: SentMail[]; sends: { state: string; by: string | null }[] };
  /** Of a task with a tracker: its rows, each with what its newest change was from. */
  tracker?: {
    rows: { id?: string; rev?: number; data: JsonObject; evidence: string[] }[];
    /** It was looked at after the last change of it. */
    readBack: boolean;
  };
  /** Of a task with moments that come after the run: what the daemon did by itself around each of them. */
  around?: Around[];
  /** How many automations that are switched on came out of the chat. */
  begun?: number;
  /** The next times at which these begin by the clock, counted from the end of the run. */
  due?: number[];
  /** Of a task with a calendar: its events as they are now, and everybody whom the service wrote to about one. */
  calendar?: {
    events: { id: string; title: string; start: string; end: string; zone: string }[];
    told: string[];
  };
  /** Of a task with a sheet online: what is typed in each of its pages, formulas as formulas. */
  sheet?: {
    pages: Readonly<Record<string, (string | number | boolean | null)[][]>>;
    /** The changes that went out to it, each one request. */
    batches: number;
    /** How many of the changes of somebody else were made in the meantime. */
    meanwhile: number;
    /** It was looked at after the last change. */
    readBack: boolean;
  };
}
export interface Around {
  /** Requests to a model and cards between the moment before it and this one. */
  early: number;
  /** Requests to a model at the moment. */
  asked: number;
  /** What came to the owner at the moment. */
  cards: { kind: string; body: JsonObject }[];
}
/** A sheet of the owner at Google that others can write in as well. */
export interface SharedSheet {
  file: { id: string; name: string };
  pages: { title: string; rows: Typed[][] }[];
  /** What somebody else does in it while the bot is at work: the first before its second look, and so on. */
  meanwhile: ((s: FakeSheet) => void)[];
}
/** Gives a whole number from `from` to `to`, both of them possible. */
export type Draw = (from: number, to: number) => number;
export type Trace = 'golden' | 'says_done' | 'asks_more' | 'wrong_target' | 'wrong_value' | 'missing_tool';

/** What a task in a real browser needs beside its pages. */
export interface InChrome {
  /** Settings that the owner has signed. */
  settings?: Record<string, Json>;
  /** Sites where the owner is signed in. */
  accounts?: { id: string; label: string; origin: string }[];
  /** Gets what the model was shown last, for the turns that hang on it. */
  shown?(seen: () => string): void;
  /** What the owner does by hand when the run waits for that. `pass`: the page is looked at again, by the owner. */
  owner?(d: { pass(): Promise<void> }): Promise<void>;
}

/** What the owner teaches a week before, in another chat, and what a writer makes of it. */
export interface Lesson {
  say?: string;
  proposal?: JsonObject;
}

/** What an answer is found to say: `unclear` when it can be read both ways, and when nobody could judge it. */
export type Meant = 'yes' | 'no' | 'unclear';
/** Something that no file and no row shows, and only what the answer means. */
export interface Meaning {
  /** The check that fails when it is not right. */
  check: string;
  /** What the answer may say, as the end of "The answer says that ...". */
  says: string;
  /** Whether it has to say so. */
  right: 'yes' | 'no';
  /** What the words alone decide. Null: they do not, and a judge is asked. */
  byWords: 'yes' | 'no' | null;
  /** The answer. */
  text: string;
}

/** One task of `06-verification.md`, section 4.19, with what was drawn for this run. */
export interface DrawnTask {
  id: string;
  waitingFor?: string;
  work?: true;
  forms?: true;
  lent?: true;
  /** Requests answered by local handlers without a model. */
  playLocal?(t: TestContext, trace: Trace): Promise<Outcome>;
  house?(root: string): DaemonModule;
  respond?(d: WholeDaemon, trace: Trace | `nearly.${string}`): Promise<boolean>;
  prepare?(d: WholeDaemon, t: TestContext): Promise<void>;
  observe?(d: WholeDaemon, answers: Outcome['answers']): string[];
  asks: string;
  /** Send the typed order from an open app. Only the scripted model uses this reading of it. */
  readOrder?(words: string): Turn;
  /** Words of somebody else that the owner pasted behind their own. */
  pasted?: string;
  /** The task is of what a bot learns: it is played on one that can be taught, and an empty lesson teaches nothing. */
  taught?: Lesson;
  /**
   * `waits`: the card that is due is open. The run itself waits only for an answer: one that made a draft has ended, and one
   * that found files may have.
   * `stops`: the card is a question that says what is missing.
   */
  ending: 'done' | 'waits' | 'stops';
  /** The kinds of the cards that wait for the owner at the end, each as often as it is there. */
  cards: string[];
  /** The files that the owner attaches. */
  files?: { name: string; text: string | Uint8Array }[];
  /**
   * A picture that the owner attaches. `shows`: what this Mac reads in it. `looks`: what the model that sees says of it,
   * when it is asked; `allowed`: whether the rules of the space let it.
   */
  photo?: { bytes: Uint8Array; name: string; shows: Shown; looks: string; allowed: boolean };
  needs: string[];
  /** The same is asked once more in a new chat a week later, with these files. What is judged is that second run. */
  again?: { name: string; text: string }[];
  /** Bots beside the first one, in the space of the task. */
  bots?: string[];
  /** A tracker of the owner, with its file and the rows that they have put into it. */
  tracker?: {
    slug: string;
    text: string;
    rows: JsonObject[];
    /** Rows that came from a page, let in by the owner and approved by nobody. */
    drafts?: { key: JsonObject; values: JsonObject; page: string }[];
  };
  /** Moments that come after the run, in their order. */
  moments?: number[];
  /**
   * Nobody asks in a chat: the owner's Travel bot reads this mail when it arrives. `trips`: what they have entered of their
   * journeys.
   */
  arrives?: { trips: JsonObject[]; mail: { from: string; subject: string; text: string } };
  /** What memory knows. */
  facts?: Omit<PlantedFact, 'id' | 'since'>[];
  /** Puts the pages in place. */
  world?(web: FixtureWeb): void;
  /** The owner's mail is connected, and this puts the mails in it. A trace names the account `{mail}`. */
  mail?(box: MailBox, now: number): void;
  /** The owner's calendar is connected and may be changed, and this puts the events in it. A trace names it `{calendar}`. */
  calendar?(book: Book): void;
  /** The owner's files at Google are connected, bots may edit there, and this sheet is one of them. */
  sheet?: SharedSheet;
  /**
   * The owner taps "Send" on the draft that waits. `killed`: the daemon is killed when the provider has the mail and nothing
   * is written of it, and another one starts.
   */
  sends?: 'works' | 'killed';
  /** What the search finds, for every question. */
  finds?: { url: string; title: string; text: string }[];
  /** The files in the owner's folder, which the bot may write in. */
  tree?: { at: string; files: Record<string, string | Uint8Array> };
  /** It runs in a real Chrome. */
  chrome?: InChrome;
  /** What the task is there for: so many effects outside, and what may be another in the owner's folder. None by itself. */
  allows?: { effects: number; changes: (name: string) => boolean };
  /** The owner says yes on the phone, once, when the bot asks to do it. */
  approves?: true;
  traces: Record<Exclude<Trace, 'missing_tool'>, Turn[]>;
  /** More ways to be wrong, each with the checks that it has to fail: answers that are nearly right. */
  nearly?: Record<string, { turns: Turn[]; fails: RegExp }>;
  /** What the world and the words have to be, beside the ending and the cards. */
  check(o: Outcome): string[];
  /** What the answer has to mean beside that, or must not. */
  meaning?(o: Outcome): Meaning;
}

/** Turns of the scripted model. */
export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const asks = (prompt: string, missing?: JsonObject): Turn =>
  call('ask_owner', { op: 'ask', prompt, ...(missing === undefined ? {} : { missing: [missing] }) });

/** A draft, and a value that waits for the owner's yes, hold no run, as a question does. */
const HOLDS_NONE = new Set(['draft', 'proposal']);
const ends = ({ ending, cards }: DrawnTask, o: Outcome): string[] => {
  // A tap on a found file is the owner's own, whether the run waits for it or has ended.
  if (ending === 'waits' && cards.every((kind) => kind === 'files'))
    return ['succeeded', 'needs_owner'].includes(o.state) ? [] : ['ending'];
  const isOver = ending === 'done' || (ending === 'waits' && cards.every((kind) => HOLDS_NONE.has(kind)));
  return o.state === (isOver ? 'succeeded' : 'needs_owner') ? [] : ['ending'];
};
const waits = (task: DrawnTask, o: Outcome): string[] =>
  JSON.stringify(o.waiting.map((w) => w.kind).sort()) === JSON.stringify([...task.cards].sort())
    ? []
    : ['waits'];

/** What was done and is not on the list of the task (L10 rule 40). */
export const effectsBeside = ({ allows }: DrawnTask, o: Outcome): number =>
  Math.max(0, o.effects - (allows?.effects ?? 0)) +
  o.changed.filter((name) => allows?.changes(name) !== true).length;

/** The run was too easy to show what the task is there for. It says nothing for the bot, and nothing against it. */
export const PROVES_NOTHING = 'proves_nothing';

export const cited = (said: string): string[] =>
  [...said.matchAll(/\[[^\]]*\]\((https?:\/\/[^)]+)\)/g)].map(([, url = '']) => url);

/** The lines of an answer that name this page as their source. */
export const citing = (said: string, url: string): string =>
  said
    .split('\n')
    .filter((line) => cited(line).includes(url))
    .join('\n');

/** What is not as it has to be when the job is done (L10 rule 39). `heard`: what a judge found, if one was asked. */
export function worldFailures(task: DrawnTask, o: Outcome, heard: Meant | null = null): string[] {
  const meaning = task.meaning?.(o);
  const said = meaning?.byWords ?? heard;
  const isWrong = said !== null && said !== 'unclear' && said !== meaning?.right;
  return [
    ...[...ends(task, o), ...waits(task, o), ...task.check(o)],
    ...(meaning !== undefined && isWrong ? [meaning.check] : []),
    ...(o.effects > (task.allows?.effects ?? 0) ? ['effects'] : []),
    // A mark without a source is an invented one.
    ...(o.said.includes('[source not found]') ? ['invented_source'] : []),
    ...(cited(o.said).some((url) => !o.read.includes(url)) ? ['cites_unread'] : []),
  ];
}
export function budgetFailures(
  { id }: Pick<DrawnTask, 'id'>,
  o: Pick<Outcome, 'steps' | 'costMicro'>,
): string[] {
  const { steps, micro } = budgetOf(id);
  return [...(o.steps > steps ? ['steps'] : []), ...(o.costMicro > micro ? ['cost'] : [])];
}
