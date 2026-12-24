# E15: one sitting of 40 minutes

You need the host Mac, an iPhone, a Mac with Touch ID, and a printer. Every value is made up. Nothing here asks for a
real password, card or paper. Each screen of the app writes its own result; you only press and look.

## Before (10 minutes, a builder can do it)

1. In `spikes/E15/app` run `xcodegen generate` and open `E15.xcodeproj`.
2. Under "Signing", choose your team for both targets. Give both the same new bundle identifier if Xcode asks.
3. Install `E15Phone` on the iPhone. Build `E15Mac` and copy it to the Mac with Touch ID and to the host's account that
   will own the installation.
4. Print `app/specimens.html` at full size and cut out the five papers.

## The sitting

| Min | Where | Do | Look for |
|---|---|---|---|
| 0 | Host | Open E15, **Q1**. "Make the key", then "1,000 wraps now" | 0 failures |
| 2 | Host | "The same in 30 seconds", lock the Mac at once, wait one minute, unlock | 0 failures |
| 4 | Host | **Q4**, "Ask the system" | What it answers in this account |
| 5 | Host | From a second standard account, in Terminal: `python3 -I environment.py others` (**Q8**) | 0 gave variables |
| 7 | Host | Restart. Sign in. Open E15, **Q1**, "1,000 wraps now". Do **not** make a new key | 0 failures |
| 12 | Host | Install E15 once more with a higher build number over the old one, run Q1 again | 0 failures: the key outlives an update |
| 14 | iPhone | **Q2**, "Ask first, then both", ten times. Tap how often you were asked | 1 each time |
| 17 | iPhone | The other way, ten times | 1 or 2 |
| 19 | iPhone | Leave the app and start the clock: five minutes. Go on with the Mac | |
| 19 | Mac | **Q2**, both ways, five times each, with Touch ID | 1 or 2 |
| 22 | Mac | **Q6**: take a screenshot, a recording, share the screen in a call, open Mission Control. For each value choose what the picture shows | hidden, shown or black |
| 25 | iPhone | **Q2**, "Again with the old gesture" | Asked again, or not |
| 26 | iPhone | **Q3**: once, then unplugged 40 times | Time and battery |
| 28 | iPhone | **Q6**: screenshot, recording, sharing in a call, app switcher | hidden, shown or black |
| 32 | iPhone | **Q7**: copy. After 10 seconds paste in Notes here and on the Mac; after 70 seconds again | Came, then nothing; on the Mac never |
| 35 | Mac | **Q7**, the other way round | The same |
| 37 | iPhone | **Q9**: a picture of each of the five papers | number yes, date yes |
| 39 | All | "Send the results", then "Remove the keys and results", then delete the app | |

## Afterwards

Paste the results into `docs/plan/spike-results/E15.md`. They hold no value, no picture and no name of a machine. Look
through your photos and recordings of the sitting and delete them.
