import type { Json } from '@xinu/proto';
import { CannotDo } from '../outcome.ts';
import type { Operation, Tool } from '../types.ts';

const ROW = 'own_mac';
const text = (maxLength: number): Json => ({ type: 'string', minLength: 1, maxLength });

function op(effect: Operation['effect'], properties: Record<string, Json>, required: string[]): Operation {
  return {
    schema: { type: 'object', properties, required, additionalProperties: false },
    ...{ effect, labels: 'per_result', notYet: ROW },
  };
}

/**
 * Apple's Notes, which are reached through the owner's own Mac (R-640). That way is L91b's, which takes the place of the
 * row. Until then the tool is here so that a bot finds the answer and does not look for a way round it. No operation is
 * ever judged or run: the executor answers with the row. A note that is there is never changed, so nothing adds to one.
 */
export function notesTool(): Tool {
  const never = (): Promise<never> => Promise.reject(new CannotDo(ROW));
  return {
    name: 'notes',
    description:
      "The owner's notes in Apple's Notes app: read them, write a new one. It cannot do that yet, and each operation says so together with what the owner can have instead. Never say that something was saved in Notes.",
    localSummary: "Apple's Notes app: why notes there cannot be read or written yet, and what can be done",
    load: 'deferred',
    operations: {
      list: op(
        'read',
        {
          folder: text(200),
          text: text(200),
          id: text(512),
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
        [],
      ),
      create: op('external_effect', { folder: text(200), title: text(200), text: text(100_000) }, [
        'title',
        'text',
      ]),
    },
    notYet: {
      [ROW]: {
        kind: 'not_built',
        what: 'I cannot read your notes yet.',
        nearest: 'I can keep the note myself, or hand you the text to save in Notes.',
        lane: 'L91b',
      },
    },
    facts: never,
    run: never,
    summary: () => 'Looking at Notes',
  };
}
