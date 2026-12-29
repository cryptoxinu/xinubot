import type { Reader } from '../engine/rows.ts';
import type { People } from '../memory/people.ts';
import { dayIn } from '../connectors/calendar/time.ts';
import { type Given, blockOf, whyOf } from './block.ts';
import { areasIn, asksWhy, chosen, wantedFor } from './choose.ts';
import { type Discreet, earlierOf } from './earlier.ts';
import { knownIn, peopleIn, rulesOf } from './known.ts';

export interface RunOf extends Discreet {
  runId: string;
  bot: string;
  space: string;
  /** The owner's own words. */
  words: string;
  now: number;
  zone: string;
  people: Pick<People, 'all' | 'get'> | null;
}
/**
 * What a run is told of how the owner decides. It stands before every answer, so it reads only what these words can need,
 * and of each kind of act the newest.
 */
export function givenTo(r: Reader, o: RunOf): Given {
  const { runId, bot, space, words, now, zone } = o;
  const { personOf, nameOf, whom, hasAny } = peopleIn(r, o.people, space, words);
  const dayOf = (at: number): string => dayIn(at, zone);
  const { isSensitive, staysWithOne } = o;
  const from = { space, now, nameOf, bot, isSensitive, staysWithOne };
  if (asksWhy(words)) {
    const rules = rulesOf(r, space);
    const still = { rules, earlierOf: (keys: string[]) => earlierOf(r, { ...from, rules, keys }) };
    return whyOf(r, runId, still, nameOf, dayOf);
  }
  const run = { wanted: wantedFor(words, hasAny), areas: areasIn(words), bot };
  const known = knownIn({ r, space, personOf, whom, now, zone }, run);
  const earlier = earlierOf(r, { ...from, rules: known, words });
  return blockOf({ space, items: chosen(words, known, nameOf), earlier }, nameOf, dayOf);
}
