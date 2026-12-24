# E3: a visible Chrome on the locked host

Brief: `docs/plan/lanes/E3-browser-on-locked-host.md`. Result: `docs/plan/spike-results/E3.md`. This folder goes once L17
has taken the drive test and the hostile page.

Everything is written to `data/` (ignored by git): new profiles, readings as JSON lines, nothing else on the machine.
Needs the installed Google Chrome and the Node version of the repository. It starts visible windows.

**Not part of `pnpm test` or of any workflow:** the tests need the installed Chrome and a signed-in Mac. This folder is no
package of the workspace, so only the commands below, from inside it, start them.

```
pnpm install --frozen-lockfile
pnpm test                        # planted faults first: listener, debugging port, old reference, proxy refusals
pnpm drive --state <words>       # Q1, Q2
pnpm egress --control --lan      # Q3; the control shows that the listener sees each route without our settings
pnpm settings --lan              # which single setting closes WebRTC, mDNS and shared frame storage
pnpm refs; pnpm failures; pnpm profiles; pnpm throttle; pnpm shots
pnpm memory --block <hosts file>; pnpm churn --minutes 75 --every 20   # --block: the proxy refuses these names
node src/cli.ts loopback         # plain connections and Chrome starts against a listening proxy
pnpm live                        # a tab's pictures and input over loopback
pnpm context                     # Q8 to Q10
pnpm replace --one <app> --two <app>   # two builds of Chrome for Testing; never the installed Chrome
```

| Variable | Meaning |
|---|---|
| `E3_DATA` | Another data folder. Two commands at once need two |
| `E3_PUBLIC` | A file with the addresses of ordinary public pages, one a line. Without it only fixtures are used |
| `E3_MIN_FREE_GB` | Free disk below which every command stops itself; 120 |

Each command stops itself when the memory pressure of the machine leaves level 1, when swap grows by 1 GB, or when this
Chrome passes 4 GB. `launchd/job.sh start <command>` runs one in the signed-in session, and `stop` takes the job out again.
