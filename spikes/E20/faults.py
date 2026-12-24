#!/usr/bin/env python3
"""Plants one fault at a time in a clean edit and asks whether `check.py` sees it.

    python3 -I faults.py <before> <clean edit> <case.json>
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

before, clean, case = sys.argv[1:]
SHEET, STRINGS, BOOK = "xl/worksheets/sheet1.xml", "xl/sharedStrings.xml", "xl/workbook.xml"


def swap(part, old, new):
    def change(parts):
        assert old in parts[part], old
        parts[part] = parts[part].replace(old, new, 1)
    return change


def reorder(parts):
    parts["xl/styles.xml"] = parts.pop("xl/styles.xml")


FAULTS = {
    "nothing (must be clean)": lambda parts: None,
    "format dropped from another cell": swap(SHEET, b'<c r="C4" s="2">', b'<c r="C4">'),
    "format dropped from a dependant": swap(SHEET, b'<c r="D3" s="2">', b'<c r="D3">'),
    "formula of a dependant changed": swap(SHEET, b"<f>B3*C3</f>", b"<f>B3*C4</f>"),
    "stored value of another cell changed": swap(SHEET, b"<v>240</v>", b"<v>241</v>"),
    "last digit of a stored value": swap(SHEET, b"<v>19.5</v>", b"<v>19.500000000000004</v>"),
    "existing shared string changed": swap(STRINGS, b">Lamp<", b">lamp<"),
    "shared string put in front": swap(STRINGS, b"<si>", b"<si><t>new</t></si><si>"),
    "space between two rows": swap(SHEET, b'</row><row r="3"', b'</row> <row r="3"'),
    "named cell with another number": swap(SHEET, b"<v>7.5</v>", b"<v>7.6</v>"),
    "cell lost": swap(SHEET, b'<c r="C4" s="2"><v>240</v></c>', b""),
    "chart changed": swap("xl/charts/chart1.xml", b"<c:v>160</c:v>", b"<c:v>600</c:v>"),
    "no calculation flag": swap(BOOK, b' fullCalcOnLoad="1"', b""),
    "other calculation setting": swap(BOOK, b'calcId="191029"', b'calcId="191029" iterate="1"'),
    "dependant left with its old value": swap(SHEET, b"<f>B3*C3</f>", b"<f>B3*C3</f><v>160</v>"),
    "part lost": lambda parts: parts.pop("xl/drawings/drawing1.xml"),
    "part added": lambda parts: parts.update({"xl/extra.xml": b"<x/>"}),
    "parts in another order": reorder,
}
missed = 0
for name, change in FAULTS.items():
    with zipfile.ZipFile(clean) as z:
        parts = {n: z.read(n) for n in z.namelist()}
    change(parts)
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "x.xlsx")
        with zipfile.ZipFile(path, "w") as z:
            for n, data in parts.items():
                z.writestr(n, data)
        ran = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "check.py"), before, path, case], capture_output=True, text=True)
    r = json.loads(ran.stdout) if ran.returncode == 0 else {"unexplainedCount": 1, "wrongCount": 1, "partsEqual": False, "readBack": False}
    seen = not (r["unexplainedCount"] == 0 and r["wrongCount"] == 0 and r["partsEqual"] and r["readBack"])
    right = seen != name.startswith("nothing")
    missed += not right
    print("ok  " if right else "MISS", name)
print(f"{len(FAULTS) - 1} faults planted, {missed} missed")
sys.exit(missed > 0)
