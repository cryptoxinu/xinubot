import type { ActionContent, JsonObject, Receipt } from '@xinu/proto';
import { actionDigest, sha256Hex } from '@xinu/proto/signing';
import { mustBeSignIn, rowOf } from '../../connections/rows.ts';
import { actionContent } from '../../engine/freeze.ts';
import { fault, defineFaultPoints } from '../../engine/fault.ts';
import { type Reader, isPaused, readAction, readRun } from '../../engine/rows.ts';
import { EffectNotApplied, type Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { NewId } from '../../ids.ts';
import type { Policy } from '../../policy/types.ts';
import type { AuditSink, Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import { type Refused, type Wish, askHostToText } from './ask-host.ts';
import { operationAt } from './elsewhere.ts';
import type { HeldValues } from './held.ts';
import { type ItemUse, useOf } from './items.ts';
import type { Offers } from './offers.ts';
import { stillMay } from './plan.ts';
import { REFUSED, endUse, insertUse, moveUse } from './rows.ts';

FAULT: defineFaultPoints('vault_give', ['vault.given_released', 'vault.given_sent']);

/** What takes a value to its place. It calls `sending` right before the value goes out, once, and keeps nothing of it. */
export type Sink = (value: Uint8Array, sending: () => void) => Promise<ToolResult>;

/** A place that Xinu Host itself takes the value to: a text of the owner's Messages. */
export interface ByHost {
  chat: string;
  /** What stands in the words where the value goes. */
  standIn: string;
  went(receipt: Receipt): ToolResult;
}

export interface GiveParts {
  clock: Clock;
  newId: NewId;
  store: () => Store;
  helper: () => Helper | null;
  audit: () => AuditSink;
  policy: () => Pick<Policy, 'authority'>;
  offers: Offers;
  held: Pick<HeldValues, 'ready' | 'release' | 'after'>;
  /** After each use: many in a short time are told. */
  used(t: Tx, item: string): void;
}

/** An item on its way to one place: one field of it, or those that a page asks for. */
export type LentUse = Omit<ItemUse, 'keptFor'>;
export type Fields = ReadonlyMap<string, string>;

export interface Giving {
  use: ItemUse;
  /** What the owner reads beside the button, and a part of what they sign. */
  payload: Uint8Array;
  sink: Sink | ByHost;
}
/** A use that looks at its place once more before it asks for the values, and again before they count. */
export interface Lending {
  use: LentUse;
  payload: Uint8Array;
  /** How it stands at this moment, asked before each step. Null: this run may not use it any more. */
  now: (r: Reader, run: Run) => Pick<ItemUse, 'isAlways'> | null;
  /**
   * `open` asks Xinu Host for the values, once. `sending` is called right before that which cannot be taken back: any error
   * after it says that nobody knows what came of it.
   */
  work: (open: () => Promise<Fields>, sending: () => void) => Promise<ToolResult>;
}

interface Known {
  run: Run;
  /** The bot with which the work began. */
  root: string;
  /** Undefined: it goes by "Always". */
  authority: Wish['authority'];
  content: ActionContent;
}

interface Begun extends Known {
  id: string;
  end: (outcome: string, why?: string) => void;
}

/** Of the vault as a tool: one field of one item goes to one place, once (L82b). */
export class Giver {
  readonly #p: GiveParts;

  constructor(p: GiveParts) {
    this.#p = p;
  }

  async give({ use, payload, sink }: Giving, ctx: ToolContext): Promise<ToolResult> {
    const [field = ''] = use.fields;
    const now = stillFor(use);
    if (typeof sink !== 'function') return this.#byHost({ use, payload, now }, sink, ctx);
    const work: Lending['work'] = async (open, sending) => {
      const value = new TextEncoder().encode((await open()).get(field) ?? '');
      try {
        if (value.length === 0) throw new XinuError('not_found', 'this field of the item is empty');
        return await sink(value, sending);
      } finally {
        value.fill(0);
      }
    };
    return this.lend({ use, payload, now, work }, ctx);
  }

  async lend(l: Lending, ctx: ToolContext): Promise<ToolResult> {
    const u = this.#begin(l, ctx);
    let [isAsked, isOpened, isSent] = [false, false, false];
    const open = async (): Promise<Fields> => {
      if (isAsked) throw new XinuError('conflict', 'this was given out already');
      isAsked = true;
      const { helper, wish } = await this.#wish(l, u, ctx);
      isOpened = true;
      const given = await this.#p.held.release(wish, helper);
      if ('refused' in given) throw this.#refusal(given, u.end);
      return new Map(given.fields.map((f) => [f.name, f.value]));
    };
    const sending = (): void => {
      this.#mustGo(l, u.authority === undefined, ctx);
      this.#p.store().tx((t) => {
        moveUse(t, u.id, 'sent');
      });
      isSent = true;
      FAULT: fault('vault.given_sent');
    };
    try {
      const result = await l.work(open, sending);
      u.end(!isOpened ? REFUSED : !isSent || result.applied === false ? 'not_sent' : 'ok');
      return result;
    } catch (e) {
      u.end(isSent ? 'unconfirmed' : isOpened ? 'failed' : REFUSED);
      if (isSent) throw isUnknown(e) ? e : new XinuError('outcome_unknown', SENT);
      throw e instanceof XinuError || e instanceof EffectNotApplied ? e : new EffectNotApplied();
    }
  }

  /** It gives the value out and hands the text over in one, so from there on the text may be gone. */
  async #byHost(l: Omit<Lending, 'work'>, sink: ByHost, ctx: ToolContext): Promise<ToolResult> {
    const u = this.#begin(l, ctx);
    let isSent = false;
    try {
      const { helper, wish } = await this.#wish(l, u, ctx);
      const { chat, standIn } = sink;
      isSent = true;
      this.#p.store().tx((t) => {
        moveUse(t, u.id, 'sent');
      });
      const given = await askHostToText(helper, wish, { id: u.id, chat, standIn });
      await this.#p.held.after(u.run.rootId);
      if ('refused' in given) {
        isSent = !given.isClear;
        throw isSent ? new XinuError('outcome_unknown', SENT) : this.#refusal(given, u.end);
      }
      u.end('ok');
      return sink.went(given.receipt);
    } catch (e) {
      u.end(isSent ? 'unconfirmed' : REFUSED);
      if (isSent) throw new XinuError('outcome_unknown', SENT);
      throw e instanceof XinuError || e instanceof EffectNotApplied ? e : new EffectNotApplied();
    }
  }

  /** The line of this use, before anything is asked for. */
  #begin({ use, payload }: Pick<Lending, 'use' | 'payload'>, ctx: ToolContext): Begun {
    const { clock, newId, store } = this.#p;
    const known = store().readTx((r) => this.#known(r, use, payload, ctx));
    const { run, content, authority } = known;
    const id = ctx.key ?? newId('act');
    const under = authority === undefined ? ('always' as const) : ('once' as const);
    const { item, version, place } = use;
    store().tx((t) => {
      insertUse(
        t,
        {
          ...{ id, item, version, place, bot: run.bot, run: run.id, root: run.rootId },
          ...{ origin: run.origin, account: null, under },
        },
        clock.now(),
      );
      this.#p.used(t, item);
    });
    const end = (outcome: string, why?: string): void => {
      store().tx((t) => {
        if (!endUse(t, id, outcome, clock.now())) return;
        this.#p.audit().append(t, {
          kind: 'vault',
          body: {
            ...{ item, version, what: 'use', place: { ...place }, run: run.id, by: run.bot, outcome },
            ...{ digest: actionDigest(content), under, ...(why === undefined ? {} : { why }) },
          },
        });
      });
    };
    return { ...known, id, end };
  }

  /** What the owner approved, or what "Always" covers now. */
  #known(r: Reader, use: LentUse, payload: Uint8Array, ctx: ToolContext): Known {
    const run = readRun(r, ctx.runId);
    const root = readRun(r, run.rootId).bot;
    const authority = (ctx.key === undefined ? null : this.#p.policy().authority(ctx.key)) ?? undefined;
    if (authority === undefined && !use.isAlways)
      throw new XinuError('needs_approval', 'the owner is asked for this use');
    const content: ActionContent =
      ctx.key === undefined
        ? {
            ...{ v: 1, tool: 'vault', operation: operationAt(use.place), bot: run.bot, space: run.space },
            ...{ machine: 'host', binding: 0, target: targetOf(use), payloadSha256: sha256Hex(payload) },
          }
        : actionContent(readAction(r, ctx.key));
    return { run, root, authority, content };
  }

  /** All that Xinu Host judges it by, once nothing here stands in the way. */
  async #wish(l: Omit<Lending, 'work'>, u: Begun, ctx: ToolContext): Promise<{ helper: Helper; wish: Wish }> {
    const { use, payload } = l;
    const { id, run, root, authority, content } = u;
    const isReady = await this.#p.held.ready(run.rootId);
    this.#mustGo(l, authority === undefined, ctx);
    const helper = this.#p.helper();
    if (helper === null || !isReady)
      throw new XinuError('vault_unavailable', 'the vault on this Mac does not answer');
    const wrap = authority === undefined ? null : this.#p.offers.wrapOf(id);
    this.#p.store().tx((t) => {
      moveUse(t, id, 'released');
    });
    FAULT: fault('vault.given_released');
    const wish = {
      ...{ content, payload, envelope: use.envelope, hostWrap: use.hostWrap, authority, wrap },
      ...{ run: run.rootId, root, origin: run.origin },
    };
    return { helper, wish };
  }
  #refusal({ refused, isClear }: Refused, end: (outcome: string, why?: string) => void): XinuError {
    if (isClear) end(REFUSED, refused);
    return refused === 'host_locked'
      ? new XinuError('host_locked', 'the Mac is locked, so nothing was taken out of the vault')
      : new XinuError(
          'needs_approval',
          'Xinu Host did not give this out of the vault. Nothing was sent; ask once more',
        );
  }

  /** Right before each step: a stop, a pause and a choice that was taken back all end it. */
  #mustGo(
    { use, now: nowOf }: Pick<Lending, 'use' | 'now'>,
    needsAlways: boolean,
    { signal, stopping, runId, key }: ToolContext,
  ): void {
    if (signal.aborted || stopping.aborted) throw new EffectNotApplied();
    this.#p.store().readTx((r) => {
      if (isPaused(r)) throw new EffectNotApplied();
      // A message keeps the sign-in of its card, both before release and at handoff.
      if (use.place.kind === 'person') {
        if (key === undefined) throw new EffectNotApplied();
        mustBeSignIn(r, rowOf(r, use.place.account), readAction(r, key).facts.sendSignIn ?? '');
      }
      const run = readRun(r, runId);
      const now = nowOf(r, run);
      if (now === null || !stillMay(r, use, run, needsAlways) || (needsAlways && !now.isAlways))
        throw new XinuError(
          'policy_blocked',
          'this may not be used without the owner any more. Nothing was sent; ask once more',
        );
    });
  }
}

/** The same use as it is at another moment. */
export const stillFor =
  ({ item, fields, place }: Pick<ItemUse, 'item' | 'fields' | 'place'>): Lending['now'] =>
  (r, run) =>
    useOf(r, run, { item, fields, place });

/** The target of the action: a `VaultUseTarget`. */
export const targetOf = ({
  item,
  version,
  fields,
  place,
}: Pick<LentUse, 'item' | 'version' | 'place'> & { fields: readonly string[] }): JsonObject => ({
  ...{ item, version, fields: [...fields] },
  place: { ...place },
});

/** Whoever sent it knows better than this file what to say of it. */
const isUnknown = (e: unknown): e is XinuError => e instanceof XinuError && e.code === 'outcome_unknown';
const SENT =
  'the secret was sent, and then the answer did not come: nobody knows what was done there. Look before you do it again';
