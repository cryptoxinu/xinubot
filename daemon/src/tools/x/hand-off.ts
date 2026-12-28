import type { JsonObject, Labels, XTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { rowOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { type XDrafting, refOf } from '../../connectors/x/drafting.ts';
import { X, whoOf, xAccounts, xRow } from '../../connectors/x/index.ts';
import { intentIn } from '../../engine/intent.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { unionLabels } from '../../store/tx.ts';
import { type Drafts, replyIntent } from '../../voices/drafts.ts';
import { ownerWords } from '../../voices/relations.ts';
import type { DraftContext, Excerpt, LintReport } from '../../voices/types.ts';
import { facts } from '../files/parts.ts';
import { argsText } from '../schema.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import type { XReadParts } from './read.ts';

// What X lets no program do (rule 15 of L44): a card with a button that opens X's own page, filled in. The owner presses.

export const HAND_OFF = 'hand_off';
export interface HandOffParts extends XReadParts {
  drafts: () => Drafts;
  drafting: XDrafting;
  log: () => Logger;
  /** The voice that a card names whose words nobody has written in one. */
  neutral: (r: Reader, space: string) => string;
  /** What marks the chat, for whatever is made in it. */
  labels: (threadId: string) => Labels;
}
export interface HandOffArgs {
  account?: string;
  what: 'reply' | 'follow' | 'like';
  postId?: string;
  handle?: string;
  text?: string;
}

const need = (args: HandOffArgs, field: 'postId' | 'handle' | 'text'): string => {
  const v = args[field]?.trim() ?? '';
  if (v === '') throw new XinuError('invalid_argument', `${field} is needed for "${args.what}"`, { field });
  return v;
};
/** The account that it is for. One that nobody has signed in to does as well: X's page knows who is there. */
function accountFor(r: Reader, id: string | undefined, space: string): Account | null {
  if (id !== undefined) return xRow(r, id, space);
  const all = xAccounts(r, space);
  const signedIn = all.filter((a) => whoOf(a) !== null);
  const [one, ...others] = signedIn.length > 0 ? signedIn : all;
  if (others.length > 0)
    throw new XinuError('ambiguous_target', 'There are several X accounts. Name one by its id', {
      accounts: all.map((a) => ({ id: a.id, label: a.label })),
    });
  return one ?? null;
}

/**
 * Whether the owner's own words name just this one. A text from outside can ask for a card as well, and what only such a
 * text has named is shown to the owner before there is one.
 */
export function handOffFacts(p: HandOffParts, a: HandOffArgs, ctx: ToolContext): ActionFacts {
  const { account, said } = p.store().readTx((r) => ({
    account: accountFor(r, a.account, ctx.space),
    said: ownerWords(r, ctx.runId).toLowerCase(),
  }));
  const names = [a.postId ?? '', a.handle?.replace(/^@/, '') ?? ''].filter((x) => x !== '');
  const isNamed = names.length > 0 && names.every((n) => said.split(/[^a-z0-9_]+/).includes(n.toLowerCase()));
  return {
    ...{ subject: null, risks: [], account: account?.id ?? null, machine: 'host' },
    target: {
      ...(account === null ? { x: ctx.space } : { account: account.id }),
      ...{ what: a.what, isNamed },
      ...(a.postId === undefined ? {} : { postId: a.postId }),
      ...(a.handle === undefined ? {} : { handle: a.handle }),
    },
    payload: new TextEncoder().encode(argsText(a as unknown as JsonObject)),
  };
}

export async function handOff(p: HandOffParts, a: HandOffArgs, ctx: ToolContext): Promise<ToolResult> {
  const { account, before } = p.store().readTx((r) => ({
    account: accountFor(r, a.account, ctx.space),
    before: r.prepare('SELECT id FROM drafts WHERE step_id = ?').get([ctx.stepId]),
  }));
  if (account === null) return { content: [], origin: 'system', isError: true, notYet: 'no_account' };
  if (before !== undefined) return told(p, String(before['id']));
  const text = a.what === 'reply' ? need(a, 'text') : '';
  const target: XTarget = { channel: X, account: account.id, attachments: [] };
  let seen: Excerpt | null = null;
  if (a.what === 'follow') {
    const handle = need(a, 'handle').replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle))
      throw new XinuError('invalid_argument', 'this is no name on X', { field: 'handle' });
    target.byHand = { follow: handle };
  } else {
    const postId = need(a, 'postId');
    if (a.what === 'like') target.byHand = { like: postId };
    else {
      seen = await look(p, account, postId, ctx);
      const answer = seen?.shown?.['answers'] as { author: string; postId: string } | undefined;
      target.replyTo = { postId: answer?.postId ?? postId, author: answer?.author ?? '' };
    }
  }
  const place = target.byHand?.follow ?? target.byHand?.like ?? '';
  const ref = target.replyTo === undefined ? null : refOf(account.id, target.replyTo.postId);
  const id = p.store().tx((t) => {
    // It can be on its way out by now.
    rowOf(t, account.id);
    const mine = p.labels(ctx.threadId);
    const labels = seen === null ? mine : unionLabels(mine, seen.labels);
    const modelText = text.slice(0, 20_000);
    const context: DraftContext = {
      ...{
        recipients: [],
        accountName: account.label,
        flags: [],
        notes: [],
        byHand: 'x',
        canSend: 'copy_only',
      },
      ...(ref === null || seen === null ? {} : { thread: ref as DraftContext['thread'] & object }),
      ...(seen === null ? {} : { conversation: seen.conversation }),
      ...(seen?.shown === undefined ? {} : { shown: seen.shown }),
      ...{ missing: [], accepted: 0, modelText, writtenFor: [], untouched: true },
      ask: { brief: modelText.slice(0, 500), points: [], verbatim: [] },
    };
    const intentId =
      ref === null
        ? `${intentIn(t, ctx.runId)}:${a.what}:${place.toLowerCase()}`
        : seen === null
          ? `item:${X}:${account.id}:post:${target.replyTo?.postId ?? ''}`
          : replyIntent(ref as never, seen);
    return p.drafts().add(t, {
      ...{ threadId: ctx.threadId, runId: ctx.runId, bot: ctx.bot, space: ctx.space, channel: X },
      ...{
        accountId: account.id,
        intentId,
        target: { ...target } as unknown as JsonObject,
        text,
        labels,
        stepId: ctx.stepId,
      },
      ...{ withSignature: false, language: 'en', newestMessageId: seen?.newest.id ?? null, claims: [] },
      ...{
        voice: p.neutral(t, ctx.space),
        voiceVersion: 0,
        voiceReason: '',
        threadAudience: null,
        exemplarIds: [],
      },
      ...{ model: '', modelRevision: '', lintVersion: 0, lint: unmeasured(modelText), context },
    }).id;
  });
  return told(p, id);
}
/** The post as X has it, for the card. Without a sign-in, a price or an answer of X the card has its address alone. */
async function look(p: HandOffParts, a: Account, postId: string, ctx: ToolContext): Promise<Excerpt | null> {
  if (whoOf(a) === null) return null;
  try {
    const { runId, stepId } = ctx;
    return await p.drafting.excerpt(refOf(a.id, postId) as never, 0, { runId, stepId });
  } catch (e) {
    if (ctx.signal.aborted || !(e instanceof XinuError) || e.code === 'not_found') throw e;
    p.log().error('x.hand_off', e, { account: a.id });
    return null;
  }
}
/** Nobody has measured it against a voice: these are the words that were asked for. */
const unmeasured = (text: string): LintReport => ({
  ...{ passed: true, firstPass: true, failures: [], revised: false, rough: false, thinVoice: true },
  ...{ version: 0, modelTextBlob: sha256Hex(text), mirror: null },
  features: {
    ...{ words: 0, sentences: 0, mean: 0, longest: 0, contractions: 0, fullForms: 0, exclamations: 0 },
    ...{ semicolons: 0, dashes: 0, ellipses: 0, emoji: 0, opening: '', closing: '', endStop: false },
    lower: false,
  },
});
function told(p: HandOffParts, id: string): ToolResult {
  const d = p.store().readTx((r) => p.drafts().read(r, id));
  return {
    content: facts({
      ...{ draftId: d.id, cardId: d.cardId, rev: d.rev },
      note: 'The card has a button that opens X’s own page, filled in. The owner presses there. Nothing has gone out, so do not say that it has.',
    }),
    origin: 'system',
  };
}
