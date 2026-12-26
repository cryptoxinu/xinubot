import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { DaemonModule } from '../../host.ts';
import { onSpaceOpened } from '../../engine/registry.ts';
import type { DataDir } from '../../store/datadir.ts';
import { registerTrigger } from '../registries.ts';
import { botSource } from './bot.ts';
import { eventSource } from './event.ts';
import { FileSource, type WatchFolder } from './file.ts';
import { watchedParts } from './kinds.ts';
import { OwnPlaces } from './places.ts';
import { registerTriggerSource } from './port.ts';
import { timeSource } from './time.ts';
import { Watcher } from './watcher.ts';

const WATCHED = ['message', 'calendar', 'tracker', 'event_source', 'file', 'bot', 'group'] as const;

/** What starts work when something happens. Each lane with a connection brings a source of its own (`port.ts`). */
export function triggersModule(o: {
  dir: Pick<DataDir, 'root'>;
  /** For tests. */
  watchFolder?: WatchFolder;
  isOffline?: () => boolean;
}): DaemonModule {
  let watcher: Watcher | null = null;
  let files: FileSource | null = null;
  let bots = (): Promise<unknown> => Promise.resolve();
  return {
    name: 'triggers',
    core: false,
    requires: ['triggerHost', 'fire', 'roster'],
    wire(h) {
      bots = () => h.need('bots');
      const store = () => h.store;
      const roster = () => h.port('roster');
      const mine = new Watcher(h.clock, { host: () => h.port('triggerHost'), fire: () => h.port('fire') });
      watcher = mine;
      const parts = watchedParts({ newArming: randomUUID, now: () => h.clock.now() });
      for (const kind of WATCHED) registerTrigger(kind, parts);
      registerTriggerSource('time', timeSource({ store, clock: h.clock }));
      registerTriggerSource('bot', botSource({ store, roster }));
      const places = new OwnPlaces({ folders: () => h.optional('folders'), dataRoot: o.dir.root });
      files = new FileSource(
        { store, clock: h.clock, places, tell: () => mine.changed('file') },
        o.watchFolder,
      );
      registerTriggerSource('file', files);
      const events = eventSource({
        ...{ clock: h.clock, places, fetchPage: () => h.optional('fetchPage') },
        isOffline: o.isOffline ?? hasNoNetwork,
      });
      registerTriggerSource('event:web', events);
      registerTriggerSource('event:file', events);
      h.provide('sourceChanged', (name) => mine.changed(name));
      onSpaceOpened('triggers', () => mine.look());
    },
    async work(h, attempt) {
      // Before it the bots are not there, and their work would look as if it were nobody's.
      await bots();
      if (attempt.signal.aborted) return;
      watcher?.begin();
      const undo = h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'run.state' || e.type === 'task.changed')) watcher?.changed('bot');
      });
      attempt.signal.addEventListener('abort', () => (undo(), void watcher?.close()), { once: true });
    },
    async stop() {
      files?.close();
      await watcher?.close();
    },
  };
}

/** No address but those that a computer gives itself. */
const hasNoNetwork = (): boolean =>
  !Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .some((x) => !x.internal && !/^(?:fe80:|169\.254\.)/i.test(x.address));
