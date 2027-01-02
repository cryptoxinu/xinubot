#!/bin/sh
# Runs once inside the bot's Mac, when the owner opens it from the disk "Xinu Bot". It ends at once on any other Mac.
[ "$(sysctl -n kern.hv_vmm_present)" = 1 ] || { echo "This belongs into the bot's own Mac. Nothing was done here."; exit 1; }
here=$(cd "$(dirname "$0")" && pwd) || exit 1
echo "This sets up the bot's own Mac. Click \"Type the Password\" above when it asks for one."
# Nobody sits in front of this screen, so it never locks itself.
defaults -currentHost write com.apple.screensaver idleTime -int 0
sudo -k sh "$here/xinu/install.sh" || { echo "It did not work. Open Install.command once more."; exit 1; }
