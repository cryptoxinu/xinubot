import type { Json, JsonObject } from '@xinu/proto';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';

const isObject = (x: Json | undefined): x is JsonObject =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * The addresses in the messages that were read. Each counts as told by that message and by nobody else: whoever wrote it
 * chose it, so one that is made out of it is not one that the owner gave.
 */
export const linksIn: LinksOf = ({ result }): Link[] => {
  const [first] = result.content;
  if (first?.type !== 'text') return [];
  let facts: Json;
  try {
    facts = JSON.parse(first.text) as Json;
  } catch {
    // Words of ours stand there in the place of facts.
    return [];
  }
  if (!isObject(facts)) return [];
  const told = [facts['messages'], facts['threads']].flatMap((x) => (Array.isArray(x) ? x : []));
  return told.filter(isObject).flatMap((m) => {
    const { id, textBlock } = m;
    const block = typeof textBlock === 'number' ? result.content[textBlock] : undefined;
    if (typeof id !== 'string' || /\s/.test(id) || block?.type !== 'text') return [];
    return addressesIn(block.text).map((url) => ({ url, from: `slack:${id}` }));
  });
};
