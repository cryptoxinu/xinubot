import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { onEnd } from './on-end.ts';

/**
 * Asks the system itself, without a program of ours between: its services, its log, a name, memory and sockets of other
 * kinds. It prints what was given.
 */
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
def asks(path, kind=socket.SOCK_STREAM):
    s = socket.socket(socket.AF_UNIX, kind); s.connect(path); s.close()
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
told("the log of the system", lambda: asks("/private/var/run/syslog", socket.SOCK_DGRAM))
told("a packet", sends)
told("a socket of the kernel", lambda: opens(32, socket.SOCK_DGRAM, 2))
told("memory for others", memory)
told("a second process", forks)
print("end")
`;
const PY = '/Library/Developer/CommandLineTools/usr/bin/python3';
const RULES = '/System/Library/Sandbox/Profiles/system.sb';
const SERVICES = [
  ...['com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.tccd'],
  ...['com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd'],
  ...['com.apple.pasteboard.1', 'com.apple.windowserver.active', 'com.apple.usernoted.client'],
  ...['com.apple.nsurlsessiond', 'com.apple.SystemConfiguration.configd', 'com.apple.metadata.mds'],
  ...['com.apple.dnssd.service', 'com.apple.lsd.mapdb', 'com.apple.CARenderServer'],
];
/** Those above, and each that the rules of this very macOS give to every program that takes them in. */
export function servicesHere(): string[] {
  const named = [...readFileSync(RULES, 'utf8').matchAll(/"(com\.apple\.[\w.-]+)"/g)].map((m) => m[1] ?? '');
  return [...new Set([...SERVICES, ...named])];
}

export interface MacAsks {
  root: string;
  /** The program, the folder of its libraries, and what it runs. */
  python: string;
  library: string;
  main: string;
  /** What this Mac gives without a sandbox, and under these rules. */
  outside: () => string[];
  inside: (rules: string) => string[];
}
export function macAsks(t: TestContext): MacAsks {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'xd-')));
  onEnd(t, () => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'program'));
  const main = join(root, 'program', 'asks.py');
  writeFileSync(main, ASKS);
  const base = execFileSync(PY, ['-c', 'import sys; print(sys.base_prefix)'], { encoding: 'utf8' }).trim();
  const library = realpathSync(base);
  // The one beside it would start this one first, and where nothing starts another that is the end of it.
  const python = join(library, 'Resources', 'Python.app', 'Contents', 'MacOS', 'Python');
  const said = (starts: string, ...before: string[]): string[] =>
    execFileSync(starts, [...before, '-I', '-S', main, ...servicesHere()], {
      encoding: 'utf8',
      env: {},
      cwd: '/',
    })
      .trim()
      .split('\n');
  return {
    ...{ root, python, library, main },
    outside: () => said(python),
    inside: (rules) => said('/usr/bin/sandbox-exec', '-p', rules, python),
  };
}
