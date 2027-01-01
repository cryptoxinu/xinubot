import type { CallCard, CallOutcome, CallPromise } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { sameJson } from '../../policy/case.ts';
import type { Tx } from '../../store/index.ts';
import { inWriting } from '../numbers.ts';
import type { CallParts } from '../parts.ts';
import { talkOnCard } from '../talk/face.ts';
import { type InCall, type InState, moveIn, promisesOf } from './store.ts';
import { promiseWords } from './times.ts';

const OUTCOME: Readonly<Partial<Record<InState, CallOutcome>>> = {
  ...{ done: 'done', failed: 'failed', unknown: 'unknown' },
};
export const UNKNOWN_CALLER = 'Unknown caller';
/** What they call themselves. The address book has only a guess, by a number that anybody can show, and it says so. */
export const nameOf = ({ caller }: Pick<InCall, 'caller'>): string =>
  caller.name ?? (caller.maybe === undefined ? UNKNOWN_CALLER : `Possibly ${caller.maybe}`);

function bodyOf(r: Reader, c: InCall): CallCard {
  const outcome = c.isCut ? 'cut' : OUTCOME[c.state];
  const promises = promisesOf(r, c.id).map((p): CallPromise => ({
    ...{ id: p.id, what: promiseWords(p).slice(0, 300) },
    // While the calendar is asked nobody can say that it stands there.
    state: p.state === 'making' ? 'unsure' : p.state,
  }));
  return {
    ...{ callId: c.id, step: outcome === undefined ? 'calling' : 'over', way: 'in' },
    ...{ business: nameOf(c), number: c.number ?? '', site: '', asks: c.caller.wants ?? '' },
    ...{ lookUps: { count: 0, micro: 0 }, caller: c.caller },
    ...(outcome === undefined ? {} : { outcome }),
    ...(c.note === null || c.note === '' ? {} : { said: c.note.slice(0, 1000) }),
    ...(c.seconds === null ? {} : { seconds: c.seconds }),
    ...(c.costMicro === null ? {} : { costMicro: c.costMicro }),
    ...(promises.length === 0 ? {} : { promises }),
    ...talkOnCard(r, c.id),
  };
}

/** Makes the one card of an answered call, or brings it in line with the rows. */
export function drawIn(p: CallParts, t: Tx, c: InCall, end?: { by: string | null }): InCall {
  if (c.isGone || p.forgotten.has(c.id)) return c;
  const body = bodyOf(t, c);
  const from = c.number === null ? nameOf(c) : `${nameOf(c)}, ${inWriting(c.number)}`;
  const drawn = { body, fallback: `${body.step === 'over' ? 'Called you' : 'Is calling you'}: ${from}` };
  if (c.cardId === null) {
    const cardId = t.putCard({
      ...{ id: p.newId('crd'), kind: 'call', threadId: c.threadId, runId: c.runId, createdBy: 'engine' },
      ...{ labels: c.labels, ...drawn },
    });
    return moveIn(t, c.id, [c.state], { cardId }, p.clock.now()) ?? c;
  }
  const row = t.prepare('SELECT state, body FROM cards WHERE id = ?').get([c.cardId]);
  if (row === undefined) return c;
  if (end !== undefined && row['state'] === 'open')
    t.updateCard(c.cardId, { ...drawn, state: 'resolved', resolvedBy: end.by });
  else if (!sameJson(body, JSON.parse(String(row['body'])))) t.updateCard(c.cardId, drawn);
  return c;
}
