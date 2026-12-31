import type { ErrorCode } from '@xinu/proto';
import { Quoted, XinuError } from '../../errors.ts';
import { isRuled, onwardOf } from '../../policy/onward.ts';
import { isLocalOnly } from '../../policy/settings.ts';
import type { Decision, LabelStore, Policy, ProposedAction } from '../../policy/types.ts';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import { type FetchOrder, type PageFetcher, openable } from '../../web/fetch/pipeline.ts';
import { READER } from '../../web/fetch/reader.ts';
import { FROM_WEB } from '../../web/results.ts';
import { NONE } from '../labels.ts';
import type { ActionFacts, ToolContext } from '../types.ts';

export const FETCH_TOOL = 'web_fetch';

export interface OpeningParts {
  store: () => Store;
  labels: () => LabelStore;
  policy: () => Pick<Policy, 'evaluate' | 'refusalCode' | 'refusalText'>;
  addresses: AddressRecord;
  pages: PageFetcher;
  /** The one listed reader of this space, or none. */
  reader(space: string, runId?: string): FetchOrder['reader'];
}
export interface Refused {
  status: 'refused';
  code: ErrorCode;
  message: string;
}
const refused = (code: ErrorCode, message: string): Refused => ({ status: 'refused', code, message });

export interface Opening {
  /** Whether what this run knows stays on this Mac. */
  isLocal: (ctx: ToolContext) => boolean;
  readerOf: (ctx: ToolContext) => FetchOrder['reader'];
  /** `isAlone`: no reader will be asked for it. */
  factsOf: (url: string, ctx: ToolContext, o?: { isAlone: true }) => Promise<ActionFacts>;
  mayGoFor: (ctx: ToolContext) => FetchOrder['mayGo'];
  judge: (url: string, ctx: ToolContext) => Promise<Refused | null>;
}

/** What is asked before a tool opens an address of the web. An address is judged as one of `web_fetch`, whoever opens it. */
export function opening(p: OpeningParts): Opening {
  const isLocal = (ctx: ToolContext): boolean => {
    const spaces = [ctx.space, ...p.labels().read(ctx.threadId).labels.spaces];
    return p.store().readTx((r) => spaces.some((s) => isLocalOnly(r, s)));
  };
  const readerOf = (ctx: ToolContext): FetchOrder['reader'] =>
    isLocal(ctx) ? undefined : p.reader(ctx.space, ctx.runId);

  /** What is judged of one address: the site, and the reader when one may get the address too. */
  const factsOf: Opening['factsOf'] = async (url, ctx, o) => {
    const { origin } = openable(url);
    return {
      ...{ subject: { kind: 'site', origin }, target: { url }, risks: [], account: null, machine: 'host' },
      payload: new TextEncoder().encode(`Open ${url}`),
      address: await p.addresses.facts(ctx.threadId, url),
      ...(o?.isAlone === true || readerOf(ctx) === undefined
        ? {}
        : { sink: { kind: 'listed_reader', names: READER } }),
    };
  };

  /** A site may send on to a place that a rule of the owner speaks of (R-606). Undefined where none of them holds. */
  const mayGoFor = (ctx: ToolContext): FetchOrder['mayGo'] => {
    const { runId, stepId, clock } = ctx;
    if (!p.store().readTx((r) => isRuled(r, runId, clock.now()))) return undefined;
    const by = { runId, stepId, tool: FETCH_TOOL, operation: 'fetch' };
    return (next) => {
      const held = p.store().readTx((r) => onwardOf(r, by, next, clock.now()));
      if (held !== null)
        throw new Quoted(
          new XinuError(held.code, `the site sends on to ${next.origin}, and ${held.why}`),
          FROM_WEB,
        );
    };
  };

  /** Null when it may be opened (rule 17). One that needs the owner's word asks only when it is alone in its call. */
  const judge = async (url: string, ctx: ToolContext): Promise<Refused | null> => {
    try {
      const { runId, stepId, threadId, space } = ctx;
      const labels = unionLabels(p.labels().read(threadId).labels, { ...NONE, spaces: [space] });
      const action: ProposedAction = {
        ...(await factsOf(url, ctx)),
        ...{ runId, stepId, tool: FETCH_TOOL, operation: 'fetch', effect: 'read', labels },
      };
      const d: Decision = await p.policy().evaluate(action);
      if (d.answer === 'allow') return null;
      if (d.answer === 'ask')
        return refused('needs_approval', 'the owner has to allow this one: open it in a call of its own');
      const rule = d.rules.at(-1)?.ruleId ?? 'unknown';
      const why =
        p.policy().refusalText(d, FETCH_TOOL) ?? `a rule stops this address (${rule}). Take another source`;
      return refused(p.policy().refusalCode(d), why);
    } catch (e) {
      if (e instanceof XinuError) return refused(e.code, e.message);
      return refused(
        'policy_blocked',
        'this could not be judged just now, so it was not opened. Try it once more later',
      );
    }
  };
  return { isLocal, readerOf, factsOf, mayGoFor, judge };
}
