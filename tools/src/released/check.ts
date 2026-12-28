import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding, ROOT, isMain, report } from '../lib.ts';
import { NOTES, checkNotes } from '../release/notes.ts';
import { checkFeatures, dayOf, overdue } from './features.ts';
import {
  INSTALLATION,
  KEPT,
  MADE_FROM,
  type MadeFrom,
  digestOf,
  migrationsNow,
  protocolNow,
  releasesIn,
} from './folder.ts';
import { type KeptMigration, checkMigrations } from './migrations.ts';
import type { KeptProtocol } from './proto-diff.ts';
import { type BreakRow, type Released, checkProtocol } from './protocol.ts';
import { publishedTags } from './versions.ts';
import { MAX_KEPT_BYTES } from './xkeep.ts';

/** Every release is whole and as it was made. */
export function checkFiles(root: string): Finding[] {
  return releasesIn(root).flatMap((version) => {
    const folder = `releases/${version}`;
    const file = (name: string): string => join(root, folder, name);
    const found: Finding[] = [];
    const say = (rule: string, name: string, note?: string): number =>
      found.push({ rule, file: `${folder}/${name}`, ...(note === undefined ? {} : { note }) });
    if (!existsSync(file(MADE_FROM))) return [{ rule: 'release-not-whole', file: `${folder}/${MADE_FROM}` }];
    const { files } = JSON.parse(readFileSync(file(MADE_FROM), 'utf8')) as MadeFrom;
    for (const name of KEPT) {
      if (!existsSync(file(name))) say('release-not-whole', name);
      else if (digestOf(readFileSync(file(name))) !== files[name])
        say('release-changed', name, 'it is made once');
    }
    for (const name of readdirSync(join(root, folder)))
      if (![...KEPT, MADE_FROM, NOTES].includes(name)) say('release-has-more', name);
    if (existsSync(file(INSTALLATION)) && statSync(file(INSTALLATION)).size > MAX_KEPT_BYTES)
      say('installation-too-large', INSTALLATION);
    return found;
  });
}

/** `check:released`: what is about to be released still fits every release before it (R-566). */
export function checkReleased(root: string, published?: ReadonlySet<string>): Finding[] {
  const whole = [...checkFiles(root), ...checkNotes(root), ...checkFeatures(root)];
  if (whole.length > 0) return whole;
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), 'utf8')) as T;
  const all = <T>(name: string): Released<T>[] =>
    releasesIn(root).map((version) => ({ version, kept: read<T>(`releases/${version}/${name}`) }));
  return [
    ...checkProtocol(
      protocolNow(root),
      all<KeptProtocol>('proto.json').filter(({ version }) => published?.has(`mac-v${version}`) ?? true),
      read<BreakRow[]>('proto/breaks.json'),
      published === undefined ? 'offline' : 'published',
    ),
    ...checkMigrations(migrationsNow(root), all<KeptMigration[]>('migrations.json')),
  ];
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const online = args.at(-1) === '--published';
  if (online) args.pop();
  const [root = ROOT] = args;
  if (args.length > 1 || root.startsWith('--'))
    throw new Error('usage: pnpm check:released [root] [--published]');
  if (!online && releasesIn(root).length > 0)
    console.warn('Checking all schemas offline. Use pnpm check:released --published for published apps.');
  // No branch turns red because a day has come.
  for (const line of overdue(root, dayOf(new Date()))) console.warn(`::warning::${line}`);
  report('check:released', checkReleased(root, online ? publishedTags(root) : undefined));
}
