import type { Handoff, HandoffAnswer, Json, JsonObject, SendTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Reader, meta, readAction } from '../engine/rows.ts';
import { keysUnder } from '../engine/send-keys.ts';
import type { ActionStates } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import { copyOf } from '../policy/approvals.ts';
import { earlierCopies } from '../policy/duplicates.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, Store, Tx } from '../store/index.ts';
import type { Change, Drafts } from '../voices/drafts.ts';
import { byOwnersHand } from '../voices/owner-acts.ts';
import type { DraftAnswer } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow } from './effect.ts';
import { askAboutHandoff } from './settling.ts';
import type { DraftStates } from './states.ts';

/** How long the owner's own message in the store counts as this one (contracts, section 11). */
export const MATCHES_FOR = 10 * 60_000;

/** What L23 needs to see the owner's own message in the store of Messages. */
export interface Handoffs {
  open(account: string): { id: string; chat: string; text: string; at: number }[];
  /** Ends it as sent. False: it is not open, the message is not from its ten minutes, or it has ended another one. */
  seenInStore(t: Tx, handoffId: string, ref: { messageId: string; at: number }): boolean;
}

type State = Handoff['state'];
interface Given extends Handoff {
  draftId: string;
  accountId: string;
  rev: number;
}
const givenOf = (r: Row): Given => ({
  ...{ id: String(r['id']), draftId: String(r['draft_id']), accountId: String(r['account_id']) },
  ...{ deviceId: String(r['device_id']), rev: Number(r['rev']), at: Number(r['at']) },
  state: String(r['state']) as State,
});
const shown = ({ id, deviceId, state, at }: Given): Handoff => ({ id, deviceId, state, at });
function hidden(): never {
  throw new XinuError('policy_blocked', 'only words shown on the card can go to Messages');
}

export interface HandoffParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  newId: ReturnType<typeof idMaker>;
  randomId: () => string;
  drafts: () => Drafts;
  states: () => ActionStates;
  follow: DraftStates;
  audit: () => AuditSink;
}

/** The owner sends a text themself, from their own Messages, and says or shows that they did (R-108). */
export class HandoffBook implements Handoffs {
  readonly #o: HandoffParts;
  constructor(o: HandoffParts) {
    this.#o = o;
  }

  open(account: string): { id: string; chat: string; text: string; at: number }[] {
    return this.#o.store().readTx((r) =>
      r
        .prepare("SELECT * FROM handoffs WHERE account_id = ? AND state = 'open' ORDER BY at, id")
        .all([account])
        .map(givenOf)
        .flatMap((g) => {
          const d = this.#draftOf(r, g);
          if (d === null) return [];
          const { chat } = d.target as { chat?: string };
          const text = this.#shownText(r, d);
          return text === null ? [] : [{ id: g.id, chat: chat ?? '', text, at: g.at }];
        }),
    );
  }
  /** The card can be redacted. Check its words against the stored bytes without reading them back. */
  #shownText(r: Reader, d: Draft): string | null {
    const drafts = this.#o.drafts();
    const text = drafts.textOf(r, d);
    return sha256Hex(text) === d.textBlob && drafts.shows(r, d, text) ? text : null;
  }
  /** The draft that is with the owner by this very hand-off. */
  #draftOf(r: Reader, g: Given): Draft | null {
    const row = r
      .prepare("SELECT 1 AS n FROM drafts WHERE id = ? AND rev = ? AND state = 'handed_off'")
      .get([g.draftId, g.rev]);
    return row === undefined ? null : this.#o.drafts().read(r, g.draftId);
  }
  #one(r: Reader, id: unknown): Given {
    const row =
      typeof id === 'string' ? r.prepare('SELECT * FROM handoffs WHERE id = ?').get([id]) : undefined;
    if (row === undefined) throw new XinuError('conflict', 'that is not the hand-off of this draft any more');
    return givenOf(row);
  }

  /** `{ action: 'handoff', rev, despite? }`: the words go to the owner's own Messages, and nobody else sends them. */
  readonly start: DraftAnswer = (t, seen, answer, c) => {
    const { clock, drafts, states } = this.#o;
    if (accountRow(t, seen.accountId).kind !== 'apple_messages')
      throw new XinuError('unsupported', 'only a text can be opened in Messages');
    drafts().mustBeAt(t, seen, answer['rev']);
    if (seen.actionId !== null && drafts().stateOf(t, seen) === 'prepared') {
      if (readAction(t, seen.actionId).state !== 'proposed')
        throw new XinuError('conflict', 'undo the approved send before opening Messages');
      states().supersede(t, seen.actionId, 'compose_handoff');
    }
    const d = drafts().read(t, seen.id);
    const target = d.target as unknown as SendTarget;
    if (target.channel !== 'text') throw new XinuError('unsupported', 'only a text can go to Messages');
    const text = this.#shownText(t, d) ?? hidden();
    const keys = keysUnder(meta(t, 'digest_key') ?? '', target, text);
    const now = clock.now();
    const named = Array.isArray(answer['despite']) ? answer['despite'] : [];
    const send = { ...keys, send: target, bare: keys.textDigest, intentId: d.intentId, actionId: null };
    const copies = earlierCopies(t, send, now);
    if (copies.length !== named.length || copies.some(({ id }) => !named.includes(id)))
      throw new XinuError('duplicate_unresolved', 'an earlier copy may have gone', {
        earlier: copies.map(({ id, count, at, state }) =>
          count === undefined ? copyOf(t, id) : { id, count, at, state },
        ) as unknown as Json,
      });
    const id = this.#o.randomId();
    t.prepare(
      `INSERT INTO handoffs (id, draft_id, intent_id, account_id, target_key, text_digest, device_id, rev, at, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    ).run([
      ...[id, d.id, d.intentId, d.accountId, keys.targetKey, keys.textDigest],
      ...[c.deviceId, d.rev, now, now],
    ]);
    const context = byOwnersHand(t, without(d.context, 'notSent', 'copies'));
    drafts().save(t, { ...d, context, state: 'handed_off', actionId: null, editedAt: now });
    return { stays: { ref: 'handoff', id } };
  };

  /** For the device that asked, while it has it: what Messages is to be opened with. */
  words(t: Tx, id: string, deviceId: string): HandoffAnswer {
    const row = t
      .prepare("SELECT * FROM handoffs WHERE id = ? AND device_id = ? AND state = 'open'")
      .get([id, deviceId]);
    const d = row === undefined ? null : this.#draftOf(t, givenOf(row));
    if (d === null) throw new XinuError('not_found', 'this is not open in Messages any more');
    const { participants } = d.target as unknown as { participants: string[] };
    return { id, participants, text: this.#shownText(t, d) ?? hidden() };
  }

  /** `reported_sent` and `not_sent` on the card of the draft itself. */
  end(to: 'reported' | 'not_sent'): DraftAnswer {
    return (t, d, answer, c) => {
      const g = this.#one(t, answer['handoffId']);
      if (g.state !== 'open' || g.draftId !== d.id || g.rev !== d.rev || d.state !== 'handed_off')
        throw new XinuError('conflict', 'that hand-off is over', { state: g.state });
      this.#close(t, g, to);
      if (to === 'not_sent')
        this.#o.drafts().save(t, { ...d, context: byOwnersHand(t, d.context), state: 'open' });
      else this.#went(t, d, g, { how: 'owner_reported', deviceId: c.deviceId });
      return 'stays';
    };
  }

  seenInStore(t: Tx, handoffId: string, ref: { messageId: string; at: number }): boolean {
    const g = this.#one(t, handoffId);
    const d = g.state === 'open' ? this.#draftOf(t, g) : null;
    if (d === null || ref.at < g.at || ref.at > g.at + MATCHES_FOR) return false;
    const used = t
      .prepare("SELECT 1 AS n FROM audit_log WHERE kind = 'send.reported' AND body ->> 'messageId' = ?")
      .get([ref.messageId]);
    if (used !== undefined) return false;
    this.#close(t, g, 'seen');
    this.#went(t, d, g, { how: 'seen_in_store', messageId: ref.messageId });
    return true;
  }

  /** On the card that only settles a hand-off (R-144). The draft moves only when it is still what was handed over. */
  readonly settle: CardAnswer = (t, card, answer, c) => {
    const body = card.kind === 'draft' ? card.body : undefined;
    const { action, handoffId } = answer as JsonObject;
    if (body?.settles?.handoffId === undefined || (action !== 'reported_sent' && action !== 'not_sent'))
      throw new XinuError('conflict', 'this card only says what became of a message');
    const g = this.#one(t, handoffId);
    if (g.id !== body.settles.handoffId || g.state !== 'unknown')
      throw new XinuError('conflict', 'that hand-off is over', { state: g.state });
    const state = action === 'not_sent' ? 'not_sent' : 'reported';
    this.#close(t, g, state);
    const final = { ...body, handoff: shown({ ...g, state }) };
    if (state === 'not_sent') return { final };
    const same = t
      .prepare(
        "SELECT 1 AS n FROM drafts WHERE id = ? AND state = 'expired' AND rev = ? AND text_blob NOT LIKE 'purged:%'",
      )
      .get([g.draftId, g.rev]);
    if (same === undefined) this.#log(t, g, { deviceId: c.deviceId });
    else
      this.#went(t, this.#o.drafts().read(t, g.draftId), g, { how: 'owner_reported', deviceId: c.deviceId });
    return { final };
  };

  #close(t: Tx, g: Given, to: State): void {
    t.prepare('UPDATE handoffs SET state = ?, ended_at = ? WHERE id = ?').run([
      ...[to, to === 'unknown' ? null : this.#o.clock.now(), g.id],
    ]);
  }
  #went(
    t: Tx,
    d: Draft,
    g: Given,
    w: { how: 'owner_reported' | 'seen_in_store'; deviceId?: string; messageId?: string },
  ): void {
    this.#o.follow.went(t, d, { by: 'owner', how: w.how, on: w.deviceId ?? null, at: g.at });
    this.#log(t, g, w);
  }
  #log(t: Tx, g: Given, w: { deviceId?: string; messageId?: string }): void {
    this.#o.audit().append(t, {
      kind: 'send.reported',
      body: {
        ...{ handoffId: g.id, draftId: g.draftId, account: g.accountId },
        level: w.messageId === undefined ? 'submitted' : 'read_back',
        ...(w.deviceId === undefined ? {} : { deviceId: w.deviceId }),
        ...(w.messageId === undefined ? {} : { messageId: w.messageId }),
      },
    });
  }

  /** Nothing is assumed when its time is over: it is unknown, and a card asks (R-130). */
  ended(t: Tx, d: Draft, change: Change): void {
    if (change === 'expire' && d.state === 'handed_off') this.#lose(t, d.id);
  }
  /** The words are deleted, so what asks has none. It stops a second copy as it did before. */
  purged(t: Tx, draftId: string): void {
    this.#lose(t, draftId);
  }
  #lose(t: Tx, draftId: string): void {
    t.prepare("UPDATE handoffs SET state = 'unknown' WHERE draft_id = ? AND state = 'open'").run([draftId]);
    for (const g of this.#unknown(t, draftId)) this.#ask(t, g);
  }
  #unknown(t: Tx, draftId: string): Given[] {
    return t
      .prepare("SELECT * FROM handoffs WHERE draft_id = ? AND state = 'unknown' ORDER BY at, id")
      .all([draftId])
      .map(givenOf);
  }
  #ask(t: Tx, g: Given): void {
    askAboutHandoff(t, this.#o.newId, g.draftId, g.rev, shown(g));
  }

  /** At a start: a hand-off whose draft went another way is unknown, and each unknown one has a card (rule 35). */
  repair(t: Tx): void {
    t.prepare(
      `UPDATE handoffs SET state = 'unknown' WHERE state = 'open'
         AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.id = handoffs.draft_id AND d.rev = handoffs.rev AND d.state = 'handed_off')`,
    ).run();
    for (const row of t.prepare("SELECT * FROM handoffs WHERE state = 'unknown' ORDER BY at, id").all()) {
      const g = givenOf(row);
      try {
        t.savepoint(() => this.#ask(t, g));
      } catch (e) {
        this.#o.log.error('outbound.repair', e, { id: g.id });
      }
    }
  }
}
