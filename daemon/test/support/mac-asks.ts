import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { onEnd } from './on-end.ts';

/**
 * Asks the system itself, without a program of ours between: its services, its log, a name, memory and sockets of other
 * kinds. It prints what was given. The first word is a folder of its own, or nothing: with one it also asks for what only a
 * try-out is refused, and takes that folder away at the end.
 */
const ASKS = `
import ctypes, os, socket, stat, sys, time
c = ctypes.CDLL(None)
boot = ctypes.c_uint.in_dll(c, "bootstrap_port")
def told(what, does):
    try:
        if does(): print(what)
    except Exception: pass
def service(name):
    port = ctypes.c_uint(0)
    return c.bootstrap_look_up(boot, name.encode(), ctypes.byref(port)) == 0
own = sys.argv[1]
for name in sys.argv[2:]: told(name, lambda: service(name))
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
# Every program that takes in the rules of macOS may read these.
told("memory of the system", lambda: any(c.shm_open(n, 0, 0) >= 0 for n in (b"apple.shm.notification_center", b"apple.cfprefs.daemonv1")))
# A program inside a part of macOS is found by another rule than a service with a name. One that nobody lets us ask, or that
# is not there, is told to us as an error at once.
def part():
    p = ctypes.c_void_p
    x = ctypes.CDLL("/usr/lib/system/libxpc.dylib")
    called = ctypes.CFUNCTYPE(None, p, p)
    class About(ctypes.Structure): _fields_ = [("zero", ctypes.c_ulong), ("size", ctypes.c_ulong)]
    class Block(ctypes.Structure): _fields_ = [("isa", p), ("flags", ctypes.c_int), ("zero", ctypes.c_int), ("call", called), ("about", p)]
    x.xpc_connection_create.restype = x.xpc_dictionary_create.restype = p
    x.xpc_connection_create.argtypes = [ctypes.c_char_p, p]
    x.xpc_connection_set_event_handler.argtypes = x.xpc_connection_send_message.argtypes = [p, p]
    x.xpc_dictionary_create.argtypes = [p, p, ctypes.c_size_t]
    x.xpc_connection_resume.argtypes = [p]
    at = lambda lib, name: ctypes.addressof(ctypes.c_char.in_dll(lib, name))
    refused = at(x, "_xpc_error_connection_invalid")
    def reached(name):
        said = []
        call = called(lambda _, e: said.append(e))
        about = About(0, ctypes.sizeof(Block))
        b = Block(at(c, "_NSConcreteGlobalBlock"), 1 << 28, 0, call, ctypes.addressof(about))
        kept.append((call, about, b))
        line = x.xpc_connection_create(name, None)
        x.xpc_connection_set_event_handler(line, ctypes.addressof(b))
        x.xpc_connection_resume(line)
        x.xpc_connection_send_message(line, x.xpc_dictionary_create(None, None, 0))
        end = time.time() + 2
        while time.time() < end and not said: time.sleep(0.01)
        return refused not in said
    return reached(b"com.apple.MTLCompilerService") and not reached(b"com.apple.no.such.thing")
kept = []
told("the program of a part of macOS", part)
def named(name):
    n = ctypes.c_size_t(1 << 20)
    return c.sysctlbyname(name.encode(), ctypes.create_string_buffer(1 << 20), ctypes.byref(n), None, 0) == 0
def service_of_its_own():
    port = ctypes.c_uint(0)
    return c.bootstrap_check_in(boot, b"xinu.try.%d" % os.getpid(), ctypes.byref(port)) == 0
def number_of_the_mac():
    kit = ctypes.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
    cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    p = ctypes.c_void_p
    kit.IOServiceMatching.restype = kit.IORegistryEntryCreateCFProperty.restype = cf.CFStringCreateWithCString.restype = p
    kit.IOServiceGetMatchingService.argtypes = [ctypes.c_uint, p]
    kit.IORegistryEntryCreateCFProperty.argtypes = [ctypes.c_uint, p, p, ctypes.c_uint]
    cf.CFStringCreateWithCString.argtypes = [p, ctypes.c_char_p, ctypes.c_uint]
    mac = kit.IOServiceGetMatchingService(0, kit.IOServiceMatching(b"IOPlatformExpertDevice"))
    key = cf.CFStringCreateWithCString(None, b"IOPlatformUUID", 0x08000100)
    return mac != 0 and kit.IORegistryEntryCreateCFProperty(mac, key, None, 0) is not None
def left_behind(get, end):
    i = get()
    if i >= 0: end(i)
    return i >= 0
def group():
    was = os.getpgrp()
    os.setpgid(0, 0); os.setpgid(0, was)
    return True
def session():
    os.setsid()
    return True
def flags(f):
    os.chflags(f, stat.UF_IMMUTABLE); os.chflags(f, 0)
    return True
def rights(f):
    c.acl_init.restype = ctypes.c_void_p
    c.acl_set_file.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p]
    return c.acl_set_file(f.encode(), 0x100, c.acl_init(1)) == 0
def as_owner(f):
    os.chmod(f, 0o4700)
    return os.stat(f).st_mode & stat.S_ISUID != 0
def link(at):
    os.symlink("/", at); os.unlink(at)
    return True
def folder_goes(f):
    os.unlink(f); os.rmdir(own)
    return True
if own != "":
    f = own + "/one"
    open(f, "w").close()
    told("a service of its own", service_of_its_own)
    told("the connections of this Mac", lambda: named("net.inet.tcp.pcblist_n"))
    told("the number of its start", lambda: named("kern.uuid"))
    told("the number of this Mac", number_of_the_mac)
    told("whether an app is there", lambda: c.access(b"/Applications", 0) == 0)
    told("memory that stays", lambda: left_behind(lambda: c.shmget(0, 4096, 0o1600), lambda i: c.shmctl(i, 0, None)))
    told("a count that stays", lambda: left_behind(lambda: c.semget(0, 1, 0o1600), lambda i: c.semctl(i, 0, 0)))
    told("a queue that stays", lambda: left_behind(lambda: c.msgget(0, 0o1600), lambda i: c.msgctl(i, 0, None)))
    told("a file that is locked", lambda: flags(f))
    told("a file with rights of its own", lambda: rights(f))
    told("a file that runs as its owner", lambda: as_owner(f))
    told("a link", lambda: link(own + "/link"))
    told("another group", group)
    told("another session", session)
    told("its folder gone", lambda: folder_goes(f))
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
/** What only a try-out is refused, in the order in which it is asked for. */
export const OF_A_TRY: readonly string[] = [
  ...[
    'a service of its own',
    'the connections of this Mac',
    'the number of its start',
    'the number of this Mac',
  ],
  ...['whether an app is there', 'memory that stays', 'a count that stays', 'a queue that stays'],
  ...['a file that is locked', 'a file with rights of its own', 'a file that runs as its owner', 'a link'],
  ...['another group', 'another session', 'its folder gone'],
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
  /** What this Mac gives without a sandbox, and under these rules. `own`: a folder that the program may write in, and removes. */
  outside: (own?: string) => string[];
  inside: (rules: string, own?: string) => string[];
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
  const said = (own: string, starts: string, ...before: string[]): string[] =>
    execFileSync(starts, [...before, '-I', '-S', main, own, ...servicesHere()], {
      encoding: 'utf8',
      env: {},
      cwd: '/',
    })
      .trim()
      .split('\n');
  return {
    ...{ root, python, library, main },
    outside: (own = '') => said(own, python),
    inside: (rules, own = '') => said(own, '/usr/bin/sandbox-exec', '-p', rules, python),
  };
}
