import type { AttachmentBlock, Labels, MessageBlock } from '@xinu/proto';
import type { StoredInput } from '../engine/run-states.ts';
import type { Run } from '../engine/types.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import type { Part } from './history.ts';

type Reader = Pick<Tx, 'prepare'>;

/** What the part that lets bots work together (L14) has to say to a model. All of it is written by code. */
export interface LinkedInput {
  /** What a run that another one began is asked to do, by whom and within which limits. `about`: what marks it from above. */
  opening(r: Reader, run: Run, about: Labels): Part[];
  /** What an input tells of work that was given away, or null when it is not about any. */
  news(r: Reader, input: StoredInput): Part[] | null;
  /** What to say of a message of the owner that has called others into the talk, or null when it has not. */
  called(r: Reader, runId: string): Part | null;
  /** The words that such a guest has left in the talk, for its bot, after what the owner asked beside the work. */
  guest(r: Reader, runId: string, blocks: readonly MessageBlock[]): Part[];
  /** The files that a guest was called with and gets. They stand in the message of the other talk, and are its own for this run alone. */
  files(r: Reader, runId: string): AttachmentBlock[];
  /** One line for a run that has just used its tools `latest` times, or null. */
  aside(r: Reader, run: Run, latest: number): Part | null;
}
const parts = new Registry<'linked', LinkedInput>('input of linked runs');

/** In `wire` only. */
export function registerLinkedInput(l: LinkedInput): void {
  parts.add('linked', l);
}
/** What one kind of news says to a model, for a part that is no bot. Null: there is nothing to say of it any more. */
export type NewsWords = (r: Reader, input: StoredInput) => Part[] | null;
const news = new Registry<StoredInput['kind'], NewsWords>('news of a kind');

/** In `wire` only. */
export function registerNews(kind: StoredInput['kind'], words: NewsWords): void {
  news.add(kind, words);
}
export const newsWords = (kind: StoredInput['kind']): NewsWords | undefined => news.get(kind);
export const linkedInput = (): LinkedInput | undefined => parts.get('linked');
