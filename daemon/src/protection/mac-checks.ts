import { PROTECTION } from './open.ts';

/** Programs that switch off what macOS looks at before it opens a file from outside. */
const SWITCHES = new Set(['spctl', 'csrutil', 'xprotect', 'systempolicyd', 'tccutil']);
const TAKES_AWAY = /^-[a-z]*[cd][a-z]*$/i;

/**
 * Whether this command would take a check of macOS away: the system's own, or the mark on one file from outside. Reading
 * what is there is no such thing. No permission covers it, and a job starts nothing from outside with the mark or without.
 */
export function endsCheck(name: string, args: readonly { text: string; sure: boolean }[]): boolean {
  if (!PROTECTION.open) return false;
  if (SWITCHES.has(name)) return true;
  if (name !== 'xattr') return false;
  const isAll = args.some((w) => /^-[a-z]*c[a-z]*$/i.test(w.text));
  return isAll || (args.some((w) => TAKES_AWAY.test(w.text)) && args.some(isMark));
}
/** One that is not written out could be this one. */
const isMark = (w: { text: string; sure: boolean }): boolean =>
  !w.sure || w.text.toLowerCase() === 'com.apple.quarantine';
