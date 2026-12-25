set +e +o pipefail
r=0
for p in apps/shared/Packages/XinuSync apps/shared/Packages/XinuFeatures apps/mac/Packages/Permissions; do
  swift test --package-path $p > $OUT/$(basename $p).txt 2>&1; e=$?; [ $e = 0 ] || r=1
  echo "$p exit $e"; grep -aE 'error:|✘|Test run' $OUT/$(basename $p).txt | head -40
done
git diff > $OUT/pictures.diff; git status --short | head -20
exit $r
