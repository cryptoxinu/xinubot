# The browser on the host

The gate of L17 that no test machine can give. Run it only with the owner's go-ahead, on the Mac that is always on,
from a checkout with its dependencies, and with nothing of the owner's open in a way.

## By itself

`node evals/live/browser/drive.live.ts --state "locked, lid closed"` drives the real service with a real Chrome in a
folder of its own. The sites are invented and on loopback; it uses no account, no model and no internet. It takes about
35 minutes and prints a line for each check:

| Check | Passes when |
|---|---|
| `drive` | Every step of ten rounds saw the page of that moment, and the page counts as visible |
| `memory` | Three tabs at work for 30 minutes stay under the limit, and Chrome was not started anew |
| `pause` | Every tab and process is gone within 2 seconds |
| nothing runs | No process of Chrome 2 minutes and 20 seconds after the last use |

Run it locked with the lid closed, and once locked with the lid open. `--headless --minutes 0 --rounds 3` is a quick try
on a Mac that somebody works at; it is not the gate.

## By hand, with the installed daemon

| What | Note |
|---|---|
| The memory limit with the real list of ad hosts | Three public news pages for 30 minutes, then a signed-in mail page alone |
| One real challenge and one sign-in by hand | From the phone; the job goes on by itself and the password is in no log |
| `footprint` as a LaunchDaemon | The drive test once as such a job, in the account of the installation: `memory` shows a figure |
| Only the proxy | A packet capture while three sites are open: nothing of Chrome's leaves beside it |
| The Keychain (Q11) | Whether an account of its own lets Chrome use the real one without a question on the screen |
| Seven days | The soak of L33: no process, tab or gigabyte is left behind |
