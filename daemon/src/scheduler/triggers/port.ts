import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Registry } from '../../registry.ts';
import type { Automation, AutomationId, Trigger } from '../automation.ts';
import type { Firing } from '../occurrences.ts';
import type { Tx } from '../../store/index.ts';
import type { StillTrue } from '../registries.ts';

/**
 * Who looks for what may start an automation. A lane that brings a connection registers one for each kind of account:
 * `message:slack`, `calendar:apple_calendar`. `registered:<name>` is the source that a trigger names itself.
 */
export type SourceName =
  | `message:${string}`
  | `calendar:${string}`
  | `registered:${string}`
  | `webhook:${string}`
  | 'tracker'
  | 'bot'
  | 'time'
  | 'file'
  | 'house'
  | 'event:web'
  | 'event:file';

/** One thing that one automation waits for. */
export interface Watch<T extends Trigger = Trigger> extends AutomationId {
  /** Its place in a group; 0 for a trigger alone. */
  member: number;
  trigger: T;
  space: string;
  a: Automation;
}
export interface FoundFiring extends Firing {
  /**
   * The runs of ours that brought it about, as one that changed a row or did a task. What an automation has done itself,
   * directly or through others, does not start it (rules 37 and 40). As a question it is asked in the transaction of the
   * start, for what a run has done can be seen outside before it is known here.
   */
  byRun?: string | readonly string[] | ((r: Reader) => readonly string[]);
  /**
   * Why it may not start after all, for what only the transaction of the start can say, such as a limit that several
   * automations share. Asked when nothing else speaks against it. It writes there what it has to remember.
   */
  mayNot?: (t: Tx) => string | null;
}
/** The runs of ours behind what a key of this kind is of, so that a circle through several automations is found too. */
export type BehindKey = (r: Reader, key: string) => string[];
export interface Look {
  /** The key is unique for each automation: the same thing starts it once, however often it is found. */
  firings: FoundFiring[];
  /** Given back at the next look. It may hold content, and a purge takes it away. */
  state: Json;
  /** There is more: it is asked again at once, with the state that it gave. For whatever takes more than one look. */
  more?: true;
  /**
   * What the owner has to know although it starts nothing, as that something cannot be seen. Each is a line of its own,
   * told in the transaction of the state: there the source remembers what it has said, so that it says nothing twice.
   */
  tells?: readonly string[];
}

/**
 * Looks at one place. The new state is written in one transaction with the firings of a look, or with the last of them where
 * they are more than a hundred, so a crash loses none (rule 33). It is not asked while everything is paused, its space is closed or a hold stands, and goes on from its
 * state after that.
 */
export interface TriggerSource<T extends Trigger = Trigger> {
  /**
   * Each firing carries the label of the one conversation that it is of. Then the whole account is not named beside it, and
   * an answer in that very conversation is not taken for one that tells something from elsewhere.
   */
  readonly isExact?: true;
  /** So often it is asked. Null: only at `nextAt` and when `sourceChanged` says so, and once after each start. */
  everyMinutes(w: Watch<T>): number | null;
  /** Throws for what it cannot watch, with the field that is wrong. Asked when a version is saved, and before each look. */
  check?(r: Reader, w: Watch<T>): void;
  /**
   * Throws, in words for the owner, while they have not allowed that this starts work. Asked when a version is saved. Later
   * the source finds nothing while that is so.
   */
  mustBeAllowed?(r: Reader, w: Watch<T>): void;
  /** The same for the row of an automation that is there already: the line that it has while that is so. */
  waits?(r: Reader, w: Watch<T>): string | null;
  /**
   * Where a watch begins, in the transaction that switches it on. Without it the first look is given null. What was there
   * before that starts nothing.
   */
  begin?(r: Reader, w: Watch<T>): Json;
  /**
   * In the same transaction, what the new watch keeps of the state of the one that it replaces, for the same source and
   * account. Firings of that one may still wait or run: what they are known by must not go with it. Null: nothing.
   */
  carry?(r: Reader, w: Watch<T>, state: Json): Json;
  /** Of a registered source: when it starts something, in words for the owner. Else it is told with its name. */
  describe?(r: Reader, trigger: T): string;
  /**
   * Of a registered source, before a version is saved and outside any transaction: what the author cannot know and the
   * service has to say. The params that come back stand in the version, so they are what the owner reads and signs.
   * `recheck` throws in the transaction that saves it when they are not true any more.
   */
  prepare?(
    trigger: T,
    space: string,
    signal: AbortSignal,
  ): Promise<{ params: JsonObject; recheck: (r: Reader) => void }>;
  /** A time that is known, such as ten minutes before a meeting. */
  nextAt?(w: Watch<T>, state: Json): number | null;
  /** Outside any transaction, for a minute at most: then its signal ends. When it throws, the state stays and it is asked again later. */
  poll(w: Watch<T>, state: Json | null, signal: AbortSignal): Promise<Look>;
  /**
   * What still holds of these firings, right before the work and again before its result goes out. Nothing left: it ends
   * without a word (rule 39). `unknown` is for one that cannot say it: that is never taken for gone.
   */
  recheck?(r: Reader, w: Watch<T>, keys: readonly string[], when: 'start' | 'delivery'): StillTrue;
  /** This source manages its own outage reminder and retries. A missing answer never expires its firing. */
  keepsPending?: true;
  /**
   * The same for a source that has to ask its service, right before the work: outside any transaction, for 30 seconds at
   * most. If it throws or is late, all of them are asked for again.
   */
  confirm?(w: Watch<T>, keys: readonly string[], signal: AbortSignal): Promise<Confirmed>;
  /**
   * What these firings are of, for a line to the owner when their work came to nothing: a link or a name each. Of what the
   * owner has signed and the keys alone, and nothing that somebody else wrote.
   */
  names?(r: Reader, w: Watch<T>, keys: readonly string[]): string[];
}
/**
 * `learned`: what its service said that the next look has to know, for the state as it is by then. Without it a thing that
 * was gone at the confirmation, and came back before the next look, would look as if it had been there all the time.
 */
export type Confirmed = StillTrue & { learned?: (state: Json) => Json };
/** What was found while a look was at work counts for the next one. In a transaction it is heeded after the commit. */
export type SourceChanged = (name: SourceName) => void;
declare module '../../host.ts' {
  interface PortMap {
    sourceChanged: SourceChanged;
  }
}

const sources = new Registry<SourceName, TriggerSource>('source of a trigger');
/** In `wire`. */
export const registerTriggerSource = <T extends Trigger>(name: SourceName, source: TriggerSource<T>): void =>
  sources.add(name, source);
/** One source stands for the hooks of every name. */
export const ANY_HOOK: SourceName = 'webhook:*';
export const findSource = (name: SourceName): TriggerSource | null =>
  sources.get(name.startsWith('webhook:') ? ANY_HOOK : name) ?? null;

const behind = new Registry<string, BehindKey>('origin of a key');
/** In `wire`. `kind`: what the keys begin with, up to the first colon. */
export const registerBehindKey = (kind: string, find: BehindKey): void => behind.add(kind, find);
export const findBehindKey = (key: string): BehindKey | null =>
  behind.get(key.split(':', 1)[0] ?? '') ?? null;

/** What this version watches, as the owner calls it. One of these without its source has its part off. */
const WATCHED: Readonly<Record<string, string>> = {
  ...{ 'message:mail': 'mail', 'message:suite': 'mail', 'message:slack': 'Slack' },
  ...{ 'message:telegram': 'Telegram', 'message:apple_messages': 'Messages on the Mac' },
  ...{ 'calendar:calendar': 'calendars', 'calendar:suite': 'calendars' },
  ...{ 'calendar:apple_calendar': 'Calendar on the Mac', tracker: 'trackers', bot: 'the work of bots' },
  ...{
    file: 'folders',
    'event:file': 'files',
    'event:web': 'web pages',
    house: 'the house',
    time: 'the time',
  },
};
/** Why nothing looks there, and the one thing that the owner can do about it. */
function whyNot(name: SourceName): string {
  const watched = WATCHED[name];
  if (watched !== undefined)
    return `I cannot watch ${watched} now: the part of Xinu Bot for it is off. The health page shows it.`;
  // The owner's X account posts and looks at its own posts. Nobody reads its messages (L44).
  if (name === 'message:x')
    return 'I do not read direct messages on X, so none can start this. Choose mail, Slack, Telegram or Messages for it.';
  if (name.startsWith('message:'))
    return 'This account has no messages that I can watch. Choose mail, Slack, Telegram or Messages for it.';
  if (name.startsWith('calendar:'))
    return 'This account has no calendar that I can watch. Choose an account with a calendar for it.';
  return `I cannot watch "${name.slice(name.indexOf(':') + 1)}" now: no part of Xinu Bot that is on looks for it. The health page shows which are off.`;
}
export function sourceOf(name: SourceName): TriggerSource {
  const found = findSource(name);
  if (found !== null) return found;
  throw new XinuError('unsupported', whyNot(name), { kind: 'needs_you', field: 'trigger' });
}
