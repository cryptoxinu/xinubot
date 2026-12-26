import type { Account, Credentials } from '../../connections/types.ts';
import { parseHandle } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { type MailConnector, type Under, ownOf } from './index.ts';
import { ownTextOf, readersOf } from './message.ts';
import { LOOKED_AT, blockLines, plainBlock, repeatedBlock, withoutBlock } from './signature.ts';
import { readBody } from './extract.ts';
import type { Head, MailBackend, MailRef, Whole } from './types.ts';

export const YEAR_MS = 365 * 24 * 60 * 60_000;
const MOST_OWN = 2;
/** So many of the newest mails to one of them are looked at for one to exactly all of them. */
const MOST_LOOKED = 60;
const MOST_IN_THREAD = 50;
const MOST_CHARS = 4000;

/** Exactly these people and nobody else, whichever line they stand in. */
export function isTo(
  h: Pick<Head, 'to' | 'cc'>,
  handles: ReadonlySet<string>,
  own: readonly string[],
): boolean {
  const readers = readersOf(h)
    .map((x) => x.value)
    .filter((v) => !own.includes(v));
  return readers.length === handles.size && readers.every((v) => handles.has(v));
}

/** How the owner ends the mails of this account, so that a text of theirs is the text alone. */
export async function blocksOf(
  b: MailBackend,
  c: Credentials,
  address: string,
  since: number,
): Promise<string[][]> {
  const kept = await b.signature(c, address);
  const texts: string[] = [];
  for await (const h of b.sentHeads(c, since, LOOKED_AT))
    if (!h.automatic) texts.push(readBody((await b.message(c, h.id)).body).text);
  return [blockLines(kept === null ? null : plainBlock(kept)), repeatedBlock(texts)].filter(
    (x) => x.length > 0,
  );
}

/**
 * At most two of the owner's own newest mails to exactly these people: those of this thread first, then the Sent mailbox
 * of the last year (rule 18). They show how the owner writes to them, so a mail to a wider list says nothing.
 */
export function ownLastTo(
  mail: MailConnector,
  a: Account,
  to: readonly string[],
  o: { now: number; mask: MaskSecrets; ref?: MailRef } & Under,
): Promise<string[]> {
  const own = ownOf(a);
  const handles = new Set(to.map((h) => parseHandle('email', h)?.value ?? h).filter((h) => !own.includes(h)));
  if (handles.size === 0) return Promise.resolve([]);
  return mail.at(
    a,
    async (b, c) => {
      const found: Whole[] = [];
      const isTheirs = (h: Head): boolean => h.sent && !h.automatic && isTo(h, handles, own);
      if (o.ref !== undefined) {
        const thread = await b.thread(c, o.ref.threadId, MOST_IN_THREAD);
        found.push(...thread.filter(isTheirs).toReversed().slice(0, MOST_OWN));
      }
      const since = o.now - YEAR_MS;
      const [one = ''] = handles;
      const sent = found.length < MOST_OWN ? await b.sentTo(c, one, since, MOST_LOOKED) : [];
      for (const h of sent) {
        if (found.length === MOST_OWN) break;
        if (isTheirs(h) && !found.some((w) => w.id === h.id)) found.push(await b.message(c, h.id));
      }
      if (found.length === 0) return [];
      const cut = withoutBlock(await blocksOf(b, c, own[0] ?? '', since));
      return found.map((w) => ownTextOf(w, o.mask, cut).slice(0, MOST_CHARS)).filter((s) => s !== '');
    },
    o,
  );
}
