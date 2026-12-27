import assert from 'node:assert/strict';
import type { ConnectionView, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { WholeDaemon } from './whole-daemon.ts';

/**
 * What the owner does in the app with a connector, over HTTP and with the key of the phone. `epoch`: that of the
 * installation, for a daemon in a process of its own, whose database nobody else reads.
 */
export function ownerOf(d: WholeDaemon, epoch?: number) {
  const { phone } = d;
  const sign = async (body: JsonObject): Promise<void> => {
    const key = phone.approve ?? assert.fail('this phone cannot approve');
    const said = canonicalJson({
      ...{ v: 1, expiresAt: d.host.clock.now() + 60_000, deviceId: phone.id, nonce: phone.nonce() },
      ...{ epoch: epoch ?? epochOf(d), ...body },
    });
    const authority = { body: said, keyId: key.keyId, signature: key.sign(said) };
    await phone.change('POST', '/policy/confirm', { authority });
  };
  type Sheet = { pendingId: string; diff: string; items: JsonObject[] };
  const policy = async () =>
    (await phone.call('GET', '/policy')) as unknown as { pending: Sheet[]; policyVersion: number };
  const x = {
    async view(id: string): Promise<ConnectionView> {
      const { accounts } = (await phone.call('GET', '/accounts')) as unknown as {
        accounts: ConnectionView[];
      };
      return accounts.find((a) => a.id === id) ?? assert.fail('the list has no such account');
    },
    async accounts(): Promise<ConnectionView[]> {
      return ((await phone.call('GET', '/accounts')) as unknown as { accounts: ConnectionView[] }).accounts;
    },
    async add(definition: JsonObject, more: JsonObject = {}): Promise<ConnectionView> {
      const body = { service: 'mcp.address', space: 'personal', definition, ...more };
      const said = (await phone.change('POST', '/accounts', body)) as unknown as {
        accounts: ConnectionView[];
      };
      return said.accounts[0] ?? assert.fail('nothing was made');
    },
    /** The sheet that waits for this account, once it does. */
    async sheet(id: string): Promise<Sheet> {
      for (let i = 0; i < 600; i += 1) {
        const { pendingId } = await x.view(id);
        const found = (await policy()).pending.find((p) => p.pendingId === pendingId);
        if (found !== undefined) return found;
        await new Promise((r) => setTimeout(r, 25));
      }
      return assert.fail(`no sheet came: ${JSON.stringify(await x.view(id))}`);
    },
    async sign(id: string, change?: (i: JsonObject) => JsonObject): Promise<Sheet> {
      const { policyVersion } = await policy();
      let sheet = await x.sheet(id);
      if (change !== undefined)
        sheet = (await phone.change('POST', '/policy/pending', {
          items: sheet.items.map(change),
        })) as unknown as Sheet;
      const { pendingId, diff } = sheet;
      await sign({ kind: 'policy', pendingId, diffDigest: sha256Hex(diff), policyVersion });
      return sheet;
    },
    async resume(id: string): Promise<void> {
      const item = { kind: 'thing_setting', key: `connection.${id}.paused`, value: false };
      const said = (await phone.change('POST', '/policy/pending', { items: [item] })) as unknown as Sheet & {
        policyVersion: number;
      };
      const { pendingId, diff, policyVersion } = said;
      await sign({ kind: 'policy', pendingId, diffDigest: sha256Hex(diff), policyVersion });
    },
    /** Names a folder of the Mac and signs what bots may do in it. */
    async folder(path: string, access: 'read' | 'write'): Promise<string> {
      const item = { kind: 'folder', path, access, space: 'personal', label: `Papers ${access}` };
      const said = await phone.change('POST', '/policy/pending', { items: [item] });
      const [row] = d.rows(
        "SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?",
        said['pendingId'] as string,
      );
      const folderId = String(row?.['id']);
      await sign({ kind: 'folder', folderId, path, access, space: 'personal' });
      return folderId;
    },
    post: (path: string, body: JsonObject = {}) => phone.change('POST', path, body),
    remove: (id: string) => phone.change('DELETE', `/accounts/${id}`),
  };
  return x;
}
export const epochOf = (d: WholeDaemon): number =>
  Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0);
