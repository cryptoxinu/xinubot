import type { Origin } from '@xinu/proto';
import { changesOf, originsOf } from '../bots/home-log.ts';
import type { HomeRepo, HomeView } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { requireSize } from './folder.ts';
import { listed } from './listed.ts';
import { type SkillSettings, isVouched, settingsOf } from './settings.ts';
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
  readonly #foreign = new Map<string, { last: string; is: boolean }>();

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
    return this.#store().readTx((r) => this.in(r, bot, this.#home().view(r), settingsOf(r)));
  }

  /** What there is in one state of `home/`, as a part of the caller's transaction. */
  in(r: Reader, bot: string, view: HomeView | null, settings: SkillSettings): Found[] {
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
        const foreign = files.some(([path]) => this.#isForeign(r, path));
        const paths = files.map(([p]) => p);
        const found = this.#kept(folder, [foreign, files], () =>
          this.#read(view, { name, folder, bot, paths, foreign }),
        );
        if (!foreign || isBroken(found) || !isVouched(found, settings)) return found;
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

  /**
   * Whether somebody else's words are in a file. Once there they stay, whatever is changed around them, until the owner
   * writes a text in its place that keeps no line of it.
   */
  #isForeign(r: Reader, path: string): boolean {
    if (!originsOf(r, path).some(isStrange)) return false;
    const last = this.#home().lastChange(r, path)?.changeId ?? '';
    const there = this.#foreign.get(path);
    if (there?.last === last) return there.is;
    const is = this.#stillForeign(r, path);
    this.#foreign.set(path, { last, is });
    return is;
  }
  #stillForeign(r: Reader, path: string): boolean {
    for (const c of changesOf(r, path, MAX_CHANGES)) {
      // What was taken back can be anybody's.
      if (isStrange(c.origin) || c.verb === 'revert') return true;
      if (c.verb !== 'edit' || c.origin !== 'owner' || c.proposalId !== undefined) continue;
      const { before, after } = this.#home().sides(r, c.commit);
      if (isWritten(before?.read(path) ?? '', after.read(path) ?? '')) return false;
    }
    return true;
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

/** Of one file. Behind so many nobody looks for the one that made it the owner's. */
const MAX_CHANGES = 200;
const isStrange = (o: Origin): boolean => o === 'untrusted' || o === 'imported';
/** Whether a text keeps no line of the one before. The name has to stay, and so do lines without a word. */
function isWritten(before: string, after: string): boolean {
  const lines = (text: string): string[] =>
    text
      .split('\n')
      .map((line) => line.trim().toLowerCase())
      .filter((line) => /[\p{L}\p{N}]/u.test(line) && !/^(?:name|metadata):/.test(line));
  const old = new Set(lines(before));
  const now = lines(after);
  return now.length > 0 && !now.some((line) => old.has(line));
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
