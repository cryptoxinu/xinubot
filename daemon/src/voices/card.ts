import type { DraftCard, DraftFact, Handoff, Json, JsonObject, SendTarget } from '@xinu/proto';
import { goesByItself } from '../engine/registry.ts';
import { type Reader, isBlanked, readAction } from '../engine/rows.ts';
import { copyOf, offerOf } from '../policy/approvals.ts';
import { oddCharacters } from '../policy/odd-characters.ts';
import { grantMaySend } from './grant-may-send.ts';
import { MAY_HAVE_GONE } from './restored.ts';
import { type Stated, warningsIn } from './stated.ts';
import type { Draft, DraftContext } from './types.ts';
import { without } from './without.ts';

const ROUGH: DraftContext['notes'][number] = {
  flag: 'rough',
  text: 'This is a rough draft. It may not sound like you yet, so read it before you use it.',
};
/** With what the lint found, for as long as the text is the model's. */
export const flagsOf = ({ context: c, lint }: Draft): Pick<DraftContext, 'flags' | 'notes'> =>
  c.untouched && lint.rough
    ? { flags: ['rough', ...c.flags], notes: [ROUGH, ...c.notes] }
    : { flags: c.flags, notes: c.notes };

/** All that goes out: the text and, a blank line below, the signature block. */
export const wholeText = (text: string, d: Pick<Draft, 'withSignature' | 'context'>): string =>
  d.withSignature && d.context.signature !== undefined ? `${text}\n\n${d.context.signature}` : text;

/**
 * What code states of it, and in words what of that is a warning, for an app that does not know facts. Then one line for
 * each kind of sign that a reader would not see for what it is, in all that goes out (SEC-038).
 */
export function warned(
  d: Draft,
  text: string,
  facts: readonly DraftFact[],
): Pick<DraftCard, 'facts' | 'warnings'> {
  const all = wholeText(text, d);
  // What is answered is named by the service, in signs that nobody reads.
  const target = without(d.target as JsonObject, 'replyTo');
  const warnings = [...warningsIn(facts), ...oddCharacters(all, { target, words: [] })];
  return {
    ...(facts.length === 0 ? {} : { facts: [...facts] }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

/** What the owner reads of a draft that a backup brought back, on its card and before each yes. */
export const restoredWords = ({ context }: Pick<Draft, 'context'>): Pick<DraftCard, 'mayHaveGone'> =>
  context.mayHaveGone === true ? { mayHaveGone: MAY_HAVE_GONE } : {};

/** The hand-off that the draft is with the owner by, or by which it went. */
export function handoffOf(
  r: Reader,
  d: Pick<Draft, 'id' | 'state' | 'actionId' | 'rev'>,
): Handoff | undefined {
  if (d.state !== 'handed_off' && (d.state !== 'sent' || d.actionId !== null)) return undefined;
  const row = r
    .prepare(
      `SELECT id, device_id, state, at FROM handoffs WHERE draft_id = ? AND rev = ?
       AND state IN ('open', 'reported', 'seen')
       ORDER BY at DESC, rowid DESC LIMIT 1`,
    )
    .get([d.id, d.rev]);
  if (row === undefined) return undefined;
  return {
    ...{ id: String(row['id']), deviceId: String(row['device_id']), at: Number(row['at']) },
    state: String(row['state']) as Handoff['state'],
  };
}

type Sending = Pick<DraftCard, 'undoUntil' | 'held' | 'handoff' | 'settles' | 'earlier'>;
/** What the linked action says of a draft: until when it can be taken back, that it waits, or that nobody knows. */
export function sendingOf(r: Reader, d: Draft): Sending {
  const a = d.actionId === null ? null : readAction(r, d.actionId);
  const handoff = handoffOf(r, d);
  if (a === null || isBlanked(a)) {
    // A name that stands for many copies is no row, and the first of them are named beside it.
    const copies = d.state === 'open' ? (d.context.copies ?? []).filter((id) => !id.startsWith('many:')) : [];
    return { ...(handoff === undefined ? {} : { handoff }), earlier: copies.map((id) => copyOf(r, id)) };
  }
  const { id: actionId, state, undoUntil } = a;
  // What a bot sends by itself can be taken back too. It is never held: then it is an ordinary draft again.
  const isGoing = state === 'approved' && (goesByItself(a) || undoUntil !== undefined);
  return {
    ...(isGoing && undoUntil !== undefined ? { undoUntil } : {}),
    ...(isGoing && undoUntil === undefined ? { held: true } : {}),
    ...(state === 'unconfirmed' ? { settles: { actionId } } : {}),
    earlier: state === 'proposed' ? (offerOf(r, a)?.earlier ?? []) : [],
  };
}

/** A text looks the same on every service, and only the one of Messages can be opened there (R-108). */
export function byHandOf(accountKind: string, channel: string): Pick<DraftContext, 'byHand'> {
  if (accountKind === 'apple_messages') return { byHand: 'messages' };
  return channel === 'text' ? { byHand: 'copy' } : {};
}

/** What the owner sees of a draft. The words of a voice's rules stay here; only what was found in this text goes along. */
export function cardBody(
  d: Draft,
  text: string,
  choices: string[],
  sending: Sending,
  { facts, to }: Stated,
): DraftCard {
  const { context: c, lint } = d;
  const noGrant = grantMaySend(d);
  // Who it is matters for as long as the owner has not said it and nothing else picks the voice.
  const open =
    d.threadAudience === null
      ? c.recipients.find((r) => r.knownBy !== 'confirmed' && r.pin === undefined)
      : undefined;
  // What the owner has written themself is not judged.
  const failures = c.untouched ? lint.failures : [];
  return {
    ...{ draftId: d.id, rev: d.rev, state: d.state, target: d.target as unknown as SendTarget, text },
    ...(d.actionId === null ? {} : { actionId: d.actionId }),
    recipients:
      to ?? c.recipients.map(({ handle, name }) => ({ handle, ...(name === undefined ? {} : { name }) })),
    ...(c.accountName === undefined ? {} : { accountName: c.accountName }),
    ...(c.byHand === undefined ? {} : { byHand: c.byHand }),
    ...{
      withSignature: d.withSignature,
      language: d.language,
      ...flagsOf(d),
      claims: d.claims,
    },
    ...{ voice: d.voice, voiceVersion: d.voiceVersion, voiceReason: d.voiceReason },
    lint: {
      ...{ passed: failures.length === 0, firstPass: lint.firstPass, revised: lint.revised },
      ...{ thinVoice: lint.thinVoice, failures },
      ...(c.signature === undefined ? {} : { signature: c.signature }),
    } as unknown as Json,
    grantMaySend: noGrant === null,
    ...(noGrant === null ? {} : { noGrant }),
    ...(open === undefined || choices.length === 0
      ? {}
      : {
          audience: {
            ...{ handle: open.handle, choices },
            ...(open.entity === undefined ? {} : { entity: open.entity }),
            ...(open.name === undefined ? {} : { name: open.name }),
            ...(open.audience === undefined ? {} : { taken: open.audience }),
          },
        }),
    ...(c.samePerson === undefined ? {} : { samePerson: c.samePerson }),
    ...(c.canSend === undefined ? {} : { canSend: c.canSend }),
    ...(c.notSent === undefined ? {} : { notSent: c.notSent }),
    ...(d.state === 'open' && c.toGo?.toSign === d.rev && c.touched !== true ? { ordered: true } : {}),
    ...restoredWords(d),
    ...warned(d, text, facts),
    ...sending,
  };
}
