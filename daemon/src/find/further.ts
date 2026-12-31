import { posix } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { signedItem } from '../policy/signed-items.ts';
import { NONE } from '../tools/labels.ts';
import { kindOf, typeByEnding } from './kinds.ts';
import type { Asker, FileSource, SourceHit } from './types.ts';

// The subset of Nodes.files this lane consumes. A paired app and a node are different devices.
interface Entry {
  path: string;
  kind: 'file' | 'folder';
  modifiedAt: number;
  size?: number;
}
interface Page {
  entries: Entry[];
  isAll: boolean;
}
interface Piece {
  data: string;
  size: number;
  modifiedAt: number;
}
interface Nodes {
  onChange(listener: (id: string) => void): void;
  files: {
    macs(r: Reader): { id: string; name: string; lastSeenAt: number; online: boolean }[];
    find(
      id: string,
      p: { folder: string; words: string[]; limit: number },
      o: { signal: AbortSignal },
    ): Promise<Page>;
    list(
      id: string,
      p: { folder: string; path: string; limit: number; after?: string },
      o: { signal: AbortSignal },
    ): Promise<Page>;
    read(
      id: string,
      p: { folder: string; path: string; offset: number; length: number; ifModifiedAt: number },
      o: { signal: AbortSignal },
    ): Promise<Piece>;
  };
}
const port = (h: Host) =>
  h as unknown as {
    optional(key: 'nodes'): Nodes | null;
    extend(key: 'nodes', fn: (nodes: Nodes) => void): void;
  };
export const onFurtherChange = (h: Host, back: (id: string) => void): void =>
  port(h).extend('nodes', (n) => n.onChange(back));
export const furtherOnline = (h: Host, id: string): boolean => {
  const nodes = port(h).optional('nodes');
  return !!nodes && h.store.readTx((r) => nodes.files.macs(r).some((m) => m.id === id && m.online));
};

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
/** The node port stays closed until the owner can sign an explicit set of folder ids per space. */
export function furtherGrant(r: Reader, id: string, a: Pick<Asker, 'space' | 'threadId'>) {
  if (!new Visibility(r, id).thread(a.threadId)) return null;
  const value = signedItem(r, 'thing_setting', 'node:' + id + ':ns:files');
  if (!record(value) || value['v'] !== 1) return null;
  const folders = value['folders'];
  if (!Array.isArray(folders) || !folders.length || folders.length > 50) return null;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const folder of folders) {
    if (!record(folder)) return null;
    const name = folder['id'];
    if (typeof name !== 'string' || !name || name.length > 64 || seen.has(name) || /\p{C}/u.test(name))
      return null;
    seen.add(name);
    if (folder['space'] === a.space) ids.push(name);
  }
  return ids.length ? { selection: sha256Hex(JSON.stringify(value)), ids } : null;
}

export function furtherSources(h: Host, a: Asker): FileSource[] {
  const nodes = port(h).optional('nodes');
  if (!nodes) return [];
  const files = nodes.files;
  return h.store.readTx((r) =>
    files.macs(r).flatMap(({ id, name, lastSeenAt, online }) => {
      const grant = furtherGrant(r, id, a);
      if (!grant) return [];
      const labels = {
        ...NONE,
        private: true,
        untrusted: true,
        spaces: [a.space],
        privateSources: ['mac:' + id],
      };
      const check = () => {
        if (!h.store.readTx((t) => furtherGrant(t, id, a)?.selection === grant.selection))
          throw new XinuError('policy_blocked', 'The folders on that Mac changed.');
      };
      const location = (ref: string) => {
        const split = ref.indexOf('\n');
        const folder = ref.slice(0, split);
        const path = ref.slice(split + 1);
        if (split < 1 || !grant.ids.includes(folder) || !safe(path))
          throw new XinuError('not_found', 'This file is no longer available.');
        check();
        return { folder, path };
      };
      const source: FileSource = {
        id: 'mac:' + id,
        label: name,
        space: a.space,
        labels,
        mac: { id, seenAt: lastSeenAt, selection: grant.selection },
        async search(q, { limit, signal }) {
          if (!online) return { hits: [], truncated: false, coverage: 'none', error: 'offline' };
          const words = q.said.length ? q.said : [q.who ?? ''];
          if (words.length > 10 || words.some((w) => w.length > 100))
            return { hits: [], truncated: true, coverage: 'none' };
          const hits: SourceHit[] = [];
          let truncated = false;
          for (const folder of grant.ids) {
            check();
            const result = await files.find(id, { folder, words, limit }, { signal });
            check();
            truncated ||= !result.isAll;
            for (const file of result.entries) {
              if (file.kind !== 'file' || file.size === undefined || !safe(file.path)) continue;
              const name = posix.basename(file.path);
              hits.push({
                ref: folder + '\n' + file.path,
                name,
                size: file.size,
                dates: { changed: file.modifiedAt },
                version: String(file.modifiedAt),
                kind: kindOf(typeByEnding(name)),
                holdsAll: true,
                matched: words.every((w) => name.toLowerCase().includes(w.toLowerCase()))
                  ? ['name']
                  : ['content'],
              });
            }
            if (hits.length >= limit) {
              truncated = true;
              break;
            }
          }
          return { hits: hits.slice(0, limit), truncated, coverage: 'content' };
        },
        async check(ref, signal) {
          const { folder, path } = location(ref);
          const parent = posix.dirname(path);
          let after: string | undefined;
          for (let i = 0; i < 40; i++) {
            const page = await files.list(
              id,
              {
                folder,
                path: parent === '.' ? '' : parent,
                limit: 500,
                ...(after === undefined ? {} : { after }),
              },
              { signal },
            );
            check();
            const entry = page.entries.find((f) => f.kind === 'file' && f.path === path);
            if (entry?.size !== undefined)
              return { size: entry.size, version: String(entry.modifiedAt), changedAt: entry.modifiedAt };
            after = page.entries.at(-1)?.path;
            if (!after || page.isAll) break;
          }
          return 'gone';
        },
        async fetch(ref, { signal, expected, maxBytes }) {
          const { folder, path } = location(ref);
          const modifiedAt = Number(expected.version);
          const body = async function* () {
            let offset = 0;
            do {
              check();
              const length = Math.max(1, Math.min(2097152, expected.size - offset));
              const part = await files.read(
                id,
                { folder, path, offset, length, ifModifiedAt: modifiedAt },
                { signal },
              );
              check();
              const bytes = Buffer.from(part.data, 'base64');
              if (
                part.size !== expected.size ||
                part.modifiedAt !== modifiedAt ||
                bytes.length > length ||
                (!bytes.length && part.size > 0) ||
                offset + bytes.length > part.size
              )
                throw new XinuError('conflict', 'The file changed while it was being read.');
              yield bytes;
              offset += bytes.length;
            } while (offset < expected.size);
          };
          const { sha256: blob } = await h
            .port('blobs')
            .put(body(), { mediaType: typeByEnding(path), origin: 'untrusted', labels, maxBytes });
          check();
          return { blob, labels };
        },
      };
      return [source];
    }),
  );
}

function safe(path: string): boolean {
  return path
    .split('/')
    .every(
      (p) =>
        !!p &&
        !p.startsWith('.') &&
        !/[\\\p{C}]/u.test(p) &&
        !/(?:^library$|password|token|credentials|^id_(?:rsa|ecdsa|ed25519|dsa)|\.(?:app|bundle|photoslibrary|backup|keychain|pem|p12|crt|pfx|key|kdbx|vmdk|pvm|vmwarevm)$)/i.test(
          p,
        ),
    );
}
