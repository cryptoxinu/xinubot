#!/usr/bin/env python3
"""Checks the parts of a workbook against the published schema (ISO/IEC 29500, transitional), with xmllint.

    python3 -I schema.py <folder of .xsd files> <workbook>...

It cannot say that Excel opens the file: Excel asks for more than the schema does.
"""
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

SKIP = re.compile(r"(^customXml/|\.rels$|^\[Content_Types\]|^docProps/|/theme/|slicer|^_xmlsignatures|metadata\.xml)")


def errors(xsd, path):
    z, found, checked = zipfile.ZipFile(path), [], 0
    for name in z.namelist():
        data = z.read(name)
        if not name.endswith(".xml") or SKIP.search(name) or len(data) > 5_000_000:
            continue
        root = "dml-chart.xsd" if "/charts/" in name else "dml-spreadsheetDrawing.xsd" if "/drawings/" in name else "sml.xsd"
        if b"AlternateContent" in data:  # markup that the schema does not know
            continue
        data = data.replace(b' xml:space="preserve"', b'')  # Excel writes it; this schema leaves it out
        with tempfile.NamedTemporaryFile(suffix=".xml") as f:
            f.write(data)
            f.flush()
            ran = subprocess.run(["xmllint", "--nonet", "--noout", "--schema", str(xsd / root), f.name], capture_output=True, text=True)
        checked += 1
        if ran.returncode:
            found.append((name, re.sub(r"^\S+:\d+: |\{[^}]*\}", "", ran.stderr.splitlines()[0])[:240]))
    return checked, found


total = bad = 0
for file in sys.argv[2:]:
    checked, found = errors(Path(sys.argv[1]), file)
    total += checked
    bad += len(found)
    for name, why in found:
        print(Path(file).name, name, why)
print(f"{len(sys.argv) - 2} files, {total} parts checked, {bad} against the schema")
