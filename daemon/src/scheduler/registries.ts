import type { Json, JsonObject, Labels, OwnerSigned, ProposedRule } from '@xinu/proto';
import { type FiredBy, type RunCause, causeOfJob, firedBy } from '../engine/origin.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import type { EngineContent, Tx } from '../store/index.ts';
import type { Automation, AutomationId, Trigger, TriggerKind } from './automation.ts';
import type { Occurrence, Stored } from './rows.ts';

/** Who wants a version of an automation, and in which run. */
export interface Proposer {
  by: 'owner' | 'bot';
  labels: Labels;
  runId?: string;
}

/** What a check, a script and a job are given. */
export interface GateInput {
  v: 1;
  bot: string;
  automation: string;
  occurrenceId: string;
  /** Only unfinished bookings of this firing whose source is still among the events are wanted. */
  retryOf?: string;
  dueAt: number;
  now: number;
  /** What it saved the last time. */
  state: Json;
  events: JsonObject[];
  /** Only in a test: pages that this run has read already. */
  recorded?: { url: string; blob: string }[];
}
export interface GateOutput {
  /** A built-in check may have a result to deliver without a model run. */
  card?: EngineContent;
  wake: boolean;
  /** At most 8,000 characters. */
  context?: string;
  /** Of a check of ours: the run is given `context` alone, and nothing of the events that fired it. */
  isAll?: true;
  /** Of a script at most 64 KB, of a check of ours at most 1 MB. */
  state?: Json;
  /**
   * Of a check of ours: what its run reads of it, and nobody after that. It goes when the run is over. One of more than 1 MB
   * is not kept, so whoever reads it finds it out anew.
   */
  forRun?: Json;
  /** Of what it has read. Without them a check of ours counts as untrusted; one that reads nothing from outside says so. */
  labels?: Labels;
}
export interface JobInput extends GateInput {
  /** The firings that it stands for beside its own. */
  missed: number;
  /** What fired it. */
  key: string;
  /** What starts it, with the hours of its job. */
  trigger: Trigger;
}
/** Why a firing ends without its work, or in the middle of it. */
export type Over =
  'missed' | 'held' | 'disabled' | 'removed' | 'refused' | 'changed' | 'not_known' | 'failed';
export interface JobOutput {
  result: 'nothing' | 'report';
  text?: string;
  card?: EngineContent;
  /** Read a combined card in the delivery transaction and return the keys actually included. */
  cardAtDelivery?(
    r: Reader,
    keys: readonly string[],
    now: number,
  ): { card: EngineContent; labels: Labels; keys: readonly string[] } | null;
  /** Several, for a job with more than one result. */
  cards?: EngineContent[];
  state?: Json;
  /** One run of a model, inside the budget of the automation (rule 16). `task`: what it is to do, as the owner signed it. */
  wake?: { context: string; task?: string };
  /** Of what it has read beside its input. */
  labels?: Labels;
  /**
   * In the transaction that would tell it: whether those who read its cards may still hear of what it has read. With a no
   * nothing is told and no state is saved.
   */
  mayTell?(r: Reader): boolean;
  /** It did nothing, for this reason: it stands in the row of the firing as if it had never begun. */
  over?: Over;
  /**
   * It says what is not safe now because of what was done already. So the owner hears it whatever has become of the
   * automation or of what started it meanwhile.
   */
  toldIfStopped?: true;
}
/** Of a sentence that says what a job does: words of ours, and names and values as they are. */
export type Span = { text: string } | { name: string };
export interface Lack {
  line: string;
  signs: boolean;
}
export interface JobParts {
  /**
   * Throws `invalid_argument` for parameters it cannot work with. `at`: where it would run, when that is known, and `a`: the
   * version that would do it.
   */
  check?(params: JsonObject, at?: { r: Reader; bot: string; space: string; a?: Automation }): void;
  /**
   * `free`: it calls no model, reads and writes nothing of the owner's, tells only them, and opens no address but those in
   * `params.reads`, each of which is asked about like one of a script (rule 60). Whoever says nothing is not free. `tap`: it
   * changes something of the owner's that needs no signature, so a tap of theirs turns it on.
   */
  effectOf?(params: JsonObject): 'free' | 'tap' | 'asks';
  /** What it does, for the sheet that the owner signs. */
  describe?(params: JsonObject, r?: Reader): Span[];
  /**
   * Of a rule: what the card of its proposal shows beside that. `offer`: the sentence with which code offers it. `note`: what
   * `proposed` said.
   */
  ruleOf?(
    r: Reader,
    a: Automation,
    at: { bot: string; version: number; threadId?: string; offer?: string; note?: string },
  ): ProposedRule;
  /** Hours on the clock at which it has to run on each day of its trigger, whatever the hours of that are. */
  hours?(params: JsonObject): readonly number[];
  /** In the transaction in which the owner turns it on with their signature. `sheet`: all of the text that they signed. */
  signed?(t: Tx, id: AutomationId, params: JsonObject, by: { authority: OwnerSigned; sheet: string }): void;
  /**
   * What a version with these parameters cannot do now, in a line for the owner. Null: nothing. `signs`: a signature on its
   * own text would allow it. One on a list of routines gives no such right, so none goes on by that.
   */
  lacks?(r: Reader, id: AutomationId, params: JsonObject): Lack | null;
  /** Throws when whoever wants it may not propose it, before any card is made. */
  mayPropose?(params: JsonObject, from: Proposer, r: Reader): void;
  /** In the transaction that lays it before the owner: a sentence that goes before its text, of who wants it. */
  proposed?(t: Tx, params: JsonObject, from: Proposer): string | null;
  /** In the transaction that would tell the owner. One that is moved comes again then, with the same key. */
  before?(t: Tx, o: Occurrence, params: JsonObject): 'fire' | 'skip' | { moveTo: number };
  /** Whether this firing did something already, before a restart cut it off. Without it nobody knows. */
  hasBegun?(r: Reader, o: Occurrence): boolean;
  /** Of a firing that had begun and does not go on: what is not safe because of that. Null: nothing. */
  cutOff?(r: Reader, o: Occurrence): Pick<JobOutput, 'result' | 'card' | 'cards' | 'labels'> | null;
  /** In the transaction that ends the firing, with its card if it has one. */
  ended?(t: Tx, o: Occurrence, params: JsonObject, cardId: string | null): void;
  /** In the transaction that counts a firing as failed. */
  failed?(t: Tx, params: JsonObject): void;
  /** The owner asked for this time and no other, so nothing makes it wait: no start-up pause and no busy host. */
  onTime?: true;
  /**
   * What it says is of an hour that comes whether the owner sleeps or not, as a car that has to be fetched: no quiet hour and
   * no daily cap holds it back. So a few a day, as somebody else may have a part in what brings it about.
   */
  anyHour?: true;
  /**
   * Of a job of which only code makes an automation: the one that it would make now for what the parameters name. Null: the
   * owner has not asked for that, or it has ended. The right to run comes from here and from nothing in the file.
   */
  made?(r: Reader, params: JsonObject): Automation | null;
  /** Nobody can see that it was begun, for all it does is reckon in the sandbox. So one that found none begins again later. */
  onlyCode?: true;
  /** It says itself when it is over. Any other that a time starts once is over after that. */
  endsItself?: true;
}
/**
 * The owner said no to what a job had offered by itself. `about`: as the offer named it. By the name of the job, and given
 * to the scheduler where it is put together: a no counts for good also in a start in which that job is not there.
 */
export type OffersRefused = Readonly<Record<string, (t: Tx, about: string, now: number) => void>>;
export type JobRunner = (i: JobInput, params: JsonObject, signal: AbortSignal) => Promise<JobOutput>;
export interface Job extends JobParts {
  run: JobRunner;
}
type GateRunner = (i: GateInput, params: JsonObject) => Promise<GateOutput>;
export interface GateParts {
  /**
   * In the transaction that ends a run well: whether the owner has got what this state speaks of. Until they have, it is not
   * saved, and the next check finds the same again. A check without it takes every run that ends well for that.
   */
  isTold?(r: Reader, runId: string, state: Json): boolean;
}
interface Gate extends GateParts {
  look: GateRunner;
}

/** What still holds of what fired it. */
export interface StillTrue {
  /** The keys of which the events go on as they are. */
  keys: readonly string[];
  /** What is handed over in the place of the others, as it is now. */
  events?: JsonObject[];
  /** Keys represented by those events. By default they replace the member's other, non-deferred keys. */
  eventKeys?: readonly string[];
  /** Of these events. */
  labels?: Labels;
  /** By its key: the event of one that goes on, where it is not as it was. */
  as?: Readonly<Record<string, JsonObject>>;
  /** At the start: of these nobody can say it now. They are asked about again by themselves, and keep no other waiting. */
  later?: readonly string[];
  /**
   * Of some that are not among the keys nobody can say it, so they are not gone. At the start nothing begins, and it is
   * asked again. At delivery nothing goes out, and the owner is told.
   */
  unknown?: true;
}
/** Of how many of some firings the source is not here, as one that is switched off. */
export type Away = 'none' | 'some' | 'all';
/** A kind of trigger that a lane brings. `cron` and `once` are those of the clock. */
export interface TriggerParts {
  /** Throws for one that cannot be armed here. */
  check(trigger: Trigger, id: AutomationId, at: { r: Reader; a: Automation }): void;
  /**
   * In the transaction that puts a version in force. It begins with what comes now, and what stood there of a version
   * before it goes. `disarm`: when a time takes its place.
   */
  arm(t: Tx, s: Stored, trigger: Trigger, a: Automation): void;
  disarm(t: Tx, s: Stored, trigger: Trigger): void;
  /** `r`: for the names of what it speaks of. */
  describe(trigger: Trigger, at: { owner: string; r?: Reader }): string;
  /** Right before the work, and again before its result goes out. Without it all of them hold. */
  recheck?(
    r: Reader,
    id: AutomationId,
    a: Automation,
    keys: readonly string[],
    when: 'start' | 'delivery',
  ): StillTrue;
  /** The same of those who have to ask somebody: before the work, outside any transaction. It throws when nobody knows. */
  confirm?(id: AutomationId, a: Automation, keys: readonly string[], signal: AbortSignal): Promise<StillTrue>;
  /** Whether whoever watches for these firings is here at all. Without it they are. */
  away?(r: Reader, id: AutomationId, a: Automation, keys: readonly string[]): Away;
  /** What these firings are of, for the owner: a line each, made of what they have signed. */
  names?(r: Reader, id: AutomationId, a: Automation, keys: readonly string[]): string[];
  /** Who fires it (R-491). A mail, a message or a call is somebody else's word, whatever stands here. */
  firedBy: FiredBy;
  /** It starts right after the commit that fired it, and folds nothing. */
  immediate?: true;
  /** Whoever fired it was told that it will be done, so it never comes too late for that. */
  keeps?: true;
}

const gates = new Registry<string, Gate>('gate of an automation');
const jobs = new Registry<string, Job>('job of an automation');
const triggers = new Registry<TriggerKind, TriggerParts>('trigger');

const notBuilt = (what: string, field: string, lane?: string): never => {
  throw new XinuError('unsupported', what, {
    kind: 'not_built',
    field,
    ...(lane === undefined ? {} : { lane }),
  });
};

/** In `wire`. Code of ours that says whether a prompt is needed. */
export const registerGate = (name: string, look: GateRunner, parts: GateParts = {}): void =>
  gates.add(name, { ...parts, look });
/** In `wire`. Code of ours that an automation runs. It makes no model call. */
export const registerJob = (name: string, run: JobRunner, parts: JobParts = {}): void =>
  jobs.add(name, { ...parts, run });
/** In `wire`. */
export const registerTrigger = (kind: TriggerKind, parts: TriggerParts): void => triggers.add(kind, parts);

export const gateOf = (name: string): GateRunner =>
  gates.get(name)?.look ?? notBuilt(`there is no check "${name}"`, 'gate');
/** Whether what the check before this run has found has reached the owner. */
export function isTold(r: Reader, { gate }: Pick<Automation, 'gate'>, runId: string, state: Json): boolean {
  const parts = gate !== undefined && 'builtin' in gate ? gates.get(gate.builtin) : undefined;
  return parts?.isTold?.(r, runId, state) ?? true;
}
/** The same of a run that is not over: only a check that can prove it says so. */
export const hasShown = (
  r: Reader,
  { gate }: Pick<Automation, 'gate'>,
  runId: string,
  state: Json,
): boolean =>
  gate !== undefined && 'builtin' in gate && gates.get(gate.builtin)?.isTold?.(r, runId, state) === true;
export const jobOf = (name: string): Job => jobs.get(name) ?? notBuilt(`there is no job "${name}"`, 'job');
export const jobNames = (): string[] => jobs.keys();
export const findJob = (name: string): Job | null => jobs.get(name) ?? null;
/** The owner chose the time of this one, so nothing makes it wait and nothing counts against it. */
export const isOnTime = (a: Pick<Automation, 'job'>): boolean =>
  findJob(a.job?.runner ?? '')?.onTime === true;
export const isAnyHour = (a: Pick<Automation, 'job'>): boolean =>
  findJob(a.job?.runner ?? '')?.anyHour === true;
/** Its times, with those hours at which its job has to run whatever the trigger says. */
export function timesOf<T extends Trigger>(a: Pick<Automation, 'job'>, t: T): T {
  if (t.kind !== 'cron' || a.job === undefined) return t;
  const also = findJob(a.job.runner)?.hours?.(a.job.params) ?? [];
  return also.length === 0 ? t : { ...t, also };
}
/** Without a sandbox nothing of it was done. A task or another job may have done a part of its work before it needed one. */
export const isOnlyCode = (a: Automation): boolean =>
  a.script !== undefined || a.prompt !== undefined || findJob(a.job?.runner ?? '')?.onlyCode === true;
export const isImmediate = (t: Trigger): boolean => triggers.get(t.kind)?.immediate === true;
const firedByOf = (t: Trigger): FiredBy[] =>
  t.kind === 'group'
    ? t.any.flatMap(firedByOf)
    : // What a lane has registered as a source may be anybody's word.
      [
        t.kind === 'event_source' && t.source.type === 'registered'
          ? 'others'
          : firedBy(t.kind, triggers.get(t.kind)?.firedBy),
      ];
/** What a run of an automation with this trigger names as its cause. */
export const causeOf = (t: Trigger): RunCause => causeOfJob(firedByOf(t));
export const isKept = (t: Trigger): boolean => triggers.get(t.kind)?.keeps === true;
export const findTrigger = (kind: TriggerKind): TriggerParts | null => triggers.get(kind) ?? null;
export const triggerOf = (kind: TriggerKind): TriggerParts =>
  triggers.get(kind) ?? notBuilt(`nothing starts an automation by "${kind}" yet`, 'trigger', 'L19b');
/** `n:` is the owner's or the bot's own "now", which speaks of nothing that can have changed. */
export const isByHand = (key: string): boolean => key.startsWith('n:');
/**
 * Nobody can say of a firing without its source whether it holds, and it is not confirmed by that: it waits until its
 * source is back. By hand it is the whole trigger that has to be there.
 */
export const awayOf = (r: Reader, id: AutomationId, a: Automation, keys: readonly string[]): Away =>
  triggers.get(a.trigger.kind)?.away?.(r, id, a, keys) ?? 'none';
export const namesOf = (r: Reader, id: AutomationId, a: Automation, keys: readonly string[]): string[] =>
  triggers.get(a.trigger.kind)?.names?.(
    r,
    id,
    a,
    keys.filter((k) => !isByHand(k)),
  ) ?? [];
/** By the step of a run that asked for it. An owner's names their device's operation, or a card. */
export const isOfBot = (key: string): boolean => key.startsWith('n:stp_');
/** What nobody can say is not gone. */
const isNothing = (s: StillTrue): boolean =>
  s.unknown !== true && s.keys.length + (s.events?.length ?? 0) === 0;
/** What the service behind it says of these firings now. */
export async function confirm(
  id: AutomationId,
  a: Automation,
  keys: readonly string[],
  signal: AbortSignal,
): Promise<StillTrue & { isGone: boolean }> {
  const parts = triggers.get(a.trigger.kind);
  const [own, fired] = [keys.filter(isByHand), keys.filter((k) => !isByHand(k))];
  if (parts?.confirm === undefined || fired.length === 0) return { keys, isGone: false };
  const now = await parts.confirm(id, a, fired, signal);
  const still = { ...now, keys: [...own, ...now.keys] };
  return { ...still, isGone: isNothing(still) };
}
/** What still holds of these firings; `isGone`: nothing does, so there is nothing to do or to say. */
export function recheck(
  r: Reader,
  id: AutomationId,
  a: Automation,
  keys: readonly string[],
  when: 'start' | 'delivery',
): StillTrue & { isGone: boolean } {
  const parts = triggers.get(a.trigger.kind);
  const [own, fired] = [keys.filter(isByHand), keys.filter((k) => !isByHand(k))];
  if (parts?.recheck === undefined || fired.length === 0) return { keys, isGone: false };
  const now = parts.recheck(r, id, a, fired, when);
  const still = { ...now, keys: [...own, ...now.keys] };
  return { ...still, isGone: isNothing(still) };
}
