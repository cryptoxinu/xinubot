import type { CardRecord, Json, JsonObject, Labels } from '@xinu/proto';
import { setMeta } from '../../bots/home-log.ts';
import type { Proposals } from '../../bots/proposals.ts';
import { putNotice } from '../../engine/health.ts';
import { meta } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { People, Person } from '../../memory/people.ts';
import { ownersRun } from '../../policy/owners-run.ts';
import type { Tx } from '../../store/index.ts';

/** The code of the line that says who somebody is from now on, with "Undo". */
export const PERSON_AUDIENCE = 'person_audience';
const KEY = 'person_audience_notice:';

/** What "Undo" goes by: who they are said to be, and what the owner had said before that. */
interface Kept {
  entityId: string;
  said: string;
  before: string | null;
}
export interface SaidAudienceParts {
  people: People;
  proposals: () => Pick<Proposals, 'open' | 'lapse'>;
  now: () => number;
}

/**
 * The owner has said who somebody is, in work that their own message began. It holds at once, with one line and "Undo", and
 * no card goes on asking for it. False in any other work: there it is what a bot suggests.
 */
export function sayAudience(
  t: Tx,
  o: SaidAudienceParts,
  w: { runId: string; person: Person; audience: string; labels: Labels },
): boolean {
  const at = ownersRun(t, w.runId);
  if (at === null) return false;
  const { person, audience, labels } = w;
  const { entityId } = o.people.says(t, person.entityId, audience);
  for (const p of o.proposals().open(t, 'audience'))
    if (isAbout(p.change, person)) o.proposals().lapse(t, p.id);
  const card = putNotice(t, {
    ...{ code: PERSON_AUDIENCE, actions: ['undo', 'ack'], threadId: at.threadId, runId: w.runId, labels },
    text: `Who ${person.name} is to you: ${audience.replaceAll(/[_-]+/g, ' ')}.`,
  });
  const before = person.audienceConfirmed ? person.audience : null;
  const kept: Kept = { entityId, said: audience, before };
  if (card !== null) setMeta(t, KEY + card, JSON.stringify(kept), o.now());
  return true;
}
function isAbout(change: Json, person: Person): boolean {
  const { entity, handle } = change as JsonObject;
  return entity === person.entityId || person.handles.some((h) => h.value === handle);
}

/** The tap on "Undo". What the owner has said since stays. */
export function takeBackAudience(t: Tx, people: People, card: CardRecord): void {
  const text = meta(t, KEY + card.id);
  if (text === null) throw new XinuError('unsupported', 'there is nothing to undo');
  const { entityId, said, before } = JSON.parse(text) as Kept;
  setMeta(t, KEY + card.id, null, 0);
  const now = people.get(t, { space: people.spaceOf(t, entityId) }, entityId);
  if (now?.audienceConfirmed === true && now.audience === said) people.says(t, now.entityId, before);
}

/** Of cards that are settled or gone. */
export function forgetAudienceNotices(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB '${KEY}*' AND NOT EXISTS (
       SELECT 1 FROM cards WHERE id = substr(meta.key, ${KEY.length + 1}) AND state = 'open')`,
  ).run();
}
