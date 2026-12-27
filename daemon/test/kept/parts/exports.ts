import assert from 'node:assert/strict';
import { bech32 } from '@scure/base';
import type { ExportPreview } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { askExport, madeExport } from '../../support/phone-export.ts';
import type { Part } from '../part.ts';

// The row keeps the public recipient. Use the X25519 base point only for this unopened test export.
const FAKE_RECIPIENT = bech32.encodeFromBytes('age', Uint8Array.of(9, ...new Uint8Array(31)));

/** The record of a saved export stays for a later purge. Neither the file nor a private key is kept here. */
export const savedExport: Part = {
  ...{ name: 'exports', letter: 'b' },
  async put({ d: { phone } }) {
    const space = 'personal';
    const look = (await phone.call('GET', `/exports/preview?space=${space}`)) as unknown as ExportPreview;
    const id = await askExport(phone, space, FAKE_RECIPIENT, look.recovery);
    const ready = await madeExport(phone, id);
    assert.equal(ready.state, 'ready', ready.why);
    const file = await phone.raw('GET', `/exports/${id}/file`);
    const sha256 = sha256Hex(file.bytes);
    assert.deepEqual([file.status, file.signed, sha256], [200, true, ready.sha256]);
    await phone.change('POST', `/exports/${id}/saved`, { sha256 });
    // A stop arriving after the save cannot take back the owner's copy.
    const { state } = await phone.change('DELETE', `/exports/${id}`);
    assert.equal(state, 'saved');
    return { id, sha256 };
  },
  async tries({ d }, { id, sha256 }) {
    const saved = await d.phone.call('GET', `/exports/${id as string}`);
    assert.deepEqual([saved['state'], saved['sha256']], ['saved', sha256]);
  },
  returns({ d }, { id, sha256 }) {
    // A new device may not ask for an earlier device's export.
    const [row] = d.rows('SELECT state, sha256 FROM exports WHERE id = ?', id as string);
    assert.deepEqual([row?.['state'], row?.['sha256']], ['saved', sha256]);
    return Promise.resolve();
  },
};
