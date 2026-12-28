import { cutText } from '../mail/message.ts';

/** Nothing shorter than this is worth a cut of its own. */
const LEAST_CHARS = 200;

/**
 * What of these texts fits into `most` characters, by their place in the list. The newest stand at the end and come before
 * the others, each whole as long as there is room. Those of `must` are always there: each has a quarter for certain, and
 * what the newest leave free.
 */
export function fitting(
  texts: readonly string[],
  most: number,
  must: readonly number[] = [],
  between = 0,
): Map<number, string> {
  const last = texts.length - 1;
  const sure = [...new Set(must)].filter((n) => n >= 0 && n < last);
  const share = (n: number): number => Math.min(texts[n]?.length ?? 0, Math.floor(most / 4));
  const kept = new Map<number, string>();
  let left = most - sure.reduce((sum, n) => sum + share(n) + between, 0);
  for (let n = last; n >= 0; n -= 1) {
    if (sure.includes(n)) continue;
    if (n < last) left -= between;
    const text = texts[n] ?? '';
    if (n < last && text.length > left && left < LEAST_CHARS) break;
    kept.set(n, cutText(text, Math.max(left, 0)));
    left -= text.length;
  }
  for (const n of sure) {
    const text = texts[n] ?? '';
    const room = share(n) + Math.max(left, 0);
    kept.set(n, cutText(text, room));
    left -= Math.max(0, Math.min(text.length, room) - share(n));
  }
  return new Map([...kept].sort(([x], [y]) => x - y));
}
