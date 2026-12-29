import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Automation } from '../scheduler/automation.ts';
import { stateOf } from '../scheduler/occurrences.ts';
import type { JobInput, JobOutput, JobParts } from '../scheduler/registries.ts';
import type { Occurrence } from '../scheduler/rows.ts';
import { hasNoSandbox } from '../scheduler/works.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import { type Ledger, bookForStep, bookView, post } from './book.ts';
import { onDisk } from './disk.ts';
import { StepFailed } from './failed.ts';
import { type Draft, NOTIFY, type Step, type System, automationSlug, digestOf } from './manifest.ts';
import type { SystemParts } from './parts.ts';
import { type StepInput, type StepResult, readResult } from './result.ts';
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
} from './rows.ts';
import { type Page, StepRunner } from './runner.ts';
import { cardText } from './words.ts';

export const SYSTEM_JOB = 'system';
/** A registered source that never says anything: a step by hand is started by a tap alone. */
export const BY_HAND = 'system';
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

/** The one automation of a step. What a file of it holds has to be this, or it does not run. */
export function automationOf(
  s: Pick<Stored, 'bot' | 'slug' | 'digest' | 'space'>,
  system: System,
  step: Step,
): Automation {
  const { trigger, priority = 'normal' } = step;
  return {
    ...{ name: `${system.name}: ${step.name}`, slug: automationSlug(s.slug, step.name) },
    job: { runner: SYSTEM_JOB, params: { bot: s.bot, slug: s.slug, step: step.name, digest: s.digest } },
    trigger:
      trigger.kind === 'cron'
        ? { kind: 'cron', expr: trigger.expr, tz: trigger.tz }
        : {
            ...{ kind: 'event_source', source: { type: 'registered', name: BY_HAND, params: {} } },
            ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
          },
    delivery: { space: s.space, notify: NOTIFY[step.delivery] },
    ...{ tools: [], budget: { perRunMicro: 0, perDayMicro: 0 }, model: 'background' },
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

/** What a step did, before any of it is kept. */
interface Done {
  /** How the book stood when the step read it. */
  mark: string;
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
}
export interface Finished {
  r: StepResult;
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
  };
  const ran = await runner.step({ id: o.id, draft: o.draft, step: o.step, input, pages: o.pages }, signal);
  try {
    const r = readResult(ran.raw, { system, step: o.step, now: o.now });
    const at = { occurrenceId: o.occurrenceId, digest: o.digest, now: o.now, day: dayOf(o.now, o.zone).name };
    const posted =
      book === undefined ? null : post(book, o.ledger, r, { ...at, dayOf: (ms) => dayOf(ms, o.zone).name });
    const card = cardText({
      ...{ system, step: o.step, r, lines: posted?.lines ?? [] },
      ...(book === undefined || posted === null ? {} : { book: bookView(book, posted.ledger, o.digest) }),
    });
    return { r, card, posted, ...{ log: ran.log, inputSha: ran.inputSha, resultSha: ran.resultSha } };
  } catch (e) {
    // What it printed helps whoever repairs it.
    if (e instanceof StepFailed && e.log === '') throw new StepFailed(e.message, e.reason, ran.log);
    throw e;
  }
}
/** What a page of somebody else has given a step may stand in all that it says. */
export const labelsOf = (v: Pick<Version, 'labels' | 'draft'>): Labels =>
  unionLabels(v.labels, { ...NONE, untrusted: v.draft.system.inputs.length > 0 });

interface JobNeeds {
  p: SystemParts;
  runner: () => StepRunner;
  fetchPage: () => FetchPage | null;
  /** Its files are not the ones that were checked. */
  changed: (t: Tx, id: SystemId) => void;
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
      // Another step of it has posted something meanwhile, so this one looks at the book again.
      if (done === undefined || done.mark !== markOf(ledgerOf(t, now.s)))
        return { moveTo: this.#o.p.clock.now() + AGAIN_MS };
      done.write(t, o);
      return 'fire';
    },
    ended: (_, o) => void this.#done.delete(o.id),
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
      return { ...now, ledger: ledgerOf(r, now.s), steps: Object.fromEntries(saved), zone: ownerZone(r) };
    });
    if (found === null) throw new StepFailed('it is not in force', 'not_in_force');
    const { s, v, step, ledger, steps, zone } = found;
    const labels = labelsOf(v);
    const row = {
      ...{ occurrenceId: i.occurrenceId, bot: s.bot, slug: s.slug, space: s.space, step: step.name },
      ...{ digest: s.digest, labels, dueAt: i.dueAt },
    };
    try {
      const draft = onDisk(p.root, s);
      if (draft === null || digestOf(draft) !== s.digest) {
        store.tx((t) => this.#o.changed(t, s));
        throw new StepFailed('its files are not the ones that were checked', 'digest');
      }
      const pages = await readPages(this.#o.fetchPage(), s.space, draft.system.inputs, signal);
      const { r, card, posted, ...of } = await runStep(
        this.#o.runner(),
        {
          ...{ id: i.occurrenceId, occurrenceId: i.occurrenceId, bot: s.bot, draft, digest: s.digest, step },
          ...{ pages, ledger, steps, zone, state: i.state, dueAt: i.dueAt, now: i.now, missed: i.missed },
        },
        signal,
      );
      const { asOf, because, rows } = r;
      this.#keep(i.occurrenceId, {
        mark: markOf(ledger),
        write(t, o) {
          const run: StepRun = {
            ...{ ...row, occurrenceId: o.id, result: r.result, createdAt: p.clock.now() },
            ...of,
            ...(asOf === undefined ? {} : { asOf }),
            ...(because === undefined ? {} : { because }),
            ...(rows === undefined ? {} : { rows }),
          };
          putRun(t, run);
          if (posted !== null) putPosted(t, s, posted, p.clock.now());
        },
      });
      return {
        ...{ result: r.result, labels },
        ...(r.result === 'report' ? { card: { kind: 'text' as const, body: { markdown: card } } } : {}),
        ...(r.state === undefined ? {} : { state: r.state }),
      };
    } catch (e) {
      // One that was stopped with the daemon has not failed, and neither has one without a sandbox: it runs again.
      if (!signal.aborted && !hasNoSandbox(e)) {
        const reason = e instanceof StepFailed ? e.reason : 'error';
        const log = e instanceof StepFailed && e.log !== '' ? { log: e.log } : {};
        store.tx((t) => putRun(t, { ...row, result: 'failed', reason, ...log, createdAt: p.clock.now() }));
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

/** The pages of a system that is in force, as the clock reads them: these very addresses, which its owner gave or signed. */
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
      const page = await fetch(space, url, 'owner', signal, PAGE_AGE_MS, { whole: true });
      if (page.status !== 'ok') {
        const why = page.status === 'error' ? page.error.code : page.reason;
        throw new StepFailed(`${new URL(url).hostname} could not be read (${why})`, 'page_unread');
      }
      return { url, text: page.text };
    }),
  );
}
