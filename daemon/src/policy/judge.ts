import type { ApprovalDecision, Condition, GrantSwitch } from '@xinu/proto';
import type { Case } from './case.ts';
import { asksOf } from './asks.ts';
import { floorOf } from './floor.ts';
import {
  type GrantRow,
  type Match,
  type Need,
  type Which,
  coversDisclosureTo,
  matchGrant,
} from './grants.ts';
import { canCover } from './mandates/terms.ts';
import type { Outward } from './composed.ts';
import { accessOf, isMet, leavesOwner, startsByItself } from './kinds.ts';
import { mcpServer } from './settings.ts';
import { type Fired, blockOf, carriesOn, doubtOf, startOf } from './steps.ts';
import { tightenersOf } from './tighteners.ts';
import type { Decision } from './types.ts';

/** More text than this cannot be read on a card, so it cannot be approved there. */
export const MAX_SHOWN_BYTES = 64 * 1024;

export interface Judged {
  decision: Decision;
  /** For `policy_log`: every rule that fired, with what it answered, also those that only note something. */
  log: (Fired & { answer: Decision['answer'] })[];
  /** A grant fits, but a limit of it is reached. */
  limited: Match['limited'];
  /** What the model itself would send to a site. */
  outward: Outward[];
}

export const blockedBy = (rule: Fired, outward: Outward[] = []): Judged => ({
  decision: {
    ...{ answer: 'block', floor: false, rules: [rule], covers: [], earlier: [], choices: [] },
  },
  log: [{ ...rule, answer: 'block' }],
  limited: null,
  outward,
});

/**
 * Steps 1 to 7 of R-020 in their order, for one action, from what the database says now. Synchronous, so that the
 * dispatch transaction can judge again. `grant`: which grant may answer the ask.
 */
export function judge(c: Case, o: { dataRoot: string; grant: Which }): Judged {
  const blocked = blockOf(c, { dataRoot: o.dataRoot, signed: false });
  if (blocked !== null) return blockedBy(blocked);

  // Somebody else could have written its words, so nothing signed beforehand lets it reach outside (R-264, R-541).
  const doubt = c.external ? doubtOf(c.t, c.run) : carriesOn(c) ? 'device_cap' : null;
  // What the owner chose with full access. A word of somebody else takes that away, too, and so does the end of the
  // device that began this (R-578). Work of a mandate never falls back to it (L42, rule 27).
  const access = doubt === null && !c.isLeftBehind && c.run.mandate === undefined ? accessOf(c) : null;
  const tight = tightenersOf(c, access);
  if (tight.address === 'masked') return blockedBy({ step: 7, ruleId: 'tight.address' });
  if (tight.address !== 'none' && tight.address !== 'logged')
    return blockedBy({ step: 7, ruleId: `tight.${tight.address}` }, tight.outward);
  if (tight.typed === 'refused') return blockedBy({ step: 7, ruleId: 'tight.typed_refused' }, tight.outward);

  const floor = floorOf(c, access);
  const met = floor.rules.filter((r) => isMet(access, r.ruleId));
  const asking = floor.rules.filter((r) => !met.includes(r));
  const start = startOf(c, doubt, access);
  const log: Judged['log'] = [
    ...met.map((r) => ({ ...r, answer: 'allow' as const })),
    ...asking.map((r) => ({ ...r, answer: 'ask' as const })),
    ...start.rules.map((r) => ({ ...r, answer: start.answer })),
  ];

  const asks = asksOf(asking);
  const onFloor = asks.some((a) => a.list === 'signature');
  const conditions = asks.flatMap((a) => (a.list === 'term' ? [a.condition] : []));
  // What a server may be told is covered by a grant of its own, which covers nothing else.
  const told = tight.disclosure === 'ask' && !onFloor && doubt === null && coversDisclosureTo(c);
  const need: Need = {
    tainted: tight.untrusted,
    disclosure: tight.disclosure === 'ask' && !told,
    conditions,
  };
  // What runs by itself, reaches others through a file, or cannot be undone with full access, is asked for each time: no
  // word given before answers it.
  const isEachTime =
    startsByItself(c) || leavesOwner(c) || (access?.goes === 'own' && access.asks !== undefined);
  const uncovered = tight.typed === 'ask' || tight.control || doubt !== null || isEachTime;
  const wanted = start.answer === 'ask' || need.tainted || need.disclosure || conditions.length > 0;
  const match: Match =
    onFloor || uncovered || !wanted ? { grant: null, limited: null } : matchGrant(c, need, o.grant);
  // What the term itself would cover is no other reason to ask, so that the card names the limit.
  const body = (match.grant ?? match.limited?.grant)?.body;
  if (match.grant !== null) log.push({ step: 6, ruleId: grantRule(match.grant), answer: 'allow' });
  if (match.limited !== null) log.push({ step: 6, ruleId: 'grant.limit', answer: 'ask' });

  const left = {
    tainted: need.tainted && body?.coversTainted !== true,
    disclosure: need.disclosure && body?.coversDisclosure !== true,
  };
  const step7: [string, boolean, boolean][] = [
    ['tight.untrusted', left.tainted, false],
    ['tight.address', false, tight.address === 'logged'],
    ['tight.typed', tight.typed === 'ask', false],
    ['tight.disclosure', left.disclosure, tight.disclosure === 'logged'],
    ['tight.control', tight.control, false],
  ];
  for (const [ruleId, asks, noted] of step7)
    if (asks || noted) log.push({ step: 7, ruleId, answer: asks ? 'ask' : 'allow' });

  // The owner has said "Always" to this tool of a server, and it asks only for what the chat has read since (R-539).
  const taskFirst = mcpServer(c.a.tool) !== null && match.grant !== null && (left.tainted || left.disclosure);
  const tightened = step7.some(([, asks]) => asks);
  const isFree = start.answer === 'allow' && conditions.length === 0;
  const allowed = !onFloor && !tightened && (isFree || match.grant !== null);
  const stopped = match.limited === null ? null : { ...match.limited, alone: !tightened };
  const covers: GrantSwitch[] = [
    ...(need.tainted ? (['tainted'] as const) : []),
    ...(need.disclosure ? (['disclosure'] as const) : []),
  ];
  return {
    decision: {
      ...{ answer: allowed ? 'allow' : 'ask', floor: onFloor },
      // Those that only note something would hide the one that asked.
      rules: log
        .filter((l) => l.answer === 'ask' || (l.step !== 7 && l.step !== 4))
        .map(({ step, ruleId }) => ({ step, ruleId })),
      covers: allowed || onFloor ? [] : covers,
      earlier: floor.copies.map((x) => x.id),
      ...(allowed && match.grant !== null ? { grantId: match.grant.id } : {}),
      ...choicesFor(c, allowed, { onFloor, uncovered, conditions, stopped, taskFirst }),
      ...(c.a.store === undefined ? {} : { store: c.a.store }),
      ...(c.a.audience === undefined ? {} : { audience: c.a.audience }),
    },
    log,
    limited: match.limited,
    outward: tight.outward,
  };
}

interface Asked {
  onFloor: boolean;
  uncovered: boolean;
  conditions: readonly Condition[];
  /** By which limit a fitting grant was stopped, and whether that is all there is to ask. */
  stopped: { grant: GrantRow; limit: string; alone: boolean } | null;
  /** Whether "for this task" is what a card offers first. */
  taskFirst: boolean;
}
function choicesFor(c: Case, allowed: boolean, o: Asked): Pick<Decision, 'choices' | 'limitedBy'> {
  if (allowed) return { choices: [] };
  const choices = choicesOf(c, o);
  const term = choices.includes('always') ? o.stopped?.grant.id : undefined;
  return { choices, ...(term === undefined ? {} : { limitedBy: term }) };
}
/**
 * What the owner can answer (rule 11), the one that a card offers first at the front. What cannot be shown whole can only
 * be refused.
 */
function choicesOf(c: Case, o: Asked): ApprovalDecision[] {
  if (shownText(c.a.payload) === null) return ['deny'];
  if (o.onFloor) return ['once', 'deny'];
  // Another term, or one for this task, would stand under the same limit. Only its own number can be changed.
  if (o.stopped !== null) {
    const { grant, limit, alone } = o.stopped;
    const mayGrow = limit === 'per_day' && alone && !o.uncovered && grant.body.mandateId !== undefined;
    return ['once', ...(mayGrow ? (['always'] as const) : []), 'deny'];
  }
  const [subject] = c.subjects;
  const isTerm = !o.uncovered && mayBeGranted(c) && subject !== undefined && canCover(subject, o.conditions);
  const more = isTerm ? (['always'] as const) : [];
  // Only a term answers a reason of step 4, and work of a mandate is answered by its sheet alone.
  if (o.conditions.length > 0) return ['once', ...more, 'deny'];
  const task = isTerm && c.run.mandate === undefined ? (['task'] as const) : [];
  return [
    ...(o.taskFirst ? [...task, 'once' as const] : ['once' as const, ...task]),
    ...more,
    'never',
    'deny',
  ];
}

const grantRule = ({ id, body }: GrantRow): string =>
  body.mandateId === undefined ? `grant.${id}` : `mandate.${body.mandateId}.${id}`;

/** From a card the owner grants one named thing; a whole mail contact, a site and a host only in Settings. */
function mayBeGranted(c: Case): boolean {
  const subject = c.subjects[0];
  switch (subject?.kind) {
    case 'conversation':
    case 'folder':
    case 'command':
    case 'app':
    case 'account':
    case 'job':
    case 'packages':
    case 'recipients':
    case 'errand':
      return true;
    case 'contact':
      return c.where.kind === 'apple_messages';
    // Classes are for a sheet, where the owner sees who is meant.
    case 'site':
    case 'people':
    case 'domain':
    case 'contacts_group':
    case 'wrote_first':
    case undefined:
      return false;
  }
}

/** The payload as the owner reads it, or null when it is too long or no text. */
export function shownText(payload: Uint8Array): string | null {
  if (payload.byteLength > MAX_SHOWN_BYTES) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload);
  } catch {
    return null;
  }
}
