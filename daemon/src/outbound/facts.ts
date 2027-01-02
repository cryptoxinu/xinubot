import type { JsonObject, SendTarget } from '@xinu/proto';
import { repliedToRule, subjectRule } from '../policy/registries.ts';
import type { AccountKind, ProposedAction, StoredFacts } from '../policy/types.ts';
import { Registry } from '../registry.ts';
import { neverQuoted } from '../voices/from-samples.ts';
import { grantMaySend } from '../voices/grant-may-send.ts';
import type { Draft } from '../voices/types.ts';

export const SEND = { tool: 'draft_message', operation: 'send' } as const;

/** What a connector knows of a send beside its target: who wrote in the thread, who is in it, and what the owner is shown. */
export type SendFacts = Pick<
  Partial<StoredFacts>,
  'recipients' | 'textGroup' | 'repliedTo' | 'threadPeople' | 'destination' | 'ownRecords' | 'shown' | 'tells'
>;
type FactsOf = (target: SendTarget, text: string) => Promise<SendFacts>;
const known = new Registry<AccountKind, FactsOf>('facts of a send');
/** Without them only who wrote in the thread is known, and a reply counts as going to others than its thread has. */
export const registerSendFacts = (kind: AccountKind, fn: FactsOf): void => known.add(kind, fn);

/** Whether it answers something. A chat or a channel is one conversation and nothing else. */
export const isReply = (target: JsonObject): boolean => target['replyTo'] !== undefined;

export async function factsOf(
  d: Draft,
  account: { id: string; kind: AccountKind; signIn: string },
  target: SendTarget,
  payload: Uint8Array,
): Promise<Omit<ProposedAction, 'runId' | 'stepId' | 'payload' | 'labels' | 'intentId'>> {
  const { kind } = account;
  const place = target as unknown as JsonObject;
  const text = new TextDecoder().decode(payload);
  const given = await known.get(kind)?.(target, text);
  const repliedTo = given?.repliedTo ?? (await repliedToRule(kind)?.(target)) ?? [];
  const { untouched } = d.context;
  return {
    ...SEND,
    ...{ effect: 'external_effect', target: place, account: account.id, machine: 'host' },
    // Who judges works it out again from the target, and both have to come to the same.
    subject: subjectRule({ ...SEND, kind })?.(place, payload)[0] ?? null,
    risks: untouched && d.lint.rough ? ['lint_failed_twice'] : [],
    ...given,
    repliedTo,
    destination: given?.destination ?? null,
    // On X one order can be for several posts, and only this tells a second one from the same one in other words.
    ...(kind === 'x' ? { writtenAt: d.editedAt } : {}),
    sendSignIn: account.signIn,
    draftHolds: untouched && grantMaySend(d) === null,
    // From the draft in the store. The voice of any other, or a text that says what a sample says, stays private.
    ...(untouched && neverQuoted(d) ? { ownVoice: d.voice } : {}),
  };
}
