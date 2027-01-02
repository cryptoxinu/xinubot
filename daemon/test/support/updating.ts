import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, ReleaseEntry, UpdateSeen, UpdateStatus } from '@xinu/proto';
import { until } from './model-lab.ts';
import type { Turn } from './scripted-provider/script.ts';
import { REPOSITORY, Shelf } from './update-lab.ts';
import { provesWith } from './update-proof.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export interface Updating {
  d: WholeDaemon;
  shelf: Shelf;
  entry: ReleaseEntry;
  /** What Xinu Host was asked, in the order of it, with what the store said at that moment. */
  asked: string[];
  seen: UpdateSeen;
  /** Set: Xinu Host checks the build until this is called. */
  /** `lays`: what is in the folder of the daemon in the app that it lays for a try-out. */
  check: { hold: Promise<void> | null; refuses?: string; lays?: (program: string) => Promise<void> };
  disk: { free: number };
  /** The end of the night in the last order. `isOld`: Xinu Host is of a version that does not know it. */
  order: { until?: number; isOld?: boolean };
  /** `more`: what else the owner signs, such as `tonight`. */
  sign(on?: WholeDaemon, more?: JsonObject): Promise<JsonObject>;
  status(): Promise<UpdateStatus>;
  state(): string | undefined;
  /** Until the daemon has said "install": what comes then is the work of Xinu Host. */
  asksToInstall(): Promise<void>;
  /** Xinu Host has put the new build in its place, and starts it. */
  asNew(state?: 'good' | 'watching'): Promise<WholeDaemon>;
  /** The same build starts again, and what begins before its part for updates needs until `turn`. `clockOff`: how far its
   * clock is ahead by then. */
  asBefore(turn: Promise<void>, clockOff?: number): Promise<WholeDaemon>;
}

/** A daemon with a model, and a release that it was offered. */
export async function updating(
  t: TestContext,
  turns: Turn[],
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<Updating> {
  const shelf = await Shelf.open(t);
  const asked: string[] = [];
  const seen: UpdateSeen = { state: 'none', updater: true, repository: REPOSITORY };
  const check: Updating['check'] = { hold: null };
  const disk = { free: 1000 ** 4 };
  const order: Updating['order'] = {};
  const paused = (): string => String(runs.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value']);
  const update = {
    ...{ version: '1.0.0', proves: provesWith(shelf.pub), free: () => Promise.resolve(disk.free) },
    fixtures: {
      'system.update.state': () => ({ ...seen }),
      'system.update.order'(params: Json) {
        const { release, until } = params as unknown as { release: ReleaseEntry; until?: number };
        asked.push(`order, ${shelf.images()} fetched`);
        // Its schema takes no field that it does not know.
        if (order.isOld === true && until !== undefined) return { error: 'invalid_argument', details: {} };
        delete order.until;
        if (until !== undefined) order.until = until;
        seen.ordered = release.sha256;
        return { ok: true };
      },
      async 'system.update.verify'() {
        await check.hold;
        asked.push('verify');
        return { ok: true };
      },
      /** Lays the app of a release that is only tried, once its image is right. */
      async 'system.update.lay'(params: Json) {
        const { version, sha256 } = (params as unknown as { release: ReleaseEntry }).release;
        const folder = join(runs.root, 'try', 'build');
        const digest = createHash('sha256')
          .update(readFileSync(join(folder, sha256)))
          .digest('hex');
        asked.push(`lay ${version}`);
        await check.hold;
        if (check.refuses !== undefined || digest !== sha256)
          return { error: 'bad_signature', details: { reason: check.refuses ?? 'wrong_digest' } };
        const daemon = join(folder, 'staged.app', 'Contents', 'Resources', 'daemon');
        mkdirSync(daemon, { recursive: true });
        await check.lays?.(daemon);
        return { ok: true };
      },
      'system.update.install'() {
        delete seen.ordered;
        if (runs.host.clock.now() >= (order.until ?? Infinity)) {
          asked.push('too late');
          return { error: 'conflict', details: { reason: 'no_quiet' } };
        }
        asked.push(`install, paused ${paused()}`);
        return { ok: true };
      },
      'system.update.forget'() {
        delete seen.ordered;
        return { ok: true };
      },
      'system.update.back'() {
        asked.push('back');
        return { ok: true };
      },
    },
  } as const;
  const web = { net: shelf.web.net, ca: shelf.web.ca };
  const d = await wholeDaemon(t, turns, { ...o, web, update });
  shelf.enable(d.root);
  let runs = d;
  const { entry } = shelf.put('1.1.0');
  const status = async (): Promise<UpdateStatus> =>
    (await d.phone.call('GET', '/update')) as unknown as UpdateStatus;
  const state = (): string | undefined =>
    d.rows("SELECT json_extract(value, '$.state') AS s FROM meta WHERE key = 'update_state'")[0]?.['s'] as
      string | undefined;
  const again = async (
    version: string,
    more: Parameters<typeof wholeDaemon>[2] = {},
  ): Promise<WholeDaemon> => {
    await d.stop();
    // The model has already played the first requests, including a tool call awaiting approval.
    const script = runs.script.script.turns;
    const remaining = script.slice(script.length - runs.script.left);
    runs = await wholeDaemon(t, remaining, {
      ...{ ...o, ...more, web, update: { ...update, version } },
      // The same Mac, with the test provider now listening at the restarted fixture's port.
      again: { root: d.root, mac: d.mac, secrets: Object.fromEntries(d.mac.secrets) },
    });
    return runs;
  };
  await status();
  await until('the offer', () => d.rows("SELECT 1 FROM meta WHERE key = 'update_offer'").length === 1);
  return {
    ...{ d, shelf, entry, asked, seen, check, disk, order, status, state },
    sign(on = d, more = {}) {
      const { version, commit, sha256: digest } = entry;
      const body = { kind: 'release', version, commit, digest, ...more } as const;
      return on.phone.change('POST', '/update/start', {
        authority: on.phone.own(body) as unknown as JsonObject,
      });
    },
    asksToInstall: () => until('install', () => asked.some((a) => a.startsWith('install'))),
    async asNew(state = 'good') {
      await d.stop();
      Object.assign(seen, { state, from: '1.0.0', to: '1.1.0', previous: '1.0.0' });
      return again('1.1.0');
    },
    asBefore: (turn, clockOff) =>
      again('1.0.0', {
        ...(clockOff === undefined ? {} : { clockOff }),
        swap: (m) => (m.name !== 'ledger' ? m : { ...m, work: (h, w) => turn.then(() => m.work?.(h, w)) }),
      }),
  };
}
export const metaOf = (d: WholeDaemon, key: string): unknown =>
  d.rows('SELECT value FROM meta WHERE key = ?', key)[0]?.['value'];
export const isGood = (d: WholeDaemon): Promise<void> =>
  until('good', () => String(metaOf(d, 'update_state')).includes('"good"'));

/** The phone of the first daemon goes on with this one. */
export function takesPhone(n: WholeDaemon, d: WholeDaemon): void {
  const { sign, approve, id, epoch, daemonPub } = d.phone;
  Object.assign(n.phone, { sign, approve, id, epoch, daemonPub });
  // The chance of the test begins anew with each daemon, and this one knows what the phone has signed with before.
  for (let i = 0; i < 200; i += 1) n.phone.nonce();
}

/** The same private feed for an operator-managed host without a local placer. */
export async function hostedOffer(t: TestContext) {
  const shelf = await Shelf.open(t);
  const { entry, image } = shelf.put('9.9.9');
  const { version, commit, sha256: digest } = entry;
  const options = {
    web: { net: shelf.web.net, ca: shelf.web.ca },
    update: {
      version: '0.0.0',
      proves: provesWith(shelf.pub),
      fixtures: {
        'system.update.state': { state: 'none', updater: false, repository: REPOSITORY },
      },
    },
  };
  return {
    options,
    shelf,
    restoreProof: () => shelf.lay(entry, image),
    release: { kind: 'release' as const, version, commit, digest },
    offer: async (d: WholeDaemon) => {
      shelf.enable(d.root);
      await d.host.port('updates').look(true);
    },
  };
}
