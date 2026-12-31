import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { Intake } from '../vault/intake.ts';
import { writeItems } from '../vault/items.ts';
import { vaultChanged } from '../vault/visibility.ts';

export interface NewLogin {
  space: string;
  /** The talk in which the owner has ordered the account. */
  threadId: string;
  /** Of the site. */
  origin: string;
  user?: string;
  password: string;
}

/** The logins of accounts that a bot makes on the owner's order. */
export class NewLogins {
  readonly #h: () => Host;
  readonly #intake: Intake;

  constructor(o: { host: () => Host; intake: Intake }) {
    this.#h = o.host;
    this.#intake = o.intake;
  }

  /**
   * Keeps it as an item of its own, so that a login of this site which is there already stays as it is. Without the vault it
   * throws, and nothing is kept.
   */
  async keep({ space, threadId, origin, user, password }: NewLogin): Promise<void> {
    const { clock, store } = this.#h();
    const taken = await this.#intake.takeTyped(
      { space, thread: threadId, op: idMaker(clock)('crd') },
      {
        ...{ kind: 'login', title: '', site: origin },
        fields: [
          ...(user === undefined ? [] : [{ name: 'user', value: user }]),
          { name: 'password', value: password },
        ],
      },
      { isNew: true },
    );
    try {
      store.tx((t) => {
        const { items, stamp } = taken;
        const audit = this.#h().port('audit');
        const [chip] = writeItems(t, { space, items, stamp, threadId, clock, audit });
        const version = items[0]?.version;
        if (chip === undefined || version === undefined) throw new Error('the vault has kept nothing');
        vaultChanged(t, chip, version);
      });
    } catch (e) {
      await this.#intake.undo(taken);
      throw e;
    }
  }
}
