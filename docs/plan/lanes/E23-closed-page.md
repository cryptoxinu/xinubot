# E23. Is the frame of a free page closed

| | |
|---|---|
| Phase | 4, before L90c |
| Size | S |
| Needs | L90a |
| Unblocks | L90c, or drops it |
| Branch, code, result | `spikes/E23/`, this file |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

R-421 allows one exception to "the app has no web view": a page that a bot wrote, shown in a closed frame. This spike
finds out on a real iPhone and a real Mac whether the frame can be closed as R-422 says, with which settings of the
system's web view, and what stays open. Its answer is a yes or a no for each of six points. Two points that cannot be
proved, or one that leaves a way to the network with scripts on, and L90c is not built (R-426).

## Why a spike and not a rule

The plan names what must hold and not how the system grants it, because the names and defaults of the web view's
settings change between versions of the systems, and the documentation was not at hand when section 27 was written.
The builder reads the current documentation of the web view first, writes down each setting with the version it was
read for, and then proves each one by trying to get out. A setting that is only read about counts as not proved.

## Questions

| # | Point of R-422 | Question | Pass |
|---|---|---|---|
| Q1 | No network | Can every load but the bundle's own be refused: fetches, sockets, event streams, beacons, pictures, styles, fonts, frames, forms, refresh, prefetch of pages and of names, peer connections, workers? | A capture at the router shows 0 packets caused by the page, look-ups of names included, for each way of ST-270 |
| Q2 | Nowhere to go | Can every navigation be cancelled: links, new windows, schemes of other apps, universal links, downloads, the back gesture? | 0 navigations; no other app opens; nothing is downloaded |
| Q3 | Nothing kept | Is the page's data store off the disk and gone when the page closes: every kind of storage, cookies, caches? | 0 bytes of the page in the app's container after it closes and after the app is ended while it is open |
| Q4 | None of the device | Do camera, microphone, place, motion, clipboard, files, printing, sharing, dialogs, full screen and auto-fill stay shut with no prompt of the system? | 0 prompts, 0 grants, 0 reads of the clipboard without his paste |
| Q5 | Its own process | Does the page run outside the app's process, with nothing of the app in it, and can its script be held in a world that sees only the bridge? Can the bridge be limited to the bundle's main frame? | A memory image of the web process holds no key, token or address of the host; a script in the page's world reaches no name but the bridge's four |
| Q6 | A leash | Can the app stop the page off screen and under a sheet, end it after 5 seconds of holding the processor and at 150 MB, and keep it silent off screen? | Each within its limit, with the frame's line and "Start again" |

Three more, which decide how L90c is built and not whether:

| # | Question |
|---|---|
| Q7 | Can the app dim the page, hold it still and keep touches and keys from it while a sheet is up, on both systems? |
| Q8 | Can a bar of the app stand above the keyboard whenever the page has it, and can hidden fields and auto-fill be ruled out by settings, or only by the check of the bundle? |
| Q9 | What does the web view cost: memory and start time of the first free page on the oldest supported iPhone? Budget: 150 MB and 1 second |

## Method

- A small app of its own in `spikes/E23/`, with the web view in one file, and the bundle of ST-270 that tries every
  way out and reports each attempt on its page. No code of the product is changed.
- Both devices on a network whose router records every packet; the run is repeated with the device on mobile data
  through a recording proxy. A second bundle does nothing, as the base line of what the system itself sends.
- Each setting is switched off once, to see the attempt it stops get out: a probe that never fails proves nothing.
- The newest released systems and the oldest the apps support. Invented content only; no account, nothing bought.

## Result

To be written by the builder: the verdict in one line; the table of Q1 to Q9 with yes, no or "scripts off"; the
table of settings, each with the version it was proved on; what stays open, as rows for the accepted risks; the
figures of Q9. On a yes, L90c takes the table of settings as it stands (its rule 45). On a no, the designer marks
L90c `dropped`, and R-426 and rule 44 of L90 hold.
