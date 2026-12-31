import type { Reader } from '../engine/rows.ts';
import { dollars } from '../scheduler/cost-line.ts';
import { findCollection } from '../trackers/rows.ts';
import { type Draft, type KeyPlace, PACKAGES, type Use } from './manifest.ts';
import { pinnedIn } from './packages.ts';
import { plain } from './plain.ts';
import { reachOf, readsTheirs } from './reach.ts';

const PACKAGES_NAMED = 12;

const placeWords = (place: KeyPlace): string =>
  'header' in place ? `in the header ${place.header}` : `as “${place.query}” in the address`;
function useWords({ name, origin, operation, credential }: Use): string {
  const what =
    operation.method === 'GET'
      ? `It may read ${origin}${operation.pathPrefix} and what lies under it`
      : `It may send questions of at most 16 KB each to ${origin}${operation.path}`;
  const key =
    credential === undefined
      ? 'with no key'
      : `with “${plain(credential.secret)}” ${placeWords(credential.place)}. You type that key once it is in force, and it goes nowhere else`;
  return `${what} (${plain(name)}), ${key}`;
}
const folderName = (r: Reader, id: string): string => {
  const row = r.prepare('SELECT label FROM folders WHERE id = ?').get([id]);
  return row === undefined ? id : plain(String(row['label']));
};
const trackerName = (r: Reader, space: string, slug: string): string =>
  plain(findCollection(r, space, slug)?.schema.title ?? slug);

/** Everything that a version reaches beside whole addresses, one sentence each (rule 20). The owner signs these very words. */
export function reachWords(r: Reader, draft: Draft): string[] {
  const { space } = draft.system;
  const { uses, feeds, reads, writes, starts, judges } = reachOf(draft);
  const packages = pinnedIn(draft.files[PACKAGES]);
  const more = packages.length - PACKAGES_NAMED;
  return [
    ...uses.map(useWords),
    ...(uses.length === 0
      ? []
      : ['Whatever it reads, and what you type into its pages, can reach these sites']),
    ...(packages.length === 0
      ? []
      : [
          `It runs code of others, each file fixed by its digest: ${packages
            .slice(0, PACKAGES_NAMED)
            .map((p) => `${p.name} ${p.version}`)
            .join(', ')}${more > 0 ? ` and ${more} more` : ''}. That code has no network either`,
        ]),
    ...reads.trackers.map((x) => `It reads your tracker “${trackerName(r, space, x)}”`),
    ...reads.folders.map((x) => `It reads the files in your folder “${folderName(r, x)}”`),
    ...writes.map(
      (x) =>
        `It writes rows into your tracker “${trackerName(r, space, x)}”, and none of them counts as checked`,
    ),
    ...feeds.map((x) => `It takes what a routine of the same bot hands over under “${x}”`),
    ...(starts.some((x) => x.kind === 'message')
      ? ['Of a message that starts it, it gets the files, at most 5, and never the text']
      : []),
    ...(starts.some((x) => x.kind === 'file') ? ['Of a file that starts it, it gets that file'] : []),
    ...judges.map(
      ({ step, prompt, tools, budget }) =>
        `When ${step} asks for it, your bot is asked once, for at most ${dollars(budget.perRunMicro)} a run and ${dollars(budget.perDayMicro)} a day, ${tools.length === 0 ? 'with no tools' : `with ${tools.map(plain).join(', ')}`}. It is told: “${plain(prompt)}”`,
    ),
  ];
}

/** What a version does not do. Only what holds is said. */
export function restWords(draft: Draft): string {
  const reach = reachOf(draft);
  const typed = draft.system.pages === undefined ? '' : ' but what you type into its pages';
  const parts = [
    ...(reach.judges.length > 0 ? [] : ['asks no model']),
    'has no network of its own',
    ...(readsTheirs(reach) ? [] : [`sees nothing of yours${typed}`]),
  ];
  const last = parts.pop() ?? '';
  return `It is code. It ${parts.length === 0 ? '' : `${parts.join(', ')} and `}${last}.`;
}
