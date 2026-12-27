import type { JsonObject, Labels } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { unionLabels } from '../store/tx.ts';
import { type FetchPage, fairly, pieceOf } from '../tools/web/fetch-tool.ts';
import { NONE } from '../tools/labels.ts';
import { readJson } from '../tools/stored.ts';
import type { Automation, Script } from './automation.ts';
import { isScript, nameOf } from './automation.ts';
import { retryOf, stateOf, triggerOccurrences } from './occurrences.ts';
import { BRIEF_GATE, type Sections, askSections } from './brief.ts';
import type { Parts } from './parts.ts';
import {
  type GateInput,
  type JobInput,
  type JobOutput,
  type StillTrue,
  confirm,
  gateOf,
  jobOf,
  recheck,
} from './registries.ts';
import type { Occurrence, Stored } from './rows.ts';
import { type ReadPage, type Scripts, checkState, gateOutput, scriptOutput } from './scripts.ts';

/** A job of ours that has not ended after this has failed. */
const JOB_MS = 5 * 60_000;
/** So long a service may take to say whether something still holds. */
const CONFIRM_MS = 30_000;
const CONTEXT_CHARS = 8000;

export interface WorkParts extends Parts {
  scripts: () => Scripts;
  /** Null: this build reads no pages. */
  fetchPage: () => FetchPage | null;
  /** L89c. */
  runTask: () => TaskRunner | null;
}
/** L89c: runs a taught task of a bot without a model. */
export type TaskRunner = (
  i: JobInput,
  task: { name: string; inputs: Record<string, string> },
  signal: AbortSignal,
) => Promise<JobOutput>;
declare module '../host.ts' {
  interface PortMap {
    taskRunner: TaskRunner;
  }
}

/** What the code of a firing found. `later`: of these keys nobody can say yet whether they hold, and they wait. */
export type Found = Answer & { later?: readonly string[] };
/** Without code before it a prompt is always wanted. */
type Answer =
  // Nothing of what fired it holds any more.
  | { is: 'gone' }
  // Whoever has to be asked for that did not answer, so nothing starts.
  | { is: 'unknown' }
  | {
      is: 'gate';
      wake: boolean;
      context?: string;
      state?: JobOutput['state'];
      labels?: Labels;
      /** Of the morning card, for one that needs no run. */
      sections?: Sections;
    }
  | ({ is: 'job' } & JobOutput);
const FROM_OUTSIDE: Labels = { ...NONE, untrusted: true };

const failed = (what: string, reason: string): XinuError => new XinuError('tool_failed', what, { reason });

/** Does the part of a firing that is code (rules 15 to 18). It writes nothing: its answer goes into one transaction. */
export async function doWork(
  p: WorkParts,
  s: Stored,
  a: Automation,
  all: readonly Occurrence[],
  signal: AbortSignal,
): Promise<Found> {
  const [o] = all;
  if (o === undefined) throw failed('nothing fired it', 'none');
  const prior = retryOf(o);
  const sources = p.store().readTx((r) => triggerOccurrences(r, a, all));
  const keys = sources.map((source) => source.key);
  if (keys.length === 0) return { is: 'gone' };
  const asked = await confirmed(p, s, a, keys, signal);
  if (asked === null) return { is: 'unknown' };
  if (asked.isGone) return { is: 'gone' };
  if (prior !== undefined && asked.later?.length) return { is: 'unknown' };
  const later = asked.later === undefined ? {} : { later: asked.later };
  const kept: { key: string; event: JsonObject }[] = [];
  for (const { key, eventBlob } of sources)
    if (eventBlob !== undefined && asked.keys.includes(key))
      kept.push({ key, event: asked.as?.[key] ?? (await readJson<JsonObject>(p.blobs(), eventBlob)) });
  const { still, state } = p.store().readTx((r) => ({
    still: recheck(r, s, a, asked.keys, 'start'),
    state: stateOf(r, s) as GateInput['state'],
  }));
  if (still.unknown === true) return { is: 'unknown' };
  if (still.isGone && (asked.events ?? []).length === 0) return { is: 'gone', ...later };
  const events = [
    ...kept.filter((k) => still.keys.includes(k.key)).map((k) => k.event),
    ...(asked.events ?? []),
    ...(still.events ?? []),
  ];
  const input: GateInput = {
    ...{ v: 1, bot: s.bot, automation: s.slug, occurrenceId: o.id, dueAt: o.dueAt, now: p.clock.now() },
    state,
    events,
    ...(prior === undefined ? {} : { retryOf: prior }),
  };
  // The first of those that hold stands for all of them, as it will once the others wait by themselves.
  const now = all.filter((x) => asked.later?.includes(x.key) !== true);
  const forJob: JobInput = { ...input, missed: now.length - 1, key: (now[0] ?? o).key };
  const found = await answerOf(p, s, a, { input, forJob }, signal);
  const labels = [asked.labels, still.labels].filter((l) => l !== undefined);
  if (labels.length === 0) return { ...found, ...later };
  return { ...found, ...later, labels: labels.reduce(unionLabels, found.labels ?? NONE) };
}
/** Null: nobody knows. */
async function confirmed(
  p: WorkParts,
  s: Stored,
  a: Automation,
  keys: readonly string[],
  signal: AbortSignal,
): Promise<(StillTrue & { isGone: boolean }) | null> {
  const over = new AbortController();
  try {
    const asked = confirm(s, a, keys, AbortSignal.any([signal, over.signal]));
    return await timed(p, asked, signal, CONFIRM_MS);
  } catch (error) {
    if (!signal.aborted) p.log().error('scheduler.not_known', error, { automation: nameOf(s) });
    return null;
  } finally {
    // One that was cut off asks no longer.
    over.abort();
  }
}

async function answerOf(
  p: WorkParts,
  s: Stored,
  a: Automation,
  { input, forJob }: { input: GateInput; forJob: JobInput },
  signal: AbortSignal,
): Promise<Extract<Answer, { is: 'gate' | 'job' }>> {
  const { events } = input;
  const told = input.retryOf !== undefined || events.length === 0 ? {} : { context: shortened(events) };
  if (a.prompt !== undefined) {
    const gate = a.brief === true ? { builtin: BRIEF_GATE, params: {} } : a.gate;
    if (gate === undefined) return { is: 'gate', wake: true, ...told };
    const found = isScript(gate)
      ? gateOutput(await runScript(p, s, gate, input, signal))
      : await timed(p, gateOf(gate.builtin)(input, gate.params), signal);
    const context = [found.context, found.isAll === true ? '' : told.context]
      .filter((c) => c !== undefined && c !== '')
      .join('\n\n');
    return {
      ...{ is: 'gate', wake: found.wake },
      ...(context === '' ? {} : { context: context.slice(0, 2 * CONTEXT_CHARS) }),
      ...checkState(found.state),
      // A check of ours that does not say what its words are is taken for one that has read a stranger's.
      labels: isScript(gate) ? madeFrom(gate, input) : (found.labels ?? FROM_OUTSIDE),
      ...(a.brief === true ? { sections: await askSections(p) } : {}),
    };
  }
  if (a.script !== undefined) {
    const out = scriptOutput(await runScript(p, s, a.script, forJob, signal));
    return { is: 'job', ...out, labels: madeFrom(a.script, input) };
  }
  const out = await timed(p, jobFor(p, a)(forJob, signal), signal);
  return { is: 'job', ...out, ...checkState(out.state) };
}

/** What a page, an event or an earlier look has given a script may stand in all that it says. */
const madeFrom = (script: Script, i: GateInput): Labels =>
  (script.reads ?? []).length > 0 || i.events.length > 0 || i.state !== null ? FROM_OUTSIDE : NONE;

/** Each of them has its share, so that a long one leaves none out. */
function shortened(events: readonly JsonObject[]): string {
  const all = events.map((e) => JSON.stringify(e));
  const shares = fairly(
    all.map((x) => x.length),
    CONTEXT_CHARS,
    CONTEXT_CHARS,
  );
  return all
    .map((x, i) => (x.length <= (shares[i] ?? 0) ? x : `${pieceOf(x, 0, shares[i] ?? 0).piece} (shortened)`))
    .join('\n');
}

function jobFor(p: WorkParts, a: Automation): (i: JobInput, signal: AbortSignal) => Promise<JobOutput> {
  if (a.job !== undefined) {
    const { runner, params } = a.job;
    return (i, signal) => jobOf(runner).run(i, params, signal);
  }
  const run = p.runTask();
  const { task } = a;
  if (task === undefined || run === null)
    throw new XinuError('unsupported', 'a task cannot be run by the clock yet');
  return (i, signal) => run(i, task, signal);
}

async function timed<T>(p: WorkParts, work: Promise<T>, signal: AbortSignal, ms = JOB_MS): Promise<T> {
  const stopped = Promise.withResolvers<never>();
  const stop = (): void =>
    stopped.reject(new XinuError('timeout', 'it was stopped', { reason: 'cancelled' }));
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) stop();
    return await withDeadline(p.clock, ms, Promise.race([work, stopped.promise]), () =>
      failed('it took too long', 'timeout'),
    );
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

async function runScript(p: WorkParts, s: Stored, script: Script, input: GateInput, signal: AbortSignal) {
  const pages: ReadPage[] = [];
  for (const url of script.reads ?? []) pages.push(await readPage(p, s, url, signal));
  return p.scripts().run({ id: input.occurrenceId, script, input, pages, otherwise: 'not declared' }, signal);
}
/** Work of one moment on the same page asks its site once. An older copy would hide what a watch is there to see. */
const READ_AGE_MS = 60_000;
/** One that cannot be read is a failure and no change: the script would take an empty page for one (rule 39). */
async function readPage(p: WorkParts, s: Stored, url: string, signal: AbortSignal): Promise<ReadPage> {
  const fetch = p.fetchPage();
  if (fetch === null) throw new XinuError('unsupported', 'no page can be read now', { reason: 'web_off' });
  const page = await fetch(s.space, url, 'owner', signal, READ_AGE_MS);
  if (page.status !== 'ok') throw failed('a page that it reads could not be read', 'page_unread');
  return { url, text: page.text };
}
