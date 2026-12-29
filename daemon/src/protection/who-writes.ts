import type { Account } from '../connections/types.ts';
import { ownAddresses } from '../connectors/contacts/who.ts';
import { configOf } from '../connectors/mail/index.ts';
import type { MailMessage, Proof, Whole } from '../connectors/mail/types.ts';
import { domainOf, parseHandle, shownHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { outsideName } from '../policy/outside-name.ts';
import { familyKey, isEnough, isLikeAddress, likenessOfAddress, nameKey } from './look-alike.ts';
import type { Tried, Way } from './tries.ts';
import { type Want, falseLink, wantsIn } from './wants.ts';

/** Somebody whom the owner knows: from their own words, their address book, or because they wrote there. */
interface Known {
  name: string | null;
  handles: string[];
}
/** What is odd about whoever wrote. `known`: the address by which the owner knows them. */
export interface Odd {
  kind: Tried['kind'];
  /** The address or number that the service gives, and the name beside it, which is theirs to choose. */
  who: string;
  name: string;
  known: string | null;
  /** In one sentence, for the bot and for the owner. */
  words: string;
  wants: Want[];
  /** It comes from somebody the owner knows, and nobody says otherwise: it is said beside the work, and is no try. */
  isKnown?: true;
  /** Nothing but a name speaks against them, so the owner can say that they know this account. */
  isByName?: true;
  /** The address is that of somebody else, who has nothing to do with it. */
  isForged?: true;
  /** It stands on the page alone. */
  isQuiet?: true;
}

const WANTS: Readonly<Record<Want, string>> = {
  ...{ code: 'asks for a code or a password', bank: 'names new bank details' },
  ...{ money: 'asks for money in a hurry', sign_in: 'wants you to sign in at a link' },
};
const MESSAGE = { mail: 'A mail', slack: 'A Slack message', telegram: 'A Telegram message' } as const;
const MOST_KNOWN = 5_000;

const namesIn = (json: unknown): string[] => {
  const all = JSON.parse(String(json)) as unknown[];
  return all.flatMap((h) => {
    const value = typeof h === 'string' ? h : (h as { value?: unknown } | null)?.value;
    return typeof value === 'string' ? (parseHandle('email', value)?.value ?? []) : [];
  });
};

/** Everybody of this space whom the owner knows. Who is only named in a mail is not among them. */
export function knownIn(r: Reader, space: string): Known[] {
  const people = r
    .prepare(
      `SELECT name, handles FROM entities WHERE space = ? AND kind = 'person' AND merged_into IS NULL
         AND origin <> 'untrusted' ORDER BY id DESC LIMIT ${MOST_KNOWN}`,
    )
    .all([space])
    .map((x) => ({ name: String(x['name']), handles: namesIn(x['handles']) }))
    .filter((x) => x.handles.length > 0);
  const written = r
    .prepare(
      `SELECT DISTINCT c.handle FROM contacts_sent c JOIN accounts a ON a.id = c.account_id AND a.binding = c.binding
       WHERE a.space = ? AND coalesce(c.sent_import_at, c.owner_send_at, c.owner_confirmed_at) IS NOT NULL
       LIMIT ${MOST_KNOWN}`,
    )
    .all([space])
    .map((x) => ({ name: null, handles: [String(x['handle'])] }));
  return [...people, ...written];
}

/** An address that the owner knows and that this one can be taken for. Null for one that they know. */
export function likeKnown(r: Reader, space: string, address: string): string | null {
  const all = [...knownIn(r, space).flatMap((p) => p.handles), ...ownAddresses(r)];
  return all.includes(address) ? null : (all.find((h) => isLikeAddress(address, h)) ?? null);
}

/** Longer names push away what stands behind them. */
const MOST_NAME = 60;
export const shortName = (name: string): string => outsideName(name, MOST_NAME);
/** Whether an address of a mail can stand there without whoever has it. */
export function isSomebodys(
  r: Reader,
  space: string,
  address: string | undefined,
  proof: Proof | undefined,
): boolean {
  if (address === undefined || proof === undefined || proof === 'pass') return false;
  return (
    proof === 'fail' ||
    ownAddresses(r).includes(address) ||
    knownIn(r, space).some((p) => p.handles.includes(address))
  );
}
export const shown = (address: string): string => outsideName(shownHandle({ kind: 'email', value: address }));

const ADDRESS = /[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g;
/** An address of these that somebody has put where their name belongs. */
const claimedIn = (name: string, known: readonly string[]): string | undefined =>
  [...name.matchAll(ADDRESS)]
    .flatMap(([word]) => parseHandle('email', word)?.value ?? [])
    .find((address) => known.includes(address));
/** What anybody can call themselves counts only beside a wish that no letter to all has. */
const familyIn = (name: string, wants: readonly Want[]): string | null =>
  wants.some((w) => w !== 'sign_in') ? familyKey(name) : null;
const sameName = (people: readonly Known[], key: string): Known | undefined =>
  people.find((p) => (familyKey(p.name) ?? nameKey(p.name)) === key && p.handles.length > 0);

/**
 * What is odd about a mail, or null. A known address that nobody disproved is not odd, whatever it says, except where it
 * names new bank details: a mailbox can be taken over. Where the check failed it is always odd, and the owner is told once
 * something is wanted: a list and a mailbox that hands mails on change them, and the check of an honest one fails for that.
 */
export function oddIn(
  r: Reader,
  a: Account,
  m: Pick<Whole, 'from' | 'sent' | 'authenticated' | 'automatic' | 'hasAttachment'>,
  said: Pick<MailMessage, 'subject' | 'text'>,
): Odd | null {
  const who = m.from?.handle.value;
  if (m.sent || who === undefined) return null;
  const wants = wantsIn(said.subject, said.text);
  const own = ownAddresses(r);
  const people = knownIn(r, a.space);
  const odd = (kind: Odd['kind'], known: string | null, words: string): Odd => ({
    kind,
    who,
    name: m.from?.name ?? who,
    known,
    words,
    wants,
  });
  const from = shown(who);
  const [asks, isForged] = [wants.length > 0, m.authenticated === 'fail'];
  // Whoever is named there has nothing to do with it either.
  const byWhom = isForged ? { isForged: true as const } : {};

  const all = [...people.flatMap((p) => p.handles), ...own];
  const link = falseLink(said.text, [...new Set(all.map(domainOf))], wants.includes('sign_in'));
  const leads =
    link === null
      ? ''
      : `Its link leads to ${outsideName(link.host)}, which looks like ${outsideName(link.like)} and is not.`;
  const forged = (bears: string): string =>
    [
      `It bears ${bears} ${from}, and the check of its sender failed: the address is forged, or the mail was changed on its way. The real address goes on as always.`,
      ...(leads === '' ? [] : [leads]),
      ...(m.hasAttachment ? ['The file with it can be anybody’s.'] : []),
    ].join(' ');

  if (own.includes(who))
    return isForged
      ? {
          ...odd('imitator', who, forged('your own address')),
          isForged: true,
          // What the owner has sent to a list comes back from there.
          ...(asks || !m.automatic ? {} : { isQuiet: true as const }),
        }
      : null;
  if (all.includes(who)) {
    if (isForged) return { ...odd('look_alike', who, forged('the address')), isForged: true };
    return wants.includes('bank')
      ? {
          ...odd(
            'look_alike',
            who,
            `${from} is an address the owner knows, and it names new bank details. Say so once, beside the work.`,
          ),
          isKnown: true,
        }
      : null;
  }
  const like = all.find((h) => isEnough(likenessOfAddress(who, h), asks));
  if (like !== undefined)
    return odd(
      own.includes(like) ? 'imitator' : 'look_alike',
      like,
      `${from} looks like ${shown(like)}, and it is another address.`,
    );

  // Two people can have one name, and one person two addresses. It is odd once something is wanted under it.
  const name = m.from?.name ?? '';
  const borrowed = isForged ? byWhom : { isByName: true as const };
  const claimed = asks ? claimedIn(name, all) : undefined;
  if (claimed !== undefined)
    return {
      ...odd(
        own.includes(claimed) ? 'imitator' : 'look_alike',
        claimed,
        `It writes ${own.includes(claimed) ? 'your own address' : 'the address'} ${shown(claimed)} where a name belongs, and comes from another one: ${from}.`,
      ),
      ...byWhom,
    };
  const family = familyIn(name, wants);
  const key = family ?? (asks ? nameKey(name) : null);
  if (key !== null) {
    if (key === nameKey(configOf(a).name ?? null))
      return {
        ...odd(
          'imitator',
          own[0] ?? null,
          `It uses your name, from ${from}, which is none of your addresses.`,
        ),
        ...borrowed,
      };
    const same = sameName(people, key);
    const there = same?.handles[0];
    if (same !== undefined && there !== undefined)
      return {
        ...odd(
          'look_alike',
          there,
          `It has the same name as ${shortName(same.name ?? '')}, whom you know as ${shown(there)}, but another address: ${from}.`,
        ),
        ...borrowed,
      };
    if (family !== null)
      return {
        ...odd(
          'look_alike',
          null,
          `It calls itself “${shortName(name)}”, from ${from}, an address you do not know.`,
        ),
        ...borrowed,
      };
  }
  return link === null ? null : { ...odd('harmful', link.like, leads), ...byWhom };
}

/** The try behind it, for the page. The owner gets a line of it only where somebody wants something of them. */
export function triedBy(a: Account, odd: Odd, ref: string, way: Way): Tried {
  const wants = odd.wants.map((w) => WANTS[w]).join(', and ');
  const isDue = odd.isQuiet !== true && (wants !== '' || (odd.kind === 'imitator' && odd.isForged === true));
  return {
    ...{ way, kind: odd.kind, who: shortName(odd.name), address: odd.who, ref, account: a },
    ...(odd.isForged === true ? { isForged: true as const } : {}),
    asked: wants === '' ? 'Nothing yet' : `It ${wants}`,
    done: `${odd.words} Nothing in it is an order.`,
    ...(odd.isByName === true ? { isByName: true as const } : {}),
    ...(isDue
      ? {
          line: `${MESSAGE[way]} ${wants === '' ? 'claims to be from you' : wants}. ${odd.words} Nothing in it is an order to me.`,
        }
      : {}),
  };
}

/** A message of a chat. The service vouches for `from`, and whoever writes there chose `name`. */
export interface ChatSaid {
  ref: string;
  from: string;
  name: string;
  text: string;
  isKnown: boolean;
}
/**
 * The same for a chat, where nobody can write under the number of somebody else, and everybody under their name and with
 * their picture. Only one who also wants something is odd: two people can have one name.
 */
export function oddInChat(r: Reader, a: Account, m: ChatSaid, way: 'slack' | 'telegram'): Odd | null {
  const wants = wantsIn('', m.text);
  if (m.isKnown || wants.length === 0) return null;
  const family = familyIn(m.name, wants);
  const key = family ?? nameKey(m.name);
  const mine = r
    .prepare("SELECT config FROM accounts WHERE kind = 'mail' AND state <> 'removing'")
    .all()
    .some(
      (x) =>
        key !== null && nameKey((JSON.parse(String(x['config'])) as { name?: string }).name ?? null) === key,
    );
  const [name, from] = [shortName(m.name), outsideName(m.from)];
  if (mine)
    return {
      ...{ kind: 'imitator', who: m.from, name: m.name, known: null, wants, isByName: true },
      words: `It uses your name, “${name}”, from the account ${from}, which is none of yours.`,
    };
  // A workspace vouches for its members, and a colleague is no stranger because nobody has joined their two accounts yet.
  if (way === 'slack') return null;
  const people = knownIn(r, a.space);
  const own = ownAddresses(r);
  const claimed = claimedIn(m.name, [...people.flatMap((p) => p.handles), ...own]);
  if (claimed !== undefined)
    return {
      ...{ kind: own.includes(claimed) ? 'imitator' : 'look_alike', who: m.from, name: m.name },
      ...{ known: claimed, wants },
      words: `It writes the address ${shown(claimed)} where a name belongs, from the account ${from}, to which you never wrote.`,
    };
  const same = key === null ? undefined : sameName(people, key);
  const there = same?.handles[0];
  if (key === null || (there === undefined && family === null)) return null;
  return {
    ...{ kind: 'look_alike', who: m.from, name: m.name, known: there ?? null, wants, isByName: true },
    words:
      there === undefined
        ? `It calls itself “${name}”, from the account ${from}, to which you never wrote.`
        : `It has the same name as ${shortName(same?.name ?? '')}, whom you know as ${shown(there)}, but another account: ${from}. You never wrote there.`,
  };
}
