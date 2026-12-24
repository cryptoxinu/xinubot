import type { PlaceItem, PurgePlace } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { StoredDrafts } from './drafts.ts';

const SHOWN = 120;

/** What a draft keeps beside its text: its people, what was asked for and what the model wrote. It goes with the draft. */
export function contextPlace(o: { store: () => Store; drafts: StoredDrafts }): PurgePlace {
  const rows = (refs: readonly string[] | null): { item: PlaceItem; text: string }[] =>
    o
      .store()
      .readTx((r) =>
        r
          .prepare(
            `SELECT id, created_at, context FROM drafts
             WHERE context <> '{}' AND (?1 IS NULL OR id IN (SELECT value FROM json_each(?1))) ORDER BY id`,
          )
          .all([refs === null ? null : JSON.stringify(refs)]),
      )
      .map((row) => {
        const text = textsOf(JSON.parse(String(row['context']))).join('\n');
        const item = {
          ref: String(row['id']),
          kind: 'draft',
          at: Number(row['created_at']),
          preview: text.slice(0, SHOWN),
        };
        return { item, text };
      });
  return {
    name: 'drafts.context',
    find: (text) =>
      Promise.try(() => {
        const wanted = text.toLowerCase();
        return rows(null).flatMap((r) => (r.text.toLowerCase().includes(wanted) ? [r.item] : []));
      }),
    read: (refs) => Promise.try(() => rows(refs)),
    remove: (refs, tombstoneId) =>
      Promise.try(() =>
        o.store().tx((t) => {
          for (const ref of refs) if (ref.startsWith('drf_')) o.drafts.purge(t, ref, tombstoneId);
        }),
      ),
  };
}
const textsOf = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : typeof v === 'object' && v !== null ? Object.values(v).flatMap(textsOf) : [];
