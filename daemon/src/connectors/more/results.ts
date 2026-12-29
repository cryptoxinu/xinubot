import type { Json, JsonObject } from '@xinu/proto';
import { addressesIn, type LinksOf } from '../../web/address-record.ts';
import { isObject, jsonOf } from '../shared/api-reader.ts';
import type { MaskSecrets } from '../shared/mask.ts';

const LIMIT = 32000;
/** Keep whole records. Where even one will not fit, say so instead of returning broken JSON. */
export function resultText(raw: Json, mask: MaskSecrets): string {
  const clean = (value: Json): Json => {
    if (typeof value === 'string') return mask(value).text;
    if (Array.isArray(value)) return value.map(clean);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  const value = clean(raw);
  const text = JSON.stringify(value);
  if (text.length <= LIMIT) return text;
  const data: JsonObject = Array.isArray(value) ? { items: value } : isObject(value) ? { ...value } : {};
  data['truncated'] = true;
  for (const [key, part] of Object.entries(data)) {
    if (typeof part === 'string' && part.length > 4096) data[key] = part.slice(0, 4096);
    if (Array.isArray(part)) {
      const records: Json[] = [];
      let used = 0;
      for (const record of part) {
        used += JSON.stringify(record).length + 1;
        if (used > 24000) break;
        records.push(record);
      }
      data[key] = records;
      if (records.length !== part.length) data['omitted'] = part.length - records.length;
    }
  }
  const answer = JSON.stringify(data);
  return answer.length <= LIMIT
    ? answer
    : JSON.stringify({ truncated: true, reason: 'Narrow the search or read one item.' });
}

export const appLinks: LinksOf = ({ tool, result }) => {
  if (result.isError || result.origin !== 'untrusted') return [];
  const [head, ...blocks] = result.content;
  const facts = head?.type === 'text' ? jsonOf(Buffer.from(head.text)) : null;
  const account = isObject(facts) ? facts['account'] : null;
  if (typeof account !== 'string' || /\s/.test(account)) return [];
  return blocks
    .flatMap((b) => (b.type === 'text' ? addressesIn(b.text) : []))
    .map((url) => ({ url, from: tool + ':' + account }));
};
