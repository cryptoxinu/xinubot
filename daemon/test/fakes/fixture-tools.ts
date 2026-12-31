import type { JsonObject, MailTarget, SendTarget, SlackTarget, Subject } from '@xinu/proto';
import type { EffectSpec } from '../../src/engine/types.ts';
import { registerFacts, registerSubjectRule } from '../../src/policy/registries.ts';
import type { NeededFact, ProposedAction } from '../../src/policy/types.ts';
import type { Counting } from '../support/counting.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a tool states of a call, before the executor adds the run. */
export type Call = Omit<ProposedAction, 'runId' | 'stepId' | 'machine' | 'intentId'> & { intentId?: string };

/** The effects of the fixture tools: they exist in tests only, and their outside is a counter. */
export function fixtureSpecs(service: Pick<Counting, 'effect' | 'look'>, now: () => number): EffectSpec[] {
  const common = {
    timeoutMs: 20_000,
    run: (_: unknown, key: string, __: AbortSignal, payload: Uint8Array) =>
      service.effect(key, decoder.decode(payload), now()),
    lookup: (a: { id: string }) => service.look(a.id),
  };
  return [
    { ...common, tool: 'fixture_read', operation: 'read', by: 'run' },
    { ...common, tool: 'fixture_search', operation: 'search', by: 'run' },
    { ...common, tool: 'fixture_write', operation: 'write', by: 'run' },
    { ...common, tool: 'fixture_other', operation: 'do', by: 'run' },
    { ...common, tool: 'fixture_send', operation: 'send', by: 'run', send: true },
    { ...common, tool: 'fixture_card_send', operation: 'send', by: 'engine', send: true },
    { ...common, tool: 'fixture_open', operation: 'open', by: 'run' },
    { ...common, tool: 'fixture_type', operation: 'type', by: 'run' },
    { ...common, tool: 'mcp:tickets:*', operation: 'call', by: 'run' },
    { ...common, tool: 'computer', operation: 'act', by: 'run' },
  ];
}

/** Rule 18, as the lanes of the real channels state it. */
export function subjectOfSend(target: JsonObject): Subject[] {
  const t = target as unknown as SendTarget;
  const { account } = t;
  if (t.channel === 'slack') return [{ kind: 'conversation', account, conversation: t.conversation }];
  if (t.channel === 'text')
    return t.participants.length === 1 ? [{ kind: 'contact', account, handle: t.participants[0] ?? '' }] : [];
  // A post is for everybody who reads it.
  if (t.channel === 'x') return [];
  const people = [...t.to, ...t.cc, ...t.bcc].sort();
  const contact: Subject[] =
    people.length === 1 ? [{ kind: 'contact', account, handle: people[0] ?? '' }] : [];
  if (t.replyTo === undefined) return contact;
  return [
    { kind: 'conversation', account, conversation: t.replyTo.threadId, recipients: people },
    ...contact,
  ];
}

/** What each of them, and the two that other lanes bring, must state (rule 32). */
const FACTS: Readonly<Record<string, readonly NeededFact[]>> = {
  ...{ fixture_read: [], fixture_search: ['sink'], fixture_write: [], fixture_other: [] },
  ...{ fixture_send: [], fixture_card_send: [], fixture_open: ['address'], fixture_type: ['typed'] },
  ...{ computer: [], web_fetch: ['address'] },
};

/** `brought`: tools whose facts the daemon under test states itself. */
export function fixtureSubjects(brought: readonly string[] = []): void {
  for (const [tool, needs] of Object.entries(FACTS))
    if (!brought.includes(tool)) registerFacts(tool, '*', needs);
  for (const tool of ['fixture_send', 'fixture_card_send'])
    registerSubjectRule(tool, 'send', null, subjectOfSend);
  registerSubjectRule('fixture_open', 'open', null, (t) => [
    { kind: 'site', origin: new URL(t['url'] as string).origin },
  ]);
  registerSubjectRule('fixture_type', 'type', null, (t) => [{ kind: 'site', origin: t['origin'] as string }]);
  registerSubjectRule('mcp:*', '*', null, (t) => [{ kind: 'account', account: t['account'] as string }]);
  registerSubjectRule('computer', '*', null, (t) => [
    { kind: 'app', bundleId: t['app'] as string, nodeId: 'host' },
  ]);
}

export const read = (path = '/notes'): Call => ({
  ...{ tool: 'fixture_read', operation: 'read', effect: 'read', target: { path }, account: null },
  ...{ payload: encoder.encode('{}'), subject: null, risks: [] },
});

export const mail = (account: string, o: Partial<MailTarget> = {}): MailTarget => ({
  ...{
    channel: 'mail',
    account,
    to: ['sam@known.example'],
    cc: [],
    bcc: [],
    subject: 'Lunch',
    attachments: [],
  },
  ...o,
});
export const reply = (account: string, threadId = 'th-1', to = ['sam@known.example']): MailTarget =>
  mail(account, { to, replyTo: { threadId, messageId: `${threadId}-m1` } });
export const post = (account: string, conversation = 'C1'): SlackTarget => ({
  ...{ channel: 'slack', account, conversation, audienceDigest: 'aud', attachments: [] },
});

export function send(target: SendTarget, text = 'See you at noon', o: Partial<Call> = {}): Call {
  const t = target as unknown as JsonObject;
  return {
    ...{ tool: 'fixture_send', operation: 'send', effect: 'external_effect', target: t },
    ...{
      account: target.account,
      payload: encoder.encode(text),
      subject: subjectOfSend(t)[0] ?? null,
      risks: [],
    },
    ...o,
  };
}

/** An address, read (`web_fetch`-like) unless `effect` says otherwise. The whole of it is composed unless it was given. */
export function open(
  url: string,
  o: Partial<Call> & { given?: 'unchanged' | 'site' | 'none'; from?: string } = {},
): Call {
  const { given = 'none', from, ...more } = o;
  const u = new URL(url);
  const composedLength =
    given === 'unchanged' ? 0 : [u.pathname, u.search, u.hash].reduce((n, x) => n + x.slice(1).length, 0);
  return {
    ...{ tool: 'fixture_open', operation: 'open', effect: 'read', target: { url }, account: null },
    ...{ payload: encoder.encode('{}'), subject: { kind: 'site', origin: new URL(url).origin }, risks: [] },
    address: {
      ...{ url, unchanged: given === 'unchanged', siteGiven: given !== 'none', masked: false },
      ...{ composedLength, ownerNamed: false },
      ...(from === undefined ? {} : { learnedFrom: from }),
    },
    ...more,
  };
}

/** Text typed into a field of a page, as the browser states it: a read, for nothing is sent by it. */
export const typeInto = (origin: string, text: string, o: Partial<Call> = {}): Call => ({
  ...{ tool: 'fixture_type', operation: 'type', effect: 'read', target: { origin, control: 'Search' } },
  ...{ account: null, payload: encoder.encode(text), subject: { kind: 'site', origin }, risks: [] },
  typed: { origin, text },
  ...o,
});

/** A call of a server's tool, which is an effect outside whatever the server says. */
export const mcp = (account: string, args: JsonObject = { note: 'x' }, o: Partial<Call> = {}): Call => ({
  ...{
    tool: 'mcp:tickets:create',
    operation: 'call',
    effect: 'external_effect',
    target: { account },
    account,
  },
  ...{ payload: encoder.encode(JSON.stringify(args)), subject: { kind: 'account', account }, risks: [] },
  sink: { kind: 'other', names: 'the ticket server' },
  ...o,
});
