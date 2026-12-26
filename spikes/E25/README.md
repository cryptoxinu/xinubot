# E25: the house process

Brief: `docs/plan/lanes/E25-house-process.md`. Result: `docs/plan/spike-results/E25.md`. Everything runs on GitHub's
machines against simulated devices; no real device is spoken to. Node, pnpm and an install are needed first.

| File | What it does |
|---|---|
| `cost.ts` | The bundled `xinu-house` with 10, 25, 40 and 80 simulated lamps: memory and processor when still and at 10 acts a second, and how it starts, stops, and comes back after a kill, after 150 s without the processor, after a device moved |
| `lan.ts` | The same process on a real interface, through `home-dialer.ts`, with simulated lamps in a program beside it (`lan-program.ts`, `lan-devices.ts`) |
| `home-dialer.ts` | A first form of the dialer that L92j needs |
| `profile.ts` | The sandbox profile |
| `sandbox.ts` | macOS: each try of `tries.mjs` and `probe.c` inside the profile and outside it, whom macOS holds responsible (`host.c`), and the mark (`mark.mjs`). It leaves the kit for the server in `$OUT` |
| `server-look.sh` | At the server, any time: reads the routing table, asks and sends nothing |
| `server-sitting.sh` | At the server, only in the sitting with the owner: the question "Local Network", and whether its answer holds |

    node lan.ts [--sandbox]
    node cost.ts [--nodes 10,40] [--still 60] [--busy 60] [--sandbox] [--heap 96]
    node sandbox.ts
