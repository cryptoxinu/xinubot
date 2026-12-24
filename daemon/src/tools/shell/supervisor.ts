/**
 * The first process of every job, inside the sandbox of that job. It starts the command and stays until the end, because
 * only a process of the same sandbox may signal the others in it: asked about a process id, its answer is proof that the
 * process belongs to this job, however far it has gone from its parents, and a signal of it can reach no other program.
 *
 * It reads one order a line on descriptor 3 and answers on 4. When the daemon is gone, descriptor 3 ends, and it ends
 * everything it knows. The command has neither descriptor.
 */
export const SUPERVISOR = `
command=$1
ulimit -c 0
ulimit -f "$2"
ulimit -u "$3" 2>/dev/null
trap : TERM INT HUP
( exec 3<&-
  /bin/bash --noprofile --norc "$command" </dev/null 2>&1 4>&-
  echo "exit $?" >&4
) 2>/dev/null &
own=$!
exec </dev/null >/dev/null 2>&1
echo "ready" >&4
found=
while :; do
  read -r order pids <&3
  got=$?
  [ $got -gt 128 ] && continue
  [ $got -ne 0 ] && break
  case $order in
    probe)
      found=
      for pid in $pids; do
        [ "$pid" = $$ ] && continue
        kill -0 "$pid" && found="$found $pid"
      done
      echo "members$found" >&4 ;;
    TERM | KILL)
      for pid in $pids; do
        [ "$pid" = $$ ] || kill -s "$order" "$pid"
      done
      echo "sent" >&4 ;;
  esac
done
for pid in $found $own; do kill -s KILL "$pid"; done
kill -s KILL -- "-$$"
`;
