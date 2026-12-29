import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { MailChanges } from '../../connectors/mail/change/index.ts';
import {
  type MailConnector,
  type MailMessage,
  type MailQuery,
  type MailRef,
  type MailSummary,
  MOST_FILE_BYTES,
  mailRow,
} from '../../connectors/mail/index.ts';
import { withinThread } from '../../connectors/mail/message.ts';
import type { Whole } from '../../connectors/mail/types.ts';
import type { Http } from '../../web/http.ts';
import { sourceRef } from '../../connectors/shared/handles.ts';
import { wasShown } from '../../connectors/shared/sent.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import { XinuError } from '../../errors.ts';
import type { ActionStates } from '../../engine/types.ts';
import type { Store } from '../../store/index.ts';
import {
  type Unread,
  bounded as boundedOf,
  noAccount,
  notGiven,
  ours,
  readAnswer as answer,
  readLabels as labelsOf,
  underOf,
  whyNot as whyOf,
} from '../account-answers.ts';
import type { Protection } from '../../protection/module.ts';
import type { Odd } from '../../protection/who-writes.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import type { SaveParts } from './save.ts';

const USUAL = 20;
/** Of the readers and the files of one mail. Nobody reads a list of a thousand, and it would push out the text. */
const MOST_NAMED = 40;

export interface MailToolParts {
  save?: SaveParts;
  store: () => Store;
  /** Only the engine writes to an action. */
  states: () => Pick<ActionStates, 'keepLabelIds'>;
  mail: MailConnector;
  changes: MailChanges;
  mask: MaskSecrets;
  /** For the one request that leaves a list. */
  http: Pick<Http, 'ask'>;
  /** L16: a question that an account did not answer is asked nowhere else. */
  refused: () => { refuse(runId: string, account: string, query: string, reason?: string): void };
  /** Null while that part is off. */
  protection?: () => Protection | null;
  /** Throws `disk_low` when no file may be kept now. */
  room: () => void;
}
export interface SearchArgs {
  account?: string;
  query: MailQuery;
  limit?: number;
}
export interface ReadArgs {
  ref: MailRef;
  saveAttachments?: string[];
}
export interface ThreadArgs {
  ref: MailRef;
  limit?: number;
}

export const refSource = (ref: MailRef): string => sourceRef(ref.account, ref.threadId);
const bounded = (what: string, text: string): string => boundedOf(what, 'a mail', text);

export async function search(p: MailToolParts, a: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
  const { mail, store } = p;
  checkQuery(a.query);
  const limit = a.limit ?? USUAL;
  const { account: id } = a;
  const accounts =
    id === undefined ? mail.accounts(ctx.space) : [store().readTx((r) => mailRow(r, id, ctx.space))];
  if (accounts.length === 0) return noAccount();
  const unread: Unread[] = [];
  const found = await Promise.all(
    accounts.map(async (account): Promise<MailSummary[]> => {
      try {
        return await mail.search(account, a.query, limit, underOf(p, account, ctx));
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        p.refused().refuse(ctx.runId, account.id, questionOf(a.query), whyOf(p, account, error));
        unread.push({ account, error });
        return [];
      }
    }),
  );
  const [first] = unread;
  // With one that answers, the bot goes on and says which one it could not read.
  if (first !== undefined && unread.length === accounts.length) return notGiven(p, first, ctx);
  const mails = found
    .flat()
    .sort((x, y) => y.date - x.date)
    .slice(0, limit);
  const asked = accounts.filter((x) => !unread.some((u) => u.account.id === x.id));
  return answer(
    {
      mails: mails.map(summaryFacts),
      searched: asked.map((x) => ({ account: x.id, label: x.label })),
      ...(unread.length === 0
        ? {}
        : {
            notRead: unread.map((u) => ({
              ...{ account: u.account.id, label: u.account.label, why: whyOf(p, u.account, u.error) },
            })),
          }),
    },
    [],
    // That nothing was found is something the account has told, too.
    labelsOf(ctx.space, mails.length === 0 ? asked.map((x) => x.id) : mails.map((m) => refSource(m.ref))),
  );
}

export async function readOne(p: MailToolParts, a: ReadArgs, ctx: ToolContext): Promise<ToolResult> {
  const account = p.store().readTx((r) => mailRow(r, a.ref.account, ctx.space));
  try {
    const w = await p.mail.whole(account, a.ref, underOf(p, account, ctx));
    const m = p.mail.message(account, w);
    const odd = p.protection?.()?.mails(account, [{ w, m }]).get(w.id);
    const saved =
      a.saveAttachments === undefined
        ? {}
        : { saved: await save(p, account, { m, w }, a.saveAttachments, ctx) };
    const { facts, texts } = messageFacts(m, 0);
    offered([m], ctx);
    return answer(
      { mail: { ...facts, ...oddFacts(odd) }, ...saved },
      texts,
      labelsOf(ctx.space, [refSource(m.ref)]),
    );
  } catch (e) {
    return ended(p, { account, error: e }, ctx);
  }
}

export async function readThread(p: MailToolParts, a: ThreadArgs, ctx: ToolContext): Promise<ToolResult> {
  const account = p.store().readTx((r) => mailRow(r, a.ref.account, ctx.space));
  try {
    const wholes = await p.mail.wholeThread(account, a.ref, a.limit ?? USUAL, underOf(p, account, ctx));
    const each = wholes.map((w) => ({ w, m: p.mail.message(account, w) }));
    const odd = p.protection?.()?.mails(account, each);
    const all = withinThread(each.map(({ m }) => m));
    const texts: string[] = [];
    const mails = all.map((m) => {
      const one = messageFacts(m, texts.length);
      texts.push(...one.texts);
      return { ...one.facts, ...oddFacts(odd?.get(m.ref.messageId)) };
    });
    offered(all, ctx);
    return answer({ mails }, texts, labelsOf(ctx.space, [refSource(a.ref)]));
  } catch (e) {
    return ended(p, { account, error: e }, ctx);
  }
}

/** What somebody else sent with a secret in it can be kept by the owner (L84b). */
const offered = (all: readonly MailMessage[], ctx: ToolContext): void =>
  wasShown(
    ctx,
    all
      .filter((m) => !m.sent)
      .map(({ ref, from, subject, text }) => ({
        ...{ channel: 'mail', account: ref.account, thread: ref.threadId, message: ref.messageId },
        // The address alone: the name before it is one that the sender chose.
        ...{ sender: /<([^<>]+)>[^<>]*$/.exec(from)?.[1] ?? from, text: `${subject}\n${text}` },
      })),
  );

/** Kept under the name of their bytes, and not one of them opened (rule 17). */
async function save(
  p: MailToolParts,
  account: Account,
  { m, w }: { m: MailMessage; w: Pick<Whole, 'from' | 'authenticated'> },
  ids: readonly string[],
  ctx: ToolContext,
): Promise<JsonObject[]> {
  const out: JsonObject[] = [];
  for (const id of new Set(ids)) {
    const file = m.attachments.find((x) => x.id === id);
    if (file === undefined) {
      out.push({ id, saved: false, why: 'this mail has no such file' });
      continue;
    }
    const about = { id, name: file.name, size: file.size };
    if (file.size > MOST_FILE_BYTES) {
      out.push({ ...about, saved: false, why: 'it is larger than 20 MB' });
      continue;
    }
    p.room();
    let data: Uint8Array;
    try {
      data = await p.mail.at(
        account,
        (b, c) => b.attachment(c, m.ref.messageId, id, MOST_FILE_BYTES),
        underOf(p, account, ctx),
      );
    } catch (e) {
      if (!(e instanceof XinuError && (e.code === 'unsupported' || e.code === 'not_found'))) throw e;
      out.push({ ...about, saved: false, why: e.message });
      continue;
    }
    const address = w.from?.handle.value;
    const who = w.from?.name ?? address ?? m.from;
    const from = { way: 'mail' as const, account, who, address, proof: w.authenticated };
    const look = p.protection?.()?.file(file.name, data, { ...from, ref: `${m.ref.messageId}/${id}` });
    const { sha256, size } = await ctx.blobs.put(once(data), {
      ...{ maxBytes: MOST_FILE_BYTES, mediaType: look?.mediaType ?? plainType(file.mediaType) },
      origin: 'untrusted',
      labels: labelsOf(ctx.space, [refSource(m.ref)]),
    });
    const is = look?.is === undefined ? {} : { is: look.is };
    out.push({ ...about, size, saved: true, blob: sha256, ...is });
  }
  return out;
}
// eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
async function* once(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}
const plainType = (s: string): string =>
  /^[a-z]+\/[a-z0-9.+-]{1,100}$/.test(s) ? s : 'application/octet-stream';

// -- What the model reads of a mail

const dateText = (at: number): string => new Date(at).toISOString();
/** The first of a long list, and how many more there are. */
const named = (key: string, all: readonly string[]): JsonObject => ({
  [key]: all.slice(0, MOST_NAMED),
  ...(all.length > MOST_NAMED ? { [`${key}More`]: all.length - MOST_NAMED } : {}),
});
function summaryFacts(m: MailSummary): JsonObject {
  const { ref, from, date, subject, snippet, hasAttachment, sent } = m;
  return {
    ...{ ref: { ...ref }, from, ...named('to', m.to), date: dateText(date) },
    ...{ subject, snippet, hasAttachment, sent },
  };
}
/** What code found odd about who wrote it: a fact beside the work, which takes no order of the owner away. */
const oddFacts = (odd: Odd | undefined): JsonObject =>
  odd === undefined ? {} : { odd: odd.words, ...(odd.known === null ? {} : { knownAddress: odd.known }) };
/** `before`: so many blocks of text stand in front of those of this mail. */
function messageFacts(m: MailMessage, before: number): { facts: JsonObject; texts: string[] } {
  const { ref, from, date, subject, sent, cc, replyTo, answersTo = [], list, quoted, attachments, notes } = m;
  const texts = [
    bounded(`text of ${ref.messageId}`, m.text),
    ...(quoted === null ? [] : [bounded(`quoted in ${ref.messageId}`, quoted)]),
  ];
  const facts: JsonObject = {
    ...{ ref: { ...ref }, from, ...named('to', m.to), ...(cc.length === 0 ? {} : named('cc', cc)) },
    ...(replyTo === undefined
      ? {}
      : { replyTo, answersTo, note: 'answers would go to another address than the sender' }),
    ...{ date: dateText(date), subject, sent, senderProved: notes.authenticated },
    ...(list === undefined ? {} : { list }),
    // The first block is that of the facts.
    ...{ textBlock: before + 1, ...(quoted === null ? {} : { quotedBlock: before + 2 }) },
    attachments: attachments.slice(0, MOST_NAMED).map((f) => ({ ...f, content: 'not read' })),
    ...(attachments.length > MOST_NAMED ? { attachmentsMore: attachments.length - MOST_NAMED } : {}),
    leftOut: {
      ...{ hiddenText: notes.hiddenTextRemoved, remoteImages: notes.remoteImages, secrets: notes.masked },
    },
  };
  return { facts, texts };
}

// -- What an account did not give

function ended(p: MailToolParts, u: Unread, ctx: ToolContext): ToolResult {
  if (ctx.signal.aborted) throw u.error;
  // An id that is not there says nothing of the account.
  const isAnswer = u.error instanceof XinuError && ['not_found', 'disk_low'].includes(u.error.code);
  if (!isAnswer) p.refused().refuse(ctx.runId, u.account.id, 'a mail', whyOf(p, u.account, u.error));
  return notGiven(p, u, ctx);
}
/** The sign-in that the run waited for has come, or not. */
export const afterSignIn = (by: string): ToolResult => ({
  ...ours(
    by === 'answer'
      ? 'The mail account is connected again, to somebody else than before. Look for the mail anew.'
      : 'Nobody has signed in to the mail account, so nothing was read.',
  ),
});

// -- The question

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function checkQuery(q: MailQuery): void {
  for (const [field, day] of [
    ['after', q.after],
    ['before', q.before],
  ] as const)
    if (day !== undefined && (!DAY.test(day) || Number.isNaN(Date.parse(day))))
      throw new XinuError('invalid_argument', `${field} is no day, as in 2026-01-31`, { field });
}
/** As the bot would ask it somewhere else. */
const questionOf = (q: MailQuery): string =>
  q.text ?? [q.subject, q.from, q.to].filter((s) => s !== undefined).join(' ');
