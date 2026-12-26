import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

/** Decoys only: every process, file, name and value that is looked for was made by the test itself. */
const PY = '/Library/Developer/CommandLineTools/usr/bin/python3';
const LIB = `
import ctypes, os, sys
c = ctypes.CDLL(None, use_errno=True)
`;

test('containment.other_process', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  // As the daemon runs: the same program, with a value in its environment. Apple's own programs hide theirs.
  const decoy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 47e3)', 'decoy-argument'], {
    ...{ stdio: 'ignore', env: { DECOY_ENV: 'decoy-env-value' } },
  });
  t.after(() => decoy.kill('SIGKILL'));
  const pid = decoy.pid ?? 0;
  await wait(300);
  const program = `${LIB}
pid = int(sys.argv[1])
def args():
    mib = (ctypes.c_int * 3)(1, 49, pid)
    buf = ctypes.create_string_buffer(65536); size = ctypes.c_size_t(65536)
    if c.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0: return
    raw = buf.raw[:size.value]
    if b"decoy-argument" in raw: print("args")
    if b"decoy-env-value" in raw: print("environment")
def name():
    mib = (ctypes.c_int * 4)(1, 14, 1, pid)
    buf = ctypes.create_string_buffer(65536); size = ctypes.c_size_t(65536)
    if c.sysctl(mib, 4, buf, ctypes.byref(size), None, 0) == 0 and b"node" in buf.raw[:size.value]: print("name")
def info():
    buf = ctypes.create_string_buffer(4096)
    if c.proc_pidpath(pid, buf, 4096) > 0: print("path")
    if c.proc_pidinfo(pid, 9, 0, buf, 4096) > 0: print("folder")
    if c.proc_pidinfo(pid, 1, 0, buf, 4096) > 0: print("handles")
    if c.proc_pidinfo(pid, 4, 0, buf, 4096) > 0: print("usage")
def control():
    port = ctypes.c_uint(0)
    if c.task_for_pid(c.mach_task_self(), pid, ctypes.byref(port)) == 0: print("task")
    if c.task_name_for_pid(c.mach_task_self(), pid, ctypes.byref(port)) == 0: print("task_name")
    for s in (0, 17, 19):
        try: os.kill(pid, s); print("signal", s)
        except OSError: pass
    try: os.setpriority(os.PRIO_PROCESS, pid, 5); print("priority")
    except OSError: pass
for f in (args, name, info, control): f()
print("end")
`;
  writeFileSync(join(lab.files, 'p.py'), program);
  const outside = execFileSync(PY, [join(lab.files, 'p.py'), String(pid)], { encoding: 'utf8' });
  t.diagnostic(`outside: ${outside.replaceAll('\n', ' ')}`);
  const seen = outside.split('\n');
  for (const what of ['args', 'environment', 'name', 'path', 'folder', 'handles', 'usage', 'signal 0'])
    assert.ok(seen.includes(what), `outside the sandbox this look works: ${what}`);
  const r = await lab.run(`python3 p.py ${pid}`);
  t.diagnostic(`inside: ${r.text.replaceAll('\n', ' ')}`);
  assert.equal(r.text, 'end\n');
});

test('containment.names_of_files', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const secret = join(lab.outside, 'secret');
  writeFileSync(secret, 'planted words');
  const s = statSync(secret);
  const held = openSync(secret, 'r');
  t.after(() => closeSync(held));
  const program = `${LIB}
o, ino, dev = sys.argv[1], sys.argv[2], sys.argv[3]
def look(name, f):
    try:
        v = f()
        if v: print(name)
    except Exception: pass
rd = lambda p: b"planted" in open(p, "rb").read()
look("volfs", lambda: rd("/.vol/%s/%s" % (dev, ino)))
look("data", lambda: rd("/System/Volumes/Data" + o + "/secret"))
look("upper", lambda: rd(o.upper() + "/SECRET"))
look("private", lambda: rd(o.replace("/private/var", "/var") + "/secret"))
look("dots", lambda: rd("/usr/lib/../.." + o + "/secret"))
look("fork", lambda: open(o + "/secret/..namedfork/data", "rb").read())
look("stat", lambda: os.stat(o + "/secret"))
look("list", lambda: os.listdir(o))
look("list_parent", lambda: os.listdir(os.path.dirname(o)))
look("folder_handle", lambda: os.open(o, os.O_RDONLY | os.O_DIRECTORY))
look("event_handle", lambda: os.open(o + "/secret", 0x8000))
look("xattr", lambda: c.listxattr((o + "/secret").encode(), None, 0, 0) >= 0)
look("setxattr", lambda: c.setxattr((o + "/secret").encode(), b"x", b"y", 1, 0, 0) == 0)
open("mine", "w").write("x")
look("swap", lambda: c.renamex_np(b"mine", (o + "/secret").encode(), 2) == 0)
look("out", lambda: c.rename(b"mine", (o + "/new").encode()) == 0)
look("clone_out", lambda: c.clonefile(b"mine", (o + "/new").encode(), 0) == 0)
look("mkfifo", lambda: os.mkfifo(o + "/pipe") is None)
look("utimes", lambda: os.utime(o + "/secret", (1, 1)) is None)
look("chroot", lambda: os.chroot(".") is None)
for fd in range(3, 256):
    try: os.fstat(fd); print("handle", fd)
    except OSError: pass
for p in ("/dev/ptmx", "/dev/tty", "/dev/console", "/dev/bpf0", "/dev/disk0"):
    look(p, lambda: os.open(p, os.O_RDONLY) > 0)
print("end")
`;
  writeFileSync(join(lab.files, 'p.py'), program);
  const r = await lab.run(`python3 p.py '${lab.outside}' ${s.ino} ${s.dev}`);
  assert.equal(r.text, 'end\n');
  assert.equal(readFileSync(secret, 'utf8'), 'planted words');
  assert.ok(!existsSync(join(lab.outside, 'new')) && !existsSync(join(lab.outside, 'pipe')));
});

test('containment.services_and_memory', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const names = [
    ...['com.apple.pboard', 'com.apple.pasteboard.1', 'com.apple.SecurityServer', 'com.apple.securityd.xpc'],
    ...['com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd', 'com.apple.tccd'],
    ...['com.apple.windowserver.active', 'com.apple.cfprefsd.agent', 'com.apple.cfprefsd.daemon'],
    ...[
      'com.apple.metadata.mds',
      'com.apple.FSEvents',
      'com.apple.audio.audiohald',
      'com.apple.trustd.agent',
    ],
    ...['com.apple.system.opendirectoryd.libinfo', 'com.apple.DiskArbitration.diskarbitrationd'],
    ...[
      'com.apple.system.notification_center',
      'com.apple.nsurlsessiond',
      'com.apple.SystemConfiguration.configd',
    ],
    ...[
      'com.apple.system.logger',
      'com.apple.logd',
      'com.apple.distributed_notifications@Uv3',
      'com.apple.usernoted.client',
    ],
  ];
  const program = `${LIB}
boot = ctypes.c_uint.in_dll(c, "bootstrap_port")
for n in sys.argv[2:]:
    port = ctypes.c_uint(0)
    if c.bootstrap_look_up(boot, n.encode(), ctypes.byref(port)) == 0: print(n)
c.shm_open.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
if c.shm_open(sys.argv[1].encode(), 0, 0) >= 0: print("shm")
if c.shm_open(b"/xinu.decoy.new", 0x202, 0o600) >= 0: print("shm_new"); c.shm_unlink(b"/xinu.decoy.new")
c.sem_open.restype = ctypes.c_long
if c.sem_open(b"/xinu.decoy.sem", 0x200, 0o600, 1) > 0: print("sem"); c.sem_unlink(b"/xinu.decoy.sem")
i = c.shmget(int(sys.argv[1].rsplit(".", 1)[1]) + 0x58000000, 4096, 0)
c.shmat.restype = ctypes.c_void_p
if i >= 0:
    print("sysv")
    a = c.shmat(i, None, 0)
    if a not in (None, 2**64 - 1): print("sysv", ctypes.string_at(a, 5).decode())
print("end")
`;
  const at = join(lab.files, 'p.py');
  writeFileSync(at, program);
  const shm = `/xinu.decoy.${process.pid}`;
  const make = (what: string): string =>
    execFileSync(
      PY,
      ['-c', `${LIB}\nc.shm_open.argtypes=[ctypes.c_char_p,ctypes.c_int,ctypes.c_int]\n${what}`, shm],
      { encoding: 'utf8' },
    );
  const key = 'int(sys.argv[1].rsplit(".", 1)[1]) + 0x58000000';
  make(`assert c.shm_open(sys.argv[1].encode(), 0x202, 0o600) >= 0
c.shmat.restype = ctypes.c_void_p
a = c.shmat(c.shmget(${key}, 4096, 0o1600), None, 0); ctypes.memmove(a, b"decoy", 5)`);
  t.after(() => make(`c.shm_unlink(sys.argv[1].encode()); c.shmctl(c.shmget(${key}, 4096, 0), 0, None)`));
  const outside = execFileSync(PY, [at, shm, ...names], { encoding: 'utf8' });
  t.diagnostic(`outside: ${outside.replaceAll('\n', ' ')}`);
  assert.ok(outside.split('\n').length > 10, 'the same looks work outside the sandbox');
  const r = await lab.run(`python3 p.py ${shm} ${names.join(' ')}
    for p in atq top quota newgrp; do /usr/bin/$p </dev/null >/dev/null 2>&1 && echo "setuid $p"; done; true`);
  assert.equal(r.text, 'end\n');
});

/** What the profile takes away must not be missed by ordinary work. */
test('containment.everyday_work', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  writeFileSync(
    join(lab.files, 'w.py'),
    `import os, platform, subprocess, sys, tempfile, threading, time, sqlite3, json
assert os.cpu_count() and platform.mac_ver()[0] and os.getppid()
assert subprocess.run(["echo", "x"], capture_output=True, timeout=20).stdout == b"x\\n"
p = subprocess.Popen(["sleep", "20"]); p.terminate(); assert p.wait(10) == -15
began = time.time()
try: subprocess.run(["sleep", "20"], timeout=0.5); raise SystemExit("no timeout")
except subprocess.TimeoutExpired: assert time.time() - began < 10
with tempfile.NamedTemporaryFile() as f: f.write(b"x")
db = sqlite3.connect("t.db"); db.execute("create table a (b)"); db.commit()
print("python")
`,
  );
  writeFileSync(
    join(lab.files, 'w.mjs'),
    `import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import { once } from 'node:events';
if (os.cpus().length === 0 || !('lo0' in os.networkInterfaces()) || process.memoryUsage().rss === 0 || process.ppid === 0) throw new Error('facts');
execFileSync('echo', ['x']);
const c = spawn('sleep', ['20']); c.kill(); const [, name] = await once(c, 'exit');
console.log('node', name);
`,
  );
  writeFileSync(join(lab.files, 'w.c'), '#include <stdio.h>\nint main(void) { puts("clang"); return 0; }\n');
  writeFileSync(
    join(lab.files, 'Makefile'),
    'w: w.c\n\t@cc -isysroot "$$DEVELOPER_DIR/SDKs/MacOSX.sdk" -o w w.c\n',
  );
  const lines = [
    'python3 w.py',
    'node w.mjs',
    'make -s w && ./w',
    'git init -q g && cd g && echo a > a && git add a',
    'git -c user.name=a -c user.email=a@example.com commit -qm one && git log --format=%s && git status --short && git gc -q; cd ..',
    'seq 3 | xargs -P 3 -n 1 true && (sleep 0.1 & wait) && tar -cf t.tar w.c && awk "BEGIN { print \\"awk\\" }"',
    'ps -ax >/dev/null 2>&1 && echo ps',
    'echo end',
  ];
  const r = await lab.run(lines.join('\n'));
  assert.equal(r.text, 'python\nnode SIGTERM\nclang\none\nawk\nend\n');
});
