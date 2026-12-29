import { randomUUID } from 'node:crypto';
import type { JsonObject, Labels, Origin } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock, Redactor } from '../ports.ts';
import { PLACEHOLDERS } from '../redact/patterns.ts';
import type { Tx } from '../store/index.ts';
import type { Row } from '../store/driver.ts';
import { threadOfMessage, threadOfRun } from '../store/talks.ts';
import { unionLabels } from '../store/tx.ts';
import { type Day, dayIn, startOf, whenWords, withIsoDays } from './dates.ts';
import { holdsSecret } from './secrets.ts';
import { NONE as OF_OWNER } from '../tools/labels.ts';
import {
  areApart,
  besideKey,
  isOneKey,
  isTimed,
  mayBeOne,
  nameOf,
  predicateKey,
  predicateOf,
  secondOf,
  shownKey,
  spoken,
  withAmount,
} from './predicates.ts';
import { lineOf, tie, tiesOf, untie } from './rivals.ts';
import { HIDDEN, between, isTombstoned, plain } from './tombstones.ts';
import type { Audience, AudienceCause, Fact, Kept, Key, NewFact, Reader } from './types.ts';

/** The value of a key that the owner said is no longer so. */
export const NONE_VALUE = '(none)';
/** The key of words of the owner that speak of another row: each stands for itself. */
export const SAID_OF = 'status/said';
export const MOST_VALUE = 500;
/** In the log: `target` ended by a model's answer about the words that `after` was kept from. */
export const ENDED_BY_ANSWER = 'ended_by_answer';
/**
 * In the log: `target` holds again only because the owner had something forgotten. That may have been true, so nobody
 * knows whether this still is, until the owner says it again.
 */
const IN_DOUBT = 'in_doubt';
/** In the log: the owner took back the change that had brought `target`, and that they said later that it is so. */
const TAKEN_BACK = 'taken_back';
const CONFIRMED = 'confirmed';
/** Whether a row stands only until the owner has said again whether it is so. Until then it was never a value of theirs. */
export const isTakenBack = (r: Reader, id: string): boolean =>
  r
    .prepare('SELECT op FROM memory_audit WHERE op IN (?, ?) AND target = ? ORDER BY rowid DESC LIMIT 1')
    .get([TAKEN_BACK, CONFIRMED, id])?.['op'] === TAKEN_BACK;
/**
 * What holds now in the place of a row, also under another key. Where a purge removed an intermediate row, its
 * replacement is still recorded by id. Never infer succession from a later statement with the same value.
 */
export const CURRENT = `WITH RECURSIVE line(id) AS (SELECT id FROM facts WHERE id = ?
  UNION SELECT f.superseded_by FROM line JOIN facts f ON f.id = line.id WHERE f.superseded_by IS NOT NULL
  UNION SELECT a.after FROM line JOIN memory_audit a ON a.target = line.id AND a.op = 'replace'
    WHERE NOT EXISTS (SELECT 1 FROM facts f WHERE f.id = line.id))
  SELECT f.id FROM line JOIN facts f ON f.id = line.id WHERE f.valid_to IS NULL`;
/** Which of these came back like that. */
export const inDoubt = (r: Reader, ids: readonly string[]): ReadonlySet<string> =>
  new Set(
    r
      .prepare('SELECT target FROM memory_audit WHERE op = ? AND target IN (SELECT value FROM json_each(?))')
      .all([IN_DOUBT, JSON.stringify(ids)])
      .map((x) => String(x['target'])),
  );

export function factOf(r: Row): Fact {
  const text = (c: string): string | null => (typeof r[c] === 'string' ? r[c] : null);
  return {
    ...{ n: Number(r['n']), id: String(r['id']), kind: r['kind'] as Fact['kind'], scope: String(r['scope']) },
    ...{ space: text('space'), subject: String(r['subject']), predicate: String(r['predicate']) },
    ...{ value: String(r['value']), reason: text('reason'), due: text('due') },
    open: r['open'] === null ? null : r['open'] === 1,
    ...{ validFrom: Number(r['valid_from']), validTo: r['valid_to'] === null ? null : Number(r['valid_to']) },
    ...{ supersededBy: text('superseded_by'), origin: r['origin'] as Origin },
    ...{ labels: JSON.parse(String(r['labels'])) as Labels, sensitive: r['sensitivity'] === 'sensitive' },
    knownTo: r['known_to'] === null ? null : (JSON.parse(String(r['known_to'])) as string[]),
    ...{ knownBy: r['known_by'] as Fact['knownBy'], unsure: r['unsure'] === 1, vaultRef: text('vault_ref') },
    ...{
      source: text('source_msg'),
      confidence: Number(r['confidence']),
      createdAt: Number(r['created_at']),
    },
  };
}

interface Parts {
  clock: Clock;
  redactor: () => Redactor;
  newId: (p: IdPrefix) => string;
  zone: (r: Reader) => string;
  /** Told, after the commit, of every row that is new. */
  arrived: (t: Tx, id: string) => void;
  /** Told, inside the transaction, of a row that another has taken the place of. */
  replaced?: (t: Tx, old: Fact, now: Fact) => void;
}

/**
 * The facts and who knows them. Nothing else writes these rows. A fact is replaced and never changed: the old one stays,
 * closed, with the id of the one that took its place.
 */
export class Ledger {
  readonly #p: Parts;

  constructor(p: Parts) {
    this.#p = p;
  }

  read(r: Reader, id: string): Fact | null {
    const row = r.prepare('SELECT * FROM facts WHERE id = ?').get([id]);
    return row === undefined ? null : factOf(row);
  }
  inForce(r: Reader, k: Key): Fact | null {
    const row = r
      .prepare(
        `SELECT * FROM facts WHERE scope = ? AND subject = ? COLLATE NOCASE AND predicate = ? COLLATE NOCASE
           AND valid_to IS NULL`,
      )
      .get([k.scope, k.subject, k.predicate]);
    return row === undefined ? null : factOf(row);
  }
  current(r: Reader, id: string): Fact | null {
    const row = r.prepare(`SELECT * FROM facts WHERE id = (${CURRENT})`).get([id]);
    return row === undefined ? null : factOf(row);
  }
  /** What stood in the place of this row, the last of them first. */
  before(r: Reader, id: string): Fact[] {
    return r
      .prepare(
        `WITH RECURSIVE line(id) AS (VALUES (?) UNION SELECT f.id FROM facts f JOIN line ON f.superseded_by = line.id
           AND NOT ${between('f')})
         SELECT f.* FROM line JOIN facts f ON f.id = line.id WHERE f.id <> ? ORDER BY f.n DESC`,
      )
      .all([id, id])
      .map(factOf);
  }
  today(r: Reader): Day {
    return dayIn(this.#p.clock.now(), this.#p.zone(r));
  }
  /** The day on which something was said, and the moment at which a day begins, both where the owner is. */
  dayOf(r: Reader, at: number): Day {
    return dayIn(at, this.#p.zone(r));
  }
  startOf(r: Reader, day: Day): number {
    return startOf(day, this.#p.zone(r));
  }
  /** When the owner said it. What is read later was not said later. */
  saidAt(r: Reader, f: Fact): number {
    const said = r.prepare('SELECT created_at FROM messages WHERE id = ?').get([f.source ?? ''])?.[
      'created_at'
    ];
    return typeof said === 'number' ? said : f.createdAt;
  }
  /** What is in force of one kind where a bot works, whoever knows it: for the place of a new value, never to be told. */
  ofKind(r: Reader, ctx: { bot: string; space: string; threadId: string }, kind: string): Fact[] {
    return r
      .prepare(
        `SELECT * FROM facts WHERE valid_to IS NULL AND space IS ? AND predicate >= ? COLLATE NOCASE
           AND predicate < ? COLLATE NOCASE AND scope IN (?, ?, ?) AND id NOT IN (${HIDDEN}) ORDER BY n`,
      )
      .all([
        ...[ctx.space, kind, `${kind}0`],
        ...[`space:${ctx.space}`, `bot:${ctx.bot}@${ctx.space}`, `thread:${ctx.threadId}`],
      ])
      .map(factOf)
      .filter((f) => f.predicate.toLowerCase() === kind || f.predicate.toLowerCase().startsWith(`${kind}/`));
  }

  /** Whether two values say the same, whatever their case, spaces and way to write a day. */
  same(r: Reader, a: string, b: string): boolean {
    const day = this.today(r);
    return plain(withIsoDays(a, day)) === plain(withIsoDays(b, day));
  }

  /** Forgotten: kept for an undo and shown to nobody. */
  isHidden(r: Reader, id: string): boolean {
    return r.prepare(`SELECT 1 AS n WHERE ? IN (${HIDDEN})`).get([id]) !== undefined;
  }

  /**
   * Keeps one fact. A row of the owner ends only when the new one names it (`instead`): any other of the same key stays,
   * and the new one stands beside it, tied to it as one that may not hold at the same time. Anything of a lesser origin
   * that would stand in the place of a fact, or beside one of the owner's, waits as a proposal and names it. What was said
   * later wins, whenever it is read: older words are history.
   */
  write(t: Tx, f: NewFact): Kept {
    let clean = this.#cleaned(t, f);
    const owner = clean.origin === 'owner';
    const saidAt = clean.saidAt ?? clean.validFrom;
    if (isTombstoned(t, clean, owner ? saidAt : 0))
      throw new XinuError('conflict', 'the owner had this forgotten');
    const rivals = owner && clean.validTo === undefined && clean.alone !== true ? this.#rivals(t, clean) : [];
    let there =
      (owner ? null : this.#counts(t, this.#sides(t, clean), clean)) ??
      this.inForce(t, clean) ??
      this.#ending(t, clean);
    // Two medicines of 5 mg are two, as an amount alone says nothing of what it is the amount of.
    const isAmount = withAmount(clean.value, clean.value) !== null;
    const isTwin = (x: Key): boolean =>
      mayBeOne(x.predicate, clean.predicate) &&
      (!isAmount ||
        isOneKey(x.predicate, clean.predicate) ||
        [x, clean].some((k) => secondOf(k.predicate) === ''));
    const twin = rivals.find((x) => this.same(t, x.value, clean.value) && isOneMatter(x, clean) && isTwin(x));
    if (twin !== undefined && (there === null || !this.same(t, there.value, clean.value))) {
      there = twin;
      clean = { ...clean, predicate: twin.predicate };
    }
    const older = owner && there?.origin === 'owner' && saidAt < this.saidAt(t, there);
    // What the owner said of who knows it holds for its history too, until words of theirs change it.
    const isNamed = there !== null && [clean.instead, ...(clean.beside ?? [])].includes(there.id);
    if (
      there?.knownBy === 'owner' &&
      (there.knownTo !== null || isNamed || this.same(t, there.value, clean.value)) &&
      clean.knownBy !== 'owner' &&
      clean.scope.startsWith('space:') &&
      (clean.knownTo === null || !isApart(there, clean))
    )
      clean = { ...clean, knownTo: there.knownTo, knownBy: 'owner' };
    const isSaidAgain = there !== null && this.same(t, there.value, clean.value) && isTwin(there);
    if (there !== null && clean.validTo === undefined && isSaidAgain) {
      if (there.origin === 'owner' && (!owner || clean.unsure)) return { status: 'duplicate', id: there.id };
      // Said again by the owner, a forgotten thing is back, as a row that no tombstone names.
      if (owner && this.isHidden(t, there.id)) return this.#replace(t, there, clean);
      // Said once more, and not only read once more, it is in no doubt any longer: the new row has no such mark.
      const isSure = saidAt > this.saidAt(t, there) && inDoubt(t, [there.id]).size > 0;
      const isNews = !older && (hasNews(there, clean) || (owner && (isSure || this.#isBehind(t, there))));
      const kept = isNews ? this.#replace(t, there, renewed(there, clean)) : this.#again(t, there, clean);
      if (owner && clean.instead !== undefined) this.end(t, clean.instead, kept.id, clean.runId);
      this.#tieAll(t, rivals, kept.id, clean);
      return kept;
    }
    if (older && there !== null && clean.validTo === undefined) {
      const until = Math.max(clean.validFrom, there.validFrom);
      const id = this.#insert(t, clean, until, there.id);
      this.#tieAll(t, [there, ...rivals], id, clean);
      return { status: 'applied', id };
    }
    if (owner) {
      if (clean.validTo === undefined && this.#isKept(t, there, clean)) {
        there = this.#ending(t, clean);
        clean = { ...clean, predicate: this.#freeKey(t, clean) };
      }
      const [named] = rivals.filter((x) => clean.beside?.includes(x.id) === true && isOneMatter(x, clean));
      if (
        there === null &&
        named !== undefined &&
        clean.knownBy !== 'owner' &&
        named.scope.startsWith('space:')
      )
        clean = { ...clean, ...knowingOf(named, clean) };
      const kept = this.#replace(t, there, clean);
      if (clean.instead !== undefined && clean.validTo === undefined)
        this.end(t, clean.instead, kept.id, clean.runId);
      this.#tieAll(t, rivals, kept.id, clean);
      return kept;
    }
    const against = there ?? this.#ofOwner(t, clean);
    if (clean.direct === true && against === null)
      return { status: 'applied', id: this.#insert(t, clean, null) };
    return this.#propose(t, clean, against);
  }

  /**
   * The owner has written what is right in the place of a row. It is about the same thing, so nothing has to be found out
   * about it. A key that only told one value from another gets that of the new value.
   */
  correct(t: Tx, id: string, value: string, by: { at: number; source: string }): Kept {
    const there = this.read(t, id);
    if (there === null || there.validTo !== null || this.isHidden(t, id))
      throw new XinuError('not_found', 'no such fact is in force');
    if (there.vaultRef !== null) throw new XinuError('unsupported', 'its value is in the vault');
    const { kind, scope, space, subject, predicate, sensitive, knownTo, knownBy, due } = there;
    const [head = ''] = predicate.split('/');
    return this.write(t, {
      ...{ kind, scope, space, subject, sensitive, knownTo, knownBy, value, unsure: false, instead: id },
      ...{ predicate: shownKey(predicate) === head ? predicateKey(head, value) : predicate },
      ...{ validFrom: by.at, source: by.source, origin: 'owner', labels: OF_OWNER },
      ...(due === null ? {} : { due }),
    });
  }

  /**
   * What may not hold beside a new fact: the rows that it names, and those of its key where one value rules out the
   * next. One that it ends is no rival, unless it names that too.
   */
  #rivals(r: Reader, f: NewFact): Fact[] {
    if (f.value === NONE_VALUE) return [];
    const named = (f.beside ?? []).flatMap((id) => this.read(r, id) ?? []);
    return [...new Map([...named, ...this.#sides(r, f)].map((x) => [x.id, x])).values()];
  }
  /**
   * The rows of the owner of which one rules out the next, under the key of a fact: the second of them has a key of its
   * own. `isWide`: in any place that lies over or beside that of the fact.
   */
  #sides(r: Reader, f: NewFact, isWide = false): Fact[] {
    const [head, kind] = [f.predicate.split('/')[0] ?? '', predicateOf(f.predicate)];
    const key = shownKey(f.predicate).toLowerCase();
    if (head === 'said' || key === SAID_OF || (kind?.many === true && !kind.each)) return [];
    // Where the key does not say what it is the amount of, the value does.
    const isUnnamed = kind?.many === true && secondOf(key) === '';
    return r
      .prepare(
        `SELECT * FROM facts WHERE subject = ? COLLATE NOCASE AND predicate >= ? COLLATE NOCASE
           AND predicate < ? COLLATE NOCASE AND valid_to IS NULL AND origin = 'owner' AND value <> '${NONE_VALUE}'
           AND id NOT IN (${HIDDEN}) AND ${isWide ? "(scope = 'owner' OR space IS ? OR ? = 'owner')" : 'scope = ?'}
         ORDER BY n`,
      )
      .all([f.subject, head, `${head}0`, ...(isWide ? [f.space, f.scope] : [f.scope])])
      .map(factOf)
      .filter(
        (x) =>
          shownKey(x.predicate).toLowerCase() === key &&
          x.id !== f.instead &&
          (!isUnnamed || plain(nameOf(x.value)) === plain(nameOf(f.value))) &&
          // Of two doses in one breath each may have its own time of day.
          !(kind?.many === true && x.source === f.source && isTimed(x.value) && isTimed(f.value)) &&
          !(kind?.many === true && areApart(x.value, f.value)),
      );
  }
  /** Of what the owner said of one thing the row that says the same as a fact, else what they said last. */
  #counts(r: Reader, sides: readonly Fact[], f: NewFact): Fact | null {
    const same = sides.find((x) => this.same(r, x.value, f.value));
    const [last = null] = sides.toSorted((a, b) => this.saidAt(r, b) - this.saidAt(r, a) || b.n - a.n);
    return same ?? last;
  }
  /** Whether something was said after this row that may not hold beside it. */
  #isBehind(r: Reader, f: Fact): boolean {
    const at = this.saidAt(r, f);
    return lineOf(r, f.id)
      .flatMap((id) => this.read(r, id) ?? [])
      .some((x) => x.id !== f.id && x.validTo === null && x.value !== NONE_VALUE && this.saidAt(r, x) > at);
  }
  #tieAll(t: Tx, rows: readonly Fact[], id: string, { from }: NewFact): void {
    for (const row of rows) this.tie(t, row.id, id, from);
  }
  /**
   * Two rows that speak of one thing and may not both hold: neither ends by it, and recall gives them together. `from`:
   * the day from which the second one holds.
   */
  tie(t: Tx, id: string, by: string, from: Day | null = null): void {
    const [row, now] = [this.read(t, id), this.read(t, by)];
    if (row === null || now === null || row.id === now.id) return;
    if ([row, now].some((f) => f.validTo !== null && isTakenBack(t, f.id))) return;
    if (this.same(t, row.value, now.value) && isOneMatter(row, now)) return;
    const [a, b] = [this.saidAt(t, row), this.saidAt(t, now)];
    const isFirst = a === b ? row.n < now.n : a < b;
    const [older, newer] = isFirst ? [row.id, now.id] : [now.id, row.id];
    tie(t, { older, newer, from }, this.#p.clock.now());
  }
  /** Both hold, as the owner has said. */
  untie(t: Tx, id: string, by: string): void {
    const all = (x: string): string[] => [x, ...this.before(t, x).map((f) => f.id)];
    untie(t, all(id), all(by));
  }

  /** The row that a fact names as the one whose place it takes: of the same subject, place and kind, or none. */
  #ending(r: Reader, f: NewFact): Fact | null {
    const row = f.instead === undefined ? null : this.read(r, f.instead);
    return row !== null && row.validTo === null && isOneMatter(row, f) ? row : null;
  }
  /** Whether what stands under the key of a new fact says something else and was not named by it. */
  #isKept(r: Reader, there: Fact | null, f: NewFact): boolean {
    return (
      there !== null &&
      there.origin === 'owner' &&
      there.id !== f.instead &&
      there.value !== NONE_VALUE &&
      !this.isHidden(r, there.id)
    );
  }
  #freeKey(r: Reader, f: NewFact): string {
    let predicate = f.predicate;
    while (this.inForce(r, { ...f, predicate }) !== null) predicate = besideKey(predicate, f.value);
    return predicate;
  }

  /** Ends a row in favour of another one that says the same thing, as the owner has told. */
  end(t: Tx, id: string, by: string, runId?: string): void {
    const [row, now] = [this.read(t, id), this.read(t, by)];
    if (row === null || now === null || row.validTo !== null || row.id === now.id || !isOneMatter(row, now))
      return;
    t.prepare('UPDATE facts SET valid_to = ?, superseded_by = ? WHERE id = ?').run([
      ...[this.#overAt(t, row, Math.max(row.validFrom, now.validFrom)), by, id],
    ]);
    this.confirm(t, by);
    this.audit(t, { op: 'replace', target: id, after: by, origin: 'owner', runId });
    if (!this.same(t, row.value, now.value)) this.#p.replaced?.(t, row, now);
  }

  /**
   * A sentence that code kept as it stood gives way to the rows that a reading has made of it since, or `stays` beside
   * them. The database lets a row of the owner end only for one of its own kind, so an empty one, over from the start,
   * stands between the sentence and each of them.
   */
  giveWay(t: Tx, id: string, by: readonly string[], { stays = false } = {}): void {
    const row = this.read(t, id);
    const made = by.flatMap((x) => (x === id ? [] : (this.read(t, x) ?? [])));
    if (row === null || row.validTo !== null || made.length === 0) return;
    const { kind, scope, space, subject, predicate, origin, labels, sensitive, knownTo, knownBy } =
      asNew(row);
    const [first] = made.map((now) => {
      const at = Math.max(row.validFrom, now.validFrom);
      const between = this.#insert(
        t,
        {
          ...{ kind: kind === 'promise' ? 'fact' : kind, scope, space, subject, predicate, origin, labels },
          ...{ sensitive, knownTo, knownBy, unsure: false, value: NONE_VALUE, validFrom: at },
          source: row.source ?? '',
        },
        at,
        now.id,
      );
      return { at, between, by: now.id };
    });
    if (stays || first === undefined) return;
    t.prepare('UPDATE facts SET valid_to = ?, superseded_by = ? WHERE id = ?').run([
      ...[first.at, first.between, id],
    ]);
    this.audit(t, { op: 'replace', target: id, after: first.by, origin: 'owner' });
  }

  /** The same value if already known, otherwise the newest side in this scope. */
  matching(r: Reader, f: NewFact): Fact | null {
    return this.#counts(r, this.#sides(r, f), f) ?? this.inForce(r, f);
  }
  /** Whether this is among what holds of its key, also as one of two values that nobody has settled. */
  isKnown(r: Reader, f: NewFact): boolean {
    const there = this.matching(r, f);
    return there !== null && !this.isHidden(r, there.id) && this.same(r, there.value, f.value);
  }
  /** The fact in force that says something else of the same thing, for the owner to decide between the two. */
  against(r: Reader, f: NewFact): Fact | null {
    const there = this.matching(r, f) ?? this.#ofOwner(r, f);
    return there === null || this.isHidden(r, there.id) || this.same(r, there.value, f.value) ? null : there;
  }

  #cleaned(t: Tx, f: NewFact): NewFact {
    const thread = threadOfMessage(t, f.source) ?? threadOfRun(t, f.runId);
    const clean = (text: string): string => {
      const { text: left, hits } = this.#p.redactor().redact(text, 'store', { thread });
      // A secret has its place in the vault, and what is left of such a sentence says nothing (R-304).
      if (hits.length > 0 || left.search(PLACEHOLDERS) >= 0 || holdsSecret(left))
        throw new XinuError('invalid_argument', 'a secret is not kept as a fact');
      return left.trim();
    };
    const value = clean(f.value);
    if (value === '' || value.length > MOST_VALUE)
      throw new XinuError('invalid_argument', 'the value of a fact is empty or too long');
    // Also in one name together, where neither half looks like a secret.
    clean(`${f.subject} ${spoken(f.predicate)} is ${f.value}`);
    clean(spoken(f.predicate));
    if (f.sensitive && f.scope === 'owner')
      throw new XinuError('invalid_argument', 'a sensitive fact belongs to one space');
    return {
      ...f,
      ...{ value, subject: clean(f.subject), predicate: f.predicate.trim() },
      ...(f.reason === undefined ? {} : { reason: clean(f.reason) }),
    };
  }

  /** A fact of the owner about the same thing, in any scope that lies over or beside this one. */
  #ofOwner(r: Reader, f: NewFact): Fact | null {
    const last = this.#counts(r, this.#sides(r, f, true), f);
    if (last !== null) return last;
    const row = r
      .prepare(
        `SELECT * FROM facts WHERE origin = 'owner' AND valid_to IS NULL AND subject = ? COLLATE NOCASE
           AND predicate = ? COLLATE NOCASE AND (scope = 'owner' OR space IS ? OR ? = 'owner') LIMIT 1`,
      )
      .get([f.subject, f.predicate, f.space, f.scope]);
    return row === undefined ? null : factOf(row);
  }

  /** The same thing said again makes no second row. The owner who says it to another bot lets that one know it too. */
  #again(t: Tx, there: Fact, f: NewFact): Kept {
    if (f.origin === 'owner' && (f.saidAt ?? f.validFrom) > this.saidAt(t, there)) this.confirm(t, there.id);
    t.prepare('UPDATE facts SET confidence = min(1, confidence + 0.1) WHERE id = ?').run([there.id]);
    if (f.origin === 'owner' && there.scope.startsWith('space:')) {
      // With whose words did it, so that it can be taken back with them.
      const { knownTo, source, runId } = f;
      if (f.knownBy === 'owner')
        this.audience(
          t,
          [there.id],
          knownTo === null ? { to: 'all' } : only(knownTo),
          'owner',
          source,
          runId,
        );
      else if (knownTo !== null) this.widen(t, [there.id], knownTo, 'told_again', runId, source);
    }
    return { status: 'duplicate', id: there.id };
  }

  #replace(t: Tx, there: Fact | null, f: NewFact): Kept {
    if (f.validTo !== undefined) return { status: 'applied', id: this.#insert(t, f, f.validTo) };
    if (there === null) return { status: 'applied', id: this.#insert(t, f, null) };
    // Who knew the old value knows the new one, and so does the bot that was told, unless the owner has said who may.
    const next =
      f.knownBy === 'owner' || !there.scope.startsWith('space:') ? f : { ...f, ...knowingOf(there, f) };
    // Since when it is so may lie before the day on which the old one was heard of.
    const from = f.saidAt === undefined ? Math.max(f.validFrom, there.validFrom) : f.validFrom;
    const at = Math.max(from, there.validFrom);
    return this.#succeed(t, there, { ...next, validFrom: from }, at);
  }
  #succeed(t: Tx, there: Fact, f: NewFact, at: number): Kept {
    const id = this.#insert(t, f, at);
    t.prepare('UPDATE facts SET valid_to = ?, superseded_by = ? WHERE id = ?').run([
      ...[this.#overAt(t, there, at), id, there.id],
    ]);
    t.prepare('UPDATE facts SET valid_to = NULL WHERE id = ?').run([id]);
    this.audit(t, { op: 'replace', target: there.id, after: id, origin: f.origin, runId: f.runId });
    const now = this.read(t, id);
    if (now !== null && !this.same(t, there.value, now.value)) this.#p.replaced?.(t, there, now);
    return { status: 'applied', id, replaced: there.id };
  }
  /** When a row is over. One that the owner had taken back was so at no time, and stands beside nothing any longer. */
  #overAt(t: Tx, row: Fact, at: number): number {
    if (!isTakenBack(t, row.id)) return at;
    const beside = tiesOf(t, [row.id]).flatMap((x) => [x.older, x.newer]);
    untie(t, [row.id], beside);
    return row.validFrom;
  }
  /** The owner took back what had brought this row: until they say so again, it was never so. */
  takeBack(t: Tx, id: string): void {
    this.audit(t, { op: TAKEN_BACK, target: id, origin: 'owner' });
  }
  /** The owner says that this is so, whatever they had taken back before. */
  confirm(t: Tx, id: string): void {
    if (isTakenBack(t, id)) this.audit(t, { op: CONFIRMED, target: id, origin: 'owner' });
  }
  /** Whether a row can hold again in the place of what holds now: the owner may have said something new of it since. */
  canRestore(r: Reader, was: string, now: string): boolean {
    const old = this.read(r, was);
    const there = old === null ? null : this.inForce(r, old);
    return there === null || there.id === now;
  }
  /**
   * The owner takes an end back: what was, holds again just as it was, and what had taken its place stands beside it. A
   * row that was replaced stays, so both are copies. `stood`: the row that stood beside it until then, which comes back
   * instead, under its own subject and key, where the other one got something from it.
   */
  restore(t: Tx, was: string, now: string, stood = now): { back: string; beside: string | null } {
    const [old, there, own] = [this.read(t, was), this.read(t, now), this.read(t, stood)];
    if (old === null || there === null || there.validTo !== null || this.current(t, old.id)?.id !== there.id)
      throw new XinuError('conflict', 'it has changed since');
    if (!this.canRestore(t, was, now))
      throw new XinuError('conflict', 'you have said something new of this since, so it stays as it is');
    if (this.isHidden(t, old.id)) throw new XinuError('not_found', 'the owner had this forgotten');
    // What the owner has had forgotten in between does not come back beside it.
    const isGone =
      there.value === NONE_VALUE || own === null || [there, own].some((f) => this.isHidden(t, f.id));
    const { id } = this.#succeed(t, there, asNew(old), Math.max(old.validFrom, there.validFrom));
    // What was taken back was never so, and is told to nobody as an earlier value.
    untie(t, [was], [now]);
    this.#staysInDoubt(t, old.id, id);
    if (isGone) return { back: id, beside: null };
    const next = asNew(own);
    // About somebody or something else it was over by a row of its own.
    const over = own.id === there.id ? null : this.current(t, own.id);
    const beside =
      over?.value === NONE_VALUE && own.supersededBy === over.id
        ? this.#succeed(t, over, next, Math.max(own.validFrom, over.validFrom)).id
        : this.#insert(t, { ...next, predicate: this.#freeKey(t, next) }, null);
    this.#staysInDoubt(t, own.id, beside);
    return { back: id, beside };
  }
  /** A row that is made of another one, and says no more than it, is as much in doubt. */
  #staysInDoubt(t: Tx, was: string, now: string): void {
    if (inDoubt(t, [was]).size > 0) this.audit(t, { op: IN_DOUBT, target: now, origin: 'system' });
  }
  /**
   * These have just been forgotten. What had ended only because an answer of a model said that their words end it, holds
   * again, unless the owner has said something else since. Whether it still is so, only the owner knows.
   */
  forgotten(t: Tx, refs: readonly string[]): void {
    const ends = endedByAnswer(t);
    const ended = (id: string): string[] => ends.get(id) ?? [];
    // One that is forgotten too gives way to what it had ended itself.
    const shown = (id: string): string[] => (this.isHidden(t, id) ? ended(id).flatMap(shown) : [id]);
    for (const id of new Set(refs.flatMap(ended).flatMap(shown))) {
      const now = this.current(t, id);
      const isOver = now?.value === NONE_VALUE && this.read(t, id)?.supersededBy === now.id;
      if (now === null || now.id === id || !(isOver || this.isHidden(t, now.id))) continue;
      if (!this.canRestore(t, id, now.id)) continue;
      const { back } = this.restore(t, id, now.id);
      if (inDoubt(t, [back]).size === 0) this.audit(t, { op: IN_DOUBT, target: back, origin: 'system' });
    }
  }
  /** The owner has taken that back: both stand, as only that answer had settled which of them does. */
  remembered(t: Tx, refs: readonly string[]): void {
    const ends = endedByAnswer(t);
    for (const ref of refs) {
      const now = ends.has(ref) ? this.current(t, ref) : null;
      if (now === null || now.id === ref || [ref, now.id].some((id) => this.isHidden(t, id))) continue;
      const isBack = (ends.get(ref) ?? [])
        .flatMap((id) => this.read(t, id) ?? [])
        .some((f) => f.source === now.source && f.predicate === now.predicate && f.value === now.value);
      if (!isBack || !this.canRestore(t, ref, now.id)) continue;
      const { back, beside } = this.restore(t, ref, now.id);
      if (beside !== null) this.tie(t, back, beside);
    }
  }

  /** The other names of its subject and the words for its day, for the index alone. */
  #searchTerms(r: Reader, f: NewFact): string {
    const names = r
      .prepare(
        `SELECT e.name, e.handles FROM entities e JOIN entities own ON own.space = e.space
           AND (e.id = own.id OR e.merged_into = own.id OR own.merged_into = e.id)
         WHERE own.space IS ? AND own.name = ? COLLATE NOCASE`,
      )
      .all([f.space, f.subject])
      .map((e) => String(e['name']));
    const day = dayIn(f.validFrom, this.#p.zone(r));
    return [...new Set(names), whenWords(day)].join(' ');
  }

  #insert(t: Tx, f: NewFact, validTo: number | null, supersededBy: string | null = null): string {
    const id = this.#p.newId('fct');
    t.prepare(
      `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, reason, due, open, valid_from, valid_to,
         superseded_by, origin, labels, sensitivity, known_to, known_by, unsure, vault_ref, source_msg, confidence, search_terms,
         created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, f.kind, f.scope, f.space, f.subject, f.predicate, f.value, f.reason ?? null, f.due ?? null],
      ...[f.kind === 'promise' ? 1 : null, f.validFrom, validTo, supersededBy, f.origin],
      JSON.stringify(f.space === null ? f.labels : unionLabels(f.labels, spaceLabel(f.space))),
      f.sensitive ? 'sensitive' : 'normal',
      f.knownTo === null || !f.scope.startsWith('space:') ? null : JSON.stringify(f.knownTo),
      ...[f.knownBy, f.unsure ? 1 : 0, f.vaultRef ?? null, f.source, f.unsure ? 0.5 : 0.9],
      ...[this.#searchTerms(t, f), this.#p.clock.now()],
    ]);
    this.#p.arrived(t, id);
    return id;
  }

  #propose(t: Tx, f: NewFact, against: Fact | null): Kept {
    const target = JSON.stringify({
      scope: f.scope,
      space: f.space,
      subject: f.subject,
      predicate: f.predicate,
    });
    const same = t
      .prepare(
        "SELECT id FROM proposals WHERE kind = 'fact' AND target = ? AND diff = ? AND state <> 'lapsed'",
      )
      .get([target, f.value]);
    if (same !== undefined) return { status: 'duplicate', id: String(same['id']) };
    const id = this.#p.newId('prp');
    const now = this.#p.clock.now();
    const tainted = f.origin === 'untrusted' || f.origin === 'imported' || f.labels.untrusted;
    const { labels, sensitive, kind, reason } = f;
    const run = t.prepare('SELECT bot, thread_id FROM runs WHERE id = ?').get([f.runId ?? '']);
    const source: JsonObject = {
      ...{ sourceId: f.source, labels: { ...labels }, sensitive, kind },
      ...(reason === undefined ? {} : { reason }),
      ...(f.runId === undefined ? {} : { runId: f.runId }),
      ...(run === undefined ? {} : { bot: String(run['bot']), threadId: String(run['thread_id']) }),
    };
    const digest = sha256Hex(canonicalJson({ kind: 'fact', target, change: f.value }));
    t.prepare(
      `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, contradicts, wanted_count, state, change,
         digest, created_at)
       VALUES (?, 'fact', ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?)`,
    ).run([
      ...[id, target, f.value, f.origin, JSON.stringify(source), tainted ? 1 : 0, against?.id ?? null],
      ...[JSON.stringify(f), digest, now],
    ]);
    t.append({
      type: 'proposal.created',
      payload: {
        proposal: {
          ...{ id, kind: 'fact', target, diff: f.value, origin: f.origin, source, tainted, state: 'open' },
          ...(against === null ? {} : { contradicts: against.id }),
          createdAt: now,
        },
      },
    });
    return { status: 'queued', id };
  }

  /** Of a promise that was kept or is off: it leaves the kept places and stays findable. */
  close(t: Tx, id: string, origin: Origin): void {
    t.prepare('UPDATE facts SET open = 0 WHERE id = ? AND open = 1').run([id]);
    this.audit(t, { op: 'promise_closed', target: id, origin });
  }

  // -- Who knows it

  /**
   * The only writer of `known_to`, with the audit row that the database asks for. What the owner has said of a row, no
   * rule changes; `undo` takes that audit row back.
   */
  audience(
    t: Tx,
    refs: readonly string[],
    a: Audience,
    cause: AudienceCause,
    messageId?: string,
    runId?: string,
  ): { auditId: string } {
    const knownTo = a.to === 'all' ? null : [a.bot];
    return this.#audience(t, refs, () => knownTo, cause, { messageId, runId });
  }
  /** Of a fact that holds in every space the owner says that one bot alone shall know it: from now on it is of that space. */
  narrow(t: Tx, f: Fact, to: { bot: string; space: string }, m: { id: string; at: number }): void {
    const { kind, subject, predicate, value, origin, labels, sensitive, unsure } = f;
    const { id } = this.#replace(t, f, {
      ...{ kind, subject, predicate, value, origin, labels, sensitive, unsure },
      ...{ scope: `space:${to.space}`, space: to.space, knownTo: [to.bot], knownBy: 'owner' },
      ...{ validFrom: m.at, source: f.source ?? m.id },
    });
    this.#staysInDoubt(t, f.id, id);
  }
  /** Adds bots to those that know the rows. */
  widen(
    t: Tx,
    refs: readonly string[],
    bots: readonly string[],
    cause: AudienceCause,
    runId?: string,
    messageId?: string,
  ): { auditId: string } {
    const next = (f: Fact): string[] | null =>
      f.knownTo === null ? null : [...new Set([...f.knownTo, ...bots])];
    return this.#audience(t, refs, next, cause, { runId, messageId });
  }
  /** Of a bot that goes: what only it knew and is not sensitive, every bot of the space knows from now on (R-122). */
  without(t: Tx, refs: readonly string[], bot: string): { auditId: string } {
    const left = (f: Fact): string[] | null =>
      f.sensitive ? (f.knownTo ?? []).filter((b) => b !== bot) : null;
    return this.#audience(t, refs, left, 'removed');
  }

  #audience(
    t: Tx,
    refs: readonly string[],
    next: (f: Fact) => string[] | null,
    cause: AudienceCause,
    by: Said = {},
  ): { auditId: string } {
    const facts = refs.map((id) => {
      const f = this.read(t, id);
      if (f === null || f.validTo !== null) throw new XinuError('not_found', 'no such fact is in force');
      if (!f.scope.startsWith('space:'))
        throw new XinuError('unsupported', 'only what belongs to a space has a list of bots');
      return f;
    });
    if (new Set(facts.map((f) => f.space)).size > 1)
      throw new XinuError('invalid_argument', 'these belong to different spaces');
    const after = facts
      .filter((f) => cause === 'owner' || cause === 'removed' || f.knownBy !== 'owner')
      .map((f) => ({ f, knownTo: next(f), by: cause }) as const)
      // Said again by the owner or found already: nothing to write down.
      .filter(({ f, knownTo, by }) => by !== f.knownBy || !sameList(knownTo, f.knownTo));
    return this.#know(
      t,
      facts,
      after.map(({ f, knownTo, by }) => ({ id: f.id, knownTo, by })),
      cause,
      by,
    );
  }

  #know(
    t: Tx,
    facts: readonly Fact[],
    after: readonly { id: string; knownTo: string[] | null; by: Fact['knownBy'] }[],
    cause: string,
    { runId, messageId }: Said = {},
  ): { auditId: string } {
    const before = facts.map((f) => ({ id: f.id, knownTo: f.knownTo, by: f.knownBy }));
    const shown = (l: readonly { id: string; knownTo: string[] | null; by: string }[]): string =>
      JSON.stringify(Object.fromEntries(l.map(({ id, knownTo, by }) => [id, { knownTo, by }])));
    const auditId = this.audit(t, {
      ...{ op: 'audience', target: JSON.stringify({ refs: facts.map((f) => f.id), cause, messageId }) },
      ...{ before: shown(before.filter((b) => after.some((a) => a.id === b.id))), after: shown(after) },
      ...{ origin: 'owner', runId },
    });
    const set = t.prepare('UPDATE facts SET known_to = ?, known_by = ? WHERE id = ?');
    for (const a of after) set.run([a.knownTo === null ? null : JSON.stringify(a.knownTo), a.by, a.id]);
    return { auditId };
  }

  undoAudience(t: Tx, auditId: string): { auditId: string } {
    const row = t
      .prepare("SELECT before, after FROM memory_audit WHERE id = ? AND op = 'audience'")
      .get([auditId]);
    if (row === undefined) throw new XinuError('not_found', 'no such change');
    const was = JSON.parse(String(row['before'])) as Record<string, Known>;
    const then = JSON.parse(String(row['after'])) as Record<string, Known>;
    const facts = Object.keys(was).map((id) => {
      const f = this.read(t, id);
      const set = then[id];
      if (f === null || set === undefined || set.by !== f.knownBy || !sameList(set.knownTo, f.knownTo))
        throw new XinuError('conflict', 'who knows it has changed since');
      return f;
    });
    const back = facts.map((f) => ({ id: f.id, ...(was[f.id] as Known) }));
    return this.#know(t, facts, back, 'undo');
  }

  // -- What was done

  audit(t: Tx, a: Noted): string {
    return note(t, a, this.#p.clock.now());
  }

  /** What was kept from a message, in the order it was. */
  fromMessage(r: Reader, messageId: string): Fact[] {
    return r
      .prepare(`SELECT * FROM facts WHERE source_msg = ? AND id NOT IN (${HIDDEN}) ORDER BY n`)
      .all([messageId])
      .map(factOf);
  }
}

/** Where a change was asked for. */
interface Said {
  runId?: string | undefined;
  /** The words that asked for it: a message, or what a device sent from the sheet. */
  messageId?: string | undefined;
}
interface Noted {
  op: string;
  target: string;
  before?: string;
  after?: string;
  origin: Origin;
  runId?: string | undefined;
}
/** A line in the log of what was done to memory. */
export function note(t: Tx, a: Noted, now: number): string {
  const id = `mad_${randomUUID()}`;
  t.prepare(
    `INSERT INTO memory_audit (id, op, target, before, after, origin, run_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([id, a.op, a.target, a.before ?? null, a.after ?? null, a.origin, a.runId ?? null, now]);
  return id;
}
/** What an answer of a model has ended, by the row that was kept from the words. */
function endedByAnswer(r: Reader): ReadonlyMap<string, string[]> {
  const all = r
    .prepare('SELECT target, after FROM memory_audit WHERE op = ? ORDER BY rowid')
    .all([ENDED_BY_ANSWER]);
  const by = Map.groupBy(all, (x) => String(x['after']));
  return new Map([...by].map(([id, of]) => [id, of.map((x) => String(x['target']))]));
}
export const noted = (r: Reader, op: string, target: string): boolean =>
  r.prepare('SELECT 1 AS n FROM memory_audit WHERE op = ? AND target = ?').get([op, target]) !== undefined;

/** As SQLite's NOCASE compares, which knows no other letters than these. */
const noCase = (text: string): string => text.replace(/[A-Z]+/g, (w) => w.toLowerCase());
/** What one row can end of another, as the database guards it too: the subject, the place and the kind of thing. */
const isOneMatter = (a: Key, b: Key): boolean =>
  a.scope === b.scope &&
  noCase(a.subject) === noCase(b.subject) &&
  a.predicate.split('/')[0]?.toLowerCase() === b.predicate.split('/')[0]?.toLowerCase();

/**
 * Whether the owner has said it themselves. What they only said yes to came from elsewhere, and can go with where it came
 * from. Once they say it, it is a row of their own.
 */
export const isTheirWord = (f: Fact): boolean =>
  f.origin === 'owner' && f.source?.startsWith('prp_') !== true;
/** Whether the same value comes with something new: another day, a reason, a promise that stands again, a guess now sure. */
const hasNews = (there: Fact, f: NewFact): boolean =>
  (f.due !== undefined && f.due !== there.due) ||
  (f.reason !== undefined && plain(f.reason) !== plain(there.reason ?? '')) ||
  (f.kind === 'promise' && there.open === false) ||
  (there.unsure && !f.unsure);
/** The new saying of it, with what the old one knew beside. */
function renewed(there: Fact, f: NewFact): NewFact {
  const reason = f.reason ?? there.reason;
  // The day of a promise that was kept is over with it.
  const due = f.due ?? (there.open === false ? null : there.due);
  return {
    ...f,
    ...(there.kind === 'promise' ? { kind: 'promise' } : {}),
    ...(reason === null ? {} : { reason }),
    ...(due === null ? {} : { due }),
    ...{
      sensitive: f.sensitive || (there.sensitive && f.scope !== 'owner'),
      unsure: f.unsure && there.unsure,
    },
  };
}

/** Who knows a new value that comes without a word about it. */
function knowingOf(there: Fact, f: NewFact): Pick<NewFact, 'knownTo' | 'knownBy'> {
  if (isApart(there, f)) return f;
  if (there.knownTo === null) return f.sensitive ? f : { knownTo: null, knownBy: there.knownBy };
  const both = f.knownTo === null ? null : [...new Set([...there.knownTo, ...f.knownTo])];
  return { knownTo: both, knownBy: f.sensitive ? f.knownBy : there.knownBy };
}

/** Something protected that is not the very thing of a row: whoever knows that one does not for that know this. */
const isApart = (there: Fact, f: NewFact): boolean => f.sensitive && !isOneKey(there.predicate, f.predicate);

type Known = { knownTo: string[] | null; by: Fact['knownBy'] };
const only = (bots: readonly string[]): Audience => ({ to: 'bot', bot: bots[0] ?? '' });
const sameList = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  JSON.stringify(a === null ? null : [...a].sort()) === JSON.stringify(b === null ? null : [...b].sort());
const spaceLabel = (space: string): Labels => ({
  ...{ spaces: [space], private: false, untrusted: false, privateSources: [] },
});

/** The content of a row, for a row of its own. */
function asNew(f: Fact): NewFact {
  const { kind, scope, space, subject, predicate, value, reason, due, validFrom, origin, labels } = f;
  const { sensitive, knownTo, knownBy, unsure, vaultRef, source } = f;
  return {
    ...{ kind, scope, space, subject, predicate, value, validFrom, origin, labels, sensitive },
    ...{ knownTo, knownBy, unsure, source: source ?? '' },
    ...(reason === null ? {} : { reason }),
    ...(due === null ? {} : { due }),
    ...(vaultRef === null ? {} : { vaultRef }),
  };
}
