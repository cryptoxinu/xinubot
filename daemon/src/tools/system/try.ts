import type { Json, JsonObject, Labels } from '@xinu/proto';
import { audienceOfRun } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { Quoted, XinuError } from '../../errors.ts';
import { names, toolsOf } from '../../policy/settings.ts';
import type { Policy } from '../../policy/types.ts';
import { readAutomation } from '../../scheduler/automation.ts';
import { stateOf } from '../../scheduler/occurrences.ts';
import { triggerOf } from '../../scheduler/registries.ts';
import type { Given } from '../../scheduler/rows.ts';
import { unionLabels } from '../../store/tx.ts';
import type { Tx } from '../../store/index.ts';
import { EMPTY } from '../../systems/book.ts';
import { StepFailed } from '../../systems/failed.ts';
import { type GatherParts, type Gathered, gather } from '../../systems/gather.ts';
import {
  type Finished,
  type OneRun,
  automationOf,
  cardsOf,
  cleaner,
  labelsOf,
  ledgerFor,
  putFiles,
  readPages,
  runStep,
  tryRows,
} from '../../systems/job.ts';
import { keptOf } from '../../systems/kept.ts';
import {
  type Draft,
  PACKAGES,
  type Step,
  type System,
  automationSlug,
  digestOf,
  isStart,
  readDraft,
  readSystem,
  testsOf,
} from '../../systems/manifest.ts';
import { answersTo, pinnedIn, resolvePackages } from '../../systems/packages.ts';
import { putPage } from '../../systems/page-rows.ts';
import type { PageViews } from '../../systems/page-views.ts';
import { accessOf, reachOf } from '../../systems/reach.ts';
import { type FormInput, forecastIn } from '../../systems/result.ts';
import {
  type SystemId,
  type Version,
  findSystem,
  findVersion,
  putVersion,
  versionsOf,
} from '../../systems/rows.ts';
import type { StepRunner } from '../../systems/runner.ts';
import { signedBefore } from '../../systems/signed.ts';
import type { Systems } from '../../systems/systems.ts';
import type { Trackers } from '../../trackers/module.ts';
import { changeWords, plain, planWords } from '../../systems/words.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { Robots } from '../../web/robots.ts';
import { facts as said } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { PackageFetcher } from '../packages/fetcher.ts';
import { recordedPages } from '../schedule/recorded.ts';
import { type FetchPage, PAGE_CHARS } from '../web/fetch-tool.ts';
import type { LabelStore, ToolContext, ToolResult } from '../types.ts';
import { offerKeep, rememberTried } from './notices.ts';
import { givenFor, objectIn, recordedGiven } from './recorded.ts';

export interface TryParts {
  systems: Systems;
  runner: StepRunner;
  labels: () => Pick<LabelStore, 'read'>;
  addresses: () => AddressRecord | null;
  policy: () => Pick<Policy, 'evaluate' | 'refusalText'>;
  robots: () => Robots | null;
  fetchPage: () => FetchPage | null;
  views: PageViews;
  gather: Omit<GatherParts, 'store' | 'blobs' | 'trackers'>;
  trackers: () => Trackers | null;
  packages: () => Pick<PackageFetcher, 'resolve'> | null;
}
export interface TryArgs {
  manifest: JsonObject;
  files: Record<string, string>;
  step?: string;
  state?: Json;
  /** With a step that a form starts: what the owner might type. */
  form?: { values: JsonObject; row?: string };
  says?: string;
}
const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
/** What a step printed is for the bot alone, and no more of it than helps. */
const LOG_SHOWN = 1500;

/**
 * A trial that came to nothing. What the code said as it failed is text from outside, for it may be a line of a page, and
 * so is whatever is made of it here. `given`: of what the code was given, which can stand in that text as well as in a
 * result. A trial only writes at its end, so it is known that nothing was done.
 */
export function failedTry(
  p: Pick<TryParts, 'labels'>,
  e: StepFailed,
  ctx: ToolContext,
  given: Labels = NONE,
): ToolResult {
  const { labels } = p.labels().read(ctx.threadId);
  const failed = {
    ...{ status: 'it failed, and nothing was kept', reason: e.reason, why: e.message },
    ...(e.log === '' ? {} : printed(e.log)),
  };
  return {
    ...{ origin: 'untrusted', labels: { ...unionLabels(labels, given), untrusted: true } },
    ...{ content: said(failed), isError: true, applied: false },
  };
}
const printed = (log: string): JsonObject => ({
  printed: log.slice(-LOG_SHOWN),
  ...(log.length > LOG_SHOWN ? { cut: `of what it printed you see the last ${LOG_SHOWN} characters` } : {}),
});

/** Checks a draft, runs it on what this run has read, and keeps it by its digest. Nothing starts by it. */
export async function tryDraft(p: TryParts, args: TryArgs, ctx: ToolContext): Promise<ToolResult> {
  const theirs: { labels: Labels } = { labels: NONE };
  try {
    return await tried(p, args, ctx, theirs);
  } catch (e) {
    const { labels } = theirs;
    if (e instanceof StepFailed) return failedTry(p, e, ctx, labels);
    // A refusal can name what the code has written, as the path of a question that it asked.
    if (e instanceof XinuError && (labels.private || labels.untrusted))
      throw new Quoted(e, { ...labels, untrusted: true });
    throw e;
  }
}
/** `theirs`: of all that its code was given so far, also when it does not come to its end. */
async function tried(
  p: TryParts,
  args: TryArgs,
  ctx: ToolContext,
  theirs: { labels: Labels },
): Promise<ToolResult> {
  const { systems } = p;
  const { clock, store } = systems.p;
  const wanted = readSystem({
    ...{ space: ctx.space, runtime: { language: 'js' }, inputs: [] },
    ...args.manifest,
  });
  if (wanted.space !== ctx.space)
    refuse(`from here it can only work in the space ${ctx.space}`, 'manifest.space');
  const draft = readDraft(wanted, await withPackages(p, wanted, args.files, ctx));
  const { system } = draft;
  const digest = digestOf(draft);
  const id = { bot: ctx.bot, slug: system.slug };
  const only = system.steps.filter((x) => args.step === undefined || x.name === args.step);
  if (only.length === 0) refuse('there is no such step', 'step');
  const { labels } = p.labels().read(ctx.threadId);
  const now = store().readTx((r) => {
    systems.requireName(r, id, ctx.space, audienceOfRun(r, ctx.runId));
    const s = findSystem(r, id);
    for (const step of system.steps) {
      const a = readAutomation(automationOf({ ...id, digest, space: ctx.space }, system, step));
      // What cannot be watched here is refused before the owner is asked for it.
      if (isStart(step.trigger))
        triggerOf(step.trigger.kind).check(step.trigger, { bot: ctx.bot, slug: a.slug }, { r, a });
    }
    systems.requireInside(r, { ...id, space: ctx.space, draft });
    requireTools(r, ctx.bot, draft);
    for (const collection of system.writes?.trackers ?? [])
      p.trackers()?.requireWriter(r, { space: ctx.space, collection, bot: ctx.bot });
    return {
      mayRun: mayRunPackages(r, id, draft, clock.now()),
      zone: ownerZone(r),
      kept: keptOf(r, id).labels,
      // A later version goes on from what the one before it has kept.
      ledger: ledgerFor(r, id, system.book),
      states: new Map(
        system.steps.map((x): [string, Json] => [
          x.name,
          s === null ? null : (stateOf(r, { bot: ctx.bot, slug: automationSlug(s.slug, x.name) }) as Json),
        ]),
      ),
    };
  });
  const given = await givenTo(p, system.inputs, ctx);
  const seen = new Set((await recordedPages(store(), ctx.blobs, ctx.runId)).map((x) => x.url));
  const known = store().readTx((r) => inForceOf(r, id));
  for (const url of system.inputs)
    if (!seen.has(url) && !known.includes(url))
      refuse(`read ${url} with web_fetch first: only what this task has read is tried`, 'manifest.inputs');
  if (!now.mayRun) return keepUntried(p, { ...id, draft, digest, given, labels }, args, ctx);
  // What a model is shown of a page is cut. The step gets what it will get by the clock: all of it, read in the same way.
  const pages = await readPages(p.fetchPage(), ctx.space, system.inputs, ctx.signal);
  const at = clock.now();
  const base = {
    ...{ bot: ctx.bot, draft, digest, zone: now.zone, dueAt: at, now: at, missed: 0 },
    clean: cleaner(systems.p),
  };
  const isWhole = args.step === undefined;
  const tests = isWhole ? await prove(p, base, ctx) : 0;
  theirs.labels = now.kept;
  let { ledger } = now;
  const { states } = now;
  if (args.state !== undefined && args.step !== undefined) states.set(args.step, args.state);
  const ran: { step: Step; f: Finished }[] = [];
  for (const [i, step] of only.entries()) {
    const beside = await givenIn(p, draft, step, ctx);
    theirs.labels = unionLabels(theirs.labels, beside.labels);
    const f = await runStep(
      p.runner,
      {
        ...{ ...base, step, id: `try_${ctx.stepId}-${i}`, occurrenceId: `try_${step.name}`, pages, ledger },
        ...{ state: states.get(step.name) ?? null, steps: others(states, step) },
        ...{ ...formFor(step, args, at), given: beside, answers: beside.answers },
      },
      ctx.signal,
    );
    if (f.r.rows?.some((x) => x.tracker !== undefined) === true)
      tryRows(store(), p.trackers(), f.r.rows, {
        ...{ ...id, space: ctx.space, step: step.name, digest, resultSha: f.resultSha, now: at },
        labels: { ...labels, untrusted: true },
      });
    if (f.r.state !== undefined) states.set(step.name, f.r.state);
    ledger = f.posted?.ledger ?? ledger;
    ran.push({ step, f });
  }
  if (isWhole) requirePages(system, ran);
  const results = ran.map(({ step, f }) => ({
    ...{ step: step.name, result: f.r.result },
    ...(f.pages.length === 0 ? {} : { pages: f.pages.map((x) => x.page) }),
    ...(f.r.result === 'report' ? { card: f.card } : {}),
    ...(f.files.length === 0 ? {} : { files: f.files.map((x) => x.name) }),
    // The bot is told what it would be asked, and is not asked now.
    ...(f.r.wake === undefined ? {} : { wake: f.r.wake.context }),
    ...(f.log === '' ? {} : printed(f.log)),
  }));
  const long = pages.filter((x) => x.text.length > PAGE_CHARS);
  const read: JsonObject =
    long.length === 0
      ? {}
      : {
          longPages: long.map((x) => ({ url: x.url, characters: x.text.length })),
          about: `web_fetch shows you ${PAGE_CHARS} characters of a page. The steps have read all of these`,
        };
  const version: Version = {
    ...{ ...id, space: ctx.space, digest, version: null, draft, given, labels: { ...labels } },
    ...{ threadId: ctx.threadId, runId: ctx.runId, createdAt: at },
  };
  const all = unionLabels(unionLabels(labelsOf(version), theirs.labels), { ...labels, untrusted: true });
  if (!isWhole)
    return {
      origin: 'untrusted',
      labels: all,
      content: said({ status: 'tried, and not kept', digest, ...read, steps: results }),
    };
  return ctx.commit((t) => {
    systems.requireName(t, id, ctx.space, audienceOfRun(t, ctx.runId));
    putVersion(t, version);
    rememberTried(t, clock, id, ctx.threadId, digest);
    // The same draft may be there already, by another talk and with what that one was given.
    const kept = findVersion(t, id, digest) ?? version;
    const isRunning = findSystem(t, id);
    const isInForce = isRunning?.digest === digest && isRunning.state === 'on';
    if (!isInForce) {
      for (const { f } of ran)
        for (const page of f.pages)
          putPage(t, systems.p.blobs(), page, {
            ...{ ...id, space: ctx.space, digest, labels: all, createdAt: at },
            ...(f.r.asOf === undefined ? {} : { asOf: f.r.asOf }),
          });
      p.views.show(t, version, { threadId: ctx.threadId, runId: ctx.runId });
    }
    for (const { f } of ran)
      // What a page shows is not said once more under it.
      if (f.pages.length === 0) {
        putFiles(t, systems.p.blobs(), f, all);
        for (const card of cardsOf(f))
          t.putCard({
            ...{ threadId: ctx.threadId, runId: ctx.runId, createdBy: 'engine', labels: all },
            ...card,
          });
      }
    const right = systems.rightOf(t, kept);
    const running = isRunning === null ? null : findVersion(t, id, isRunning.digest);
    const changes = running === null ? [] : changeWords(t, running.draft, draft);
    if (right !== null && !isInForce)
      offerKeep(t, clock, {
        ...{ id, digest, ctx, labels: all },
        text: [
          saying(
            t,
            args.says,
            draft,
            ran.map((x) => x.f),
          ),
          ...(changes.length === 0 ? [] : [`What changes: ${changes.join('. ')}.`]),
        ].join('\n'),
      });
    return {
      ...{ origin: 'untrusted', labels: all },
      content: said({
        ...{
          status: isInForce ? 'this version runs already' : 'kept as a draft. Nothing runs yet',
          digest,
          tests,
        },
        next: isInForce
          ? 'Nothing is left to do.'
          : right === null
            ? 'Call propose: the owner signs one sheet with all that it reaches.'
            : 'The owner sees the result with the button Keep. When they asked for it to run by itself, call propose now: it asks nothing.',
        ...read,
        steps: results,
      }),
    };
  });
}
type Base = Pick<OneRun, 'bot' | 'draft' | 'digest' | 'zone' | 'dueAt' | 'now' | 'missed' | 'clean'>;
/** Its tests and its recorded runs, which need no page and nobody. How many tests there were. */
async function prove(p: TryParts, base: Base, ctx: ToolContext): Promise<number> {
  const { draft } = base;
  const tests = await runTests(p, draft, ctx);
  for (const step of draft.system.steps) await tryRecorded(p, { ...base, step }, ctx);
  return tests;
}
/** After the signature: the code of others runs for the first time now, and it has to hold before anything begins. */
export async function proveSigned(p: TryParts, v: Version, ctx: ToolContext): Promise<number> {
  const { clock, store } = p.systems.p;
  const [at, zone] = [clock.now(), store().readTx(ownerZone)];
  const base = {
    ...{ bot: v.bot, draft: v.draft, digest: v.digest, zone, dueAt: at, now: at, missed: 0 },
    clean: cleaner(p.systems.p),
  };
  return prove(p, base, ctx);
}

/** With the list that code writes for the packages. What a bot gives under that name is its own idea, and is left out. */
async function withPackages(
  p: TryParts,
  { slug, runtime }: System,
  given: Record<string, string>,
  ctx: ToolContext,
): Promise<Record<string, string>> {
  const files = Object.fromEntries(Object.entries(given).filter(([path]) => path !== PACKAGES));
  const wishes = runtime.packages ?? [];
  if (wishes.length === 0) return files;
  // The same wish keeps its files, so that a repair of the code asks for no other signature.
  const known = p.systems.p
    .store()
    .readTx((r) => versionsOf(r, { bot: ctx.bot, slug }))
    .toReversed()
    .find((v) => answersTo(v.draft.files[PACKAGES], wishes))?.draft.files[PACKAGES];
  const pinned =
    known ?? (await resolvePackages(p.packages(), wishes, { signal: ctx.signal, runId: ctx.runId }));
  return { ...files, [PACKAGES]: pinned };
}
/** Code of others runs once the owner has signed for these very files, and not before (rule 3). */
function mayRunPackages(r: Reader, id: SystemId, draft: Draft, now: number): boolean {
  const { packages } = reachOf(draft);
  if (packages === undefined) return true;
  const s = findSystem(r, id);
  const signed = [s?.state === 'removed' ? undefined : s?.authority, signedBefore(r, id, now)];
  return signed.some((x) => x?.by === 'signed' && x.reach?.packages === packages);
}
/** A system reads and writes with no tool that its bot does not have. */
function requireTools(r: Reader, bot: string, draft: Draft): void {
  const own = toolsOf(r, bot);
  const reach = reachOf(draft);
  const judged = reach.judges
    .flatMap(({ tools }) => tools)
    .map((x) => (x.startsWith('mcp:') ? [x] : x.split('.', 2)));
  for (const [tool = '', operation = '*'] of [...accessOf(reach), ...judged])
    if (own !== null && !names(own, tool, operation))
      refuse(`this bot does not have ${tool}.${operation}, so its system cannot either`, 'manifest');
}
/** What a step is given in a trial: of the owner's own as it is now, and all else as the bot wrote it down. */
async function givenIn(
  p: TryParts,
  draft: Draft,
  step: Step,
  ctx: ToolContext,
): Promise<Gathered & Required<Pick<OneRun, 'answers'>>> {
  const { system } = draft;
  const { store, blobs } = p.systems.p;
  const recorded = givenFor(draft, step);
  const live = await gather(
    { ...p.gather, store, blobs, trackers: p.trackers },
    { ...{ bot: ctx.bot, slug: system.slug, space: ctx.space }, system, step, events: [] },
    ctx.signal,
  );
  return {
    beside: { ...live.beside, ...recorded.given.beside },
    input: { ...live.input, ...recorded.given.input },
    labels: live.labels,
    answers: recorded.answers,
  };
}

/** Kept, with none of it run: its tests need code that the owner has not signed for. */
function keepUntried(
  p: TryParts,
  o: SystemId & Pick<Version, 'draft' | 'digest' | 'given' | 'labels'>,
  { step }: TryArgs,
  ctx: ToolContext,
): ToolResult {
  const { systems } = p;
  const { clock } = systems.p;
  if (step !== undefined)
    refuse('its packages run once the owner has signed for them: call try without "step"', 'step');
  if (testsOf(o.draft).length === 0)
    refuse('a system has tests: tests/<name>.test.mjs, with node:test', 'files');
  const version: Version = {
    ...{ ...o, labels: { ...o.labels }, space: ctx.space, version: null },
    ...{ threadId: ctx.threadId, runId: ctx.runId, createdAt: clock.now() },
  };
  return ctx.commit((t) => {
    systems.requireName(t, o, ctx.space, audienceOfRun(t, ctx.runId));
    putVersion(t, version);
    rememberTried(t, clock, o, ctx.threadId, o.digest);
    return {
      ...{ origin: 'untrusted', labels: unionLabels(o.labels, { ...NONE, untrusted: true }) },
      content: said({
        ...{ status: 'kept as a draft. None of it has run yet', digest: o.digest },
        packages: pinnedIn(o.draft.files[PACKAGES]).map((x) => `${x.name}@${x.version}`),
        next: 'Call propose: the owner signs one sheet that names these packages. Then Xinu Bot brings them and runs the tests, and it begins when they hold.',
      }),
    };
  });
}

/** An app would open on nothing. */
function requirePages({ pages = [] }: System, ran: readonly { step: Step; f: Finished }[]): void {
  for (const { name, step } of pages)
    if (ran.find((x) => x.step.name === step)?.f.pages.some((x) => x.page === name) !== true)
      throw new StepFailed(`${step} wrote no out/pages/${name}.json, and it draws this page`, 'bad_page');
}
function formFor({ name, trigger }: Step, { form, step }: TryArgs, at: number): { form?: FormInput } {
  if (form === undefined) return {};
  if (step !== name || trigger.kind === 'cron') return refuse('a form goes with its "step"', 'form');
  const { values, row } = form;
  const id = trigger.kind === 'form' ? trigger.form : 'tap';
  return { form: { id, values, at, ...(row === undefined ? {} : { row }) } };
}
const others = (states: ReadonlyMap<string, Json>, step: Step): Record<string, Json> =>
  Object.fromEntries([...states].filter(([name]) => name !== step.name));

/**
 * What the version in force reads by the clock. A bot that makes it better or repairs it is given those pages too: in a
 * chat that has read something from outside it cannot open an address that it found itself.
 */
function inForceOf(r: Reader, id: SystemId): readonly string[] {
  const s = findSystem(r, id);
  if (s?.state !== 'on' && s?.state !== 'paused') return [];
  return findVersion(r, s, s.digest)?.draft.system.inputs ?? [];
}

async function runTests(p: TryParts, draft: Draft, ctx: ToolContext): Promise<number> {
  const files = testsOf(draft);
  if (files.length === 0) refuse('a system has tests: tests/<name>.test.mjs, with node:test', 'files');
  const n = await p.runner.tests({ id: `try_${ctx.stepId}-tests`, draft, files }, ctx.signal);
  return n > 0 ? n : refuse('its test files hold no test', 'files');
}
/** A step that is silent otherwise is shown to do both: to report, or to ask its bot, and to say nothing. */
async function tryRecorded(p: TryParts, base: Base & Pick<OneRun, 'step'>, ctx: ToolContext): Promise<void> {
  const { step, draft } = base;
  if (step.tells === undefined) return;
  for (const wanted of ['report', 'nothing'] as const) {
    const path = `tests/${step.name}.${wanted}.json`;
    const text = draft.files[path];
    if (text === undefined)
      return refuse(
        `${step.name} has "tells", so ${path} holds an input on which it gives "${wanted}"`,
        'files',
      );
    const input = recordedInput(text, path);
    const { given, answers } = recordedGiven(input.all, path, draft, step, { isWhole: true });
    const { r } = await runStep(
      p.runner,
      {
        ...{ ...base, id: `try_${ctx.stepId}-${step.name}-${wanted}`, occurrenceId: `try_${step.name}` },
        ...{ ledger: EMPTY, state: input.state, steps: input.steps },
        ...{ now: input.now ?? base.now, dueAt: input.now ?? base.dueAt, given, answers },
        pages: draft.system.inputs.map((url) => ({
          url,
          text: input.pages[url] ?? refuse(`${path} has no text for ${url} in "pages"`, 'files'),
        })),
      },
      ctx.signal,
    );
    const got = r.wake === undefined ? r.result : 'report';
    if (got !== wanted)
      throw new StepFailed(`on ${path} the step ${step.name} gave "${got}" and not "${wanted}"`, 'tells');
  }
}
function recordedInput(
  text: string,
  path: string,
): {
  all: JsonObject;
  pages: Record<string, string>;
  state: Json;
  steps: Record<string, Json>;
  now?: number;
} {
  const v = objectIn(text, path);
  const { pages = {}, state = null, steps = {}, now } = v;
  if (!isObject(pages) || !isObject(steps) || Object.values(pages).some((x) => typeof x !== 'string'))
    return refuse(
      `${path}: "pages" holds the text of each address, and "steps" what other steps saved`,
      'files',
    );
  if (now !== undefined && !(typeof now === 'number' && Number.isSafeInteger(now) && now > 0))
    return refuse(`${path}: "now" is a time in milliseconds`, 'files');
  return {
    ...{ all: v, pages: pages as Record<string, string>, state, steps },
    ...(now === undefined ? {} : { now }),
  };
}

/**
 * Who gave each address. One that stands in this chat unchanged counts as given, after the policy has judged it as if it
 * were opened here (rule 60). Any other stands on the sheet that the owner signs.
 */
async function givenTo(p: TryParts, inputs: readonly string[], ctx: ToolContext): Promise<Given[]> {
  const record = p.addresses();
  const given: Given[] = [];
  for (const url of inputs) {
    const address = await record?.facts(ctx.threadId, url);
    if (address === undefined) continue;
    if (address.masked)
      refuse(`the address ${url} holds something that is kept from outside`, 'manifest.inputs');
    // One that a bot has thought of by itself is not even tried when its site asks programs to stay away (rule 63).
    if (!ctx.attended && !address.ownerNamed) {
      const { origin, pathname, search } = new URL(url);
      if ((await p.robots()?.(origin, `${pathname}${search}`)) === 'disallowed')
        refuse(`the site asks programs to leave ${url} alone, and nobody asked for it`, 'manifest.inputs');
    }
    if (!address.unchanged) continue;
    const d = await p.policy().evaluate({
      ...{
        subject: { kind: 'site', origin: new URL(url).origin },
        target: { url },
        risks: [],
        account: null,
      },
      ...{ machine: 'host', payload: new TextEncoder().encode(`Open ${url}`), address },
      ...{ runId: ctx.runId, stepId: ctx.stepId, tool: 'web_fetch', operation: 'fetch', effect: 'read' },
      labels: p.labels().read(ctx.threadId).labels,
    });
    if (d.answer !== 'allow')
      throw new XinuError(
        'policy_blocked',
        p.policy().refusalText(d) ??
          `the address ${url} needs the owner's word: ask them to name it in a message (${d.rules.at(-1)?.ruleId ?? ''})`,
      );
    given.push({ url, from: address.learnedFrom ?? (address.ownerNamed ? 'owner' : 'thread') });
  }
  return given;
}

const NUMBER = /\d+(?:[.,]\d+)*/g;
const numbersIn = (s: string): string[] => (s.match(NUMBER) ?? []).map((x) => x.replaceAll(',', ''));
/**
 * The sentence of the bot above the button, when each figure of it stands in what the steps gave and it says nothing of
 * what will be. Else the sentence of code, which names the times alone.
 */
function saying(t: Tx, says: string | undefined, draft: Draft, ran: readonly Finished[]): string {
  const plan = planWords(t, draft.system);
  if (says === undefined || forecastIn(says) !== null) return plan;
  const known = new Set(
    ran.flatMap((f) =>
      numbersIn(`${f.card} ${JSON.stringify([f.r.rows ?? [], f.pages.map((x) => x.view)])}`),
    ),
  );
  for (const x of numbersIn(`${draft.system.purpose} ${plan}`)) known.add(x);
  return numbersIn(says).every((x) => known.has(x)) ? `${plain(says)}\n${plan}` : plan;
}
