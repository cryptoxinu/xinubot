import { CHATS, lower } from './sorting.ts';
import type { Entry, SourceKind } from './types.ts';

/** A file with what it is taken for, and the folder of the bot that it lies in. */
export interface Sorted {
  entry: Entry;
  kind: SourceKind;
  /** The folder of a bot, with a slash at its end; empty for the top one. */
  home: string;
  /** Its path below that folder, in small letters. */
  within: string;
  /** Of a file of a skill: the folder with its `SKILL.md`, as the source writes it. */
  skill?: string;
}
/** A folder that holds who a bot is. */
export interface OldBot {
  home: string;
  /** The name of its folder; empty for the top one. */
  folder: string;
}

const HOME = /^(?:(?:bots|profiles|agents)\/[^/]+|workspace[^/]*)\//i;
const IDENTITY = /^(?:soul|identity|persona)\.md$/;
const KINDS: readonly [SourceKind, RegExp][] = [
  ['identity', IDENTITY],
  ['bot_file', /^bot\.yaml$/],
  ['instructions', /^(?:agents|rules)\.md$/],
  ['owner_profile', /^(?:memor(?:y|ies)\/)?(?:user|profile)\.md$/],
  ['core_memory', /^(?:memor(?:y|ies)\/(?:[^/]+\/)?)?memory\.md$/],
  ['dated_note', /^(?:memory|memories|journal)\/(?:.*\/)?\d{4}-\d{2}-\d{2}[^/]*\.md$/],
  [
    'people',
    /^(?:(?:memor(?:y|ies)|notes)\/)?(?:(?:people|contacts)\.md|(?:people|contacts)\/[^/]+\.md|contacts\.(?:json|csv))$/,
  ],
  [
    'schedule',
    /^(?:automations\/[^/]+\/automation\.json|cron\/[^/]+\.json|(?:cron\/)?jobs\.json|schedules\.(?:json|ya?ml)|(?:cron\/)?crontab)$/,
  ],
  ['note', /^(?:memory|memories|notes)\/.*\.md$/],
  ['conversation', CHATS],
];

const homeOf = (path: string): string => HOME.exec(path)?.[0] ?? '';

/** What each file is, by where it lies. What is no text that anybody would read here stays `other`. */
export function sorted(entries: readonly Entry[]): { files: Sorted[]; bots: OldBot[] } {
  const skills = entries
    .filter((e) => e.fault === undefined && /(?:^|\/)skills\/(?:.*\/)?skill\.md$/.test(lower(e.path)))
    .map((e) => e.path.slice(0, -'SKILL.md'.length))
    // A task inside of a task is a file of the outer one.
    .sort((a, b) => a.length - b.length)
    .filter((s, n, all) => !all.slice(0, n).some((outer) => s.startsWith(outer)));
  const files = entries.map((entry): Sorted => {
    const home = homeOf(entry.path);
    const within = lower(entry.path.slice(home.length));
    const skill = skills.find((s) => entry.path.startsWith(s));
    const kind =
      skill === undefined ? (KINDS.find(([, form]) => form.test(within))?.[0] ?? 'other') : 'skill';
    return { entry, kind, home, within, ...(skill === undefined ? {} : { skill }) };
  });
  const homes = files
    .filter((f) => (f.kind === 'identity' || f.kind === 'bot_file') && f.entry.fault === undefined)
    .map((f) => f.home);
  const bots = [...new Set(homes)].map((home) => ({
    ...{ home, folder: home.split('/').at(-2) ?? '' },
  }));
  return { files, bots };
}

/**
 * The bot that a file belongs to. Some keep the talks and the jobs of a bot beside the folder that says who it is, under
 * a name of its own: `agents/reader/` is `workspace-reader/`, and `agents/main/` is `workspace/`.
 */
export function botFor(bots: readonly OldBot[], home: string, named?: string): OldBot | null {
  const byHome = bots.find((b) => b.home === home);
  if (named === undefined && byHome !== undefined) return byHome;
  const name = lower(named ?? home.split('/').at(-2) ?? '');
  const of = (b: OldBot): string => lower(b.folder).replace(/^workspace[-_]?/, '');
  const same = name === '' ? undefined : bots.find((b) => of(b) === name || lower(b.folder) === name);
  if (same !== undefined) return same;
  if (byHome !== undefined) return byHome;
  const isFirst = name === '' || name === 'main' || name === 'default';
  const first = bots.find((b) => b.home === '') ?? bots.find((b) => lower(b.folder) === 'workspace');
  return isFirst ? (first ?? (bots.length === 1 ? (bots[0] ?? null) : null)) : null;
}
