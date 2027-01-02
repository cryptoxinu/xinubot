import type { RouteId } from '@xinu/proto';
import { CLOCK_WRONG } from '../engine/wrong-clock.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { LinkSetting } from '../link/choice.ts';
import { Mutations } from '../routes.ts';
import { Intake, type IntakeOptions } from '../vault/intake.ts';
import { OwnerWords } from './accept.ts';
import { Devices } from './devices.ts';
import { FileIntake } from './file-intake.ts';
import { forgetUploads } from './files.ts';
import { HostCalls } from './host-calls.ts';
import { keepsFiles } from './keeps-files.ts';
import { LateWords } from './late-words.ts';
import { NewLogins } from './new-logins.ts';
import { Admission, AdmissionFeed } from './link.ts';
import { ENROLLED, Newcomers } from './newcomers.ts';
import { Offered } from './offered.ts';
import { Offers } from './offers.ts';
import { Owners } from './owners.ts';
import { OwnerSignedBodies } from './owner-signed.ts';
import { Pairing } from './pairing.ts';
import { onNoticeAction } from './mount.ts';
import { clockConfirmed } from './owner-act.ts';
import type { Parts, Serving } from './parts.ts';
import { type Listener, acknowledged } from './ports.ts';
import { LiveMeetings } from './meetings.ts';
import { MacNotes } from './notes.ts';
import { MacFileLine } from './mac-files.ts';
import { PlacePermission } from './place-permission.ts';
import { PhonePlace } from './place.ts';
import { PresenceBook } from './presence.ts';
import { mountBlobs } from './routes/blobs.ts';
import { mountCards } from './routes/cards.ts';
import { mountDevices } from './routes/devices.ts';
import { mountLibrary } from './routes/library.ts';
import { mountLink } from './routes/link.ts';
import { mountLinks } from './routes/links.ts';
import { mountMeetingAnswers } from './routes/meetings.ts';
import { mountNotes } from './routes/notes.ts';
import { mountPlace } from './routes/place.ts';
import { mountReads } from './routes/read.ts';
import { mountSystem } from './routes/system.ts';
import { mountTalk } from './routes/talk.ts';
import { mountVault } from './routes/vault.ts';
import { mountVaultItems } from './routes/vault-items.ts';
import { GatewayServer } from './server.ts';
import { fewApprovers } from './setup.ts';
import { Streams } from './stream.ts';
import { mountShelf, registerWaking } from './shelf.ts';
import { Sync } from './sync.ts';
import { mountTalkFile } from './talk-file.ts';

/** The one way into the daemon from outside: devices, their requests and their streams. */
export function gatewayModule(o: {
  listener: Listener;
  release: boolean;
  /** The routes that answer now, and what every other one says. */
  only?: { routes: ReadonlySet<RouteId>; why: () => Error };
  recognise?: IntakeOptions['recognise'];
}): DaemonModule {
  let host: Host;
  let startedAt = 0;
  let calls: HostCalls;
  let pairing: Pairing;
  let devices: Devices;
  let newcomers: Newcomers;
  let offers: Offers;
  let offered: Offered;
  let admission: Admission;
  let feed: AdmissionFeed;
  let parts: Parts;
  let serving: Serving | null = null;
  let late: LateWords;
  let place: PhonePlace;
  let notes: MacNotes;
  let meetings: LiveMeetings;
  let macFiles: MacFileLine;
  let server: GatewayServer | null = null;
  const h = (): Host => host;

  const linkFault = (): string | null => o.listener.fault ?? null;

  /** Who watches the listener cannot keep it from opening or closing. */
  function tellStatus(port: number | null): void {
    try {
      host.optional('hostStatus')?.serving(port);
    } catch (e) {
      host.log.error('gateway.status', e);
    }
  }

  async function listen(): Promise<() => Promise<void>> {
    const mutations = new Mutations({
      ...{ store: host.store, clock: host.clock },
      need: (m) => host.need(m),
    });
    const closeSync = parts.sync.open();
    const closeLate = host.store.onCommit((events) => late.saw(events));
    const closeNewcomers = newcomers.open();
    const closeOffered = offered.open();
    host.store.tx((t) => forgetUploads(t, host.clock.now()));
    const streams = new Streams({
      ...{ host, devices, presence: parts.presence },
      came: (deviceId) => meetings.came(deviceId),
      left: (deviceId) => {
        notes.left(deviceId);
        meetings.left(deviceId);
        macFiles.left(deviceId, () => parts.presence.connected(deviceId));
      },
    });
    serving = { ...parts, mutations, streams };
    const made = new GatewayServer({ parts: serving, listener: o.listener, startedAt });
    server = made;
    const stop = async (): Promise<void> => {
      try {
        tellStatus(null);
        pairing.close();
        offered.close();
      } finally {
        await made.stop().finally(() => {
          unwatch();
          streams.close();
          place.close();
          notes.close();
          meetings.close();
          macFiles.close();
          closeSync();
          closeLate();
          parts.intake.holding.stop();
          late.stop();
          closeNewcomers();
          closeOffered();
        });
      }
    };
    const unwatch = admission.open();
    await made.listen();
    o.listener.watch?.(() => feed.send());
    try {
      // Now that something answers behind the link, whoever starts it learns who may call.
      feed.send();
      tellStatus(o.listener.port);
      devices.watchLate();
      devices.sendHostCalls();
      // The reader takes its time, and nothing waits for it. In the copy of a daemon that waits nothing is taken away, as
      // the line of it in the ledger would end the way back from an update.
      if (o.only === undefined) late.resume().catch((e: unknown) => host.log.error('vault.late', e));
    } catch (e) {
      await stop();
      throw e;
    }
    return stop;
  }

  return {
    name: 'gateway',
    core: true,
    requires: ['identity', 'engine', 'pauseSwitch', 'audit'],
    wire(given) {
      host = given;
      startedAt = host.clock.now();
      const newId = idMaker(host.clock);
      const newDeviceId = (): string => newId('dev');
      const ownerSigned = new OwnerSignedBodies({
        clock: host.clock,
        hostApproval: () => host.optional('hostApproval'),
      });
      const presence: PresenceBook = new PresenceBook({
        clock: () => host.clock,
        canApprove: (id) =>
          host.store.readTx((r) => {
            const d = devices.find(r, id);
            return d !== null && devices.approvalKey(r, d) !== null;
          }),
      });
      const owners = new Owners(h);
      const placePermission = new PlacePermission({ clock: host.clock, audit: () => host.port('audit') });
      place = new PhonePlace({
        ...{ host: h, permission: placePermission, presence },
        tell: (deviceId, asked) => serving?.streams.ask(deviceId, { type: 'place.asked', payload: asked }),
      });
      macFiles = new MacFileLine(host.clock, (id, payload, canSend) =>
        serving?.streams.ask(id, { type: 'files.request', payload, canSend }),
      );
      host.provide('macFileLine', macFiles);
      notes = new MacNotes({
        ...{ host: h, devices: () => devices, presence },
        tell: (deviceId, payload, canSend) =>
          serving?.streams.ask(deviceId, { type: 'notes.asked', payload, canSend }),
      });
      meetings = new LiveMeetings({
        ...{ host: h, macs: (r) => notes.macs(r), presence },
        tell: (deviceId, payload) => serving?.streams.ask(deviceId, { type: 'meeting.asked', payload }),
      });
      calls = new HostCalls(h, owners);
      devices = new Devices({ host: h, presence, calls, newcomers: () => newcomers });
      // With the key or the device goes what it has signed.
      devices.onRevoked((t, id) => {
        placePermission.takeBack(t, id, id);
        place.drop(id);
      });
      newcomers = new Newcomers({ host: h, devices });
      offers = new Offers({ host: h, devices, newDeviceId });
      const address = (): string | null => o.listener.address;
      const linkChanged = (): void => feed.send();
      const link = new LinkSetting(h, linkChanged);
      admission = new Admission(h, linkFault, (r) => link.own(r));
      feed = new AdmissionFeed(h, admission);
      /** Who holds nothing but a code, and a new Mac that was dialled, come in by the same door. */
      const listed = (change: () => void): Promise<void> => {
        change();
        return o.listener.pairing?.(admission.hasGuests) ?? Promise.resolve();
      };
      const codeKey = (key: string | null): Promise<void> => listed(() => admission.setCode(key));
      offered = new Offered({
        ...{ host: h, linkFault, feed: () => feed },
        list: (keys) => listed(() => admission.setOffered(keys)),
      });
      pairing = new Pairing({
        ...{ host: h, devices, offers, owners, newDeviceId, address, codeKey, linkFault, release: o.release },
      });
      const intake = new Intake({
        ...{ helper: () => host.optional('helper'), store: () => host.store, clock: host.clock },
        ...{ redactor: () => host.port('redactor'), log: () => host.log },
        reader: () => host.optional('vaultReader'),
        itemOfTask: (r, at) => host.optional('tasks')?.itemToChange(r, at) ?? null,
        names: (r, thread) => [
          ...(host
            .optional('botList')
            ?.list(r)
            .map((b) => b.name) ?? []),
          ...(host.optional('tasks')?.titles(r, thread) ?? []),
        ],
        ...(o.recognise === undefined ? {} : { recognise: o.recognise }),
      });
      late = new LateWords({ host: h, intake });
      const files = new FileIntake({ host: h, intake });
      const words = new OwnerWords({ host: h, intake, devices, late });
      parts = {
        ...{
          host: h,
          devices,
          newcomers,
          offers,
          offered,
          owners,
          ownerSigned,
          pairing,
          presence,
          intake,
          words,
          files,
          late,
        },
        sync: new Sync({ host: h, owners }),
        ...{ link, linkChanged },
        only: o.only ?? null,
      };

      host.provide('fileWords', files);
      host.provide(
        'vaultFiles',
        keepsFiles({
          host: h,
          intake,
          write: (t, space, taken) => words.write(t, { deviceId: '' }, space, taken),
        }),
      );
      host.provide('lateWords', late);
      host.provide('newLogins', new NewLogins({ host: h, intake }));
      host.provide('devices', devices);
      host.provide('ownerSigned', ownerSigned);
      host.provide('presence', presence);
      host.provide('ownerPlace', place);
      host.provide('ownerNotes', notes);
      host.provide('meetingMacs', meetings);
      host.provide('pairing', pairing);
      host.provide('linkAdmission', admission);
      host.provide('linkSwitch', {
        seen: (s) => link.seen(s),
        choose(choice, rev) {
          const now = host.store.tx((t) => link.choose(t, choice, rev));
          linkChanged();
          return now;
        },
      });
      host.provide('deltas', {
        push: (d) => serving?.streams.push(d),
        restart: (d) => serving?.streams.restart(d),
        house: (key, make) => serving?.streams.house(key, make),
        call: (threadId, now, o) => serving?.streams.call(threadId, now, o),
        lookScreen: (deviceId) => serving?.streams.lookScreen(deviceId),
      });
      host.provide('openStreams', { askAgain: () => server?.askAgain() });
      host.provide('gateway', { listen });
      mountBlobs(parts);
      host.extend('healthParts', (health) =>
        health.also(() => {
          const detail = linkFault();
          const fault = { component: 'link', title: 'Connection', state: 'off' } as const;
          return [
            ...(detail === null ? [] : [{ ...fault, detail }]),
            ...link.health(),
            ...fewApprovers(host),
          ];
        }),
      );
      host.extend('healthParts', (health) => health.also(() => pairing.health(), ['pairing']));
      host.extend('dates', (dates) => dates.register('link', () => link.dates()));
      onNoticeAction(ENROLLED, (t, card, _action, c) => newcomers.notMe(t, card, c));
      acknowledged.add(ENROLLED, (t, card) => newcomers.isTheirs(t, card));
      acknowledged.add(CLOCK_WRONG, (t, card) => clockConfirmed(t, card.resolvedBy ?? '', host.clock.now()));
      mountReads(parts);
      mountLibrary();
      mountTalk(parts);
      mountLinks(parts);
      mountShelf(parts);
      mountTalkFile(parts);
      registerWaking(parts);
      mountCards(parts);
      mountVault(parts);
      mountVaultItems(parts);
      mountDevices(parts);
      mountSystem(parts);
      mountLink(parts);
      mountPlace(place, placePermission);
      mountNotes(notes);
      mountMeetingAnswers(meetings);
      macFiles.mount();
    },
    /**
     * What a crash left of an enrolment is undone, and a key that waited too long goes (rules 28 and 30). What a part has
     * still to take back comes before any part works.
     */
    reconcile() {
      host.store.tx((t) => newcomers.payTakingBack(t));
      offers.settle();
      devices.dropLate();
      late.wake();
      return Promise.resolve();
    },
    /** The first part to begin after the door is open: what waits for the owner is told at once and not in its turn. */
    work(h) {
      const push = h.moduleOf('port', 'push');
      if (push !== null) void h.need(push);
      return Promise.resolve();
    },
    stop() {
      calls.close();
      feed.close();
      devices.close();
      return Promise.resolve();
    },
  };
}
