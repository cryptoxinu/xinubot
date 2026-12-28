import { ownAddresses } from '../connectors/contacts/who.ts';
import { entriesIn, knownIn } from '../memory/people-handles.ts';
import { predicateOf, secondOf, spoken } from '../memory/predicates.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { TITLE } from '../voices/prompt.ts';
import { OVER } from '../voices/relations.ts';
import { type Case, findAccount, handleOf } from './case.ts';
import { isKnown } from './correspondents.ts';
import { folded } from './ordered-words.ts';
import { namesRule } from './registries.ts';

// Whom the owner means by a name, or by what somebody is to them (R-708). Only people whom they know themself are found: a
// person whom a mail or a page has brought up can be called like a friend.

export interface Meant {
  id: string;
  name: string;
  handles: string[];
}
interface Known extends Meant {
  names: string[];
  isPerson: boolean;
  /** The owner, one of their address books or their own word named them. */
  isOurs: boolean;
}

const plain = (text: string): string =>
  folded(text)
    .replaceAll(/['’]s(?!\p{L})/gu, '')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** Whether these whole words stand in the text. */
export const holds = (text: string, part: string): boolean => {
  const one = plain(part);
  return one !== '' && ` ${plain(text)} `.includes(` ${one} `);
};

function knownOf(c: Case): Known[] {
  return c.t
    .prepare(
      `SELECT id, kind, name, card_names, handles, origin, labels FROM entities
       WHERE space = ? AND merged_into IS NULL AND kind IN ('person', 'org', 'channel') ORDER BY id`,
    )
    .all([c.run.space])
    .map((e) => {
      const cards = Object.values(JSON.parse(String(e['card_names'])) as Record<string, unknown>);
      const labels = JSON.parse(String(e['labels'])) as { untrusted?: boolean };
      return {
        ...{ id: String(e['id']), name: String(e['name']), isPerson: e['kind'] === 'person' },
        names: [String(e['name']), ...cards.filter((n) => typeof n === 'string')],
        handles: entriesIn(e['handles']).flatMap((h) => (knownIn(h).old === true ? [] : [handleOf(h.value)])),
        isOurs: e['origin'] !== 'untrusted' && labels.untrusted !== true,
      };
    });
}

/** The channels and groups of the accounts by which it goes. A bot can post only where the owner has let it in. */
const channelsOf = (c: Case): Known[] =>
  [...new Set([...c.recipients.map((p) => p.account), ...(c.account === null ? [] : [c.account.id])])]
    .flatMap((id) => namesRule(findAccount(c.t, id)?.kind ?? '')?.(c.t, id) ?? [])
    .map(({ handle, name }) => ({
      ...{ id: handle, name, names: [name], handles: [handleOf(handle)] },
      ...{ isPerson: false, isOurs: true },
    }));

/** The people of one act, as the owner knows them. Read once for each judgement. */
export class Whom {
  readonly #c: Case;
  readonly #all: Known[];
  #own: ReadonlySet<string> | null = null;

  constructor(c: Case) {
    this.#c = c;
    this.#all = [...knownOf(c), ...channelsOf(c)];
  }

  /** What the owner calls whoever has this address, where they know them. */
  nameOf(who: string): string | null {
    return this.#all.find((e) => e.handles.includes(who) && this.#isTheirs(e))?.name ?? null;
  }

  /** An address of the owner: "send me the list". */
  isOwner(who: string): boolean {
    this.#own ??= new Set(ownAddresses(this.#c.t).map(handleOf));
    return this.#own.has(who);
  }

  /** Everybody for whom these words of the owner can stand. One: it is they. More: only the owner knows. */
  meantBy(words: string): Meant[] {
    const named = this.#named(words);
    const found = named.length > 0 ? named : this.#related(words);
    // Two cards with an address in common are one person.
    const people: Meant[] = [];
    for (const { id, name, handles } of found)
      if (!people.some((p) => p.handles.some((h) => handles.includes(h)))) people.push({ id, name, handles });
    return people;
  }

  /** The whole name counts before a part of it, and that before a name inside of longer words, as in "my friend Anna". */
  #named(words: string): Known[] {
    const wanted = plain(words);
    // "Anna's sister" is not Anna.
    const around = words.replaceAll(/[\p{L}\p{N}]+['’]s(?!\p{L})/gu, '|');
    const has = (e: Known, fits: (name: string) => boolean): boolean => e.names.some(fits);
    for (const fits of [
      (e: Known) => has(e, (n) => plain(n) === wanted),
      (e: Known) => has(e, (n) => holds(n, wanted)),
      (e: Known) => has(e, (n) => holds(around, n)),
      (e: Known) =>
        e.isPerson && has(e, (n) => holds(around, plain(n.replace(TITLE, '')).split(' ')[0] ?? '')),
    ]) {
      const found = this.#all.filter((e) => fits(e) && this.#isTheirs(e));
      if (found.length > 0) return found;
    }
    return [];
  }

  /** "My landlord", as the owner once told: "Karl Berg, relation, landlord" or "owner, spouse, Maya". */
  #related(words: string): Known[] {
    const said = plain(words).replace(/^(?:my|our|the) /, '');
    if (said === '') return [];
    const facts = this.#c.t
      .prepare(
        `SELECT subject, predicate, value FROM facts
         WHERE kind = 'fact' AND valid_to IS NULL AND origin = 'owner' AND unsure = 0 AND known_to IS NULL
           AND scope IN ('owner', 'space:' || ?) AND id NOT IN (${HIDDEN})`,
      )
      .all([this.#c.run.space]);
    const names = facts.flatMap((f) => {
      const [subject, key, value] = [String(f['subject']), String(f['predicate']), String(f['value'])];
      if (subject.toLowerCase() === 'owner') return isCalled(key, said) ? [value] : [];
      const tells = ['relation', 'role'].includes(predicateOf(key)?.slug ?? '');
      return tells && holds(value, said) && !OVER.test(value.toLowerCase()) ? [subject] : [];
    });
    return [...new Set(names.flatMap((n) => this.#named(n)))];
  }

  #isTheirs(e: Known): boolean {
    return (
      e.isOurs ||
      this.#c.recipients.some((p) => e.handles.includes(p.handle) && isKnown(this.#c.t, p.account, p.handle))
    );
  }
}

/** "Sister" and "brother" are both kept as `sibling`, so of a kind with many only its own word says who is meant. */
function isCalled(key: string, said: string): boolean {
  const kind = predicateOf(key);
  const second = secondOf(key).replaceAll('_', ' ');
  if (second !== '' && plain(second) === said) return true;
  const own = [spoken(kind?.slug ?? key), ...(kind === undefined || kind.many ? [] : kind.same)];
  return own.some((w) => plain(w) === said);
}
