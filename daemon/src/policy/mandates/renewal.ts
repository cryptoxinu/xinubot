import { noticeThread } from '../../engine/health.ts';
import { countingTime } from '../../engine/periods.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Row, Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { type Draft, closeDraft, draftsWhere } from './drafts.ts';
import { MAX_TERMS, type Want, type Why } from './draw.ts';
import type { MandateParts } from './parts.ts';
import { type Mandate, everydayOf, mandateOf, termRows } from './rows.ts';
import { draw } from './stage.ts';

/** How long before its end a mandate or a term is offered again (07, section 13.3). */
const LEAD_MS = 7 * 24 * 60 * 60_000;
/** Sheets on one card. The rest comes when these have their answer. */
const MAX_SHEETS = 10;
const NO_LABELS = { spaces: [], private: false, untrusted: false, privateSources: [] };
const WHYS = "('renewal', 'adoption', 'restore')";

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
 * Rule 24: one open card offers what ends within a week, what waits for a signature since a restore or since its key has
 * gone, and what the owner had signed before there were mandates (rule 33).
 */
export function refresh(p: MandateParts, t: Tx): void {
  const now = countingTime(t, p.clock.now());
  const open = draftsWhere(t, `state = 'open' AND why IN ${WHYS}`);
  const wanted = dueOf(t, now)
    .filter((d) => p.bots.canHold(t, d.bot, d.space))
    .filter((d) => !wasPutAway(t, d))
    .slice(0, MAX_SHEETS);
  const threadId = noticeThread(t);
  const cardId = openCard(t) ?? (wanted.length === 0 || threadId === null ? null : p.newId('crd'));
  const drawn: { offer: Draft['offer']; id: string; at: number }[] = [];
  if (cardId !== null)
    for (const d of wanted) {
      const there = open.find((x) => isOf(x, d));
      const made = drawAgain(p, t, d, there, cardId);
      if (made !== null) drawn.push({ ...made, at: d.at });
    }
  for (const { id } of open) if (!drawn.some((x) => x.id === id)) closeDraft(t, id, 'lapsed', null);
  if (cardId === null) return;
  const there = t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId]);
  if (drawn.length === 0) {
    if (there !== undefined) t.updateCard(cardId, { state: 'superseded' });
    return;
  }
  const body = { offers: drawn.map((x) => x.offer), dueAt: Math.min(...drawn.map((x) => x.at)) };
  if (there === undefined) {
    if (threadId !== null)
      t.putCard({ id: cardId, kind: 'mandate', threadId, createdBy: 'engine', labels: NO_LABELS, body });
  } else if (!sameJson(body.offers, (JSON.parse(String(there['body'])) as typeof body).offers))
    t.updateCard(cardId, { body });
}

/** The card that already waits for this, whichever sheets are on it now. */
function openCard(r: Reader): string | null {
  const row = r
    .prepare(
      `SELECT c.id FROM cards c WHERE c.kind = 'mandate' AND c.state = 'open' AND EXISTS (
         SELECT 1 FROM mandate_drafts d WHERE d.card_id = c.id AND d.why IN ${WHYS}) ORDER BY c.id LIMIT 1`,
    )
    .get();
  return row === undefined ? null : String(row['id']);
}

const isOf = (x: Draft, d: Due): boolean =>
  d.mandate === null
    ? x.bot === d.bot && x.space === d.space && x.want.everyday === true
    : x.mandateId === d.mandate.id;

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
  for (const old of oldGrants(r)) {
    const same = due.find((d) => d.bot === old.bot && d.space === old.space && d.mandate?.everyday === true);
    if (same === undefined) due.push({ ...old, mandate: everydayOf(r, old.bot, old.space) });
    else {
      same.again.push(...old.again);
      same.names.push(...old.names);
    }
  }
  return due.map((d) => {
    // What does not fit is offered when this has its answer.
    const others = d.mandate === null ? 0 : staying(r, d.mandate.id, new Set(d.again));
    return { ...d, again: d.again.slice(0, Math.max(0, MAX_TERMS - others)) };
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
  const ends = [...(isEnding ? [m.notAfter] : []), ...nears.map((row) => Number(row['not_after']))];
  return {
    ...{
      bot: m.bot,
      space: m.space,
      mandate: m,
      why: isBack ? 'restore' : 'renewal',
      again: terms.map(idOf),
    },
    names: [
      ...(isBack ? [`suspended:${m.id}:${m.version}`] : []),
      ...(isEnding ? [`end:${m.id}:${m.notAfter}`] : []),
      ...terms.map(idOf),
    ],
    isWhole: isBack || isEnding,
    at: isBack || waits.length > 0 ? now : Math.min(...ends),
  };
}
const idOf = (row: Row): string => String(row['id']);

/** Standing grants that were signed before there were mandates, for each bot in each space. */
function oldGrants(r: Reader): Omit<Due, 'mandate'>[] {
  const rows = r
    .prepare(
      `SELECT id, bot, space, created_at FROM grants
       WHERE scope = 'standing' AND mandate_id IS NULL AND state <> 'revoked' ORDER BY bot, space, created_at, id`,
    )
    .all();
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
