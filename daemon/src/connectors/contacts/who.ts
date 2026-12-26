import type { Proposals } from '../../bots/proposals.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { People, PeopleParts, Person } from '../../memory/people.ts';
import type { Store } from '../../store/index.ts';
import { parseHandle, shownHandle } from '../shared/handles.ts';

/** The addresses of the owner, in whichever space: they are never somebody else. */
export function ownAddresses(r: Reader): string[] {
  return r
    .prepare("SELECT label, config FROM accounts WHERE state <> 'removing'")
    .all()
    .flatMap((a) => {
      const config = JSON.parse(String(a['config'])) as { address?: unknown; ownAddresses?: unknown };
      const more: unknown[] = Array.isArray(config.ownAddresses) ? config.ownAddresses : [];
      return [a['label'], config.address, ...more].flatMap((x) =>
        typeof x === 'string' ? (parseHandle('email', x)?.value ?? []) : [],
      );
    });
}

/** Two confirmed answers to who somebody is met in one person: the owner is asked which holds (rule 20). */
export const whoIsIt =
  (o: {
    proposals: () => Pick<Proposals, 'queue'> | null;
    choices: (r: Reader, space: string) => readonly string[];
  }): PeopleParts['divided'] =>
  (t, space, p, said) => {
    const [first] = p.handles;
    if (first === undefined) return;
    const known = said.length === 0 ? '' : `\nKnown until now as ${said.join(' and as ')}`;
    try {
      t.savepoint(() =>
        o.proposals()?.queue(t, {
          ...{ kind: 'audience', target: `people/${first.value}` },
          change: { space, handle: first.value, name: p.name, entity: p.entityId },
          same: { space, entity: p.entityId, said: [...said] },
          ...{ spaces: [], origin: 'system', tainted: false },
          labels: { spaces: [space], private: true, untrusted: false, privateSources: [`people:${space}`] },
          source: { space, entity: p.entityId, choices: [...o.choices(t, space)] },
          diff: `${p.name}, ${shownHandle(first)}${known}\n`,
          oneLine: `Who is ${p.name} to you?`,
        }),
      );
    } catch (e) {
      // The owner did not want to say it. The person stays without a kind, and drafts use the neutral voice.
      if (!(e instanceof XinuError)) throw e;
    }
  };

/** The mail addresses of the one person who is meant, for an invitation. One that their card has no more is none. */
export function mailOf(
  store: Pick<Store, 'readTx'>,
  people: People,
  space: string,
  asked: string,
): { name: string; id: string; addresses: string[] } {
  const isMail = (h: string): boolean => parseHandle('email', h) !== null;
  const mailsOf = (p: Person, isOld = false): string[] =>
    p.handles.filter((h) => isMail(h.value) && (h.old === true) === isOld).map((h) => h.value);
  const { found, left } = store.readTx((r) => {
    const all = people.find(r, { space }, asked);
    const reached = all.filter((p) => mailsOf(p).length > 0);
    return {
      found: people.narrow(r, { space }, reached, { channel: isMail }),
      left: reached.length > 0 ? [] : all.filter((p) => mailsOf(p, true).length > 0),
    };
  });
  const [one, ...more] = found;
  if (left.length > 0)
    throw new XinuError(
      'not_found',
      `the address that was known of ${asked} is no longer in the address book. ` +
        `Look at ${left.map((p) => p.entityId).join(', ')} with contacts.get and ask the owner which address to use`,
      { name: asked },
    );
  if (one === undefined)
    throw new XinuError(
      'not_found',
      `no mail address is known of ${asked} here. Look them up with contacts.search, or ask the owner`,
      { name: asked },
    );
  // The ids alone: a model reads an error without the labels that names and addresses have, and `contacts.get` gives both.
  if (more.length > 0)
    throw new XinuError(
      'ambiguous_target',
      `"${asked}" can mean more than one: ${found.map((p) => p.entityId).join(', ')}. ` +
        'Look at them with contacts.get and ask the owner which',
      { name: asked },
    );
  return { name: one.name, id: one.entityId, addresses: mailsOf(one) };
}
