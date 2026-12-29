import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { isBusyRef, sourceRef } from '../connections/registry.ts';
import { findSource } from '../scheduler/triggers/port.ts';
import { answeringOf } from '../voices/answering.ts';
import { type Case, handleOf } from './case.ts';
import { subjectFits, termsFor } from './mandates/match.ts';
import { neededFacts, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import type { Sink } from './types.ts';

/**
 * Where the content of this action goes. A tool of a server is never the owner's own account, whatever it claims. An
 * effect outside that does not say, and an operation that should have said, count as any other place.
 */
export function sinkOf(c: Case): Sink | null {
  const { sink, tool, typed } = c.a;
  const needs = neededFacts(c.where);
  if (mcpServer(tool) !== null) return { kind: 'other', names: sink?.names ?? tool };
  if (c.sends) return { kind: 'send', names: sink?.names ?? '' };
  if (typed !== undefined || needs?.has('typed') === true)
    return { kind: 'other', names: typed?.origin ?? tool };
  if (sink?.kind === 'send') return { kind: 'other', names: sink.names };
  return sink ?? (c.external || needs?.has('sink') === true ? { kind: 'other', names: tool } : null);
}

/** Whether text that somebody untrusted may have steered carries private things to a new place (R-023, rule 8). */
export function disclosureOf(c: Case): 'none' | 'logged' | 'ask' {
  const { labels } = c.a;
  const sink = sinkOf(c);
  switch (sink?.kind) {
    case undefined:
    case 'own_account_read':
    case 'listed_reader': // judged by its address
    case 'listed_search': // cut and logged by L16, and never asked for (R-268)
      return 'none';
    case 'send':
      return labels.untrusted && isFromElsewhere(c) ? 'ask' : 'none';
    case 'other':
      if (!labels.private) return 'none';
      if (c.a.typed?.planned === true) return 'logged';
      return labels.untrusted && !isItsOwn(c) ? 'ask' : 'logged';
  }
}

/**
 * Whether this could take something private to a service or a person that did not have it, also where nobody untrusted had
 * a word. A permission that does not cover this is none for it (R-023). What happens on this Mac or in the owner's own
 * store tells nobody anything.
 */
export function takesPrivate(c: Case): boolean {
  if (!c.a.labels.private || c.a.typed?.planned === true) return false;
  const kind = sinkOf(c)?.kind;
  if (kind === 'send') return isFromElsewhere(c);
  return kind === 'other' && isOutward(c) && !isItsOwn(c);
}
/**
 * Whether anybody but the owner can read what comes of it. Who else reads the place and who is told of it are looked at
 * apart: guests hear of an event in a calendar that nobody shares, and those who share a calendar see one without guests.
 */
const isOutward = ({ a, account, recipients }: Case): boolean =>
  mcpServer(a.tool) !== null ||
  a.typed !== undefined ||
  a.sink !== undefined ||
  recipients.length > 0 ||
  a.audience !== undefined ||
  (a.store !== undefined && a.store.access !== 'only_owner') ||
  (account !== null && a.reach !== 'own');

/**
 * How `privateSources` names what the owner has told exactly these people from this account. Said to them again it tells
 * nobody anything. With one more or one fewer it is another name, and that is private from elsewhere. No address is in it, and
 * no id of a conversation has a space.
 */
export const toldTo = (account: string, handles: readonly string[]): string =>
  sourceRef(account, `told ${sha256Hex(canonicalJson([...new Set(handles.map(handleOf))].toSorted()))}`);

/** How `privateSources` names an earlier draft in a voice that says nothing of what its samples say. */
export const freeOfVoice = (voice: string): string => `voice:${voice}:free`;

/**
 * Whether anything private here is from outside this conversation, what the owner has told exactly those who get this, the
 * record of its reader, the everyday facts of this space and the voice that a drafted message is written in. Private content
 * of which nobody said where it came from is.
 */
function isFromElsewhere(c: Case): boolean {
  const { a, recipients } = c;
  const known = new Set([...(a.ownRecords ?? []), `memory:${a.run.space}`]);
  if (typeof a.destination === 'string') known.add(a.destination);
  if (typeof a.account === 'string' && recipients.length > 0)
    known.add(
      toldTo(
        a.account,
        recipients.map((p) => p.handle),
      ),
    );
  if (a.ownVoice !== undefined && a.tool === 'draft_message' && a.operation === 'send')
    for (const source of [`voice:${a.ownVoice}`, freeOfVoice(a.ownVoice)]) known.add(source);
  const { privateSources } = a.labels;
  // Whoever is answered in their own conversation may hear when the owner is free (R-164, point 3), and nothing more of it.
  const isAnswer =
    a.tool === 'draft_message' &&
    a.operation === 'send' &&
    privateSources.some(isBusyRef) &&
    findSource('registered:conversation') !== null &&
    answeringOf(c.t, a.runId) !== null &&
    termsFor(c, a.tool, a.operation).some(
      (g) => g.body.subject.kind === 'conversation' && subjectFits(c, g.id, g.body.subject),
    );
  return privateSources.some(
    (s) => /^memory:.*:sensitive$/.test(s) || !(known.has(s) || (isAnswer && isBusyRef(s))),
  );
}

/** Whether all that is private here came from this server and this account of it, so that it hears nothing new (R-539). */
function isItsOwn(c: Case): boolean {
  if (mcpServer(c.a.tool) === null) return false;
  const { privateSources } = c.a.labels;
  const own = serverToolsRule()?.sourceOf(c.t, c.a.tool) ?? null;
  return own !== null && privateSources.length > 0 && privateSources.every((s) => s === own);
}
