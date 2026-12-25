import { LINK, cueOf, endsBefore } from './cues.ts';
import { type Token, bare, endsClause, hasDigit, isSpoken, trim } from './text.ts';

const MOST_WORDS = 14;
/** Whether the word before `i` names another secret, with its own value after it. */
const leadsOn = (list: readonly Token[], i: number): boolean =>
  LINK.test(bare(list[i]?.text ?? '')) || hasDigit(list[i]?.text ?? '') || /:$/.test(list[i - 1]?.text ?? '');

/** "Fern & Kettle", "Salt + 9": a sign inside a value, unless what follows it starts something else. */
function joinsWords(list: readonly Token[], i: number): boolean {
  if (!/^[&+]$/.test(list[i]?.text ?? '')) return false;
  const next = list[i + 1];
  if (next === undefined || !/^[\p{L}\d][\p{L}\d'’-]*[.,;!?]*$/u.test(next.text)) return false;
  const [word = '', after = ''] = [i + 1, i + 2].map((k) => bare(list[k]?.text ?? ''));
  return cueOf(word) === undefined && !endsBefore('and', word, after);
}

/**
 * A value of words runs to the end of its clause, or to a word that starts something else. It is never cut in half: a
 * word too many in the vault is a small nuisance, half a password in the message is a leak.
 */
export function clauseRun(list: readonly Token[], from: number): number {
  let last = from;
  while (last + 1 < list.length && last - from < MOST_WORDS) {
    if (endsClause(list[last]!) || /,$/.test(list[last]!.text)) break;
    const next = list[last + 1]!;
    if (joinsWords(list, last + 1)) {
      last += 2;
      continue;
    }
    const word = bare(next.text);
    const isWord = /^[\p{L}\d][\p{L}\d'’-]*$/u.test(trim(next.text).replace(/[!?]+$/, ''));
    if (!isSpoken(word) && !isWord) break;
    if (
      !endsClause(next) &&
      endsBefore(word, bare(list[last + 2]?.text ?? ''), bare(list[last + 3]?.text ?? ''))
    )
      break;
    if (endsClause(next) && endsBefore(word, '', '')) break;
    if (cueOf(word) !== undefined && leadsOn(list, last + 2)) break;
    last++;
  }
  return last;
}
