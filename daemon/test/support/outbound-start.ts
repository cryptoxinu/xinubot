import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type {
  ApprovalBody,
  CardRecord,
  DraftCard,
  GrantBody,
  Json,
  JsonObject,
  PrepareAnswer,
} from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { epochOf } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import { answerRefs, cardAnswers } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import { isKnown } from '../../src/policy/correspondents.ts';
import { everydayOf } from '../../src/policy/mandates/rows.ts';
import { putGrant } from '../../src/policy/minting.ts';
import { outboundModule } from '../../src/outbound/module.ts';
import { Mutations, routes } from '../../src/routes.ts';
import type { DaemonModule } from '../../src/host.ts';
import type { Draft } from '../../src/voices/types.ts';
import { accountId } from '../fakes/fixture-channel.ts';
import { subjectOfSend } from '../fakes/fixture-tools.ts';
import { Counting } from './counting.ts';
import { signEveryday } from './mandates.ts';
import { ownTexts } from './own-texts.ts';
import { type Signer, enrol, newNonce, newSigner } from './signer.ts';
import { DEVICE } from './temp-store.ts';
import { type VoicesTest, voicesStart } from './voices-start.ts';
import { rest } from './engine-start.ts';

const ROUTE = 'POST /drafts/{id}/prepare';
/** The owner's undo time (contracts, section 11). */
export const UNDO_MS = 10_000;
export const OTHER = 'dev_01JZ0000000000000000000009';

export interface OutboundTest extends Omit<VoicesTest, 'send'> {
  service: Counting;
  signer: Signer;
  /** "Send" on a device: what is in its editor, unless the test says otherwise. A second call with one `op` repeats it. */
  prepare(
    d: Draft,
    o?: { rev?: number; text?: string; target?: object; subject?: string; op?: string; device?: string },
  ): Promise<PrepareAnswer>;
  /** The owner's signature on exactly what came back. */
  sign(p: PrepareAnswer, o?: { despite?: string[]; by?: Signer }): void;
  /** Both, and the undo time passes. */
  send(d: Draft, o?: Parameters<OutboundTest['prepare']>[1]): Promise<PrepareAnswer>;
  now(d: Draft): Draft;
  /** Of a draft, its send, and its card. */
  states(d: Draft, actionId?: string): [draft: string, action: string | null, card: string];
  known(d: Draft, handle: string): boolean;
  /** "Open in Messages": the hand-off that its card then has. */
  handOff(d: Draft, o?: { despite?: string[]; device?: string }): Promise<string>;
  /** What that device gets to open Messages with. */
  words(handoffId: string, device?: string): JsonObject;
  /** The open cards that only settle something, newest last. */
  settling(): (CardRecord & { body: DraftCard })[];
  /** An answer on any card, as the route takes it. */
  answerOn(cardId: string, answer: JsonObject, device?: string): Promise<void>;
  /** A voice with this many texts of the owner, and one person whom it is for and the owner has written to. */
  hasVoice(o?: { texts?: number }): string;
  /** The owner has signed that this bot may send there without them. */
  grants(target: JsonObject, o?: Partial<GrantBody>): string;
  /** Nobody lets the undo time of a bot's own send pass: the test does. */
  staysInUndo: boolean;
  /** What the card said when `mail` or `text` had made it. */
  shown(d: Draft): string;
  /** A draft of a mail to one known person, or of what `args` say. */
  mail(args?: object, o?: Parameters<VoicesTest['draft']>[1]): Promise<Draft>;
  text(args?: object, o?: Parameters<VoicesTest['draft']>[1]): Promise<Draft>;
}
export const MIRA = 'mira@holt.example';
export const NORA = '+12125550101';
/** What the writer answers. The voice puts its greeting and its end around it. */
export const WORDS = 'The plan comes tomorrow, and I will send it to you then.';

/** The daemon with the voices, the way out and a made-up service that counts what it gets. */
export async function outboundStart(
  t: TestContext,
  o: { modules?: DaemonModule[] } = {},
): Promise<OutboundTest> {
  const x = (await voicesStart(t, {
    modules: [outboundModule(), ...(o.modules ?? [])],
  })) as unknown as OutboundTest;
  const isReady = async (): Promise<void> => {
    if ((await x.h.need('outbound')) !== 'ready') throw new Error(x.f.lines.join('\n'));
  };
  await isReady();
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    await isReady();
  };
  x.service = new Counting();
  x.channel.service = x.service;
  x.signer = newSigner(DEVICE);
  x.tx((tx) => {
    enrol(tx, x.signer, { at: x.clock.now() });
    enrol(tx, newSigner(OTHER), { at: x.clock.now() });
  });
  x.writes(WORDS);
  let ops = 0;
  x.prepare = async (d, { op = `prepare-${++ops}`, device = DEVICE, ...given } = {}) => {
    const { rev, text, target } = x.card(d).body;
    const body = { clientOpId: op, rev, text, target, ...given };
    const c = { deviceId: device, kind: 'phone', epoch: 1 } as const;
    const mutations = new Mutations({ store: x.store, clock: x.clock, need: (m) => x.h.need(m) });
    const { response } = await mutations.answer(
      { deviceId: device, clientOpId: op, route: ROUTE, bodyDigest: sha256Hex(JSON.stringify(body)) },
      { params: { id: d.id }, query: {}, body },
      c,
    );
    return x.tx((tx) => routes.get(ROUTE)?.present?.(tx, response, c)) as unknown as PrepareAnswer;
  };
  x.sign = (p, { despite, by = x.signer } = {}) => {
    const body: ApprovalBody = {
      ...{ v: 1, kind: 'approval', actionId: p.actionId, digest: p.digest, decision: 'once' },
      ...{ expiresAt: p.expiresAt, epoch: p.epoch, policyVersion: p.policyVersion },
      ...{ deviceId: by.deviceId, nonce: newNonce() },
      ...(despite === undefined ? {} : { despite }),
    };
    const { actionId } = p;
    x.tx((tx) =>
      x.port('decision').decide(tx, {
        ...{ deviceId: by.deviceId, actionId, decision: 'once', authority: by.authority('approval', body) },
      }),
    );
    x.port('signals').decided(actionId);
  };
  x.send = async (d, given) => {
    const p = await x.prepare(d, given);
    x.sign(p, p.earlier.length === 0 ? {} : { despite: p.earlier.map((e) => e.id) });
    await x.wait(UNDO_MS);
    return p;
  };
  const draft = x.draft.bind(x);
  x.staysInUndo = false;
  x.draft = async (args, o) => {
    const call = { isOver: false };
    const work = draft(args, o).finally(() => (call.isOver = true));
    // Whoever asked for it hears of its failure below.
    work.catch(() => undefined);
    const isWaiting = (): boolean => {
      try {
        return (
          x.count(
            "SELECT count(*) AS n FROM actions WHERE state = 'approved' AND undo_until IS NOT NULL AND authorised_by NOT GLOB 'approval:*'",
          ) > 0
        );
      } catch {
        // The daemon has been killed meanwhile, and its call never comes back.
        return false;
      }
    };
    while (!call.isOver && !x.staysInUndo) {
      await rest(1);
      if (!call.isOver && isWaiting()) await x.wait(UNDO_MS);
    }
    return work;
  };
  x.now = (d) => x.port('drafts').get(d.id);
  x.states = (d, actionId) => {
    const one = (sql: string, id: string): string | null =>
      (x.store.readTx((r) => r.prepare(sql).get([id]))?.['state'] as string | undefined) ?? null;
    const { state, cardId, actionId: linked } = x.now(d);
    const id = actionId ?? linked;
    return [
      state,
      id === null ? null : one('SELECT state FROM actions WHERE id = ?', id),
      one('SELECT state FROM cards WHERE id = ?', cardId) ?? 'none',
    ];
  };
  x.known = (d, handle) => x.store.readTx((r) => isKnown(r, d.accountId, handle));
  x.handOff = async (d, { despite, device = DEVICE } = {}) => {
    const { rev } = x.now(d);
    await x.tap(d, { action: 'handoff', rev, ...(despite === undefined ? {} : { despite }) }, device);
    const { handoff } = x.card(d).body;
    if (handoff?.state !== 'open') throw new Error('it was not handed over');
    return handoff.id;
  };
  x.words = (id, device = DEVICE) => x.tx((tx) => answerRefs.get('handoff')?.(tx, id, device)) as JsonObject;
  x.settling = () =>
    x.store.readTx((r) =>
      r
        .prepare(
          `SELECT id FROM cards WHERE kind = 'draft' AND state = 'open' AND body ->> '$.settles' IS NOT NULL
             AND id NOT IN (SELECT card_id FROM drafts) ORDER BY id`,
        )
        .all()
        .map((c) => visibleCard(r, String(c['id']), DEVICE) as CardRecord & { body: DraftCard }),
    );
  x.answerOn = async (cardId, answer, device = DEVICE) => {
    x.tx((tx) => {
      const card = visibleCard(tx, cardId, device);
      const c = { deviceId: device, kind: 'phone', epoch: 1 } as const;
      if (card.state !== 'open') throw new XinuError('conflict', 'the card is closed');
      const outcome = cardAnswers.get('draft')?.(tx, card, answer, c);
      if (outcome === 'final') tx.updateCard(cardId, { state: 'resolved', resolvedBy: device });
      else if (typeof outcome === 'object' && 'final' in outcome)
        tx.updateCard(cardId, { body: outcome.final, state: 'resolved', resolvedBy: device });
    });
    await x.wait(1);
  };
  x.hasVoice = ({ texts } = {}) => {
    x.put(ownTexts(texts));
    x.tx((tx) => x.port('contactsSent').record(tx, toMira.account, MIRA, x.clock.now(), 'owner'));
    return x.person({ name: 'Mira Holt', handles: [MIRA], audience: 'customer' });
  };
  x.grants = (target, more = {}) => {
    x.channel.hasSubjects = true;
    const now = x.clock.now();
    const [subject] = subjectOfSend(target);
    if (subject === undefined) throw new Error('nobody can permit that');
    const mine = { bot: 'primary', space: 'work' };
    const { newId } = x.e;
    const mandateId = x.store.readTx((r) => everydayOf(r, mine.bot, mine.space))?.id ?? newId('mnd');
    const body: GrantBody = {
      ...{ v: 1, kind: 'grant', grantId: newId('grt'), tool: 'draft_message', operation: 'send', subject },
      ...{ ...mine, mandateId, binding: 1, epoch: x.store.readTx(epochOf), scope: 'standing' },
      ...{ coversTainted: false, coversDisclosure: false, issuedAt: now, notAfter: now + 24 * 60 * 60_000 },
      ...{ deviceId: DEVICE, nonce: newNonce() },
      ...more,
    };
    x.tx((tx) => {
      putGrant(tx, x.port('audit'), x.signer.authority('grant', body), body, now);
      signEveryday(tx, x.signer, { ...mine, mandateId, now, newId });
    });
    return body.grantId;
  };
  const first = new Map<string, string>();
  const made = async (...a: Parameters<VoicesTest['draft']>): Promise<Draft> => {
    const d = await x.draft(...a);
    first.set(d.id, x.card(d).body.text);
    return d;
  };
  x.shown = (d) => {
    const text = first.get(d.id) ?? '';
    if (!text.includes(WORDS)) throw new Error(`it is not what was written: ${text}`);
    return text;
  };
  x.mail = (args = {}, how) =>
    made(
      {
        ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan' },
        ...{ recipients: [{ handle: MIRA, kind: 'to' }], ...args },
      },
      how,
    );
  x.text = (args = {}, how) =>
    made(
      {
        // The engine's own tests have texts in this space too.
        ...{ channel: 'text', account: accountId('apple_messages', 'work'), brief: 'late tonight' },
        ...{ recipients: [{ handle: NORA }], ...args },
      },
      how,
    );
  return x;
}
export const codeOf = async (work: Promise<unknown>): Promise<string | null> => {
  try {
    await work;
    return null;
  } catch (e) {
    const { code, message } = e as Error & { code?: string };
    return code ?? message;
  }
};
/** The error itself, for what it says beside its code. */
export const errorOf = async (work: Promise<unknown>): Promise<{ code: string; details: Json }> => {
  try {
    await work;
  } catch (e) {
    return e as { code: string; details: Json };
  }
  assert.fail('it was not refused');
};
/** A mail to Mira alone, as its builder makes it. */
export const toMira: JsonObject & { account: string } = {
  ...{ channel: 'mail', account: accountId('mail', 'work'), to: [MIRA], cc: [], bcc: [] },
  ...{ subject: 'plan', attachments: [] },
};
export { accountId };
