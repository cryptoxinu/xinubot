import type { HomeRepo, HomeView } from '../bots/home-repo.ts';
import { spacesOfSkillText } from '../bots/skill-front.ts';
import { isStrangers } from '../bots/text-origin.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { SKILL_FILE, requireSize } from './folder.ts';
import { listed } from './listed.ts';
import { isLearned, taskFileBeside } from '../tasks/learned/types.ts';
import { type SkillSettings, isVouched, settingsOf } from './settings.ts';
import type { BrokenSkill, ListedSkill, SkillFiles, SkillSource } from './types.ts';

type Found = ListedSkill | BrokenSkill;
export const isBroken = (x: Found): x is BrokenSkill => 'problem' in x;

/**
 * The skills in `home/`: those of one bot, or those that all bots share. It reads what is in force, so an edit on the
 * disk counts once its proposal is accepted, and a change taken back is taken back here too.
 */
export class HomeIndex {
  readonly origin: 'bot' | 'shared';
  readonly #home: () => HomeRepo;

  /** By folder. What is in it is read anew when a file or its origin has changed. */
  readonly #known = new Map<string, { as: string; found: Found }>();
  readonly #foreign = new Map<string, { last: string; is: boolean }>();

  constructor(origin: 'bot' | 'shared', o: { home: () => HomeRepo }) {
    this.origin = origin;
    this.#home = o.home;
  }

  folder(bot: string): string {
    return this.origin === 'bot' ? `bots/${bot}/skills` : 'skills';
  }

  /** What there is in one state of `home/`, as a part of the caller's transaction. */
  in(r: Reader, bot: string, view: HomeView | null, settings: SkillSettings): Found[] {
    if (view === null) return [];
    const root = this.folder(bot);
    const folders = new Map<string, [path: string, oid: string][]>();
    const all = view.files(root);
    for (const [path, oid] of all) {
      if (isOfCode(path, (p) => all.has(p))) continue;
      const name = path.slice(root.length + 1).split('/', 1)[0] ?? '';
      folders.set(name, [...(folders.get(name) ?? []), [path, oid]]);
    }
    return [...folders]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, files]) => {
        const folder = `${root}/${name}`;
        const foreign = files.some(([path]) => this.#isForeign(r, path));
        const paths = files.map(([p]) => p);
        const found = this.#kept(folder, [foreign, files], () =>
          this.#read(view, { name, folder, bot, paths, foreign }),
        );
        if (!foreign || isBroken(found)) return found;
        if (!isVouched(found, settings))
          return paths.includes(folder + '/task.json') ? { ...found, off: true } : found;
        return this.#kept(`${folder} vouched`, [found.digest], () =>
          this.#read(view, { name, folder, bot, paths, foreign: false }),
        );
      });
  }

  #kept(at: string, of: unknown, make: () => Found): Found {
    const as = JSON.stringify(of);
    const there = this.#known.get(at);
    if (there?.as === as) return there.found;
    const found = make();
    this.#known.set(at, { as, found });
    return found;
  }

  /** Whether a file counts as somebody else's words. Looked at anew when it has changed. */
  #isForeign(r: Reader, path: string): boolean {
    const last = this.#home().lastChange(r, path)?.changeId ?? '';
    const there = this.#foreign.get(path);
    if (there?.last === last) return there.is;
    const is = isStrangers(r, this.#home(), path);
    this.#foreign.set(path, { last, is });
    return is;
  }
  #read(
    view: HomeView,
    o: { name: string; folder: string; bot: string; paths: string[]; foreign: boolean },
  ): Found {
    try {
      return listed(bytesOf(view, o.folder, o.paths), {
        ...{ origin: this.origin, source: this.origin, folder: o.name, trusted: !o.foreign },
        // Two bots can have a skill of one name, and a setting is for one of them.
        key: this.origin === 'bot' ? `skill:bot/${o.bot}` : 'skill:shared',
      });
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      const spaces = spacesOfSkillText(view.read(`${o.folder}/${SKILL_FILE}`));
      return { qualifiedName: `${this.origin}:${o.name}`, problem: e.message, spaces };
    }
  }
}

export class HomeSkills extends HomeIndex implements SkillSource {
  readonly #store: () => Store;
  readonly #home: () => HomeRepo;
  constructor(origin: 'bot' | 'shared', o: { home: () => HomeRepo; store: () => Store }) {
    super(origin, o);
    this.#store = o.store;
    this.#home = o.home;
  }
  list(bot: string): Promise<ListedSkill[]> {
    return Promise.try(() => this.#now(bot).filter((x): x is ListedSkill => !isBroken(x)));
  }
  broken(bot: string): Promise<BrokenSkill[]> {
    return Promise.try(() => this.#now(bot).filter(isBroken));
  }
  #now(bot: string): Found[] {
    return this.#store().readTx((r) => this.in(r, bot, this.#home().view(r), settingsOf(r)));
  }

  read(ref: ListedSkill, bot: string): Promise<SkillFiles> {
    return Promise.try(() =>
      this.#store().readTx((r) => {
        const folder = `${this.folder(bot)}/${ref.name}`;
        const view = this.#home().view(r);
        return view === null
          ? new Map()
          : bytesOf(
              view,
              folder,
              view.list(folder).filter((path) => !isOfCode(path, (p) => view.read(p) !== null)),
            );
      }),
    );
  }
}

/**
 * The steps that code has learned at the sites of a taught task hold names of controls as those pages say them. They are
 * for code alone: no bot loads them as a part of its skill, and they change nothing of what the owner has looked through.
 */
const isOfCode = (path: string, has: (path: string) => boolean): boolean =>
  isLearned(path) && has(taskFileBeside(path));

function bytesOf(view: HomeView, folder: string, paths: readonly string[]): SkillFiles {
  requireSize(paths.length, 0);
  const files = new Map<string, Uint8Array>();
  let bytes = 0;
  for (const path of paths) {
    const data = Buffer.from(view.read(path) ?? '');
    requireSize(0, (bytes += data.byteLength));
    files.set(path.slice(folder.length + 1), data);
  }
  return files;
}
