import type { HomeRepo } from '../../bots/home-repo.ts';
import { type LoggedChange, changesOf } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import type { Offer } from '../compare/offer.ts';
import { offersOf } from '../compare/store.ts';
import { available, taskFolder } from '../pick/available.ts';
import { type TaskRun, taskRunsOf, writeNote } from '../pick/runs.ts';
import type { NotChecked } from '../plan-types.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { taskAt, taskOf } from '../teach/files.ts';
import { isOfWords } from '../teach/history.ts';
import { JOB, stepsFile } from './book.ts';

/** What a run brought, by place: how many rows, and which of their fields were filled in every one. */
export type Shape = Record<string, { rows: number; fields: string[] }>;
const RUNS = 3;
const CHANGES = 30;
/** A place that ended so says nothing of the way that the bot took there. */
const OF_THE_WAY: readonly NotChecked[] = ['page_changed', 'nothing_found'];

const isFilled = (o: Pick<Offer, 'fields'>, field: string): boolean => (o.fields[field] ?? '').trim() !== '';
export const shapeOf = (all: readonly Pick<Offer, 'source' | 'fields'>[]): Shape =>
  Object.fromEntries(
    [...Map.groupBy(all, (o) => o.source)].map(([source, of]) => {
      const names = [...new Set(of.flatMap((o) => Object.keys(o.fields)))].sort();
      return [source, { rows: of.length, fields: names.filter((f) => of.every((o) => isFilled(o, f))) }];
    }),
  );

/**
 * Whether a place gave less than in each of the runs before (rule 91): no rows, not half as many as the fewest, or a
 * field empty that was always filled. In a few words, or null.
 */
export function lessThan(
  before: readonly Shape[],
  source: string,
  now: { offers: readonly Pick<Offer, 'fields'>[]; why?: NotChecked | undefined },
): string | null {
  const then = before.flatMap((s) => s[source] ?? []);
  if (then.length === 0 || then.length < before.length) return null;
  const { offers, why } = now;
  if (offers.length === 0) return why !== undefined && OF_THE_WAY.includes(why) ? 'gave nothing' : null;
  if (offers.length * 2 < Math.min(...then.map((s) => s.rows))) return 'gave far fewer results than before';
  const [first, ...more] = then;
  const always = (first?.fields ?? []).filter((f) => more.every((s) => s.fields.includes(f)));
  const empty = always.find((f) => !offers.some((o) => isFilled(o, f)));
  return empty === undefined ? null : `said nothing of "${empty}" any more`;
}

interface Before {
  shapes: Shape[];
  /** When the last of these runs began. */
  since: number;
  /** When this one did. */
  until: number;
}
function runsBefore(r: Reader, row: TaskRun): Before | null {
  const until = Number(
    r.prepare('SELECT created_at FROM task_runs WHERE id = ?').get([row.id])?.['created_at'] ?? 0,
  );
  const all = r
    .prepare(
      `SELECT created_at, plan ->> '$.look.shape' AS shape FROM task_runs
       WHERE bot = ? AND task = ? AND id <> ? AND created_at <= ? AND plan ->> '$.look.shape' IS NOT NULL
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all([row.bot, row.task, row.id, until, RUNS]);
  const [last] = all;
  return last === undefined
    ? null
    : {
        shapes: all.map((x) => JSON.parse(String(x['shape'])) as Shape),
        ...{ since: Number(last['created_at']), until },
      };
}

/** The last change that can be why a place gave less: of the task itself, or of the steps for this very site. */
function changeBehind(r: Reader, folder: string, s: TaskSource, b: Before): LoggedChange | null {
  const steps = s.origin === undefined ? null : stepsFile(folder, s.origin);
  const last = changesOf(r, folder, CHANGES).find(
    (c) =>
      c.at >= b.since &&
      c.at < b.until &&
      (isOfWords(c, folder) || (steps !== null && c.paths.includes(steps))),
  );
  // What code has taken back already is not taken back again.
  return last === undefined || (last.verb === 'revert' && !isOwners(last)) ? null : last;
}
const isOwners = ({ actor }: LoggedChange): boolean => actor.startsWith('owner');

/** Takes one change out of the folder of a task, and leaves what came after it. False: something later stands on it. */
function takeOut(t: Tx, home: HomeRepo, row: TaskRun, task: TaskJson, change: LoggedChange): boolean {
  // A task that a bot has made by itself is not unmade because one of its runs went worse.
  const { before } = home.sides(t, change.changeId);
  if (taskAt(available(t, home, before), row.bot, task.name) === null) return false;
  const folder = taskFolder(home.view(t), row.bot, task.name);
  try {
    const { files } = home.inverse(t, change.changeId);
    const own = files.filter((f) => f.path.startsWith(`${folder}/`));
    if (own.length === 0) return false;
    home.commitIn(t, {
      ...{ verb: 'revert', files: own, actor: { kind: 'system', job: JOB }, origin: 'system' },
      reverts: change.changeId,
    });
    return true;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'conflict') return false;
    throw e;
  }
}

/**
 * At the end of a run that went well: what it brought is held against the runs before it. When a change of the bot's or of
 * code stands behind a place that gave less, that change goes and one line says so. One of the owner's stays, and the same
 * is said (rules 90 and 91). What comes back is what the owner reads.
 */
export function closeShapes(t: Tx, home: HomeRepo, runId: string): string[] {
  return taskRunsOf(t, runId).flatMap((row) => {
    const task = taskOf(available(t, home), row.bot, row.task);
    const offers = offersOf(t, row.runId);
    if (task === null || row.look === undefined) return [];
    const folder = taskFolder(home.view(t), row.bot, task.name);
    const before = runsBefore(t, row);
    const lines: string[] = [];
    const seen = new Set<string>();
    let isBack = false;
    for (const s of before === null ? [] : task.sources) {
      const why = row.reached?.sources.find((x) => x.id === s.id)?.why;
      const now = { offers: offers.filter((o) => o.source === s.id), why };
      const less = before === null ? null : lessThan(before.shapes, s.id, now);
      const change = before === null || less === null ? null : changeBehind(t, folder, s, before);
      if (change === null || seen.has(change.changeId)) continue;
      seen.add(change.changeId);
      if (isOwners(change))
        lines.push(
          `Since your last change to **${task.title}**, ${s.label} ${less}. I left it as you said it.`,
        );
      else if (takeOut(t, home, row, task, change)) {
        isBack = true;
        lines.push(
          `${s.label} ${less} since a change that I had made by myself in **${task.title}**, so I took that change back.`,
        );
      }
    }
    // A run that was worse for a change that is gone is no measure for the next ones.
    if (!isBack && offers.length > 0) writeNote(t, row, { look: { ...row.look, shape: shapeOf(offers) } });
    return lines;
  });
}
