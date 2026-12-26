set +e; rc=0
(node --max-old-space-size=12288 node_modules/eslint/bin/eslint.js . && node_modules/.bin/prettier --check "**/*.{ts,js}") > /tmp/lint 2>&1; a=$?
pnpm -r --no-bail typecheck > /tmp/types 2>&1; b=$?
pnpm codegen:check > /tmp/gen 2>&1; c=$?
node tools/src/manifest-check.ts > /tmp/man 2>&1; d=$?
echo "==== lint $a"; tail -150 /tmp/lint; echo "==== types $b"; grep -v "Done\|\$ tsc" /tmp/types | head -250; echo "==== gen $c"; tail -20 /tmp/gen; echo "==== manifest $d"; tail -20 /tmp/man
exit $((a+b+c+d))
