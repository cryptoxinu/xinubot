import type { Finding } from '../lib.ts';
import type { Released } from './protocol.ts';

/** A migration as `releases/<version>/migrations.json` keeps it. */
export interface KeptMigration {
  version: number;
  name: string;
  digest: string;
}

/**
 * What a release has run on the owner's Mac never changes and never goes, and what comes later has a higher number. So every
 * database has had the same ones in the same order (R-566).
 */
export function checkMigrations(
  now: readonly KeptMigration[],
  releases: readonly Released<readonly KeptMigration[]>[],
): Finding[] {
  const found: Finding[] = [];
  const say = (rule: string, name: string, note: string): number =>
    found.push({ rule, file: `daemon/src/store/migrations/${name}`, note });
  const released = new Map<number, KeptMigration & { by: string }>();
  // From the oldest on, so that each is known by the release that brought it.
  for (const { version: by, kept } of releases.toReversed())
    for (const m of kept) if (!released.has(m.version)) released.set(m.version, { ...m, by });
  for (const m of released.values()) {
    const is = now.find((x) => x.version === m.version);
    if (is === undefined) say('migration-gone', m.name, `it ran with ${m.by}`);
    else if (is.digest !== m.digest || is.name !== m.name)
      say('migration-changed', m.name, `it ran with ${m.by}. What is new goes into a new one`);
  }
  const highest = Math.max(0, ...released.keys());
  for (const m of now)
    if (!released.has(m.version) && m.version < highest)
      say('migration-too-low', m.name, `the last release has had ${highest}. Take a higher number`);
  return found;
}
