set +e +o pipefail; E=0
F=tools/test/install/home.test.ts; R=tools/test/install/home-real.test.ts; H=scripts/home-setup.sh
node --test --test-name-pattern 'wherever it is cut' $F > cut.log 2>&1 & A=$!
node --test --test-skip-pattern 'wherever it is cut' $F > rest.log 2>&1 & B=$!
XINU_HOME_REAL=yes node --test --test-timeout=2400000 $R > real.log 2>&1 & C=$!
wait $B || E=1; wait $A || E=1; wait $C || E=1
for f in cut rest real; do echo "== $f"; grep -E "^✖|^✔|^ℹ (tests|pass|fail|skipped)" $f.log | cut -c1-200; done
for f in cut rest; do sed -n '/failing tests/,$p' $f.log | cut -c1-700 | head -110; done
echo "== without the repairs (each of these tests must fail)"
cp $H kept
perl -0pi -e 's/"\$SUDO" -k && //; s/if asks_me; then/if true; then/; s/ -L -f %Lp/ -f %Lp/; s/ 8<&-\); then/); then/; s/\(exec 8<&- && step/(step/; s/\n  trap [^\n]*keeper[^\n]*//; s/\n  look_over "[^\n]*//g; s/if \[ \$# -gt 0 \]; then\n  \[ ! -e "\$LIBRARY/if false; then\n  [ ! -e "\$LIBRARY/; s/\n    forget_temporary\n/\n/; s/\[\[ \$said == [^\n]*\n[^\n]*\n//' $H
diff kept $H | grep -c '^<'; bash -n $H || E=1
node --test --test-name-pattern 'first question comes|stop of --remove|installer started|behind a link|only the installer|something else at the place|which passwords come|no timetable' $F > red.log 2>&1
grep -E "^✔|^ℹ (tests|pass|fail)" red.log | sort -u; grep -E "^✖" red.log | sort -u | cut -c1-160
[ "$(grep -E '^ℹ pass' red.log)" = 'ℹ pass 0' ] || E=1
grep -q '^ℹ tests 8' red.log || E=1
cp kept $H; perl -0pi -e 's/"\$SUDO" -k && //' $H
echo "== the same for real: the first question does not come"
XINU_HOME_REAL=yes node --test --test-timeout=900000 --test-name-pattern 'made, used' $R > redreal.log 2>&1 && { echo "NOT RED"; E=1; }
grep -E "AssertionError" -A40 redreal.log | grep -E "^ *[+-] |AssertionError" | head -20 | cut -c1-200
cp kept $H
echo "== what the real run said"; grep -v "would \(run\|write\)" real.log | cut -c1-420 | head -330
exit $E
