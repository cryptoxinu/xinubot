"""Q8: can this account read the environment of a process? Prints counts and never a name or a value.

  python3 -I environment.py own          a process of this account, started here with one made-up variable
  python3 -I environment.py others       every process of other accounts, as a count of those that gave theirs away

`others` is for a second standard account of the owner's sitting, or for a development Mac; not for a shared host.
"""
import ctypes, os, struct, subprocess, sys

libc = ctypes.CDLL(None, use_errno=True)
CTL_KERN, KERN_PROCARGS2 = 1, 49


def variables(pid):
    """Number of strings after the arguments, or the error's name."""
    mib = (ctypes.c_int * 3)(CTL_KERN, KERN_PROCARGS2, pid)
    size = ctypes.c_size_t(1 << 20)
    buf = ctypes.create_string_buffer(size.value)
    if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0:
        return os.strerror(ctypes.get_errno())
    raw = buf.raw[: size.value]
    argc = struct.unpack("i", raw[:4])[0]
    parts = [p for p in raw[4:].split(b"\0") if p]
    # The first is the path of the program; the system adds a few of its own, which hold no owner's variable.
    rest = parts[1 + argc :]
    return sum(1 for p in rest if b"=" in p and not p.startswith((b"ptr_munge=", b"main_stack=", b"executable_", b"dyld_", b"stack_guard=", b"malloc_entropy=", b"th_port=", b"arm64e_abi=", b"pfz=", b"security_config=", b"shared_cache")))


def through_ps(pid):
    out = subprocess.run(["/bin/ps", "-Eww", "-o", "command=", "-p", str(pid)], capture_output=True, text=True).stdout
    return "XINU_SPIKE=" in out or " PATH=" in out or " HOME=" in out


me = os.getuid()
if sys.argv[1:] == ["own"]:
    p = subprocess.Popen([sys.executable, "-I", "-c", "import time; time.sleep(5)"], env={"XINU_SPIKE": "made-up"})
    s = subprocess.Popen(["/bin/sleep", "5"], env={"XINU_SPIKE": "made-up"})
    import time; time.sleep(0.5)
    for name, q in (("an ordinary program", p), ("a program of the system", s)):
        print(f"{name} of this account: variables {variables(q.pid)}; seen with ps: {through_ps(q.pid)}")
        q.kill()
elif sys.argv[1:] == ["others"]:
    rows = subprocess.run(["/bin/ps", "-axo", "pid=,uid="], capture_output=True, text=True).stdout.split("\n")
    pids = [int(r.split()[0]) for r in rows if r.strip() and int(r.split()[1]) != me]
    answers = [variables(p) for p in pids]
    errors = {a: answers.count(a) for a in answers if isinstance(a, str)}
    print(f"{len(pids)} processes of other accounts: {sum(1 for a in answers if isinstance(a, int) and a > 0)} gave variables, errors {errors}")
    print(f"seen with ps: {sum(through_ps(p) for p in pids)}")
else:
    sys.exit(__doc__)
