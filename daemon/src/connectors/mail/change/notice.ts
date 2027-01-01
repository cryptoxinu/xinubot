import type { ActionState, Labels, NoticeCard } from '@xinu/proto';
import { findRow } from '../../../connections/rows.ts';
import { putNotice } from '../../../engine/health.ts';
import { byOwner } from '../../../engine/registry.ts';
import { type Reader, actionsWhere, isBlanked, meta } from '../../../engine/rows.ts';
import { type Action, EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { NoticeAct } from '../../../gateway/ports.ts';
import type { Logger } from '../../../log.ts';
import { visible } from '../../../policy/odd-characters.ts';
import type { Clock } from '../../../ports.ts';
import { type Store, type Tx, openOf } from '../../../store/index.ts';
import { sourceRef } from '../../shared/handles.ts';
import type { MailChanges } from './index.ts';
import type { Way } from './types.ts';

// A bot that has read text from outside may archive without asking, so the owner is shown what it took out of the inbox, and
// one tap puts all of it back (L42a rule 3). What it has put in the Trash is shown each time, for the service deletes that
// for good after a while.

export const MAIL_ARCHIVED = 'mail_archived';
export const MAIL_TRASHED = 'mail_trashed';
export const MAIL_BACK = 'mail_back';
const MOST_NAMED = 5;
const CHECK_AGAIN_MS = 60_000;

/** What the Undo of a notice stands for, by the ids of the actions alone. It lasts until all of it is over. */
interface Behind {
  ids: string[];
  asked?: true;
  /** Once a move can have gone out, a restart may only look for it. */
  sent?: string[];
  uncertain?: string;
}
/** For the notices of the Trash too: the actions behind a notice say what was done. */
const PREFIX = 'mail_archived:';
const behind = (r: Reader, cardId: string): Behind | null => {
  const text = meta(r, `${PREFIX}${cardId}`);
  return text === null ? null : (JSON.parse(text) as Behind);
};
const keep = (t: Tx, cardId: string, b: Behind, now: number): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([`${PREFIX}${cardId}`, JSON.stringify(b), now]);
const drop = (t: Tx, cardId: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`${PREFIX}${cardId}`]);

const TRASH = 'trash';
const isTrash = (a: Pick<Action, 'operation'> | undefined): boolean => a?.operation === TRASH;
/** The id of the mail where it lies now, or null for one that was not moved, or of which nobody knows its new id. */
export function movedIn(a: Action): string | null {
  if (a.state !== 'confirmed' || isBlanked(a) || a.receipt === undefined) return null;
  const { ref } = a.receipt;
  const given = 'by' in ref ? a.target['messageId'] : ref['moved'] === true ? ref['messageId'] : null;
  return typeof given === 'string' ? given : null;
}
const wasMoved = (a: Action): boolean =>
  a.state === 'confirmed' &&
  !isBlanked(a) &&
  (a.receipt?.ref['moved'] === true || 'by' in (a.receipt?.ref ?? {}));

/** Where it lay and where it was put. The receipt knows it best; one that was looked up has the place before the move. */
function wayOf(a: Action): Way {
  if (!isTrash(a)) return { from: 'inbox', to: 'archive' };
  const from = a.receipt?.ref['from'] ?? a.target['place'];
  return { from: from === 'archive' ? 'archive' : 'inbox', to: 'bin' };
}

export interface NoticeParts {
  clock: Clock;
  store: () => Store;
  changes: MailChanges;
  log: () => Logger;
}

export class ArchiveNotices {
  readonly #p: NoticeParts;
  readonly #stop = new AbortController();
  #timer: { cancel(): void } | undefined;
  #work: Promise<void> = Promise.resolve();

  constructor(p: NoticeParts) {
    this.#p = p;
  }

  /** In the transaction of the receipt: one notice for the run, written again with each mail until the owner closes it. */
  readonly noted = (t: Tx, a: Action, from: ActionState | null): void => {
    if (from === null || from === 'confirmed' || !wasMoved(a)) return;
    if (!isTrash(a) && (!a.labels.untrusted || byOwner(a))) return;
    const code = codeOf(a);
    const row = t
      .prepare(
        `SELECT id FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = ? ORDER BY rowid DESC LIMIT 1`,
      )
      .get([a.runId, code]);
    const open = row === undefined ? null : String(row['id']);
    const known = open === null ? null : behind(t, open);
    const ids = [...(known?.ids ?? []), a.id];
    const now = this.#p.clock.now();
    if (open !== null && known !== null) {
      const all = actionsOf(t, ids);
      const body: NoticeCard = { code, text: movedText(all), actions: ['undo', 'ack'] };
      t.updateCard(open, { body, labels: labelsOf(all) });
      return keep(t, open, { ids }, now);
    }
    this.#tell(t, ids, a, movedText);
  };
  /** A notice whose Undo stands for these. */
  #tell(t: Tx, ids: string[], first: Action, textOf: (all: Action[]) => string): void {
    const { runId } = first;
    const all = actionsOf(t, ids);
    const thread = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'];
    const cardId = putNotice(t, {
      ...{ code: codeOf(first), text: textOf(all), actions: ['undo', 'ack'], runId, labels: labelsOf(all) },
      ...(typeof thread === 'string' ? { threadId: thread } : {}),
    });
    if (cardId !== null) keep(t, cardId, { ids }, this.#p.clock.now());
  }

  /** The tap on Undo, also on a notice that the owner has closed. The mails follow once it is written down. */
  readonly act: NoticeAct = (t, card, action) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    const b = behind(t, card.id);
    if (b === null) throw new XinuError('not_found', 'this was undone already');
    keep(t, card.id, { ...b, asked: true }, this.#p.clock.now());
    openOf(t).afterCommit.push(() => void this.resume());
    return 'final';
  };

  /** Goes on with each Undo that a stop or a crash has left open. It never throws. */
  resume(): Promise<void> {
    this.#work = this.#work
      .then(() => this.#goOn())
      .catch((e: unknown) => this.#p.log().error('mail.put_back', e, {}));
    return this.#work;
  }
  async stop(): Promise<void> {
    this.#stop.abort();
    this.#timer?.cancel();
    await this.#work;
  }

  async #goOn(): Promise<void> {
    const cards = this.#p.store().readTx((r) =>
      r
        .prepare(`SELECT key FROM meta WHERE key GLOB '${PREFIX}*' AND json_extract(value, '$.asked') = 1`)
        .all([])
        .map((x) => String(x['key']).slice(PREFIX.length)),
    );
    for (const cardId of cards) {
      if (this.#stop.signal.aborted) return;
      await this.#putBack(cardId);
    }
  }
  async #putBack(cardId: string): Promise<void> {
    const store = this.#p.store();
    const b = store.readTx((r) => behind(r, cardId));
    if (b === null) return;
    const all = store.readTx((r) => actionsOf(r, b.ids));
    const sent = new Set(b.sent);
    const pending: Action[] = [];
    const back: Action[] = [];
    const left: Action[] = [];
    const failed: Action[] = [];
    for (const a of all) {
      if (this.#stop.signal.aborted) return;
      const beforeMove = () => {
        store.tx((t) => keep(t, cardId, { ...b, sent: [...sent, a.id] }, this.#p.clock.now()));
        sent.add(a.id);
      };
      try {
        ((await this.#one(a, sent.has(a.id) ? null : beforeMove)) ? back : left).push(a);
      } catch (e) {
        // The next start goes on with it. What is back already is seen to be.
        if (this.#stop.signal.aborted) return;
        if (!(e instanceof XinuError && e.code === 'outcome_unknown'))
          this.#p.log().error('mail.put_back', e, { action: a.id });
        if (sent.has(a.id) && !(e instanceof EffectNotApplied)) pending.push(a);
        else failed.push(a);
      }
    }
    store.tx((t) => {
      const [first] = failed;
      if (first !== undefined)
        this.#tell(
          t,
          failed.map((a) => a.id),
          first,
          notBackText,
        );
      const over = [...back, ...left];
      const threadId = t.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId])?.['thread_id'];
      if (pending.length === 0) {
        drop(t, cardId);
        if (
          b.uncertain !== undefined &&
          t.prepare("SELECT 1 FROM cards WHERE id = ? AND state = 'open'").get([b.uncertain]) !== undefined
        )
          t.updateCard(b.uncertain, { state: 'resolved', resolvedBy: null });
      } else {
        const ids = pending.map((a) => a.id);
        const uncertain =
          b.uncertain ??
          putNotice(t, {
            code: 'outcome_unknown',
            text: `I can’t confirm that all the mail is back ${isTrash(pending[0]) ? 'where it was' : 'in the inbox'}. I’ll check again without moving it twice.`,
            labels: labelsOf(pending),
            ...(typeof threadId === 'string' ? { threadId } : {}),
          });
        keep(
          t,
          cardId,
          { ids, sent: ids, asked: true, ...(uncertain === null ? {} : { uncertain }) },
          this.#p.clock.now(),
        );
      }
      if (over.length > 0)
        putNotice(t, {
          ...{
            code: MAIL_BACK,
            text: backText(back.length, left.length, isTrash(over[0])),
            labels: labelsOf(over),
          },
          ...(typeof threadId === 'string' ? { threadId } : {}),
        });
    });
    if (pending.length > 0 && this.#timer === undefined && !this.#stop.signal.aborted)
      this.#timer = this.#p.clock.setTimer(CHECK_AGAIN_MS, () => {
        this.#timer = undefined;
        void this.resume();
      });
  }
  /** False for one that the owner has moved or deleted since, or that is in the mailbox of somebody else. */
  async #one(a: Action, beforeMove: (() => void) | null): Promise<boolean> {
    const id = movedIn(a);
    const row = this.#p.store().readTx((r) => findRow(r, a.account ?? ''));
    if (id === null || row === null || row.state === 'removing' || row.binding !== a.binding) return false;
    const under = { signal: this.#stop.signal, binding: a.binding, beforeMove };
    return (await this.#p.changes.putBack(row, id, wayOf(a), under)) === 'back';
  }
}

const actionsOf = (r: Reader, ids: readonly string[]): Action[] =>
  actionsWhere(r, 'id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]);
const labelsOf = (all: readonly Action[]): Labels => ({
  ...{ spaces: [...new Set(all.map((a) => a.space))], private: true, untrusted: true },
  privateSources: [...new Set(all.map((a) => sourceRef(a.account ?? '', textAt(a, 'threadId'))))],
});
const textAt = (a: Action, field: string): string => {
  const v = a.target[field];
  return typeof v === 'string' ? v : '';
};
/** One notice is of one kind, for a run has one of each. */
const codeOf = (a: Pick<Action, 'operation'>): string => (isTrash(a) ? MAIL_TRASHED : MAIL_ARCHIVED);
const mails = (n: number): string => (n === 1 ? '1 mail' : `${n} mails`);
/** The addresses alone: a name in a mail is whatever its sender likes. */
function movedText(all: readonly Action[]): string {
  const counts = new Map<string, number>();
  for (const a of all) {
    const from = textAt(a, 'from');
    counts.set(from, (counts.get(from) ?? 0) + 1);
  }
  const senders = [...counts].sort(([, a], [, b]) => b - a);
  const named = senders
    .slice(0, MOST_NAMED)
    .map(([from, n]) => `${from === '' ? 'an unknown sender' : visible(from)}${n > 1 ? ` (${n})` : ''}`);
  const more = senders.length - named.length;
  const who = [...named, ...(more > 0 ? [`${more} more`] : [])];
  const list = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`;
  const isOne = all.length === 1;
  if (isTrash(all[0]))
    return `${mails(all.length)} moved to the Trash, from ${list}. Undo puts ${isOne ? 'it' : 'them'} back, until your mail service empties the Trash.`;
  return `${mails(all.length)} archived without asking you, from ${list}. ${isOne ? 'It is' : 'They are'} out of the inbox and still in your mailbox.`;
}
const notBackText = (all: readonly Action[]): string =>
  `${mails(all.length)} could not be put back${isTrash(all[0]) ? '' : ' into the inbox'}, because the mailbox cannot be used now. Undo tries again.`;
function backText(back: number, left: number, isOfTrash: boolean): string {
  const where = isOfTrash ? `back where ${back === 1 ? 'it was' : 'they were'}` : 'in the inbox again';
  const is = back === 0 ? [] : [`${mails(back)} ${back === 1 ? 'is' : 'are'} ${where}.`];
  const not =
    left === 0
      ? []
      : [
          `${mails(left)} stayed where ${left === 1 ? 'it is' : 'they are'}: moved or deleted since, or not found.`,
        ];
  return [...is, ...not].join(' ');
}
