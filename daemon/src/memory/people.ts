import type { EntityOther, Json, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Handle, partOf } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import { handleOf } from '../policy/case.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { namesHandle, sameHandle } from '../voices/addresses.ts';
import { namedLike, takenFor } from '../voices/relations.ts';
import { note, noted } from './ledger.ts';
import { type ContactCard, type Holder, addressesOn, meantBy, nameOn } from './people-cards.ts';
import {
  type Entry,
  type KnownHandle,
  cardRef,
  cardsOf,
  entriesIn,
  forgotten,
  handleFrom,
  heldBy,
  isAmong,
  isOfCard,
  isSame,
  joined,
  knownIn,
  letGoBy,
  saidOf,
  textOfEntries,
  without,
} from './people-handles.ts';
import { areBothGiven, calledIn, isGiven, nameOfBoth, rank, sourceOf } from './people-names.ts';
import {
  type JoinedRow,
  type Kept,
  type Parts,
  type Side,
  type Step,
  partsOf,
  saidOfAll,
} from './people-parts.ts';

export type { ContactCard } from './people-cards.ts';
export { handleFrom, isSame } from './people-handles.ts';

/** Somebody the owner has to do with, in one space (rule 17). The same human in the other space is another row. */
export interface Person {
  entityId: string;
  name: string;
  handles: KnownHandle[];
  audience: string | null;
  audienceConfirmed: boolean;
  voicePin: string | null;
}
/** Somebody as they would be after a split. */
export interface PersonPart extends Omit<Person, 'entityId'> {
  /** Null: there is no record of them yet. */
  entityId: string | null;
}
/** Where people are looked for, and where their addresses come from. */
export interface PeopleContext {
  space: string;
  /** For the purge of an account. */
  privateSources?: readonly string[];
  /** The address book that a card comes from. */
  account?: string;
}
/** What is known beside the name when several people have it (rule 23). */
export interface Hints {
  /** The addresses of whoever takes part in the conversation at hand. */
  thread?: readonly string[];
  /** Whether an address is one of the channel that was asked for. */
  channel?: (handle: string) => boolean;
}
export interface FromCard {
  person: Person | null;
  /** Addresses of this card that somebody with another name has already, such as the telephone of a household. */
  shared: { handle: string; with: string }[];
  /** Whom the card may be about as well. Only the owner can say it: their names do not agree, or they said who one of them is. */
  maybe: Person[];
}
type JoinedFn = (t: Tx, ctx: { space: string }, entityId: string, added: Handle[]) => void;

export interface People {
  find(r: Reader, ctx: PeopleContext, query: string): Person[];
  all(r: Reader, ctx: PeopleContext): Person[];
  spaceOf(r: Reader, entityId: string): string;
  byHandle(r: Reader, ctx: PeopleContext, h: Handle): Person | null;
  /** Whoever this id stands for now: a row that was joined to another follows it. */
  get(r: Reader, ctx: PeopleContext, entityId: string): Person | null;
  /** Null for an address of the owner, who is never somebody else. */
  ensure(t: Tx, ctx: PeopleContext, h: Handle, name: string | null, origin: Origin): Person | null;
  /** The person of a card in the owner's address book: rows that share an address with it are joined (rule 19). */
  ofCard(t: Tx, ctx: PeopleContext, card: ContactCard): FromCard;
  /** Lets go of the addresses that the cards of an address book have no more. `cards`: those of the book that are asked for. */
  refresh(
    t: Tx,
    ctx: PeopleContext & { account: string },
    cards: (refs: ReadonlySet<string>) => ReadonlyMap<string, ContactCard>,
    isWhole: boolean,
  ): void;
  /** `name`: whose stands where the owner gave each of the two one, as they say. Without it, that of `into`. */
  merge(t: Tx, into: string, from: string, by: 'owner' | 'code', name?: 'into' | 'from'): Person;
  /** The owner gave each of these two a name of its own, so they are asked which one stands. */
  haveTwoNames(r: Reader, a: string, b: string): boolean;
  /** One address of somebody belongs to somebody else, as the owner says. */
  give(t: Tx, into: string, h: Handle): Person;
  sameName(r: Reader, ctx: PeopleContext, h: Handle, shown: string): Person | null;
  /** The owner has said that these are two: a person, and another one or an address. They are not asked again. */
  apart(t: Tx, entityId: string, other: string): void;
  areApart(r: Reader, entityId: string, other: string): boolean;
  /**
   * The owner only. Gives the other one of the two, who is not of this id: whoever was joined comes back, with the addresses
   * that were not picked where the owner picked those of the one at hand.
   */
  split(t: Tx, entityId: string, handles: Handle[]): Person;
  /** What `split` would make of them, and it changes nothing. */
  parts(r: Reader, entityId: string, handles: readonly Handle[]): { picked: PersonPart; rest: PersonPart };
  /** What each of them consists of, as a text that is another one as soon as anything of it changes. By their ids. */
  states(r: Reader, all: readonly Person[]): ReadonlyMap<string, string>;
  /** The owner only. */
  pinVoice(t: Tx, entityId: string, voice: string | null): Person;
  narrow(r: Reader, ctx: PeopleContext, matches: readonly Person[], hints?: Hints): Person[];
  onJoined(fn: JoinedFn): void;
}
declare module '../host.ts' {
  interface PortMap {
    people: People;
  }
}

const RECENT_MS = 90 * 24 * 60 * 60_000;
const SELECT = "SELECT * FROM entities WHERE kind = 'person'";

export const personOf = (row: Row): Person => ({
  ...{ entityId: String(row['id']), name: String(row['name']) },
  handles: entriesIn(row['handles']).map(knownIn),
  audience: typeof row['audience'] === 'string' ? row['audience'] : null,
  audienceConfirmed: row['audience_confirmed'] === 1,
  voicePin: typeof row['voice_pin'] === 'string' ? row['voice_pin'] : null,
});

/** How each address book calls somebody, by its account. */
type CardNames = Readonly<Record<string, string>>;
const cardNamesOf = (row: Row): CardNames => JSON.parse(String(row['card_names'])) as CardNames;

const holderOf = (row: Row): Holder => {
  const p = personOf(row);
  return {
    ...{ id: p.entityId, name: p.name, entries: entriesIn(row['handles']) },
    isStranger: row['origin'] === 'untrusted',
    isConfirmed: p.audienceConfirmed || p.voicePin !== null,
    isGiven: isGiven(calledIn(row)),
  };
};
/** What a join or a split has changed, for the way back. */
const keptOf = (row: Row): Kept => {
  const { audience, audienceConfirmed, voicePin, name } = personOf(row);
  return {
    ...{ audience, audienceConfirmed, voicePin, name },
    ...{ origin: row['origin'] as Origin, beforeCard: beforeOf(row) },
    handles: JSON.parse(String(row['handles'])) as Json[],
  };
};
const partIn = ({ id, entries, name, audience, audienceConfirmed, voicePin }: Side): PersonPart => ({
  ...{ entityId: id, name, audience, audienceConfirmed, voicePin, handles: entries.map(knownIn) },
});

export interface PeopleParts {
  clock: Clock;
  newId: NewId;
  /** The addresses of the owner in a space. */
  own: (r: Reader, space: string) => readonly string[];
  /** Two confirmed answers to who somebody is, and only the owner can say which holds. */
  divided: (t: Tx, space: string, p: Person, said: string[]) => void;
}

/** The people of the owner, by their addresses. Nobody is joined for having the name of somebody else. */
export class StoredPeople implements People {
  readonly #p: PeopleParts;
  readonly #joined: JoinedFn[] = [];
  constructor(p: PeopleParts) {
    this.#p = p;
  }
  onJoined(fn: JoinedFn): void {
    this.#joined.push(fn);
  }

  // -- Looking

  #rows(r: Reader, space: string): Row[] {
    return r.prepare(`${SELECT} AND space = ? AND merged_into IS NULL ORDER BY created_at, id`).all([space]);
  }
  #row(r: Reader, id: string): Row {
    let row = r.prepare(`${SELECT} AND id = ?`).get([id]);
    // A join keeps every chain one step long. The second look is for a row that an older version wrote.
    for (let n = 0; n < 8 && typeof row?.['merged_into'] === 'string'; n += 1)
      row = r.prepare(`${SELECT} AND id = ?`).get([row['merged_into']]);
    if (row === undefined) throw new XinuError('not_found', 'there is no such person');
    return row;
  }
  get(r: Reader, { space }: PeopleContext, entityId: string): Person | null {
    try {
      const row = this.#row(r, entityId);
      return row['space'] === space ? personOf(row) : null;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
  /** Those among whom is whoever has one of these. The database looks first, for a search can bring many cards. */
  #near(r: Reader, space: string, handles: readonly Handle[]): Row[] {
    const parts = handles.map((h) => partOf(handleOf(h.value)));
    // What JSON or the database may write in another way is looked for in every row.
    if (!parts.every((x) => /^[\x20\x21\x23-\x5b\x5d-\x7e]+$/.test(x))) return this.#rows(r, space);
    return r
      .prepare(
        `${SELECT} AND space = ?1 AND merged_into IS NULL AND EXISTS (SELECT 1 FROM json_each(?2) p
           WHERE instr(lower(handles), lower(p.value)) > 0) ORDER BY created_at, id`,
      )
      .all([space, JSON.stringify(parts)]);
  }
  byHandle(r: Reader, { space }: PeopleContext, h: Handle): Person | null {
    return (
      this.#near(r, space, [h])
        .map(personOf)
        .find((p) => p.handles.some((x) => isSame(x, h))) ?? null
    );
  }
  all(r: Reader, { space }: PeopleContext): Person[] {
    return this.#rows(r, space)
      .map(personOf)
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }
  spaceOf(r: Reader, entityId: string): string {
    return String(this.#row(r, entityId)['space']);
  }
  /** By id, by address, or by a name. A name that a joined row had still finds them. */
  find(r: Reader, ctx: PeopleContext, query: string): Person[] {
    const asked = query.trim();
    if (asked === '') return [];
    if (asked.startsWith('ent_')) return [this.get(r, ctx, asked)].filter((p) => p !== null);
    const people = this.#rows(r, ctx.space).map(personOf);
    if (/@|^\+?[\d\s()./-]{6,}$/.test(asked)) {
      const h = handleFrom(asked);
      return people.filter((p) => p.handles.some((x) => isSame(x, h)));
    }
    const names = r
      .prepare(`SELECT name, merged_into FROM entities WHERE space = ? AND merged_into IS NOT NULL`)
      .all([ctx.space])
      .map((x) => ({ name: String(x['name']), of: String(x['merged_into']) }));
    const all = [...people.map((p) => ({ name: p.name, of: p.entityId })), ...names];
    const found = new Set(namedLike(all, asked).map((x) => x.of));
    return people.filter((p) => found.has(p.entityId));
  }
  sameName(r: Reader, ctx: PeopleContext, h: Handle, shown: string): Person | null {
    if (this.byHandle(r, ctx, h) !== null) return null;
    const [one, ...more] = takenFor(this.#rows(r, ctx.space).map(personOf), shown, '');
    return one === undefined || more.length > 0 || this.areApart(r, one.entityId, h.value) ? null : one;
  }
  narrow(r: Reader, ctx: PeopleContext, matches: readonly Person[], hints: Hints = {}): Person[] {
    const recent = writtenLately(r, ctx.space, this.#p.clock.now());
    return narrowed(matches, (p) => p.handles.map((h) => h.value), { ...hints, recent });
  }

  // -- Somebody new

  ensure(t: Tx, ctx: PeopleContext, h: Handle, name: string | null, origin: Origin): Person | null {
    if (this.#isOwn(t, ctx.space, h)) return null;
    const known = this.byHandle(t, ctx, h);
    if (known === null) return this.#insert(t, ctx, [h], name, origin);
    this.#learn(t, ctx, known.entityId, [], name, origin);
    return this.get(t, ctx, known.entityId);
  }
  #isOwn(r: Reader, space: string, h: Handle): boolean {
    return this.#p.own(r, space).some((own) => handleOf(own) === handleOf(h.value));
  }
  #insert(
    ...[t, ctx, handles, name, origin, names]: [
      ...[Tx, PeopleContext, Entry[], string | null, Origin],
      CardNames?,
    ]
  ): Person {
    const id = this.#p.newId('ent');
    const called = t.clean(name ?? handles[0]?.value ?? '', null);
    const known = names ?? (name === null || ctx.account === undefined ? {} : { [ctx.account]: called });
    t.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, card_names, created_at)
       VALUES (?, ?, 'person', ?, ?, 0, ?, ?, ?, ?)`,
    ).run([
      ...[id, ctx.space, called, textOfEntries(handles)],
      ...[origin, JSON.stringify(labelsFor(ctx, origin)), JSON.stringify(known), this.#p.clock.now()],
    ]);
    return personOf(this.#row(t, id));
  }
  /** What a better source says of somebody known: more addresses, and the name when it was a stranger's word until now. */
  #learn(
    t: Tx,
    ctx: PeopleContext,
    id: string,
    more: readonly Entry[],
    name: string | null,
    origin: Origin,
  ): void {
    const row = this.#row(t, id);
    // Where an address stands in the place of a name, there is none yet.
    const isNameless = entriesIn(row['handles']).some((h) => h.value === row['name']);
    const by = rank(origin) - rank(row['origin'] as Origin);
    const isBetter = name !== null && (by > 0 || (by === 0 && isNameless));
    if (!isBetter && more.length === 0) return;
    const entries = [...entriesIn(row['handles']), ...more];
    const labels = unionLabels(labelsIn(row), labelsFor(ctx, origin));
    t.prepare(
      'UPDATE entities SET name = ?, handles = ?, origin = ?, labels = ?, origin_before_card = ? WHERE id = ?',
    ).run([
      isBetter ? t.clean(name, null) : String(row['name']),
      textOfEntries(entries),
      isBetter ? origin : String(row['origin']),
      JSON.stringify({ ...labels, untrusted: !isBetter && row['origin'] === 'untrusted' }),
      isBetter ? beforeCard(row, origin, ctx.account) : beforeOf(row),
      String(row['id']),
    ]);
  }

  ofCard(t: Tx, ctx: PeopleContext, card: ContactCard): FromCard {
    const name = nameOn(card);
    const ref = cardRef(ctx.account ?? 'book', card.id);
    const given = addressesOn(card).filter((h) => !this.#isOwn(t, ctx.space, h));
    this.#letGo(t, ctx.space, ref, given);
    const holders = this.#near(t, ctx.space, given)
      .map(holderOf)
      .filter((p) => p.entries.some((h) => isAmong(given, h)));
    // Nobody but the card has said it, so it goes with the card.
    const ofRef = (h: Handle): Entry => ({ ...h, from: [ref] });
    const free = given.filter((h) => !holders.some((p) => isAmong(p.entries, h)));
    const [only] = holders;
    // Without a name it says nobody else has them, so whoever has one keeps it while this book does. Nobody is joined for it.
    if (name === null) this.#holdBy(t, ctx, holders, { ref, given, name });
    // It can only be about the one who has all of it.
    if (name === null && only !== undefined && holders.length === 1 && free.length === 0)
      return { person: this.get(t, ctx, only.id), shared: [], maybe: [] };

    const { theirs, isOne } = meantBy(name, holders, (id, other) => this.areApart(t, id, other));
    const shared = holders
      .filter((p) => !isOne || !theirs.includes(p))
      .flatMap((p) =>
        given.filter((h) => isAmong(p.entries, h)).map((h) => ({ handle: h.value, with: p.name })),
      );
    const people = (all: readonly Holder[]): Person[] => all.flatMap((p) => this.get(t, ctx, p.id) ?? []);
    const alone = (handles: readonly Handle[]): Person | null => {
      if (handles.length === 0) return null;
      const { entityId } = this.#insert(t, ctx, handles.map(ofRef), name, 'imported');
      return this.get(t, ctx, entityId);
    };
    if (!isOne) {
      // Whoever of them it is, this book has their addresses too.
      this.#holdBy(t, ctx, theirs, { ref, given, name: null });
      return { person: alone(free), shared, maybe: people(theirs) };
    }
    if (theirs.length === 0) return { person: alone(free), shared, maybe: [] };

    // The owner once said that such an address is of somebody else, and a card does not know better.
    const fresh = free.filter((h) => !theirs.some((p) => this.areApart(t, p.id, h.value)));
    // Of two names that the owner gave, only they can say which one stands.
    const areNamed = new Set(theirs.flatMap((p) => (p.isGiven ? [p.name] : []))).size > 1;
    const confirmed = theirs.filter((p) => p.isConfirmed || (areNamed && p.isGiven));
    // What the owner said of somebody was said of those addresses, so one more is a question to them.
    const mustAsk = confirmed.length > 0 && theirs.length + fresh.length > 1;
    const [first, ...others] = mustAsk ? theirs.filter((p) => !confirmed.includes(p)) : theirs;
    if (mustAsk) this.#holdBy(t, ctx, confirmed, { ref, given, name });
    const maybe = mustAsk ? people(confirmed) : [];
    if (first === undefined) return { person: alone(fresh), shared, maybe };
    for (const other of others) this.merge(t, first.id, other.id, 'code');
    this.#learn(t, ctx, first.id, fresh.map(ofRef), name, 'imported');
    this.#holdBy(t, ctx, [first], { ref, given, name });
    if (fresh.length > 0) this.#tell(t, ctx.space, first.id, fresh);
    return { person: this.get(t, ctx, first.id), shared, maybe };
  }
  #setEntries(t: Tx, id: string, was: unknown, now: readonly Entry[]): void {
    const text = textOfEntries(now);
    if (text !== was) t.prepare('UPDATE entities SET handles = ? WHERE id = ?').run([text, id]);
  }
  /**
   * This card has these addresses of them, and where it is surely theirs it calls them so. Its book is one of those that they
   * are known from, so that they stay when another one is forgotten.
   */
  #holdBy(
    ...[t, { account }, holders, card]: [
      ...[Tx, PeopleContext, readonly Pick<Holder, 'id'>[]],
      { ref: string; given: readonly Handle[]; name: string | null },
    ]
  ): void {
    for (const one of holders) {
      const row = this.#row(t, one.id);
      const id = String(row['id']);
      this.#setEntries(t, id, row['handles'], heldBy(entriesIn(row['handles']), card.ref, card.given));
      if (account === undefined) continue;
      const own = card.name === null ? {} : { [account]: t.clean(card.name, null) };
      const names = JSON.stringify({ ...cardNamesOf(row), ...own });
      const { privateSources, ...labels } = labelsIn(row);
      const from = { ...labels, privateSources: [...new Set([...privateSources, account])] };
      if (names !== row['card_names'] || from.privateSources.length > privateSources.length)
        t.prepare('UPDATE entities SET card_names = ?, labels = ? WHERE id = ?').run([
          ...[names, JSON.stringify(from), id],
        ]);
    }
  }
  /** Also in the rows that were joined to others, which can come back. */
  #letGo(t: Tx, space: string, card: string, given: readonly Handle[]): void {
    for (const row of t
      .prepare(`${SELECT} AND space = ? AND instr(handles, ?) > 0`)
      .all([space, JSON.stringify(card)]))
      this.#setEntries(t, String(row['id']), row['handles'], letGoBy(entriesIn(row['handles']), card, given));
  }
  refresh(
    t: Tx,
    { space, account }: PeopleContext & { account: string },
    cards: (refs: ReadonlySet<string>) => ReadonlyMap<string, ContactCard>,
    isWhole: boolean,
  ): void {
    // Also in the rows that were joined to others. Each is read once, however many cards the book has.
    const rows = t
      .prepare(`${SELECT} AND space = ? AND instr(handles, ?) > 0`)
      .all([space, `"${account}/`])
      .map((row) => ({ row, entries: entriesIn(row['handles']) }));
    const refs = new Set(rows.flatMap(({ entries }) => cardsOf(entries, account)));
    if (refs.size === 0) return;
    const there = cards(refs);
    // A card is here only where all of it was read. One that is not in a book that broke off may be in the rest of it.
    const left = (all: Entry[], ref: string): Entry[] => {
      const card = there.get(ref);
      return card === undefined && !isWhole
        ? all
        : letGoBy(all, ref, card === undefined ? [] : addressesOn(card));
    };
    for (const { row, entries } of rows)
      this.#setEntries(
        t,
        String(row['id']),
        row['handles'],
        [...new Set(cardsOf(entries, account))].reduce(left, entries),
      );
  }

  // -- Two who are one, and one who is two

  haveTwoNames(r: Reader, a: string, b: string): boolean {
    return areBothGiven(calledIn(this.#row(r, a)), calledIn(this.#row(r, b)));
  }
  merge(t: Tx, intoId: string, fromId: string, by: 'owner' | 'code', name?: 'into' | 'from'): Person {
    const [a, b] = [this.#row(t, intoId), this.#row(t, fromId)];
    const [into, from] = [personOf(a), personOf(b)];
    if (into.entityId === from.entityId) return into;
    // Nobody is told that there is somebody of that id in the other space.
    if (a['space'] !== b['space']) throw new XinuError('not_found', 'there is no such person in this space');
    const [mine, theirs] = [entriesIn(a['handles']), entriesIn(b['handles'])];
    const gained = without(theirs, mine);
    const { isDivided, answers, ...both } = saidOfAll([into, from]);
    const names = [calledIn(a), calledIn(b)] as const;
    const isTheirs = areBothGiven(...names) ? name === 'from' : nameOfBoth(...names).isTheirs;
    const origin = isTheirs ? b['origin'] : a['origin'];
    const labels = { ...unionLabels(labelsIn(a), labelsIn(b)), untrusted: origin === 'untrusted' };
    t.prepare(
      `UPDATE entities SET name = ?, handles = ?, audience = ?, audience_confirmed = ?, voice_pin = ?, origin = ?,
         labels = ?, card_names = ?, origin_before_card = ? WHERE id = ?`,
    ).run([
      isTheirs ? from.name : into.name,
      textOfEntries(joined(mine, theirs)),
      ...[both.audience, both.audienceConfirmed ? 1 : 0, both.voicePin],
      ...[String(origin), JSON.stringify(labels)],
      ...[JSON.stringify({ ...cardNamesOf(b), ...cardNamesOf(a) }), beforeJoined(a, b), into.entityId],
    ]);
    // The row stays as it was, under its own id, so that a split gives the same person back.
    t.prepare('UPDATE entities SET merged_into = ?1 WHERE id = ?2 OR merged_into = ?2').run([
      ...[into.entityId, from.entityId],
    ]);
    const now = personOf(this.#row(t, into.entityId));
    note(
      t,
      {
        ...{ op: 'people_join', target: into.entityId, origin: by === 'owner' ? 'owner' : 'system' },
        before: JSON.stringify({ into: keptOf(a), from: { id: from.entityId, ...keptOf(b) } }),
        after: JSON.stringify(keptOf(this.#row(t, into.entityId))),
      },
      this.#p.clock.now(),
    );
    if (gained.length > 0) this.#tell(t, String(a['space']), into.entityId, gained);
    if (isDivided) this.#p.divided(t, String(a['space']), now, [...new Set(answers)]);
    return now;
  }
  #tell(t: Tx, space: string, id: string, added: Handle[]): void {
    for (const fn of this.#joined) fn(t, { space }, id, added);
  }

  give(t: Tx, intoId: string, h: Handle): Person {
    const row = this.#row(t, intoId);
    const ctx = { space: String(row['space']) };
    const holder = this.byHandle(t, ctx, h);
    const id = String(row['id']);
    if (holder === null) {
      this.#learn(t, ctx, id, [h], null, 'owner');
      this.#tell(t, ctx.space, id, [h]);
    } else if (holder.entityId !== id) {
      // Somebody with other addresses keeps those: only this one was said to belong elsewhere.
      if (holder.handles.length > 1) this.split(t, holder.entityId, [h]);
      this.merge(t, id, this.byHandle(t, ctx, h)?.entityId ?? holder.entityId, 'owner');
    }
    const now = this.#row(t, id)['handles'];
    this.#setEntries(t, id, now, saidOf(entriesIn(now), h));
    return personOf(this.#row(t, id));
  }

  apart(t: Tx, entityId: string, other: string): void {
    keepApart(t, entityId, other, this.#p.clock.now());
  }
  areApart(r: Reader, entityId: string, other: string): boolean {
    return areTwo(r, entityId, other);
  }

  states(r: Reader, all: readonly Person[]): ReadonlyMap<string, string> {
    const joined = Map.groupBy(
      r
        .prepare(
          'SELECT merged_into AS into_id, id FROM entities WHERE merged_into IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all([JSON.stringify(all.map((p) => p.entityId))]),
      (row) => String(row['into_id']),
    );
    return new Map(
      all.map(({ entityId, handles, ...p }) => {
        const addresses = handles.map((h) => JSON.stringify([h.kind, h.value, h.accountId ?? null])).sort();
        const whole = [p.name, p.audience, p.audienceConfirmed, p.voicePin, addresses];
        const ids = (joined.get(entityId) ?? []).map((row) => String(row['id']));
        return [entityId, sha256Hex(JSON.stringify([entityId, ...whole, ids])).slice(0, 32)];
      }),
    );
  }

  parts(r: Reader, entityId: string, handles: readonly Handle[]): { picked: PersonPart; rest: PersonPart } {
    const { stays, goes, isTurned } = this.#partsOf(r, this.#row(r, entityId), handles);
    return isTurned
      ? { picked: partIn(stays), rest: partIn(goes) }
      : { picked: partIn(goes), rest: partIn(stays) };
  }
  #partsOf(r: Reader, row: Row, handles: readonly Handle[]): Parts {
    const entries = entriesIn(row['handles']);
    const picked = entries.filter((h) => isAmong(handles, h));
    if (picked.length === 0 || picked.length !== handles.length || picked.length === entries.length)
      throw new XinuError('invalid_argument', 'give some of the addresses of this person, and not all', {
        field: 'handles',
      });
    const id = String(row['id']);
    const rows = r
      .prepare(`${SELECT} AND merged_into = ? ORDER BY created_at, id`)
      .all([id])
      .map((x): JoinedRow => ({ ...keptOf(x), id: String(x['id']), origin: x['origin'] as Origin }));
    return partsOf({ id, now: keptOf(row), rows, steps: this.#stepsOf(r, id), picked });
  }
  /** All that was joined to somebody and parted from them, the oldest first. Null for a note that a purge has emptied. */
  #stepsOf(r: Reader, id: string): (Step | null)[] {
    return r
      .prepare(
        `SELECT op, before, after FROM memory_audit WHERE op IN ('people_join', 'people_split') AND target = ?
         ORDER BY rowid`,
      )
      .all([id])
      .map((x): Step | null => {
        if (typeof x['before'] !== 'string' || typeof x['after'] !== 'string') return null;
        const [before, after] = [x['before'], x['after']].map((text) => JSON.parse(text) as unknown);
        if (x['op'] === 'people_split')
          return { before: before as Kept, after: (after as { stays?: Kept }).stays ?? null };
        const { into, from } = before as { into: Kept; from: { id: string } };
        return { from: from.id, before: into, after: after as Kept };
      });
  }

  split(t: Tx, entityId: string, handles: Handle[]): Person {
    const row = this.#row(t, entityId);
    const [space, id] = [String(row['space']), String(row['id'])];
    const { stays, goes, along } = this.#partsOf(t, row, handles);
    const names = cardNamesOf(row);
    this.#becomes(t, row, stays, namesFor(names, stays.entries, goes.entries));
    const theirNames = namesFor(names, goes.entries, stays.entries);
    let otherId = goes.id;
    if (otherId === null) {
      const from = { space, privateSources: labelsIn(row).privateSources };
      const origin = row['origin'] as Origin;
      otherId = this.#insert(t, from, goes.entries, goes.name, origin, theirNames).entityId;
      t.prepare('UPDATE entities SET origin_before_card = ? WHERE id = ?').run([beforeOf(row), otherId]);
    } else {
      t.prepare('UPDATE entities SET merged_into = NULL WHERE id = ?').run([otherId]);
      const back = this.#row(t, otherId);
      // By what a book called them before they were joined, and by what one has said of these addresses since.
      this.#becomes(t, back, goes, { ...theirNames, ...cardNamesOf(back) });
      for (const one of along)
        t.prepare('UPDATE entities SET merged_into = ? WHERE id = ?').run([otherId, one]);
    }
    note(
      t,
      {
        ...{ op: 'people_split', target: id, origin: 'owner' as const },
        before: JSON.stringify(keptOf(row)),
        after: JSON.stringify({ other: otherId, stays: keptOf(this.#row(t, id)) }),
      },
      this.#p.clock.now(),
    );
    this.apart(t, id, otherId);
    return personOf(this.#row(t, otherId));
  }
  #becomes(t: Tx, row: Row, side: Side, names: CardNames): void {
    const { name, origin = row['origin'] as Origin, beforeCard = beforeOf(row) } = side;
    const labels = { ...labelsIn(row), untrusted: origin === 'untrusted' };
    t.prepare(
      `UPDATE entities SET name = ?, handles = ?, card_names = ?, audience = ?, audience_confirmed = ?, voice_pin = ?,
         origin = ?, origin_before_card = ?, labels = ? WHERE id = ?`,
    ).run([
      ...[name, textOfEntries(side.entries), JSON.stringify(names)],
      ...[side.audience, side.audienceConfirmed ? 1 : 0, side.voicePin],
      ...[origin, beforeCard, JSON.stringify(labels), String(row['id'])],
    ]);
  }

  pinVoice(t: Tx, entityId: string, voice: string | null): Person {
    const id = String(this.#row(t, entityId)['id']);
    t.prepare('UPDATE entities SET voice_pin = ? WHERE id = ?').run([voice, id]);
    return personOf(this.#row(t, id));
  }
}

const formOf = (x: string): string => (x.startsWith('ent_') ? x : handleOf(x));
/** Whether the owner has said that these are two: a person, and another one or an address. */
export function areTwo(r: Reader, entityId: string, other: string): boolean {
  // An id stands for those of the rows that were joined to it too.
  const family = (id: string): string[] => [
    formOf(id),
    ...r
      .prepare('SELECT id FROM entities WHERE merged_into = ?')
      .all([id])
      .map((x) => String(x['id'])),
  ];
  return family(entityId).some((x) => family(other).some((y) => noted(r, 'people_apart', pairOf(x, y))));
}
export function keepApart(t: Tx, entityId: string, other: string, now: number): void {
  if (areTwo(t, entityId, other)) return;
  note(t, { op: 'people_apart', target: pairOf(entityId, formOf(other)), origin: 'owner' }, now);
}
/** Whom the owner has written to from this space in the last three months, by the proofs of the policy. */
export const writtenLately = (r: Reader, space: string, now: number): string[] =>
  r
    .prepare(
      `SELECT DISTINCT c.handle FROM contacts_sent c JOIN accounts a ON a.id = c.account_id AND a.binding = c.binding
       WHERE a.space = ? AND max(ifnull(c.sent_import_at, 0), ifnull(c.owner_send_at, 0),
         ifnull(c.owner_confirmed_at, 0)) >= ?`,
    )
    .all([space, now - RECENT_MS])
    .map((x) => String(x['handle']));
/** An address that no card has any more, and whose it was. */
export interface Retired {
  handle: string;
  entityId: string;
  name: string;
}
/**
 * Those of the addresses that a message or an invitation is about to go to which were put right in the address book, and
 * which the owner has not named: a bot can still read the old one in an earlier mail or in the notes. Whoever settles
 * recipients asks here last, wherever the address came from (R-609). `said`: the owner's own words of this request.
 */
export function retiredAmong(r: Reader, space: string, handles: readonly string[], said: string): Retired[] {
  const open = handles.filter((h) => !namesHandle(said, h));
  if (open.length === 0) return [];
  const people = r
    .prepare(`${SELECT} AND space = ? AND merged_into IS NULL ORDER BY id`)
    .all([space])
    .map(personOf);
  return open.flatMap((handle) => {
    const theirs = people.flatMap((p) =>
      p.handles.filter((h) => sameHandle(h.value, handle)).map((h) => ({ p, isOld: h.old === true })),
    );
    const [first] = theirs;
    // Somebody else can have it by now, and then it is an address like any other.
    return first === undefined || theirs.some((x) => !x.isOld)
      ? []
      : [{ handle, entityId: first.p.entityId, name: first.p.name }];
  });
}
const pairOf = (a: string, b: string): string => JSON.stringify([a, b].sort());
const labelsIn = (row: Row): Labels => {
  const l = JSON.parse(String(row['labels'])) as Partial<Labels>;
  return {
    ...{ spaces: l.spaces ?? [], private: l.private ?? true, untrusted: l.untrusted ?? false },
    privateSources: l.privateSources ?? [],
  };
};
const labelsFor = ({ space, privateSources = [], account }: PeopleContext, origin: Origin): Labels => ({
  ...{ spaces: [space], private: true, untrusted: origin === 'untrusted' },
  privateSources: [...new Set([...privateSources, ...(account === undefined ? [] : [account])])],
});

// -- Who somebody was before an address book named them

const beforeOf = (row: Row): Origin | null =>
  typeof row['origin_before_card'] === 'string' ? (row['origin_before_card'] as Origin) : null;
const isBelowCards = (o: unknown): boolean => rank(o as Origin) < rank('imported');
/** For a row that gets a better name. The word of the owner holds by itself. */
function beforeCard(row: Row, origin: Origin, account: string | undefined): Origin | null {
  if (origin !== 'imported' || account === undefined) return null;
  return isBelowCards(row['origin']) ? (row['origin'] as Origin) : beforeOf(row);
}
/** For two who are one now: what holds of them without a book is what holds of the less known one of both. */
function beforeJoined(a: Row, b: Row): Origin | null {
  if ([a, b].some((x) => x['origin'] === 'owner') || [a, b].every((x) => isBelowCards(x['origin'])))
    return null;
  const were = [a, b].flatMap((x) =>
    isBelowCards(x['origin']) ? [x['origin'] as Origin] : (beforeOf(x) ?? []),
  );
  return were.sort((x, y) => rank(x) - rank(y))[0] ?? null;
}
/** Which books name whom after a split. One whose cards have addresses of the others alone has never named these. */
function namesFor(names: CardNames, mine: readonly Entry[], others: readonly Entry[]): CardNames {
  const isIn = (all: readonly Entry[], account: string): boolean =>
    all.some((e) => [...(e.from ?? []), ...(e.had ?? [])].some((ref) => ref.startsWith(`${account}/`)));
  return Object.fromEntries(
    Object.entries(names).filter(([account]) => isIn(mine, account) || !isIn(others, account)),
  );
}

/**
 * What is left of somebody without these accounts. Null: nobody else has said who this is. The owner's own word stays, and so
 * does what another address book has. A name that only a forgotten book had gives way to that of another one. Whoever was a
 * stranger before a book named them is one again when no book does, and is known by nobody's word.
 */
function leftOf(
  row: Row,
  accounts: readonly string[],
): { name: string; handles: Entry[]; names: CardNames; origin: Origin; before: Origin | null } | null {
  const names = Object.fromEntries(
    Object.entries(cardNamesOf(row)).filter(([account]) => !accounts.includes(account)),
  );
  const others = Object.values(names);
  const all = forgotten(entriesIn(row['handles']), accounts);
  const before = beforeOf(row);
  const isAgain = before !== null && others.length === 0 && all.every((h) => h.from === undefined);
  const origin = isAgain ? before : (row['origin'] as Origin);
  const isOwners = origin === 'owner';
  // Cards and the owner alone have made such a row, so an address without a card is the word of the owner.
  const isKnown = isOwners || origin === 'imported';
  // Whoever told of them before is still there, or there is nobody who did.
  const isTold =
    isAgain && labelsIn(row).privateSources.some((s) => !accounts.some((account) => s.startsWith(account)));
  const handles = all.filter((h) => isKnown || isTold || (!isAgain && isOfCard(h)));
  const left = { handles, names, origin, before: isAgain ? null : before };
  const name = String(row['name']);
  if (isOwners || (handles.length > 0 && others.includes(name))) return { name, ...left };
  const [first] = handles;
  return first === undefined ? null : { name: others[0] ?? first.value, ...left };
}
/** Whether somebody stays when these accounts are forgotten, because others know them as well. */
export function staysWithout(r: Reader, entityId: string, accounts: readonly string[]): boolean {
  const row = r.prepare(`${SELECT} AND id = ?`).get([entityId]);
  return row !== undefined && leftOf(row, accounts) !== null;
}
/** Accounts are forgotten: takes from everybody who stays what only those had, and whoever has nothing else goes whole. */
export function letGoOfPeople(t: Tx, accounts: readonly string[]): void {
  for (const account of accounts)
    for (const row of t
      .prepare(`${SELECT} AND instr(handles, ?) + instr(labels, ?) + instr(card_names, ?) > 0`)
      .all([`"${account}/`, account, account])) {
      const labels = labelsIn(row);
      const left = leftOf(row, accounts) ?? {
        ...{ name: '', handles: [], names: {}, origin: row['origin'] as Origin, before: null },
      };
      t.prepare(
        `UPDATE entities SET name = ?, handles = ?, card_names = ?, origin = ?, origin_before_card = ?, labels = ?
         WHERE id = ?`,
      ).run([
        ...[left.name, textOfEntries(left.handles), JSON.stringify(left.names), left.origin, left.before],
        JSON.stringify({
          ...{ ...labels, untrusted: labels.untrusted || left.origin === 'untrusted' },
          privateSources: labels.privateSources.filter((s) => !accounts.some((x) => s.startsWith(x))),
        }),
        String(row['id']),
      ]);
    }
}

/**
 * Of several people with one name those who are meant (rule 23): whoever takes part in the conversation, then whoever has
 * an address of the channel, then whom the owner wrote to of late. The first of these that leaves one person decides, and
 * where none does the owner is asked about those who are left.
 */
export function narrowed<P>(
  matches: readonly P[],
  handlesOf: (p: P) => readonly string[],
  hints: Hints & { recent?: readonly string[] },
): P[] {
  let left = [...matches];
  const among = (known: readonly string[] | undefined) => {
    const all = new Set((known ?? []).map(handleOf));
    return (p: P): boolean => handlesOf(p).some((h) => all.has(handleOf(h)));
  };
  const { channel } = hints;
  if (left.length < 2) return left;
  const there = left.filter(among(hints.thread));
  if (there.length === 1) return there;
  if (channel !== undefined) {
    const reached = left.filter((p) => handlesOf(p).some(channel));
    if (reached.length > 0) left = reached;
    if (left.length === 1) return left;
  }
  const late = left.filter(among(hints.recent));
  return late.length === 1 ? late : left;
}

/** The other rows of a space that have a name: organisations and places. */
export const othersOf = (r: Reader, space: string): EntityOther[] =>
  r
    .prepare(
      `SELECT id, kind, name, origin FROM entities WHERE space = ? AND kind IN ('org', 'place') AND merged_into IS NULL
       ORDER BY name, id`,
    )
    .all([space])
    .map((x) => ({
      ...{ entityId: String(x['id']), name: String(x['name']) },
      kind: x['kind'] === 'org' ? 'org' : 'place',
      ...sourceOf(x),
    }));
