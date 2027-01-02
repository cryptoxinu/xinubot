import type { ErrorCode, Json, JsonObject, SendTarget, Subject } from '@xinu/proto';
import type { AccessManifest } from '../access/index.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Ask } from './asks.ts';
import type { StoreAccess } from './facts.ts';
import type { AccountKind, Audience, NeededFact, ProposedAction, Setting } from './types.ts';

/** What other modules tell the policy engine in `wire`. All of it closes when wiring ends (R-101). */

export type FloorRule = (a: ProposedAction) => readonly Ask[];
/** Reads who has access to the place that a target names. */
export type StoreAccessRule = (target: JsonObject) => Promise<StoreAccess>;
/** What is found out of a folder before the owner is shown its sheet: who else may have it. */
export type FolderPlace = (
  path: string,
  choice?: string,
  verified?: (id: string) => void,
) => Promise<{
  hostChoice?: string;
  place: 'own' | 'copied' | 'shared' | 'unknown';
  copiedBy?: string;
}>;
/**
 * Who gets it, from what the connector knows of the target. Called when an action is judged, and again at its dispatch.
 * Null: this one reaches nobody but the owner.
 */
export type AudienceRule = (target: JsonObject) => Audience | null;
export type SubjectRule = (target: JsonObject, payload: Uint8Array) => Subject[];
export type RepliedToRule = (t: SendTarget) => Promise<string[]>;
/** What the owner calls the channels and groups of an account, by the handle under which each of them gets a message. */
export type NamesRule = (r: Reader, account: string) => { handle: string; name: string }[];
export type GrantLimit = (t: Tx, a: ProposedAction, now: number) => { limit: string; retryAt: number } | null;
/** How often a day anything of this kind may be done at most, whatever a term says (R-157). */
export type TermLimit = (
  r: Reader,
  of: { bot: string; space: string },
) => { limit: string; perDay: number } | null;
/** What the owner's rules for the work of a run say to one action: a rule forbids it, or wants a yes for this very one. */
export interface WorkSays {
  answer: 'block' | 'ask';
  /** Each begins with `work.`; they hold ids and digests only. */
  ruleIds: string[];
}
/** What came of a call. `failed` without a code: its tool says no more than that. */
export type WorkCame = { is: 'done' } | { is: 'unknown' } | { is: 'failed'; code?: ErrorCode };
/** The rule in the owner's own words, with a sentence on what code cannot tell of this very call; or, where the order of the work speaks and no rule, a sentence of ours. */
export type WorkWords = { work: string; rule: string; unsure?: string } | { work: string; sentence: string };
/** The rules that the owner gave for a kind of work, which hold over every mode, grant and setting (R-606). */
export interface WorkRules {
  /** Whether the owner gave any rule for what this run works on. */
  holds(r: Reader, runId: string, now: number): boolean;
  /** Null when no rule speaks of it. Whoever throws here blocks the action. */
  of(r: Reader, a: ProposedAction, now: number): WorkSays | null;
  /** What the work is called, and what holds the call back; null once the rule is gone. */
  wordsOf(r: Reader, ruleId: string): WorkWords | null;
  /** Told of a call that is over and was no action, in the transaction that keeps its result. */
  came(t: Tx, a: ProposedAction, came: WorkCame, now: number): void;
  /** Where the work of a run stands, for the end of a result. Words of code alone. Null: there is nothing to say. */
  stands(t: Tx, runId: string, now: number): string | null;
}
/** A group of the owner's own contacts, as it was read a moment ago (R-630). */
export interface GroupNow {
  /** By which its service knows it. A group that is made anew under the same name is another one. */
  id: string;
  /** As the owner writes it. */
  name: string;
  /** The account of the address book. */
  book: string;
  people: number;
  /** How many of them have no address that is theirs alone. */
  unreached: number;
  /** Every address by which one of them is meant and nobody else, in the form of `handleOf`, with their name. */
  reached: ReadonlyMap<string, string>;
}
/**
 * Why nobody is in a group. `unread`: the book was not read just now, or not whole. `twice`: two have that name.
 * `not_alone`: somebody else can write in the book, or nobody can say whether they can. `name_only`: its service knows it by
 * its name alone, so nobody can say whether it is the same one later.
 */
export type NoGroup = 'no_book' | 'unread' | 'not_there' | 'twice' | 'not_alone' | 'name_only';
/** The groups in the address book that belongs to an account, and in no other. */
export interface ContactGroups {
  /** Reads the book, unless that was done a moment ago. `isAnew`: by a reading that begins after this was asked. */
  read(account: string, o?: { isAnew?: boolean }): Promise<void>;
  /** What was read counts no more, since nobody could read the book again. */
  letGo(account: string): void;
  now(r: Reader, account: string, group: string): GroupNow | NoGroup;
}
/** A calendar of an account of this space, with those who see it now, as the owner would sign for it. */
export type CalendarSubjectRule = (
  space: string,
  x: { account: string; calendar: string },
) => Promise<Extract<Subject, { kind: 'calendar' }>>;
export type PolicyApplier = (t: Tx, item: Json) => void;
/** `all`: the items of the whole change, so that a new list of tools and a new mode are seen together. */
export type BotAfter = (
  item: Json,
  all: readonly ChangedItem[],
  r: Reader,
) => { bot: string; tools: string[]; mode: string } | null;
/** The kinds of a change in `/policy/pending` that another lane may carry out. */
export type AppliedKind = 'folder' | 'bot_permission' | 'provider_entry' | 'thing_setting';

/** What the owner of a kind of items asks of a change as a whole. */
export interface ChangeRule {
  /** Check a device's selection against its source before staging, outside the write transaction. */
  beforeStage?(item: ChangedItem): Promise<void>;
  beforeConfirm?(item: ChangedItem): Promise<void>;
  /** Refuses an item before the owner is asked, and again before it comes into force. `all`: those of the same change. */
  check?(t: Tx, item: ChangedItem, all: readonly ChangedItem[]): void;
  /**
   * More that the owner reads and signs of an item, a line each: what it stands for, in the words that the database holds
   * now. They stand under its line and further in, so none of them can be taken for the line of an item.
   */
  words?(r: Reader, item: ChangedItem, all: readonly ChangedItem[]): string[];
  /**
   * How the sentences call what the item is about, when its key alone would mislead: a name that somebody gave to an
   * address looks like that of a company.
   */
  called?(r: Reader, key: string): string | undefined;
  /** Once, after all items of the change are in force. `before`: what each of them said until then, by key. */
  after?(t: Tx, items: readonly ChangedItem[], deviceId: string, before: ReadonlyMap<string, Json>): void;
}
export interface ChangedItem {
  key: string;
  value: Json;
}

/** A rule of any kind, as it stands after a change. Null: it is not there. */
export interface RuleItem extends ChangedItem {
  kind: string;
}

/** Where a rule holds. Tool and operation may end in `*`; a kind of null means every account. */
interface Place {
  tool: string;
  operation: string;
  kind: AccountKind | null;
}
interface Rule<F> extends Place {
  fn: F;
}
export interface Applier {
  kind: AppliedKind;
  keyPrefix: string;
  fn: PolicyApplier;
  bot?: BotAfter;
}

const floors = new Registry<string, Rule<FloorRule>>('floor');
const stores = new Registry<string, StoreAccessRule>('reader of who has access');
const places = new Registry<'folder', FolderPlace>('reader of the place of a folder');
const audiences = new Registry<string, Rule<AudienceRule>>('audience of an effect');
const manifests = new Registry<'manifest', AccessManifest>('manifest of full access');
const subjects = new Registry<string, Rule<SubjectRule>>('subject rule');
const gated = new Registry<string, Rule<true>>('helper-gated operation');
const purchases = new Registry<string, Rule<true>>('operation that pays');
const limits = new Registry<string, Rule<GrantLimit>>('grant limit');
const termCaps = new Registry<string, Rule<TermLimit>>('limit around a term');
const groups = new Registry<'groups', ContactGroups>('groups of contacts');
const calendars = new Registry<'calendar', CalendarSubjectRule>('calendar as a subject');
const repliedTo = new Registry<AccountKind, RepliedToRule>('reply rule');
const names = new Registry<AccountKind, NamesRule>('names of the channels');
type UnattendedGate = (run: Run, r: Reader, act: string) => boolean;
const unattended = new Registry<'gate', UnattendedGate>('silence gate');
const work = new Registry<'work', WorkRules>('rules of the work');
const unread = new Registry<'work', () => WorkRules | null>('rules of a work that nobody can read');
const facts = new Registry<string, Rule<ReadonlySet<NeededFact>>>('stated facts');
const appliers = new Registry<string, Applier>('policy applier');
const changeRules = new Registry<string, { kind: AppliedKind; keyPrefix: string; rule: ChangeRule }>(
  'rule of a policy change',
);

const placeKey = (p: Place): string => `${p.tool} ${p.operation} ${p.kind ?? '*'}`;

/** How well a pattern fits a name: the length of what it states, one more when it states all, -1 when it does not. */
function fit(pattern: string, name: string): number {
  if (!pattern.endsWith('*')) return pattern === name ? name.length + 1 : -1;
  return name.startsWith(pattern.slice(0, -1)) ? pattern.length - 1 : -1;
}

export interface Where {
  tool: string;
  operation: string;
  /** Null for an action without an account. */
  kind: AccountKind | null;
}

/** Every rule that holds there, the most exact first: by tool, then by operation, then by the kind of account. */
function matching<F>(r: Registry<string, Rule<F>>, w: Where): Rule<F>[] {
  return r
    .keys()
    .flatMap((k) => r.get(k) ?? [])
    .filter((x) => fit(x.tool, w.tool) >= 0 && fit(x.operation, w.operation) >= 0)
    .filter((x) => x.kind === null || x.kind === w.kind)
    .sort(
      (a, b) =>
        fit(b.tool, w.tool) - fit(a.tool, w.tool) ||
        fit(b.operation, w.operation) - fit(a.operation, w.operation) ||
        Number(b.kind !== null) - Number(a.kind !== null),
    );
}

/**
 * States when an operation needs a signature on that exact action, whatever the mode and the grants. `fn` returns every
 * reason that applies, each on its list. Every function that matches is called; one that throws counts as the reason
 * `unknown` (R-104).
 */
export function registerFloor(
  tool: string,
  operation: string,
  kind: AccountKind | null,
  fn: FloorRule,
): void {
  // Several lanes may state a floor for one operation, so the number makes the key.
  floors.add(`${placeKey({ tool, operation, kind })} ${floors.keys().length}`, { tool, operation, kind, fn });
}
export const floorRules = (w: Where): FloorRule[] => matching(floors, w).map((x) => x.fn);
/** For the test that compares what is registered with the table of the contract. */
export const listFloors = (): (Place & { module: string })[] => listed(floors);
function listed<F>(r: Registry<string, Rule<F>>): (Place & { module: string })[] {
  return r.keys().flatMap((k) => {
    const x = r.get(k);
    if (x === undefined) return [];
    const { tool, operation, kind } = x;
    return [{ tool, operation, kind, module: r.moduleOf(k) ?? '' }];
  });
}

/**
 * States which facts a call of this operation must bring. Every operation says so, also one that needs none: an
 * operation that nobody described is blocked, so that a new tool cannot be judged by what it forgot to say.
 */
export function registerFacts(tool: string, operation: string, needs: readonly NeededFact[]): void {
  const rule = { tool, operation, kind: null, fn: new Set(needs) };
  facts.add(placeKey(rule), rule);
}
/** Undefined for an operation that nobody described. */
export const neededFacts = (w: Where): ReadonlySet<NeededFact> | undefined => matching(facts, w)[0]?.fn;

/** For the test that finds a tool of which nobody has said what it states (L05). */
export const listFacts = (): { tool: string; operation: string; needs: NeededFact[]; module: string }[] =>
  listed(facts).map(({ tool, operation, module }) => ({
    ...{
      tool,
      operation,
      module,
      needs: [...(facts.get(placeKey({ tool, operation, kind: null }))?.fn ?? [])],
    },
  }));

/** By what the owner knows a server. */
export interface ServerWords {
  /** The owner's name for it. */
  label: string;
  /** Of its address; `this Mac` for one that runs here. */
  host: string;
  /** The account at the service, when it says which. */
  signedInAs?: string;
  /** It is a service of our own list. No name says that, for anybody can call a server so (R-535). */
  listed?: true;
}
/** How the lane of the connectors reads what the owner has signed of the tools of servers (L28a). */
export interface ServerTools {
  /** For `mcp:<server>:<tool>`. What nobody has signed is `block`. */
  settingOf(r: Reader, tool: string): Setting;
  /**
   * The digest of this tool as the owner has signed it and as its server offers it now. Null when that is not the same,
   * or when there is no such tool.
   */
  digestOf(r: Reader, tool: string): string | null;
  /** How `Labels.privateSources` names what this server has told, for its account as it is now. Null when it is unknown. */
  sourceOf(r: Reader, tool: string): string | null;
  /** Of `mcp:<server>[:<tool>]`, or of the source that `sourceOf` gave. Null for anything else and for what is gone. */
  wordsOf(r: Reader, ref: string): ServerWords | null;
  /** What this tool takes, as the server says it now of the tool that the owner has signed. Null when there is no such tool. */
  schemaOf(r: Reader, tool: string): JsonObject | null;
  /** Whether this tool may move real money, by the list of this build (SEC-194). */
  movesMoney(r: Reader, tool: string): boolean;
  /** Whether more is allowed with this value of an item `mcp:…` than without it. */
  loosens(key: string, value: Json): boolean;
}
const serverTools = new Registry<'tools', ServerTools>('settings of the tools of servers');
export const registerServerTools = (s: ServerTools): void => serverTools.add('tools', s);
/** Null in a daemon without connectors, which has no such tool either. */
export const serverToolsRule = (): ServerTools | null => serverTools.get('tools') ?? null;

/** What the owner calls a bot. Null for one that is not there, or where nobody keeps bots. */
type NameOfBot = (r: Reader, bot: string) => string | null;
const botNames = new Registry<'names', NameOfBot>('names of bots');
export const setBotNames = (fn: NameOfBot): void => botNames.add('names', fn);
export const nameOfBot: NameOfBot = (r, bot) => botNames.get('names')?.(r, bot) ?? null;

/** The name by which the owner signs, as it is known now. Null: nobody knows it. */
type NameOfOwner = (r: Reader) => string | null;
const ownerNames = new Registry<'owner', NameOfOwner>('name of the owner');
export const setOwnerName = (fn: NameOfOwner): void => ownerNames.add('owner', fn);
export const nameOfOwner: NameOfOwner = (r) => ownerNames.get('owner')?.(r) ?? null;

/**
 * How it is read who has access to a store of this tool (R-269). A tool that calls an effect the owner's own registers
 * one: without it nobody knows, and the effect asks.
 */
export function registerStoreAccess(tool: string, fn: StoreAccessRule): void {
  stores.add(tool, fn);
}
export const storeAccessRule = (tool: string): StoreAccessRule | undefined => stores.get(tool);

/**
 * Who gets an effect that reaches others (R-163). Without one, a message is judged by the people in its target, and
 * anything else goes as the mode says.
 */
export function registerAudience(tool: string, operation: string, fn: AudienceRule): void {
  const rule = { tool, operation, kind: null, fn };
  audiences.add(placeKey(rule), rule);
}
export const audienceRule = (w: Where): AudienceRule | undefined => matching(audiences, w)[0]?.fn;

/** L53. Without a manifest there is no full access: it is not offered, and what was signed covers nothing (R-196). */
export const setAccessManifest = (m: AccessManifest): void => {
  manifests.add('manifest', m);
};
export const accessManifest = (): AccessManifest | undefined => manifests.get('manifest');

/** The handles that wrote in the thread a send answers. One function for each kind of account. */
export function registerRepliedTo(kind: AccountKind, fn: RepliedToRule): void {
  repliedTo.add(kind, fn);
}
export const repliedToRule = (kind: AccountKind): RepliedToRule | undefined => repliedTo.get(kind);

/** By which names the owner knows its channels and groups. One function for each kind of account. */
export function registerNames(kind: AccountKind, fn: NamesRule): void {
  names.add(kind, fn);
}
export const namesRule = (kind: string): NamesRule | undefined => names.get(kind);

/** What a grant for this operation can name: narrowest first, and none when no grant fits. */
export function registerSubjectRule(
  tool: string,
  operation: string,
  kind: AccountKind | null,
  fn: SubjectRule,
): void {
  const rule = { tool, operation, kind, fn };
  subjects.add(placeKey(rule), rule);
}
export const subjectRule = (w: Where): SubjectRule | undefined => matching(subjects, w)[0]?.fn;

/** An operation whose authority the helper checks again with its own keys: its grants live shorter (R-016). */
export function registerHelperGated(tool: string, operation: string, kind: AccountKind | null): void {
  const rule = { tool, operation, kind, fn: true as const };
  gated.add(placeKey(rule), rule);
}
export const isHelperGated = (w: Where): boolean => matching(gated, w).length > 0;

/** The one operation that may pay (R-706). Code reads the page and states the sum; any other payment stays a hard block. */
export function registerPurchase(tool: string, operation: string): void {
  const rule = { tool, operation, kind: null, fn: true as const };
  purchases.add(placeKey(rule), rule);
}
export const isPurchase = (w: Where): boolean => matching(purchases, w).length > 0;

/** Answers false when a run that nobody attends may have no effect outside (R-084). `act` is the same for the same act. */
export function setUnattendedGate(fn: UnattendedGate): void {
  unattended.add('gate', fn);
}
export const unattendedGate = (): UnattendedGate => unattended.get('gate') ?? (() => true);

export const setWorkRules = (rules: WorkRules): void => {
  work.add('work', rules);
};
/** What holds while nobody has given the rules: null when this daemon is taught no work at all. */
export const setUnreadWork = (fn: () => WorkRules | null): void => {
  unread.add('work', fn);
};
/** Whether the rules are the owner's own. */
export const isWorkRead = (): boolean => work.get('work') !== undefined;
/** Null in a daemon that is taught no work. */
export const workRules = (): WorkRules | null => work.get('work') ?? unread.get('work')?.() ?? null;

/** How often a grant may be used. A limit that is reached leaves the ask. */
export function registerGrantLimit(tool: string, operation: string, fn: GrantLimit): void {
  const rule = { tool, operation, kind: null, fn };
  limits.add(placeKey(rule), rule);
}
export const grantLimits = (w: Where): GrantLimit[] => matching(limits, w).map((x) => x.fn);

export function registerTermLimit(tool: string, operation: string, fn: TermLimit): void {
  const rule = { tool, operation, kind: null, fn };
  termCaps.add(placeKey(rule), rule);
}
export const termLimits = (w: Where): TermLimit[] => matching(termCaps, w).map((x) => x.fn);

export const registerContactGroups = (g: ContactGroups): void => {
  groups.add('groups', g);
};
/** Undefined in a daemon without address books, in which nobody is in any group. */
export const contactGroups = (): ContactGroups | undefined => groups.get('groups');

export const registerCalendarSubject = (fn: CalendarSubjectRule): void => {
  calendars.add('calendar', fn);
};
export const calendarSubjectRule = (): CalendarSubjectRule | undefined => calendars.get('calendar');

export const registerFolderPlace = (fn: FolderPlace): void => {
  places.add('folder', fn);
};
export const folderPlace = (): FolderPlace | undefined => places.get('folder');

/**
 * Carries out a confirmed change in the transaction that puts it in force. `thing_setting` takes only fixed keys.
 * `bot` answers what the bot would have, so that the automations it touches can be named (rule 34).
 */
export function onPolicyConfirm(
  kind: AppliedKind,
  keyPrefix: string,
  fn: PolicyApplier,
  bot?: BotAfter,
): void {
  appliers.add(`${kind} ${keyPrefix}`, { kind, keyPrefix, fn, ...(bot === undefined ? {} : { bot }) });
}
/** The one with the longest prefix. */
export const applierOf = (kind: string, key: string): Applier | undefined =>
  appliers
    .keys()
    .flatMap((k) => appliers.get(k) ?? [])
    .filter((a) => a.kind === kind && key.startsWith(a.keyPrefix))
    .sort((a, b) => b.keyPrefix.length - a.keyPrefix.length)[0];

/** `keyPrefix`: for the items of this kind whose key begins so, and for no others. */
export function onPolicyChange(kind: AppliedKind, rule: ChangeRule, keyPrefix = ''): void {
  // Several lanes may have a rule for one kind, so the number makes the key.
  changeRules.add(`${kind} ${keyPrefix} ${changeRules.keys().length}`, { kind, keyPrefix, rule });
}
/** Every rule that an item of this kind and key falls under. */
export const changeRulesOf = (kind: string, key: string): ChangeRule[] =>
  changeRules
    .keys()
    .flatMap((k) => changeRules.get(k) ?? [])
    .filter((x) => x.kind === kind && key.startsWith(x.keyPrefix))
    .map((x) => x.rule);
export const calledIn = (r: Reader, kind: string, key: string): string | undefined =>
  changeRulesOf(kind, key)
    .map((rule) => rule.called?.(r, key))
    .find((name) => name !== undefined);
