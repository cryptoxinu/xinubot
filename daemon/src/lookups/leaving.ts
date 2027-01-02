import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import type { ActionFacts } from '../tools/types.ts';
import { checkQuery } from '../web/query-check.ts';
import { SERVICES, type Service } from './services.ts';

/**
 * One text as it leaves this Mac: without a secret, and without an address or a number of a person. A name of a place has
 * none of them, so a text with one is refused and not mended: what is left would be another place. `thread`: the talk that
 * it comes from, whose withheld words stay here as well.
 */
export function asItLeaves(redactor: Redactor, thread: string, text: string, most: number): string {
  const redacted = redactor.redact(text, 'provider', { thread });
  if (redacted.hits.length > 0) throw new XinuError('invalid_argument', 'a place has no secret in it');
  const { sent, cut, contact } = checkQuery(redacted.text, { private: true, most });
  if (contact.length > 0)
    throw new XinuError('invalid_argument', 'a place has no e-mail address and no telephone number in it');
  if (sent === '' || cut) throw new XinuError('invalid_argument', 'this names no place');
  return sent;
}

const POSTCODE = /^(?=.*\d)[\p{L}\d][\p{L}\d -]{1,8}[\p{L}\d]$/u;
/** For the weather a town or a postcode is enough, so the address of a house never leaves (SEC-410). */
export function townAsItLeaves(redactor: Redactor, thread: string, text: string): string {
  const town = asItLeaves(redactor, thread, text, 80);
  if (/\d/.test(town) && !POSTCODE.test(town))
    throw new XinuError('invalid_argument', 'give the town or the postcode alone, and no street or number');
  return town;
}

/** What the policy, the owner and the log are told of a call. */
export function lookupFacts(service: Service, query: string): ActionFacts {
  const { asks, origin } = SERVICES[service];
  return {
    ...{ risks: [], account: null, machine: 'host', subject: { kind: 'site', origin } },
    ...{ target: { service: asks, query }, payload: new TextEncoder().encode(`Ask ${asks} for: ${query}`) },
    sink: { kind: 'listed_search', names: asks, query },
    // It is asked at that place itself, for the owner.
    tellsPlace: false,
  };
}
