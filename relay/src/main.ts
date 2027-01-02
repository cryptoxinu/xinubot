import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCheck, openDoor } from './door.ts';
import { Admission, readHostKeys } from './keys.ts';
import { Meter, readLimit } from './meter.ts';
import { Strangers } from './strangers.ts';

const RELAY_PORT = 3340;
const CHECK_PORT = 3341;
/** For each connection. A file of 25 MB takes about 7 seconds. */
const BYTES_PER_SECOND = 4_000_000;
/** The stock relay keeps room for a million keys, which is memory that is paid for. */
const KEYS_KEPT = 1024;

/** The file of the stock relay. It never sees a certificate: the edge in front of the container ends TLS. */
export function relayConfig(url: string): string {
  return [
    `http_bind_addr = "127.0.0.1:${RELAY_PORT}"`,
    'enable_metrics = false',
    `key_cache_capacity = ${KEYS_KEPT}`,
    `relay_urls = ["${url}"]`,
    'min_protocol_version = "iroh-relay-v3"',
    `access.http.url = "http://127.0.0.1:${CHECK_PORT}/"`,
    '[limits.client.rx]',
    `bytes_per_second = ${BYTES_PER_SECOND}`,
    `max_burst_bytes = ${BYTES_PER_SECOND * 2}`,
    '',
  ].join('\n');
}

/** The public address, from our own variable or from the one that Railway sets. */
export function publicUrl(env: NodeJS.ProcessEnv): string {
  const url = new URL(env['RELAY_URL'] ?? `https://${env['RAILWAY_PUBLIC_DOMAIN'] ?? ''}`);
  if (url.pathname !== '/' || url.search !== '') throw new Error('RELAY_URL: a name without a path');
  return url.href;
}

async function main(): Promise<void> {
  const { env } = process;
  const url = publicUrl(env);
  const hosts = readHostKeys(env['HOST_KEYS'] ?? '');
  const admission = new Admission({ hosts, relay: url });
  const meter = new Meter({ limit: readLimit(env['MONTH_GB']) });
  await openCheck(admission, CHECK_PORT);
  const file = join(mkdtempSync(join(tmpdir(), 'relay-')), 'relay.toml');
  writeFileSync(file, relayConfig(url));
  // Its log can name keys and addresses, so nothing of it is kept.
  const relay = spawn(env['RELAY_BIN'] ?? '/usr/local/bin/iroh-relay', ['-c', file], {
    stdio: 'ignore',
    env: { RUST_LOG: 'off', TOKIO_WORKER_THREADS: '1' },
  });
  // The container ends with its relay, and the platform starts a new one.
  const end = (code: number): never => {
    relay.kill();
    process.exit(code);
  };
  relay.on('error', () => end(1));
  relay.on('exit', () => end(1));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => end(0));
  await openDoor({
    admission,
    meter,
    strangers: new Strangers(),
    port: Number(env['PORT'] ?? 8080),
    relayPort: RELAY_PORT,
  });
  console.log(`relay ready for ${hosts.length} host(s)`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : 'the relay did not start');
    process.exit(1);
  });
}
