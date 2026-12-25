import { textTokens } from '../prompt/estimate.ts';
import type { ServerLine } from './hub.ts';

/** The part of the prompt has 150, and its title takes the rest (rule 18). */
export const INDEX_TOKENS = 145;
const HEAD = 'Services of the owner that are connected. tool_search finds what each can do.';

/** One line for each server in words of ours, by name. What does not fit is a number: the search finds it all the same. */
export function indexText(servers: readonly ServerLine[], max = INDEX_TOKENS): string {
  if (servers.length === 0) return '';
  const all = [...servers].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const text = (n: number): string =>
    [
      HEAD,
      ...all
        .slice(0, n)
        .map(({ name, summary }) => (summary === name ? `- ${name}` : `- ${name}: ${summary}`)),
      ...(n === all.length ? [] : [`And ${String(all.length - n)} more.`]),
    ].join('\n');
  let n = all.length;
  while (n > 0 && textTokens(text(n)) > max) n -= 1;
  return text(n);
}
