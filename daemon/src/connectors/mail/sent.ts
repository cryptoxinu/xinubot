import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { shownHandle } from '../shared/handles.ts';
import type { SentReader } from '../shared/sent.ts';
import { readBody } from './extract.ts';
import { type MailConnector, mailRow } from './index.ts';

/** One mail again, with its secrets, for the vault alone (L84b). What it quotes was said in another one. */
export const mailSent = (p: { mail: Pick<MailConnector, 'whole'>; store: () => Store }): SentReader => ({
  async read({ account, thread, message, space }) {
    try {
      const a = p.store().readTx((r) => mailRow(r, account, space));
      const w = await p.mail.whole(a, { channel: 'mail', account, threadId: thread, messageId: message });
      return {
        text: `${w.subject}\n${readBody(w.body).text}`,
        sender: w.from === null ? '' : shownHandle(w.from.handle),
      };
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  },
});
