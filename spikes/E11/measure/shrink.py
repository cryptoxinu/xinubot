"""shrink.py <image> <folder of temporary files>: keeps the disk above its floor while a guest is made. Gives the blocks
of our own copy of Apple's image back: first the parts no guest uses, then the packed parts, once the installer has
unpacked them into its own folder. The image is worthless afterwards. Ends when `shrink.stop` appears beside the image."""
import fcntl, glob, os, plistlib, struct, sys, time, zipfile

F_PUNCHHOLE, BLOCK = 99, 4096
image, temp = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(image)
manifest = plistlib.loads(z.read('BuildManifest.plist'))
guest = set()
for b in manifest['BuildIdentities']:
    if not b['Info'].get('DeviceClass', '').lower().startswith('vma2'):
        continue
    for c in b['Manifest'].values():
        path = c.get('Info', {}).get('Path')
        if path:
            guest.add(path)
fd = os.open(image, os.O_RDWR)


def data(e):
    os.lseek(fd, e.header_offset, 0)
    n, x = struct.unpack('<HH', os.read(fd, 30)[26:30])
    return e.header_offset + 30 + n + x


def punch(start, end):
    start, end = -(-start // BLOCK) * BLOCK, end // BLOCK * BLOCK
    if end > start:
        fcntl.fcntl(fd, F_PUNCHHOLE, struct.pack('IIqq', 0, 0, start, end - start))


for e in z.infolist():
    if e.file_size > 100 << 20 and e.filename.endswith('.aea') and e.filename not in guest:
        punch(data(e), data(e) + e.compress_size)
        print('not for a guest:', e.filename, e.compress_size >> 20, 'MB', flush=True)
big = {e.filename: e for e in z.infolist() if e.compress_type != 0 and e.compress_size > 100 << 20}
while big and not os.path.exists(os.path.join(os.path.dirname(image) or '.', 'shrink.stop')):
    for d in glob.glob(f'{temp}/com.apple.Virtualization.Installation.*/IpswExtract.*'):
        if os.stat(d).st_mtime < time.time() - 1800:
            continue
        for name, e in list(big.items()):
            out = os.path.join(d, name)
            if os.path.exists(out) and os.stat(out).st_size == e.file_size:
                punch(data(e), data(e) + e.compress_size)
                print('unpacked already:', name, e.compress_size >> 20, 'MB', flush=True)
                del big[name]
    time.sleep(1)
