E=0
node --test tools/test/install/home.test.ts || E=1
XINU_HOME_REAL=yes node --test tools/test/install/home-real.test.ts || E=1
for f in "/Library/Application Support/XinuHome"/*/open-volume.log; do [ ! -e "$f" ] || sudo cat "$f"; done
exit $E
