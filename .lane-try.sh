set +e +o pipefail
T="node --test --test-name-pattern=in_a_root|closed_renamed test/tools/sandbox-escape.test.ts"
(cd daemon && $T) > $OUT/new.txt 2>&1; n=$?; echo "new exit $n (must be 0)"; grep -aE '^ *(✖|✔|ℹ (pass|fail))' $OUT/new.txt | sort -u
git fetch -q --depth=1 origin adb6852d6d513fbc91455422d84866f132c8bee1 && git show FETCH_HEAD:daemon/src/tools/shell/profile.ts > daemon/src/tools/shell/profile.ts
(cd daemon && $T) > $OUT/old.txt 2>&1; o=$?; echo "old exit $o (must be 1)"; grep -aE '^ *(✖|✔|ℹ (pass|fail))' $OUT/old.txt | sort -u
[ $n = 0 ] && [ $o = 1 ] && grep -aq '✖ sandbox.fixed_in_a_root' $OUT/old.txt
