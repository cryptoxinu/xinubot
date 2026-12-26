bad=""
one() { # name, scheme, folder, more
  n=$1; s=$2; f=$3; shift 3
  (cd "$f" && xcodebuild test -scheme "$s" -destination "platform=macOS" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO "$@") > "$OUT/$n.log" 2>&1 || bad="$bad $n"
  echo "== $n $(date +%T)"; grep -E "error:|✘|Test run with|Executed [0-9]+ test" "$OUT/$n.log" | sort -u | head -60 || true
}
P=apps/mac/Packages
echo "WITH THE REPAIR"
one Backup Backup $P/Backup
red=$bad
git fetch -q --depth 1 origin 516a81ed63e4bd039388b1aa12e151458748858d
git checkout -q 516a81ed63e4bd039388b1aa12e151458748858d -- $P/Backup/Sources/Windows/BackupModel.swift $P/HelperCore/Sources/Keychain/SecretVault.swift $P/HelperCore/Sources/Schema/HelperSchema.swift
echo "WITHOUT THE REPAIR"; git diff --cached --stat
one Backup-red Backup $P/Backup -only-testing:BackupTests/BackupModelTests
echo "RED:$red"; [ -z "$red" ]
