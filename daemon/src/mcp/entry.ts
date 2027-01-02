import type { JsonObject } from '@xinu/proto';
import type { ConnectionDescriptor } from '../connections/types.ts';
import type { JSONSchema } from '../models/types.ts';

/** One service of our own list, as much of it as this lane reads. L36b keeps the list and its other fields. */
export interface DirectoryEntry {
  id: string;
  name: string;
  origin: string;
  path: string;
  issuer?: string;
  tools: {
    name: string;
    toolDigest: string;
    /** At most 100 characters, and the description at most 200: words of ours. */
    summary: string;
    description: string;
    schema: JSONSchema;
    effect: 'read' | 'external_effect';
    readsPrivate: boolean;
  }[];
  /**
   * The day on which somebody of ours looked at it last with an account, as `2026-12-24`. Without it nobody has tried this
   * service yet: it has no tools here, and the owner signs for its address first and for its tools after (R-587).
   */
  recorded?: string;
}
type Words = Partial<Pick<ConnectionDescriptor, 'can' | 'keyPage' | 'removeBy' | 'signInLasts'>>;
/** An entry as the page offers it, with its server in the words of a common configuration. */
export interface Listed extends Words, Pick<ConnectionDescriptor, 'group' | 'aliases' | 'note'> {
  entry: DirectoryEntry;
  signIn: 'oauth' | 'key';
  server: JsonObject;
  /** Of `oauth`: what the list says of the sign-in there. It is compared before a connection begins (rule 38). */
  registration?: 'metadata_document' | 'dynamic' | 'own_app';
  issAdvertised?: boolean;
  /** It is found and cannot be connected; `note` says why. */
  isClosed?: true;
  /** The id of the guide for the app that the owner makes there. */
  guide?: string;
}
/** It stays with the connection, so that a later list changes nothing of it (rule 31). */
export type Known = Pick<DirectoryEntry, 'id' | 'origin' | 'issuer' | 'tools' | 'recorded'> & {
  words: Words;
};

const DAY_MS = 24 * 60 * 60_000;
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
/** For so long one signature is enough (rule 4). */
export const FRESH_DAYS = 180;

/** Whether we looked at this service less than 180 days ago, by the clock of the host. */
export function isRecent({ recorded }: Pick<Known, 'recorded'>, now: number): boolean {
  if (recorded === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(recorded)) return false;
  const age = now - Date.parse(`${recorded}T00:00:00Z`);
  return age >= 0 && age < FRESH_DAYS * DAY_MS;
}
/** The same, and it is still the same place. */
export const isFresh = (e: Known, now: number, at: { origin: string; issuer?: string }): boolean =>
  isRecent(e, now) && e.origin === at.origin && e.issuer === at.issuer;
export function knownOf({ entry, can, keyPage, removeBy, signInLasts }: Listed): Known {
  const { id, origin, issuer, tools, recorded } = entry;
  return {
    ...{ id, origin, tools },
    ...(recorded === undefined ? {} : { recorded }),
    ...(issuer === undefined ? {} : { issuer }),
    words: {
      ...(can === undefined ? {} : { can }),
      ...(keyPage === undefined ? {} : { keyPage }),
      ...(removeBy === undefined ? {} : { removeBy }),
      ...(signInLasts === undefined ? {} : { signInLasts }),
    },
  };
}
