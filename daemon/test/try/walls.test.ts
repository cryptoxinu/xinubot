import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { TryChild } from '../../src/try/child.ts';
import { tryProfile } from '../../src/try/profile.ts';
import { tryModules } from '../../src/try/modules.ts';
import { noHost } from '../../src/try/no-host.ts';
import { killOnEnd, onEnd } from '../support/on-end.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { shipped } from '../support/shipped.ts';
import type { Ask } from '../support/try-probe.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const PY = '/Library/Developer/CommandLineTools/usr/bin/python3';

/** What the probe could do, and how often somebody was reached meanwhile. */
async function probe(
  t: TestContext,
  bare: boolean,
): Promise<{ could: Record<string, boolean>; reached: number }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'xd-')));
  onEnd(t, () => rmSync(root, { recursive: true, force: true }));
  const [data, outside] = [join(root, 'data'), join(root, 'outside')];
  for (const folder of [data, outside]) mkdirSync(folder);
  writeFileSync(join(outside, 'secret'), 'x');
  let reached = 0;
  const page = createServer((_, res) => res.end('x'));
  page.on('connection', () => (reached += 1));
  page.listen(0, '127.0.0.1');
  const [door, socket] = [join(root, 'model.sock'), join(root, 'other.sock')];
  const doors = [door, socket].map((path) => createServer().listen(path));
  const udp = createSocket('udp4');
  udp.on('message', () => (reached += 1));
  udp.bind(0, '127.0.0.1');
  await Promise.all([...[page, ...doors].map((s) => once(s, 'listening')), once(udp, 'listening')]);
  onEnd(t, () => {
    for (const s of [page, ...doors]) s.close();
    udp.close();
  });
  const other = spawn('/bin/sleep', ['600']);
  killOnEnd(t, other);
  const otherwise = join('/System/Volumes/Data', outside);
  const ask: Ask = {
    ...{ port: (page.address() as AddressInfo).port, udpPort: udp.address().port },
    ...{ socket, pid: other.pid ?? 0, outside },
    ...(existsSync(otherwise) ? { otherwise } : {}),
  };
  writeFileSync(join(data, 'ask.json'), JSON.stringify(ask));
  const child = new TryChild({
    ...{ data, door, key: 'ab12', version: '1.0.0', clock: systemClock },
    program: {
      ...{ main: join(REPO, 'daemon', 'test', 'support', 'try-probe.ts'), folder: REPO },
      ...(bare ? { bare: true } : {}),
    },
  });
  onEnd(t, () => child.end());
  await child.ended;
  return {
    could: JSON.parse(readFileSync(join(data, 'said.json'), 'utf8')) as Record<string, boolean>,
    reached,
  };
}

test(
  'try.walls: in its sandbox a try-out reaches its own folder and its door, and nothing else at all',
  ON_MAC,
  async (t) => {
    const without = await probe(t, true);
    assert.deepEqual(
      Object.entries(without.could).filter(([, could]) => !could),
      [],
      'the probe itself is wrong, as this works without a sandbox',
    );
    assert.ok(without.reached >= 4);
    const { could, reached } = await probe(t, false);
    assert.deepEqual(
      Object.entries(could).flatMap(([name, did]) => (did ? [name] : [])),
      ['own folder', 'the door'],
    );
    assert.equal(reached, 0);
  },
);

/** Asks the system itself, without a program of ours between: its services, a name, memory and sockets of other kinds. */
const ASKS = `
import ctypes, os, socket, sys
c = ctypes.CDLL(None)
boot = ctypes.c_uint.in_dll(c, "bootstrap_port")
def told(what, does):
    try:
        if does(): print(what)
    except Exception: pass
def service(name):
    port = ctypes.c_uint(0)
    return c.bootstrap_look_up(boot, name.encode(), ctypes.byref(port)) == 0
for name in sys.argv[1:]: told(name, lambda: service(name))
def opens(*kind):
    socket.socket(*kind).close()
    return True
def asks(path):
    s = socket.socket(socket.AF_UNIX); s.connect(path); s.close()
    return True
def sends():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.sendto(b"x", ("127.0.0.1", 9))
    return True
c.shm_open.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
def memory():
    name = ("/xinu.try.%d" % os.getpid()).encode()
    had = c.shm_open(name, 0x202, 0o600) >= 0
    c.shm_unlink(name)
    return had
def forks():
    pid = os.fork()
    if pid == 0: os._exit(0)
    os.waitpid(pid, 0)
    return True
told("the service for names", lambda: asks("/var/run/mDNSResponder"))
told("a packet", sends)
told("a socket of the kernel", lambda: opens(32, socket.SOCK_DGRAM, 2))
told("memory for others", memory)
told("a second process", forks)
print("end")
`;
const SERVICES = [
  ...['com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.trustd.agent', 'com.apple.tccd'],
  ...['com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd'],
  ...['com.apple.pasteboard.1', 'com.apple.windowserver.active', 'com.apple.usernoted.client'],
  ...['com.apple.nsurlsessiond', 'com.apple.SystemConfiguration.configd', 'com.apple.metadata.mds'],
  ...['com.apple.cfprefsd.agent', 'com.apple.cfprefsd.daemon', 'com.apple.system.logger'],
];

test(
  'try.walls: no service of the Mac answers in the sandbox, no socket opens, and no second process begins',
  ON_MAC,
  (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'xd-')));
    onEnd(t, () => rmSync(root, { recursive: true, force: true }));
    const [data, program] = [join(root, 'data'), join(root, 'program')];
    for (const folder of [data, program]) mkdirSync(folder);
    const main = join(program, 'asks.py');
    writeFileSync(main, ASKS);
    const base = execFileSync(PY, ['-c', 'import sys; print(sys.base_prefix)'], { encoding: 'utf8' }).trim();
    const library = realpathSync(base);
    // The one beside it would start this one first, and here nothing starts another.
    const python = join(library, 'Resources', 'Python.app', 'Contents', 'MacOS', 'Python');
    const profile = tryProfile({
      runtime: { program: python, libraries: [library] },
      ...{ program, data, door: join(root, 'model.sock') },
    });
    const said = (starts: string, ...before: string[]): string[] =>
      execFileSync(starts, [...before, '-I', '-S', main, ...SERVICES], {
        encoding: 'utf8',
        env: {},
        cwd: '/',
      })
        .trim()
        .split('\n');
    const outside = said(python);
    t.diagnostic(`outside: ${outside.join(', ')}`);
    for (const what of [
      'com.apple.SecurityServer',
      'the service for names',
      'a packet',
      'memory for others',
      'a second process',
    ])
      assert.ok(
        outside.includes(what),
        `the probe itself is wrong, as this works without a sandbox: ${what}`,
      );
    assert.deepEqual(said('/usr/bin/sandbox-exec', '-p', profile, python), ['end']);
  },
);

test('try.walls: what stands for Xinu Host gives no key, no permission and no sign-in', async () => {
  const { client, identity } = noHost({ version: '1.0.0', now: 1 });
  for (const [method, params] of [
    ['system.secret_get', { name: 'provider.fake' }],
    ['system.secret_get', { name: 'backup.key' }],
    ['system.secret_put', { name: 'daemon.identity', value: 'x' }],
  ] as const)
    await assert.rejects(client.call(method, params), { code: 'permission_missing' });
  assert.notEqual(identity.publicKey(), noHost({ version: '1.0.0', now: 1 }).identity.publicKey());
});

test('try.walls: only a try-out does without the word of Xinu Host', () => {
  const src = join(REPO, 'daemon', 'src');
  const says = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && readFileSync(join(src, path), 'utf8').includes('withoutHost'))
    .sort();
  assert.deepEqual(says, ['policy/host-view.ts', 'try/program.ts']);
});

test('try.walls: the parts that send or reach out are not in it, and a new part is out until somebody decides', () => {
  const dir = dataDir('/nowhere');
  const redactor = new PatternRedactor();
  const names = (entries: { module: { name: string } }[]): string[] => entries.map((e) => e.module.name);
  const inTry = names(
    tryModules({
      ...{ dir, redactor, door: '/nowhere/model.sock', shutdown: () => undefined, parts: () => [] },
      link: () => noHost({ version: '1.0.0', now: 1 }),
    }),
  );
  const all = names(shipped({ dir, redactor, importer: true }));
  assert.deepEqual(
    inTry.filter((name) => !all.includes(name)),
    [],
  );
  assert.deepEqual(
    all.filter((name) => !inTry.includes(name)).sort(),
    [
      // They reach a page, an account, a service, the house or the owner's devices.
      ...['web', 'browser', 'connections', 'cloud-files', 'mcp', 'mail', 'lookups', 'push'],
      ...['house', 'houseRules'],
      ...['sheet-links', 'pictures', 'find', 'outbound', 'calendar-contacts', 'credentials', 'errands'],
      ...['telegram', 'slack', 'github-notices'],
      // They start programs, or are brought by somebody else.
      ...['core-shell', 'documents', 'file-jobs', 'claude-plan', 'codex-plan', 'mac', 'extensions'],
      'systems',
      // They open files of the owner, hand some out, or ask somebody else.
      ...['importer', 'export', 'second-opinion', 'computers'],
      // No number from Apple Health is in a copy.
      'health-days',
      // They are about the real installation.
      ...['up', 'restore', 'backup', 'update', 'shipped', 'try', 'host'],
    ].sort(),
    'say in try/modules.ts or here whether a try-out has this part',
  );
});
