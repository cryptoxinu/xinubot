import { ConnectionError } from '../../connections/oauth.ts';
import type { ConnectionDescriptor } from '../../connections/types.ts';
import type { TextConnector } from './connector.ts';
import { APPLE_MESSAGES } from './members.ts';
import { CAN, LINE, NO_TEXTS, PROOF, REMOVE_BY, SHEET } from './words.ts';

/** Nobody signs in. What counts is the right that the owner gives Xinu Host at the Mac, and that its list can be read. */
export function textDescriptor(texts: TextConnector): ConnectionDescriptor {
  /** Throws why it cannot be read. */
  async function look(): Promise<void> {
    const { reading } = await texts.bare('apple.messages.state', {});
    if (reading === 'unknown_layout') throw new ConnectionError('bad_answer');
    if (reading !== 'ok') throw new ConnectionError('host_permission');
  }
  return {
    ...{ id: APPLE_MESSAGES, name: 'Messages', aliases: ['iMessage', 'SMS', 'Texts', 'Apple Messages'] },
    ...{ group: 'apple', accountKind: APPLE_MESSAGES, route: 'built_in', signIn: 'mac_permission' },
    ...{ note: SHEET, removeBy: REMOVE_BY, isUntried: true, can: CAN },
    // There is one Messages on this Mac, so a second connection to it is the same one.
    identity: () => Promise.resolve({ service: APPLE_MESSAGES, principal: 'this-mac', shown: LINE }),
    async proof() {
      await look();
      const { chats } = await texts.bare('apple.messages.chats', { limit: 1 });
      return { account: LINE, item: chats.length === 0 ? NO_TEXTS : PROOF };
    },
    async health() {
      try {
        await look();
        return null;
      } catch (e) {
        if (e instanceof ConnectionError) return e.reason;
        throw e;
      }
    },
    line: () => LINE,
  };
}
