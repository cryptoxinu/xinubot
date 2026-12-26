# E11. A Mac of its own on the host

| | |
|---|---|
| Phase | 4 (not part of a phase gate; must be `done` before L60a opens) |
| Size | M (two days of work, one run of 24 hours) |
| Needs | L00; E6 for the session the app starts things in |
| Unblocks | L60 |
| Branch, code, result | `spike/E11-own-mac-on-host`, `spikes/E11/`, `docs/plan/spike-results/E11.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Prove on the real host, in the session Xinu Host will run in, that a macOS guest can be the bot's Mac: that it starts
and works while the host is locked and busy, that it reaches nothing but our proxy, and that its picture reaches a
phone and the owner's input reaches it by an interface Apple documents. Pick the link and the way to the picture that
lane L60 builds, and replace the estimates of D70 by figures.

**What it opens.** For L60a, Q1 to Q5, Q10 at 4 GB and Q13 have to be answered; the picture and the input (Q6 to Q8) are
the gate of L60b.

## What needs the owner

Agree on these before the first host step.

- Go-ahead for each host step: copying the spike, signing its small program with the virtualization entitlement,
  running it from the installation's own account, the run of 24 hours.
- One download of Apple's restore image (15 to 20 GB) and 90 GB of free disk for the length of the spike.
- A time when the host's other work is calm for the first start, and the owner's word on what "busy" may cost it.
- Ten minutes at the host's own screen for the grants inside the guest.
- Opening the picture on the phone, on the home network and on mobile data.
- Only if the owner wants Q12 answered: an Apple Account made for the test. Never the owner's own.
- Approval of the push.

## What is known already

Measured on a shared Mac from a remote session, screen locked, with a ready-made image and a tool that is not shipped. These are starting points, not results of this spike.

| Fact | Reading |
|---|---|
| A guest of 8 GB and 4 cores starts and runs with the host locked | Desktop after 14 seconds; 9.4 GB resident at first, 6 to 7.5 GB after some idle minutes; 1 to 4 percent of a core idle |
| A guest of 4 GB and 2 cores | Desktop after 23 seconds; 5.7 GB resident with two apps open |
| Disk | 29 GB for an installed system |
| Saving the state | Failed: "permission denied". The guest was stopped by it |
| A screen grab inside the guest from a remote login | Refused: no Screen Recording grant |
| The guest's Screen Sharing | Port open; offers Apple's own sign-in kinds only |
| The framework's shared network | The guest reached the internet directly and the host's own services |
| The host during all of it | Pressure level normal, swap unchanged |

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does a guest start, run and stop from the installation's own session (R-260), started the way Xinu Host starts its children, with the host locked, the lid closed, and after a restart with only that account signed in? | `session` |
| Q2 | Can a guest be created from Apple's restore image with no click, its first account made by the framework's provisioning? How long, how large? | `create` |
| Q3 | With no network card in the guest, which documented byte channel connects host and guest: the socket device, a console port, or none? | `channel` |
| Q4 | If none: does a network card whose frames our program answers itself, offering one address and one port, carry the relay? | `own_frames` |
| Q5 | Can anything in the guest, with administrator rights, reach the host, the local network or the internet except through the relay? | `egress` |
| Q6 | Which way to the picture holds: (a) capture by a helper in the guest, (b) the guest's Screen Sharing, (c) the view in a window on the host? | `picture` |
| Q7 | Does (a) survive 35 days of guest clock, a restart and an update of the guest without a prompt that stops it? | `prompt` |
| Q8 | How does the owner's input reach the guest in each way, and how long from input to picture? | `input` |
| Q9 | Is there a hardware H.264 encoder inside the guest? | `encoder` |
| Q10 | What does an awake guest cost the host over an hour, calm and busy, at 4 and at 8 GB? Does a start into memory pressure harm the other work? | `memory` |
| Q11 | Does saving and restoring the state work from the right session, and how long does each take? | `saved_state` |
| Q12 | What signs in and runs in a guest today: Chrome and its graphics name, an Apple Account made for the test, the App Store, a protected film? | `inside` |
| Q13 | How long does a copy of the disk take while the guest stands still, and does the guest start from it? | `copy` |
| Q14 | Do the same 20 public pages meet more challenges in the guest's Chrome than in Chrome on the host? | `sites` |

## Read first

- `08-rulings.md`: R-197 to R-199, R-220 to R-226, R-260
- `03-decisions.md`: D70, D71, D72
- `07-contracts.md`: section 13.14, `ComputerSource`, `StreamWant`, `InputBatch`; section 13.15, the rows on the bot's Mac
- `04-security.md`: sections 1.2 and 7.3; SEC-075, SEC-260 to SEC-263; tests ST-140 to ST-142
- `lanes/L60-own-mac.md`: "Interfaces" and rules 7, 8, 26 and 34
- `lanes/E3-browser-on-locked-host.md`: rule 7, on the session a spike runs in
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands

## In scope

- A small Swift program on the Virtualization framework: create, start, stop, pause, save, copy. It is the seed of
  `xinu-vm` and uses documented calls only.
- A small helper for the guest: capture, input, the relay.
- The measurements, each with the host's load, pressure level and swap at the time.

## Out of scope

- The product's `xinu-vm`, settings page, leases and source (L60). The view in the apps (L54). Desktop control (L29).
- Any third-party virtual machine tool in what is kept. Any private call, even "to see if it works".
- Any real account of the owner, and any sign-in the owner did not ask for.

## Interfaces

**Handed on to L60:** the link (rule 7 of L60) and how many streams it carries; the way to the picture (rule 26) with
its frame rate and delay; whether H.264 is offered; the guest's memory and core figures for each host size; the idle
and start figures for the budgets of R-222; the configuration that passes `egress`; the steps a person must click
inside the guest, each with its screen.

**Result file**, one page: yes or no for Q1 to Q14, versions, the two picks, the figures for D70, and proposed changes
to R-222 where a figure differs. Raw readings of the host stay in the private research folder (R-092).

## Behaviour

1. Build and rehearse everything on a development Mac. Go to the host only step by step, with the owner's go-ahead.
2. Run from the installation's own account and session, as E3's rule 7 says. A shell over a remote login is not that
   session: the save of Q11 failed in one.
3. Before a start: the pressure level is normal, 90 GB of disk are free, and the other work is calm. Stop at once when
   the level leaves normal or the swap grows by more than 1 GB, and record that as the answer to Q10.
4. One guest at a time, 4 cores and 8 GB at most. Every figure is taken ten times and reported as median and worst.
5. `egress`: a program in the guest, as administrator, tries the host's loopback and gateway addresses, the local
   network, a public address by number, a name look-up, UDP, a second network card and a changed proxy setting. A
   listener on the host outside the proxy must see nothing.
6. `picture` and `input`: for each way, first picture after a start, frames a second on an animation, the delay from
   a change to its frame and from an input to its picture, with the host locked for an hour. A way passes with 12
   frames a second at 1,280 pixels on a page that moves, a click seen within 250 ms at the 95th percentile, no frame
   from a still desktop, and no prompt.
7. `prompt`: set the guest's clock 35 days ahead, restart it, capture again.
8. `sites`: the list of pages is the owner's and stays private. Only the two counts are reported. Nothing hides what
   the browser is.
9. At the end remove the guest, the image, the program and its signature from the host, and show that nothing is left.

## Files

```
spikes/E11/vm/        the Swift program            spikes/E11/guest/     the guest's helper
spikes/E11/measure/   the scripts, one for each row of "Questions"
docs/plan/spike-results/E11.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `session`, `create` | on the host | Q1, Q2 |
| `channel`, `own_frames`, `egress` | on a development Mac, then the host | Q3 to Q5 |
| `picture`, `prompt`, `input`, `encoder` | on a development Mac, then the host with a phone | Q6 to Q9 |
| `memory`, `saved_state`, `copy` | on the host | Q10, Q11, Q13 |
| `inside`, `sites` | on the host, with the owner | Q12, Q14 |

## Gate

| Step | Passes when |
|---|---|
| Q1, Q2 | A guest created with no click starts 10 times in 10 from the right session, host locked. After a restart of the host: watched the next time it restarts anyway, and holds nothing up |
| Q3 to Q5 | One link is picked, and `egress` finds 0 routes |
| Q6 to Q8 (for L60b) | One way to the picture meets rule 6 on the owner's phone, at home and on mobile data, and Q7 shows no prompt for it |
| Q10 | The figures exist for 4 GB, calm and busy, and no start was forced. 8 GB is not offered on a host shared with CI |
| Q9, Q11 to Q14 | Each has an answer, yes or no, with its figure |
| `pnpm check` | All green; the result file holds no host detail |

If Q5 has no passing configuration, or no way of Q6 passes, the result says so, L60 is `blocked`, and R-226 rule 5
applies.

## Security requirements

| Id | How |
|---|---|
| SEC-075, SEC-260 | Behaviour 5 is the test that the relay is the only way out |
| SEC-261 | The spike configures no shared folder, clipboard or sound, and checks that none appears |
| SEC-263 | The guest's helper is given no key and no token of the owner |

## Audit notes

1. Check that the egress test ran as administrator inside the guest and that the listener was outside the proxy.
2. Check that every figure names the session it was taken in and the host's load.
3. Look for any private symbol in the Swift program.
4. The figures are of a trial; the budgets of R-222 hold once the product has met them on the host, measured with the
   daemon's own look at the memory.

## Defaults for open points

| Point | Default |
|---|---|
| Guest size for the figures | 8 GB and 4 cores, then 4 GB and 2 cores |
| Guest macOS | Apple's newest supported restore image |
| Frame format | JPEG, quality 60 |
| The run of 24 hours | The guest awake and idle for 1 hour in 4, off otherwise, with one start an hour |
