import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateNews } from '@xinu/proto';
import { starter, starters } from '../bots/starters.ts';
import { compareVersions, isVersion } from '../update/versions.ts';

/** Beside the bundle, and in the source at the top of the repository. */
const FOLDER = [
  join(import.meta.dirname, 'releases'),
  join(import.meta.dirname, '..', '..', '..', 'releases'),
].find((dir) => existsSync(dir));
/** The page shows a year of releases, and no longer list. */
const MOST = 12;

interface Note {
  for: string;
  text: string;
}
let read: UpdateNews[] | null = null;

/** What the releases up to this one brought, the newest first. It came with the build and never changes while it runs. */
export function news(): UpdateNews[] {
  read ??= newsIn(FOLDER);
  return read;
}
export function newsIn(folder: string | undefined): UpdateNews[] {
  if (folder === undefined) return [];
  return readdirSync(folder)
    .filter((version) => isVersion(version) && existsSync(join(folder, version, 'notes.json')))
    .sort((a, b) => compareVersions(b, a))
    .slice(0, MOST)
    .map((version) => {
      const notes = JSON.parse(readFileSync(join(folder, version, 'notes.json'), 'utf8')) as Note[];
      return {
        version,
        notes: notes.map(({ for: who, text }) => ({
          ...(who === 'owner' ? {} : { name: nameOf(who) }),
          text,
        })),
      };
    });
}
/** A starter that is gone meanwhile is still in the notes of an older release. */
const nameOf = (who: string): string =>
  who.startsWith('skill/')
    ? who.slice('skill/'.length).replaceAll('-', ' ')
    : starters().includes(who)
      ? starter(who).profile.name
      : who;
