import { pathToFileURL } from 'node:url';

/**
 * What is loaded into a step before its own code: the clock stands at `now` of its input, the zone is UTC, and what looks
 * like chance comes out of the input. It lets in only modules that say nothing of this computer. It is no wall: the
 * sandbox and the permissions of node are, and each run is done twice, so that what slips past here is found there.
 */
export const pinText = ({
  now,
  seed,
  packages,
}: {
  now: number;
  seed: number;
  packages?: { folder: string; names: readonly string[] };
}): string => `
import { isBuiltin, registerHooks } from 'node:module';
// The folder of the packages of this system, and those that its own code may name.
const BASE = ${packages === undefined ? 'null' : JSON.stringify(`${pathToFileURL(packages.folder).href}/`)};
// What it was given. A stranger may have written it, so none of it is ever run as code.
const GIVEN = new URL('./in/', import.meta.url).href;
const NAMED = new Set(${JSON.stringify(packages?.names ?? [])});
const NOW = ${now};
let seed = ${seed | 0};
const set = (o, k, value) => Reflect.defineProperty(o, k, { value, writable: true, configurable: true });

const RealDate = Date;
const Fixed = new Proxy(RealDate, {
  construct: (T, args, N) => Reflect.construct(T, args.length === 0 ? [NOW] : args, N === Fixed ? T : N),
  apply: () => new RealDate(NOW).toString(),
  get: (T, k) => (k === 'now' ? () => NOW : Reflect.get(T, k)),
});
set(RealDate.prototype, 'constructor', Fixed);
set(globalThis, 'Date', Fixed);

const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
set(Math, 'random', random);
const { subtle } = globalThis.crypto;
const bytes = (view) => {
  const all = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i < all.length; i++) all[i] = Math.floor(random() * 256);
  return view;
};
set(globalThis, 'crypto', {
  getRandomValues: bytes,
  randomUUID() {
    const b = bytes(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  },
  subtle: { digest: (name, data) => subtle.digest(name, data) },
});

set(globalThis, 'performance', { now: () => 0, timeOrigin: NOW });
if (globalThis.Temporal !== undefined) {
  const T = Temporal;
  const at = (zone = 'UTC') => T.Instant.fromEpochMilliseconds(NOW).toZonedDateTimeISO(zone);
  set(T.Now, 'instant', () => T.Instant.fromEpochMilliseconds(NOW));
  set(T.Now, 'timeZoneId', () => 'UTC');
  set(T.Now, 'zonedDateTimeISO', at);
  set(T.Now, 'plainDateTimeISO', (zone) => at(zone).toPlainDateTime());
  set(T.Now, 'plainDateISO', (zone) => at(zone).toPlainDate());
  set(T.Now, 'plainTimeISO', (zone) => at(zone).toPlainTime());
}
const Format = Intl.DateTimeFormat.prototype;
const format = Reflect.getOwnPropertyDescriptor(Format, 'format').get;
Reflect.defineProperty(Format, 'format', {
  configurable: true,
  get() {
    const own = Reflect.apply(format, this, []);
    return (d = NOW) => own(d);
  },
});
const toParts = Format.formatToParts;
set(Format, 'formatToParts', function (d = NOW) {
  return Reflect.apply(toParts, this, [d]);
});

for (const name of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'navigator', 'localStorage', 'sessionStorage'])
  set(globalThis, name, undefined);

const OPEN = new Set([
  'fs', 'fs/promises', 'path', 'path/posix', 'url', 'util', 'assert', 'assert/strict', 'test', 'buffer',
  'string_decoder', 'events', 'querystring', 'timers', 'timers/promises', 'stream', 'stream/promises',
  'zlib',
]);
const bare = (name) => (name.startsWith('node:') ? name.slice(5) : name);
const real = process.getBuiltinModule.bind(process);
set(process, 'getBuiltinModule', (name) => (OPEN.has(bare(String(name))) ? real(name) : undefined));
const still = () => [0, 0];
still.bigint = () => 0n;
set(process, 'hrtime', still);
set(process, 'uptime', () => 0);
set(process, 'cpuUsage', () => ({ user: 0, system: 0 }));
set(process, 'env', { TZ: 'UTC' });
for (const [name, value] of [['pid', 1], ['ppid', 0], ['binding', undefined], ['dlopen', undefined]])
  set(process, name, value);

const nameOf = (x) => x.split('/', x.startsWith('@') ? 2 : 1).join('/');
const strange = (name) => new Error('a step cannot use ' + name);
registerHooks({
  resolve(name, context, next) {
    const isBeside = /^\\.{1,2}\\//.test(name);
    if (BASE !== null && context.parentURL?.startsWith(BASE)) {
      if (isBuiltin(name)) {
        if (!OPEN.has(bare(name))) throw strange(name);
        return next(name, context);
      }
      const found = next(name, context);
      if (!found.url.startsWith(BASE)) throw strange(name);
      return found;
    }
    if (context.parentURL === undefined || isBeside || OPEN.has(bare(name))) {
      const found = next(name, context);
      if (found.url.startsWith(GIVEN) && context.importAttributes?.type !== 'json') throw strange(name);
      return found;
    }
    if (BASE === null || !NAMED.has(nameOf(name))) throw strange(name);
    return next(name, { ...context, parentURL: BASE + 'index.mjs' });
  },
});
`;
