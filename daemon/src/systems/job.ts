import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Automation } from '../scheduler/automation.ts';
import { labelsOfAll, stateOf } from '../scheduler/occurrences.ts';
import type { JobInput, JobOutput, JobParts } from '../scheduler/registries.ts';
import type { Occurrence } from '../scheduler/rows.ts';
import { hasNoSandbox } from '../scheduler/works.ts';
import type { EngineContent, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import type { Trackers } from '../trackers/module.ts';
import { plainAddress } from '../web/address-record.ts';
import { type AskParts, type Answers, Asker, MOST_ROUNDS, readAsks } from './asks.ts';
import { EMPTY, type Ledger, bookForStep, bookOf, bookView, post } from './book.ts';
import { onDisk } from './disk.ts';
import { KeyWanted, MovedAway, StepFailed } from './failed.ts';
import type { MadeFile } from './files.ts';
import { type GatherParts, type Gathered, gather } from './gather.ts';
import { keptOf, markBook, markKept } from './kept.ts';
import type { SystemKeys } from './keys.ts';
import {
  type BookPlan,
  type Draft,
  NOTIFY,
  type Step,
  type System,
  automationSlug,
  digestOf,
  hearsOthers,
  isStart,
} from './manifest.ts';
import { type MadePage, putPage } from './page-rows.ts';
import { readPagesOf } from './pages.ts';
import type { SystemParts } from './parts.ts';
import { reachOf, readsTheirs, stillMay, wouldLeave } from './reach.ts';
import { type FormInput, type KeptRow, type StepInput, type StepResult, readResult } from './result.ts';
import {
  type StepRun,
  type Stored,
  type SystemId,
  type Version,
  findSystem,
  findVersion,
  ledgerOf,
  markOf,
  putPosted,
  putRun,
  runsWhere,
} from './rows.ts';
import { type Page, type StepRan, StepRunner } from './runner.ts';
import { cardText } from './words.ts';

export const SYSTEM_JOB = 'system';
/** A registered source that never says anything: a step by hand is started by a tap alone. */
export const BY_HAND = 'system';
/** How the key of a firing begins that only wants a page again. */
export const REDRAW = 'n:draw:';
/** Two steps of one moment look at a site once. */
const PAGE_AGE_MS = 60_000;
const AGAIN_MS = 5000;
const MOST_DONE = 50;

interface Params extends SystemId {
  step: string;
  digest: string;
}
export const paramsOf = ({ bot, slug, digest }: Stored, step: string): JsonObject => ({
  bot,
  slug,
  step,
  digest,
});
const read = (p: JsonObject): Params => {
  const text = (k: string): string => (typeof p[k] === 'string' ? p[k] : '');
  return { bot: text('bot'), slug: text('slug'), step: text('step'), digest: text('digest') };
};

const NO_MONEY = { perRunMicro: 0, perDayMicro: 0 };
/** The one automation of a step. What a file of it holds has to be this, or it does not run. */
export function automationOf(
  s: Pick<Stored, 'bot' | 'slug' | 'digest' | 'space'>,
  system: System,
  step: Step,
): Automation {
  const { trigger, judge, priority = 'normal' } = step;
  return {
    ...{ name: `${system.name}: ${step.name}`, slug: automationSlug(s.slug, step.name) },
    job: { runner: SYSTEM_JOB, params: { bot: s.bot, slug: s.slug, step: step.name, digest: s.digest } },
    trigger:
      trigger.kind === 'cron'
        ? { kind: 'cron', expr: trigger.expr, tz: trigger.tz }
        : isStart(trigger)
          ? trigger
          : {
              ...{ kind: 'event_source', source: { type: 'registered', name: BY_HAND, params: {} } },
              ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
            },
    delivery: { space: s.space, notify: NOTIFY[step.delivery] },
    ...{ tools: judge?.tools ?? [], budget: judge?.budget ?? NO_MONEY, model: 'background' },
    ...{ missed: 'run_once', priority, provenance: 'system' },
  };
}
/** What is in force of a step now. Null: nothing, or another version. */
function inForce(r: Reader, at: Params): { s: Stored; v: Version; step: Step } | null {
  const s = findSystem(r, at);
  if (s?.state !== 'on' || s.digest !== at.digest) return null;
  const v = findVersion(r, s, s.digest);
  const step = v?.draft.system.steps.find((x) => x.name === at.step);
  return v === null || step === undefined ? null : { s, v, step };
}

/** What a system has kept in the book that its version goes on with. */
export const ledgerFor = (r: Reader, id: SystemId, book: BookPlan | undefined): Ledger =>
  book === undefined ? EMPTY : ledgerOf(r, id, book);

/** What a step did, before any of it is kept. */
interface Done {
  /** How all stood that the step read. */
  mark: string;
  hasPages: boolean;
  write(t: Tx, o: Occurrence): void;
}
/** One run of a step of a draft, wherever it is asked for: at its time, or before anybody keeps it. */
export interface OneRun {
  id: string;
  occurrenceId: string;
  bot: string;
  draft: Draft;
  digest: string;
  step: Step;
  pages: readonly Page[];
  ledger: Ledger;
  state: Json;
  steps: Record<string, Json>;
  dueAt: number;
  now: number;
  missed: number;
  zone: string;
  form?: FormInput;
  redraw?: true;
  /** What it is given of the owner's own. */
  given?: Pick<Gathered, 'beside' | 'input'>;
  /** Who answers what it asks. Without it a question is refused. */
  answers?: Answers;
  /** Takes out of a page what may not be kept. */
  clean: (v: Json) => Json;
}
export interface Finished {
  r: StepResult;
  pages: MadePage[];
  files: MadeFile[];
  card: string;
  posted: ReturnType<typeof post> | null;
  log: string;
  inputSha: string;
  resultSha: string;
}
export async function runStep(runner: StepRunner, o: OneRun, signal: AbortSignal): Promise<Finished> {
  const { system } = o.draft;
  const { book } = system;
  const input: StepInput = {
    ...{ v: 1, system: system.slug, step: o.step.name, digest: o.digest, occurrenceId: o.occurrenceId },
    ...{ dueAt: o.dueAt, now: o.now, missed: o.missed, state: o.state, steps: o.steps },
    inputs: StepRunner.pagesOf(o.pages.map((p) => p.url)),
    ...(book === undefined ? {} : { book: bookForStep(book, o.ledger) }),
    ...(o.form === undefined ? {} : { form: o.form }),
    ...(o.redraw === undefined ? {} : { redraw: o.redraw }),
    ...o.given?.input,
  };
  const { ran, hasAsked } = await answered(runner, o, input, signal);
  try {
    // An empty answer of a site would pass for "nothing to tell" (rule 45).
    if (hasAsked && o.step.expects === undefined)
      throw new StepFailed(
        `${o.step.name} asks a site, so say in "expects" what a good answer has`,
        'bad_result',
      );
    const r = readResult(ran.raw, { system, step: o.step, now: o.now, files: ran.files });
    const { step, now, zone, clean } = o;
    const pages = readPagesOf(ran, r.pages ?? [], { system, step, now, zone, clean });
    const at = { occurrenceId: o.occurrenceId, digest: o.digest, now: o.now, day: dayOf(o.now, o.zone).name };
    const posted =
      book === undefined ? null : post(book, o.ledger, r, { ...at, dayOf: (ms) => dayOf(ms, o.zone).name });
    const card = cardText({
      ...{ system, step: o.step, r, lines: posted?.lines ?? [], from: o.pages.map(sourceOf) },
      ...(book === undefined || posted === null ? {} : { book: bookView(book, posted.ledger, o.digest) }),
    });
    return {
      ...{ r, pages, card, posted, files: ran.files },
      ...{ log: ran.log, inputSha: ran.inputSha, resultSha: ran.resultSha },
    };
  } catch (e) {
    // What it printed helps whoever repairs it.
    if (e instanceof StepFailed && e.log === '') throw new StepFailed(e.message, e.reason, ran.log);
    throw e;
  }
}
/** Starts the step again with the answers to what it asked, until it asks for nothing more. */
async function answered(
  runner: StepRunner,
  o: OneRun,
  input: StepInput,
  signal: AbortSignal,
): Promise<{ ran: StepRan; hasAsked: boolean }> {
  const { answers } = o;
  const own = { id: o.id, draft: o.draft, step: o.step, input, pages: o.pages };
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    const beside = { ...o.given?.beside, ...answers?.beside() };
    const ran = await runner.step({ ...own, beside }, signal);
    if (ran.asks === undefined) return { ran, hasAsked: round > 0 };
    if (answers === undefined) throw new StepFailed('it has no "uses", so it asks no site', 'refused_ask');
    await answers.answer(readAsks(ran.asks), signal);
  }
  throw new StepFailed(
    `after ${MOST_ROUNDS} answers it still asks for more. Ask all that does not hang on another answer at once`,
    'refused_ask',
  );
}
/** The report first, and then each file by itself. A report of files alone needs no card that says nothing. */
export function cardsOf({ r, card, files }: Pick<Finished, 'r' | 'card' | 'files'>): EngineContent[] {
  if (r.result !== 'report') return [];
  const isSaid = r.text !== undefined || r.table !== undefined || r.because !== undefined;
  return [
    ...(isSaid ? [{ kind: 'text' as const, body: { markdown: card } }] : []),
    ...files.map((f) => ({ kind: 'file' as const, body: { blob: f.sha256, name: f.name } })),
  ];
}
/** In the transaction of their cards. */
export function putFiles(
  t: Tx,
  blobs: Pick<ReturnType<SystemParts['blobs']>, 'putIn'>,
  { r, files }: Pick<Finished, 'r' | 'files'>,
  labels: Labels,
): void {
  if (r.result !== 'report') return;
  const origin = labels.untrusted ? 'untrusted' : 'agent';
  for (const { bytes, mediaType } of files) blobs.putIn(t, bytes, { mediaType, origin, labels });
}

/** What somebody else has given a step may stand in all that it says. */
export const labelsOf = (v: Pick<Version, 'labels' | 'draft'>): Labels =>
  unionLabels(v.labels, { ...NONE, untrusted: hearsOthers(v.draft.system) });

interface RowsFrom extends SystemId {
  space: string;
  step: string;
  digest: string;
  resultSha: string;
  labels: Labels;
  now: number;
}
type RowWriter = Pick<Trackers, 'writeRecord' | 'requireWriter' | 'newChange'>;
/**
 * The rows that are for a tracker, by its one way to write them: with what they were made from, and never as if the owner
 * had checked them (rule 15).
 */
export function putRows(t: Tx, trackers: RowWriter | null, rows: readonly KeptRow[], o: RowsFrom): void {
  const wanted = rows.flatMap((x) => (x.tracker === undefined ? [] : [{ ...x, tracker: x.tracker }]));
  if (wanted.length === 0) return;
  if (trackers === null) throw new XinuError('unsupported', 'the trackers are not here now');
  const { bot, space, labels } = o;
  const changeId = trackers.newChange();
  for (const { tracker: collection, key, values } of wanted) {
    const [field = 'key', ...more] = trackers.requireWriter(t, { space, collection, bot });
    // A row of a tracker with several names says all but the first of them among its values.
    const names = Object.fromEntries(more.flatMap((k) => (k in values ? [[k, values[k] ?? null]] : [])));
    trackers.writeRecord(t, {
      ...{ space, collection, key: { [field]: key, ...names }, values, labels, changeId },
      origin: labels.untrusted ? 'untrusted' : 'agent',
      evidence: [
        {
          ...{ kind: 'file', ref: `system:${bot}/${o.slug}/${o.step}@${o.digest.slice(0, 16)}` },
          ...{ digest: o.resultSha, observedAt: o.now },
        },
      ],
    });
  }
}
class OnlyTried extends Error {}
/** Whether the trackers would take these rows. Nothing of it stays. */
export function tryRows(
  store: Pick<Store, 'tx'>,
  trackers: RowWriter | null,
  rows: readonly KeptRow[],
  o: RowsFrom,
): void {
  try {
    store.tx((t) => {
      putRows(t, trackers, rows, o);
      throw new OnlyTried();
    });
  } catch (e) {
    if (e instanceof OnlyTried) return;
    if (e instanceof XinuError)
      throw new StepFailed(`a tracker does not take its rows: ${e.message}`, 'access');
    throw e;
  }
}

interface JobNeeds {
  p: SystemParts;
  runner: () => StepRunner;
  fetchPage: () => FetchPage | null;
  /** Its files are not the ones that were checked. */
  changed: (t: Tx, id: SystemId) => void;
  /** A run of it is over, well or not. */
  ran: (t: Tx, id: SystemId) => void;
  /** A page of it sends on to another site. */
  moved: (t: Tx, id: SystemId, e: MovedAway) => void;
  /** What a step reads and writes beside its pages. */
  gather: Omit<GatherParts, 'store' | 'blobs' | 'trackers'>;
  trackers: () => Trackers | null;
  http: AskParts['http'];
  redactor: AskParts['redactor'];
  keys: Pick<SystemKeys, 'get' | 'askAgain'>;
  /** Starts another step of it, once for this key. */
  start: (t: Tx, s: Stored, step: string, key: string, labels: Labels) => void;
}

/** The job of every step: pages in, code in the sandbox, and all that came of it in the one transaction of its card. */
export class StepJob {
  readonly #o: JobNeeds;
  /** What has run and waits for that transaction, by the occurrence. A crash loses it, and the step runs again. */
  readonly #done = new Map<string, Done>();

  constructor(o: JobNeeds) {
    this.#o = o;
  }

  readonly parts: JobParts = {
    onlyCode: true,
    made: (r, params) => {
      const now = inForce(r, read(params));
      return now === null ? null : automationOf(now.s, now.v.draft.system, now.step);
    },
    describe: (params) => {
      const { slug, step } = read(params);
      return [{ text: 'Runs the step ' }, { name: step }, { text: ' of the system ' }, { name: slug }];
    },
    before: (t, o, params) => {
      const done = this.#done.get(o.id);
      const now = inForce(t, read(params));
      if (now === null) return 'skip';
      // Another step of it has posted or drawn something meanwhile, so this one looks again.
      if (done === undefined || done.mark !== standOf(t, now.s, now.v.draft.system))
        return { moveTo: this.#o.p.clock.now() + AGAIN_MS };
      try {
        t.savepoint(() => done.write(t, o));
      } catch (e) {
        // A tracker is another one than when its rows were tried. The next look says what does not fit.
        if (!(e instanceof XinuError || e instanceof StepFailed)) throw e;
        this.#done.delete(o.id);
        return { moveTo: this.#o.p.clock.now() + AGAIN_MS };
      }
      return 'fire';
    },
    ended: (t, o, params) => {
      this.#done.delete(o.id);
      const at = read(params);
      this.#o.ran(t, at);
      const now = inForce(t, at);
      if (now === null || o.key.startsWith(REDRAW)) return;
      for (const { name, trigger: x } of now.v.draft.system.steps)
        if (x.kind === 'job' && 'step' in x && x.step === at.step)
          this.#o.start(t, now.s, name, `job:${o.id}`, labelsOfAll([o], labelsOf(now.v)));
    },
    failed: (t, params) => this.#o.ran(t, read(params)),
  };

  readonly run = async (i: JobInput, params: JsonObject, signal: AbortSignal): Promise<JobOutput> => {
    const { p } = this.#o;
    const at = read(params);
    const store = p.store();
    const found = store.readTx((r) => {
      const now = inForce(r, at);
      if (now === null) return null;
      const others = now.v.draft.system.steps.filter((x) => x.name !== at.step);
      const saved = others.map((x): [string, Json] => [
        x.name,
        stateOf(r, { bot: at.bot, slug: automationSlug(at.slug, x.name) }) as Json,
      ]);
      const { system } = now.v.draft;
      return {
        ...{ ...now, ledger: ledgerFor(r, now.s, system.book), steps: Object.fromEntries(saved) },
        ...{ zone: ownerZone(r), hasPages: system.pages !== undefined, mark: standOf(r, now.s, system) },
        kept: keptOf(r, now.s),
      };
    });
    if (found === null) throw notInForce();
    const { s, v, step, ledger, steps, zone, mark, hasPages, kept } = found;
    const form = formOf(i.events);
    // Whoever starts it while it waits wants all of it.
    const isRedraw = i.key.startsWith(REDRAW) && i.missed === 0 && form === undefined;
    // What its steps have saved and the book are given to it, whatever this version reads.
    let labels = unionLabels(labelsOf(v), kept.labels);
    const row = {
      ...{ occurrenceId: i.occurrenceId, bot: s.bot, slug: s.slug, space: s.space, step: step.name },
      ...{ digest: s.digest, dueAt: i.dueAt },
    };
    try {
      const draft = onDisk(p.root, s);
      if (draft === null || digestOf(draft) !== s.digest) {
        store.tx((t) => this.#o.changed(t, s));
        throw new StepFailed('its files are not the ones that were checked', 'digest');
      }
      const may = (): void => store.readTx((r) => requireRight(r, at));
      may();
      const pages = await readPages(this.#o.fetchPage(), s.space, draft.system.inputs, signal);
      const given = await gather(
        { ...this.#o.gather, store: () => store, blobs: () => p.blobs(), trackers: this.#o.trackers },
        { ...{ bot: s.bot, slug: s.slug, space: s.space }, system: draft.system, step, events: i.events },
        signal,
      ).catch((e: unknown) => {
        if (signal.aborted || !(e instanceof XinuError) || e instanceof StepFailed) throw e;
        throw new StepFailed(`something that it reads of yours is not open to it: ${e.message}`, 'access');
      });
      labels = unionLabels(labels, given.labels);
      const { uses = [] } = draft.system;
      const answers = new Asker(
        {
          ...{ http: this.#o.http, redactor: this.#o.redactor },
          key: (use) => this.#o.keys.get(s, use),
        },
        { uses, may },
      );
      const done = await runStep(
        this.#o.runner(),
        {
          ...{ id: i.occurrenceId, occurrenceId: i.occurrenceId, bot: s.bot, draft, digest: s.digest, step },
          ...{ pages, ledger, steps, zone, state: i.state, dueAt: i.dueAt, now: i.now, missed: i.missed },
          ...{ clean: cleaner(p), given },
          ...(uses.length === 0 ? {} : { answers }),
          ...(form === undefined ? {} : { form }),
          ...(isRedraw ? { redraw: true } : {}),
        },
        signal,
      );
      const { r, posted, pages: drawn, log, inputSha, resultSha } = done;
      const { asOf, because, rows = [], wake } = r;
      const { judge } = step;
      const putPages = (t: Tx, occurrenceId: string): void => {
        const { bot, slug, space, digest } = s;
        const of = { ...{ bot, slug, space, digest, labels, occurrenceId }, createdAt: p.clock.now() };
        for (const page of drawn)
          putPage(t, p.blobs(), page, { ...of, ...(asOf === undefined ? {} : { asOf }) });
      };
      if (isRedraw) {
        this.#keep(i.occurrenceId, { mark, hasPages, write: (t, o) => putPages(t, o.id) });
        return { result: 'nothing', labels };
      }
      const from = { ...row, resultSha, labels, now: i.now };
      if (rows.some((x) => x.tracker !== undefined)) tryRows(store, this.#o.trackers(), rows, from);
      const trackers = this.#o.trackers;
      this.#keep(i.occurrenceId, {
        ...{ mark, hasPages },
        write(t, o) {
          // Between its end and this the owner may have closed what it reads or writes.
          requireRight(t, at);
          const run: StepRun = {
            ...{ ...row, occurrenceId: o.id, result: r.result, createdAt: p.clock.now(), labels },
            ...{ log, inputSha, resultSha },
            ...(asOf === undefined ? {} : { asOf }),
            ...(because === undefined ? {} : { because }),
            ...(r.rows === undefined ? {} : { rows }),
          };
          putRun(t, run);
          putRows(t, trackers(), rows, from);
          putFiles(t, p.blobs(), done, labels);
          const { book } = v.draft.system;
          const isTheirs = readsTheirs(reachOf(v.draft)) || kept.isTheirs;
          if (posted !== null && book !== undefined && posted.orders.length + posted.entries.length > 0) {
            putPosted(t, s, book, posted, p.clock.now());
            markBook(t, s, bookOf(book), { labels, isTheirs }, p.clock.now());
          }
          // The scheduler saves the state in this same transaction.
          if (r.state !== undefined) markKept(t, s, step.name, { labels, isTheirs }, p.clock.now());
          putPages(t, o.id);
        },
      });
      return {
        ...{ result: r.result, labels },
        ...(r.result === 'report' ? { cards: cardsOf(done) } : {}),
        ...(r.state === undefined ? {} : { state: r.state }),
        ...(wake === undefined || judge === undefined
          ? {}
          : { wake: { context: wake.context, task: judge.prompt } }),
      };
    } catch (e) {
      // Its page is drawn again by its next run. Until then the view says that this version has not drawn it.
      if (isRedraw && !signal.aborted && e instanceof StepFailed) {
        p.log().info('systems.redraw', { system: `${s.bot}/${s.slug}`, reason: e.reason });
        this.#keep(i.occurrenceId, { mark, hasPages, write: () => undefined });
        return { result: 'nothing', labels };
      }
      // One that was stopped with the daemon has not failed, and neither has one without a sandbox: it runs again.
      if (!signal.aborted && !hasNoSandbox(e)) {
        const reason = e instanceof StepFailed ? e.reason : 'error';
        const log = e instanceof StepFailed && e.log !== '' ? { log: e.log } : {};
        store.tx((t) => {
          // What was purged while it worked is gone, and nothing of what it had read comes back.
          if (findSystem(t, s) === null || findVersion(t, s, s.digest) === null) return;
          if (e instanceof MovedAway) this.#o.moved(t, s, e);
          if (e instanceof KeyWanted) this.#o.keys.askAgain(t, s, v.draft, e.use);
          putRun(t, { ...row, labels, result: 'failed', reason, ...log, createdAt: p.clock.now() });
        });
      }
      throw e;
    }
  };
  #keep(id: string, done: Done): void {
    this.#done.delete(id);
    this.#done.set(id, done);
    for (const old of [...this.#done.keys()].slice(0, -MOST_DONE)) this.#done.delete(old);
  }
}

const notInForce = (): StepFailed => new StepFailed('it is not in force', 'not_in_force');
/** Before it reads or asks for anything, and before anything of it is kept: whether it may do so now (rule 21). */
function requireRight(r: Reader, at: Params): void {
  const now = inForce(r, at);
  if (now === null) throw notInForce();
  if (!stillMay(r, now.s, now.v.draft) || wouldLeave(r, now.v))
    throw new StepFailed('what it reads or writes is not open to it now', 'access');
}

/** Says whether another run of it has changed something that a step reads. */
const standOf = (r: Reader, s: SystemId, { book, pages }: System): string => {
  const [last] =
    pages === undefined
      ? []
      : runsWhere(r, "bot = ? AND slug = ? AND result <> 'failed'", [s.bot, s.slug], 1);
  return `${markOf(ledgerFor(r, s, book))} ${last?.occurrenceId ?? ''}`;
};
export const cleaner =
  (p: Pick<SystemParts, 'redactor'>) =>
  (v: Json): Json =>
    p.redactor().redactJson(v, 'store', null).value;

const FORM = 'form';
export const formEvent = (form: FormInput): JsonObject => ({ type: FORM, form: { ...form } });
function formOf(events: readonly JsonObject[]): FormInput | undefined {
  const event = events.find((e) => e['type'] === FORM);
  return event?.['form'] as unknown as FormInput | undefined;
}

/** A longer page is not read in part: a step would find nothing in it, and say so. */
export const MOST_PAGE_CHARS = 1_000_000;
/** Where a page was read, for the card. One that has moved within its site is named in full. */
const sourceOf = ({ url, readAt = url }: Page): string => {
  const { hostname, pathname } = new URL(readAt);
  return plainAddress(url)?.href === plainAddress(readAt)?.href ? hostname : `${hostname}${pathname}`;
};

/**
 * The pages of a system, read whole and in one way, at the time of a step and when a draft is tried: these very addresses,
 * which its owner gave or signed. A page that has moved to another site is another address, so nothing of it is used.
 */
export async function readPages(
  fetch: FetchPage | null,
  space: string,
  urls: readonly string[],
  signal: AbortSignal,
): Promise<Page[]> {
  if (urls.length === 0) return [];
  if (fetch === null) throw new StepFailed('no page can be read now', 'web_off');
  return Promise.all(
    urls.map(async (url) => {
      const page = await fetch(space, url, 'owner', signal, PAGE_AGE_MS, { whole: true, sameHost: true });
      if (page.status === 'error' && page.sentTo !== undefined) throw new MovedAway(url, page.sentTo);
      if (page.status !== 'ok') {
        const why = page.status === 'error' ? page.error.code : page.reason;
        throw new StepFailed(`${new URL(url).hostname} could not be read (${why})`, 'page_unread');
      }
      const { text, finalUrl } = page;
      if (text.length > MOST_PAGE_CHARS)
        throw new StepFailed(
          `the page ${url} is longer than ${MOST_PAGE_CHARS.toLocaleString('en-US')} characters. Look for one that gives less at a time`,
          'page_long',
        );
      return { url, text, readAt: finalUrl };
    }),
  );
}
