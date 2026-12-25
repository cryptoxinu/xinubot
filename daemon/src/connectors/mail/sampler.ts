import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { type MailConnector, type Under, ownOf } from './index.ts';
import { ownTextOf, readersOf } from './message.ts';
import { blocksOf } from './own-last.ts';
import { withoutBlock } from './signature.ts';
import type { SampleItem } from './types.ts';

/** Of one request of the owner (rule 19). */
export const MOST_SAMPLES = 500;

/**
 * The owner's own mails of a time, newest first, each cut to what they wrote for it and without secrets. Mails of programs
 * are left out. No model reads them here, and nothing of them is kept.
 */
export async function* samplesOf(
  mail: MailConnector,
  a: Account,
  o: { since: number; limit: number; mask: MaskSecrets } & Under,
): AsyncGenerator<SampleItem> {
  const own = ownOf(a);
  const most = Math.min(o.limit, MOST_SAMPLES);
  // The list first, then each text in a piece of work of its own, so that a pause ends it between two.
  const heads = await mail.at(
    a,
    async (b, c) => {
      const all = [];
      for await (const h of b.sentHeads(c, o.since, most)) if (!h.automatic) all.push(h);
      return all;
    },
    o,
  );
  if (heads.length === 0) return;
  const cut = withoutBlock(await mail.at(a, (b, c) => blocksOf(b, c, own[0] ?? '', o.since), o));
  for (const h of heads) {
    const recipients = readersOf(h).filter((x) => !own.includes(x.value));
    if (recipients.length === 0) continue;
    const w = await mail.at(
      a,
      async (b, c) => {
        try {
          return await b.message(c, h.id);
        } catch (e) {
          // Deleted since the list was read.
          if (e instanceof XinuError && e.code === 'not_found') return null;
          throw e;
        }
      },
      o,
    );
    const text = w === null ? '' : ownTextOf(w, o.mask, cut);
    // The first mail of a thread has the id of that thread at Google; elsewhere the subject says it.
    const reply = h.threadId !== h.id && /^\s*(?:re|aw|sv|antw|rv|res|r)\s*:/i.test(h.subject);
    if (text !== '') yield { text, at: h.date, conversation: h.threadId, recipients, reply };
  }
}
