set +e; bad=0
for n in 1 2 3 4 5; do
  # Two of the five with a busy machine.
  if [ $n -ge 4 ]; then for k in 1 2 3 4; do (timeout 200 sh -c 'while :; do :; done') & done; fi
  node --test --test-timeout=300000 --test-reporter=spec --test-name-pattern='a hundred moments' daemon/test/calendar/once.test.ts > /tmp/o 2>&1; r=$?
  echo "run $n rc $r"; grep "^ℹ tests\|^ℹ pass\|^ℹ fail" /tmp/o; [ $r = 0 ] || { bad=1; sed -n '/failing tests/,$p' /tmp/o | cut -c1-300 | head -30; }
done
kill $(jobs -p) 2>/dev/null
exit $bad
