import type { CardRecord, Json, JsonObject, Labels } from '@xinu/proto';
import { setMeta } from '../../bots/home-log.ts';
import { keepAudience } from '../../bots/import/brought.ts';
import type { Proposals } from '../../bots/proposals.ts';
import { putNotice } from '../../engine/health.ts';
import { type Reader, meta } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { People, Person } from '../../memory/people.ts';
import { staysInside } from '../../memory/rounds.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import { ownersMessages } from '../../policy/owners-run.ts';
import { ownVoiceIn } from '../../runtime/input.ts';
import type { Tx } from '../../store/index.ts';

/** The code of the line that says who somebody is from now on, with "Undo". */
export const PERSON_AUDIENCE = 'person_audience';
const KEY = 'person_audience_notice:';
/** A message up to this length stands in the line as a whole. Of a longer one it has the words that count. */
const WHOLE = 160;
/** So many messages say whom the last of them speaks of. */
const MOST_BEFORE = 6;

/** What "Undo" goes by: who they are said to be, what a bot took them for until then, and what was still asked. */
interface Kept {
  entityId: string;
  said: string;
  suggested: string | null;
  asked: string[];
}
/** The words of a message in which the owner states it, as a second reader has found them. */
export interface StatedWords {
  messageId: string;
  entityId: string;
  name: string;
  words: string;
}
export interface SaidAudienceParts {
  people: People;
  proposals: () => Pick<Proposals, 'open' | 'lapse'>;
  mask: MaskSecrets;
  now: () => number;
}

const wordsOf = (text: string): { word: string; from: number; to: number }[] =>
  [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    word: m[0].normalize('NFKC').toLowerCase(),
    ...{ from: m.index, to: m.index + m[0].length },
  }));
/** These words as they stand in a text, one after the other. Null: they do not. */
function passage(text: string, quote: string): string | null {
  const [all, wanted] = [wordsOf(text), wordsOf(quote)];
  if (wanted.length === 0) return null;
  const at = all.findIndex((_, i) => wanted.every(({ word }, n) => all[i + n]?.word === word));
  const [first, last] = [all[at], all[at + wanted.length - 1]];
  if (first === undefined || last === undefined) return null;
  return text.length <= WHOLE ? text : text.slice(first.from, last.to);
}
/** A message of the owner, by which it is known again, and what they had said in this work until then. */
export interface OwnersWords {
  messageId: string;
  /** Oldest first. The last one is the message itself. */
  said: string[];
}
const plainly = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();
/** What the owner typed or spoke, on a phone or a Mac, in the messages that this work has read, oldest first. */
function spoken(r: Reader, runId: string, only?: string): { id: string; threadId: string; text: string }[] {
  const messages = ownersMessages(r, runId).filter((m) => only === undefined || m.messageId === only);
  const threads = new Set(messages.map((m) => m.threadId));
  for (const thread of threads) if (staysInside(r, thread)) threads.delete(thread);
  const ids = new Map(messages.filter((m) => threads.has(m.threadId)).map((m) => [m.messageId, m.threadId]));
  if (ids.size === 0) return [];
  return ownVoiceIn(r, { messageIds: [...ids.keys()] }).flatMap(({ id, text }) => {
    const threadId = ids.get(id);
    return threadId === undefined ? [] : [{ id, threadId, text: plainly(text) }];
  });
}
/**
 * The newest message in which these words stand. What the owner passed on from somebody else is not among them, and neither is
 * anything that the bot has read. That they stand there does not say what the owner means by them.
 */
export function ownersWords(r: Reader, runId: string, quote: string): OwnersWords | null {
  const all = spoken(r, runId);
  const at = all.findLastIndex(({ text }) => passage(text, quote) !== null);
  const one = all[at];
  return one === undefined
    ? null
    : { messageId: one.id, said: all.slice(Math.max(0, at + 1 - MOST_BEFORE), at + 1).map((x) => x.text) };
}

/**
 * The owner has said who somebody is, and these are their words. It holds at once, with one line that shows them and has
 * "Undo", and no card goes on asking for it. False where the words do not stand in that message, and where they have given
 * another answer before: then it is what a bot suggests, and that is asked.
 */
export function sayAudience(
  t: Tx,
  o: SaidAudienceParts,
  w: { runId: string; person: Person; audience: string; by: StatedWords; labels: Labels },
): boolean {
  const { person, audience, labels } = w;
  if (person.entityId !== w.by.entityId || person.name !== w.by.name) return false;
  const [said] = spoken(t, w.runId, w.by.messageId);
  const shown = said === undefined ? null : passage(said.text, w.by.words);
  if (said === undefined || shown === null) return false;
  // Saying the same thing again makes it independent of an import, without a second notice.
  if (person.audienceConfirmed) {
    if (person.audience === audience) keepAudience(t, person.entityId, audience);
    return false;
  }
  const { entityId } = o.people.says(t, person.entityId, audience);
  const asked = o
    .proposals()
    .open(t, 'audience')
    .filter((p) => isAbout(p.change, person))
    .map((p) => p.id);
  for (const id of asked) o.proposals().lapse(t, id);
  const card = putNotice(t, {
    ...{ code: PERSON_AUDIENCE, actions: ['undo', 'ack'], threadId: said.threadId, runId: w.runId, labels },
    text: `You said: “${o.mask(shown).text}” Who ${person.name} is to you from now on: ${audience.replaceAll(/[_-]+/g, ' ')}.`,
  });
  const kept: Kept = { entityId, said: audience, suggested: person.audience, asked };
  if (card !== null) setMeta(t, KEY + card, JSON.stringify(kept), o.now());
  return true;
}
function isAbout(change: Json, person: Person): boolean {
  const { entity, handle } = change as JsonObject;
  return entity === person.entityId || person.handles.some((h) => h.value === handle);
}

/**
 * The tap on "Undo". What the owner has said since stays. Else they are again whom a bot took them for, and what was asked
 * before is asked again.
 */
export function takeBackAudience(
  t: Tx,
  o: { people: People; proposals: () => Pick<Proposals, 'reopen'> },
  card: CardRecord,
): void {
  const text = meta(t, KEY + card.id);
  if (text === null) throw new XinuError('unsupported', 'there is nothing to undo');
  const { entityId, said, suggested, asked } = JSON.parse(text) as Kept;
  setMeta(t, KEY + card.id, null, 0);
  const now = o.people.get(t, { space: o.people.spaceOf(t, entityId) }, entityId);
  if (now?.audienceConfirmed !== true || now.audience !== said) return;
  o.people.unsays(t, now.entityId, said, suggested);
  for (const id of asked) o.proposals().reopen(t, id);
}
/** Of cards that are settled or gone. */
export function forgetAudienceNotices(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB '${KEY}*' AND NOT EXISTS (
       SELECT 1 FROM cards WHERE id = substr(meta.key, ${KEY.length + 1}) AND state = 'open')`,
  ).run();
}
