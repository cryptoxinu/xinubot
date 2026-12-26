import type { Json, JsonObject } from '@xinu/proto';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';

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
