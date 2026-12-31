import type { ActionState, RunState } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { AccountKind } from '../policy/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Reader } from './rows.ts';
import type { Action, AutomationWork, DesktopTarget, EffectSpec, LimitName, Run } from './types.ts';

/** What other modules hand the engine in `wire`. Every one of these lists closes with it. */
const specs = new Registry<string, EffectSpec>('effect');
const hooks = new Registry<string, Hook>('action hook');
const sweepers = new Registry<string, (runId: string) => Promise<void>>('archive hook');
const enders = new Registry<string, (t: Tx, runId: string) => void>('end hook');
const gates = new Registry<'automation', { fn: AutomationGate } & AutomationParts>('gate');
const desktopTargets = new Registry<AccountKind, DesktopTarget>('desktop target');
const mandateLimits = new Registry<string, OnMandateLimit>('hook of a balance');
export const jobs = new Registry<string, Job>('job');
const resumeGuards = new Registry<string, ResumeGuard>('resume guard');

export type TransitionHook = (t: Tx, a: Action, from: ActionState | null) => void;
interface Hook {
  tool: string;
  operation: string;
  fn: TransitionHook;
}
/** A balance of a mandate is reached, in the transaction that refuses a request for it. */
export type OnMandateLimit = (t: Tx, mandateId: string, limit: LimitName) => void;
export type AutomationGate = (t: Tx, run: Run) => string | null;
type AutomationRun = Pick<Run, 'id' | 'bot' | 'automation' | 'occurrenceId' | 'linkTools'>;
export interface AutomationParts {
  /** The accounts that an automation names: its runs wait for the first try of their modules. */
  accounts?: (run: Run) => string[];
  /** Null when there is no such automation any more: its runs then have nothing. */
  work?: (r: Reader, run: AutomationRun) => AutomationWork | null;
  /** Whether a run that the last process left at work ends as held, to begin anew later, instead of going on. */
  takesBack?: (t: Tx, run: Run) => boolean;
  /** A replaced order must not be resumed or put back on the schedule. */
  replaced?: (r: Reader, run: Run) => boolean;
}
/** Why the system may not go on yet, as a reason and a sentence; null: it may. */
export type ResumeGuard = (r: Pick<Tx, 'prepare'>) => { reason: string; text: string } | null;
export interface Job {
  schedule: string;
  fn: () => Promise<void>;
}

/** Whether nothing may run in a space for now, by whoever knows of a reason. */
export type SpaceGate = (space: string) => boolean;
const spaceGates = new Registry<string, SpaceGate>('space gate');
export function registerSpaceGate(name: string, fn: SpaceGate): void {
  spaceGates.add(name, fn);
}
export const isClosedSpace = (space: string): boolean =>
  spaceGates.keys().some((name) => spaceGates.get(name)?.(space) === true);
const openers = new Registry<string, () => void>('space hook');
/** Told when a space may be open again that was closed: who has left something undone there goes on. */
export function onSpaceOpened(name: string, fn: () => void): void {
  openers.add(name, fn);
}
export function spaceOpened(): void {
  for (const name of openers.keys()) openers.get(name)?.();
}

/** How well a pattern fits a name: the length of what it states, one more when it states all, -1 when it does not. */
const fit = (pattern: string, name: string): number =>
  pattern.endsWith('*')
    ? name.startsWith(pattern.slice(0, -1))
      ? pattern.length - 1
      : -1
    : pattern === name
      ? name.length + 1
      : -1;

/** Asked in the transaction of each resume, wherever the owner asks for it. */
export function registerResumeGuard(name: string, fn: ResumeGuard): void {
  resumeGuards.add(name, fn);
}
export function requireResumable(r: Pick<Tx, 'prepare'>): void {
  for (const name of resumeGuards.keys()) {
    const no = resumeGuards.get(name)?.(r) ?? null;
    if (no !== null) throw new XinuError('conflict', no.text, { reason: no.reason });
  }
}

/** The same for what lets go by itself: nobody is there to read why not. */
export const isResumable = (r: Pick<Tx, 'prepare'>): boolean =>
  resumeGuards.keys().every((name) => (resumeGuards.get(name)?.(r) ?? null) === null);

export function registerEffect(spec: EffectSpec): void {
  if (spec.by === 'engine' && spec.run === undefined)
    throw new XinuError(
      'invalid_argument',
      `${spec.tool}.${spec.operation} is sent by the engine and has no run`,
    );
  specs.add(`${spec.tool} ${spec.operation}`, spec);
}

/** Undefined when nobody has registered it, as for the old action of a part that is gone. */
export function findSpec(tool: string, operation: string): EffectSpec | undefined {
  let best: { spec: EffectSpec; tool: number; operation: number } | null = null;
  for (const key of specs.keys()) {
    const spec = specs.get(key);
    if (spec === undefined) continue;
    const found = { spec, tool: fit(spec.tool, tool), operation: fit(spec.operation, operation) };
    if (found.tool < 0 || found.operation < 0) continue;
    if (
      best === null ||
      found.tool > best.tool ||
      (found.tool === best.tool && found.operation > best.operation)
    )
      best = found;
  }
  return best?.spec;
}

export function specOf(tool: string, operation: string): EffectSpec {
  const spec = findSpec(tool, operation);
  if (spec === undefined)
    throw new XinuError('unsupported', `nobody has registered the effect ${tool}.${operation}`);
  return spec;
}
/** Whether the owner's card, and not a run, sends it. */
export const sentByEngine = (a: { tool: string; operation: string }): boolean =>
  findSpec(a.tool, a.operation)?.by === 'engine';
/** Whether the owner approved it, or typed it for these very people (`answer:`). The policy or a grant allowed any other. */
export const byOwner = (a: Pick<Action, 'authorisedBy'>): boolean =>
  /^(?:approval|answer):/.test(a.authorisedBy ?? '');
/**
 * Whether the engine sends it once its undo time is over: a message that the owner signed, or ordered in their open app. A
 * model has read that order, and a wrong reading can be taken back so (R-708).
 */
export const goesByItself = (a: Action): boolean => sentByEngine(a) && (byOwner(a) || isOrdered(a));
export const isOrdered = (a: Pick<Action, 'authorisedBy' | 'decision'>): boolean =>
  a.authorisedBy === 'policy' && a.decision.rules.some((r) => r.ruleId === 'order.session');

/** Asked when the time of a sheet is over: a later end for one that has to wait for the owner, or null. */
export type LastingSheet = (t: Tx, a: Action) => number | null;
const lasting = new Registry<string, LastingSheet>('lasting sheet');
export function onSheetDue(name: string, fn: LastingSheet): void {
  lasting.add(name, fn);
}
export const laterEnd = (t: Tx, a: Action): number | null =>
  lasting.keys().reduce<number | null>((at, name) => at ?? lasting.get(name)?.(t, a) ?? null, null);

/** Runs in every transition of a matching action, in its transaction; `from` is null for a new one. */
export function onActionState(tool: string, operation: string, fn: TransitionHook): void {
  hooks.add(`${tool} ${operation} ${hooks.keys().length}`, { tool, operation, fn });
}
export const hooksOf = (tool: string, operation: string): { name: string; fn: TransitionHook }[] =>
  hooks.keys().flatMap((name) => {
    const h = hooks.get(name);
    return h !== undefined && fit(h.tool, tool) >= 0 && fit(h.operation, operation) >= 0
      ? [{ name, fn: h.fn }]
      : [];
  });

/** Told once of each run that ended longer ago than the workspace sweep age. */
export function onArchive(fn: (runId: string) => Promise<void>): void {
  sweepers.add(`${sweepers.keys().length}`, fn);
}
export const archiveHooks = (): ((runId: string) => Promise<void>)[] =>
  sweepers.keys().flatMap((k) => sweepers.get(k) ?? []);

export function onMandateLimit(fn: OnMandateLimit): void {
  mandateLimits.add(`${mandateLimits.keys().length}`, fn);
}
export const limitHooks = (): OnMandateLimit[] =>
  mandateLimits.keys().flatMap((k) => mandateLimits.get(k) ?? []);

/**
 * Runs in the transaction in which a run ends, when nothing goes on from its steps any more. One that throws is logged,
 * and the run ends all the same.
 */
export function onRunEnd(fn: (t: Tx, runId: string) => void): void {
  enders.add(`${enders.keys().length}`, fn);
}
export const endHooks = (): ((t: Tx, runId: string) => void)[] =>
  enders.keys().flatMap((k) => enders.get(k) ?? []);

/** How a run is about to end. */
export interface RunIsOver {
  state: RunState;
  reason?: string;
  /** The last wait, cleared by the update that ends the run. */
  waitRef?: string;
}
type OverHook = (t: Tx, runId: string, over: RunIsOver) => void;
const overs = {
  before: new Registry<string, OverHook>('hook of the last word'),
  after: new Registry<string, OverHook>('hook after the run has ended'),
};
/**
 * Runs in the transaction in which a run ends, however it ends, by default before its state says so. Cleanup that reads the
 * final state runs immediately after the update. One that throws is undone and logged, and the run ends all the same.
 */
export function onRunOver(fn: OverHook, when: keyof typeof overs = 'before'): void {
  overs[when].add(`${overs[when].keys().length}`, fn);
}
export const overHooks = (when: keyof typeof overs = 'before'): OverHook[] =>
  overs[when].keys().flatMap((k) => overs[when].get(k) ?? []);

const worksOver = new Registry<string, (t: Tx, rootId: string) => void>('hook of the end of a work');
/**
 * Runs in the transaction in which the last run of a work ends, when all that its end begins is written: no run with this
 * root is at work or waits. The work may go on later, as with "Go on". One that throws is undone and logged.
 */
export function onWorkOver(fn: (t: Tx, rootId: string) => void): void {
  worksOver.add(`${worksOver.keys().length}`, fn);
}
export const workHooks = (): ((t: Tx, rootId: string) => void)[] =>
  worksOver.keys().flatMap((k) => worksOver.get(k) ?? []);

const legEnds = new Registry<string, (t: Tx, runId: string) => void>('hook of a leg');
/** Runs once at the end of each leg after which the run may go on, in its transaction. It must not throw. */
export function onLegOver(fn: (t: Tx, runId: string) => void): void {
  legEnds.add(`${legEnds.keys().length}`, fn);
}
export const legHooks = (): ((t: Tx, runId: string) => void)[] =>
  legEnds.keys().flatMap((k) => legEnds.get(k) ?? []);

/** Answers null, or why a run of this automation may not start. */
export function setAutomationGate(fn: AutomationGate, parts: AutomationParts = {}): void {
  gates.add('automation', { fn, ...parts });
}
export const automationGate = (): AutomationGate | undefined => gates.get('automation')?.fn;
export const automationAccounts = (): AutomationParts['accounts'] => gates.get('automation')?.accounts;
export const isReplaced = (r: Reader, run: Run): boolean =>
  gates.get('automation')?.replaced?.(r, run) === true;
export const isTakenBack = (t: Tx, run: Run): boolean =>
  run.automation !== undefined && gates.get('automation')?.takesBack?.(t, run) === true;
const NO_WORK: AutomationWork = {
  ...{ tools: [], perRunMicro: 0, model: 'background', models: [] },
  labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
};
/**
 * Null for a run that no automation began, and while nobody knows more of its automation than its name. Without the part
 * that keeps the automations nothing is known of its work, so it has none.
 */
export function automationWork(r: Reader, run: AutomationRun): AutomationWork | null {
  if (run.automation === undefined) return null;
  const gate = gates.get('automation');
  if (gate === undefined) return NO_WORK;
  const { work } = gate;
  return work === undefined ? null : (work(r, run) ?? NO_WORK);
}
export const automationGateOwner = (): string | null => gates.moduleOf('automation');

/** What the task board has to say of runs (L14), in the transaction that starts or ends one. */
export interface LinkHooks {
  /** Null, or why a run that was handed a task may not start. */
  starts(t: Tx, run: Run): string | null;
  ended(t: Tx, run: Run): void;
  /** Whether the bot of this run is at work, and in its space. */
  works(t: Tx, run: Run): boolean;
  /** A word of the owner waits for the end of this run, which tells of a task: shows them that and for what. */
  wordWaits(t: Tx, run: Run): void;
  /** The owner has said "stop" in this thread: tells them what goes on all the same. */
  stopped(t: Tx, threadId: string): void;
}
const links = new Registry<'links', LinkHooks>('link hooks');
export function setLinkHooks(h: LinkHooks): void {
  links.add('links', h);
}
export const linkHooks = (): LinkHooks | undefined => links.get('links');

/** The one destination that these recipients have at an account of this kind; null when none or several fit. */
export function registerDesktopTarget(kind: AccountKind, fn: DesktopTarget): void {
  desktopTargets.add(kind, fn);
}
export const desktopTargetOf = (kind: AccountKind): DesktopTarget | undefined => desktopTargets.get(kind);

/** `every@<n>m`, `daily@HH:MM` or `weekly@<day>@HH:MM`, in the owner's zone. */
export function registerSystemJob(name: string, schedule: string, fn: () => Promise<void>): void {
  if (!SCHEDULE.test(schedule)) throw new XinuError('invalid_argument', `no such schedule: ${schedule}`);
  jobs.add(name, { schedule, fn });
}
const TIME = '([01]\\d|2[0-3]):([0-5]\\d)';
export const SCHEDULE = new RegExp(
  `^(?:every@([1-9]\\d{0,4})m|daily@${TIME}|weekly@(mon|tue|wed|thu|fri|sat|sun)@${TIME})$`,
);
