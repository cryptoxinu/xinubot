import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { EXIT_BUSY } from '../../src/gateway/loopback.ts';
import type { Host } from '../../src/host.ts';
import { fakeGateway } from '../support/fake-gateway.ts';
import { type Program, freePort, program } from '../support/program.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';

/** Another program on the port, that answers everything with a yes. */
async function impostor(t: TestContext, port: number): Promise<() => Promise<void>> {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'x-xinu-daemon-sig': 'AAAA' });
    res.end('{"cards":[]}');
  });
  await new Promise<void>((resolve) => server.listen({ port, host: '127.0.0.1' }, resolve));
  const close = async (): Promise<void> => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  t.after(() => (server.listening ? close() : undefined));
  return close;
}

test('port.taken: stops the start by name, touches nothing, and the next start works', async (t) => {
  const port = await freePort();
  const free = await impostor(t, port);
  const root = tempRoot(t);
  const refused = program(t, root, port);
  assert.equal(await refused.ended, EXIT_BUSY);
  const log = refused.lines.join('\n');
  assert.match(log, new RegExp(`another program has port ${port}`));
  assert.match(log, /"error":"conflict"/);
  assert.ok(!existsSync(root), 'no data folder was made');

  await free();
  const next = program(t, root, port);
  await next.says('"step":"work"');
  next.process.kill('SIGTERM');
  assert.equal(await next.ended, 0);
});

test('port.taken: it is tried again when the daemon serves', async (t) => {
  const port = await freePort();
  await impostor(t, port);
  await assert.rejects(fakeGateway(t, { address: { port } }), {
    code: 'conflict',
    details: { reason: 'port_taken', port },
  });
});

test('port.serving: said once the port is bound, and taken back as a stop begins', async (t) => {
  const said: (number | null)[] = [];
  const bound: boolean[] = [];
  const serving = (port: number | null): void => {
    said.push(port);
    if (port === null) return;
    // Whoever is told a port can connect to it.
    const socket = connect({ port, host: '127.0.0.1' }, () => {
      bound.push(true);
      socket.destroy();
    });
  };
  const wire = (h: Host): void => h.provide('hostStatus', { serving, health: () => null });
  const g = await fakeGateway(t, { wire });
  assert.deepEqual(said, [g.port]);
  await until(() => bound.length === 1);
  const stopped = g.stop();
  assert.deepEqual(said, [g.port, null], 'before anything else of the stop');
  await stopped;

  const port = await freePort();
  await impostor(t, port);
  said.length = 0;
  await assert.rejects(fakeGateway(t, { wire, address: { port } }), { code: 'conflict' });
  assert.deepEqual(said, []);
});

test('port.taken: a client that knows the key of its daemon refuses an impostor', async (t) => {
  const g = await fakeGateway(t, { address: { port: await freePort() } });
  const clients = new ScriptedClients(t, g);
  const phone = await clients.device('phone').pair(g.host.port('pairing').begin().qr);
  await g.stop();
  await impostor(t, g.port);
  const answer = await phone.raw('GET', '/inbox');
  assert.deepEqual([answer.status, answer.signed], [200, false]);
});

/** The TCP handles of a process, from the report that Node writes on a signal. */
interface Report {
  libuv: {
    type: string;
    localEndpoint?: { ip4?: string; host?: string; port: number };
    remoteEndpoint?: unknown;
  }[];
}

test('listener: one, on 127.0.0.1, and the first accepted request within three seconds', async (t) => {
  const reports = mkdtempSync(join(tmpdir(), 'xinu-report-'));
  t.after(() => rmSync(reports, { recursive: true, force: true }));
  await buildBundles({ kind: 'development', outDir: reports });
  const flags = ['--report-on-signal', '--report-signal=SIGUSR2', `--report-directory=${reports}`];
  const main = join(reports, 'xinud.mjs');
  const begin = async (): Promise<{ daemon: Program; port: number; took: number }> => {
    const port = await freePort();
    const root = tempRoot(t);
    const clients = new ScriptedClients(t, { port, clock: systemClock });
    const phone = clients.device('phone');
    const began = performance.now();
    const daemon = program(t, root, port, { flags, main });
    await daemon.says('"step":"serve"');
    await phone.pair(await daemon.pair());
    await phone.call('GET', '/inbox');
    return { daemon, port, took: performance.now() - began };
  };
  // Other tests run at the same time and can slow a start down, so the best of three counts.
  let { daemon, port, took } = await begin();
  const all = [took];
  for (let i = 1; i < 3 && took >= 3000; i++) {
    daemon.process.kill('SIGTERM');
    await daemon.ended;
    ({ daemon, port, took } = await begin());
    all.push(took);
  }
  const told = `first start ${all[0]?.toFixed()} ms, best ${took.toFixed()} ms of ${all.length}`;
  t.diagnostic(told);
  assert.ok(took < 3000, told);

  daemon.process.kill('SIGUSR2');
  const files = (): string[] => readdirSync(reports).filter((f) => f.startsWith('report.'));
  while (files().length === 0) await wait(20);
  let report: Report | null = null;
  while (report === null) {
    try {
      report = JSON.parse(readFileSync(join(reports, files()[0] ?? ''), 'utf8')) as Report;
    } catch {
      await wait(20); // It is still being written.
    }
  }
  const listening = report.libuv.filter(
    (h) => h.type === 'tcp' && h.localEndpoint !== undefined && (h.remoteEndpoint ?? null) === null,
  );
  assert.deepEqual(
    listening.map((h) => [h.localEndpoint?.ip4, h.localEndpoint?.port]),
    [['127.0.0.1', port]],
  );
  daemon.process.kill('SIGTERM');
  assert.equal(await daemon.ended, 0);
});

test('listener.status: one that throws leaves nothing listening after the stop', async (t) => {
  for (const throws of [(p: number | null) => p !== null, (p: number | null) => p === null]) {
    let port = 0;
    const g = await fakeGateway(t, {
      wire: (h) =>
        h.provide('hostStatus', {
          serving(p) {
            port = p ?? port;
            if (throws(p)) throw new Error('the helper is gone');
          },
          health: () => null,
        }),
    });
    assert.ok(g.f.lines.some((l) => l.includes('gateway.status')) === throws(1));
    await g.stop();
    assert.ok(g.f.lines.some((l) => l.includes('gateway.status')));
    const [refused] = (await once(connect({ port, host: '127.0.0.1' }), 'error')) as [NodeJS.ErrnoException];
    assert.equal(refused.code, 'ECONNREFUSED');
  }
});
