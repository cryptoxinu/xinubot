import { originsOf } from '../bots/home-log.ts';
import type { HomeRepo, HomeView } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { requireSize } from './folder.ts';
import { listed } from './listed.ts';
import type { BrokenSkill, ListedSkill, SkillFiles, SkillSource } from './types.ts';

type Found = ListedSkill | BrokenSkill;
export const isBroken = (x: Found): x is BrokenSkill => 'problem' in x;

/**
 * The skills in `home/`: those of one bot, or those that all bots share. It reads what is in force, so an edit on the
 * disk counts once its proposal is accepted, and a change taken back is taken back here too.
 */
export class HomeSkills implements SkillSource {
  readonly origin: 'bot' | 'shared';
  readonly #home: () => HomeRepo;
  readonly #store: () => Store;
  /** By folder. What is in it is read anew when a file or its origin has changed. */
  readonly #known = new Map<string, { as: string; found: Found }>();

  constructor(origin: 'bot' | 'shared', o: { home: () => HomeRepo; store: () => Store }) {
    this.origin = origin;
    this.#home = o.home;
    this.#store = o.store;
  }

  folder(bot: string): string {
    return this.origin === 'bot' ? `bots/${bot}/skills` : 'skills';
  }

  list(bot: string): Promise<ListedSkill[]> {
    return Promise.try(() => this.#now(bot).filter((x): x is ListedSkill => !isBroken(x)));
  }
  broken(bot: string): Promise<BrokenSkill[]> {
    return Promise.try(() => this.#now(bot).filter(isBroken));
  }
  #now(bot: string): Found[] {
    return this.#store().readTx((r) => this.in(r, bot, this.#home().view(r)));
  }

  /** What there is in one state of `home/`, as a part of the caller's transaction. */
  in(r: Reader, bot: string, view: HomeView | null): Found[] {
    if (view === null) return [];
    const root = this.folder(bot);
    const folders = new Map<string, [path: string, oid: string][]>();
    for (const [path, oid] of view.files(root)) {
      const name = path.slice(root.length + 1).split('/', 1)[0] ?? '';
      folders.set(name, [...(folders.get(name) ?? []), [path, oid]]);
    }
    return [...folders]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, files]) => {
        const folder = `${root}/${name}`;
        const foreign = files.some(([path]) =>
          originsOf(r, path).some((o) => o === 'untrusted' || o === 'imported'),
        );
        const as = JSON.stringify([foreign, files]);
        const there = this.#known.get(folder);
        if (there?.as === as) return there.found;
        const found = this.#read(view, { name, folder, bot, paths: files.map(([p]) => p), foreign });
        this.#known.set(folder, { as, found });
        return found;
      });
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
      return { qualifiedName: `${this.origin}:${o.name}`, problem: e.message };
    }
  }

  read(ref: ListedSkill, bot: string): Promise<SkillFiles> {
    return Promise.try(() =>
      this.#store().readTx((r) => {
        const folder = `${this.folder(bot)}/${ref.name}`;
        const view = this.#home().view(r);
        return view === null ? new Map() : bytesOf(view, folder, view.list(folder));
      }),
    );
  }
}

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
