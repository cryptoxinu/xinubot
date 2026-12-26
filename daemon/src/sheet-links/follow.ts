import type { Labels, NoticeAction, NoticeCard } from '@xinu/proto';
import type { FolderPlace, Looked } from '../documents/files.ts';
import type { WholeTable } from '../documents/query/whole.ts';
import type { Workbooks } from '../documents/reader.ts';
import { parsePlace } from '../documents/refs.ts';
import type { TableRef } from '../documents/types.ts';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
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
  type TableAt,
  type Why,
  dropLink,
  fileOf,
  linkOf,
  linksIn,
  nameOf,
  putLink,
} from './link.ts';
import { resolve, tell } from './notices.ts';
import { type Starts, isFollowed } from './starts.ts';
import { type Stepped, step } from './step.ts';

/** The notice that a tracker follows a sheet now, with an Undo of that. */
export const FOLLOWS = 'sheet_follows';
/** The notice after a step that replaced something, or that the owner asked for, with an Undo of the step. */
export const STEPPED = 'sheet_step';
/** The card of a sheet that is not followed for now, with what the owner can do. */
export const HELD = 'sheet_held';

/** A file that was written so shortly ago may be in the middle of it. */
const SETTLES_MS = 5_000;
/** The first looks at a file that is not there, or that is being written, say nothing. */
const LOOKS = 2;
const MOST_FILLS = 50;

/** What a list out of a file leaves behind for a link. */
export interface FilledFrom {
  space: string;
  collection: string;
  place: FolderPlace;
  /** The table as it was asked for, and as it was found. */
  asked: TableRef | undefined;
  found: string;
  columns: Record<string, string>;
  /** Null when it changed nothing. */
  change: string | null;
  tag: string;
}
export interface SheetLinks {
  /** After a list came in from a file in a folder of the owner. True: the tracker can be made to follow it. */
  remember(t: Tx, w: FilledFrom): boolean;
  /** The owner has asked for it. Throws `invalid_argument` when no list came in from such a file. */
  follow(t: Tx, w: { space: string; collection: string; threadId?: string; by: string }): { says: string };
  /** The same from the button under a `fill`. */
  followFill(t: Tx, cardId: string, deviceId: string): void;
  /** The rows stay as they are. False: it followed nothing. */
  stop(t: Tx, w: { space: string; collection: string }): boolean;
  /** What a bot is told of it. Null: the tracker follows nothing. */
  of(
    r: Reader,
    space: string,
    collection: string,
  ): { file: string; state: 'on' | 'held'; why?: string } | null;
}

/** `real`: where the file is. `facts`: a step is due for these. `until`: it was written this moment, so not before then. */
export interface News {
  real?: string;
  facts?: string;
  until?: number;
}

type Books = Pick<Workbooks, 'look' | 'rowsAt'>;
export interface FollowerParts {
  store: () => Store;
  clock: Clock;
  /** Null while the part that reads files is off. */
  workbooks: () => Promise<Books | null>;
  writer: () => SheetWriter;
  starts: () => Pick<Starts, 'begin' | 'end' | 'why'>;
}

const WHY: Readonly<Record<Why, string>> = {
  gone: 'the file is not there any more, or its folder is closed',
  unreadable: 'the file cannot be read',
  outside: 'the file is one from outside now, as from a mail or the web',
  shape: 'the sheet is another one now',
  undone: 'its last step was undone',
};
/** Held without a reason of the file: what it had is in the vault, and it waits for the version without that. */
const STILL_HAS = 'something in the sheet is in the vault now, and it waits until that is out of the sheet';
/** What the card of a list says from the end of its link until that goes on. */
const STOPPED =
  ' It does not follow its sheet any more: something in the sheet is in your vault now. Take it out of the sheet, then press "Keep in step".';
const OVER = ' It does not follow its sheet any more.';
/** Whether it is known where the sheet of a link that has ended is. */
const canGoOn = (l: Link): boolean => l.file.relPath !== '';
/** The owner wants it to go on, and the version that was dealt with last still has what went into the vault. */
const isWaiting = (l: Link): boolean => l.state === 'held' && l.why === null;
/** Nothing more is said of a file that is not there: the owner knows it, or is to save another version anyway. */
const isMissed = (l: Link): boolean => isWaiting(l) || (l.state === 'held' && l.why === 'gone');
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

type Facts = Exclude<Looked, string>;
const factsOf = ({ size, writtenAt }: Facts): string => `${size}:${writtenAt}`;
const isYoung = ({ writtenAt }: Facts, now: number): boolean =>
  now >= writtenAt && now - writtenAt < SETTLES_MS;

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

/** Keeps trackers in step with the sheets that the owner told them to follow (L94). No model is asked for any of it. */
export class Follower implements SheetLinks {
  readonly #p: FollowerParts;
  /** How often a file was missing, or being written, one look after the other. */
  readonly #odd = new Map<string, number>();
  constructor(p: FollowerParts) {
    this.#p = p;
  }

  remember(t: Tx, w: FilledFrom): boolean {
    const at = { space: w.space, collection: w.collection };
    const there = linkOf(t, at.space, at.collection);
    // It follows a sheet already. What a list out of any file wrote is a change of the tracker like others.
    if (there !== null && (there.state === 'on' || there.state === 'held')) return false;
    const isSame =
      there !== null && there.file.folderId === w.place.folderId && there.file.relPath === w.place.relPath;
    const fills = [...(isSame ? there.fills : []), ...(w.change === null ? [] : [w.change])];
    if (there?.state === 'ended') resolve(t, there.cardId);
    dropLink(t, at);
    this.#put(t, {
      ...{ ...at, state: 'known', why: null, next: 'first', file: w.place, columns: w.columns, tag: w.tag },
      ...{ table: tableAt(w.asked, w.found), fills: fills.slice(-MOST_FILLS), seen: null, last: null },
      ...{ threadId: null, cardId: null, askedBy: null },
    });
    return true;
  }

  follow(t: Tx, w: { space: string; collection: string; threadId?: string; by: string }): { says: string } {
    const link = linkOf(t, w.space, w.collection);
    if (link === null || (link.state === 'ended' && !canGoOn(link)))
      throw new XinuError(
        'invalid_argument',
        'no list came into this tracker from a file that can be followed. Fill it first from the sheet, which has to be a file of the owner in a folder that they opened. One from a mail, the web or Downloads, and one that was sent here, cannot be followed: ask them to put it into such a folder',
        { field: 'source' },
      );
    const isEnded = link.state === 'ended';
    const says =
      isEnded || isWaiting(link)
        ? `${nameOf(w.collection)} follows ${fileOf(link)} again once you have saved the sheet without what is in your vault now. The sheet wins.`
        : `${nameOf(w.collection)} now follows ${fileOf(link)}. The sheet wins.`;
    if (isEnded) this.#listsSay(t, link, '', []);
    if (link.state !== 'known' && !isEnded) {
      // It may stand still, and the owner has just said that it is to go on.
      this.#p.starts().begin(t, link);
      return { says };
    }
    resolve(t, link.cardId);
    const threadId = w.threadId ?? null;
    const card = { code: FOLLOWS, text: says, actions: ['undo', 'ack'] as NoticeAction[] };
    const cardId = tell(t, { ...link, threadId }, card);
    const asked = { threadId, cardId, askedBy: w.by };
    // The version that was dealt with last still has it, so nothing is read before there is another one.
    const on: Link = isEnded
      ? { ...link, ...asked, state: 'held', why: null, next: 'step', seen: null }
      : { ...link, ...asked, state: 'on', next: 'first', seen: null };
    this.#put(t, on);
    this.#p.starts().begin(t, on);
    return { says };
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
    resolve(t, link.cardId);
    t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ?').run([space, collection]);
    this.#p.starts().end(t, link);
    const free: Link = { ...link, why: null, next: 'first', cardId: null, last: null };
    // It is known where the list was from, so that saying it again is enough.
    this.#put(t, isWaiting(link) ? { ...free, state: 'ended' } : { ...free, state: 'known', tag: '' });
    return true;
  }

  of(r: Reader, space: string, collection: string): ReturnType<SheetLinks['of']> {
    const link = linkOf(r, space, collection);
    if (!isFollowed(link)) return null;
    const stands = this.#p.starts().why(r, link);
    if (stands !== null) return { file: fileOf(link), state: 'held', why: stands };
    return {
      ...{ file: fileOf(link), state: link.state },
      ...(link.why !== null ? { why: WHY[link.why] } : isWaiting(link) ? { why: STILL_HAS } : {}),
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
    } else if (action === 'use_now')
      this.#put(t, { ...free, state: 'on', why: null, next: 'fresh', seen: null });
    else throw new XinuError('unsupported', 'this notice has no such button');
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
  undone(t: Tx, change: string): void {
    for (const link of linksIn(t, 'known', 'on', 'held', 'ended')) {
      if (link.fills.includes(change)) {
        // The list itself is gone, so nothing is left to be kept in step.
        resolve(t, link.cardId);
        this.#drop(t, link);
      } else if (link.last?.change === change) {
        putBack(t, link, change);
        resolve(t, link.cardId);
        this.#put(t, { ...link, state: 'held', why: 'undone', last: null, cardId: null });
      }
    }
  }

  /** What a device that was never the owner's had begun, by its hand or through its runs. */
  takeBack(t: Tx, theirs: readonly string[]): string[] {
    const links = linksIn(t, 'on', 'held').filter((l) => l.askedBy !== null && theirs.includes(l.askedBy));
    for (const link of links) this.stop(t, link);
    return links.map((l) => `${nameOf(l.collection)} had been told to follow a file. It does not any more.`);
  }

  /** The vault ends a link as well, when it takes something out that came by it, and tells nobody of that. */
  tellNow(): void {
    const store = this.#p.store();
    if (store.readTx(untold).length > 0) store.tx((t) => this.tellEnded(t));
  }
  /** Links that have ended: the owner is told once, as the sheet would have brought back what they deleted. */
  tellEnded(t: Tx): void {
    for (const link of untold(t)) {
      const isOver = !canGoOn(link);
      if (isOver) dropLink(t, link);
      resolve(t, link.cardId);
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
  async news({ space, collection }: Pick<Link, 'space' | 'collection'>): Promise<News | null> {
    const link = this.#p.store().readTx((r) => linkOf(r, space, collection));
    const books = isFollowed(link) ? await this.#p.workbooks() : null;
    if (books === null || !isFollowed(link)) return null;
    const found = books.look(space, link.file);
    // Its disk is not in the Mac. It goes on when that is back.
    if (found === 'away') return {};
    if (found === 'gone' || found === 'closed') return isMissed(link) ? {} : { facts: 'gone' };
    this.#odd.delete(`gone:${space}/${collection}`);
    const { real, writtenAt } = found;
    const facts = factsOf(found);
    if (facts === link.seen) return { real };
    return isYoung(found, this.#p.clock.now()) ? { real, until: writtenAt + SETTLES_MS } : { real, facts };
  }

  /** Looks at the file of one link, and reads it only when it is another one than before. */
  async look({ space, collection }: Pick<Link, 'space' | 'collection'>, signal: AbortSignal): Promise<void> {
    const link = this.#p
      .store()
      .readTx((r) => (isPaused(r) || isClosedSpace(space) ? null : linkOf(r, space, collection)));
    if (!isFollowed(link)) return;
    const books = await this.#p.workbooks();
    if (books !== null && !signal.aborted) await this.#one(books, link, signal);
  }

  async #one(books: Books, link: Link, signal: AbortSignal): Promise<void> {
    const { space, collection, file } = link;
    const name = `${space}/${collection}`;
    const found: Looked = books.look(space, file);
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

    const ask = {
      most: MOST_ROWS,
      ...('ref' in link.table
        ? { table: link.table.ref }
        : { like: { sheet: link.table.sheet, columns: Object.keys(link.columns) } }),
    };
    const got = await books.rowsAt(file, ask, { space, signal });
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
      this.#apply(t, now, { seen, tag: got.tag, table: got.table, labels: got.known.labels }),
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

  #apply(t: Tx, link: Link, w: { seen: string; tag: string; table: WholeTable; labels: Labels }): void {
    const c = findCollection(t, link.space, link.collection);
    // The tracker itself is gone, with its file.
    if (c === null) return this.#drop(t, link);
    if (link.next === 'step' && w.tag === link.tag) {
      // The bytes are those of before. What was wrong with them is wrong still; a file that was away is back.
      const isBack = link.state === 'held' && (link.why === 'gone' || link.why === 'unreadable');
      this.#put(t, isBack ? { ...this.#on(t, link), seen: w.seen } : { ...link, seen: w.seen });
      return;
    }
    const writer = this.#p.writer();
    const change = writer.newChange();
    const done = t.savepoint(() =>
      step(t, writer, { ...{ collection: c, link, change }, ...w, now: this.#p.clock.now() }),
    );
    if ('shape' in done) {
      const isWhole = done.shape === 'still_there';
      this.#holdIn(t, link, { why: 'shape', seen: w.seen, tag: w.tag, says: done.detail, isWhole });
      return;
    }
    const isWritten = done.added + done.changed + done.removed > 0;
    const id = isWritten ? this.#say(t, c, link, done, change) : change;
    if (id !== change) this.#rename(t, link, change, id);
    if (isWritten) this.#listIsOver(t, link);
    const { columns, ...counts } = done;
    const last: LastStep | null = isWritten ? { ...counts, at: this.#p.clock.now(), change: id } : null;
    this.#put(t, { ...this.#on(t, link), columns, last, next: 'step', seen: w.seen, tag: w.tag });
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

  #hold(link: Link, w: { why: Why; seen: string | null; says?: string }): void {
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
    const held: Link = { ...link, state: 'held', why: reason, next, seen, tag };
    // It said so already, and the owner has yet to answer.
    if (link.state === 'held' && link.why === w.why) return this.#put(t, held);
    resolve(t, link.cardId);
    const why =
      w.says === undefined ? WHY[w.why] : w.isWhole ? w.says : `${WHY[w.why]}: ${w.says.replace(/\.$/, '')}`;
    const cardId = tell(t, link, {
      code: HELD,
      text: `${nameOf(link.collection)} does not follow ${fileOf(link)} for now. ${sentence(why)}. Nothing was changed.`,
      actions: w.why === 'shape' ? ['use_now', 'unfollow'] : ['unfollow', 'ack'],
    });
    this.#put(t, { ...held, cardId });
  }

  #drop(t: Tx, link: Link): void {
    dropLink(t, link);
    this.#p.starts().end(t, link);
  }
  #put(t: Tx, link: Link): void {
    putLink(t, link, this.#p.clock.now());
  }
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
