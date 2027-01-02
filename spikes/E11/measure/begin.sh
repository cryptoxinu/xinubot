#!/bin/zsh
# begin.sh <MB> [options of e11vm run…]: starts the guest `g` in the signed-in session, only when the host has room for its
# size, 0.5 GB more (measured) and 8 GB beside it, the pressure level is 1, the load under 20 and 124 GB of disk are free.
cd ${0:A:h}
mb=$1; shift
r=$(./reading.sh | head -1); print -r -- "$r"
f=(${=r})
(( ${f[7]} >= mb + 8704 && ${f[5]} == 1 && ${f[3]%.*} < 20 && ${f[15]} >= 124 )) || { print "no room: nothing started"; exit 1; }
: > xinubot.spike-e11-run.log
E11_PROXY=$(cat credential 2>/dev/null) E11_GUEST_PASSWORD=$(cat pw) zsh job.sh start run $PWD/e11vm run $PWD/g --memory $mb --seed $PWD/seed.cdr --proxy 47771 "$@"
(nohup ./guard.sh "./tell.sh g kill; zsh job.sh stop run" > guard-run.log 2>&1 < /dev/null &)
