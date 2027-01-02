import type { ProgressCard, ProgressStep } from '@xinu/proto';
import { codeWords } from '../compare/compare.ts';
import type { Offer } from '../compare/offer.ts';
import { headOf } from '../inputs/resolve.ts';
import type { TaskRun } from '../pick/runs.ts';
import { type NotChecked, WHY_NOT } from '../plan-types.ts';
import type { TaskJson } from '../schema/types.ts';

/** What a place is doing now, beside what the row of the run holds of it. */
export type Doing =
  { is: 'looking' } | { is: 'waiting'; place?: number } | { is: 'needs'; what: 'sign_in' | 'challenge' };
interface At {
  doing: ReadonlyMap<string, Doing>;
  /** How many rows were read there, of what, and whether nobody was signed in. */
  rows: ReadonlyMap<string, { n: number; kind: string; isGuest: boolean; code?: Offer['code'] | undefined }>;
  /** The places whose page has changed so often that code learns no new steps there (rule 86). */
  odd: ReadonlySet<string>;
  /** Where the owner looks themselves. */
  links: ReadonlyMap<string, string>;
}
const nth = (n: number): string =>
  `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** "2 cars", "1 car". A kind in another form than the plain English one stays as it is. */
const counted = ({ n, kind }: { n: number; kind: string }): string =>
  `${n} ${n === 1 ? kind.toLowerCase().replace(/(?<![sxz]e|[cs]he|s)s$/, '') : kind.toLowerCase()}`;

function ofDoing(d: Doing): Omit<ProgressStep, 'label'> {
  switch (d.is) {
    case 'looking':
      return { state: 'doing', note: 'Looking' };
    case 'waiting':
      return {
        state: 'waiting',
        note: d.place === undefined ? 'Waiting' : `Waiting · ${nth(d.place)} in line`,
      };
    case 'needs':
      return d.what === 'sign_in'
        ? { state: 'waiting', note: 'Needs you: sign in', action: { kind: 'sign_in' } }
        : { state: 'waiting', note: 'Needs you: a puzzle', action: { kind: 'open_computer' } };
  }
}
function ofEnd(why: NotChecked, link: string | undefined): Omit<ProgressStep, 'label'> {
  const note = `Not checked: ${WHY_NOT[why]}`;
  // The button stays, so that the owner can still do their part.
  if (why === 'sign_in')
    return { state: 'waiting', note: 'Not checked: sign-in', action: { kind: 'sign_in' } };
  if (why === 'by_hand' && link !== undefined)
    return { state: 'waiting', note, action: { kind: 'open_link', url: link } };
  return why === 'blocked' ? { state: 'failed', note: 'Blocked' } : { state: 'skipped', note };
}

/** The card of a run that looks things up: a line for each place, in the owner's words, with one state (R-378, point 8). */
export function runCard(task: TaskJson, row: TaskRun, { doing, rows, odd, links }: At): ProgressCard {
  const steps = task.sources.map((s): ProgressStep => {
    const now = doing.get(s.id);
    const read = rows.get(s.id);
    const why = row.reached?.sources.find((x) => x.id === s.id)?.why;
    const about = codeWords({ code: read?.code });
    const code = about === null ? '' : read?.code === 'no' ? ` ${about}` : `, ${about}`;
    return {
      label: s.label,
      ...(now !== undefined
        ? ofDoing(now)
        : read !== undefined && read.n > 0
          ? {
              state: 'done',
              note: `Done · ${counted(read)}${code}${read.isGuest ? ', prices for everyone' : ''}${odd.has(s.id) ? ', needs a look' : ''}`.slice(
                0,
                80,
              ),
            }
          : why !== undefined
            ? ofEnd(why, links.get(s.id))
            : { state: 'todo', note: 'Next' }),
    };
  });
  return { title: headOf(task.title, row.inputs), steps };
}
