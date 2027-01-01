import type { Store } from '../../store/index.ts';
import type { SentReader } from '../shared/sent.ts';
import { type SlackConnector, slackRow } from './index.ts';

/** One message of Slack again, with its secrets, for the vault alone (L84b). */
export const slackSent = (p: {
  slack: Pick<SlackConnector, 'at' | 'open' | 'unmasked'>;
  store: () => Store;
}): SentReader => ({
  read({ account, thread, message, space }) {
    const a = p.store().readTx((r) => slackRow(r, account, space));
    return p.slack.at(a, async (c) => p.slack.unmasked(c, a, await p.slack.open(c, a, thread), message));
  },
});
