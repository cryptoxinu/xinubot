set +e
timeout -k 10 2400 node --test --test-timeout=300000 --test-reporter=spec --test-concurrency=3 daemon/test/gateway/joined.test.ts daemon/test/connections/files/daemon.test.ts daemon/test/not-yet/kinds.test.ts daemon/test/store/by-number.test.ts daemon/test/redact/content.test.ts evals/test/composition/modules.test.ts daemon/test/guide/guide.test.ts evals/test/journey-s1/journey.test.ts > /tmp/k 2>&1; rc=$?
grep "^✔\|^✖" /tmp/k | cut -c1-200; grep "^ℹ" /tmp/k; sed -n '/failing tests/,$p' /tmp/k | cut -c1-600 | head -600
exit $rc
