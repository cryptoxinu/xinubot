import type { JsonObject } from '@xinu/proto';
import type { SpaceContext } from '../bots/space-context.ts';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { forRun } from '../policy/mandates/audience.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import { MANDATE_MS } from '../policy/mandates/draw.ts';
import { subjectRule } from '../policy/registries.ts';
import type { Automations } from '../scheduler/versions.ts';
import type { Store } from '../store/index.ts';
import { facts, wordsOnly } from '../tools/files/parts.ts';
import type { LabelStore, Tool, ToolContext, ToolResult } from '../tools/types.ts';
import {
  type Answered,
  answeredUnder,
  answeringOf,
  keepAnswered,
  stillAnswering,
} from '../voices/answering.ts';
import { targetBuilder, threadSource } from '../voices/ports.ts';
import { repliesTo } from '../voices/reply-to.ts';
import type { ThreadRef } from '../voices/types.ts';
import { TOOL, type Talk, automationOf, sheetOf } from './shape.ts';

const DAY_MS = 24 * 60 * 60_000;
const MOST = { aim: 200, what: 300, days: 365 } as const;
const USUAL_DAYS = MANDATE_MS / DAY_MS;
/** Only who takes part in it is asked here. */
const FEW_TOKENS = 200;
const TIMEOUT_MS = 60_000;

export interface AnsweringParts {
  store: () => Store;
  contextOf: (runId: string) => SpaceContext;
  mandates: () => Mandates;
  automations: () => Pick<Automations, 'check'>;
  labels: () => Pick<LabelStore, 'read'>;
  /** What one answer may cost, and which tools beside its own the work has. */
  budget: (o: { bot: string; space: string; prompt: string }) => Promise<number>;
  tools: () => string[];
}

const schema = (properties: JsonObject, required: string[] = []): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const SCHEMAS = {
  start: schema(
    {
      aim: {
        ...{ type: 'string', minLength: 1, maxLength: MOST.aim },
        description:
          'One sentence for the owner to sign: what the answers are for, and all that they have named, such as dates and prices',
      },
      thread: {
        type: 'object',
        description: 'ref that a read of the conversation gave. Left out: the one this chat was opened for',
      },
      days: { type: 'integer', minimum: 1, maximum: MOST.days },
    },
    ['aim'],
  ),
  status: schema({}),
  stop: schema({ id: { type: 'string', description: 'from status, when there is more than one' } }),
  done: schema({ what: { type: 'string', minLength: 1, maxLength: MOST.what } }, ['what']),
};

const refOf = (thread: unknown): ThreadRef => {
  const t = thread as ThreadRef;
  if (Object.values(t).some((v) => typeof v !== 'string') || t.account === undefined)
    throw new XinuError(
      'invalid_argument',
      'thread is the ref that a read of the conversation gave, unchanged',
      {
        field: 'thread',
      },
    );
  return { ...t };
};

/**
 * "Answer my landlord for me" (R-731). A bot lays one sheet before the owner, and what they have signed goes on by itself
 * until the matter is done or they say so. Nothing here sends anything.
 */
export function answeringTool(o: AnsweringParts): Tool {
  async function start(
    { aim: said, thread, days = USUAL_DAYS }: { aim: string; thread?: unknown; days?: number },
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const { bot, space, runId, threadId } = ctx;
    // It stands on the sheet as one sentence on one line.
    const aim = said.replace(/\s+/gu, ' ').trim();
    const ref = thread === undefined ? o.store().readTx((r) => repliesTo(r, threadId)) : refOf(thread);
    if (ref === null)
      throw new XinuError('invalid_argument', 'say which conversation: read it first, and give its ref', {
        field: 'thread',
      });
    const account = o.contextOf(runId).account(ref.account);
    const [source, builder] = [threadSource(account.kind), targetBuilder(account.kind)];
    if (source === null || builder === null)
      return { content: [], origin: 'system', isError: true, notYet: 'channel' };
    const { answer, people = [] } = await source.excerpt(ref, FEW_TOKENS, undefined, true);
    const at = answer?.ref ?? ref;
    const to = answer?.people ?? people.map((handle) => ({ handle, kind: 'to' as const }));
    const target = await builder.build(account, to, undefined, at);
    const rule = subjectRule({ tool: 'draft_message', operation: 'send', kind: account.kind });
    // Where the service names both a room and a thread, only the latter belongs on the sheet.
    const talk = rule?.(target as unknown as JsonObject, new Uint8Array()).findLast(
      (s) => s.kind === 'conversation',
    );
    if (talk?.kind !== 'conversation')
      throw new XinuError('unsupported', 'nothing here can answer in this conversation by itself');

    const now = ctx.clock.now();
    const sheet = sheetOf({ bot, space, aim, talk, isText: builder.channel === 'text', days, now });
    const made = automationOf({
      ...{ mandateId: '', talk, aim, space, perRunMicro: 1, tools: o.tools() },
    });
    const perRunMicro = await o.budget({ bot, space, prompt: made.prompt ?? '' });
    const { labels } = o.labels().read(threadId);
    const { cardId } = o.store().tx((t) => {
      // Whatever would keep it from beginning is said now, and not when the owner signs.
      o.automations().check(
        t,
        { ...made, budget: { perRunMicro, perDayMicro: perRunMicro } },
        {
          ...{ bot, by: 'bot', labels, given: [], runId, threadId, provenance: 'user' },
        },
      );
      const asked = o.mandates().propose(t, sheet, {
        ...{ bot, runId, threadId, labels, answers: true },
        source: `The bot ${bot} asked for it in a chat with you`,
      });
      // If the room changes while the sheet is open, signing it still names the original readers.
      const kept: Answered = {
        account: account.id,
        ref: at,
        perRunMicro,
        ...(target.channel === 'slack' ? { signedAudience: target.audienceDigest } : {}),
      };
      keepAnswered(t, asked.pendingId, kept, now);
      return asked;
    });
    return {
      origin: 'system',
      content: facts({
        ...{ cardId, status: 'waiting for the owner, who signs it on the card' },
        note: noteFor(builder.channel),
      }),
    };
  }

  /** Those of this bot in this space that its talk may know of. */
  function mine(ctx: ToolContext): { id: string; talk: Talk | null; aim: string; row: JsonObject }[] {
    return o.store().readTx((r) => {
      const own = forRun(r, ctx.runId);
      return o
        .mandates()
        .view(r, { bot: ctx.bot, space: ctx.space }, (whose) => whose === null || whose === own)
        .flatMap((m) => {
          if (answeredUnder(r, m.mandateId) === null) return [];
          const count = r.prepare(
            `SELECT count(*) AS n FROM drafts d JOIN runs x ON x.id = d.run_id WHERE x.mandate = ? AND d.state = ?`,
          );
          const n = (state: string): number => Number(count.get([m.mandateId, state])?.['n'] ?? 0);
          const subject = m.terms[0]?.grant.subject;
          return [
            {
              ...{ id: m.mandateId, talk: subject?.kind === 'conversation' ? subject : null, aim: m.purpose },
              row: {
                ...{ id: m.mandateId, aim: m.purpose, state: m.state, answered: n('sent') },
                ...{ waitingForTheOwner: n('open'), until: new Date(m.notAfter).toISOString() },
              },
            },
          ];
        });
    });
  }

  function stop(id: string | undefined, ctx: ToolContext): ToolResult {
    const all = mine(ctx);
    const [one, ...more] = id === undefined ? all : all.filter((x) => x.id === id);
    if (one === undefined) throw new XinuError('not_found', 'you answer no such conversation by yourself');
    if (more.length > 0)
      throw new XinuError(
        'ambiguous_target',
        'there is more than one; give the id of the one that is meant',
        {
          answering: all.map(({ row }) => row),
        },
      );
    return ctx.commit((t) => {
      o.mandates().stop(t, one.id);
      return { origin: 'system', content: facts({ status: 'stopped', aim: one.aim }) };
    });
  }

  /** What is on its way still goes. The rest ends with the run, as the end of its mandate would cut the run off here. */
  async function done(what: string, ctx: ToolContext): Promise<ToolResult> {
    const { mandate, ref } = o
      .store()
      .readTx((r) => ({ mandate: readRun(r, ctx.runId).mandate, ref: answeringOf(r, ctx.runId) }));
    if (mandate === undefined || ref === null)
      throw new XinuError('conflict', 'this is for the work that answers a conversation. Use `stop` here', {
        reason: 'not_now',
      });
    const source = threadSource(o.contextOf(ctx.runId).account(ref.account).kind);
    const latest = await source?.excerpt(ref, FEW_TOKENS, undefined, true);
    if (
      latest === undefined ||
      (!latest.newest.own && !o.store().readTx((r) => stillAnswering(r, ctx.runId, latest)))
    )
      throw new XinuError('conflict', 'The conversation changed. Leave it to the next run.');
    const cardId = ctx.cards.create('text', (t) => {
      const now = answeredUnder(t, mandate);
      if (now !== null) keepAnswered(t, mandate, { ...now, done: true }, ctx.clock.now());
      return {
        body: { markdown: `${what}\n\nThat is done, so I do not answer that conversation for you any more.` },
      };
    });
    return { origin: 'system', content: facts({ status: 'done', cardId, note: 'End this work now.' }) };
  }

  return {
    name: TOOL,
    description:
      'Answer one conversation for the owner by yourself from now on, as they asked, until it is done: "answer my landlord for me". They sign one sheet.',
    localSummary: 'Go on answering one conversation for the owner, or stop that',
    load: 'deferred',
    operations: {
      start: {
        ...{ effect: 'internal_write', deletes: false, schema: SCHEMAS.start, timeoutMs: TIMEOUT_MS },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      status: {
        ...{ effect: 'read', schema: SCHEMAS.status },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      stop: {
        ...{ effect: 'internal_write', deletes: false, schema: SCHEMAS.stop },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      done: {
        ...{ effect: 'internal_write', deletes: false, schema: SCHEMAS.done },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
    },
    notYet: {
      channel: {
        ...{ kind: 'not_built', lane: 'L42d' },
        what: 'I cannot answer there by myself: nothing here both reads and writes in conversations of that account.',
        nearest: 'I can give you the text here to copy.',
      },
    },
    run(op, args, ctx) {
      return Promise.try(() => {
        switch (op) {
          case 'start':
            return start(args as { aim: string }, ctx);
          case 'stop':
            return stop((args as { id?: string }).id, ctx);
          case 'done':
            return done((args as { what: string }).what, ctx);
          default:
            return { origin: 'system' as const, content: facts({ answering: mine(ctx).map((x) => x.row) }) };
        }
      });
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: (op) => SUMMARY[op] ?? 'Looking at what it answers for you',
  };
}
const SUMMARY: Readonly<Record<string, string>> = {
  start: 'Writing a sheet for you to sign, to answer a conversation for you',
  stop: 'Stopping to answer a conversation for you',
  done: 'Telling you that a conversation is done',
};
const noteFor = (channel: string): string =>
  [
    'Nothing is answered until they have signed. After that each answer goes out by itself, and they see it.',
    channel === 'text' ? 'In Telegram each answer waits for one tap of theirs all the same.' : '',
    channel === 'slack' ? 'Where no bot has posted yet, the first answer waits for their yes.' : '',
    'Say so in one sentence.',
  ]
    .filter((x) => x !== '')
    .join(' ');
