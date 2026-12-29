import type { Json, JsonObject, MandateDraft, MandateView, TermDraft } from '@xinu/proto';
import { validateTermDraft } from '@xinu/proto/validators';
import { readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { omit } from '../../policy/case.ts';
import { forRun } from '../../policy/mandates/audience.ts';
import { termLine } from '../../policy/mandates/lines.ts';
import type { Mandates } from '../../policy/mandates/index.ts';
import { ownOf } from '../../policy/mandates/own.ts';
import { calendarSubjectRule } from '../../policy/registries.ts';
import type { Store } from '../../store/index.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import type { LabelStore, Tool, ToolContext } from '../types.ts';

const DAY_MS = 24 * 60 * 60_000;
const text = (maxLength: number): Json => ({ type: 'string', minLength: 1, maxLength });
const list = (maxItems: number, items: Json): Json => ({ type: 'array', maxItems, items });
const SUBJECT_KINDS = [
  ...['contact', 'conversation', 'recipients', 'people', 'domain', 'contacts_group', 'wrote_first'],
  ...['site', 'folder', 'command', 'account', 'app', 'job', 'calendar'],
];
const CONDITIONS = [
  ...['automation', 'package', 'first_contact', 'several_people', 'group', 'invitation', 'text', 'same_text'],
  ...['desktop_commit', 'bulk_trash', 'new_bot', 'shared_calendar'],
];
const TERM = {
  type: 'object',
  properties: {
    ...{ tool: text(128), operation: text(128) },
    subject: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: SUBJECT_KINDS },
        ...{ account: text(128), handle: text(320), conversation: text(512), domain: text(253) },
        ...{ handles: list(200, text(320)), group: text(128), origin: text(2048), folderId: text(128) },
        ...{ prefix: list(32, text(256)), bundleId: text(256), nodeId: text(128), name: text(64) },
        calendar: text(1024),
      },
      required: ['kind'],
      additionalProperties: false,
    },
    covers: list(CONDITIONS.length, { type: 'string', enum: CONDITIONS }),
    perDay: { type: 'integer', minimum: 1 },
    sameText: { type: 'integer', minimum: 5 },
    ...{ coversTainted: { type: 'boolean' }, coversDisclosure: { type: 'boolean' } },
  },
  required: ['tool', 'operation', 'subject'],
  additionalProperties: false,
};

interface Wish extends Pick<
  MandateDraft,
  'mandateId' | 'purpose' | 'remove' | 'balance' | 'report' | 'awayDays'
> {
  add?: JsonObject[];
  days?: number;
}

/** What a bot may read of its own mandates, and the one thing that it may do: lay a sheet before the owner (rule 18). */
export function mandateTool(o: {
  store: () => Store;
  mandates: () => Mandates;
  labels: () => Pick<LabelStore, 'read'>;
}): Tool {
  /** A job is one of the bot that asks, and a calendar has the name and the readers that its service says, whatever it says. */
  const subjectOf = async (subject: JsonObject, { bot, space }: ToolContext): Promise<JsonObject> => {
    if (subject['kind'] === 'job') return { ...subject, bot };
    const { account, calendar } = subject;
    const read = calendarSubjectRule();
    if (subject['kind'] !== 'calendar' || typeof account !== 'string' || typeof calendar !== 'string')
      return subject;
    if (read === undefined) throw new XinuError('unsupported', 'no calendar can be read here');
    return { ...(await read(space, { account, calendar })) };
  };
  const termOf = async (x: JsonObject, ctx: ToolContext): Promise<TermDraft> => {
    const subject = await subjectOf(x['subject'] as JsonObject, ctx);
    const term = { ...x, subject };
    if (!validateTermDraft(term))
      throw new XinuError('invalid_argument', `a term about ${termKind(subject)} needs other fields`);
    return term;
  };

  async function propose(wish: Wish, ctx: ToolContext): Promise<JsonObject> {
    const { add, days } = wish;
    const terms = await Promise.all((add ?? []).map((x) => termOf(x, ctx)));
    const draft: MandateDraft = {
      ...omit(wish, 'add', 'days'),
      ...{ bot: ctx.bot, space: ctx.space },
      ...(add === undefined ? {} : { add: terms }),
      ...(days === undefined ? {} : { notAfter: ctx.clock.now() + days * DAY_MS }),
    };
    await o.mandates().readGroups(draft);
    const made = o.store().tx((t) =>
      o.mandates().propose(t, draft, {
        ...{ bot: ctx.bot, runId: ctx.runId, threadId: ctx.threadId },
        labels: o.labels().read(ctx.threadId).labels,
        source: ctx.attended
          ? `The bot ${ctx.bot} asked for it in a chat with you`
          : `The bot ${ctx.bot} asked for it in work that it did alone`,
      }),
    );
    return { ...made, status: 'waiting for the owner, who alone can sign it' };
  }

  /** Of a bound run its own mandate alone, and of any other those of this bot in this space that its talk may know of. */
  function status(ctx: ToolContext): JsonObject {
    return o.store().readTx((r) => {
      const bound = readRun(r, ctx.runId).mandate;
      const mine = bound === undefined ? { bot: ctx.bot, space: ctx.space } : undefined;
      const own = forRun(r, ctx.runId);
      const found = o
        .mandates()
        .view(r, mine, (whose) => bound !== undefined || whose === null || whose === own)
        .filter((m) =>
          bound === undefined ? m.state === 'in_force' : m.mandateId === (ownOf(r, bound, own)?.id ?? bound),
        );
      return { bound: bound !== undefined, mandates: found.map(shown) };
    });
  }

  return {
    name: 'mandate',
    description:
      'See what the owner has signed that you may do alone and what is left of it, or lay a sheet before the owner to sign for work that goes on without them. A proposal allows nothing until it is signed.',
    load: 'deferred',
    operations: {
      status: {
        ...{ effect: 'read', labels: { readsPrivate: false, returnsUntrusted: false } },
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
      propose: {
        ...{
          effect: 'internal_write',
          deletes: false,
          labels: { readsPrivate: false, returnsUntrusted: false },
        },
        schema: {
          type: 'object',
          properties: {
            purpose: { ...(text(200) as JsonObject), description: 'One sentence on what the work is for' },
            mandateId: { ...(text(128) as JsonObject), description: 'Only to change one that is there' },
            add: list(40, TERM),
            remove: list(40, text(128)),
            balance: {
              type: 'object',
              properties: {
                modelDayMicro: { type: 'integer', minimum: 0 },
                modelMonthMicro: { type: 'integer', minimum: 0 },
              },
              required: ['modelDayMicro', 'modelMonthMicro'],
              additionalProperties: false,
            },
            report: { type: 'string', enum: ['each', 'brief', 'weekly', 'failures'] },
            awayDays: { type: 'integer', minimum: 1, maximum: 365 },
            days: { type: 'integer', minimum: 1, maximum: 365, description: 'How long it is to count' },
          },
          additionalProperties: false,
        },
      },
    },
    async run(op, args, ctx) {
      const value = op === 'status' ? status(ctx) : await propose(args as Wish, ctx);
      return { origin: 'system', content: facts(value) };
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: (op) => (op === 'status' ? 'Looking at its mandate' : 'Writing a mandate for you to sign'),
  };
}

const termKind = (subject: JsonObject): string =>
  typeof subject['kind'] === 'string' ? subject['kind'] : 'this';

const shown = (m: MandateView): JsonObject => ({
  ...{ mandateId: m.mandateId, purpose: m.purpose, everyday: m.everyday, state: m.state },
  terms: m.terms.map((x) => ({
    ...{ id: x.grant.grantId, state: x.state, allows: termLine(x), covers: [...(x.grant.covers ?? [])] },
  })),
  left: { ...m.left },
  ...{ balance: { ...m.balance }, report: m.report, awayDays: m.awayDays },
  until: new Date(m.notAfter).toISOString(),
});
