import type { Span } from '../schema/types.ts';
import type { Said } from './said.ts';

/** Small letters, plain quotes, one space: how a thing was spelt makes no difference, what was said does. */
const flat = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”„«»]/g, '"');
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Where words stand in what the owner said, whole words only; null when they never said them. */
export function placeOf(said: readonly Said[], quote: string): Span | null {
  const parts = flat(quote)
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  if (parts.length === 0 || parts.join('').length > 4_000) return null;
  const form = new RegExp(`(?<![\\p{L}\\p{N}])${parts.map(escaped).join('\\s+')}(?![\\p{L}\\p{N}])`, 'u');
  for (const s of said) {
    const found = form.exec(flat(s.words));
    if (found !== null)
      return { messageId: s.messageId, start: found.index, end: found.index + found[0].length };
  }
  return null;
}
/** The words at a place, as they were written. */
export function wordsAt(said: readonly Said[], at: Span): string {
  return said.find((s) => s.messageId === at.messageId)?.words.slice(at.start, at.end) ?? '';
}
const letters = (s: string): string => flat(s).replace(/[^\p{L}\p{N}]+/gu, '');
/** A name in any spelling: "GoogleFlights", "google flights", "Google-Flights". */
export const isNamed = (said: readonly Said[], name: string): boolean => {
  const wanted = letters(name);
  return wanted.length > 1 && said.some((s) => letters(s.words).includes(wanted));
};

const SITE =
  /(?<![\p{L}\p{N}@.-])(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+[a-z]{2,24})(?![\p{L}\p{N}-]|\.[\p{L}\p{N}])/giu;
/** The addresses that the owner said themselves: "point.me" is `https://point.me`. */
export function sitesSaid(said: readonly Said[]): { host: string; origin: string; at: Span }[] {
  return said.flatMap(({ messageId, words }) =>
    [...words.matchAll(SITE)].flatMap((m) => {
      const host = (m[1] ?? '').toLowerCase();
      const isFile = /\.(?:pdf|docx?|xlsx?|csv|txt|png|jpe?g|md|json|zip|pptx?)$/.test(host);
      if (isFile || /^\d/.test(host.split('.').at(-1) ?? '')) return [];
      const start = m.index + m[0].length - (m[1] ?? '').length;
      return [{ host, origin: `https://${host}`, at: { messageId, start, end: start + host.length } }];
    }),
  );
}
