import type { CardRecord, Json, JsonObject, Labels } from '@xinu/proto';
import { setMeta } from '../../bots/home-log.ts';
import { keepAudience } from '../../bots/import/brought.ts';
import type { Proposals } from '../../bots/proposals.ts';
import { putNotice } from '../../engine/health.ts';
import { type Reader, meta } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { People, Person } from '../../memory/people.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import { ownersMessages } from '../../policy/owners-run.ts';
import { ownVoiceIn } from '../../runtime/input.ts';
import type { Tx } from '../../store/index.ts';

/** The code of the line that says who somebody is from now on, with "Undo". */
export const PERSON_AUDIENCE = 'person_audience';
const KEY = 'person_audience_notice:';
/** A message up to this length stands in the line as a whole. Of a longer one it has the words that count. */
const WHOLE = 160;

/** What "Undo" goes by: who they are said to be, what a bot took them for until then, and what was still asked. */
interface Kept {
  entityId: string;
  said: string;
  suggested: string | null;
  asked: string[];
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
/**
 * What the owner typed or spoke, on a phone or a Mac, in a message that this work has read, when these words stand in it. What
 * they passed on from somebody else is not among it, and neither is anything that the bot has read.
 */
function saidByOwner(r: Reader, runId: string, quote: string): { threadId: string; text: string } | null {
  for (const m of ownersMessages(r, runId).toReversed())
    for (const { id, text } of ownVoiceIn(r, m.runId)) {
      const found = id === m.messageId ? passage(text.replaceAll(/\s+/g, ' ').trim(), quote) : null;
      if (found !== null) return { threadId: m.threadId, text: found };
    }
  return null;
}

/**
 * The owner has said who somebody is, and these are their words. It holds at once, with one line that shows them and has
 * "Undo", and no card goes on asking for it. False where the words are not theirs, and where they have given another answer
 * before: then it is what a bot suggests, and that is asked.
 */
export function sayAudience(
  t: Tx,
  o: SaidAudienceParts,
  w: { runId: string; person: Person; audience: string; ownerWords: string; labels: Labels },
): boolean {
  const { person, audience, labels } = w;
  if (person.audienceConfirmed) return false;
  const said = saidByOwner(t, w.runId, w.ownerWords);
  if (said === null) return false;
  const { entityId } = o.people.says(t, person.entityId, audience);
  const asked = o
    .proposals()
    .open(t, 'audience')
    .filter((p) => isAbout(p.change, person))
    .map((p) => p.id);
  for (const id of asked) o.proposals().lapse(t, id);
  const card = putNotice(t, {
    ...{ code: PERSON_AUDIENCE, actions: ['undo', 'ack'], threadId: said.threadId, runId: w.runId, labels },
    text: `You said: “${o.mask(said.text).text}” Who ${person.name} is to you from now on: ${audience.replaceAll(/[_-]+/g, ' ')}.`,
  });
  const kept: Kept = { entityId, said: audience, suggested: person.audience, asked };
  if (card !== null) setMeta(t, KEY + card, JSON.stringify(kept), o.now());
  return true;
}
/** They have said once more who somebody is. Where only their yes to an import had said it, it is their own word now. */
export function sayAgain(t: Tx, w: { runId: string; person: Person; ownerWords: string }): void {
  const { entityId, audience } = w.person;
  if (audience === null || saidByOwner(t, w.runId, w.ownerWords) === null) return;
  keepAudience(t, entityId, audience);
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
