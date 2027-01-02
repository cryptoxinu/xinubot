import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { accessCovers } from '../policy/access.ts';
import { spacesOf } from '../policy/settings.ts';
import { Tools } from '../tools/registry.ts';
import { isAutomationToRest } from '../update/to-rest.ts';
import {
  type Automation,
  type Job,
  type Trigger,
  addressesOf,
  automationText,
  isTimed,
} from './automation.ts';
import { type Rights, digestOf, rightsOf } from './digest.ts';
import { formOf } from './forms.ts';
import { LEARNING, LEARN_LOOP } from './offer.ts';
import type { Parts } from './parts.ts';
import { type TemplateRefusal, templateProblem } from './ready/capabilities.ts';
import { findJob } from './registries.ts';
import type { Authority, Stored } from './rows.ts';

/** Nothing that a bot has decides what a free automation does, so a change of the bot stops none. */
const NO_RIGHTS: Rights = { tools: [], mode: 'free' };
/** What the owner signs, or what code kept when nobody had to (rule 4). */
export const digestFor = (
  r: Reader,
  bot: string,
  a: Automation,
  by: Authority['by'],
  rights?: Rights,
): string => digestOf(r, bot, a, by === 'free' ? NO_RIGHTS : (rights ?? rightsOf(r, bot)));

/** The jobs that ship of which only code makes an automation, for what the owner has asked for elsewhere. */
const OURS: ReadonlySet<string> = new Set(['follow_sheet', 'system']);
export const isOurs = (a: Pick<Automation, 'job'> | null): boolean =>
  a?.job !== undefined && OURS.has(a.job.runner);
/**
 * R-594, point 10: such a one runs without a signature because of what the owner asked for. So it has to be there still,
 * and the version has to be the very one that code would make for it now. None of them has money for a model or a tool,
 * except a step of a system whose sheet names both (L41a).
 */
export function isWanted(r: Reader, a: Automation): boolean {
  if (!isOurs(a) || a.job === undefined) return false;
  if (a.job.runner !== 'system' && (a.budget.perRunMicro > 0 || a.tools.length > 0)) return false;
  const now = findJob(a.job.runner)?.made?.(r, a.job.params) ?? null;
  return now !== null && automationText(now) === automationText(a);
}

/** A source whose values code compares, without an account behind it, and the things of the house. */
const isPlain = (t: Trigger): boolean =>
  t.kind === 'group'
    ? t.any.every(isPlain)
    : isTimed(t) || t.kind === 'house' || (t.kind === 'event_source' && t.source.type === 'web');

/**
 * Rule 60: it calls no model, has no tool, reads and writes nothing of the owner's and tells only the owner. Whether each
 * of its addresses was given is asked where it is installed, and `given` holds the answer.
 */
export function isFree(a: Automation, bot: string, given: readonly { url: string }[]): boolean {
  if (a.prompt !== undefined || a.task !== undefined || a.tools.length > 0 || a.budget.perRunMicro > 0)
    return false;
  // It hands what it finds to code that goes on with it, so both sheets say so.
  if (a.delivery.feed !== undefined) return false;
  if (formOf(a, bot) !== 'code' || !isPlain(a.trigger)) return false;
  if (a.job !== undefined && !['free', 'tap'].includes(effectOf(a.job))) return false;
  return addressesOf(a).every((url) => given.some((g) => g.url === url));
}

const effectOf = ({ runner, params }: Job): 'free' | 'tap' | 'asks' =>
  findJob(runner)?.effectOf?.(params) ?? 'asks';
/** Its code does nothing outside, so it may look once more. A task and a job that is not free may have done something. */
export const mayRepeat = ({ job, task }: Pick<Automation, 'job' | 'task'>): boolean =>
  task === undefined && (job === undefined || effectOf(job) === 'free');
/** It runs without a signature like one that is free, and no bot turns it on: that takes a tap of the owner's (R-478). */
export const takesTap = (a: Automation, bot: string): boolean =>
  a.job !== undefined && effectOf(a.job) === 'tap' && isFree(a, bot, []);

/**
 * What stands in force by a tap of the owner's is theirs. So is a job that nobody here knows now, because the part that
 * brings it is missing: whether it took a tap nobody can say then.
 */
export const isOwnersJob = (a: Automation, bot: string): boolean =>
  takesTap(a, bot) || (a.job !== undefined && findJob(a.job.runner) === null);

/** Why it may not start now. `archived` and `held` wait; what is `disabled` or over does not come back by itself. */
export type Refusal =
  | 'unsigned'
  | 'disabled'
  | 'held'
  | 'device'
  | 'archived'
  | 'digest'
  | TemplateRefusal
  | 'mandate'
  | 'full_access'
  | 'not_free'
  | 'unwanted'
  | 'expired';
export type Judged = { ok: true; a: Automation } | { ok: false; why: Refusal; digest?: string };

const no = (why: Refusal, digest?: string): Judged => ({
  ...{ ok: false, why },
  ...(digest === undefined ? {} : { digest }),
});

/** Its signature is one of a device that was never the owner's, so it gives no right, whatever stands or waits (R-665). */
export const isStrangers = (r: Reader, { authority }: Pick<Stored, 'authority'>): boolean =>
  authority?.by === 'signed' &&
  authority.keyId !== undefined &&
  r
    .prepare(
      `SELECT 1 AS n FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE k.key_id = ? AND d.disowned_at IS NOT NULL`,
    )
    .get([authority.keyId]) !== undefined;

/** Whether its bot works in that space now. */
export const isBotThere = (p: Pick<Parts, 'roster'>, r: Reader, s: Pick<Stored, 'bot' | 'space'>): boolean =>
  p.roster().find(r, s.bot)?.state === 'active' && spacesOf(r, s.bot).includes(s.space);

/**
 * Rules 2 and 4, before every start and again after every wait: the file as it lies on the disk, and its right.
 * `isExtra`: a firing that no clock made, as one that the owner put off, which comes after the last time, too.
 */
export function judge(p: Parts, r: Reader, s: Stored, { isExtra = false } = {}): Judged {
  if (s.approvedDigest === null || s.authority === null) return no('unsigned');
  if (!s.enabled) return no('disabled');
  if (s.holds.length > 0 || isAutomationToRest(r, s)) return no('held');
  if (isStrangers(r, s)) return no('device');
  if (!isBotThere(p, r, s)) return no('archived');
  const a = p.files.read(s);
  if (a === null) return no('digest', 'unreadable');
  const digest = digestFor(r, s.bot, a, s.authority.by);
  if (digest !== s.approvedDigest) return no('digest', digest);
  if (!isExtra && a.expiresAt !== undefined && a.expiresAt <= p.clock.now()) return no('expired');
  const problem = templateProblem(r, s.bot, a, () => new Tools().all());
  if (problem !== null) return no(problem);
  if (isOurs(a)) return isWanted(r, a) ? { ok: true, a } : no('unwanted');
  switch (s.authority.by) {
    case 'free':
      return stillFree(a, s) ? { ok: true, a } : no('not_free');
    case 'mandate':
      return p.mandates().inForce(s.authority.mandateId, r) ? { ok: true, a } : no('mandate');
    case 'full_access':
      // Only the weekly look back stands on it, and as long as it is on.
      return s.slug === LEARN_LOOP && accessCovers(r, s.bot, ...LEARNING)
        ? { ok: true, a }
        : no('full_access');
    case 'signed':
      return s.mandateId === null || p.mandates().inForce(s.mandateId, r) ? { ok: true, a } : no('mandate');
  }
}
function stillFree(a: Automation, s: Stored): boolean {
  try {
    return isFree(a, s.bot, s.addresses);
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}

export const REFUSED: Readonly<Record<Refusal, string>> = {
  unsigned: 'You have not switched it on yet.',
  disabled: 'It is switched off.',
  held: 'It stands still.',
  device: 'A device that was never yours switched it on. Start it again only if you want it.',
  archived: 'Its bot is put away, or does not work in this space any more.',
  digest: 'It is not as you allowed it: its file, the tools or mode of its bot, or a connection has changed.',
  receipt_access: 'This bot needs access to mail and permission to save receipts in this space.',
  template_access: 'Check that this bot can use the required tools and accounts in this space.',
  mandate: 'The mandate that it works under does not count any more.',
  full_access: 'It ran under full access, which is off.',
  not_free: 'It does more now than what needs no question.',
  unwanted: 'What it was made for has ended.',
  expired: 'Its time is over.',
};
