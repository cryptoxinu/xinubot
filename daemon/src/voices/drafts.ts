import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ActionState, Json, JsonObject, Labels } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Row, Store, Tx } from '../store/index.ts';
import { requiresProof } from '../policy/closed-app.ts';
import { unionLabels } from '../store/tx.ts';
import type { ClaimState } from './claims.ts';
import { cardBody, handoffOf, sendingOf, wholeText } from './card.ts';
import { cardPart } from './ports.ts';
import { statedOf } from './stated.ts';
import { isOwners, lastEvent } from './owner-acts.ts';
import type { StyleEvents } from './style-events.ts';
import type { Attachment, Draft, DraftContext, DraftState, LintReport, ThreadRef } from './types.ts';
import { sayWhatWaits } from './who-waits.ts';
import { without } from './without.ts';

/** Seven days from the last edit (contracts, section 11). */
export const KEEPS_FOR = 7 * 86_400_000;
export { isOwners };
/** A bot is to send it by itself, and it waits for the owner alone: for their word on who writes, or in a talk of theirs. */
export const isHeld = ({ context: c }: Pick<Draft, 'context'>): boolean =>
  c.toGo !== undefined &&
  (c.toGo.closed !== undefined || c.toGo.held === true || c.asksWho !== undefined || c.takenOver === true);
export const isAlive = (s: DraftState): boolean => s === 'open' || s === 'prepared' || s === 'handed_off';

const REVIEW_WARNINGS = ['other_draft', 'you_replied', 'thread_moved'] as const;
type ReviewWarning = (typeof REVIEW_WARNINGS)[number];
export const isReviewWarning = (reason: string | undefined): reason is ReviewWarning =>
  REVIEW_WARNINGS.some((flag) => flag === reason);
export type Change = 'edit' | 'discard' | 'expire' | ReviewWarning;
/** Recheck permissions, but X's refusal to let a program reply belongs to the destination. */
export function contextAfterReopen(d: Draft): DraftContext {
  const context = without(d.context, 'copies');
  return d.channel === 'x' && context.canSend === 'copy_only' ? context : without(context, 'canSend');
}
export function contextAfterEdit(d: Draft): DraftContext {
  return without(contextAfterReopen(d), 'notSent');
}
/** A stored file with the name that it goes out under. */
export type StoredFile = Required<Attachment>;
export interface Drafts {
  get(id: string): Draft;
  read(r: Reader, id: string): Draft;
  textOf(r: Reader, d: Draft): string;
  labelsOf(r: Reader, d: Draft): Labels;
  /** What it is, by the action that is linked to it. */
  stateOf(r: Reader, d: Draft): DraftState;
  /** Whether its card says exactly this, for this place: a secret in it is kept from every card. */
  shows(r: Reader, d: Draft, text: string): boolean;
  /** As a device needs it that has seen an older one. */
  stored(r: Reader, d: Draft): JsonObject;
  mustBeAt(r: Reader, d: Draft, rev: unknown): void;
  others(r: Reader, d: Draft): Draft[];
  /** A new one with a card of its own. */
  add(t: Tx, n: NewDraft): Draft;
  save(
    t: Tx,
    next: Draft,
    o?: { text?: string; labels?: Labels; card?: 'later' },
  ): { d: Draft; body: ReturnType<typeof cardBody> };
  /**
   * What binds a file to a draft before it is there: the draft as it is at this revision, and to whom it goes. Throws
   * unless it is one of this conversation that can still be changed.
   */
  boundTo(
    r: Reader,
    q: { draftId: string; rev: number; space: string; threadId: string },
  ): { audience: string };
  /** Puts a file along with a draft that is still as it was bound. The draft is another one then, so nobody has approved it. */
  attach(
    t: Tx,
    to: { draftId: string; rev: number; audience: string },
    file: StoredFile,
    labels: Labels,
  ): { rev: number };
  /** Tells the other parts first, which may refuse it. The draft as they leave it: a send that waited is taken back. */
  changes(t: Tx, d: Draft, change: Change): Draft;
  /** The owner has switched sending on for this account: what met the switch at its last try can be tried again. */
  mayGoAgain(t: Tx, accountId: string): void;
  /** Ends a held draft after the owner answered its thread elsewhere. */
  withdraw(t: Tx, d: Draft): void;
  /** Blanks what it says. A draft that nobody has sent is discarded with it (R-130). */
  purge(t: Tx, id: string, tombstoneId: string): void;
  /** In `wire`: runs in the transaction of the change. What it throws refuses the change. */
  onChange(fn: (t: Tx, d: Draft, change: Change) => void): void;
  /** In `wire`: runs in the transaction of a purge, whether the words went by it or a moment before. */
  onPurge(fn: (t: Tx, draftId: string) => void): void;
}
export type NewDraft = Omit<
  Draft,
  'id' | 'cardId' | 'textBlob' | 'rev' | 'state' | 'actionId' | 'editedAt' | 'createdAt'
> & {
  text: string;
  stepId: string;
  labels: Labels;
};

const json = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const maybeText = (v: unknown): string | null => (typeof v === 'string' ? v : null);
function draftOf(r: Row): Draft {
  const s = (key: string): string => String(r[key]);
  return {
    ...{ id: s('id'), cardId: s('card_id'), threadId: s('thread_id'), runId: s('run_id') },
    ...{ intentId: s('intent_id'), bot: s('bot'), space: s('space'), channel: s('channel') },
    ...{ accountId: s('account_id'), target: json<Json>(r['target']), textBlob: s('text_blob') },
    ...{ withSignature: r['with_signature'] === 1, language: s('language') },
    ...{ newestMessageId: maybeText(r['newest_message_id']), claims: json<Json[]>(r['claims']) },
    ...{ voice: s('voice'), voiceVersion: Number(r['voice_version']), voiceReason: s('voice_reason') },
    ...{ threadAudience: maybeText(r['thread_audience']), exemplarIds: json<string[]>(r['exemplar_ids']) },
    ...{ model: s('model'), modelRevision: s('model_revision'), lintVersion: Number(r['lint_version']) },
    ...{ lint: json<LintReport>(r['lint']), state: s('state') as DraftState },
    ...{ actionId: maybeText(r['action_id']), editedAt: Number(r['edited_at']), rev: Number(r['rev']) },
    ...{ createdAt: Number(r['created_at']), context: json<DraftContext>(r['context']) },
  };
}
/** What a draft is while an action is linked to it (L13b). One that is over leaves it to its editor again. */
const BY_ACTION: Readonly<Record<ActionState, DraftState>> = {
  ...{ proposed: 'prepared', approved: 'prepared' },
  ...{ dispatched: 'sending', unconfirmed: 'sending', confirmed: 'sent' },
  ...{ refused: 'open', expired: 'open', superseded: 'open', failed: 'open' },
};
/** To whom a draft goes and in which tone, as one word that changes with either. */
const audienceOf = (d: Draft): string =>
  createHash('sha256')
    .update(JSON.stringify([d.accountId, d.target, d.threadAudience]))
    .digest('hex');
function filesOf(d: Draft): Attachment[] {
  const { attachments } = d.target as { attachments?: Attachment[] };
  if (attachments === undefined)
    throw new XinuError('unsupported', 'no file can go with a draft of this kind');
  return attachments;
}
/** Its words were purged, so nothing can be read from it or done with it. */
const isBlank = (d: Draft): boolean => d.textBlob.startsWith('purged:');

/** Within an account, only drafts without a conversation can meet by their sole recipient. */
function groupOf({ accountId, context: { conversation, recipients } }: Draft) {
  const handle = conversation === undefined && recipients.length === 1 ? recipients[0]?.handle : undefined;
  return { accountId, conversation: conversation ?? null, handle: handle ?? null };
}

/** What the signing sheet would ask the owner to review if its device had already caught up. */
function newWarning(before: DraftContext, next: DraftContext): ReviewWarning | undefined {
  return REVIEW_WARNINGS.find((flag) => {
    const present = next.flags.includes(flag);
    if (present && !before.flags.includes(flag)) return true;
    if (flag === 'you_replied') return present && before.replySource !== next.replySource;
    return next.notes.some(
      (n) => n.flag === flag && !before.notes.some((old) => old.flag === flag && old.text === n.text),
    );
  });
}

export interface DraftParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  store: () => Store;
  blobs: () => BlobStore;
  styles: StyleEvents;
  /** What the owner calls a bot. */
  nameOf: (r: Reader, bot: string) => string;
  /** The audiences that a space knows, for the card. */
  choices: (space: string) => string[];
}

/** The rows and their cards. Every change of a draft goes through here, and its card always says the same. */
export class StoredDrafts implements Drafts {
  readonly #o: DraftParts;
  readonly #listeners: ((t: Tx, d: Draft, change: Change) => void)[] = [];
  readonly #purged: ((t: Tx, draftId: string) => void)[] = [];

  constructor(o: DraftParts) {
    this.#o = o;
  }

  get(id: string): Draft {
    return this.#o.store().readTx((r) => this.read(r, id));
  }
  onChange(fn: (t: Tx, d: Draft, change: Change) => void): void {
    this.#listeners.push(fn);
  }

  onPurge(fn: (t: Tx, draftId: string) => void): void {
    this.#purged.push(fn);
  }

  read(r: Reader, id: string): Draft {
    return this.#one(r, 'id = ?', id) ?? gone();
  }
  /** That a card shows now. A card from before a reopening shows none. */
  ofCard(r: Reader, cardId: string): Draft {
    return this.#one(r, 'card_id = ?', cardId) ?? gone();
  }
  /** That a step has made or written again, so that the step does it once. */
  ofStep(r: Reader, stepId: string): Draft | null {
    return this.#one(r, "?1 IN (step_id, context ->> 'step')", stepId);
  }
  #one(r: Reader, where: string, value: string): Draft | null {
    const row = r.prepare(`SELECT * FROM drafts WHERE ${where}`).get([value]);
    if (row === undefined) return null;
    const d = draftOf(row);
    return isBlank(d) ? null : d;
  }
  /** That a send is of. */
  ofAction(r: Reader, actionId: string): Draft | null {
    return this.#one(r, 'action_id = ?', actionId);
  }
  /** All that can still be changed or sent. */
  alive(r: Reader): Draft[] {
    return r
      .prepare("SELECT * FROM drafts WHERE state IN ('open', 'prepared') ORDER BY id")
      .all([])
      .map(draftOf)
      .filter((d) => !isBlank(d) && ['open', 'prepared'].includes(this.stateOf(r, d)));
  }
  /** Those of one conversation, or to one person where there is none. */
  others(r: Reader, d: Draft): Draft[] {
    const { accountId, conversation, handle } = groupOf(d);
    const rows = r
      .prepare(
        `SELECT * FROM drafts WHERE account_id = ?1 AND id <> ?2 AND state IN ('open', 'prepared', 'handed_off')
           AND (?3 IS NOT NULL AND context ->> 'conversation' = ?3
             OR ?3 IS NULL AND ?4 IS NOT NULL AND context ->> 'conversation' IS NULL
               AND json_array_length(context, '$.recipients') = 1 AND context ->> '$.recipients[0].handle' = ?4)
         ORDER BY id`,
      )
      .all([accountId, d.id, conversation, handle]);
    return rows.map(draftOf).filter((o) => !isBlank(o));
  }
  /** The text as it stands on its card. */
  textOf(r: Reader, d: Draft): string {
    const row = r.prepare("SELECT body ->> 'text' AS text FROM cards WHERE id = ?").get([d.cardId]);
    return typeof row?.['text'] === 'string' ? row['text'] : gone();
  }
  labelsOf(r: Reader, d: Draft): Labels {
    const row = r.prepare('SELECT labels FROM cards WHERE id = ?').get([d.cardId]);
    return json<Labels>(row?.['labels']);
  }

  stateOf(r: Reader, d: Draft): DraftState {
    if (d.actionId === null || !['open', 'prepared', 'sending'].includes(d.state)) return d.state;
    const row = r.prepare('SELECT state FROM actions WHERE id = ?').get([d.actionId]);
    return row === undefined ? d.state : BY_ACTION[row['state'] as ActionState];
  }
  /**
   * Throws `conflict`, with the draft as it is, unless it can be changed and the device saw it as it is. It goes by the
   * linked action, so that a send whose draft could not be written down makes nothing editable (rule 30).
   */
  mustBeAt(r: Reader, d: Draft, rev: unknown): void {
    const state = this.stateOf(r, d);
    if (state === 'open' || state === 'prepared') {
      if (rev === d.rev) return;
      throw new XinuError('conflict', 'the draft has changed since', this.stored(r, d));
    }
    const handoff = handoffOf(r, d);
    throw new XinuError('conflict', `the draft is ${state.replace('_', ' ')}`, {
      ...{ ...this.stored(r, d), state },
      ...(handoff === undefined ? {} : { handoff: { ...handoff } }),
    });
  }
  shows(r: Reader, d: Draft, text: string): boolean {
    const row = r.prepare(
      "SELECT body ->> 'text' AS text, body -> 'target' AS target FROM cards WHERE id = ?",
    );
    const card = row.get([d.cardId]);
    if (card?.['text'] !== text) return false;
    return canonicalJson(json<Json>(card['target'])) === canonicalJson(d.target);
  }
  stored(r: Reader, d: Draft): JsonObject {
    const { subject } = d.context;
    return {
      ...{ rev: d.rev, text: this.textOf(r, d), target: d.target, editedAt: d.editedAt },
      ...(subject === undefined ? {} : { subject }),
    };
  }

  add(t: Tx, n: NewDraft): Draft {
    const { text, stepId, labels, ...rest } = n;
    const now = this.#o.clock.now();
    const [id, cardId] = [this.#o.newId('drf'), this.#o.newId('crd')];
    const textBlob = this.keep(t, text, labels);
    const d = this.#relate(t, {
      ...{
        ...rest,
        id,
        cardId,
        textBlob,
        rev: 1,
        state: 'open',
        actionId: null,
        editedAt: now,
        createdAt: now,
      },
    });
    t.prepare(
      `INSERT INTO drafts (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
         with_signature, language, newest_message_id, claims, voice, voice_version, voice_reason, thread_audience,
         exemplar_ids, model, model_revision, lint_version, lint, state, edited_at, rev, created_at, step_id, context)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, cardId, d.threadId, d.runId, d.intentId, d.bot, d.space, d.channel, d.accountId],
      ...[JSON.stringify(d.target), textBlob, d.withSignature ? 1 : 0, d.language, d.newestMessageId],
      ...[JSON.stringify(d.claims), d.voice, d.voiceVersion, d.voiceReason, d.threadAudience],
      ...[JSON.stringify(d.exemplarIds), d.model, d.modelRevision, d.lintVersion, JSON.stringify(d.lint)],
      ...[d.state, now, 1, now, stepId, JSON.stringify(d.context)],
    ]);
    this.#putCard(t, d, text, labels);
    this.#tell(t, d);
    return d;
  }
  #bodyOf(t: Tx, d: Draft, text: string, labels: Labels): ReturnType<typeof cardBody> {
    const stated = statedOf(t, d, wholeText(text, d));
    // Of one that is over they would say what is so today, and not what was so when it went.
    const now = isAlive(d.state) ? stated : { ...stated, facts: [] };
    const body = cardBody(d, text, this.#o.choices(d.space), sendingOf(t, d), now);
    return { ...body, ...cardPart(d.channel)?.(t, d, text, labels) };
  }
  #putCard(t: Tx, d: Draft, text: string, labels: Labels): void {
    const body = this.#bodyOf(t, d, text, labels);
    t.putCard({
      ...{ id: d.cardId, threadId: d.threadId, runId: d.runId, createdBy: 'engine', labels },
      ...{ kind: 'draft', body },
    });
  }
  /** A text of a draft among the bytes, with one reference of the caller's. */
  keep(t: Tx, text: string, labels: Labels): string {
    const { sha256 } = this.#o
      .blobs()
      .putIn(t, Buffer.from(text), { mediaType: 'text/plain; charset=utf-8', origin: 'agent', labels });
    this.#o.blobs().addRef(t, sha256);
    return sha256;
  }

  /**
   * Puts down what has changed. `text` only when that did: then the row gets new bytes and the next `rev`. `card` keeps
   * the card out of it, for an answer that settles it with the body that comes back.
   */
  save(
    t: Tx,
    next: Draft,
    o: { text?: string; labels?: Labels; card?: 'later' } = {},
  ): { d: Draft; body: ReturnType<typeof cardBody> } {
    const before = this.read(t, next.id);
    const labels = o.labels ?? this.labelsOf(t, before);
    const old = this.textOf(t, before);
    const isNew = o.text !== undefined && o.text !== old;
    const related = this.#updateGroup(t, before, next);
    const d = isNew ? { ...related, textBlob: this.keep(t, o.text ?? '', labels) } : related;
    t.prepare(
      `UPDATE drafts SET card_id = ?, target = ?, text_blob = ?, with_signature = ?, language = ?, newest_message_id = ?,
         claims = ?, voice = ?, voice_version = ?, voice_reason = ?, thread_audience = ?, exemplar_ids = ?, model = ?,
         model_revision = ?, lint_version = ?, lint = ?, state = ?, edited_at = ?, rev = ?, context = ?, account_id = ?, channel = ?, action_id = ?
       WHERE id = ?`,
    ).run([
      ...[
        d.cardId,
        JSON.stringify(d.target),
        d.textBlob,
        d.withSignature ? 1 : 0,
        d.language,
        d.newestMessageId,
      ],
      ...[JSON.stringify(d.claims), d.voice, d.voiceVersion, d.voiceReason, d.threadAudience],
      ...[JSON.stringify(d.exemplarIds), d.model, d.modelRevision, d.lintVersion, JSON.stringify(d.lint)],
      ...[d.state, d.editedAt, d.rev, JSON.stringify(d.context), d.accountId, d.channel, d.actionId, d.id],
    ]);
    if (isNew) this.#o.blobs().dropRef(t, before.textBlob);
    this.#o.styles.narrow(t, d);
    const body = this.#bodyOf(t, d, o.text ?? old, labels);
    if (d.cardId !== before.cardId) this.#putCard(t, d, o.text ?? old, labels);
    else if (o.card !== 'later')
      t.updateCard(d.cardId, { body, ...(o.labels === undefined ? {} : { labels: o.labels }) });
    this.#tell(t, d);
    // It may have been the last one there that waited for the owner's word.
    if (isHeld(before) && before.context.askedIn !== undefined) sayWhatWaits(t, before.context.askedIn);
    return { d, body };
  }
  #updateGroup(t: Tx, before: Draft, next: Draft): Draft {
    const moved = !isDeepStrictEqual(groupOf(before), groupOf(next)) || isHeld(before) !== isHeld(next);
    // Both queries exclude this draft. Its old peers lose it and its new peers see it in this transaction.
    if (moved && isAlive(before.state)) this.#relate(t, before, false);
    // Superseding a proposal reopens its draft without changing the group. Do not recurse on that save.
    const reopened = before.state === 'prepared' && next.state === 'open';
    const d = moved || (before.state !== next.state && !reopened) ? this.#relate(t, next) : next;
    // A new proposal shows these warnings in its answer. Only an existing one could have missed them.
    if (d.state !== 'prepared' || d.actionId === null || d.actionId !== before.actionId) return d;
    const warning = newWarning(before.context, d.context);
    if (warning === undefined) return d;
    const { state, actionId } = this.changes(t, before, warning);
    return actionId === before.actionId ? d : { ...d, state, actionId };
  }
  mayGoAgain(t: Tx, accountId: string): void {
    for (const d of this.alive(t))
      if (d.accountId === accountId && d.context.canSend === 'switched_off')
        this.save(t, { ...d, context: without(d.context, 'canSend') });
  }
  #tell(t: Tx, d: Draft): void {
    const { id: draftId, cardId, rev, state, actionId, editedAt } = d;
    const { undoUntil } = sendingOf(t, d);
    t.append({
      ...{ type: 'draft.changed', threadId: d.threadId },
      payload: {
        ...{ draftId, cardId, rev, state, editedAt },
        ...(actionId === null ? {} : { actionId }),
        ...(undoUntil === undefined ? {} : { undoUntil }),
      },
    });
  }
  /**
   * Two drafts for one conversation know of each other, and one alone knows of none. One that is held stands in the way of no
   * other: each was to go. What the owner has typed to who asked for them is no other text for the same thing.
   */
  #relate(t: Tx, d: Draft, include = isAlive(d.state)): Draft {
    const isTyped = (x: Draft): boolean => x.context.ownAnswer !== undefined;
    const peers = isTyped(d) ? [] : this.others(t, d).filter((o) => !isTyped(o));
    const group = include ? [d, ...peers] : peers;
    let mine = d;
    for (const one of group) {
      const other = group.find((o) => o.id !== one.id && !isHeld(o));
      const text =
        other === undefined
          ? undefined
          : `${this.#o.nameOf(t, other.bot)} has written another draft for this`;
      const context = flagged(one.context, 'other_draft', other !== undefined, text);
      if (JSON.stringify(context) === JSON.stringify(one.context)) continue;
      const next = { ...one, context };
      if (one.id === d.id) mine = next;
      else this.save(t, next);
    }
    return mine;
  }

  boundTo(
    r: Reader,
    q: { draftId: string; rev: number; space: string; threadId: string },
  ): { audience: string } {
    const d = this.read(r, q.draftId);
    if (d.space !== q.space || d.threadId !== q.threadId)
      throw new XinuError('not_found', 'there is no such draft in this chat');
    this.mustBeAt(r, d, q.rev);
    filesOf(d);
    return { audience: audienceOf(d) };
  }
  attach(
    t: Tx,
    to: { draftId: string; rev: number; audience: string },
    file: StoredFile,
    labels: Labels,
  ): { rev: number } {
    const d = this.read(t, to.draftId);
    this.mustBeAt(t, d, to.rev);
    if (audienceOf(d) !== to.audience)
      throw new XinuError('conflict', 'the draft goes to somebody else by now');
    const files = filesOf(d);
    if (files.some((f) => f.sha256 === file.sha256)) return { rev: d.rev };
    // A send that the owner had approved was without this file, so it is taken back.
    const now = this.changes(t, d, 'edit');
    const target = { ...(now.target as JsonObject), attachments: [...files, file] as unknown as Json[] };
    const context = contextAfterEdit(now);
    const next = { ...now, context, target, rev: d.rev + 1, editedAt: this.#o.clock.now() };
    return { rev: this.save(t, next, { labels: unionLabels(this.labelsOf(t, d), labels) }).d.rev };
  }

  /** Tells the other parts first, which may refuse it. The draft as they leave it: a send that waited is taken back. */
  changes(t: Tx, d: Draft, change: Change): Draft {
    for (const fn of this.#listeners) fn(t, d, change);
    return this.read(t, d.id);
  }

  /** The owner has stopped a run: what it wrote and nobody sent, they have stopped with it (rule 32). */
  stopped(t: Tx, runId: string): void {
    t.prepare(
      `UPDATE drafts SET context = json_set(context, '$.acted', ?1)
       WHERE state IN ('open', 'prepared')
         AND (run_id = ?2 OR context ->> '$.step' IN (SELECT id FROM steps WHERE run_id = ?2))`,
    ).run([lastEvent(t), runId]);
  }

  withdraw(t: Tx, d: Draft): void {
    const now = this.changes(t, d, 'discard');
    const context = without(now.context, 'toGo', 'notSent', 'canSend', 'copies');
    const ended = { ...now, context, state: 'discarded' as const, rev: now.rev + 1 };
    const { body } = this.save(t, ended, { card: 'later' });
    t.updateCard(d.cardId, { body, state: 'resolved', resolvedBy: null });
  }

  /** Those that nobody has touched for a week. Of one that is with the owner nobody knows whether it went (R-130). */
  expire(t: Tx): number {
    const now = this.#o.clock.now();
    const rows = t
      .prepare(
        "SELECT * FROM drafts WHERE state IN ('open', 'prepared', 'handed_off') AND edited_at <= ? ORDER BY id",
      )
      .all([now - KEEPS_FOR]);
    const locked = requiresProof(t);
    const due = rows
      .map(draftOf)
      .filter(
        (d) =>
          !isBlank(d) &&
          isAlive(this.stateOf(t, d)) &&
          !(locked && d.state === 'open' && d.context.toGo?.closed === d.rev && !isOwners(d)),
      );
    for (const old of due) this.#end(t, old, true);
    return due.length;
  }
  #end(t: Tx, old: Draft, isLesson: boolean): void {
    const d = this.changes(t, old, 'expire');
    if (isLesson && d.state !== 'handed_off') this.#o.styles.record(t, d, 'discarded');
    const { d: ended, body } = this.save(t, { ...d, state: 'expired' }, { card: 'later' });
    t.updateCard(ended.cardId, { body, state: 'expired' });
  }
  /**
   * Before work that answers a conversation writes there again: what it had left there for the owner goes, as the new answer
   * is one to all that was said since. What the owner has had a hand in stays, and so does what is on its way.
   */
  makeRoom(t: Tx, q: { runId: string; accountId: string; conversation: string }): void {
    const its = t.prepare(
      `SELECT 1 FROM runs a JOIN runs b ON b.id = ?2 WHERE a.id = ?1 AND a.mandate = b.mandate AND a.automation = b.automation`,
    );
    for (const d of this.alive(t))
      if (
        d.accountId === q.accountId &&
        d.context.conversation === q.conversation &&
        d.state === 'open' &&
        d.actionId === null &&
        !isOwners(d) &&
        its.get([d.runId, q.runId]) !== undefined
      )
        this.#end(t, d, false);
  }

  purge(t: Tx, id: string, tombstoneId: string): void {
    const d = this.#one(t, 'id = ?', id);
    if (d !== null) this.#blank(t, d, tombstoneId);
    for (const fn of this.#purged) fn(t, id);
  }
  #blank(t: Tx, d: Draft, tombstoneId: string): void {
    this.#o.styles.forget(t, d.id);
    this.#o.blobs().dropRef(t, d.textBlob);
    t.prepare("UPDATE drafts SET target = ?, text_blob = ?, claims = '[]', lint = '{}' WHERE id = ?").run([
      JSON.stringify({ purged: tombstoneId }),
      `purged:${tombstoneId}`,
      d.id,
    ]);
  }
}
const gone = (): never => {
  throw new XinuError('not_found', 'there is no such draft any more');
};

/** With one line for the owner where there is more to say than the flag does. */
export function flagged(
  c: DraftContext,
  flag: DraftContext['flags'][number],
  on: boolean,
  text?: string,
): DraftContext {
  const isThere = c.flags.includes(flag);
  const [said] = c.notes.filter((n) => n.flag === flag);
  const note = on && text !== undefined ? { flag, text } : undefined;
  return {
    ...c,
    flags: on ? (isThere ? c.flags : [...c.flags, flag]) : c.flags.filter((f) => f !== flag),
    notes:
      said !== undefined && note !== undefined
        ? c.notes.map((n) => (n === said ? note : n))
        : [...c.notes.filter((n) => n !== said), ...(note === undefined ? [] : [note])],
  };
}
/** With what is open of its figures and facts, or with nothing of that. */
export const claimed = (
  c: DraftContext,
  { open, figures }: Pick<ClaimState, 'open' | 'figures'>,
): DraftContext => ({
  ...flagged(without(c, 'openFigures'), 'claim_open', open.length > 0, open.join('. ')),
  ...(figures.length === 0 ? {} : { openFigures: figures }),
});

/**
 * What an answer in a thread is an answer to (R-102): whatever message of it the caller named, and whether it was seen
 * in a digest or in a chat, one conversation up to its newest message from somebody else is one intent.
 */
export const replyIntent = (
  ref: ThreadRef,
  e: { conversation: string; newestIncomingId: string | null; newest: { id: string } },
): string =>
  e.newestIncomingId === null
    ? `own:${e.newest.id}`
    : `item:${[ref.channel, ref.account, e.conversation, e.newestIncomingId].map(encodeURIComponent).join(':')}`;
