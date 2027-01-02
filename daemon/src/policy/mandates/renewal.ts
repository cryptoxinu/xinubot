import { noticeThread } from '../../engine/health.ts';
import { attendedTime } from '../../engine/periods.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Row, Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { type For, audienceOfCard, forDraft, isThere, openTalkFor } from './audience.ts';
import { type Draft, closeDraft, draftsWhere, settleCard } from './drafts.ts';
import { MAX_TERMS, type Want, type Why } from './draw.ts';
import type { MandateParts } from './parts.ts';
import { type Mandate, everydayOf, findMandate, goneSigner, mandateOf, termRows } from './rows.ts';
import { draw } from './stage.ts';

/** How long before its end a mandate or a term is offered again (07, section 13.3). */
const LEAD_MS = 7 * 24 * 60 * 60_000;
/** Sheets on one card. The rest comes when these have their answer. */
const MAX_SHEETS = 10;
const NO_LABELS = { spaces: [], private: false, untrusted: false, privateSources: [] };
const WHYS = "('renewal', 'adoption', 'restore', 'signer')";

/** A sheet that should be signed again, with everything that makes it so. */
interface Due {
  bot: string;
  space: string;
  mandate: Mandate | null;
  why: Why;
  /** The terms, or the grants from before mandates, that it signs again. */
  again: string[];
  /** Names of what is due, so that what the owner put away once is not offered again. */
  names: string[];
  /** The mandate itself ends or is suspended, and not only terms of it. */
  isWhole: boolean;
  at: number;
}

/**
 * Rule 24: one open card offers what ends within a week, what waits for a signature since its end, a restore or since its
 * key has gone, and what the owner had signed before there were mandates (rule 33). What a device had signed that was
 * removed since stands on a card of its own, with its own reason, and is never signed among others. What is private is
 * offered in a talk of its device, and to nobody once that device is removed.
 */
export function refresh(p: MandateParts, t: Tx): void {
  const now = attendedTime(t, p.clock.now());
  putInPlace(p, t);
  const open = draftsWhere(t, `state = 'open' AND why IN ${WHYS}`);
  const wanted = dueOf(t, now)
    .filter((d) => p.bots.canHold(t, d.bot, d.space))
    .filter((d) => isThere(t, forDue(d)) && !wasPutAway(t, d));
  const isAlone = (d: Due): boolean => d.why === 'signer';
  const kept = [
    ...[
      ...Map.groupBy(
        wanted.filter((d) => !isAlone(d)),
        forDue,
      ).values(),
    ].flatMap((due) => offerOn(p, t, open, due.slice(0, MAX_SHEETS))),
    ...wanted
      .filter(isAlone)
      .slice(0, MAX_SHEETS)
      .flatMap((d) => offerOn(p, t, open, [d])),
  ];
  const gone = open.filter((d) => !kept.includes(d.id));
  for (const { id } of gone) closeDraft(t, id, 'lapsed', { by: null, at: p.clock.now() });
  // Also a card from which the sheets have moved to another one.
  const used = new Set(draftsWhere(t, "state = 'open'").flatMap((d) => d.cardId ?? []));
  const moved = open.filter((d) => d.cardId !== undefined && !used.has(d.cardId));
  for (const card of new Set([...gone, ...moved].flatMap((d) => d.cardId ?? []))) settleCard(t, card, null);
}

/**
 * What was offered before it was kept for whom a sheet is: one of a private talk that stands on a card which others read
 * lapses, and is offered again in its own talk when it is due; one that would still change a shared mandate is drawn as a
 * mandate of its own. After that it finds nothing.
 */
function putInPlace(p: MandateParts, t: Tx): void {
  const cards = new Set<string>();
  for (const d of draftsWhere(t, "state = 'open'")) {
    const whose = forDraft(t, d);
    if (whose === null) continue;
    const m = findMandate(t, d.mandateId);
    const isExposed = d.cardId !== undefined && audienceOfCard(t, d.cardId) === null;
    if (!isExposed && (m === null || (m.privateTo ?? null) === whose)) continue;
    if (d.cardId !== undefined) cards.add(d.cardId);
    try {
      if (isExposed) throw new XinuError('superseded', 'it is offered in its own talk');
      t.savepoint(() => draw(p, t, d));
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      closeDraft(t, d.id, 'lapsed', { by: null, at: p.clock.now() });
    }
    if (d.actionId !== undefined) p.redrawAction(t, d.actionId);
  }
  for (const card of cards) {
    const isUsed = draftsWhere(t, "state = 'open' AND card_id = ?", [card]).length > 0;
    // The words of the sheet go with it, for the card stays where the others read.
    if (isUsed || audienceOfCard(t, card) !== null) settleCard(t, card, null);
    else t.updateCard(card, { state: 'superseded', body: { offers: [] } });
  }
}

const forDue = (d: Due): For => d.mandate?.privateTo ?? null;

/** Draws these sheets on the card on which they wait already, or on a new one. Answers their ids. */
function offerOn(p: MandateParts, t: Tx, open: readonly Draft[], due: readonly Due[]): string[] {
  const [first] = due;
  if (first === undefined) return [];
  // By the talk in which the card stands, so that no sheet comes onto one that others read.
  const waiting = open.filter(
    (x) =>
      x.cardId !== undefined &&
      audienceOfCard(t, x.cardId) === forDue(first) &&
      (first.why === 'signer' ? isOf(x, first) : x.why !== 'signer'),
  );
  const there = waiting[0]?.cardId;
  const { mandate } = first;
  const isPrivate = mandate?.privateTo !== undefined;
  if (there === undefined && !isPrivate && noticeThread(t) === null) return [];
  const cardId = there ?? p.newId('crd');
  const drawn = due.flatMap((d) => {
    const made = drawAgain(
      p,
      t,
      d,
      open.find((x) => isOf(x, d)),
      cardId,
    );
    return made === null ? [] : [{ ...made, at: d.at }];
  });
  if (drawn.length === 0) return [];
  const body = { offers: drawn.map((x) => x.offer), dueAt: Math.min(...drawn.map((x) => x.at)) };
  const was = there === undefined ? undefined : t.prepare('SELECT body FROM cards WHERE id = ?').get([there]);
  if (was === undefined) {
    // Opened only now that there is something to sign in it.
    const threadId = isPrivate ? openTalkFor(p, t, mandate) : noticeThread(t);
    if (threadId !== null)
      t.putCard({ id: cardId, kind: 'mandate', threadId, createdBy: 'engine', labels: NO_LABELS, body });
  } else if (!sameJson(body.offers, (JSON.parse(String(was['body'])) as typeof body).offers))
    t.updateCard(cardId, { body });
  return drawn.map((x) => x.id);
}

const isOf = (x: Draft, d: Due): boolean =>
  (x.why === 'signer') === (d.why === 'signer') &&
  (d.mandate === null
    ? x.bot === d.bot && x.space === d.space && x.want.everyday === true && x.want.mandateId === undefined
    : x.mandateId === d.mandate.id);

/** What the owner changed on a sheet that is offered already stays. */
function drawAgain(
  p: MandateParts,
  t: Tx,
  d: Due,
  there: Draft | undefined,
  cardId: string,
): { offer: Draft['offer']; id: string } | null {
  const { mandate, again, names, why } = d;
  const gone = new Set(there?.want.remove ?? []);
  const want: Want = {
    ...(there?.want ?? { bot: d.bot, space: d.space }),
    ...(mandate === null ? { everyday: true } : { mandateId: mandate.id }),
    ...{ again: again.filter((id) => !gone.has(id)), due: names },
  };
  const id = there?.id ?? p.newId('prp');
  try {
    const { offer } = t.savepoint(() => {
      const made = draw(p, t, {
        ...{ id, want, why, labels: NO_LABELS, bot: d.bot, space: d.space, untrusted: false, cardId },
        ...(there === undefined ? {} : { offer: there.offer }),
      });
      // Terms that are used up make no sheet by themselves.
      const isEmpty = !d.isWhole && made.offer.terms.every((x) => x.digest !== undefined);
      if (isEmpty) throw new XinuError('conflict', 'nothing is left to sign again');
      return made;
    });
    return { offer, id };
  } catch (e) {
    if (e instanceof XinuError) return null; // nothing of it can be signed any more
    throw e;
  }
}

function wasPutAway(r: Reader, d: Due): boolean {
  const seen = new Set(
    draftsWhere(r, `state = 'rejected' AND why IN ${WHYS} AND bot = ? AND space = ?`, [
      d.bot,
      d.space,
    ]).flatMap((x) => x.want.due ?? []),
  );
  return d.names.every((n) => seen.has(n));
}

function dueOf(r: Reader, now: number): Due[] {
  const soon = now + LEAD_MS;
  const due = r
    .prepare("SELECT * FROM mandates WHERE state IN ('in_force', 'suspended') ORDER BY not_after, id")
    .all()
    .map(mandateOf)
    .flatMap((m) => dueMandate(r, m, soon, now) ?? []);
  for (const old of oldGrants(r, now)) {
    const same = due.find(
      (d) => d.bot === old.bot && d.space === old.space && d.mandate?.everyday === true && forDue(d) === null,
    );
    if (same === undefined) due.push({ ...old, mandate: everydayOf(r, old.bot, old.space) });
    else {
      same.again.push(...old.again);
      same.names.push(...old.names);
    }
  }
  return due.map((d) => {
    // What does not fit is offered when this has its answer.
    const others = d.mandate === null ? 0 : staying(r, d.mandate.id, new Set(d.again));
    const again = d.again.slice(0, Math.max(0, MAX_TERMS - others));
    const isGone = goneSigner(r, d.mandate?.id ?? null, again) !== null;
    return { ...d, again, ...(isGone ? { why: 'signer' as const } : {}) };
  });
}
const staying = (r: Reader, id: string, again: ReadonlySet<string>): number =>
  termRows(r, id).filter((row) => !again.has(String(row['id']))).length;

function dueMandate(r: Reader, m: Mandate, soon: number, now: number): Due | null {
  const nears = termRows(r, m.id).filter((row) => Number(row['not_after']) <= soon);
  const waits = termRows(r, m.id, 'suspended');
  const isEnding = m.notAfter <= soon;
  if (m.state === 'in_force' && !isEnding && nears.length === 0 && waits.length === 0) return null;
  const terms = [...nears, ...waits];
  const isBack = m.state === 'suspended';
  const isOver = isBack && m.why === 'time';
  const ends = [...(isEnding ? [m.notAfter] : []), ...nears.map((row) => Number(row['not_after']))];
  return {
    ...{
      bot: m.bot,
      space: m.space,
      mandate: m,
      why: isBack && !isOver ? 'restore' : 'renewal',
      again: terms.map(idOf),
    },
    names: [
      // Put away while it had days left, it is offered once more now that its work stands still.
      ...(isOver ? [`over:${m.id}:${m.notAfter}`] : isBack ? [`suspended:${m.id}:${m.version}`] : []),
      ...(isEnding ? [`end:${m.id}:${m.notAfter}`] : []),
      ...terms.map(idOf),
    ],
    isWhole: isBack || isEnding,
    at: isBack || waits.length > 0 ? now : Math.min(...ends),
  };
}
const idOf = (row: Row): string => String(row['id']);

/**
 * Standing grants that were signed before there were mandates, for each bot in each space. Without those that had run out
 * before they were offered, and those that the owner put away when they were offered the old way.
 */
function oldGrants(r: Reader, now: number): Omit<Due, 'mandate'>[] {
  const rows = r
    .prepare(
      `SELECT id, bot, space, created_at FROM grants
       WHERE scope = 'standing' AND mandate_id IS NULL AND state <> 'revoked'
         AND (not_after > ? OR EXISTS (SELECT 1 FROM mandate_drafts d, json_each(d.draft, '$.want.due') x
                                       WHERE d.state = 'open' AND x.value = grants.id))
         AND NOT EXISTS (SELECT 1 FROM cards c, json_each(c.body, '$.grants') x
                         WHERE c.kind = 'grant_renewal' AND c.state = 'resolved' AND c.resolved_by IS NOT NULL
                           AND json_extract(x.value, '$.replaces') = grants.id)
       ORDER BY bot, space, created_at, id`,
    )
    .all([now]);
  const all = new Map<string, Omit<Due, 'mandate'>>();
  for (const row of rows) {
    const [bot, space, id] = [String(row['bot']), String(row['space']), idOf(row)];
    const d = all.get(`${bot} ${space}`) ?? {
      bot,
      space,
      why: 'adoption',
      again: [],
      names: [],
      isWhole: false,
      at: Number(row['created_at']),
    };
    all.set(`${bot} ${space}`, { ...d, again: [...d.again, id], names: [...d.names, id] });
  }
  return [...all.values()];
}
