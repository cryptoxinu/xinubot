#!/bin/zsh
# size.sh <folder of the guest> <MB>: what one size of the guest costs the host and leaves the guest, at rest and with
# apps open. The guest was started with this size and its helper answers.
here=${0:A:h}; g=$1
both() { print "$1: $($here/tell.sh $g sh /usr/local/bin/guest-load.sh read)"; $here/reading.sh }
print "== $2 MB"
both "at the desktop"
$here/tell.sh $g sh /usr/local/bin/guest-load.sh apps https://www.apple.com https://en.wikipedia.org/wiki/Macintosh
sleep 30; both "with four apps and two pages, 30 s"
$here/tell.sh $g shot ${g:h}/size-$2.jpg
$here/tell.sh $g stream 5
$here/tell.sh $g sh /usr/local/bin/guest-load.sh quit; sleep 15; both "closed again"
