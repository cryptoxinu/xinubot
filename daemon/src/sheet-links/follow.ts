import type { Labels, NoticeAction, NoticeCard } from '@xinu/proto';
import type { NamedReaders } from '../connections/files/types.ts';
import { plain } from '../connections/identity.ts';
import type { OneCell } from '../documents/edits.ts';
import type { FolderPlace, Looked } from '../documents/files.ts';
import type { WholeArgs, WholeTable } from '../documents/query/whole.ts';
import type { Workbooks } from '../documents/reader.ts';
import { parsePlace } from '../documents/refs.ts';
import type { TableRef } from '../documents/types.ts';
import { noteBehind } from '../engine/behind.ts';
import { faultAt } from '../engine/fault.ts';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { dropSettings } from '../policy/setting-rows.ts';
import { MOST_READERS, sheetKey } from '../policy/sheet-items.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { MOST_ROWS } from '../trackers/fill.ts';
import { findCollection } from '../trackers/rows.ts';
import type { SheetWriter } from '../trackers/sheet.ts';
import type { Collection } from '../trackers/types.ts';
import { putBack } from './base.ts';
import {
  type Counts,
  type LastStep,
  type Link,
  type OnlineSheet,
  type SheetPlace,
  type TableAt,
  type Why,
  type Wrote,
  dropLink,
  fileOf,
  isOnline,
  isSamePlace,
  linkOf,
  linksIn,
  nameOf,
  putLink,
} from './link.ts';
import { GONE, dropGone, removeGone, tellGone } from './gone.ts';
import { beginNow, marksOf, wantTold } from './marks.ts';
import { isOpen, openOf, resolve, tell } from './notices.ts';
import type { OnlineSheets, Opened } from './online.ts';
import { type Out, type Stay, cellsFor, differencesOf, digestOfOuts, isTold } from './out.ts';
import { endReaders, linksWith, orphansIn, readersOf } from './readers.ts';
import { digestOf, reviewOf, wouldOf } from './review.ts';
import { runsOfVersion } from './runs.ts';
import { clearSent, doneIn, dropSent, hasEdit, noteSent, takeSent } from './sent.ts';
import { type Starts, isFollowed } from './starts.ts';
import { STAYS, isStanding, tellStays } from './stays.ts';
import { type Stepped, step } from './step.ts';
import type { SheetWrites, Written } from './writer.ts';

/** The notice that a tracker follows a sheet now, with an Undo of that. */
export const FOLLOWS = 'sheet_follows';
/** The notice after a step that replaced something, or that the owner asked for, with an Undo of the step. */
export const STEPPED = 'sheet_step';
/** The card of a sheet that is not followed for now, with what the owner can do. */
export const HELD = 'sheet_held';
/** The card of what others may have written in a sheet online while they could open it. Only a yes to it takes that in. */
export const REVIEW = 'sheet_review';

/** A file that was written so shortly ago may be in the middle of it. */
const SETTLES_MS = 5_000;
/** The first looks at a file that is not there, or that is being written, say nothing. */
const LOOKS = 2;
const MOST_FILLS = 50;

/** What a list out of a file leaves behind for a link. */
export interface FilledFrom {
  space: string;
  collection: string;
  /** Null: it cannot be followed, as somebody else can open it. */
  place: SheetPlace | null;
  /** People with an address can open it beside the owner, so it is followed only once they are signed for. */
  isShared?: boolean;
  /** The table as it was asked for, and as it was found. */
  asked: TableRef | undefined;
  found: string;
  columns: Record<string, string>;
  /** Null when it changed nothing. */
  change: string | null;
  tag: string;
}
export interface SheetLinks {
  /** After a list came in from a file in a folder of the owner, or online. True: the tracker can be made to follow it. */
  remember(t: Tx, w: FilledFrom): boolean;
  /** Whether others can open a sheet online, and whether each of them has an address. `others` also where nobody can say it. */
  who(space: string, at: OnlineSheet, signal: AbortSignal): Promise<'only_owner' | 'named' | 'others'>;
  /** The sheet online that this tracker does not follow only because others can open it. */
  shared(r: Reader, space: string, collection: string): OnlineSheet | null;
  /** Who they are now, as the service has it. */
  readers(space: string, at: OnlineSheet, signal: AbortSignal): Promise<NamedReaders>;
  /** Asks the owner to sign for these people. The tracker follows the sheet from then on, and not before. */
  ask(t: Tx, w: Following & { threadId: string; bot: string; people: readonly string[] }): { says: string };
  /** The owner has asked for it. Throws `invalid_argument` when no list came in from such a file. */
  follow(t: Tx, w: Following): { says: string };
  /** The same from the button under a `fill`. */
  followFill(t: Tx, cardId: string, deviceId: string): void;
  /** The rows stay as they are. False: it followed nothing. */
  stop(t: Tx, w: { space: string; collection: string }): boolean;
  /** The sheet that the last list came from, or that it follows. */
  sheetOf(r: Reader, space: string, collection: string): { name: string; isOnline: boolean } | null;
  /** What a bot is told of it. Null: the tracker follows nothing. */
  of(r: Reader, space: string, collection: string): Followed | null;
}
/** `goes`: whether what is changed in the tracker goes into the sheet, too. Left out, that stays as it was. */
export interface Following {
  space: string;
  collection: string;
  threadId?: string;
  by: string;
  goes?: Link['goes'];
  /** Of a sheet that others could open: nobody else can now, or the owner has just signed for those who can. */
  now?: 'shut' | 'signed';
}
export interface Followed {
  file: string;
  state: 'on' | 'held';
  why?: string;
  /** Only where the tracker writes into the sheet. */
  goes?: 'both';
  /** The last edit of the sheet, by which it can be taken back, or that nothing could be written. */
  wrote?: { at: number; cells: number; left: number; editId?: string; why?: string };
}

/** `real`: where the file is. `facts`: a step is due for these. `until`: it was written this moment, so not before then. */
export interface News {
  real?: string;
  facts?: string;
  until?: number;
}

type Books = Pick<Workbooks, 'look' | 'rowsAt' | 'rowsOnline'>;
export interface FollowerParts {
  store: () => Store;
  clock: Clock;
  /** Null while the part that reads files is off. */
  workbooks: () => Promise<Books | null>;
  writer: () => SheetWriter;
  starts: () => Pick<Starts, 'begin' | 'end' | 'why'>;
  online: OnlineSheets;
  writes: Pick<SheetWrites, 'write'>;
  policy: () => Pick<PolicyChanges, 'stageFor'>;
  log: (error: unknown) => void;
}
/** What a version of a sheet is written from. `file`: where it lies on this Mac. */
interface Version {
  file?: { real: string; writtenAt: number };
  seen: string;
  tag: string;
  table: WholeTable;
  labels: Labels;
  isShared: boolean;
}

const WHY: Readonly<Record<Why, string>> = {
  gone: 'the file is not there any more, or its folder is closed',
  unreadable: 'the file cannot be read',
  outside: 'the file is one from outside now, as from a mail or the web',
  shape: 'the sheet is another one now',
  undone: 'its last step was undone',
  shared: 'somebody else can open the sheet, or nobody can say who can',
  review: 'what came while somebody else could open the sheet waits for your yes',
  account: 'its account has to be signed in again',
  failed: 'its last step failed three times in a row',
};
/** So often one after the other a step may fail for the same reason before the owner hears of it. */
const MOST_FAILS = 3;
/** Of a sheet online that is held. */
const NOT_READ = 'It is not read again until you press “Go on”.';
const whyOf = ({ file }: Link, why: Why): string =>
  why === 'gone' && isOnline(file) ? 'the sheet is not there any more, or its account is gone' : WHY[why];
/** Held without a reason of the file: what it had is in the vault, and it waits for the version without that. */
const STILL_HAS = 'something in the sheet is in the vault now, and it waits until that is out of the sheet';
/** What the card of a list says from the end of its link until that goes on. */
const STOPPED =
  ' It does not follow its sheet any more: something in the sheet is in your vault now. Take it out of the sheet, then press "Keep in step".';
const OVER = ' It does not follow its sheet any more.';
/** Whether it is known where the sheet of a link that has ended is. */
const canGoOn = (l: Link): boolean => fileOf(l) !== '';
/** The owner wants it to go on, and the version that was dealt with last still has what went into the vault. */
const isWaiting = (l: Link): boolean => l.state === 'held' && l.why === null;
/** Nothing more is said of a file that is not there: the owner knows it, or is to save another version anyway. */
const isMissed = (l: Link): boolean => isWaiting(l) || (l.state === 'held' && l.why === 'gone');
/**
 * A sheet online of which nothing is asked before the owner lets it go on (R-629). How its account stands is known here, so
 * one that waits for a sign-in goes on by itself.
 */
const rests = (l: Link): boolean =>
  isOnline(l.file) && l.state === 'held' && l.why !== null && l.why !== 'account' && l.why !== 'failed';
/** What others may have written stays that until the owner has seen it, whatever ends or begins meanwhile. */
const unseen = ({ agreed }: Pick<Link, 'agreed'>): string | null => (agreed === null ? null : '');
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

type Facts = Exclude<Looked, string>;
const factsOf = ({ size, writtenAt }: Facts): string => `${size}:${writtenAt}`;
const isYoung = ({ writtenAt }: Facts, now: number): boolean =>
  now >= writtenAt && now - writtenAt < SETTLES_MS;

const dropOrphans = (t: Tx): void => dropSettings(t, orphansIn(t));
/** Links that have ended, of which the owner has yet to hear or that nothing can go on from. */
const untold = (r: Reader): Link[] => linksIn(r, 'ended').filter((l) => l.why !== null || !canGoOn(l));

/** Where the table of a fill is found again when lines were added to it. */
function tableAt(asked: TableRef | undefined, found: string): TableAt {
  if (typeof asked === 'object') {
    // The owner's range goes on as far as the sheet does.
    const range = asked.range.replaceAll('$', '').replace(/^([A-Za-z]+\d+:[A-Za-z]+)\d+$/, '$11048576');
    return { ref: { ...asked, range } };
  }
  const place = parsePlace(found);
  return place === null ? { ref: found } : { sheet: place.sheet };
}

const askOf = ({ table, columns }: Link): WholeArgs => ({
  most: MOST_ROWS,
  ...('ref' in table
    ? { table: table.ref }
    : { like: { sheet: table.sheet, columns: Object.keys(columns) } }),
});
const noSource = (): XinuError =>
  new XinuError(
    'invalid_argument',
    'no list came into this tracker from a file that can be followed. Fill it first from the sheet, which has to be a file of the owner in a folder that they opened. One from a mail, the web or Downloads, and one that was sent here, cannot be followed: ask them to put it into such a folder. A sheet online is followed while nobody else can open it, or only people whom the owner signs for, each by their address: no group, no company and nobody by a link',
    { field: 'source' },
  );
/** Somebody else can open it, and each of them can be signed for. */
const isNamed = (who: NamedReaders): who is { people: string[] } =>
  typeof who !== 'string' && who.people.length > 0 && who.people.length <= MOST_READERS;
/** What a tracker has to bring into its sheet. `old`: what stays, and the owner has yet to hear of some of it. */
interface Due {
  link: Link;
  threadId: string;
  c: Collection;
  outs: Out[];
  old: Out[];
  digest: string;
  /** The same was tried in this version of the sheet, so nothing goes out: it is about `old` alone. */
  isTried: boolean;
}
function writingOf({ goes, wrote }: Link): Pick<Followed, 'goes' | 'wrote'> {
  if (goes !== 'both') return {};
  if (wrote === null) return { goes };
  const { at, cells, left, editId, why } = wrote;
  return {
    goes,
    wrote: {
      ...{ at, cells, left },
      ...(editId === undefined ? {} : { editId }),
      ...(why === undefined ? {} : { why: 'nothing could be written into the sheet' }),
    },
  };
}
const textOfCard = (r: Reader, id: string): unknown =>
  r.prepare("SELECT body ->> 'text' AS text FROM cards WHERE id = ?").get([id])?.['text'];
/** Thrown to take back what was done only to see what it would do. */
const ONLY_SEEN = new Error('it was only looked at');

/** Keeps trackers in step with the sheets that the owner told them to follow (L94). No model is asked for any of it. */
export class Follower implements SheetLinks {
  readonly #p: FollowerParts;
  /** How often a file was missing, or being written, one look after the other. */
  readonly #odd = new Map<string, number>();
  /** When the owner last said that a link is to go on. */
  readonly #said = new Map<string, number>();
  /** Why the last steps of a link have failed, and how many of them. */
  readonly #fails = new Map<string, { why: string; n: number }>();
  constructor(p: FollowerParts) {
    this.#p = p;
  }

  remember(t: Tx, w: FilledFrom): boolean {
    const at = { space: w.space, collection: w.collection };
    const there = linkOf(t, at.space, at.collection);
    // It follows a sheet already. What a list out of any file wrote is a change of the tracker like others.
    if (there !== null && (there.state === 'on' || there.state === 'held')) return false;
    if (w.place === null) {
      // "Keep it in step" would mean the list of now, and not an older one from somewhere else.
      if (there?.state === 'known') dropLink(t, at);
      return false;
    }
    const isSame = there !== null && isSamePlace(there.file, w.place);
    const fills = [...(isSame ? there.fills : []), ...(w.change === null ? [] : [w.change])];
    if (there?.state === 'ended') resolve(t, there.cardId);
    dropLink(t, at);
    this.#put(t, {
      ...{ ...at, state: 'known', why: w.isShared === true ? 'shared' : null, next: 'first' },
      ...{ file: w.place, columns: w.columns, tag: w.tag },
      ...{ table: tableAt(w.asked, w.found), fills: fills.slice(-MOST_FILLS), seen: null, last: null },
      ...{ threadId: null, cardId: null, askedBy: null, agreed: isSame ? unseen(there) : null },
      ...{ goes: 'in', wrote: null },
    });
    return true;
  }
  async who(...at: Parameters<SheetLinks['who']>): ReturnType<SheetLinks['who']> {
    if (await this.#p.online.isShut(...at)) return 'only_owner';
    return isNamed(await this.#p.online.named(...at)) ? 'named' : 'others';
  }
  shared(r: Reader, space: string, collection: string): OnlineSheet | null {
    const link = linkOf(r, space, collection);
    const isIt = link?.why === 'shared' && (link.state === 'known' || link.state === 'held');
    return isIt && isOnline(link.file) ? link.file : null;
  }
  readers(...at: Parameters<SheetLinks['readers']>): Promise<NamedReaders> {
    return this.#p.online.named(...at);
  }

  ask(t: Tx, w: Parameters<SheetLinks['ask']>[1]): { says: string } {
    const link = linkOf(t, w.space, w.collection);
    const { threadId, by, bot } = w;
    const people = [...w.people];
    if (link === null || !isOnline(link.file) || !isNamed({ people })) throw noSource();
    const signed = readersOf(t, link.file);
    if (signed !== null && people.every((x) => signed.includes(x)))
      return this.follow(t, { ...w, now: 'signed' });
    this.#put(t, { ...link, threadId, askedBy: by });
    const [name, file] = [nameOf(w.collection), fileOf(link)];
    const item = { kind: 'thing_setting', key: sheetKey(link.file), value: people };
    const reason = `${name} follows a sheet that you share`;
    const labels = {
      spaces: [w.space],
      private: true,
      untrusted: false,
      privateSources: [link.file.account],
    };
    this.#p.policy().stageFor(t, [item], { threadId, runId: by, bot, by: bot, reason }, labels);
    return {
      says: `${name} does not follow ${file} yet, as others can open it too: ${people.join(', ')}. It begins once the owner has signed for them on the card.`,
    };
  }
  /** The owner has signed for the people of the sheet with this key. */
  signed(t: Tx, key: string): void {
    for (const link of linksWith(t, key)) {
      if (link.why !== 'shared') continue;
      const { space, collection, threadId, askedBy } = link;
      if (link.state === 'held') this.#goOn(t, link);
      else if (askedBy !== null)
        this.follow(t, {
          ...{ space, collection, by: askedBy, now: 'signed' },
          ...(threadId === null ? {} : { threadId }),
        });
    }
  }

  follow(t: Tx, w: Following): { says: string } {
    const found = linkOf(t, w.space, w.collection);
    if (found === null || (found.state === 'ended' && !canGoOn(found))) throw noSource();
    const isShared = w.now === 'signed' || (isOnline(found.file) && readersOf(t, found.file) !== null);
    if (found.state === 'known' && found.why === 'shared' && !isShared && w.now !== 'shut') throw noSource();
    // Nothing is written where others read it.
    const goes = isShared ? 'in' : (w.goes ?? found.goes);
    // An edit of the sheet is shown in a chat, and this is where the owner has asked for it.
    const chat = goes === 'both' ? (found.threadId ?? w.threadId ?? null) : found.threadId;
    const link: Link = { ...found, goes, threadId: chat };
    if (goes !== found.goes) {
      this.#put(t, link);
      // What is different by now was never changed for the sheet. The owner sees it on a card.
      if (goes === 'both') beginNow(t, link);
    }
    const isEnded = link.state === 'ended';
    const wins =
      goes === 'both'
        ? 'What is changed in the tracker goes into the sheet, too. Where both were changed, the sheet wins.'
        : isShared
          ? 'The sheet wins. What comes from it is marked as from others, and what would replace your own words waits for you.'
          : 'The sheet wins.';
    const says =
      isEnded || isWaiting(link)
        ? `${nameOf(w.collection)} follows ${fileOf(link)} again once you have saved the sheet without what is in your vault now. ${wins}`
        : `${nameOf(w.collection)} now follows ${fileOf(link)}. ${wins}`;
    if (isEnded) this.#listsSay(t, link, '', []);
    if (link.state !== 'known' && !isEnded) {
      // It may stand still, and the owner has just said that it is to go on.
      if (rests(link)) this.#goOn(t, link);
      this.#p.starts().begin(t, link);
      return { says };
    }
    resolve(t, link.cardId);
    const threadId = w.threadId ?? null;
    const card = { code: FOLLOWS, text: says, actions: ['undo', 'ack'] as NoticeAction[] };
    const cardId = tell(t, { ...link, threadId }, card);
    // What others may have written until now is shown first, unless they have been signed for.
    const agreed = w.now === 'shut' && !isShared ? '' : link.agreed;
    const asked = { threadId, cardId, askedBy: w.by, why: null, agreed };
    // The version that was dealt with last still has it, so nothing is read before there is another one.
    const on: Link = isEnded
      ? { ...link, ...asked, state: 'held', next: 'step', seen: null }
      : { ...link, ...asked, state: 'on', next: 'first', seen: null };
    this.#put(t, on);
    this.#lookNow(link);
    this.#p.starts().begin(t, on);
    return { says };
  }

  /** The owner has just spoken, so the next look is due now, also at a version that was looked at a moment ago. */
  #lookNow({ space, collection, file }: Link): void {
    this.#said.set(`${space}/${collection}`, this.#p.clock.now());
    if (isOnline(file)) this.#p.online.wake(file);
  }

  /** The owner lets a sheet go on that was held. It is looked at now, and held again if nothing is better. */
  #goOn(t: Tx, link: Link): void {
    resolve(t, link.cardId);
    this.#put(t, {
      ...{ ...link, state: 'on', why: null, cardId: null, seen: null, agreed: unseen(link) },
      // What was wrong with this version is looked at once more.
      ...(link.why === 'shape' ? { tag: '' } : {}),
    });
    this.#lookNow(link);
  }

  followFill(t: Tx, cardId: string, deviceId: string): void {
    const link = linksIn(t, 'known', 'on', 'held', 'ended').find((l) => l.fills.includes(cardId));
    if (link === undefined)
      throw new XinuError('conflict', 'another list came into this tracker since', {
        reason: 'changed_since',
      });
    const thread = t.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId])?.['thread_id'];
    this.follow(t, {
      space: link.space,
      collection: link.collection,
      by: deviceId,
      ...(typeof thread === 'string' ? { threadId: thread } : {}),
    });
    this.#listsSay(t, { fills: [cardId] }, '', []);
  }

  stop(t: Tx, { space, collection }: { space: string; collection: string }): boolean {
    const link = linkOf(t, space, collection);
    if (link === null || link.state === 'known' || link.state === 'ended') return false;
    this.#settle(t, link);
    t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ?').run([space, collection]);
    this.#p.starts().end(t, link);
    const free: Link = {
      ...link,
      why: this.#forgets(t, link) ? 'shared' : null,
      next: 'first',
      cardId: null,
      // A signature for the same sheet, given for another tracker, does not begin this one again.
      askedBy: null,
      last: null,
      agreed: unseen(link),
      goes: 'in',
      wrote: null,
    };
    // It is known where the list was from, so that saying it again is enough.
    this.#put(t, isWaiting(link) ? { ...free, state: 'ended' } : { ...free, state: 'known', tag: '' });
    return true;
  }

  /** Nothing that a card of it says is true any more. */
  #settle(t: Tx, link: Link): void {
    resolve(t, link.cardId);
    for (const id of openOf(t, link, STAYS)) resolve(t, id);
    dropGone(t, link);
  }

  /** The people of its sheet are named for as long as a tracker follows it. Whether there were any. */
  #forgets(t: Tx, { space, collection, file }: Link): boolean {
    if (!isOnline(file) || readersOf(t, file) === null) return false;
    const isElse = linksWith(t, sheetKey(file)).some(
      (l) => isFollowed(l) && (l.space !== space || l.collection !== collection),
    );
    if (!isElse) endReaders(t, file);
    return true;
  }

  sheetOf(r: Reader, space: string, collection: string): ReturnType<SheetLinks['sheetOf']> {
    const link = linkOf(r, space, collection);
    return link === null ? null : { name: fileOf(link), isOnline: isOnline(link.file) };
  }
  of(r: Reader, space: string, collection: string): ReturnType<SheetLinks['of']> {
    const link = linkOf(r, space, collection);
    if (!isFollowed(link)) return null;
    const stands = this.#p.starts().why(r, link);
    if (stands !== null) return { file: fileOf(link), state: 'held', why: stands, ...writingOf(link) };
    return {
      ...{ file: fileOf(link), state: link.state, ...writingOf(link) },
      ...(link.why !== null ? { why: whyOf(link, link.why) } : isWaiting(link) ? { why: STILL_HAS } : {}),
    };
  }

  /** The buttons of the card of a sheet that is not followed for now. */
  answered(t: Tx, cardId: string, action: NoticeAction, deviceId: string): void {
    const link = linksIn(t, 'held', 'ended').find((l) => l.cardId === cardId);
    if (link === undefined)
      throw new XinuError('conflict', 'this was settled already', { reason: 'changed_since' });
    // The one who answers settles the card.
    const free = { ...link, cardId: null };
    if (link.state === 'ended') {
      if (action !== 'follow') throw new XinuError('unsupported', 'this notice has no such button');
      this.#put(t, free);
      this.follow(t, {
        ...{ space: link.space, collection: link.collection, by: deviceId },
        ...(link.threadId === null ? {} : { threadId: link.threadId }),
      });
    } else if (action === 'unfollow') {
      this.#put(t, free);
      this.stop(t, link);
    } else if (action === 'use_now' && link.why === 'review') {
      // The yes is one to what the card says, and it is of the device that gave it.
      const agreed = link.agreed?.replace(/^\?/, '') ?? null;
      this.#put(t, { ...free, state: 'on', why: null, seen: null, agreed, askedBy: deviceId });
      this.#lookNow(link);
    } else if (action === 'use_now' && link.why === 'shape') {
      this.#put(t, { ...free, state: 'on', why: null, next: 'fresh', seen: null });
      this.#lookNow(link);
    } else if (action === 'go_on' && rests(link)) this.#goOn(t, free);
    else throw new XinuError('unsupported', 'this notice has no such button');
  }
  /** The owner wants the values in the sheet that the card says stay in the tracker. */
  putThere(t: Tx, cardId: string): void {
    const link = linksIn(t, 'on', 'held').find((l) => openOf(t, l, STAYS).includes(cardId));
    if (link === undefined || link.goes !== 'both')
      throw new XinuError('conflict', 'nothing goes into this sheet any more', { reason: 'changed_since' });
    wantTold(t, link);
    this.#lookNow(link);
  }
  /** The owner takes the rows away here, too, of which the card says that the sheet has no line for them any more. */
  removeGone(t: Tx, cardId: string, deviceId: string): void {
    const link = linksIn(t, 'on', 'held').find((l) => openOf(t, l, GONE).includes(cardId));
    if (link === undefined)
      throw new XinuError('conflict', 'this tracker follows its sheet no more', { reason: 'changed_since' });
    const writer = this.#p.writer();
    const change = writer.newChange();
    const n = removeGone(t, writer, link, {
      ...{ changeId: change, deviceId, cardId, now: this.#p.clock.now() },
    });
    if (n === 0) return;
    const text = `${some(n, 'row was', 'rows were')} removed from ${nameOf(link.collection)}.`;
    const id = tell(t, link, { code: STEPPED, text, actions: ['undo', 'ack'] });
    if (id !== null) writer.rename(t, change, id);
  }

  /** The Undo of a link that was made. */
  undoFollow(t: Tx, cardId: string): void {
    const link = linksIn(t, 'on', 'held').find((l) => l.cardId === cardId);
    if (link === undefined)
      throw new XinuError('conflict', 'it follows no sheet any more', { reason: 'nothing_to_undo' });
    this.#put(t, { ...link, cardId: null });
    this.stop(t, link);
  }

  /** A change of rows was taken back as a whole (rule 8). */
  undone(t: Tx, change: string, rows: ReadonlySet<string>): void {
    for (const link of linksIn(t, 'known', 'on', 'held', 'ended')) {
      if (link.fills.includes(change)) {
        // The list itself is gone, so nothing is left to be kept in step.
        resolve(t, link.cardId);
        this.#drop(t, link);
      } else if (link.last?.change === change) {
        putBack(t, link, { change, rows });
        resolve(t, link.cardId);
        const held: Link = { ...link, state: 'held', why: 'undone', last: null, cardId: null };
        // A file goes on with its next version. Of a sheet online nobody hears of one while it is held.
        const cardId = isOnline(link.file) ? this.#tellHeld(t, link, `${sentence(WHY.undone)}.`) : null;
        this.#put(t, { ...held, cardId });
      }
    }
  }

  /** What a device that was never the owner's had begun, by its hand or through its runs. */
  takeBack(t: Tx, theirs: readonly string[]): string[] {
    const links = linksIn(t, 'on', 'held').filter((l) => l.askedBy !== null && theirs.includes(l.askedBy));
    for (const link of links) this.stop(t, link);
    return links.map((l) => `${nameOf(l.collection)} had been told to follow a file. It does not any more.`);
  }

  /**
   * The vault ends a link as well, when it takes something out that came by it, and tells nobody of that. Neither does an
   * account that goes, and what the owner had signed of its sheets goes with it.
   */
  tellNow(): void {
    const store = this.#p.store();
    if (store.readTx(untold).length > 0) store.tx((t) => this.tellEnded(t));
    if (store.readTx(orphansIn).length > 0) store.tx(dropOrphans);
  }
  /** Links that have ended: the owner is told once, as the sheet would have brought back what they deleted. */
  tellEnded(t: Tx): void {
    for (const link of untold(t)) {
      const isOver = !canGoOn(link);
      if (isOver) dropLink(t, link);
      this.#settle(t, link);
      if (link.why === null) {
        this.#listsSay(t, link, '', []);
        continue;
      }
      this.#listsSay(t, link, isOver ? OVER : STOPPED, isOver ? [] : ['follow']);
      const name = nameOf(link.collection);
      const cardId = tell(t, link, {
        code: HELD,
        text: isOver
          ? `${name} does not follow its sheet any more: something that came from it was deleted for good or is in your vault now, and the sheet would bring it back.`
          : `${name} does not follow ${fileOf(link)} any more: something in the sheet is in your vault now, and the sheet would bring it back. Take it out of the sheet, then press "Keep in step".`,
        actions: isOver ? ['ack'] : ['follow', 'ack'],
      });
      if (!isOver) this.#put(t, { ...link, why: null, cardId });
    }
    dropOrphans(t);
  }
  /** What the open cards of the lists say of the link, and whether they offer to keep the tracker in step. */
  #listsSay(t: Tx, { fills }: Pick<Link, 'fills'>, says: string, more: NoticeAction[]): void {
    for (const id of fills) {
      const card = t
        .prepare("SELECT body FROM cards WHERE id = ? AND state = 'open' AND body -> '$.actions' IS NOT NULL")
        .get([id]);
      if (card === undefined) continue;
      const body = JSON.parse(String(card['body'])) as NoticeCard;
      if (says === '' && !body.actions.includes('follow')) continue;
      const text = [STOPPED, OVER].reduce((s, x) => s.replace(x, ''), body.text);
      const [first = 'ack', ...rest] = body.actions.filter((x) => x !== 'follow');
      t.updateCard(id, { body: { ...body, text: `${text}${says}`, actions: [first, ...more, ...rest] } });
    }
  }

  /** What is new of the file of a link, as its facts alone say it. Null: it follows nothing now, or nobody can look. */
  async news(at: Pick<Link, 'space' | 'collection'>, signal: AbortSignal): Promise<News | null> {
    const news = await this.#news(at, signal);
    const said = this.#said.get(`${at.space}/${at.collection}`);
    // The same facts are other news after a word of the owner, which waits for nothing.
    return news?.facts === undefined || said === undefined
      ? news
      : { ...news, facts: `${news.facts}@${said}` };
  }
  async #news(
    { space, collection }: Pick<Link, 'space' | 'collection'>,
    signal: AbortSignal,
  ): Promise<News | null> {
    const link = this.#p.store().readTx((r) => linkOf(r, space, collection));
    const books = isFollowed(link) ? await this.#p.workbooks() : null;
    if (books === null || !isFollowed(link)) return null;
    const news = isOnline(link.file)
      ? await this.#newsOnline(link, link.file, signal)
      : await this.#newsHere(books, { ...link, file: link.file });
    // It is tried again now and then, also when nothing has changed since.
    return link.why === 'failed' && news.facts === undefined && news.until === undefined
      ? { ...news, facts: 'failed' }
      : news;
  }
  async #newsHere(books: Books, link: Link & { file: FolderPlace }): Promise<News> {
    const { space, collection } = link;
    const found = await books.look(space, link.file);
    // Its disk is not in the Mac. It goes on when that is back.
    if (found === 'away') return {};
    if (found === 'gone' || found === 'closed') return isMissed(link) ? {} : { facts: 'gone' };
    this.#odd.delete(`gone:${space}/${collection}`);
    const { real, writtenAt } = found;
    const facts = factsOf(found);
    if (facts === link.seen) return { real, ...this.#owes(link) };
    return isYoung(found, this.#p.clock.now()) ? { real, until: writtenAt + SETTLES_MS } : { real, facts };
  }

  async #newsOnline(link: Link, at: OnlineSheet, signal: AbortSignal): Promise<News> {
    if (rests(link)) return {};
    const o = { isNew: link.seen === null, signal };
    const { sight, until } = await this.#p.online.sight(link.space, at, o);
    const later: News = until === undefined ? {} : { until };
    if (sight.is === 'later') return later;
    const isOut = link.why === 'account';
    if (sight.is === 'gone') return isMissed(link) ? later : { facts: sight.is };
    if (sight.is === 'signed_out') return isOut || isWaiting(link) ? later : { facts: sight.is };
    return sight.seen === link.seen && !isOut ? { ...later, ...this.#owes(link) } : { facts: sight.seen };
  }

  /** Looks at the file of one link, and reads it only when it is another one than before. */
  async look({ space, collection }: Pick<Link, 'space' | 'collection'>, signal: AbortSignal): Promise<void> {
    const link = this.#p
      .store()
      .readTx((r) => (isPaused(r) || isClosedSpace(space) ? null : linkOf(r, space, collection)));
    if (!isFollowed(link)) return;
    const books = await this.#p.workbooks();
    if (books === null || signal.aborted) return;
    const name = `${space}/${collection}`;
    // One that has failed is tried as if nothing were wrong. Its card stands until a step has gone well.
    const again = link.why === 'failed' ? this.#again(link) : link;
    if (again === null) return;
    const now = this.#caughtUp(again);
    try {
      if (isOnline(now.file)) await this.#oneOnline(books, now, now.file, signal);
      else await this.#one(books, { ...now, file: now.file }, signal);
      await this.#write(books, now, signal);
      this.#settleStays(now);
    } catch (e) {
      if (signal.aborted) throw e;
      this.#failed(now, e, link.why === 'failed');
      return;
    }
    this.#fails.delete(name);
    if (link.why === 'failed') this.#isWell(link);
  }
  /** What a stop has left open of an edit that is known to be done is taken as if there had been no stop. */
  #caughtUp(link: Link): Link {
    const store = this.#p.store();
    if (store.readTx((r) => doneIn(r, link)).length === 0) return link;
    this.#store(link, (t, now) => {
      for (const { run, editId } of doneIn(t, link)) {
        const cells = takeSent(t, link, run, () => true);
        const wrote = { digest: '', at: this.#p.clock.now(), cells, left: 0, editId };
        this.#put(t, went(now, wrote));
      }
    });
    return store.readTx((r) => linkOf(r, link.space, link.collection)) ?? link;
  }
  #again(link: Link): Link | null {
    this.#store(link, (t, now) => this.#put(t, { ...now, state: 'on', why: null }));
    const now = this.#p.store().readTx((r) => linkOf(r, link.space, link.collection));
    return now?.state === 'on' ? now : null;
  }
  /** The step has gone well, so the card that said it does not is settled, whatever the step has said itself. */
  #isWell({ space, collection, cardId }: Link): void {
    this.#p.store().tx((t) => {
      resolve(t, cardId);
      const now = linkOf(t, space, collection);
      if (now?.cardId === cardId) this.#put(t, { ...now, cardId: null });
    });
  }
  /**
   * The step has failed. Once is no news, and the engine tries it again. After three times for one reason the link says so,
   * and so does one card: nothing stands still while it says that it is on.
   */
  #failed({ space, collection }: Link, e: unknown, isKnown: boolean): void {
    const name = `${space}/${collection}`;
    const why = e instanceof XinuError ? `${e.code} ${e.message}` : 'internal';
    const was = this.#fails.get(name);
    const n = was?.why === why ? was.n + 1 : 1;
    this.#fails.set(name, { why, n });
    if (!isKnown && n < MOST_FAILS) throw e;
    this.#p.log(e);
    this.#p.store().tx((t) => {
      const link = linkOf(t, space, collection);
      if (link?.state !== 'on') return;
      const held: Link = { ...link, state: 'held', why: 'failed' };
      if (isKnown && link.cardId !== null && isOpen(t, link.cardId)) return this.#put(t, held);
      resolve(t, link.cardId);
      const says = e instanceof XinuError ? `: ${e.message.replace(/\.$/, '')}` : '';
      const text = `${sentence(WHY.failed)}${says}. It is tried again by itself.`;
      this.#put(t, { ...held, cardId: this.#tellHeld(t, held, text) });
    });
  }
  /** What was told to stay in the tracker may be in its cell by now, or be another value. */
  #settleStays(at: Pick<Link, 'space' | 'collection'>): void {
    const isOver = (r: Reader): boolean => {
      if (openOf(r, at, STAYS).length === 0) return false;
      const [c, link] = [findCollection(r, at.space, at.collection), linkOf(r, at.space, at.collection)];
      return c === null || link?.goes !== 'both' || !isStanding(r, c, link);
    };
    const store = this.#p.store();
    if (!store.readTx(isOver)) return;
    store.tx((t) => {
      if (isOver(t)) for (const id of openOf(t, at, STAYS)) resolve(t, id);
    });
  }

  /** What the tracker has to bring into the sheet as the last step has left both. Null: nothing, or it was tried already. */
  #dueIn(r: Reader, at: Pick<Link, 'space' | 'collection'>): Due | null {
    const link = linkOf(r, at.space, at.collection);
    const isDue =
      link?.goes === 'both' && link.state === 'on' && link.next === 'step' && link.threadId !== null;
    const c = isDue ? findCollection(r, at.space, at.collection) : null;
    if (link === null || c === null || link.threadId === null) return null;
    if (isOnline(link.file) && readersOf(r, link.file) !== null) return null;
    const all = differencesOf(r, c, link);
    const digest = digestOfOuts(link.tag, all.outs);
    const isTried = all.outs.length === 0 || digest === link.wrote?.digest;
    const marks = marksOf(r, link);
    if (isTried && all.old.every((o) => isTold(marks, o))) return null;
    return { link, threadId: link.threadId, c, ...all, digest, isTried };
  }
  #owes(link: Link): Pick<News, 'facts'> {
    if (link.goes !== 'both') return {};
    const due = this.#p.store().readTx((r) => this.#dueIn(r, link));
    return due === null ? {} : { facts: `out:${digestOfOuts(link.tag, [...due.outs, ...due.old])}` };
  }
  /** Whether a change of this tracker may have to go into a sheet. */
  isBothWays(r: Reader, at: Pick<Link, 'space' | 'collection'>): boolean {
    return linkOf(r, at.space, at.collection)?.goes === 'both';
  }

  /**
   * Rule 12: what was changed in the tracker alone goes into its cells. The version of the sheet that is there has been taken
   * before, so the sheet has won already where both were changed. What goes out is noted before it does, and what is there is
   * known from then on, so that nobody takes it for an edit of the sheet, also when this is cut off. An Undo in the sheet
   * comes back into the tracker.
   */
  async #write(books: Books, at: Pick<Link, 'space' | 'collection'>, signal: AbortSignal): Promise<void> {
    const store = this.#p.store();
    const due = store.readTx((r) => (isPaused(r) ? null : this.#dueIn(r, at)));
    if (due === null || signal.aborted) return;
    const { link, threadId, c, outs, old, digest, isTried } = due;
    const read = await this.#asTaken(books, link, signal);
    if (read === null || read.tag !== link.tag) return;
    const { tag, table } = read;
    const { cells, puts, stays, left } = store.tx((t) => cellsFor(t, c, link, { table, outs, old }));
    if (cells.length === 0 || isTried)
      return this.#store(link, (t, now) => {
        tellStays(t, c, now, stays);
        if (!isTried)
          this.#put(t, {
            ...{ ...now, wrote: { digest, at: this.#p.clock.now(), left, cells: 0, why: 'unsupported' } },
          });
      });
    const done = await this.#p.writes.write({
      ...{ link, threadId, tag, cells, signal },
      records: [...new Set(puts.map((p) => p.recordId))],
      runs: [...new Set(puts.flatMap((p) => p.runs))],
      begins: (t, run) => {
        const now = linkOf(t, link.space, link.collection);
        if (JSON.stringify(now) !== JSON.stringify(link)) return false;
        noteSent(t, link, run, puts);
        return true;
      },
    });
    FAULT: await faultAt('sheet_written');
    this.#written(due, { cells, puts, stays, done });
  }
  /** What came of an edit of the sheet, in one transaction with all that is known by it. */
  #written(
    { link, c, outs, digest }: Due,
    w: { cells: OneCell[]; puts: Out[]; stays: Stay[]; done: Written },
  ): void {
    const { cells, puts, done } = w;
    const { run } = done;
    const cellOf = new Map(puts.map((p, i) => [`${p.name} ${p.field}`, cells[i]]));
    const putAt = new Map(cells.map((x, i) => [`${x.sheet}!${x.ref}`, puts[i]]));
    const refused = done.is === 'done' ? done.refused : [];
    const stays: Stay[] = [
      ...w.stays,
      ...[
        ...refused,
        ...(done.is === 'refused' && done.isCell ? cells.map((cell) => ({ cell, says: done.says })) : []),
      ].flatMap(({ cell, says }): Stay[] => {
        const put = putAt.get(`${cell.sheet}!${cell.ref}`);
        return put === undefined ? [] : [{ ...put, why: 'refused', ref: cell.ref, says }];
      }),
    ];
    this.#p.store().tx((t) => {
      const isDone = done.is === 'done';
      if (run !== null && isDone) {
        const no = refused.flatMap(({ cell }) => putAt.get(`${cell.sheet}!${cell.ref}`) ?? []);
        dropSent(t, link, run, no);
        takeSent(t, link, run, ({ name, field }) => {
          const cell = cellOf.get(`${name} ${field}`);
          return cell !== undefined && done.isThere(cell);
        });
      } else if (run !== null && !hasEdit(t, run)) dropSent(t, link, run);
      const now = linkOf(t, link.space, link.collection);
      if (done.is === 'later' || now === null) return;
      const written = isDone ? cells.length - refused.length : 0;
      const tried = { digest, at: this.#p.clock.now(), left: outs.length - written, cells: written };
      // It was ended or changed while the cells were written. That they were is known all the same.
      const isAsWas = JSON.stringify(now) === JSON.stringify(link);
      if (isDone && now.goes === 'both') this.#put(t, went(now, { ...tried, editId: done.editId }));
      else if (isAsWas && !isDone) this.#put(t, { ...now, wrote: { ...tried, why: done.why } });
      if (!isAsWas) return;
      tellStays(t, c, now, stays);
      const isNews = isDone ? done.isPart : !done.isCell && link.wrote?.why !== done.why;
      if (!isNews) return;
      const why = isDone ? 'The service did not take all of it' : sentence(done.says).replace(/\.$/, '');
      const text = `What was changed in ${nameOf(link.collection)} ${isDone ? 'is not all in' : 'could not be written into'} ${fileOf(link)}. ${why}. The tracker keeps it.`;
      tell(t, link, { code: STEPPED, text, actions: ['ack'] });
    });
  }
  /** The table once more, if the sheet is still the version that the last step has taken. */
  async #asTaken(
    books: Books,
    link: Link,
    signal: AbortSignal,
  ): Promise<{ tag: string; table: WholeTable } | null> {
    const { space, file } = link;
    if (!isOnline(file)) {
      const found = await books.look(space, file);
      if (typeof found === 'string' || factsOf(found) !== link.seen) return null;
      const got = await books.rowsAt(file, askOf(link), { space, signal });
      return got === null || 'fault' in got ? null : got;
    }
    const { online } = this.#p;
    const sight = await online.ask(space, file, signal);
    if (sight.is !== 'there' || sight.seen !== link.seen) return null;
    const how = { ask: askOf(link), books, readers: null, signal };
    const taken = await online.take(space, file, { ...how, file: sight.file });
    if (taken.is === 'open_to_others') this.#holdOpen(link, link.seen, taken.access);
    return taken.is !== 'whole' || 'fault' in taken.got ? null : taken.got;
  }

  async #oneOnline(books: Books, link: Link, at: OnlineSheet, signal: AbortSignal): Promise<void> {
    if (rests(link)) return;
    const { online } = this.#p;
    const { space, collection, seen } = link;
    const gone = `gone:${space}/${collection}`;
    const sight = await online.ask(space, at, signal);
    if (sight.is === 'later') return;
    if (sight.is === 'gone') {
      if (!isMissed(link) && this.#isOften(gone)) this.#hold(link, { why: 'gone', seen: null });
      return;
    }
    this.#odd.delete(gone);
    if (sight.is === 'signed_out')
      return isWaiting(link) ? undefined : this.#hold(link, { why: 'account', seen });
    if (sight.seen === seen) {
      // The account is back, and the sheet is as it was.
      if (link.why === 'account') this.#store(link, (t, now) => this.#put(t, this.#on(t, now)));
      return;
    }
    const readers = this.#p.store().readTx((r) => readersOf(r, at));
    const how = { ask: askOf(link), books, readers, signal, ...(seen === null ? {} : { since: seen }) };
    const taken = await online.take(space, at, { ...how, file: sight.file });
    if (taken.is === 'later') return;
    if (taken.is === 'refused') return this.#hold(link, { why: 'unreadable', seen, says: taken.says });
    if (taken.is === 'open_to_others') return this.#holdOpen(link, seen, taken.access);
    const { got, isShared } = taken;
    if ('fault' in got) return;
    const { tag, table, known } = got;
    this.#store(link, (t, now) => {
      // Named anew or not any more while it was read: the next look goes by that.
      if (JSON.stringify(readersOf(t, at)) !== JSON.stringify(readers)) return;
      this.#apply(t, now, { seen: sight.seen, tag, table, labels: known.labels, isShared });
    });
  }

  async #one(books: Books, link: Link & { file: FolderPlace }, signal: AbortSignal): Promise<void> {
    const { space, collection, file } = link;
    const name = `${space}/${collection}`;
    const found: Looked = await books.look(space, file);
    // Its disk is not in the Mac. It goes on when that is back.
    if (found === 'away') return;
    if (found === 'gone' || found === 'closed') {
      // Many apps save a file by putting another one in its place, so it can be missing for a moment.
      if (!isMissed(link) && this.#isOften(`gone:${name}`)) this.#hold(link, { why: 'gone', seen: null });
      return;
    }
    this.#odd.delete(`gone:${name}`);
    const seen = factsOf(found);
    if (seen === link.seen || isYoung(found, this.#p.clock.now())) return;

    const got = await books.rowsAt(file, askOf(link), { space, signal });
    if (got === null) return;
    if ('fault' in got) {
      if (got.fault.code !== 'conflict')
        return this.#hold(link, { why: 'unreadable', seen, says: got.fault.message });
      // It is being written. After the second time it is left until its next change (rule 2).
      if (this.#isOften(`busy:${name}`)) {
        this.#odd.delete(`busy:${name}`);
        this.#store(link, (t, now) => this.#put(t, { ...now, seen }));
      }
      return;
    }
    this.#odd.delete(`busy:${name}`);
    if (got.known.labels.ownFiles !== true) return this.#hold(link, { why: 'outside', seen });
    this.#store(link, (t, now) =>
      this.#apply(t, now, {
        ...{ seen, tag: got.tag, table: got.table, labels: got.known.labels, isShared: false },
        file: { real: found.real, writtenAt: found.writtenAt },
      }),
    );
  }
  #isOften(name: string): boolean {
    const n = (this.#odd.get(name) ?? 0) + 1;
    this.#odd.set(name, n);
    return n >= LOOKS;
  }

  /** In a transaction, with the link as it is by then: nothing when it was ended or changed while the file was read. */
  #store(link: Link, fn: (t: Tx, now: Link) => void): void {
    this.#p.store().tx((t) => {
      const now = linkOf(t, link.space, link.collection);
      if (now !== null && JSON.stringify(now) === JSON.stringify(link)) fn(t, now);
    });
  }

  #apply(t: Tx, link: Link, w: Version): void {
    const c = findCollection(t, link.space, link.collection);
    // The tracker itself is gone, with its file.
    if (c === null) return this.#drop(t, link);
    if (link.next === 'step' && w.tag === link.tag && link.wrote?.into !== w.tag) {
      // The bytes are those of before. What was wrong with them is wrong still; a file that was away is back.
      clearSent(t, link);
      const isBack = link.state === 'held' && ['gone', 'unreadable', 'account'].includes(link.why ?? 'none');
      const now = isBack ? this.#on(t, link) : link;
      this.#put(t, { ...now, seen: w.seen, agreed: null });
      return;
    }
    if (link.agreed !== null && !this.#mayGo(t, c, link, w)) return;
    const others = w.isShared ? this.#p.writer().ofOthers() : null;
    const writer = others ?? this.#p.writer();
    const change = writer.newChange();
    const done = t.savepoint(() =>
      step(t, writer, { ...{ collection: c, link, change }, ...w, now: this.#p.clock.now() }),
    );
    if ('shape' in done) {
      const isWhole = done.shape === 'still_there';
      this.#holdIn(t, link, { why: 'shape', seen: w.seen, tag: w.tag, says: done.detail, isWhole });
      return;
    }
    others?.ask(t, c);
    const isWritten = done.added + done.changed + done.removed > 0;
    // Whoever is started by these rows must know whose work the version of the sheet is.
    const runs = isWritten ? runsOfVersion(t, link, { tag: w.tag, ...w.file }) : [];
    if (runs.length > 0) noteBehind(t, change, runs, this.#p.clock.now());
    const id = isWritten ? this.#say(t, c, link, done, change) : change;
    if (id !== change) this.#rename(t, link, change, id);
    if (isWritten) this.#listIsOver(t, link);
    tellGone(t, c, link, { ...done, now: this.#p.clock.now() });
    this.#tellNotTaken(t, link, done.notTaken);
    const { added, changed, removed, keptHere, replacedHere, leftOut, columns } = done;
    const counts: Counts = { added, changed, removed, keptHere, replacedHere, leftOut };
    const last: LastStep | null = isWritten ? { ...counts, at: this.#p.clock.now(), change: id } : null;
    const { seen, tag } = w;
    this.#put(t, {
      ...{ ...this.#on(t, link), columns, last, next: 'step', seen, tag, agreed: null },
      wrote: taken(link.wrote),
    });
  }
  /** Lines that the tracker said no to, once for as long as the same ones are left out. */
  #tellNotTaken(t: Tx, link: Link, all: Stepped['notTaken']): void {
    const [first] = all;
    if (first === undefined) return;
    const text = `${some(all.length, 'line', 'lines')} of ${fileOf(link)} did not come into ${nameOf(link.collection)}: “${plain(first.title, 80)}”${all.length > 1 ? ' and others' : ''}, as ${plain(first.says, 200)}.`;
    if (openOf(t, link, STEPPED).some((id) => textOfCard(t, id) === text)) return;
    tell(t, link, { code: STEPPED, text, actions: ['ack'], isFromOutside: true });
  }
  /**
   * Whether a version may be taken that somebody else may have written in. What it would change is shown first, and nothing
   * but the owner's yes to just that lets it in (R-629). Where it changes nothing there is nothing to ask.
   */
  #mayGo(t: Tx, c: Collection, link: Link, w: Version): boolean {
    const writer = w.isShared ? this.#p.writer().ofOthers() : this.#p.writer();
    const change = writer.newChange();
    let would: ReturnType<typeof wouldOf> = [];
    try {
      t.savepoint(() => {
        step(t, writer, { ...{ collection: c, link, change }, ...w, now: this.#p.clock.now() });
        would = wouldOf(t, c, change);
        throw ONLY_SEEN;
      });
    } catch (e) {
      if (e !== ONLY_SEEN) throw e;
    }
    const digest = digestOf(w.tag, would);
    if (would.length === 0 || link.agreed === digest) return true;
    const [name, file] = [nameOf(c.slug), fileOf(link)];
    resolve(t, link.cardId);
    const was = w.isShared
      ? `Somebody whom you had not signed for could open ${file}`
      : `Somebody else could open ${file} for a while, and now nobody else can`;
    const cardId = tell(t, link, {
      ...{ code: REVIEW, isFromOutside: true, actions: ['use_now', 'unfollow'] },
      text: `${was}. If ${name} goes on, this changes in it:\n${reviewOf(c, would)}\nSay yes only if all of it is right. Nothing was changed yet.`,
    });
    // The version stays unseen, so that a yes finds it again.
    this.#put(t, { ...link, state: 'held', why: 'review', cardId, agreed: `?${digest}` });
    return false;
  }
  /** The link as it goes on: a card that said why it did not is settled. */
  #on(t: Tx, link: Link): Link {
    if (link.state !== 'held') return link;
    resolve(t, link.cardId);
    return { ...link, state: 'on', why: null, cardId: null };
  }

  /** Rule 9: a step speaks only when it replaced what somebody changed here, or when the owner asked for it. */
  #say(t: Tx, c: Collection, link: Link, done: Stepped, change: string): string {
    const isAsked = link.next === 'fresh';
    if (!isAsked && done.replacedHere === 0) return change;
    const text = isAsked
      ? `${nameOf(c.slug)} is as ${fileOf(link)} has it now: ${inWords(done)}.`
      : `${done.replacedHere === 1 ? '1 change' : `${done.replacedHere} changes`} made in ${nameOf(c.slug)} ${done.replacedHere === 1 ? 'was' : 'were'} replaced by ${fileOf(link)}.`;
    return tell(t, link, { code: STEPPED, text, actions: ['undo', 'ack'] }) ?? change;
  }
  /** Once the steps have written over all of a list, nothing of it can be taken back, and its card says so no more. */
  #listIsOver(t: Tx, { fills }: Link): void {
    for (const id of fills) {
      const left = t
        .prepare(
          `SELECT 1 AS n FROM record_history h JOIN records r ON r.id = h.record_id AND r.rev = h.rev
           WHERE h.change_id = ? LIMIT 1`,
        )
        .get([id]);
      const card =
        left === undefined
          ? t.prepare("SELECT body FROM cards WHERE id = ? AND state = 'open'").get([id])
          : undefined;
      if (card === undefined) continue;
      const body = JSON.parse(String(card['body'])) as NoticeCard;
      t.updateCard(id, { body: { ...body, actions: body.actions.filter((x) => x !== 'undo') } });
    }
  }
  #rename(t: Tx, { space, collection }: Link, from: string, to: string): void {
    this.#p.writer().rename(t, from, to);
    t.prepare('UPDATE sheet_base SET change_id = ? WHERE space = ? AND collection = ? AND change_id = ?').run(
      [...[to, space, collection, from]],
    );
  }

  #holdOpen(link: Link, seen: string | null, access: Opened): void {
    this.#store(link, (t, now) => {
      const { file } = now;
      // The yes was one to those people. That nobody can say it now ends nothing.
      const isOver = access !== 'unknown' && isOnline(file) && readersOf(t, file) !== null;
      if (isOver) endReaders(t, file);
      const did = access === 'written' ? 'has written in' : 'can open';
      const says = isOver
        ? `Somebody whom you have not signed for ${did} the sheet, so your yes is over. Say in the chat that it is to follow the sheet, and you are asked anew`
        : access === 'unknown'
          ? 'Nobody can say who else can open the sheet'
          : `Somebody else ${did} the sheet, and what they write in it is not yours`;
      this.#holdIn(t, now, { why: 'shared', seen, says, isWhole: true });
    });
  }
  #hold(link: Link, w: { why: Why; seen: string | null; says?: string; isWhole?: boolean }): void {
    this.#store(link, (t, now) => this.#holdIn(t, now, w));
  }
  #holdIn(
    t: Tx,
    link: Link,
    w: { why: Why; seen: string | null; tag?: string; says?: string; isWhole?: boolean },
  ): void {
    const { why: reason, seen, tag = link.tag } = w;
    // A sheet that cannot be taken as it stands is asked about again, and its next version is an ordinary one.
    const next = reason === 'shape' && link.next === 'fresh' ? 'step' : link.next;
    const agreed = reason === 'shared' ? '' : link.agreed;
    const held: Link = { ...link, state: 'held', why: reason, next, seen, tag, agreed };
    // It said so already, and the owner has yet to answer.
    if (link.state === 'held' && link.why === w.why) return this.#put(t, held);
    resolve(t, link.cardId);
    const known = whyOf(link, reason);
    const why = w.says === undefined ? known : w.isWhole ? w.says : `${known}: ${w.says.replace(/\.$/, '')}`;
    const text = `${sentence(why)}. Nothing was changed.`;
    this.#put(t, { ...held, cardId: this.#tellHeld(t, held, text) });
  }
  #tellHeld(t: Tx, link: Link, says: string): string | null {
    const waits = link.why !== 'account' && link.why !== 'failed' && isOnline(link.file);
    const first: NoticeAction[] = link.why === 'shape' ? ['use_now'] : [];
    return tell(t, link, {
      code: HELD,
      text: `${nameOf(link.collection)} does not follow ${fileOf(link)} for now. ${says}${waits ? ` ${NOT_READ}` : ''}`,
      actions: waits
        ? [...first, 'go_on', 'unfollow']
        : [...first, 'unfollow', ...(first.length > 0 ? [] : (['ack'] as const))],
    });
  }

  #drop(t: Tx, link: Link): void {
    this.#forgets(t, link);
    dropGone(t, link);
    dropLink(t, link);
    this.#p.starts().end(t, link);
  }
  #put(t: Tx, link: Link): void {
    putLink(t, link, this.#p.clock.now());
  }
}

/** The link once an edit of ours is in its sheet. A file is looked at next whatever its facts say, as an Undo puts the old one back. */
const went = (link: Link, wrote: Wrote): Link => ({
  ...{ ...link, wrote: { ...wrote, into: link.tag } },
  ...(isOnline(link.file) ? {} : { seen: null }),
});
/** A step has taken the version that is there now. After an Undo the same values may go into it once more. */
function taken(wrote: Wrote | null): Wrote | null {
  if (wrote?.into === undefined) return wrote;
  const free = { ...wrote, digest: '' };
  delete free.into;
  return free;
}

/** What a step did, for the owner. */
function inWords(d: Counts): string {
  const all = [
    ...(d.added === 0 ? [] : [`${d.added} new`]),
    ...(d.changed === 0 ? [] : [`${d.changed} changed`]),
    ...(d.removed === 0 ? [] : [`${d.removed} removed`]),
    ...(d.keptHere === 0 ? [] : [`${some(d.keptHere, 'row', 'rows')} kept that others wrote in`]),
    ...(d.leftOut === 0 ? [] : [`${some(d.leftOut, 'line', 'lines')} left out`]),
  ];
  return all.length === 0 ? 'nothing was different' : all.join(', ');
}
