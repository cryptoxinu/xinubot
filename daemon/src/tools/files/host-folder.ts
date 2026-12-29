import { join, relative } from 'node:path';
import type { Place } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { Resolved } from '../paths/guard.ts';
import { MAX_READ_BYTES, sha256, readWhole } from './hash.ts';
import type { Entry } from './search.ts';

export type FileHost = () => Pick<Helper, 'call'>;
export function requireHost(host: FileHost | undefined): FileHost {
  if (!host) throw new XinuError('permission_missing', 'Xinu Host is needed for this file.');
  return host;
}

export function placeOf(at: Pick<Resolved, 'hostChoice' | 'relPath'>): Place {
  if (!at.hostChoice || at.relPath === undefined)
    throw new XinuError('permission_missing', 'This folder needs Xinu Host.');
  return { folderId: at.hostChoice, relPath: at.relPath };
}

export async function readAt(at: Resolved, host: FileHost | undefined, max = MAX_READ_BYTES) {
  if (!at.hostChoice) return readWhole(at.real, max);
  return fromHost(requireHost(host), placeOf(at), max);
}

export const chunkSize = 512 * 1024;
export async function fromHost(host: FileHost, place: Place, max = MAX_READ_BYTES) {
  const stat = await host().call('files.stat', { place });
  if (stat.kind !== 'file' || stat.size > max)
    throw new XinuError('invalid_argument', 'Choose a file within the size limit.');
  const chunks: Buffer[] = [];
  let offset = 0;
  let digest;
  const changed = new XinuError('conflict', 'This file changed. Read it again.');
  do {
    const result = await host().call('files.read', { place, offset, length: chunkSize });
    const chunk = Buffer.from(result.data, 'base64');
    if (
      result.size !== stat.size ||
      chunk.length !== Math.min(chunkSize, stat.size - offset) ||
      (digest !== undefined && digest !== result.sha256)
    )
      throw changed;
    chunks.push(chunk);
    offset += chunk.length;
    digest = result.sha256;
  } while (offset < stat.size);
  const data = Buffer.concat(chunks);
  if (sha256(data) !== digest) throw changed;
  return { data, modifiedAt: stat.modifiedAt, sha256: digest, mode: stat.mode ?? 0o111 };
}

/** A listing is relative to the chosen root. The daemon also applies narrower space grants below it. */
export async function* onHost(
  host: FileHost,
  root: string,
  place: Place,
  depth: number,
  mayEnter: (real: string) => boolean,
  cut: () => void,
  limit = 20000,
): AsyncGenerator<Entry> {
  const waiting = [{ place, depth }];
  let left = limit;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const seen = new Set<string>();
    let offset = 0;
    for (;;) {
      if (left <= 0) return cut();
      const answer = await host().call('files.list', {
        place: next.place,
        depth: 1,
        limit: Math.min(1000, left),
        ...(offset ? { offset } : {}),
      });
      const previous = seen.size;
      for (const item of answer.entries ?? []) {
        if (--left < 0) return cut();
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const { path, kind, size, modifiedAt, version } = item;
        if (
          typeof path !== 'string' ||
          (kind !== 'file' && kind !== 'folder') ||
          typeof size !== 'number' ||
          typeof modifiedAt !== 'number'
        )
          continue;
        if (seen.has(path)) continue;
        seen.add(path);
        const part = relative(next.place.relPath || '.', path);
        if (!part || part === '..' || part.includes('/') || part.startsWith('.')) continue;
        const name = relative(place.relPath || '.', path);
        const real = join(root, name);
        if (!mayEnter(real)) continue;
        yield {
          real,
          path: name,
          kind,
          size,
          modifiedAt,
          ...(typeof version === 'string' ? { version } : {}),
        };
        if (kind === 'folder' && next.depth > 1)
          waiting.push({ place: { ...place, relPath: path }, depth: next.depth - 1 });
      }
      if (!answer.truncated) break;
      if (seen.size === previous) return cut();
      offset += answer.entries?.length ?? 0;
    }
  }
}
