import type { MacFileRequest } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Files } from '../gateway/files.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { choice, eligibleMac, macKey } from '../policy/mac-folders.ts';
import { signedItem } from '../policy/signed-items.ts';
import { NONE } from '../tools/labels.ts';
import { kindOf } from './kinds.ts';
import { furtherGrant } from './further.ts';
import type { Asker, FileSource } from './types.ts';

/** A query must be visible to the Mac that will hear it, even when it is the owner's. */
export function selectionIn(r: Reader, id: string, a: Pick<Asker, 'space' | 'threadId'>): string | null {
  const row = r.prepare(`SELECT 1 FROM devices WHERE id = ? AND ${eligibleMac}`).get([id]);
  if (!row) return furtherGrant(r, id, a)?.selection ?? null;
  if (!new Visibility(r, id).thread(a.threadId)) return null;
  const signed = choice(signedItem(r, 'thing_setting', macKey(id)));
  return signed?.folders.some((f) => f.space === a.space) === true ? signed.selection : null;
}

export function macSources(h: Host, a: Asker): FileSource[] {
  const line = h.optional('macFileLine');
  if (line === null) return [];
  return h.store.readTx((r) =>
    r
      .prepare(`SELECT id,name,last_seen_at FROM devices WHERE ${eligibleMac} ORDER BY id`)
      .all()
      .flatMap((row) => {
        const id = String(row['id']);
        const selection = selectionIn(r, id, a);
        if (selection === null) return [];
        const mac = { id, selection, seenAt: Number(row['last_seen_at']) };
        const labels = {
          ...NONE,
          private: true,
          untrusted: true,
          privateSources: ['mac:' + id],
          spaces: [a.space],
        };
        const check = (): void => {
          if (h.store.readTx((now) => selectionIn(now, id, a)) !== selection)
            throw new XinuError('policy_blocked', 'Choose folders again on that Mac.');
        };
        async function ask(q: Pick<MacFileRequest, 'what' | 'words' | 'ref'>, signal: AbortSignal) {
          check();
          if (!h.port('presence').connected(id) && !h.port('macFileLine').listening(id))
            throw new XinuError('timeout', 'The Mac is offline.');
          const got = await h
            .port('macFileLine')
            .ask(id, { ...q, space: a.space, selection: mac.selection }, signal, check);
          check();
          if (typeof got === 'string' || got.reason === 'failed')
            throw new XinuError('timeout', 'The Mac has not answered yet.');
          if (got.reason === 'off')
            throw new XinuError('policy_blocked', 'Choose folders again on that Mac.');
          return got;
        }
        const source: FileSource = {
          id: 'mac:' + id,
          label: String(row['name']),
          space: a.space,
          mac,
          labels,
          async search(q, { signal }) {
            if (!h.port('presence').connected(id) && !line.listening(id))
              return { hits: [], coverage: 'none', truncated: false, error: 'offline' };
            const got = await ask({ what: 'find', words: q.said.length ? q.said : [q.who ?? ''] }, signal);
            return {
              coverage: got.namesOnly === true ? 'names_only' : 'content',
              truncated: got.cut === true,
              hits: (got.matches ?? []).map((m) => ({
                ref: m.ref,
                name: m.name,
                kind: kindOf(m.mediaType),
                size: m.size,
                dates: { changed: m.modified },
                version: m.version,
                matched: m.inText ? ['content'] : ['name'],
                holdsAll: true,
                ...(m.notDownloaded === true ? { notDownloaded: true } : {}),
              })),
            };
          },
          async check(ref, signal) {
            const got = await ask({ what: 'check', ref }, signal);
            if (got.reason === 'changed') throw new XinuError('conflict', 'The file has changed.');
            const file = got.matches?.[0];
            if (file?.ref !== ref || got.reason !== undefined) return 'gone';
            return { size: file.size, version: file.version, name: file.name, changedAt: file.modified };
          },
          async fetch(ref, { expected, signal }) {
            const { blob } = await ask({ what: 'send', ref }, signal);
            if (
              blob === undefined ||
              !h.store.readTx((now) => {
                const files = new Files({ store: h.store, r: now, deviceId: id, now: h.clock.now() });
                return (
                  files.own(blob) === 'file' &&
                  now.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([blob])?.['size'] ===
                    expected.size
                );
              })
            )
              throw new XinuError('conflict', 'The file has changed.');
            return { blob, labels };
          },
        };
        return [source];
      }),
  );
}
