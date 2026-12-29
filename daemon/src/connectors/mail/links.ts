import type { Json, JsonObject } from '@xinu/proto';
import { type Link, type LinksOf, addressesIn } from '../../web/address-record.ts';
import { mailAddress } from '../shared/mail-address.ts';

const isObject = (x: Json | undefined): x is JsonObject =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const rows = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v : [v ?? null]).filter(isObject);

/** The facts stand first, on a line of their own. Null for words of ours that stand in their place. */
function factsIn(text: string): JsonObject | null {
  try {
    const facts = JSON.parse(text) as Json;
    return isObject(facts) ? facts : null;
  } catch {
    return null;
  }
}
const mailsIn = (facts: JsonObject): JsonObject[] => [...rows(facts['mails']), ...rows(facts['mail'])];

/**
 * The addresses in the mails that were read. Each counts as told by that mail and by nobody else: a stranger chose it, so
 * one that is made out of it is not one that the owner gave.
 */
export const linksIn: LinksOf = ({ result }): Link[] => {
  const [first] = result.content;
  if (first?.type !== 'text') return [];
  // A long result was cut in its middle. Without the facts nobody knows which mail a text is of.
  const facts = factsIn(first.text);
  if (facts === null) return [];
  return mailsIn(facts).flatMap((m) => {
    const ref = m['ref'];
    const id = isObject(ref) ? ref['messageId'] : undefined;
    if (typeof id !== 'string' || /\s/.test(id)) return [];
    const texts = [m['subject'], m['snippet']].filter((s) => typeof s === 'string');
    for (const n of [m['textBlock'], m['quotedBlock']]) {
      const block = typeof n === 'number' ? result.content[n] : undefined;
      if (block?.type === 'text') texts.push(block.text);
    }
    // personOf puts the actual mailbox last, after any display name. Never take an address out of the name.
    const from = m['from'];
    const shown = typeof from === 'string' && !from.startsWith('[no address]') ? from : '';
    const mailbox = shown.endsWith('>') ? shown.slice(shown.lastIndexOf('<') + 1, -1) : shown;
    const sender = mailAddress(mailbox.split(' (', 1)[0] ?? '');
    return texts.flatMap(addressesIn).map((url) => ({
      url,
      from: `mail:${id}`,
      ...(sender === null ? {} : { sender }),
    }));
  });
};
