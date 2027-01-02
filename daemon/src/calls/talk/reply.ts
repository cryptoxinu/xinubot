import type { CallNeed } from '@xinu/proto';

/** What the one who thinks can ask for beside words. Nothing of it is done before code has read it. */
export type Flag = CallNeed | 'spam' | 'stop';
export interface Promised {
  kind: 'message' | 'call_back' | 'appointment' | 'move';
  what: string;
  /** Of an appointment: the number of a free time on the list that code gave. */
  slot?: number;
  /** Of a move: when the one that is moved stands now, as the caller has named it. */
  from?: string;
}
/** An appointment that code has written down: what was done with it, and the words for it that name its day and time. */
export interface Stands {
  /** No caller has one called off yet, so until then no words may say that one is. */
  as: 'booked' | 'moved' | 'cancelled';
  says: string;
}
/** What became of a promise. `stands`: of an appointment. Code speaks its words in the place of the model. */
export type Became = { is: 'kept'; stands?: Stands } | { is: 'not'; why: string };
export interface Reply {
  say: string;
  keys: string;
  agrees: { line: number; what: string }[];
  left: string[];
  ends: boolean;
  flag?: Flag;
  caller?: { name?: string; wants?: string };
  promise?: Promised;
}

const FLAGS: ReadonlySet<unknown> = new Set(['who', 'urgent', 'asked', 'spam', 'stop']);
const KINDS: ReadonlySet<unknown> = new Set(['message', 'call_back', 'appointment', 'move']);
const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** One line of plain words. */
const line = (x: unknown, most: number): string =>
  typeof x === 'string'
    ? x
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
        .trim()
        .slice(0, most)
    : '';
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x.slice(0, 10) : []);

function promiseOf(x: unknown): Promised | undefined {
  if (!isObject(x) || !KINDS.has(x['kind'])) return undefined;
  const what = line(x['what'], 300);
  const from = line(x['from'], 80);
  if (what === '') return undefined;
  const slot = x['slot'];
  return {
    ...{ kind: x['kind'] as Promised['kind'], what },
    ...(Number.isSafeInteger(slot) ? { slot: slot as number } : {}),
    ...(from === '' ? {} : { from }),
  };
}
function callerOf(x: unknown): Reply['caller'] {
  if (!isObject(x)) return undefined;
  const [name, wants] = [line(x['name'], 60), line(x['wants'], 400)];
  if (name === '' && wants === '') return undefined;
  return { ...(name === '' ? {} : { name }), ...(wants === '' ? {} : { wants }) };
}

/** Reads an answer of the model. What does not fit is left out. Without any words the bot waits; null is no answer at all. */
export function readReply(x: unknown): Reply | null {
  if (!isObject(x)) return null;
  const [caller, promise] = [callerOf(x['caller']), promiseOf(x['promise'])];
  const reply: Reply = {
    ...{ say: line(x['say'], 1000), keys: line(x['keys'], 8), ends: x['ends'] === true },
    agrees: list(x['agrees']).flatMap((a) => {
      const what = isObject(a) ? line(a['what'], 200) : '';
      const n = isObject(a) ? a['line'] : undefined;
      return what !== '' && Number.isSafeInteger(n) ? [{ line: n as number, what }] : [];
    }),
    left: list(x['left']).flatMap((l) => line(l, 300) || []),
    ...(FLAGS.has(x['flag']) ? { flag: x['flag'] as Flag } : {}),
    ...(caller === undefined ? {} : { caller }),
    ...(promise === undefined ? {} : { promise }),
  };
  return reply;
}

/** The same for the model, in words. */
export const REPLY = `Answer with one JSON object and nothing else:
{"say": what you say next, one or two short spoken sentences,
 "keys": only for a menu that asks for a key: the key,
 "agrees": [{"line": number of the line under "You may agree to", "what": what was agreed, in a few words}],
 "left": [what came up that you may not settle],
 "caller": {"name": how they call themselves, "wants": what they want},
 "promise": {"kind": "message" | "call_back" | "appointment" | "move", "what": in a few words, "slot": number of the free time, "from": for a move, when it is now, as 2027-01-05T10:30},
 "flag": "who" when they ask who or what is speaking and mean a person or a machine, "urgent" for an emergency or somebody who is upset, "asked" when they want the owner on the line, "stop" when they do not want such calls, "spam" for somebody who sells or deceives,
 "ends": true when everything is said and these are your last words}
The words that an appointment is set or moved are said for you, with its day and time, once it is written down.
Leave out what you do not need. To say nothing and wait, answer {}.`;
