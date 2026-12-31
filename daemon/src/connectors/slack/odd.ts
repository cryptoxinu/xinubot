import type { Account } from '../../connections/types.ts';
import type { Protection } from '../../protection/module.ts';
import type { Odd } from '../../protection/who-writes.ts';
import type { Store } from '../../store/index.ts';
import { isKnown } from '../shared/handles.ts';
import { configOf } from './access.ts';
import type { SlackMessage } from './types.ts';

/** What is odd about whoever wrote these, by conversation and time. The id is Slack's own word, and the name is theirs. */
export function oddOf(
  store: Store,
  protection: Protection | null,
  account: Account,
  all: readonly SlackMessage[],
): ReadonlyMap<string, Odd> | undefined {
  const { ownerUserId } = configOf(account);
  const others = store.readTx((r) =>
    all.map((m) => ({
      ...{ ref: `${m.channelId}/${m.ts}`, from: m.authorId, name: m.authorName, text: m.text },
      isKnown: m.authorId === ownerUserId || isKnown(r, account.space, m.authorId),
    })),
  );
  return protection?.chat('slack', account, others);
}
