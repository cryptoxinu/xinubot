import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { othersFirst } from '../../clock.ts';
import type { Indexer } from '../../memory/indexer.ts';
import type { IdPrefix } from '../../ids.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { LONGEST_ENTRY, type OldMemory } from '../../memory/imported.ts';
import { NotPlain } from '../../plain-yaml.ts';
import type { Clock, Redactor } from '../../ports.ts';
import { digests } from '../../memory/tombstones.ts';
import type { Store, Tx } from '../../store/index.ts';
import { sameHandle } from '../../voices/addresses.ts';
import { peopleOf } from '../../voices/relations.ts';
import { MAX_NAME } from '../bot-file.ts';
import { draftOfFiles } from '../file-proposals.ts';
import type { FileWords } from '../file-words.ts';
import { frontOf, withFront } from '../front-matter.ts';
import { spaceOfLine } from '../file-spaces.ts';
import type { HomeFile } from '../home-repo.ts';
import { isFreeSlug } from '../like-names.ts';
import { likeness } from '../likeness.ts';
import { isBotSlug, isSpace } from '../names.ts';
import { type Makers, type NewBot, requireNew, shortOfNew, textOfNew } from '../new-bot.ts';
import type { Proposals } from '../proposals.ts';
import { folderOf } from '../recipe.ts';
import { skillFront, spacesOfSkillText } from '../skill-front.ts';
import { type About, Asking, type Asked, refused, skip } from './asking.ts';
import { type OldBot, type Sorted, botFor, sorted } from './classify.ts';
import { REST, type OldTexts, profileOf, slugOf } from './convert/identity.ts';
import { ODD_NOTE, fitting, hasOddCharacters, partsOf, type Part } from './convert/memory.ts';
import { audienceIn, peopleIn } from './convert/people.ts';
import { MOST_JOBS, type OldJob, automationOf, cannotBeRead, isOwnFile, jobsIn } from './convert/schedule.ts';
import { type OldFile, skillOf } from './convert/skill.ts';
import type { PastedLine } from './pasted.ts';
import { CLOSING, isReading } from './registry.ts';
import { audienceFrom } from './brought.ts';
import type { Counted } from './chats/counted.ts';
import { OldChats, newestFirst } from './chats/read.ts';
import { type OldChat, chatsIn } from './chats/recognise.ts';
import { ChatStore } from './chats/store.ts';
import {
  type KnownBy,
  areSame,
  chatMarks,
  earlierIn,
  isOfNotes,
  isOlder,
  knownBy,
  putKnownBy,
  someOf,
  textMark,
} from './same-assistant.ts';
import { Sealing } from './sealing.ts';
import type { Told } from './told.ts';
import { lower } from './sorting.ts';
import {
  type ChatSum,
  Ended,
  type ReportItem,
  type SkipReason,
  type Source,
  type SourceKind,
  Unread,
  whyEnded,
} from './types.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

export interface RunParts {
  store: () => Store;
  proposals: () => Proposals;
  makers: () => Makers;
  memory: () => OldMemory;
  words: () => FileWords | null;
  redactor: () => Redactor;
  /** The audiences that the owner has in a space. */
  audiences: (r: Reader, space: string) => string[];
  clock: Clock;
  log: () => Logger;
  newId: (p: IdPrefix) => string;
  indexer: () => Pick<Indexer, 'put'>;
  /** Whether the disk has room for more. */
  room: () => boolean;
}
export interface RunOrder {
  importId: string;
  space: string;
  /** Of a schedule that names none. */
  zone: string;
  /** The clock that the owner lives by. */
  ownerZone: string;
  targetBot?: string;
  isDry: boolean;
}
/** What came of one pass. `partial`: the disk was full, the owner has stopped it, or not all that was counted is here. */
export interface RunMade {
  items: ReportItem[];
  partial: boolean;
  chats?: ChatSum;
  /** What there is of conversations in each file. */
  counted?: Counted;
}
/** One thing that was known, and its place in the report. */
interface Entry {
  p: Pick<Part, 'text' | 'day'>;
  item: About;
}
/** What is taken before the next look at the disk, and the things that it is of. */
interface Step {
  some: About[];
  take: () => ReportItem[] | Promise<ReportItem[]>;
}
/** Where the things of an old bot go. */
type Place = { slug: string } | { none: SkipReason; note: string };

/** So many things that it knew are asked for in one import, and so many in one transaction. */
const MOST_FACTS = 5_000;
const AT_ONCE = 100;
/** The most of `SOUL.md` (contracts, section 10). */
const SOUL = 2000;
/** So many files of conversations are looked into for whether the same assistant was here before, and so much of them. */
const LOOKS = { newest: 5, oldest: 30, bytes: 40_000_000 } as const;
const SET_UP =
  /(?:^|\/)(?:config|settings|preferences|channels?|tools?|permissions?|allow(?:list)?|policy|mcp|hooks?|plugins?|extensions?|accounts?|connections?|models?|gateway)(?:[.\-_/]|$)/;
const ONCE_MORE = 'set this up again in Xinu Bot';
const ORDER: readonly SourceKind[] = [
  ...(['core_memory', 'owner_profile', 'pasted', 'dated_note', 'note', 'people'] as const),
  ...(['skill', 'schedule'] as const),
];

/** One pass over what the owner pointed at. Nothing in it is run or followed, and all that it brings waits for a yes. */
export class Run {
  readonly #p: RunParts;
  readonly #o: RunOrder;
  readonly #source: Source;
  readonly #stop: AbortSignal;
  readonly #ask: Asking;
  readonly #sealing: Sealing;
  readonly #told: Told;
  readonly #items: ReportItem[] = [];
  readonly #places = new Map<OldBot, Place>();
  /** The bot of this space, for what came with no bot. */
  readonly #bot: string;
  #facts = 0;
  /** By what this assistant is known again. Null: a pasted text is one of its own. */
  #marks: KnownBy | null = null;
  /** The same of its notes that were read by now. */
  readonly #texts = new Set<string>();
  /** It ended in the middle of a file, whose other things the report names. */
  #isCut = false;

  constructor(p: RunParts, o: RunOrder, source: Source, stop: AbortSignal, told: Told) {
    this.#p = p;
    this.#o = o;
    this.#source = source;
    this.#stop = stop;
    this.#told = told;
    this.#sealing = new Sealing({ redactor: p.redactor, words: p.words, isDry: o.isDry });
    this.#ask = new Asking({
      ...{ store: p.store, proposals: p.proposals, clock: p.clock, sealing: this.#sealing, told },
      ...{ importId: o.importId, space: o.space, isDry: o.isDry },
    });
    this.#bot =
      o.targetBot ??
      p.store().readTx((r) =>
        p
          .makers()
          .roster.all(r)
          .find((b) => b.state === 'active' && b.rights.spaces.includes(o.space)),
      )?.slug ??
      'primary';
  }

  /**
   * The old conversations alone, after the owner's tap (R-603). `counted`: what the first import has seen of them, which
   * is all that is kept.
   */
  async conversations(counted: Counted): Promise<RunMade> {
    const { files, bots } = sorted(this.#source.entries);
    const chats = this.#oldChats(bots, counted);
    try {
      await chats.keep(files.filter((f) => f.kind === 'conversation'));
      return { items: chats.items, partial: chats.isPartial, chats: chats.whole() };
    } catch (e) {
      if (!this.#isEnd(e)) throw e;
      return { items: chats.items, partial: true, chats: chats.whole() };
    }
  }
  /** The report of the same when nobody opens the folder any more: how far each file has come over. */
  unread(counted: Counted, why: string): RunMade {
    const chats = this.#oldChats([], counted);
    chats.unread(why);
    return { items: chats.items, partial: true, chats: chats.whole() };
  }
  #oldChats(bots: readonly OldBot[], counted: Counted | null = null): OldChats {
    const { store, clock, newId, indexer } = this.#p;
    const { space, importId, ownerZone } = this.#o;
    return new OldChats({
      ...{ store, sealing: this.#sealing, space, zone: ownerZone },
      chats: new ChatStore({
        ...{ newId, indexer, importId, space, keys: this.#ask.keys, now: () => clock.now() },
      }),
      read: (f) => this.#read(f),
      turn: () => this.#requireRoom(),
      isFault: (e) => this.#isFault(e),
      counted,
      names: namesOf(bots),
    });
  }
  /** Whether an import ends here, with what it has done so far. A stop of the program is none: it goes on. */
  #isEnd(e: unknown): boolean {
    if (this.#stop.reason === CLOSING) return false;
    return e instanceof Ended || (e instanceof XinuError && e.code === 'disk_low');
  }

  async all(): Promise<RunMade> {
    const { files, bots } = sorted(this.#source.entries);
    const open = files.filter((f) => {
      if (f.entry.fault === undefined) return true;
      this.#items.push(skip(aboutOf(f), f.entry.fault));
      return false;
    });
    const left = new Set(open);
    const take = async (some: readonly Sorted[], what: () => Promise<ReportItem[]>): Promise<void> => {
      this.#requireRoom();
      const items = await this.#safely(some, what);
      this.#items.push(...items);
      this.#told.add(items);
      for (const f of some) {
        left.delete(f);
        this.#told.leave(f.entry.path);
      }
      await othersFirst();
    };
    try {
      await this.#recognise(open, bots);
      for (const bot of bots) {
        const own = open.filter((f) => f.home === bot.home && OF_A_BOT.includes(f.kind));
        await take(own, () => this.#oldBot(bot, own, bot === bots[0]));
      }
      for (const kind of ORDER) {
        if (kind === 'skill') {
          const tasks = Map.groupBy(
            open.filter((f) => f.kind === 'skill'),
            (f) => f.skill ?? '',
          );
          for (const [folder, all] of tasks) await take(all, () => this.#task(bots, folder, all));
          continue;
        }
        for (const f of open.filter((x) => x.kind === kind)) await take([f], () => this.#file(bots, f));
      }
      const talks = open.filter((f) => f.kind === 'conversation');
      const chats = this.#oldChats(bots);
      if (talks.length > 0)
        await take(talks, async () => {
          await chats.look(talks);
          return chats.items;
        });
      for (const f of [...left]) await take([f], () => Promise.resolve([this.#other(f)]));
      this.#remember({ chats: someOf(chats.marks), said: chats.lastSaid });
      const { count, leftOut } = chats.sum;
      return {
        ...this.#whole(this.#items),
        ...(count > 0 || (this.#o.isDry && leftOut > 0) ? { chats: chats.sum } : {}),
        ...(count > 0 ? { counted: chats.counted } : {}),
      };
    } catch (e) {
      if (!this.#isEnd(e)) throw e;
      this.#isCut = true;
      const rest = this.#told.ofRestOfFiles([...left].map(aboutOf), this.#notReached(e));
      return this.#whole([...this.#items, ...rest]);
    }
  }
  /** The items for the report, with what an earlier run had said before a stop of the program. */
  #whole(items: ReportItem[]): { items: ReportItem[]; partial: boolean } {
    return { items: this.#told.whole(items, this.#isCut), partial: this.#isCut };
  }
  #notReached(e: unknown): (about: About) => ReportItem {
    return (about) => skip(about, 'not_reached', whyEnded(e));
  }

  /**
   * Finds out whether this is a new export of an assistant that was here before, by what stands in it. Of its conversations
   * the newest ones say up to when it reaches, and the oldest ones are those that an earlier export had as well.
   */
  async #recognise(open: readonly Sorted[], bots: readonly OldBot[]): Promise<void> {
    const { space, importId } = this.#o;
    const { store } = this.#p;
    const root = this.#from();
    const times = open.flatMap((f) => (f.entry.at === undefined ? [] : [f.entry.at]));
    const earlier = store().readTx((r) => earlierIn(r, space, importId));
    this.#marks = {
      ...{ space, root, assistant: root, texts: [], chats: [] },
      ...(times.length === 0 ? {} : { at: times.reduce((a, b) => Math.max(a, b)) }),
    };
    if (earlier.length > 0) {
      await this.#lookInto(open, bots, !earlier.some((e) => e.root === root));
      const known = this.#marks;
      // A folder can be emptied and used for another assistant. Prefer a match by history.
      const same =
        earlier.find((e) => e.chats.length > 0 && known.chats.length > 0 && areSame(known, e)) ??
        earlier.find((e) => areSame(known, e));
      if (same !== undefined) this.#marks = { ...known, assistant: same.assistant };
      else if (earlier.some((e) => e.root === root))
        this.#marks = { ...known, assistant: store().readTx((r) => digests(r)(importId)) };
    }
    this.#remember({});
  }
  /** `isAll`: the folder says nothing itself, so also the oldest conversations and the notes are looked at. */
  async #lookInto(open: readonly Sorted[], bots: readonly OldBot[], isAll: boolean): Promise<void> {
    const { space } = this.#o;
    const talks = newestFirst(open.filter((f) => f.kind === 'conversation'));
    const last = talks.slice(0, LOOKS.newest);
    const first = isAll ? talks.slice(LOOKS.newest).slice(-LOOKS.oldest) : [];
    const chats = new Set<string>();
    let [bytes, said] = [0, 0];
    for (const f of [...last, ...first]) {
      bytes += f.entry.size;
      if (bytes > LOOKS.bytes) break;
      const text = await this.#preview(f);
      const all = text === null ? [] : await this.#chatsIn(f, text, bots);
      for (const mark of this.#p.store().readTx((r) => chatMarks(r, space, all))) chats.add(mark);
      for (const m of all.flatMap((c) => c.said)) said = Math.max(said, m.at ?? 0);
      await othersFirst();
    }
    if (isAll) {
      for (const f of open.filter(isOfNotes)) {
        await this.#preview(f);
        await othersFirst();
      }
    }
    if (this.#marks !== null)
      this.#marks = {
        ...{ ...this.#marks, chats: [...chats], texts: [...this.#texts] },
        ...(said === 0 ? {} : { said }),
      };
  }
  /** A file that breaks its reader says so when its turn comes. */
  async #preview(f: Sorted): Promise<string | null> {
    this.#requireRoom();
    try {
      const text = await this.#read(f);
      return typeof text === 'string' ? text : null;
    } catch (e) {
      if (!this.#isFault(e)) throw e;
      return null;
    }
  }
  async #chatsIn(f: Sorted, text: string, bots: readonly OldBot[]): Promise<OldChat[]> {
    try {
      return (await chatsIn(f.entry.path, text, namesOf(bots))) ?? [];
    } catch (e) {
      this.#p.log().error('importer.recognise', e, { importId: this.#o.importId });
      return [];
    }
  }
  /** Writes down by what this assistant is known, for its next export. */
  #remember({ said, chats }: { said?: number | null; chats?: string[] }): void {
    if (this.#marks === null || this.#o.isDry) return;
    this.#marks = {
      ...{ ...this.#marks, texts: [...this.#texts] },
      ...(chats === undefined ? {} : { chats }),
      ...(said === undefined || said === null ? {} : { said }),
    };
    const known = this.#marks;
    this.#p.store().tx((t) => putKnownBy(t, this.#o.importId, known));
  }

  /** What was pasted, a thing for each line, without what was a secret (`pasted.ts`). */
  async pasted(lines: readonly PastedLine[]): Promise<RunMade> {
    const about: About = { source: this.#source.name, kind: 'pasted', notes: [] };
    if (lines.length === 0) return this.#whole([skip(about, 'empty', 'nothing in it says anything')]);
    const secret = lines.flatMap((l) => ('item' in l ? [l.item] : []));
    const said = lines.flatMap((l) => ('item' in l ? [] : [{ p: l, item: { ...about, part: l.part } }]));
    this.#told.add(secret);
    const items = [...secret, ...(await this.#inSteps(about, this.#plain(said), true))];
    const parts = lines.map((l) => ('item' in l ? l.item.part : l.part));
    return this.#whole(inOrder(items, parts));
  }

  #requireRoom(): void {
    if (this.#stop.aborted) throw new Ended();
    if (!this.#p.store().readTx((r) => isReading(r, this.#o.importId))) throw new Ended();
    if (!this.#p.room()) throw new XinuError('disk_low', 'the disk has too little room');
  }

  #isFault(e: unknown): boolean {
    if (e instanceof Ended || (e instanceof XinuError && e.code === 'disk_low')) return false;
    this.#p.log().error('importer.file', e, { importId: this.#o.importId });
    return true;
  }
  /** A fault of ours in one file is told of that file, and the others go on. */
  async #safely(files: readonly Sorted[], what: () => Promise<ReportItem[]>): Promise<ReportItem[]> {
    try {
      return await what();
    } catch (e) {
      if (!this.#isFault(e)) throw e;
      return files.map((f) => skip(aboutOf(f), 'invalid', 'it could not be taken apart'));
    }
  }

  /** The text of a file, or why it has none. */
  async #read(f: Sorted): Promise<string | ReportItem> {
    const about = aboutOf(f);
    let bytes: Uint8Array;
    try {
      bytes = await this.#source.read(f.entry.path);
    } catch (e) {
      if (e instanceof Unread) return skip(about, e.reason, e.message);
      throw e;
    }
    if (bytes.includes(0)) return skip(about, 'binary');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return skip(about, 'binary', 'it is no text in UTF-8');
    }
    if (text.trim() === '') return skip(about, 'empty');
    if (isOfNotes(f)) {
      const mark = this.#p.store().readTx((r) => textMark(r, this.#o.space, f.entry.path, text));
      if (mark !== null) this.#texts.add(mark);
    }
    return text;
  }

  // -- Bots

  async #oldBot(bot: OldBot, files: readonly Sorted[], isFirst: boolean): Promise<ReportItem[]> {
    const items: ReportItem[] = [];
    const texts: { f: Sorted; text: string }[] = [];
    for (const f of [...files].sort((a, b) => OF_A_BOT.indexOf(a.kind) - OF_A_BOT.indexOf(b.kind))) {
      const text = await this.#read(f);
      if (typeof text === 'string') texts.push({ f, text });
      else items.push(text);
    }
    const [first] = texts;
    if (first === undefined) return items;
    const of = (kind: SourceKind): string[] => texts.filter((x) => x.f.kind === kind).map((x) => x.text);
    const [botFile] = of('bot_file');
    const old = { identity: of('identity'), instructions: of('instructions') };
    const target = isFirst ? this.#o.targetBot : undefined;
    const about: About = { ...aboutOf(first.f), as: 'bot', notes: [] };
    const path = `spaces/${this.#o.space}/notes/${REST}.md`;
    const whole = (one: ReportItem): ReportItem[] => {
      const { as, ...same } = one;
      void as;
      return [
        ...items,
        one,
        ...texts.slice(1).map(({ f }) => ({ ...same, ...aboutOf(f), notes: ['it is part of the same bot'] })),
      ];
    };
    const item = await this.#ask.one(
      about,
      {
        text: JSON.stringify(texts.map((x) => x.text)),
        target: target === undefined ? `bot:${this.#o.space}` : `soul:${target}`,
      },
      [...old.identity, ...old.instructions].map((text) => ({ path, text })),
      (t, clean) => {
        const now: OldTexts = {
          folder: bot.folder === '' ? this.#source.name : bot.folder,
          identity: clean.slice(0, old.identity.length),
          instructions: clean.slice(old.identity.length),
          ...(botFile === undefined ? {} : { botFile }),
        };
        return target === undefined
          ? this.#newBot(t, first.f.entry.path, now)
          : this.#intoBot(t, first.f.entry.path, now, target);
      },
      whole,
    );
    this.#places.set(bot, this.#placeOf(item, target));
    return whole(item);
  }

  #placeOf(item: ReportItem, target: string | undefined): Place {
    if (target !== undefined) return { slug: target };
    const { proposalId, outcome, reason = 'invalid' } = item;
    if (outcome === 'skipped') return { none: reason, note: 'the bot that it belongs to does not come over' };
    // A new bot in a preview needs a distinct key that cannot collide with any real slug.
    if (this.#o.isDry && proposalId === undefined) return { slug: `:preview-${this.#places.size}` };
    const row = this.#p
      .store()
      .readTx((r) => r.prepare('SELECT target FROM proposals WHERE id = ?').get([proposalId ?? '']));
    return { slug: /^bots\/([^/]+)$/.exec(String(row?.['target']))?.[1] ?? 'imported' };
  }

  #newBot(t: Tx, source: string, old: OldTexts): Asked {
    const makers = this.#p.makers();
    const { profile, slug: wished, rest, notes } = profileOf(old);
    const slug = this.#freeSlug(t, wished);
    const made = (name: string): { bot: NewBot; left: string[] } => {
      const { bot, skipped } = folderOf(
        {
          ...{ schemaVersion: 1, profile, skills: [], automations: [], plugins: [], gettingStarted: '' },
          memory: { core: '', notes: rest === '' ? [] : [{ name: REST, text: `${rest}\n` }] },
        },
        {
          ...{ slug, name, spaces: [this.#o.space] },
          check: (path, text) => makers.home().check(path, text),
        },
      );
      return { bot, left: skipped.map((s) => `${s.what}: ${s.why}`) };
    };
    const waiting = this.#namesThatWait(t);
    const isFree = (name: string): boolean => {
      if (waiting.has(likeness(name))) return false;
      try {
        requireNew(t, makers, made(name).bot);
        return true;
      } catch (e) {
        const other = e instanceof XinuError ? e.details : undefined;
        if (other?.['reason'] !== 'name_in_use' || other['field'] !== 'name') throw e;
        return false;
      }
    };
    let name = profile.name;
    for (let n = 2; !isFree(name); n++) {
      const end = ` ${n}`;
      name = `${[...profile.name].slice(0, MAX_NAME - end.length).join('')}${end}`;
    }
    const { bot, left } = made(name);
    const text = textOfNew(bot);
    const id = this.#ask.queue(t, source, {
      ...{ kind: 'bot', target: `bots/${slug}`, diff: text, short: shortOfNew(bot) },
      ...{ change: { text }, same: text },
    });
    return {
      ...{ id, target: `bots/${slug}` },
      notes: [
        ...notes,
        ...left,
        ...(name === profile.name ? [] : [`its name was taken: it is “${insideQuotes(name)}” here`]),
      ],
    };
  }

  /**
   * What the new bots are called that wait for the owner, of this import and of any other. Two with one name could not
   * both come: the second yes would be refused.
   */
  #namesThatWait(t: Tx): Set<string> {
    return new Set(
      t
        .prepare("SELECT diff FROM proposals WHERE state = 'open' AND kind IN ('bot', 'recipe')")
        .all()
        .flatMap((x) => HEAD_OF_NEW.exec(String(x['diff']))?.slice(1) ?? [])
        .map(likeness),
    );
  }

  /** A short name that no bot has, had or is about to get (rule 17). */
  #freeSlug(t: Tx, wished: string): string {
    const { home, roster } = this.#p.makers();
    const base = wished.slice(0, 48);
    const isFree = (slug: string): boolean =>
      isBotSlug(slug) &&
      home().lastChange(t, `bots/${slug}/BOT.yaml`) === null &&
      isFreeSlug(t, roster, slug) &&
      this.#ask.waitingOn(t, `bots/${slug}`).length === 0;
    for (let n = 0; ; n++) {
      const slug = n === 0 ? base : n === 1 ? `${base}-imported` : `${base}-imported-${n}`;
      if (isFree(slug)) return slug;
    }
  }

  /** The words of the old bot below those of one that is here, which the owner named (rule 17). */
  #intoBot(t: Tx, source: string, old: OldTexts, slug: string): Asked {
    const { home, roster } = this.#p.makers();
    const read = (path: string): string => (home().view(t)?.read(path) ?? '').trim();
    const [soul, note] = [`bots/${slug}/SOUL.md`, `bots/${slug}/notes/${REST}.md`];
    const words = [...old.identity, ...old.instructions].map((x) => x.trim()).join('\n\n');
    const now = read(soul);
    const room = SOUL - [...now].length - 3;
    const { fits, rest } = fitting(words, Math.max(room, 0));
    const files: HomeFile[] = [
      ...(fits === '' ? [] : [{ path: soul, text: `${now}${now === '' ? '' : '\n\n'}${fits}\n` }]),
      ...(rest === ''
        ? []
        : [
            {
              path: note,
              text: withFront(`${[read(note), rest].join('\n\n').trim()}\n`, ['space'], this.#o.space),
            },
          ]),
    ];
    for (const { path, text } of files) home().check(path, text ?? '');
    const draft = draftOfFiles(t, { home: home(), roster }, files);
    return {
      ...{ id: this.#ask.queue(t, source, { ...draft, kind: 'soul' }), target: files[0]?.path ?? soul },
      notes:
        rest === ''
          ? []
          : [`${[...rest].length} characters did not fit into SOUL.md and stand in a note of the bot`],
    };
  }

  /** The bot of a file, or the one of this space when it came with none. */
  #placeFor(bots: readonly OldBot[], home: string, named?: string): { place: Place; isOwn: boolean } {
    const bot = botFor(bots, home, named);
    const place = bot === null ? undefined : this.#places.get(bot);
    return place === undefined ? { place: { slug: this.#bot }, isOwn: false } : { place, isOwn: true };
  }

  // -- Files that stand alone

  async #file(bots: readonly OldBot[], f: Sorted): Promise<ReportItem[]> {
    const text = await this.#read(f);
    if (typeof text !== 'string') return [text];
    const about = aboutOf(f);
    if (f.kind === 'schedule') return await this.#routines(bots, f, text);
    if (f.kind === 'people') return this.#people(f, text);
    const other = /^memor(?:y|ies)\/([^/]+)\/memory\.md$/.exec(f.within)?.[1];
    if (f.kind === 'core_memory' && isSpace(other) && other !== this.#o.space)
      return [skip(about, 'other_space')];
    if (f.kind === 'core_memory' || f.kind === 'owner_profile') return await this.#known(about, text);
    return await this.#note(about, text, f.within.startsWith('journal/'));
  }
  #other(f: Sorted): ReportItem {
    return SET_UP.test(f.within)
      ? skip(aboutOf(f), 'not_converted', ONCE_MORE)
      : skip(aboutOf(f), 'not_converted', 'nothing here reads a file of this kind');
  }

  /** What the old assistant knew: each thing by itself, for the one list that the owner ticks (rule 31). */
  async #known(about: About, text: string): Promise<ReportItem[]> {
    const path = `spaces/${this.#o.space}/notes/${noteName(about.source)}.md`;
    const parts = partsOf(text);
    if (parts.length === 0) return [skip(about, 'empty', 'nothing in it says anything')];
    const isSecret = this.#sealing.secretsIn(path, text);
    const numbered = parts.map((p, n) => ({ p, item: { ...about, part: `entry ${n + 1}` } }));
    const secret = numbered.filter(({ p }) => isSecret(p));
    const steps: Step[] = [
      ...secret.map((x) => ({
        some: [x.item],
        take: async () => [await this.#secret(x.item, path, x.p.text)],
      })),
      ...this.#plain(numbered.filter((x) => !secret.includes(x))),
    ];
    return inOrder(
      await this.#inSteps(about, steps, false),
      numbered.map(({ item }) => item.part),
    );
  }
  /** Things without a secret: the short ones as facts, many at once, and each long one as a note. */
  #plain(all: readonly Entry[]): Step[] {
    const long = all.filter(({ p }) => p.text.length > LONGEST_ENTRY);
    const short = all.filter((x) => !long.includes(x));
    return [
      ...Array.from({ length: Math.ceil(short.length / AT_ONCE) }, (_, n) => {
        const some = short.slice(n * AT_ONCE, (n + 1) * AT_ONCE);
        return { some: some.map(({ item }) => item), take: () => this.#someFacts(some) };
      }),
      ...long.map(({ item, p }) => ({ some: [item], take: () => this.#note(item, p.text, false) })),
    ];
  }
  /** `isFresh`: nobody has looked at the disk before the first of them. */
  async #inSteps(about: About, steps: readonly Step[], isFresh: boolean): Promise<ReportItem[]> {
    const items: ReportItem[] = [];
    for (const [n, { take }] of steps.entries())
      try {
        if (n > 0 || isFresh) this.#requireRoom();
        if (n < steps.length - 1) this.#told.enter(about.source);
        else this.#told.leave(about.source);
        const some = await take();
        items.push(...some);
        this.#told.add(some);
        await othersFirst();
      } catch (e) {
        if (!this.#isEnd(e)) throw e;
        // What was asked for by now stays on the list, and the rest is named as well.
        this.#isCut = true;
        this.#told.leave(about.source);
        const rest = steps.slice(n).flatMap((s) => s.some);
        items.push(...this.#told.ofRest(rest, this.#notReached(e)));
        break;
      }
    return items;
  }

  /** A value is no fact. It goes to the vault with the words around it, once. */
  async #secret(item: About, path: string, text: string): Promise<ReportItem> {
    const { store } = this.#p;
    const key = store().readTx((r) => this.#ask.known(r, item, { text, target: `vault:${this.#o.space}` }));
    if (typeof key !== 'string')
      return this.#told.before(item) ?? skip(item, 'secret_only', 'its value was dealt with before');
    const clean = await this.#sealing.of(path, text);
    const done = skip({ ...item, notes: [...item.notes, ...clean.notes] }, 'secret_only');
    if (!this.#o.isDry)
      try {
        this.#told.tx(
          (t) => {
            this.#sealing.write(t, [clean]);
            if (clean.sealed !== undefined) this.#ask.keys.put(t, key, null);
          },
          () => [done],
        );
      } catch (e) {
        await this.#sealing.undo([clean]);
        throw e;
      }
    return done;
  }

  #someFacts(some: readonly Entry[]): ReportItem[] {
    const { store, memory, clock } = this.#p;
    const { importId, space, isDry } = this.#o;
    const each = (r: Reader, t: Tx | null) =>
      some.map(({ p, item }): ReportItem => {
        const said: About = {
          ...{ ...item, as: 'fact', target: `space:${space}` },
          notes: [...item.notes, ...(hasOddCharacters(p.text) ? [ODD_NOTE] : [])],
        };
        if (++this.#facts > MOST_FACTS) return skip(said, 'over_limit', `more than ${MOST_FACTS} things`);
        const fact = memory().read({
          ...{
            text: p.text,
            space,
            bot: this.#bot,
            at: clock.now(),
            source: importId,
            labels: this.#ask.labels,
          },
          ...(p.day === undefined ? {} : sinceOf(p.day)),
        });
        if (memory().isForgotten(r, fact)) return skip(said, 'forgotten');
        const key = this.#ask.known(r, said, { text: p.text, target: `fact:${space}` });
        if (typeof key !== 'string') return key;
        const known = memory().known(r, fact);
        if (known !== null) return knownFrom(said, known.source);
        if (t === null) return { ...said, outcome: 'proposed' };
        try {
          return t.savepoint(() => {
            const kept = memory().propose(t, fact);
            if (!kept.id.startsWith('prp_')) return knownFrom(said);
            this.#ask.keys.put(t, key, kept.id);
            return kept.status === 'queued'
              ? { ...said, outcome: 'proposed', proposalId: kept.id }
              : { ...skip(said, 'duplicate', 'it waits already'), proposalId: kept.id };
          });
        } catch (e) {
          return refused(said, e);
        }
      });
    return isDry ? store().readTx((r) => each(r, null)) : this.#tellAll((t) => each(t, t));
  }
  /** What becomes of several things in one transaction. */
  #tellAll(each: (t: Tx) => ReportItem[]): ReportItem[] {
    return this.#told.tx(each, (items) => items);
  }

  /** A note of the old assistant as a note of the space, marked with where it came from. */
  async #note(about: About, given: string, isJournal: boolean): Promise<ReportItem[]> {
    const { space } = this.#o;
    const item: About = { ...about, as: 'note' };
    const lines = given
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    const theirs = isJournal ? lines.filter((l) => isOther(spaceOfLine(l), space)) : [];
    const text = lines.filter((l) => !theirs.includes(l)).join('\n');
    const more = theirs.map((_, n) =>
      skip({ ...about, part: `line ${n + 1} of the other space` }, 'other_space'),
    );
    const answer = (one: ReportItem): ReportItem[] => [one, ...more];
    const said = frontIn(text)?.['space'];
    if (isOther(typeof said === 'string' ? said : null, space)) return answer(skip(item, 'other_space'));
    if (text.trim() === '') return answer(skip(item, 'empty'));
    const name = noteName(about.source, about.part);
    const day = /\d{4}-\d{2}-\d{2}/.exec(about.source)?.[0];
    return answer(
      await this.#ask.one(
        item,
        { text, target: `note:${space}` },
        [{ path: `spaces/${space}/notes/${name}.md`, text }],
        (t, [clean = '']) => {
          const from = about.part === undefined ? about.source : `${about.source}, ${about.part}`;
          const { path, replaces } = this.#freeNote(t, name, { from, isPart: about.part !== undefined });
          const file = {
            path,
            text: marked(clean, { space, imported_from: from, ...(day === undefined ? {} : { date: day }) }),
          };
          const { home, roster } = this.#p.makers();
          home().check(path, file.text);
          const sensitive = this.#p.memory().isSensitive(t, clean);
          const draft = {
            ...draftOfFiles(t, { home: home(), roster }, [file]),
            kind: 'memory_file' as const,
          };
          return {
            ...{ id: this.#ask.queue(t, from, draft, { sensitive, from: this.#assistant }), target: path },
            notes: [
              ...replaces,
              ...(sensitive ? ['it says something sensitive, so it is not ticked for you'] : []),
            ],
          };
        },
        answer,
      ),
    );
  }

  /** By what this folder or archive is known again, with a key of this installation. A pasted text is one of its own. */
  #from(): string {
    const { store } = this.#p;
    return store().readTx((r) => digests(r)(sha256Hex(this.#source.at ?? this.#o.importId)));
  }
  /** The same of the assistant in it, which another export of it has too. */
  get #assistant(): string {
    return this.#marks?.assistant ?? this.#from();
  }
  /** Check the particular note too: older imports may already share an assistant key despite conflicting histories. */
  #canReplace(r: Reader, importId: unknown): boolean {
    const prior = knownBy(r, String(importId));
    const now = this.#marks;
    if (now === null || prior === null) return false;
    if (now.chats.length > 0 && prior.chats.length > 0 && !areSame(now, prior)) return false;
    return !isOlder(now, prior);
  }
  /**
   * A path that nothing has, or that of the same file of the same assistant. There only the exact text that an import has
   * brought is replaced, as an edit of the owner can leave the mark of its source as it is, and never by an older export.
   * An entry of a longer file has only its number to be known by, which another one has the next time, so it replaces
   * nothing. `replaces`: what of that the line on the list says.
   */
  #freeNote(
    t: Tx,
    name: string,
    { from, isPart }: { from: string; isPart: boolean },
  ): { path: string; replaces: string[] } {
    const assistant = this.#assistant;
    const home = this.#p.makers().home();
    const view = home.view(t);
    for (let n = 1; ; n++) {
      const path = `spaces/${this.#o.space}/notes/${n === 1 ? name : `${name}-${n}`}.md`;
      const there = view?.read(path) ?? null;
      if (there !== null) {
        if (isPart) continue;
        const last = home.lastChange(t, path);
        if (last?.origin !== 'imported' || last.proposalId === undefined) continue;
        const prior = t
          .prepare(
            `SELECT change ->> '$.files[0].text' AS text, source ->> '$.importId' AS by FROM proposals
             WHERE id = ? AND state = 'accepted' AND kind = 'memory_file' AND target = ?
               AND origin = 'imported' AND source ->> '$.path' = ? AND source ->> '$.from' = ?`,
          )
          .get([last.proposalId, path, from, assistant]);
        if (prior?.['text'] !== there || !this.#canReplace(t, prior['by'])) continue;
      }
      const waiting = this.#ask.waitingOn(t, path);
      const isSame = (w: (typeof waiting)[number]): boolean =>
        !isPart && w.source === from && w.from === assistant && this.#canReplace(t, w.by);
      if (!waiting.every(isSame)) continue;
      for (const w of waiting) this.#p.proposals().lapse(t, w.id);
      return {
        path,
        replaces: [
          ...(there === null
            ? []
            : ['it takes the place of the note that an earlier import of this file brought']),
          ...(waiting.length === 0
            ? []
            : ['it takes the place of an older line of this file that still waited']),
        ],
      };
    }
  }

  // -- People

  /** Only somebody who is known here already, by exactly this address, gets a suggestion of who they are. */
  #people(f: Sorted, text: string): ReportItem[] {
    const about = aboutOf(f);
    let all: ReturnType<typeof peopleIn>;
    try {
      all = peopleIn(f.within, text);
    } catch {
      return [skip(about, 'invalid', 'it is no list of people')];
    }
    if (all.length === 0) return [skip(about, 'empty', 'it names nobody')];
    const { store, audiences } = this.#p;
    const { space, isDry } = this.#o;
    const each = (r: Reader, t: Tx | null): ReportItem[] => {
      const known = peopleOf(r, space);
      const choices = audiences(r, space);
      return all.map(({ part, handles, text: words }): ReportItem => {
        const item: About = { ...about, part };
        const met = known.filter((p) => p.handles.some((h) => handles.some((x) => sameHandle(h, x))));
        const [person] = met;
        if (person === undefined || met.length > 1)
          return skip(item, 'not_converted', 'not yet known from your mail');
        const audience = audienceIn(words, choices);
        if (audience === null)
          return skip(item, 'not_converted', 'it does not say who this is to you in one of your words');
        const said: About = { ...item, as: 'person' };
        if (person.confirmed) {
          const by = audienceFrom(r, person.id, audience);
          return {
            ...{ ...said, outcome: 'unchanged', notes: ['you have said who this is'] },
            ...(by === null ? {} : { proposalId: by }),
          };
        }
        const handle = person.handles.find((h) => handles.some((x) => sameHandle(h, x))) ?? '';
        const key = this.#ask.known(r, said, { text: `${handle}\n${audience}`, target: `person:${space}` });
        if (typeof key !== 'string') return key;
        if (t === null) return { ...said, outcome: 'proposed' };
        try {
          return t.savepoint(() => {
            const change: JsonObject = { space, handle, name: person.name, entity: person.id, audience };
            const id = this.#ask.queue(
              t,
              about.source,
              {
                ...{
                  kind: 'audience',
                  target: `people/${handle}`,
                  change,
                  same: { ...change, from: 'import' },
                },
                diff: `${person.name}, ${handle}\nYour earlier assistant had written: ${audience}\n`,
              },
              { choices },
            );
            this.#ask.keys.put(t, key, id);
            return { ...said, outcome: 'proposed', proposalId: id };
          });
        } catch (e) {
          return refused(said, e);
        }
      });
    };
    return isDry ? store().readTx((r) => each(r, null)) : this.#tellAll((t) => each(t, t));
  }

  // -- Tasks and routines

  async #task(bots: readonly OldBot[], folder: string, all: readonly Sorted[]): Promise<ReportItem[]> {
    const items: ReportItem[] = [];
    const files: (OldFile & { f: Sorted })[] = [];
    for (const f of all) {
      const text = await this.#read(f);
      if (typeof text === 'string') files.push({ f, text, path: f.entry.path.slice(folder.length) });
      else items.push(text);
    }
    const isMain = (x: OldFile): boolean => lower(x.path) === 'skill.md';
    const main = files.find(isMain) ?? files[0];
    if (main === undefined) return items;
    const none = (reason: SkipReason, note: string): ReportItem[] => [
      ...items,
      ...files.map(({ f }) => skip(aboutOf(f), reason, note)),
    ];
    const made = skillOf(files, folder.split('/').at(-2) ?? '');
    if (typeof made === 'string') return none('invalid', made);
    const { space } = this.#o;
    const spaces = spacesOfSkillText(main.text);
    if (spaces !== 'all' && spaces !== 'unsure' && !spaces.includes(space))
      return none('other_space', 'it is for the other space');
    const { place, isOwn } = this.#placeFor(bots, main.f.home);
    if ('none' in place) return none(place.none, place.note);
    const root = isOwn ? `bots/${place.slug}/skills` : 'skills';
    const whole = (one: ReportItem): ReportItem[] => {
      const { as, ...same } = one;
      void as;
      return [
        ...items,
        one,
        ...files
          .filter((x) => x !== main)
          .map(({ f, path }) =>
            made.left.includes(path)
              ? skip(aboutOf(f), 'invalid', 'a file with this name has no place in a task')
              : { ...same, ...aboutOf(f), notes: ['it is part of the same task'] },
          ),
      ];
    };
    const item = await this.#ask.one(
      { ...aboutOf(main.f), as: 'task', target: made.name },
      {
        text: JSON.stringify(files.map((x) => [x.path, x.text])),
        target: `task:${space}:${root}`,
        previous: { target: `task:${space}`, root },
      },
      made.files.map((x) => ({ path: x.path, text: x.text ?? '' })),
      (t, clean) => {
        const { home, roster } = this.#p.makers();
        const name = this.#freeName(t, root, made.name);
        const moved = made.files.map(({ path }, n): HomeFile => {
          const below = path.slice(`skills/${made.name}/`.length);
          const text = clean[n] ?? '';
          return {
            path: `${root}/${name}/${below}`,
            text: below === 'SKILL.md' ? ownFront(text, name, space) : text,
          };
        });
        for (const x of moved) home().check(x.path, x.text ?? '');
        const draft = { ...draftOfFiles(t, { home: home(), roster }, moved), kind: 'skill' as const };
        return {
          ...{ id: this.#ask.queue(t, main.f.entry.path, draft, { name }), target: `${root}/${name}` },
          notes: name === made.name ? [] : [`its name was taken: it is “${insideQuotes(name)}” here`],
        };
      },
      whole,
    );
    return whole(item);
  }

  async #routines(bots: readonly OldBot[], f: Sorted, text: string): Promise<ReportItem[]> {
    const about = aboutOf(f);
    let jobs: OldJob[];
    try {
      if (isOwnFile(f.within)) {
        const { delivery } = JSON.parse(text) as { delivery?: { space?: unknown } };
        if (isOther(typeof delivery?.space === 'string' ? delivery.space : null, this.#o.space))
          return [skip(about, 'other_space')];
      }
      jobs = jobsIn(f.within, text);
    } catch (e) {
      if (!cannotBeRead(e)) throw e;
      return [skip(about, 'invalid', 'it cannot be read as a schedule')];
    }
    if (jobs.length === 0) return [skip(about, 'empty', 'no job stands in it')];
    const items: ReportItem[] = [];
    const some = jobs.slice(0, MOST_JOBS);
    for (const [n, job] of some.entries())
      try {
        // A file can hold hundreds of them, and a stop, a purge or a full disk does not wait for its end.
        if (n > 0) this.#requireRoom();
        if (n < some.length - 1) this.#told.enter(about.source);
        else this.#told.leave(about.source);
        const item = await this.#routine(bots, f, job);
        items.push(item);
        this.#told.add([item]);
        await othersFirst();
      } catch (e) {
        if (!this.#isEnd(e)) throw e;
        this.#isCut = true;
        this.#told.leave(about.source);
        const rest = some.slice(n).map((x): About => ({ ...about, as: 'routine', part: x.part }));
        items.push(...this.#told.ofRest(rest, this.#notReached(e)));
        break;
      }
    if (jobs.length > MOST_JOBS)
      items.push(
        skip(
          { ...about, part: `jobs ${MOST_JOBS + 1} to ${jobs.length}` },
          'over_limit',
          `of one file ${MOST_JOBS} jobs are looked at`,
        ),
      );
    return items;
  }

  async #routine(bots: readonly OldBot[], f: Sorted, job: OldJob): Promise<ReportItem> {
    const { space, zone, ownerZone } = this.#o;
    const item: About = { ...aboutOf(f), as: 'routine', part: job.part };
    const now = this.#p.clock.now();
    const as = (from: OldJob, taken: ReadonlySet<string>) =>
      automationOf(from, { space, zone, ownerZone, now, taken });
    const first = as(job, new Set());
    if ('reason' in first) return skip(item, first.reason, first.why);
    const { place, isOwn } = this.#placeFor(bots, f.home, job.bot);
    if ('none' in place) return skip(item, place.none, place.note);
    const root = `bots/${place.slug}/automations`;
    const notes = isOwn ? [] : [`it came with no bot, so it would be one of ${place.slug}`];
    return await this.#ask.one(
      { ...item, notes: [...first.notes, ...notes] },
      {
        text: JSON.stringify([job.prompt, job.when, job.zone ?? null] satisfies Json),
        target: `routine:${space}:${root}`,
        previous: { target: `routine:${space}:${isOwn ? (job.bot ?? f.home) : ''}`, root },
      },
      [
        { path: `spaces/${space}/notes/routine.md`, text: job.prompt },
        { path: `spaces/${space}/notes/routine.md`, text: job.name },
      ],
      (t, [prompt = '', name = '']) => {
        const { home, roster } = this.#p.makers();
        const made = as({ ...job, prompt, name }, this.#taken(t, root));
        if ('reason' in made) throw new XinuError('invalid_argument', made.why);
        const file = { path: `${root}/${made.slug}/automation.json`, text: made.text };
        home().check(file.path, file.text);
        const draft = { ...draftOfFiles(t, { home: home(), roster }, [file]), kind: 'automation' as const };
        return { id: this.#ask.queue(t, f.entry.path, draft, { name: job.name }), target: file.path };
      },
    );
  }

  /** The names below a folder that something has, or waits to get. */
  #taken(t: Tx, root: string): Set<string> {
    const there = this.#p.makers().home().view(t)?.list(root) ?? [];
    const waiting = t
      .prepare("SELECT target FROM proposals WHERE state = 'open' AND substr(target, 1, ?1) = ?2")
      .all([root.length + 1, `${root}/`])
      .map((x) => String(x['target']));
    return new Set([...there, ...waiting].map((p) => p.slice(root.length + 1).split('/')[0] ?? ''));
  }
  #freeName(t: Tx, root: string, name: string): string {
    const taken = this.#taken(t, root);
    for (let n = 0; ; n++) {
      const wished = n === 0 ? name : `${name.slice(0, 48)}-imported${n === 1 ? '' : `-${n}`}`;
      if (!taken.has(wished)) return wished;
    }
  }
}

/** What the bots of the old assistant were called. */
const namesOf = (bots: readonly OldBot[]): ReadonlySet<string> =>
  new Set(bots.map((b) => lower(b.folder)).filter((n) => n !== ''));
const OF_A_BOT: readonly SourceKind[] = ['identity', 'bot_file', 'instructions'];
const aboutOf = (f: Sorted): About => ({ source: f.entry.path, kind: f.kind, notes: [...f.entry.notes] });
/** The first two lines of a new bot as the owner reads it: its short name and its name. */
const HEAD_OF_NEW = /^A new bot: ([a-z0-9-]+)\nIts name: (.+)\n/;
/** In the report they stand as they do in the file. */
function inOrder(items: readonly ReportItem[], parts: readonly (string | undefined)[]): ReportItem[] {
  const place = new Map(parts.map((part, n) => [part, n]));
  return items.toSorted((a, b) => (place.get(a.part) ?? 0) - (place.get(b.part) ?? 0));
}
/** With what an earlier import had asked for, where it is known from that: then both of them say it. */
function knownFrom(said: About, source: string | null = null): ReportItem {
  const item = skip(said, 'duplicate', 'this is known already');
  return source?.startsWith('prp_') === true ? { ...item, proposalId: source } : item;
}
const isOther = (said: string | null, space: string): boolean => isSpace(said) && said !== space;

/** The day that an entry names, as the time since which it is so. */
function sinceOf(day: string): { since?: number } {
  try {
    return { since: Temporal.PlainDate.from(day).toZonedDateTime('UTC').epochMilliseconds };
  } catch {
    return {};
  }
}
function frontIn(text: string): Record<string, unknown> | null {
  try {
    return frontOf(text);
  } catch (e) {
    if (e instanceof NotPlain) return null;
    throw e;
  }
}
/** The text with these fields above it. Where its own first lines cannot be read, ours stand over them. */
function marked(text: string, fields: Record<string, string>): string {
  const all = (from: string): string =>
    Object.entries(fields).reduce((x, [key, value]) => withFront(x, [key], value), from);
  const whole = text.endsWith('\n') ? text : `${text}\n`;
  return frontIn(whole) === null ? `${all('')}${whole}` : all(whole);
}
/** The first lines of a task: under the name of its folder, and for the space of this import alone. */
function ownFront(text: string, name: string, space: string): string {
  const own = skillFront(text)?.front['name'] === name ? text : withFront(text, ['name'], name);
  return withFront(own, ['metadata', 'xinu-spaces'], space);
}
/** `bots/reader/memory/2026-03-01.md` is `reader-2026-03-01`. */
function noteName(source: string, part?: string): string {
  const parts = source.replace(/\.[a-z]+$/i, '').split('/');
  const said = parts.filter(
    (p) => !/^(?:bots|profiles|agents|memor(?:y|ies)|notes|journal|workspace)$/i.test(p),
  );
  const name = slugOf([...said, ...(part === undefined ? [] : [part])].join('-'));
  return name === '' ? 'imported-note' : /^\d/.test(name) ? `imported-${name}` : name;
}
