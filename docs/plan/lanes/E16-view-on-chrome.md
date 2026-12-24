# E16. The view, measured on real Chrome

| | |
|---|---|
| Phase | 4 (a prerequisite inside the phase; it may run as soon as E3 is done; not part of the Phase 0 gate) |
| Size | S |
| Needs | L00, E3, E7 |
| Unblocks | L54 |
| Branch, code, result | `spike/E16-view-on-chrome`, `spikes/E16/`, `docs/plan/spike-results/E16.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Before the stream of the view is fixed, measure what Chrome on the locked host really gives and costs when its page
is shown live on an iPhone and a Mac. The result sets the figures in the gate of L54 and says whether frames over the
existing socket are enough.

## What needs the owner

- The go-ahead for the host, under the rules for tests there: one test at a time, and nothing left behind.
- An iPhone and a Mac on the home network, and the iPhone once on mobile data, for about an hour.
- The pages are fixtures served by the spike. No account is signed in and no page of the owner is opened.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | At which size and quality is text of 14 points on a page readable on the phone? | The legibility set |
| Q2 | How many bytes and frames does each scene give: scrolling text, photos, typing, a still page, the list alone? | The scene runs |
| Q3 | What is the delay from a change in Chrome to its picture on the device, at the median and the 95th percentile, at home and on mobile data? | Marks in the page, read by the device |
| Q4 | What is the delay from a tap on the device to its effect in the page, and from the request for control to the first input that counts? | The same |
| Q5 | What do one viewer, two viewers of different speed and a third that stalls cost: processor and memory of the daemon, of Chrome and of the helper, each apart, and the daemon's total? | The process samples |
| Q6 | How long from a tap to the first picture, 20 times with Chrome awake and 20 with it asleep? | The start runs |
| Q7 | What does 10 minutes of watching cost the phone's battery? | The phone's own figure |
| Q8 | Is one frame after the other, each acknowledged, enough for the rates wanted, or is a small window of frames in flight needed? | Both forms, measured |

## Read first

- `08-rulings.md` R-197, R-198; `03-decisions.md` D62
- `lanes/L54-computer-view.md`: "Interfaces", rules 4 to 7
- `spike-results/E3.md`: Chrome on the locked host, its flags and its screencast

## In scope

- A test server that starts Chrome as E3 found, serves the fixture scenes, and sends frames over one socket in the
  two forms of Q8.
- A test app for iPhone and Mac that shows the frames and reads the marks.
- The figures, recorded as aggregates for each scene, network and number of viewers.

## Out of scope

- Control by a model, sign-in, any real page, any recording. Hardware video encoding, unless Q2 and Q5 show that
  pictures over the socket cannot meet the targets; then one run with it is added and reported.

## Interfaces

The result file holds one table for each question, with medians and 95th percentiles, and one line for each gate row
of L54: the figure to use. It holds no picture and no host detail.

## Behaviour

1. Each scene runs for 60 seconds, three times, locked, with the lid closed, and once with another account at the
   screen if spike E3 found that Chrome can be watched then (R-260).
2. The starting targets are those of R-198, point 4. A target that is missed is reported with the figure reached and
   what would be needed to reach it; it is not lowered silently.
3. Memory is reported both as the daemon's growth over idle and as its total.
4. At the end no process of the spike runs and nothing of it is left on the host or the devices.

## Files

`spikes/E16/` (the server, the scenes, the two test apps); `docs/plan/spike-results/E16.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `marks.read` | unit | The device reads a mark's time from a frame within one frame |
| `scenes.fixed` | unit | Each scene plays the same content on every run |

## Gate

| Step | Passes when |
|---|---|
| Q1 to Q8 | Each has its figures, for the home network and for mobile data |
| The line for L54 | First picture, delay, input, processor, memory and battery each have a figure, and the form of Q8 is chosen |
| Rule 4 | Nothing is left behind |

## Security requirements

| Id | How |
|---|---|
| R-092 | The result holds aggregates only. |
| SEC-249 | The spike captures only while a viewer is connected, and shows that the count is zero without one. |

## Audit notes

Spikes are not audited. The designer checks that L54's gate holds no figure the result does not give.

## Defaults for open points

| Point | Default |
|---|---|
| A target that cannot be met with pictures over the socket | The lower rate is taken first; hardware encoding only if the picture is then not usable |
| The host is busy with other work during a run | The run is repeated; the busy run is reported, not dropped |
