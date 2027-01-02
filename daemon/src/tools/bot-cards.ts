import type { CardKind, Json, Labels, TableCard } from '@xinu/proto';
import * as validators from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import { type CardContent, type NewCard, type Tx, isMaker } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { BotCards, CardBody, MadeBody } from './types.ts';

type Check = (body: unknown) => boolean;

/** Every kind and who makes it. The code of the engine alone makes one with null, whatever a module registers. */
const CHECKS: Partial<Record<CardKind, Check | null>> = {
  text: validators.validateTextCard,
  question: validators.validateQuestionCard,
  secret_form: validators.validateSecretFormCard,
  file: validators.validateFileCard,
  progress: validators.validateProgressCard,
  table: validators.validateTableCard,
  trip: validators.validateTripCard,
  digest: validators.validateDigestCard,
  ...{ draft: null, approval: null, challenge: null, sign_in: null },
  ...{ proposal: null, grant_renewal: null, notice: null, mandate: null, reminder: null },
  errand: null,
  call: null,
};
const later = new Registry<CardKind, Check>('card of a bot');

const inWords = ({ fallback }: MadeBody): { fallback?: string } =>
  fallback === undefined ? {} : { fallback };

/** In `wire`. A new kind that tools may make, with the check of its body. */
export function registerBotCard(kind: CardKind, check: Check): void {
  if (Object.hasOwn(CHECKS, kind)) throw new XinuError('conflict', `the card ${kind} has its maker already`);
  later.add(kind, check);
}

/** What one call remembers of its cards. */
export interface CardsOfCall {
  /** The card that a crash has left of the one that is to be made now. Null: there is none, so it is a new card. */
  again(t: Tx, c: CardContent): string | null;
  /** In the transaction of the new card. */
  keep(t: Tx, id: string, c: CardContent): void;
}

/**
 * The cards of one tool call: made by the bot, in its own thread and with the labels of its context (rules 25 and 27). A
 * kind of the engine that a module has registered is the engine's here as well: a tool of ours has written all of its body.
 */
export function botCards(o: {
  runId: string;
  threadId: string;
  labels: () => Labels;
  commit: (fn: (t: Tx) => void) => void;
  ofCall?: CardsOfCall;
  /** Puts links in the place of the marks of sources. */
  cite?: (text: string) => string;
}): BotCards {
  const checked = (kind: CardKind, body: Json): CardContent => {
    const check = Object.hasOwn(CHECKS, kind) ? CHECKS[kind] : later.get(kind);
    if (!check) throw new XinuError('invalid_argument', 'a tool makes no card of this kind');
    if (!check(body)) throw new XinuError('invalid_argument', `this is not the body of a ${kind} card`);
    return {
      kind,
      body: kind === 'table' ? cited(body as unknown as TableCard) : body,
    } as unknown as CardContent;
  };
  const made = (t: Tx, body: CardBody, labels: Labels): MadeBody =>
    typeof body === 'function' ? body(t, labels) : { body };
  const cited = (t: TableCard): TableCard =>
    o.cite === undefined ? t : { ...t, rows: t.rows.map((row) => row.map(o.cite ?? String)) };
  const labelled = (also: Labels | undefined): Labels =>
    also === undefined ? o.labels() : unionLabels(o.labels(), also);
  return {
    create(kind, body, also) {
      // Whatever can be refused without a transaction is.
      if (typeof body !== 'function') checked(kind, body);
      let id = '';
      o.commit((t) => {
        const labels = labelled(also);
        const m = made(t, body, labels);
        const content = checked(kind, m.body);
        const there = o.ofCall?.again(t, content) ?? null;
        if (there !== null) {
          id = there;
          return;
        }
        const card = {
          ...{ threadId: o.threadId, runId: o.runId, labels, ...inWords(m) },
          ...content,
          createdBy: isMaker('bot', kind) ? 'bot' : 'engine',
        } as NewCard;
        id = t.putCard(card);
        m.then?.(id);
        o.ofCall?.keep(t, id, content);
      });
      return id;
    },
    update(id, body, also, { elsewhere } = { elsewhere: false }) {
      o.commit((t) => {
        const row = t.prepare('SELECT kind, thread_id, created_by FROM cards WHERE id = ?').get([id]);
        // The card of another thread is as good as none unless its module says so, and one of the engine always.
        const isMine = elsewhere || row?.['thread_id'] === o.threadId;
        if (row === undefined || !isMine || row['created_by'] !== 'bot')
          throw new XinuError('not_found', 'this thread has no such card');
        const labels = labelled(also);
        const m = made(t, body, labels);
        const { body: next } = checked(row['kind'] as CardKind, m.body);
        t.updateCard(id, { body: next, labels, ...inWords(m) });
        m.then?.(id);
      });
    },
  };
}
