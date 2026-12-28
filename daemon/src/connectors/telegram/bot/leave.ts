import { findRow } from '../../../connections/rows.ts';
import type { AuditSink, Clock } from '../../../ports.ts';
import type { Store } from '../../../store/index.ts';
import { XinuError } from '../../../errors.ts';
import type { MaskSecrets } from '../../shared/mask.ts';
import { isSigned } from '../account.ts';
import { note, noteOf, tell } from '../notices.ts';
import { leftGroup } from '../words.ts';
import { type BotClient, BotRefused, ToldToWait } from './client.ts';
import { insideQuotes } from '../../../policy/outside-name.ts';

const LEFT = 'telegram.left';
const DAY = 24 * 60 * 60_000;
/** Whoever adds the bot to a hundred groups does not fill the talk of the owner with it. */
const MOST_TOLD_A_DAY = 5;
const MOST_KNOWN = 50;
const MOST_TITLE = 120;

export interface LeaveParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  audit: () => AuditSink;
  mask: MaskSecrets;
}

/**
 * Takes the bot out of a group or a channel that somebody has added it to (rule 24). It is written down before the call, and
 * without that, or without what the owner has signed, there is no call. Then the owner hears of it, once for each group.
 */
export const leaving =
  (p: LeaveParts) =>
  async (
    account: string,
    token: string,
    chat: { id: string; title: string },
    signal: AbortSignal,
  ): Promise<void> => {
    p.store().tx((t) => {
      if (!isSigned(t, account)) throw new XinuError('policy_blocked', 'the owner has not allowed this');
      p.audit().append(t, { kind: 'access', body: { account, act: 'leave_group', chat: chat.id } });
    });
    try {
      await p.client.leave(token, chat.id, signal);
    } catch (e) {
      // Told to wait it is still in there, and whoever asked does it again. After any other no it is out already.
      if (!(e instanceof BotRefused) || e instanceof ToldToWait) throw e;
    }
    p.store().tx((t) => {
      const a = findRow(t, account);
      if (a === null) return;
      const now = p.clock.now();
      const known = Object.entries(noteOf<Record<string, number>>(t, account, LEFT) ?? {});
      const lately = known.filter(([, at]) => at > now - DAY);
      if (known.some(([id]) => id === chat.id) || lately.length >= MOST_TOLD_A_DAY) return;
      const title = p.mask(chat.title).text.replace(/\s+/g, ' ').trim().slice(0, MOST_TITLE);
      tell(t, a, leftGroup(title === '' ? 'a group' : `“${insideQuotes(title)}”`), { isFromOutside: true });
      const all = [...known, [chat.id, now] as const].slice(-MOST_KNOWN);
      note(t, account, LEFT, Object.fromEntries(all), now);
    });
  };
