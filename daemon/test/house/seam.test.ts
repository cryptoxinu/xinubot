import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const HOUSE = join(import.meta.dirname, '../../src/house');
const files = readdirSync(HOUSE, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name.endsWith('.ts'))
  .map((f) => relative(HOUSE, join(f.parentPath, f.name)));
/** Reading an address is no way out, so what only reads one is left aside. */
const READS = /^import \{ (?:(?:BlockList|isIP|isIPv4|isIPv6)(?:, )?)+ \} from 'node:net';$/m;
const read = (f: string): string => readFileSync(join(HOUSE, f), 'utf8').replace(READS, '');

/** What opens a socket, asks a name server, or starts a program that could. */
const WAYS_OUT =
  /['"](?:node:)?(?:net|dgram|tls|http|https|http2|dns|dns\/promises|inspector|quic|cluster|worker_threads)['"]|['"]undici['"]|['"]ws['"]|\b(?:fetch|WebSocket|EventSource)\s*\(|\bprocess\.(?:binding|dlopen)|['"]@matter\/nodejs/;
const STARTS = /['"](?:node:)?child_process['"]/;

test('house.ports.only: one file opens the sockets of the house, and one starts its program (rules 5, 104)', () => {
  assert.ok(files.length > 25);
  assert.deepEqual(
    files.filter((f) => WAYS_OUT.test(read(f))),
    ['local/dialer.ts'],
  );
  assert.deepEqual(
    files.filter((f) => STARTS.test(read(f))),
    ['simulated-host.ts'],
  );
});

test('house.ports.only: the module does not name the channel of the helper, an interface or the browser of the system', () => {
  const direct = /helper\/|networkInterfaces|dns-sd|NWBrowser|['"]os['"]|node:os/;
  assert.deepEqual(
    files.filter((f) => direct.test(read(f))),
    [],
  );
  // The core of the house takes nothing of the program but its forms.
  const core = files.filter((f) => !f.startsWith('local/') && f !== 'simulated-host.ts');
  assert.deepEqual(
    core.filter((f) => /from '\.\/local\//.test(read(f))),
    [],
  );
});

test('house.ports.only: matter.js is reached through its parts that open no socket, and by the driver alone', () => {
  const users = files.filter((f) => /from '@matter\//.test(read(f)));
  assert.deepEqual(
    users.filter((f) => !f.startsWith('local/matter/')),
    ['local/signs.ts'].filter((f) => users.includes(f)),
  );
});
