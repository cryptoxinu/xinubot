import type { AutomationLast, AutomationSheet, AutomationView } from '@xinu/proto';
import { waitsFor } from '../engine/budget.ts';
import type { Reader } from '../engine/rows.ts';
import type { LimitName } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { reasonOf } from '../model-control/labels.ts';
import { standInsOf } from '../model-control/stand-in.ts';
import { actsView } from './acts.ts';
import { actsOf } from './performed-acts.ts';
import { type Automation, isTimed } from './automation.ts';
import { type CostLine, costLine } from './cost-line.ts';
import { dayWords, hadItsDay } from './daily-cap.ts';
import { WAITS_FOR_OWNER, holdWords, inForce } from './holds.ts';
import { mindsOf } from './minds.ts';
import { nextTimes } from './missed.ts';
import type { Parts } from './parts.ts';
import { timesOf } from './registries.ts';
import { REFUSED, judge } from './right.ts';
import { type Stored, automationsWhere, occurrencesWhere } from './rows.ts';
import { hooksOf } from './triggers/hooks.ts';
import { waitsIn } from './triggers/kinds.ts';
import { tagOf } from './tag.ts';
import type { Versions } from './versions.ts';
import { whenWords } from './words.ts';

export const LIMITS: Readonly<Record<LimitName | 'clock', string>> = {
  clock: 'the clock of this Mac, which was wrong',
  ...{ run: 'the limit of one run', automation: 'its own limit for a day', bot_day: 'the limit of its bot' },
  ...{ mandate_day: 'what its mandate allows a day', mandate_month: 'what its mandate allows a month' },
  ...{ day: 'your limit for a day', month: 'your limit for a month' },
  unattended_day: 'the share of a day for work that begins by itself',
  unattended_month: 'the share of a month for work that begins by itself',
};
const NOTHING: CostLine = {
  ...{ form: 'code', runsPerMonth: 0, modelRunsPerMonthMax: 0, monthMicroMax: 0 },
  words: 'It cannot be read, so it does not run.',
};

/** One automation as a screen and a bot read it. `null`: there is nothing in force, and nothing waits. */
export function viewOf(
  p: Parts,
  r: Reader,
  versions: Versions,
  s: Stored,
  /** Whether whoever reads it sees this talk. A version that waits in another one is not there for them. */
  sees?: (threadId: string) => boolean,
): AutomationView | null {
  const waiting = versions.waitingSheet(r, s, sees);
  const a = inForce(p, r, s);
  const shown = a ?? (waiting?.sheet.automation as Automation | undefined);
  if (shown === undefined) return null;
  const owner = ownerZone(r);
  const cost = costOf(versions, shown, s.bot);
  const isOn = a !== null && s.enabled && s.holds.length === 0;
  const lacks = a !== null && s.enabled ? versions.lacks(r, s, a) : null;
  const waits = lacks?.line ?? (isOn ? waitsIn(r, s, a) : null);
  const limit = isOn && cost.form !== 'code' ? waitsFor(r, s, p.clock.now()) : null;
  // One that came with a new bot was never approved, and is off until the owner signs the same sheet.
  const again = a !== null ? mayNot(p, r, versions, s, lacks?.signs === true) : {};
  const isOnItsCard =
    waiting !== null &&
    versions.lacks(r, s, waiting.sheet.automation as unknown as Automation)?.signs === true;
  const hooks = hooksOf(r, s);
  const acts = a === null ? [] : actsView(r, s, a);
  const models = mindsOf(p, r, shown, { bot: s.bot, mandateId: a === null ? null : s.mandateId });
  return {
    ...(models === null ? {} : { models }),
    ...{ bot: s.bot, slug: s.slug, name: shown.name, space: s.space, version: s.version },
    tag: tagOf(p, r, s),
    ...(s.approvedVersion === null ? {} : { approvedVersion: s.approvedVersion }),
    ...{ enabled: s.enabled, holds: s.holds, provenance: s.provenance, priority: s.priority },
    ...(s.holds.length === 0 ? {} : { holdWords: s.holds.map((h) => holdWords(h.cause)) }),
    ...{ notify: shown.delivery.notify, form: cost.form, cost, unread: s.unread },
    ...{ when: whenOf(r, shown, owner), next: isOn ? nextOf(p, s, a, owner) : [] },
    ...(s.authority === null ? {} : { why: s.authority.by }),
    ...(limit === null ? {} : { waitsFor: LIMITS[limit] }),
    ...(waits === null ? {} : { waits }),
    ...(s.threadId === null ? {} : { threadId: s.threadId }),
    ...lastOf(r, s),
    ...(waiting === null ? {} : { waiting: waiting.sheet }),
    ...(isOnItsCard ? { proposal: waiting.proposalId } : {}),
    ...again,
    ...(hooks.length === 0 ? {} : { hooks }),
    ...(acts.length === 0 ? {} : { acts }),
  };
}
const costOf = (versions: Versions, a: Automation, bot: string): CostLine => {
  try {
    return versions.costLine(a, bot);
  } catch (e) {
    // What it is made of has gone since: a task, or a job of another version.
    if (e instanceof XinuError) return a.budget.perRunMicro > 0 ? costLine(a, 'model') : NOTHING;
    throw e;
  }
};
const whenOf = (r: Reader, a: Automation, owner: string): string => {
  try {
    return whenWords(a.trigger, owner, r);
  } catch (e) {
    if (e instanceof XinuError) return 'when something happens that this version does not know';
    throw e;
  }
};
/** What is due waits for its turn, and is the first of them. */
function nextOf(p: Parts, s: Stored, a: Automation, owner: string): number[] {
  if (!isTimed(a.trigger) || s.nextDueAt === null) return [];
  return [s.nextDueAt, ...nextTimes(timesOf(a, a.trigger), owner, Math.max(s.nextDueAt, p.clock.now()), 2)];
}
/** The sheet that starts it again, when only a signature does. */
function mayNot(p: Parts, r: Reader, versions: Versions, s: Stored, lacks: boolean): Partial<AutomationView> {
  const signs = s.holds.some((h) => h.cause === 'owner' || WAITS_FOR_OWNER.includes(h.cause));
  const why = s.holds.length > 0 ? null : judge(p, r, s);
  const wants = lacks || signs || !s.enabled || (why !== null && !why.ok && why.why !== 'archived');
  const sheet = wants ? versions.againSheet(r, s) : null;
  return sheet === null ? {} : { again: sheet };
}

function lastOf(r: Reader, s: Stored): { last?: AutomationLast } {
  const [o] = occurrencesWhere(
    r,
    "bot = ? AND automation = ? AND state NOT IN ('due', 'coalesced')",
    [s.bot, s.slug],
    'due_at DESC, id DESC LIMIT 1',
  );
  if (o === undefined) return {};
  const row = r.prepare('SELECT stand_ins FROM runs WHERE id = ?').get([o.runId ?? '']);
  const standIns = standInsOf(row).map(
    (x) =>
      `${x.ref.model} answered in the place of ${x.wanted.model}${x.why === undefined ? '' : `, which ${reasonOf(x.why)}`}.`,
  );
  const did = o.runId === undefined ? [] : actsOf(r, o.runId);
  return {
    last: {
      ...{ at: o.endedAt ?? o.startedAt ?? o.dueAt, state: o.state },
      ...(o.reason === undefined ? {} : { reason: o.reason }),
      ...(o.runId === undefined ? {} : { runId: o.runId }),
      ...(standIns.length === 0 ? {} : { standIns }),
      ...(did.length === 0 ? {} : { did }),
    },
  };
}

/** Those of a bot, or all, that are no reminder: they have a list of their own. */
export const viewsOf = (
  p: Parts,
  r: Reader,
  versions: Versions,
  o: {
    bot?: string;
    space?: string;
    shows?: (s: Stored) => boolean;
    sees?: (threadId: string) => boolean;
  } = {},
): AutomationView[] =>
  automationsWhere(r, '(?1 IS NULL OR bot = ?1) AND (?2 IS NULL OR space = ?2)', [
    o.bot ?? null,
    o.space ?? null,
  ])
    .filter((s) => o.shows?.(s) !== false && inForce(p, r, s)?.job?.runner !== 'reminder')
    .flatMap((s) => viewOf(p, r, versions, s, o.sees) ?? []);

/**
 * What rests since a restore, reminders too, each with the reference that a signature with the purpose `restore` takes
 * (R-132). One whose version or rights have changed since it was approved is not here: its view says what to sign.
 */
export const restingOf = (r: Reader, versions: Versions, shows: (s: Stored) => boolean): AutomationSheet[] =>
  automationsWhere(r, 'holds LIKE \'%"restore"%\'')
    // A reminder that is done does not come back.
    .filter((s) => shows(s) && s.holds.some((h) => h.cause === 'restore'))
    .flatMap((s) => versions.restingSheet(r, s) ?? []);

/** Why a firing by hand would start nothing now, in words; null when it may start. */
export function whyNotNow(p: Parts, r: Reader, s: Stored): string | null {
  const j = judge(p, r, s);
  if (j.ok) return hadItsDay(r, s, j.a, p.clock.now()) ? `It ${dayWords(j.a)}` : null;
  return s.holds.length > 0 && j.why === 'held'
    ? s.holds.map((h) => holdWords(h.cause)).join(' ')
    : REFUSED[j.why];
}
