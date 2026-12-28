import type { Json } from '@xinu/proto';
import { CannotDo } from '../outcome.ts';
import type { Operation, Tool } from '../types.ts';

const ROW = 'icloud';
const text = (maxLength: number): Json => ({ type: 'string', minLength: 1, maxLength });

function op(effect: Operation['effect'], properties: Record<string, Json>, required: string[]): Operation {
  return {
    schema: { type: 'object', properties, required, additionalProperties: false },
    ...{ effect, deletes: false, labels: 'per_result', notYet: ROW },
  };
}

/**
 * Apple's Notes, which no program can reach (R-520). It is here so that a bot finds the answer and does not look for a
 * way round it. No operation is ever judged or run: the executor answers with the row.
 */
export function notesTool(): Tool {
  const never = (): Promise<never> => Promise.reject(new CannotDo(ROW));
  return {
    name: 'notes',
    description:
      "The owner's notes in Apple's Notes app: read them, write one, add to one. Other programs have no way in, and each operation says so together with what the owner can have instead. Never say that something was saved in Notes.",
    localSummary: "Apple's Notes app: why notes there cannot be read or written, and what can be done",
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
      append: op('external_effect', { id: text(512), text: text(100_000) }, ['id', 'text']),
    },
    notYet: {
      [ROW]: {
        kind: 'no_route',
        what: 'Apple keeps your notes in iCloud and gives other programs no way in.',
        nearest: 'I can keep the note myself, or hand you the text to save in Notes.',
      },
    },
    facts: never,
    run: never,
    summary: () => 'Looking at Notes',
  };
}
