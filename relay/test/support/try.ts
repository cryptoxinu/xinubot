/**
 * Tries a relay that is running, with its real program behind the door:
 *   HOST_SEED=<64 digits> node relay/test/support/try.ts <address> [name in public] [megabytes]
 * `--key` prints the public key of the seed, for `HOST_KEYS`. It names no address, so its output can be shown.
 */
import { Key, Place, list } from './client.ts';

const MB = 1_000_000;
const seed = Buffer.from(process.env['HOST_SEED'] ?? '', 'hex');
if (seed.length !== 32) throw new Error('HOST_SEED: 64 hexadecimal digits');
const host = new Key(seed);
const [url = '', name = '', amount = '5'] = process.argv.slice(2);
if (url === '--key') {
  console.log(host.hex);
  process.exit(0);
}
const called = new URL(name === '' ? url : name).href;
const phone = new Key();
const size = Number(amount) * MB;
let failed = 0;

function say(what: string, isRight: boolean, more = ''): void {
  if (!isRight) failed++;
  console.log(`${isRight ? 'ok  ' : 'FAIL'} ${what}${more === '' ? '' : `: ${more}`}`);
}

say('it is well', (await fetch(new URL('/healthz', url))).status === 200);
const home = await Place.take(url, called, host);
say('a listed host is let in', home !== null);
say('a stranger is refused', (await Place.take(url, called, phone)) === null);
say(
  'a key under another name of the relay is refused',
  !(await Place.take(url, 'https://other.example/', host)),
);
say('a list from a stranger is refused', (await list(url, called, phone, [phone])).status === 403);
say('the list of the host is taken', (await list(url, called, host, [phone])).status === 200);
const away = await Place.take(url, called, phone);
say('a listed phone is let in', away !== null);
if (home !== null && away !== null) {
  const start = performance.now();
  await away.send(host, size, 3.5 * MB);
  while (home.received < size * 0.99 && performance.now() - start < 60_000 + size / 1000)
    await new Promise((r) => setTimeout(r, 50));
  const seconds = (performance.now() - start) / 1000;
  const share = home.received / size;
  say(`${amount} MB pass`, share >= 0.99, `${(share * 100).toFixed(1)} % in ${seconds.toFixed(1)} s`);
  const told = await list(url, called, host, [phone]);
  const bytes = told.status === 200 ? (JSON.parse(told.answer) as { bytes: number }).bytes : 0;
  say('the relay counted them', bytes >= home.received && bytes < home.received * 1.1, `${bytes} bytes`);
}
home?.close();
away?.close();
process.exit(failed === 0 ? 0 : 1);
