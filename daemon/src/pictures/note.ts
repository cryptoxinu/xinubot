import type { RedactKind } from '../ports.ts';
import { headOf } from '../tools/cut.ts';
import { VAULT_SCAN } from '../vault/scan-switch.ts';
import type { PictureRef } from './rows.ts';
import { PER_DAY, type PictureNote } from './types.ts';

/** So many words, read so surely and over so much of a picture, are what it is about: a page, a chat, a receipt. */
const ENOUGH = { words: 40, confidence: 60, coverage: 15 } as const;
/** Less than that on a page is a stain or the number of the page. */
const BARE = 3;
/** Words of one picture among the messages. `look` gives the rest. */
export const NOTE_CHARS = 6_000;

const wordsIn = (text: string): number => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

/** Whether the words answer for the picture, so that no model has to look at it. */
export const isEnough = (n: PictureNote): boolean =>
  wordsIn(n.text) >= ENOUGH.words && n.confidence >= ENOUGH.confidence && n.coverage >= ENOUGH.coverage;
/** Whether a page of a scan has as good as no words. */
export const isBare = (n: PictureNote): boolean => wordsIn(n.text) < BARE;

const SECRETS: Readonly<Record<RedactKind, string>> = {
  ...{ private_key: 'a private key', api_key: 'a key of a service', token: 'an access token' },
  ...{ password: 'a password', card_number: 'the number of a card', one_time_code: 'a one-time code' },
};
export const secretsOf = (n: Pick<PictureNote, 'hides'>): string => {
  const all = [...new Set(n.hides.map((k) => SECRETS[k]))];
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
};
/** What a bot says of a picture that belongs into the vault. */
export const vaultLine = (): string => (VAULT_SCAN.open ? WITH_SCAN : NO_SCAN);
const WITH_SCAN =
  'Tell the owner so. A picture of a card or a password belongs in the vault: the line below their message moves it there.';
const NO_SCAN =
  'Tell the owner so. A picture of a card or a password belongs in the vault, which takes no pictures yet: this one stays in the conversation until they delete it.';

const FAULTS = {
  invalid_file: 'it is damaged or of a kind that is not known here',
  too_large: 'it is larger than what is opened here: 50 MB, and 50 megapixels for a picture',
} as const;
export const faultOf = (n: PictureNote): string => FAULTS[n.fault ?? 'invalid_file'];

/** How the owner comes to a model that sees, in the words of one line of the answer. */
const wayOut = (able: readonly string[]): string =>
  able.length === 0
    ? 'The owner can add one in the settings'
    : `The owner can choose ${able.slice(0, MOST_NAMED).join(' or ')} for this talk`;
const MOST_NAMED = 2;

/** One line, so that a name cannot pass for more than a name. */
const oneLine = (s: string): string =>
  s
    .replace(/\s+/g, ' ')
    .replaceAll(/["[\]]/g, '')
    .slice(0, 200);

const WHY = {
  day_limit: `the ${PER_DAY} pictures that models may look at in a day in this space are used up. It can be looked at tomorrow`,
  no_model: 'no model that can see pictures was available',
  not_allowed:
    'no model that can see pictures may get this content under the rules of this space. The owner can change that in the settings',
} as const;

/**
 * What stands in the place of a picture among the messages. The words in it are data that code has read, and the sentence
 * before them says what a model may believe about them. `able`: the owner's models that see pictures, for one at which
 * none could look.
 */
export function noteText(
  blob: string,
  n: PictureNote | null,
  ref: PictureRef | null,
  able: readonly string[] = [],
): string {
  const name = ref === null || ref.name === '' ? '' : ` ${oneLine(ref.name)}`;
  const taken = n?.takenAt === undefined ? '' : `, taken ${oneLine(n.takenAt)}`;
  const about = `Picture${name}${taken}, file ${blob}`;
  // What the quick reader took for words goes nowhere: a number that it got wrong looks like no secret.
  if (n === null || (!n.careful && n.hides.length === 0))
    return `[${about}: not read yet. This Mac is still at it, or was too busy. Say so, and do not guess what it shows. \`look\` with this file tries again.]`;
  if (n.fault !== undefined) return `[${about}: it cannot be read, as ${faultOf(n)}.]`;
  if (n.hides.length > 0) {
    const rest = n.careful
      ? `, and that part is left out below. ${vaultLine()}${wordsOf(n)}`
      : `. ${vaultLine()}`;
    return `[${about}: it shows ${secretsOf(n)}, so no model gets to see it${rest}]`;
  }
  const words = wordsOf(n);
  const { state, description, readBy } = ref ?? { state: 'new', description: null, readBy: null };
  if (state === 'described' && description !== null)
    return `[${about}: ${readBy} has looked at it. Say in your answer that it was read by ${readBy}. It said:\n${description}${words}]`;
  if (state === 'no_model')
    return `[${about}: nobody has looked at it, as ${WHY[state]}. ${wayOut(able)}. Say both in one line of your answer.${words}]`;
  if (state === 'day_limit' || state === 'not_allowed')
    return `[${about}: nobody has looked at it, as ${WHY[state]}. Say so when its look matters.${words}]`;
  const looked =
    state === 'words'
      ? 'code has read its words, and nobody has looked at it. When they do not answer the question, or its look matters, ask `look` with a question'
      : 'you saw it once. For a detail that is not written here ask `look` with a question';
  return `[${about}: ${looked}.${words}]`;
}

function wordsOf(n: PictureNote): string {
  if (n.text === '') return ' No words were found in it.';
  const cut = headOf(n.text, NOTE_CHARS);
  const more =
    cut.length < n.text.length
      ? `\n(${n.text.length - cut.length} more characters: \`look\` gives them.)`
      : '';
  const sure = n.confidence < ENOUGH.confidence ? ', which may be wrong in places' : '';
  return ` The words in it${sure}:\n${cut}${more}\n`;
}
