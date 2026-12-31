import type { DaemonModule } from '../../host.ts';
import { XinuError } from '../../errors.ts';
import { mountSocket } from '../mount.ts';
import { setupRows, watchSetup } from '../setup.ts';
import { Activities } from './activities.ts';
import { Apns, readApnsKey } from './apns.ts';
import { buildDates } from './expiry.ts';
import { Gate } from './gate.ts';
import { Sender } from './sender.ts';

/** For a test: the addresses of its stand-in for Apple, and who signed its certificate. */
export type PushOptions = ConstructorParameters<typeof Apns>[0]['apple'];

/** What the owner hears of when the app is closed (R-112), and the screen "Set up" (R-118). */
export function pushModule(o: { apple?: PushOptions } = {}): DaemonModule {
  let sender: Sender;
  let activities: Activities;
  let rows: ReturnType<typeof setupRows>;
  let undo: (() => void)[] = [];
  return {
    name: 'push',
    core: false,
    requires: ['presence', 'devices'],
    wire(h) {
      const gate = new Gate(() => h.clock.now());
      const key = async (): Promise<ReturnType<typeof readApnsKey>> => {
        const source = h.optional('secretSource');
        const secret = await source?.get('push.apns').catch(() => null);
        if (typeof secret !== 'string') throw new XinuError('unsupported', 'there is no push key yet');
        return readApnsKey(secret);
      };
      const apns = new Apns({ clock: h.clock, key, ...(o.apple === undefined ? {} : { apple: o.apple }) });
      sender = new Sender({ host: () => h, gate, apns });
      activities = new Activities({ host: () => h, apns });
      mountSocket('/notices', sender.macs);
      h.extend('macFileLine', (line) => line.notices(sender.macs));
      h.provide('push', sender);
      h.provide('notify', sender);
      h.provide('attention', gate);
      h.provide('pushStatus', {
        trouble: () => sender.trouble,
        look() {
          sender.look();
          activities.look();
        },
        rang: (t, deviceId, firingIds) => sender.rang(t, deviceId, firingIds),
      });
      h.extend('dates', (d) => d.register('phone build', () => buildDates(h.store)));
      rows = setupRows(h);
    },
    work(h) {
      undo = [
        h.store.onCommit((e) => sender.saw(e)),
        h.store.onCommit((e) => activities.saw(e)),
        h.store.onState((e) => sender.sawState(e)),
        watchSetup(h, rows),
      ];
      sender.begin();
      activities.begin();
      return Promise.resolve();
    },
    stop() {
      for (const f of undo) f();
      undo = [];
      // Both speak through one connection. The sender closes it, and what still goes out there ends with it.
      return Promise.all([activities.close(), sender.close()]).then(() => undefined);
    },
  };
}
