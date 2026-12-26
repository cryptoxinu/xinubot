import type { Json, JsonObject } from '@xinu/proto';
import { type AnswersOf, type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';
import { peopleIn } from './headers.ts';

const isObject = (x: Json | undefined): x is JsonObject =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const rows = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v : [v ?? null]).filter(isObject);

/**
 * The addresses in the mails that were read. Each counts as told by that mail and by nobody else: a stranger chose it, so
 * one that is made out of it is not one that the owner gave.
 */
export const linksIn: LinksOf = ({ result }): Link[] => {
  const [first] = result.content;
  if (first?.type !== 'text') return [];
  let facts: Json;
  try {
    facts = JSON.parse(first.text) as Json;
  } catch {
    // A long result was cut in its middle. Without the facts nobody knows which mail a text is of.
    return [];
  }
  if (!isObject(facts)) return [];
  return [...rows(facts['mails']), ...rows(facts['mail'])].flatMap((m) => {
    const ref = m['ref'];
    const id = isObject(ref) ? ref['messageId'] : undefined;
    if (typeof id !== 'string' || /\s/.test(id)) return [];
    const texts = [m['subject'], m['snippet']].filter((s) => typeof s === 'string');
    for (const n of [m['textBlock'], m['quotedBlock']]) {
      const block = typeof n === 'number' ? result.content[n] : undefined;
      if (block?.type === 'text') texts.push(block.text);
    }
    return texts.flatMap(addressesIn).map((url) => ({ url, from: `mail:${id}` }));
  });
};

/**
 * Where these mails want their answers, when that is not who wrote them. It stands in the facts alone, whose words no
 * sender can close, so it is found there too when a long result was cut in its middle.
 */
export const answersIn: AnswersOf = ({ result }): string[] => {
  const [first] = result.content;
  if (first?.type !== 'text') return [];
  return [...first.text.matchAll(/"replyTo":("(?:[^"\\]|\\.)*")/g)].flatMap(([, value = '""']) =>
    peopleIn(JSON.parse(value) as string).map((p) => p.handle.value),
  );
};
