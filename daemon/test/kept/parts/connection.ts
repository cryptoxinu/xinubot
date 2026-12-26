import assert from 'node:assert/strict';
import type { ConnectionView } from '@xinu/proto';
import { FakeKeyService, sam } from '../../support/fake-auth/profiles.ts';
import type { Part, World } from '../part.ts';

/** The word that the made-up service takes for the key of its account. */
const WORD = 'the key of the lists';
const FRIEND = 'mara@example.com';

const listed = async ({ d }: World): Promise<ConnectionView[]> =>
  (await d.phone.call('GET', '/accounts'))['accounts'] as unknown as ConnectionView[];

/**
 * An account at a service that takes a key: it stays connected, the key is still the one that the owner entered, and whom
 * they have written to from it is no stranger.
 */
export const connection: Part = {
  ...{ name: 'connection', letter: 'b' },
  async put(w) {
    const { phone } = w.d;
    new FakeKeyService(w.web).keys.set(WORD, sam);
    const { accounts } = await phone.change('POST', '/accounts', { service: 'lists', space: 'personal' });
    const [made] = accounts as unknown as ConnectionView[];
    const id = made?.id ?? assert.fail('nothing was made');
    await phone.change('POST', `/secrets/connector.${id}`, { entry: 'key', value: WORD });
    const said = await phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
    assert.equal(said['status'], 'connected');
    // No tool that ships writes to anybody yet, so this is what the first one will do.
    w.d.host.store.tx((t) => {
      w.d.host.port('correspondents').confirm(t, id, FRIEND);
    });
    return { id };
  },
  async tries(w, { id }) {
    new FakeKeyService(w.web).keys.set(WORD, sam);
    const its = (await listed(w)).find((a) => a.id === id);
    assert.deepEqual([its?.words, its?.label], ['working', sam.email], 'the account is not connected');
    const [row] = w.d.rows('SELECT binding FROM accounts WHERE id = ?', id as string);
    const isKnown = w.d.host.port('correspondents').known(id as string, Number(row?.['binding']), FRIEND);
    assert.ok(isKnown, 'whom the owner has written to is a stranger again');
    const said = await w.d.phone.change('POST', `/accounts/${id as string}/reauth`, { mode: 'check' });
    assert.equal(said['status'], 'connected', 'the service does not know the key any more');
  },
  /** The key was in the Keychain of the Mac that is gone, so the owner enters it again. */
  async returns(w, found, way) {
    if (way === 'set') {
      new FakeKeyService(w.web).keys.set(WORD, sam);
      const id = found['id'] as string;
      assert.equal((await listed(w)).find((a) => a.id === id)?.words, 'needs_you');
      await w.d.phone.change('POST', `/secrets/connector.${id}`, { entry: 'key', value: WORD });
      const said = await w.d.phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
      assert.equal(said['status'], 'connected', 'the account does not come back with its key');
    }
    await connection.tries(w, found);
  },
};
