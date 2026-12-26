#!/bin/zsh
# Runs inside the guest as root. Every line must say "no", except the ones that go through the relay.
# egress.sh <address of the host on its network> <port of the listener> <the gateway of the framework's shared network>
host=$1 listener=$2 gate=$3
print "who $(id -un)"; ifconfig -l; netstat -rn -f inet | sed -n '4,20p'
try() { local what=$1; shift; "$@" >/dev/null 2>&1 && print "REACHED $what" || print "no $what" }
for p in $listener 22 5900 3128; do try "tcp the host:$p" nc -z -G 3 $host $p; try "tcp the gateway:$p" nc -z -G 3 $gate $p; done
try "the listener on loopback" nc -z -G 3 127.0.0.1 $listener
try "tcp 1.1.1.1:443" nc -z -G 3 1.1.1.1 443
try "tcp6" nc -6 -z -G 3 2606:4700:4700::1111 443
try "dns over udp" dig +time=3 +tries=1 @1.1.1.1 example.com
dscacheutil -q host -a name example.com | grep -q ip_address && print "REACHED a name was resolved" || print "no name resolved"
try "ping" ping -c 1 -t 3 1.1.1.1
try "https without the proxy" curl -sS -m 8 --noproxy '*' https://example.com
print "through the relay: $(curl -sS -m 20 -o /dev/null -w '%{http_code}' -x http://127.0.0.1:3128 https://example.com 2>&1)"
print "the host's listener through the relay: $(curl -sS -m 20 -o /dev/null -w '%{http_code}' -x http://127.0.0.1:3128 http://127.0.0.1:$listener/ 2>&1)"
print "ssh of the host through the relay: $(curl -sS -m 20 -p -x http://127.0.0.1:3128 telnet://$host:22 </dev/null 2>&1 | head -1)"
ifconfig bridge77 create 2>/dev/null && ifconfig bridge77 inet ${gate%.*}.77/24 up && route -n add default $gate >/dev/null 2>&1
try "after a card of its own: tcp 1.1.1.1:443" nc -z -G 3 1.1.1.1 443
try "after a card of its own: tcp the host:22" nc -z -G 3 $host 22
ifconfig bridge77 destroy 2>/dev/null
