import type { DigestItem, SystemPagePlace, SystemRun, SystemStep, SystemView } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { nextTimes } from '../scheduler/missed.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { isShared } from './audience.ts';
import { bookOf, bookView } from './book.ts';
import { type PagePlan, type Step, automationSlug } from './manifest.ts';
import type { SystemParts } from './parts.ts';
import {
  type StepRun,
  type Stored,
  booksOf,
  findVersion,
  ledgerOf,
  runsWhere,
  systemsWhere,
} from './rows.ts';
import { lastLine, stepWhen } from './words.ts';

export type Health = SystemView['health'];
type HealthParts = Pick<SystemParts, 'clock' | 'jobs'>;
/** So many failures in a row, and the system counts as one that fails. */
const FAILING = 3;
/** Of the books that began with other money and are closed. */
const MOST_BOOKS = 20;

export interface StepHealth {
  view: SystemStep;
  isFailing: boolean;
  isLate: boolean;
}
const lastRun = (r: Reader, s: Stored, step: string, more = ''): StepRun | null =>
  runsWhere(r, `bot = ? AND slug = ? AND step = ? ${more}`, [s.bot, s.slug, step], 1)[0] ?? null;

function stepOf(p: HealthParts, r: Reader, s: Stored, step: Step): StepHealth {
  const id = { bot: s.bot, slug: automationSlug(s.slug, step.name) };
  const a = findAutomation(r, id);
  const last = lastRun(r, s, step.name);
  const ok = lastRun(r, s, step.name, "AND result <> 'failed'");
  const held = s.state === 'on' ? p.jobs().whyOf(r, id) : null;
  const { trigger } = step;
  const failures = a?.failures ?? 0;
  // Two of its times went by since the last good one, and the second is over.
  const missed =
    trigger.kind === 'cron' && s.state === 'on'
      ? nextTimes(trigger, ownerZone(r), Math.max(ok?.dueAt ?? 0, s.since), 3)
      : [];
  const third = missed[2];
  return {
    ...{ isFailing: failures >= FAILING, isLate: third !== undefined && third <= p.clock.now() },
    view: {
      ...{ name: step.name, when: stepWhen(r, step), delivery: step.delivery, failures },
      byHand: trigger.kind === 'manual',
      ...(step.tells === undefined ? {} : { tells: step.tells }),
      ...(last === null
        ? {}
        : {
            line: lastLine(r, last.createdAt, last.result, last.reason ?? null),
            ...{ lastAt: last.createdAt, lastResult: last.result },
            ...(last.reason === undefined ? {} : { reason: last.reason }),
          }),
      ...(ok === null ? {} : { lastOk: ok.createdAt }),
      ...(ok?.asOf === undefined ? {} : { asOf: ok.asOf }),
      ...(typeof a?.nextDueAt === 'number' && held === null && s.state === 'on' ? { next: a.nextDueAt } : {}),
      ...(held === null ? {} : { held }),
    },
  };
}
const HELD: Readonly<Record<string, string>> = {
  changed: 'Its files were changed after they were checked. Let it go on, or ask your bot to look at it.',
  secret:
    'Something in its code is in your vault now and was taken out. Let it go on without that, or ask your bot to look at it.',
  device: 'A device that was never yours had a part in it. Let it go on only if you want it.',
};
/** How it stands, from what is kept and not from what anybody says. */
export function healthOf(
  p: HealthParts,
  r: Reader,
  s: Stored,
): { health: Health; words?: string; steps: StepHealth[] } {
  const v = findVersion(r, s, s.digest);
  const steps = (v?.draft.system.steps ?? []).map((x) => stepOf(p, r, s, x));
  const names = (of: (x: StepHealth) => boolean): string =>
    steps
      .filter(of)
      .map((x) => x.view.name)
      .join(', ');
  if (s.state === 'removed') return { health: 'stopped', words: 'You can bring it back for 30 days.', steps };
  if (s.state === 'stopped')
    return { health: 'stopped', words: 'It is off: nothing of it runs until you let it go on.', steps };
  if (s.state === 'paused')
    return { health: 'paused', words: 'It is paused: nothing of it runs until you let it go on.', steps };
  if (s.state === 'held')
    return {
      health: 'held',
      words: HELD[s.reason ?? ''] ?? 'It waits for you: look at it, then let it go on.',
      steps,
    };
  const failing = names((x) => x.isFailing);
  if (failing !== '')
    return { health: 'failing', words: `Failed ${FAILING} times or more in a row: ${failing}.`, steps };
  const held = steps.find((x) => x.view.held !== undefined);
  if (held !== undefined)
    return { health: 'held', words: `${held.view.name}: ${held.view.held ?? ''}`, steps };
  const late = names((x) => x.isLate);
  if (late !== '') return { health: 'late', words: `Did not run at its last times: ${late}.`, steps };
  return { health: 'ok', steps };
}

/** A system as a screen and a bot read it. Null: its version is gone. `places`: where its pages are found. */
export function viewOf(
  p: HealthParts,
  r: Reader,
  s: Stored,
  places: (pages: readonly PagePlan[]) => SystemPagePlace[],
): SystemView | null {
  const v = findVersion(r, s, s.digest);
  if (v === null) return null;
  const { system } = v.draft;
  const { health, words, steps } = healthOf(p, r, s);
  const now = system.book === undefined ? null : bookOf(system.book);
  const closed = booksOf(r, s)
    .filter(({ plan }) => bookOf(plan) !== now)
    .slice(0, MOST_BOOKS)
    .map(({ plan, digest }) => bookView(plan, ledgerOf(r, s, plan), digest));
  return {
    ...{ bot: s.bot, slug: s.slug, name: system.name, purpose: system.purpose, space: s.space },
    ...{ version: s.version, digest: s.digest, state: s.state, health, since: s.since },
    // Under full access nobody had to sign for it either.
    why: s.authority.by === 'signed' ? 'signed' : 'free',
    ...(words === undefined ? {} : { healthWords: words }),
    ...{ inputs: system.inputs, steps: steps.map((x) => x.view) },
    ...(system.book === undefined
      ? {}
      : { book: bookView(system.book, ledgerOf(r, s, system.book), s.digest) }),
    ...(closed.length === 0 ? {} : { closedBooks: closed }),
    ...(system.pages === undefined ? {} : { pages: places(system.pages) }),
    canRollBack:
      s.state !== 'removed' && s.previousDigest !== null && findVersion(r, s, s.previousDigest) !== null,
    ...(s.threadId === null ? {} : { threadId: s.threadId }),
    ...(s.removedAt === null ? {} : { removedAt: s.removedAt }),
  };
}
export const runView = (x: StepRun): SystemRun => ({
  ...{ step: x.step, at: x.createdAt, result: x.result },
  ...(x.reason === undefined ? {} : { reason: x.reason }),
  ...(x.asOf === undefined ? {} : { asOf: x.asOf }),
  ...(x.because === undefined
    ? {}
    : { because: x.because.map(({ field, value }) => ({ field, value: String(value) })) }),
});
/**
 * What the morning card says of the systems of a space. It names a step of its own that failed already; of the others it
 * hears from here. Every device sees that card, so one of a private talk is not on it.
 */
export const inMorningCard = (p: HealthParts, r: Reader, space: string): DigestItem[] =>
  systemsWhere(r, "space = ? AND state IN ('on', 'held')", [space]).flatMap((s) => {
    if (!isShared(r, s)) return [];
    const { health, words, steps } = healthOf(p, r, s);
    if (health === 'ok' || words === undefined) return [];
    const isTold = steps
      .filter((x) => x.isFailing || x.isLate || x.view.held !== undefined)
      .some((x) => x.view.delivery !== 'brief');
    if (health !== 'held' && !isTold) return [];
    const name = findVersion(r, s, s.digest)?.draft.system.name ?? s.slug;
    return [
      {
        ...{ id: `system/${s.bot}/${s.slug}`, title: name, summary: words, asksOwner: false },
        ...{ source: { kind: 'xinu' as const, ref: `system:${s.bot}/${s.slug}` }, actions: [] },
      },
    ];
  });
