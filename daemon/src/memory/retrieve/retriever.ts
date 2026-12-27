import type { Labels, Origin } from '@xinu/proto';
import { ownerZone } from '../../engine/zone.ts';
import type { Clock } from '../../ports.ts';
import type { Row } from '../../store/driver.ts';
import type { Store } from '../../store/index.ts';
import { type Range, dayIn, endOf, startOf } from '../dates.ts';
import { CURRENT, NONE_VALUE, factOf } from '../ledger.ts';
import { bears } from '../pass/evidence.ts';
import { predicateOf } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Embedder, Fact, Reader, RecallItem, RecallQuery, Retriever } from '../types.ts';
import { OLD_CHAT } from '../old-chats.ts';
import { fitting, labelled } from './block.ts';
import { careWords, caredFor } from './care.ts';
import {
  BY_FACTS,
  FACTS_FIRST,
  NO_FACTS,
  type NearFacts,
  isCrowdOfTexts,
  isFact,
  nearFacts,
  ownFirst,
  standingOut,
} from './near.ts';
import {
  type Question,
  Visible,
  namesIn,
  numbersIn,
  ofKinds,
  questionOf,
  quoted,
  searches,
} from './question.ts';
import { Stems } from './stems.ts';
import { marked } from './unsettled.ts';
import { type Hit, type ShortVectors, isVector } from './vectors.ts';
import { KEPT, type Reach, codeOf, earlierMatch, statements, valuesOf } from './where.ts';
import { SELF, isAskedOfOwner, speaksOfOwner } from './whose.ts';

/**
 * Contracts, section 11. `toolMs`: a bot that searches by itself waits longer for the vector than a turn does. It looks a
 * second time because the first look may have missed something, and on a busy Mac that was for want of the vector.
 */
export const LIMITS = { items: 10, kept: 5, tokens: 900, vectorsMs: 120, toolMs: 1_000, ms: 150 } as const;
const BY_WORDS = 60;
const BY_VECTORS = 100;
/** How near a row has to be that no word of the question found (`recall.floor`). */
const FLOOR = 0.4;
/**
 * The same for the first three when the owner asks or wants something of what is theirs: "who can check this contract for me?" shares no
 * word with "our lawyer", and the row is among the nearest all the same. A wrong one costs a line.
 */
const OWN_FLOOR = 0.3;
const OWN_MOST = 3;
/** And for the nearest of any other question, "where is the ship moored?", when it stands out among the others. */
const ASKED_FLOOR = 0.3;
/**
 * Among so many rows some texts are near by chance. Of a crowd of them that are all about as near, and that no word of the
 * message found, a turn is given three.
 */
const MANY = 1_000;
const TEXTS_OF_A_CROWD = 3;
/** Who asks for "the accountant" gets the nearest of what people do, for no vector knows that they "do our books". */
const MEANT_MOST = 5;
const OF_A_KIND = 1_000;
const NONE: ReadonlySet<number> = new Set();
/** A row that only words found, and no name, has to be at least so near when its vector is there. */
const WORD_FLOOR = 0.25;
const RANK = 60;
const YEAR = 365 * 86_400_000;
/** What a row is worth by where it comes from: down to 0.92 of its score. */
const TRUST: Readonly<Record<Origin, number>> = {
  owner: 1,
  system: 1,
  imported: 0.98,
  agent: 0.96,
  untrusted: 0.92,
};
const MOST_DOCUMENTS = 2;
const MOST_OLD_CHATS = 4;

export interface Found {
  items: RecallItem[];
  by: 'hybrid' | 'words';
  /** Rows of another bot that the owner has just asked this one for (rule 34). */
  asked: string[];
}
type Asking = Pick<RecallQuery, 'ctx' | 'onBehalfOf' | 'ownWords'>;
interface Candidate {
  code: number;
  item: RecallItem;
  /** The bot may read it as it is. */
  knows: boolean;
}

interface Parts {
  store: () => Store;
  clock: Clock;
  embedder: () => Embedder;
  vectors: ShortVectors;
  /** What a bot is called. */
  nameOf: (bot: string) => string;
  /** Told of each question that wanted a vector while there were some, whether it came in time. */
  timed?: (cameInTime: boolean) => void;
}

/** Recall by words and by vectors. The words never wait: when no vector of the question comes in time, they are all. */
export class HybridRetriever implements Retriever {
  readonly #p: Parts;
  readonly stems = new Stems();
  /** That a common word alone says nothing (R-303); a gate measures recall without that rule. */
  rareWords = true;

  constructor(p: Parts) {
    this.#p = p;
  }

  async search(q: RecallQuery): Promise<RecallItem[]> {
    return (await this.find(q)).items;
  }

  /** `beside`: what the asker waits for as well. It is over before the search, and takes no time of its own. */
  async find(q: RecallQuery, rounds?: Reach['rounds'], beside?: Promise<unknown>): Promise<Found> {
    const [vector] = await Promise.all([this.#vectorOf(q), beside]);
    return this.#p.store().readTx((r) => this.#find(r, q, vector, rounds));
  }

  /** These facts, of those that the bot may read now. */
  factsOf(r: Reader, q: Asking, ids: readonly string[]): RecallItem[] {
    return this.itemsOf(r, q, ids).filter((i) => i.subject !== undefined);
  }
  /** Of these refs, as a search gave them, what the bot may read now. */
  itemsOf(r: Reader, q: Asking, refs: readonly string[]): RecallItem[] {
    if (refs.length === 0) return [];
    const codes = r
      .prepare(
        `SELECT f.n * 2 AS code FROM json_each($refs) j JOIN facts f ON f.id = j.value
         UNION SELECT c.n * 2 + 1 FROM json_each($refs) j JOIN chunks c ON c.id = j.value
         UNION SELECT c.n * 2 + 1 FROM json_each($refs) j JOIN chunks c ON c.kind = 'round' AND c.path = j.value`,
      )
      .all({ refs: JSON.stringify(refs) })
      .map(codeOf);
    const { ctx, onBehalfOf } = q;
    const reach: Reach = {
      ...{ ctx, auto: false, named: [], need: [], withheld: ctx.withheld() },
      rounds: { threads: [ctx.threadId], before: Number.MAX_SAFE_INTEGER },
      ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
    };
    return marked(
      r,
      q,
      this.#read(r, reach, codes).map((c) => c.item),
    );
  }

  /** The vector of a question, or null when it does not come in its time. */
  async #vectorOf({ text, purpose }: RecallQuery): Promise<Int8Array | null> {
    const { vectors, clock } = this.#p;
    if (!vectors.ready || text.trim() === '') return null;
    const stop = new AbortController();
    const from = clock.elapsed();
    let timer: { cancel(): void } | undefined;
    const late = new Promise<null>((done) => {
      timer = clock.setTimer(purpose === 'auto' ? LIMITS.vectorsMs : LIMITS.toolMs, () => done(null));
    });
    const asked = Promise.resolve()
      .then(() => this.#p.embedder().embed([text], stop.signal))
      .then(([v]) => (isVector(v) ? v : null))
      .catch(() => null);
    try {
      const vector = await Promise.race([asked, late]);
      this.#p.timed?.(vector !== null && clock.elapsed() - from <= LIMITS.vectorsMs);
      return vector;
    } finally {
      timer?.cancel();
      stop.abort();
    }
  }

  #find(r: Reader, q: RecallQuery, vector: Int8Array | null, rounds?: Reach['rounds']): Found {
    const zone = ownerZone(r);
    const today = dayIn(this.#p.clock.now(), zone);
    const auto = q.purpose === 'auto';
    const { space, threadId } = q.ctx;
    const sensitive = r
      .prepare("SELECT DISTINCT predicate FROM facts WHERE sensitivity = 'sensitive' AND space = ?")
      .all([space])
      .map((f) => String(f['predicate']));
    const own = [...new Set(sensitive.filter((p) => predicateOf(p) === undefined))];
    const named = (text: string): string[] => {
      const predicates = [...this.stems.predicates(text, own), ...(WHERE.test(text) ? ['place'] : [])];
      return sensitive.filter((p) => predicates.includes(p) || predicates.includes(p.split('/')[0] ?? ''));
    };
    const reach: Reach = {
      ...{ ctx: q.ctx, auto, named: named(q.text) },
      // The block of a turn has no document.
      withheld: auto ? [] : q.ctx.withheld(),
      need: auto && q.ownWords !== undefined ? named(q.ownWords.text) : [],
      ...(q.onBehalfOf === undefined ? {} : { onBehalfOf: q.onBehalfOf }),
      ...(q.kinds === undefined ? {} : { kinds: q.kinds }),
      ...(q.asOf === undefined ? {} : { asOf: q.asOf }),
      ...(q.past === true && !auto ? { past: true as const } : {}),
      rounds: rounds ?? { threads: [threadId], before: sessionStart(r, threadId) },
    };
    const mine = this.#rows(r, reach);
    const question = questionOf(r, this.stems, {
      ...{ text: q.text, space, today, more: own, seen: new Visible(mine.codes, mine.documents) },
      ...(q.previous === undefined ? {} : { previous: q.previous }),
      asks: ASKS.test(q.text),
      own: asksOfOwner(q.text) || (SELF.test(q.text) && WANTS.test(q.text)),
    });
    const search = (over: Reach): { ranked: Candidate[]; kept: Candidate[] } => {
      const near =
        vector === null
          ? null
          : this.#near(r, over === reach ? mine : this.#rows(r, over), vector, keepsPlaces);
      const facts = near?.facts ?? NO_FACTS;
      const lone = new Set(question.asks ? [standingOut(near?.all ?? []), ...facts.lone] : []);
      // What was told in a month is asked for as it is.
      const many = over === reach && mine.codes.length > MANY;
      const kept = { hits: near?.kept ?? [], facts: [], lone, many };
      const all = { hits: near?.all ?? [], facts: facts.hits, lone, many };
      return {
        ranked: this.#ranked(r, question, over, all, vector),
        kept: keepsPlaces ? this.#ranked(r, question, { ...over, kinds: KEPT }, kept, vector) : [],
      };
    };
    const keepsPlaces = auto && q.kinds === undefined;
    const inside = question.range === null ? null : search(within(reach, question.range, zone));
    const isInside = inside !== null && inside.ranked.length > 0;
    const { ranked: found, kept: all } = isInside ? inside : search(reach);
    // "Which day in October did we marry?": the month may be in the answer, and what was told in October is something else.
    const beside =
      isInside && question.asks && vector !== null
        ? this.#nearestFacts(r, mine, vector)
            .hits.slice(0, FACTS_FIRST)
            .flatMap((h) => (h.score >= FLOOR ? [h.code] : []))
        : [];
    const ranked = [
      ...found.slice(0, FACTS_FIRST),
      ...inOrder(this.#read(r, reach, beside), beside),
      ...found.slice(FACTS_FIRST),
    ];
    const kept = all.slice(0, LIMITS.kept);
    const first = q.asOf === undefined ? this.#asked(r, q, question, reach) : [];

    const care = auto && q.kinds === undefined ? this.#care(r, q, reach, sensitive) : [];

    const context = { r, q, reach, named };
    const chosen = this.#settled(context, [...care, ...kept, ...first, ...ranked], care.length + kept.length);
    const asked = chosen.filter((c) => !c.knows);
    const untrusted = q.ownWords?.untrusted === true;
    const given = chosen.map((c) => (c.knows || !untrusted ? c.item : held(c.item, this.#p.nameOf)));
    const items = fitting(q.asOf === undefined ? marked(r, q, given) : given, {
      ...{ limit: q.limit, maxTokens: q.maxTokens, zone },
    });
    const shown = new Set(items.map((i) => i.ref));
    return {
      ...{ items, by: vector === null ? ('words' as const) : ('hybrid' as const) },
      asked: untrusted ? [] : asked.map((c) => c.item.ref).filter((ref) => shown.has(ref)),
    };
  }

  /** Rules 14 to 16 over the rows in reach. */
  #ranked(
    r: Reader,
    question: Question,
    reach: Reach,
    { hits: near, facts, lone, many }: Near,
    vector: Int8Array | null,
  ): Candidate[] {
    const { match } = statements(reach);
    const values = valuesOf(reach);
    const words = new Set<number>();
    const cosines = new Map([...near, ...facts].map((h) => [h.code, h.score]));
    for (const { match: search, loose } of searches(question, this.rareWords)) {
      if (words.size >= BY_WORDS) break;
      const found = r
        .prepare(match)
        .all(values(match, { match: search, limit: BY_WORDS }))
        .map(codeOf);
      const far = loose && vector !== null ? this.#p.vectors.far(r, vector, found, WORD_FLOOR) : NONE;
      for (const code of found) if (!far.has(code)) words.add(code);
    }
    // Only a search about the past may match common words in old chats. Require all the terms together.
    if (reach.past === true && words.size === 0 && question.terms.length >= 2) {
      const sql = earlierMatch(reach);
      const terms = question.terms.map(quoted).join(' AND ');
      const rows = r.prepare(sql).all(values(sql, { match: terms, limit: BY_WORDS }));
      for (const row of rows) words.add(codeOf(row));
    }
    const meant = this.#meant(r, question, match, values, vector);
    const byWords = [...words].slice(0, BY_WORDS);
    for (const code of meant) words.add(code);
    const score = new Map<number, number>();
    // Of a memory of years most rows are texts. The facts have a list of their own, or the nearest of them were in none.
    for (const list of [byWords, near.map((h) => h.code), facts.map((h) => h.code), meant])
      for (const [n, code] of list.entries()) score.set(code, (score.get(code) ?? 0) + 1 / (RANK + n + 1));
    const now = this.#p.clock.now();
    const nearest = question.own ? [...near.slice(0, OWN_MOST), ...facts.slice(0, OWN_MOST)] : [];
    const close = new Set(nearest.map((h) => h.code));
    const floorOf = (code: number): number => {
      if (close.has(code)) return OWN_FLOOR;
      return lone.has(code) ? ASKED_FLOOR : FLOOR;
    };
    const isNear = (code: number): boolean => (cosines.get(code) ?? 0) >= floorOf(code);
    // Not for a bot that looks for more by itself.
    const isCrowd = reach.auto && many && isCrowdOfTexts(near);
    let texts = 0;
    const all = this.#read(r, reach, [...score.keys()])
      .filter((c) => words.has(c.code) || isNear(c.code))
      .map((c) => {
        const { item } = c;
        const age = Math.max(0, now - item.validFrom);
        const trust = Math.min(TRUST[item.origin], item.unsure === true ? TRUST.untrusted : 1);
        const s = (score.get(c.code) ?? 0) * (1 + 0.1 * 0.5 ** (age / YEAR)) * trust;
        return { ...c, item: { ...item, score: s } };
      })
      .sort(better)
      .filter((c) => !isCrowd || isFact(c.code) || words.has(c.code) || ++texts <= TEXTS_OF_A_CROWD);
    // The nearest facts and the nearest of the kind that is meant are not pushed out by texts that hold more of the words.
    const first = [...facts.slice(0, FACTS_FIRST).map((h) => h.code), ...meant.slice(0, 1)];
    return [...inOrder(all, first), ...all.filter((c) => !first.includes(c.code))];
  }
  /** Of the kinds of facts that the message means without a word for them, the nearest few, the owner's own first. */
  #meant(
    r: Reader,
    question: Question,
    match: string,
    values: ReturnType<typeof valuesOf>,
    vector: Int8Array | null,
  ): number[] {
    if (question.meant.length === 0) return [];
    const all = r
      .prepare(match)
      .all(values(match, { match: ofKinds(question.meant), limit: OF_A_KIND }))
      .map(codeOf);
    const nearest = vector === null ? all : this.#p.vectors.closest(r, vector, all, all.length);
    return ownFirst(r, nearest, MEANT_MOST);
  }
  /** The nearest of all that may be read, of the facts, and of those that have places of their own. */
  #near(
    r: Reader,
    rows: Rows,
    vector: Int8Array,
    kept: boolean,
  ): { all: Hit[]; facts: NearFacts; kept: Hit[] } {
    const nearest = (codes: Int32Array): Hit[] => this.#p.vectors.nearest(r, vector, codes, BY_VECTORS);
    return {
      ...{ all: nearest(rows.codes), facts: this.#nearestFacts(r, rows, vector) },
      kept: kept ? nearest(rows.kept) : [],
    };
  }
  #nearestFacts(r: Reader, rows: Rows, vector: Int8Array): NearFacts {
    return nearFacts(r, this.#p.vectors.nearest(r, vector, rows.codes.filter(isFact), BY_FACTS));
  }
  /** All that may be read, by its code. */
  #rows(r: Reader, reach: Reach): Rows {
    const { allowed } = statements(reach);
    const lists = r.prepare(allowed).get(valuesOf(reach)(allowed));
    return {
      ...{ codes: numbersIn(lists?.['codes']), kept: numbersIn(lists?.['kept']) },
      documents: numbersIn(lists?.['documents']),
    };
  }

  /**
   * What the person whom the owner names must not eat or takes, when the owner speaks of food, drink, medicine or travel:
   * that comes without a question for it. Only what this bot may see, and only of that very person.
   */
  #care(r: Reader, q: RecallQuery, reach: Reach, sensitive: readonly string[]): Candidate[] {
    const own = q.ownWords?.text;
    if (own === undefined) return [];
    const of = [...namesIn(r, own, q.ctx.space).subjects, ...(SELF.test(own) ? ['owner'] : [])];
    if (of.length === 0) return [];
    const { predicates, stems } = careWords(this.stems);
    const named = sensitive.filter((p) => predicates.includes(p.split('/')[0] ?? ''));
    const wide = { ...reach, named, need: [] };
    const { asked } = statements(wide);
    const codes = r
      .prepare(asked)
      .all(
        valuesOf(wide)(asked, {
          ...{ subjects: JSON.stringify(of), predicates: JSON.stringify(predicates), limit: LIMITS.items },
        }),
      )
      .map(codeOf);
    const about = this.stems.has(own, stems);
    return this.#read(r, wide, codes)
      .filter(({ item }) => item.value !== NONE_VALUE && (about || caredFor(this.stems, own, item.value)))
      .slice(0, LIMITS.kept)
      .map((c) => ({ ...c, item: { ...c.item, score: 1 } }));
  }

  /** The fact in force for the subject and predicate that the message asks about. */
  #asked(r: Reader, q: RecallQuery, question: Question, reach: Reach): Candidate[] {
    if (question.predicates.length === 0) return [];
    // Of somebody whom the message itself names; the one before it may have named others.
    const text = plain(q.text);
    const others = question.names.flatMap((n) => n.all).filter((name) => holds(text, plain(name)));
    const { predicates } = question;
    const more = predicates.filter((p) => predicateOf(p) === undefined);
    const names = (part: string): boolean =>
      this.stems.predicates(part, more).some((p) => predicates.includes(p));
    const isOwners = asksOfOwner(q.text) && (others.length === 0 || speaksOfOwner(q.text, others, names));
    const subjects = [...question.subjects, ...(isOwners ? ['owner'] : [])];
    if (subjects.length === 0) return [];
    const { asked } = statements(reach);
    const rows = r.prepare(asked).all(
      valuesOf(reach)(asked, {
        ...{ subjects: JSON.stringify(subjects), limit: q.limit },
        predicates: JSON.stringify(predicates.map((p) => p.split('/')[0])),
      }),
    );
    const codes = rows.map(codeOf);
    const found = new Map(this.#read(r, reach, codes).map((c) => [c.code, c]));
    return codes.flatMap((c) => found.get(c) ?? []).map((c) => ({ ...c, item: { ...c.item, score: 1 } }));
  }

  #read(r: Reader, reach: Reach, codes: readonly number[]): Candidate[] {
    const values = valuesOf(reach);
    const { facts, chunks } = statements(reach);
    const list = JSON.stringify(codes);
    return [
      ...r
        .prepare(facts)
        .all(values(facts, { codes: list }))
        .map((row) => ({ code: codeOf(row), item: itemOf(factOf(row)), knows: row['knows'] === 1 })),
      ...r
        .prepare(chunks)
        .all(values(chunks, { codes: list }))
        .map((row) => ({ code: codeOf(row), item: chunkItem(row), knows: true })),
    ];
  }

  /**
   * One of each thing, in order. A text that states a closed value gives way to the fact in force, and one that only
   * repeats a chosen row goes. What another bot was told comes only for the very person or thing that was named.
   */
  #settled(c: Context, all: readonly Candidate[], first: number): Candidate[] {
    const out = new Map<string, Candidate>();
    let [documents, oldChats] = [0, 0];
    for (const [n, one] of all.entries()) {
      if (!one.knows && !this.#isMeant(c, one.item)) continue;
      for (const now of this.#current(c, one)) {
        const { item } = now;
        if (out.has(item.ref)) continue;
        if (item.subject === undefined && [...out.values()].some((o) => repeats(item, o.item))) continue;
        if (isOld(item)) {
          if (++oldChats > MOST_OLD_CHATS) continue;
        } else if (item.kind === 'document' && c.q.kinds === undefined && ++documents > MOST_DOCUMENTS)
          continue;
        // Of the kept places, none is for what is not a decision, a promise or a preference.
        if (n < first && item.subject === undefined) continue;
        out.set(item.ref, now);
      }
      if (out.size >= c.q.limit * 2) break;
    }
    return [...out.values()];
  }
  #isMeant({ r, q, reach, named }: Context, i: RecallItem): boolean {
    const { subject, predicate } = i;
    if (subject === undefined || predicate === undefined || q.ownWords === undefined) return false;
    if (!reach.need.includes(predicate)) return false;
    const own = q.ownWords.text;
    const { names, subjects } = namesIn(r, own, q.ctx.space);
    if (subject !== 'owner') return subjects.some((s) => plain(s) === plain(subject));
    const others = names.flatMap((n) => n.all);
    return isAskedOfOwner(own, others, (text) => named(text).includes(predicate));
  }

  /** What stands in the place of a text that states what is no longer so: the facts in force, or nothing. */
  #current({ r, q, reach }: Context, one: Candidate): Candidate[] {
    const { item } = one;
    // An old talk tells of its own day, with the day beside it.
    if (item.subject !== undefined || q.asOf !== undefined || isOld(item)) return [one];
    const text = plain(item.value);
    const inPlaceOf = (closed: Row): Row[] =>
      r
        .prepare(`SELECT n * 2 AS code, value FROM facts WHERE id = (${CURRENT})`)
        .all([String(closed['id'])])
        .filter(({ value }) => {
          const [was, now] = [String(closed['value']), String(value)];
          if (plain(now) === plain(was)) return false;
          // A text that has the new value too tells of the change itself, so it is right as it stands. "€500" has the
          // words of "$500", and is the old one.
          return !holds(text, plain(now)) || (bears(item.value, was) && !bears(item.value, now));
        });
    const given = (rows: readonly Row[]): Candidate[] =>
      this.#read(r, { ...reach, need: [] }, [...new Set(rows.map(codeOf))]).map((c) => ({
        ...c,
        item: { ...c.item, score: item.score },
      }));
    // What was learnt from a round is known by its messages, however short its value is and however long ago it ended.
    const learnt =
      item.kind === 'round' ? r.prepare(ENDED_OF_ROUND).all([item.sourceId]).flatMap(inPlaceOf) : [];
    if (learnt.length > 0) return given(learnt);
    const { subjects } = namesIn(r, item.value, q.ctx.space);
    const closed = r
      .prepare(
        `SELECT f.id, f.value FROM json_each($subjects) s JOIN facts f ON
           f.subject = s.value COLLATE NOCASE WHERE f.valid_to IS NOT NULL AND f.superseded_by IS NOT NULL
           AND f.value <> '${NONE_VALUE}' AND (f.space IS NULL OR f.space = $space) ORDER BY f.valid_to DESC LIMIT 200`,
      )
      .all({ subjects: JSON.stringify([...subjects, 'owner']), space: q.ctx.space })
      .find((f) => plain(String(f['value'])).length >= 3 && holds(text, plain(String(f['value']))));
    const next = closed === undefined ? [] : inPlaceOf(closed);
    return next.length === 0 ? [one] : given(next);
  }
}
const isOld = (i: RecallItem): boolean => i.kind === 'document' && i.sourceId.startsWith(OLD_CHAT);
/** The facts that came from the messages of a round, given by its first one, and that another has replaced since. */
const ENDED_OF_ROUND = `SELECT f.id, f.value FROM messages first JOIN messages m ON m.run_id = first.run_id
  JOIN facts f ON f.source_msg = m.id
  WHERE first.id = ? AND f.valid_to IS NOT NULL AND f.superseded_by IS NOT NULL ORDER BY f.n DESC`;
/** Codes of rows: all but documents, those of them that are kept in places of their own, and documents. */
interface Rows {
  codes: Int32Array;
  kept: Int32Array;
  documents: Int32Array;
}
/** The nearest rows of a question, the facts among them once more by themselves, and those that no crowd lies about. */
interface Near {
  hits: readonly Hit[];
  facts: readonly Hit[];
  lone: ReadonlySet<number | null>;
  many: boolean;
}
interface Context {
  r: Reader;
  q: RecallQuery;
  reach: Reach;
  /** The sensitive predicates that a text names. */
  named: (text: string) => string[];
}

const ASKS =
  /\?|^\W*(?:what|when|where|who|whom|whose|which|why|how|do|does|did|is|are|am|was|were|can|could|will|would|should|remind|tell|give|show|find|look up)(?!\p{L})/iu;
/** "Book me a table", "I need a new one". */
const WANTS =
  /(?<!\p{L})i (?:need|want|have to|must|should)(?!\p{L})|^\W*(?:please )?(?:order|book|buy|get|plan|write|draft|suggest|recommend|pick|choose|make|help|call|send|check|add)(?!\p{L})/iu;
/** Too common a word for the index, and yet it asks for a place. */
const WHERE = /(?<!\p{L})(?:where|d[oó]nde|où|wo|onde|dove|waar)(?!\p{L})/iu;
export const asksOfOwner = (text: string): boolean => SELF.test(text) && ASKS.test(text);

/** Those of these rows, in the order of the codes. */
function inOrder(rows: readonly Candidate[], codes: readonly number[]): Candidate[] {
  const by = new Map(rows.map((c) => [c.code, c]));
  return [...new Set(codes)].flatMap((code) => by.get(code) ?? []);
}

const better = (a: Candidate, b: Candidate): number =>
  b.item.score - a.item.score ||
  b.item.validFrom - a.item.validFrom ||
  (a.item.ref < b.item.ref ? -1 : a.item.ref > b.item.ref ? 1 : 0);

/** A text that says little more than a row that is there already. */
const repeats = (text: RecallItem, row: RecallItem): boolean =>
  row.subject !== undefined &&
  holds(plain(text.value), plain(row.value)) &&
  plain(row.value).length * 3 >= plain(text.value).length;

const held = (i: RecallItem, nameOf: (bot: string) => string): RecallItem => {
  const { ref, kind, subject = '', predicate = '', scope, validFrom, origin, labels, score } = i;
  const heldBy = nameOf(i.knownTo?.[0] ?? '');
  const about = { ref, kind, subject, predicate, scope, validFrom, origin, labels, score, heldBy };
  return { ...about, value: '', sensitivity: i.sensitivity, sourceId: i.sourceId, knownTo: i.knownTo };
};

export const itemOf = (f: Fact): RecallItem => ({
  ...{ ref: f.id, kind: f.kind, subject: f.subject, predicate: f.predicate, value: f.value, scope: f.scope },
  ...(f.reason === null ? {} : { reason: f.reason }),
  ...(f.due === null ? {} : { due: f.due }),
  validFrom: f.validFrom,
  ...(f.validTo === null ? {} : { validTo: f.validTo }),
  ...{ origin: f.origin, labels: labelled(f.labels, f.space, f.sensitive), score: 0 },
  ...{ sensitivity: f.sensitive ? 'sensitive' : 'normal', sourceId: f.source ?? f.id, knownTo: f.knownTo },
  ...(f.unsure ? { unsure: true } : {}),
  ...(f.vaultRef === null ? {} : { vaultRef: f.vaultRef }),
});
const chunkItem = (r: Row): RecallItem => {
  const kind = r['kind'] as 'note' | 'journal' | 'round' | 'document';
  const path = String(r['path']);
  const heading = String(r['heading']);
  return {
    ref: kind === 'note' || kind === 'journal' ? String(r['id']) : path,
    ...{ kind, value: String(r['text']), scope: String(r['scope']), validFrom: Number(r['created_at']) },
    ...(heading === '' || kind === 'round' ? {} : { heading }),
    ...{ origin: r['origin'] as Origin, score: 0, sensitivity: 'normal', sourceId: path, knownTo: null },
    labels: labelled(JSON.parse(String(r['labels'])) as Labels, r['space'] as string | null, false),
    ...(r['partial'] === 1 ? { partial: true } : {}),
  };
};

const sessionStart = (r: Reader, threadId: string): number =>
  Number(
    r.prepare('SELECT max(started_at) AS at FROM sessions WHERE thread_id = ?').get([threadId])?.['at'] ??
      Number.MAX_SAFE_INTEGER,
  );

function within(reach: Reach, range: Range, zone: string): Reach {
  const sameMonth = range.from.slice(0, 7) === range.to.slice(0, 7);
  return {
    ...reach,
    within: {
      ...{ from: startOf(range.from, zone), to: endOf(range.to, zone) },
      month: sameMonth ? `*[0-9]-${range.from.slice(5, 7)}-[0-9]*` : null,
    },
  };
}
