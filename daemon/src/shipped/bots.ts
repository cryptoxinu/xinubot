import type { BotRecipe, UpdateNews, UpdateOfBot } from '@xinu/proto';
import { readBot, withRights } from '../bots/bot-file.ts';
import type { Edits } from '../bots/edits.ts';
import { draftOfFiles, textsStill } from '../bots/file-proposals.ts';
import { findChange } from '../bots/home-log.ts';
import type { Actor, CommitInfo, Home, HomeView } from '../bots/home-repo.ts';
import type { Proposal, ProposalQueue } from '../bots/proposals.ts';
import { folderOf } from '../bots/recipe.ts';
import type { Bot, Roster } from '../bots/roster.ts';
import { starter, starters } from '../bots/starters.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { isNewer } from '../update/versions.ts';
import {
  type Parts,
  dropUpdate,
  givenTo,
  isOurs,
  putGiven,
  putUpdate,
  updateOfBot,
  updatesOfBots,
  versionsGiven,
} from './given.ts';
import { join } from './join.ts';
import { news } from './news.ts';
import { type Turn, signedOf, thingOf, turnOf } from './turn.ts';

export interface BotUpdatesParts {
  store: () => Store;
  home: Home;
  roster: Roster;
  edits: Edits;
  proposals: ProposalQueue;
  clock: Clock;
  log: () => Logger;
  /** The version of this program, as Xinu Host says it. */
  version: () => string;
  recipe: StarterOf;
}
declare module '../host.ts' {
  interface PortMap {
    botUpdates: BotUpdates;
  }
}

/** A starter of this build, or null when it has none of that name. */
export type StarterOf = (slug: string) => BotRecipe | null;
export const shippedStarter: StarterOf = (slug) => (starters().includes(slug) ? starter(slug) : null);
const BOT = 'BOT.yaml';
type AskedFor = { bot: string; shipped: string };

/** Brings what is new in the starters to the bots that came from them, and takes it back again (R-567). */
export class BotUpdates {
  readonly #o: BotUpdatesParts;

  constructor(o: BotUpdatesParts) {
    this.#o = o;
  }

  /** Each bot by itself: what is wrong with one of them holds up no other. */
  giveAll(): void {
    const version = this.#o.version();
    const store = this.#o.store();
    // By an older build nothing is given, so a way back leaves the bots as they are and the next update does it once.
    const waiting = store.readTx((r) => versionsGiven(r).filter((x) => isNewer(version, x.version)));
    for (const { bot } of waiting) {
      try {
        store.tx((t) => this.give(t, bot, version));
      } catch (e) {
        this.#o.log().error('shipped.skipped', e, { bot, version });
        this.#skipped(bot, version);
      }
    }
  }
  /** On a full disk this cannot be written either. The next start tries that bot again in any case. */
  #skipped(bot: string, version: string): void {
    const at = this.#o.clock.now();
    try {
      this.#o.store().tx((t) => {
        const isNew = updateOfBot(t, bot, version)?.state !== 'skipped';
        if (isNew) putUpdate(t, { ...{ bot, version, state: 'skipped', changeId: null }, at });
      });
    } catch (e) {
      this.#o.log().error('shipped.not_said', e, { bot, version });
    }
  }

  give(t: Tx, slug: string, version: string): void {
    const given = givenTo(t, slug);
    const bot = this.#o.roster.find(t, slug);
    // One that was removed stays removed. When the owner brings it back, it gets what is new at the next start.
    if (given === null || bot === null) return;
    const recipe = this.#o.recipe(given.recipe);
    // A starter that is no more leaves its bots as they are.
    if (recipe === null) return;
    const was = readBot(given.parts.get(BOT) ?? '').says;
    const ships = this.#folderOf(recipe, slug, was.spaces);
    const tools = readBot(ships.get(BOT) ?? '').says.allow ?? [];
    const { made, asks } = this.#turn(t, bot, {
      ...{ given: given.parts, ships, verb: 'edit', actor: { kind: 'system', job: 'update' } },
      tools: was.allow === null ? [] : tools.filter((name) => !was.allow?.includes(name)),
      asked: { bot: slug, shipped: version },
    });
    const at = this.#o.clock.now();
    putGiven(t, slug, { ...given, version, parts: ships, changeId: made?.changeId ?? given.changeId }, at);
    if (made === null && !asks) dropUpdate(t, slug, version);
    else putUpdate(t, { ...{ bot: slug, version, state: 'given', changeId: made?.changeId ?? null }, at });
  }

  /**
   * Takes back what came with a version. What was changed since stays, and where both touched the same the owner is asked.
   * It still counts as given, so that it does not come again.
   */
  undo(t: Tx, slug: string, version: string, deviceId: string): { commit?: string } {
    const bot = this.#o.roster.find(t, slug);
    const update = updateOfBot(t, slug, version);
    if (bot === null || update === null || update.state === 'skipped')
      throw new XinuError('not_found', 'this bot got nothing with that version');
    if (update.state === 'taken_back')
      throw new XinuError('conflict', 'this is taken back already', { reason: 'unchanged' });
    for (const p of this.#asked(t, slug))
      if (askedFor(p).shipped === version) this.#o.proposals.lapse(t, p.id);
    let made: CommitInfo | null = null;
    if (update.changeId !== null) {
      const { before, after } = this.#o.home.sides(t, update.changeId);
      ({ made } = this.#turn(t, bot, {
        ...{ given: partsIn(after, slug), ships: partsIn(before, slug), tools: [] },
        ...{ verb: 'revert', actor: { kind: 'owner', deviceId }, reverts: update.changeId },
        asked: { bot: slug, shipped: version },
      }));
    }
    putUpdate(t, { ...update, state: 'taken_back' });
    return made === null ? {} : { commit: made.commit };
  }

  /** For the page of the updates: what the releases brought, and what each bot got with them. */
  said(r: Reader): { news: UpdateNews[]; bots: UpdateOfBot[] } {
    const open = this.#o.proposals.open(r, 'home_edit');
    const bots = updatesOfBots(r).flatMap(({ bot, version, state, at, changeId }) => {
      const there = this.#o.roster.find(r, bot);
      // One that was removed has nothing that anybody could take back.
      if (there === null) return [];
      const commit = changeId === null ? undefined : findChange(r, changeId)?.commit;
      const offers = open.filter((p) => askedFor(p).bot === bot && askedFor(p).shipped === version);
      return [
        {
          ...{ bot, name: there.file?.name ?? bot, version, state, at, offers: offers.map((p) => p.id) },
          ...(commit === undefined ? {} : { commit }),
        },
      ];
    });
    return { news: news(), bots };
  }

  /** The offers to this bot that wait for the owner. */
  #asked(r: Reader, slug: string): Proposal[] {
    return this.#o.proposals
      .open(r, 'home_edit')
      .filter((p) => askedFor(p).bot === slug && askedFor(p).shipped !== undefined);
  }

  #folderOf(recipe: BotRecipe, slug: string, spaces: string[]): Parts {
    const { bot, skipped } = folderOf(recipe, {
      ...{ slug, spaces },
      check: (path, text) => this.#o.home.check(path, text),
    });
    const broken = skipped.find(({ what }) => /^(?:skill|automation) /.test(what));
    if (broken !== undefined)
      throw new XinuError('invalid_argument', `${broken.what} of this starter cannot be read`);
    const root = `bots/${slug}/`;
    return new Map(
      bot.files
        .map(({ path, text }) => [path.slice(root.length), text ?? ''] as const)
        .filter(([part]) => isOurs(part)),
    );
  }

  #turn(
    t: Tx,
    bot: Bot,
    o: {
      given: Parts;
      ships: Parts;
      /** Tools that are new for a bot of this starter. They are offered and never given. */
      tools: readonly string[];
      verb: 'edit' | 'revert';
      actor: Actor;
      reverts?: string;
      asked: AskedFor;
    },
  ): { made: CommitInfo | null; asks: boolean } {
    const { home } = this.#o;
    if (bot.file === null)
      throw new XinuError('conflict', 'the file of this bot cannot be read', { reason: 'invalid' });
    const root = `bots/${bot.slug}/`;
    const turn = turnOf({
      ...{ given: o.given, ships: o.ships, now: partsIn(home.view(t), bot.slug) },
      signed: signedOf(t, bot.slug),
      check: (part, text) => home.check(root + part, text),
    });
    const waiting = this.#asked(t, bot.slug).map((p) => ({
      id: p.id,
      texts: new Map([...textsStill(t, home, p)].map(([path, text]) => [path.slice(root.length), text])),
    }));
    const made = this.#write(t, turn, root, o);
    const allow = bot.rights.allow;
    const tools = allow === null ? [] : o.tools.filter((name) => !allow.includes(name));
    const offers = this.#withOlder(t, turn, waiting, o);
    if (tools.length > 0) {
      const text = offers.get(BOT) ?? home.view(t)?.read(root + BOT) ?? '';
      offers.set(BOT, withTools(text, tools, bot.file.archived));
    }
    return { made, asks: this.#ask(t, offers, root, o.asked) };
  }

  #write(
    t: Tx,
    turn: Turn,
    root: string,
    o: { verb: 'edit' | 'revert'; actor: Actor; reverts?: string },
  ): CommitInfo | null {
    if (turn.writes.size === 0) return null;
    const wanted = [...turn.writes].map(([part, text]) => ({ path: root + part, text }));
    const { files, items } = this.#o.edits.sort(t, wanted);
    // `join` takes no right along. If that is ever wrong, the bot stays as it is.
    if (items.length > 0) throw new XinuError('policy_blocked', 'an update gives no bot a right');
    if (files.length === 0) return null;
    return this.#o.home.commitIn(t, {
      ...{ verb: o.verb, files, actor: o.actor, origin: 'system' },
      ...(o.reverts === undefined ? {} : { reverts: o.reverts }),
    });
  }

  /**
   * An offer that still waits goes on in the new one: what it had is in the text that the owner is shown now. One that
   * nothing here touches stays as it is.
   */
  #withOlder(
    t: Tx,
    turn: Turn,
    waiting: readonly { id: string; texts: ReadonlyMap<string, string | null> }[],
    o: { given: Parts; ships: Parts },
  ): Map<string, string> {
    const offers = new Map(turn.offers);
    for (const { id, texts } of waiting) {
      const things = new Set([...texts.keys()].map(sheetOf));
      const isTouched = [...o.given.keys(), ...o.ships.keys(), ...turn.offers.keys()].some(
        (part) =>
          things.has(sheetOf(part)) &&
          (turn.offers.has(part) || (texts.has(part) && o.given.get(part) !== o.ships.get(part))),
      );
      if (!isTouched) continue;
      for (const [part, now] of texts) {
        if (now === null) continue;
        const j = join(part, { given: o.given.get(part) ?? null, now, ships: o.ships.get(part) ?? null });
        offers.set(part, j.offer ?? j.text ?? now);
      }
      this.#o.proposals.lapse(t, id);
    }
    return offers;
  }

  /** Whether anything is asked. No card and no push: it stands on the page of the updates and in the list (rule 26). */
  #ask(t: Tx, offers: ReadonlyMap<string, string>, root: string, asked: AskedFor): boolean {
    const { home, roster, proposals } = this.#o;
    const view = home.view(t);
    const sheets = Map.groupBy(
      [...offers].filter(([part, text]) => view?.read(root + part) !== text),
      ([part]) => sheetOf(part),
    );
    let asks = false;
    for (const sheet of sheets.values()) {
      const files = sheet.map(([part, text]) => ({ path: root + part, text }));
      try {
        proposals.queue(t, {
          ...draftOfFiles(t, { home, roster }, files),
          ...{ kind: 'home_edit', spaces: [], origin: 'system', tainted: false, source: { ...asked } },
        });
        asks = true;
      } catch (e) {
        if (!(e instanceof XinuError) || e.details?.['reason'] !== 'rejected_before') throw e;
      }
    }
    return asks;
  }
}

/**
 * What the owner is asked about together. An automation needs their signature, and a change of any of its files ends the
 * offer, so each has one of its own.
 */
const sheetOf = (part: string): string => (part.startsWith('automations/') ? thingOf(part) : '');

const askedFor = (p: Proposal): Partial<AskedFor> => p.source as Partial<AskedFor>;

function partsIn(view: HomeView | null, slug: string): Parts {
  const root = `bots/${slug}/`;
  const parts = (view?.list(`bots/${slug}`) ?? []).map((path) => path.slice(root.length)).filter(isOurs);
  return new Map(parts.map((part) => [part, view?.read(root + part) ?? '']));
}

/** Once the owner takes it, the tools are split off and wait for a signature of their own. */
function withTools(text: string, tools: readonly string[], archived: boolean): string {
  const { says } = readBot(text);
  const allow = [...new Set([...(says.allow ?? []), ...tools])];
  return withRights(text, { rights: { ...says, allow }, archived });
}
