import type { Json, JsonObject, Labels } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { unionLabels } from '../store/tx.ts';
import { type FetchPage, fairly, pieceOf } from '../tools/web/fetch-tool.ts';
import { NONE } from '../tools/labels.ts';
import { jsonBlob, readJson } from '../tools/stored.ts';
import { toldBy } from '../trackers/items.ts';
import { moveBookingLease } from '../trackers/reading.ts';
import type { Automation, Script } from './automation.ts';
import { isScript, nameOf } from './automation.ts';
import { isBooking, retryOf, stateOf, triggerOccurrences } from './occurrences.ts';
import { BRIEF_GATE, type Sections, askSections } from './brief.ts';
import { type TaskAutomation, formOf, isOfTask } from './forms.ts';
import type { Parts } from './parts.ts';
import {
  type GateInput,
  type JobInput,
  type JobOutput,
  type StillTrue,
  confirm,
  gateOf,
  isOnlyCode,
  jobOf,
  recheck,
  timesOf,
} from './registries.ts';
import { type Occurrence, type Stored, findAutomation } from './rows.ts';
import { wakeOf } from './runs.ts';
import {
  OWN_STATE_BYTES,
  type ReadPage,
  type Scripts,
  checkState,
  gateOutput,
  scriptOutput,
} from './scripts.ts';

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
export type TaskRunner = (i: JobInput, a: TaskAutomation, signal: AbortSignal) => Promise<JobOutput>;
declare module '../host.ts' {
  interface PortMap {
    taskRunner: TaskRunner;
  }
}

export interface WorkKeys {
  /** These wait for confirmation. A key already known to be gone belongs to neither list. */
  later?: readonly string[];
  /** The keys the work depended on, once it began. */
  worked?: readonly string[];
}
export type Found = Answer & WorkKeys;
export type WorkResult =
  | Found
  /** A hold during confirmation stopped the work before any gate, script or job ran. */
  | { is: 'held' }
  /** A failure belongs only to the keys that went on to the work. */
  | ({ is: 'failed'; error: unknown } & WorkKeys);
/** Without code before it a prompt is always wanted. */
type Answer =
  // Nothing of what fired it holds any more.
  | { is: 'gone' }
  // Whoever has to be asked for that did not answer, so nothing starts.
  | { is: 'unknown' }
  // The sandbox in which its code runs is off just now: not tried yet on a Mac that has just started, or held by a job
  // that does not end. Nothing of it has run, so its turn is not used up.
  | { is: 'unknown'; noSandbox: true }
  | {
      is: 'gate';
      wake: boolean;
      context?: string;
      state?: JobOutput['state'];
      forRun?: Json;
      labels?: Labels;
      /** Of the morning card, for one that needs no run. */
      sections?: Sections;
    }
  // `isDone`: its work was kept with an earlier start of this firing, and only the run for it is still to come.
  | ({ is: 'job'; isDone?: true } & JobOutput);
const FROM_OUTSIDE: Labels = { ...NONE, untrusted: true };

/** The code that was to run has not begun. */
export const hasNoSandbox = (e: unknown): boolean =>
  e instanceof XinuError && e.code === 'sandbox_unavailable';
const failed = (what: string, reason: string): XinuError => new XinuError('tool_failed', what, { reason });

interface ConfirmedEvent {
  source: Occurrence;
  event: JsonObject;
  before?: JsonObject;
}

/** Keep the key the connector recognizes. Its saved event and the leased item must agree even
 * after another move or a restart between confirmation and the gate. */
function bookingEvents(
  p: WorkParts,
  s: Stored,
  o: Occurrence,
  kept: readonly ConfirmedEvent[],
): JsonObject[] {
  const prior = retryOf(o);
  const pairs = kept.map(({ source, event, before }) => ({
    source,
    event,
    old: before === undefined ? undefined : toldBy(before),
    current: toldBy(event),
  }));
  return p.store().tx((t) =>
    pairs.flatMap(({ source, event, old, current }) => {
      if (current?.kind !== 'mail' || source.eventBlob === undefined) return [];
      if (old === undefined) return [event];
      if (
        old?.kind !== 'mail' ||
        old.accountId !== current.accountId ||
        old.at !== current.at ||
        old.handles[0] !== current.handles[0]
      )
        return [];
      if (old.ref === current.ref) return [event];
      // Neither end of a move may also name another message in this folded firing.
      const overlaps = (ref?: string) => ref === old.ref || ref === current.ref;
      if (pairs.some((p) => p.source !== source && (overlaps(p.current?.ref) || overlaps(p.old?.ref))))
        return [];
      const saved = t
        .prepare('SELECT event_blob FROM occurrences WHERE id = ? AND trigger_key = ?')
        .get([source.id, source.key]);
      if (saved?.['event_blob'] !== source.eventBlob) return [];
      if (prior !== undefined && !moveBookingLease(t, s.space, o.id, prior, old, current.ref)) return [];
      const blob = jsonBlob(p.blobs(), event, { origin: 'untrusted', labels: source.labels ?? s.labels });
      blob.put(t);
      t.prepare('UPDATE occurrences SET event_blob = ? WHERE id = ?').run([blob.sha256, source.id]);
      p.blobs().dropRef(t, source.eventBlob);
      return [event];
    }),
  );
}

/** Does the part of a firing that is code (rules 15 to 18). */
export async function doWork(
  p: WorkParts,
  s: Stored,
  a: Automation,
  all: readonly Occurrence[],
  signal: AbortSignal,
): Promise<WorkResult> {
  const [o] = all;
  if (o === undefined) throw failed('nothing fired it', 'none');
  const prior = retryOf(o);
  const sources = p.store().readTx((r) => triggerOccurrences(r, a, all));
  const keys = sources.map((source) => source.key);
  if (keys.length === 0) return { is: 'gone' };
  const asked = await confirmed(p, s, a, keys, signal);
  if (asked === null || asked.unknown === true) return { is: 'unknown' };
  if (prior !== undefined && asked.later?.length) return { is: 'unknown' };
  if (asked.isGone) return { is: 'gone', later: asked.later ?? [] };
  const kept: ConfirmedEvent[] = [];
  for (const source of sources) {
    const { key, eventBlob } = source;
    if (eventBlob === undefined || !asked.keys.includes(key)) continue;
    const replacement = asked.as?.[key];
    const event = replacement ?? (await readJson<JsonObject>(p.blobs(), eventBlob));
    if (replacement !== undefined && isBooking(a))
      kept.push({ source, event, before: await readJson<JsonObject>(p.blobs(), eventBlob) });
    else kept.push({ source, event });
  }
  const checked = p.store().readTx((r) => {
    const current = findAutomation(r, s);
    if (current?.enabled === true && current.holds.length > 0) return null;
    return {
      still: recheck(r, s, a, asked.keys, 'start'),
      state: stateOf(r, s) as GateInput['state'],
    };
  });
  if (checked === null) return { is: 'held' };
  const { still, state } = checked;
  if (still.unknown === true) return { is: 'unknown' };
  const later = [...(asked.later ?? []), ...(still.later ?? [])];
  if (later.length === keys.length || (prior !== undefined && later.length > 0)) return { is: 'unknown' };
  if (still.isGone && !asked.events?.length) return { is: 'gone', later };
  // Keyed inputs must survive both checks. Each replacement brings only the keys it stands for.
  // A booking retry has its own key, separate from those it confirmed.
  const worked = new Set([...still.keys, ...(asked.eventKeys ?? []), ...(still.eventKeys ?? [])]);
  const now = prior === undefined ? all.filter(({ key }) => worked.has(key)) : all;
  const [first] = now;
  if (first === undefined) return { is: 'gone', later };
  signal.throwIfAborted();
  const live = kept.filter(({ source }) => still.keys.includes(source.key));
  const events = live.some((k) => k.before !== undefined)
    ? bookingEvents(p, s, o, live)
    : live.map((k) => k.event);
  // Only a keyed confirmation can release a booking lease.
  if (prior === undefined) events.push(...(asked.events ?? []), ...(still.events ?? []));
  const input: GateInput = {
    ...{ v: 1, bot: s.bot, automation: s.slug, occurrenceId: o.id, dueAt: o.dueAt, now: p.clock.now() },
    state,
    events,
    ...(prior === undefined ? {} : { retryOf: prior }),
  };
  const batch = { later, worked: now.map((x) => x.key) };
  const forJob: JobInput = {
    ...{ ...input, missed: now.length - 1, key: first.key },
    trigger: timesOf(a, a.trigger),
  };
  let found: Extract<Answer, { is: 'gate' | 'job' }>;
  const wake = p.store().readTx((r) => wakeOf(r, s, o.id));
  // Its labels stand in the row of the firing.
  if (wake !== null) return { ...{ is: 'job', result: 'nothing', isDone: true, wake }, ...batch };
  try {
    found = await answerOf(p, s, a, { input, forJob }, signal);
  } catch (error) {
    if (hasNoSandbox(error) && isOnlyCode(a)) {
      p.log().error('scheduler.no_sandbox', error, { automation: nameOf(s) });
      return { is: 'unknown', noSandbox: true };
    }
    return { is: 'failed', error, ...batch };
  }
  const labels = [asked.labels, still.labels].filter((l) => l !== undefined);
  if (labels.length === 0) return { ...found, ...batch };
  return { ...found, ...batch, labels: labels.reduce(unionLabels, found.labels ?? NONE) };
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
    if (signal.aborted) return null;
    p.log().error('scheduler.not_known', error, { automation: nameOf(s) });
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
    if (!isScript(gate) && !found.wake && found.card !== undefined) {
      return {
        ...{ is: 'job', result: 'report', card: found.card, labels: found.labels ?? FROM_OUTSIDE },
        ...checkState(found.state, OWN_STATE_BYTES),
      };
    }
    const context = [found.context, found.isAll === true ? '' : told.context]
      .filter((c) => c !== undefined && c !== '')
      .join('\n\n');
    return {
      ...{ is: 'gate', wake: found.wake },
      ...(context === '' ? {} : { context: context.slice(0, 2 * CONTEXT_CHARS) }),
      ...checkState(found.state, isScript(gate) ? undefined : OWN_STATE_BYTES),
      ...(isScript(gate) || !isKeptForRun(found.forRun) ? {} : { forRun: found.forRun }),
      // A check of ours that does not say what its words are is taken for one that has read a stranger's.
      labels: isScript(gate) ? madeFrom(gate, input) : (found.labels ?? FROM_OUTSIDE),
      ...(a.brief === true ? { sections: await askSections(p) } : {}),
    };
  }
  if (a.script !== undefined) {
    const out = scriptOutput(await runScript(p, s, a.script, forJob, signal));
    return { is: 'job', ...out, labels: madeFrom(a.script, input) };
  }
  // Its form is worked out anew at each firing, as the task may have changed since (rule 42 of L89).
  if (isOfTask(a) && formOf(a, s.bot, p.taskForm()) === 'model') return { is: 'gate', wake: true, ...told };
  const out = await timed(p, jobFor(p, a)(forJob, signal), signal);
  return { is: 'job', ...out, ...checkState(out.state) };
}

const isKeptForRun = (x: Json | undefined): x is Json =>
  x !== undefined && Buffer.byteLength(JSON.stringify(x)) <= OWN_STATE_BYTES;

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
  if (!isOfTask(a) || run === null)
    throw new XinuError('unsupported', 'a task cannot be run by the clock yet');
  return (i, signal) => run(i, a, signal);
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
  const page = await fetch(s.space, url, { bot: s.bot, slug: s.slug }, signal, READ_AGE_MS);
  if (page.status !== 'ok') throw failed('a page that it reads could not be read', 'page_unread');
  return { url, text: page.text };
}
