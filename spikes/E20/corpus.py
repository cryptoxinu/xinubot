#!/usr/bin/env python3
"""Real workbooks beside the fixtures: which cells to edit, and what came of it. Shares only `check.py`.

    python3 -I corpus.py pick <folder> <out.json>
    python3 -I corpus.py judge <work folder>
"""
import importlib.util
import json
import multiprocessing
import os
import posixpath
import random
import re
import sys
import zipfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("check", os.path.join(os.path.dirname(os.path.abspath(__file__)), "check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)
VOLATILE = re.compile(r"\b(TODAY|NOW|RAND|RANDBETWEEN|OFFSET|INDIRECT|CELL|INFO)\(", re.I)


def tables(z):
    for name, part in check.sheets(z).items():
        if part in z.namelist() and "/worksheets/" in part:
            yield name, part, z.read(part)


def pick(folder, out):
    random.seed(20)
    plan = []
    for file in sorted(os.listdir(folder)):
        try:
            z = zipfile.ZipFile(os.path.join(folder, file))
            numbers, texts, formulas = [], [], 0
            for name, _part, data in tables(z):
                for ref, c in check.cells(data).items():
                    formulas += c[6]
                    if c[6] or c[4] is None:
                        continue
                    kind = c[2].get("t", "n")
                    (numbers if kind == "n" else texts if kind == "s" else []).append((name, ref))
        except Exception as error:  # a file the checker cannot read is left out, and said
            plan.append({"file": file, "skipped": repr(error)[:100]})
            continue
        edits = [{"sheet": s, "ref": r, "value": {"n": "8641.5"}} for s, r in random.sample(numbers, min(8, len(numbers)))]
        edits += [{"sheet": s, "ref": r, "value": "E20 <text> & more"} for s, r in random.sample(texts, min(4, len(texts)))]
        many = random.sample(numbers, min(60, len(numbers))) if formulas else []
        plan.append({"file": file, "formulas": formulas, "edits": edits, "many": many})
    json.dump(plan, open(out, "w"), indent=1)


def values(path):
    z = zipfile.ZipFile(path)
    strings = check.shared_strings(z)
    out = {}
    for name, _part, data in tables(z):
        for ref, c in check.cells(data).items():
            text = b""
            if c[6]:
                m = re.search(rb"<(?:\w+:)?f\b[^>]*>([^<]*)<", data[c[0]:c[1]])
                text = m.group(1) if m else b""
            out[f"{name}!{ref}"] = (check.value(data, c, strings), c[6], text.decode("utf-8", "replace"))
    return out


def differ(x, y):
    if isinstance(x, float) and isinstance(y, float):  # 14 digits: Excel shows 15 and rounds at the last
        return abs(x - y) > 1e-14 * max(abs(x), abs(y), 1e-300)
    return x != y


def judge(work):
    results = json.load(open(os.path.join(work, "corpus-runs.json")))
    with multiprocessing.Pool(2) as pool:  # a file at a time, two at once
        reports = pool.starmap(judge_file, [(work, r) for r in results], chunksize=1)
    report = reports[0]
    for other in reports[1:]:
        add(report, other)
    json.dump(report, open(os.path.join(work, "corpus-report.json"), "w"), indent=1, default=str)
    print(json.dumps({k: v for k, v in report.items() if k != "oracle"}, indent=1, default=str)[:6000])
    o = report["oracle"]
    print("oracle", o["files"], o["formulas"], o["agree"], len(o["differ"]), "volatile", o["volatile"])


def add(into, other):
    for k, v in other.items():
        if isinstance(v, dict):
            add(into.setdefault(k, {}), v)
        else:
            into[k] = into[k] + v if k in into else v


def judge_file(work, r):
    source = os.path.join(work, "corpus", "f")
    report = {"files": 0, "library": {}, "oracle": {"files": 0, "formulas": 0, "agree": 0, "differ": [], "volatile": 0}, "patch": {}, "missed": [], "pairs": 0, "extra": 0, "slack": 0}
    count = lambda table, k: table.__setitem__(k, table.get(k, 0) + 1)
    unclean = []
    path = os.path.join(source, r["file"])
    report["files"] += 1
    base = None
    old = values(path)
    if r["baseline"]["ok"]:
        base = values(r["baseline"]["out"])
        has = [k for k, v in old.items() if v[1] and v[0] is not None]
        if has:
            report["oracle"]["files"] += 1
        for k in has:
            if VOLATILE.search(old[k][2]):
                report["oracle"]["volatile"] += 1
                continue
            report["oracle"]["formulas"] += 1
            if differ(old[k][0], base[k][0]):
                report["oracle"]["differ"].append([r["file"], k, old[k][2][:90], old[k][0], base[k][0]])
            else:
                report["oracle"]["agree"] += 1
    count(report["library"], "opened" if r["baseline"]["ok"] else r["baseline"]["why"][:110])
    for e in r["edits"]:
        p, f = e["patch"], e["formualizer"]
        count(report["patch"], "edited" if p["ok"] else re.sub(r"name .*", "name ...", p["why"])[:90])
        if p["ok"]:
            case = {"changes": [e["change"]], "derived": {k: "?" for k in p["derived"]}, "manifest": p["manifest"]}
            with open(os.path.join(work, f"corpus-case-{os.getpid()}.json"), "w") as h:
                json.dump(case, h)
            sys.argv = ["check", path, p["out"], h.name]
            import contextlib
            import io
            buffer = io.StringIO()
            try:
                with contextlib.redirect_stdout(buffer):
                    check.main()
                c = json.loads(buffer.getvalue())
                if c["unexplainedCount"] or c["wrongCount"] or not c["partsEqual"] or not c["readBack"]:
                    unclean.append([r["file"], e["change"], c["unexplained"][:2], c["wrong"][:2]])
            except Exception as error:
                unclean.append([r["file"], e["change"], repr(error)[:200]])
        if p["ok"] and f["ok"] and base is not None:
            report["pairs"] += 1
            new = values(f["out"])
            named = f"{e['change']['sheet']}!{e['change']['ref']}"
            moved = {k for k, v in new.items() if k in base and k != named and v[0] != base[k][0] and not VOLATILE.search(old.get(k, (0, 0, ""))[2])}
            cleared = set(p["derived"])
            for k in sorted(moved - cleared):
                if k in old and old[k][0] is not None:
                    report["missed"].append([r["file"], named, k, old[k][2][:90]])
            report["extra"] += len(moved)
            report["slack"] += len(cleared)
    report["unclean"] = unclean
    return report


if __name__ == "__main__":
    pick(*sys.argv[2:]) if sys.argv[1] == "pick" else judge(sys.argv[2])
