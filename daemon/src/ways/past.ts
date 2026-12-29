import { createHash } from 'node:crypto';
import type { Account } from '../connections/types.ts';
import { type MailConnector, ownOf } from '../connectors/mail/index.ts';
import type { Head } from '../connectors/mail/types.ts';
import type { Tx } from '../store/index.ts';

/** How far back the look at past mail goes, and how many mails it takes from each side of one account. */
const DAYS = 60;
const DAY = 86_400_000;
const MOST = 400;
/** A mail that came since then may still get its answer. */
const STILL_OPEN = 3 * DAY;

export interface Answered {
  ref: string;
  /** Who wrote it. */
  handle: string;
  /** Null: it got no answer. */
  tookMs: number | null;
  at: number;
}

/**
 * How long the owner let each mail wait, from the heads alone. Of several from one person in a row only the last counts,
 * as one answer is for all of them. What a program wrote, and what did not name the owner among its receivers, is no
 * question to them.
 */
export function answeredIn(heads: readonly Head[], own: readonly string[], now: number): Answered[] {
  const mails = [...new Map(heads.map((h) => [h.id, h])).values()].filter((h) => !h.draft && !h.away);
  return [...Map.groupBy(mails, (h) => h.threadId).values()].flatMap((thread) => {
    const inOrder = thread.toSorted((a, b) => a.date - b.date);
    return inOrder.flatMap((h, i): Answered[] => {
      const from = h.from?.handle.value;
      if (h.sent || h.automatic || from === undefined || own.includes(from)) return [];
      if (!h.to.some((p) => own.includes(p.handle.value))) return [];
      const rest = inOrder.slice(i + 1);
      const reply = rest.find((x) => x.sent && !x.automatic);
      const before = reply === undefined ? rest : rest.slice(0, rest.indexOf(reply));
      if (before.some((x) => x.from?.handle.value === from)) return [];
      if (reply === undefined && now - h.date < STILL_OPEN) return [];
      const ref = createHash('sha256').update(h.id).digest('hex').slice(0, 32);
      return [{ ref, handle: from, tookMs: reply === undefined ? null : reply.date - h.date, at: h.date }];
    });
  });
}

/** Reads the heads of one account, which are gone again when this returns. */
export async function lookAt(mail: MailConnector, a: Account, now: number): Promise<Answered[]> {
  const since = now - DAYS * DAY;
  const heads = await mail.at(a, async (b, c) => {
    const came = await b.search(c, { after: new Date(since).toISOString().slice(0, 10) }, MOST);
    const all = [...came];
    for await (const h of b.sentHeads(c, since, MOST)) {
      all.push({ ...h, sent: true });
      if (all.length >= came.length + MOST) break;
    }
    return all;
  });
  return answeredIn(heads, ownOf(a), now);
}

/** Keeps who, when and how long, of people in the address book alone. */
export function keepPast(
  t: Tx,
  o: { space: string; accountId: string; found: readonly Answered[]; personOf: (h: string) => string | null },
): number {
  const put = t.prepare(
    `INSERT INTO way_past (account_id, ref, space, entity_id, took_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, ref) DO UPDATE SET entity_id = excluded.entity_id, took_ms = excluded.took_ms`,
  );
  let n = 0;
  for (const { ref, handle, tookMs, at } of o.found) {
    const person = o.personOf(handle);
    if (person === null) continue;
    put.run([o.accountId, ref, o.space, person, tookMs, at]);
    n += 1;
  }
  return n;
}
