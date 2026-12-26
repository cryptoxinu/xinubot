import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import { type Handle, parseHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import { handleOf } from '../policy/case.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { plain, wordsOf } from '../voices/normalise.ts';
import { namedLike, takenFor } from '../voices/relations.ts';
import { note, noted } from './ledger.ts';

/** Somebody the owner has to do with, in one space (rule 17). The same human in the other space is another row. */
export interface Person {
  entityId: string;
  name: string;
  handles: Handle[];
  audience: string | null;
  audienceConfirmed: boolean;
  voicePin: string | null;
}
/** Where people are looked for, and where their addresses come from. */
export interface PeopleContext {
  space: string;
  /** For the purge of an account. */
  privateSources?: readonly string[];
}
/** What an address book says of somebody. The notes of a card are never read (rule 24). */
export interface ContactCard {
  id: string;
  name: string;
  organisation?: string;
  emails: string[];
  phones: string[];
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
  merge(t: Tx, into: string, from: string, by: 'owner' | 'code'): Person;
  /** One address of somebody belongs to somebody else, as the owner says. */
  give(t: Tx, into: string, h: Handle): Person;
  sameName(r: Reader, ctx: PeopleContext, h: Handle, shown: string): Person | null;
  /** The owner has said that these are two: a person, and another one or an address. They are not asked again. */
  apart(t: Tx, entityId: string, other: string): void;
  areApart(r: Reader, entityId: string, other: string): boolean;
  /** The owner only. */
  split(t: Tx, entityId: string, handles: Handle[]): Person;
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
/** Whose word on a name counts more. */
const RANK: readonly Origin[] = ['untrusted', 'system', 'agent', 'imported', 'owner'];
const rank = (o: Origin): number => RANK.indexOf(o);

// -- Addresses in a row

/** The address that somebody wrote down without saying of which kind it is. */
export function handleFrom(value: string): Handle {
  const parsed = value.includes('@') ? parseHandle('email', value) : parseHandle('phone', value);
  if (parsed !== null) return parsed;
  const kind = /^[UW][A-Z0-9]{5,}$/.test(value)
    ? 'slack_user'
    : /^[CDG][A-Z0-9]{5,}$/.test(value)
      ? 'slack_conversation'
      : 'text_chat';
  return { kind, value: value.trim() };
}
const KINDS: readonly string[] = ['email', 'phone', 'slack_user', 'slack_conversation', 'text_chat'];
/** An entry of `entities.handles` is the address itself, or an object with more about it. */
function handleIn(entry: Json): Handle | null {
  if (typeof entry === 'string') return entry === '' ? null : handleFrom(entry);
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const value = entry['value'] ?? entry['handle'];
  if (typeof value !== 'string' || value === '') return null;
  const { kind, accountId } = entry;
  const base = typeof kind === 'string' && KINDS.includes(kind) ? { kind, value } : handleFrom(value);
  return { ...(base as Handle), ...(typeof accountId === 'string' ? { accountId } : {}) };
}
const entryOf = ({ kind, value, accountId }: Handle): Json =>
  kind === 'email' || kind === 'phone'
    ? value
    : { kind, value, ...(accountId === undefined ? {} : { accountId }) };
export const isSame = (a: Handle, b: Handle): boolean =>
  handleOf(a.value) === handleOf(b.value) &&
  (a.accountId === undefined || b.accountId === undefined || a.accountId === b.accountId);
const without = (all: readonly Handle[], some: readonly Handle[]): Handle[] =>
  all.filter((h) => !some.some((x) => isSame(h, x)));

export const personOf = (row: Row): Person => ({
  ...{ entityId: String(row['id']), name: String(row['name']) },
  handles: (JSON.parse(String(row['handles'])) as Json[]).flatMap((h) => handleIn(h) ?? []),
  audience: typeof row['audience'] === 'string' ? row['audience'] : null,
  audienceConfirmed: row['audience_confirmed'] === 1,
  voicePin: typeof row['voice_pin'] === 'string' ? row['voice_pin'] : null,
});

/** Two names of which one says all of the other: "Nora", "Nora Lind", "Lind, Nora". An address is no name. */
function canBeOne(a: string, b: string): boolean {
  if ([a, b].some((n) => n.trim() === '' || n.includes('@') || /^\+?[\d\s()./-]+$/.test(n))) return true;
  const [x, y] = [a, b].map((n) => wordsOf(plain(n))) as [string[], string[]];
  return x.every((w) => y.includes(w)) || y.every((w) => x.includes(w));
}

/** What a join has changed, for the way back. */
type Kept = Pick<Person, 'audience' | 'audienceConfirmed' | 'voicePin' | 'name'> & { handles: Json[] };
const keptOf = (row: Row): Kept => {
  const { audience, audienceConfirmed, voicePin, name } = personOf(row);
  return {
    ...{ audience, audienceConfirmed, voicePin, name },
    handles: JSON.parse(String(row['handles'])) as Json[],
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
  byHandle(r: Reader, { space }: PeopleContext, h: Handle): Person | null {
    return (
      this.#rows(r, space)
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
  #insert(t: Tx, ctx: PeopleContext, handles: Handle[], name: string | null, origin: Origin): Person {
    const id = this.#p.newId('ent');
    const called = t.clean(name ?? handles[0]?.value ?? '', null);
    t.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
       VALUES (?, ?, 'person', ?, ?, 0, ?, ?, ?)`,
    ).run([
      ...[id, ctx.space, called, JSON.stringify(handles.map(entryOf))],
      ...[origin, JSON.stringify(labelsFor(ctx, origin)), this.#p.clock.now()],
    ]);
    return personOf(this.#row(t, id));
  }
  /** What a better source says of somebody known: more addresses, and the name when it was a stranger's word until now. */
  #learn(
    t: Tx,
    ctx: PeopleContext,
    id: string,
    more: readonly Handle[],
    name: string | null,
    origin: Origin,
  ): void {
    const row = this.#row(t, id);
    const isBetter = name !== null && rank(origin) > rank(row['origin'] as Origin);
    if (!isBetter && more.length === 0) return;
    const entries = [...(JSON.parse(String(row['handles'])) as Json[]), ...more.map(entryOf)];
    const labels = unionLabels(labelsIn(row), labelsFor(ctx, origin));
    t.prepare('UPDATE entities SET name = ?, handles = ?, origin = ?, labels = ? WHERE id = ?').run([
      isBetter ? t.clean(name, null) : String(row['name']),
      JSON.stringify(entries),
      isBetter ? origin : String(row['origin']),
      JSON.stringify({ ...labels, untrusted: !isBetter && row['origin'] === 'untrusted' }),
      String(row['id']),
    ]);
  }

  ofCard(t: Tx, ctx: PeopleContext, card: ContactCard): FromCard {
    const name = card.name.trim() || (card.organisation ?? '').trim() || null;
    const given = [
      ...card.emails.flatMap((x) => parseHandle('email', x) ?? []),
      ...card.phones.flatMap((x) => parseHandle('phone', x) ?? []),
    ].filter((h, i, all) => all.findIndex((x) => isSame(x, h)) === i && !this.#isOwn(t, ctx.space, h));
    const theirs: Person[] = [];
    const shared: FromCard['shared'] = [];
    const free: Handle[] = [];
    for (const h of given) {
      const p = this.byHandle(t, ctx, h);
      if (p === null) free.push(h);
      // A stranger's own word on their name does not stand against that of the owner's address book.
      else if (
        name === null ||
        this.#row(t, p.entityId)['origin'] === 'untrusted' ||
        canBeOne(p.name, name)
      ) {
        if (!theirs.some((x) => x.entityId === p.entityId)) theirs.push(p);
      } else shared.push({ handle: h.value, with: p.name });
    }
    const [first, ...others] = this.#rows(t, ctx.space)
      .map((row) => String(row['id']))
      .filter((id) => theirs.some((p) => p.entityId === id));
    if (first === undefined) {
      if (free.length === 0) return { person: null, shared };
      return { person: this.#insert(t, ctx, free, name, 'imported'), shared };
    }
    // The owner once said that these are two, and a card that still has both addresses does not know better.
    for (const other of others) if (!this.areApart(t, first, other)) this.merge(t, first, other, 'code');
    const fresh = free.filter((h) => !this.areApart(t, first, h.value));
    this.#learn(t, ctx, first, fresh, name, 'imported');
    if (fresh.length > 0) this.#tell(t, ctx.space, first, fresh);
    return { person: this.get(t, ctx, first), shared };
  }

  // -- Two who are one, and one who is two

  merge(t: Tx, intoId: string, fromId: string, by: 'owner' | 'code'): Person {
    const [a, b] = [this.#row(t, intoId), this.#row(t, fromId)];
    const [into, from] = [personOf(a), personOf(b)];
    if (into.entityId === from.entityId) return into;
    // Nobody is told that there is somebody of that id in the other space.
    if (a['space'] !== b['space']) throw new XinuError('not_found', 'there is no such person in this space');
    const gained = without(from.handles, into.handles);
    const said = [into, from].flatMap((p) =>
      p.audienceConfirmed && p.audience !== null ? [p.audience] : [],
    );
    const isDivided = new Set(said).size > 1;
    const pins = new Set([into.voicePin, from.voicePin].filter((v) => v !== null));
    const audience = isDivided ? null : (said[0] ?? into.audience ?? from.audience);
    const isTheirName = into.name.includes('@') || rank(b['origin'] as Origin) > rank(a['origin'] as Origin);
    const origin = isTheirName ? b['origin'] : a['origin'];
    const labels = { ...unionLabels(labelsIn(a), labelsIn(b)), untrusted: origin === 'untrusted' };
    t.prepare(
      `UPDATE entities SET name = ?, handles = ?, audience = ?, audience_confirmed = ?, voice_pin = ?, origin = ?,
         labels = ? WHERE id = ?`,
    ).run([
      isTheirName ? from.name : into.name,
      JSON.stringify([...(JSON.parse(String(a['handles'])) as Json[]), ...gained.map(entryOf)]),
      ...[audience, !isDivided && said.length > 0 ? 1 : 0, pins.size === 1 ? ([...pins][0] ?? null) : null],
      ...[String(origin), JSON.stringify(labels), into.entityId],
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
    if (isDivided || pins.size > 1) this.#p.divided(t, String(a['space']), now, [...new Set(said)]);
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
    if (holder?.entityId === id) return holder;
    if (holder === null) {
      this.#learn(t, ctx, id, [h], null, 'owner');
      this.#tell(t, ctx.space, id, [h]);
      return personOf(this.#row(t, id));
    }
    // Somebody with other addresses keeps those: only this one was said to belong elsewhere.
    const from = holder.handles.length > 1 ? this.split(t, holder.entityId, [h]).entityId : holder.entityId;
    return this.merge(t, id, from, 'owner');
  }

  apart(t: Tx, entityId: string, other: string): void {
    keepApart(t, entityId, other, this.#p.clock.now());
  }
  areApart(r: Reader, entityId: string, other: string): boolean {
    return areTwo(r, entityId, other);
  }

  split(t: Tx, entityId: string, handles: Handle[]): Person {
    const row = this.#row(t, entityId);
    const [space, id] = [String(row['space']), String(row['id'])];
    const p = personOf(row);
    const theirs = p.handles.filter((h) => handles.some((x) => isSame(h, x)));
    if (theirs.length === 0 || theirs.length !== handles.length || theirs.length === p.handles.length)
      throw new XinuError('invalid_argument', 'give some of the addresses of this person, and not all', {
        field: 'handles',
      });
    // Whoever had just these before gets their own row back, with their name and what the owner had said of them.
    const back = t
      .prepare(`${SELECT} AND merged_into = ? ORDER BY created_at, id`)
      .all([id])
      .find((x) => {
        const had = personOf(x).handles;
        return had.length > 0 && without(had, theirs).length === 0;
      });
    const before = back === undefined ? null : this.#beforeJoin(t, id, String(back['id']), keptOf(row));
    t.prepare(
      'UPDATE entities SET handles = ?, audience = ?, audience_confirmed = ?, voice_pin = ? WHERE id = ?',
    ).run([
      JSON.stringify(without(p.handles, theirs).map(entryOf)),
      ...(before === null
        ? [p.audience, p.audienceConfirmed ? 1 : 0, p.voicePin]
        : [before.audience, before.audienceConfirmed ? 1 : 0, before.voicePin]),
      id,
    ]);
    let other: Person;
    if (back === undefined) {
      const origin = row['origin'] as Origin;
      other = this.#insert(
        t,
        { space, privateSources: labelsIn(row).privateSources },
        theirs,
        p.name,
        origin,
      );
    } else {
      t.prepare('UPDATE entities SET merged_into = NULL, handles = ? WHERE id = ?').run([
        ...[JSON.stringify(theirs.map(entryOf)), String(back['id'])],
      ]);
      other = personOf(this.#row(t, String(back['id'])));
    }
    note(
      t,
      {
        ...{ op: 'people_split', target: id, origin: 'owner' as const },
        before: JSON.stringify(keptOf(row)),
        after: JSON.stringify({ other: other.entityId }),
      },
      this.#p.clock.now(),
    );
    this.apart(t, id, other.entityId);
    return other;
  }
  /** What the owner had said of the one before the other came, unless they have said something since. */
  #beforeJoin(r: Reader, into: string, from: string, now: Kept): Kept | null {
    const row = r
      .prepare(
        `SELECT before, after FROM memory_audit WHERE op = 'people_join' AND target = ?
           AND json_valid(before) AND before ->> '$.from.id' = ? ORDER BY rowid DESC LIMIT 1`,
      )
      .get([into, from]);
    if (row === undefined) return null;
    const [was, then] = [
      (JSON.parse(String(row['before'])) as { into: Kept }).into,
      JSON.parse(String(row['after'])) as Kept,
    ];
    const said = (k: Kept): string => JSON.stringify([k.audience, k.audienceConfirmed, k.voicePin]);
    return said(then) === said(now) ? was : null;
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
const pairOf = (a: string, b: string): string => JSON.stringify([a, b].sort());
const labelsIn = (row: Row): Labels => {
  const l = JSON.parse(String(row['labels'])) as Partial<Labels>;
  return {
    ...{ spaces: l.spaces ?? [], private: l.private ?? true, untrusted: l.untrusted ?? false },
    privateSources: l.privateSources ?? [],
  };
};
const labelsFor = (ctx: PeopleContext, origin: Origin): Labels => ({
  ...{ spaces: [ctx.space], private: true, untrusted: origin === 'untrusted' },
  privateSources: [...(ctx.privateSources ?? [])],
});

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
export const othersOf = (r: Reader, space: string): JsonObject[] =>
  r
    .prepare(
      `SELECT id, kind, name FROM entities WHERE space = ? AND kind IN ('org', 'place') AND merged_into IS NULL
       ORDER BY name, id`,
    )
    .all([space])
    .map((x) => ({ entityId: String(x['id']), kind: String(x['kind']), name: String(x['name']) }));
