import type { Json, JsonObject } from '@xinu/proto';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';

const isObject = (x: Json | undefined): x is JsonObject =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** The addresses in events that were read. Whoever sent the invitation chose them, so each counts as told by it alone. */
export const linksIn: LinksOf = ({ result }): Link[] => {
  const [first] = result.content;
  if (first?.type !== 'text') return [];
  let facts: Json;
  try {
    facts = JSON.parse(first.text) as Json;
  } catch {
    // A long result was cut in its middle. Without the facts nobody knows which event a text is of.
    return [];
  }
  const events = isObject(facts) && Array.isArray(facts['events']) ? facts['events'].filter(isObject) : [];
  return events.flatMap((e) => {
    const id = e['id'];
    if (typeof id !== 'string' || /\s/.test(id)) return [];
    const texts = [e['title'], e['location']].filter((s) => typeof s === 'string');
    const block = typeof e['notesBlock'] === 'number' ? result.content[e['notesBlock'] - 1] : undefined;
    if (block?.type === 'text') texts.push(block.text);
    return texts.flatMap(addressesIn).map((url) => ({ url, from: `event:${id}` }));
  });
};
