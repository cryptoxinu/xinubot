import type { PerMillion } from '../models/facts.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import { STRENGTHS, type Strength } from '../models/vendor-list.ts';
import type { Ask } from './ask.ts';

/** One model of a sign-in, inside what the policy and the owner's list let Automatic take. */
export interface Candidate {
  ref: ModelRef;
  /** The company behind it. */
  vendor: string;
  strength: Strength;
  isPlan: boolean;
  /** Micro-dollars for a million tokens. Null for a plan, whose use costs nothing more. */
  price: PerMillion | null;
  /** Why no request would be sent there now, and until when. Null: one would. */
  out: Out | null;
  /**
   * A plan that may not take over from another one of its company, which is out: it may be the same account (R-148). It is
   * never asked, also when nobody else is left. It stands here so that the owner can be told why.
   */
  isBarred?: true;
}
export type Out = Pick<Skipped, 'why' | 'detail' | 'until'>;
export type WorkKind = 'talk' | 'part' | 'background' | 'write_out' | 'automation';
export interface Facts {
  kind: WorkKind;
  ask: Ask;
  /** Of a part of the work: what the bot that hands it on wishes. */
  wish?: Strength;
  /** Text from outside stands in the talk, or comes with this message. */
  isTainted: boolean;
  /** Who answered last in this talk, when, to work of which strength, and how many tokens it had to read. */
  last: { ref: ModelRef; vendor: string; strength: Strength; at: number; tokens: number } | null;
  /** The run that hands a part on: the most that it may ask for, and what it is answered with itself. */
  above?: { mayHave: Strength; strength: Strength; vendor: string; price: PerMillion | null };
  /** So much is spent today that only small models and plans are taken. */
  isCareful: boolean;
  /** The bot is to take a small model for small things, and looks closer at what the work is (R-736). */
  isEfficient?: boolean;
  /** What the run and the day have left; null when nothing limits them. */
  leftMicro: number | null;
  now: number;
}
/** Why it is this strength. The words for it are in `automatic-words.ts`. */
export type Cause =
  | 'background'
  | 'automation'
  | 'part'
  | 'write_out'
  | 'careful'
  | 'quick'
  | 'light'
  | 'hard'
  | 'routine'
  | 'code'
  | 'review'
  | 'stakes'
  | 'goes_on'
  | 'plain'
  | 'stays';
export interface Decision {
  /** Those that may be asked, in order. */
  chain: ModelRef[];
  strength: Strength;
  cause: Cause;
  /** It would have been a stronger one, but for the money of today or of this run. */
  money?: 'careful' | 'left';
  /** The one that is meant and cannot answer now. */
  instead?: { ref: ModelRef; out: Out };
  /** What the work itself asked for, whoever answers: a talk about hard work goes on as one. */
  work: Strength;
  /** The work wants a stronger model than the money of today allows: the owner can lift that for the day. */
  offersStrong: boolean;
}

const WARM_MS = 5 * 60_000;
const GOES_ON_MS = 30 * 60_000;
/** What a usual answer takes, where nobody has counted yet. */
export const USUAL = { input: 8_000, output: 600 };
/** A request may take this part of what is left. */
const SHARE = 1 / 3;
const MOST = 6;

const rank = (s: Strength): number => STRENGTHS.indexOf(s);
const down = (s: Strength): Strength => STRENGTHS[Math.max(0, rank(s) - 1)] ?? 'small';
export const weaker = (a: Strength, b: Strength): Strength => (rank(a) <= rank(b) ? a : b);
export const isAbove = (a: Strength, b: Strength): boolean => rank(a) > rank(b);
const costOf = (p: PerMillion | null, tokens: number, cached = false): number =>
  p === null ? 0 : (tokens * (cached ? p.cached : p.input) + USUAL.output * p.output) / 1_000_000;
export const isDearer = (a: PerMillion | null, b: PerMillion | null): boolean =>
  (a?.output ?? 0) > (b?.output ?? 0) || (a?.input ?? 0) > (b?.input ?? 0);
const sameRef = (a: ModelRef, b: ModelRef): boolean =>
  a.provider === b.provider && a.model === b.model && a.profile === b.profile;

/** What the work asks for, before anything holds it back. */
function wanted(f: Facts): { strength: Strength; cause: Cause } {
  if (f.kind === 'background') return { strength: 'small', cause: 'background' };
  if (f.kind === 'automation') return { strength: 'middle', cause: 'automation' };
  if (f.kind === 'part') return { strength: partOf(f), cause: 'part' };
  if (f.kind === 'write_out') return { strength: 'strong', cause: 'write_out' };
  const { task } = f.ask;
  // How they want it is for them to say. What the work is counts behind that.
  if (f.isEfficient === true && task !== undefined && (f.ask.size === 'plain' || f.ask.size === 'hard')) {
    if (task !== 'routine') return { strength: 'strong', cause: task };
    if (f.ask.size === 'plain') return { strength: 'small', cause: 'routine' };
  }
  switch (f.ask.size) {
    case 'careful':
      return { strength: 'top', cause: 'careful' };
    case 'quick':
      return { strength: 'small', cause: 'quick' };
    case 'light':
      return { strength: 'small', cause: 'light' };
    case 'hard':
      return { strength: 'strong', cause: 'hard' };
    case 'plain':
      return f.ask.isShort &&
        f.last !== null &&
        isAbove(f.last.strength, 'middle') &&
        f.now - f.last.at <= GOES_ON_MS
        ? { strength: 'strong', cause: 'goes_on' }
        : { strength: 'middle', cause: 'plain' };
  }
}
/** A wish of a bot, and never more than the run that hands the part on may have. */
function partOf(f: Facts): Strength {
  const asked = weaker(f.wish ?? 'middle', 'strong');
  return weaker(f.isTainted ? weaker(asked, 'middle') : asked, mostOf(f) ?? asked);
}
/** The strongest that a part of the work may have. Null: nothing above it says one. */
const mostOf = ({ kind, above, isTainted }: Facts): Strength | null => {
  if (kind !== 'part' || above === undefined) return null;
  return isTainted ? weaker(above.mayHave, above.strength) : above.mayHave;
};
/** Those of `all` that a part of the work may have. */
function forPart(f: Facts, all: readonly Candidate[]): readonly Candidate[] {
  const { above } = f;
  const most = mostOf(f);
  if (above === undefined || most === null) return all;
  // A plan has no price to compare with, so there the strength has to do.
  const fits = (c: Candidate): boolean =>
    above.price === null ? !isAbove(c.strength, above.strength) : !isDearer(c.price, above.price);
  const may = f.isTainted ? all.filter(fits) : all;
  const open = may.filter((c) => c.out === null);
  const home = open.filter((c) => c.vendor === above.vendor);
  // Text from outside stays with its company, also when nothing there is as small as it should be.
  const asked = f.isTainted && home.length > 0 ? home : open;
  const isWithin = (c: Candidate): boolean => !isAbove(c.strength, most);
  // A stronger one answers or stands in only where nothing else can.
  return asked.some(isWithin) ? may.filter(isWithin) : may;
}

/** The strengths to look for, in order: the one that is meant, then the next lower ones, then the next higher. */
const search = (s: Strength): Strength[] => [
  ...STRENGTHS.slice(0, rank(s) + 1).toReversed(),
  ...STRENGTHS.slice(rank(s) + 1),
];
/** Of one company the first that has this strength or the next to it; the order of `all` is the order of preference. */
const pick = (all: readonly Candidate[], strength: Strength): Candidate | undefined => {
  for (const s of search(strength)) {
    const found = all.find((c) => c.strength === s);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The companies in the order in which they are asked. */
function vendorsOf(f: Facts, all: readonly Candidate[], first: string | null): string[] {
  const usable = (v: string): boolean => all.some((c) => c.vendor === v && c.out === null);
  const talks = f.last !== null && usable(f.last.vendor) ? [f.last.vendor] : [];
  const of = f.above !== undefined && f.isTainted ? [f.above.vendor] : talks;
  const plans = all.filter((c) => c.isPlan && c.out === null).map((c) => c.vendor);
  const order = f.isTainted
    ? [...of, ...(first === null ? [] : [first]), ...plans, ...all.map((c) => c.vendor)]
    : [...(first === null ? [] : [first]), ...talks, ...plans, ...all.map((c) => c.vendor)];
  const named = [...new Set(order)].filter((v) => all.some((c) => c.vendor === v));
  const there = ableFirst(f, all, first, named);
  return [...there.filter(usable), ...there.filter((v) => !usable(v))];
}

/**
 * Hard work goes to a company that has a model for it, before one that has only smaller ones. What holds text from
 * outside stays where it is, and the company that the owner puts first stays first.
 */
function ableFirst(
  f: Facts,
  all: readonly Candidate[],
  first: string | null,
  vendors: readonly string[],
): readonly string[] {
  const { strength } = wanted(f);
  if (f.isEfficient !== true || f.isTainted || !isAbove(strength, 'middle')) return vendors;
  const isAble = (v: string): boolean =>
    v === first || all.some((c) => c.vendor === v && c.out === null && isAbove(c.strength, 'middle'));
  return [...vendors.filter(isAble), ...vendors.filter((v) => !isAble(v))];
}

/** The model for this strength, or one step down when it would take too much of what is left. */
function affordable(
  f: Facts,
  from: readonly Candidate[],
  strength: Strength,
): { chosen: Candidate; strength: Strength; isLess: boolean } | null {
  const chosen = pick(from, strength);
  if (chosen === undefined) return null;
  const isTooMuch =
    f.leftMicro !== null &&
    costOf(chosen.price, f.last?.tokens ?? USUAL.input) > f.leftMicro * SHARE &&
    isAbove(chosen.strength, 'small');
  const lower = isTooMuch ? pick(from, down(chosen.strength)) : undefined;
  return lower !== undefined && isAbove(chosen.strength, lower.strength)
    ? { chosen: lower, strength: lower.strength, isLess: true }
    : { chosen, strength, isLess: false };
}
/** Those of one company that can answer now, or all of it when none can. */
const askedOf = (all: readonly Candidate[], vendor: string | undefined): readonly Candidate[] => {
  const own = all.filter((c) => c.vendor === vendor);
  const open = own.filter((c) => c.out === null);
  return open.length > 0 ? open : own;
};

/**
 * Which models answer, in order, and why (R-563). It looks at nothing but what it is given, and asks no model. `given`
 * holds only what Automatic may take, the preferred of a strength first; `first`: the company that the owner puts first.
 */
export function decide(f: Facts, given: readonly Candidate[], first: string | null): Decision | null {
  const ask = wanted(f);
  // Not even as the last one: who asks the chain again later does not see the account that it stood behind.
  const all = given.filter((c) => c.isBarred !== true);
  const allowed = forPart(f, all);
  const cheap = f.isCareful
    ? forPart(
        f,
        all.filter((c) => c.isPlan || c.strength === 'small'),
      )
    : [];
  // With nothing small to be had the signed limits alone hold, or the bot would be silent long before them.
  const pool = cheap.length > 0 ? cheap : allowed;
  // What holds text from outside does not go to another company, but where its own cannot answer now.
  const [vendor, ...others] = vendorsOf(f, pool, first);
  if (vendor === undefined) return null;
  const own = pool.filter((c) => c.vendor === vendor);
  const from = askedOf(pool, vendor);
  const found = affordable(f, from, ask.strength);
  if (found === null) return null;
  let { chosen } = found;
  let { cause } = ask;
  let money: Decision['money'] = found.isLess ? 'left' : undefined;
  if (pool !== allowed) {
    // Who would have answered but for the amount of the day; that can be another company.
    const [free] = vendorsOf(f, allowed, first);
    const other = affordable(f, askedOf(allowed, free), ask.strength)?.chosen;
    if (other?.out === null && isAbove(other.strength, chosen.strength)) money = 'careful';
  }
  const warm = staysWarm(f, from, chosen, f.last?.tokens ?? USUAL.input);
  if (warm !== null && money === undefined) {
    chosen = warm;
    cause = 'stays';
  }

  const meant = pick(own, found.strength);
  const isOut = meant !== undefined && meant.out !== null && !sameRef(meant.ref, chosen.ref);
  const gone = isOut ? meant : vendorOut(f, pool, first, vendor);
  return {
    chain: chainOf(f, { chosen, own: from, others, pool, strength: chosen.strength }),
    ...{ strength: chosen.strength, cause },
    ...(money === undefined ? {} : { money }),
    ...(gone?.out == null ? {} : { instead: { ref: gone.ref, out: gone.out } }),
    work: ask.strength,
    offersStrong: money === 'careful' && f.kind === 'talk' && isAbove(ask.strength, 'middle'),
  };
}

/** The one of the company that would have been asked, when that is another one and cannot answer now. */
function vendorOut(
  f: Facts,
  pool: readonly Candidate[],
  first: string | null,
  taken: string,
): Candidate | null {
  const before = f.above?.vendor ?? f.last?.vendor ?? null;
  const wants = f.isTainted ? (before ?? first) : (first ?? before);
  if (wants === null || wants === taken) return null;
  const own = pool.filter((c) => c.vendor === wants);
  return own.some((c) => c.out === null) ? null : (pick(own, wanted(f).strength) ?? null);
}

/** The model of a moment ago, when going down to a smaller one would cost more, as that has to read all of it afresh. */
function staysWarm(f: Facts, open: readonly Candidate[], next: Candidate, tokens: number): Candidate | null {
  const { last } = f;
  if (last === null || f.kind !== 'talk' || f.now - last.at > WARM_MS) return null;
  const there = open.find((c) => sameRef(c.ref, last.ref));
  if (there === undefined || there.out !== null || !isAbove(there.strength, next.strength)) return null;
  return costOf(there.price, tokens, true) <= costOf(next.price, tokens) ? there : null;
}

function chainOf(
  f: Facts,
  o: {
    chosen: Candidate;
    own: readonly Candidate[];
    others: readonly string[];
    pool: readonly Candidate[];
    strength: Strength;
  },
): ModelRef[] {
  const { chosen, own } = o;
  // Nobody stands in for the model that writes to other people (rule 4 of L40).
  if (f.kind === 'write_out') return [chosen.ref];
  const near = search(o.strength).flatMap((s) => own.filter((c) => c.strength === s && c !== chosen));
  const beside = near.filter((c) =>
    f.isTainted ? !isDearer(c.price, chosen.price) : !isAbove(c.strength, 'strong'),
  );
  if (f.isTainted) return [chosen, ...beside].slice(0, MOST).map((c) => c.ref);
  // One of each other company, so that an outage of the first is no end.
  const elsewhere = o.others.flatMap((v) => {
    const found = pick(
      o.pool.filter((c) => c.vendor === v && c.out === null),
      o.strength,
    );
    return found === undefined || found.strength === 'top' ? [] : [found];
  });
  return [chosen, ...beside.slice(0, MOST - 1 - Math.min(2, elsewhere.length)), ...elsewhere]
    .slice(0, MOST)
    .map((c) => c.ref);
}
