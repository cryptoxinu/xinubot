# The phone, tried by hand

An empty form for a real phone. A simulator has no push from Apple, no lock that seals files and no camera on its lock screen.
The owner, or somebody who holds the phone, fills in a copy outside this repository. Nothing of a filled form comes back here.

## Before it

The share menu, the widgets and followed tasks are in no build until the owner has made an app group. `scripts/owner-setup.sh`
registers the identifiers and makes a profile for each, but no key of Apple's interface can make the group itself, so those first
profiles do not name it. Three steps are left, the first on Apple's page for identifiers:

1. The app group `group.<prefix>`, given to the identifiers `<prefix>.phone`, `<prefix>.phone.share` and `<prefix>.phone.widgets`.
2. The profiles of all three made anew, as they now name the group: Apple calls the old ones invalid. The renewal of
   `scripts/owner-setup.sh` does it and hands in `XINU_PHONE_PROFILE`, `XINU_SHARE_PROFILE` and `XINU_WIDGETS_PROFILE`.
3. At GitHub the variable `XINU_SURFACES` with the value `YES`. For a build on the Mac the names of the two profiles go into
   `Identity.local.xcconfig`.

Without them only the tables of the pushes and the line about "near me" can be tried.

## Pushes

Each line once on Wi-Fi and once on mobile data, with a question, an approval and a finished task. The time that a push takes is
written down and fails nothing.

| State of the app | It arrives, unless the system holds it | A tap opens that card after Face ID | It is there once | Seconds |
| ---------------- | -------------------------------------- | ----------------------------------- | ---------------- | ------- |
| In front         |                                        |                                     |                  |         |
| Behind           |                                        |                                     |                  |         |
| Force-quit       |                                        |                                     |                  |         |
| Locked           |                                        |                                     |                  |         |
| Low Power Mode   |                                        |                                     |                  |         |
| Focus            |                                        |                                     |                  |         |

| No connection                       | Passes when                                                                                  | Result |
| ----------------------------------- | -------------------------------------------------------------------------------------------- | ------ |
| The phone has no network, locked    | opening it shows "This phone is offline"                                                     |        |
| The Mac is quiet for long, behind   | opening it shows "Your Mac has been quiet since", with one notice that goes at the next word |        |

## Outside the app

| Try                                                                  | Passes when                                                                       | Result |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| Share a page, a picture and a file of 10 MB, the phone in flight mode | the app shows each one later and sends nothing before the tap                    |        |
| Share, and force-quit the app before it opens                        | the next start shows it, and the talk has it once                                 |        |
| Share a file of more than 50 MB                                      | the page says that it is too large                                                |        |
| Place each widget, then lock the phone                               | no name, no place and no title can be read; at most "Open Xinu Bot to see this"   |        |
| Take a widget away and open the app                                  | placed again without opening the app, it is empty                                 |        |
| Follow a task and lock the phone                                     | the lock screen shows the state and the steps, no title and no button             |        |
| Follow a task that then asks for an approval                         | it says "Needs you"; a tap opens the talk, and Face ID is asked for there         |        |
| Stop following                                                       | it is gone at once, and the task goes on                                          |        |
| Ask a bot through Siri while the phone is locked                     | the phone has to be unlocked first                                                |        |
| Ask "coffee near me", first allowing it once, then not allowing it   | an answer near you; then the question "Near which place?"                         |        |
| Remove the phone at the Mac                                          | the widgets are empty, nothing is followed, and what was shared is gone           |        |
