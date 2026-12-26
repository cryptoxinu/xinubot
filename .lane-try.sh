P=apps/shared/Packages/XinuStore; bad=0
for i in 1 2 3; do swift test --package-path $P --filter FileGoesTests || { bad=1; echo "REPAIRED $i FAILED"; }; done
swift test --package-path $P || { bad=1; echo "PACKAGE FAILED"; }
git fetch -q --depth=2 origin "$(git rev-parse HEAD)" 2>/dev/null || true
python3 - <<'P2'
import re
p='apps/shared/Packages/XinuStore/Sources/XinuStore/Files.swift'; s=open(p).read()
a=s.index("    // Each place is asked once"); b=s.index("  /// Where the file lies")
s=s[:a]+"""    return [own, seen].compactMap { url(sha, in: $0) }.lazy.compactMap {
      try? Data(contentsOf: $0, options: .mappedIfSafe)
    }.first
  }

"""+s[b:]
open(p,'w').write(s)
P2
red=0; for i in 1 2 3; do swift test --package-path $P --filter FileGoesTests || red=$((red+1)); done
echo "OLD CODE red in $red of 3"
[ $bad = 0 ] && [ $red -gt 0 ]
