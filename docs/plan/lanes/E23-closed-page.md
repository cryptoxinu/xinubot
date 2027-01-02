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

**Verdict: yes for the form that R-625 took, the bot's script in a worker of a page that is the app's own, on a rented Mac and in
the simulator of the iPhone. On a real iPhone: not measured on a real one yet.** Nothing got out of the page. A whole page
written by the bot, as R-422 first had it, is a no: the app cannot end its loop. No form lets the app see how much memory a page takes, so
no number is promised.

Measured on macOS 27.0.1 and in the simulator of iOS 27.2, Xcode 27.2, on 2026-12-26. Not tried: an older system, mobile data.
Runs: 51931678091 (all points) and 51936409948 (the closed page alone, then an open one, with a picture after each), in both of which
the capture that decides lost no packet, and 51923845526 (each setting alone; its capture lost
packets, so it is used only for what it saw getting out, never for a silence); 51940830215
(the worker's leash alone; it ended at the machine's time limit, after both leashes had been measured whole).

| # | Mac | Simulator | What was seen |
|---|---|---|---|
| Q1 | yes | yes | 0 look-ups, 0 packets, 0 arrivals from the closed page. The open page got out by 43 of 49 ways. Without scripts: 0, control 11 of 15. In a worker: 0, control 9 of 11 |
| Q2 | yes | yes | 0 of 26 ways left the page, nothing was downloaded, no other app opened. The open page left by 16 on the Mac, but it opened no other app there either (telephone, mail, our own scheme), so that part is for the sitting. The one packet counted at `location` came from the open page before it: the same port of the sender |
| Q3 | yes | yes | 0 files with the page's word while it was open, after it was closed, and after the app was ended with it open. The open page left 7 and 8 |
| Q4 | yes | yes | 0 of 30 asks were granted, 0 questions of the system, the clipboard neither read nor written. The open page brought up the questions for microphone, place and local network, wrote to the clipboard and kept the screen on. Run alone, the closed page left the screen free of questions; the open page after it did not. Passkeys, payment, notices and full screen were not granted to the open page either, so for them this proves little |
| Q5 | yes | yes | Another process. All its memory was read: the app's secret 0 times, in the app itself 5 and 3 times, in a page that was handed it 8 times. Calls from other frames were refused |
| Q6 | **no** | **no** | See below |
| Q7 | in part | not shown | Under a picture 3 keys stayed 3. The clicks of the control did not reach the page either, so clicks are not shown. A finger is for the sitting |
| Q8 | not tried | not shown | The app's bar did not come up in the simulator, which may be its keyboard of the Mac. Hidden fields and auto-fill: no setting was found, so the check of the bundle has to refuse them |
| Q9 | 0.3 to 0.7 s, 16 MB | 0.7 to 0.9 s, 17 MB | First word of a page, and the weight of its process. Within the budget, but on a Mac's processor |

**Ways that even the open page did not show,** so they count as not proved and the check of the bundle refuses each by name (L90, rule 46):
`prefetch`, speculation rules, icons, `<model>`, service workers, and names of links that nobody taps; in the worker fonts, a canvas
filter with an address, and peer connections. Without scripts also `dns-prefetch`.

### The leash

| Part | A whole page with scripts | The bot's script in a worker, on a Mac | The same on an iPhone |
|---|---|---|---|
| Stopped off the screen | **No.** It is slowed to about one tick a second and goes on, for 30 seconds too | **Yes.** The app ended it in 0.16 s; it counted 54 when it left and 54 when it came back 12 s later, and the processor was at rest. The control that was not ended went on: from 56 to 294, 4.8 s used in 11 s. "Start again" counted anew | Not measured on a real one yet. Simulator: ended in 0.03 s, 54 and 54; the control went on slowly, from 38 to 63 |
| Ended after 5 s of holding the processor | **Half.** The app takes it away after 5.1 s and a new one starts, but the old process goes on at a full processor until the app ends (13.9 s used in 13 s, long after it was taken away) | **Yes.** The app's own page ended it after 5.2 s without an answer, answered itself all the while, and the processor then rested: 0.0 s used in 9 s | Not measured on a real one yet. Simulator: 5.1 s, then 0.0 s used in 11 s |
| Memory | A page took 500 MB; the app could not see it, and the system did not end it | The same. R-625 promises no number | Not measured on a real one yet |
| Silent | Sound and speech made by script are gone from the closed page. A sound file in the bundle was not tried | A worker has no sound | Not measured on a real one yet |

### The settings

| Setting | What it shuts, seen by leaving it alone in force or out |
|---|---|
| Content policy with `sandbox allow-scripts` (`FreeFrame.swift`, `Bundled.policy`) | All loads and forms, storage, and the page's own origin. Alone it let peer connections, `dns-prefetch` and `preconnect` out |
| The web view's own content rules, block all | All loads. Alone it let peer connections and WebTransport out |
| Proxy of the data store to a dead port, no way around | Names and addresses outside. Alone it let this device's own address and peer connections through |
| Lockdown for this page | Peer connections, sound by script, speech, notices. Alone it let every load out |
| A script before the page: takes away peer connections, WebTransport, clipboard, share, staying awake, passkeys, payment | Without it the closed page wrote to the clipboard, brought up the system's paste menu and kept the screen on. No setting shuts these three |
| Delegates that cancel all | Navigation, windows, downloads, camera, place, files, dialogs |
| A data store that is never on the disk | The second lock of Q3: without it the policy alone kept the disk clean |

With any one of policy, rules, proxy, lockdown, the header against names, or the script left out, still nothing got out to the
network: each way is shut at least twice.

### What stays open

- **Memory has no limit of ours** (R-625). Only the system's own holds; at how much an iPhone ends a page is for the sitting.
- **Proved weakly:** passkeys, payment, notices, full screen and opening another app. The closed page got none of them, but the open
  page did not either, so the control says nothing. In the worker the name for notices is not there at all.
- **The clipboard rests on a script of ours,** not on a setting. The page tried to get it back through an empty frame and was refused.
- **A new system may change any of this.** ST-270 runs again before a free page is shown on it.

### Only a real iPhone and a real Mac can prove

Camera, microphone, motion, place and saved passwords with the real parts there; mobile data; a finger on a held page; the system's
own limit of memory; the worker's leash and Q9 on an iPhone. It is ten minutes of the owner's in three steps
(`spikes/E23/OWNER-STEPS.md`). The whole of it was rehearsed on a rented Mac with a simulator in
the iPhone's place (run 51952567857), from building to the text at the end: 8.5 minutes for the iPhone's part, 10 for the Mac's beside
it. The Mac's text said yes for points 1 to 4 a third time. The text for the simulator was empty in places, as the app could not write to a path that
was not whole; its own words were kept beside it and say the same as before, and the path is repaired. Signing, putting the app on an
iPhone and the capture over the cable were not tried: they need a real one.

### What was ruled

R-625 took the worker and gave up the 150 MB. R-422 to R-426, SEC-393 to SEC-398 and the rules 45 to 56f of L90 say it as it is built.
