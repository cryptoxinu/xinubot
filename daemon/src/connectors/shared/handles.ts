import { domainToASCII, domainToUnicode } from 'node:url';
import type { JsonObject, Labels, Origin } from '@xinu/proto';
import type { NewId } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import type { Reader } from '../../engine/rows.ts';
import { handleOf } from '../../policy/case.ts';
import { isKnown as isKnownAt } from '../../policy/correspondents.ts';
import type { Tx } from '../../store/index.ts';

export { sourceRef } from '../../connections/registry.ts';

/** An address at which somebody is reached. `value` is what `contacts_sent.handle` holds. */
export interface Handle {
  kind: 'email' | 'phone' | 'slack_user' | 'slack_conversation' | 'text_chat';
  value: string;
  accountId?: string;
}

const MOST_LOCAL = 64;
const MOST_DOMAIN = 253;
/** E.164: a plus and at most 15 digits, the first of them no zero. */
const PHONE = /^\+[1-9]\d{6,14}$/;
const BLANK = /[\s\p{Cc}\p{Cf}\p{Zs}]/u;
/** What a mail program writes between two numbers, a chat or a name never holds. */
const PLAIN_ID = /^[^\s\p{Cc}\p{Cf}]{1,300}$/u;

/**
 * The one form of an address (rule 7), or null when it is none. A mail address gets small letters, as the policy compares
 * it (R-536). Two that differ before the @ by a dot or a tag are two, until the owner says that they are one person.
 */
export function parseHandle(kind: Handle['kind'], raw: string): Handle | null {
  const given = raw.trim().normalize('NFC');
  if (kind === 'email') {
    const value = mailAddress(given);
    return value === null ? null : { kind, value };
  }
  if (kind === 'phone') {
    const digits = given.replaceAll(/[\s()./\u00a0-]/g, '').replace(/^00/, '+');
    return PHONE.test(digits) ? { kind, value: digits } : null;
  }
  return PLAIN_ID.test(given) ? { kind, value: given } : null;
}
function mailAddress(given: string): string | null {
  const at = given.lastIndexOf('@');
  const [local, domain] = [given.slice(0, at), given.slice(at + 1)];
  if (at < 1 || local.length > MOST_LOCAL || domain === '') return null;
  // A blank or a bracket belongs to a list or to a name, and whoever reads one of these by itself has cut it wrongly.
  if (/[<>,;:\\"()[\]]/.test(local) || local.includes('@') || BLANK.test(given)) return null;
  // Empty for what is no name of a host.
  const ascii = domainToASCII(domain).toLowerCase();
  if (ascii === '' || ascii.length > MOST_DOMAIN || !/^[a-z0-9.-]+$/.test(ascii)) return null;
  // Between two dots of a name there is always something.
  if (!ascii.includes('.') || ascii.split('.').includes('')) return null;
  return handleOf(`${local}@${ascii}`);
}

/** What people read: a domain with other letters stands there in both of its forms, so that none passes for another. */
export function shownHandle(h: Pick<Handle, 'kind' | 'value'>): string {
  if (h.kind !== 'email') return h.value;
  const domain = domainOf(h.value);
  const letters = domainToUnicode(domain);
  return letters === domain || letters === '' ? h.value : `${h.value} (${letters})`;
}
export const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1);
export const sameHandle = (a: Handle, b: Handle): boolean => a.kind === b.kind && a.value === b.value;

/** An entry of `entities.handles` is the address itself, or `{ value }` with more about it. */
const valueIn = (h: unknown): string | null => {
  if (typeof h === 'string') return h;
  const value = typeof h === 'object' && h !== null ? (h as JsonObject)['value'] : undefined;
  return typeof value === 'string' ? value : null;
};

/** What `ensurePerson` needs to know of whom it works for. */
export interface PersonContext {
  space: string;
  clock: Clock;
  newId: NewId;
  /** The addresses of the owner, which are never somebody else. */
  own: readonly string[];
  /** Where the address stood, for the purge of an account. */
  privateSources: readonly string[];
}

/**
 * The person of this space with exactly this address, or a new one of whom nothing is known. Null for the owner. Two
 * rows are never joined here (rule 8).
 */
export function ensurePerson(
  t: Tx,
  ctx: PersonContext,
  h: Handle,
  name: string | null,
  origin: Origin,
): string | null {
  if (ctx.own.some((own) => handleOf(own) === h.value)) return null;
  const there = personWith(t, ctx.space, h.value);
  if (there !== null) return there;
  const id = ctx.newId('ent');
  const labels: Labels = {
    ...{ spaces: [ctx.space], private: true, untrusted: origin === 'untrusted' },
    privateSources: [...ctx.privateSources],
  };
  t.prepare(
    `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
     VALUES (?, ?, 'person', ?, ?, 0, ?, ?, ?)`,
  ).run([
    ...[id, ctx.space, t.clean(name ?? h.value, null), JSON.stringify([h.value]), origin],
    ...[JSON.stringify(labels), ctx.clock.now()],
  ]);
  return id;
}
/** The person of this space with exactly this address, or null. */
export function personWith(r: Reader, space: string, handle: string): string | null {
  const row = r
    .prepare(
      `SELECT e.id, h.value AS handle FROM entities e, json_each(e.handles) h
       WHERE e.space = ? AND e.kind = 'person' AND e.merged_into IS NULL AND instr(lower(h.value), lower(?)) > 0 ORDER BY e.id`,
    )
    .all([space, handleOf(handle)])
    .find((x) => isIn(x['handle'], handle));
  return row === undefined ? null : String(row['id']);
}
/** Whether this space knows an address from its owner or from what the owner sent, and not only from a mail. */
export function isKnown(r: Reader, space: string, handle: string): boolean {
  // What counts as a proof is the policy's to say: a mail that a bot sent makes nobody known.
  const accounts = r.prepare('SELECT id FROM accounts WHERE space = ?').all([space]);
  if (accounts.some((a) => isKnownAt(r, String(a['id']), handle))) return true;
  return r
    .prepare(
      `SELECT h.value AS handle FROM entities e, json_each(e.handles) h
       WHERE e.space = ? AND e.kind = 'person' AND e.origin <> 'untrusted' AND instr(lower(h.value), lower(?)) > 0`,
    )
    .all([space, handleOf(handle)])
    .some((x) => isIn(x['handle'], handle));
}
/** The audience of a person of this space, once the owner has confirmed it. */
export function confirmedAudience(r: Reader, space: string, handle: string): string | null {
  const row = r
    .prepare(
      `SELECT h.value AS handle, e.audience FROM entities e, json_each(e.handles) h
       WHERE e.space = ? AND e.kind = 'person' AND e.audience_confirmed = 1 AND e.audience IS NOT NULL
         AND instr(lower(h.value), lower(?)) > 0`,
    )
    .all([space, handleOf(handle)])
    .find((x) => isIn(x['handle'], handle));
  return row === undefined ? null : String(row['audience']);
}
/** Whether this entry of a person is the address, however either of them is written. */
function isIn(entry: unknown, handle: string): boolean {
  const value = valueIn(parsed(String(entry)));
  return value !== null && handleOf(value) === handleOf(handle);
}
/** A handle that is an object comes out of the database as its text. */
function parsed(s: string): unknown {
  if (!s.startsWith('{')) return s;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
