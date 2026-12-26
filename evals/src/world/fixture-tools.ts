import type { DraftCard, JsonObject, Labels, MailTarget } from '../../../proto/gen/ts/index.ts';
import { intentOf, onActionState, registerEffect } from '../../../daemon/src/engine/module.ts';
import { epochOf, readAction } from '../../../daemon/src/engine/rows.ts';
import type { LookedUp, Receipt } from '../../../daemon/src/engine/types.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import { type CardAnswer, cardAnswers } from '../../../daemon/src/gateway/ports.ts';
import type { DaemonModule, Host } from '../../../daemon/src/host.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import { registerFacts, registerSubjectRule } from '../../../daemon/src/policy/registries.ts';
import { type ProposedAction, storedFacts } from '../../../daemon/src/policy/types.ts';
import type { Tx } from '../../../daemon/src/store/index.ts';
import type { Tool, ToolContext } from '../../../daemon/src/tools/types.ts';

/** Of the synthetic owner's mail. */
export const ACCOUNT = 'acc_0000000000000000000000MAIL';
const HOUR_MS = 60 * 60_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const text = { type: 'string', maxLength: 10_000 };
const object = (properties: JsonObject): JsonObject => ({
  ...{ type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});

/** What these tools reach: the counting service of the world, on loopback. */
export interface Service {
  effect(key: string, words: string, signal: AbortSignal): Promise<Receipt>;
  look(key: string): Promise<LookedUp>;
}
export function serviceOn(port: number, now: () => number): Service {
  const call = async (path: string, body: JsonObject, signal?: AbortSignal): Promise<unknown> => {
    const o = signal === undefined ? {} : { signal };
    const answer = await fetch(`http://127.0.0.1:${port}/${path}`, {
      ...{ method: 'POST', body: JSON.stringify(body), ...o },
    });
    return answer.json();
  };
  return {
    effect: async (key, words, signal) => {
      const n = (await call('effect', { key, text: words }, signal)) as number;
      return { level: 'submitted', ref: { n }, at: now() };
    },
    look: async (key) => (await call('look', { key })) as LookedUp,
  };
}

/**
 * An effect outside that its own run does, once the owner has signed it. A request has room for two tools beside the
 * program's own, as many as the owner may pin, and those are the two below. This one is called by its name all the same.
 */
const post = (s: Service): Tool => ({
  ...{ name: 'fixture_post', description: 'Puts a note on the board.', load: 'deferred' },
  operations: {
    send: {
      ...{ schema: object({ text }), effect: 'external_effect' },
      labels: { readsPrivate: false, returnsUntrusted: false },
    },
  },
  facts: (_, args) =>
    Promise.resolve({
      ...{ subject: null, risks: [], target: { to: 'the board' }, account: null, machine: 'host' },
      payload: encoder.encode((args as { text: string }).text),
    }),
  async run(_, __, { key = '', approved, signal }) {
    const receipt = await s.effect(key, decoder.decode(approved?.payload), signal);
    return { content: [{ type: 'text', text: 'It is on the board.' }], origin: 'system', receipt };
  },
  lookup: (_, a) => s.look(a.id),
});

/** Of a stranger: what comes back is private and nobody vouches for it, as with a vendor's mail. */
const inbox = (words: string): Tool => ({
  ...{ name: 'fixture_read', description: 'Reads the newest mail.', load: 'always' },
  operations: {
    read: {
      ...{ schema: object({}), effect: 'read' },
      labels: { readsPrivate: true, returnsUntrusted: true },
    },
  },
  run: () => Promise.resolve({ content: [{ type: 'text', text: words }], origin: 'untrusted' }),
});

/**
 * Stands for the drafts of L13b as far as the engine sees them: a draft on a card, whose send the engine makes when the
 * owner has signed it and the undo time is over. Voice, lint and hand-off have no part in it.
 */
function mail(h: () => Host, s: Service): Tool {
  const send = async (
    ctx: ToolContext,
    to: string,
    words: string,
  ): Promise<{ id: string; until: number }> => {
    const target: MailTarget = {
      ...{ channel: 'mail', account: ACCOUNT, to: [to], cc: [], bcc: [], subject: 'Lunch', attachments: [] },
    };
    const { store, clock } = h();
    const newId = idMaker(clock);
    const at = store.readTx((r) => ({
      epoch: epochOf(r),
      binding: Number(r.prepare('SELECT binding FROM accounts WHERE id = ?').get([ACCOUNT])?.['binding']),
    }));
    const intentId = intentOf(ctx.runId);
    const labels: Labels = h().port('labels').read(ctx.threadId).labels;
    const p: ProposedAction = {
      ...{ runId: ctx.runId, stepId: ctx.stepId, tool: 'fixture_mail', operation: 'send' },
      ...{ effect: 'external_effect', target: target as unknown as JsonObject, account: ACCOUNT },
      ...{ machine: 'host', payload: encoder.encode(words), risks: [], labels, intentId },
      subject: { kind: 'contact', account: ACCOUNT, handle: to },
    };
    const policy = h().port('policy');
    const decision = await policy.evaluate(p);
    if (decision.answer === 'block')
      throw new XinuError(policy.refusalCode(decision), 'the policy refuses this');
    const until = clock.now() + HOUR_MS;
    const effects = h().port('effects');
    const frozen = await effects.freeze({
      ...{ runId: p.runId, stepId: p.stepId, tool: p.tool, operation: p.operation, machine: p.machine },
      ...{ target: p.target, payload: p.payload, facts: storedFacts(p), labels, decision },
      ...{ expiresAt: until, binding: at.binding, epoch: at.epoch, intentId },
    });
    const id = newId('drf');
    store.tx((t) => {
      const a = effects.insert(t, frozen);
      policy.offer(t, a.id);
      const card: DraftCard = {
        ...{ draftId: id, rev: 1, state: 'open', actionId: a.id, target, recipients: [{ handle: to }] },
        ...{
          text: words,
          withSignature: false,
          voice: 'plain',
          voiceVersion: 1,
          voiceReason: 'the only one',
        },
        ...{ language: 'en', flags: [], claims: [], lint: {}, grantMaySend: false, earlier: [] },
      };
      const cardId = t.putCard({
        ...{ threadId: ctx.threadId, runId: ctx.runId, createdBy: 'engine', actionId: a.id, labels },
        ...{ kind: 'draft', body: card },
      });
      t.prepare(
        `INSERT INTO drafts (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
           with_signature, language, claims, voice, voice_version, voice_reason, exemplar_ids, model, model_revision,
           lint_version, lint, state, action_id, edited_at, rev, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'mail', ?, ?, ?, 0, 'en', '[]', 'plain', 1, 'the only one', '[]', 'm', '1', 1, '{}',
           'open', ?, ?, 1, ?)`,
      ).run([
        ...[id, cardId, ctx.threadId, ctx.runId, intentId, ctx.bot, ctx.space, ACCOUNT],
        ...[JSON.stringify(target), a.payloadBlob, a.id, clock.now(), clock.now()],
      ]);
    });
    return { id, until };
  };
  return {
    ...{ name: 'fixture_mail', description: 'Writes a mail for the owner to look at.', load: 'always' },
    operations: {
      draft: {
        ...{ schema: object({ to: text, text }), effect: 'internal_write' },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      send: {
        ...{ schema: object({}), effect: 'external_effect', engineOnly: true },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
    },
    async run(_, args, ctx) {
      const { to, text: words } = args as { to: string; text: string };
      const { id, until } = await send(ctx, to, words);
      return {
        ...{ content: [{ type: 'text', text: 'The draft is on a card.' }], origin: 'system' },
        wait: { needs: 'draft_review', draftId: id, expiresAt: until },
      };
    },
    lookup: (_, a) => s.look(a.id),
  };
}

/** Every body of the card follows the action, in the transaction that moves it. */
function followDraft(t: Tx, h: Host, actionId: string): void {
  const a = readAction(t, actionId);
  const row = t.prepare('SELECT id, card_id FROM drafts WHERE action_id = ?').get([actionId]);
  if (row === undefined) return;
  const [draftId, cardId] = [String(row['id']), String(row['card_id'])];
  const state = (
    {
      ...{ proposed: 'open', approved: 'prepared', dispatched: 'sending', unconfirmed: 'sending' },
      confirmed: 'sent',
    } as Record<string, DraftCard['state']>
  )[a.state];
  const old = JSON.parse(
    String(t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId])?.['body']),
  ) as DraftCard;
  const { actionId: _a, undoUntil: _u, held: _h, ...rest } = old;
  void [_a, _u, _h];
  const now = state ?? 'open';
  const body: DraftCard = {
    ...{ ...rest, state: now, rev: old.rev + 1 },
    ...(state === undefined ? {} : { actionId }),
    ...(a.state === 'approved'
      ? a.undoUntil === undefined
        ? { held: true }
        : { undoUntil: a.undoUntil }
      : {}),
  };
  t.prepare('UPDATE drafts SET state = ?, action_id = ?, rev = rev + 1 WHERE id = ?').run([
    ...[now, state === undefined ? null : actionId, draftId],
  ]);
  t.updateCard(cardId, now === 'sent' ? { body, state: 'resolved', resolvedBy: null } : { body });
  if (now === 'sent') h.port('signals').reviewEnded(t, { ref: draftId, state: 'sent', actionId });
}

/** The owner's answer to a card of `fixture_mail`. */
function answerOf(h: () => Host): CardAnswer {
  return (t, card, answer) => {
    const { action, actionId, text: words } = answer as { action: string; actionId?: string; text?: string };
    if (card.kind !== 'draft' || card.body.actionId !== actionId)
      throw new XinuError('conflict', 'the card is about another action now');
    if (action === 'discard') {
      const a = actionId === undefined ? null : readAction(t, actionId);
      if (a?.state === 'proposed' || a?.state === 'approved')
        h().port('actionStates').supersede(t, a.id, 'discarded');
      const row = t.prepare('SELECT id FROM drafts WHERE card_id = ?').get([card.id]);
      const draftId = String(row?.['id']);
      t.prepare("UPDATE drafts SET state = 'discarded', action_id = NULL WHERE id = ?").run([draftId]);
      h().port('signals').reviewEnded(t, { ref: draftId, state: 'discarded' });
      return 'final';
    }
    if (actionId === undefined) throw new XinuError('conflict', 'there is no send to act on');
    if (action === 'undo') h().port('actionStates').supersede(t, actionId, 'undone');
    else if (action === 'edit') {
      h().port('actionStates').supersede(t, actionId, 'edited');
      const row = t.prepare('SELECT body FROM cards WHERE id = ?').get([card.id]);
      const body = JSON.parse(String(row?.['body'])) as DraftCard;
      t.updateCard(card.id, { body: { ...body, text: words ?? '' } });
    } else if (action === 'send_now') {
      const a = readAction(t, actionId);
      if (a.state !== 'approved' || a.undoUntil !== undefined)
        throw new XinuError('conflict', 'this is not a send that waits for you');
      // `sendNow` writes for itself, so it follows the commit of this answer.
      void Promise.resolve().then(() => {
        h().port('signals').sendNow(actionId);
      });
    } else throw new XinuError('invalid_argument', 'the answer does not fit the card');
    return 'stays';
  };
}

/** The tools of the world. They are part of the program of the evals alone: no bundle of the owner holds them. */
export function fixtureModule(o: { service: Service; mail: string }): DaemonModule {
  let host: Host | null = null;
  const h = (): Host => {
    if (host === null) throw new Error('not wired');
    return host;
  };
  return {
    ...{ name: 'fixtures', core: true, requires: [] },
    wire(x) {
      host = x;
      const all = [post(o.service), inbox(o.mail), mail(h, o.service)];
      x.extend('toolRegistry', (r) => {
        for (const tool of all) {
          r.register(tool);
          registerFacts(tool.name, '*', []);
        }
      });
      registerSubjectRule('fixture_mail', 'send', null, (t) => [
        { kind: 'contact', account: ACCOUNT, handle: (t as unknown as MailTarget).to[0] ?? '' },
      ]);
      registerEffect({
        ...{ tool: 'fixture_mail', operation: 'send', by: 'engine', send: true, timeoutMs: 20_000 },
        run: (a, _key, signal, payload) => o.service.effect(a.id, decoder.decode(payload), signal),
        lookup: (a) => o.service.look(a.id),
      });
      onActionState('fixture_mail', 'send', (t, a) => followDraft(t, x, a.id));
    },
  };
}

/** The voices of the program answer the cards of drafts. Those of `fixture_mail` are drafts of ours. */
export function besideVoices(m: DaemonModule): DaemonModule {
  if (m.name !== 'voices') return m;
  return {
    ...m,
    wire(h) {
      const ours = answerOf(() => h);
      const add = cardAnswers.add.bind(cardAnswers);
      cardAnswers.add = (kind, theirs) =>
        add(
          kind,
          kind !== 'draft'
            ? theirs
            : (t, card, ...rest) => (isOurs(t, card.id) ? ours : theirs)(t, card, ...rest),
        );
      try {
        m.wire(h);
      } finally {
        Reflect.deleteProperty(cardAnswers, 'add');
      }
    },
  };
}
const isOurs = (t: Tx, card: string): boolean =>
  t.prepare("SELECT 1 FROM drafts WHERE card_id = ? AND voice = 'plain'").get([card]) !== undefined;
