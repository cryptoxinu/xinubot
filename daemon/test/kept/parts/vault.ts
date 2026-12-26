import assert from 'node:assert/strict';
import type { VaultEnvelope, VaultWrap } from '@xinu/proto';
import type { Part } from '../part.ts';

const VALUE = 'marmaladejar7';

/** A password in a message goes to the vault, and only Xinu Host can open what is kept of it. */
export const vault: Part = {
  ...{ name: 'vault', letter: 'b' },
  async put(w) {
    await w.ask(await w.thread(), `the wifi at the cabin is on, password ${VALUE}`);
    assert.equal(w.d.rows('SELECT 1 FROM vault_versions').length, 1, 'nothing went to the vault');
    return {};
  },
  tries({ d }) {
    const [row] = d.rows('SELECT * FROM vault_versions');
    const read = <T>(name: string): T => JSON.parse(String(row?.[name])) as T;
    const fields = d.mac.vault.read(read<VaultEnvelope>('envelope'), read<VaultWrap>('host_wrap'));
    assert.ok(Object.values(fields).includes(VALUE), 'the vault opens and holds something else');
    assert.equal(d.rows("SELECT 1 FROM messages WHERE blocks LIKE '%' || ? || '%'", VALUE).length, 0);
    return Promise.resolve();
  },
};
