set +e; pnpm test:area owner-setup 2>&1 | tee $OUT/setup.txt; exit ${PIPESTATUS[0]}
