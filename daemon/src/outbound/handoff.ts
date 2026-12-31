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
import { type Member, seriesOf } from '../policy/series.ts';
import type { AccountKind } from '../policy/types.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Row, Store, Tx } from '../store/index.ts';
import type { Change, Drafts } from '../voices/drafts.ts';
import { byOwnersHand } from '../voices/owner-acts.ts';
import type { DraftAnswer } from '../voices/ports.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow } from './effect.ts';
import { type Part, partsOf } from './series.ts';
import { askAboutHandoff } from './settling.ts';
import type { DraftStates } from './states.ts';

/** How long the owner's own message in the store counts as this one (contracts, section 11). */
export const MATCHES_FOR = 10 * 60_000;

/** What L23 needs to see the owner's own message in the store of Messages. */
export interface Handoffs {
  open(account: string): { id: string; chat: string; text: string; at: number }[];
  /** Ends it as sent. False: it is not open, the message is not from its ten minutes, or it has ended another one. */
  seenInStore(t: Tx, handoffId: string, ref: { messageId: string; at: number }): boolean;
  /** The owner has said of a draft of an older copy of the data that it stands at the service already. */
  reported(t: Tx, draftId: string, deviceId: string): void;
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
  throw new XinuError('policy_blocked', 'only words shown on the card can be handed over');
}

/** One hand-off as the way there sees it, in the transaction in which it is given out. */
export interface HandedOver {
  id: string;
  d: Draft;
  target: SendTarget;
  text: string;
  textDigest: string;
}
/**
 * How the owner sends something of one kind of account themself. Every hook runs in the transaction of the hand-off, so what
 * it writes and the hand-off hold together, and what it throws keeps the address from being given out.
 */
export interface HandoffWay {
  channel: SendTarget['channel'];
  /** Before anything of the draft moves: throws when it is not what the owner has before them any more. */
  asShown?(t: Tx, d: Draft, answer: JsonObject): void;
  /** Refuses it, or writes down that it may be there from now on. */
  begin?(t: Tx, h: HandedOver): void;
  /** The owner has said that it stands there, and nobody here had handed it over. */
  stood?(t: Tx, h: HandedOver): void;
  /** What the device opens. */
  words(r: Reader, d: Draft, target: SendTarget, text: string): Omit<HandoffAnswer, 'id'>;
  /** What became of it. `unknown`: nobody has said it, and nobody is asked any more by the draft itself. */
  ended?(t: Tx, id: string, how: 'there' | 'not_there' | 'unknown'): void;
}
const ways = new Registry<AccountKind, HandoffWay>('way of a hand-off');
export const registerHandoff = (kind: AccountKind, way: HandoffWay): void => ways.add(kind, way);
/** The owner's own Messages (R-108). */
export const MESSAGES: HandoffWay = {
  channel: 'text',
  words: (_, _d, target, text) => ({
    participants: target.channel === 'text' ? target.participants : [],
    text,
  }),
};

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
    const way = ways.get(accountRow(t, seen.accountId).kind);
    if (way === undefined) throw new XinuError('unsupported', 'this cannot be handed over to you');
    drafts().mustBeAt(t, seen, answer['rev']);
    way.asShown?.(t, seen, answer);
    if (seen.actionId !== null && drafts().stateOf(t, seen) === 'prepared') {
      if (readAction(t, seen.actionId).state !== 'proposed')
        throw new XinuError('conflict', 'undo the approved send before you send it yourself');
      states().supersede(t, seen.actionId, 'compose_handoff');
    }
    const d = drafts().read(t, seen.id);
    const target = d.target as unknown as SendTarget;
    if (target.channel !== way.channel)
      throw new XinuError('unsupported', 'this cannot be handed over to you');
    const text = this.#shownText(t, d) ?? hidden();
    const keys = keysUnder(meta(t, 'digest_key') ?? '', target, text);
    const now = clock.now();
    const id = this.#o.randomId();
    // Before the copies that a yes can name: past what may stand there already no yes leads.
    way.begin?.(t, { id, d, target, text, textDigest: keys.textDigest });
    const named = Array.isArray(answer['despite']) ? answer['despite'] : [];
    const send = {
      ...{ ...keys, send: target, bare: keys.textDigest, intentId: d.intentId, actionId: null },
      writtenAt: d.editedAt,
    };
    const copies = earlierCopies(t, send, now);
    if (copies.length !== named.length || copies.some(({ id }) => !named.includes(id)))
      throw new XinuError('duplicate_unresolved', 'an earlier copy may have gone', {
        earlier: copies.map(({ id, count, at, state }) =>
          count === undefined ? copyOf(t, id) : { id, count, at, state },
        ) as unknown as Json,
      });
    this.#put(t, { id, d, keys, deviceId: c.deviceId, at: now });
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
    if (d === null) throw new XinuError('not_found', 'this is not open with you any more');
    const way = ways.get(accountRow(t, d.accountId).kind);
    if (way === undefined) throw new XinuError('not_found', 'this is not open any more');
    return { id, ...way.words(t, d, d.target as unknown as SendTarget, this.#shownText(t, d) ?? hidden()) };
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

  /** What the owner says of a draft that nobody has handed over: it went, by their own hand and at a time nobody knows. */
  reported(t: Tx, draftId: string, deviceId: string): void {
    const { clock, drafts, states } = this.#o;
    const seen = drafts().read(t, draftId);
    if (seen.state === 'handed_off') {
      const row = t
        .prepare("SELECT * FROM handoffs WHERE draft_id = ? AND rev = ? AND state = 'open'")
        .get([draftId, seen.rev]);
      if (row !== undefined) this.#close(t, givenOf(row), 'reported');
      if (row !== undefined) return this.#went(t, seen, givenOf(row), { how: 'owner_reported', deviceId });
    }
    let members: Member[] = [];
    if (seen.actionId !== null) {
      const { state } = readAction(t, seen.actionId);
      if (state === 'unconfirmed') {
        members = seriesOf(t, seen.actionId);
        if (members.length === 0) return states().resolve(t, seen.actionId, 'confirmed', 'owner');
      }
      if (state === 'proposed' || state === 'approved')
        states().supersede(t, seen.actionId, 'compose_handoff');
      else if (state === 'dispatched') throw new XinuError('conflict', 'this is on its way just now');
    }
    const d = drafts().read(t, draftId);
    const target = d.target as unknown as SendTarget;
    const text = drafts().textOf(t, d);
    const kind = accountRow(t, d.accountId).kind;
    const key = meta(t, 'digest_key') ?? '';
    const at = clock.now();
    const report = (part: Part, post: boolean): Given => {
      const id = this.#o.randomId();
      const keys = keysUnder(key, part.target, part.text);
      this.#put(t, { id, d, keys, deviceId, at });
      if (post) ways.get(kind)?.stood?.(t, { id, d, ...part, textDigest: keys.textDigest });
      const g = this.#one(t, id);
      this.#close(t, g, 'reported');
      return g;
    };
    // Each post counts on its own, even after purge. Only the whole draft goes on the card and in the audit.
    const parts = partsOf(kind, target, text);
    const current = members.find((m) => m.actionId === d.actionId);
    if (members.length > 0 && (current?.draftId !== d.id || members.length !== parts.length))
      throw new XinuError('conflict', 'the card shows another series than was approved');
    // The earlier actions stand already and the current one gets its own resolution. Only the rest need reports.
    const from = current === undefined ? 0 : current.n + 1;
    if (parts.length > 1) for (const part of parts.slice(from)) report(part, true);
    const g = report({ target, text }, parts.length === 1);
    if (current !== undefined) {
      states().resolve(t, current.actionId, 'confirmed', 'owner', { reportedSeries: current.seriesId });
      if (drafts().read(t, draftId).state !== 'sent')
        throw new XinuError('conflict', 'the series could not be marked as posted');
      return this.#log(t, g, { deviceId });
    }
    this.#went(t, { ...d, actionId: null }, g, { how: 'owner_reported', deviceId });
  }
  #put(
    t: Tx,
    h: { id: string; d: Draft; keys: ReturnType<typeof keysUnder>; deviceId: string; at: number },
  ): void {
    t.prepare(
      `INSERT INTO handoffs (id, draft_id, intent_id, account_id, target_key, text_digest, device_id, rev, at, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    ).run([
      ...[h.id, h.d.id, h.d.intentId, h.d.accountId, h.keys.targetKey, h.keys.textDigest],
      ...[h.deviceId, h.d.rev, h.at, h.at],
    ]);
  }
  /** Tells the way there what became of it. */
  #tell(t: Tx, g: Given, how: 'there' | 'not_there' | 'unknown'): void {
    const kind = t.prepare('SELECT kind FROM accounts WHERE id = ?').get([g.accountId])?.['kind'];
    if (typeof kind === 'string') return ways.get(kind)?.ended?.(t, g.id, how);
    // The draft outlives a removed connection. Its channel still knows how to settle a claim.
    const channel = t.prepare('SELECT channel FROM drafts WHERE id = ?').get([g.draftId])?.['channel'];
    for (const key of ways.keys()) {
      const way = ways.get(key);
      if (way !== undefined && way.channel === channel) way.ended?.(t, g.id, how);
    }
  }

  #close(t: Tx, g: Given, to: State): void {
    this.#tell(t, g, to === 'not_sent' ? 'not_there' : to === 'unknown' ? 'unknown' : 'there');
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
    for (const g of this.#unknown(t, draftId)) {
      this.#tell(t, g, 'unknown');
      this.#ask(t, g);
    }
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
      this.#tell(t, g, 'unknown');
      try {
        t.savepoint(() => this.#ask(t, g));
      } catch (e) {
        this.#o.log.error('outbound.repair', e, { id: g.id });
      }
    }
  }
}
