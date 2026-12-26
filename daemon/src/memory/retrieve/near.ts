import { plain } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import type { Hit } from './vectors.ts';
import { SELF } from './whose.ts';

/** A row found by nearness alone has to be this much nearer than the tenth. Among many rows something is always near by chance. */
const STANDS_OUT = 0.1;
const PEERS = 10;
/** Of the nearest facts so many are compared, and so many may stand out and have a place before the rest. */
export const BY_FACTS = 60;
export const FACTS_FIRST = 2;
/** Of the kind of thing that is asked for, so many of the owner's own come before what is known of other people. */
const OWN_FIRST = 2;

/** The nearest facts among facts, one of each that says the same, and those that no crowd lies about. */
export interface NearFacts {
  hits: readonly Hit[];
  lone: readonly number[];
}
export const NO_FACTS: NearFacts = { hits: [], lone: [] };
export const isFact = (code: number): boolean => code % 2 === 0;

interface Said {
  /** The same for two facts that say the same of two people. */
  what: string;
  /** Told as the owner's: "does our books", or of the owner. */
  own: boolean;
}
function saidBy(r: Reader, codes: readonly number[]): Map<number, Said> {
  const rows = r
    .prepare(
      `SELECT f.n * 2 AS code, f.subject, f.predicate, f.value FROM json_each($codes) j
       JOIN facts f ON f.n = j.value >> 1 WHERE j.value & 1 = 0`,
    )
    .all({ codes: JSON.stringify(codes) });
  return new Map(
    rows.map((f) => {
      const [subject, predicate, value] = [f['subject'], f['predicate'], f['value']].map(String) as [
        string,
        string,
        string,
      ];
      const what = `${predicate.split('/')[0] ?? ''} ${plain(value)}`;
      return [Number(f['code']), { what, own: subject === 'owner' || SELF.test(value) }];
    }),
  );
}
/** The first of each that say the same: ten people with one trade would else take every place of a list. */
function oneOfEach(codes: readonly number[], said: ReadonlyMap<number, Said>): number[] {
  const seen = new Set<string>();
  return codes.filter((code) => {
    const what = said.get(code)?.what;
    if (what === undefined || seen.has(what)) return false;
    seen.add(what);
    return true;
  });
}

/** `near`: the nearest facts, at most `BY_FACTS`. */
export function nearFacts(r: Reader, near: readonly Hit[]): NearFacts {
  const said = saidBy(
    r,
    near.map((h) => h.code),
  );
  const each = new Set(
    oneOfEach(
      near.map((h) => h.code),
      said,
    ),
  );
  const hits = near.filter((h) => each.has(h.code));
  const held = new Map<string, number>();
  for (const { what } of said.values()) held.set(what, (held.get(what) ?? 0) + 1);
  // When the whole list holds fewer than ten different ones, the crowd goes on beyond it.
  const tenth = hits[PEERS - 1]?.score ?? (near.length < BY_FACTS ? 0 : (near.at(-1)?.score ?? 0));
  const lone = hits
    .slice(0, FACTS_FIRST)
    .filter((h) => h.score - tenth >= STANDS_OUT && held.get(said.get(h.code)?.what ?? '') === 1);
  return { hits, lone: lone.map((h) => h.code) };
}

/** Facts of one kind in the order of their nearness: who asks for "the accountant" means their own before anybody else's. */
export function ownFirst(r: Reader, codes: readonly number[], most: number): number[] {
  const said = saidBy(r, codes);
  const each = oneOfEach(codes, said);
  const own = each.filter((code) => said.get(code)?.own === true).slice(0, OWN_FIRST);
  return [...own, ...each.filter((code) => !own.includes(code))].slice(0, most);
}

/** The nearest of all, when no crowd lies about as near. */
export const standingOut = ([first, ...others]: readonly Hit[]): number | null =>
  first !== undefined && first.score - (others[PEERS - 2]?.score ?? 0) >= STANDS_OUT ? first.code : null;

/** Whether the texts among these lie so close together that none of them says more than the tenth. */
export function isCrowdOfTexts(near: readonly Hit[]): boolean {
  const texts = near.filter((h) => !isFact(h.code));
  return texts.length >= PEERS && standingOut(texts) === null;
}
