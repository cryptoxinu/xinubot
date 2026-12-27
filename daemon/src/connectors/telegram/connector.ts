import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { accountsOf } from '../shared/account-work.ts';
import { TELEGRAM, telegramRow } from './account.ts';
import type { ChatFacts, TelegramBackend } from './backend.ts';
import { chatDigest } from './backend.ts';

/** The Telegram accounts, each through the back end that serves it. Nobody else knows which one that is (rule 1). */
export class TelegramConnector {
  readonly #store: () => Store;
  readonly #backends: Partial<Record<TelegramBackend['kind'], TelegramBackend>>;

  constructor(o: {
    store: () => Store;
    backends: Partial<Record<TelegramBackend['kind'], TelegramBackend>>;
  }) {
    [this.#store, this.#backends] = [o.store, o.backends];
  }

  accounts(space: string): Account[] {
    return this.#store().readTx((r) =>
      accountsOf(r, TELEGRAM, space).filter((a) => (a.connection?.inForce ?? 0) > 0),
    );
  }
  row(id: string, space?: string): Account {
    return this.#store().readTx((r) => telegramRow(r, id, space));
  }
  of(a: Account): TelegramBackend {
    const kind = a.config['backend'];
    const backend = kind === 'bot' || kind === 'account' ? this.#backends[kind] : undefined;
    if (backend === undefined)
      throw new XinuError('unsupported', 'this version cannot use this Telegram account');
    return backend;
  }
  /** Who is in a chat, and the digest that an approval names (rule 8). */
  async chat(a: Account, chat: string): Promise<{ facts: ChatFacts; digest: string }> {
    const backend = this.of(a);
    const facts = await backend.describe(a, chat);
    return { facts, digest: chatDigest(facts, backend.connection(a)) };
  }
}
