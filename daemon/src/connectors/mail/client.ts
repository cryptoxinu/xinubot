import type { JsonObject } from '@xinu/proto';
import { type ApiParts, ApiReader } from '../shared/api-reader.ts';

export {
  type Provider,
  ProviderRefused,
  type Query,
  type Refusal,
  eachOf,
  idIn,
  isObject,
  listIn,
  objectIn,
  textIn,
} from '../shared/api-reader.ts';

/** Reads from the service of a mailbox. It has no way to say another method than GET. */
export class MailClient extends ApiReader {
  constructor(o: ApiParts) {
    super(o, { service: 'the mail service', thing: 'mail', asker: 'mail' });
  }
}

/** An explicit empty list is evidence. An omitted or malformed list is not. */
export function namesIn(x: JsonObject, field: string): string[] | null {
  const all = x[field];
  return Array.isArray(all) && all.every((n) => typeof n === 'string') ? all : null;
}
