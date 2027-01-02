import type { Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { GateInput, GateOutput } from '../../scheduler/registries.ts';
import type { Finding, Place } from './collect.ts';
import { isRefused, refusedOnes } from './refused.ts';

const MOST = 10;
const MOST_CHARS = 8000;
const MOST_SEEN = 2000;
/** A finding that was judged once comes back when this many new cases stand behind it. */
const NEW_CASES = 2;

interface Seen {
  seen: string[];
}
const seenIn = (state: Json): string[] => {
  const { seen } = (typeof state === 'object' && state !== null ? state : {}) as Partial<Seen>;
  return Array.isArray(seen) ? seen.filter((x) => typeof x === 'string') : [];
};

/** What the owner has not refused to this bot in this space. */
export const wantedOnes = (r: Reader, at: Place, found: readonly Finding[], now: number): Finding[] => {
  const refused = refusedOnes(r, now);
  return found.filter((f) => !isRefused(r, at, f, refused));
};

/**
 * Whether there is anything to judge (rule 20). Its state holds what a run has had, and it is kept only when that run
 * ended well. No finding, or none that is new: no model is asked.
 */
export function gateOf(
  r: Reader,
  at: Place,
  i: Pick<GateInput, 'now' | 'state'>,
  found: readonly Finding[],
): GateOutput {
  const seen = seenIn(i.state);
  const had = new Set(seen);
  const fresh = wantedOnes(r, at, found, i.now).filter(
    (f) => !had.has(f.key) || f.refs.filter((id) => !had.has(id)).length >= NEW_CASES,
  );
  if (fresh.length === 0) return { wake: false };
  const lines: string[] = [];
  const given: Finding[] = [];
  let chars = 0;
  for (const f of fresh.slice(0, MOST)) {
    const line = `- ${f.says}.`;
    if (chars + line.length + 1 > MOST_CHARS) break;
    lines.push(line);
    given.push(f);
    chars += line.length + 1;
  }
  return {
    wake: true,
    context: lines.join('\n'),
    state: { seen: [...new Set([...seen, ...given.flatMap((f) => [f.key, ...f.refs])])].slice(-MOST_SEEN) },
  };
}
