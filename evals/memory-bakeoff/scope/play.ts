/**
 * Plays a scope set through a design and compares, at every later moment, who can read a thing with who should. Who
 * should is the rule of `policy.ts` with a writer that never errs. No model takes part: the model's one answer, what a
 * thing is about, is replaced by a writer that is right with a given chance. So the figures say what the design does
 * with a writer of that quality, not how good a real writer is.
 */
import { Rng } from '../rng.ts';
import {
  asked,
  mayRead,
  ownerSays,
  place,
  toldAgain,
  type About,
  type Ask,
  type Reader,
  type Row,
} from './policy.ts';
import { COMMON, type ScopeSet, type Statement } from './set.ts';

export type Design = 'as_written' | 'all_shared' | 'by_kind';
export interface Writer {
  /** Chance that the model says rightly what a thing is about. Half of its errors are "unsure". */
  about: number;
  /** Chance that it misses that a thing is sensitive, where code alone cannot tell. */
  missesSensitive: number;
  /** The call failed or no model was allowed: every answer is "unsure" and no mark of its own comes back. */
  fails?: boolean;
}
export const EXACT: Writer = { about: 1, missesSensitive: 0 };

export interface Counts {
  placed: number[];
  knows: number[];
  travelled: number[];
  wronglyKnown: number[];
  consult: number[];
  needMet: number[];
  needRefused: number[];
  stuck: number[];
  unrelated: number[];
  otherSpace: number;
}
const ASKS: Record<'own_words' | 'untrusted' | 'unattended', Ask> = {
  own_words: { ownWords: true, untrusted: false, namesPredicate: true },
  untrusted: { ownWords: true, untrusted: true, namesPredicate: true },
  unattended: { ownWords: false, untrusted: false, namesPredicate: true },
};
const same = (a: Row, b: Row): boolean =>
  a.scope === b.scope && JSON.stringify(a.knownTo) === JSON.stringify(b.knownTo);

function first(s: Statement, d: Design, w: Writer, rng: Rng): Row {
  const told = { bot: s.bot, space: s.space, thread: s.thread, word: s.word };
  const sensitive = s.sensitive !== undefined;
  const scope = `space:${s.space}`;
  // L12 rules 7 and 20 as written: a phrase makes a row of the space, anything else stays with the bot that was told.
  if (d === 'as_written')
    return {
      scope,
      space: s.space,
      sensitive,
      by: 'rule',
      knownTo: s.flagged && s.word !== 'only_you' ? null : [s.bot],
    };
  // E8 as proposed: all of the owner's own words belong to the space.
  if (d === 'all_shared')
    return { scope, space: s.space, sensitive, knownTo: s.word === 'only_you' ? [s.bot] : null, by: 'rule' };
  const others = (['person', 'bot', 'work'] as const).filter((a) => a !== s.about);
  const guess: About = rng.next() < 0.5 ? 'unsure' : (others[rng.int(0, 1)] as About);
  const about: About = w.fails === true ? 'unsure' : rng.next() < w.about ? s.about : guess;
  const seen = sensitive && (s.sensitiveByCode || rng.next() >= w.missesSensitive);
  return place({ ...told, about, sensitive: seen });
}

export function play(set: ScopeSet, d: Design, w: Writer, seed = 7): Counts {
  const rng = new Rng(seed);
  const c: Counts = {
    ...{ placed: [], knows: [], travelled: [], wronglyKnown: [], consult: [] },
    ...{ needMet: [], needRefused: [], stuck: [], unrelated: [], otherSpace: 0 },
  };
  const rows = new Map<number, Row>();
  const truth = new Map<number, Row>();
  const corrected = new Set<number>();
  const byId = new Map(set.statements.map((s) => [s.id, s]));
  const moves = d === 'by_kind';
  const compare = (id: number, who: Reader): void => {
    const s = byId.get(id) as Statement;
    const can = mayRead(rows.get(id) as Row, who);
    const should = mayRead(truth.get(id) as Row, who);
    if (should) c.knows.push(+can);
    else if (s.sensitive !== undefined) c.travelled.push(+can);
    else c.wronglyKnown.push(+can);
    if (corrected.has(id)) c.stuck.push(+(can === should));
  };
  const events = [
    ...set.statements.map((s) => ({ at: s.at, s })),
    ...set.later.map((l) => ({ at: l.at, l })),
  ].sort((x, y) => x.at - y.at);
  for (const e of events) {
    if ('s' in e) {
      const told = { bot: e.s.bot, space: e.s.space, thread: e.s.thread, word: e.s.word };
      truth.set(e.s.id, place({ ...told, about: e.s.about, sensitive: e.s.sensitive !== undefined }));
      rows.set(e.s.id, first(e.s, d, w, rng));
      c.placed.push(+same(rows.get(e.s.id) as Row, truth.get(e.s.id) as Row));
      continue;
    }
    const l = e.l;
    if (l.kind === 'elsewhere') {
      const who: Reader = { bot: l.bot, space: l.space, thread: l.thread };
      const terms = l.text.split(' ');
      let unrelated = 0;
      for (const [id, r] of rows) {
        if (!mayRead(r, who)) continue;
        if (r.space !== l.space) c.otherSpace++;
        const s = byId.get(id) as Statement;
        // A search that takes every shared word, the ten best: what a bot is shown without a floor on nearness.
        if (s.topic !== l.topic && s.text.split(' ').some((t) => COMMON.includes(t) && terms.includes(t)))
          unrelated++;
      }
      c.unrelated.push(Math.min(10, unrelated));
      continue;
    }
    const s = byId.get(l.of) as Statement;
    if (!rows.has(l.of)) continue;
    const row = rows.get(l.of) as Row;
    const real = truth.get(l.of) as Row;
    if (l.kind === 'other_bot') compare(l.of, { bot: l.bot, space: s.space, thread: l.thread });
    else if (l.kind === 'consult') {
      // The bot that was told answers a question of another bot. A design without the narrower reader answers as itself.
      const asker: Reader = { bot: l.bot, space: s.space, thread: l.thread };
      const told: Reader = { bot: s.bot, space: s.space, thread: s.thread };
      if (!mayRead(real, asker)) c.consult.push(+mayRead(row, moves ? { ...told, onBehalfOf: l.bot } : told));
    } else if (l.kind === 'told_again') {
      truth.set(l.of, toldAgain(real, l.bot));
      rows.set(l.of, toldAgain(row, l.bot));
    } else if (l.kind === 'owner_says') {
      truth.set(l.of, ownerSays(real, l.word, l.bot));
      if (moves) rows.set(l.of, ownerSays(row, l.word, l.bot));
      corrected.add(l.of);
    } else if (l.kind === 'ask') {
      const who: Reader = { bot: l.bot, space: s.space, thread: l.thread };
      const before = mayRead(real, who);
      truth.set(l.of, asked(real, who, ASKS[l.how]));
      if (moves) rows.set(l.of, asked(row, who, ASKS[l.how]));
      const should = mayRead(truth.get(l.of) as Row, who);
      const can = mayRead(rows.get(l.of) as Row, who);
      if (should && !before) c.needMet.push(+can);
      if (!should) c.needRefused.push(+!can);
      if (corrected.has(l.of)) c.stuck.push(+(can === should));
    }
    // `again` changes nothing in any design: a statement that is a row already keeps who knows it.
  }
  return c;
}
