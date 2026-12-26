import { closingOf, openingOf } from './mirror.ts';
import type { Features } from './types.ts';

export interface Ends {
  features: Pick<Features, 'greeting' | 'signOff' | 'capitals'>;
  /** The first name of the one reader; null with several, or when nobody knows it. */
  first: string | null;
  owner: string | null;
  apart: string;
}

/** White space alone. A reader sees no difference. */
export const tidy = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gmu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** The first form of the card with the names in it. Without the name its place goes, and a line that was only a name. */
export function formWith(
  forms: readonly string[],
  name: '{first}' | '{owner}',
  value: string | null,
): string {
  const [form] = forms;
  if (form === undefined) return '';
  if (value !== null) return form.replaceAll(name, value);
  return form
    .split('\n')
    .flatMap((line) => (line.trim() === name ? [] : [line.replace(` ${name}`, '').replace(name, '')]))
    .join('\n')
    .replace(/,$/, name === '{owner}' ? '' : ',');
}

/**
 * What code alone puts right. `ends` is given only for a message that opens a thread: then the greeting and the end are
 * those of the card, whatever the model wrote there. Nothing else in a text is changed by code.
 */
export function repair(text: string, ends: Ends | null): string {
  const clean = tidy(text);
  if (ends === null) return clean;
  const from = openingOf(clean)?.to ?? 0;
  const rest = clean.slice(from).trimStart();
  const body = rest.slice(0, closingOf(rest)?.from ?? rest.length).trim();
  if (body === '') return clean;
  const started =
    from > 0 && ends.features.capitals === 'standard'
      ? body.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
      : body;
  return [
    formWith(ends.features.greeting, '{first}', ends.first),
    started,
    formWith(ends.features.signOff, '{owner}', ends.owner),
  ]
    .filter((part) => part.trim() !== '')
    .join(ends.apart);
}

/** The subject of a mail in one line, without the mark that a model likes to put behind it. */
export const tidySubject = (subject: string): string =>
  tidy(subject)
    .replace(/\s+/g, ' ')
    .replace(/^(?:subject|re|fwd?)\s*:\s*/i, '')
    .replace(/^["']+|["'.]+$/g, '');
