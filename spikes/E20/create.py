#!/usr/bin/env python3
"""Reads the new workbooks of `create.ts` back.     python3 -I create.py <workbook>..."""
import importlib.util
import json
import os
import re
import sys
import zipfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("check", os.path.join(os.path.dirname(os.path.abspath(__file__)), "check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)

WANT = {
    "A1": "Item", "H1": "Amount", "A2": "Lamp", "B2": "007", "C2": 4.0, "D2": 19.5, "E2": 0.25, "F2": 45351.0, "G2": True, "H2": 78.0,
    "A3": "Chair & <desk>", "B3": "=1+1", "C3": 2.0, "D3": 80.1, "E3": 0.5, "F3": 46022.0, "G3": False, "H3": 160.2,
}
for path in sys.argv[1:]:
    z = zipfile.ZipFile(path)
    everything = b"".join(z.read(n) for n in z.namelist())
    wrong = []
    for name, part in check.sheets(z).items():
        data = z.read(part)
        cells, strings = check.cells(data), check.shared_strings(z)
        for ref, want in WANT.items():
            got = check.value(data, cells[ref], strings) if ref in cells else None
            if not check.equal(got, want):
                wrong.append([name, ref, got, want])
        if cells["B3"][6] or not cells["H2"][6]:
            wrong.append([name, "text became a formula, or a formula text"])
        if b"<pane" not in data or not any("tables/" in t for t, _ in check.relations(z, part).values()):
            wrong.append([name, "no fixed header or no table"])
    print(json.dumps({
        "file": os.path.basename(path), "parts": len(z.namelist()), "bytes": os.path.getsize(path), "sheets": len(check.sheets(z)),
        "wrong": wrong, "outside": len(re.findall(rb'TargetMode="External"|externalLink|connections\.xml|vbaProject', everything)),
        "formats": sorted({m.decode() for m in re.findall(rb'formatCode="([^"]*)"', z.read("xl/styles.xml"))}),
    }))
