import type { HomeFile, HomeRepo, HomeView } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { HomeIndex, isBroken } from '../../skills/home-source.ts';
import { isOnFor, settingsOf, whyOff } from '../../skills/settings.ts';
import type { TaskJson } from '../schema/types.ts';
import { filesOf, folderOf, rootOf, taskFile } from '../teach/files.ts';

const indexes = new WeakMap<HomeRepo, HomeIndex[]>();

/** A read-only view for task consumers. The same index and signed settings govern skill.load and direct use.
 * A bot folder reserves its name even when it is off. Shared tasks retain their original space. */
export function available(r: Reader, home: HomeRepo, view = home.view(r)): HomeView | null {
  if (view === null) return null;
  const source = view;
  const both = indexes.get(home) ?? [
    new HomeIndex('bot', { home: () => home }),
    new HomeIndex('shared', { home: () => home }),
  ];
  indexes.set(home, both);
  const settings = settingsOf(r);
  const paths = new Map<string, Map<string, string>>();
  function forBot(bot: string) {
    const known = paths.get(bot);
    if (known !== undefined) return known;
    const files = new Map<string, string>();
    for (const index of both) {
      for (const s of index.in(r, bot, source, settings)) {
        if (isBroken(s) || !s.trusted || whyOff(s, settings) !== null || !isOnFor(s, bot, settings)) continue;
        const own = rootOf(bot) + s.name;
        if (index.origin === 'shared' && source.list(own).length > 0) continue;
        const folder = index.folder(bot) + '/' + s.name;
        if (source.read(folder + '/task.json') === null) continue;
        for (const file of ['task.json', 'SKILL.md']) files.set(own + '/' + file, folder + '/' + file);
      }
    }
    paths.set(bot, files);
    return files;
  }
  return {
    commit: source.commit,
    files: (folder) => source.files(folder),
    list(folder) {
      const bot = /^bots\/([^/]+)\/skills\/?$/.exec(folder)?.[1];
      if (bot === undefined) return source.list(folder);
      return [
        ...new Set([...source.list(folder).filter((p) => !p.endsWith('/task.json')), ...forBot(bot).keys()]),
      ].sort();
    },
    read(path) {
      const bot = /^bots\/([^/]+)\/skills\/[^/]+\/(?:task\.json|SKILL\.md)$/.exec(path)?.[1];
      if (bot === undefined) return source.read(path);
      const actual = forBot(bot).get(path);
      return actual === undefined ? null : source.read(actual);
    },
  };
}
export function pathOfTask(view: HomeView | null, bot: string, name: string): string {
  const path = taskFile(bot, name);
  return view?.files(rootOf(bot)).has(path) === true ? path : 'skills/' + name + '/task.json';
}

/** For a task already found in the visible view, write through to its actual folder. */
export function taskFolder(view: HomeView | null, bot: string, name: string): string {
  const path = pathOfTask(view, bot, name);
  return path.slice(0, path.lastIndexOf('/'));
}
export function editedFiles(view: HomeView | null, bot: string, task: TaskJson, space: string): HomeFile[] {
  const from = folderOf(bot, task.name);
  const to = taskFolder(view, bot, task.name);
  return filesOf(bot, task, space).map((f) => ({ ...f, path: to + f.path.slice(from.length) }));
}
