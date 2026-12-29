import type { Json } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { jsonIn } from './files.ts';
import { COMMIT, type GitAt, type GitWish, wishOf } from './git/address.ts';
import { insideOf } from './manifest.ts';
import { type CatalogueEntry, type CatalogueReport, type Clean, isObject, line } from './types.ts';

/** A list of plug-ins that the owner has on the disk. Reading it fetches nothing. */
export const CATALOGUES = ['marketplace.json', '.claude-plugin/marketplace.json'];
const MOST_ENTRIES = 500;
/** As long as what `entry` of an import takes. */
export const MOST_OF_NAME = 200;

/** Where an entry lies: in the catalogue itself, or in a repository at the commit that the catalogue names. */
export type EntryPlace = { path: string } | { git: GitWish };
type Where = ({ state: 'can_import' } & EntryPlace) | { state: 'later' | 'not_pinned' };
interface Entry {
  name: string;
  where: Where;
  shown: CatalogueEntry;
}
const FETCHED =
  'It is on the web, pinned to one commit. Xinu Bot fetches it when you choose it, and runs nothing.';
const SAYS: Readonly<Record<CatalogueEntry['state'], string>> = {
  can_import: 'It is in this catalogue and can be looked at.',
  later: 'It is in a place that Xinu Bot does not fetch plug-ins from: download it, and import the folder.',
  not_pinned: 'It is not pinned to a commit, so nobody can say what would come. It cannot be imported.',
};

async function entriesIn(root: string, has: (path: string) => boolean, clean: Clean) {
  const path = CATALOGUES.find(has);
  if (path === undefined)
    throw new XinuError('invalid_argument', 'there is no marketplace.json in it', { field: 'source' });
  const said = await jsonIn(root, path);
  if (!isObject(said) || !Array.isArray(said['plugins']))
    throw new XinuError('invalid_argument', `${path} is no catalogue`, { path });
  if (said['plugins'].length > MOST_ENTRIES)
    throw new XinuError('invalid_argument', `the catalogue has more than ${MOST_ENTRIES} entries`);
  const entries = said['plugins'].flatMap((v): Entry[] => {
    if (!isObject(v) || typeof v['name'] !== 'string' || v['name'] === '') return [];
    const where = whereOf(v['source']);
    const version = line(clean, v['version'], 40);
    return [
      {
        ...{ name: v['name'], where },
        shown: {
          ...{ name: line(clean, v['name'], MOST_OF_NAME), description: line(clean, v['description']) },
          ...(version === '' ? {} : { version }),
          ...{ state: where.state, text: 'git' in where ? FETCHED : SAYS[where.state] },
        },
      },
    ];
  });
  return { name: line(clean, said['name'], 60) || 'catalogue', entries };
}
function whereOf(source: Json | undefined): Where {
  if (typeof source === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(source)) {
    const path = insideOf(source);
    return path === null ? { state: 'not_pinned' } : { state: 'can_import', path };
  }
  if (!isObject(source)) return { state: 'not_pinned' };
  const { source: from, sha, repo, url, path } = source;
  if (typeof sha !== 'string' || !COMMIT.test(sha)) return { state: 'not_pinned' };
  const isAtGitHub = from === 'github' && typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo);
  if (!isAtGitHub && from !== 'url' && from !== 'git-subdir') return { state: 'later' };
  try {
    const git = wishOf({
      ...{ url: isAtGitHub ? `https://github.com/${repo}` : (url ?? null), commit: sha },
      ...(from === 'git-subdir' ? { subdir: path ?? null } : {}),
    });
    return { state: 'can_import', git };
  } catch (e) {
    // An address that is not of the open web, such as one for a key of the owner's.
    if (e instanceof XinuError) return { state: 'later' };
    throw e;
  }
}

export async function readCatalogue(
  root: string,
  has: (path: string) => boolean,
  clean: Clean,
  /** Where the catalogue itself was fetched from. Each entry then says what to ask for to get just that one. */
  from?: GitAt,
): Promise<CatalogueReport> {
  const { name, entries } = await entriesIn(root, has, clean);
  const shown = entries.map((e) => {
    const git = from === undefined || e.where.state !== 'can_import' ? null : gitOf(e.where, from);
    return git === null ? e.shown : { ...e.shown, source: { kind: 'git' as const, ...git } };
  });
  return { catalogue: { name, entries: shown } };
}
function gitOf(where: EntryPlace, { url, commit, subdir = '' }: GitAt): GitWish {
  if ('git' in where) return where.git;
  const at = [subdir, where.path].filter((p) => p !== '').join('/');
  return { url, commit, ...(at === '' ? {} : { subdir: at }) };
}

/** One entry: its folder from the top of the catalogue, or its repository. */
export async function entryIn(
  root: string,
  has: (path: string) => boolean,
  /** The name as the list shows it, or as it stands in the file. */
  wanted: string,
  clean: Clean,
): Promise<{ at: EntryPlace; name: string }> {
  const { entries } = await entriesIn(root, has, clean);
  const hits = entries.filter((e) => e.shown.name === wanted || e.name === wanted);
  const [hit] = hits;
  if (hit === undefined)
    throw new XinuError('not_found', 'the catalogue has no such entry', { field: 'entry' });
  if (hits.length > 1)
    throw new XinuError('invalid_argument', 'the catalogue has two entries of this name', { field: 'entry' });
  const { where } = hit;
  if (where.state === 'can_import') return { at: where, name: hit.name };
  if (where.state === 'later') throw new XinuError('unsupported', SAYS.later, { field: 'entry' });
  throw new XinuError('invalid_argument', SAYS.not_pinned, { field: 'entry', reason: 'not_pinned' });
}
