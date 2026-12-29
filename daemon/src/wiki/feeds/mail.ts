import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { isNobody } from '../../connectors/mail/headers.ts';
import { type MailConnector, type MailRef, ownOf } from '../../connectors/mail/index.ts';
import type { Head } from '../../connectors/mail/types.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import type { FeedItem, Somebody, WikiFeed } from './types.ts';

const MOST = 100;

export function mailFeed(mail: () => MailConnector, mask: MaskSecrets): WikiFeed {
  const itemOf = (a: Account, h: Head): FeedItem | null => {
    if (h.draft || h.away || h.spam || (h.automatic && !h.sent)) return null;
    const own = ownOf(a);
    const somebody = (p: Head['to'][number]): Somebody[] =>
      own.includes(p.handle.value) || isNobody(p)
        ? []
        : [{ handle: p.handle, name: p.name === null ? null : mask(p.name).text }];
    const [from] = h.from === null ? [] : somebody(h.from);
    // An address of the owner in the From line proves nothing: only the provider knows what they have sent (rule 4).
    if (!h.sent && from === undefined) return null;
    return {
      item: h.id,
      ref: { item: JSON.stringify({ threadId: h.threadId, messageId: h.id }) },
      ...{ at: h.date, by: h.sent ? null : from, people: h.sent ? h.to.flatMap(somebody) : [] },
      ...{ begins: h.sent, said: h.subject },
      labels: {
        ...{ spaces: [a.space], private: true, untrusted: !h.sent },
        privateSources: [`${a.id}/${h.threadId}`],
      },
    };
  };
  return {
    kind: 'mail',
    accounts: (space) => mail().ownersAccounts(space),
    async scan(a, day, under) {
      const before = Temporal.PlainDate.from(day).add({ days: 1 }).toString();
      const heads = await mail().at(a, (b, c) => b.search(c, { after: day, before }, MOST), under);
      return { items: heads.flatMap((h) => itemOf(a, h) ?? []), isCut: heads.length >= MOST };
    },
    async read(a, s, under) {
      const ref = mailRef(a.id, s.ref?.item);
      if (ref === null) return 'gone';
      try {
        const m = await mail().read(a, ref, under);
        if (!s.byOwner && m.notes.authenticated !== 'pass') return 'refused';
        return { title: m.subject, text: m.text };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return 'gone';
        throw e;
      }
    },
  };
}
export function mailRef(account: string, item: string | undefined): MailRef | null {
  if (item === undefined) return null;
  const { threadId, messageId } = JSON.parse(item) as Partial<MailRef>;
  return threadId === undefined || messageId === undefined ? null : { account, threadId, messageId };
}
