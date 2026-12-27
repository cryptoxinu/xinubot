import type { Json } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { jsonIn } from './files.ts';
import { insideOf } from './manifest.ts';
import { type CatalogueEntry, type CatalogueReport, type Clean, isObject, line } from './types.ts';

/** A list of plug-ins that the owner has on the disk. Reading it fetches nothing. */
export const CATALOGUES = ['marketplace.json', '.claude-plugin/marketplace.json'];
const MOST_ENTRIES = 500;
/** As long as what `entry` of an import takes. */
export const MOST_OF_NAME = 200;
const COMMIT = /^[0-9a-f]{40}$/;

type Where = { state: 'can_import'; path: string } | { state: 'later' | 'not_pinned' };
interface Entry {
  name: string;
  where: Where;
  shown: CatalogueEntry;
}
const SAYS: Readonly<Record<CatalogueEntry['state'], string>> = {
  can_import: 'It is in this catalogue and can be looked at.',
  later:
    'It is on the web. Xinu Bot does not fetch plug-ins from there yet: download it, and import the folder.',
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
          ...{ state: where.state, text: SAYS[where.state] },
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
  const isPinned = isObject(source) && typeof source['sha'] === 'string' && COMMIT.test(source['sha']);
  return { state: isPinned ? 'later' : 'not_pinned' };
}

export async function readCatalogue(
  root: string,
  has: (path: string) => boolean,
  clean: Clean,
): Promise<CatalogueReport> {
  const { name, entries } = await entriesIn(root, has, clean);
  return { catalogue: { name, entries: entries.map((e) => e.shown) } };
}

/** The folder of one entry, from the top of the catalogue. */
export async function entryIn(
  root: string,
  has: (path: string) => boolean,
  /** The name as the list shows it, or as it stands in the file. */
  wanted: string,
  clean: Clean,
): Promise<{ path: string; name: string }> {
  const { entries } = await entriesIn(root, has, clean);
  const hits = entries.filter((e) => e.shown.name === wanted || e.name === wanted);
  const [hit] = hits;
  if (hit === undefined)
    throw new XinuError('not_found', 'the catalogue has no such entry', { field: 'entry' });
  if (hits.length > 1)
    throw new XinuError('invalid_argument', 'the catalogue has two entries of this name', { field: 'entry' });
  const { where } = hit;
  if (where.state === 'can_import') return { path: where.path, name: hit.name };
  if (where.state === 'later')
    throw new XinuError('unsupported', SAYS.later, { kind: 'not_built', lane: 'L28b' });
  throw new XinuError('invalid_argument', SAYS.not_pinned, { field: 'entry', reason: 'not_pinned' });
}
