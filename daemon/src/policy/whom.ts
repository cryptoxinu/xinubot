import { ownAddresses } from '../connectors/contacts/who.ts';
import { entriesIn, knownIn } from '../memory/people-handles.ts';
import { predicateOf, secondOf, spoken } from '../memory/predicates.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { TITLE } from '../voices/prompt.ts';
import { OVER } from '../voices/relations.ts';
import { type Case, findAccount, handleOf } from './case.ts';
import { isKnown } from './correspondents.ts';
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
  /** A group of texts: whoever is in it can give it another name. */
  isRenamed?: true;
}

const plain = (text: string): string =>
  text
    .normalize('NFC')
    .replaceAll(/[‘’‚]/g, "'")
    .toLowerCase()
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

/**
 * The accounts by which it goes, and those by which a routine is to post each time. The texts of a routine name their chat
 * themselves (`StandingOnly.text`), so the groups of texts are not looked through for them.
 */
const accountsOf = ({ recipients, account, a }: Case): Set<string> =>
  new Set([
    ...recipients.map((p) => p.account),
    ...(account === null ? [] : [account.id]),
    ...(a.standing ?? []).flatMap((x) =>
      x.account === null || x.only?.text !== undefined ? [] : [x.account],
    ),
  ]);
/** The channels and groups of these accounts. A bot can post only where the owner has let it in. */
const channelsOf = (c: Case): Known[] =>
  [...accountsOf(c)]
    .flatMap((id) => namesRule(findAccount(c.t, id)?.kind ?? '')?.(c.t, id) ?? [])
    .map(({ handle, name }) => ({
      ...{ id: handle, name, names: [name], handles: [handleOf(handle)] },
      ...{ isPerson: false, isOurs: true },
      ...(c.send?.channel === 'text' ? { isRenamed: true as const } : {}),
    }));

/** The group of texts that an act writes into, and its name. Slack and mail say in the act itself who gets it. */
export function groupOf(c: Case): { id: string; name: string | null; members: string[] } | null {
  if (c.send?.channel !== 'text' || (c.send.participants.length < 2 && c.a.textGroup !== true)) return null;
  const { account, chat, participants } = c.send;
  const id = handleOf(chat);
  const all = namesRule(findAccount(c.t, account)?.kind ?? '')?.(c.t, account) ?? [];
  const name = all.find((x) => handleOf(x.handle) === id)?.name ?? null;
  return { id, name, members: participants.map(handleOf) };
}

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

  /**
   * Everybody for whom these words of the owner can stand. One: it is they. More: only the owner knows. `text`: all that they
   * said, as a reader can quote "Reed" out of "Mrs. Reed". Nobody: also where "Mr. Reed" and "Mrs. Reed" stand there and only
   * one of them is known, for the quote does not say which of the two gets it.
   */
  meantBy(words: string, text = ''): Meant[] {
    const titles = titlesBefore(words, text);
    const found = titles.map((title) => {
      const said = `${title} ${words}`.trim();
      const named = this.#named(said);
      return named.length > 0 ? named : this.#related(said);
    });
    const all = onceEach(found.flat());
    const isClear = titles.filter((x) => x !== '').length < 2 && found.every((x) => x.length > 0);
    return all.length > 1 || isClear ? all : [];
  }
  /** Where nobody has the last name that they gave: whoever has the first name. The owner has not named them. */
  nearTo(words: string): Meant[] {
    const around = withoutOwned(words);
    return onceEach(this.#all.filter((e) => isFirstNameIn(e, around) && this.#isTheirs(e)));
  }

  /** The whole name counts before a part of it, and that before a name inside of longer words, as in "my friend Anna". */
  #named(words: string): Known[] {
    const wanted = plain(words);
    const bare = withoutArticle(wanted);
    const group = groupIn(bare);
    const title = titleOf(words);
    const untitled = plain(words.trim().replace(TITLE, ''));
    const around = withoutOwned(words);
    const has = (e: Known, fits: (name: string) => boolean): boolean => e.names.some(fits);
    let found: Known[] = [];
    for (const fits of [
      (e: Known) => has(e, (n) => plain(n) === wanted),
      (e: Known) => has(e, (n) => holds(n, wanted)),
      (e: Known) => e.isRenamed === true && has(e, (n) => holds(n, group)),
      // "Ms. Reed" is the card "Ms. Dana Reed". Without her title on it a card can be of somebody else of that name.
      (e: Known) => title !== '' && has(e, (n) => titleOf(n) === title && holds(n, untitled)),
      (e: Known) => has(e, (n) => holds(around, n)) && hasLastName(e, around),
      (e: Known) => isFirstNameIn(e, around) && hasLastName(e, around),
    ]) {
      const had = found;
      const here = this.#all.filter((e) => fits(e) && !had.includes(e) && this.#isTheirs(e));
      // Whom they have only written to once has given themself that name: they never stand alone for one of the owner's own.
      found = had.length === 0 ? here : [...had, ...here.filter((e) => e.isOurs)];
      if (found.some((e) => e.isOurs)) break;
    }
    // A group can have been given the very name of another one, so each that could be called so counts.
    const alike = found.some((e) => e.isRenamed)
      ? this.#all.filter(
          (e) => e.isRenamed && !found.includes(e) && [bare, group].some((x) => has(e, (n) => holds(n, x))),
        )
      : [];
    return [...found, ...alike];
  }

  /** "My landlord", as the owner once told: "Karl Berg, relation, landlord" or "owner, spouse, Maya". */
  #related(words: string): Known[] {
    const said = withoutArticle(plain(words));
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
      // "Husband of Mrs. Reed" is not Mrs. Reed.
      const isTitled = titleOf(words) !== '' || titlesBefore(words, value).some((x) => x !== '');
      return tells && holds(value, said) && !isTitled && !OVER.test(value.toLowerCase()) ? [subject] : [];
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

/** Two cards with an address in common are one person. */
function onceEach(found: readonly Known[]): Meant[] {
  const people: Meant[] = [];
  for (const { id, name, handles } of found)
    if (!people.some((p) => p.handles.some((h) => handles.includes(h)))) people.push({ id, name, handles });
  return people;
}

/** "Anna's sister" is not Anna. */
const withoutOwned = (words: string): string => words.replaceAll(/[\p{L}\p{N}]+['’]s(?!\p{L})/gu, '|');
const withoutArticle = (said: string): string => said.replace(/^(?:my|our|the) /, '');
/** "The choir group" can be called "Lakeside choir". Empty where they did not say that it is a group, or not which. */
const groupIn = (said: string): string =>
  /^(?!group chat$)(.+?) (?:group chat|group|chat)$/.exec(said)?.[1] ?? '';
/** "mrs" of "Mrs. Reed". Empty where there is none. */
const titleOf = (name: string): string => plain(TITLE.exec(name.trim())?.[0] ?? '');
const isTitle = (word: string): boolean => titleOf(`${word} x`) !== '';
/** Each title that stands before these words in the text, and '' where they have none there, as in "I miss Anna". */
function titlesBefore(words: string, text: string): string[] {
  const all = plain(text.replaceAll(/\bmiss\b/g, '|')).split(' ');
  const part = plain(words).split(' ');
  const titles = all.flatMap((_, i) => {
    if (!part.every((x, k) => all[i + k] === x)) return [];
    const before = all[i - 1] ?? '';
    return [isTitle(before) ? before : ''];
  });
  return titles.length === 0 ? [''] : [...new Set(titles)];
}
const firstOf = (name: string): string => plain(name.replace(TITLE, '')).split(' ')[0] ?? '';
const isFirstNameIn = (e: Known, around: string): boolean =>
  e.isPerson && e.names.some((n) => holds(around, firstOf(n)));
/**
 * Whether a last name that the owner gave is one of this person: as it stands on a card, by its first letter, or in an
 * address. Without one the first name is enough, but not behind a title: "Mrs. Reed" is neither Reed Lane nor Dr. Reed.
 */
function hasLastName(e: Known, around: string): boolean {
  if (!e.isPerson) return true;
  const said = plain(around).split(' ');
  return e.names.some((n) => {
    const at = said.indexOf(firstOf(n));
    if (at === -1) return false;
    const after = said.slice(at + 1);
    const before = said[at - 1] ?? '';
    if (isTitle(before) && titleOf(n) !== before) return isOf(e, after[0] ?? '');
    return after.length === 0 || [after[0] ?? '', after.at(-1) ?? ''].some((last) => isOf(e, last));
  });
}

function isOf(e: Known, last: string): boolean {
  const isPart = (own: string): boolean =>
    own === last || (Math.min(own.length, last.length) === 1 && own[0] === last[0]);
  const inAddress = e.handles.some((h) =>
    plain(h)
      .split(' ')
      .some((x) => x.includes(last)),
  );
  return (last.length > 2 && inAddress) || e.names.some((x) => plain(x).split(' ').slice(1).some(isPart));
}

/** "Sister" and "brother" are both kept as `sibling`, so of a kind with many only its own word says who is meant. */
function isCalled(key: string, said: string): boolean {
  const kind = predicateOf(key);
  const second = secondOf(key).replaceAll('_', ' ');
  if (second !== '' && plain(second) === said) return true;
  const own = [spoken(kind?.slug ?? key), ...(kind === undefined || kind.many ? [] : kind.same)];
  return own.some((w) => plain(w) === said);
}
