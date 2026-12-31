import type {
  CarriedRequest,
  InstallationView,
  Json,
  RelayAnswer,
  RestoreStaging,
  SignedOperation,
} from '@xinu/proto';
import { registerResumeGuard } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import { beforeEachRequest } from '../gateway/mount.ts';
import type { HelperLink } from '../helper/host-ports.ts';
import type { DaemonModule, Host } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { DataDir } from '../store/datadir.ts';
import { type Tx, openOf } from '../store/index.ts';
import { openIn, placing } from './unused.ts';
import { Incoming } from './incoming.ts';
import { refusedInHosted } from './offered.ts';
import { NOTICE, acceptNotice } from './notice.ts';
import { acceptReady, interrupted, makeReady, wentBack } from './ready.ts';
import { Relay } from './relay.ts';
import { LEAVES, acceptRetire, retireIn } from './retire.ts';
import { InstallationService } from './service.ts';
import { daemonKeyHash } from '../gateway/identity.ts';

declare module '../host.ts' {
  interface PortMap {
    /** A sealed file of the person's own copy, for the gateway, which sends it by range. */
    relayFiles: Pick<Relay, 'file'>;
    /** The parts and the key of a copy that comes back, for the gateway, which reads them from the line (R-725). */
    restoreParts: Pick<Incoming, 'part' | 'checkKey' | 'tookKey'>;
  }
}

/**
 * Whose computer this runs on (L70). In the owner's own installation it answers that and does nothing else. `rescues`: only
 * the gate stands, as the parts that serve the rest are not there.
 */
export function installationModule(o: {
  dir: Pick<DataDir, 'root'>;
  link: () => HelperLink;
  rescues?: true;
  /** Free on the volume of the data. */
  free?: () => Promise<number>;
}): DaemonModule {
  let place: InstallationService;
  let relay: Relay;
  let incoming: Incoming | null = null;
  return {
    name: 'installation',
    core: true,
    requires: ['helper', 'identity', 'hostAnswers'],
    wire(h) {
      place = new InstallationService(h);
      h.provide('installation', place);
      beforeEachRequest('installation', (route, device, params) => {
        if (!place.hosted() || place.notice() === 'signed') return;
        const isOther = route === 'POST /devices/{id}/revoke' && params['id'] !== device?.id;
        if (place.beforeNotice(route) && !isOther) return;
        throw new XinuError('notice_pending', 'read and sign first who runs this computer', {
          noticeVersion: NOTICE.version,
        });
      });
      if (o.rescues === true) return;
      relay = new Relay({ backups: () => h.port('backupService'), clock: h.clock, root: o.dir.root });
      h.provide('relayFiles', { file: (name) => (requireHosted(place), relay.file(name)) });
      const back = new Incoming({
        ...{ backups: () => h.port('backupService'), store: () => h.store, helper: () => h.port('helper') },
        ...{ clock: h.clock, log: h.log, root: o.dir.root },
        ...(o.free === undefined ? {} : { free: o.free }),
        changed: () => h.store.tx((t) => place.changed(t)),
        ended(t) {
          h.port('audit').append(t, { kind: 'restore.closed', body: { why: 'untouched' } });
          place.changed(t);
        },
      });
      incoming = back;
      h.provide('restoreParts', {
        part(name, head, bytes) {
          requireHosted(place);
          return back.part(name, head, bytes);
        },
        async checkKey(value) {
          requireHosted(place);
          await back.checkKey(value);
        },
        tookKey: (t) => back.tookKey(t),
      });
      h.extend('hostAnswers', (host) =>
        host.handle('daemon.installation_changed', () => {
          place.look();
          return { ok: true };
        }),
      );
      registerResumeGuard('installation', (r) => (retireIn(r) === null ? null : LEAVES));
      mountAll(h, place, relay);
      mountIncoming(h, place, back);
    },
    async reconcile(h) {
      await place.ask();
      if (place.hosted()) o.link().client.withhold(refusedInHosted);
      if (o.rescues === true || !place.hosted()) return;
      relay.clear();
      h.store.tx((t) => {
        interrupted(t, h.clock.now());
        wentBack(t, place.record()?.back, h.clock.now());
        incoming?.reconcile(t);
      });
    },
    async work() {
      if (o.rescues === true) return;
      place.begin();
      if (place.hosted()) await incoming?.work();
    },
    async stop() {
      place.stop();
      await incoming?.stop();
      await place.idle();
    },
  };
}

function requireHosted(place: InstallationService): void {
  if (!place.hosted()) throw new XinuError('unsupported', 'this computer is your own');
}

function mountAll(h: Host, place: InstallationService, relay: Relay): void {
  const view = (t: Tx): InstallationView => place.view(t);
  const ok = (t: Tx): { status: number; response: InstallationView } => ({ status: 200, response: view(t) });
  const present = (t: Tx): Json => view(t) as unknown as Json;
  const hash = (): string => daemonKeyHash(h.port('identity'));

  mount<RouteInput, InstallationView>('GET /installation', { handle: ok });

  mount<RouteInput<SignedOperation>, InstallationView>('POST /installation/notice', {
    handle(t, _q, { signed, deviceId }) {
      if (signed?.kind !== 'hosted_notice') throw unsigned();
      acceptNotice(t, signed, { record: place.record(), daemonKeyHash: hash() }, h.clock.now());
      const { version, textDigest } = signed;
      h.port('audit').append(t, { kind: 'notice.signed', body: { version, textDigest, deviceId } });
      place.changed(t);
      return ok(t);
    },
    after: () => place.look(),
    present,
  });

  mount<RouteInput<SignedOperation>, InstallationView>('POST /installation/ready', {
    handle(t, { body }, { signed }) {
      requireHosted(place);
      if (signed?.kind !== 'release') throw unsigned();
      if (retireIn(t) !== null) throw new XinuError('conflict', LEAVES.text, { reason: LEAVES.reason });
      h.port('updates').forOperator(t, signed);
      acceptReady(t, signed, h.clock.now());
      place.changed(t);
      const { authority } = body;
      // It takes minutes, so nobody waits for it: the event says how it went.
      openOf(t).afterCommit.push(() => place.also(makeReady(h, signed, authority, () => place.settled())));
      return ok(t);
    },
    present,
  });

  mount<RouteInput<SignedOperation>, InstallationView>('POST /installation/retire', {
    handle(t, _q, { signed, deviceId }) {
      requireHosted(place);
      if (signed?.kind !== 'retire') throw unsigned();
      if (openIn(t)?.isPlacing === true) throw placing();
      const { choice, set } = acceptRetire(t, signed, h.clock.now());
      const body = { choice, ...(set === undefined ? {} : { set }), deviceId };
      h.port('audit').append(t, { kind: 'retire.signed', body });
      h.port('pauseSwitch').write(t, true, deviceId);
      place.changed(t);
      return ok(t);
    },
    after: async () => {
      await h.port('pauseSwitch').after();
      place.look();
    },
    present,
  });

  mount<RouteInput, RelayAnswer>('GET /backup/relay', {
    prepare() {
      requireHosted(place);
      return relay.list();
    },
    handle: (_t, _q, _c, listed) => ({ status: 200, response: listed as RelayAnswer }),
  });
  mount<RouteInput<CarriedRequest>, InstallationView>('POST /backup/relay/carried', {
    handle(t, { body }) {
      requireHosted(place);
      relay.accept(t, body);
      place.changed(t);
      return ok(t);
    },
    after: () => place.look(),
    present,
  });
}

/** The person's own copy comes back (R-725). */
function mountIncoming(h: Host, place: InstallationService, back: Incoming): void {
  const now = (): Promise<RestoreStaging> => {
    requireHosted(place);
    return back.state();
  };

  mount<RouteInput, RestoreStaging>('GET /restore/staging', {
    prepare: now,
    handle: (_t, _q, _c, state) => ({ status: 200, response: state as RestoreStaging }),
  });

  mount<RouteInput<SignedOperation>, RestoreStaging>('POST /restore/staging', {
    handle(t, _q, { signed, deviceId }) {
      requireHosted(place);
      if (signed?.kind !== 'restore') throw unsigned();
      if (retireIn(t) !== null) throw new XinuError('conflict', LEAVES.text, { reason: LEAVES.reason });
      back.open(t, signed);
      const { set, fingerprint } = signed;
      h.port('audit').append(t, { kind: 'restore.opened', body: { set, deviceId } });
      place.changed(t);
      // The device asks next what is wanted.
      return {
        status: 200,
        response: { state: 'open', set, fingerprint, wanted: [], left: 0, leftBytes: 0, lost: 0 },
      };
    },
  });

  mount<RouteInput<SignedOperation>, RestoreStaging>('POST /restore/staging/place', {
    prepare: now,
    handle(t, { body }, { signed, deviceId }, state) {
      if (signed?.kind !== 'restore') throw unsigned();
      if (retireIn(t) !== null) throw new XinuError('conflict', LEAVES.text, { reason: LEAVES.reason });
      back.place(t, signed, state as RestoreStaging);
      const { set, fingerprint, without } = signed;
      h.port('audit').append(t, { kind: 'restore.signed', body: { set, without, deviceId } });
      place.changed(t);
      const { authority } = body;
      openOf(t).afterCommit.push(() => place.also(back.begin(authority, signed)));
      return {
        status: 200,
        response: { state: 'placing', set, fingerprint, wanted: [], left: 0, leftBytes: 0, lost: 0 },
      };
    },
  });

  mount<RouteInput, RestoreStaging>('POST /restore/staging/close', {
    handle(t, _q, { deviceId }) {
      requireHosted(place);
      if (back.closed(t)) {
        h.port('audit').append(t, { kind: 'restore.closed', body: { deviceId } });
        place.changed(t);
        openOf(t).afterCommit.push(() => back.forget());
      }
      return { status: 200, response: { state: 'none', wanted: [], left: 0, leftBytes: 0, lost: 0 } };
    },
  });
}
const unsigned = (): XinuError => new XinuError('needs_approval', 'this needs a signature');
