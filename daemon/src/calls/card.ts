import type { CallCard, CallOutcome, CallStep } from '@xinu/proto';
import { type Reader, epochOf } from '../engine/rows.ts';
import { sameJson } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { askedCallback } from './callback.ts';
import { inWriting } from './numbers.ts';
import type { CallParts } from './parts.ts';
import { changesBetween } from './sheet.ts';
import { isStopped } from './stops.ts';
import { findCall, move } from './store.ts';
import { talkOnCard } from './talk/face.ts';
import { type Call, OVER, type Request } from './types.ts';

/** So long the card of a call that is over takes "Again" and "Never call them again". */
export const AFTER_MS = 24 * 60 * 60_000;
const TRY_AGAIN: ReadonlySet<CallOutcome> = new Set([
  ...(['cut', 'voicemail', 'busy', 'no_answer', 'failed', 'not_called', 'unknown'] as const),
]);

const WORDS: Readonly<Record<CallStep, string>> = {
  number: 'Where can they call you back?',
  code: 'Type the code that was sent to your number',
  sheet: 'Read this sheet and sign it',
  checking: 'Checking everything once more',
  calling: 'Calling',
  over: 'The call is over',
};
const OUTCOMES: Readonly<Record<CallOutcome, string>> = {
  ...{ done: 'They answered', cut: 'The call was cut off', voicemail: 'A machine answered' },
  ...{ busy: 'The line was busy', no_answer: 'Nobody answered' },
  ...{ failed: 'The call did not go through', not_called: 'Nothing was dialled', closed: 'Closed' },
  unknown: 'Nobody can say whether this call took place',
};

export function stepOf(r: Reader, c: Call, now: number): CallStep {
  if (OVER.has(c.state)) return 'over';
  if (c.state === 'preparing') return askedCallback(r, now) === null ? 'number' : 'code';
  if (c.state === 'offered') return 'sheet';
  return c.state === 'signed' || c.state === 'checked' ? 'checking' : 'calling';
}

/** Whether another try is offered. Where a new sheet has taken its place already, the next try is on that one. */
export function canTryAgain(r: Reader, c: Call, now: number): boolean {
  if (!OVER.has(c.state) || c.outcome === undefined || !TRY_AGAIN.has(c.outcome) || c.request === null)
    return false;
  if (now - c.createdAt >= AFTER_MS || isStopped(r, c.request.number)) return false;
  return (
    r.prepare("SELECT 1 FROM calls WHERE json_extract(request, '$.before') = ? LIMIT 1").get([c.id]) ===
    undefined
  );
}

function bodyOf(r: Reader, c: Call, q: Request, now: number): CallCard {
  const step = stepOf(r, c, now);
  const before = q.before === undefined ? null : (findCall(r, q.before)?.sheet ?? null);
  const changes = before === null || c.sheet === null ? [] : changesBetween(before, c.sheet);
  const note = c.note ?? '';
  return {
    ...{ callId: c.id, step, business: q.business, number: q.number, asks: q.asks },
    site: (URL.parse(q.page)?.hostname ?? '').slice(0, 300),
    ...(q.ordered === '' ? {} : { ordered: q.ordered }),
    ...(c.sheet === null ? {} : { sheet: c.sheet }),
    lookUps: { count: c.lookUps, micro: c.lookUpsMicro },
    ...(changes.length === 0 ? {} : { changes }),
    ...(step === 'code' ? { callback: askedCallback(r, now)?.number ?? '' } : {}),
    ...(note === '' ? {} : step === 'over' ? { said: note.slice(0, 1000) } : { problem: note.slice(0, 300) }),
    ...(c.outcome === undefined ? {} : { outcome: c.outcome }),
    ...(c.seconds === undefined ? {} : { seconds: c.seconds }),
    ...(c.costMicro === undefined ? {} : { costMicro: c.costMicro }),
    ...(canTryAgain(r, c, now) && c.epoch === epochOf(r) ? { again: true } : {}),
    ...(isStopped(r, q.number) ? { stopped: true } : {}),
    ...talkOnCard(r, c.id),
  };
}

const inWords = (c: Call, step: CallStep, q: Request): string =>
  `${step === 'over' && c.outcome !== undefined ? OUTCOMES[c.outcome] : WORDS[step]}: ${q.business}, ${inWriting(q.number)}`;

/**
 * Makes the one card of a call, or brings it in line with the rows. Once the call is over its card stays for "Again" and
 * "Never call them again" until `end`. `by`: the device that put it away; null: code did.
 */
export function drawCard(p: CallParts, t: Tx, c: Call, end?: { by: string | null }): Call {
  const now = p.clock.now();
  const q = c.request;
  if (q === null || p.forgotten.has(c.id)) return c;
  const body = bodyOf(t, c, q, now);
  const drawn = { body, fallback: inWords(c, body.step, q) };
  if (c.cardId === undefined) {
    const cardId = t.putCard({
      ...{ id: p.newId('crd'), kind: 'call', threadId: c.threadId, runId: c.runId, createdBy: 'engine' },
      ...{ labels: c.labels, ...drawn },
    });
    return move(t, c.id, { from: [c.state], to: c.state, now }, { cardId }) ?? c;
  }
  const row = t.prepare('SELECT state, body FROM cards WHERE id = ?').get([c.cardId]);
  if (row === undefined) return c;
  if (end !== undefined && row['state'] === 'open')
    t.updateCard(c.cardId, { ...drawn, state: 'resolved', resolvedBy: end.by });
  else if (!sameJson(body, JSON.parse(String(row['body'])))) t.updateCard(c.cardId, drawn);
  return c;
}

/** What the store has of the sheet on the card is what the owner reads, so it is what they sign, or nothing is. */
export function isShownWhole(r: Reader, c: Call): boolean {
  const row = r.prepare('SELECT body FROM cards WHERE id = ?').get([c.cardId ?? '']);
  if (row === undefined || c.sheet === null) return false;
  const { sheet } = JSON.parse(String(row['body'])) as { sheet?: unknown };
  return sheet !== undefined && sameJson(sheet, c.sheet);
}
