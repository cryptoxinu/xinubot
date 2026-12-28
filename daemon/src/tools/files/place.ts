import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FilePlace, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Folder, Folders } from '../paths/folders.ts';
import { folded, isHome } from '../paths/sensitive.ts';
import type { DiskOf } from './local-volume.ts';

/**
 * Whether a place on this Mac is the owner's alone (R-155, R-269). `copied`: a service has a copy of it, so others can
 * have been given access there. `unknown`: nobody could say it.
 */
export type Place = { state: 'own' | 'shared' | 'unknown' } | { state: 'copied'; by: string };
export type PlaceOf = (real: string) => Promise<Place>;

/** Folders that everybody who uses this Mac can read. */
const PUBLIC = /^\/users\/(?:shared|[^/]+\/public)(?:\/|$)/;

/** What services call their folder, wherever it lies. After the name may stand whose it is, as `OneDrive - Example`. */
const SERVICES: readonly (readonly [folder: string, service: string])[] = [
  ...[['dropbox', 'Dropbox'] as const, ['google drive', 'Google Drive'] as const],
  ...[['googledrive', 'Google Drive'] as const, ['my drive', 'Google Drive'] as const],
  ...[
    ['onedrive', 'OneDrive'] as const,
    ['nextcloud', 'Nextcloud'] as const,
    ['owncloud', 'ownCloud'] as const,
  ],
  ...[['sync', 'a sync service'] as const, ['resilio sync', 'Resilio Sync'] as const],
  ...[['syncthing', 'Syncthing'] as const, ['mega', 'MEGA'] as const, ['megasync', 'MEGA'] as const],
  ...[
    ['pcloud drive', 'pCloud'] as const,
    ['pclouddrive', 'pCloud'] as const,
    ['proton drive', 'Proton Drive'] as const,
  ],
  ...[['synologydrive', 'Synology Drive'] as const, ['synology drive', 'Synology Drive'] as const],
  ...[['box sync', 'Box'] as const, ['seafile', 'Seafile'] as const, ['tresorit', 'Tresorit'] as const],
  ...[['yandex.disk', 'Yandex Disk'] as const, ['icloud drive', 'iCloud'] as const],
  ...[['creative cloud files', 'Creative Cloud'] as const, ['jottacloud', 'Jottacloud'] as const],
];
/** What they leave in it, so that a renamed folder is known too. */
const MARKERS: readonly (readonly [file: string, service: string])[] = [
  ...[['.dropbox', 'Dropbox'] as const, ['.dropbox.cache', 'Dropbox'] as const],
  ...[['.tmp.driveupload', 'Google Drive'] as const, ['.tmp.drivedownload', 'Google Drive'] as const],
  ...[
    ['.849C9593-D756-4E56-8D6E-42412F2A707B', 'OneDrive'] as const,
    ['.nextcloudsync.log', 'Nextcloud'] as const,
  ],
  ...[['.owncloudsync.log', 'ownCloud'] as const, ['.stfolder', 'Syncthing'] as const],
  ...[
    ['.stversions', 'Syncthing'] as const,
    ['.sync', 'Resilio Sync'] as const,
    ['.megaignore', 'MEGA'] as const,
  ],
  ...[['.SynologyWorkingDirectory', 'Synology Drive'] as const, ['.seafile-data', 'Seafile'] as const],
];

/** The service whose folder this path lies in, by the names on the way and by what stands in each folder. */
export function serviceOf(real: string, isThere = isEntry): string | null {
  const folders = folded(dirname(real)).split('/').slice(1);
  const at = folders.indexOf('library');
  if (at >= 0 && folders[at + 1] === 'mobile documents') return 'iCloud';
  if (at >= 0 && folders[at + 1] === 'cloudstorage') return providerOf(folders[at + 2] ?? '');
  for (const name of folders)
    for (const [folder, service] of SERVICES)
      if (name === folder || name.startsWith(`${folder} (`) || name.startsWith(`${folder} - `))
        return service;
  for (let folder = dirname(real); ; folder = dirname(folder)) {
    // `~/.dropbox` holds the settings of the app, whichever folders it copies.
    const found = MARKERS.find(
      ([file]) => !(file === '.dropbox' && isHome(folder)) && isThere(join(folder, file)),
    );
    if (found !== undefined) return found[1];
    if (folder === dirname(folder)) return null;
  }
}
const isEntry = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** `GoogleDrive-somebody@example`: after the first line stands the account, which goes nowhere. */
const providerOf = (folder: string): string => {
  const [name = ''] = folder.split('-');
  const known = SERVICES.find(([f]) => f === name);
  return known?.[1] ?? (name === '' ? 'a sync service' : name.slice(0, 40));
};

/**
 * Looks at it afresh. Only a clear answer of the system makes a place the owner's own, or known to be copied: an error, a
 * late answer or no Xinu Host is `unknown`.
 */
export const placeFinder =
  (o: { diskOf: DiskOf; ask: (real: string) => Promise<FilePlace> }): PlaceOf =>
  async (real) => {
    if (PUBLIC.test(`${folded(real)}/`)) return { state: 'shared' };
    // A volume of a server is not asked for more: one that is gone never answers.
    if ((await o.diskOf(real)) === null) return { state: 'unknown' };
    const { copiedBy, shared, othersRead } = await o.ask(real);
    if (shared || othersRead) return { state: 'shared' };
    // Two can copy the same folder, and a yes to one of them is none to the other.
    const by = [...new Set([serviceOf(real), copiedBy])].filter((s) => typeof s === 'string').join(' and ');
    return by === '' ? { state: 'own' } : { state: 'copied', by };
  };

/**
 * Who can read a file in a folder of the owner. A copy elsewhere is unknown, unless the owner signed that bots may edit
 * here without asking although iCloud copies it. Of the services only iCloud says which folder in it is shared.
 */
export function accessAt(
  place: Place,
  folder: Pick<Folder, 'label' | 'editsCopied' | 'copiedBy'>,
): StoreAccess {
  const ref = folder.label;
  if (place.state === 'own') return { ref, access: 'only_owner', version: 'local' };
  if (place.state !== 'copied')
    return { ref, access: place.state === 'shared' ? 'shared' : 'unknown', version: place.state };
  const isAllowed = place.by === 'iCloud' && folder.editsCopied === true && folder.copiedBy === place.by;
  return { ref, access: isAllowed ? 'only_owner' : 'unknown', version: `copied:${place.by}` };
}

/** A place around which the owner has opened nothing, as the desktop. They are asked about each change there. */
export const noFolder = (path: string): Pick<Folder, 'label'> => ({ label: dirname(path) });

/** The same for the target of a change, which names its folder and its real path. */
export const accessIn =
  (p: { folders: Pick<Folders, 'list'>; placeOf: PlaceOf }) =>
  async ({ folderId, path }: JsonObject): Promise<StoreAccess> => {
    if (typeof path !== 'string') throw new XinuError('invalid_argument', 'it names no file');
    const folder = p.folders.list().find((f) => f.id === folderId);
    return accessAt(await p.placeOf(path), folder ?? noFolder(path));
  };
