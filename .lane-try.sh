cd apps/mac/Packages
bad=0
for p in Backup HelperCore DaemonHost; do
  swift test --package-path $p > "$OUT/$p.txt" 2>&1 || { bad=1; echo "error: $p"; }
  grep -E "✘|Test run with|error:" "$OUT/$p.txt" | tail -20
done
# As before the repair: nobody tells the daemon later.
sed -i '' 's/guard let place = parts.memory.load(), place.owesTelling == true,/guard false, let place = parts.memory.load(), place.owesTelling == true,/' Backup/Sources/Windows/BackupModel.swift
git diff --stat
swift test --package-path Backup --filter backup-window > "$OUT/without.txt" 2>&1 || true
echo "without the repair:"; grep -E "✘ Test|Test run with" "$OUT/without.txt" | tail -20
exit $bad
