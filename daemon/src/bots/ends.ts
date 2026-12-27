import type { FileEditAnswer } from '@xinu/proto';
import { keepAutomationAudience } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { putBotItems } from '../policy/bot-items.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { closeBot } from '../policy/closed.ts';
import { FIRST_BOT } from '../policy/settings.ts';
import type { Grants } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import { keepNumbers } from '../scheduler/tag.ts';
import type { Tx } from '../store/index.ts';
import type { idMaker } from '../ids.ts';
import { readBot, withRights } from './bot-file.ts';
import type { Edits } from './edits.ts';
import { diffOf } from './git/lines.ts';
import { botOf, kindOf } from './home-paths.ts';
import type { Actor, CommitInfo, HomeFile, HomeRepo, HomeView } from './home-repo.ts';
import { requireOwnName } from './like-names.ts';
import { itemsBetween, rightKey, rightsOf } from './rights.ts';
import type { Bot, Roster } from './roster.ts';

/** What another bot of the space gets to know when one leaves. The memory lane (L12) provides it. */
export interface Knowledge {
  share(bot: string, space: string): Promise<{ shared: number; proposed: number }>;
}
declare module '../host.ts' {
  interface PortMap {
    knowledge: Knowledge;
  }
}

/** Told in the transaction that removes a bot, when nothing of it is in force any more. */
export interface BotRemoved {
  slug: string;
  /** Where it worked until now. */
  spaces: string[];
}
const listeners = new Registry<string, (t: Tx, e: BotRemoved) => void>('listener for removed bots');
/** In `wire`. A listener that throws leaves the bot in place. */
export function onBotRemoved(fn: (t: Tx, e: BotRemoved) => void): void {
  listeners.add(`${listeners.keys().length}`, fn);
}

export interface EndParts {
  home: () => HomeRepo;
  roster: Roster;
  edits: Edits;
  grants: () => Grants;
  policy: () => Pick<PolicyChanges, 'stage'>;
  /** Puts away what was proposed to a bot that is gone. */
  lapse: (t: Tx, bot: string) => void;
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
}
type Owner = Extract<Actor, { kind: 'owner' }>;
type System = Extract<Actor, { kind: 'system' }>;
export const MOST_PREVIEW = 100_000;
type Sides = ReturnType<HomeRepo['sides']>;

/** The page can show a single file. A revert always changes the whole commit. */
export function forwardDiff({ change, before, after }: Sides, path?: string): string {
  return change.paths
    .filter((p) => path === undefined || p === path || p.startsWith(`${path}/`))
    .map((p) => diffOf(p, before?.read(p) ?? null, after.read(p)))
    .join('\n');
}

const fileOf = (slug: string): string => `bots/${slug}/BOT.yaml`;

/** How a bot is put away, removed and brought back, and how a change of files is taken back (rules 10, 22, 31, 32). */
export class Ends {
  readonly #o: EndParts;

  constructor(o: EndParts) {
    this.#o = o;
  }

  /** The bot, when it may leave the roster at all: the one that is there for everything stays. */
  mayLeave(r: Reader, slug: string): Bot {
    const bot = this.#o.roster.find(r, slug);
    if (bot === null) throw new XinuError('not_found', 'there is no such bot', { bot: slug });
    if (bot.rights.primary)
      throw new XinuError('conflict', 'make another bot the primary one first', { reason: 'primary' });
    return bot;
  }

  archive(t: Tx, slug: string, archived: boolean, actor: Owner | System, reverts?: string): CommitInfo {
    const { rights, file } = archived ? this.mayLeave(t, slug) : this.#there(t, slug);
    const text = this.#o.home().view(t)?.read(fileOf(slug)) ?? '';
    if (file === null)
      throw new XinuError('conflict', 'the file of this bot cannot be read', { reason: 'invalid' });
    return this.#o.home().commitIn(t, {
      ...{ verb: reverts === undefined ? 'edit' : 'revert', actor, origin: actor.kind },
      files: [{ path: fileOf(slug), text: withRights(text, { rights, archived }) }],
      // "Resume" waits for what a way back has to put away again (R-542).
      ...(actor.kind === 'system' ? { isOwed: true as const } : {}),
      ...(reverts === undefined ? {} : { reverts }),
    });
  }
  #there(r: Reader, slug: string): Bot {
    const bot = this.#o.roster.find(r, slug);
    if (bot === null) throw new XinuError('not_found', 'there is no such bot', { bot: slug });
    return bot;
  }

  /** The folder, what the owner signed for the bot, its grants and its automations end together. Its threads stay. */
  remove(t: Tx, slug: string, actor: Owner): CommitInfo {
    const { spaces } = this.mayLeave(t, slug).rights;
    const files = (this.#o.home().view(t)?.list(`bots/${slug}`) ?? []).map((path) => ({ path, text: null }));
    const info = this.#o.home().commitIn(t, { verb: 'remove', files, actor, origin: 'owner' });
    this.#o.grants().endBot(t, slug);
    this.#o.lapse(t, slug);
    closeBot(t, slug);
    // Nothing signed means a great deal for the first bot, so of that one it is written that it has nothing.
    if (slug === FIRST_BOT)
      putBotItems(
        t,
        (['spaces', 'allow'] as const).map((right) => ({ key: rightKey(slug, right), value: [] })),
        {
          newId: () => this.#o.newId('prp'),
          ...{ at: this.#o.clock.now(), deviceId: actor.deviceId, signed: null },
        },
      );
    keepAutomationAudience(t, slug);
    keepNumbers(t, slug, this.#o.clock.now());
    t.prepare('DELETE FROM automations WHERE bot = ?').run([slug]);
    for (const k of listeners.keys()) listeners.get(k)?.(t, { slug, spaces });
    return info;
  }

  /** The same files and limit for the history and for the owner's answer, even from an older app. */
  preview(r: Reader, sides: Sides): { files: HomeFile[]; slugs: string[]; back: string } {
    const { change } = sides;
    const home = this.#o.home();
    const slugs = change.paths.flatMap((p) => /^bots\/([^/]+)\/BOT\.yaml$/.exec(p)?.[1] ?? []);
    // What a bot knew in a space stays when it leaves it (rule 25), also when joining it is taken back.
    const { files } = home.inverse(
      ...([r, change.changeId] as const),
      (path) => kindOf(path) === 'memory' && slugs.includes(botOf(path) ?? ''),
    );
    const now = home.view(r);
    const back = files.map((f) => diffOf(f.path, now?.read(f.path) ?? null, f.text)).join('\n');
    if (!back.includes('\n@@ ') || back.length + forwardDiff(sides).length > MOST_PREVIEW)
      throw new XinuError('conflict', 'this change cannot be shown', { reason: 'unavailable' });
    return { files, slugs, back };
  }

  /** Takes a change back, as the owner. What of it gives a bot more waits for a signature like any such change. */
  revert(t: Tx, commitOrChangeId: string, actor: Owner): FileEditAnswer {
    const sides = this.#o.home().sides(t, commitOrChangeId);
    const { change, before, after } = sides;
    const { changeId } = change;
    const { files, slugs } = this.preview(t, sides);
    const removed = slugs.find((slug) => after.read(fileOf(slug)) === null);
    if (removed !== undefined && before !== null) return this.#bringBack(t, removed, before, actor, changeId);
    const [only, ...others] = files;
    const [slug] = slugs;
    if (only?.text != null && others.length === 0 && slug !== undefined && only.path === fileOf(slug)) {
      const { archived } = readBot(only.text).file;
      if (archived !== this.#there(t, slug).file?.archived)
        return idsOf(this.archive(t, slug, archived, actor, changeId));
    }
    return this.#o.edits.apply(t, { verb: 'revert', files, actor, origin: 'owner', reverts: changeId });
  }

  /** The folder as it was. The bot has no space and may do nothing until the owner signs what its file said. */
  #bringBack(t: Tx, slug: string, was: HomeView, actor: Owner, reverts: string): FileEditAnswer {
    const home = this.#o.home();
    if (home.view(t)?.read(fileOf(slug)) != null)
      throw new XinuError('conflict', 'this change is taken back already');
    const text = was.read(fileOf(slug)) ?? '';
    const { says, file } = readBot(text);
    requireOwnName(t, this.#o.roster, slug, file.name);
    const now = rightsOf(t, slug);
    const files: HomeFile[] = was.list(`bots/${slug}`).map((path) => ({
      path,
      text:
        path === fileOf(slug)
          ? withRights(text, { rights: now, archived: file.archived })
          : (was.read(path) ?? ''),
    }));
    const info = home.commitIn(t, { verb: 'revert', files, actor, origin: 'owner', reverts });
    const items = itemsBetween(slug, now, { ...says, primary: now.primary });
    return items.length === 0
      ? idsOf(info)
      : { ...idsOf(info), pendingId: this.#o.policy().stage(t, items, actor.deviceId).pendingId };
  }
}
const idsOf = ({ commit, changeId }: CommitInfo): { commit: string; changeId: string } => ({
  commit,
  changeId,
});
