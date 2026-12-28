import type { Json } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { objectIn } from '../shared/api-reader.ts';
import { type SlackConnector, configOf, personIn } from './index.ts';
import type { Audience, Conversation, Person } from './types.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

// Who reads a conversation at this moment. A post is approved for exactly these people (rule 20).

/** Asked one by one up to here. In a larger conversation the list of the whole workspace says it with fewer questions. */
const MOST_ASKED = 50;
const MOST_MEMBERS = 10_000;

const unread = (): XinuError =>
  new XinuError(
    'provider_error',
    'Slack did not say in full who is in this conversation, so nothing is sent there',
  );

export interface Readers {
  of: Conversation;
  audience: Audience;
  people: ReadonlyMap<string, Person>;
}
/** Throws when any part of it stays unknown. */
export async function readersOf(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  id: string,
): Promise<Readers> {
  const of = await slack.open(c, a, id);
  const { items, isWhole } = await memberIds(slack, c, a, id);
  if (!isWhole || items.length === 0) throw unread();
  const members = [...new Set(items)].sort();
  // Whether somebody is a guest can change, so nothing older than a minute counts. Who is there at all is asked each time.
  const people =
    members.length <= MOST_ASKED
      ? await slack.people(c, a, members, { fresh: true })
      : await everybody(slack, c, a);
  const is = (test: (p: Person) => boolean): string[] =>
    members.filter((m) => {
      const p = people.get(m);
      return p !== undefined && test(p);
    });
  // Of whom Slack says nothing, nobody can say that they are of this company.
  const outsiders = members.filter((m) => people.get(m)?.isOutsider !== false);
  const teams = outsiders.flatMap((m) => people.get(m)?.team ?? []).filter((t) => t !== '');
  return {
    ...{ of, people },
    audience: {
      ...{ name: of.name, members, guests: is((p) => p.isGuest), outsiders },
      organisations: [...new Set([...of.teams, ...teams])].sort(),
      isArchived: of.isArchived,
    },
  };
}
async function memberIds(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  id: string,
): Promise<{ items: string[]; isWhole: boolean }> {
  const items: string[] = [];
  let cursor = '';
  for (;;) {
    const page = await slack.api.read(c, a.id, 'conversations.members', {
      ...{ channel: id, limit: 200 },
      ...(cursor === '' ? {} : { cursor }),
    });
    const list = page['members'];
    if (!Array.isArray(list) || !list.every((x): x is string => typeof x === 'string'))
      return { items, isWhole: false };
    items.push(...list);
    const next = objectIn(page, 'response_metadata')?.['next_cursor'];
    if (next === undefined || next === '') return { items, isWhole: true };
    if (typeof next !== 'string' || next === cursor || items.length > MOST_MEMBERS)
      return { items, isWhole: false };
    cursor = next;
  }
}
async function everybody(slack: SlackConnector, c: Credentials, a: Account): Promise<Map<string, Person>> {
  const { items, isWhole } = await slack.api.all(
    c,
    a.id,
    'users.list',
    'members',
    {},
    { most: MOST_MEMBERS },
  );
  if (!isWhole) throw unread();
  const own = configOf(a).workspaceId ?? '';
  return new Map(items.map((u) => personIn(u, own)).map((p) => [p.id, p]));
}

/** What the target of a post is bound to. The same people under the same name give the same. */
export const digestOf = (x: Audience): string => sha256Hex(canonicalJson(x as unknown as Json));

export interface Change {
  joined: string[];
  left: string[];
  /** Newcomers who are guests or of another company. */
  strangers: string[];
  lines: string[];
}
/** What is different, in words for the owner. `nameOf`: of somebody who is there or was. */
export function changesIn(before: Audience, now: Audience, nameOf: (id: string) => string): Change {
  const without = (all: readonly string[], gone: readonly string[]): string[] =>
    all.filter((x) => !gone.includes(x));
  const [joined, left] = [without(now.members, before.members), without(before.members, now.members)];
  const outside = new Set([...now.guests, ...now.outsiders]);
  const strangers = joined.filter((x) => outside.has(x));
  const became = [...outside].filter(
    (x) => before.members.includes(x) && !before.guests.includes(x) && !before.outsiders.includes(x),
  );
  const names = (ids: readonly string[]): string => {
    const shown = ids.slice(0, 5).map(nameOf).join(', ');
    return ids.length > 5 ? `${shown} and ${ids.length - 5} more` : shown;
  };
  return {
    ...{ joined, left, strangers },
    lines: [
      ...(before.name === now.name
        ? []
        : [`It is called “${insideQuotes(now.name)}” now, and was “${insideQuotes(before.name)}”.`]),
      ...(strangers.length === 0 ? [] : [`${names(strangers)} joined, as a guest or from another company.`]),
      ...(joined.length === strangers.length ? [] : [`${names(without(joined, strangers))} joined.`]),
      ...(left.length === 0 ? [] : [`${names(left)} left.`]),
      ...(became.length === 0 ? [] : [`${names(became)} counts as a guest or an outsider now.`]),
      ...(without(now.organisations, before.organisations).length === 0
        ? []
        : ['Another company can read it now.']),
      ...(before.isArchived === now.isArchived
        ? []
        : [now.isArchived ? 'It is archived now.' : 'It is no longer archived.']),
    ],
  };
}
