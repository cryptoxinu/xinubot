import type { JsonObject, MailTarget, SendTarget, Subject } from '@xinu/proto';
import type { Store } from '../../store/index.ts';
import type { AccountRef } from '../../engine/types.ts';
import { parseHandle, personWith } from '../shared/handles.ts';
import { type AnsweredThread, type SendFacts, sendFacts, sendSubjects } from '../shared/send-guard.ts';
import { type MailConnector, mailRow, ownOf } from './index.ts';
import type { Whole } from './types.ts';

// What the policy engine is told of a mail before anybody is asked about it (rules 23 and 24).

const MOST_IN_THREAD = 50;

export interface FactParts {
  mail: MailConnector;
  store: () => Store;
}
const isMail = (t: SendTarget): t is MailTarget => t.channel === 'mail';

/** What a grant can name, narrowest first. A new mail to several people fits none, so it always asks. */
export const mailSubjects = (target: JsonObject): Subject[] => sendSubjects(target as unknown as SendTarget);

/** The addresses whose mails in the answered thread really came from them: only a sender who was proved counts (rule 11). */
export const wroteIn = (all: readonly Whole[]): string[] => [
  ...new Set(
    all.flatMap((w) =>
      w.sent || w.authenticated !== 'pass' || w.from === null ? [] : [w.from.handle.value],
    ),
  ),
];

async function answered(p: FactParts, target: MailTarget): Promise<AnsweredThread | null> {
  const { account, replyTo } = target;
  if (replyTo === undefined) return null;
  const a = p.store().readTx((r) => mailRow(r, account));
  const all = await p.mail.wholeThread(a, { account, ...replyTo }, MOST_IN_THREAD);
  // Named by its own id: who stands in the thread elsewhere is not who is answered.
  const named =
    all.find((w) => w.id === replyTo.messageId) ?? (await p.mail.whole(a, { account, ...replyTo }));
  const own = new Set(ownOf(a));
  const people = [named.from, ...named.to, ...named.cc].flatMap((n) => (n === null ? [] : [n.handle.value]));
  return {
    conversation: replyTo.threadId,
    repliedTo: wroteIn(all),
    people: [...new Set(people)].filter((v) => !own.has(v)),
  };
}

export const mailFacts =
  (p: FactParts) =>
  async (target: SendTarget): Promise<Omit<SendFacts, 'subject' | 'risks'>> => {
    if (!isMail(target)) return { recipients: [], repliedTo: [], destination: null, ownRecords: [] };
    const thread = await answered(p, target);
    const { recipients, repliedTo, threadPeople, destination, ownRecords } = p.store().readTx((r) => {
      const { space } = mailRow(r, target.account);
      return sendFacts(target, thread, (handle) => personWith(r, space, handle));
    });
    return {
      ...{ recipients, repliedTo, destination, ownRecords },
      ...(threadPeople === undefined ? {} : { threadPeople }),
    };
  };
/**
 * Where a mail goes that a mail program on a Mac sends, so that a copy of one that went out from here is known for one.
 * Null when the program shows a name and no address: that could be anybody.
 */
export function mailFromDesktop(
  { id }: Pick<AccountRef, 'id'>,
  recipients: readonly string[],
): SendTarget | null {
  const to = recipients.flatMap((x) => parseHandle('email', x)?.value ?? []);
  if (to.length === 0 || to.length < recipients.length) return null;
  return { ...{ channel: 'mail', account: id, to, cc: [], bcc: [] }, ...{ subject: '', attachments: [] } };
}

/** For whoever judges a send again without the draft. */
export const mailRepliedTo =
  (p: FactParts) =>
  async (target: SendTarget): Promise<string[]> =>
    isMail(target) ? ((await answered(p, target))?.repliedTo ?? []) : [];
