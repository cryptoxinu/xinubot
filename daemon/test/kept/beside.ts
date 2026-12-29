import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { FakeVault } from '../support/fake-vault.ts';
import { HostMemory } from '../support/host-memory.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { bytesOf, keyOf, privateTextOf } from './keys.ts';
import type { World } from './part.ts';
import { type WorldOptions, ready, world } from './world.ts';

/** What waits for the owner waits an hour, so a kept installation is opened within it, when the nightly backup is due. */
export const OFF_MS = 40 * 60_000;
/** More than one daemon asks for between two starts: none may use a number of the one before it again. */
const NONCES = 2000;

/**
 * What stands beside the data folder: the Mac, the phone, and what a user should find. No private key is in it. Builds of
 * several releases read and write it (`way-back.ts`), so its form only ever grows.
 */
export interface Beside {
  v: 1;
  /** From this word come all keys (`keys.ts`). */
  seed: string;
  at: number;
  /** How often a daemon was started on it since it was made. */
  opened?: number;
  mac: { memory: JsonObject; vault: string; secrets: Record<string, string> };
  phone: { id: string; epoch: number; daemonPub: string; hostTag: string | null };
  found: Record<string, JsonObject>;
}

export interface Opened {
  w: World;
  found: Record<string, JsonObject>;
}

export const secretsOf = async (
  seed: string,
): Promise<{ identity: string; backup: string; fingerprint: string; forms: string }> => {
  const bundle = await deriveBundle(bytesOf(seed, 'backup'));
  return {
    identity: privateTextOf(seed, 'daemon'),
    ...{ backup: JSON.stringify(bundle), fingerprint: bundle.fingerprint },
    forms: bytesOf(seed, 'forms').toString('base64url'),
  };
};
export const phoneKeysOf = (seed: string) => ({
  sign: keyOf(seed, 'phone'),
  approve: keyOf(seed, 'phone approval'),
});
export const vaultOf = (seed: string, installation: string): FakeVault =>
  new FakeVault({ host: PairOfKeys.of(privateTextOf(seed, 'vault')), installation });

const pathOf = (folder: string): string => join(folder, 'beside.json');
export const readBeside = (folder: string): Beside =>
  JSON.parse(readFileSync(pathOf(folder), 'utf8')) as Beside;

/** Writes down what the Mac and the phone of this daemon hold now, for the next one that starts on the folder. */
export function writeBeside(
  folder: string,
  { d }: World,
  o: Pick<Beside, 'seed' | 'found' | 'opened'> & { vault: string },
): void {
  const { seed, found, opened, vault } = o;
  const ofSeed = ['daemon.identity', 'backup.key', 'errands.key'];
  const { id, epoch, daemonPub, hostTag = null } = d.phone;
  const beside: Beside = {
    ...{ v: 1, seed, at: d.host.clock.now(), ...(opened === undefined ? {} : { opened }), found },
    mac: {
      ...{ memory: d.mac.memory.kept(), vault },
      secrets: Object.fromEntries([...d.mac.secrets].filter(([name]) => !ofSeed.includes(name))),
    },
    phone: { id, epoch, daemonPub, hostTag },
  };
  writeFileSync(pathOf(folder), `${JSON.stringify(beside, null, 1)}\n`);
}

/** Starts this build on the folder of an installation, `off` after the last daemon there has ended. */
export async function openFolder(
  t: TestContext,
  folder: string,
  o: { version: string; off?: number; isPaused?: boolean } & WorldOptions,
): Promise<Opened & { leave: () => Promise<void> }> {
  const { version, off = OFF_MS, isPaused = false, ...more } = o;
  const { seed, at, opened = 0, mac, phone, found } = readBeside(folder);
  const { identity, backup, forms } = await secretsOf(seed);
  const w = await world(t, version, {
    ...{ clockOff: at + off - Date.now(), phoneKeys: phoneKeysOf(seed) },
    backup: { root: join(folder, 'disk'), key: backup },
    again: {
      root: join(folder, 'data'),
      secrets: { ...mac.secrets, 'daemon.identity': identity, 'errands.key': forms },
      mac: { memory: HostMemory.from(mac.memory), vault: vaultOf(seed, mac.vault) },
    },
    ...more,
  });
  const { d } = w;
  Object.assign(d.phone, { ...phone, hostTag: phone.hostTag ?? undefined });
  for (let i = 0; i < NONCES * (opened + 1); i += 1) d.phone.nonce();
  // What is paused begins once somebody has ended that: an update by itself, a way back by the owner.
  if (!isPaused) await ready(d);
  // After a way back the daemon counts higher than the phone knows.
  d.phone.epoch = Number((await d.mac.call('daemon.status', {})).epoch);
  await d.phone.snapshot();
  return {
    ...{ w, found },
    async leave() {
      await d.stop();
      writeBeside(folder, w, { seed, found, vault: mac.vault, opened: opened + 1 });
    },
  };
}
