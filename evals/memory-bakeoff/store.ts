import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { PREDICATES } from './predicates.ts';
import { TODAY, monthName, type Item, type Origin, type Person } from './world.ts';

const TOKENIZE = `tokenize="porter unicode61 remove_diacritics 2"`;
const STOP = new Set(
  `a about am an and any are as at be been but by can could did do does for from get go had has have he her him his how
  i if in into is it its me my no not of on once one or our out she should so some than that the their them then there
  these they this to up us was we were what when where which who whom whose why will with would you your
  el la los las un una de del que qué en y a al se me mi es son por para con cómo cuándo cuánto dónde quién cuál lo le
  hay ha han ya`.split(/\s+/),
);
const season = (m: number): string =>
  m < 3 || m === 12 ? 'winter' : m < 6 ? 'spring' : m < 9 ? 'summer' : 'autumn';

/** What a chunk header holds: whom and what it is about and when, in the words people ask with. */
export function header(i: Item): string {
  const when = `${i.at} ${monthName(i.at)} ${i.at.slice(0, 4)} ${season(Number(i.at.slice(5, 7)))}`;
  const p = i.predicate === '' ? '' : PREDICATES.find((x) => x.slug === i.predicate);
  const about =
    p === undefined || p === '' ? i.heading : `${p.slug.replaceAll('_', ' ')} (${p.synonyms.join(', ')})`;
  return [i.subject, about, when].filter((s) => s !== '').join(' | ');
}
/** The text to embed for an item. */
export const embedText = (i: Item, how: 'plain' | 'header'): string => {
  const body = i.kind === 'fact' ? `${i.subject} ${i.predicate.replaceAll('_', ' ')}: ${i.text}` : i.text;
  if (how === 'plain') return body;
  const about = i.kind === 'fact' ? '' : [i.subject, i.heading].filter((s) => s !== '').join(', ');
  return `[${[i.kind, monthName(i.at) + ' ' + i.at.slice(0, 4), about].filter((s) => s !== '').join(' | ')}] ${body}`;
};

export interface Hit {
  n: number;
  score: number;
}
/** What a search needs of a question. `today` is the day on which it is asked. */
export interface Asked {
  text: string;
  space: string;
  today?: string;
}
export type Lexical = 'l12' | 'plain' | 'head' | 'syn' | 'tri';
export interface Range {
  from: string;
  to: string;
}

/** Dates in a question, as code can read them. `today` is an ISO day. */
export function dateRange(text: string, today: string): Range | undefined {
  const t = text.toLowerCase();
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const names = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  const month = (yy: number, mm: number): Range => ({
    from: `${yy}-${String(mm).padStart(2, '0')}-01`,
    to: `${yy}-${String(mm).padStart(2, '0')}-31`,
  });
  const seasons: Record<string, [number, number]> = {
    spring: [3, 5],
    summer: [6, 8],
    autumn: [9, 11],
    fall: [9, 11],
  };
  if (/\blast month\b/.test(t)) return m === 1 ? month(y - 1, 12) : month(y, m - 1);
  const s = /\b(last|this|in the)? ?(spring|summer|autumn|fall)(?: of)?(?: (\d{4}))?\b/.exec(t);
  if (s !== null) {
    const [a, b] = seasons[s[2] ?? ''] as [number, number];
    const yy = s[3] !== undefined ? Number(s[3]) : m > b ? y : y - 1;
    return { from: month(yy, a).from, to: month(yy, b).to };
  }
  const n = new RegExp(`\\b(?:in|last) (${names.join('|')})(?: (\\d{4}))?\\b`).exec(t);
  if (n !== null) {
    const mm = names.indexOf(n[1] ?? '') + 1;
    return month(n[2] !== undefined ? Number(n[2]) : mm < m ? y : y - 1, mm);
  }
  return undefined;
}

const ORIGIN: Record<Origin, number> = { owner: 1, imported: 0.8, agent: 0.6, untrusted: 0.2 };
const days = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** One database with every index under test. A shipped store needs only those of the winner. */
export class Store {
  readonly db: DatabaseSync;
  readonly items: readonly Item[];
  readonly aliases = new Map<string, Person>();
  private readonly tok: DatabaseSync;
  private readonly q = new Map<string, StatementSync>();

  constructor(file: string, items: readonly Item[], people: readonly Person[], indexes: readonly Lexical[]) {
    this.items = items;
    for (const p of people) {
      this.aliases.set(p.name.toLowerCase(), p);
      this.aliases.set(`${p.nick} ${p.last}`.toLowerCase(), p);
    }
    this.tok = new DatabaseSync(':memory:');
    this.tok.exec(
      `create virtual table t using fts5(x, ${TOKENIZE}); create virtual table v using fts5vocab(t, instance)`,
    );
    this.db = new DatabaseSync(file);
    this.db.exec(`pragma journal_mode=wal; pragma synchronous=normal;
      create table items(n integer primary key, id text, kind text, scope text, subject text, predicate text,
        heading text, text text, at text, valid_to text, origin text);
      create index items_fact on items(scope, subject, predicate) where kind='fact';`);
    this.db.exec('begin');
    const ins = this.db.prepare('insert into items values (?,?,?,?,?,?,?,?,?,?,?)');
    for (const [n, i] of items.entries())
      ins.run(n, i.id, i.kind, i.scope, i.subject, i.predicate, i.heading, i.text, i.at, i.validTo, i.origin);
    this.db.exec('commit');
    if (indexes.includes('l12')) this.indexL12();
    if (indexes.includes('plain')) this.indexOne('plain_fts', false);
    if (indexes.some((x) => ['head', 'syn'].includes(x))) this.indexOne('head_fts', true);
    if (indexes.includes('tri')) this.indexTrigram();
  }

  private indexL12(): void {
    this.db
      .exec(`create virtual table facts_fts using fts5(subject, predicate, value, search_terms, content='', contentless_delete=1, ${TOKENIZE});
      create virtual table chunks_fts using fts5(heading, text, content='', contentless_delete=1, ${TOKENIZE});
      create virtual table facts_v using fts5vocab(facts_fts, row); create virtual table chunks_v using fts5vocab(chunks_fts, row); begin`);
    const f = this.db.prepare(
      'insert into facts_fts(rowid, subject, predicate, value, search_terms) values (?,?,?,?,?)',
    );
    const c = this.db.prepare('insert into chunks_fts(rowid, heading, text) values (?,?,?)');
    for (const [n, i] of this.items.entries()) {
      if (i.kind !== 'fact') c.run(n, i.heading, i.text);
      else
        f.run(
          n,
          i.subject,
          i.predicate.replaceAll('_', ' '),
          i.text,
          PREDICATES.find((p) => p.slug === i.predicate)?.synonyms.join(' ') ?? '',
        );
    }
    this.db.exec('commit');
  }
  private indexOne(table: string, head: boolean): void {
    this.db
      .exec(`create virtual table ${table} using fts5(head, text, content='', contentless_delete=1, ${TOKENIZE});
      create virtual table ${table}_v using fts5vocab(${table}, row); begin`);
    const s = this.db.prepare(`insert into ${table}(rowid, head, text) values (?,?,?)`);
    for (const [n, i] of this.items.entries())
      s.run(n, head ? header(i) : [i.subject, i.predicate.replaceAll('_', ' '), i.heading].join(' '), i.text);
    this.db.exec('commit');
  }
  private indexTrigram(): void {
    this.db.exec(
      `create virtual table tri_fts using fts5(text, content='', contentless_delete=1, tokenize="trigram remove_diacritics 1"); begin`,
    );
    const s = this.db.prepare('insert into tri_fts(rowid, text) values (?,?)');
    for (const [n, i] of this.items.entries()) s.run(n, `${i.subject} ${i.heading} ${i.text}`);
    this.db.exec('commit');
  }

  /** The stems of each text, from SQLite's own tokenizer, so that they are those of the index. */
  stems(texts: readonly string[]): string[][] {
    this.tok.exec('delete from t');
    const ins = this.tok.prepare('insert into t(rowid, x) values (?,?)');
    for (const [n, t] of texts.entries()) ins.run(n + 1, t);
    const out: string[][] = texts.map(() => []);
    for (const r of this.tok.prepare('select term, doc from v').all() as { term: string; doc: number }[])
      out[r.doc - 1]?.push(r.term);
    return out;
  }
  private prep(sql: string): StatementSync {
    let s = this.q.get(sql);
    if (s === undefined) this.q.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  /** Names in the question that the store knows, as the person they belong to. */
  entities(text: string): Person[] {
    const w = text
      .replace(/['’]s\b/g, '')
      .replace(/[^\p{L}\s-]/gu, ' ')
      .toLowerCase()
      .split(/\s+/);
    const found = new Set<Person>();
    for (let i = 0; i + 1 < w.length; i++) {
      const p = this.aliases.get(`${w[i]} ${w[i + 1]}`);
      if (p !== undefined) found.add(p);
    }
    return [...found];
  }
  predicates(text: string): string[] {
    const [q = [], ...rest] = this.stems([
      text,
      ...PREDICATES.flatMap((p) => [p.slug.replaceAll('_', ' '), ...p.synonyms]),
    ]);
    const have = new Set(q);
    const out: string[] = [];
    let k = 0;
    for (const p of PREDICATES) {
      const phrases = rest.slice(k, (k += p.synonyms.length + 1));
      if (
        phrases.some(
          (t) => t.filter((s) => !STOP.has(s)).length > 0 && t.every((s) => have.has(s) || STOP.has(s)),
        )
      )
        out.push(p.slug);
    }
    return out;
  }
  scopes(space: string): [string, string] {
    return ['owner', `space:${space}`];
  }
  /** The current facts for the names and predicates in the question. Empty when either is missing. */
  ledger(q: Asked): Hit[] {
    const out: Hit[] = [];
    const slugs = this.predicates(q.text);
    for (const p of this.entities(q.text))
      for (const slug of slugs)
        for (const r of this.prep(
          "select n from items where kind='fact' and scope in (?,?) and subject=? and predicate=? and valid_to=''",
        ).all(...this.scopes(q.space), p.name, slug) as { n: number }[])
          out.push({ n: r.n, score: 1 });
    return out;
  }

  private terms(text: string, vocab: readonly string[], more: readonly string[]): string[] {
    const words = [
      ...new Set(`${text} ${more.join(' ')}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
    ].filter((w) => !STOP.has(w));
    const stem = this.stems(words);
    const count = (w: string, i: number): number => {
      let n = 0;
      for (const v of vocab)
        n +=
          (
            this.prep(`select doc from ${v} where term=?`).get(stem[i]?.[0] ?? w) as
              { doc: number } | undefined
          )?.doc ?? 0;
      return n;
    };
    const seen = new Set<string>();
    return words
      .map((w, i) => ({ w, s: stem[i]?.[0] ?? w, df: count(w, i) }))
      .filter((x) => x.df > 0 && !seen.has(x.s) && seen.add(x.s))
      .sort((a, b) => a.df - b.df)
      .slice(0, 12)
      .map((x) => x.w);
  }
  private match(
    table: string,
    expr: string,
    space: string,
    limit: number,
    range?: Range,
    weights = '',
  ): Hit[] {
    if (expr === '') return [];
    const r = range === undefined ? '' : ' and i.at between ? and ?';
    const sql = `select i.n n, -bm25(${table}${weights}) score from ${table} join items i on i.n=${table}.rowid
      where ${table} match ? and i.scope in (?,?) and i.valid_to=''${r} order by score desc limit ${limit}`;
    const args = range === undefined ? [] : [range.from, range.to];
    return this.prep(sql).all(expr, ...this.scopes(space), ...args) as unknown as Hit[];
  }

  /** Lane L12, rules 14 to 17, as they stand. */
  l12(q: Asked): Hit[] {
    const range = dateRange(q.text, q.today ?? TODAY);
    const people = this.entities(q.text);
    const more = people.flatMap((p) => [p.name, p.nick]);
    if (range !== undefined) more.push(range.from.slice(0, 7));
    const terms = this.terms(q.text, ['facts_v', 'chunks_v'], more);
    const expr = terms.map((t) => `"${t}"`).join(' OR ');
    const lists = [this.match('facts_fts', expr, q.space, 30), this.match('chunks_fts', expr, q.space, 30)];
    const hits = lists.flat();
    if (hits.length === 0) return [];
    const slugs = new Set(this.predicates(q.text));
    const names = new Set(people.map((p) => p.name));
    const texts = hits.map((h) => {
      const i = this.items[h.n] as Item;
      const syn = PREDICATES.find((p) => p.slug === i.predicate)?.synonyms.join(' ') ?? '';
      return `${i.subject} ${i.predicate.replaceAll('_', ' ')} ${i.heading} ${i.text} ${syn}`;
    });
    const [mine = [], ...theirs] = this.stems([terms.join(' '), ...texts]);
    const best = lists.map((l) => l[0]?.score ?? 1);
    const out: Hit[] = [];
    for (const [k, h] of hits.entries()) {
      const i = this.items[h.n] as Item;
      const have = new Set(theirs[k]);
      const matched = mine.filter((t) => have.has(t)).length;
      if (matched / Math.max(1, mine.length) < 0.2) continue;
      const top = best[k < (lists[0]?.length ?? 0) ? 0 : 1] as number;
      const lexical =
        i.kind === 'fact' && names.has(i.subject) && slugs.has(i.predicate)
          ? 1
          : 0.5 * (h.score / top) + 0.5 * Math.min(1, matched / Math.max(1, Math.min(4, mine.length)));
      const scope = i.scope === 'owner' ? 0.6 : 0.7;
      const recency =
        i.kind === 'fact'
          ? 1
          : i.kind === 'journal'
            ? 0.5 ** (Math.max(0, days(i.at, q.today ?? TODAY)) / 30)
            : 0.8;
      out.push({ n: h.n, score: 0.6 * lexical + 0.15 * scope + 0.15 * recency + 0.1 * ORIGIN[i.origin] });
    }
    return out.sort(
      (a, b) =>
        b.score - a.score ||
        (this.items[b.n] as Item).at.localeCompare((this.items[a.n] as Item).at) ||
        a.n - b.n,
    );
  }

  /** One index over facts and texts, ranked by bm25 alone, with the improvements one after another. */
  lexical(q: Asked, how: Exclude<Lexical, 'l12' | 'tri'>, limit = 60, range?: Range): Hit[] {
    const people = this.entities(q.text);
    const more = how === 'plain' ? [] : people.flatMap((p) => [p.name, p.nick]);
    if (how === 'syn')
      for (const s of this.predicates(q.text))
        more.push(...(PREDICATES.find((p) => p.slug === s)?.synonyms ?? []));
    const table = how === 'plain' ? 'plain_fts' : 'head_fts';
    const terms = this.terms(q.text, [`${table}_v`], more);
    return this.match(table, terms.map((t) => `"${t}"`).join(' OR '), q.space, limit, range);
  }
  /**
   * The better question: with a known name, first what holds the full name and any other word or synonym, then what
   * holds the name alone, then the rest. Synonyms never search on their own: "cost" would bring every fee there is.
   */
  focused(q: Asked, limit = 60, range?: Range, table: 'plain_fts' | 'head_fts' = 'head_fts'): Hit[] {
    const people = this.entities(q.text);
    const all = this.lexical(q, table === 'plain_fts' ? 'plain' : 'head', limit, range);
    if (people.length === 0) return all;
    const names = people.map((p) => `"${p.name}"`).join(' OR ');
    const own = new Set(people.flatMap((p) => [p.first, p.last, p.nick]).map((x) => x.toLowerCase()));
    const syn = this.predicates(q.text).flatMap((s) => PREDICATES.find((p) => p.slug === s)?.synonyms ?? []);
    const terms = this.terms(q.text, [`${table}_v`], syn).filter((t) => !own.has(t));
    const both = this.match(
      table,
      `(${names}) AND (${terms.map((t) => `"${t}"`).join(' OR ')})`.replace(/ AND \(\)$/, ''),
      q.space,
      limit,
      range,
    );
    const seen = new Set(both.map((h) => h.n));
    const named = this.match(table, names, q.space, limit, range).filter((h) => !seen.has(h.n));
    for (const h of named) seen.add(h.n);
    return [...both, ...named, ...all.filter((h) => !seen.has(h.n))].slice(0, limit);
  }
  /** Three-letter pieces: finds misheard and misspelled words and parts of identifiers. */
  trigram(q: Asked, limit = 60): Hit[] {
    const words = [...new Set(q.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter(
      (w) => !STOP.has(w) && w.length >= 4,
    );
    const grams = new Set<string>();
    for (const w of words) for (let i = 0; i + 3 <= w.length; i++) grams.add(w.slice(i, i + 3));
    return this.match('tri_fts', [...grams].map((g) => `"${g}"`).join(' OR '), q.space, limit);
  }

  /** Rule 17: a text that states a closed value gives way to the fact in force. Works on any ranking. */
  replaceClosed(hits: readonly Hit[], space: string): Hit[] {
    const out: Hit[] = [];
    const seen = new Set<number>();
    const push = (h: Hit): void => {
      if (!seen.has(h.n)) out.push(h);
      seen.add(h.n);
    };
    for (const h of hits) {
      const i = this.items[h.n] as Item;
      let swap: number | undefined;
      if (i.kind !== 'fact') {
        for (const p of this.entities(i.text)) {
          const closed = this.prep(
            "select predicate, text from items where kind='fact' and scope in (?,?) and subject=? and valid_to<>''",
          ).all(...this.scopes(space), p.name) as { predicate: string; text: string }[];
          for (const c of closed)
            if (i.text.includes(c.text))
              swap = (
                this.prep(
                  "select n from items where kind='fact' and scope in (?,?) and subject=? and predicate=? and valid_to=''",
                ).get(...this.scopes(space), p.name, c.predicate) as { n: number } | undefined
              )?.n;
        }
      }
      push(swap === undefined ? h : { n: swap, score: h.score });
    }
    return out;
  }
  close(): void {
    this.db.close();
    this.tok.close();
  }
}
