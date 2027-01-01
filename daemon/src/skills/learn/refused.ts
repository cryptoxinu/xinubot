import type { Reader } from '../../engine/rows.ts';
import { type Match, digests, putTombstone } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import { type Finding, type Place, WINDOW_MS, aboutDigests } from './collect.ts';
import { correctionsOf, isAlike } from './corrections.ts';

/** So long a "No" holds (rules 22 and 35). */
export const REFUSED_MS = 90 * 86_400_000;
const PROPOSED = 'skill_proposal';
const OFFERED = 'learn_offer';

/** What was refused belongs to the bot and the space whose cases it had: the same key elsewhere is another finding. */
const placed = (digest: (text: string) => string, { bot, space }: Place, key: string): string =>
  digest(`${bot}\n${space}\n${key}`);

interface Refused {
  keys: ReadonlySet<string>;
  refs: ReadonlySet<string>;
  about: readonly ReadonlySet<string>[];
}
/** What a proposal rests on, as digests. */
export interface Pattern {
  keys: string[];
  about: string[][];
}
/**
 * Read when the change is proposed and kept with it: a no may come weeks later, when the week's findings are others and
 * the cases are too old to be found.
 */
export function patternOf(r: Reader, at: Place, evidence: readonly string[], now: number): Pattern {
  const digest = digests(r);
  const cited = new Set(evidence);
  const isMessage = (id: string): boolean => id.startsWith('msg_');
  const hasMessages = evidence.some(isMessage);
  const found = r
    .prepare('SELECT key, refs FROM learn_findings WHERE bot = ? AND space = ?')
    .all([at.bot, at.space])
    .map((f) => ({ key: String(f['key']), refs: JSON.parse(String(f['refs'])) as string[] }))
    .filter(({ refs }) => {
      const mine = refs.filter((id) => cited.has(id));
      // Two matters can have their runs in common. What was corrected tells them apart.
      return mine.length > 1 && (!hasMessages || !refs.some(isMessage) || mine.some(isMessage));
    });
  // One who names the runs alone means what was corrected in them.
  const messages = new Set(hasMessages ? evidence : found.flatMap(({ refs }) => refs));
  const about = correctionsOf(r, at.bot, at.space, now - WINDOW_MS)
    .filter((c) => messages.has(c.messageId) && c.about.size > 0)
    .map((c) => aboutDigests(digest, at, c));
  return { keys: found.map(({ key }) => placed(digest, at, key)), about };
}

/** What the owner did not want in the last 90 days, as digests. */
export function refusedOnes(r: Reader, now: number): Refused {
  const rows = r
    .prepare("SELECT match FROM tombstones WHERE kind = ? AND mode = 'suppress' AND created_at > ?")
    .all([PROPOSED, now - REFUSED_MS])
    .map((x) => JSON.parse(String(x['match'])) as Match);
  return {
    keys: new Set(rows.flatMap((m) => m.keyDigests)),
    refs: new Set(rows.flatMap((m) => m.valueDigests)),
    about: rows.flatMap((m) => (m.about ?? []).map((words) => new Set(words))),
  };
}
/** The same finding with one more case is still the same one, and so are new corrections of the same thing. */
export function isRefused(
  r: Reader,
  at: Place,
  f: Pick<Finding, 'key' | 'refs' | 'about'>,
  { keys, refs, about }: Refused,
): boolean {
  const digest = digests(r);
  if (keys.has(placed(digest, at, f.key))) return true;
  const isKnown = (words: ReadonlySet<string>): boolean => about.some((a) => isAlike(a, words));
  const all = f.refs.map((id, i) => ({ id, words: new Set(f.about?.[i]) }));
  // What was corrected decides, and not the runs that it was in, whichever kind of finding names them.
  const said = all.filter(({ words }) => words.size > 0);
  const cases = said.length > 0 ? said : all;
  const known = cases.filter(({ id, words }) => refs.has(digest(id)) || isKnown(words)).length;
  return known > 0 && known * 2 >= cases.length;
}

/**
 * The owner said no to a change that a bot proposed. The ids of its cases stand there as digests: as ids they would
 * hide those messages from every search.
 */
export function refuseProposal(
  t: Tx,
  o: { id: string; evidence: readonly string[]; pattern: Pattern; at: number },
): void {
  const digest = digests(t);
  putTombstone(t, {
    ...{ id: o.id, kind: PROPOSED, reason: '', mode: 'suppress', at: o.at },
    match: {
      refs: [],
      keyDigests: o.pattern.keys,
      valueDigests: [...new Set(o.evidence)].map(digest),
      about: o.pattern.about,
    },
  });
}

const offerKey = (r: Reader, bot: string): string => digests(r)(`learn\n${bot}`);
export function refuseOffer(t: Tx, o: { id: string; bot: string; at: number }): void {
  putTombstone(t, {
    ...{ id: o.id, kind: OFFERED, reason: '', mode: 'suppress', at: o.at },
    match: { refs: [], keyDigests: [offerKey(t, o.bot)], valueDigests: [] },
  });
}
export const isOfferRefused = (r: Reader, bot: string, now: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM tombstones t WHERE t.kind = ? AND t.created_at > ? AND EXISTS (
         SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?) LIMIT 1`,
    )
    .get([OFFERED, now - REFUSED_MS, offerKey(r, bot)]) !== undefined;
