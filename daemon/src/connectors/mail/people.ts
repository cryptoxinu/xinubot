import type { Account } from '../../connections/types.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { isNobody } from './headers.ts';
import { type MailConnector, type Under, ownOf } from './index.ts';
import type { Head } from './types.ts';

/** So many of the newest sent mails are looked at: a year of ten a working day, and no more questions than a mailbox takes. */
export const MOST_SENT = 2500;

export interface WrittenTo {
  handle: string;
  name: string | null;
  count: number;
}

/** Everybody to whom a sent mail went, without the owner, lists and programs. */
export const peopleOf = (h: Head, own: readonly string[]): { handle: string; name: string | null }[] => {
  const seen = new Map<string, string | null>();
  for (const p of [...h.to, ...h.cc]) {
    if (own.includes(p.handle.value) || isNobody(p)) continue;
    // The name that the owner's own mail used, where one of the two lines has it.
    seen.set(p.handle.value, seen.get(p.handle.value) ?? p.name);
  }
  return [...seen].map(([handle, name]) => ({ handle, name }));
};

/**
 * Whom the owner writes to most, counted by the headers of the Sent mailbox and by nothing else (rule 39): no text is read,
 * no model is asked, and nothing of it is kept here. Addresses that differ before the @ by more than capitals
 * are counted apart.
 */
export async function mostWrittenTo(
  mail: MailConnector,
  a: Account,
  o: { since: number; limit: number; mask: MaskSecrets } & Under,
): Promise<WrittenTo[]> {
  const own = ownOf(a);
  const counted = new Map<string, WrittenTo>();
  await mail.at(
    a,
    async (b, c) => {
      // Asked again after a renewal, it begins anew.
      counted.clear();
      for await (const h of b.sentHeads(c, o.since, MOST_SENT)) {
        if (h.automatic) continue;
        for (const { handle, name } of peopleOf(h, own)) {
          const known = counted.get(handle) ?? { handle, name: null, count: 0 };
          counted.set(handle, { ...known, name: known.name ?? name, count: known.count + 1 });
        }
      }
    },
    o,
  );
  return [...counted.values()]
    .sort((x, y) => y.count - x.count || (x.handle < y.handle ? -1 : 1))
    .slice(0, o.limit)
    .map((p) => ({ ...p, name: p.name === null ? null : o.mask(p.name).text }));
}
