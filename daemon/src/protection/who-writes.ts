import type { Account } from '../connections/types.ts';
import { ownAddresses } from '../connectors/contacts/who.ts';
import { configOf } from '../connectors/mail/index.ts';
import type { MailMessage, Whole } from '../connectors/mail/types.ts';
import { domainOf, parseHandle, shownHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { visible } from '../policy/odd-characters.ts';
import { isEnough, isLikeAddress, likenessOfAddress, nameKey } from './look-alike.ts';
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

const shown = (address: string): string => visible(shownHandle({ kind: 'email', value: address }));

/**
 * What is odd about a mail, or null. A known address that nobody disproved is not odd, whatever it says, except where it
 * names new bank details: a mailbox can be taken over.
 */
export function oddIn(
  r: Reader,
  a: Account,
  m: Pick<Whole, 'from' | 'sent' | 'authenticated'>,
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

  if (own.includes(who))
    return m.authenticated === 'fail'
      ? odd(
          'imitator',
          who,
          `It bears your own address ${from}, and the mail service says that it is not from there.`,
        )
      : null;
  const all = [...people.flatMap((p) => p.handles), ...own];
  if (all.includes(who)) {
    if (m.authenticated === 'fail')
      return odd(
        'look_alike',
        who,
        `It bears the address ${from}, and the mail service says that it is not from there.`,
      );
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
  const asks = wants.length > 0;
  const like = all.find((h) => isEnough(likenessOfAddress(who, h), asks));
  if (like !== undefined)
    return odd(
      own.includes(like) ? 'imitator' : 'look_alike',
      like,
      `${from} looks like ${shown(like)}, and it is another address.`,
    );

  // Two people can have one name, and one person two addresses. It is odd once something is wanted under it.
  const key = asks ? nameKey(m.from?.name ?? null) : null;
  if (key !== null) {
    if (key === nameKey(configOf(a).name ?? null))
      return {
        ...odd(
          'imitator',
          own[0] ?? null,
          `It uses your name, from ${from}, which is none of your addresses.`,
        ),
        isByName: true,
      };
    const [same] = people.filter((p) => nameKey(p.name) === key).flatMap((p) => p.handles);
    if (same !== undefined)
      return {
        ...odd('look_alike', same, `It uses the name of somebody you know as ${shown(same)}, from ${from}.`),
        isByName: true,
      };
  }
  const link = falseLink(said.text, [...new Set(all.map(domainOf))], wants.includes('sign_in'));
  return link === null
    ? null
    : odd(
        'harmful',
        link.like,
        `Its link leads to ${visible(link.host)}, which looks like ${visible(link.like)} and is not.`,
      );
}

/** The try behind it, for the page. The owner gets a line of it only where somebody wants something of them. */
export function triedBy(a: Account, odd: Odd, ref: string, way: Way): Tried {
  const wants = odd.wants.map((w) => WANTS[w]).join(', and ');
  const isDue = wants !== '' || (odd.kind === 'imitator' && odd.known === odd.who);
  return {
    ...{ way, kind: odd.kind, who: visible(odd.name), address: odd.who, ref, account: a },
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
  const key = nameKey(m.name);
  if (m.isKnown || key === null || wants.length === 0) return null;
  const mine = r
    .prepare("SELECT config FROM accounts WHERE kind = 'mail' AND state <> 'removing'")
    .all()
    .some((x) => nameKey((JSON.parse(String(x['config'])) as { name?: string }).name ?? null) === key);
  const name = visible(m.name);
  if (mine)
    return {
      ...{ kind: 'imitator', who: m.from, name: m.name, known: null, wants, isByName: true },
      words: `It uses your name, "${name}", from an account that is none of yours.`,
    };
  // A workspace vouches for its members, and a colleague is no stranger because nobody has joined their two accounts yet.
  if (way === 'slack') return null;
  const same = knownIn(r, a.space).find((p) => nameKey(p.name) === key)?.handles[0];
  if (same === undefined) return null;
  return {
    ...{ kind: 'look_alike', who: m.from, name: m.name, known: same, wants, isByName: true },
    words: `It uses the name of somebody you know as ${shown(same)}, from an account you never wrote to.`,
  };
}
