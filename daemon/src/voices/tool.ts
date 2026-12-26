import type { Json, QuestionCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { facts, wordsOnly } from '../tools/files/parts.ts';
import { requireSizes } from '../tools/memory/index.ts';
import type { Tool, ToolContext, ToolResult, WaitEnd } from '../tools/types.ts';
import { flagsOf } from './card.ts';
import { type DraftArgs, type Made, NoWay, type Pipeline } from './pipeline.ts';
import { hasChannel } from './ports.ts';
import { Ambiguous } from './who.ts';

const ANSWER_MS = 24 * 60 * 60_000;
/** Two calls of a model at their longest, and what is read around them. */
const TIMEOUT_MS = 180_000;
const MOST_OPTIONS = 6;
const MOST = { brief: 500, points: 12, verbatim: 5, subject: 200, recipients: 20, channel: 40 } as const;

const TEXT = { type: 'string' };
const TEXTS = { type: 'array', items: TEXT };
// A search shows all of it and a bot can pin it, so sizes are checked in code and only what a model gets wrong is said here.
const SCHEMA = {
  type: 'object',
  properties: {
    channel: { type: 'string', description: 'mail, slack or text' },
    account: TEXT,
    recipients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          entity: { type: 'string', description: 'name or id' },
          handle: TEXT,
          kind: { enum: ['to', 'cc', 'bcc'] },
        },
      },
    },
    brief: { type: 'string', description: 'what it must achieve' },
    points: { ...TEXTS, description: 'facts to include' },
    verbatim: TEXTS,
    subject: TEXT,
    thread: { type: 'object', description: 'the ref a read gave' },
    attachments: { type: 'array', items: { type: 'object' } },
    replaces: {
      type: 'object',
      properties: { draftId: TEXT, rev: { type: 'integer' } },
      required: ['draftId', 'rev'],
    },
    intent: { enum: ['review', 'send_if_allowed'] },
  },
  required: ['channel', 'recipients', 'brief'],
  additionalProperties: false,
};

const refuse = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
/** What the schema leaves out, as it costs tokens wherever it is shown. */
function checkedArgs(args: unknown): DraftArgs {
  const a = args as DraftArgs;
  requireSizes(args as Record<string, unknown>, MOST);
  if (a.points?.some((p) => p.length > 500)) refuse('points', 'have at most 500 characters each');
  if (a.verbatim?.some((p) => p.length > 1_000)) refuse('verbatim', 'have at most 1000 characters each');
  const { thread } = a;
  if (thread !== undefined) {
    if (Object.values(thread).some((v) => typeof v !== 'string') || typeof thread.account !== 'string')
      refuse('thread', 'is the ref that a read of the thread gave, unchanged');
    if (thread.channel !== a.channel) refuse('thread', 'belongs to another channel');
  }
  for (const f of a.attachments ?? []) {
    const { name, sha256 } = f as Partial<typeof f>;
    if (typeof name !== 'string' || !/^[0-9a-f]{64}$/.test(sha256 ?? ''))
      refuse('attachments', 'have a `name` and the `sha256` of a file card in this chat');
  }
  if (!a.recipients.some((r) => (r.kind ?? 'to') === 'to')) refuse('recipients', 'need one of the kind `to`');
  return a;
}
const questionFor = (name: string): string => `Which "${name}" do you mean?`;

export function draftTool(o: { store: () => Store; pipeline: () => Pipeline }): Tool {
  /** What the owner has already said in this run of a name that means more than one. */
  const saidOf = (runId: string): Map<string, string> =>
    new Map(
      o
        .store()
        .readTx((r) =>
          r
            .prepare(
              `SELECT body ->> 'prompt' AS prompt, body ->> 'answer' AS answer FROM cards
               WHERE run_id = ? AND kind = 'question' AND state = 'resolved' ORDER BY rowid`,
            )
            .all([runId]),
        )
        .map((c) => [String(c['prompt']), String(c['answer'])]),
    );

  async function draft(given: DraftArgs, ctx: ToolContext): Promise<ToolResult> {
    let args = given;
    for (;;) {
      try {
        const { runId, stepId, threadId, bot, space, signal } = ctx;
        return told(args, await o.pipeline().draft(args, { runId, stepId, threadId, bot, space, signal }));
      } catch (e) {
        if (e instanceof NoWay) return { content: [], origin: 'system', isError: true, notYet: e.row };
        if (!(e instanceof Ambiguous) || e.options.length > MOST_OPTIONS) throw e;
        const chosen = saidOf(ctx.runId).get(questionFor(e.asked));
        const one = e.options.find((x) => x.label === chosen);
        if (one === undefined) return ask(e, ctx);
        args = {
          ...args,
          recipients: args.recipients.map((r) =>
            r.handle === undefined && (r.entity === e.asked || r.entity?.startsWith('ent_') === true)
              ? { handle: one.handle, ...(r.kind === undefined ? {} : { kind: r.kind }) }
              : r,
          ),
        };
      }
    }
  }
  function ask(e: Ambiguous, ctx: ToolContext): ToolResult {
    const body: QuestionCard = {
      ...{ prompt: questionFor(e.asked), options: e.options.map((x) => x.label), allowFreeText: false },
    };
    const cardId = ctx.cards.create('question', body as unknown as Json);
    return {
      ...{ origin: 'system', content: facts({ status: 'waiting', code: 'ambiguous_target', cardId }) },
      wait: { needs: 'question', expiresAt: ctx.clock.now() + ANSWER_MS },
    };
  }
  function told(a: DraftArgs, { draft: d, text, labels }: Made): ToolResult {
    const { passed, failures } = d.lint;
    return {
      content: facts(
        {
          ...{ draftId: d.id, cardId: d.cardId, rev: d.rev, voice: d.voice, voiceReason: d.voiceReason },
          ...{ flags: flagsOf(d).flags, missing: d.context.missing },
          lint: passed ? 'passed' : failures.map(({ rule, found, want }) => ({ rule, found, want })),
          ...(a.intent === 'send_if_allowed' ? { notSent: { code: 'needs_approval' } } : {}),
          note: 'It is on a card that the owner can change, copy from or put away; nothing here sends it. Ask them for what is missing.',
        },
        text,
      ),
      ...{ origin: 'agent', labels },
    };
  }

  return {
    name: 'draft_message',
    description:
      'Write to, tell or answer somebody for the owner, as the owner would: a mail, a Slack message or a text. Give the aim and the facts, no wording. It makes a draft for the owner.',
    load: 'deferred',
    isOffered: hasChannel,
    operations: {
      draft: {
        ...{ effect: 'internal_write', schema: SCHEMA, timeoutMs: TIMEOUT_MS },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
    },
    notYet: {
      channel: {
        ...{ kind: 'not_built', lane: 'L22' },
        what: 'I cannot write there for you yet: this version drafts mail, and no Slack message or text.',
        nearest: 'I can give you the text here to copy.',
      },
      account: {
        kind: 'needs_you',
        what: 'No account for this is connected in this space.',
        nearest: 'Connect one in Settings, and I write the draft.',
      },
      thread: {
        ...{ kind: 'not_built', lane: 'L22' },
        what: 'I cannot read that conversation in this version, so I cannot answer in it.',
        nearest: 'I can write a new message.',
      },
    },
    run: async (_, args, ctx) => draft(checkedArgs(args), ctx),
    async resume(_, args, ctx, { by }: WaitEnd) {
      if (by === 'answer') return draft(checkedArgs(args), ctx);
      o.store().tx((t) => {
        const open = t
          .prepare(
            "SELECT id FROM cards WHERE run_id = ? AND kind = 'question' AND state = 'open' ORDER BY rowid DESC LIMIT 1",
          )
          .get([ctx.runId]);
        if (open !== undefined)
          t.updateCard(String(open['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
      });
      const note =
        by === 'owner_message'
          ? 'The owner wrote a message instead; it follows. Nothing was drafted.'
          : 'Nobody said who is meant, so nothing was drafted.';
      return { origin: 'system', content: facts({ status: 'cancelled', code: 'ambiguous_target', note }) };
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: () => 'Writing a message for you',
  };
}
