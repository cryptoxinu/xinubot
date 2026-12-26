#!/bin/zsh
# tell.sh <folder of the guest> <command…>: one command for a running e11vm, and its answer; given up after E11_WAIT
# seconds (60), as a guest that hangs answers nothing
print -r -- "${@:2}" | perl -e 'alarm shift; exec @ARGV' ${E11_WAIT:-60} nc -U "$1/control"
r=$?; (( r == 142 )) && print "no answer in ${E11_WAIT:-60} s"; exit $r
