import type { Json, Labels, Origin } from '@xinu/proto';
import type { Proposals } from '../bots/proposals.ts';
import { renameBehind } from '../engine/behind.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import { modeOf } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { threadOfMessage, threadOfRun } from '../store/talks.ts';
import { FIGURES } from '../voices/claims.ts';
import {
  type Revision,
  deciders,
  findCollection,
  findRow,
  liveRows,
  maySee,
  revisionsOf,
  standing,
} from './rows.ts';
import { bringBack } from './at-rest.ts';
import { TRIPS } from './domains.ts';
import { isApproved, keepsDrafts } from './drafts.ts';
import { originalAccount } from './evidence.ts';
import type { Keeper, WrittenBy } from './keeper.ts';
import {
  type OriginalAccount,
  type ReceiptSources,
  isPictureKey,
  isReceipts,
  keyFieldsOf,
  mailOf,
  noteSent,
  receiptSource,
  receiptSources,
} from './receipts.ts';
import { broughtUpToDate, likenessOf, numberKey } from './same-purchase.ts';
import { correctsInDocument, heldOf } from './metric-document.ts';
import { lapseFigures, offerFigure, restoreFigure } from './metric-review.ts';
import { askOwner } from './proposals.ts';
import { checkedValues, fieldIn, refuse } from './schema.ts';
import { refreshTrips } from './trip-card.ts';
import {
  type Ask,
  type Collection,
  type Evidence,
  type RowOf,
  type Values,
  type WriteRequest,
  type WriteResult,
  type Written,
  isEmpty,
  textOf,
} from './types.ts';
import { keyText, same, sameKey } from './values.ts';

FAULT: defineFaultPoints('trackers', ['tracker_after_row', 'tracker_after_history', 'tracker_after_event']);

export interface StoreParts {
  clock: Clock;
  blobs(): Pick<BlobStore, 'readNow'>;
  newId: NewId;
  /** Makes a tracker of this name from its template when there is one. Null: there is none. */
  fromTemplate(t: Tx, w: { space: string; slug: string; changeId: string } & By): Collection | null;
  proposals(): Proposals;
  /** The device on which the owner typed or spoke this message in this space, with nothing of another hand in it. */
  saidOn(r: Reader, messageId: string, space: string): string | null;
  /** The same for a message with a picture, of which all else is their own word. */
  givenOn(r: Reader, messageId: string, space: string): string | null;
  /** The part that checks the rows of this tracker. Null: none does. */
  keeperOf(slug: string, by: WrittenBy): Keeper | null;
  /** The tracker as it is with this row in it: it may be for few eyes from now on (rule 60 of L91). */
  guarded(t: Tx, c: Collection, w: { row: Values; changeId: string; said?: string } & By): Collection;
}
export interface By {
  runId?: string;
  deviceId?: string;
}

/** What a run is, as far as a row needs it. */
const runOf = (r: Reader, id: string): { bot: string; space: string } | null => {
  const row = r.prepare('SELECT bot, space FROM runs WHERE id = ?').get([id]);
  return row === undefined ? null : { bot: String(row['bot']), space: String(row['space']) };
};

/** Rule 7. A private tracker is not there for a bot that may not see it. */
export function requireSight(r: Reader, c: Collection | null, slug: string, bot: string): Collection {
  if (c === null || !maySee(r, c, bot))
    throw new XinuError('not_found', 'there is no such tracker in this space', { collection: slug });
  return c;
}
export function requireRight(r: Reader, c: Collection, bot: string): void {
  if (!c.schema.writers.includes(bot))
    throw new XinuError(
      'policy_blocked',
      `only ${c.schema.writers.join(', ') || 'the owner'} may change it`,
      {
        reason: 'not_a_writer',
      },
    );
  if (modeOf(r, bot) === 'read_only')
    throw new XinuError('policy_blocked', 'this bot only reads', { reason: 'read_only' });
}

/** The rows of one tracker by their key, for a write of many. */
export class Keys {
  readonly #by = new Map<string, string>();
  readonly #fields: readonly string[];
  readonly #sources: ReceiptSources | null;
  /** Of receipts: what each row holds, and which rows a shop has given one number. */
  readonly #held = new Map<string, Values>();
  readonly #numbers = new Map<string, string[]>();
  constructor(r: Reader, c: Collection, original?: OriginalAccount) {
    this.#fields = keyFieldsOf(c);
    this.#sources = receiptSources(r, c, original);
    for (const row of liveRows(r, c)) this.add(row.id, row.data);
  }
  of(data: Values, source?: string): string {
    if (source !== undefined) return `source:${source}`;
    return JSON.stringify(this.#fields.map((k) => keyText(data[k])));
  }
  find(data: Values, id?: string): string | null {
    const source = id === undefined ? undefined : this.#sources?.own.get(id);
    return this.#by.get(this.of(data, source)) ?? null;
  }
  /** `isList`: a list of the owner, of which each line is a row of its own. */
  forWrite(
    key: Values,
    values: Values,
    evidence: readonly Evidence[],
    { isList = false }: { isList?: boolean } = {},
  ): string | null {
    if (this.#sources === null) return this.find(key);
    // Callers using the original key can still give the receipt number in values.
    const all = { ...values, ...key };
    const source = receiptSource(evidence);
    const own = this.#by.get(this.of(all, source));
    if (own !== undefined || isList) return own ?? null;
    const later = source === undefined ? undefined : this.#sources.later.get(source);
    return later ?? this.#sameNumber(all, evidence);
  }
  /**
   * The row of the purchase to which the shop gave this number, whatever its mail or its day is. With another total it is
   * that one only where the later of the two says that it corrects the earlier, or the owner says it themselves.
   */
  #sameNumber(all: Values, evidence: readonly Evidence[]): string | null {
    const ids = this.#numbers.get(numberKey(all) ?? '') ?? [];
    const like = Map.groupBy(ids, (id) => likenessOf(this.#held.get(id) ?? {}, all));
    const [same] = like.get('same') ?? [];
    if (same !== undefined) return same;
    const isTheirWord = receiptSource(evidence) === undefined && evidence.some((e) => e.kind === 'owner');
    const now = evidence.find((e) => e.field === undefined);
    const [one, ...more] = (like.get('perhaps') ?? []).filter((id) => {
      const { last, corrected } = this.#sources?.sent.get(id) ?? {};
      const at = now?.sentAt;
      return (
        isTheirWord ||
        (now?.corrects === true && (at === undefined || last === undefined || last <= at)) ||
        (at !== undefined && corrected !== undefined && at < corrected)
      );
    });
    // Of several nobody says which one.
    return one === undefined || more.length > 0 ? null : one;
  }
  /** The first keeps the key: two rows of one key come from a tracker whose key was changed. */
  add(id: string, data: Values, evidence?: readonly Evidence[]): void {
    if (this.#sources !== null) {
      const source = evidence === undefined ? undefined : receiptSource(evidence);
      if (source !== undefined) this.#sources.own.set(id, source);
      for (const e of evidence ?? []) if (e.field === undefined) noteSent(this.#sources.sent, id, e);
      this.#held.set(id, data);
      const number = numberKey(data);
      const same = number === null ? undefined : (this.#numbers.get(number) ?? []);
      if (number !== null && same?.includes(id) === false) this.#numbers.set(number, [...same, id]);
    }
    const own = this.#sources?.own.get(id);
    const key = this.of(data, own);
    if (!this.#by.has(key)) this.#by.set(key, id);
    // Of a picture the owner speaks by its shop, its day and its total.
    const name = this.of(data);
    if (own !== undefined && isPictureKey(own) && !this.#by.has(name)) this.#by.set(name, id);
  }
  move(id: string, from: Values, to: Values): void {
    if (this.#sources?.own.has(id) === true) return this.add(id, to);
    if (this.#by.get(this.of(from)) === id) this.#by.delete(this.of(from));
    this.add(id, to);
  }
}

/** The current row, for an answer to somebody who saw an older one. */
export const inTheWay = (row: RowOf, reason: string): XinuError =>
  new XinuError('conflict', 'the row is another one by now', {
    ...{ reason, id: row.id, rev: row.rev, data: row.data, origin: row.origin },
    removed: row.deletedAt !== null,
  });

interface Way {
  /** Changes to these fields of one row need a single decision. */
  together?: readonly string[];
  /** Asks for many rows at once are collected by the caller. */
  asks?: Ask[];
  keys?: Keys;
  /** Protected fields of a new row are filled: the owner has given the file for it (rule 42). */
  given?: boolean;
  /** Code copies the row out of a file. */
  isList?: boolean;
  /** Out of the list that the owner keeps themselves and has the tracker follow: its values are theirs (L94). */
  isTheirSheet?: boolean;
  /** Code says something about a row beside what it holds, wherever it has it from. */
  isNote?: boolean;
  /** Code writes a field that no bot may write, as the day of the last contact. */
  isCode?: boolean;
  /**
   * Code has read a change of a booking in a mail with its code, from the one that the booking came from (rule 24). Any other
   * change of a trip from outside is a question to the owner, whoever writes it.
   */
  isGenuine?: boolean;
  /**
   * The owner has said it in the message that the run answers, as `orderIn` has found. Then it is done, also where they
   * wrote something themselves, and whatever the bot has read before. It has an Undo.
   */
  isOrdered?: boolean;
  /** Fields of an order whose values came from outside and stand in no word of the owner: they go the ordinary way. */
  unseen?: readonly string[];
  /** All that waits for the owner is one question, with a line for each field. */
  isOneAsk?: boolean;
  /** An ordinary row edit from a device, without a proposal decision. */
  directEdit?: boolean;
  /** The owner is told of it with an Undo in the same transaction, so what was read before holds nothing back (R-709). */
  isTold?: boolean;
  /** A correction by hand stays in the conversation of the figure being reviewed. */
  reviewThread?: string;
}

/** A card that just repeats the row can retire on a direct edit. A correction or fields held
 * only on a card need an explicit decision, even when the row revision has not advanced. */
function requireNoPendingFigure(t: Tx, row: RowOf, isApproving = false): void {
  const pending = t
    .prepare(
      `SELECT 1 FROM proposals WHERE kind = 'tracker_field' AND state = 'open'
       AND source ->> '$.metric.recordId' = ? AND change ->> 'metricRev' = ?
       AND (change ->> 'correction' OR json_array_length(change, '$.asks') > 0) LIMIT 1`,
    )
    .get([row.id, row.rev]);
  // On the card of a document a draft can be corrected: the card then shows what stands in the row, with the rest of it.
  const isHeld = isApproving && (heldOf(t, row.id)?.asks.length ?? 0) > 0;
  if (pending !== undefined || isHeld || correctsInDocument(t, row.id))
    throw new XinuError('conflict', 'review the proposed figure before changing it', {
      reason: 'changed_since',
    });
}

const isByHand = (how: WrittenBy): boolean => how === 'hand' || how === 'taken';
function writtenBy(w: WriteRequest, way: Way): WrittenBy {
  if (way.isList === true) return 'list';
  if (w.said !== undefined) return w.photo === true ? 'photo' : 'said';
  // The device itself is the place that a value typed by hand is from. One that was proposed has another.
  if (w.deviceId !== undefined) return w.evidence.every((e) => e.ref === w.deviceId) ? 'hand' : 'taken';
  return w.runId === undefined ? 'system' : 'run';
}

/** The only writer of rows. */
export class RecordStore {
  readonly #p: StoreParts;
  constructor(p: StoreParts) {
    this.#p = p;
  }

  /** Only look up old results for the message being imported. Undo may restore several messages. */
  keys(r: Reader, c: Collection, evidence?: readonly Evidence[]): Keys {
    const mail = evidence === undefined ? undefined : mailOf(evidence);
    return new Keys(r, c, (runId, ref, digest) =>
      evidence !== undefined && mail?.ref !== ref
        ? undefined
        : originalAccount(r, this.#p.blobs(), runId, ref, digest),
    );
  }

  /** One id for all that one change writes. */
  newChange(): string {
    return this.#p.newId('rec').slice(4);
  }

  /** Lets a change go by the name of the card that offers its Undo. */
  rename(t: Tx, from: string, to: string): void {
    t.prepare('UPDATE record_history SET change_id = ? WHERE change_id = ?').run([to, from]);
    t.prepare('UPDATE collections SET made_by = ? WHERE made_by = ?').run([to, from]);
    renameBehind(t, from, to);
  }

  /** The tracker, made from its template when this is its first row (rule 44). */
  collectionFor(t: Tx, w: { space: string; slug: string; changeId: string } & By): Collection | null {
    return findCollection(t, w.space, w.slug) ?? this.#p.fromTemplate(t, w);
  }

  write(t: Tx, w: WriteRequest, way: Way = {}): WriteResult {
    const changeId = w.changeId ?? this.newChange();
    const by = this.#by(t, w, way);
    // Whatever was made for a write that is refused goes with it.
    return t.savepoint(() => {
      const found = this.collectionFor(t, { space: w.space, slug: w.collection, changeId, ...by });
      const run = w.runId === undefined ? null : runOf(t, w.runId);
      if (run !== null && run.space !== w.space)
        throw new XinuError('policy_blocked', 'a run writes in its own space', { reason: 'space' });
      const isTheirs = w.said !== undefined || w.deviceId !== undefined;
      const c = isTheirs || run === null ? found : requireSight(t, found, w.collection, run.bot);
      if (c === null)
        throw new XinuError('not_found', 'there is no such tracker in this space', {
          collection: w.collection,
        });
      if (!isTheirs && run !== null) requireRight(t, c, run.bot);
      return this.#write(t, c, { ...w, ...by, changeId }, way);
    });
  }

  /** Whose write it is. The owner's word needs a message of theirs or a device in their hand. */
  #by(t: Tx, w: WriteRequest, way: Way): By {
    if (w.said !== undefined) {
      const deviceId =
        w.photo === true ? this.#p.givenOn(t, w.said, w.space) : this.#p.saidOn(t, w.said, w.space);
      if (deviceId === null || w.origin !== 'owner' || w.deviceId !== undefined)
        throw new XinuError('policy_blocked', 'these are not the words of the owner', { reason: 'not_said' });
      return { deviceId };
    }
    if (w.origin === 'owner' && w.deviceId === undefined && way.isTheirSheet !== true)
      throw new XinuError('policy_blocked', 'only the owner writes as the owner', {
        reason: 'not_the_owner',
      });
    return {
      ...(w.deviceId === undefined ? {} : { deviceId: w.deviceId }),
      ...(w.runId === undefined ? {} : { runId: w.runId }),
    };
  }

  #write(t: Tx, found: Collection, asked: WriteRequest & { changeId: string }, way: Way): WriteResult {
    const { runId, deviceId, said, changeId } = asked;
    const c = this.#p.guarded(t, found, {
      ...{ row: { ...asked.key, ...asked.values }, changeId },
      ...(runId === undefined ? {} : { runId }),
      ...(deviceId === undefined ? {} : { deviceId }),
      ...(said === undefined ? {} : { said }),
    });
    // Whoever asks knew it as it was before.
    const w =
      c.schema.private && !found.schema.private
        ? { ...asked, labels: { ...asked.labels, private: true } }
        : asked;
    const { schema } = c;
    for (const f of Object.keys({ ...w.key, ...w.values }))
      // Not even in a clean run: only the owner says that something is approved (rule 34).
      if (
        way.isCode !== true &&
        way.isOrdered !== true &&
        schema.owner_only.includes(f) &&
        (w.deviceId === undefined || w.said !== undefined)
      )
        throw new XinuError('policy_blocked', `only the owner sets ${f}. ${IF_SAID}`, {
          reason: 'owner_only',
          field: f,
        });
    const checked = { key: checkedValues(c, w.key), values: checkedValues(c, w.values) };
    const keyFields = keyFieldsOf(c);
    const odd = Object.keys(checked.key).find((k) => !keyFields.includes(k));
    if (odd !== undefined) refuse(odd, 'is no field of the key');
    const how = writtenBy(w, way);
    const keeper = this.#p.keeperOf(c.slug, how);
    const named = w.recordId === undefined ? null : this.#byId(t, c, w.recordId);
    const { key, values: given } =
      keeper?.row(t, {
        ...{ ...checked, collection: c, by: how, now: named?.data ?? null },
        ...(w.runId === undefined ? {} : { runId: w.runId }),
        ...(w.said === undefined ? {} : { said: w.said }),
        ...(w.order === undefined ? {} : { order: w.order }),
      }) ?? checked;
    const thread = threadOfRun(t, w.runId) ?? threadOfMessage(t, w.said);
    const values = cleaned(t, given, thread);
    this.#requirePeople(t, c, { ...key, ...values });

    const row = named ?? this.#byKey(t, c, { key, values, evidence: w.evidence }, way);
    if (row === null && w.recordId === undefined && w.rev !== undefined)
      throw new XinuError('conflict', 'the row is not there any more', { reason: 'removed' });
    if (row !== null && w.rev !== undefined && row.rev !== w.rev) throw inTheWay(row, 'changed_since');
    // A new row by hand, and there is one: the owner has not seen what they would write over.
    if (row !== null && w.recordId === undefined && w.deviceId !== undefined && w.said === undefined)
      throw inTheWay(row, 'exists');
    if (row !== null && !isByHand(how) && keeper?.isOlder(row.data, values) === true)
      return {
        record: { id: row.id, rev: row.rev, change: 'unchanged' },
        ...{ proposals: [], empty: [], older: true },
      };
    // A second source of one purchase, as the reminder of an invoice, tells more of the same row.
    const more = row === null || named !== null ? null : this.#moreOf(t, c, row, { ...w, key, values });
    const wanted =
      row === null
        ? { ...cleaned(t, key, thread), ...values }
        : more === null
          ? values
          : cleaned(t, more, thread);
    if (row === null && keyFields.every((k) => isEmpty(wanted[k])))
      refuse(schema.key[0] ?? 'key', 'has to say which row it is');

    const was: Values = row?.data ?? {};
    const by = row === null ? new Map<string, Revision>() : deciders(revisionsOf(t, row.id));
    const [take, asks, empty]: [Values, Omit<Ask, 'recordId'>[], string[]] = [{}, [], []];
    const evidence: Evidence[] = w.evidence.filter((e) => e.field === undefined);
    // What the owner approved stays as they approved it, whoever wants it otherwise. Code counts beside it.
    const drafts = keepsDrafts(c);
    const figure = c.slug === FIGURES && drafts;
    const stands =
      drafts && isApproved(was) && (figure ? !isByHand(how) : !isOwner(w.origin) && w.origin !== 'system');
    const together = way.together ?? [];
    const waitsTogether = together.some(
      (field) =>
        field in wanted &&
        !same(was[field] ?? null, wanted[field] ?? null) &&
        (by.get(field)?.origin === 'owner' || schema.protected.includes(field)),
    );
    // Who types what somebody else has just put there says that it holds. From then on it is their word.
    const makesTheirs = (field: string): boolean =>
      way.directEdit === true && !drafts && !isEmpty(was[field]) && by.get(field)?.origin !== 'owner';
    const snapshot = Object.fromEntries(together.map((field) => [field, was[field] ?? null]));
    for (const [field, after] of Object.entries(wanted)) {
      const before = was[field] ?? null;
      if (same(before, after) && !makesTheirs(field)) continue;
      const isKey = row === null && schema.key.includes(field);
      const isProtected = schema.protected.includes(field);
      let own = w.evidence.filter((e) => e.field === field);
      if (isProtected && own.length === 0 && (isKey || isOwner(w.origin)))
        own = w.evidence.slice(0, 1).map((e) => ({ ...e, field }));
      if (isProtected && own.length === 0) {
        empty.push(field);
        continue;
      }
      const linked = waitsTogether && together.includes(field);
      const theirs = linked || by.get(field)?.origin === 'owner';
      const fromOutside =
        way.isNote !== true && (w.origin === 'untrusted' || w.origin === 'imported' || w.labels.untrusted);
      const ofBooking = row !== null && c.slug === TRIPS && way.isGenuine !== true;
      const waits =
        (way.isOrdered !== true || way.unseen?.includes(field) === true) &&
        (stands ||
          (!isOwner(w.origin) &&
            !isKey &&
            fromOutside &&
            (theirs || ofBooking || (isProtected && !(row === null && way.given === true)))));
      const because = w.because?.[field];
      if (waits)
        asks.push({
          ...{ field, before, after, origin: w.origin, labels: w.labels },
          ...(linked ? { together: snapshot } : {}),
          evidence: own.length > 0 ? own : evidence,
          ...(because === undefined ? {} : { because }),
        });
      else {
        take[field] = after;
        evidence.push(...own);
      }
    }
    if (evidence.length === 0 && Object.keys(take).length > 0)
      throw new XinuError('invalid_argument', 'a value needs a place that it is from', { field: 'evidence' });

    // A legacy draft can gain a correction between the device's last read and any direct decision.
    const directChange = way.directEdit === true && Object.keys(take).length > 0;
    if (figure && row !== null && directChange && (!isApproved(was) || isApproved(wanted)))
      requireNoPendingFigure(t, row, isApproved(wanted));
    // What stood on the card of its document alone goes on there.
    const held = figure && row !== null && !isApproved(was) ? heldOf(t, row.id) : null;
    let record = this.#put(t, c, { ...w, take, evidence, row }, way);
    // It changes nothing, and is kept as one more place that the row is from. The next time it is known.
    if (
      row !== null &&
      more !== null &&
      record.change === 'unchanged' &&
      receiptSource(evidence) !== undefined
    ) {
      const { rev } = this.revise(t, { ...w, id: row.id, data: row.data, before: {}, after: {}, evidence });
      record = { ...record, rev };
    }
    // What the owner says changes a row of it, so they go on with it. A new row says so whoever writes it.
    if (record.change === 'changed' && w.said !== undefined) bringBack(t, c, this.#p.clock.now());
    const fresh = asks.map((a) => ({ ...a, recordId: record.id }));
    const isTaken = (field: string): boolean =>
      field in take || fresh.some((a) => a.field === field) || isApproved({ ...was, ...take });
    const waiting = [...fresh, ...(held?.asks ?? []).filter((a) => !isTaken(a.field))];
    const from = w.runId === undefined ? {} : { runId: w.runId };
    if (figure && (record.change !== 'unchanged' || waiting.length > 0)) {
      const current = findRow(t, record.id);
      if (current === null) throw new XinuError('not_found', 'there is no such figure');
      const proposals = offerFigure(t, this.#p.proposals(), c, current, waiting, {
        ...(held?.threadId === undefined ? {} : { threadId: held.threadId }),
        ...from,
        correction: record.change === 'unchanged',
        ...(way.reviewThread === undefined ? {} : { threadId: way.reviewThread }),
      });
      return { record, proposals, empty };
    }
    if (way.asks !== undefined) way.asks.push(...waiting);
    const ask = (all: Ask[]): string[] => {
      const id = askOwner(t, this.#p.proposals(), c, all, from);
      return id === null ? [] : [id];
    };
    const linked = way.isOneAsk === true ? waiting : waiting.filter((a) => a.together !== undefined);
    const proposals =
      way.asks === undefined
        ? waiting.flatMap((a) => {
            if (way.isOneAsk !== true && a.together === undefined) return ask([a]);
            return a === linked[0] ? ask(linked) : [];
          })
        : [];
    return { record, proposals, empty };
  }

  #put(
    t: Tx,
    c: Collection,
    w: WriteRequest & { changeId: string; take: Values; row: RowOf | null },
    way: Way,
  ): Written {
    const { row, take } = w;
    if (row !== null && Object.keys(take).length === 0)
      return { id: row.id, rev: row.rev, change: 'unchanged' };
    const data = withValues(row?.data ?? {}, take);
    const keyFields = keyFieldsOf(c);
    if (row !== null && keyFields.some((k) => k in take)) {
      const other = (way.keys ?? new Keys(t, c)).find(data, row.id);
      if (other !== null && other !== row.id)
        throw new XinuError('conflict', 'another row has this key', { reason: 'key_taken', id: other });
      if (keyFields.every((k) => isEmpty(data[k])))
        refuse(c.schema.key[0] ?? 'key', 'has to say which row it is');
    }
    const id = row?.id ?? this.#p.newId('rec');
    if (row === null) {
      t.prepare(
        `INSERT INTO records (id, space, collection, data, rev, origin, labels, updated_at, created_at)
         VALUES (?, ?, ?, '{}', 0, ?, '{}', ?, ?)`,
      ).run([id, c.space, c.slug, w.origin, this.#p.clock.now(), this.#p.clock.now()]);
      way.keys?.add(id, data, w.evidence);
      // Whoever goes on with it keeps it.
      bringBack(t, c, this.#p.clock.now());
    } else way.keys?.move(id, row.data, data);
    const before =
      row === null ? null : Object.fromEntries(Object.keys(take).map((f) => [f, row.data[f] ?? null]));
    const after = row === null ? withValues({}, take) : take;
    const { rev } = this.revise(t, { ...w, id, data, before, after });
    return { id, rev, change: row === null ? 'added' : 'changed' };
  }

  /** The row, its revision and the event, in one transaction (rule 4). */
  revise(
    t: Tx,
    w: {
      id: string;
      data: Values;
      before: Values | null;
      after: Values | null;
      origin: Origin;
      labels: Labels;
      evidence: readonly Evidence[];
      changeId: string;
    } & By,
  ): { rev: number; revision: string } {
    const now = this.#p.clock.now();
    const row = findRow(t, w.id);
    if (row === null) throw new XinuError('not_found', 'there is no such row');
    const [rev, revision] = [row.rev + 1, this.newChange()];
    t.prepare(
      'UPDATE records SET data = ?, rev = ?, deleted_at = ?, updated_at = ?, updated_by_run = ? WHERE id = ?',
    ).run([...[JSON.stringify(w.data), rev, w.after === null ? now : null, now, w.runId ?? null, w.id]]);
    FAULT: fault('tracker_after_row');
    t.prepare(
      `INSERT INTO record_history (id, record_id, rev, before, after, evidence, run_id, device_id, change_id, origin,
         labels, at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[revision, w.id, rev, JSON.stringify(w.before), JSON.stringify(w.after), JSON.stringify(w.evidence)],
      ...[w.runId ?? null, w.deviceId ?? null, w.changeId, w.origin, JSON.stringify(w.labels), now, now],
    ]);
    FAULT: fault('tracker_after_history');
    settle(t, w.id);
    if (row.collection === FIGURES && row.rev > 0) lapseFigures(t, this.#p.proposals(), w.id);
    if (row.collection === TRIPS)
      refreshTrips(t, row.space, textOf(row.data['trip']), w.after === null ? '' : textOf(w.data['trip']));
    t.append({
      type: 'record.changed',
      payload: { space: row.space, collection: row.collection, recordId: w.id, rev },
    });
    FAULT: fault('tracker_after_event');
    return { rev, revision };
  }

  /** Reopen the review that belonged to the revision restored by Undo. */
  restoreReview(t: Tx, c: Collection, id: string, priorRev: number): void {
    if (c.slug === FIGURES && keepsDrafts(c)) restoreFigure(t, this.#p.proposals(), c, id, priorRev);
  }

  /** Whether something in this row is as the owner wrote it. */
  #isTheirs(t: Tx, id: string): boolean {
    return [...deciders(revisionsOf(t, id)).values()].some((x) => x.origin === 'owner');
  }
  /** Rule 5: the row stays with its history, and Undo brings it back. */
  remove(
    t: Tx,
    c: Collection,
    w: {
      recordId: string;
      rev?: number;
      origin: Origin;
      labels: Labels;
      evidence: Evidence[];
      changeId?: string;
    } & By,
    way: Pick<Way, 'directEdit' | 'isOrdered' | 'isTold'> = {},
  ): Written {
    const row = this.#byId(t, c, w.recordId);
    if (w.rev !== undefined && row.rev !== w.rev) throw inTheWay(row, 'changed_since');
    if (way.directEdit === true && c.slug === FIGURES && keepsDrafts(c)) requireNoPendingFigure(t, row);
    const fromOutside = way.isTold !== true && (w.origin === 'untrusted' || w.labels.untrusted);
    // Taking a row away would replace all that the owner wrote in it (rule 12).
    const isByOwner = isOwner(w.origin) || way.isOrdered === true;
    if (
      !isByOwner &&
      ((fromOutside && this.#isTheirs(t, row.id)) || (keepsDrafts(c) && isApproved(row.data)))
    )
      throw new XinuError('policy_blocked', `the owner has written in this row. ${IF_SAID}`, {
        reason: 'owner_values',
      });
    if (c.slug === TRIPS && !(isByOwner && (w.deviceId !== undefined || way.isOrdered === true)))
      throw new XinuError('policy_blocked', `no booking goes on its own. ${IF_SAID}`, { reason: 'booking' });
    const { rev } = this.revise(t, {
      ...{
        ...w,
        id: row.id,
        data: row.data,
        before: {},
        after: null,
        changeId: w.changeId ?? this.newChange(),
      },
    });
    return { id: row.id, rev, change: 'removed' };
  }

  /** Code brings back a row that it had removed itself. Its values keep the places that they are from. */
  back(t: Tx, id: string, changeId: string): void {
    const row = findRow(t, id);
    if (row === null || row.deletedAt === null) return;
    const { data, labels } = row;
    this.revise(t, { id, data, before: null, after: {}, origin: 'system', labels, evidence: [], changeId });
  }

  #byId(t: Tx, c: Collection, id: string): RowOf {
    const row = findRow(t, id);
    if (row === null || row.space !== c.space || row.collection !== c.slug)
      throw new XinuError('not_found', 'there is no such row');
    if (row.deletedAt !== null) throw inTheWay(row, 'removed');
    return row;
  }
  #byKey(t: Tx, c: Collection, w: Pick<WriteRequest, 'key' | 'values' | 'evidence'>, way: Way): RowOf | null {
    const isList = way.isTheirSheet === true || way.isList === true;
    const keys = way.keys ?? this.keys(t, c, w.evidence);
    const id = keys.forWrite(w.key, w.values, w.evidence, { isList });
    return id === null ? null : findRow(t, id);
  }
  /**
   * What a write gives to the row of a purchase that is there already, when it comes from another place than those that the
   * row is from. Null: it is from one of them, or names the row as every other write does.
   */
  #moreOf(
    t: Tx,
    c: Collection,
    row: RowOf,
    { key, values, evidence }: Pick<WriteRequest, 'key' | 'values' | 'evidence'>,
  ): Values | null {
    if (!isReceipts(c)) return null;
    const source = receiptSource(evidence);
    const given = { ...values, ...key };
    const isNamed = keyFieldsOf(c).every((k) => isEmpty(given[k]) || sameKey(given[k], row.data[k]));
    if (source === undefined && isNamed) return null;
    const from = revisionsOf(t, row.id).flatMap((x) =>
      x.undoneBy === null || x.rev === 1 ? x.evidence : [],
    );
    // Older rows do not say of which account their mail was.
    const mail = mailOf(evidence);
    const isIt = (e: Evidence): boolean =>
      receiptSource([e]) === source || (mail?.ref === e.ref && e.kind === 'mail' && e.account === undefined);
    if (source !== undefined && from.some(isIt)) return null;
    // What the owner says themselves is the newest word, also of the day.
    if (source === undefined)
      return Object.fromEntries(
        Object.entries(given).filter(
          ([f, v]) => f in values || (f !== 'shop' && f !== 'number' && !isEmpty(v)),
        ),
      );
    const sent = (all: readonly Evidence[]): number | null =>
      all.reduce<number | null>(
        (n, e) => (e.sentAt === undefined ? n : Math.max(n ?? e.sentAt, e.sentAt)),
        null,
      );
    return broughtUpToDate({ data: row.data, sentAt: sent(from) }, { data: given, sentAt: sent(evidence) });
  }
  /** A person is one of the same space. */
  #requirePeople(t: Tx, c: Collection, values: Values): void {
    for (const [name, v] of Object.entries(values))
      if (
        fieldIn(c, name)?.type === 'person' &&
        !isEmpty(v) &&
        t.prepare('SELECT 1 AS n FROM entities WHERE id = ? AND space = ?').get([textOf(v), c.space]) ===
          undefined
      )
        refuse(name, 'is a person that this space does not know');
  }
}

/** For the bot that has not said by whose word it does this. */
const IF_SAID =
  'If they told you to, call again with said: their whole sentence, exactly as they wrote it. Words from earlier in the talk ask them on a card';
const isOwner = (o: Origin): boolean => o === 'owner';

/** The data with these values; what is empty is not there. */
export const withValues = (data: Values, values: Values): Values =>
  Object.fromEntries(Object.entries({ ...data, ...values }).filter(([, v]) => !isEmpty(v)));

/** No secret is kept in a row. An amount or a day holds none. */
const cleaned = (t: Tx, values: Values, thread: string | null): Values =>
  Object.fromEntries(
    Object.entries(values).map(([k, v]): [string, Json] => [
      k,
      typeof v === 'string' ? t.clean(v, thread) : (v ?? null),
    ]),
  );

/** Works out again whose word a row is and what it may be shown to. */
export function settle(t: Tx, id: string): void {
  const row = findRow(t, id);
  if (row === null) return;
  const { origin, labels } = standing(row.data, deciders(revisionsOf(t, id)));
  t.prepare('UPDATE records SET origin = ?, labels = ? WHERE id = ?').run([
    origin,
    JSON.stringify(labels),
    id,
  ]);
}
