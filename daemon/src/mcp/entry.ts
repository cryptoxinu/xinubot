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
  /** The day on which somebody of ours looked at it last, as `2026-12-24`. */
  recorded: string;
}
/** It stays with the connection, so that a later list changes nothing of it (rule 31). */
export type Known = Pick<DirectoryEntry, 'id' | 'origin' | 'issuer' | 'tools' | 'recorded'>;

const DAY_MS = 24 * 60 * 60_000;
/** For so long one signature is enough (rule 4). */
export const FRESH_DAYS = 180;

/** Whether we looked at this service less than 180 days ago, by the clock of the host, and it is still the same place. */
export function isFresh(e: Known, now: number, at: { origin: string; issuer?: string }): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.recorded)) return false;
  const age = now - Date.parse(`${e.recorded}T00:00:00Z`);
  return age >= 0 && age < FRESH_DAYS * DAY_MS && e.origin === at.origin && e.issuer === at.issuer;
}
export const knownOf = ({ id, origin, issuer, tools, recorded }: DirectoryEntry): Known => ({
  ...{ id, origin, tools, recorded },
  ...(issuer === undefined ? {} : { issuer }),
});
