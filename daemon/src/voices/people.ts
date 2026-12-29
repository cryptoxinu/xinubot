import type { JsonObject, Labels } from '@xinu/proto';
import type { Importer } from '../bots/import/registry.ts';
import { isSpace } from '../bots/names.ts';
import type { Proposals } from '../bots/proposals.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { isAmong, sameHandle } from './addresses.ts';
import type { VoiceBook } from './book.ts';
import { peopleSource } from './ports.ts';
import { peopleOf, sameHouse } from './relations.ts';
import { audiencesIn } from './resolve.ts';
import type { Account } from './types.ts';

const MOST_PEOPLE = 30;
const YEAR = 365 * 86_400_000;

export interface PeopleImportParts {
  clock: Clock;
  store: () => Store;
  book: VoiceBook;
  proposals: () => Proposals;
}
/** What an `audience` proposal says yes to. */
export interface AudienceChange {
  space: string;
  handle: string;
  name?: string;
  entity?: string;
  audience?: string;
}
interface Met {
  handle: string;
  name: string | null;
  entity?: string;
  count: number;
  isInHouse: boolean;
}
const spaceIn = (body: JsonObject): string => {
  const { space } = body;
  if (!isSpace(space) || Object.keys(body).length !== 1)
    throw new XinuError('invalid_argument', 'say of which space', { field: 'space' });
  return space;
};

/** The thirty people the owner writes to most, each as one tap: who are they (rule 42)? No message is read. */
export const peopleImporter = (o: PeopleImportParts): Importer => ({
  kind: 'people',
  check: (_, body) => void spaceIn(body),
  async start(body, job) {
    const space = spaceIn(body);
    const accounts = o.store().readTx((r) =>
      r
        .prepare(
          "SELECT id, kind, label FROM accounts WHERE space = ? AND state = 'ok' AND paused = 0 ORDER BY id",
        )
        .all([space])
        .map((a): Account => ({ id: String(a['id']), kind: String(a['kind']), label: String(a['label']) }))
        .filter((a) => peopleSource(a.kind)?.isOwners?.(r, a) ?? true),
    );
    const since = o.clock.now() - YEAR;
    const met: Met[] = [];
    let asked = 0;
    for (const account of accounts) {
      const source = peopleSource(account.kind);
      if (source === null) continue;
      asked++;
      for (const p of await source.top(account, since, 3 * MOST_PEOPLE))
        met.push({ ...p, isInHouse: sameHouse(p.handle, account.label) });
    }
    if (asked === 0)
      throw new XinuError('unsupported', 'no account of this space can say whom you write to yet');
    const found = o.store().tx((t) => {
      const people = joined(t, space, met).slice(0, MOST_PEOPLE);
      return { people: people.length, offered: people.flatMap((p) => propose(t, o, space, p) ?? []) };
    });
    job.report({ ...found, accounts: asked }, 'ready');
  },
});

/** One row for each person, however many addresses they have. */
function joined(t: Tx, space: string, met: readonly Met[]): Met[] {
  const known = peopleOf(t, space);
  const all: Met[] = [];
  for (const m of met) {
    const entity = known.find((p) => isAmong(p.handles, m.handle))?.id;
    const there = all.find(
      (x) => (entity !== undefined && x.entity === entity) || sameHandle(x.handle, m.handle),
    );
    if (there === undefined) all.push({ ...m, ...(entity === undefined ? {} : { entity }) });
    else {
      there.count += m.count;
      there.isInHouse ||= m.isInHouse;
    }
  }
  return all.sort((a, b) => b.count - a.count || (a.handle < b.handle ? -1 : 1));
}

function propose(t: Tx, o: PeopleImportParts, space: string, m: Met): string | null {
  const person = peopleOf(t, space).find((p) => p.id === m.entity);
  if (person?.confirmed === true) return null;
  const choices = audiencesIn(o.book.voices(t), space);
  const audience =
    person?.audience ?? (m.isInHouse && choices.includes('colleague') ? 'colleague' : undefined);
  const name = person?.name ?? m.name ?? undefined;
  const change: AudienceChange = {
    ...{ space, handle: m.handle },
    ...(name === undefined ? {} : { name }),
    ...(m.entity === undefined ? {} : { entity: m.entity }),
    ...(audience === undefined ? {} : { audience }),
  };
  const labels: Labels = {
    spaces: [space],
    private: true,
    untrusted: false,
    privateSources: [`people:${space}`],
  };
  const who = name === undefined ? m.handle : `${name}, ${m.handle}`;
  try {
    return t.savepoint(() =>
      o.proposals().queue(t, {
        ...{ kind: 'audience', target: `people/${m.handle}`, change: change as unknown as JsonObject },
        ...{ same: { space, handle: m.handle }, spaces: [], origin: 'system', tainted: false, labels },
        source: { space, count: m.count, choices },
        diff: `${who}\n${m.count} messages from you in a year\n${audience === undefined ? '' : `Looks like: ${audience}\n`}`,
        oneLine: `Who is ${name ?? m.handle} to you?`,
      }),
    );
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return null;
    throw e;
  }
}
