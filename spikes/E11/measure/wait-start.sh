#!/bin/zsh
# wait-start.sh <MB> [options]: tries hello.sh every 10 seconds until the host has room, for at most 30 minutes
cd ${0:A:h}; mb=$1; shift; n=0
until ./hello.sh $mb "$@" > hello.out; do
  grep -q "no room" hello.out || { cat hello.out; exit 1; }
  n=$((n + 1)); head -1 hello.out | awk -v mb=$mb '{print mb, $1, "load", $3, "free", $7}' >> room.log
  (( n >= 180 )) && { print "no room for 30 minutes"; exit 1; }; sleep 10
done
print "refused $n times first"; cat hello.out
