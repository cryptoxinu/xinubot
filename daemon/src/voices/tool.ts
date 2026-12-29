import type { Json, QuestionCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { forAnswer } from '../tools/cards/ask-owner.ts';
import { NONE } from '../tools/labels.ts';
import { facts, wordsOnly } from '../tools/files/parts.ts';
import { requireSizes } from '../tools/memory/index.ts';
import { cardOf } from '../tools/outcome.ts';
import type { Tool, ToolContext, ToolResult, WaitEnd } from '../tools/types.ts';
import { answeringOf } from './answering.ts';
import { flagsOf } from './card.ts';
import { isOwners } from './drafts.ts';
import { type DraftArgs, type Made, NoWay, type Pipeline } from './pipeline.ts';
import { type SentOrNot, hasChannel, sendIfAllowed } from './ports.ts';
import type { Draft } from './types.ts';
import { Ambiguous } from './who.ts';
import { isAsked } from './who-asks.ts';

/** Two calls of a model at their longest, what is read around them, and a send that is let go. */
const TIMEOUT_MS = 300_000;
const READ_MS = 30_000;
/** How long a run that is to send waits for its owner (contracts, section 11). */
const REVIEW_MS = 24 * 60 * 60_000;
const MOST_OPTIONS = 6;
const MOST = { brief: 500, points: 12, verbatim: 5, subject: 200, recipients: 20, channel: 40 } as const;

const TEXT = { type: 'string' };
const TEXTS = { type: 'array', items: TEXT };
// A search shows all of it and a bot can pin it, so sizes are checked in code and only what a model gets wrong is said here.
const SCHEMA = {
  type: 'object',
  properties: {
    channel: { enum: ['mail', 'slack', 'text', 'x'] },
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
    brief: TEXT,
    points: TEXTS,
    verbatim: TEXTS,
    subject: TEXT,
    thread: { type: 'object', description: 'ref from read' },
    attachments: {
      type: 'array',
      items: { type: 'object' },
      description: 'Chat filename, sha256, public X description.',
    },
    replaces: {
      type: 'object',
      properties: { draftId: TEXT, rev: { type: 'integer' } },
      required: ['draftId', 'rev'],
    },
    intent: { enum: ['review', 'send_if_allowed'] },
    desk: { type: 'string', description: 'Trips value, review only' },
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
  // A post is for whoever reads it. Whom it answers is said by the thread alone.
  const isPost = a.channel === 'x';
  requireSizes({ ...(args as Record<string, unknown>), ...(isPost ? { recipients: undefined } : {}) }, MOST);
  if (a.desk !== undefined && a.intent !== 'review') refuse('intent', 'must be review for a rental desk');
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
    if (isPost && typeof f.description !== 'string') refuse('attachments', 'need a picture description');
    if (typeof name !== 'string' || !/^[0-9a-f]{64}$/.test(sha256 ?? ''))
      refuse('attachments', 'have a `name` and the `sha256` of a file card in this chat');
  }
  if (isPost) return { ...a, recipients: [] };
  if (!a.recipients.some((r) => (r.kind ?? 'to') === 'to')) refuse('recipients', 'need one of the kind `to`');
  return a;
}
const ON_CARD =
  'It is on a card that the owner can change, copy from or put away; nothing here sends it. Ask them for what is missing.';
/** Whatever stands there by now is the owner's, and no bot is told of it. */
const THEIRS =
  'The owner has had a hand in this draft on its card, so what it says is theirs. Do not write it again unless they ask.';
const GOES =
  'It goes out by itself in a few seconds, unless the owner takes it back on its card. Do not send it again, and do not say yet that it has gone.';
const ASKED_WHO =
  'It has not gone out. They ask whether a person or a program writes to them. The owner has that question on a card and answers it themself: say nothing about it to anybody. Once they have, this text goes by itself: do not write it again. Go on with everything else now.';
/** Nobody of those who get it is to be answered, so there is no such card. */
const WAITS_FOR_WHO =
  'It has not gone out. Somebody there asks whether a person or a program writes to them, and only the owner answers that: say nothing about it to anybody. The owner is told that this text waits on its card: do not write it again. Go on with everything else now.';
const TAKEN_OVER =
  'It has not gone out. The owner writes to these people themself for now, so this text waits on its card. Go on with everything else.';
const WAITS_ALONE =
  'It has not gone out. It waits for the owner on its card, which says why: do not write it again, and do not tell them of it. End this work.';
const questionFor = ({ asked, options }: Ambiguous): QuestionCard => ({
  ...{ prompt: `Which "${asked}" do you mean?`, options: options.map((x) => x.label), allowFreeText: false },
});
/** What was asked, with every answer that there was to choose from. */
const wholeOf = (prompt: unknown, options: unknown): string => JSON.stringify([prompt, options]);

export function draftTool(o: { store: () => Store; pipeline: () => Pipeline }): Tool {
  /** Whether this run answers a conversation on the owner's standing word (R-731). */
  const isAnswer = (runId: string): boolean => o.store().readTx((r) => answeringOf(r, runId)) !== null;
  /** What the owner has already said in this run, by the whole question: the same name can mean others by now. */
  const saidOf = (runId: string): Map<string, { answer: string; isTap: boolean }> =>
    new Map(
      o
        .store()
        .readTx((r) =>
          r
            .prepare(
              `SELECT c.body, c.body ->> 'answer' AS answer,
                 d.is_owners = 1 AND d.kind <> 'cli' AS is_tap
               FROM cards c LEFT JOIN devices d ON d.id = c.resolved_by AND d.state = 'enrolled'
               WHERE c.run_id = ? AND c.kind = 'question' AND c.state = 'resolved' ORDER BY c.rowid`,
            )
            .all([runId]),
        )
        .map((c) => [c, JSON.parse(String(c['body'])) as Partial<QuestionCard>] as const)
        .map(([c, { prompt, options }]) => [
          wholeOf(prompt, options),
          { answer: String(c['answer']), isTap: c['is_tap'] === 1 },
        ]),
    );

  async function draft(given: DraftArgs, ctx: ToolContext): Promise<ToolResult> {
    let args = given;
    const tapped: string[] = [];
    for (;;) {
      try {
        const { runId, stepId, threadId, bot, space, signal } = ctx;
        const made = await o.pipeline().draft(args, { runId, stepId, threadId, bot, space, signal, tapped });
        // What the owner asked to see is only shown, whatever the call says. What they have signed goes, whatever it says.
        const isToGo = args.intent === 'send_if_allowed' || isAnswer(ctx.runId);
        if (!isToGo || made.draft.context.seeFirst === true) return told(made);
        const { id, rev } = made.draft;
        const came = (await sendIfAllowed()?.(id, { runId, stepId, rev, signal })) ?? {
          notSent: { code: 'needs_approval' },
        };
        return afterSend(o.pipeline().asItIs(made), came, ctx);
      } catch (e) {
        if (e instanceof NoWay) return { content: [], origin: 'system', isError: true, notYet: e.row };
        if (!(e instanceof Ambiguous) || e.options.length > MOST_OPTIONS) throw e;
        const { prompt, options } = questionFor(e);
        const chosen = saidOf(ctx.runId).get(wholeOf(prompt, options));
        const one = e.options.find((x) => x.label === chosen?.answer);
        if (one === undefined) return ask(e, ctx);
        // A bot can have a command line in its hand.
        if (one.isOld === true && chosen?.isTap !== true)
          throw new XinuError(
            'policy_blocked',
            'an address that the address book has no more is chosen in the app, and not on a command line',
          );
        if (one.isOld === true) tapped.push(one.handle);
        args = {
          ...args,
          recipients: args.recipients.map((r) =>
            r.entity === e.of.entity && r.handle === e.of.handle
              ? { handle: one.handle, ...(r.kind === undefined ? {} : { kind: r.kind }) }
              : r,
          ),
        };
      }
    }
  }
  /** With the labels of that conversation alone. The ref in it is what `thread` of a draft takes. */
  async function conversation({ runId, threadId }: ToolContext): Promise<ToolResult> {
    try {
      const { ref, excerpt } = await o.pipeline().conversation({ runId, threadId });
      const { subject, people = [], text, origin, labels } = excerpt;
      return {
        content: facts({ thread: ref, people, ...(subject === undefined ? {} : { subject }) }, text),
        ...{ origin, labels },
      };
    } catch (e) {
      if (e instanceof NoWay)
        return { content: [], origin: 'system', isError: true, notYet: e.row, labels: NONE };
      throw e;
    }
  }
  function ask(e: Ambiguous, ctx: ToolContext): ToolResult {
    const cardId = ctx.cards.create('question', questionFor(e) as unknown as Json);
    return {
      ...{ origin: 'system', content: facts({ status: 'waiting', code: 'ambiguous_target', cardId }) },
      wait: forAnswer(ctx, cardId),
    };
  }
  /** One that the run was to send. What did not go waits for the owner, and the run waits with its card (R-109). */
  function afterSend(made: Made, came: SentOrNot, ctx: ToolContext): ToolResult {
    if ('sent' in came) return told(made, came, 'It has gone out. Do not send it again.');
    if ('goesAt' in came) return told(made, undefined, GOES);
    const { id, state } = made.draft;
    // Of one that nobody knows the outcome of the run ends, and one that is over ends no wait any more.
    const isOver =
      came.notSent.code === 'outcome_unknown' || ['sent', 'discarded', 'expired'].includes(state);
    // The owner has the question on a card of its own, so nothing else of this work waits for it.
    if (came.notSent.why === 'who_writes' || came.notSent.why === 'taken_over')
      return told(made, came, came.notSent.why === 'taken_over' ? TAKEN_OVER : whoNote(made.draft, ctx));
    // Work that answers a conversation has no use for the wait: the next message there would find it still waiting.
    if (isAnswer(ctx.runId) && !isOver) return told(made, came, WAITS_ALONE);
    return {
      ...told(made, came),
      ...(isOver
        ? {}
        : { wait: { needs: 'draft_review', draftId: id, expiresAt: ctx.clock.now() + REVIEW_MS } }),
    };
  }
  const whoNote = (d: Draft, { clock }: ToolContext): string =>
    o.store().readTx((r) => isAsked(r, d, clock.now())) ? ASKED_WHO : WAITS_FOR_WHO;
  function told({ draft: d, text, labels }: Made, came?: SentOrNot, note = ON_CARD): ToolResult {
    if (isOwners(d)) {
      const status = { draftId: d.id, cardId: d.cardId, status: d.state };
      const theirs = came !== undefined && 'sent' in came ? note : THEIRS;
      return { origin: 'system', content: facts({ ...status, ...came, note: theirs }) };
    }
    const { passed, failures } = d.lint;
    return {
      content: facts(
        {
          ...{ draftId: d.id, cardId: d.cardId, rev: d.rev, voice: d.voice, voiceReason: d.voiceReason },
          ...{ flags: flagsOf(d).flags, missing: d.context.missing },
          lint: passed ? 'passed' : failures.map(({ rule, found, want }) => ({ rule, found, want })),
          ...came,
          note,
        },
        text,
      ),
      ...{ origin: 'agent', labels },
    };
  }
  /** What became of the draft that the run waited for. It is told by code: the text is the owner's by now. */
  function reviewed(draftId: string, by: WaitEnd['by']): ToolResult {
    const state = o
      .store()
      .readTx((r) => r.prepare('SELECT state FROM drafts WHERE id = ?').get([draftId])?.['state']);
    const over: Record<string, string> = {
      sent: 'The owner has sent it.',
      discarded: 'The owner has put it away. It does not go out.',
      expired: 'Nobody sent it in time. It does not go out.',
      sending: 'The owner has said yes, and it is not known yet whether it went.',
    };
    const status = typeof state === 'string' && over[state] !== undefined ? state : 'waiting';
    const note =
      over[status] ??
      (by === 'owner_message'
        ? 'The owner wrote a message instead; it follows. The draft is still on its card.'
        : 'It has not gone out. It is still on its card, and the owner can send it from there.');
    return { origin: 'system', content: facts({ draftId, status, note: `${note} Do not write it again.` }) };
  }

  return {
    name: 'draft_message',
    description:
      "Write, tell or answer in the owner's voice. Mail, Slack, text or X. Goal and facts. `conversation`: read.",
    load: 'deferred',
    isOffered: hasChannel,
    operations: {
      draft: {
        ...{ effect: 'internal_write', schema: SCHEMA, timeoutMs: TIMEOUT_MS },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
      conversation: {
        ...{ effect: 'read', labels: 'per_result', timeoutMs: READ_MS },
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
    },
    notYet: {
      channel: {
        ...{ kind: 'not_built', lane: 'L22' },
        what: 'I cannot write there for you yet: this version drafts mail and Slack messages, and no text.',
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
    run: async (op, args, ctx) => (op === 'conversation' ? conversation(ctx) : draft(checkedArgs(args), ctx)),
    async resume(_, args, ctx, { by, wait }: WaitEnd) {
      if (wait.needs === 'draft_review') return reviewed(wait.draftId, by);
      if (by === 'answer') return draft(checkedArgs(args), ctx);
      o.store().tx((t) => {
        const open = t
          .prepare("SELECT id FROM cards WHERE id = ? AND state = 'open'")
          .get([cardOf(wait) ?? '']);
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
