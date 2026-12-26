#!/bin/zsh
# job.sh start <name> <command…>   runs one command in the signed-in session, as Xinu Host will: a job loaded from the
# job.sh stop <name>               spike's own folder, never from a LaunchAgents folder, and booted out afterwards
set -u
name="xinubot.spike-e11-$2"; at=gui/$(id -u); here=${0:A:h}
case $1 in
  start) shift 2
    { print '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>'
      print "<key>Label</key><string>$name</string><key>RunAtLoad</key><true/><key>Nice</key><integer>${NICE:-10}</integer>"
      print "<key>ProcessType</key><string>Standard</string><key>StandardOutPath</key><string>$here/$name.log</string>"
      print "<key>StandardErrorPath</key><string>$here/$name.log</string><key>EnvironmentVariables</key><dict>"
      print "<key>E11_PROXY</key><string>${E11_PROXY:-none}</string><key>E11_GUEST_PASSWORD</key><string>${E11_GUEST_PASSWORD:-}</string></dict>"
      print '<key>ProgramArguments</key><array>'; for a in "$@"; print "<string>$a</string>"; print '</array></dict></plist>'
    } > $here/$name.plist; chmod 600 $here/$name.plist
    launchctl bootstrap $at $here/$name.plist && print started ;;
  stop) launchctl bootout $at/$name 2>/dev/null; rm -f $here/$name.plist
    launchctl print $at/$name >/dev/null 2>&1 && print "still loaded" || print "not loaded" ;;
esac
