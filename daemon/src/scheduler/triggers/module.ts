import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { DaemonModule } from '../../host.ts';
import { onSpaceOpened } from '../../engine/registry.ts';
import { PORT } from '../../gateway/loopback.ts';
import { registerNewsJob } from '../../news/job.ts';
import type { DataDir } from '../../store/datadir.ts';
import { registerTrigger } from '../registries.ts';
import { botSource } from './bot.ts';
import { eventSource } from './event.ts';
import { FileSource } from './file.ts';
import type { WatchFolder } from './folder-ears.ts';
import { HookDoor } from './hook-door.ts';
import { mountHooks } from './hook-routes.ts';
import { Hooks, hasHooks, hookSource } from './hooks.ts';
import { watchedParts } from './kinds.ts';
import { OwnPlaces } from './places.ts';
import { ANY_HOOK, registerTriggerSource } from './port.ts';
import { timeSource } from './time.ts';
import { Watcher } from './watcher.ts';

const WATCHED = ['message', 'calendar', 'tracker', 'event_source', 'file', 'bot', 'group'] as const;

/** A thing of the owner's own that changed (R-491). What another bot did can come from a mail, so it is not in here. */
const OWNERS: ReadonlySet<string> = new Set(['calendar', 'tracker', 'event_source', 'file']);

/** What starts work when something happens. Each lane with a connection brings a source of its own (`port.ts`). */
export function triggersModule(o: {
  dir: Pick<DataDir, 'root'>;
  /** The port of the way in for other programs; 0 for any that is free, null for no way in. */
  hookPort?: number | null;
  /** For tests. */
  watchFolder?: WatchFolder;
  isOffline?: () => boolean;
}): DaemonModule {
  let watcher: Watcher | null = null;
  let files: FileSource | null = null;
  let door: HookDoor | null = null;
  let before = (): Promise<unknown> => Promise.resolve();
  return {
    name: 'triggers',
    core: false,
    requires: ['roster', 'secretSource', 'secretCarrier'],
    wants: ['triggerHost', 'fire'],
    wire(h) {
      before = () => Promise.all([h.need('bots'), h.need('scheduler')]);
      const store = () => h.store;
      const roster = () => h.port('roster');
      const mine = new Watcher(h.clock, { host: () => h.port('triggerHost'), fire: () => h.port('fire') });
      watcher = mine;
      const parts = watchedParts({ store, newArming: randomUUID, now: () => h.clock.now() });
      for (const kind of WATCHED)
        registerTrigger(kind, { ...parts, firedBy: OWNERS.has(kind) ? 'owner' : 'others' });
      // Somebody waits for what a call starts, so nothing makes it wait here.
      registerTrigger('webhook', { ...parts, firedBy: 'others', immediate: true, keeps: true });
      registerTriggerSource('time', timeSource({ store, clock: h.clock }));
      registerTriggerSource('bot', botSource({ store, roster }));
      const places = new OwnPlaces({ folders: () => h.optional('folders'), dataRoot: o.dir.root });
      files = new FileSource(
        { store, clock: h.clock, places, tell: () => mine.changed('file') },
        o.watchFolder,
      );
      registerTriggerSource('file', files);
      const web = { fetchPage: () => h.optional('fetchPage'), isOffline: o.isOffline ?? hasNoNetwork };
      const events = eventSource({ store, clock: h.clock, places, ...web });
      registerNewsJob({ store, ...web });
      registerTriggerSource('event:web', events);
      registerTriggerSource('event:file', events);
      const hooks = new Hooks({
        ...{ host: () => h.port('triggerHost'), fire: () => h.port('fire') },
        secrets: () => ({
          get: (name) => h.port('secretSource').get(name),
          put: (name, value) => h.port('secretCarrier').put(name, value),
        }),
      });
      door = new HookDoor({
        ...{ port: o.hookPort === undefined ? PORT + 1 : o.hookPort, clock: h.clock, log: () => h.log },
        take: (hook, head, body) => hooks.take(hook, head, body),
      });
      registerTriggerSource(ANY_HOOK, hookSource);
      mountHooks({ store, hooks, door });
      h.extend('healthParts', (health) =>
        health.also(() =>
          door?.problem === null || door === null ? [] : [{ component: 'hooks', state: door.problem }],
        ),
      );
      h.provide('sourceChanged', (name) => mine.changed(name));
      onSpaceOpened('triggers', () => mine.look());
    },
    async work(h, attempt) {
      // Before it the bots are not there, and their work would look as if it were nobody's. And what is found before the
      // scheduler has begun would look as if it had been due while nobody was there, and wait as that does.
      await before();
      if (attempt.signal.aborted) return;
      watcher?.begin();
      const openOrNot = (): void => void door?.set(h.store.readTx(hasHooks));
      await door?.set(h.store.readTx(hasHooks));
      const undo = h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'automation.changed')) openOrNot();
        if (events.some((e) => e.type === 'run.state' || e.type === 'task.changed')) watcher?.changed('bot');
      });
      attempt.signal.addEventListener('abort', () => (undo(), void watcher?.close()), { once: true });
    },
    async stop() {
      // The one of this start: a test wires the same module again before the door has closed.
      const mine = watcher;
      files?.close();
      await door?.set(false);
      await mine?.close();
    },
  };
}

/** No address but those that a computer gives itself. */
const hasNoNetwork = (): boolean =>
  !Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .some((x) => !x.internal && !/^(?:fe80:|169\.254\.)/i.test(x.address));
