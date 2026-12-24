import type { Json } from '@xinu/proto';
import { draftOfFiles } from '../bots/file-proposals.ts';
import type { HomeFile, HomeRepo, HomeView } from '../bots/home-repo.ts';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { itemLine, saysItem } from '../policy/signed-items.ts';
import { listed } from './listed.ts';
import { hidesNothing } from './hidden.ts';
import { type SkillSettings, settingsOf } from './settings.ts';
import type { SkillFiles } from './types.ts';

const FOLDER = /^(?:bots\/([^/]+)\/)?skills\/([^/]+)\//;
/** The folders of skills that these files are in, each with the key of its setting. */
export function skillFolders(paths: readonly string[]): { folder: string; name: string; key: string }[] {
  const found = new Map<string, { folder: string; name: string; key: string }>();
  for (const path of paths) {
    const [at, bot, name = ''] = FOLDER.exec(path) ?? [];
    if (at === undefined) continue;
    const key = `skill:${bot === undefined ? 'shared' : `bot/${bot}`}:${name}`;
    found.set(at, { folder: at.slice(0, -1), name, key });
  }
  return [...found.values()];
}

/** What the owner's signature on a whole text puts in force; null where they could not have seen all of it. */
export function vouching(
  o: { folder: string; name: string; key: string },
  files: SkillFiles,
  settings: SkillSettings,
): Json {
  const skill = listed(files, { origin: 'shared', source: 'shared', key: '', folder: o.name, trusted: true });
  if (!hidesNothing(skill.hidden)) return null;
  const item = settings.get(o.key);
  const before = item?.trust === 'in_force' ? item.value : null;
  // One that is off stays off: this says whose words they are, and not that they are to be used.
  const enabled = before?.enabled ?? (item === undefined && skill.off !== true);
  const { digest } = skill;
  return { ...(before ?? { scripts: {}, bots: [] }), enabled, digest, vouched: digest };
}

export function filesAt(view: HomeView | null, folder: string, over: readonly HomeFile[] = []): SkillFiles {
  const files = new Map<string, Uint8Array>();
  for (const path of view?.list(folder) ?? []) files.set(path, Buffer.from(view?.read(path) ?? ''));
  for (const { path, text } of over)
    if (text === null) files.delete(path);
    else if (path.startsWith(`${folder}/`)) files.set(path, Buffer.from(text));
  return new Map([...files].map(([path, data]) => [path.slice(folder.length + 1), data]));
}

/**
 * The draft of a change of one skill. Its text ends with the setting that the owner puts in force by signing it: from
 * then on the words count as theirs. Accepted without a signature, the words stay whose they were. A change that is too
 * long for its card is signed by its digest: the owner has not seen it there, so it says nothing of whose words they are.
 */
export function draftOfSkill(
  r: Reader,
  o: { home: HomeRepo; roster: Roster },
  files: readonly HomeFile[],
): ReturnType<typeof draftOfFiles> {
  const draft = draftOfFiles(r, o, files);
  const [skill] = skillFolders(files.map((f) => f.path));
  if (skill === undefined) return draft;
  const settings = settingsOf(r);
  const value = vouching(skill, filesAt(o.home.view(r), skill.folder, files), settings);
  if (value === null) return draft;
  const before = settings.get(skill.key)?.value as unknown as Json | undefined;
  const line = itemLine('thing_setting', skill.key, before, value, false);
  return { ...draft, diff: `${draft.diff}\nWhen you sign this, the text counts as your own:\n${line}\n` };
}
/** Whether a signed text ends with this setting. */
export const isOffered = (diff: string, key: string, value: Json): boolean =>
  diff.split('\n').some((line) => saysItem(line, { kind: 'thing_setting', key, value }));
