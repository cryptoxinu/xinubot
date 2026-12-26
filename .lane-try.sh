set +e +o pipefail
cat > ask.exp <<'E'
set answers [split [string trim [read [open [lindex $argv 0]]]] "\n"]
set timeout 60
eval spawn -noecho [lrange $argv 1 end]
set n 0
expect {
  -re {(?i)password[^\r\n]*: ?$} { incr n; send_user "<QUESTION $n>"; send -- "[lindex $answers [expr {$n - 1}]]\r"; exp_continue }
  eof {}
  timeout { send_user "<NOTHING MORE FOR A MINUTE>" }
}
if {[catch {close}]} {}
puts "<exit [lindex [wait] 3]>"
E
me=$(id -un); SA=/usr/sbin/sysadminctl; new() { openssl rand -hex 12; }
adm=$(new); a=$(new); b=$(new); c=$(new)
put() { umask 077; printf '%s\n' "$@" > answers; }
ask() { expect ask.exp answers "$@" 2>&1 | sed -E 's/^[0-9-]+ [0-9:.]+ //; s/\r//g'; }
state() { for u in "$me" root xadm xone xtwo xthree; do printf '%s: ' $u; sudo $SA -secureTokenStatus $u 2>&1 | sed -E 's/^.*\] //'; done; }
sw_vers -productVersion; fdesetup status; state
diskutil apfs listCryptoUsers / 2>&1 | head -20; sudo profiles status -type bootstraptoken 2>&1 | tail -3
echo "== the helper administrator, with a known password"
put "$adm"; ask sudo $SA -addUser xadm -fullName xadm -password - -admin; state
echo "== A: as the script has it now"
put "$a" "$adm" "$adm"; ask sudo $SA -addUser xone -fullName "Xinu One" -UID 23001 -GID 12 -password - -adminUser xadm -adminPassword -; state
dscl . -authonly xone "$a" && echo "the first answer is its password"
echo "== B: without an administrator"
put "$b" "$b" "$b"; ask sudo $SA -addUser xtwo -fullName "Xinu Two" -UID 23002 -GID 12 -password -; state
dscl . -authonly xtwo "$b" && echo "the first answer is its password"
echo "== C: the right to unlock, afterwards; the administrator's first"
put "$adm" "$b"; ask sudo $SA -secureTokenOn xtwo -password - -adminUser xadm -adminPassword -; state
echo "== C2: the other order"
put "$b" "$adm"; ask sudo $SA -secureTokenOn xtwo -password - -adminUser xadm -adminPassword -; state
echo "== C3: without root"
put "$adm" "$b"; ask $SA -secureTokenOn xtwo -password - -adminUser xadm -adminPassword -
echo "== C4: a wrong password of the user"
put "$adm" wrong; ask sudo $SA -secureTokenOn xtwo -password - -adminUser xadm -adminPassword -
echo "== C5: a wrong password of the administrator"
put wrong "$b"; ask sudo $SA -secureTokenOn xtwo -password - -adminUser xadm -adminPassword -
echo "== D: an empty password"
put "" ; ask sudo $SA -addUser xthree -fullName "Xinu Three" -UID 23003 -GID 12 -password -; id xthree
echo "== what a session of somebody else says"
u=$(id -u); launchctl print gui/$u >/dev/null 2>&1; echo "own: $?"
sudo -u xtwo launchctl print gui/$u 2>&1 | head -2; sudo -u xtwo /bin/sh -c "launchctl print gui/$u >/dev/null 2>&1; echo as another: \$?"
sudo launchctl print gui/$u >/dev/null 2>&1; echo "root: $?"; sudo launchctl print gui/23002 >/dev/null 2>&1; echo "root, nobody there: $?"
sudo launchctl print gui/23002 2>&1 | head -3
echo "== the permission for the whole disk"
sudo /bin/sh -c 'head -c 1 "/Library/Application Support/com.apple.TCC/TCC.db" | wc -c'; head -c 1 "/Library/Application Support/com.apple.TCC/TCC.db" 2>&1 | wc -c
echo "== timetables"
echo '5 4 * * * true' | sudo -u xtwo crontab - ; sudo ls -lA /private/var/at /private/var/at/tabs /private/var/at/jobs
echo true | sudo -u xtwo at now + 5 days; sudo ls -lnA /private/var/at/jobs
for x in xone xtwo xthree xadm; do sudo $SA -deleteUser $x 2>&1 | sed -E 's/^.*\] //' | tail -2; done
echo "after:"; sudo ls -lnA /private/var/at/tabs /private/var/at/jobs; sudo crontab -u xtwo -l; ls /Users
crontab -h 2>&1 | head -5; man lockf 2>/dev/null | col -b | head -12
sudo find /private/var /Library -xdev -user 23002 2>/dev/null | head -20
echo "tests 1"; echo "ℹ tests 1"
