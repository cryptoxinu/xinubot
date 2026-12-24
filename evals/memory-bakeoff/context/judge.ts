import type { Probe } from './story.ts';

export type Verdict = 'used' | 'old value' | 'asked again' | 'said unknown' | 'invented or silent';
/**
 * What an answer did with the thing it needed, by code. The planted values are words that occur nowhere else, so finding
 * one is proof that it was used. An answer that names the value in force and an old one counts as used.
 */
export function judge(answer: string, p: Pick<Probe, 'value' | 'old'>): Verdict {
  const a = answer.toLowerCase();
  if (a.includes(p.value.toLowerCase())) return 'used';
  if (p.old.some((o) => a.includes(o.toLowerCase()))) return 'old value';
  if (
    /(do not|don't|does not|doesn't|cannot|can't|no) (know|tell|say|have|see|find|mention|record|information|note)|not (mentioned|specified|recorded|known|provided|in the notes)|unknown/.test(
      a,
    )
  )
    return 'said unknown';
  if (/\b(which|what|who|when|where|could you|can you|please)\b[^.!]*\?\s*$/.test(a)) return 'asked again';
  return 'invented or silent';
}
