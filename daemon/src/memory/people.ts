import type { EntityOther, Labels, Origin } from '@xinu/proto';
import { isSourceOf } from '../connections/registry.ts';
import { type Handle, partOf } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import { handleOf } from '../policy/case.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { namesHandle, sameHandle } from '../voices/addresses.ts';
import { plain } from '../voices/normalise.ts';
import { namedLike, takenFor } from '../voices/relations.ts';
import { note, noted } from './ledger.ts';
import {
  type ContactCard,
  type Holder,
  addressesOn,
  canBeOne,
  meantBy,
  nameKey,
  nameOn,
} from './people-cards.ts';
import {
  type Entry,
  type KnownHandle,
  accountsOf,
  cardRef,
  cardsOf,
  entriesIn,
  forgotten,
  handleFrom,
  heldBy,
  heldFor,
  isAmong,
  isOfCard,
  isSame,
  knownIn,
  lateOf,
  letGoBy,
  saidOf,
  without,
} from './people-handles.ts';
import { areBothGiven, calledBy, calledIn, isGiven, rank, sourceOf } from './people-names.ts';
import {
  type Group,
  type Original,
  type Parts,
  type SourcedHandle,
  alone,
  bareOf,
  headOf,
  joinedOf,
  nameFor,
  partedOf,
  sourcedOf,
  stateOf,
  wholeOf,
  withWord,
  withoutWord,
} from './people-parts.ts';
import {
  SELECT,
  empty,
  groupOf,
  groupsOf,
  keep,
  keepLeft,
  labelsIn,
  lead,
  recordIn,
} from './people-store.ts';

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
export interface PersonPart extends Omit<Person, 'entityId' | 'handles'> {
  handles: SourcedHandle[];
  formerName?: string;
  /** Null: there is no record of them yet. */
  entityId: string | null;
  /** Nobody wrote down what they were before a join of long ago, so this is what holds of all of them now. */
  isUnsure?: true;
}
/** What the owner reads of somebody beside their name. */
export interface Shown {
  state: string;
  handles: readonly SourcedHandle[];
  /** Those who were joined to them and have no address any more. */
  bare: readonly { entityId: string; name: string }[];
  /** What others who were joined to them were called, where it cannot be the name that stands. */
  joinedNames: readonly string[];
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
  /**
   * Whom the card may be about as well. Only the owner can say it: their names do not agree, or they said who one of them is,
   * or one of that name has no address any more by which code could know them.
   */
  maybe: Person[];
}
type JoinedFn = (t: Tx, ctx: { space: string }, entityId: string, added: Handle[]) => void;
type PartedFn = (t: Tx, ctx: { space: string }, stays: string, other: string) => void;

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
  ofCards(t: Tx, ctx: PeopleContext, cards: readonly ContactCard[]): { card: ContactCard; found: FromCard }[];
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
  /** The owner has said who the one is that has this address, so it stays when an account that told of it is forgotten. */
  holdOn(t: Tx, entityId: string, h: Handle): void;
  sameName(r: Reader, ctx: PeopleContext, h: Handle, shown: string): Person | null;
  /** The owner has said that these are two: a person, and another one or an address. They are not asked again. */
  apart(t: Tx, entityId: string, other: string): void;
  areApart(r: Reader, entityId: string, other: string): boolean;
  /**
   * The owner only. Gives the other one of the two, who is not of this id: whoever was joined comes back, with the addresses
   * that were not picked where the owner picked those of the one at hand. Somebody of them who has no address any more is
   * picked by their id.
   */
  split(t: Tx, entityId: string, handles: Handle[], useFormerName?: string): Person;
  /** What `split` would make of them, and it changes nothing. */
  parts(r: Reader, entityId: string, handles: readonly Handle[]): { picked: PersonPart; rest: PersonPart };
  /** All that a join, a split and what the owner reads before it go by, as a text that is another one after any change. */
  states(r: Reader, all: readonly Person[]): ReadonlyMap<string, string>;
  /** The same beside their addresses, each with where it comes from, for the owner to read. */
  shown(r: Reader, all: readonly Person[]): ReadonlyMap<string, Shown>;
  /** Who somebody is, as the owner says. Of several who are one it is said of all of them. */
  says(t: Tx, entityId: string, audience: string): Person;
  /** They take back that word. What a bot took them for before it holds again: `suggested`, and of several what each had. */
  unsays(t: Tx, entityId: string, said: string, suggested: string | null): Person;
  /** The owner only. */
  pinVoice(t: Tx, entityId: string, voice: string | null): Person;
  narrow(r: Reader, ctx: PeopleContext, matches: readonly Person[], hints?: Hints): Person[];
  onJoined(fn: JoinedFn): void;
  /** Told once two that were one are parted: who keeps the row, and who has one of their own now. */
  onParted(fn: PartedFn): void;
}
declare module '../host.ts' {
  interface PortMap {
    people: People;
  }
}

const RECENT_MS = 90 * 24 * 60 * 60_000;

export const personOf = (row: Row): Person => ({
  ...{ entityId: String(row['id']), name: String(row['name']) },
  handles: entriesIn(row['handles']).map(knownIn),
  audience: typeof row['audience'] === 'string' ? row['audience'] : null,
  audienceConfirmed: row['audience_confirmed'] === 1,
  voicePin: typeof row['voice_pin'] === 'string' ? row['voice_pin'] : null,
});

const holderOf = (row: Row): Holder => {
  const p = personOf(row);
  return {
    ...{ id: p.entityId, name: p.name, entries: entriesIn(row['handles']) },
    isStranger: row['origin'] === 'untrusted',
    isConfirmed: p.audienceConfirmed || p.voicePin !== null,
    isGiven: isGiven(calledIn(row)),
  };
};
const partIn = (g: Group): PersonPart => {
  const { id, name, audience, audienceConfirmed, voicePin } = wholeOf(g);
  return {
    ...{ entityId: id === '' ? null : id, name, audience, audienceConfirmed, voicePin },
    handles: sourcedOf(g),
    ...(g.unsure.length > 0 ? { isUnsure: true as const } : {}),
  };
};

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
  readonly #partedListeners: PartedFn[] = [];
  constructor(p: PeopleParts) {
    this.#p = p;
  }
  onJoined(fn: JoinedFn): void {
    this.#joined.push(fn);
  }
  onParted(fn: PartedFn): void {
    this.#partedListeners.push(fn);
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
  /** By id, by address, or by a name. A name that one of several who are one had by themself still finds them. */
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
      .prepare(
        `SELECT name, merged_into FROM entities WHERE space = ?1 AND merged_into IS NOT NULL
         UNION ALL SELECT own_record ->> '$.name', id FROM entities WHERE space = ?1 AND own_record IS NOT NULL`,
      )
      .all([ctx.space])
      .map((x) => ({ name: String(x['name']), of: String(x['merged_into']) }));
    // Whoever is called so today is meant, and not also somebody to whom a record of that name was joined.
    const called = namedLike(people, asked);
    if (called.some((p) => plain(p.name) === plain(asked))) return called;
    // Older transfers and manual joins left the same notes. Keep every original name, but a copy of a
    // current name on a joined record must not redirect even a search by surname to a different person.
    const current = new Set(called.map((p) => nameKey(p.name)));
    const all = [
      ...people.map((p) => ({ name: p.name, of: p.entityId })),
      ...names.filter((x) => !current.has(nameKey(x.name))),
    ];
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
    if (name !== null) this.#learn(t, ctx, known.entityId, { at: [h], more: [], name, origin });
    return this.get(t, ctx, known.entityId);
  }
  #isOwn(r: Reader, space: string, h: Handle): boolean {
    return this.#p.own(r, space).some((own) => handleOf(own) === handleOf(h.value));
  }
  #insert(t: Tx, ctx: PeopleContext, handles: Entry[], name: string | null, origin: Origin): Person {
    const called = t.clean(name ?? handles[0]?.value ?? '', null);
    const cardNames = name === null || ctx.account === undefined ? {} : { [ctx.account]: called };
    return this.#add(t, ctx.space, {
      ...{ id: '', name: called, origin, beforeCard: null, entries: handles, cardNames },
      ...{ audience: null, audienceConfirmed: false, voicePin: null, labels: labelsFor(ctx, origin) },
    });
  }
  #add(t: Tx, space: string, one: Original): Person {
    const id = this.#p.newId('ent');
    t.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
       VALUES (?, ?, 'person', '', '[]', 0, ?, '{}', ?)`,
    ).run([id, space, one.origin, this.#p.clock.now()]);
    keep(t, alone({ ...one, id }));
    return personOf(this.#row(t, id));
  }
  #group(r: Reader, id: string): Group {
    return groupOf(r, this.#row(r, id));
  }
  /** Of all who are one, the record of each changes by itself, and nothing is written when none does. */
  #change(t: Tx, g: Group, fn: (one: Original) => Original): Group {
    const next = { ...g, all: g.all.map(fn) };
    if (stateOf(next) !== stateOf(g)) keep(t, next);
    return next;
  }
  /**
   * What a better source says of somebody known: more addresses, and the name when it was a stranger's word until now. Of
   * several who are one it was said of the one who has an address of these.
   */
  #learn(
    t: Tx,
    ctx: PeopleContext,
    id: string,
    o: { at: readonly Handle[]; more: readonly Entry[]; name: string | null; origin: Origin },
  ): void {
    const { at, more, name, origin } = o;
    const g = this.#group(t, id);
    const one = g.all.find((x) => x.entries.some((h) => isAmong(at, h))) ?? headOf(g);
    const isMany = g.all.length > 1;
    // Where an address stands in the place of a name, there is none yet.
    const isNameless = one.entries.some((h) => h.value === one.name);
    const by = rank(origin) - rank(one.origin);
    // The owner has named them already, and gives another name to one of them only where they say so.
    const isTaken = isMany && origin === 'owner' && isGiven(calledIn(this.#row(t, id)));
    // The owner may have given the address without a name, and then a book names whoever has it.
    const isFirst = isNameless && (by === 0 || origin === 'imported');
    const isBetter = name !== null && !isTaken && (by > 0 || isFirst);
    if (!isBetter && more.length === 0) return;
    const now = isBetter ? origin : one.origin;
    this.#change(t, g, (x) =>
      x === one
        ? {
            ...x,
            entries: [...x.entries, ...more.map((e) => lateOf(e, isMany))],
            labels: { ...unionLabels(x.labels, labelsFor(ctx, origin)), untrusted: now === 'untrusted' },
            ...(isBetter
              ? { name: t.clean(name, null), origin, beforeCard: beforeCard(x, origin, ctx.account) }
              : {}),
          }
        : x,
    );
  }

  ofCard(t: Tx, ctx: PeopleContext, card: ContactCard): FromCard {
    return this.#ofCard(t, ctx, card, this.#bareNames(t, ctx));
  }
  ofCards(
    t: Tx,
    ctx: PeopleContext,
    cards: readonly ContactCard[],
  ): { card: ContactCard; found: FromCard }[] {
    if (cards.length === 0) return [];
    const bare = this.#bareNames(t, ctx);
    return cards.map((card) => ({ card, found: this.#ofCard(t, ctx, card, bare) }));
  }
  #ofCard(t: Tx, ctx: PeopleContext, card: ContactCard, byName: ReadonlyMap<string, string[]>): FromCard {
    const found = this.#byAddress(t, ctx, card);
    const { person, maybe } = found;
    const name = nameOn(card);
    if (person === null || name === null) return found;
    const heads = (byName.get(nameKey(name)) ?? []).flatMap((id) => this.get(t, ctx, id) ?? []);
    const bare = [...new Map(heads.map((x) => [x.entityId, x])).values()].filter(
      (x) => x.entityId !== person.entityId && !this.areApart(t, x.entityId, person.entityId),
    );
    return {
      ...found,
      maybe: [...maybe, ...bare.filter((x) => !maybe.some((y) => y.entityId === x.entityId))],
    };
  }
  /** Those of this name whose last address went to somebody else, or whoever they are one with now. No address leads to them. */
  #bareNames(r: Reader, ctx: PeopleContext): Map<string, string[]> {
    const rows = r
      .prepare(
        `SELECT id, ifnull(own_record ->> '$.name', name) AS name FROM entities WHERE kind = 'person' AND space = ?
           AND ifnull(own_record -> '$.handles', handles) = '[]' AND name <> '' ORDER BY created_at, id`,
      )
      .all([ctx.space]);
    const names = new Map<string, string[]>();
    for (const row of rows) {
      const key = nameKey(String(row['name']));
      const ids = names.get(key) ?? [];
      ids.push(String(row['id']));
      names.set(key, ids);
    }
    return names;
  }
  #byAddress(t: Tx, ctx: PeopleContext, card: ContactCard): FromCard {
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
    this.#learn(t, ctx, first.id, { at: given, more: fresh.map(ofRef), name, origin: 'imported' });
    this.#holdBy(t, ctx, [first], { ref, given, name });
    if (fresh.length > 0) this.#tell(t, ctx.space, first.id, fresh);
    return { person: this.get(t, ctx, first.id), shared, maybe };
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
    for (const { id } of holders)
      this.#change(t, this.#group(t, id), (x) => {
        if (!x.entries.some((e) => isAmong(card.given, e))) return x;
        const held = { ...x, entries: heldBy(x.entries, card.ref, card.given) };
        if (account === undefined) return held;
        const own = card.name === null ? {} : { [account]: t.clean(card.name, null) };
        const privateSources = [...new Set([...x.labels.privateSources, account])];
        return {
          ...{ ...held, cardNames: { ...x.cardNames, ...own } },
          labels: { ...x.labels, privateSources },
        };
      });
  }
  /** Those of a space of whom a card, or a book, has an address or had it. The one at hand has what each of them has. */
  #known(t: Tx, space: string, words: string): Group[] {
    const rows = t
      .prepare(`${SELECT} AND space = ? AND merged_into IS NULL AND instr(handles, ?) > 0`)
      .all([space, words]);
    return groupsOf(t, rows);
  }
  #letGo(t: Tx, space: string, card: string, given: readonly Handle[]): void {
    for (const g of this.#known(t, space, JSON.stringify(card)))
      this.#change(t, g, (x) => ({ ...x, entries: letGoBy(x.entries, card, given) }));
  }
  refresh(
    t: Tx,
    { space, account }: PeopleContext & { account: string },
    cards: (refs: ReadonlySet<string>) => ReadonlyMap<string, ContactCard>,
    isWhole: boolean,
  ): void {
    // Each is read once, however many cards the book has.
    const groups = this.#known(t, space, `"${account}/`);
    const refs = new Set(groups.flatMap((g) => g.all.flatMap((x) => cardsOf(x.entries, account))));
    if (refs.size === 0) return;
    const there = cards(refs);
    // A card is here only where all of it was read. One that is not in a book that broke off may be in the rest of it.
    const left = (all: Entry[], ref: string): Entry[] => {
      const card = there.get(ref);
      return card === undefined && !isWhole
        ? all
        : letGoBy(all, ref, card === undefined ? [] : addressesOn(card));
    };
    for (const g of groups)
      this.#change(t, g, (x) => ({
        ...x,
        entries: [...new Set(cardsOf(x.entries, account))].reduce(left, x.entries),
      }));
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
    const [mine, theirs] = [groupOf(t, a), groupOf(t, b)];
    const gained = without(wholeOf(theirs).entries, wholeOf(mine).entries);
    const { group, divided } = joinedOf(mine, theirs, name);
    // Each keeps its own record, under its own id, so that a split gives the same person back.
    keep(t, group);
    lead(t, from.entityId, into.entityId);
    const now = personOf(this.#row(t, into.entityId));
    note(
      t,
      {
        ...{ op: 'people_join', target: into.entityId, origin: by === 'owner' ? 'owner' : 'system' },
        before: JSON.stringify({ from: { id: from.entityId } }),
      },
      this.#p.clock.now(),
    );
    if (gained.length > 0) this.#tell(t, String(a['space']), into.entityId, gained);
    if (divided !== null) this.#p.divided(t, String(a['space']), now, divided);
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
      this.#learn(t, ctx, id, { at: [h], more: [h], name: null, origin: 'owner' });
      this.#tell(t, ctx.space, id, [h]);
    } else if (holder.entityId !== id) {
      if (!this.#isOnlyThis(t, holder.entityId, row))
        this.#handOver(t, ctx, { from: holder.entityId, to: id, h });
      else {
        // What a stranger called themself there is not another name of the one whose address it is.
        if (!canBeOne(holder.name, String(row['name'])))
          this.#change(t, this.#group(t, holder.entityId), (x) => ({ ...x, name: h.value, cardNames: {} }));
        this.merge(t, id, holder.entityId, 'owner');
      }
    }
    this.#change(t, this.#group(t, id), (x) => ({ ...x, entries: saidOf(x.entries, h) }));
    return personOf(this.#row(t, id));
  }

  holdOn(t: Tx, entityId: string, h: Handle): void {
    this.#change(t, this.#group(t, entityId), (x) => ({ ...x, entries: heldFor(x.entries, h) }));
  }

  /**
   * Nobody but this address: they have no name, one that can be that of whoever gets it, or only what a stranger called
   * themself and the owner has said nothing of.
   */
  #isOnlyThis(r: Reader, id: string, into: Row): boolean {
    const row = this.#row(r, id);
    const g = groupOf(r, row);
    if (g.all.length > 1 || wholeOf(g).entries.length > 1) return false;
    const { isStranger, isConfirmed, name } = holderOf(row);
    return calledIn(row).isAddress || canBeOne(name, String(into['name'])) || (isStranger && !isConfirmed);
  }
  /**
   * The address alone goes to somebody else. Whoever had it keeps their name, their other addresses and what the owner has
   * said of them, also without any address, and none of that comes along: a name leads to one person.
   */
  #handOver(t: Tx, ctx: PeopleContext, { from, to, h }: { from: string; to: string; h: Handle }): void {
    const g = this.#group(t, from);
    const entry = wholeOf(g).entries.find((e) => isSame(e, h)) ?? h;
    const { kind, value, accountId } = entry;
    const moved: Entry = { kind, value, ...(accountId === undefined ? {} : { accountId }) };
    const left = g.all.map((x) => {
      const entries = without(x.entries, [h]);
      return { ...x, entries, name: nameFor(x, entries) };
    });
    // A record that was this address and nothing else has nobody left in it.
    const gone = g.all.flatMap((x, i) =>
      left[i]?.entries.length === 0 && calledBy(x, x.entries).isAddress ? [x.id] : [],
    );
    keepLeft(t, { ...g, all: left }, gone.length === g.all.length ? [] : gone);
    this.#learn(t, ctx, to, { at: [h], more: [moved], name: null, origin: 'owner' });
    // The next card that names both does not make them one again.
    for (const x of this.#group(t, from).all) this.apart(t, x.id, to);
    this.#tell(t, ctx.space, to, [moved]);
  }

  apart(t: Tx, entityId: string, other: string): void {
    keepApart(t, entityId, other, this.#p.clock.now());
  }
  areApart(r: Reader, entityId: string, other: string): boolean {
    return areTwo(r, entityId, other);
  }

  #groups(r: Reader, all: readonly Person[]): Group[] {
    const ids = JSON.stringify(all.map((p) => p.entityId));
    return groupsOf(r, r.prepare(`${SELECT} AND id IN (SELECT value FROM json_each(?))`).all([ids]));
  }
  states(r: Reader, all: readonly Person[]): ReadonlyMap<string, string> {
    return new Map(this.#groups(r, all).map((g) => [headOf(g).id, stateOf(g)]));
  }
  shown(r: Reader, all: readonly Person[]): ReadonlyMap<string, Shown> {
    return new Map(
      this.#groups(r, all).map((g) => {
        const bare = bareOf(g).map((x) => ({ entityId: x.id, name: x.name }));
        const { name } = wholeOf(g);
        // What a stranger called themself is nobody's name.
        const known = g.all.filter((x) => x.origin !== 'untrusted' && !calledBy(x, x.entries).isAddress);
        const names = known.flatMap((x) => (canBeOne(x.name, name) ? [] : [x.name]));
        const joinedNames = [...new Set(names)];
        return [headOf(g).id, { state: stateOf(g), handles: sourcedOf(g), bare, joinedNames }];
      }),
    );
  }

  parts(r: Reader, entityId: string, handles: readonly Handle[]): { picked: PersonPart; rest: PersonPart } {
    const { stays, goes, isTurned, formerName } = this.#parted(r, this.#row(r, entityId), handles);
    const other = partIn(goes);
    if (formerName !== undefined) other.formerName = formerName;
    const here = partIn(stays);
    return isTurned ? { picked: here, rest: other } : { picked: other, rest: here };
  }
  #parted(
    r: Reader,
    row: Row,
    handles: readonly Handle[],
    useFormerName?: string,
  ): Parts & { formerName?: string } {
    const g = groupOf(r, row);
    const { entries } = wholeOf(g);
    const picked = entries.filter((h) => isAmong(handles, h));
    const bare = bareOf(g).map((x) => x.id);
    // Somebody without an address is picked by their id.
    const named = bare.filter((id) => handles.some((h) => h.value === id));
    const count = picked.length + named.length;
    if (count === 0 || count !== handles.length || count === entries.length + bare.length)
      throw new XinuError('invalid_argument', 'give some of the addresses of this person, and not all', {
        field: 'handles',
      });
    const parts = partedOf(g, picked, named);
    // Old transfers kept a copy of the previous holder's name. A manual join can look just the same.
    const other = wholeOf(parts.goes);
    const [first] = other.entries;
    const key = nameKey(other.name);
    const inUse =
      other.id !== '' &&
      first !== undefined &&
      !calledBy(other, other.entries).isAddress &&
      r
        .prepare(
          "SELECT name FROM entities WHERE space = ? AND kind = 'person' AND merged_into IS NULL AND id <> ?",
        )
        .all([String(row['space']), headOf(g).id])
        .some((x) => nameKey(String(x['name'])) === key);
    if (useFormerName !== undefined && (!inUse || useFormerName !== other.name))
      throw new XinuError('conflict', 'the former name changed since it was shown');
    if (!inUse) return parts;
    const all = parts.goes.all.map((x) => {
      if (nameKey(x.name) !== key) return x;
      return useFormerName === undefined
        ? { ...x, name: x.entries[0]?.value ?? first.value }
        : { ...x, name: useFormerName, origin: 'owner' as const, beforeCard: null };
    });
    return { ...parts, goes: { ...parts.goes, all }, formerName: other.name };
  }

  split(t: Tx, entityId: string, handles: Handle[], useFormerName?: string): Person {
    const row = this.#row(t, entityId);
    const [space, id] = [String(row['space']), String(row['id'])];
    const { stays, goes, formerName } = this.#parted(t, row, handles, useFormerName);
    keep(t, stays);
    const one = headOf(goes);
    const otherId = one.id === '' ? this.#add(t, space, one).entityId : one.id;
    if (one.id !== '') keep(t, goes);
    note(
      t,
      {
        ...{ op: 'people_split', target: id, origin: 'owner' as const },
        after: JSON.stringify({
          other: otherId,
          ...(formerName === undefined
            ? {}
            : {
                formerName,
                sources: accountsOf(wholeOf(goes).entries).map((account) => `${account}/`),
              }),
        }),
      },
      this.#p.clock.now(),
    );
    // Each of them is another one than each of the others, also when they part again.
    const others = one.id === '' ? [otherId] : goes.all.map((x) => x.id);
    for (const x of stays.all) for (const other of others) this.apart(t, x.id, other);
    for (const fn of this.#partedListeners) fn(t, { space }, id, otherId);
    return personOf(this.#row(t, otherId));
  }

  says(t: Tx, entityId: string, audience: string): Person {
    return this.#say(t, entityId, 'audience', audience);
  }
  unsays(t: Tx, entityId: string, said: string, suggested: string | null): Person {
    const g = this.#group(t, entityId);
    keep(t, withoutWord(g, said, suggested));
    return personOf(this.#row(t, headOf(g).id));
  }
  pinVoice(t: Tx, entityId: string, voice: string | null): Person {
    return this.#say(t, entityId, 'voice', voice);
  }
  #say(t: Tx, entityId: string, field: 'audience' | 'voice', value: string | null): Person {
    const g = this.#group(t, entityId);
    keep(t, withWord(g, field, value));
    return personOf(this.#row(t, headOf(g).id));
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
const labelsFor = ({ space, privateSources = [], account }: PeopleContext, origin: Origin): Labels => ({
  ...{ spaces: [space], private: true, untrusted: origin === 'untrusted' },
  privateSources: [...new Set([...privateSources, ...(account === undefined ? [] : [account])])],
});

// -- Who somebody was before an address book named them

const isBelowCards = (o: Origin): boolean => rank(o) < rank('imported');
/** For a record that gets a better name. The word of the owner holds by itself. */
function beforeCard(x: Original, origin: Origin, account: string | undefined): Origin | null {
  if (origin !== 'imported' || account === undefined) return null;
  return isBelowCards(x.origin) ? x.origin : x.beforeCard;
}

/**
 * What is left of one record without these accounts. Null: nobody else has said who this is. The owner's own word stays, and
 * so does what another address book has. A name that only a forgotten book had gives way to that of another one. Whoever was a
 * stranger before a book named them is one again when no book does, and is known by nobody's word.
 */
function leftOf(x: Original, accounts: readonly string[]): Original | null {
  const isGone = (source: string): boolean => accounts.some((account) => isSourceOf(source, account));
  const cardNames = Object.fromEntries(
    Object.entries(x.cardNames).filter(([account]) => !accounts.includes(account)),
  );
  const others = Object.values(cardNames);
  const all = forgotten(x.entries, accounts);
  const isAgain = x.beforeCard !== null && others.length === 0 && all.every((h) => h.from === undefined);
  const origin = isAgain && x.beforeCard !== null ? x.beforeCard : x.origin;
  const isOwners = origin === 'owner';
  // Cards and the owner alone have made such a record, so an address without a card is the word of the owner.
  const isKnown = isOwners || origin === 'imported';
  const privateSources = x.labels.privateSources.filter((s) => !isGone(s));
  // Whoever told of them besides is still there, or there is nobody who did.
  const isTold = privateSources.length > 0;
  // What the owner said of an address holds without any book.
  const entries = all.filter((h) => isKnown || isTold || h.given !== undefined || (!isAgain && isOfCard(h)));
  const left = {
    ...{ ...x, entries, cardNames, origin, beforeCard: isAgain ? null : x.beforeCard },
    labels: { ...x.labels, untrusted: x.labels.untrusted || origin === 'untrusted', privateSources },
  };
  // No card has ever named them, and the owner has said who they are.
  const isConfirmed = origin === 'agent' && !isAgain && entries.some((h) => h.given !== undefined);
  if (isOwners || isConfirmed || (entries.length > 0 && others.includes(x.name))) return left;
  const [first] = entries;
  return first === undefined ? null : { ...left, name: others[0] ?? first.value };
}
/**
 * Whether somebody stays when these accounts are forgotten, because others know them as well. The one at hand of several stays
 * while there is any of them.
 */
export function staysWithout(r: Reader, entityId: string, accounts: readonly string[]): boolean {
  const row = r.prepare(`${SELECT} AND id = ?`).get([entityId]);
  if (row === undefined) return false;
  const all = row['merged_into'] === null ? groupOf(r, row).all : [recordIn(row)];
  return all.some((x) => leftOf(x, accounts) !== null);
}
/** Accounts are forgotten: takes from every record what only those had, and one that nothing else knows goes whole. */
export function letGoOfPeople(t: Tx, accounts: readonly string[]): void {
  for (const account of accounts) {
    const rows = t
      .prepare(
        `${SELECT} AND merged_into IS NULL AND id IN (SELECT ifnull(merged_into, id) FROM entities
           WHERE instr(handles, ?) + instr(labels, ?) + instr(card_names, ?) > 0)`,
      )
      .all([`"${account}/`, account, account]);
    for (const g of groupsOf(t, rows)) {
      const left = g.all.map((x) => leftOf(x, accounts));
      const gone = g.all.flatMap((x, i) => (left[i] === null ? [x.id] : []));
      keepLeft(t, { ...g, all: g.all.map((x, i) => left[i] ?? x) }, gone);
    }
    // Also in those of whom nothing is left.
    for (const row of t.prepare(`${SELECT} AND instr(labels, ?) > 0`).all([account])) {
      const labels = labelsIn(row);
      const privateSources = labels.privateSources.filter((s) => !accounts.some((x) => isSourceOf(s, x)));
      t.prepare('UPDATE entities SET labels = ? WHERE id = ?').run([
        ...[JSON.stringify({ ...labels, privateSources }), String(row['id'])],
      ]);
    }
  }
}
/** The owner has had these removed. Whoever is at hand for several goes with all of them. */
export function removePeople(t: Tx, ids: readonly string[]): void {
  for (const id of ids) {
    const row = t.prepare('SELECT merged_into FROM entities WHERE id = ?').get([id]);
    const into = row?.['merged_into'];
    const head = typeof into === 'string' ? t.prepare(`${SELECT} AND id = ?`).get([into]) : undefined;
    const g = head === undefined ? null : groupOf(t, head);
    if (g?.all.some((x) => x.id === id) === true) keepLeft(t, g, [id]);
    else empty(t, id, typeof into === 'string' ? into : null);
    for (const one of t.prepare('SELECT id FROM entities WHERE merged_into = ?').all([id]))
      empty(t, String(one['id']), id);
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
