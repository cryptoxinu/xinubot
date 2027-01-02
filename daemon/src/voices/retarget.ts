import { isDeepStrictEqual } from 'node:util';
import type { Json, JsonObject, SendTarget } from '@xinu/proto';
import { validateSendTarget } from '@xinu/proto/validators';
import { readersIn } from '../connectors/shared/mail-address.ts';
import { XinuError } from '../errors.ts';
import type { Recipient } from './types.ts';

const PEOPLE = ['to', 'cc', 'bcc'] as const;
const refuse = (message: string): never => {
  throw new XinuError('invalid_argument', message, { field: 'target' });
};

/** The people in a target that names them one by one. Null for one that names a room or a chat. */
export function peopleIn(target: JsonObject): Pick<Recipient, 'kind' | 'handle'>[] | null {
  if (!Array.isArray(target['to'])) return null;
  return PEOPLE.flatMap((kind) => ((target[kind] ?? []) as string[]).map((handle) => ({ kind, handle })));
}

/**
 * What the owner's editor may change of where a draft goes: people, the subject of a first message, and files that are
 * left out. The account and the thread stay, and so does a chat, whose people are not chosen here.
 */
export function retarget(now: JsonObject, wanted: Json | undefined, subject: string | undefined): JsonObject {
  const isReply = now['replyTo'] !== undefined;
  const next = wanted === undefined ? now : (wanted as JsonObject);
  const line = subject ?? next['subject'];
  const target = line === undefined ? next : { ...next, subject: line };
  // An app writes the fields in an order of its own.
  if (isDeepStrictEqual(target, now)) return now;
  if (!validateSendTarget(target)) return refuse('that is nowhere to send to');
  const isNamed = peopleIn(now) !== null;
  const free = new Set<string>([
    'attachments',
    ...(isNamed ? PEOPLE : []),
    ...(isReply || !isNamed ? [] : ['subject']),
  ]);
  const keys = new Set([...Object.keys(now), ...Object.keys(target)]);
  for (const key of keys)
    if (!free.has(key) && !isDeepStrictEqual(now[key], (target as unknown as JsonObject)[key]))
      return refuse(
        isNamed ? `${key} of a draft stays as it is` : 'ask for a new draft to write to somebody else',
      );
  // Each file of the draft once at the most: the same one twice would be one more.
  const files = [...(now['attachments'] as Json[])];
  for (const a of (target as SendTarget).attachments) {
    const at = files.findIndex((f) => isDeepStrictEqual(f, a));
    if (at < 0) return refuse('a file is added by asking for it');
    files.splice(at, 1);
  }
  if (peopleIn(target)?.length === 0) return refuse('somebody has to get it');
  const written = inForm(target);
  return isDeepStrictEqual(written, now) ? now : written;
}
/** An address of a mail in the form in which it goes out, so that "Send" finds nothing in it that it has to change first. */
function inForm(target: JsonObject): JsonObject {
  if (target['channel'] !== 'mail') return target;
  const readers = PEOPLE.map((kind) => [kind, readersIn((target[kind] ?? []) as string[])] as const);
  return { ...target, ...Object.fromEntries(readers) };
}
