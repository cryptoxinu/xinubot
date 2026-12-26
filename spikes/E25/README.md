# E25: the house process

Brief: `docs/plan/lanes/E25-house-process.md`. Result: `docs/plan/spike-results/E25.md`. Everything runs on GitHub's
machines against simulated devices; no real device is spoken to. Node, pnpm and an install are needed first.

| File | What it does |
|---|---|
| `cost.ts` | The bundled `xinu-house` with 10, 25, 40 and 80 simulated lamps: memory and processor when still and at 10 acts a second, and how it starts, stops, and comes back after a kill, after 150 s without the processor, after a device moved |
| `kit.ts` | Makes the kit with which `cost.ts` runs at the server, where nothing is built or installed: `kit-start.sh`, `kit-README.md` |
| `lan.ts` | The process as a release starts it, on a real interface that `start.ts` says to it as Xinu Host does, with simulated lamps in a program beside it (`lan-devices.ts`) |
| `place.ts` | What Xinu Host would say of the home here |
| `idle.ts` | Where the cost at rest comes from |
| `profile.ts` | The sandbox profile of the product (`HouseSandbox.swift`), filled in for a trial |
| `sandbox.ts` | macOS: each try of `tries.mjs` and `probe.c` inside the profile and outside it, whom macOS holds responsible (`host.c`), and the mark (`mark.mjs`). It leaves the kit for the server in `$OUT` |
| `server-look.sh` | At the server, any time: reads the routing table, asks and sends nothing |
| `near-sitting.sh` | At the server, in the same sitting: yes or no for each of the three proofs of `xinu-near` (R-631), which tries from inside its profile (`near-tries.mjs`) |
| `server-sitting.sh` | At the server, only in the sitting with the owner: the question "Local Network", and whether its answer holds |

    node lan.ts [--families 4,6]
    node cost.ts [--nodes 10,40] [--still 60] [--busy 60] [--asleep 150] [--sandbox] [--heap 96] [--program <file>]
    node kit.ts <folder> <commit>
    node sandbox.ts
