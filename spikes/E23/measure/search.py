"""Which files hold a word, as it is or in the two-byte form of the web engine's databases.

search.py <newer than this file, or -> <word>[,<word>...] <file or folder>...   Prints one line for each find."""
import os
import sys


def holds(path, wanted):
    longest = max(map(len, wanted))
    tail = b''
    try:
        with open(path, 'rb') as f:
            while block := f.read(8 << 20):
                block = tail + block
                if any(w in block for w in wanted):
                    return True
                tail = block[-longest:]
    except OSError:
        return False
    return False


def files(root):
    if os.path.isfile(root):
        yield root
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.isfile(path) and not os.path.islink(path):
                yield path


newer, words, *roots = sys.argv[1:]
since = 0 if newer == '-' else os.stat(newer).st_mtime
wanted = [form for w in words.split(',') for form in (w.encode(), w.encode('utf-16-le'))]
looked = found = 0
for root in roots:
    for path in files(root):
        try:
            if os.stat(path).st_mtime < since:
                continue
        except OSError:
            continue
        looked += 1
        if holds(path, wanted):
            found += 1
            print('FOUND', os.path.relpath(path, root) if os.path.isdir(root) else os.path.basename(path))
print(f'LOOKED {looked} FOUND {found}')
