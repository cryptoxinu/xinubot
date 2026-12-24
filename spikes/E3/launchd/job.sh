#!/bin/zsh
# start <arguments of src/cli.ts>   runs one step in the signed-in session
# stop                              boots the job out and proves that it is gone
# `JOB_TYPE` is launchd's ProcessType, Standard unless set: Interactive takes its limits away.
# `ENV_FILE` sets the private Node of the lab folder; it lies beside the spike's folder unless told otherwise.
set -u
DIR=${0:A:h:h}
TARGET=gui/$(id -u)
case ${1:-} in
  start)
    shift
    mkdir -p "$DIR/data"
    print -rl -- "$@" > "$DIR/data/arguments"
    sed "s|@DIR@|$DIR|g; s|@TYPE@|${JOB_TYPE:-Standard}|g" "$DIR/launchd/job.plist" > "$DIR/data/job.plist"
    print -n > "$DIR/data/job.log"
    launchctl bootstrap "$TARGET" "$DIR/data/job.plist" && print started
    ;;
  inside)
    . "${ENV_FILE:-${DIR:h}/env.sh}"
    export E3_DATA=$DIR/data E3_PUBLIC=$DIR/data/public.txt
    cd "$DIR"
    node src/cli.ts "${(@f)$(<$DIR/data/arguments)}"
    print "ended $?"
    ;;
  stop)
    launchctl bootout "$TARGET/xinubot.spike-e3" 2>/dev/null
    launchctl print "$TARGET/xinubot.spike-e3" >/dev/null 2>&1 && print "still loaded" || print "not loaded"
    ;;
esac
