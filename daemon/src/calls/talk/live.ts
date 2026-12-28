import type { CallNow, CallText } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Visibility } from '../../gateway/private.ts';
import type { CallParts } from '../parts.ts';
import { findTalk, linesAfter } from './lines.ts';

/** Tells the apps that look what has just been said. Nothing of it is an event, so nothing of it is stored twice. */
export class Live {
  readonly #p: CallParts;
  /** Up to which change of a call the apps were told. */
  readonly #told = new Map<string, number>();

  constructor(p: CallParts) {
    this.#p = p;
  }

  /** After each commit that wrote a line. */
  tell(callId: string): void {
    const now = this.#p.store().readTx((r) => {
      const talk = findTalk(r, callId);
      return talk === null ? null : { talk, lines: linesAfter(r, talk, this.#told.get(callId) ?? 0) };
    });
    if (now === null) return;
    const { talk, lines } = now;
    const before = this.#told.get(callId) ?? 0;
    const isOver = talk.endedAt !== null;
    if (talk.rev === before && !isOver) return;
    if (isOver) this.#told.delete(callId);
    else this.#told.set(callId, talk.rev);
    // Of more than fits every app reads the text itself, as one that has missed something.
    const fits = !isOver && lines.length <= 200;
    const payload: CallNow = {
      ...{ callId, before: fits ? before : talk.rev, rev: talk.rev },
      lines: fits ? lines : [],
      ...(isOver ? { over: true } : {}),
    };
    this.#p.deltas()?.call(talk.threadId, payload);
  }
}

/** The whole text, or what is another since the one that the device has. */
export function textOf(r: Reader, callId: string, o: { after: number; deviceId: string }): CallText {
  const talk = findTalk(r, callId);
  if (talk === null || !new Visibility(r, o.deviceId).thread(talk.threadId))
    throw new XinuError('not_found', 'there is no text of this call');
  return {
    ...{ callId, rev: talk.rev, lines: linesAfter(r, talk, o.after) },
    ...{ isKept: talk.isKept, isOver: talk.endedAt !== null },
  };
}
