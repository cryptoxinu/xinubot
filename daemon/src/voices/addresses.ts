import { parseHandle } from '../connectors/shared/handles.ts';
import { handleOf } from '../policy/case.ts';

// The one place that says whether two addresses are the same, and whether somebody has named one.

const isMail = (h: string): boolean => h.includes('@');
/** As it is compared: a mail address as the connectors keep it, a number as its digits, an id as it is. */
function formOf(handle: string): string {
  const given = handle.trim();
  if (isMail(given)) return parseHandle('email', given)?.value ?? handleOf(given);
  return /^[+\d][\d\s()./-]+$/.test(given) ? given.replace(/[^\d+]/g, '') : handleOf(given);
}
/** Capitals make no other address, nor does the way in which a number or a domain is written (R-024). */
export const sameHandle = (a: string, b: string): boolean => formOf(a) === formOf(b);
export const isAmong = (all: Iterable<string>, handle: string): boolean =>
  [...all].some((h) => sameHandle(h, handle));

/** Whatever can stand in an address before the @, or would hide there that it is a longer one. */
const LOCAL_END = /[\p{L}\p{N}\p{M}\p{Cf}!#$%&'*+/=?^_`{|}~.@-]{1,80}$/u;
const DOMAIN = /^[\p{L}\p{N}\p{M}\p{Cf}._@-]{1,260}/u;
/**
 * Signs that people put around an address, and that can begin one as well: `~sam@firm.example` is somebody else than Sam.
 * They are no part of it when the same ones close it behind.
 */
const AROUND = /^['*`~|{]+/;
const closing = (signs: string): string => [...signs].toReversed().join('').replaceAll('{', '}');
function withoutPair(local: string, behind: string): string {
  const signs = AROUND.exec(local)?.[0] ?? '';
  // A sentence can end before the signs do: `**Write to sam@firm.example.**`.
  const next = behind.replace(/^[.,;:!?-]{1,5}/, '');
  for (let n = signs.length; n > 0; n -= 1) {
    const end = closing(signs.slice(0, n));
    // One with a letter right behind it begins something instead: `~sam@firm.example,~tom@firm.example`.
    if (next.startsWith(end) && !/^[\p{L}\p{N}\p{M}\p{Cf}@]/u.test(next.slice(end.length)))
      return local.slice(n);
  }
  return local;
}
/** Every mail address in a text, whole: "max@firm.example" names nobody at "x@firm.example". */
function mailsIn(text: string): Set<string> {
  const all = new Set<string>();
  for (const { index: at } of text.matchAll(/@/g)) {
    const before = LOCAL_END.exec(text.slice(Math.max(0, at - 80), at))?.[0] ?? '';
    const domain = DOMAIN.exec(text.slice(at + 1, at + 261))?.[0].replace(/[.-]+$/, '') ?? '';
    const behind = text.slice(at + 1 + domain.length, at + 1 + domain.length + 90);
    const found = parseHandle('email', `${withoutPair(before, behind)}@${domain}`);
    if (found !== null) all.add(found.value);
  }
  return all;
}

/** Whether this very address stands in what somebody wrote. */
export function namesHandle(said: string, handle: string): boolean {
  const form = formOf(handle);
  if (form === '') return false;
  const text = said.normalize('NFC');
  if (isMail(form)) return mailsIn(text).has(form);
  const isThere = new RegExp(
    `(?<![\\p{L}\\p{N}._%+-])${RegExp.escape(form)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`,
    'u',
  );
  // A number is written with spaces and strokes.
  return isThere.test(text) || isThere.test(text.replaceAll(/(?<=\d)[ ()./-]+(?=\d)/g, ''));
}
