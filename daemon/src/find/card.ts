import type {
  FileCandidate,
  FileVersion,
  FilesCard,
  FilesDraft,
  LookedLimit,
  LookedPlace,
} from '@xinu/proto';
import { plain } from '../connections/identity.ts';
import { dayIn } from '../memory/dates.ts';
import type { FindAnswer } from './finder.ts';
import type { Candidates, FileKey, Goal, Search } from './picks.ts';
import { changedAt } from './rank.ts';
import type { Draft } from '../voices/types.ts';
import type { Asked, Looked, Ranked } from './types.ts';
import { insideQuotes } from '../policy/outside-name.ts';

/** What the model sees of a search, and what the card can show of it (rule 6). */
export const MOST_CANDIDATES = 8;
export const MOST_VERSIONS = 5;
/** What the card shows before the owner asks for more (rule 13). */
const FIRST = 3;
const PLACE = 600;
const LABEL = 300;
const MOST_PLACES = 100;

const whole = (n: number): number => Math.max(0, Math.round(n));
export const placeOf = ({ hit }: Ranked): string =>
  plain(hit.folder === undefined ? hit.source.label : `${hit.source.label}, ${hit.folder}`, PLACE);

/** `turn`: which search of this request it was, so that an id of an earlier list is none of this one. */
export function candidatesOf(f: FindAnswer, turn: number): Candidates {
  const keys: FileKey[] = [];
  const versionOf = (r: Ranked, id: string): FileVersion => {
    const { hit } = r;
    keys.push({
      ...{ id, source: hit.source.id, ref: hit.ref, name: hit.name, size: whole(hit.size) },
      ...(hit.version === undefined ? {} : { version: hit.version }),
      ...(hit.digest === undefined ? {} : { digest: hit.digest }),
    });
    const at = whole(changedAt(hit));
    return { id, name: hit.name, changedAt: at, size: whole(hit.size), place: placeOf(r) };
  };
  const shown = f.groups.slice(0, MOST_CANDIDATES).map((g, i): FileCandidate => {
    const id = `${turn}-${i + 1}`;
    const { hit } = g;
    return {
      ...{ ...versionOf(g, id), kind: hit.kind, why: g.why },
      ...(g.chosenAt === undefined ? {} : { chosenAt: whole(g.chosenAt) }),
      ...(hit.sharedBy === undefined ? {} : { sharedBy: hit.sharedBy }),
      ...(hit.notDownloaded === true ? { notDownloaded: true } : {}),
      versions: g.others.slice(0, MOST_VERSIONS).map((o, n) => versionOf(o, `${id}-${n + 1}`)),
    };
  });
  return { shown, keys };
}

/** What was looked for, as it stands above the files: the owner's own words, or those of the search. */
export const requestOf = (q: Asked): string =>
  plain(q.about === '' ? (q.phrase ?? [...q.words, q.who ?? ''].join(' ')) : q.about, LABEL);

export const lookedOf = (all: readonly Looked[]): LookedPlace[] =>
  all.slice(0, MOST_PLACES).map(({ label, state, found, namesOnly, cut, limits }) => ({
    ...{ label: plain(label, LABEL), state, found },
    ...(namesOnly === undefined ? {} : { namesOnly }),
    ...(cut === undefined ? {} : { cut }),
    ...(limits === undefined ? {} : { limits }),
  }));

const MOST_PEOPLE = 10;
/** Which draft it is and to whom it goes, from its row: the owner sees with the files where the one they tap will be. */
export function draftOf({ channel, context }: Pick<Draft, 'channel' | 'context'>): FilesDraft {
  const { recipients, subject, accountName } = context;
  return {
    channel: plain(channel, 100),
    ...(subject === undefined ? {} : { subject: plain(subject, LABEL) }),
    ...(accountName === undefined ? {} : { accountName: plain(accountName, LABEL) }),
    recipients: recipients.slice(0, MOST_PEOPLE).map(({ handle, name }) => ({
      handle: plain(handle, LABEL),
      ...(name === undefined ? {} : { name: plain(name, LABEL) }),
    })),
    more: Math.max(0, recipients.length - MOST_PEOPLE),
  };
}
/** "“The lease” to Dana Reed <dana@firm.example> and 2 others". */
function draftInWords({ channel, subject, recipients, more }: FilesDraft): string {
  const people = recipients.map(({ handle, name }) => (name === undefined ? handle : `${name} <${handle}>`));
  const all = [...people, ...(more === 0 ? [] : [`${more} more`])].join(', ');
  return `${subject === undefined || subject === '' ? channel : `“${insideQuotes(subject)}”`}${all === '' ? '' : ` to ${all}`}`;
}

const FOR = { chat: 'chat', work: 'work', draft: 'draft' } as const;
/** A run waits only where it asked for a file and there is one to choose. */
export const isAwaited = (goal: Goal, c: Candidates): boolean => goal.kind !== 'chat' && c.shown.length > 0;

/** The card of a search. `isClear`: the first is far ahead, so it stands alone, and the others are a tap away. */
export function cardOf(
  s: Pick<Search, 'id' | 'request' | 'goal' | 'candidates'>,
  o: { looked: LookedPlace[]; isClear?: boolean; problem?: string; draft?: FilesDraft | undefined },
): FilesCard {
  const { shown } = s.candidates;
  const candidates = shown.slice(0, o.isClear === true ? 1 : FIRST);
  return {
    ...{ findId: s.id, request: s.request, for: FOR[s.goal.kind], candidates },
    ...{ more: shown.length - candidates.length, looked: o.looked },
    ...(o.draft === undefined ? {} : { draft: o.draft }),
    ...(isAwaited(s.goal, s.candidates) ? { waits: true } : {}),
    ...(o.problem === undefined ? {} : { problem: o.problem }),
  };
}

const STATES: Readonly<Record<LookedPlace['state'], string>> = {
  searched: 'looked',
  offline: 'could not be reached',
  no_permission: 'I may not look there',
  needs_sign_in: 'you need to sign in there again',
  not_covered: 'cannot be searched',
  timed_out: 'did not answer in time',
  other_space: 'was not searched',
};
export const LIMITS: Readonly<Record<LookedLimit, string>> = {
  parts_by_name: 'some folders by name only',
  scans: 'pages and pictures without text by name only',
  archives: 'not inside archives',
  not_downloaded: 'files that are not downloaded by name only',
  withheld: 'the system keeps a folder in it from me',
  picked_only: 'no other file there can be found',
};
const howOf = ({ state, namesOnly, limits = [] }: LookedPlace): string =>
  [STATES[state], ...(namesOnly === true ? ['by name only'] : []), ...limits.map((l) => LIMITS[l])].join(
    '; ',
  );
/** The card in words, for an app that does not know it yet. */
export function inWords(c: FilesCard, zone: string): string {
  const files = c.candidates.map(
    (f, i) => `${i + 1}. ${f.name}: ${f.place}${f.changedAt === 0 ? '' : `, ${dayIn(f.changedAt, zone)}`}`,
  );
  return [
    ...(c.problem === undefined ? [] : [c.problem]),
    files.length === 0 ? `I did not find “${c.request}”.` : `Files for “${c.request}”:`,
    ...files,
    ...(c.draft === undefined ? [] : [`The one you choose goes into the draft ${draftInWords(c.draft)}.`]),
    `Where I looked: ${c.looked.map((l) => `${l.label} (${howOf(l)})`).join(', ')}.`,
  ].join('\n');
}
