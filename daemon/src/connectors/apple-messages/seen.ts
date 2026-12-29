import type { Logger } from '../../log.ts';
import type { Handoffs } from '../../outbound/handoff.ts';
import type { Store } from '../../store/index.ts';
import type { TextConnector } from './connector.ts';
import { APPLE_MESSAGES, isNew, personOfNew } from './members.ts';

export interface SeenParts {
  store: () => Store;
  texts: TextConnector;
  handoffs: () => Handoffs;
  log: () => Logger;
}
const MOST_READ = 50;
/** Messages takes the blanks at both ends, and may write the same letters in another way. */
const compared = (s: string): string => s.trim().normalize('NFC');

/**
 * Looks whether the owner has sent what was opened in their Messages: exactly that text in that chat, after it was opened
 * (rule 19). Anything else proves nothing, and the card goes on asking.
 */
export async function lookForHandoffs(p: SeenParts): Promise<void> {
  const accounts = p.store().readTx((r) =>
    r
      .prepare("SELECT id FROM accounts WHERE kind = ? AND state = 'ok' AND paused = 0 ORDER BY id")
      .all([APPLE_MESSAGES])
      .map((x) => String(x['id'])),
  );
  for (const id of accounts) {
    const open = p.handoffs().open(id);
    if (open.length === 0) continue;
    try {
      const a = p.texts.row(id);
      for (const h of open) {
        // Somebody new has a chat only once the text has left.
        const chats = isNew(h.chat)
          ? (await p.texts.with(a, [personOfNew(h.chat)])).filter((c) => !c.group).map((c) => c.chat)
          : [h.chat];
        const said = await p.texts.history(a, chats, { limit: MOST_READ });
        const own = said.filter(
          (m) => m.sender === 'owner' && m.at >= h.at && compared(m.text) === compared(h.text),
        );
        p.store().tx((t) =>
          own.some((m) => p.handoffs().seenInStore(t, h.id, { messageId: m.id, at: m.at })),
        );
      }
    } catch (e) {
      // Without it the card asks the owner.
      p.log().error('texts.handoff', e, { account: id });
    }
  }
}
