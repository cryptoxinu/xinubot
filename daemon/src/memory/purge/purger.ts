import { lstatSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { Backups } from '../../backup/jobs.ts';
import { dayInWords } from '../../backup/whereabouts.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import { defineFaultPoints, fault, faultAt } from '../../engine/fault.ts';
import { HealthReports, putNotice } from '../../engine/health.ts';
import { readAction } from '../../engine/rows.ts';
import type { ActionPurge, ActionStates } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { exportsWith } from '../../export/rows.ts';
import type { IdPrefix } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type {
  Clock,
  EngineControl,
  ForgetEntry,
  MemoryLedgerEntry,
  PlaceItem,
  PurgeEntry,
  PurgePlace,
  Purger,
  RevocationLedger,
} from '../../ports.ts';
import { letGoOfGroups } from '../../policy/mandates/groups.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { BlobStore, EventRow, Store, Tx } from '../../store/index.ts';
import { isAway } from '../../store/datadir.ts';
import { STATE, clearState, sharedState } from '../../store/purge.ts';
import { sentence } from '../../host.ts';
import { isFewWords, speaksOfTask, taughtBy } from '../../tasks/purge.ts';
import { endReplies, letGoOfReplies } from '../../voices/reply-to.ts';
import { ALL_NUMBERS, countOn } from '../../health-days/kinds.ts';
import { HEALTH } from '../../tools/labels.ts';
import { NOT_ME, repeatsOf } from '../forget.ts';
import { note, noted } from '../ledger.ts';
import {
  type Match,
  digests,
  endsOf,
  matchOf,
  openPurges,
  putTombstone,
  shortOf,
  twinsOf,
} from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { letGoOfPeople } from '../people.ts';
import { withoutKnown } from '../wanted.ts';
import { bringBackReplaced, saidBesides } from '../../bots/import/brought.ts';
import { endLeavesForPurge } from '../../runtime/plan-leaves.ts';
import {
  accountsIn,
  cameFrom,
  letGoOfInvitations,
  letGoOfReads,
  letGoOfTries,
  runsOf,
  writtenBy,
} from './accounts.ts';
import { letGoOfThreads } from './came.ts';
import { copiesOf } from './copies.ts';
import {
  BLOBS,
  FOLDERS,
  HOME,
  LEFT_OUT,
  WHOLE,
  blobRef,
  blobsWith,
  botsWithout,
  checkpointsWith,
  conversations,
  homeItem,
  filesOfRuns,
  homeRef,
  inFileOf,
  removeBlobs,
  removeFiles,
  removeFromHome,
  searchBlobs,
  searchFolder,
  searchHome,
} from './files.ts';
import { nameOf } from './names.ts';
import { passagesOf } from './passages.ts';
import {
  COPY_OF,
  type Digest,
  type Others,
  type RowPlace,
  filesNamed,
  removeRows,
  rowPlaces,
  rowsOf,
  type Narrow,
  searchRows,
} from './rows.ts';
import { askedAbout, keptInHome, pathShownTo, shownTo, wordsShownTo } from './shown.ts';
import { finderOf, isOwnText, isShown, preview, soughtIn } from './texts.ts';
import { type FromImport, filesWithout, linesOfOthers, saysWithout, takenBack } from './taken-back.ts';
import { PURGE, filesUndone, undoneBy } from './undo.ts';

const POINTS = ['record', 'ledger', 'places', 'rows', 'undo', 'history', 'compact'] as const;
FAULT: defineFaultPoints('purge', [...POINTS.map((p) => `purge_after_${p}`), 'purge_before_rows_commit']);

const RETRY_MS = 60_000;
/** Tables whose rows are what the owner knows. Rows elsewhere may be copies of them. */
const SOURCES: ReadonlySet<string> = new Set(['facts', 'messages', 'actions', 'cards', 'drafts', 'records']);
/** So many sends of an unknown outcome are named on the card. */
const SHOWN = 3;

/** Of every purge until now and not of one alone. `deleteBy`: when the first of them is due, and before that none goes. */
type OlderSets = Pick<ReturnType<Backups['olderSets']>, 'count' | 'deleteBy'>;
export interface PurgerParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: (p: IdPrefix) => string;
  root: string;
  blobs: () => BlobStore;
  home: () => HomeRepo;
  engine: () => EngineControl | null;
  states: () => ActionStates;
  actions: () => ActionPurge;
  others: Omit<Others, 'action' | 'restoreFacts'> & {
    told: (t: Tx, o: { tombstoneId: string; things: number }) => void;
  };
  revocations: () => RevocationLedger | null;
  /** The backup sets from before a purge that wait to go. Null: there are no backups. */
  olderSets: () => OlderSets | null;
  /** The parts that this start is without. What one of them keeps would stay, and nobody would say so. */
  without: () => readonly string[];
}
/** What a purge of some refs takes, and what else holds the same words. */
export interface Gathered {
  named: PlaceItem[];
  /** Those of the named that no purge takes out now: open cards about a device. */
  stay: string[];
  /** Goes with them, whether the owner names it or not. */
  going: PlaceItem[];
  elsewhere: (PlaceItem & { place: string })[];
  match: PurgeMatch;
  gitObjects: string[];
  /** Folders and files that nobody can look into, by their path below the data folder. */
  notOpened: string[];
  /** Holds a text of what goes that is too short to be known by. It may say something else, so it stays without a tick. */
  mayHold: (PlaceItem & { place: string })[];
}
interface Searched {
  found: (PlaceItem & { place: string })[];
  files: { item: PlaceItem; session: boolean }[];
  notOpened: string[];
  closed: string[];
  links: string[];
}
/** What the owner named with all that goes with it, and its texts. */
interface Going {
  refs: string[];
  items: PlaceItem[];
  others: string[];
  /** Long enough to be of nobody else. */
  texts: string[];
  /** Could be anybody's. */
  short: string[];
  /** Of the index. No line of a file is found by them, unless the owner named the passage itself. */
  passages: string[];
  /** Runs that have read in an account that was named. */
  runs: string[];
  /** Only accounts or imports were named: what goes is known by where it came from. */
  isBySource: boolean;
  /** What facts among them say. That is in none of the other texts. */
  facts: string[];
}
interface Rest {
  left: Gathered['elsewhere'];
  shown: Gathered['elsewhere'];
}
/** Beside what every tombstone has: the lines of `home/`, what other places gave, and where the words still stand. */
interface PurgeMatch extends Match {
  lines: string[];
  /** Lines that hold a text only together. */
  blocks?: string[];
  others: string[];
  left: string[];
  /** Where only some of the words stand, that the owner was shown and did not tick. */
  mayHold?: string[];
  /** The changes that are undone in files with fields, by their ids. */
  undo?: string[];
  /** What the imports did that are taken back. */
  imported?: FromImport;
  keepOldSets?: true;
  /** The moments of the saved exports of the owner that can hold it. */
  exports?: number[];
  /** What could not be opened or changed, by its path, or by its place alone when its own name may hold the words. */
  closed?: string[];
  /** Files that were found and have more than one name, by a path without the words. */
  links?: string[];
  /** Files that went from here and still have a name outside of our folders. Written as `closed` is. */
  outside?: string[];
}
/** What the tombstone of an item of the vault has beside its id. */
const NOTHING: PurgeMatch = { refs: [], keyDigests: [], valueDigests: [], lines: [], others: [], left: [] };
/** What the card shows (rule 24). */
export interface PurgeCard {
  items: (PlaceItem & { goesWith?: true })[];
  places: (PlaceItem & { place: string })[];
  clearOnly: string[];
  /** Kinds of things that no search looks at. */
  notSearched: string[];
  /** Folders and files that could not be opened. */
  notOpened: string[];
  /** Has the same few words, and may say something else. It stays unless the owner ticks it, each line by itself. */
  mayHold: (PlaceItem & { place: string })[];
}

/**
 * Takes things out for good (rules 24 to 27): the rows, what was made from them, the history of `home/` and the bytes on
 * the disk. The tombstone is written first and holds all that the steps need, so a start goes on where a stop cut it off,
 * and an older copy of the database gets the same treatment from the line in the ledger.
 */
export class DataPurger implements Purger {
  readonly #p: PurgerParts;
  readonly #rows: RowPlace[];
  readonly #given: PurgePlace[] = [];
  readonly #leftOut: { name: string; isThere: () => boolean | Promise<boolean> }[] = [];
  readonly #after: ((t: Tx) => void)[] = [];
  readonly #recorded: ((t: Tx, refs: readonly string[]) => void)[] = [];
  readonly #unnamed: ((t: Tx, accounts: readonly string[]) => string[])[] = [];
  readonly #health = new HealthReports();
  #forgets: ((e: ForgetEntry) => Promise<string>) | null = null;
  #line: Promise<unknown> = Promise.resolve();
  #timer: { cancel(): void } | null = null;
  #stopped = false;

  constructor(p: PurgerParts) {
    this.#p = p;
    this.#rows = rowPlaces({
      ...p.others,
      action: (t, id, tombstoneId) => void p.actions().blank(t, id, tombstoneId),
      restoreFacts: (t, held, tombstoneId) =>
        bringBackReplaced(t, held, { tombstoneId, newId: () => p.newId('fct'), now: p.clock.now() }),
    });
  }

  // -- The places

  place(p: PurgePlace): void {
    this.#given.push(p);
  }
  leavesOut(name: string, isThere: () => boolean | Promise<boolean>): void {
    this.#leftOut.push({ name, isThere });
  }
  given(): readonly PurgePlace[] {
    return this.#given;
  }
  /** Runs in a transaction when a purge is done, for what is made from the files of `home/`. */
  onDone(fn: (t: Tx) => void): void {
    this.#after.push(fn);
  }
  /**
   * Runs in the transaction of a purge, for cards that stay and name an account that goes. It writes them again without
   * its name and gives their ids: the events that carried the older words go.
   */
  onAccounts(fn: (t: Tx, accounts: readonly string[]) => string[]): void {
    this.#unnamed.push(fn);
  }
  /** Told, in the transaction that begins a purge, of all that goes. */
  onRecord(fn: (t: Tx, refs: readonly string[]) => void): void {
    this.#recorded.push(fn);
  }
  /** Memory's own way to do a forget, or its undo, again. */
  onForget(fn: (e: ForgetEntry) => Promise<string>): void {
    this.#forgets = fn;
  }
  saw(events: readonly EventRow[]): void {
    this.#health.saw(events);
  }
  /** What the inventory calls content and somebody purges. */
  names(): string[] {
    return [
      ...this.#given.map((p) => p.name),
      ...this.#rows.map((p) => p.name),
      // The vectors go with the facts and chunks that they belong to.
      ...['vectors.v', BLOBS, HOME, STATE, ...FOLDERS.map((f) => f.name), ...WHOLE, ...LEFT_OUT],
    ].flatMap((name) => name.split(' '));
  }
  /** Those of ours that no other part has taken over. */
  #mine(): RowPlace[] {
    const taken = new Set(this.#given.flatMap((p) => p.name.split(' ')));
    return this.#rows.filter((p) => !p.name.split(' ').some((c) => taken.has(c)));
  }

  // -- What goes, and what else is there

  /** All that goes with these, and by which texts the same is found elsewhere. */
  async #all(given: readonly string[], digest: Digest, isRepeated = false): Promise<Going> {
    const read = <T>(fn: (r: Reader) => T): T => this.#p.store().readTx(fn);
    const others = new Set<string>();
    const theirs = new Map<string, PlaceItem>();
    const accounts = accountsIn(given);
    const runs = read((r) => runsOf(r, accounts));
    // The line of the ledger names all that went, and not the import alone.
    const isImport = (ref: string): boolean => ref.startsWith('imp_');
    const isBySource =
      accounts.length > 0 ||
      (given.length > 0 && (given.every(isImport) || (isRepeated && given.some(isImport))));
    const stay = read(askedAbout);
    const going = (some: Iterable<string>): string[] => [...new Set(some)].filter((ref) => !stay.has(ref));
    let refs = going([...given, ...filesOfRuns(this.#p.root, runs, digest)]);
    for (let size = 0; size !== refs.length;) {
      size = refs.length;
      const more = new Set(going([...refs, ...read((r) => this.#with(r, refs))]));
      for (const p of this.#given) {
        const with_ = await p.derived?.(refs);
        for (const item of with_?.items ?? []) theirs.set(item.ref, item);
        with_?.digests.forEach((d) => others.add(d));
      }
      refs = [...more, ...[...theirs.keys()].filter((x) => !more.has(x))];
    }
    const rows = read((r) => this.#mine().flatMap((p) => rowsOf(r, p, refs, digest)));
    const said = rows.flatMap((x) => (x.said === null ? [] : [{ ...x, said: x.said }]));
    // The text of a passage is a whole piece of a file or a chat, with all that has nothing to do with this.
    const passages = said.filter((x) => x.item.ref.startsWith('chk_')).map((x) => x.said);
    const sought = said
      .filter((x) => !x.item.ref.startsWith('chk_') && !x.isValue)
      .flatMap((x) => soughtIn(x.said));
    // The files that the bots begin with may repeat what a fact says.
    const facts = said.filter((x) => x.isValue).map((x) => x.said);
    // It is there to be named, also when its row has gone already or nothing was read.
    for (const id of accounts)
      theirs.set(`from:${id}`, {
        ...{ ref: `from:${id}`, kind: id === HEALTH ? 'health' : 'account', at: 0, preview: '' },
      });
    // What another place says goes with it has no other text than what it shows, unless it is read there.
    const unread = new Set(theirs.keys());
    for (const p of this.#given)
      for (const { item, text, isShort = false } of (await p.read?.(refs)) ?? []) {
        theirs.set(item.ref, item);
        unread.delete(item.ref);
        sought.push({ text, isShort });
      }
    const shown = [...unread].map((ref) => theirs.get(ref)?.preview ?? '');
    return {
      ...{ refs, items: [...rows.map((x) => x.item), ...theirs.values()], others: [...others], passages },
      ...{ runs, isBySource, facts },
      texts: [...sought.flatMap((x) => (x.isShort ? [] : [x.text])), ...shown],
      short: sought.flatMap((x) => (x.isShort ? [x.text] : [])),
    };
  }

  /**
   * `isRepeated`: it has been done before. Then the passages among the refs went with their files, and what the owner
   * ticked in those is named by itself.
   */
  async gather(given: readonly string[], { isRepeated = false } = {}): Promise<Gathered> {
    const { store, home, blobs, root } = this.#p;
    const read = <T>(fn: (r: Reader) => T): T => store().readTx(fn);
    const digest = read(digests);
    const going = await this.#all(given, digest, isRepeated);
    // A passage that the owner names goes out of its own file, and no line beside it.
    const cut = isRepeated ? [] : read((r) => passagesOf(r, home().view(r), given, digest));
    const own = { ...going, refs: [...new Set([...going.refs, ...cut.flatMap((x) => x.ref ?? [])])] };
    // What came from an account or with an import is known by where it came from. The same words elsewhere are somebody
    // else's.
    const { isBySource } = own;
    const [texts, short, passages] = isBySource ? [[], [], []] : [own.texts, own.short, own.passages];
    const facts = isBySource ? [] : own.facts;
    const [long, brief] = [true, false].map((is) =>
      cut.map((x) => x.text).filter((x) => isOwnText(x) === is && (is || isShown(x))),
    ) as [string[], string[]];
    const imports = own.refs.filter((ref) => ref.startsWith('imp_'));
    const isTakenBack = isBySource && imports.length > 0;
    // What the owner, or an import that stays, says as well is not gone with the fact.
    const still = new Set(isTakenBack ? read((r) => saidBesides(r, own.refs)) : []);
    // The files that bots begin with lose what a fact says. A passage among the refs says what else stands beside it.
    const along = read((r) => {
      const view = home().view(r);
      const rows = own.refs.filter((ref) => !ref.startsWith('chk_') && !still.has(ref));
      const files = view === null ? [] : repeatsOf(r, view, rows);
      return new Map(files.map(({ path, values, only }) => [path, { said: values, only }]));
    });
    const base = read((r) =>
      matchOf(
        r,
        own.refs.filter((ref) => !still.has(ref)),
        { said: false },
      ),
    );
    // Only a message that goes takes its teaching along. What the owner taught in a run that read there is the owner's.
    const taught = read((r) => taughtBy(r, own.refs));
    const isTaught = taught.tasks.size > 0 || taught.words.length > 0;
    // Of a chat no line is looked for in a note: with the news of an account it may hold any other words.
    const inHome = await searchHome(
      home(),
      {
        ...{ texts: [...texts, ...long], facts: own.facts, short: [...short, ...brief] },
        ...{ taught, refs: own.refs, along },
      },
      digest,
    );
    const { hits, lines } = inHome;
    const pathsInHome = [...hits, ...lines].map((x) => x.path);
    // What was made of a message stands elsewhere without the rest of it. A few words of it, such as the title "Travel",
    // are its own only where code has written of that task.
    const made = isBySource && !isTaught ? [] : [...taught.words, ...inHome.tasks];
    const few = made.filter((x) => !isOwnText(x));
    const sought = [...texts, ...facts, ...passages, ...made.filter(isOwnText)];
    const there = await this.#search(sought, {
      find: finderOf(few),
      isOf: read((r) => speaksOfTask(r, [...taught.tasks, ...inHome.ids], inHome.folders)),
    });
    const vague = [...short, ...few.filter((x) => !isFewWords(x))];
    const near = vague.length === 0 ? null : await this.#search(vague);
    const { hits: written, undo, taskRuns, copied } = await writtenBy(read, home(), own.runs, digest);
    const back = await takenBack(read, home(), imports, digest);
    const copies = await copiesOf(
      { read, blobs: blobs(), root, digest },
      {
        texts: [...copied.texts, ...back.copied.texts],
        skills: [...copied.skills, ...back.copied.skills],
      },
    );
    const { files, notOpened, closed, links } = there;
    const found = this.#withPassages(there.found, sought, pathsInHome, digest);
    const close = this.#withPassages(near?.found ?? [], vague, pathsInHome, digest);

    // A session is written again without them, and so are the files that the bots begin with, with their notes here.
    const notes = [...found, ...close].flatMap((i) => (i.place === 'chunks' ? [i.ref] : []));
    const paths = [...along.keys()];
    const more = new Map(
      hits.flatMap((h): [string, PlaceItem[]][] => {
        if (!isTakenBack) return h.needsTick && h.along.length > 0 ? [[h.path, h.along]] : [];
        // With an import only the lines go that a bot has made of such a fact.
        const others = read((r) => linesOfOthers(r, home(), h.path, digest));
        return [[h.path, h.along.filter((i) => !others.has(i.ref))]];
      }),
    );
    const inFiles = read((r) => {
      const named = [...hits, ...lines.map((l) => ({ ref: l.item.ref, path: l.path }))];
      const ticked = named.flatMap((h) => (own.refs.includes(h.ref) ? [h.path] : []));
      return [
        // Where the file says more of this than the fact does, only the lines of the fact go without a tick.
        ...paths.flatMap(
          (path) => more.get(path)?.map((i) => i.ref) ?? (isTakenBack ? [] : [homeRef(digest, path)]),
        ),
        ...notesOf(r, [...paths, ...ticked], notes),
      ];
    });
    // Too short to be known by, but this is what the sessions of its own chat were made of.
    const ownChat = near === null ? [] : read((r) => sessionsOf(r, own.refs, digest));
    const sessions = [...files, ...(near?.files ?? []).filter((f) => ownChat.includes(f.item.ref))];
    const stay = read(askedAbout);
    const refs = [
      ...new Set([
        ...own.refs,
        ...sessions.flatMap((f) => (f.session ? [f.item.ref] : [])),
        ...inFiles,
        ...[...written.map((h) => h.ref), ...taskRuns, ...back.taskRuns, ...copies].filter(
          (ref) => !stay.has(ref),
        ),
      ]),
    ];
    const all = new Set(refs);
    const later = new Set(read((r) => this.#later(r, refs, digest)).filter((ref) => !stay.has(ref)));
    const items = [...new Map(own.items.map((i) => [i.ref, i])).values()];
    const asked = new Set(given);
    /** What stays unless the owner ticks it, and what of that they are shown. */
    const rest = (rows: Searched['found'], inHome: readonly { item: PlaceItem }[]): Rest => {
      const each = [...rows, ...inHome.map((h) => ({ ...h.item, place: 'home/' }))];
      const left = [...new Map(each.map((i) => [i.ref, i])).values()].filter(
        (i) => !all.has(i.ref) && !later.has(i.ref),
      );
      // The owner is shown a message once, and not each copy that goes with it. The same of a note: its passage in the
      // index is a copy of its lines.
      const sources = left.flatMap((i) => (SOURCES.has(i.place) ? [i.ref] : []));
      const passages = left.flatMap((i) => (i.place === 'chunks' ? [i.ref] : []));
      const copies = new Set(
        read((r) => {
          const with_ = this.#withAll(r, sources);
          return [
            ...(with_.length === 0 ? [] : [...with_, ...this.#later(r, with_, digest)]),
            ...notesOf(r, pathsInHome, passages),
          ];
        }),
      );
      return { left, shown: left.filter((i) => SOURCES.has(i.place) || !copies.has(i.ref)) };
    };
    const { left, shown } = rest(
      found,
      isBySource && !isTaught ? [] : hits.flatMap((h) => (h.needsTick ? [{ item: homeItem(h) }] : [])),
    );
    const may = rest(close, lines).shown;
    const goesToo = may.length === 0 ? null : await this.#ifTicked(given, shown, own, digest);
    const mayHold = may.filter((i) => !shown.some((x) => x.ref === i.ref) && goesToo?.(i.ref) !== true);
    const goes = [...hits, ...written].filter((h) => all.has(h.ref));
    const byFact = [...more.values()].flat().filter((i) => !goes.some((h) => i.ref.startsWith(`${h.ref}:`)));
    // It is a part of a line. Unless that line goes, the notice says that it still stands there.
    const stays = cut.flatMap((x) => (x.ref === null ? [homeRef(digest, x.path)] : []));
    return {
      named: items.filter((i) => asked.has(i.ref)),
      stay: [...asked].filter((ref) => stay.has(ref)),
      going: [
        ...items.filter((i) => !asked.has(i.ref)),
        ...new Map(goes.map((h) => [h.ref, homeItem(h)])).values(),
        ...byFact,
        ...back.items,
      ],
      elsewhere: shown,
      match: {
        ...{ refs, keyDigests: base.keyDigests, valueDigests: base.valueDigests },
        // By their files: a line that a run wrote into one may be the owner's own in another.
        lines: [...new Set(goes.flatMap((h) => h.lines.map((d) => inFileOf(h, d))))],
        blocks: [...new Set(goes.flatMap((h) => h.blocks.map((d) => inFileOf(h, d))))],
        left: [...new Set([...left.map((i) => i.ref), ...stays.filter((ref) => !all.has(ref))])],
        ...{ others: own.others, mayHold: mayHold.map((i) => i.ref) },
        ...{ undo, closed: [...new Set(closed)], links },
        ...(back.from.changes.length === 0 ? {} : { imported: back.from }),
      },
      ...{ notOpened, mayHold, gitObjects: [...new Set(goes.flatMap((h) => h.versions))] },
    };
  }
  /**
   * What would go too if the owner ticked every place. A message that is ticked says more than what was named, and a line
   * that goes with it is not called one that stays.
   */
  async #ifTicked(
    given: readonly string[],
    shown: readonly PlaceItem[],
    own: Going,
    digest: Digest,
  ): Promise<((ref: string) => boolean) | null> {
    if (shown.length === 0) return null;
    const more = await this.#all([...given, ...shown.map((i) => i.ref)], digest);
    const refs = new Set(more.refs);
    const known = new Set([...own.texts, ...own.facts]);
    const [texts, facts] = [more.texts, more.facts].map((list) => list.filter((x) => !known.has(x))) as [
      string[],
      string[],
    ];
    const { hits } =
      texts.length + facts.length === 0
        ? { hits: [] }
        : await searchHome(this.#p.home(), { texts, facts, short: [] }, digest);
    const ticked = new Set(shown.map((i) => i.ref));
    const gone = new Set(
      hits.flatMap((h) => (ticked.has(h.ref) ? h.all.map((line) => `${h.ref}:${line}`) : [])),
    );
    return (ref) => refs.has(ref) || gone.has(ref);
  }

  /**
   * The rows that were found, with each passage of a file as the whole that a tick takes. Its file is looked through line
   * by line, so one where a few words only meet between two lines, and where the file shows nothing, holds none of it.
   */
  #withPassages(
    found: Searched['found'],
    sought: readonly string[],
    shown: readonly string[],
    digest: Digest,
  ): Searched['found'] {
    const ids = found.flatMap((i) => (i.place === 'chunks' ? [i.ref] : []));
    const passages = this.#p
      .store()
      .readTx((r) => new Map(passagesOf(r, this.#p.home().view(r), ids, digest).map((x) => [x.id, x])));
    const [find, long] = [finderOf(sought), finderOf(sought.filter(isOwnText))];
    return found.flatMap((i) => {
      const x = passages.get(i.ref);
      if (x === undefined || shown.includes(x.path)) return [i];
      return long(x.text) !== null || x.text.split('\n').some((line) => find(line) !== null)
        ? [{ ...i, preview: preview(x.text) }]
        : [];
    });
  }

  /** Every place that holds one of these texts, without `home/`, where the lines count. `narrow`: only in some rows. */
  async #search(texts: readonly string[], narrow?: Narrow): Promise<Searched> {
    const { store, blobs, root } = this.#p;
    const read = <T>(fn: (r: Reader) => T): T => store().readTx(fn);
    // Waits for the disk, and so lets everything else have its turn.
    const breath = (): Promise<unknown> => stat(root);
    const digest = read(digests);
    const find = finderOf(texts);
    const found: (PlaceItem & { place: string })[] = [];
    const add = (place: string, items: readonly PlaceItem[]): void =>
      void found.push(...items.map((i) => ({ ...i, place })));
    for (const p of this.#mine()) add(p.table, await searchRows(read, p, find, digest, breath, narrow));
    for (const p of this.#given)
      for (const text of new Set(texts)) add(p.name, p.clearOnly === true ? [] : await p.find(text));
    const [notOpened, closed, links]: [string[], string[], string[]] = [[], [], []];
    const files = await searchBlobs(read, blobs(), {
      ...{ find, inSessions: narrow?.find, digest },
      closed: (path, e) => {
        this.#cannot('blobs/', e);
        notOpened.push(path);
        closed.push(path);
      },
    });
    add(
      'blobs/',
      files.flatMap((f) => (f.session ? [] : [f.item])),
    );
    for (const f of FOLDERS) {
      const items = await searchFolder(root, f, find, digest, {
        closed: (path, e) => {
          this.#cannot(f.name, e);
          notOpened.push(path);
          closed.push(find(path) === null ? path : f.name);
        },
        linked: (path) => void (find(path) === null && links.push(path)),
      });
      add(f.name, items);
    }
    for (const s of sharedState(store())) {
      const hit = find(s.value);
      if (hit !== null) add('unsent', [{ ref: s.ref, kind: 'unsent', at: s.at, preview: hit }]);
    }
    return { found, files, notOpened, closed, links };
  }

  /** Rows of ours that go with these, without the events, which are found when all is known. */
  #with(r: Reader, refs: readonly string[]): string[] {
    const ids = JSON.stringify(refs);
    const facts = r.prepare('SELECT * FROM facts WHERE id IN (SELECT value FROM json_each(?))').all([ids]);
    return [
      ...this.#mine()
        .filter((p) => p.goes !== undefined && p.table !== 'events')
        .flatMap((p) => r.prepare(p.goes ?? '').all([ids]))
        .map((x) => String(x['ref'])),
      ...checkpointsWith(r, refs),
      // "I no longer live there" says it as well, and so does the same row from before an end that was taken back.
      ...[...endsOf(r, facts, refs), ...twinsOf(r, facts), ...shortOf(r, facts, refs)].map((x) =>
        String(x['id']),
      ),
      // Also the rows that another part takes out: it is told which, and does not know accounts itself.
      ...cameFrom(r, accountsIn(refs), { places: this.#rows, digest: digests(r) }),
    ];
  }
  /** These, what goes with them, and what goes with that, but nothing of `stay`. */
  #withAll(r: Reader, given: readonly string[], stay: ReadonlySet<string> = new Set()): string[] {
    let refs = [...given];
    for (let size = 0; size !== refs.length;) {
      size = refs.length;
      refs = [...new Set([...refs, ...this.#with(r, refs)])].filter((ref) => !stay.has(ref));
    }
    return refs;
  }
  /** Events and files that go with these. */
  #later(r: Reader, refs: readonly string[], digest: Digest): string[] {
    const events = this.#rows.find((p) => p.table === 'events');
    return [
      ...r
        .prepare(events?.goes ?? '')
        .all([JSON.stringify(refs)])
        .map((x) => String(x['ref'])),
      ...this.#files(r, refs, digest).map((sha) => blobRef(digest, sha)),
    ];
  }
  #files(r: Reader, refs: readonly string[], digest: Digest): string[] {
    const ofRows = this.#mine().flatMap((p) =>
      p.blobs === undefined && p.within === undefined
        ? []
        : rowsOf(r, p, refs, digest).flatMap(({ row }) => filesNamed(p, row)),
    );
    return blobsWith(r, refs, ofRows);
  }

  /** The items of these that a device may be told of. */
  async #shownTo(deviceId: string): Promise<<T extends { ref: string }>(items: readonly T[]) => T[]> {
    const { store, clock, root, home } = this.#p;
    const read = <T>(fn: (r: Reader) => T): T => store().readTx(fn);
    const digest = read(digests);
    const kept = await keptInHome(() => home().versions(), { read, deviceId, digest });
    return (items) =>
      read((r) => {
        const isShown = shownTo(r, { store: store(), root, deviceId, now: clock.now(), digest, kept });
        return items.filter((i) => isShown(i.ref));
      });
  }
  /** What a device wants to purge. It names nothing that is kept from it, by whatever way it has an id. */
  async gatherFor(refs: readonly string[], deviceId: string): Promise<Gathered> {
    const shown = await this.#shownTo(deviceId);
    if (shown(refs.map((ref) => ({ ref }))).length < refs.length)
      throw new XinuError('not_found', 'none of these is here');
    return this.gather(refs);
  }

  /** `deviceId`: who asks. What is kept from that device is not on the card either. */
  async card(refs: readonly string[], deviceId: string): Promise<PurgeCard> {
    this.#requireAll();
    const { store } = this.#p;
    const shown = await this.#shownTo(deviceId);
    const g = await this.gather(shown(refs.map((ref) => ({ ref }))).map((i) => i.ref));
    const words = store().readTx((r) => wordsShownTo(r, { deviceId }));
    const named = <T extends PlaceItem>(i: T): T & { title: string } => ({
      ...i,
      title: i.title === undefined ? nameOf(i.kind) : words(i.title),
      preview: words(i.preview),
    });
    return {
      items: [...shown(g.named), ...shown(g.going).map((i) => ({ ...i, goesWith: true as const }))].map(
        named,
      ),
      places: shown(g.elsewhere).map(named),
      clearOnly: [...WHOLE, ...this.#given.filter((p) => p.clearOnly === true).map((p) => p.name)],
      notSearched: [
        ...['binary_files', 'linked_files', 'short_values'],
        ...['sent_copies', 'sent_folder', 'provider_logs'],
        ...(refs.includes(ALL_NUMBERS) ? ['apple_health', 'silent_devices'] : []),
        ...(await this.#outOfReach()),
      ],
      notOpened: store().readTx((r) => {
        const isShown = pathShownTo(r, { deviceId });
        // Of what is kept from this device it hears the place alone.
        return [...new Set(g.notOpened.map((path) => (isShown(path) ? path : `${path.split(sep)[0]}/`)))];
      }),
      mayHold: shown(g.mayHold).map(named),
    };
  }

  async #outOfReach(): Promise<string[]> {
    const all = await Promise.all(this.#leftOut.map(async (o) => ((await o.isThere()) ? [o.name] : [])));
    return all.flat();
  }

  // -- The steps

  /** Step 1, in the caller's transaction. `resume` does the rest, and a start does when a stop came between. */
  record(
    t: Tx,
    g: Gathered,
    o: { keepOldSets?: boolean; as?: { id: string; at: number; from: PurgeEntry } } = {},
  ): string {
    const { clock, newId, states } = this.#p;
    const id = o.as?.id ?? newId('tmb');
    const old = o.as === undefined ? null : partsOf(o.as.from);
    const refs = both(g.match.refs, o.as?.from.refs);
    const others = both(g.match.others, old?.others);
    // They stand beside the tombstone, as every search reads what is in it.
    const said = o.as === undefined ? null : others;
    const kept = new Set(this.#given.flatMap((p) => p.bars?.(t, refs, id, said) ?? []));
    const match: PurgeMatch = {
      refs,
      keyDigests: both(g.match.keyDigests, old?.keyDigests),
      valueDigests: both(g.match.valueDigests, old?.valueDigests),
      lines: both(g.match.lines, old?.lines),
      blocks: both(g.match.blocks ?? [], old?.blocks),
      others: others.filter((d) => !kept.has(d)),
      ...{ left: g.match.left, mayHold: g.match.mayHold ?? [], undo: g.match.undo ?? [] },
      ...{ closed: g.match.closed ?? [], links: g.match.links ?? [] },
      ...(g.match.imported === undefined ? {} : { imported: g.match.imported }),
      exports: exportsWith(t, refs),
      ...(o.keepOldSets === true || o.as?.from.keepOldSets === true ? { keepOldSets: true } : {}),
    };
    putTombstone(t, {
      ...{ id, kind: 'item', match, reason: '', mode: 'purge', at: o.as?.at ?? clock.now() },
      gitObjects: both(g.gitObjects, o.as?.from.gitObjects),
    });
    for (const ref of match.refs) {
      if (
        !ref.startsWith('act_') ||
        t.prepare('SELECT 1 AS n FROM actions WHERE id = ?').get([ref]) === undefined
      )
        continue;
      const { state } = readAction(t, ref);
      if (state === 'proposed' || state === 'approved') states().supersede(t, ref, 'purged');
    }
    for (const fn of this.#recorded) fn(t, match.refs);
    this.#note(t, 'purge', id);
    // What the phone has read before this and sends later is refused, from this very transaction on.
    if (match.refs.includes(ALL_NUMBERS)) countOn(t, clock.now());
    // The line is in the ledger already.
    if (o.as !== undefined) this.#note(t, 'purge_ledger', id, '0');
    return id;
  }

  /** Records and begins, for the owner's route. */
  begin(t: Tx, g: Gathered, keepOldSets: boolean): string {
    if (g.named.length === 0 && g.stay.length > 0)
      throw new XinuError('conflict', 'Answer this card first. After that it can go');
    if (g.named.length === 0) throw new XinuError('not_found', 'none of these is here');
    return this.record(t, g, { keepOldSets });
  }

  /** Ends when the ledger holds the line. What follows goes on by itself. */
  async written(tombstoneId: string): Promise<void> {
    const done = this.resume();
    await Promise.race([done, this.#inLedger(tombstoneId)]);
    if (!this.#has('purge_ledger', tombstoneId))
      throw new XinuError('tool_failed', 'the purge waits until it can be written down');
  }
  readonly #waiting = new Map<string, () => void>();
  #inLedger(id: string): Promise<void> {
    return new Promise((go) => this.#waiting.set(id, go));
  }

  /** Does what is left of every purge, one after another. It never throws: what fails is tried again. */
  resume(): Promise<void> {
    const done = this.#line.then(async () => {
      for (const id of this.#open()) {
        if (this.#stopped) return;
        try {
          await this.#run(id);
          this.#report(null);
        } catch (e) {
          this.#p.log().error('purge.waits', e, { tombstone: id });
          this.#report(`A purge is not finished and is tried again: ${sentence(e)}`);
          this.#timer?.cancel();
          this.#timer = this.#p.clock.setTimer(RETRY_MS, () => void this.resume());
          return;
        } finally {
          this.#waiting.get(id)?.();
          this.#waiting.delete(id);
        }
      }
    });
    this.#line = done.catch(() => undefined);
    return done;
  }
  idle(): Promise<unknown> {
    return this.#line;
  }
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#timer?.cancel();
    await this.#line;
  }

  async #run(id: string): Promise<{ unresolved: string[] }> {
    const { store, home, clock, blobs } = this.#p;
    FAULT: await faultAt('purge_after_record');
    if (!this.#has('purge_ledger', id)) {
      const n = (await this.#p.revocations()?.append(this.#entry(id))) ?? 0;
      store().tx((t) => this.#note(t, 'purge_ledger', id, String(n)));
    }
    this.#waiting.get(id)?.();
    FAULT: await faultAt('purge_after_ledger');
    if (!this.#has('purge_rows', id)) {
      this.#requireAll();
      await this.#removeAll(id);
    }
    FAULT: await faultAt('purge_after_rows');
    const { match, objects } = this.#read(id);
    const digest = store().readTx(digests);
    const { refs, lines, blocks = [], undo = [], imported = { changes: [], given: [] } } = match;
    const inHome =
      objects.length + undo.length + imported.changes.length > 0 ||
      refs.some((x) => /^(?:home|path):/.test(x));
    if (!this.#has('purge_history', id)) {
      const noted = (t: Tx): void => this.#note(t, 'purge_history', id);
      const isThere = inHome && store().readTx((r) => home().view(r)) !== null;
      if (isThere) {
        // What is in force changes as every change does, by its checks and with its event; then the history follows.
        const files = store().readTx((r) => {
          const { unitOf } = undoneBy(r, home(), undo);
          const view = home().view(r);
          const bots = view === null ? [] : botsWithout(view, { refs, lines, digest });
          const back = filesWithout(r, home(), imported, digest);
          const others = [
            ...filesUndone(r, home(), undo),
            ...bots.filter((f) => unitOf(f.path) === undefined),
          ];
          return [...back, ...others.filter((f) => !back.some((b) => b.path === f.path))];
        });
        if (files.length > 0) await home().commit({ verb: 'forget', files, actor: PURGE, origin: 'owner' });
      }
      FAULT: await faultAt('purge_after_undo');
      if (isThere) {
        const { unitOf, without } = store().readTx((r) => ({
          ...undoneBy(r, home(), undo),
          without: saysWithout(r, home(), imported, digest),
        }));
        const says = (path: string, text: string): string | null | undefined =>
          unitOf(path)?.says(path, text);
        await removeFromHome(home(), { refs, objects, lines, blocks, digest, says, without }, (t, r) => {
          const put = t.prepare(
            'INSERT INTO commit_map (old_commit, new_commit, tombstone_id, created_at) VALUES (?, ?, ?, ?)',
          );
          for (const c of r.map) put.run([c.oldCommit, c.newCommit, id, clock.now()]);
          noted(t);
        });
      } else store().tx(noted);
    }
    FAULT: await faultAt('purge_after_history');
    const unresolved = this.#unresolved(match.refs);
    if (this.#has('purge_done', id)) return { unresolved };
    store().tx((t) => {
      // A vector whose row is gone says as much as the row did.
      t.prepare(
        'DELETE FROM vectors WHERE item NOT IN (SELECT id FROM facts) AND item NOT IN (SELECT id FROM chunks)',
      ).run();
      for (const fn of this.#after) fn(t);
    });
    // A stop may have come between the rows and their files.
    blobs().dropOrphans();
    store().compact();
    FAULT: await faultAt('purge_after_compact');
    const [left, few] = [match.left, match.mayHold ?? []].map((refs) => this.#stillThere(refs));
    // What could not be opened and has gone all the same holds nothing, and its name is not kept either.
    const closed = (match.closed ?? []).filter((path) => this.#isThere(path));
    const older = this.#olderSets();
    store().tx((t) => {
      this.#setMatch(t, id, { closed });
      const zone = ownerZone(t);
      putNotice(t, {
        code: 'purge_done',
        text: said(
          { ...match, closed },
          {
            ...{ left: left ?? [], few: few ?? [], unresolved },
            exports: (match.exports ?? []).map((at) => dayInWords(at, zone)),
            older: older === null ? null : { ...older, day: dayInWords(older.deleteBy, zone) },
          },
        ),
      });
      this.#note(t, 'purge_done', id);
    });
    return { unresolved };
  }

  /** For the last card alone: when nobody can tell, the purge ends all the same and the card names none. */
  #olderSets(): { count: number; deleteBy: number } | null {
    try {
      const sets = this.#p.olderSets();
      if (sets === null || sets.count === 0 || sets.deleteBy === null) return null;
      return { count: sets.count, deleteBy: sets.deleteBy };
    } catch (e) {
      this.#p.log().error('purge.older_sets', e);
      return null;
    }
  }

  /** Step 3 and the files of step 4: the places of others first, then all of ours in one transaction. */
  async #removeAll(id: string): Promise<void> {
    const { store, blobs, engine, root, clock } = this.#p;
    const { match } = this.#read(id);
    const active = store().readTx((r) =>
      r
        .prepare(
          `SELECT id FROM runs WHERE state IN ('queued', 'running', 'needs_owner')
             AND (thread_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))`,
        )
        .all([
          JSON.stringify(conversations(r, match.refs).map((c) => c.threadId)),
          JSON.stringify(runsOf(r, accountsIn(match.refs))),
        ]),
    );
    for (const run of active) engine()?.cancel(String(run['id']), 'purge');
    for (const p of this.#given) await p.remove(match.refs, id, [...match.others, ...asDigests(match)]);
    const digest = store().readTx(digests);
    const closed = new Set(match.closed);
    const known = new Set([...closed, ...(match.links ?? [])]);
    for (const f of FOLDERS)
      await removeFiles(root, f, match.refs, digest, {
        closed: (path, e) => {
          this.#cannot(f.name, e);
          closed.add(known.has(path) ? path : f.name);
        },
        // At once: when a stop comes in between, its name here is gone and nobody finds it again.
        linked: (path) => this.#noteOutside(id, known.has(path) ? path : f.name),
      });
    FAULT: await faultAt('purge_after_places');
    store().tx((t) => {
      // What has come to it since the tombstone was written.
      const stay = askedAbout(t);
      const refs = this.#withAll(
        t,
        match.refs.filter((ref) => !stay.has(ref)),
        stay,
      );
      this.#setMatch(t, id, { refs, closed: [...closed].sort() });
      const files = new Set([
        ...refs.filter((x) => x.startsWith('blob:')),
        ...this.#files(t, refs, digest).map((sha) => blobRef(digest, sha)),
      ]);
      // Of a chat in which some of this was said nothing tells any more which conversation it was to answer.
      const talks = [
        ...conversations(t, refs).map((c) => c.threadId),
        ...refs.flatMap((ref) => (ref.startsWith('title:') ? [ref.slice('title:'.length)] : [])),
      ];
      const about = { tombstoneId: id, now: clock.now(), digest };
      letGoOfReads(t, [...refs, ...conversations(t, refs).map((c) => c.threadId)]);
      for (const p of this.#mine()) if (p.table !== 'events') removeRows(t, p, { ...about, refs });
      removeBlobs(t, blobs(), (sha) => files.has(blobRef(digest, sha)), {
        ...{ tombstoneId: id, log: this.#p.log() },
      });
      // The last ones, as each change before may have written one more.
      const events = this.#rows.filter((p) => p.table === 'events');
      const older = this.#withoutWords(t, refs);
      const seqs = [
        ...older,
        ...[...new Set([...refs, ...this.#later(t, refs, digest)])].filter(
          (x) => x.startsWith('evt:') && !stay.has(x) && !older.includes(x),
        ),
      ];
      for (const p of events) removeRows(t, p, { ...about, refs: seqs });
      this.#withoutTarget(t, refs);
      letGoOfThreads(t, accountsIn(refs));
      letGoOfReplies(t, accountsIn(refs));
      endReplies(t, talks);
      letGoOfInvitations(t, accountsIn(refs));
      letGoOfPeople(t, accountsIn(refs));
      letGoOfTries(t, accountsIn(refs));
      letGoOfGroups(t, accountsIn(refs), clock.now());
      endLeavesForPurge(t, accountsIn(refs), clock.now());
      clearState(t, refs);
      const proof = this.#p.revocations()?.proof(id);
      t.append({
        type: 'purge.applied',
        payload: {
          ...{ n: this.#number(t, id), tombstoneId: id, refs },
          seqs: seqs.map((x) => Number(x.slice('evt:'.length))).sort((a, b) => a - b),
          ...(proof === undefined ? {} : { proof }),
        },
      });
      this.#p.others.told(t, { tombstoneId: id, things: refs.length });
      this.#note(t, 'purge_rows', id);
      FAULT: fault('purge_before_rows_commit');
    });
  }

  /** A purge that a missing part has not seen would say that all is gone. So it waits for a start with every part. */
  #requireAll(): void {
    const [name] = this.#p.without();
    if (name !== undefined)
      throw new XinuError('unsupported', `Not available now: ${name} is off, and it may keep some of this`);
  }

  /** The path is not logged: its name can hold the words. */
  #cannot(place: string, e: unknown): void {
    this.#p.log().info('purge.closed', { place, code: String((e as NodeJS.ErrnoException).code) });
  }
  #noteOutside(id: string, path: string): void {
    const { outside = [] } = this.#read(id).match;
    if (outside.includes(path)) return;
    this.#p.store().tx((t) => this.#setMatch(t, id, { outside: [...outside, path].sort() }));
  }
  #setMatch(t: Tx, id: string, more: Partial<PurgeMatch>): void {
    t.prepare('UPDATE tombstones SET match = json_patch(match, ?) WHERE id = ?').run([
      JSON.stringify(more),
      id,
    ]);
  }

  /** The events in which cards that stay have named an account until now, or said a fact that is gone. */
  #withoutWords(t: Tx, refs: readonly string[]): string[] {
    const accounts = accountsIn(refs);
    const head = Number(t.prepare('SELECT max(seq) AS n FROM events').get()?.['n'] ?? 0);
    const cards = [
      ...(accounts.length === 0 ? [] : this.#unnamed.flatMap((fn) => fn(t, accounts))),
      ...withoutKnown(t, refs),
    ];
    if (cards.length === 0) return [];
    return t
      .prepare(
        `SELECT seq FROM events WHERE seq <= ? AND payload ->> '$.card.id' IN (SELECT value FROM json_each(?))`,
      )
      .all([head, JSON.stringify(cards)])
      .map((e) => `evt:${String(e['seq'])}`);
  }
  /** Cards of other actions say where one went that goes (S4). */
  #withoutTarget(t: Tx, refs: readonly string[]): void {
    const gone = new Set(refs);
    const cards = t
      .prepare(
        `SELECT c.id, c.body FROM cards c WHERE EXISTS (SELECT 1 FROM json_each(c.body, '$.earlier') e
           WHERE ${COPY_OF("e.value ->> 'id'")} IN (SELECT value FROM json_each(?)))`,
      )
      .all([JSON.stringify(refs)]);
    for (const c of cards) {
      const body = JSON.parse(String(c['body'])) as JsonObject & { earlier: { id: string; to?: string }[] };
      const isGone = (id: string): boolean => gone.has(id.split(':')[0] ?? id);
      if (!body.earlier.some((e) => isGone(e.id) && e.to !== undefined)) continue;
      const earlier = body.earlier.map((e) =>
        isGone(e.id) ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'to')) : e,
      );
      t.updateCard(String(c['id']), { body: { ...body, earlier } as never });
    }
  }

  // -- What stands in the tombstone

  #read(id: string): { match: PurgeMatch; objects: string[]; at: number } {
    const row = this.#p
      .store()
      .readTx((r) =>
        r.prepare('SELECT match, git_objects, created_at FROM tombstones WHERE id = ?').get([id]),
      );
    if (row === undefined) throw new XinuError('not_found', 'no such purge');
    const { item, ...match } = JSON.parse(String(row['match'])) as PurgeMatch & { item?: string };
    return {
      match: item === undefined ? match : { ...NOTHING, refs: [item] },
      objects: JSON.parse(String(row['git_objects'] ?? '[]')) as string[],
      at: Number(row['created_at']),
    };
  }
  #entry(id: string): PurgeEntry {
    const { match, objects, at } = this.#read(id);
    const barred = this.#p.store().readTx((r) => this.#given.flatMap((p) => p.barred?.(r, id) ?? []));
    return {
      ...{ v: 1, kind: 'purge', tombstoneId: id, at, refs: match.refs },
      ...{ digests: [...asDigests(match), ...match.others, ...barred], gitObjects: objects },
      keepOldSets: match.keepOldSets === true,
    };
  }
  #number(r: Reader, id: string): number {
    return Number(
      r.prepare("SELECT after FROM memory_audit WHERE op = 'purge_ledger' AND target = ?").get([id])?.[
        'after'
      ],
    );
  }
  #open(): string[] {
    return this.#p.store().readTx(openPurges);
  }
  #has(op: string, id: string): boolean {
    return this.#p.store().readTx((r) => noted(r, op, id));
  }
  #note(t: Tx, op: string, target: string, after?: string): void {
    note(t, { op, target, origin: 'owner', ...(after === undefined ? {} : { after }) }, this.#p.clock.now());
  }
  #report(why: string | null): void {
    const state = why === null ? 'ok' : 'degraded';
    if (!this.#health.is('purge', state))
      this.#p.store().tx((t) => this.#health.report(t, 'purge', state, why ?? undefined));
  }
  /** Sends whose outcome nobody knows: with the text gone only the owner can say what came of them. */
  #unresolved(refs: readonly string[]): string[] {
    return this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT id FROM actions WHERE state IN ('dispatched', 'unconfirmed')
             AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        )
        .all([JSON.stringify(refs)])
        .map((x) => String(x['id'])),
    );
  }
  /** Of the places that the owner left as they are, those that still have a row. */
  #stillThere(left: readonly string[]): string[] {
    const digest = this.#p.store().readTx(digests);
    const rows = this.#p
      .store()
      .readTx((r) => this.#mine().flatMap((p) => rowsOf(r, p, left, digest).map((x) => x.item.ref)));
    const seen = new Set(rows);
    const byRow = (ref: string): boolean => this.#mine().some((p) => ref.startsWith(p.ids));
    return left.filter((ref) => seen.has(ref) || !byRow(ref));
  }

  #isThere(path: string): boolean {
    try {
      lstatSync(join(this.#p.root, path));
      return true;
    } catch (e) {
      return !isAway(e);
    }
  }

  // -- The ledger

  entries(): (PurgeEntry | ForgetEntry)[] {
    const rows = this.#p.store().readTx((r) =>
      r
        .prepare(
          // A late catch took words out of a message that stays, so it names no row that an older copy could lose.
          "SELECT id, mode, match, reason, created_at FROM tombstones WHERE kind <> 'vault_value' ORDER BY created_at, id",
        )
        .all(),
    );
    return rows.map((x) => {
      const [tombstoneId, at] = [String(x['id']), Number(x['created_at'])];
      if (x['mode'] === 'purge') return this.#entry(tombstoneId);
      const { refs } = JSON.parse(String(x['match'])) as Match;
      const notMe = x['reason'] === NOT_ME ? { notMe: true as const } : {};
      return { v: 1, kind: 'forget', tombstoneId, at, refs, ...notMe };
    });
  }

  async reapply(
    e: MemoryLedgerEntry | { refs: string[] },
  ): Promise<{ tombstoneId: string; remaining: string[]; unresolved: string[] }> {
    if ('kind' in e && e.kind === 'service_delete') {
      for (const p of this.#given) await p.dropDeleted?.(e);
      return { tombstoneId: e.id, remaining: [], unresolved: [] };
    }
    if ('kind' in e && e.kind !== 'purge') {
      if (this.#forgets === null) throw new XinuError('unsupported', 'nobody here can forget');
      return { tombstoneId: await this.#forgets(e), remaining: [], unresolved: [] };
    }
    const from = 'kind' in e ? e : undefined;
    // A late catch took words out of a message that stays. It names nothing that an older copy could give back.
    if (from !== undefined && namesNothing(from))
      return { tombstoneId: from.tombstoneId, remaining: [], unresolved: [] };
    const there =
      from !== undefined &&
      this.#p
        .store()
        .readTx((r) => r.prepare('SELECT 1 AS n FROM tombstones WHERE id = ?').get([from.tombstoneId])) !==
        undefined;
    const g = there ? null : await this.gather(e.refs, { isRepeated: true });
    const id =
      g === null
        ? (from?.tombstoneId ?? '')
        : this.#p
            .store()
            .tx((t) =>
              this.record(
                t,
                g,
                from === undefined ? {} : { as: { id: from.tombstoneId, at: from.at, from } },
              ),
            );
    await this.#run(id);
    const { match } = this.#read(id);
    return {
      tombstoneId: id,
      remaining: [
        ...match.left.filter((ref) => /^(?:home|path|file|blob):/.test(ref)),
        ...[...(match.closed ?? []), ...(match.outside ?? [])],
      ],
      unresolved: this.#unresolved(match.refs),
    };
  }
}

const namesNothing = (e: PurgeEntry): boolean =>
  e.refs.length === 0 && e.digests.length === 0 && e.gitObjects.length === 0;

/** Those of the named chunks that were read from these files. */
const notesOf = (r: Reader, paths: readonly string[], ids: readonly string[]): string[] =>
  r
    .prepare(
      `SELECT id FROM chunks WHERE kind IN ('note', 'journal') AND path IN (SELECT value FROM json_each(?))
         AND id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(paths), JSON.stringify(ids)])
    .map((x) => String(x['id']));
/** The files of the sessions of the chats that these refs stand in. */
const sessionsOf = (r: Reader, refs: readonly string[], digest: Digest): string[] =>
  r
    .prepare(
      `SELECT prefix_blob AS a, observation_blob AS b FROM sessions
       WHERE thread_id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(conversations(r, refs).map((c) => c.threadId))])
    .flatMap((x) => [x['a'], x['b']])
    .flatMap((sha) => (typeof sha === 'string' ? [blobRef(digest, sha)] : []));
const both = (a: readonly string[], b: readonly string[] = []): string[] => [...new Set([...a, ...b])];

/** The digests of memory itself, as the ledger has them beside those of other places. */
const asDigests = (m: PurgeMatch): string[] => [
  ...m.keyDigests.map((d) => `key:${d}`),
  ...m.valueDigests.map((d) => `value:${d}`),
  ...m.lines.map((d) => `line:${d}`),
  ...(m.blocks ?? []).map((d) => `block:${d}`),
];
function partsOf(
  e: PurgeEntry,
): Pick<PurgeMatch, 'keyDigests' | 'valueDigests' | 'lines' | 'blocks' | 'others'> {
  const of = (kind: string): string[] =>
    e.digests.flatMap((d) => (d.startsWith(`${kind}:`) ? [d.slice(kind.length + 1)] : []));
  return {
    ...{ keyDigests: of('key'), valueDigests: of('value'), lines: of('line'), blocks: of('block') },
    others: e.digests.filter((d) => !/^(?:key|value|line|block):[0-9a-f.]+$/.test(d)),
  };
}

/** The card at the end. It says what a purge cannot reach, and never that all is gone (S2). */
function said(
  match: PurgeMatch,
  o: {
    left: readonly string[];
    few: readonly string[];
    unresolved: readonly string[];
    exports: readonly string[];
    older: { count: number; day: string } | null;
  },
): string {
  const { left, few, unresolved, exports, older } = o;
  const { closed = [], outside = [] } = match;
  const rest = [
    ...(left.length === 0 ? [] : ['The same words still stand in the places that you left as they are.']),
    ...(closed.length === 0
      ? []
      : [`These could not be opened or changed, and may still hold it: ${some(closed)}.`]),
    ...(outside.length === 0
      ? []
      : [`These files have another name outside of Xinu Bot's folders and stay there: ${some(outside)}.`]),
    ...(match.keepOldSets === true ? ['You kept the older backups, and they still hold it.'] : []),
  ];
  const maybe =
    few.length === 0
      ? []
      : [
          `Some of its words still stand in ${count(few.length, 'other place')}. That may be something else, so nothing was taken there.`,
        ];
  const first =
    rest.length > 0
      ? 'Purged, but not all of it is gone from this Mac.'
      : maybe.length > 0
        ? 'Purged from this Mac where it was sure to be the same.'
        : 'Purged from this Mac.';
  const open =
    unresolved.length === 0
      ? []
      : [
          `Nobody knows whether ${count(unresolved.length, 'message')} went out: ${unresolved.slice(0, SHOWN).join(', ')}. With the text gone, only you can say.`,
        ];
  const copies = 'Copies that were sent, and what providers keep, stay where they are.';
  // Nobody here has a hold on a file that the owner has taken along (E8).
  const taken = exports.map((day) => `An export of ${day} may still have this.`);
  // Kept ones are named above. The others go by themselves (ME-11).
  const sets =
    older === null || match.keepOldSets === true
      ? []
      : [
          older.count === 1
            ? `1 older backup waits to be deleted, for this purge or an earlier one, and may still hold it. It goes once a newer backup is made and checked, not before ${older.day}.`
            : `In all, ${count(older.count, 'older backup')} wait to be deleted, for this purge or an earlier one, and may still hold it. They go once a newer backup is made and checked, the first of them not before ${older.day}.`,
        ];
  return [first, ...rest, ...maybe, ...open, ...sets, ...taken, copies].join(' ');
}
const some = (paths: readonly string[]): string =>
  paths.slice(0, SHOWN).map(visible).join(', ') +
  (paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : '');
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
