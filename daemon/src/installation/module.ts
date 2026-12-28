import type {
  CarriedRequest,
  InstallationView,
  Json,
  OwnerSigned,
  RelayAnswer,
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
import { type HostedOff, refusedInHosted } from './offered.ts';
import { NOTICE, acceptNotice } from './notice.ts';
import { acceptReady, interrupted, makeReady } from './ready.ts';
import { Relay } from './relay.ts';
import { LEAVES, acceptRetire, retireIn } from './retire.ts';
import { InstallationService } from './service.ts';
import { daemonKeyHash } from '../gateway/identity.ts';

declare module '../host.ts' {
  interface PortMap {
    /** A sealed file of the person's own copy, for the gateway, which sends it by range. */
    relayFiles: Pick<Relay, 'file'>;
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
}): DaemonModule {
  let place: InstallationService;
  let relay: Relay;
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
      h.extend('hostAnswers', (host) =>
        host.handle('daemon.installation_changed', () => {
          place.look();
          return { ok: true };
        }),
      );
      registerResumeGuard('installation', (r) => (retireIn(r) === null ? null : LEAVES));
      mountAll(h, place, relay);
    },
    async reconcile(h) {
      await place.ask();
      if (place.hosted()) o.link().client.withhold(refusedInHosted);
      if (o.rescues === true || !place.hosted()) return;
      relay.clear();
      h.store.tx((t) => interrupted(t, h.clock.now()));
    },
    work() {
      if (o.rescues !== true) place.begin();
      return Promise.resolve();
    },
    async stop() {
      place.stop();
      await place.idle();
    },
  };
}

function requireHosted(place: InstallationService): void {
  if (!place.hosted()) throw new XinuError('unsupported', 'this computer is your own');
}

/** For who hands out work of a kind that a hosted installation does without (R-250). */
export function requireOffered(h: Host, feature: HostedOff): void {
  if (h.optional('installation')?.offered(feature) === false)
    throw new XinuError('unsupported', 'this is not there on a computer of another person');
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
      acceptReady(t, signed, h.clock.now());
      place.changed(t);
      const authority = body.authority as OwnerSigned;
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
      const { choice, set } = acceptRetire(t, signed, h.clock.now());
      const body = { choice, ...(set === undefined ? {} : { set }), deviceId };
      h.port('audit').append(t, { kind: 'retire.signed', body });
      h.port('pauseSwitch').write(t, true, deviceId);
      place.changed(t);
      return ok(t);
    },
    after: () => {
      h.port('pauseSwitch').after();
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
const unsigned = (): XinuError => new XinuError('needs_approval', 'this needs a signature');
