set +e
(pnpm -r --no-bail typecheck > $OUT/types.log 2>&1; echo "types: $?") &
(cd daemon; node --test --test-timeout=900000 test/kept/kept.test.ts > $OUT/kept.log 2>&1; echo "kept: $?")
wait
grep -E '^\s*(✖|ℹ (tests|pass|fail))' $OUT/kept.log | sort -u; grep 'error TS' $OUT/types.log | sort -u | head
# Only in this trial: what the scanner takes for a key. All of the installation is made up.
python3 - <<'P'
p='tools/src/secrets.ts'; s=open(p).read()
a="...['--redact=100', '--no-banner',"; assert s.count(a)==1
s=s.replace(a,"...['--no-banner',")
b="    for (const f of found) {\n"; assert s.count(b)>=1
s=s.replace(b,b+"      console.log('HIT', JSON.stringify({ rule: f.RuleID, match: (f as any).Match, secret: (f as any).Secret, entropy: (f as any).Entropy }));\n",1)
open(p,'w').write(s)
P
for i in 1 2 3 4 5 6 7 8; do
  (cd daemon; node --test --test-timeout=600000 --test-name-pattern='kept: every release' --test-name-pattern='kept.public' test/kept/kept.test.ts > $OUT/hit-$i.log 2>&1)
  echo "== $i"; grep -E 'HIT|kept.public' $OUT/hit-$i.log | cut -c1-600 | sort -u
done
