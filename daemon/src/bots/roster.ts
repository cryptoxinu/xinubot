import type { BotLook, BotRecord } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAX_BOTS_BYTES } from '../gateway/cuts.ts';
import type { BotList } from '../gateway/ports.ts';
import { FIRST_BOT, primaryOf } from '../policy/settings.ts';
import { type BotFile, readBot } from './bot-file.ts';
import type { HomeRepo, HomeView } from './home-repo.ts';
import { type SaidLook, lookOf } from './look.ts';
import { savedPicture, smallOf } from './picture-refs.ts';
import { type Rights, rightsOf } from './rights.ts';

export interface Bot {
  slug: string;
  /** Null when the file in force cannot be read. */
  file: BotFile | null;
  rights: Rights;
  state: BotRecord['state'];
  /** Its picture for the small places. */
  small: string | null;
}

/** Until the first commit is there, as the policy has it. */
const BEFORE_THE_SEED: BotFile = {
  ...{ name: 'Chief of staff', role: '', model: { fallback: [] }, archived: false },
  ...{ voice: 'owner-chat', voices: [] },
};
const filePath = (slug: string): string => `bots/${slug}/BOT.yaml`;

declare module '../host.ts' {
  interface PortMap {
    roster: Roster;
  }
}

/** All bots, from the files in force and from what the owner signed. */
export class Roster implements BotList {
  readonly #home: () => HomeRepo;
  /** The files of one commit, which never change. */
  #read: { commit: string; files: ReadonlyMap<string, BotFile | null> } | null = null;

  constructor(home: () => HomeRepo) {
    this.#home = home;
  }

  #files(view: HomeView | null): ReadonlyMap<string, BotFile | null> {
    if (view === null) return new Map([[FIRST_BOT, BEFORE_THE_SEED]]);
    if (this.#read?.commit === view.commit) return this.#read.files;
    const slugs = new Set(view.list('bots').map((path) => path.split('/')[1] ?? ''));
    const files = new Map<string, BotFile | null>();
    for (const slug of [...slugs].sort()) {
      const text = view.read(filePath(slug));
      // A folder without the file is what a removed bot left to nobody.
      if (text !== null) files.set(slug, fileOf(text));
    }
    this.#read = { commit: view.commit, files };
    return files;
  }

  find(r: Reader, slug: string): Bot | null {
    const file = this.#files(this.#home().view(r)).get(slug);
    if (file === undefined) return null;
    const rights = rightsOf(r, slug);
    if (file === null) return { slug, file, rights, state: 'invalid', small: null };
    // One that was put away says so also when nothing that was signed for it counts any more.
    const state = file.archived ? 'archived' : rights.spaces.length === 0 ? 'invalid' : 'active';
    // Undo may restore only the text. Ownership can change without changing the cached commit.
    const { picture, ...look }: SaidLook = file.look ?? {};
    if (picture === undefined) return { slug, file, rights, state, small: null };
    if (savedPicture(r, slug) !== picture)
      return { slug, file: { ...file, look }, rights, state, small: null };
    return { slug, file, rights, state, small: smallOf(r, picture) };
  }
  /** The primary one first, the others by name. */
  all(r: Reader): Bot[] {
    const primary = primaryOf(r);
    return [...this.#files(this.#home().view(r)).keys()]
      .sort((a, b) => Number(b === primary) - Number(a === primary) || (a < b ? -1 : 1))
      .flatMap((slug) => this.find(r, slug) ?? []);
  }
  list(t: Reader): BotRecord[] {
    return this.all(t).map(recordOf);
  }

  /**
   * The one place that says how a bot looks, also for what a removed bot has left: as it did last, with `gone`, which is
   * drawn greyed.
   */
  look(r: Reader, slug: string): BotLook {
    const bot = this.find(r, slug);
    if (bot !== null) return lookOf(slug, bot.file?.look, bot.small);
    const home = this.#home();
    const last = home.lastChange(r, filePath(slug));
    const text = last === null ? null : (home.sides(r, last.changeId).before?.read(filePath(slug)) ?? null);
    // Its last shape and colour stay with the thread. Removal released the picture.
    const { shape, colour } = lookOf(slug, (text === null ? null : fileOf(text))?.look);
    return { shape, colour, gone: true };
  }

  /** The bot, when something new may begin with it in this space. */
  require(r: Reader, slug: string, space: string): Bot {
    const bot = this.find(r, slug);
    if (bot === null) throw new XinuError('invalid_argument', 'there is no such bot', { field: 'bot' });
    if (bot.state === 'archived')
      throw new XinuError('conflict', `${slug} is put away`, { reason: 'archived', bot: slug });
    if (!bot.rights.spaces.includes(space))
      throw new XinuError('invalid_argument', 'the bot does not work in this space', { field: 'space' });
    return bot;
  }

  /** A snapshot has room for so many bots, and one that nobody would see is not made. */
  requireRoom(r: Reader, added: BotRecord): void {
    const all = [...this.list(r).filter((b) => b.slug !== added.slug), added];
    if (Buffer.byteLength(JSON.stringify(all)) > MAX_BOTS_BYTES)
      throw new XinuError('conflict', 'there are too many bots', { reason: 'too_many_bots' });
  }
}

function fileOf(text: string): BotFile | null {
  try {
    return readBot(text).file;
  } catch {
    return null;
  }
}

export function recordOf({ slug, file, rights, state, small }: Bot): BotRecord {
  const { spaces, primary } = rights;
  return {
    ...{ slug, name: file?.name ?? slug, state, primary, spaces },
    look: lookOf(slug, file?.look, small),
  };
}
