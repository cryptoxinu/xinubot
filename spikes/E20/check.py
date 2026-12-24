#!/usr/bin/env python3
"""The independent checker of E20: standard library only, no line shared with a candidate or with the fixtures.

    python3 -I check.py <before> <after> <case.json>     prints one JSON object

It unpacks both files, cuts out what the case allows to differ, and counts every other byte that differs.
"""
import json
import posixpath
import re
import sys
import zipfile
from xml.parsers import expat

MAIN = ("http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main")
TAG = re.compile(rb"<[^>\"']*(?:\"[^\"]*\"[^>\"']*|'[^']*'[^>\"']*)*>")


def elements(data, wanted):
    """Yield (local name, attributes, start, end of the opening tag, end) of the wanted main elements, as they close."""
    parser = expat.ParserCreate(namespace_separator=" ")
    open_, out = [], []

    def start(name, attrs):
        space, _, local = name.rpartition(" ")
        at = parser.CurrentByteIndex
        open_.append((local, attrs, at) if local in wanted and space in MAIN else None)

    def end(_name):
        item = open_.pop()
        if item is None:
            return
        local, attrs, at = item
        head = TAG.match(data, at).end()
        if data[head - 2:head] == b"/>":
            stop = head
        else:
            stop = data.index(b">", parser.CurrentByteIndex) + 1
        out.append((local, attrs, at, head, stop))

    parser.StartElementHandler, parser.EndElementHandler = start, end
    parser.Parse(data, True)
    return out


def relations(z, part):
    folder, name = posixpath.split(part)
    path = posixpath.join(folder, "_rels", name + ".rels")
    if path not in z.namelist():
        return {}
    found = {}

    def start(name, a):
        if name.rpartition(" ")[2] == "Relationship":
            target = a["Target"]
            inside = a.get("TargetMode") != "External"
            if inside:
                target = target[1:] if target.startswith("/") else posixpath.normpath(posixpath.join(folder, target))
            found[a["Id"]] = (target, inside)

    p = expat.ParserCreate(namespace_separator=" ")
    p.StartElementHandler = start
    p.Parse(z.read(path), True)
    return found


def sheets(z):
    links = relations(z, "xl/workbook.xml")
    out = {}

    def start(name, a):
        if name.rpartition(" ")[2] == "sheet":
            rid = next(v for k, v in a.items() if k.endswith(" id"))
            out[a["name"]] = links[rid][0]

    p = expat.ParserCreate(namespace_separator=" ")
    p.StartElementHandler = start
    p.Parse(z.read("xl/workbook.xml"), True)
    return out


def text_of(xml):
    """The text of the t elements of one string, without phonetic text."""
    out, state = [], {"t": 0, "rPh": 0}

    def start(name, _a):
        local = name.rpartition(":")[2]
        if local in state:
            state[local] += 1

    def end(name):
        local = name.rpartition(":")[2]
        if local in state:
            state[local] -= 1

    def data(s):
        if state["t"] and not state["rPh"]:
            out.append(s)

    p = expat.ParserCreate()
    p.StartElementHandler, p.EndElementHandler, p.CharacterDataHandler = start, end, data
    p.Parse(xml, True)
    return "".join(out)


def cells(data):
    """ref -> its spans: (start, end, attributes, end of the opening tag, span of v or None, span of is, has a formula)"""
    out, inner = {}, []
    for local, a, at, head, stop in elements(data, {"c", "v", "is", "f"}):
        if local != "c":
            inner.append((local, at, head, stop))
            continue
        mine = {k: (s, h, e) for k, s, h, e in inner if s > at}
        inner.clear()
        out[a["r"]] = (at, stop, a, head, mine.get("v"), mine.get("is"), "f" in mine)
    return out


def value(data, cell, strings):
    _at, _stop, a, _head, v, inline, _f = cell
    kind = a.get("t", "n")
    if inline:
        return text_of(data[inline[0]:inline[2]])
    if v is None or data[v[0]:v[1]].endswith(b"/>"):
        return None
    raw = data[v[1]:data.rindex(b"</", v[0], v[2])].decode("utf-8")
    for a_, b_ in (("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&apos;", "'"), ("&amp;", "&")):
        raw = raw.replace(a_, b_)
    if kind == "s":
        return strings()[int(raw)]
    if kind == "b":
        return raw == "1"
    return raw if kind in ("str", "e", "d") else float(raw)


def shared_strings(z):
    memo = []

    def get():
        if not memo:
            data = z.read("xl/sharedStrings.xml")
            memo.append([text_of(data[s:e]) for _l, _a, s, _h, e in elements(data, {"si"})])
        return memo[0]

    return get


def same_number(x, y):
    if x == y:
        return True
    return abs(x - y) <= 1e-15 * max(abs(x), abs(y)) * 5


def equal(got, want):
    if isinstance(want, bool) or isinstance(got, bool):
        return got is want
    if isinstance(want, (int, float)) and isinstance(got, float):
        return same_number(got, float(want))
    return got == want


def attributes_without_type(data, cell):
    return re.sub(rb"\s+t=(\"[^\"]*\"|'[^']*')", b"", data[cell[0]:cell[3]]).rstrip(b"/> ")


def pieces(data, table, named, derived):
    """The part as pieces with the allowed spans cut out: [(label, bytes)]"""
    out, at = [], 0
    for ref, cell in table.items():
        gap = data[at:cell[0]]
        if ref in named:
            out.append((None, gap))
            out.append((ref, attributes_without_type(data, cell)))
        elif ref in derived:
            v = cell[4]
            body = data[cell[3]:cell[1]] if v is None else data[cell[3]:v[0]] + data[v[2]:cell[1]]
            out.append((None, gap))
            out.append((ref, attributes_without_type(data, cell) + body.replace(b"</c>", b"")))
        else:
            out.append((None, gap))
            out.append((ref, data[cell[0]:cell[1]]))
        at = cell[1]
    out.append((None, data[at:]))
    return out


def compare_sheet(name, old, new, named, derived, report):
    a, b = cells(old), cells(new)
    added = [r for r in b if r not in a]
    lost = [r for r in a if r not in b]
    for ref in lost:
        report["unexplained"].append([name, ref, a[ref][1] - a[ref][0], "cell lost"])
    for ref in added:
        if ref in named:
            report["notes"].append(f"{name}!{ref}: new cell element")
        else:
            report["unexplained"].append([name, ref, b[ref][1] - b[ref][0], "cell added"])
    if added:  # cut the new elements out, then compare as before
        for ref in sorted(added, key=lambda r: -b[r][0]):
            new = new[:b[ref][0]] + new[b[ref][1]:]
        b = cells(new)
    if lost:
        return a, b, new
    left, right = pieces(old, a, named, derived), pieces(new, b, named, derived)
    for (ref, x), (_r, y) in zip(left, right):
        if x != y:
            report["unexplained"].append([name, ref or "between cells", max(len(x), len(y)), f"{x[-60:]!r} -> {y[-60:]!r}"])
    return a, b, new


def compare_workbook(old, new, report):
    def cut(data):
        found = [(s, e, a) for _l, a, s, _h, e in elements(data, {"calcPr"})]
        if not found:
            return data, {}
        s, e, a = found[0]
        return data[:s] + data[e:], a

    x, before = cut(old)
    y, after = cut(new)
    other = {k: v for k, v in after.items() if k != "fullCalcOnLoad"} != {k: v for k, v in before.items() if k != "fullCalcOnLoad"}
    if x != y or other:
        report["unexplained"].append(["xl/workbook.xml", "", max(len(x), len(y)), "more than the calculation flag"])


def check_manifest(before, after, manifest, changed, report):
    """The stated spans alone turn the old part into the new one, and no other part changed."""
    if set(changed) != {m["part"] for m in manifest}:
        report["wrong"].append(["manifest", "parts not stated"])
    for name in changed:
        old, new, out, at = before.read(name), after.read(name), [], 0
        for m in sorted((m for m in manifest if m["part"] == name), key=lambda m: m["now"]):
            out += [old[at:m["was"][0]], new[m["now"][0]:m["now"][1]]]
            at = m["was"][1]
        if b"".join(out) + old[at:] != new:
            report["wrong"].append([name, "the manifest does not explain the part"])


def main():
    before, after, case = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2]), json.loads(open(sys.argv[3]).read())
    report = {"unexplained": [], "wrong": [], "notes": [], "removed": 0, "written": 0, "exact": 0, "readBack": True}
    x, y = before.namelist(), after.namelist()
    report["partsEqual"] = x == y
    if x != y:
        report["notes"].append(f"parts: lost {sorted(set(x) - set(y))}, new {sorted(set(y) - set(x))}")
    if after.testzip() is not None:
        report["wrong"].append(["zip", "damaged member"])
    where = sheets(before)
    named, derived = {}, {}
    for c in case["changes"]:
        named.setdefault(where[c["sheet"]], {})[c["ref"]] = c["value"]
    for key, want in case["derived"].items():
        sheet, _, ref = key.rpartition("!")
        derived.setdefault(where[sheet], {})[ref] = want
    changed = []
    for name in x:
        if name not in y:
            continue
        old, new = before.read(name), after.read(name)
        touched = name in named or name in derived
        if old == new and not touched:
            continue
        if old != new:
            changed.append(name)
        if name in where.values():
            mine, theirs = named.get(name, {}), derived.get(name, {})
            a = compare_sheet(name, old, new, mine, theirs, report)[0]
            now, strings = cells(new), shared_strings(after)
            for ref, want in mine.items():
                got = value(new, now[ref], strings) if ref in now else None
                want = float(want["n"]) if isinstance(want, dict) else want
                if not (got is want or equal(got, want)) or ref in now and now[ref][6]:
                    report["readBack"] = False
                    report["wrong"].append([f"{name}!{ref}", got, want])
            for ref, want in theirs.items():
                got = value(new, now[ref], strings)
                if got is None:
                    report["removed"] += 1
                    continue
                report["written"] += 1
                if want == "?" or not equal(got, want):
                    old_value = value(old, a[ref], shared_strings(before))
                    report["wrong"].append([f"{name}!{ref}", got, want, "left as it was" if got == old_value else "written"])
                elif got == want:
                    report["exact"] += 1
        elif name == "xl/workbook.xml":
            compare_workbook(old, new, report)
        elif name == "xl/sharedStrings.xml":
            end = old.rindex(b"</")
            if not (new.startswith(old[:end]) and new.endswith(old[end:])):
                report["unexplained"].append([name, "", max(len(old), len(new)), "more than strings at the end"])
        else:
            report["unexplained"].append([name, "", max(len(old), len(new)), "part changed"])
    flag = [a for _l, a, _s, _h, _e in elements(after.read("xl/workbook.xml"), {"calcPr"})]
    report["flag"] = bool(flag) and flag[0].get("fullCalcOnLoad") in ("1", "true")
    if report["removed"] and not report["flag"]:
        report["wrong"].append(["xl/workbook.xml", "values removed and no flag"])
    for name in changed:
        if name.endswith((".xml", ".rels", ".vml")):
            expat.ParserCreate().Parse(after.read(name), True)
    for name in y:
        if name.endswith(".rels"):
            owner = posixpath.join(posixpath.dirname(posixpath.dirname(name)), posixpath.basename(name)[:-5])
            for target, inside in relations(after, owner).values():
                if inside and target not in y and (target in x or name not in x):
                    report["wrong"].append([name, f"relation to nowhere: {target}"])
    if case.get("manifest") is not None:
        check_manifest(before, after, case["manifest"], changed, report)
    report["changedParts"] = changed
    report["unexplainedBytes"] = sum(u[2] for u in report["unexplained"])
    for key in ("unexplained", "wrong"):
        report[key + "Count"] = len(report[key])
        report[key] = report[key][:6]
    print(json.dumps(report))


if __name__ == "__main__":
    main()
