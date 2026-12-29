import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Tx } from '../../store/index.ts';
import type { Reader } from '../types.ts';

/** A question of a bot, and what the owner answered on its card in words of their own. */
export interface CardAnswer {
  id: string;
  prompt: string;
  answer: string;
  labels: Labels;
}
/**
 * Whoever keeps which answers the other bots may know. They are read beside the owner's words in the request that is made
 * for these anyway, and never by one of their own. `everyday`: those of which the reading says so beyond doubt.
 */
export interface AnswerSink {
  due(r: Reader, threadId: string): CardAnswer[];
  read(t: Tx, answers: readonly CardAnswer[], everyday: ReadonlySet<string>): void;
}

/** What the answer to a request grows by for them. */
export const MORE_OUTPUT = 150;
export const ON_CARDS = `Between the marks \`card_answers\` stand questions of the assistant and what the owner answered on a card. Make no items
of them. Give back one entry in \`answers\` for each, after the items:

- \`n\`: its number.
- \`everyday\`: true only when each of the owner's other assistants may be told it, as one tells a colleague which seat or
  which hotel somebody likes. False when it says something, or lets one guess something, about anybody's health, treatment,
  body, feelings, beliefs, love, family trouble, money, work trouble or the law; when it gives a private reason why somebody
  is away, late or says no; when the owner says there, or in their words here, that it is not for everyone; and in doubt.
- \`about_task\`: true only when the answer says what was asked for and nothing beside it.`;

const ENTRY: JsonObject = {
  type: 'object',
  properties: {
    ...{ n: { type: 'integer' }, everyday: { type: 'boolean' }, about_task: { type: 'boolean' } },
  },
  required: ['n', 'everyday', 'about_task'],
  additionalProperties: false,
};
export const ANSWERS: JsonObject = { type: 'array', items: ENTRY };

const line = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const answersText = (answers: readonly CardAnswer[]): string =>
  answers
    .map((a, i) => `[${i + 1}] The assistant asked: ${line(a.prompt)}\nThe owner answered: ${line(a.answer)}`)
    .join('\n');

/**
 * The ids of those that the reading calls everyday and about the task. What is not said, said twice or said in another
 * form is none of them.
 */
export function everydayIn(said: Json, answers: readonly CardAnswer[]): Set<string> {
  const list = typeof said === 'object' && said !== null && !Array.isArray(said) ? said['answers'] : null;
  const entries = (Array.isArray(list) ? list : []).flatMap((e) =>
    typeof e === 'object' && e !== null && !Array.isArray(e) ? [e] : [],
  );
  return new Set(
    answers.flatMap(({ id }, i) => {
      const [one, ...more] = entries.filter((e) => e['n'] === i + 1);
      return more.length === 0 && one?.['everyday'] === true && one['about_task'] === true ? [id] : [];
    }),
  );
}

/** Whether a talk has all that these labels name, so that the answer goes to no model that its talk may not go to. */
export const isWithin = (l: Labels, talk: Labels): boolean =>
  (!l.untrusted || talk.untrusted) &&
  (!l.private || talk.private) &&
  l.spaces.every((s) => talk.spaces.includes(s)) &&
  l.privateSources.every((s) => talk.privateSources.includes(s));
