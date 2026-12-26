import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { Json } from '@xinu/proto';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { ownFolder } from './local/folder.ts';
import { serveSecrets } from './local/secrets.ts';
import { sayWaysOut } from './local/ways-out.ts';
import type { Channel, HostSide, Mark, SecretSide } from './ports.ts';

/** `house simulate` writes here where its house is, and takes it away again. */
export const PLACE = 'simulated.json';
const SECRETS = 'simulated-secrets.json';
/** After its channel has ended, the program tells its devices and goes. */
const GO_MS = 6_000;
/** The young part of the memory of V8 is 16 MB a half without this. */
const SMALL = [
  ...['--max-semi-space-size=1', '--max-old-space-size=96', '--single-threaded-gc'],
  '--optimize-for-size',
];
/**
 * The program waits for devices and does not compute, so code that is interpreted is quick enough for it, and takes 20
 * MB less. It is for the build alone: the types of the sources are taken out by WebAssembly, which is off with it.
 */
const flagsOf = (program: string): string[] => (program.endsWith('.mjs') ? [...SMALL, '--lite-mode'] : SMALL);

/** Beside the daemon in a build, and in its folder in the sources. */
const programOf = (): string => {
  const bundled = join(import.meta.dirname, 'xinu-house.mjs');
  return existsSync(bundled) ? bundled : join(import.meta.dirname, 'local', 'main.ts');
};

/** Starts `xinu-house` against a simulated house whose relay is at the port `hub` of the loopback interface. */
export function startProgram(o: { dir: string; hub: number; secrets: SecretSide; program?: string }): {
  channel: Channel;
  child: ChildProcess;
} {
  const program = o.program ?? programOf();
  const child = spawn(
    process.execPath,
    [...flagsOf(program), program, '--dir', o.dir, '--hub', String(o.hub)],
    // Its log goes into the log of the daemon, line by line.
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], env: {} },
  );
  const [stream, secrets] = [child.stdio[3], child.stdio[4]] as unknown as [Duplex, Duplex];
  serveSecrets(secrets, o.secrets);
  // No router stands in the simulated house.
  sayWaysOut(secrets, []);
  stream.on('error', () => undefined);
  const ended = Promise.withResolvers<void>();
  child.once('error', () => ended.resolve());
  child.once('exit', () => ended.resolve());
  return { child, channel: { stream, onEnd: (fn) => void ended.promise.then(fn) } };
}

interface Place {
  hub: number;
}
const isPlace = (v: Json): v is { hub: number } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Number.isInteger(v['hub']);

/**
 * The host's side of a development installation. The network it stands in is the simulated house, while that runs; else
 * there is none. A release is built without this file (`SIMULATED:` in `module.ts`), and there the host is L92j's.
 */
export function simulatedHost(o: { dir: string; clock: Clock; log: () => Logger }): HostSide & {
  /** No longer looks whether a simulated house is there. */
  close: () => void;
} {
  const { dir, clock } = o;
  let place: Place | null = null;
  let tell: (m: Mark | null) => void = () => undefined;
  let watcher: ReturnType<typeof watch> | null = null;
  let running: ReturnType<typeof startProgram> | null = null;

  const look = (): Place | null => {
    try {
      const found = JSON.parse(readFileSync(join(dir, PLACE), 'utf8')) as Json;
      return isPlace(found) ? { hub: found.hub } : null;
    } catch {
      // Not there, or half written: then it is looked at again when the rest has come.
      return null;
    }
  };
  // Each start of the simulated house is another network, so what ran against the last one is started again.
  const markOf = (p: Place | null): Mark | null =>
    p === null ? null : { mark: `simulated-${p.hub}`, link: 'ethernet', since: clock.now() };

  return {
    mark() {
      if (!ownFolder(dir)) return Promise.resolve(null);
      place = look();
      watcher ??= watch(dir, (_, file) => {
        if (file !== PLACE) return;
        const now = look();
        if (now?.hub === place?.hub) return;
        place = now;
        tell(markOf(now));
      });
      watcher.on('error', (e) => o.log().error('house.watch', e));
      return Promise.resolve(markOf(place));
    },
    onMark(fn) {
      tell = fn;
    },
    start() {
      if (place === null) return Promise.reject(new Error('there is no simulated house'));
      running = startProgram({ dir, hub: place.hub, secrets: fileSecrets(join(dir, SECRETS)) });
      return Promise.resolve(running.channel);
    },
    async stop() {
      const was = running;
      running = null;
      if (was === null || was.child.exitCode !== null || was.child.signalCode !== null) return;
      const gone = new Promise<void>((resolve) => was.channel.onEnd(resolve));
      const late = clock.setTimer(GO_MS, () => was.child.kill('SIGKILL'));
      was.channel.stream.destroy();
      await gone;
      late.cancel();
    },
    close: () => void watcher?.close(),
  };
}

/** The keys to a simulated house, which open nothing. Those to his own are in the store of the helper (L92j). */
function fileSecrets(path: string): SecretSide {
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  };
  return {
    secretStore: (name, value) =>
      Promise.try(() => {
        const all = { ...read(), [name]: Buffer.from(value).toString('base64') };
        writeFileSync(`${path}.new`, JSON.stringify(all), { mode: 0o600 });
        renameSync(`${path}.new`, path);
      }),
    secretRead: (name) =>
      Promise.try(() => {
        const value = read()[name];
        return value === undefined ? null : Uint8Array.from(Buffer.from(value, 'base64'));
      }),
  };
}
