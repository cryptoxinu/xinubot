# The cost at rest of the house process, at the server

Built on GitHub's machines from commit `@COMMIT@` (`spikes/E25/kit.ts`). All of it is JavaScript and text, so no part had to be
built on a Mac. Nothing is installed.

| File | What it is |
|---|---|
| `start.sh` | The start. Looks at the memory every second and cleans up |
| `cost.mjs` | The measurement with its simulated devices, in one file |
| `xinu-house.mjs` | The house process as a release has it |
| `house-rules.sb` | The sandbox profile of the product, as in `HouseSandbox.swift`. `cost.mjs` fills in the places and allows 127.0.0.1 on top, where the simulated devices live |
| `SHA256SUMS` | The sums of the files above and of this one. `start.sh` checks them first |

## Run it

Put the folder into `~/xinu-lab`, with nobody else in the lab. Node 26 comes from the `env.sh` there.

    ./start.sh --short     # first: does the kit run here? The figures say nothing
    ./start.sh             # then: 40 devices with the standard times

It writes to its output alone, so keep that on the side that calls it, for example with `| tee`. The figure that counts is
`percent` in the two lines `40 still`: the share of one processor. The budget is 0.5.

If the house does not start in the profile, `--open` runs it without. Say so with the figures, and send the error.

## Does it need anything besides ports on 127.0.0.1?

From the network, no. On this computer, one thing: `::1`, which is 127.0.0.1 in IPv6. Each simulated device takes a UDP port on
both, and without `::1` the run ends at once with `EADDRNOTAVAIL`. A Mac has it unless somebody took it away
(`ifconfig lo0` shows `inet6 ::1`). The system picks the ports, and nothing listens for others. No TCP, no multicast, no Bonjour. It ran
on GitHub's Linux in a network that had nothing but the loopback interface. A question of macOS is not to be expected, since
nothing leaves the computer.

From the computer: Node 26, `/usr/bin/sandbox-exec`, `/usr/bin/footprint`, `ps`, `sysctl`, `pgrep`, `pkill`, `shasum`. No `sudo`.
It writes into `work/` in this folder and takes that away at the end.

## How long does it take?

About 7 minutes with the standard times: 407 seconds on GitHub's Linux, nearly all of it fixed waiting, so a Mac takes about as
long. `--short` takes one to two minutes.

Memory meanwhile: the house about 140 MB and the simulated devices about 235 MB, both measured on Linux.

## How it ends

- By itself when it is done, when macOS reports any memory pressure (a level other than 1), after 20 minutes, or when its shell ends.
- Ctrl-C and `kill` are fine at any moment. The last line says `clean`, or what is left.
- Only `kill -9` on `start.sh` keeps it from cleaning up. The programs then still end by themselves within a few seconds, and
  `work/` and `~/xinu-lab/.lock` stay behind.
