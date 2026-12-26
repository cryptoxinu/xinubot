import type { Json, JsonObject, Labels } from '@xinu/proto';
import { type FiredBy, type RunCause, causeOfJob, firedBy } from '../engine/origin.ts';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import type { CardContent, Tx } from '../store/index.ts';
import type { Automation, AutomationId, Trigger, TriggerKind } from './automation.ts';
import type { Occurrence, Stored } from './rows.ts';

/** What a check, a script and a job are given. */
export interface GateInput {
  v: 1;
  bot: string;
  automation: string;
  occurrenceId: string;
  dueAt: number;
  now: number;
  /** What it saved the last time. */
  state: Json;
  events: JsonObject[];
  /** Only in a test: pages that this run has read already. */
  recorded?: { url: string; blob: string }[];
}
export interface GateOutput {
  wake: boolean;
  /** At most 8,000 characters. */
  context?: string;
  /** At most 64 KB. */
  state?: Json;
}
export interface JobInput extends GateInput {
  /** The firings that it stands for beside its own. */
  missed: number;
  /** What fired it. */
  key: string;
}
export interface JobOutput {
  result: 'nothing' | 'report';
  text?: string;
  card?: CardContent;
  /** Several, for a job with more than one result. */
  cards?: CardContent[];
  state?: Json;
  /** One run of a model, inside the budget of the automation (rule 16). */
  wake?: { context: string };
  /** Of what it has read beside its input. */
  labels?: Labels;
}
/** Of a sentence that says what a job does: words of ours, and names and values as they are. */
export type Span = { text: string } | { name: string };
export interface JobParts {
  /** Throws `invalid_argument` for parameters it cannot work with. */
  check?(params: JsonObject): void;
  /**
   * `free`: it calls no model, reads and writes nothing of the owner's, tells only them and needs no network (rule 60).
   * Whoever says nothing is not free.
   */
  effectOf?(params: JsonObject): 'free' | 'asks';
  /** What it does, for the sheet that the owner signs. */
  describe?(params: JsonObject): Span[];
  /** Throws when work with these labels may not propose it, before any card is made. */
  mayPropose?(params: JsonObject, labels: Labels): void;
  /** In the transaction that would tell the owner. One that is moved comes again then, with the same key. */
  before?(t: Tx, o: Occurrence, params: JsonObject): 'fire' | 'skip' | { moveTo: number };
  /** In the transaction that ends the firing, with its card if it has one. */
  ended?(t: Tx, o: Occurrence, params: JsonObject, cardId: string | null): void;
  /** The owner asked for this time and no other, so nothing makes it wait: no start-up pause and no busy host. */
  onTime?: true;
  /** It says itself when it is over. Any other that a time starts once is over after that. */
  endsItself?: true;
}
export type JobRunner = (i: JobInput, params: JsonObject, signal: AbortSignal) => Promise<JobOutput>;
export interface Job extends JobParts {
  run: JobRunner;
}
type Gate = (i: GateInput, params: JsonObject) => Promise<GateOutput>;

/** L19b. A kind of trigger that a lane brings. `cron` and `once` are those of the clock. */
export interface TriggerParts {
  /** Throws for one that cannot be armed here. */
  check(trigger: Trigger, a: AutomationId): void;
  /** In the transaction that puts a version in force, and in the one that takes it out. */
  arm(t: Tx, s: Stored, trigger: Trigger): void;
  disarm(t: Tx, s: Stored, trigger: Trigger): void;
  describe(trigger: Trigger): string;
  /**
   * Who fires it (R-491): `time`, `owner` for a thing of the owner's own, or `others`, which every other word and none
   * means too.
   */
  firedBy?: string;
  /** It starts right after the commit that fired it, and folds nothing. */
  immediate?: true;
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
export const registerGate = (name: string, fn: Gate): void => gates.add(name, fn);
/** In `wire`. Code of ours that an automation runs. It makes no model call. */
export const registerJob = (name: string, run: JobRunner, parts: JobParts = {}): void =>
  jobs.add(name, { ...parts, run });
/** In `wire`. */
export const registerTrigger = (kind: TriggerKind, parts: TriggerParts): void => triggers.add(kind, parts);

export const gateOf = (name: string): Gate =>
  gates.get(name) ?? notBuilt(`there is no check "${name}"`, 'gate');
export const jobOf = (name: string): Job => jobs.get(name) ?? notBuilt(`there is no job "${name}"`, 'job');
export const findJob = (name: string): Job | null => jobs.get(name) ?? null;
/** The owner chose the time of this one, so nothing makes it wait and nothing counts against it. */
export const isOnTime = (a: Pick<Automation, 'job'>): boolean =>
  findJob(a.job?.runner ?? '')?.onTime === true;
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
export const triggerOf = (kind: TriggerKind): TriggerParts =>
  triggers.get(kind) ?? notBuilt(`nothing starts an automation by "${kind}" yet`, 'trigger', 'L19b');
