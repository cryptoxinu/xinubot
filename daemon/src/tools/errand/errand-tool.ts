import type { JsonObject, Labels } from '@xinu/proto';
import { Quoted, XinuError } from '../../errors.ts';
import type { Errand } from '../../errands/types.ts';
import { OVER } from '../../errands/types.ts';
import { readErrand } from '../../errands/store.ts';
import type { Errands, OperateArgs, PlanArgs, PressArgs, Release } from '../../errands/service.ts';
import type { Said } from '../../errands/outcome.ts';
import type { ErrandParts } from '../../errands/parts.ts';
import { TOOL, keyOf } from '../../errands/parts.ts';
import { shownErrand, shownMap, shownPlan } from '../../errands/words-of.ts';
import { isProvedUndone, isSentByItself } from '../../errands/fill.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import type { OwnerOrder } from '../../policy/types.ts';
import { domainOf } from '../../connectors/shared/handles.ts';
import { result } from '../browser/browser-tool.ts';
import { NONE } from '../labels.ts';
import { NeverBegun } from '../limits.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';

/** A tab can wait for a quarter of an hour in the line, and a form can have twenty pages. */
const OPEN_MS = 20 * 60_000;
const FILL_MS = 10 * 60_000;
const PRESS_MS = 3 * 60_000;
const MOST_CHARS = 40_000;

export interface ErrandToolParts {
  parts: ErrandParts;
  errands: Errands;
  addresses(): AddressRecord;
  ownerOrder(): OwnerOrder;
}
interface IdArgs {
  errandId: string;
}

const text = (maxLength: number): JsonObject => ({ type: 'string', maxLength });
const id = text(40);
const digest = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const object = (properties: JsonObject, required: string[]): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const LINE = object(
  {
    ...{ field: id, answer: id, file: digest, option: text(2000), draft: text(20_000) },
    blank: { type: 'boolean', const: true },
  },
  ['field'],
);
const PRESS = object({ errandId: id, snapshotId: id, ref: text(20) }, ['errandId', 'snapshotId', 'ref']);
const ONE = object({ errandId: id }, ['errandId']);

const AGAIN = 'the site did not take it: change the plan and `ask` the owner to sign once more';
/** All that reads or makes a digest. To look at a form that is there, or to close it, needs none. */
const NEEDS_KEY: ReadonlySet<string> = new Set([
  ...['open', 'plan', 'ask', 'fill', 'operate', 'step', 'submit'],
]);
const OUTSIDE = {
  effect: 'external_effect',
  reach: 'others',
  deletes: false,
  labels: 'per_result',
} as const;

/** Web forms for the owner: the bot plans, the owner signs one sheet, and code types and sends what stands on it (L46a). */
export function errandTool(o: ErrandToolParts): Tool {
  const { parts: p, errands } = o;
  const labels = (space: string): Labels => ({ ...NONE, spaces: [space], untrusted: true });
  const now = (e: Errand): Errand => p.store().readTx((r) => readErrand(r, e.id));
  const say = (ctx: ToolContext, facts: JsonObject, outline?: string): ToolResult =>
    result(labels(ctx.space), facts, outline);
  const waits = (ctx: ToolContext, e: Errand, note: string): ToolResult => ({
    ...say(ctx, { errandId: e.id, state: e.state, waits: 'owner', note }),
    wait: { needs: 'draft_review', draftId: e.id, expiresAt: e.plan.limit.until },
  });
  const receipt = (ctx: ToolContext, e: Errand, ref: JsonObject = {}): Pick<ToolResult, 'receipt'> => ({
    receipt: { level: 'submitted', ref: { errandId: e.id, origin: e.origin, ...ref }, at: ctx.clock.now() },
  });

  const readForm = async (errandId: string, ctx: ToolContext): Promise<ToolResult> => {
    const { e, look, why } = await errands.read(errandId, ctx);
    if (why !== null) {
      const over = errands.handOver(e.id, why);
      return say(ctx, { errandId: e.id, state: over.state, note: why, map: shownMap(look.map) });
    }
    const plan = p.store().readTx((r) => shownPlan(p, r, e));
    const { earlier } = p.store().readTx((r) => shownErrand(p, r, e));
    return say(ctx, {
      ...{ errandId: e.id, map: shownMap(look.map), pagesRead: e.plan.pages.length, isWhole: e.plan.isWhole },
      ...{ ...plan, earlier: earlier ?? [] },
      note:
        plan['undecided'] === undefined
          ? 'nothing is typed yet: `plan` the gaps, then `ask` puts one sheet before the owner'
          : 'nothing is typed yet: first name the one button of each page in `undecided`, with `plan` and `buttons`, or with `ask` and `control` where its class is unknown',
    });
  };
  // A mail gives this exact link to the form tool alone. It still needs the owner's order before navigation.
  const formSource = async (threadId: string, url: string) => {
    const record = o.addresses();
    const facts = await record.facts(threadId, url);
    const mail = await record.formMail(threadId, url);
    const address =
      mail === undefined
        ? facts
        : { ...facts, unchanged: true, siteGiven: true, composedLength: 0, learnedFrom: mail.from };
    return { address, mail };
  };
  const open = async (args: unknown, ctx: ToolContext): Promise<ToolResult> => {
    const a = args as { address: string; purpose: string; for?: string };
    const { address, mail } = await formSource(ctx.threadId, a.address);
    const sender = mail?.sender;
    const origin = URL.parse(a.address)?.origin ?? '';
    const order = await o.ownerOrder().of({
      ...{ runId: ctx.runId, stepId: ctx.stepId, tool: TOOL, operation: 'open', effect: 'read' },
      ...{ subject: null, risks: [], machine: 'host', account: null },
      target: { url: a.address, origin, ...(sender === undefined ? {} : { sender: domainOf(sender) }) },
      address,
      payload: new TextEncoder().encode(
        `Open the form ${a.address}${sender === undefined ? '' : ` from ${sender}`}`,
      ),
    });
    const from = mail === undefined ? address.learnedFrom : (sender ?? 'a mail');
    const e = errands.begin(a, ctx, {
      ...(from === undefined ? {} : { from }),
      ...(mail !== undefined || order.answer !== 'nobody could say' ? { order } : {}),
    });
    if (e.state === 'proposed')
      return waits(ctx, e, 'the owner did not ask for this: they decide on the card whether it is opened');
    if (e.state !== 'planning') return status(e, ctx);
    return readForm(e.id, ctx);
  };
  const status = (e: Errand, ctx: ToolContext, more: JsonObject = {}): ToolResult =>
    say(ctx, { ...p.store().readTx((r) => shownErrand(p, r, now(e))), ...more });

  /** Only what is proved. After the first touch of the page nobody can say that nothing was done. */
  const provably = async (ctx: ToolContext, work: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof NeverBegun || !isProvedUndone(e)) throw e;
      const said = e instanceof XinuError ? `${e.code}: ${e.message}` : 'nothing was done';
      return { ...say(ctx, { note: said }), isError: true, applied: false };
    }
  };

  const fill = async ({ errandId }: IdArgs, ctx: ToolContext): Promise<ToolResult> => {
    const { e, done, asks } = await errands.fill(errandId, ctx);
    // What was typed stands there, and the site has answered to a file: this is no act of which nothing is left.
    if (done.refused !== undefined) return { ...status(e, ctx, { note: AGAIN }), ...receipt(ctx, e) };
    const why = done.sendsItself === true ? (done.stopped ?? '') : errands.ownersPart(done.look, e.plan);
    const isFull = done.sendsItself === true || done.fields.every((x) => x.now === 'matches');
    const facts = {
      ...{ errandId, map: shownMap(done.look.map, done.fields), problems: done.problems },
      ...(done.stopped === undefined ? {} : { stopped: done.stopped }),
      ...(asks ? { ...p.store().readTx((r) => shownPlan(p, r, e)), note: NEXT['new'] ?? '' } : {}),
    };
    if (why === null || !isFull) return { ...say(ctx, facts), ...receipt(ctx, e) };
    const over = errands.handOver(e.id, why);
    return { ...say(ctx, { ...facts, state: over.state, note: why }), ...receipt(ctx, e) };
  };
  const operate = async (a: OperateArgs, ctx: ToolContext): Promise<ToolResult> => {
    const worked = await errands.operate(a, ctx).catch((error: unknown) => {
      if (!isSentByItself(error)) throw error;
      return error.message;
    });
    if (typeof worked === 'string') {
      const over = errands.handOver(a.errandId, worked);
      return {
        ...say(ctx, { errandId: a.errandId, state: over.state, note: worked }),
        ...receipt(ctx, over),
      };
    }
    const { look, outline, now: is } = worked;
    const { snapshotId } = look.map;
    const e = errands.mine(a.errandId, ctx);
    return {
      ...say(ctx, { errandId: a.errandId, field: a.field, now: is, snapshotId }, outline),
      ...receipt(ctx, e),
    };
  };
  const NEXT: Readonly<Record<string, string>> = {
    known: 'the next page is open: use `fill`',
    covered: 'the next page asks for nothing that is not signed for: use `fill`',
    new: 'this page asks for something new: `plan` it, then `ask` the owner once',
    stays: 'the page did not let it go, and nothing was sent: see its errors',
  };
  const step = async (a: PressArgs, ctx: ToolContext): Promise<ToolResult> => {
    const { look, is, said } = await errands.step(a, ctx);
    const e = errands.mine(a.errandId, ctx);
    if (is === 'unclear')
      throw new XinuError('tool_failed', 'nobody knows what the site made of it', {
        ...{ applied: 'unknown', because: 'the page after it does not say whether it was taken' },
      });
    if (is === 'refused') return refused(e, ctx);
    if (is === 'sent' && said !== undefined) return sent(e, said, ctx);
    const why = look === null ? null : errands.ownersPart(look, e.plan);
    const map = look === null ? {} : { map: shownMap(look.map) };
    if (why !== null && look?.map.puzzle === 'none') {
      const over = errands.handOver(e.id, why);
      return { ...say(ctx, { errandId: e.id, state: over.state, note: why, ...map }), ...receipt(ctx, e) };
    }
    if (is === 'stays')
      return { ...say(ctx, { errandId: e.id, ...map, note: NEXT[is] ?? '' }), isError: true, applied: false };
    const plan = is === 'new' ? p.store().readTx((r) => shownPlan(p, r, e)) : {};
    return { ...say(ctx, { errandId: e.id, ...map, ...plan, note: NEXT[is] ?? '' }), ...receipt(ctx, e) };
  };
  const refused = (e: Errand, ctx: ToolContext): ToolResult => {
    return { ...status(e, ctx, { note: AGAIN }), isError: true, applied: false };
  };
  const sent = (e: Errand, said: Said, ctx: ToolContext): ToolResult => {
    errands.keep(e.id, said, keyOf(ctx));
    return { ...status(e, ctx, { note: 'this control has sent the form' }), ...receipt(ctx, e) };
  };
  const submit = async (a: PressArgs, ctx: ToolContext): Promise<ToolResult> => {
    const { said } = await errands.submit(a, ctx);
    const e = errands.mine(a.errandId, ctx);
    if (said.state === 'accepted') {
      const ref = said.reference === undefined ? {} : { reference: said.reference };
      return { ...status(e, ctx), ...receipt(ctx, e, ref) };
    }
    // Whether it arrived is for the owner to say, or for proof. Nobody presses it again before that (rule 22).
    if (said.state === 'unconfirmed') {
      const { said: words, because } = said;
      const failed = new XinuError('tool_failed', words, { applied: 'unknown', because: because ?? words });
      throw because === undefined ? failed : new Quoted(failed, labels(ctx.space));
    }
    return refused(e, ctx);
  };

  return {
    name: TOOL,
    about: 'a form on the web',
    description:
      'Fills in and sends a form on a web page for the owner: applications, sign-ups, requests, bookings, orders. `open` reads it, `plan` says what goes into each field, `ask` gets one signature, then `fill`, `step` and `submit`. It types only what the owner signed, and sends once.',
    load: 'deferred',
    localSummary: 'Fills in web forms from one sheet that the owner signs, and sends each once',
    operations: {
      open: {
        schema: object({ address: text(2048), purpose: { ...text(200), minLength: 1 }, for: id }, [
          ...['address', 'purpose'],
        ]),
        ...{ effect: 'read', labels: 'per_result', waits: true, timeoutMs: OPEN_MS, maxChars: MOST_CHARS },
      },
      plan: {
        schema: object(
          {
            errandId: id,
            lines: { type: 'array', items: LINE, maxItems: 300 },
            files: { type: 'array', items: digest, maxItems: 20 },
            buttons: { type: 'array', items: id, maxItems: 20 },
          },
          ['errandId'],
        ),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result', maxChars: MOST_CHARS },
      },
      ask: {
        schema: object({ errandId: id, control: text(20) }, ['errandId']),
        ...{
          effect: 'internal_write',
          deletes: false,
          labels: 'per_result',
          waits: true,
          maxChars: MOST_CHARS,
        },
      },
      fill: { schema: ONE, ...OUTSIDE, timeoutMs: FILL_MS, maxChars: MOST_CHARS },
      operate: {
        schema: object(
          {
            ...{ errandId: id, field: id, snapshotId: id, ref: text(20) },
            gesture: { type: 'string', enum: ['click', 'key', 'scroll', 'type_line'] },
            key: {
              type: 'string',
              enum: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape', 'Tab', 'Home', 'End'],
            },
            direction: { type: 'string', enum: ['up', 'down'] },
          },
          ['errandId', 'field', 'snapshotId', 'gesture'],
        ),
        ...{ ...OUTSIDE, timeoutMs: PRESS_MS, maxChars: MOST_CHARS },
      },
      step: { schema: PRESS, ...OUTSIDE, timeoutMs: PRESS_MS, maxChars: MOST_CHARS },
      submit: { schema: PRESS, ...OUTSIDE, timeoutMs: PRESS_MS, maxChars: MOST_CHARS },
      status: { schema: ONE, effect: 'read', labels: 'per_result' },
      close: { schema: ONE, effect: 'internal_write', deletes: false, labels: 'per_result' },
    },
    summary: (op) =>
      ({
        ...{ open: 'Reading a form', plan: 'Planning a form', ask: 'Asking you about a form' },
        ...{ fill: 'Filling in a form', operate: 'Filling in a form', step: 'Going to the next page' },
        ...{ submit: 'Sending a form', status: 'Looking at a form', close: 'Closing a form' },
      })[op] ?? 'Working on a form',

    async facts(op, args, ctx): Promise<ActionFacts> {
      if (NEEDS_KEY.has(op) && op !== 'open') await p.key.load();
      if (['fill', 'operate', 'step', 'submit'].includes(op)) return errands.facts(op as Release, args, ctx);
      const plain = { subject: null, risks: [], machine: 'host', account: null };
      if (op !== 'open') {
        const { errandId } = args as IdArgs;
        const payload = new TextEncoder().encode(`${op} ${errandId}`);
        return { ...plain, target: { errandId }, payload };
      }
      const { address } = args as { address: string };
      const origin = URL.parse(address)?.origin ?? '';
      return {
        ...{ ...plain, target: { url: address, origin } },
        payload: new TextEncoder().encode(`Open the form ${address}`),
        address: (await formSource(ctx.threadId, address)).address,
      };
    },

    async run(op, args, ctx) {
      if (NEEDS_KEY.has(op)) await p.key.load();
      const { errandId } = args as IdArgs;
      switch (op) {
        case 'open':
          return open(args, ctx);
        case 'plan': {
          const { e, problems } = errands.plan(args as PlanArgs, ctx);
          return say(ctx, { errandId, problems, ...p.store().readTx((r) => shownPlan(p, r, e)) });
        }
        case 'ask': {
          const e = errands.ask(errandId, ctx, (args as { control?: string }).control);
          return waits(ctx, e, 'the owner has the card; this goes on by itself when they have answered');
        }
        case 'fill':
          return provably(ctx, () => fill(args as IdArgs, ctx));
        case 'operate':
          return provably(ctx, () => operate(args as OperateArgs, ctx));
        case 'step':
          return provably(ctx, () => step(args as PressArgs, ctx));
        case 'submit':
          return provably(ctx, () => submit(args as PressArgs, ctx));
        case 'close':
          return status(await errands.close(errandId, ctx), ctx);
        default:
          return status(errands.mine(errandId, ctx), ctx);
      }
    },

    lookup: (op, action) => errands.lookup(op, action),

    async resume(op, args, ctx, end) {
      await p.key.load();
      const draftId = end.wait.needs === 'draft_review' ? end.wait.draftId : (args as IdArgs).errandId;
      const e = errands.lapse(draftId) ?? errands.mine(draftId, ctx);
      if (e.state === 'waiting_owner' || e.state === 'proposed')
        return say(ctx, {
          ...{ errandId: e.id, state: e.state },
          note: 'the card is still open: nothing is typed or sent before the owner answers it',
        });
      if (OVER.has(e.state) || e.state === 'interrupted') return status(e, ctx);
      if (op === 'open' && e.state === 'planning') return readForm(e.id, ctx);
      const note = e.state === 'running' ? 'signed: use `fill`' : 'answered: go on with `plan` and `ask`';
      return status(e, ctx, { note });
    },
  };
}
