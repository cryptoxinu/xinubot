import type {
  GrantBody,
  GrantSwitch,
  Json,
  JsonObject,
  MandateBody,
  MandateBound,
  MandateChange,
  MandateDraft,
  MandateOffer,
  MandateTerm,
  TermDraft,
} from '@xinu/proto';
import { canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import { attendedTime } from '../../engine/periods.ts';
import { type Reader, epochOf } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import type { Row } from '../../store/index.ts';
import { findAccount, sameJson } from '../case.ts';
import { oddCharacters } from '../odd-characters.ts';
import {
  DISCLOSE,
  type GrantRow,
  accountOf,
  bindingOf,
  checkGrant,
  closedFolderOf,
  longestTerm,
  readGrant,
  toolDigestOf,
} from '../grants.ts';
import { mint } from '../minting.ts';
import { bareSubject } from '../readers.ts';
import { isHelperGated } from '../registries.ts';
import { ceilingOf } from '../signed-items.ts';
import { perDayOf, usedToday } from './counts.ts';
import { groupOn } from './groups.ts';
import { type Mandate, digestOf, goneSigner, termRows } from './rows.ts';
import { numbersFor, wholeTerm } from './terms.ts';

const DAY_MS = 24 * 60 * 60_000;
/** 07, section 13.3. */
export const MANDATE_MS = 90 * DAY_MS;
export const LONGEST_MS = 365 * DAY_MS;
/** As long as it counts: what the owner has signed goes on while they are away, unless they choose fewer days (R-707). */
const AWAY_DAYS = MANDATE_MS / DAY_MS;
export const MAX_TERMS = 40;
/** As long as an offer moves its end by less than this, it stays as another device may have it open. */
const SAME_END_MS = DAY_MS;
const EVERYDAY = 'What you allowed from now on.';
/** The form that is signed has numbers, and nothing reads those of an everyday sheet (07, section 13.3). */
const NO_AMOUNT = { modelDayMicro: 0, modelMonthMicro: 0 };
const NO_REACH = { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 };

/** What a draft asks for: of a device or a bot in typed fields, and by code which terms to sign again. */
export type Want = MandateDraft & {
  again?: string[];
  purposeBy?: 'owner' | 'bot';
  /** What a renewal is offered for, by name, so that it is not offered again once the owner put it away. */
  due?: string[];
  /**
   * The server of the card on which the owner is asked whether it may be told what the chat has read (R-027, R-539). That
   * question comes up only beside outside content, so this one term may stand there, and no other that tells.
   */
  tells?: string;
  /** Which switches the owner may turn on for the terms that are added. They begin turned off. */
  switches?: GrantSwitch[];
  /** The shared mandate that a private talk wanted to change: this sheet is one of its own instead (`own.ts`). */
  from?: string;
};
export type Why = MandateOffer['why'];

export interface Drawn {
  pendingId: string;
  why: Why;
  want: Want;
  base: Mandate | null;
  mandateId: string;
  /** Where the wish came from, and whether what stands around it was written by others. */
  source?: string;
  untrusted: boolean;
  /** The offer of before, whose grants are kept while they still say the same. */
  last: MandateOffer | null;
  now: number;
  newId: ReturnType<typeof idMaker>;
}

const wrong = (why: string, more: Record<string, string | number> = {}): never => {
  throw new XinuError('invalid_argument', why, more);
};
const kindOf = (r: Reader, b: Pick<GrantBody, 'subject'>): string | null => {
  const account = accountOf(b.subject);
  return account === null ? null : (findAccount(r, account)?.kind ?? null);
};
export const termKey = (b: Pick<TermDraft, 'tool' | 'operation' | 'subject'>): string =>
  canonicalJson([b.tool, b.operation, bareSubject(b.subject)] as Json);

export interface Standing {
  g: GrantRow;
  digest: string;
}

/** The complete sheet that would result, with what is to be signed anew, worked out by code from typed fields alone. */
export function drawOffer(r: Reader, d: Drawn): MandateOffer {
  const { want, base, now } = d;
  // Whoever signs it is there.
  const at = attendedTime(r, now);
  const end = want.notAfter ?? (base === null || isRenewed(d) ? at + lengthOf(d) : base.notAfter);
  if (end <= at || end > at + LONGEST_MS) wrong('a mandate ends within a year');
  const sheet = sheetOf(r, d, sameEnd(d, end));
  const holding = base === null ? [] : countingTerms(r, base, at);
  const gone = new Set([...(want.remove ?? []), ...(want.again ?? [])]);
  const kept = holding.filter(({ g }) => !gone.has(g.id));
  const removed = holding.filter(({ g }) => want.remove?.includes(g.id) === true);
  const fresh = [
    ...(want.again ?? []).flatMap((id) => againTerm(r, d, id, at) ?? []),
    ...(want.add ?? []).map((x) => newTerm(r, d, wholeTerm(x), { kept, removed }, at)),
  ];
  const replaced = new Set(fresh.map((x) => x.replaces));
  const stays = kept.filter(({ g }) => !replaced.has(g.id));
  if (new Set(fresh.map((x) => termKey(x.grant))).size !== fresh.length)
    wrong('a sheet names each term once');
  const count = stays.length + fresh.length;
  if (count === 0) wrong('a mandate has at least one term');
  if (count > MAX_TERMS)
    throw new XinuError('conflict', `a mandate has at most ${MAX_TERMS} terms`, { reason: 'sheet_full' });
  const asItWas = (grant: string): MandateTerm | undefined =>
    d.last?.terms.find((x) => x.grant.grantId === grant);
  const terms = [
    ...stays.map(({ g, digest }): MandateTerm => ({ grant: g.body, digest, ...shown(r, g, at) })),
    ...fresh.map((x) => sameGrant(d, x)),
  ].map((x) => ({ ...x, ...groupOn(r, x.grant.subject, asItWas(x.grant.grantId)) }));
  sheet.grants = terms.map((x) => x.digest ?? '');
  assertForm(sheet);
  return {
    ...{ pendingId: d.pendingId, why: d.why, baseRevision: base?.revision ?? 0, sheet, terms },
    changes: [...fieldChanges(base, sheet), ...termChanges(r, base, terms)],
    bounds: boundsOf(r, sheet, terms),
    ...(d.source === undefined ? {} : { source: d.source }),
    ...(d.untrusted ? { untrusted: true } : {}),
    ...warningsOf(sheet, terms),
    ...signerOf(r, d),
  };
}

/** The same words as on the card of an act, for the names that somebody else may have chosen. */
function warningsOf(s: MandateBody, terms: readonly MandateTerm[]): Pick<MandateOffer, 'warnings'> {
  const target = { subjects: terms.map((x) => ({ ...x.grant.subject })), reach: { ...s.reach } };
  const warnings = oddCharacters(s.purpose, { target: target as unknown as JsonObject, words: [] });
  return warnings.length === 0 ? {} : { warnings };
}

/** The device that had signed it, or a term that is signed again, when that was removed since. */
function signerOf(r: Reader, { base, want }: Drawn): Pick<MandateOffer, 'signer'> {
  const signer = goneSigner(r, base?.id ?? null, want.again ?? []);
  return signer === null ? {} : { signer };
}

const RENEWED: ReadonlySet<Why> = new Set(['renewal', 'restore', 'adoption', 'signer']);
const isRenewed = ({ why }: Drawn): boolean => RENEWED.has(why);
/** As long as it was signed for, but not as long as a device wanted that was removed since. */
const lengthOf = ({ base, why }: Drawn): number => {
  if (base === null || why === 'signer') return MANDATE_MS;
  const { notAfter } = parseSignedBody(base.signed.body, ['mandate']);
  return Math.min(LONGEST_MS, Math.max(MANDATE_MS, notAfter - base.issuedAt));
};
const sameEnd = ({ last, want }: Drawn, end: number): number => {
  const before = last?.sheet.notAfter;
  const isClose =
    before !== undefined && want.notAfter === undefined && end >= before && end - before < SAME_END_MS;
  return isClose ? before : end;
};

function sheetOf(r: Reader, d: Drawn, notAfter: number): MandateBody {
  const { want, base } = d;
  const everyday = base?.everyday ?? want.everyday === true;
  if (everyday && want.balance !== undefined)
    wrong('what is allowed from now on counts under the limits for all bots, and has no amount of its own');
  const purpose =
    want.purpose ?? base?.purpose ?? (everyday ? EVERYDAY : wrong('a mandate says what it is for'));
  if (purpose.trim() === '' || /[\p{Cc}\u2028\u2029]/u.test(purpose))
    wrong('a purpose is one sentence on one line');
  const source = base === null ? d.source : base.source;
  const purposeBy = (want.purpose === undefined ? base?.purposeBy : want.purposeBy) ?? 'owner';
  return {
    ...{ v: 1, kind: 'mandate', expiresAt: 0, epoch: epochOf(r), deviceId: '', nonce: '' },
    ...{ pendingId: d.pendingId, mandateId: d.mandateId, version: (base?.version ?? 0) + 1 },
    ...{ baseRevision: base?.revision ?? 0, bot: want.bot, space: want.space, everyday, purpose },
    ...{ purposeBy, ...(source === undefined ? {} : { source }), grants: [] },
    ...{
      reach: want.reach ?? base?.reach ?? NO_REACH,
      balance: everyday ? NO_AMOUNT : (want.balance ?? base?.balance ?? around(r, want.bot)),
    },
    ...{
      report: want.report ?? base?.report ?? 'brief',
      awayDays: want.awayDays ?? base?.awayDays ?? AWAY_DAYS,
    },
    notAfter,
  };
}
/** The limits that enclose the bot already. Without them nothing that costs money goes out at all. */
const around = (r: Reader, bot: string): MandateBody['balance'] => {
  const month = ceilingOf(r, 'month') ?? 0;
  const day = Math.min(ceilingOf(r, 'day') ?? 0, ceilingOf(r, `bot_day:${bot}`) ?? Infinity, month);
  return { modelDayMicro: day, modelMonthMicro: month };
};

function assertForm(sheet: MandateBody): void {
  try {
    // The check of a signed body, so that what the device signs is known to pass it.
    parseSignedBody(canonicalJson(sheet as unknown as Json), ['mandate']);
  } catch {
    wrong('this is no sheet of a mandate');
  }
}

/** The terms that count now, as they were signed. */
export function countingTerms(r: Reader, base: Mandate, at: number): Standing[] {
  return termRows(r, base.id).flatMap((row: Row) => {
    try {
      const g = readGrant(row);
      checkGrant(r, g, at);
      // It gives nothing, and a folder that the owner shares again has another id.
      if (closedFolderOf(r, g.body) !== null) return [];
      return [{ g, digest: digestOf(row) }];
    } catch {
      return []; // it allows nothing now, and an unasked signature does not bring it back
    }
  });
}
const shown = (r: Reader, g: GrantRow, at: number): Partial<MandateTerm> => ({
  ...(g.perDay === undefined ? {} : { usedToday: finite(usedToday(r, g.line, at), g.perDay) }),
  ...(isHelperGated({ ...g.body, kind: kindOf(r, g.body) }) ? { helperChecks: true } : {}),
});
/** Where nobody knows, everything counts as used. */
export const finite = (used: number, most: number): number => (Number.isFinite(used) ? used : most);

/**
 * One that is there already for the same act is signed again with both, and ends (R-153, point 1). One that the same
 * draft takes away adds nothing, so that the new one can say less, but its numbers and what was used of them go on.
 */
function newTerm(
  r: Reader,
  d: Drawn,
  x: TermDraft,
  { kept, removed }: Record<'kept' | 'removed', readonly Standing[]>,
  at: number,
): MandateTerm {
  const same = ({ g }: Standing): boolean => termKey(g.body) === termKey(x);
  const there = kept.find(same)?.g;
  const replaces = there ?? removed.find(same)?.g;
  const old = there?.body;
  // Under any name: the switch, the operation that tells by itself, or a term that has the switch turned on already.
  const isAsked = x.operation === DISCLOSE && x.tool === d.want.tells;
  const tells =
    x.coversDisclosure === true || old?.coversDisclosure === true || (x.operation === DISCLOSE && !isAsked);
  if (d.untrusted && tells) wrong('what outside content asked for cannot allow telling something private');
  const covers = [...new Set([...(old?.covers ?? []), ...(x.covers ?? [])])].sort();
  return mintTerm(r, d, at, {
    ...{ tool: x.tool, operation: x.operation, subject: x.subject, covers },
    // What the owner gives now, else what they gave before, else what every new one has.
    ...{ ...numbersFor(x.subject, covers), ...numbersOf(replaces), ...numbersOf(x) },
    ...(x.errand === undefined ? {} : { errand: x.errand }),
    ...(x.codeSource === undefined ? {} : { codeSource: x.codeSource }),
    tainted: x.coversTainted === true || old?.coversTainted === true,
    disclosure: x.coversDisclosure === true || old?.coversDisclosure === true,
    ...(replaces === undefined ? {} : { replaces }),
  });
}

/** A term, or a grant from before mandates, with what it allowed or less. Null for one that is used up or whose account is gone. */
function againTerm(r: Reader, d: Drawn, id: string, at: number): MandateTerm | null {
  const row = r.prepare("SELECT * FROM grants WHERE id = ? AND state <> 'revoked'").get([id]);
  if (row === undefined) return null;
  let g: GrantRow;
  try {
    g = readGrant(row);
  } catch {
    return null; // a row that says something else than was signed is not signed again
  }
  const { body, uses } = g;
  const account = accountOf(body.subject);
  if (account !== null && findAccount(r, account) === null) return null;
  if (closedFolderOf(r, body) !== null) return null;
  if (body.maxUses !== undefined && uses >= body.maxUses) return null;
  // Of a tool that is another one now it is not offered again: whoever wants it says so at the next question (R-539).
  if (toolDigestOf(r, body) !== body.toolDigest) return null;
  return mintTerm(r, d, at, {
    ...{ tool: body.tool, operation: body.operation, subject: body.subject, covers: body.covers ?? [] },
    ...{ ...numbersFor(body.subject, body.covers ?? []), ...numbersOf(g) },
    ...(body.errand === undefined ? {} : { errand: body.errand }),
    ...(body.codeSource === undefined ? {} : { codeSource: body.codeSource }),
    ...(body.maxUses === undefined ? {} : { maxUses: body.maxUses - uses }),
    ...{ tainted: body.coversTainted, disclosure: body.coversDisclosure, replaces: g },
  });
}

const numbersOf = (x?: Pick<GrantRow, 'perDay' | 'sameText'>): Pick<GrantRow, 'perDay' | 'sameText'> => ({
  ...(x?.perDay === undefined ? {} : { perDay: x.perDay }),
  ...(x?.sameText === undefined ? {} : { sameText: x.sameText }),
});

interface NewTerm extends Pick<
  GrantBody,
  'tool' | 'operation' | 'subject' | 'covers' | 'perDay' | 'sameText' | 'errand' | 'codeSource' | 'maxUses'
> {
  tainted: boolean;
  disclosure: boolean;
  replaces?: GrantRow;
}
function mintTerm(r: Reader, d: Drawn, at: number, x: NewTerm): MandateTerm {
  const { tool, operation, subject, codeSource, tainted, disclosure, replaces, ...term } = x;
  const { bot, space } = d.want;
  for (const id of [accountOf(subject), codeSource ?? null]) {
    if (id === null) continue;
    const account = findAccount(r, id);
    if (account === null) throw new XinuError('not_found', 'no such account');
    if (account.space !== space) wrong('the account is of another space');
  }
  const kind = kindOf(r, { subject });
  const where = { tool, operation, kind };
  const toolDigest = toolDigestOf(r, where);
  if (toolDigest === null)
    throw new XinuError('superseded', 'this tool is not what you have signed, so there is nothing to allow');
  const grant: GrantBody = {
    ...mint({
      ...{ grantId: d.newId('grt'), tool, operation, subject, binding: bindingOf(r, subject), bot, space },
      ...{ epoch: epochOf(r), notAfter: at + longestTerm(where) },
      ...(codeSource === undefined ? {} : { codeSource }),
      toolDigest,
      term: { mandateId: d.mandateId, ...term },
    }),
    ...{ coversTainted: tainted, coversDisclosure: disclosure },
  };
  return {
    ...{ grant, switches: switchesOf(d, x) },
    ...(replaces === undefined ? {} : { replaces: replaces.id, ...shown(r, replaces, at) }),
    ...(isHelperGated(where) ? { helperChecks: true } : {}),
  };
}

/** What the term covers already, and for a new one what the owner may turn on. */
function switchesOf({ want, untrusted }: Drawn, { tainted, disclosure }: NewTerm): GrantSwitch[] {
  const more = want.switches ?? [];
  return [
    ...(tainted || more.includes('tainted') ? (['tainted'] as const) : []),
    ...(disclosure || (more.includes('disclosure') && !untrusted) ? (['disclosure'] as const) : []),
  ];
}

/** A grant that was offered already stays the one to sign, so that what another device has open still counts. */
function sameGrant(d: Drawn, x: MandateTerm): MandateTerm {
  const bare = (b: GrantBody): Json => ({ ...b, grantId: '', notAfter: 0 }) as unknown as Json;
  const before = d.last?.terms.find(
    (y) =>
      y.digest === undefined &&
      y.replaces === x.replaces &&
      sameJson(bare(y.grant), bare(x.grant)) &&
      x.grant.notAfter - y.grant.notAfter < SAME_END_MS,
  );
  return before === undefined ? x : { ...x, grant: before.grant };
}

const change = (field: string, from: unknown, to: unknown): MandateChange[] =>
  sameJson(from ?? null, to ?? null)
    ? []
    : [{ field, from: (from ?? null) as Json, to: (to ?? null) as Json }];

/** What differs from the sheet that holds now, field by field. */
function fieldChanges(base: Mandate | null, s: MandateBody): MandateChange[] {
  const reach = Object.keys({ ...base?.reach, ...s.reach }) as (keyof MandateBody['reach'])[];
  return [
    ...change('purpose', base?.purpose, s.purpose),
    ...reach.flatMap((k) => change(`reach.${k}`, base?.reach[k] ?? empty(s.reach[k]), s.reach[k])),
    ...(s.everyday
      ? []
      : [
          ...change('balance.modelDayMicro', base?.balance.modelDayMicro, s.balance.modelDayMicro),
          ...change('balance.modelMonthMicro', base?.balance.modelMonthMicro, s.balance.modelMonthMicro),
        ]),
    ...change('report', base?.report, s.report),
    ...change('awayDays', base?.awayDays, s.awayDays),
    ...change('notAfter', base?.notAfter, s.notAfter),
  ];
}
const empty = (v: unknown): Json => (Array.isArray(v) ? [] : typeof v === 'number' ? 0 : null);

const termText = (b: GrantBody, g: Pick<GrantRow, 'perDay' | 'sameText'> = b): Json =>
  ({
    ...{ tool: b.tool, operation: b.operation, subject: b.subject, covers: b.covers ?? [] },
    ...(g.perDay === undefined ? {} : { perDay: g.perDay }),
    ...(g.sameText === undefined ? {} : { sameText: g.sameText }),
    ...(b.maxUses === undefined ? {} : { maxUses: b.maxUses }),
    ...{ coversTainted: b.coversTainted, coversDisclosure: b.coversDisclosure },
  }) as unknown as Json;
/** Which terms come, go or change. One that is only signed again for a later end changes nothing else. */
function termChanges(r: Reader, base: Mandate | null, terms: readonly MandateTerm[]): MandateChange[] {
  const before = new Map(
    (base === null ? [] : termRows(r, base.id)).flatMap((row): [string, Json][] => {
      try {
        const g = readGrant(row);
        return [[g.id, termText(g.body, g)]];
      } catch {
        return [];
      }
    }),
  );
  const stay = new Set(terms.map((x) => (x.digest === undefined ? x.replaces : x.grant.grantId)));
  return [
    ...terms.flatMap((x) =>
      x.digest === undefined ? change('term', before.get(x.replaces ?? ''), termText(x.grant)) : [],
    ),
    ...[...before].flatMap(([id, was]) => (stay.has(id) ? [] : change('term', was, null))),
  ];
}

/** Where a limit around the mandate is tighter than a number on it: what counts then, and which limit it is (R-157). */
function boundsOf(r: Reader, s: MandateBody, terms: readonly MandateTerm[]): MandateBound[] {
  const money = (field: string, value: number, limits: readonly string[]): MandateBound[] => {
    const [least] = limits
      .flatMap((limit) => {
        const ceiling = ceilingOf(r, limit);
        return ceiling === null ? [] : [{ limit, value: ceiling }];
      })
      .sort((a, b) => a.value - b.value);
    return s.everyday || least === undefined || least.value >= value ? [] : [{ field, ...least }];
  };
  return [
    ...money('balance.modelDayMicro', s.balance.modelDayMicro, ['day', `bot_day:${s.bot}`]),
    ...money('balance.modelMonthMicro', s.balance.modelMonthMicro, ['month']),
    ...terms.flatMap(({ grant }) => {
      const most = perDayOf(
        r,
        { body: grant, ...(grant.perDay === undefined ? {} : { perDay: grant.perDay }) },
        kindOf(r, grant),
      );
      return most === null || most.limit === 'per_day'
        ? []
        : [{ field: `term.${grant.grantId}.perDay`, value: most.perDay, limit: most.limit }];
    }),
  ];
}
