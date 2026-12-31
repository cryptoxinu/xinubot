import assert from 'node:assert/strict';
import type { HelperParams, HelperResults, Json } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { FixtureMap } from './fake-helper.ts';
import type { WholeDaemon } from './whole-daemon.ts';

export const SENTENCE = 'You run one copy of macOS on a Mac that you own.';

/** Xinu Host with `xinu-vm`, as far as its answers go. */
export class VmHost {
  readonly orders: string[] = [];
  starts: HelperParams['vm.start'][] = [];
  wakes: HelperParams['vm.wake'][] = [];
  run: (Pick<HelperResults['vm.status'], 'stage' | 'resting' | 'inside'> & { attempt: number }) | null = null;
  /** How far one that starts is at once. */
  first: HelperResults['vm.status']['stage'] = 'started';
  about: Partial<HelperResults['vm.precheck']> = { guestSpace: 'work', guestOs: '27.0' };

  readonly fixtures: FixtureMap = {
    'vm.precheck': () =>
      ({
        ...{ role: 'operator', memoryMb: 48 * 1024, place: 'open', startDiskFree: 200e9 },
        ...{ volume: { used: 27e9, free: 37e9 }, liveHeld: 27e9, copies: ['setup'] },
        ...{ hostOs: '27.0', imageOs: '27.0', shares: [] },
        ...(this.about.guestOs === undefined ? {} : { guestFits: true }),
        ...(this.run === null ? {} : { attempt: this.run.attempt }),
        ...this.about,
      }) as unknown as Json,
    'vm.status': () =>
      (this.run === null ? { stage: 'off' } : { ...this.run, volumeFree: 30e9 }) as unknown as Json,
    'vm.start': (p) => {
      const asked = p as unknown as HelperParams['vm.start'];
      this.starts.push(asked);
      this.run = { attempt: asked.attempt, stage: this.first };
      return this.#order('start');
    },
    'vm.stop': () => {
      this.run = null;
      return this.#order('stop');
    },
    'vm.rest': () => {
      if (this.run !== null) this.run.resting = true;
      return this.#order('rest');
    },
    'vm.wake': (p) => {
      this.wakes.push(p as unknown as HelperParams['vm.wake']);
      if (this.run !== null) this.run = { attempt: this.run.attempt, stage: 'ready' };
      return this.#order('wake');
    },
    'vm.pause': () => {
      this.run = null;
      return this.#order('pause');
    },
  };

  #order(name: string): Json {
    this.orders.push(name);
    return { ok: true };
  }
}

/** The owner changes a setting on the phone, reads it and signs. */
export async function set(d: WholeDaemon, key: string, value: Json): Promise<string> {
  const asked = await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key, value }],
  });
  await sign(d, asked as unknown as Pending);
  return asked['diff'] as string;
}
export interface Pending {
  pendingId: string;
  diffDigest: string;
  policyVersion: number;
}
export async function sign(d: WholeDaemon, { pendingId, diffDigest, policyVersion }: Pending): Promise<void> {
  const by = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'policy', pendingId, diffDigest, policyVersion },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: by.keyId, signature: by.sign(body) },
  });
}
/** The owner has signed that the bots of this space may have a Mac of their own. */
export async function allowed(d: WholeDaemon, space: 'work' | 'personal' = 'work'): Promise<void> {
  await set(d, 'mac:licence_confirmed', { at: 1, text: SENTENCE });
  assert.match(await set(d, `mac:${space}:enabled`, true), /own Mac for (?:Work|Personal) is switched on/);
}
