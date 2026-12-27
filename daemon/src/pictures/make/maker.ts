import type { JsonObject, Labels } from '@xinu/proto';
import { dollars } from '../../engine/budget.ts';
import { readRun } from '../../engine/rows.ts';
import type { Budget } from '../../engine/types.ts';
import type { Workspace } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import type {
  AllowedChain,
  ContentBlock,
  ModelClient,
  ModelEvent,
  ModelRef,
  PictureMaker,
  PictureMakers,
} from '../../models/types.ts';
import type { Logger } from '../../log.ts';
import type { Redactor } from '../../ports.ts';
import { BudgetGate } from '../../runtime/budget-gate.ts';
import { contextPolicy } from '../../runtime/provider-check.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { pictureType } from '../../tools/files/kinds.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { PictureRows } from '../rows.ts';
import { PER_DAY, type Pictures } from '../types.ts';
import type { Asker, MadeRows, Wanted } from './rows.ts';
import { fileName, refusalWords } from './words.ts';

export interface MakerParts {
  makers: () => PictureMakers;
  allowed: () => AllowedChain;
  client: () => ModelClient;
  budget: () => Budget;
  redactor: () => Redactor;
  store: () => Store;
  blobs: () => BlobStore;
  workspaces: () => Workspace;
  pictures: Pick<Pictures, 'modelCopy' | 'sent'>;
  rows: Pick<PictureRows, 'refer' | 'claim'>;
  made: MadeRows;
  log: () => Logger;
  /** The labels of what the conversation has read. */
  labels: (threadId: string) => Labels;
}
/** What a call asks for, with the picture to change where there is one. */
export interface Order extends Omit<Wanted, 'source'> {
  /** The vendor that the owner named. */
  by: string | null;
  source: { blob: string; name: string | null; labels: Labels } | null;
}
export type Made =
  | { ok: true; value: JsonObject; blob: string }
  /** `none`: no key is connected that could do it. */
  | { ok: false; none: true }
  | { ok: false; none?: false; value: JsonObject };

/** For the thoughts of a model beside its picture, which all count as what comes out. */
const MOST_TOKENS = 2_500;

/** Knows which model a request goes to, which the budget is told and nobody else. */
class PictureGate extends BudgetGate {
  asks: ((ref: ModelRef) => void) | null = null;
  override async before(a: Parameters<BudgetGate['before']>[0]): Promise<string> {
    this.leaves = () => this.asks?.(a.ref);
    return super.before(a);
  }
}

const said = (value: JsonObject): Made => ({ ok: false, value });
const byPrice = (a: PictureMaker, b: PictureMaker): number =>
  (a.usualMicro ?? Infinity) - (b.usualMicro ?? Infinity);
const sameModel = (a: ModelRef, b: ModelRef): boolean => a.provider === b.provider && a.model === b.model;

/** Has a model of the owner's own key make or change one picture, and puts it into the chat (X57). */
export class PictureMaking {
  readonly #p: MakerParts;
  constructor(p: MakerParts) {
    this.#p = p;
  }

  /** Those that can do it, the cheapest first. */
  able(order: Pick<Order, 'op' | 'by'>): PictureMaker[] {
    return this.#p
      .makers()
      .now()
      .filter((m) => m.does.includes(order.op) && (order.by === null || m.ref.provider === order.by))
      .sort(byPrice);
  }

  async run(order: Order, ctx: ToolContext): Promise<Made> {
    const { made, redactor } = this.#p;
    const { runId, threadId, space, stepId } = ctx;
    const rootId = this.#p.store().readTx((r) => readRun(r, runId).rootId);
    const by: Asker = { runId, threadId, space, stepId, rootId };
    // What goes out is what is kept: no secret is in either.
    const prompt = redactor().redact(order.prompt, 'provider', { thread: threadId }).text;
    const wanted: Wanted = {
      ...{ op: order.op, shape: order.shape, prompt },
      source: order.source?.blob ?? null,
    };
    const had = made.unread(wanted, by);
    if (had !== null) {
      const maker = this.#nameOf(had);
      return { ok: true, blob: had.blob, value: told({ ...had, maker, path: null }) };
    }
    const lost = made.lost(rootId);
    if (lost !== null) return said(lostWords(this.#vendorOf(lost.provider), lost.costMicro));

    const able = this.able(order);
    if (able.length === 0) return this.#nobody(order);
    const labels = unionLabels(this.#p.labels(threadId), order.source?.labels ?? NOTHING);
    const policy = contextPolicy(labels, space);
    const allowed = this.#p.allowed()(
      able.map((m) => m.ref),
      policy,
    );
    const chain = able.filter((m) => allowed.some((r) => sameModel(r, m.ref))).map((m) => m.ref);
    if (chain.length === 0) {
      const who = [...new Set(able.map((m) => m.vendor))].join(' and ');
      const what = policy.private ? 'private content' : 'content';
      return said({
        error: `policy_blocked: the rules of ${policy.spaces.join(' and ')} let ${who} have no ${what} of this chat, and the picture would be made there. The owner can allow the provider for the space under Rules, or ask in a chat that has read nothing private.`,
      });
    }
    const copy = order.source === null ? null : await this.#copyOf(order.source, ctx);
    if (copy !== null && 'none' in copy) return said({ error: copy.none });
    requireGoing(ctx);
    return this.#ask({ order, wanted, by, labels, able, chain, copy: copy?.blob ?? null }, policy, ctx);
  }

  async #ask(
    o: {
      order: Order;
      wanted: Wanted;
      by: Asker;
      labels: Labels;
      able: readonly PictureMaker[];
      chain: ModelRef[];
      copy: string | null;
    },
    policy: ReturnType<typeof contextPolicy>,
    ctx: ToolContext,
  ): Promise<Made> {
    const { made, pictures, log } = this.#p;
    const { order, wanted, by, copy } = o;
    const makerOf = (ref: ModelRef): PictureMaker | undefined => o.able.find((m) => sameModel(m.ref, ref));
    const gate = new PictureGate(this.#p.budget());
    gate.step = { runId: by.runId, stepId: by.stepId };
    let row: string | null = null;
    let asked = o.chain[0] as ModelRef;
    gate.asks = (ref) => {
      asked = ref;
      row = made.asked(row, wanted, by, { ref, labels: o.labels });
      if (copy !== null) pictures.sent(by.runId, [copy]);
    };
    const content: ContentBlock[] = [
      { type: 'text', text: wanted.prompt },
      ...(copy === null ? [] : [{ type: 'image' as const, blob: copy, mediaType: 'image/jpeg' }]),
    ];
    ctx.progress(
      `${order.op === 'make' ? 'Making' : 'Changing'} a picture with ${makerOf(asked)?.name ?? asked.model}`,
    );
    let costMicro = 0;
    let picture: Uint8Array | null = null;
    let fault: Extract<ModelEvent, { type: 'error' }> | null = null;
    const end = (state: 'refused' | 'failed' | 'lost', why: string): void => {
      if (row !== null) made.ended(row, { state, costMicro, why });
    };
    try {
      const request = {
        ...{ threadId: by.threadId, chain: o.chain, policy, tools: [], system: [] },
        ...{ messages: [{ role: 'user' as const, content }], maxOutputTokens: MOST_TOKENS },
        ...{ cacheTtl: 'short' as const, attempts: gate, repeatsBroken: () => false },
        picture: order.shape === null ? {} : { shape: order.shape },
      };
      for await (const e of this.#p.client().stream(request, ctx.signal)) {
        if (e.type === 'usage') costMicro += e.costMicro;
        else if (e.type === 'picture') picture = e.bytes;
        else if (e.type === 'error') fault = e;
      }
    } catch (e) {
      end('lost', 'broken');
      throw e;
    }
    if (picture !== null && row !== null && pictureType(picture) !== null) {
      // It is there and paid. Whatever went wrong behind it is no reason to keep it from the owner.
      if (fault !== null) log().error('pictures.made_with_fault', new XinuError(fault.code, fault.detail));
      return this.#deliver({ ...o, bytes: picture, row, ref: asked, costMicro }, ctx);
    }
    const vendor = makerOf(asked)?.vendor ?? asked.provider;
    if (fault === null) {
      // The call was over before an answer came.
      end('lost', 'stopped');
      throw new XinuError('timeout', 'the picture did not come in time');
    }
    if (fault.refusal !== undefined) {
      end('refused', fault.refusal.about.join(' ') || fault.refusal.stage);
      // Also when the owner named this vendor, for the other one is only spoken of.
      const others = this.able({ op: order.op, by: null }).filter((m) => m.ref.provider !== asked.provider);
      const may = this.#p.allowed()(
        others.map((m) => m.ref),
        policy,
      );
      const other = others.find((m) => may.some((r) => sameModel(r, m.ref)));
      return said({
        error: refusalWords(vendor, fault.refusal),
        ...paid(costMicro),
        otherWay:
          other === undefined
            ? 'Other words can pass: say what is to be seen instead of naming what was refused.'
            : `${other.vendor} can be asked with the same words: by "${other.ref.provider}", ${about(other)}.`,
        tell: 'Tell the owner the reason and the other way in one or two sentences. Do not lecture.',
      });
    }
    if (fault.lost !== undefined || fault.paid !== undefined) {
      end('lost', fault.code);
      return said(lostWords(vendor, costMicro));
    }
    end('failed', fault.code);
    if (fault.code === 'out_of_budget' && gate.refusal !== null)
      throw new XinuError(fault.code, `the limit "${gate.refusal.limit}" is reached`, {
        limit: gate.refusal.limit,
      });
    return said({ error: `${fault.code}: ${fault.detail}`, nothingPaid: true });
  }

  /** The card, the file and the row are written together, so that a crash leaves all of them or none. */
  async #deliver(
    o: {
      wanted: Wanted;
      labels: Labels;
      order: Order;
      able: readonly PictureMaker[];
      bytes: Uint8Array;
      row: string;
      ref: ModelRef;
      costMicro: number;
    },
    ctx: ToolContext,
  ): Promise<Made> {
    const { blobs, made, workspaces, log } = this.#p;
    const { bytes, costMicro, ref, row } = o;
    const mediaType = pictureType(bytes) ?? 'image/png';
    const name = fileName(o.wanted.prompt, mediaType);
    const maker = o.able.find((m) => sameModel(m.ref, ref))?.name ?? ref.model;
    let blob = '';
    let cardId: string;
    try {
      cardId = ctx.cards.create(
        'file',
        (t, labels) => {
          blob = blobs().putIn(t, bytes, { mediaType, origin: 'agent', labels }).sha256;
          return {
            body: { blob, name, preview: `Made by ${maker} · ${dollars(costMicro)}` },
            then: (id) => made.made(t, row, { blob, cardId: id, costMicro, ref }),
          };
        },
        o.labels,
      );
    } catch (e) {
      made.ended(row, { state: 'lost', costMicro, why: 'not_kept' });
      throw e;
    }
    let path: string | null =
      `${name.replace(/(\.\w+)$/, '')} ${blob.slice(0, 6)}${/\.\w+$/.exec(name)?.[0] ?? ''}`;
    try {
      const record = { relPath: `files/${path}`, origin: 'agent' as const, labels: o.labels };
      await workspaces().write(ctx.runId, bytes, record);
    } catch (e) {
      // It stands in the chat and is found by its digest.
      log().error('pictures.workspace', e);
      path = null;
    }
    return { ok: true, blob, value: told({ blob, cardId, costMicro, maker, name, path }) };
  }

  /** The reduced copy that a model gets. Never the file that came. */
  async #copyOf(
    { blob, name, labels }: NonNullable<Order['source']>,
    ctx: ToolContext,
  ): Promise<{ blob: string } | { none: string }> {
    const { rows, pictures } = this.#p;
    const { runId, stepId, space } = ctx;
    // By this a purge finds it, and the message that it came with.
    rows.refer({ blob, labels, ...(name === null ? {} : { name }) }, ctx);
    if (!rows.claim([{ blob }], { space, runId, stepId }, 'look').has(blob))
      return { none: `the ${PER_DAY} looks of a day in this space are used up. It can be changed tomorrow` };
    return { blob: (await pictures.modelCopy(blob)).blob };
  }

  #nobody({ op, by }: Order): Made {
    const others = this.able({ op, by: null });
    if (others.length === 0) return { ok: false, none: true };
    const names = [...new Set(others.map((m) => `"${m.ref.provider}"`))].join(' or ');
    return said({
      error: `not_found: no key of "${String(by)}" that can do it is connected here. ${names} is. The owner can connect another under Connections.`,
    });
  }
  #vendorOf(provider: string): string {
    return (
      this.#p
        .makers()
        .now()
        .find((m) => m.ref.provider === provider)?.vendor ?? provider
    );
  }
  #nameOf(at: { provider: string; model: string }): string {
    return (
      this.#p
        .makers()
        .now()
        .find((m) => sameModel(m.ref, at))?.name ?? at.model
    );
  }
}

const NOTHING: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const about = (m: PictureMaker): string =>
  m.usualMicro === null ? 'at a price that is not known' : `about ${dollars(m.usualMicro)}`;
const paid = (costMicro: number): JsonObject =>
  costMicro > 0 ? { paid: dollars(costMicro) } : { nothingPaid: true };

/** What the bot reads of a picture that is there. The owner has it before them. */
const told = (o: {
  blob: string;
  cardId: string;
  costMicro: number;
  maker: string;
  name: string;
  path: string | null;
}): JsonObject => ({
  ...{ made: true, name: o.name, digest: o.blob, cardId: o.cardId, by: o.maker, cost: dollars(o.costMicro) },
  ...(o.path === null ? {} : { path: o.path }),
  next: 'The owner sees the picture in the chat already. Say at most one short sentence, and do not send it again. To change it, call `change` with the digest.',
});
const lostWords = (vendor: string, costMicro: number | null): JsonObject => ({
  error: `The line to ${vendor} broke after the request had left, so no picture came, and it may have been paid${
    costMicro === null ? '' : `: ${dollars(costMicro)} is booked for it`
  }. It was not asked for again.`,
  tell: 'Tell the owner this in one line, and ask for the picture again only when they say so.',
});
