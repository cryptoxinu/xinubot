import type { CallLine, CallNow, CallText } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Visibility } from '../../gateway/private.ts';
import type { CallParts } from '../parts.ts';
import { findTalk, linesAfter } from './lines.ts';

/** So many lines go to the apps at once, with so much text in them, and so many in one answer. */
const MOST_AT_ONCE = 200;
const MOST_TEXT_AT_ONCE = 200_000;
const MOST_READ = 2000;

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
    if (this.#p.forgotten.has(callId)) return;
    const now = this.#p.store().readTx((r) => {
      const talk = findTalk(r, callId);
      return talk === null ? null : { talk, lines: linesAfter(r, talk, this.#told.get(callId) ?? 0) };
    });
    if (now === null || now.talk.endedAt !== null) return;
    const { talk, lines } = now;
    const before = this.#told.get(callId) ?? 0;
    if (talk.rev === before) return;
    this.#told.set(callId, talk.rev);
    // Of more than fits every app reads the text itself, as one that has missed something.
    const fits = partsOf(lines).length === 1;
    const payload: CallNow = {
      ...{ callId, before: fits ? before : talk.rev, rev: talk.rev },
      lines: fits ? lines : [],
    };
    this.#p.deltas()?.call(talk.threadId, payload);
  }
  /**
   * It is over. A text that is not kept cannot be read any more, so all of it goes out once more from its beginning: whoever
   * has missed a line has it then, and nothing stands there that could still become something else.
   */
  over(callId: string, all: readonly CallLine[]): void {
    this.#told.delete(callId);
    const lines = this.#p.forgotten.has(callId) ? [] : all;
    const talk = this.#p.store().readTx((r) => findTalk(r, callId));
    if (talk === null) return;
    const parts = partsOf([...lines].sort((a, b) => a.rev - b.rev));
    let before = 0;
    for (const [n, some] of parts.entries()) {
      const isLast = n === parts.length - 1;
      const rev = isLast ? talk.rev : (some.at(-1)?.rev ?? talk.rev);
      const payload: CallNow = { callId, before, rev, lines: some, ...(isLast ? { over: true } : {}) };
      this.#p.deltas()?.call(talk.threadId, payload, 'always');
      before = rev;
    }
  }
}
/** The calls among all that a purge takes. */
export const callsIn = (refs: readonly string[]): string[] => [
  ...new Set(refs.flatMap((ref) => /^(?:cll|clt|cli):(act_[0-9A-Z]+)$/u.exec(ref)?.[1] ?? [])),
];
/** In their order, at least one part, and none larger than an app takes at once. */
function partsOf(all: readonly CallLine[]): CallLine[][] {
  const parts: CallLine[][] = [[]];
  let size = 0;
  for (const line of all) {
    size += line.text.length;
    if (size > MOST_TEXT_AT_ONCE || (parts.at(-1)?.length ?? 0) >= MOST_AT_ONCE) {
      parts.push([]);
      size = line.text.length;
    }
    parts.at(-1)?.push(line);
  }
  return parts;
}

/** The whole text, or what is another since the one that the device has. */
export function textOf(r: Reader, callId: string, o: { after: number; deviceId: string }): CallText {
  const talk = findTalk(r, callId);
  if (talk === null || !new Visibility(r, o.deviceId).thread(talk.threadId))
    throw new XinuError('not_found', 'there is no text of this call');
  const all = linesAfter(r, talk, o.after);
  const part = all.length <= MOST_READ ? null : all.sort((a, b) => a.rev - b.rev).slice(0, MOST_READ);
  return {
    ...{ callId, rev: part?.at(-1)?.rev ?? talk.rev, lines: part ?? all },
    ...(part === null ? {} : { more: true }),
    ...{ isKept: talk.isKept, isOver: talk.endedAt !== null },
  };
}
