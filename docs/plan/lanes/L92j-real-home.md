# L92j: what is between a release and a real home

Written on 2026-12-28, from the code and the papers of E25 and E26. Nothing here was run on a server or a phone. Every switch
stays off until its row in "The sitting" says yes.

## Why no release reaches a home now

Each of these alone keeps it so.

| # | What | Where | State |
|---|---|---|---|
| 1 | Xinu Host has no plan for `xinu-house`, so it never starts it | `apps/mac/App/Assembly.swift`, `housePlan: LaunchPlan? = nil` | Waits for E25 |
| 2 | Without that plan it reads no network (`NoNetwork`) | the line below it | Goes with 1: `SystemNetwork` is built and tested on invented tables |
| 3 | **Nobody can say "This is my home".** The signed body `house_network`, `POST /house/network` and the sheet in both apps are in the contracts and in no code. The simulated house says yes by itself (`alwaysHome`), so no test misses it | `House.confirm` has no other caller | **To be built. With 1 and 2 alone the house stays "not known"** |
| 4 | Things at home of other makers (Hue, Shelly, a Home Assistant without TLS, a connector of a bot) stay off | `PROVEN.near` in `daemon/src/house/module.ts`; `plan: { _ in nil }` of `NearKeeper` | Waits for the three proofs of `near-sitting.sh` |
| 5 | The phone takes in no new device | `XINU_HOUSE_PAIRING`, `NO` in every workflow | Waits for E26 |

What is there already: the program itself, its bundle in the app (`xinu-house.mjs`, `xinu-near.mjs`), whose digests are checked
before each start with those of the daemon; both profiles; the keepers that start and end the programs; the mark of a home
and the ways out; the dialer; pairing by a code; Rooms on both apps.

## What the lanes of 2026-12-28 close

- A lock, a garage, a valve and what heats can be opened by the owner, by a sheet, by "Always" and by a rule on arrival
  (R-709).
- Lamps, plugs and players of Hue, Shelly, Home Assistant and SmartThings (R-674), and Sonos.
- Cameras of a Home Assistant (R-726). **A SmartThings account, and a Home Assistant with an address on the internet over
  TLS, need none of the five rows above.** They are the first way to a real lamp, and to a real camera.
- The iPhone's half of taking in a new device, in a build of its own.

None of this closes rows 1 to 3.

## What a release has to change, in this order

1. **Build row 3** against the simulated house: the body `house_network` (`{mark, at}`) with its vectors, the route, a mark
   that is passing (R-628, point 9), the sheet of R-464 at the first search and "Is this your new home?" after a change, in
   both apps. It can be merged at any time, as it does nothing without 1.
2. **Give `HouseSandbox` a `plan`** as `NearSandbox` has one: the runtime, `LaunchPlan.runtimeOptions`, the script
   `xinu-house.mjs` and `--dir` with the real path of `house/`, inside `profile`. Then the line in `Assembly.swift` is that
   plan. It has a switch of its own, so that a release can take it back alone.
3. **After the three proofs:** the plan of `NearKeeper` is `NearSandbox.plan`, and `PROVEN.near` is true. The two go together
   in one commit.
4. **After E26:** an app identifier and a profile for the extension at Apple, and `XINU_HOUSE_PAIRING: YES` in
   `testflight.yml`. The test `testflight.workflow` says no to that on purpose and changes with it.

## The sitting

At the server, with the owner at its screen, after the steps of the server's own set-up. The kit is what `sandbox.ts` leaves on a
Mac of GitHub's for the commit that is to be released. About 25 minutes without step 6.

Needed: the server on its usual network; one Matter lamp with its code, or one that another app at home can share; one
device that answers over HTTP at home, such as a bridge; for step 5 a Home Assistant with one camera; for step 6 the list in
`spike-results/E26.md`, "The day of the measurement".

| # | Do | Yes is | A no means |
|---|---|---|---|
| 1 | `server-look.sh`, once with the VPN and once without. Nobody has to be there | `physicalDefault` and one way to know the router are there, and `asTheLastRun` says the mark is the same | Xinu Host knows no lasting home. With a passing mark it still works and asks again after each restart (R-628, point 9) |
| 2 | `server-sitting.sh first`, the owner looks | One question "Local Network", it names the app of the trial, and something was heard | Rows 1 and 2 stay. What the question named goes into `E25.md` |
| 3 | `server-sitting.sh again`: locked, then after a restart | No question, and something was heard both times | As 2 |
| 4 | `near-sitting.sh <address> <port>` with the bridge | Three times yes | Row 4 stays; rows 1 to 3 go on without it |
| 5 | `server-sitting.sh end`. Then the build with steps 1 and 2 above: open Rooms, "Yes, this is home", add the lamp, switch it from the phone at home and from the phone on mobile data. With step 3 above also: add the Home Assistant, switch the picture of its camera on, look, ask a bot what it shows | The lamp moves, the tile says so, and a second start of the app asks nothing. The picture is live, and it is off again after a restore | The switch of that release goes back to off. The log of the daemon says which row it was |
| 6 | The steps of `spikes/E26/README.md`, about 45 minutes, on another day | No two noes among Q1, Q2 and Q4 | L92f is dropped, and a new device is set up with its maker's app first |

After step 5: OJ62 and OJ64 in the owner's house, which are the gate of L92j.

**Not proven by any of it:** an update of the app that keeps the grant for the local network. That needs two builds signed
with the same identity, one after the other: look at it with the first update after this one.
