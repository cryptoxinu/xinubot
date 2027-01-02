# E23: the owner's ten minutes with the iPhone

Everything in it is invented. Nothing is bought, no account is used.

1. **Put your iPhone at the Mac's cable, unlock it and turn its Wi-Fi off.** It then uses mobile data.
2. **Open `E23.command` on the Mac and type the Mac's password once.** The iPhone works by itself for about nine minutes. Then it says
   when to tap: a few times, and a few times more. To the two questions at the end answer "Don't Allow".
3. **Read the text that opens on the Mac.** It is good when points 1 to 4 and "6 A leash, the bot's script in a worker" say YES. Point 5
   says NOT SHOWN and the other point 6 says NO: both are known. If the iPhone asked anything earlier, opened another app or made a
   sound, say so.

---

**Before, by a builder** (five minutes, with the iPhone at the cable, on that Mac): `measure/prepare.sh <team> <name of the iPhone> <folder>`.
It builds both apps, puts one on the iPhone and writes `E23.command`. It needs Xcode, `xcodegen` and Node 24, and stops with a sentence
when one is missing. Use a folder on the drive for builds.

**Afterwards, by a builder:** turn Wi-Fi on again with the owner, copy `result.txt` into the brief, delete the app from the iPhone and the folder.

**What only this can show:** mobile data; the real camera, microphone, place and motion sensor; at how much memory an iPhone ends a
page; a finger on a held page; the worker's leash and the start time on an iPhone. The memory of a page's process cannot be read on an
iPhone by anybody: the Mac and the simulator stand for it.

**What has been tried:** `measure/rehearse.sh` did all of it on a rented Mac with a simulator in the iPhone's place: 8.5 minutes for the
iPhone's part, 10 for the Mac's beside it, and the text at the end. Not tried without
a real iPhone: signing, putting the app on it, and the capture over the cable.
