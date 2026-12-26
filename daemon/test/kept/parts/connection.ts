import assert from 'node:assert/strict';
import type { ConnectionView, JsonObject } from '@xinu/proto';
import { FakeKeyService, alex, sam } from '../../support/fake-auth/profiles.ts';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';

/** The word that the made-up service takes for the key of its account. */
const WORD = 'the key of the lists';
/** The key of the account that they connect in the later build. */
const LATER_WORD = 'the key of the other lists';
const FRIEND = 'mara@example.com';

const listed = async ({ d }: World): Promise<ConnectionView[]> =>
  (await d.phone.call('GET', '/accounts'))['accounts'] as unknown as ConnectionView[];

/** Connects an account of the made-up service, whose key is this word. Gives its id. */
async function connects({ d }: World, value: string): Promise<string> {
  const { accounts } = await d.phone.change('POST', '/accounts', { service: 'lists', space: 'personal' });
  const [made] = accounts as unknown as ConnectionView[];
  const id = made?.id ?? assert.fail('nothing was made');
  await enters({ d }, id, value);
  return id;
}
async function enters({ d }: Pick<World, 'd'>, id: string, value: string): Promise<void> {
  await d.phone.change('POST', `/secrets/connector.${id}`, { entry: 'key', value });
  const said = await d.phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
  assert.equal(said['status'], 'connected', 'the account does not open with its key');
}
const keyOf = (id: string): string => `connector.${id}`;

/** They had paused the one and connected another one since: the pause holds, and the key of the other is nobody's. */
async function followsTheNewer(w: World, id: string, { later }: JsonObject): Promise<void> {
  const { d } = w;
  const all = await listed(w);
  assert.ok(!all.some((a) => a.id === later), 'an account without a row is listed');
  await until('the key that belongs to nothing is gone', () => !d.mac.secrets.has(keyOf(later as string)));
  assert.ok(d.mac.secrets.has(keyOf(id)), 'the key of the account that stays is gone');
  const [row] = d.rows('SELECT paused FROM accounts WHERE id = ?', id);
  assert.equal(row?.['paused'], 1, 'what the owner had paused works again');
  await w.sign({ kind: 'thing_setting', key: `connection.${id}.paused`, value: false });
}

/**
 * An account at a service that takes a key: it stays connected, the key is still the one that the owner entered, and whom
 * they have written to from it is no stranger.
 */
export const connection: Part = {
  ...{ name: 'connection', letter: 'b' },
  async put(w) {
    new FakeKeyService(w.web).keys.set(WORD, sam);
    const id = await connects(w, WORD);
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
  async between(w, { id }) {
    const service = new FakeKeyService(w.web);
    service.keys.set(WORD, sam).set(LATER_WORD, alex);
    const later = await connects(w, LATER_WORD);
    assert.ok(w.d.mac.secrets.has(keyOf(later)));
    await w.d.phone.change('POST', `/accounts/${id as string}/pause`);
    return { later };
  },
  /** The key was in the Keychain of the Mac that is gone, so the owner enters it again. */
  async returns(w, found, way) {
    if (way === 'set') {
      new FakeKeyService(w.web).keys.set(WORD, sam);
      const id = found['id'] as string;
      assert.equal((await listed(w)).find((a) => a.id === id)?.words, 'needs_you');
      await enters(w, id, WORD);
    }
    if (found['between'] !== undefined)
      await followsTheNewer(w, found['id'] as string, found['between'] as JsonObject);
    await connection.tries(w, found);
  },
};
