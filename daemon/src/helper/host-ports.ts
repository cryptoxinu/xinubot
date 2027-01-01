import type { DeviceEnrolParams, HealthComponent, HealthResult, Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { isPaused } from '../engine/rows.ts';
import { TEXT_WORK } from '../policy/text-work.ts';
import { requiresProof } from '../policy/closed-app.ts';
import { keyIdOf } from '@xinu/proto/keys';
import { HealthReports, isPartOf } from '../engine/health.ts';
import type { HostProbe } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type {
  EnrolAsked,
  HealthParts,
  HostStatus,
  IdentityKey,
  LinkHost,
  PairingHost,
  SecretCarrier,
} from '../gateway/ports.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { SecretSource } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Logger } from '../log.ts';
import { type AwakeState, MAY_SLEEP, NOT_ASKED, STAY_AWAKE, awakeRow, awakeStep } from '../host/awake.ts';
import { letsSleep } from '../host/state.ts';
import type { PolicyHost } from '../policy/host-rules.ts';
import type { TrustChange } from '../policy/types.ts';
import type { Health } from '../works.ts';
import { alarmDevices } from './alarm-devices.ts';
import { HelperClient } from './client.ts';
import { DateList, raiseNotices } from './dates.ts';
import { houseHost } from './house-host.ts';
import { nearHost } from './near-host.ts';
import { identityFrom } from './identity.ts';
import type { HelperTransport } from './transport.ts';

declare module '../host.ts' {
  interface PortMap {
    /** L85b: whether the Mac is kept awake hangs on the hold of its battery, so it is asked anew when that has changed. */
    staysAwake: { again(): void };
  }
}

const LOCKED_RETRY_MS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How old the facts about the Mac may be that another device is shown. */
export const HOST_MS = 5 * 60 * 1000;
/** How long an offer is remembered after its end, so that a late answer is still known to be one of an offer. */
const OFFER_REST_MS = 5 * 60 * 1000;

/** The channel as the modules use it. */
export type HostClient = Pick<HelperClient, 'call' | 'handle' | 'serve' | 'close' | 'withhold'>;

/** What step 2 of a start leaves for the module: the open channel and the key that was read once. */
export interface HelperLink {
  client: HostClient;
  health: HealthResult;
  identity: IdentityKey;
}

const codeOf = (e: unknown): string | null => (e instanceof XinuError ? e.code : null);

/** Step `helper` (R-101). Before the first unlock of the Mac it waits; it never goes on without a key. */
export async function connectHelper(o: {
  transport: HelperTransport;
  clock: Clock;
  log: Logger;
}): Promise<HelperLink> {
  const client = new HelperClient(o);
  const health = await client.open();
  for (;;) {
    try {
      const { value } = await client.call('system.secret_get', { name: 'daemon.identity' });
      return { client, health, identity: identityFrom(value) };
    } catch (e) {
      if (codeOf(e) !== 'host_locked') throw e;
      o.log.info('helper.locked');
      await new Promise<void>((resolve) => o.clock.setTimer(LOCKED_RETRY_MS, resolve));
    }
  }
}

/** A no, unless nobody knows: whether something was stored is then settled by `forget`, not by calling it a no. */
function refused(host: Host, e: unknown, event: string, deviceId: string): false {
  host.log.error(event, e, { deviceId });
  if (codeOf(e) === 'outcome_unknown') throw e;
  return false;
}

/** Without an approval key the id names the signing key; the helper stores no key then. */
const enrolParams = ({ deviceId, keyId, owner, offer }: EnrolAsked): DeviceEnrolParams => ({
  ...{ deviceId, keyId: keyId ?? keyIdOf(offer.signPub), owner, offer },
});

const pairingHost = (client: HostClient, host: Host): PairingHost => ({
  async confirm({ pairingId, request, deviceId, daemonPub }) {
    // The helper works the digits out itself, so ours are not sent.
    const purpose = { kind: 'pair', pairingId, request, deviceId, daemonPub } as const;
    try {
      return (await client.call('system.local_auth', { purpose })).ok;
    } catch (e) {
      return refused(host, e, 'pairing.refused', deviceId);
    }
  },
  async cancel(pairingId) {
    await client.call('system.pairing_cancel', { pairingId });
  },
  async enrol(asked) {
    try {
      // The gateway writes the proof with the row of the key, and the trust feed passes it on from there.
      return (await client.call('system.device_enrol', enrolParams(asked))).stored;
    } catch (e) {
      return refused(host, e, 'enrol.refused', asked.deviceId);
    }
  },
  async forget(deviceId, keyIds) {
    await client.call('system.device_revoked', { deviceId, keyIds });
  },
  retire: (keyId, activates) => retire(client, keyId, activates),
});

/** Xinu Host starts `xinu-link` and tells it who may call. */
const linkHost = (client: HostClient): LinkHost => ({
  async admit(list) {
    await client.call('system.link_admit', list);
  },
  dial: (asked) => client.call('system.link_dial', enrolParams(asked)),
});

/** The old key ends in any case, also where Xinu Host does not know the one that takes its place. */
async function retire(client: HostClient, keyId: string, activates?: string): Promise<void> {
  try {
    await client.call('system.key_retired', { keyId, ...(activates === undefined ? {} : { activates }) });
  } catch (e) {
    if (activates === undefined || codeOf(e) !== 'approval_mismatch') throw e;
    await client.call('system.key_retired', { keyId });
  }
}

/** Xinu Host checked it and will not take it, however often it is said. */
const REFUSED: ReadonlySet<string | null> = new Set([
  ...['approval_mismatch', 'bad_signature', 'device_revoked', 'stale_epoch'],
]);

/** What the trust feed tells Xinu Host. A refused enrolment is an answer; without one the feed says it all again. */
const hostTrust =
  (client: HostClient, log: () => Logger) =>
  async (c: TrustChange): Promise<void> => {
    if (c.kind === 'key_retired') return retire(client, c.keyId, c.activates);
    if (c.kind === 'device_revoked') {
      await client.call('system.device_revoked', { deviceId: c.deviceId, keyIds: c.keyIds });
    } else if (c.kind === 'device_vouched') {
      await client.call('system.device_vouched', { deviceId: c.deviceId });
    } else if (c.kind === 'grant_revoked') {
      await client.call('system.grant_revoked', { grantId: c.grantId });
    } else {
      const { deviceId, keyId, owner, offer } = c;
      try {
        await client.call('system.device_enrol', { deviceId, keyId, owner, offer });
      } catch (e) {
        if (!REFUSED.has(codeOf(e))) throw e;
        log().error('trust.refused', e, { deviceId });
      }
    }
  };

/** The switches that are on and the protections of the Mac, under the names that the health window uses. */
function hostComponents(health: HealthResult | null): HealthComponent[] {
  if (health === null) return [{ component: 'host', state: 'unknown' }];
  return [
    { component: 'host', state: 'ok' },
    ...(health.volume === undefined ? [] : [{ component: 'volume', state: health.volume }]),
    ...health.namespaces
      .filter((n) => n.switchOn)
      .map((n) => ({
        component: `permission.${n.name}`,
        state: n.permission === 'not_needed' ? 'ok' : n.permission,
      })),
    ...health.posture.map((p) => ({ component: `posture.${p.check}`, state: p.state })),
  ];
}

/** A secret of `connector.` typed on another device travels as its entry; any other one is a plain text. */
function carried(name: string, value: string): Json {
  if (!name.startsWith('connector.')) return value;
  try {
    return JSON.parse(value) as Json;
  } catch {
    throw new XinuError('invalid_argument', 'a secret of a connection names its entry');
  }
}

/** The part of the daemon that talks to Xinu Host. */
export function helperModule(o: {
  link: () => HelperLink;
  shutdown: () => void;
  /** Every part of the daemon and how it is, for the health window of Xinu Host. */
  parts: () => Health[];
  /** The folder `run` of the data, where Xinu Host brings the program of the house. Without it there is no house. */
  run?: string;
  /** Its small database knows no phone, so what Xinu Host knows of them stays (R-542). */
  rescues?: boolean;
}): DaemonModule {
  let dates: DateList;
  let health: HealthResult | null = null;
  let port: number | null = null;
  let daily: { cancel(): void } | null = null;
  let next: { cancel(): void } | null = null;
  let stopped = false;
  let awake: AwakeState = NOT_ASKED;
  /** Whether the last question let the Mac sleep. */
  let maySleep = false;
  const others: (() => HealthComponent[])[] = [];
  const own: string[] = [];
  /** What any part has reported since the start. */
  const reported = new HealthReports();
  let unhear: (() => void) | null = null;
  const refresh = async (client: HostClient): Promise<HealthResult> => {
    try {
      health = await client.call('system.health', { schemaVersion: o.link().health.schemaVersion });
      return health;
    } catch (e) {
      health = null;
      throw e;
    }
  };
  /** Xinu Host lets go of the hold when the channel closes, and macOS when its time is over (L85b, rule 11). */
  const stayAwake = async (h: Host, client: HostClient): Promise<void> => {
    const askedAt = h.clock.elapsed();
    const lets = h.store.readTx(letsSleep);
    maySleep = lets;
    const answer = await client
      .call('system.keep_awake', lets ? MAY_SLEEP : STAY_AWAKE)
      .catch((e: unknown) => {
        h.log.error('helper.awake', e);
        return null;
      });
    // Asked once more meanwhile, for the other: that answer counts.
    if (lets === maySleep) awake = awakeStep(awake, askedAt, answer, lets);
  };
  return {
    name: 'helper',
    core: true,
    requires: [],
    wire(h) {
      const { client, identity } = o.link();
      health = o.link().health;
      dates = new DateList(h.log);
      dates.register('host', () => {
        if (health === null) throw new XinuError('tool_failed', 'Xinu Host did not answer');
        return health.dates;
      });
      const secretCarrier: SecretCarrier = {
        async put(name, value) {
          await client.call('system.secret_put', { name, value: carried(name, value) });
        },
        async aside(name, value, by) {
          await client.call('system.secret_put', { name, value: carried(name, value), by });
        },
      };
      const secretSource: SecretSource = {
        get: async (name) => (await client.call('system.secret_get', { name })).value,
      };
      const hostProbe: HostProbe = {
        async sample() {
          const { loadPerCore, freeDiskBytes, freeOutsideBytes, diskBytes, memory } = await refresh(client);
          if (typeof loadPerCore !== 'number') throw new XinuError('tool_failed', 'the load is not a number');
          return {
            ...{ loadPerCore, freeDiskBytes },
            ...(freeOutsideBytes === undefined ? {} : { freeOutsideBytes }),
            ...(diskBytes === undefined ? {} : { diskBytes }),
            ...(memory === undefined ? {} : { memory }),
          };
        },
      };
      const hostStatus: HostStatus = { serving: (p) => void (port = p), health: () => health };
      const healthParts: HealthParts = {
        also(rows, names = []) {
          others.push(rows);
          own.push(...names);
        },
        components() {
          const said = [
            ...others.flatMap((rows) => rows()),
            ...hostComponents(health),
            awakeRow(awake, h.clock.elapsed()),
            ...dates.read().notKnown.map((name) => ({ component: `dates.${name}`, state: 'not_known' })),
          ];
          // The row for being left alone says the same, with what to do about it.
          const isTwice = said.some((row) => row.component === 'host.os_updates');
          const isSaid = (c: string): boolean =>
            own.some((name) => isPartOf(c, name)) || said.some((row) => row.component === c);
          const once = said.filter((row) => !(isTwice && row.component === 'posture.automatic_restarts'));
          return [...once, ...reported.faults().filter((row) => !isSaid(row.component))];
        },
        dates: () => dates.read().rows,
      };
      h.provide('helper', client);
      h.provide('hostAnswers', client);
      h.provide('identity', identity);
      h.provide('pairingHost', pairingHost(client, h));
      h.provide('linkHost', linkHost(client));
      if (o.run !== undefined) {
        h.provide('houseHost', houseHost({ client, run: o.run, log: () => h.log }));
        h.provide('nearHost', nearHost({ client, run: o.run }));
      }
      h.provide(
        'hostTrust',
        hostTrust(client, () => h.log),
      );
      const policyHost: PolicyHost = {
        known: () => client.call('system.policy_known', {}),
        seen: async (rule) => (await client.call('system.policy_seen', rule)).verdict,
        closed: async (what) => (await client.call('system.policy_closed', what)).verdict,
        told: async (all) =>
          (await client.call('system.policy_told', { told: [...all] })).verdicts.map((v) => v.verdict),
      };
      h.provide('policyHost', policyHost);
      h.provide('secretCarrier', secretCarrier);
      h.provide('secretSource', secretSource);
      h.provide('hostProbe', hostProbe);
      h.provide('dates', dates);
      h.provide('hostStatus', hostStatus);
      h.provide('staysAwake', {
        again() {
          if (!stopped && h.store.readTx(letsSleep) !== maySleep) void stayAwake(h, client);
        },
      });
      h.provide('healthParts', healthParts);
      answer(h, client, {
        ...{ port: () => port, shutdown: o.shutdown, parts: o.parts },
        others: () => others.flatMap((rows) => rows()),
      });
    },
    /** This part comes before every other that reads what the owner has signed, or that reports how it is. */
    async reconcile(h) {
      unhear = h.store.onCommit((events) => reported.saw(events));
      await h.optional('hostRules')?.ask();
    },
    work(h) {
      dates.close();
      const { client } = o.link();
      // Every part has been reconciled, so what the owner does at the Mac finds the state as it is.
      client.serve();
      const alarms = alarmDevices(h, client);
      const see = async (): Promise<void> => {
        await Promise.all([
          refresh(client).catch((e: unknown) => h.log.error('helper.health', e)),
          stayAwake(h, client),
        ]);
        if (!stopped && o.rescues !== true)
          await alarms().catch((e: unknown) => h.log.error('helper.alarms', e));
      };
      const look = async (): Promise<void> => {
        await see();
        if (stopped) return;
        const raised = raiseNotices({ store: h.store, dates, now: h.clock.now() });
        if (raised > 0) h.log.info('dates.noticed', { raised });
      };
      const begin = (): void => void look().catch((e: unknown) => h.log.error('dates.failed', e));
      const again = (): void => {
        daily?.cancel();
        daily = h.clock.setTimer(DAY_MS, () => {
          again();
          begin();
        });
      };
      again();
      // Nobody waits for it: the parts after this one begin at once, however slow the Mac is.
      begin();
      // Apart from the dates: what another device sees of the Mac. Without an answer it reads "unknown".
      const follow = (): void => {
        if (stopped) return;
        next = h.clock.setTimer(HOST_MS, () => void see().then(follow));
      };
      follow();
      return Promise.resolve();
    },
    stop() {
      stopped = true;
      unhear?.();
      daily?.cancel();
      next?.cancel();
      return Promise.resolve();
    },
  };
}

/** What Xinu Host has a sentence of its own for, or judges. */
const TO_HOST: ReadonlySet<string> = new Set([
  ...['disk', 'link', 'update'],
  ...['backup', 'ledger', 'restore_test', 'restore'],
]);

/** The calls that Xinu Host makes for what the owner does at the Mac. None carries content of a thread or card. */
function answer(
  h: Host,
  client: HostClient,
  o: {
    port: () => number | null;
    shutdown: () => void;
    parts: () => Health[];
    /** What the parts say of themselves beside whether they run. */
    others: () => HealthComponent[];
  },
): void {
  const by = 'host';
  const need = <K extends 'engine' | 'pairing' | 'devices' | 'linkSwitch'>(k: K) => {
    const port = h.optional(k);
    if (port === null) throw new XinuError('unsupported', `this build has no ${k} yet`);
    return port;
  };
  client.handle('daemon.text_order', ({ orderId, bodySha256, runId, actionId }) => {
    const active =
      TEXT_WORK.open &&
      h.store.readTx((r) => {
        if (!requiresProof(r) || isPaused(r)) return false;
        const row = r
          .prepare(
            `SELECT x.body FROM text_orders x JOIN actions a ON a.id=?
        JOIN runs u ON u.id=a.run_id JOIN runs root ON root.id=u.root_id
        LEFT JOIN text_work_runs v ON v.run_id=root.id
        LEFT JOIN occurrences fire ON fire.id=root.occurrence_id AND fire.run_id=root.id
        WHERE x.id=? AND x.state='active' AND x.expires_at>? AND root.id=?
        AND a.state='dispatched' AND a.facts ->> '$.own.signedText'=1
        AND a.facts ->> '$.own.message'=x.message_id AND a.account=x.account
        AND ((x.own_id IS NULL AND x.body ->> '$.workId'=root.id)
          OR (fire.id IS NOT NULL AND v.own_id=x.own_id AND v.revision=x.revision AND v.digest=x.body ->> '$.workDigest'))`,
          )
          .get([actionId, orderId, h.clock.now(), runId]);
        return row !== undefined && sha256Hex(String(row['body'])) === bodySha256;
      });
    return { active };
  });
  client.handle('daemon.status', () => {
    const port = o.port();
    const { epoch } = h.store.head();
    const read = h.store.readTx((r) => ({
      paused: r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value'] === '1',
      atWork: Number(r.prepare("SELECT count(*) AS n FROM runs WHERE state = 'running'").get()?.['n']),
    }));
    // What waits for the owner, as `inbox.changed` says it to every client: a notice that only tells counts nowhere.
    const { counts } = h.store.inbox(null);
    const components = o.parts().map(({ module, state, reason }) => ({
      component: `module.${module}`,
      state: state === 'ready' ? 'ok' : state,
      ...(reason === undefined ? {} : { detail: reason }),
    }));
    // By the row `update` Xinu Host judges a build that it has just put in place (L86). A full disk stands in its menu.
    components.push(...o.others().filter(({ component: c }) => TO_HOST.has(c)));
    const { paused, atWork } = read;
    return { serving: port !== null, port: port ?? 0, paused, epoch, counts, atWork, components };
  });
  client.handle('daemon.pairing_begin', async ({ link }) => {
    const pairing = need('pairing');
    const begun = pairing.begin(link);
    // A code that leads nowhere is not shown.
    if (link !== undefined) await pairing.reachable(begun.pairingId);
    return begun;
  });
  client.handle('daemon.pairing_cancel', ({ pairingId }) => {
    need('pairing').cancel(pairingId);
    offers.delete(pairingId);
    return { ok: true };
  });
  // The offers that are open: `pairing_confirm` serves these and the attempts that began with a code.
  const offers = new Map<string, number>();
  client.handle('daemon.pairing_offer', ({ offer }) => {
    const opened = need('pairing').openOffer(offer);
    const now = h.clock.now();
    for (const [id, until] of offers) if (until + OFFER_REST_MS < now) offers.delete(id);
    offers.set(opened.pairingId, opened.expiresAt);
    return opened;
  });
  client.handle('daemon.pairing_answer', ({ answer }) => {
    need('pairing').answer(answer);
    return { ok: true };
  });
  client.handle('daemon.pairing_confirm', async ({ pairingId, keyId, hostTag }) => {
    const pairing = need('pairing');
    const offered = offers.has(pairingId);
    offers.delete(pairingId);
    const state = offered
      ? await pairing.confirmOffer(pairingId, hostTag ?? null)
      : await pairing.hostSaidYes(pairingId, keyId);
    return { state };
  });
  client.handle('daemon.pause', async ({ expectedBackAt }) => {
    await need('engine').pause(by, expectedBackAt);
    return { ok: true };
  });
  client.handle('daemon.resume', async () => {
    await need('engine').resume(by);
    // The same as "Resume" of an app: plugged in, it ends the hold of the battery too.
    const power = h.optional('hostPower');
    if (power !== null) {
      h.store.tx((t) => power.goOn(t));
      await h.port('pauseSwitch').after();
    }
    return { ok: true };
  });
  client.handle('daemon.link_seen', (seen) => need('linkSwitch').seen(seen));
  client.handle('daemon.link_choose', ({ choice, rev }) => need('linkSwitch').choose(choice, rev));
  client.handle('daemon.device_list', () => ({ devices: need('devices').list() }));
  client.handle('daemon.device_revoke', ({ deviceId }) => {
    need('devices').revoke(deviceId, by);
    return { ok: true };
  });
  client.handle('daemon.shutdown', () => {
    // After the answer has gone out.
    h.clock.setTimer(0, o.shutdown);
    return { ok: true };
  });
}
