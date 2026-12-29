import { Unlogged, XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { dayIn } from '../memory/dates.ts';
import { standingOf } from '../memory/now.ts';
import type { Fact } from '../memory/types.ts';
import { areTwo, narrowed, retiredAmong, writtenLately } from '../memory/people.ts';
import { isKnown, writtenLast } from '../policy/correspondents.ts';
import { isAmong } from './addresses.ts';
import { plain } from './normalise.ts';
import {
  type Person,
  audienceFor,
  calledIn,
  namedLike,
  peopleOf,
  sharing,
  takenFor,
  toldToWrite,
} from './relations.ts';
import type { Account, Audiences, Recipient, SamePerson } from './types.ts';

export interface Named {
  entity?: string;
  handle?: string;
  kind: Recipient['kind'];
}
/** `isOld`: no card has it any more, so only a tap of the owner on a device of theirs chooses it. */
export interface Option {
  label: string;
  handle: string;
  isOld?: true;
}
/** A name that more than one person, or more than one address of one, answers to. `of`: the recipient as they were given. */
export class Ambiguous extends Unlogged {
  readonly asked: string;
  readonly of: Pick<Named, 'entity' | 'handle'>;
  readonly options: Option[];
  /** All of them are addresses of one person, and right ones. */
  readonly isOnePerson: boolean;
  constructor(asked: string, of: Pick<Named, 'entity' | 'handle'>, options: Option[], isOnePerson = false) {
    super('ambiguous_target', `"${asked}" can mean more than one`, {
      name: asked,
      options: options.map((o) => ({ ...o })),
    });
    this.asked = asked;
    this.of = of;
    this.options = options;
    this.isOnePerson = isOnePerson;
  }
}
/** The recipients with the address that was chosen in the place of the one who was meant. */
export const withChosen = <T extends Partial<Named>>(
  all: readonly T[],
  of: Pick<Named, 'entity' | 'handle'>,
  handle: string,
): (T | { handle: string; kind?: Named['kind'] })[] =>
  all.map((r) =>
    r.entity === of.entity && r.handle === of.handle
      ? { handle, ...(r.kind === undefined ? {} : { kind: r.kind }) }
      : r,
  );

/** `Karl Berg <karl@example.com>` as a name and an address. */
function parted(handle: string): { handle: string; name?: string } {
  const found = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/u.exec(handle);
  const [, name = '', address = handle.trim()] = found ?? [];
  return name === '' ? { handle: address } : { handle: address, name };
}

/** Each recipient as one exact address, with who they are to the owner as far as that is known (rules 1 to 3). */
export function whoGets(
  r: Reader,
  q: {
    space: string;
    to: readonly Named[];
    said: string;
    audiences: Audiences;
    account: Account;
    fits: (handle: string) => boolean;
    /** Who takes part in the conversation that is answered. */
    thread: readonly string[];
    /** Addresses that the owner has chosen on a card, so that it does not matter how old they are. */
    tapped: readonly string[];
    now: number;
  },
): { recipients: Recipient[]; same: SamePerson | null } {
  const people = peopleOf(r, q.space);
  let same: SamePerson | null = null;
  interface Found extends Pick<Recipient, 'kind' | 'handle' | 'name'> {
    person?: Person;
    /** They have the name of somebody known, and an address that nobody knows. */
    isStranger?: true;
  }
  // The card asks about one of them. Any other stands there with the address alone.
  const isAsked = (handle: string, known: Person): boolean => {
    if (same !== null || areTwo(r, known.id, handle)) return false;
    same = { handle, entity: known.id, name: known.name, known: known.handles[0] ?? '' };
    return true;
  };
  const stranger = (kind: Found['kind'], handle: string, known: Person, name?: string): Found => {
    if (!isAsked(handle, known)) return { kind, handle, isStranger: true };
    return { kind, handle, ...(name === undefined ? {} : { name }), isStranger: true };
  };
  const isReader = (p: Person): boolean =>
    q.to.some((n) => {
      const h = n.handle === undefined ? null : parted(n.handle).handle;
      return h === null
        ? n.entity === p.id || (n.entity !== undefined && namedLike([p], n.entity).length > 0)
        : isAmong(p.handles, h);
    });
  /** An address that a bot read somewhere and that is no longer right: the owner says which is meant. */
  const mustBeCurrent = (n: Named, handle: string): void => {
    if (isAmong(q.tapped, handle)) return;
    const [left] = retiredAmong(r, q.space, [handle], q.said);
    const person = people.find((p) => p.id === left?.entityId);
    if (person === undefined) return;
    const now = current(person).filter(q.fits);
    throw new Ambiguous(person.name, n, [
      ...now.map((h) => ({ label: `${person.name} (${h})`, handle: h })),
      leftOf(person, handle),
    ]);
  };
  const found = q.to.map((n): Found => {
    const given = n.handle === undefined ? null : parted(n.handle);
    const byHandle = (h: string): Person | undefined => people.find((p) => isAmong(p.handles, h));
    if (given !== null) mustBeCurrent(n, given.handle);
    if (n.entity?.startsWith('ent_') === true) {
      const person = people.find((p) => p.id === n.entity);
      if (person === undefined) throw new XinuError('not_found', 'there is no such person in this space');
      if (given === null)
        return { kind: n.kind, name: person.name, person, handle: oneHandle(r, q, person, n) };
      const theirs = byHandle(given.handle);
      return theirs === undefined
        ? stranger(n.kind, given.handle, person, person.name)
        : { kind: n.kind, handle: given.handle, name: theirs.name, person: theirs };
    }
    const name = n.entity ?? given?.name;
    if (given !== null) {
      const person = byHandle(given.handle);
      if (person !== undefined) return { kind: n.kind, handle: given.handle, name: person.name, person };
      // Whoever has the name of a friend, or gets what was meant for one, is not that friend for it. Somebody with
      // another surname beside the friend is somebody else, and nobody to ask about.
      const [known] = [
        ...(name === undefined
          ? []
          : takenFor(people, name, q.said).filter((p) => !isReader(p) || canBe(p.name, name))),
        ...toldToWrite(
          q.said,
          people.filter((p) => !isReader(p)),
          given.handle,
        ),
      ];
      if (known !== undefined) return stranger(n.kind, given.handle, known, name);
      return { kind: n.kind, handle: given.handle, ...(name === undefined ? {} : { name }) };
    }
    if (name === undefined)
      throw new XinuError('invalid_argument', 'a recipient has a `handle` or an `entity`', {
        field: 'recipients',
      });
    const within = (all: readonly Person[]): Person[] => all.filter((p) => current(p).some(q.fits));
    const alike = within(namedLike(people, name));
    // "My friend Nora" is the one of them who is a friend, also beside somebody who is kept as "Nora" alone.
    const all = within(people.filter((p) => ` ${plain(p.name)} `.includes(` ${plain(name)} `)));
    const called = all.length > 1 ? calledIn(q.said, { handle: '', name }, q.audiences, false) : null;
    const so = all.filter((p) => p.audience !== null && p.audience === called?.audience);
    // Of several with one name code finds the one who is meant where it can (rule 23 of L21), and asks where it cannot.
    const meant =
      so.length === 1
        ? so
        : narrowed(alike, (p) => p.handles, {
            ...{ thread: q.thread, channel: q.fits, recent: writtenLately(r, q.space, q.now) },
          });
    const [person] = meant;
    const left = namedLike(people, name).flatMap((p) => p.old.filter(q.fits).map((h) => leftOf(p, h)));
    if (person === undefined && left.length > 0) throw new Ambiguous(name, n, left);
    if (person === undefined)
      throw new Unlogged(
        'not_found',
        `no address is known for "${name}" there. Look it up, or ask the owner`,
        {
          name,
        },
      );
    if (meant.length > 1)
      throw new Ambiguous(
        name,
        n,
        meant.map((p) => {
          const handle = current(p).find(q.fits) ?? '';
          return { label: `${p.name} (${handle})`, handle };
        }),
      );
    return { kind: n.kind, name: person.name, person, handle: oneHandle(r, q, person, n) };
  });
  const isOnly = found.filter((f) => f.kind === 'to').length === 1;
  const recipients = found.map(({ kind, handle, name, person, isStranger = false }): Recipient => {
    const base = {
      ...{ kind, handle },
      ...(name === undefined ? {} : { name }),
      // Whoever only a text from outside has named is nobody the owner knows, whatever row there is of them.
      ...(person !== undefined && (person.isKnown || isKnown(r, q.account.id, handle))
        ? { entity: person.id }
        : {}),
      ...(person?.pin == null ? {} : { pin: person.pin }),
    };
    if (person?.confirmed === true && person.audience !== null)
      return { ...base, audience: person.audience, knownBy: 'confirmed' };
    // What the owner says of somebody is not true of whoever has their name. Until the owner has said who this is,
    // nothing is taken for granted.
    if (isStranger) return base;
    const others = name === undefined ? [] : sharing(people, name).filter((p) => p.id !== person?.id);
    const whom = { handle, ...(name === undefined ? {} : { name }), isShared: others.length > 0 };
    if (whom.isShared && person !== undefined) {
      // "My friend Nora" is true of the one of them who is a friend, and this is another one.
      const word = calledIn(q.said, { ...whom, isShared: false }, q.audiences, false)?.audience;
      const [friend, ...more] = others.filter((p) => p.audience !== null && p.audience === word);
      const isSure = calledIn(q.said, whom, q.audiences, false) !== null || person.audience === word;
      if (friend !== undefined && more.length === 0 && !isSure && !isReader(friend)) isAsked(handle, friend);
    }
    // An address alone beside somebody whom the owner named: the word is about them.
    const isTheirs = name === undefined && toldToWrite(q.said, people.filter(isReader), handle).length > 0;
    const known = audienceFor(r, {
      ...{ space: q.space, said: q.said, audiences: q.audiences, whom, now: q.now },
      ...{ account: q.account.label, isOnly: isOnly && kind === 'to' && !isTheirs },
      ...(person?.audience == null ? {} : { suggested: person.audience }),
    });
    return known === null ? base : { ...base, audience: known.audience, knownBy: known.by };
  });
  return { recipients, same };
}

/** "Nora" can be Nora Lind, and Nora Falk cannot. */
const canBe = (known: string, name: string): boolean => {
  const [a, b] = [known, name].map((n) => plain(n).split(' ')) as [string[], string[]];
  return a.length < 2 || b.length < 2 || a.at(-1) === b.at(-1);
};

const current = (p: Person): string[] => p.handles.filter((h) => !p.old.includes(h));
/** An address that their card has no more is offered to the owner, and never taken for them. */
const leftOf = (p: Person, handle: string): Option => ({
  ...{ label: `${p.name} (${handle}, no longer in your address book)`, handle },
  isOld: true,
});

/** The one address of a person in this channel; of several the one that was written to last. */
function oneHandle(
  r: Reader,
  q: { account: Account; fits: (h: string) => boolean },
  person: Person,
  of: Named,
): string {
  const fit = current(person).filter(q.fits);
  const [first] = fit;
  const left = person.old.filter(q.fits);
  if (first === undefined && left.length > 0)
    throw new Ambiguous(
      person.name,
      of,
      left.map((h) => leftOf(person, h)),
    );
  if (first === undefined)
    throw new Unlogged('not_found', `no address is known for "${person.name}" there`, { name: person.name });
  if (fit.length === 1) return first;
  const last = writtenLast(r, q.account.id, fit);
  if (last !== null) return last;
  throw new Ambiguous(
    person.name,
    of,
    fit.map((handle) => ({ label: handle, handle })),
    true,
  );
}

/**
 * How the owner signs at this moment: by their profile, else by what they said of themself last. Two names that nobody
 * has settled are no reason to ask before each text, so the newest one signs.
 */
export function ownerName(r: Reader, profile: string | null, now: number): string | null {
  const said = /\b(?:my name is|name\s*:|call me|i am|i'm)\s+(\p{Lu}[\p{L}'’-]+)/iu.exec(profile ?? '')?.[1];
  if (said !== undefined && /^\p{Lu}/u.test(said)) return said;
  const today = dayIn(now, ownerZone(r));
  const fits = (f: Fact): boolean => f.origin === 'owner' && f.scope === 'owner';
  const [name] = ['first_name', 'name'].flatMap((key) =>
    standingOf(r, { subject: 'owner', key, today, fits }).slice(0, 1),
  );
  return /^\p{Lu}[\p{L}'’-]+/u.exec(name?.f.value ?? '')?.[0] ?? null;
}
