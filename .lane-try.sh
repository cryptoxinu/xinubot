bad=0
P=apps/shared/Packages; S=$P/XinuSync/Sources/XinuSync
t() { swift test --package-path "$P/$1" ${2:+--filter "$2"} 2>&1 | grep -E 'atal error|error:|✘|Test run with|warning: var|films that stand still' | sort -u | cut -c1-300 | head -60; return "${PIPESTATUS[0]}"; }
for n in 1 2 3; do t XinuSync || bad=1; t XinuStore || bad=1; done
t XinuStore || bad=1
t XinuLink || bad=1
without() { # name, package, filter, file, sed
  echo "== without $1, which has to fail"
  sed -i '' "$5" "$S/$4"
  if git diff --quiet -- "$S/$4"; then echo "NOTHING CHANGED: $1"; bad=1; fi
  t "$2" "$3" && { echo "STILL PASSES: $1"; bad=1; }
  git show "HEAD:$S/$4" > "$S/$4"
}
if true; then
  echo "== without the repair of the crash, which has to fail"
  G=$P/XinuStore/Sources/XinuStore/Files.swift
  python3 - "$G" <<'PY'
import re,sys
p=sys.argv[1]; s=open(p).read()
s,n=re.subn(r"    for place in \[own, seen\] \{.*?\n    return nil\n", "    return [own, seen].compactMap { url(sha, in: $0) }.lazy.compactMap {\n      try? Data(contentsOf: $0, options: .mappedIfSafe)\n    }.first\n", s, count=1, flags=re.S)
assert n==1
open(p,"w").write(s)
PY
  t XinuStore aFileThatMoves && { echo "STILL PASSES: the crash"; bad=1; }
  git show "HEAD:$G" > "$G"
fi
exit $bad
