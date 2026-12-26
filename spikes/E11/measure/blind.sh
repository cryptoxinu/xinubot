#!/bin/zsh
# blind.sh <folder of the guest>: opens Terminal in the guest and types the installer's line, with no picture to go by.
# The password is the test guest's own. Answers with the guest's date once the helper runs.
cd ${0:A:h}; g=$1
./tell.sh $g key escape; sleep 0.5; ./tell.sh $g key escape; sleep 0.5
./tell.sh $g key space command; sleep 2.5
./tell.sh $g type Terminal; sleep 2.5; ./tell.sh $g key return; sleep 5
./tell.sh $g type "echo $(cat pw) | sudo -S sh /Volumes/Xinu/install.sh"; sleep 1; ./tell.sh $g key return
for i in {1..10}; do sleep 2; ./tell.sh $g sh date | grep -v "no helper" && exit 0; done
print "no helper yet"
