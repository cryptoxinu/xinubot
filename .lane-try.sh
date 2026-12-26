set +e; rc=0
cat > /tmp/one.sh <<'S'
f=$1; b=$(echo "$f" | tr / _); D=/tmp/reports/$b; mkdir -p $D
timeout -s USR2 -k 20 360 node --test-timeout=150000 --test-reporter=spec --report-on-signal --report-signal=SIGUSR2 --report-directory=$D "$f" > /tmp/file.$b 2>&1; r=$?
echo "FILE $f rc $r"; cat /tmp/file.$b
for j in $D/*.json; do [ -f "$j" ] && { echo "HUNG $f"; node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(JSON.stringify(r.javascriptStack,null,1));console.log(JSON.stringify(r.libuv.filter((h)=>h.is_active&&h.is_referenced).map(({type,firesInMsFromNow,remoteEndpoint,localEndpoint,pid})=>({type,firesInMsFromNow,remoteEndpoint,localEndpoint,pid}))))' "$j"; }; done
exit $((r != 0))
S
ls daemon/test/calendar/*.test.ts daemon/test/contacts/*.test.ts daemon/test/connectors-shared/*.test.ts > /tmp/files
xargs -a /tmp/files -P 4 -n 1 bash /tmp/one.sh > /tmp/own.all 2>&1; rc=$?
grep "^FILE" /tmp/own.all
awk '/^FILE .* rc [1-9]/{p=1} /^FILE .* rc 0/{p=0} p' /tmp/own.all | grep -v "^✔\|^  ✔\|^    ✔" | cut -c1-600 | head -1800
grep -h "ℹ tests\|ℹ pass\|ℹ fail" /tmp/own.all | awk '{a[$2]+=$3} END{for(k in a) print "SUM",k,a[k]}'
exit $rc
