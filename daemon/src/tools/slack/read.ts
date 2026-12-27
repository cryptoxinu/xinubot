import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { cutText } from '../../connectors/mail/message.ts';
import type { SlackUnread } from '../../connectors/slack/digest.ts';
import {
  type DigestThread,
  type SlackConnector,
  type SlackMessage,
  isTs,
  mustBeConversation,
  slackRow,
  tsAt,
} from '../../connectors/slack/index.ts';
import { sourceRef } from '../../connectors/shared/handles.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import {
  type Unread,
  askEach,
  bounded as boundedOf,
  noAccount,
  notGiven,
  ours,
  readAnswer as answer,
  readLabels as labelsOf,
  underOf,
  whyNot as whyOf,
} from '../account-answers.ts';
import type { ToolContext, ToolResult } from '../types.ts';

/** Of the texts of one answer. The newest are kept whole, and what is left out is counted. */
export const MOST_CHARS = 20_000;
export const MOST_DIGEST_CHARS = 50_000;
const LEAST_CHARS = 200;
const USUAL = { channels: 50, messages: 50, hits: 20 } as const;

export interface SlackToolParts {
  store: () => Store;
  slack: SlackConnector;
  unread: Pick<SlackUnread, 'read'>;
  /** A question that an account did not answer is asked nowhere else. */
  refused: () => { refuse(runId: string, account: string, query: string, reason?: string): void };
}
export interface ChannelsArgs {
  account?: string;
  text?: string;
  limit?: number;
}
export interface HistoryArgs {
  account?: string;
  channelId?: string;
  after?: string;
  before?: string;
  limit?: number;
  digest?: string;
}
export interface ThreadArgs {
  account?: string;
  channelId: string;
  threadTs: string;
  limit?: number;
}
export interface SearchArgs {
  account?: string;
  query: string;
  limit?: number;
}

const accountsFor = (p: SlackToolParts, id: string | undefined, ctx: ToolContext): Account[] =>
  id === undefined
    ? p.slack.accounts(ctx.space)
    : [p.store().readTx((r) => slackRow(r, id, ctx.space))];
/** A conversation is one of one workspace. With several of them the bot says which. */
export function oneAccount(
  p: SlackToolParts,
  id: string | undefined,
  ctx: Pick<ToolContext, 'space'>,
): Account | null {
  if (id !== undefined) return p.store().readTx((r) => slackRow(r, id, ctx.space));
  const [one, ...more] = p.slack.accounts(ctx.space);
  if (more.length > 0 && one !== undefined)
    throw new XinuError('ambiguous_target', 'this space has more than one Slack account; name one', {
      accounts: [one, ...more].map((a) => ({ id: a.id, label: a.label })),
    });
  return one ?? null;
}

export async function readChannels(
  p: SlackToolParts,
  a: ChannelsArgs,
  ctx: ToolContext,
): Promise<ToolResult> {
  const accounts = accountsFor(p, a.account, ctx);
  if (accounts.length === 0) return noAccount();
  const limit = a.limit ?? USUAL.channels;
  const { got, unread } = await askEach(accounts, ctx, (x) =>
    p.slack.channels(x, a.text, limit, underOf(p, x, ctx)),
  );
  const [first] = unread;
  if (first !== undefined && got.length === 0) return notGiven(p, first, ctx);
  const all = got.flatMap(({ account, value }) => value.map((x) => ({ account: account.id, ...x })));
  return answer(
    { channels: all.slice(0, limit), ...notRead(p, unread) },
    [],
    labelsOf(
      ctx.space,
      got.map((x) => x.account.id),
    ),
  );
}

export async function readHistory(p: SlackToolParts, a: HistoryArgs, ctx: ToolContext): Promise<ToolResult> {
  const { digest, channelId, ...rest } = a;
  if (digest !== undefined) {
    if (channelId !== undefined || Object.values(rest).some((v) => v !== undefined))
      throw new XinuError('invalid_argument', 'a digest is read by its id alone', { field: 'digest' });
    return readDigest(p, digest, ctx);
  }
  if (channelId === undefined)
    throw new XinuError('invalid_argument', 'name a channelId, or a digest', { field: 'channelId' });
  mustBeConversation(channelId);
  const q = {
    ...{ limit: a.limit ?? USUAL.messages },
    ...(a.after === undefined ? {} : { afterTs: tsOf(a.after, 'after') }),
    ...(a.before === undefined ? {} : { beforeTs: tsOf(a.before, 'before') }),
  };
  return one(p, a.account, channelId, ctx, (account) =>
    p.slack.history(account, channelId, q, underOf(p, account, ctx)),
  );
}
export const readThread = (p: SlackToolParts, a: ThreadArgs, ctx: ToolContext): Promise<ToolResult> =>
  one(p, a.account, a.channelId, ctx, (account) =>
    p.slack.thread(
      ...([account, a.channelId, a.threadTs, a.limit ?? USUAL.messages, underOf(p, account, ctx)] as const),
    ),
  );
async function one(
  p: SlackToolParts,
  id: string | undefined,
  channelId: string,
  ctx: ToolContext,
  read: (a: Account) => Promise<SlackMessage[]>,
): Promise<ToolResult> {
  const account = oneAccount(p, id, ctx);
  if (account === null) return noAccount();
  try {
    return messagesAnswer(await read(account), {}, ctx, [sourceRef(account.id, channelId)]);
  } catch (error) {
    return ended(p, { account, error }, ctx, 'a Slack conversation');
  }
}

export async function search(p: SlackToolParts, a: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
  const accounts = accountsFor(p, a.account, ctx);
  if (accounts.length === 0) return noAccount();
  const limit = a.limit ?? USUAL.hits;
  const { got, unread } = await askEach(accounts, ctx, (x) =>
    p.slack.search(x, a.query, limit, underOf(p, x, ctx)),
  );
  for (const u of unread)
    p.refused().refuse(ctx.runId, u.account.id, a.query, whyOf(p, u.account, u.error));
  const [first] = unread;
  if (first !== undefined && got.length === 0) return notGiven(p, first, ctx);
  const found = got
    .flatMap((x) => x.value)
    .sort((x, y) => y.at - x.at)
    .slice(0, limit);
  return messagesAnswer(
    found.toReversed(),
    { searched: got.map((x) => ({ account: x.account.id, label: x.account.label })), ...notRead(p, unread) },
    ctx,
    // That nothing was found is something the account has told, too.
    found.length === 0
      ? got.map((x) => x.account.id)
      : found.map((m) => sourceRef(m.ref.account, m.channelId)),
  );
}

async function readDigest(p: SlackToolParts, id: string, ctx: ToolContext): Promise<ToolResult> {
  const { digest, account } = await p.unread.read(ctx.runId, id);
  const texts = digest.threads.map((t) => bounded(`messages of ${t.ref}`, textOf(t)));
  const facts = {
    digest: id,
    threads: digest.threads.map((t, n) => ({
      ...{ id: t.ref, ref: t.ref, rank: t.rank, channel: t.channelName, channelId: t.channelId },
      ...{ messages: t.unread.length, permalink: t.permalink, textBlock: n + 1 },
    })),
    leftOut: digest.omittedBy,
    ...(digest.unreadable.length === 0 ? {} : { notRead: digest.unreadable }),
    note: 'Replies in threads older than 14 days are not in it.',
  };
  const sources = digest.threads.map((t) => sourceRef(account, t.channelId));
  return answer(facts, texts, labelsOf(ctx.space, sources.length === 0 ? [account] : sources));
}
function textOf({ seen, unread }: DigestThread): string {
  const line = (m: SlackMessage, before = ''): string =>
    `${before}[${m.authorName}, ${new Date(m.at).toISOString().slice(0, 16)}Z] ${m.text}${filesText(m)}`;
  return [...seen.map((m) => line(m, 'before: ')), ...unread.map((m) => line(m))].join('\n');
}
const filesText = ({ files }: SlackMessage): string =>
  files.length === 0 ? '' : ` [files, not read: ${files.map((f) => f.name).join(', ')}]`;

// -- What the model reads of messages

const bounded = (what: string, text: string): string => boundedOf(what, 'Slack messages', text);

/** `all`: the oldest first. When they are more than fits, the newest stay. */
function messagesAnswer(
  all: readonly SlackMessage[],
  more: JsonObject,
  ctx: ToolContext,
  sources: readonly string[],
): ToolResult {
  const kept: { m: SlackMessage; text: string }[] = [];
  let left = MOST_CHARS;
  for (const m of all.toReversed()) {
    if (left < LEAST_CHARS && m.text.length > left) break;
    const text = cutText(m.text, left);
    left -= text.length;
    kept.unshift({ m, text });
  }
  const older = all.length - kept.length;
  return answer(
    {
      messages: kept.map(({ m }, n) => messageFacts(m, n + 1)),
      ...(older === 0 ? {} : { leftOut: `${older} older messages did not fit; ask for them with before` }),
      ...more,
    },
    kept.map(({ m, text }) => bounded(`text of ${m.channelId}/${m.ts}`, text)),
    labelsOf(ctx.space, sources),
  );
}
const messageFacts = (m: SlackMessage, textBlock: number): JsonObject => ({
  ...{ id: `${m.channelId}/${m.ts}`, ref: { ...m.ref }, author: m.authorName, authorId: m.authorId },
  ...{ date: new Date(m.at).toISOString(), mentionsOwner: m.mentionsOwner, permalink: m.permalink },
  ...(m.replyCount === 0 ? {} : { replies: m.replyCount }),
  ...(m.edited ? { edited: true } : {}),
  ...(m.files.length === 0 ? {} : { files: m.files.map((f) => ({ ...f, content: 'not read' })) }),
  textBlock,
});
const notRead = (p: SlackToolParts, unread: readonly Unread[]): JsonObject =>
  unread.length === 0
    ? {}
    : {
        notRead: unread.map((u) => ({
          ...{ account: u.account.id, label: u.account.label, why: whyOf(p, u.account, u.error) },
        })),
      };

// -- What an account did not give

function ended(p: SlackToolParts, u: Unread, ctx: ToolContext, question: string): ToolResult {
  if (ctx.signal.aborted) throw u.error;
  // An id that is not there says nothing of the account, and one that the owner has closed is no trouble of it.
  const isAnswer =
    u.error instanceof XinuError &&
    ['not_found', 'policy_blocked', 'invalid_argument'].includes(u.error.code);
  if (!isAnswer) p.refused().refuse(ctx.runId, u.account.id, question, whyOf(p, u.account, u.error));
  return notGiven(p, u, ctx);
}
/** The sign-in that the run waited for has come, or not. */
export const afterSignIn = (by: string): ToolResult =>
  ours(
    by === 'answer'
      ? 'The Slack account is connected again, to somebody else than before. Look for the conversation anew.'
      : 'Nobody has signed in to the Slack account, so nothing was read.',
  );

/** A message by its own id, or a time. */
function tsOf(s: string, field: string): string {
  if (isTs(s)) return s;
  const at = Date.parse(s);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s) || Number.isNaN(at))
    throw new XinuError('invalid_argument', `${field} is a ts, or a time as 2026-01-31T09:00Z`, { field });
  return tsAt(at);
}
