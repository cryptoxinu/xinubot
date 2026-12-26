# E26: the phone as the one that pairs

Brief: `docs/plan/lanes/E26-phone-pairs.md`. Result, with what is only read and what is measured:
`docs/plan/spike-results/E26.md`. Nothing here has run on a phone yet.

| Part | Does | Question |
|---|---|---|
| `app/`, target `E26Pairs` | Starts the system's flow for a new Matter device. Its one entitlement is an app group | Q1, Q7 |
| `app/`, target `E26Setup` | The extension that the system calls: takes the system's own Wi-Fi and Thread network, and hands the code of the new pairing window to the Mac | Q2, Q3, Q4 |
| `desk.ts` | The Mac's end: opens the sealed code, puts it on the pasteboard for "Add" in Rooms, tells the phone how it ended | Q4, Q7 |
| `app/`, target `E26Home` | Adds the device to Apple Home with the system's sheet; lists names and rooms of Apple Home on the screen | Q5, Q6 |

The notes of the app hold times, counts and kinds of errors. No code, no key, no name of a device, a room or a network
is in them. What `E26Home` lists stays on its screen.

## Before the day

1. Put an identifier of your own into `E26_ID` in `app/project.yml`, then `xcodegen generate` in `app/`.
2. Choose the team in Xcode for the three targets. Install `E26Pairs` and `E26Home` on the iPhone.
3. Archive `E26Pairs` and send it to TestFlight for people of the team. That is the second build of Q1.

## The sitting

At home, with the phone on the home's Wi-Fi, and the house of Xinu Bot working on the Mac (L92j). Reset both test
devices first.

| Do | Look for |
|---|---|
| On the Mac `node spikes/E26/desk.ts`. In E26 on the phone paste its line, "Is it there?", allow the local network | "The Mac answered" |
| Wi-Fi device: "Add a new device", scan its code. When the Mac asks, paste into "Add" in Rooms, wait for the tile, say `y` | Q1, Q2, Q4: the flow ends without an error, and the tile switches the device. Was a Wi-Fi password asked for? By whom? |
| Was Apple Home offered at the end of that flow? | Q5 |
| Settings, General, Matter Accessories | Whom the device lists. Remove it there from everything but Xinu Bot, if that is offered: does the tile still work? |
| `E26Home`, "Add to Apple Home" | Q5: is the device offered without a reset, and without its code? |
| `E26Home`, "Ask" | Q6: the words of the question, then names and rooms |
| Thread device with Apple's border router: the same as with the Wi-Fi device | Q3, Q4. The tile proves that the Mac reaches it through the border router |
| Thread device again after a reset, with only the other maker's border router powered | Q3 |
| The Wi-Fi device after a reset, with the build from TestFlight | Q1 |
| Three more times with the Wi-Fi device, by the clock from the scan to the tile | Q7: at most 60 s each |
| "Send the notes", "Clear the notes and the Mac", delete both apps, end `desk.ts` | |

A device is reset by its maker's way, and removed in Settings, General, Matter Accessories as well.
