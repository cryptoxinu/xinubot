import type { ActionContent, Receipt } from '@xinu/proto';
import { actionDigest, sha256Hex } from '@xinu/proto/signing';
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
import { type Refused, type Wish, askHost, askHostToText } from './ask-host.ts';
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
  /** After each use: many in a short time are told. */
  used(t: Tx, item: string): void;
}

export interface Giving {
  use: ItemUse;
  /** What the owner reads beside the button, and a part of what they sign. */
  payload: Uint8Array;
  sink: Sink | ByHost;
}

interface Known {
  run: Run;
  /** The bot with which the work began. */
  root: string;
  /** Undefined: it goes by "Always". */
  authority: Wish['authority'];
  content: ActionContent;
}

/** Of the vault as a tool: one field of one item goes to one place, once (L82b). */
export class Giver {
  readonly #p: GiveParts;

  constructor(p: GiveParts) {
    this.#p = p;
  }

  async give({ use, payload, sink }: Giving, ctx: ToolContext): Promise<ToolResult> {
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
    let isSent = false;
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
    let value: Uint8Array | null = null;
    try {
      const { helper, wish } = this.#wish({ use, id, payload, ...known }, ctx);
      if (typeof sink !== 'function') {
        const { chat, standIn } = sink;
        // It gives the value out and hands the text over in one, so from here on the text may be gone.
        isSent = true;
        store().tx((t) => {
          moveUse(t, id, 'sent');
        });
        const given = await askHostToText(helper, wish, { id, chat, standIn });
        if ('refused' in given) {
          isSent = !given.isClear;
          throw isSent ? new XinuError('outcome_unknown', SENT) : this.#refusal(given, end);
        }
        end('ok');
        return sink.went(given.receipt);
      }
      const given = await askHost(helper, wish);
      if ('refused' in given) throw this.#refusal(given, end);
      value = new TextEncoder().encode(given.fields.find((f) => f.name === use.fields[0])?.value ?? '');
      if (value.length === 0) throw new XinuError('not_found', 'this field of the item is empty');
      const result = await sink(value, () => {
        this.#mustGo(use, authority === undefined, ctx);
        store().tx((t) => {
          moveUse(t, id, 'sent');
        });
        isSent = true;
        FAULT: fault('vault.given_sent');
      });
      end(!isSent || result.applied === false ? 'not_sent' : 'ok');
      return result;
    } catch (e) {
      end(isSent ? 'unconfirmed' : 'failed');
      if (isSent) throw new XinuError('outcome_unknown', SENT);
      throw e instanceof XinuError || e instanceof EffectNotApplied ? e : new EffectNotApplied();
    } finally {
      value?.fill(0);
    }
  }

  /** What the owner approved, or what "Always" covers now. */
  #known(r: Reader, use: ItemUse, payload: Uint8Array, ctx: ToolContext): Known {
    const run = readRun(r, ctx.runId);
    const root = readRun(r, run.rootId).bot;
    const authority = (ctx.key === undefined ? null : this.#p.policy().authority(ctx.key)) ?? undefined;
    if (authority === undefined && !use.isAlways)
      throw new XinuError('needs_approval', 'the owner is asked for this use');
    const content: ActionContent =
      ctx.key === undefined
        ? {
            ...{ v: 1, tool: 'vault', operation: 'use', bot: run.bot, space: run.space, machine: 'host' },
            ...{ binding: 0, target: targetOf(use), payloadSha256: sha256Hex(payload) },
          }
        : actionContent(readAction(r, ctx.key));
    return { run, root, authority, content };
  }

  /** All that Xinu Host judges it by, once nothing here stands in the way. */
  #wish(
    o: Known & { use: ItemUse; id: string; payload: Uint8Array },
    ctx: ToolContext,
  ): { helper: Helper; wish: Wish } {
    const { use, id, payload, run, root, authority, content } = o;
    this.#mustGo(use, authority === undefined, ctx);
    const helper = this.#p.helper();
    if (helper === null) throw new XinuError('vault_unavailable', 'the vault on this Mac does not answer');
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
  #mustGo(use: ItemUse, needsAlways: boolean, { signal, stopping, runId }: ToolContext): void {
    if (signal.aborted || stopping.aborted) throw new EffectNotApplied();
    this.#p.store().readTx((r) => {
      if (isPaused(r)) throw new EffectNotApplied();
      const { item, place } = use;
      const now = useOf(r, readRun(r, runId), { item, field: use.fields[0], place });
      if (now === null || !stillMay(r, use, needsAlways) || (needsAlways && !now.isAlways))
        throw new XinuError(
          'policy_blocked',
          'this may not be used without the owner any more. Nothing was sent; ask once more',
        );
    });
  }
}

/** The target of the action: a `VaultUseTarget`. */
export const targetOf = ({ item, version, fields, place }: ItemUse): ActionContent['target'] => ({
  ...{ item, version, fields: [...fields] },
  place: { ...place },
});

const SENT =
  'the secret was sent, and then the answer did not come: nobody knows what was done there. Look before you do it again';
