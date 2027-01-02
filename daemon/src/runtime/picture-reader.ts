import type { RunContext } from '../engine/types.ts';
import type { ModelRef } from '../models/types.ts';
import { LOOKER, LOOKER_TOKENS, numbered, parted } from '../pictures/reader.ts';
import { PER_REQUEST, type PicturePlace, type Pictures } from '../pictures/types.ts';
import { type AnswerParts, ask } from './answer.ts';
import {
  type Entry,
  type Part,
  isText,
  labelsOfParts,
  part,
  plainText,
  textPart,
  userEntry,
} from './history.ts';
import { aside, quietly } from './log-writer.ts';
import { shorter } from './notes.ts';
import { picturesIn } from './pictures.ts';
import type { WhoAnswered } from './types.ts';

/** Of the question that the pictures came with. */
const QUESTION_TOKENS = 500;

/** The words that the pictures came with, as whoever looks at them for another model is asked. */
function questionIn(entries: readonly Entry[]): Part {
  const asked = entries.findLast((e) => e.parts.some((p) => p.kind === 'owner' || p.kind === 'task'));
  const parts =
    asked?.parts.filter((p) => (p.kind === 'owner' || p.kind === 'task') && isText(p.block)) ?? [];
  const words = shorter(plainText(parts.map((p) => p.block)), QUESTION_TOKENS);
  return textPart(
    'order',
    `The question: ${words === '' ? 'What does it show?' : words}`,
    labelsOfParts(parts),
  );
}

/** Has a model look at pictures for the one that answers (L48, rule 15), in steps beside the conversation. */
export class PictureReader {
  readonly #p: AnswerParts;

  constructor(p: AnswerParts) {
    this.#p = p;
  }

  /** What was said of each picture is kept with it, and so is why nobody has looked. */
  async look(
    pictures: Pictures,
    o: {
      ctx: RunContext;
      sessionId: string;
      place: PicturePlace;
      blobs: readonly string[];
      /** The conversation, for the question and the labels. */
      entries: readonly Entry[];
      chain: ModelRef[];
      /** Why one of them may not be asked any more, looked at as each request leaves (R-736). */
      astray: ((ref: ModelRef) => string | null) | undefined;
      answered: (a: WhoAnswered) => void;
    },
  ): Promise<void> {
    const { chain, ctx, place } = o;
    const labels = new Map(picturesIn(o.entries).map((p) => [p.blob, p.labels]));
    const granted = pictures.claim(
      o.blobs.filter((blob) => !pictures.isDescribed(blob, place)),
      place,
      'reader',
    );
    const wanted = [...granted];
    for (let i = 0; i < wanted.length; i += PER_REQUEST) {
      const batch = wanted.slice(i, i + PER_REQUEST);
      const parts = batch.flatMap((blob, n): Part[] => {
        const own = labels.get(blob);
        if (own === undefined) return [];
        return [
          textPart('order', numbered(n + 1), own),
          part('file', { type: 'image', blob, mediaType: 'image/jpeg' }, own),
        ];
      });
      const answer = await quietly(
        ask(this.#p, {
          ...{ ctx, chain, astray: o.astray, signal: ctx.signal },
          keep: () => ({
            step: aside(o.sessionId, 'picture'),
            entries: [userEntry(...parts, questionIn(o.entries))],
          }),
          request: { tools: [], system: [{ text: LOOKER }], maxOutputTokens: LOOKER_TOKENS },
        }),
      );
      if (ctx.signal.aborted) return;
      const said = answer.kind === 'answer' ? plainText(answer.output?.parts.map((p) => p.block) ?? []) : '';
      if (answer.kind !== 'answer' || said.trim() === '') {
        this.#p.log().info('runtime.picture_reader', { run: ctx.run.id, ended: answer.kind });
        for (const blob of batch) pictures.described(blob, place, { state: 'no_model' });
        continue;
      }
      o.answered(answer);
      const each = parted(said, batch.length);
      for (const [n, blob] of batch.entries())
        pictures.described(blob, place, { state: 'described', text: each[n] ?? '', by: answer.ref });
    }
  }
}
