import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { changesOf } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { Clock } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import type { SiteSource } from '../lookup/desk.ts';
import { type TaskRun, taskRunAt, writeNote } from '../pick/runs.ts';
import type { TaskJson } from '../schema/types.ts';
import { wasRefused } from '../sites/pace.ts';
import { taskFolder } from '../pick/available.ts';
import { type LearnedSteps, fileOf, readSteps } from './types.ts';

/** Who makes the commits of this lane, as the history of `home/` names it. */
export const JOB = 'steps';
export const BY_CODE = `system:${JOB}`;
const DAY_MS = 86_400_000;
/** So often within a week new steps are learned for a site whose page has changed. After that it wants a look (rule 86). */
const PER_WEEK = 2;
/**
 * So long a proof holds. That it has led nowhere stands in the notes of a run, which are kept for 90 days: no proof outlives
 * the word against it.
 */
const GOOD_FOR_MS = 80 * DAY_MS;
/** So many versions back a file of steps is looked for among those that were proved here. */
const VERSIONS = 20;

export interface AtSite {
  row: TaskRun;
  task: TaskJson;
  source: SiteSource;
}
/** Steps and the origin at which they go. */
export type Way = Pick<LearnedSteps, 'origin' | 'steps'>;
/** What the lookup asks of the steps that were learned. */
export interface SiteSteps {
  /** Steps that code may take now. Null: a model looks there. */
  usable(r: Reader, at: AtSite): LearnedSteps | null;
  /** The steps that code has proved here, whether or not it may take them now. */
  proved(r: Reader, at: AtSite): LearnedSteps | null;
  /** Whether they have led nowhere since they were proved, or that was too long ago: until a new proof no code goes by them. */
  isVoid(r: Reader, at: AtSite): boolean;
  /** The way to the results that the owner has shown, while code has proved none there (rule 102). */
  shown(r: Reader, at: AtSite): LearnedSteps | null;
  /** Whether what a model finds there now may become steps. */
  mayLearn(r: Reader, at: AtSite): boolean;
  /** Whether the steps led nowhere again, after as many new ones as code learns within a week. */
  needsLook(r: Reader, at: AtSite): boolean;
  /** Whether the steps led nowhere in this run. `false` takes that back for the run, and never makes their proof good again. */
  missed(t: Tx, at: AtSite, isMissed: boolean): void;
  /** Code has proved them on the live page: they are in force from now on, and the ones before stay as a version. */
  keep(t: Tx, at: AtSite, way: Way): void;
}
export const NO_STEPS: SiteSteps = {
  usable: () => null,
  proved: () => null,
  isVoid: () => false,
  shown: () => null,
  mayLearn: () => false,
  needsLook: () => false,
  missed: () => undefined,
  keep: () => undefined,
};

/** One proof of a place. The same steps that are proved once more are another one. */
const proofOf = (source: string, { version, provedAt }: LearnedSteps): string =>
  `${source} ${version} ${provedAt}`;
/** `folder`: where the task is, its bot's own or the one of all bots. */
export const stepsFile = (folder: string, origin: string): string =>
  `${folder}/${fileOf(new URL(origin).host)}`;
/** The steps of a site as its file holds them. A file that somebody else wrote and that is none counts as not there. */
export function stepsAt(view: HomeView | null, folder: string, origin: string): LearnedSteps | null {
  const json = view?.read(stepsFile(folder, origin)) ?? null;
  if (json === null) return null;
  try {
    const steps = readSteps(json);
    return siteKey(steps.origin) === siteKey(origin) ? steps : null;
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

/** The file for a way that the owner has shown. Nobody has proved it, and code says so in it. */
export function shownFile(
  view: HomeView | null,
  at: { folder: string; origin: string },
  way: Way,
): { path: string; text: string } {
  const was = stepsAt(view, at.folder, at.origin);
  const now: LearnedSteps = {
    ...{ v: 1, origin: way.origin, version: (was?.version ?? 0) + 1, provedAt: '' },
    ...{ shown: true, steps: way.steps },
  };
  return { path: stepsFile(at.folder, at.origin), text: `${JSON.stringify(now, null, 2)}\n` };
}

/** The steps of the sites of a task, as files in its folder: `sites/<host>.json` (R-381). */
export class StepBook implements SiteSteps {
  readonly #p: { clock: Clock; home: () => HomeRepo };

  constructor(p: { clock: Clock; home: () => HomeRepo }) {
    this.#p = p;
  }

  /** A task that all bots have keeps its ways in its one folder, and each of its bots goes by them. */
  #folder(r: Reader, { row, task }: Pick<AtSite, 'row' | 'task'>): string {
    return taskFolder(this.#p.home().view(r), row.bot, task.name);
  }

  proved(r: Reader, at: AtSite): LearnedSteps | null {
    const steps = stepsAt(this.#p.home().view(r), this.#folder(r, at), at.source.origin);
    return steps === null || steps.provedAt === '' || !this.#isProvedHere(r, at) ? null : steps;
  }
  usable(r: Reader, at: AtSite): LearnedSteps | null {
    const { row, source } = at;
    const steps = this.proved(r, at);
    if (steps === null || this.isVoid(r, at)) return null;
    // Once they have led nowhere in this run, a model does the rest of it.
    if (row.look?.missed?.includes(source.id) === true) return null;
    // Steps that go by themselves rest for a day after a site has sent the browser away (rule 61).
    const since = this.#p.clock.now() - DAY_MS;
    return wasRefused(r, source.origin, since) || this.#wasOver(r, at, since) ? null : steps;
  }
  isVoid(r: Reader, at: AtSite): boolean {
    const steps = this.proved(r, at);
    if (steps === null) return false;
    if (this.#p.clock.now() - Date.parse(steps.provedAt) > GOOD_FOR_MS) return true;
    const proof = proofOf(at.source.id, steps);
    return this.#runsWith(r, at.row, { list: 'voided', entry: proof, since: 0 }) > 0;
  }
  /** One that came with a task from somewhere else is not theirs, whatever it says of itself (rule 89). */
  shown(r: Reader, at: AtSite): LearnedSteps | null {
    const { source } = at;
    const folder = this.#folder(r, at);
    const steps = stepsAt(this.#p.home().view(r), folder, source.origin);
    if (steps?.shown !== true || wasRefused(r, source.origin, this.#p.clock.now() - DAY_MS)) return null;
    const [last] = changesOf(r, stepsFile(folder, source.origin), 1);
    const isTheirs = last?.origin === 'owner' && (last.verb === 'create' || last.verb === 'edit');
    return isTheirs ? steps : null;
  }

  mayLearn(r: Reader, at: AtSite): boolean {
    return at.row.look?.mended?.includes(at.source.id) !== true && !this.#wasMendedOften(r, at);
  }
  needsLook(r: Reader, at: AtSite): boolean {
    return at.row.look?.missed?.includes(at.source.id) === true && this.#wasMendedOften(r, at);
  }
  #wasMendedOften(r: Reader, { row, source }: AtSite): boolean {
    const since = this.#p.clock.now() - 7 * DAY_MS;
    return this.#runsWith(r, row, { list: 'mended', entry: source.id, since }) >= PER_WEEK;
  }
  missed(t: Tx, at: AtSite, isMissed: boolean): void {
    const { row, source } = at;
    const steps = this.proved(t, at);
    this.#note(t, row, 'missed', source.id, isMissed);
    // Only a new proof ends that: what a model finds there afterwards, or does not find, proves nothing of the steps.
    if (isMissed && steps !== null) this.#note(t, row, 'voided', proofOf(source.id, steps), true);
  }

  keep(t: Tx, at: AtSite, { origin, steps }: Way): void {
    const { row, source } = at;
    const home = this.#p.home();
    const folder = this.#folder(t, at);
    const path = stepsFile(folder, source.origin);
    const view = home.view(t);
    const wasProved = this.proved(t, at) !== null;
    const was = stepsAt(view, folder, source.origin);
    const now: LearnedSteps = {
      ...{ v: 1, origin, version: (was?.version ?? 0) + 1 },
      ...{ provedAt: new Date(this.#p.clock.now()).toISOString(), steps },
    };
    const json = `${JSON.stringify(now, null, 2)}\n`;
    // It throws before anything is written, should code ever build what is no step.
    readSteps(json);
    home.commitIn(t, {
      verb: (view?.read(path) ?? null) === null ? 'create' : 'edit',
      ...{ actor: { kind: 'system', job: JOB }, origin: 'system', files: [{ path, text: json }] },
    });
    this.#note(t, row, 'missed', source.id, false);
    // The first steps of a site mend nothing.
    if (wasProved) this.#note(t, row, 'mended', source.id, true);
  }

  /**
   * A file that came with a task from somewhere else, with a copy of a bot or by a hand is not proved, whatever it says of
   * itself (rule 89). One that was brought back is, as code had proved it here before.
   */
  #isProvedHere(r: Reader, at: AtSite): boolean {
    const home = this.#p.home();
    const path = stepsFile(this.#folder(r, at), at.source.origin);
    const now = home.view(r)?.read(path) ?? null;
    return changesOf(r, path, VERSIONS).some(
      (c) => c.actor === BY_CODE && c.verb !== 'revert' && home.sides(r, c.changeId).after.read(path) === now,
    );
  }
  #wasOver(r: Reader, { row, source }: AtSite, since: number): boolean {
    return this.#runsWith(r, row, { list: 'over', entry: source.id, since }) > 0;
  }
  /**
   * In how many runs of this task a place, or a proof of it, stands in one of the lists that a run keeps. Whichever bot went
   * there: a way that led nowhere for one of them leads nowhere for all that have the task.
   */
  #runsWith(
    r: Reader,
    { task }: Pick<TaskRun, 'task'>,
    o: { list: 'over' | 'mended' | 'voided'; entry: string; since: number },
  ): number {
    const n = r
      .prepare(
        `SELECT count(*) AS n FROM task_runs t WHERE t.task = ? AND t.created_at > ?
           AND EXISTS (SELECT 1 FROM json_each(t.plan, ?) WHERE value = ?)`,
      )
      .get([task, o.since, `$.look.${o.list}`, o.entry])?.['n'];
    return Number(n ?? 0);
  }
  #note(t: Tx, row: TaskRun, list: 'missed' | 'mended' | 'voided', entry: string, isIn: boolean): void {
    // As it is now: whoever holds the row can have read it before the page was looked at.
    const look = taskRunAt(t, row.id)?.look ?? { used: {}, over: [] };
    const others = (look[list] ?? []).filter((x) => x !== entry);
    writeNote(t, row, { look: { ...look, [list]: isIn ? [...others, entry] : others } });
  }
}
