import type { Json, JsonObject } from '@xinu/proto';
import { audienceOfRun } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Policy } from '../../policy/types.ts';
import { readAutomation } from '../../scheduler/automation.ts';
import { stateOf } from '../../scheduler/occurrences.ts';
import type { Given } from '../../scheduler/rows.ts';
import { unionLabels } from '../../store/tx.ts';
import type { Tx } from '../../store/index.ts';
import { EMPTY } from '../../systems/book.ts';
import { StepFailed } from '../../systems/failed.ts';
import {
  type Finished,
  type OneRun,
  automationOf,
  cleaner,
  labelsOf,
  ledgerFor,
  readPages,
  runStep,
} from '../../systems/job.ts';
import {
  type Draft,
  type Step,
  type System,
  automationSlug,
  digestOf,
  readDraft,
  testsOf,
} from '../../systems/manifest.ts';
import { putPage } from '../../systems/page-rows.ts';
import type { PageViews } from '../../systems/page-views.ts';
import { type FormInput, forecastIn } from '../../systems/result.ts';
import { type SystemId, type Version, findSystem, findVersion, putVersion } from '../../systems/rows.ts';
import type { StepRunner } from '../../systems/runner.ts';
import type { Systems } from '../../systems/systems.ts';
import { changeWords, plain, planWords } from '../../systems/words.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { Robots } from '../../web/robots.ts';
import { facts as said } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import { recordedPages } from '../schedule/recorded.ts';
import { type FetchPage, PAGE_CHARS } from '../web/fetch-tool.ts';
import type { LabelStore, ToolContext, ToolResult } from '../types.ts';
import { offerKeep, rememberTried } from './notices.ts';

export interface TryParts {
  systems: Systems;
  runner: StepRunner;
  labels: () => Pick<LabelStore, 'read'>;
  addresses: () => AddressRecord | null;
  policy: () => Pick<Policy, 'evaluate' | 'refusalText'>;
  robots: () => Robots | null;
  fetchPage: () => FetchPage | null;
  views: PageViews;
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
 * so is whatever is made of it here. A trial only writes at its end, so it is known that nothing was done.
 */
export function failedTry(p: Pick<TryParts, 'labels'>, e: StepFailed, ctx: ToolContext): ToolResult {
  const { labels } = p.labels().read(ctx.threadId);
  const failed = {
    ...{ status: 'it failed, and nothing was kept', reason: e.reason, why: e.message },
    ...(e.log === '' ? {} : printed(e.log)),
  };
  return {
    ...{ origin: 'untrusted', labels: unionLabels(labels, { ...NONE, untrusted: true }) },
    ...{ content: said(failed), isError: true, applied: false },
  };
}
const printed = (log: string): JsonObject => ({
  printed: log.slice(-LOG_SHOWN),
  ...(log.length > LOG_SHOWN ? { cut: `of what it printed you see the last ${LOG_SHOWN} characters` } : {}),
});

/** Checks a draft, runs it on what this run has read, and keeps it by its digest. Nothing starts by it. */
export async function tryDraft(p: TryParts, args: TryArgs, ctx: ToolContext): Promise<ToolResult> {
  const { systems } = p;
  const { clock, store } = systems.p;
  const draft = readDraft(
    { space: ctx.space, runtime: { language: 'js' }, inputs: [], ...args.manifest },
    args.files,
  );
  const { system } = draft;
  if (system.space !== ctx.space)
    refuse(`from here it can only work in the space ${ctx.space}`, 'manifest.space');
  const digest = digestOf(draft);
  const id = { bot: ctx.bot, slug: system.slug };
  const only = system.steps.filter((x) => args.step === undefined || x.name === args.step);
  if (only.length === 0) refuse('there is no such step', 'step');
  const { labels } = p.labels().read(ctx.threadId);
  const now = store().readTx((r) => {
    systems.requireName(r, id, ctx.space, audienceOfRun(r, ctx.runId));
    const s = findSystem(r, id);
    for (const step of system.steps)
      readAutomation(automationOf({ ...id, digest, space: ctx.space }, system, step));
    return {
      zone: ownerZone(r),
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
  // What a model is shown of a page is cut. The step gets what it will get by the clock: all of it, read in the same way.
  const pages = await readPages(p.fetchPage(), ctx.space, system.inputs, ctx.signal);
  const at = clock.now();
  const base = {
    ...{ bot: ctx.bot, draft, digest, zone: now.zone, dueAt: at, now: at, missed: 0 },
    clean: cleaner(systems.p),
  };
  const isWhole = args.step === undefined;
  let tests = 0;
  if (isWhole) {
    tests = await runTests(p, draft, ctx);
    for (const step of system.steps) await tryRecorded(p, { ...base, step }, ctx);
  }
  let { ledger } = now;
  const { states } = now;
  if (args.state !== undefined && args.step !== undefined) states.set(args.step, args.state);
  const ran: { step: Step; f: Finished }[] = [];
  for (const [i, step] of only.entries()) {
    const f = await runStep(
      p.runner,
      {
        ...{ ...base, step, id: `try_${ctx.stepId}-${i}`, occurrenceId: `try_${step.name}`, pages, ledger },
        ...{ state: states.get(step.name) ?? null, steps: others(states, step) },
        ...formFor(step, args, at),
      },
      ctx.signal,
    );
    if (f.r.state !== undefined) states.set(step.name, f.r.state);
    ledger = f.posted?.ledger ?? ledger;
    ran.push({ step, f });
  }
  if (isWhole) requirePages(system, ran);
  const results = ran.map(({ step, f }) => ({
    ...{ step: step.name, result: f.r.result },
    ...(f.pages.length === 0 ? {} : { pages: f.pages.map((x) => x.page) }),
    ...(f.r.result === 'report' ? { card: f.card } : {}),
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
  const all = unionLabels(labelsOf(version), { ...labels, untrusted: true });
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
      if (f.r.result === 'report' && f.pages.length === 0)
        t.putCard({
          ...{ kind: 'text', threadId: ctx.threadId, runId: ctx.runId, createdBy: 'engine', labels: all },
          body: { markdown: f.card },
        });
    const right = systems.rightOf(t, kept);
    const running = isRunning === null ? null : findVersion(t, id, isRunning.digest);
    const changes = running === null ? [] : changeWords(t, running.draft.system, system);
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
            ? 'Call propose: the owner signs one sheet with its addresses.'
            : 'The owner sees the result with the button Keep. When they asked for it to run by itself, call propose now: it asks nothing.',
        ...read,
        steps: results,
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
/** A step that is silent otherwise is shown to do both: to report, and to say nothing. */
async function tryRecorded(
  p: TryParts,
  base: Pick<OneRun, 'bot' | 'draft' | 'digest' | 'zone' | 'dueAt' | 'now' | 'missed' | 'step' | 'clean'>,
  ctx: ToolContext,
): Promise<void> {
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
    const { r } = await runStep(
      p.runner,
      {
        ...{ ...base, id: `try_${ctx.stepId}-${step.name}-${wanted}`, occurrenceId: `try_${step.name}` },
        ...{ ledger: EMPTY, state: input.state, steps: input.steps },
        ...{ now: input.now ?? base.now, dueAt: input.now ?? base.dueAt },
        pages: draft.system.inputs.map((url) => ({
          url,
          text: input.pages[url] ?? refuse(`${path} has no text for ${url} in "pages"`, 'files'),
        })),
      },
      ctx.signal,
    );
    if (r.result !== wanted)
      throw new StepFailed(
        `on ${path} the step ${step.name} gave "${r.result}" and not "${wanted}"`,
        'tells',
      );
  }
}
function recordedInput(
  text: string,
  path: string,
): {
  pages: Record<string, string>;
  state: Json;
  steps: Record<string, Json>;
  now?: number;
} {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return refuse(`${path} is no JSON`, 'files');
  }
  if (!isObject(v)) return refuse(`${path} is no object {pages, state?, steps?, now?}`, 'files');
  const { pages = {}, state = null, steps = {}, now } = v;
  if (!isObject(pages) || !isObject(steps) || Object.values(pages).some((x) => typeof x !== 'string'))
    return refuse(
      `${path}: "pages" holds the text of each address, and "steps" what other steps saved`,
      'files',
    );
  if (now !== undefined && !(typeof now === 'number' && Number.isSafeInteger(now) && now > 0))
    return refuse(`${path}: "now" is a time in milliseconds`, 'files');
  return {
    ...{ pages: pages as Record<string, string>, state, steps },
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
