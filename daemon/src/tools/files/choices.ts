import { constants, lstatSync, realpathSync, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import type { FolderFilesPage, FolderFilesQuery, FolderMatch } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { mount, type RouteInput } from '../../routes.ts';
import type { Folder, StoredFolders } from '../paths/folders.ts';
import { isIn } from '../paths/guard.ts';
import { openReal } from '../paths/open.ts';
import { folded, isSensitive, SECRET_FILE } from '../paths/sensitive.ts';
import { MAX_READ_BYTES, sha256 } from './hash.ts';
import { type FileHost, chunkSize, onHost } from './host-folder.ts';
import { walk } from './search.ts';

const hostVersion = (size: number, modified: number) => [size, modified].join('-');
const gone = () => new XinuError('not_found', 'This file is no longer available. Choose it again.');
const version = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join('-');
async function chunk(
  f: Folder,
  q: FolderFilesQuery,
  host: FileHost,
): Promise<Pick<FolderFilesPage, 'chunk' | 'sha256'>> {
  const { file = '', offset = 0 } = q;
  if (file.split('/').some((part) => !part || part.startsWith('.') || part.includes('\0'))) throw gone();
  if (f.hostChoice) {
    const place = { folderId: f.hostChoice, relPath: file };
    const stat = () => host().call('files.stat', { place });
    const before = await stat();
    if (
      before.kind !== 'file' ||
      before.size > MAX_READ_BYTES ||
      offset > before.size ||
      (before.version ?? hostVersion(before.size, before.modifiedAt)) !== q.version
    )
      throw gone();
    const result = await host().call('files.read', { place, offset, length: chunkSize });
    const after = await stat();
    if (
      result.size !== before.size ||
      after.kind !== 'file' ||
      (after.version ?? hostVersion(after.size, after.modifiedAt)) !== q.version
    )
      throw gone();
    return { chunk: result.data, sha256: result.sha256 };
  }
  const real = join(f.path, file);
  const before = lstatSync(real, { throwIfNoEntry: false });
  if (
    !before?.isFile() ||
    before.nlink !== 1 ||
    before.size > MAX_READ_BYTES ||
    offset > before.size ||
    version(before) !== q.version ||
    realpathSync.native(real) !== real
  )
    throw gone();
  const h = await openReal(real, constants.O_RDONLY);
  try {
    if (offset === 0) {
      const data = Buffer.alloc(before.size);
      const { bytesRead } = await h.read(data, 0, data.length, 0);
      if (bytesRead !== data.length || version(await h.stat()) !== q.version) throw gone();
      return { chunk: data.subarray(0, chunkSize).toString('base64'), sha256: sha256(data) };
    }
    const data = Buffer.alloc(Math.min(chunkSize, before.size - offset));
    const { bytesRead } = await h.read(data, 0, data.length, offset);
    if (bytesRead !== data.length || version(await h.stat()) !== q.version) throw gone();
    return { chunk: data.toString('base64') };
  } finally {
    await h.close();
  }
}

export function mountFolderFiles(folders: StoredFolders, host: FileHost, dataRoot: string): void {
  mount<RouteInput<unknown, FolderFilesQuery>, FolderFilesPage>('GET /folders', {
    async prepare({ query: q }): Promise<FolderFilesPage> {
      const { space } = q;
      if (!space) return { files: [], choices: await folders.choices() };
      await folders.refresh();
      const all = folders.list(space);
      const layers = folders.layers(space);
      const root = folded(realpathSync.native(dataRoot));
      const needle = folded(q.q ?? '');
      const files: FolderMatch[] = [];
      for (const folder of all) {
        if (q.folderId !== undefined && q.folderId !== folder.id) continue;
        const mayEnter = (real: string) =>
          !SECRET_FILE.test(basename(real)) &&
          !isSensitive(real) &&
          !isIn(folded(real), root) &&
          !basename(real).startsWith('.') &&
          layers.findLast((l) => isIn(real, l.path))?.folder?.id === folder.id;
        const hold = folders.hold(space, [folder.id], []);
        try {
          if (q.file !== undefined) {
            if (!q.folderId || !mayEnter(join(folder.path, q.file))) throw gone();
            const bytes = await chunk(folder, q, host);
            if (hold.signal.aborted) throw gone();
            return { files: [], ...bytes };
          }
          const entries = folder.hostChoice
            ? onHost(
                host,
                folder.path,
                { folderId: folder.hostChoice, relPath: '' },
                12,
                mayEnter,
                () => undefined,
              )
            : walk(folder.path, {
                depth: 12,
                mayEnter,
                signal: hold.signal,
                quiet: new Set(['node_modules']),
              });
          for await (const e of entries) {
            if (hold.signal.aborted) throw gone();
            if (e.kind !== 'file' || !folded(e.path).includes(needle)) continue;
            if (folder.hostChoice) {
              if (e.size !== undefined && e.size <= MAX_READ_BYTES && e.modifiedAt !== undefined)
                files.push({
                  folderId: folder.id,
                  label: folder.label,
                  file: e.path,
                  size: e.size,
                  modifiedAt: e.modifiedAt,
                  version: e.version ?? hostVersion(e.size, e.modifiedAt),
                });
              continue;
            }
            const s = lstatSync(e.real, { throwIfNoEntry: false });
            if (
              !s?.isFile() ||
              s.nlink !== 1 ||
              s.size > MAX_READ_BYTES ||
              realpathSync.native(e.real) !== e.real
            )
              continue;
            files.push({
              folderId: folder.id,
              label: folder.label,
              file: e.path,
              size: s.size,
              modifiedAt: Math.max(0, Math.trunc(s.mtimeMs)),
              version: version(s),
            });
          }
        } finally {
          hold.release();
        }
      }
      if (q.file !== undefined) throw gone();
      return {
        files: files.sort((a, b) => b.modifiedAt - a.modifiedAt || a.file.localeCompare(b.file)).slice(0, 30),
      };
    },
    handle(_t, { query }, _c, prepared) {
      const page = prepared as FolderFilesPage;
      if (query.space) {
        const current = folders.layers(query.space);
        const open = new Set(folders.list(query.space).map((f) => f.id));
        const stillOpen = (id: string, file: string): boolean => {
          const root = current.find((l) => l.folder?.id === id);
          return (
            !!root &&
            open.has(id) &&
            current.findLast((l) => isIn(join(root.path, file), l.path))?.folder?.id === id
          );
        };
        if (query.file && query.folderId && !stillOpen(query.folderId, query.file)) throw gone();
        if (query.folderId && !open.has(query.folderId)) throw gone();
        page.files = page.files.filter((f) => stillOpen(f.folderId, f.file));
      }
      return { status: 200, response: page };
    },
  });
}
