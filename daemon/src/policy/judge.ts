import type { ApprovalDecision, GrantSwitch } from '@xinu/proto';
import type { Case } from './case.ts';
import { signedAheadCovers } from './floor.data.ts';
import { floorOf } from './floor.ts';
import { type Match, type Which, coversDisclosureTo, matchGrant } from './grants.ts';
import type { Outward } from './composed.ts';
import { type Errand, errandOf } from './errand.ts';
import { type AccessAnswer, accessOf, isMet, startsByItself } from './kinds.ts';
import { mcpServer } from './settings.ts';
import { type Fired, blockOf, carriesOn, doubtOf, startOf } from './steps.ts';
import { type Tight, tightenersOf } from './tighteners.ts';
import type { Decision } from './types.ts';

/** More text than this cannot be read on a card, so it cannot be approved there. */
export const MAX_SHOWN_BYTES = 64 * 1024;

export interface Judged {
  decision: Decision;
  /** For `policy_log`: every rule that fired, with what it answered, also those that only note something. */
  log: (Fired & { answer: Decision['answer'] })[];
  /** A grant fits, but its registered limit is reached. */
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
  // What the owner chose with full access. A word of somebody else takes that away, too.
  const access = doubt === null ? accessOf(c) : null;
  const errand = errandOf(c);
  const before = tightenersOf(c, access);
  const tight = errand === null ? before : tightenersOf(c, access, errand);
  if (tight.address === 'masked') return blockedBy({ step: 7, ruleId: 'tight.address' });
  if (tight.address !== 'none' && tight.address !== 'logged')
    return blockedBy({ step: 7, ruleId: `tight.${tight.address}` }, tight.outward);
  if (tight.typed === 'refused') return blockedBy({ step: 7, ruleId: 'tight.typed_refused' }, tight.outward);

  const floor = floorOf(c, access);
  const met = floor.rules.filter((r) => isMet(access, r.ruleId));
  const asking = floor.rules.filter((r) => !met.includes(r));
  const start = errand === null ? startOf(c, doubt, access) : startOfErrand(c, errand, before, access);
  if (start === null) return blockedBy({ step: 5, ruleId: 'errand.refused' }, tight.outward);
  const log: Judged['log'] = [
    ...met.map((r) => ({ ...r, answer: 'allow' as const })),
    ...asking.map((r) => ({ ...r, answer: 'ask' as const })),
    ...start.rules.map((r) => ({ ...r, answer: start.answer })),
  ];

  const onFloor = asking.some((r) => !signedAheadCovers(r.ruleId));
  // What a server may be told is covered by a grant of its own, which covers nothing else.
  const told = tight.disclosure === 'ask' && !onFloor && doubt === null && coversDisclosureTo(c);
  const need = { tainted: tight.untrusted, disclosure: tight.disclosure === 'ask' && !told };
  // What runs by itself, or cannot be undone with full access, is asked for each time: no word given before answers it.
  const isEachTime = startsByItself(c) || (access?.goes === 'own' && access.asks !== undefined);
  const uncovered = tight.typed === 'ask' || tight.control || doubt !== null || isEachTime;
  const wanted = start.answer === 'ask' || need.tainted || need.disclosure;
  const match: Match =
    onFloor || uncovered || !wanted ? { grant: null, limited: null } : matchGrant(c, need, o.grant);
  const body = match.grant?.body;
  if (match.grant !== null) log.push({ step: 6, ruleId: `grant.${match.grant.id}`, answer: 'allow' });
  if (match.limited !== null) log.push({ step: 6, ruleId: 'grant.limit', answer: 'ask' });

  const left = {
    tainted: need.tainted && body?.coversTainted !== true,
    disclosure: need.disclosure && body?.coversDisclosure !== true,
  };
  const step7: [string, boolean, boolean][] = [
    ['tight.untrusted', left.tainted, false],
    ['tight.address', false, tight.address === 'logged'],
    ['tight.typed', tight.typed === 'ask', tight.typed === 'logged'],
    ['tight.disclosure', left.disclosure, tight.disclosure === 'logged'],
    ['tight.control', tight.control, false],
  ];
  for (const [ruleId, asks, noted] of step7)
    if (asks || noted) log.push({ step: 7, ruleId, answer: asks ? 'ask' : 'allow' });

  // The owner has said "Always" to this tool of a server, and it asks only for what the chat has read since (R-539).
  const taskFirst = mcpServer(c.a.tool) !== null && match.grant !== null && (left.tainted || left.disclosure);
  const tightened = step7.some(([, asks]) => asks);
  const allowed = !onFloor && !tightened && (start.answer === 'allow' || match.grant !== null);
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
      choices: allowed
        ? []
        : errand !== null && !onFloor
          ? errandChoices(c)
          : choicesOf(c, { onFloor, uncovered, taskFirst }),
      ...(c.a.store === undefined ? {} : { store: c.a.store }),
      ...(c.a.audience === undefined ? {} : { audience: c.a.audience }),
    },
    log,
    limited: match.limited,
    outward: tight.outward,
  };
}

/**
 * Step 5 of an act that only looks something up: the owner's yes for the task lets it go in every mode that reaches this
 * step. Without one it asks where it would have asked, once for the site and not for each act. Null: the owner said no.
 */
function startOfErrand(
  c: Case,
  errand: Errand,
  before: Tight,
  access: AccessAnswer | null,
): ReturnType<typeof startOf> | null {
  if (errand.yes !== null) return { answer: 'allow', rules: [{ step: 5, ruleId: `errand.${errand.yes}` }] };
  const mode = startOf(c, null, access);
  const isOver = before.typed === 'ask' || before.typed === 'refused';
  if (mode.answer === 'allow' && !before.untrusted && !isOver && before.disclosure !== 'ask') return mode;
  return errand.isRefused ? null : { answer: 'ask', rules: [{ step: 5, ruleId: 'errand.site' }] };
}
/** One card for the site: for this task, for good, or not. */
const errandChoices = (c: Case): ApprovalDecision[] =>
  shownText(c.a.payload) === null ? ['deny'] : ['task', 'always', 'never', 'deny'];

/**
 * What the owner can answer (rule 11), the one that a card offers first at the front. What cannot be shown whole can only
 * be refused.
 */
function choicesOf(
  c: Case,
  o: { onFloor: boolean; uncovered: boolean; taskFirst: boolean },
): ApprovalDecision[] {
  if (shownText(c.a.payload) === null) return ['deny'];
  if (o.onFloor) return ['once', 'deny'];
  if (o.uncovered || !mayBeGranted(c)) return ['once', 'never', 'deny'];
  return [
    ...(o.taskFirst ? (['task', 'once'] as const) : (['once', 'task'] as const)),
    'always',
    'never',
    'deny',
  ];
}

/** From a card the owner grants one named thing; a whole mail contact, a site and a host only in Settings. */
function mayBeGranted(c: Case): boolean {
  const subject = c.subjects[0];
  switch (subject?.kind) {
    case 'conversation':
    case 'folder':
    case 'command':
    case 'app':
    case 'account':
      return true;
    case 'contact':
      return c.where.kind === 'apple_messages';
    case 'site':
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
