#!/usr/bin/env python3
"""pack.py pack|unpack <disk image>: keeps a guest that is off in less space, without needing more on the way.

Each piece of 128 MB is packed into <image>.packed/, written through, read back and compared, and only then is its place in
the image given back to the disk. `unpack` puts the pieces back, checks each, and removes them. Both can go on after a stop.
Needs Python 3.14 (zstd is part of it)."""
import fcntl, hashlib, os, struct, sys
from compression import zstd

PIECE, BLOCK, PUNCH = 128 << 20, 4096, 99  # F_PUNCHHOLE
what, image = sys.argv[1:3]
folder = image + ".packed"
os.makedirs(folder, 0o700, exist_ok=True)
disk = os.open(image, os.O_RDWR | getattr(os, "O_EXLOCK", 0) | os.O_NONBLOCK)
size = os.fstat(disk).st_size
before = after = 0


def through(path, data):
    with open(path + ".new", "wb") as f:
        f.write(data)
        f.flush()
        fcntl.fcntl(f.fileno(), fcntl.F_FULLFSYNC)
    os.rename(path + ".new", path)


for at in range(0, size, PIECE):
    path = f"{folder}/{at // PIECE:04d}"
    if what == "pack":
        data = os.pread(disk, min(PIECE, size - at), at)
        if not data.strip(b"\0"):
            continue
        assert not os.path.exists(path), f"{path} is there and its place is not empty"
        digest = hashlib.sha256(data).digest()
        packed = digest + zstd.compress(data, level=6)
        through(path, packed)
        with open(path, "rb") as f:
            back = f.read()
        assert back[:32] == digest and hashlib.sha256(zstd.decompress(back[32:])).digest() == digest, path
        fcntl.fcntl(disk, PUNCH, struct.pack("=IIqq", 0, 0, at, len(data) // BLOCK * BLOCK))
        before, after = before + len(data), after + len(packed)
    elif os.path.exists(path):
        with open(path, "rb") as f:
            back = f.read()
        data = zstd.decompress(back[32:])
        assert hashlib.sha256(data).digest() == back[:32], path
        for i in range(0, len(data), 1 << 20):  # empty parts stay empty
            part = data[i : i + (1 << 20)]
            if part.strip(b"\0"):
                os.pwrite(disk, part, at + i)
        os.fsync(disk)
        assert hashlib.sha256(os.pread(disk, len(data), at)).digest() == back[:32], path
        os.unlink(path)
print(what, "done", before // 10**6, "MB of pieces, now", after // 10**6, "MB")
