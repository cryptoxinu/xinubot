import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { onQuestion, putQuestion } from '../gateway/asked.ts';
import type { Tx } from '../store/index.ts';
import {
  type Claim,
  type ClaimState,
  type MetricClaims,
  FIGURES,
  THIS_DRAFT,
  claimsOf,
  figuresFor,
  givenBy,
  newFigures,
} from './claims.ts';
import { type StoredDrafts, flagged } from './drafts.ts';
import {
  CHECK,
  OF_DRAFTS,
  PROMPTS,
  answerFor,
  isNamed,
  openQuestion,
  wakeWaiting,
} from './figure-question.ts';
import { ownerWords } from './relations.ts';
import type { Draft } from './types.ts';

export interface FigureParts {
  drafts: StoredDrafts;
  metricClaims: () => MetricClaims | null;
}

/** What is kept beside the card: the figure, and each draft that waits for it as it was then. */
interface Kept {
  what: string;
  drafts: { id: string; rev: number }[];
}
function keptIn(kept: JsonObject): Kept {
  const { what, drafts, draftId, rev } = kept;
  // A card of an earlier version belongs to one draft.
  const one = typeof draftId === 'string' ? [{ id: draftId, rev: Number(rev) }] : [];
  return {
    what: typeof what === 'string' ? what : '',
    drafts: Array.isArray(drafts) ? (drafts as unknown as Kept['drafts']) : one,
  };
}
const keptJson = ({ what, drafts }: Kept): JsonObject => ({ what, drafts: drafts.map((d) => ({ ...d })) });
const OF_CARD = `account_id = 'question:${OF_DRAFTS}' AND stream = 'card:' || ?`;

/**
 * One question for a figure and its period, however many drafts need it: a further draft joins the open one, and what
 * the owner has answered for a draft or its run holds for it. The draft stays on its own card. Neither answer signs it or
 * writes a figure.
 */
export function askForFigure(
  t: Tx,
  o: Pick<FigureParts, 'drafts'>,
  { d, labels, what }: { d: Draft; labels: Labels; what: string },
): Draft {
  const about = { space: d.space, what, threadId: d.threadId };
  if (answerFor(t, { ...about, runId: d.runId, cards: d.context.askedOn ?? [] }) !== null) return d;
  const mine = { id: d.id, rev: d.rev };
  const open = openQuestion(t, about);
  if (open === null) {
    putQuestion(t, {
      ...{ kind: OF_DRAFTS, asks: `${d.space}: ${what.toLowerCase()}`, threadId: d.threadId, runId: d.runId },
      prompt: PROMPTS.draft(what),
      options: [CHECK, 'Keep as draft'],
      labels: {
        ...labels,
        private: true,
        privateSources: [...new Set([...labels.privateSources, `tracker:${d.space}/${FIGURES}`])],
      },
      kept: keptJson({ what, drafts: [mine] }),
    });
    return d;
  }
  // Where a run waits for the same word, the draft is looked at again as soon as the figure is there.
  if (open.kept !== null) {
    const { drafts } = keptIn(open.kept);
    const all = keptJson({ what, drafts: [...drafts.filter((x) => x.id !== d.id), mine] });
    t.prepare(`UPDATE cursors SET position = ? WHERE ${OF_CARD}`).run([
      ...[JSON.stringify({ ...open.kept, ...all }), open.id],
    ]);
  }
  if (open.runId === d.runId || d.context.askedOn?.includes(open.id) === true) return d;
  const askedOn = [...(d.context.askedOn ?? []), open.id];
  return o.drafts.save(t, { ...d, context: { ...d.context, askedOn } }).d;
}

export function onFigureAnswer(o: FigureParts): void {
  onQuestion(OF_DRAFTS, {
    act: (t, _, { answer, kept }) => {
      if (answer !== CHECK) return;
      const { drafts } = keptIn(kept);
      const waiting = o.drafts.alive(t).filter((d) => drafts.some((x) => x.id === d.id));
      if (waiting.length > 0) figuresAgain(t, o, waiting);
    },
    // What ends it is written once, in `closeAnswered`, which also asks for the next figure.
    over: (r, { kept, answer }) =>
      (answer === undefined || answer === CHECK) && needing(r, o, keptIn(kept)).length === 0
        ? 'No draft waits for that figure any more.'
        : null,
  });
}
/** Those drafts of a question that still need its figure. */
function needing(r: Reader, o: FigureParts, { what, drafts }: Kept): Draft[] {
  if (drafts.length === 0) return [];
  return o.drafts.alive(r).filter((d) => {
    const x = drafts.find((y) => y.id === d.id);
    if (x === undefined || !d.context.flags.includes('claim_open')) return false;
    // Another text can have another figure open, which is not the one that was asked for.
    return d.rev === x.rev || what === THIS_DRAFT || judged(r, o, d).needs.includes(what);
  });
}

/**
 * A question lives as long as a draft that needs its figure, however long ago its run has ended. It goes when the figure
 * is approved, and when each of its drafts is over or says it no more.
 */
export function closeAnswered(t: Tx, o: FigureParts): void {
  const all = t
    .prepare(
      `SELECT c.id, c.state, r.space, q.position FROM cursors q JOIN cards c ON q.stream = 'card:' || c.id
         JOIN runs r ON r.id = c.run_id WHERE q.account_id = 'question:${OF_DRAFTS}'`,
    )
    .all([]);
  if (all.length === 0) return;
  const open = new Set(
    o.drafts.alive(t).flatMap((d) => (d.context.flags.includes('claim_open') ? [d.id] : [])),
  );
  for (const row of all) {
    const id = String(row['id']);
    const kept = keptIn(JSON.parse(String(row['position'])) as JsonObject);
    const { what, drafts } = kept;
    const approved = o.metricClaims()?.approved(String(row['space'])) ?? [];
    const isThere = approved.some((c) => isNamed(what, c));
    const isOpen = row['state'] === 'open';
    if (isOpen && !isThere && needing(t, o, kept).length > 0) continue;
    if (isOpen) t.updateCard(id, { state: 'superseded' });
    t.prepare(`DELETE FROM cursors WHERE ${OF_CARD}`).run([id]);
    // One question names one figure. A draft that waits for another one as well is asked about that now.
    if (isOpen && isThere) for (const x of drafts) if (open.has(x.id)) askNext(t, o, x.id, what);
  }
}
/** Asks for the first figure that a draft still needs, unless it is the one that was just dealt with. */
function askNext(t: Tx, o: FigureParts, id: string, done?: string): void {
  const d = o.drafts.read(t, id);
  const [what] = judged(t, o, d).needs;
  if (what === undefined || what === done) return;
  askForFigure(t, o, { d, labels: o.drafts.labelsOf(t, d), what });
}
/**
 * A draft has no question of its own where a run waited for the same figure. When that one ends without an answer, the
 * draft asks for itself.
 */
export function askForThemselves(t: Tx, o: FigureParts): void {
  for (const d of o.drafts.alive(t)) {
    const asked = d.context.flags.includes('claim_open') ? d.context.askedOn?.at(-1) : undefined;
    if (asked === undefined) continue;
    const { created_by: by, state } =
      t.prepare('SELECT created_by, state FROM cards WHERE id = ?').get([asked]) ?? {};
    if (by === 'bot' && state !== 'open' && state !== 'resolved') askNext(t, o, d.id);
  }
}

/** The figures of a text that the owner gave themselves: what was not in that of the model they have put there. */
export function givenIn(r: Reader, drafts: StoredDrafts, d: Draft, text: string): string[] {
  const owner = [ownerWords(r, d.runId, -1, 'talk'), ...newFigures(text, d.context.modelText)];
  return givenBy({ space: d.space, ask: d.context.ask, owner, untrusted: drafts.labelsOf(r, d).untrusted });
}
const isClaim = (c: Json): c is JsonObject & Claim =>
  typeof c === 'object' && c !== null && !Array.isArray(c) && typeof c['recordId'] === 'string';
const noteOf = (d: Draft): string => d.context.notes.find((n) => n.flag === 'claim_open')?.text ?? '';
const linesOf = (s: ClaimState): string => s.open.join('. ');

/** A draft against the figures of this moment. Those that it was written with have to be the approved ones still. */
function judged(r: Reader, o: FigureParts, d: Draft): ClaimState {
  const { drafts, metricClaims } = o;
  const text = drafts.textOf(r, d);
  const { missing, ask } = d.context;
  const { space } = d;
  const q = { space, text, missing, given: givenIn(r, drafts, d, text) };
  const had = d.claims.filter(isClaim);
  const now = claimsOf(metricClaims(), { ...q, figures: had });
  if (now.open.length > 0) return now;
  return claimsOf(metricClaims(), {
    ...q,
    figures: figuresFor(metricClaims(), space, [ask.brief, ...ask.points, text]),
  });
}
/** What is open and was not said on the card, so nobody has seen it. */
const unseen = (d: Draft, s: ClaimState): string[] => s.open.filter((line) => !noteOf(d).includes(line));

/**
 * After a figure was changed, approved or deleted: each draft that can still go out says what is open now. A send that
 * waits is taken back when more is open than its card said to whoever approved it (rule 31).
 */
export function figuresAgain(t: Tx, o: FigureParts, only?: readonly Draft[]): void {
  for (const seen of only ?? o.drafts.alive(t)) {
    const s = judged(t, o, seen);
    const isOpen = seen.context.flags.includes('claim_open');
    const isNew = unseen(seen, s).length > 0;
    if (!isNew && isOpen === s.open.length > 0) continue;
    const d = isNew && seen.actionId !== null ? o.drafts.changes(t, seen, 'edit') : seen;
    const context = flagged(d.context, 'claim_open', s.open.length > 0, linesOf(s));
    o.drafts.save(t, { ...d, context, claims: s.open.length > 0 ? d.claims : s.claims });
  }
  if (only !== undefined) return;
  closeAnswered(t, o);
  wakeWaiting(t, (space) => o.metricClaims()?.approved(space) ?? []);
  askForThemselves(t, o);
}

/** Whether a draft may leave as its card stands: nothing is open that the card did not say. */
export const isAsSaid = (r: Reader, o: FigureParts, d: Draft): boolean =>
  unseen(d, judged(r, o, d)).length === 0;
