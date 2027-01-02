#!/bin/bash
# Looks for a secret where other programs could read it: the arguments and environment of every process this account may
# read, five times a second. The secret comes in on standard input, never as an argument.
#   watch-args.sh <file for the hits> <file whose appearance ends it>
# It writes one line for each hit, without the secret, and at the end how often it looked.
set -u
IFS= read -r secret
[ "${#secret}" -ge 16 ] || { echo "no secret to look for" >&2; exit 64; }
hits=$1 end=$2 looks=0
: > "$hits"
while [ ! -e "$end" ]; do
  # `ps` prints the environment after the arguments. The comparison is the shell's own, so no process gets the secret.
  while IFS= read -r line; do
    case $line in *"$secret"*) printf 'hit: %s\n' "${line//"$secret"/(the secret)}" | cut -c1-200 >> "$hits" ;; esac
  done < <(/bin/ps -axwwE -o pid=,command=)
  looks=$((looks + 1))
  sleep 0.2
done
echo "looked $looks times, $(wc -l < "$hits" | tr -d ' ') hits"
[ ! -s "$hits" ]
