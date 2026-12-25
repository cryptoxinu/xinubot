git fetch -q --depth 1 origin cad4a4cbc9a18b6e5918d0397eb109e50488715c
cd apps/mac/Packages
bad=0
say() { grep -E "✘ Test|Test run with|error:" "$OUT/$1.txt" | sort -u | tail -40; }
for p in Backup HelperCore DaemonHost; do
  swift test --package-path $p > "$OUT/$p.txt" 2>&1 || { bad=1; echo "error: $p"; }
  say $p
done
# From here on without the repairs: the new tests have to be red.
sed -i '' 's/guard let place = parts.memory.load(), place.owesTelling == true,/guard false, let place = parts.memory.load(), place.owesTelling == true,/' Backup/Sources/Windows/BackupModel.swift
git checkout -q FETCH_HEAD -- Backup/Sources/Restore Backup/Sources/Place/FolderPlace.swift
git diff HEAD --stat | cat
swift test --package-path Backup --filter 'backup-window|restore-aside|backup-list|BackupModelTests|AsideTests|ListTests' > "$OUT/without-backup.txt" 2>&1 || true
echo "without the repairs, Backup:"; say without-backup
git checkout -q HEAD -- Backup
git checkout -q FETCH_HEAD -- HelperCore/Sources/Keychain
swift test --package-path HelperCore --filter 'restore-host|RestoreHostTests' > "$OUT/without-core.txt" 2>&1 || true
echo "without the repairs, HelperCore:"; say without-core
exit $bad
