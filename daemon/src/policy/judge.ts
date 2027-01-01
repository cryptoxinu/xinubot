import type { ApprovalDecision, Condition, GrantSwitch } from '@xinu/proto';
import type { Case } from './case.ts';
import { asksOf } from './asks.ts';
import { WHILE_CLOSED, isWhileClosed } from './closed-app.ts';
import { hasWeight, listens } from './free-list.ts';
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
import { type Errand, errandOf } from './errand.ts';
import { HEARD_OPEN, isHeardOpenly } from './heard.ts';
import {
  type AccessAnswer,
  accessOf,
  goesUnopened,
  isMet,
  isUnaskedPicture,
  leavesOwner,
  mayNotComeBack,
  movesRows,
  runsBrought,
  startsByItself,
} from './kinds.ts';
import { isPurchase } from './registries.ts';
import { mcpServer } from './settings.ts';
import { takesPrivate } from './disclosure.ts';
import { type Asking, answerOf, isAnswered, isByMandate, isSignedAgain, peopleOf } from './owner-order.ts';
import { PURCHASE, isPaidByRoutine } from './routine-pays.ts';
import { TEXT_WORK, installedText } from './text-work.ts';
import { standingOrderOf } from './standing-order.ts';
import { type Fired, blockOf, carriesOn, doubtOf, isHomeSheet, startOf } from './steps.ts';
import { type Tight, tightenersOf } from './tighteners.ts';
import type { Decision, OwnOrder } from './types.ts';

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
 * dispatch transaction can judge again. `grant`: which grant may answer the ask. `asIfInSession`: only to learn whether an
 * order of the owner would let it go. `sheet`: the hard blocks that the owner is asked about in place of a refusal (R-711).
 */
export function judge(
  c: Case,
  o: {
    dataRoot: string;
    grant: Which;
    asIfInSession?: true;
    sheet?: readonly Fired[];
  },
): Judged {
  const found = judgeAlone(c, o);
  const isTheirs = o.grant === undefined && c.a.own !== undefined && isByMandate(c, found.decision);
  const alone = isTheirs && answerOf(c).answer === 'ordered' ? withoutTerm(c, o, found) : found;
  const isLimited = isAtLinkLimit(alone.decision);
  const judged = isLimited ? judgeAlone(c, { ...o, mayOpenMore: true }) : alone;
  const { answer } = judged.decision;
  const asking = judged.log.filter((l) => l.answer === 'ask');
  if (answer === 'block' || (answer === 'allow' && !isLimited)) return alone;
  // A vault offer needs the owner's card, including the whole address. No automatic signature on it.
  if (asking.some((x) => x.ruleId === 'floor.credential_release')) return alone;
  // The owner sees each purchase that they order (R-711). Only a routine pays by the order that made it.
  const paysFor = c.a.pays !== undefined && asking.some(isOfPurchase);
  const { earlier } = judged.decision;
  if (!asking.every((x) => isAnswered(c, x, earlier) || (paysFor && isOfPurchase(x)))) return alone;
  if (paysFor) return byRoutine(c, alone, asking);
  const { own } = c.a;
  if (o.asIfInSession === true) return asOrdered(c, judged, null);
  const present = own !== undefined && answerOf(c).answer === 'ordered' ? own : null;
  const signed = isLimited ? null : bySignedText(c, alone, asking, present);
  if (signed !== null) return signed;
  if (present !== null)
    return isSignedAgain(c) ? signedByApp(c, alone, present) : asOrdered(c, judged, present);
  return isLimited ? alone : byRoutine(c, alone, asking);
}
const isOfPurchase = ({ ruleId }: Fired): boolean => ruleId === PURCHASE.ruleId;

/** A text whose order already has a signature that Xinu Host holds and checks again (R-734). Null: there is none for it. */
function bySignedText(
  c: Case,
  judged: Judged,
  asking: readonly Asking[],
  present: OwnOrder | null,
): Judged | null {
  if (
    !TEXT_WORK.open ||
    !isSignedAgain(c) ||
    c.send?.channel !== 'text' ||
    c.account?.kind !== 'apple_messages' ||
    c.a.tool !== 'draft_message' ||
    c.a.operation !== 'send' ||
    judged.decision.earlier.length > 0
  )
    return null;
  const order = present ?? standingOrderOf(c, asking);
  if (order === null) return null;
  if (installedText(c.t, c.run.id, c.send, order.message, c.a.payload, c.now) === null) return null;
  const by = present === null ? 'order.routine' : 'order.session';
  return asOrdered(c, judged, { ...order, signedText: true }, by);
}

function byRoutine(c: Case, judged: Judged, asking: readonly Asking[]): Judged {
  const isRepeat = asking.some((x) => x.ruleId === 'dup.recent');
  const standing = isRepeat || isSignedAgain(c) ? null : standingOrderOf(c, asking);
  return standing === null ? judged : asOrdered(c, judged, standing, 'order.routine');
}

/** As without the term that lets it go, where the order of the owner answers all that asks then. */
function withoutTerm(c: Case, o: Parameters<typeof judge>[1], found: Judged): Judged {
  const bare = judgeAlone(c, { ...o, grant: null });
  const asking = bare.log.filter((l) => l.answer === 'ask');
  return bare.decision.answer === 'ask' && asking.every((x) => isAnswered(c, x)) ? bare : found;
}

/** It still asks, and its card says that the app in front of the owner signs it without showing it. */
const signedByApp = (c: Case, alone: Judged, own: OwnOrder): Judged => ({
  ...alone,
  decision: { ...alone.decision, isOrdered: true, own: { ...own, sentTo: peopleOf(c).sort() } },
});

/** The owner has ordered it in their open app, now or with the routine, so what would have asked them is answered (R-703). */
function asOrdered(
  c: Case,
  judged: Judged,
  own: OwnOrder | null,
  ruleId: 'order.session' | 'order.routine' = 'order.session',
): Judged {
  const { store, audience } = judged.decision;
  const rule = { step: 7, ruleId } as const;
  return {
    decision: {
      ...{
        answer: 'allow',
        floor: false,
        rules: [rule],
        covers: [],
        earlier: judged.decision.earlier,
        choices: [],
      },
      ...(store === undefined ? {} : { store }),
      ...(audience === undefined ? {} : { audience }),
      ...(own === null
        ? {}
        : {
            own: {
              ...own,
              sentTo: peopleOf(c).sort(),
              ...(takesPrivate(c) ? { tookPrivate: true as const } : {}),
            },
          }),
    },
    log: [...judged.log.filter((l) => l.answer !== 'ask'), { ...rule, answer: 'allow' }],
    limited: null,
    outward: judged.outward,
  };
}

/** So many links of one source or work open by themselves. "Open every link in it" is an order of the owner for more. */
const LINK_LIMITS: ReadonlySet<string> = new Set(['tight.learned_source', 'tight.learned_run']);
export const isAtLinkLimit = ({ answer, rules }: Judged['decision']): boolean =>
  answer === 'block' && rules.some((r) => LINK_LIMITS.has(r.ruleId));

function judgeAlone(
  c: Case,
  o: {
    dataRoot: string;
    grant: Which;
    mayOpenMore?: true;
    sheet?: readonly Fired[];
  },
): Judged {
  const { sheet = isPaidByRoutine(c) ? [PURCHASE] : [] } = o;
  const blocked = blockOf(c, { dataRoot: o.dataRoot, signed: false, sheet });
  if (blocked !== null) return blockedBy(blocked);

  // Somebody else could have written its words, so nothing signed beforehand lets it reach outside (R-264, R-541).
  const heard = c.external || listens(c.a) ? doubtOf(c.t, c.run) : carriesOn(c) ? 'device_cap' : null;
  const isClosed = isWhileClosed(c);
  const errand = isClosed ? null : errandOf(c);
  const weighs = errand === null && hasWeight(c);
  const doubt =
    heard ??
    (isClosed && weighs ? WHILE_CLOSED : null) ??
    (weighs && isHeardOpenly(c.t, c.run) ? HEARD_OPEN : null);
  // What the owner chose with full access. A word of somebody else takes that away, too, and so does the end of the
  // device that began this (R-578). Work of a mandate never falls back to it (L42, rule 27).
  const access =
    doubt === null && !isClosed && !c.isLeftBehind && c.run.mandate === undefined ? accessOf(c) : null;
  const before = tightenersOf(c, access, null, o.mayOpenMore);
  const tight = errand === null ? before : tightenersOf(c, access, errand, o.mayOpenMore);
  if (tight.address === 'masked') return blockedBy({ step: 7, ruleId: 'tight.address' });
  const floor = floorOf(c, access);
  const met = floor.rules.filter((r) => isMet(access, r.ruleId));
  const asking = floor.rules.filter((r) => !met.includes(r));
  // The owner signs the one act that something of the vault goes into, with the whole address on the card. No word given
  // before answers that, so what the model wrote into the address is asked about there.
  const isSigned = asking.some((r) => r.ruleId === 'floor.credential_release');
  // Checkout reads the open tab. No address is composed or opened by this act. The order or
  // the one payment card below must cover the purchase at this origin.
  const atCheckout =
    isPurchase(c.where) &&
    c.a.risks.includes('purchase') &&
    c.a.pays !== undefined &&
    c.a.kept !== undefined &&
    c.a.address !== undefined &&
    URL.parse(c.a.address.url)?.origin === c.a.kept.at;
  if (
    tight.address !== 'none' &&
    tight.address !== 'logged' &&
    tight.address !== 'place' &&
    !isSigned &&
    !atCheckout
  )
    return blockedBy({ step: 7, ruleId: `tight.${tight.address}` }, tight.outward);
  if (tight.typed === 'refused') return blockedBy({ step: 7, ruleId: 'tight.typed_refused' }, tight.outward);

  const start = errand === null ? startOf(c, doubt, access) : startOfErrand(c, errand, before, access);
  if (start === null) return blockedBy({ step: 5, ruleId: 'errand.refused' }, tight.outward);
  const log: Judged['log'] = [
    ...sheet.map((r) => ({ ...r, answer: 'ask' as const })),
    ...met.map((r) => ({ ...r, answer: 'allow' as const })),
    ...asking.map((r) => ({ ...r, answer: 'ask' as const })),
    ...start.rules.map((r) => ({ ...r, answer: start.answer })),
    // The owner reads on each card of such work why nobody could know it for theirs.
    ...(isClosed && asking.length > 0 && doubt !== WHILE_CLOSED
      ? [{ step: 5 as const, ruleId: WHILE_CLOSED, answer: 'ask' as const }]
      : []),
  ];

  const asks = asksOf(asking);
  const isHome = isHomeSheet(sheet);
  // R-732: even opening the page without sending anything needs a fresh yes in either kind of chat.
  const homeOnce = isHome && (c.a.labels.private || c.a.labels.untrusted);
  const onFloor = (sheet.length > 0 && !isHome) || asks.some((a) => a.list === 'signature');
  const conditions = asks.flatMap((a) => (a.list === 'term' ? [a.condition] : []));
  // What a server may be told is covered by a grant of its own, which covers nothing else.
  const mayBeTold = tight.disclosure === 'ask' || tight.carries;
  // R-696: a standing permission to disclose does not include the owner's answers. Their current order still counts.
  const ownerWords = mayBeTold && c.a.labels.privateSources.some((s) => /^memory:.*:owner$/.test(s));
  const told = mayBeTold && !ownerWords && !onFloor && doubt === null && coversDisclosureTo(c);
  const isHeldBack =
    !told &&
    tight.disclosure !== 'ask' &&
    tight.carries &&
    !onFloor &&
    (ownerWords || isPromised(c, { ...start, tainted: tight.untrusted, conditions }));
  const need: Need = {
    tainted: tight.untrusted,
    disclosure: !told && (tight.disclosure === 'ask' || isHeldBack),
    conditions,
  };
  // What runs by itself, runs what others wrote, reaches others through a file, takes rows out online, is a picture that
  // nobody ordered, or cannot be undone, is asked for each time: no word given before answers it.
  const isEachTime =
    startsByItself(c) ||
    leavesOwner(c) ||
    movesRows(c) ||
    goesUnopened(c) ||
    runsBrought(c) ||
    isUnaskedPicture(c) ||
    mayNotComeBack(c) ||
    (access?.goes === 'own' && access.asks !== undefined);
  const uncovered =
    tight.typed === 'ask' ||
    tight.control ||
    tight.place ||
    doubt !== null ||
    isEachTime ||
    (ownerWords && need.disclosure);
  const wanted = isHome || start.answer === 'ask' || need.tainted || need.disclosure || conditions.length > 0;
  const match: Match =
    onFloor || homeOnce || uncovered || !wanted
      ? { grant: null, limited: null }
      : matchGrant(c, need, o.grant);
  const isLetIn = isHome && match.grant !== null;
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
    ['tight.address', false, tight.address !== 'none'],
    ['tight.typed', tight.typed === 'ask', tight.typed === 'logged'],
    ['tight.disclosure', left.disclosure, tight.disclosure === 'logged'],
    ['tight.control', tight.control, false],
    ['tight.place', tight.place, false],
  ];
  for (const [ruleId, asks, noted] of step7)
    if (asks || noted) log.push({ step: 7, ruleId, answer: asks ? 'ask' : 'allow' });

  // The owner has said "Always" to this tool of a server, and it asks only for what the chat has read since (R-539).
  const taskFirst = mcpServer(c.a.tool) !== null && match.grant !== null && (left.tainted || left.disclosure);
  const tightened = step7.some(([, asks]) => asks);
  const isFree = start.answer === 'allow' && conditions.length === 0 && !isHome;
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
      ...choicesFor(c, allowed, {
        ...{ onFloor, uncovered, conditions, stopped, taskFirst },
        ...{ isErrand: errand !== null, isPlace: tight.place },
        ...(isHome ? { home: homeOnce || need.tainted || need.disclosure ? 'once' : 'always' } : {}),
      }),
      ...(c.a.store === undefined ? {} : { store: c.a.store }),
      ...(c.a.audience === undefined ? {} : { audience: c.a.audience }),
    },
    log: isLetIn ? log.map((l) => (l.step === 1 ? { ...l, answer: 'allow' } : l)) : log,
    limited: match.limited,
    outward: tight.outward,
  };
}

/**
 * Whether something private asks here although nobody untrusted had a word (R-023). It does where a permission stands for
 * this act that does not cover it, in every mode, for that is what its line says. Where the act asks anyway the card
 * offers to cover it, as "Always" would not hold in such a chat otherwise.
 */
function isPromised(
  c: Case,
  o: { answer: 'allow' | 'ask'; tainted: boolean; conditions: readonly Condition[] },
): boolean {
  if (o.answer === 'ask' && mayBeGranted(c)) return true;
  const { grant, limited } = matchGrant(c, { ...o, disclosure: true }, undefined);
  const found = grant ?? limited?.grant;
  return found !== undefined && !found.body.coversDisclosure;
}

interface Asked {
  onFloor: boolean;
  uncovered: boolean;
  conditions: readonly Condition[];
  /** By which limit a fitting grant was stopped, and whether that is all there is to ask. */
  stopped: { grant: GrantRow; limit: string; alone: boolean } | null;
  /** Whether "for this task" is what a card offers first. */
  taskFirst: boolean;
  /** It only looks something up on a site: one card for the site, for this task, for good, or not. */
  isErrand: boolean;
  /** It opens a device at home: "always" is there only where nothing from outside or private stands in the chat (R-732). */
  home?: 'once' | 'always';
  /** It holds what lies around the owner, and is answered alone: no yes or no to it stands for another one. */
  isPlace: boolean;
}
function choicesFor(c: Case, allowed: boolean, o: Asked): Pick<Decision, 'choices' | 'limitedBy'> {
  if (allowed) return { choices: [] };
  const choices = choicesOf(c, o);
  const term = choices.includes('always') ? o.stopped?.grant.id : undefined;
  return { choices, ...(term === undefined ? {} : { limitedBy: term }) };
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

/**
 * What the owner can answer (rule 11), the one that a card offers first at the front. What cannot be shown whole can only
 * be refused.
 */
function choicesOf(c: Case, o: Asked): ApprovalDecision[] {
  if (shownText(c.a.payload) === null) return ['deny'];
  if (o.onFloor || o.isPlace) return ['once', 'deny'];
  // Another term, or one for this task, would stand under the same limit. Only its own number can be changed.
  if (o.stopped !== null) {
    const { grant, limit, alone } = o.stopped;
    const mayGrow = limit === 'per_day' && alone && !o.uncovered && grant.body.mandateId !== undefined;
    return ['once', ...(mayGrow ? (['always'] as const) : []), 'deny'];
  }
  if (o.isErrand && o.conditions.length === 0) return ['task', 'always', 'never', 'deny'];
  const [subject] = c.subjects;
  if (o.home !== undefined) {
    const mayStay = o.home === 'always' && !o.uncovered && o.conditions.length === 0 && subject !== undefined;
    return ['once', ...(mayStay ? (['always'] as const) : []), 'deny'];
  }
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
    case 'calendar':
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
