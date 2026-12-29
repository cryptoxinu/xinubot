# The phone, tried by hand

An empty form for a real phone. A simulator has no push from Apple, no lock that seals files and no camera on its lock screen.
The owner, or somebody who holds the phone, fills in a copy outside this repository. Nothing of a filled form comes back here.

## Before it

The share menu, the widgets and followed tasks are in no build until the owner has made three things. The first two are made on
Apple's page for identifiers and profiles, as no key of Apple's interface can make an app group:

1. The app group `group.<prefix>`, given to the identifiers `<prefix>.phone`, `<prefix>.phone.share` and `<prefix>.phone.widgets`.
2. The profiles of the last two, and that of the app made anew, as it now names the group.
3. At GitHub the secrets `XINU_SHARE_PROFILE` and `XINU_WIDGETS_PROFILE`, the new `XINU_PHONE_PROFILE`, and then the variable
   `XINU_SURFACES` with the value `YES`. For a build on the Mac both names go into `Identity.local.xcconfig`.

`scripts/owner-setup.sh`, or its word `renew` where it has ended before, does the first two and the secrets of the third with the
owner: it opens Apple's pages for the group and says what to choose. The variable stays to be set by hand, as it switches the
three things on. Until then only the tables of the pushes and the line about "near me" can be tried.

The app for an Apple Watch is the same kind of thing, and only for an owner who wears one. It costs nothing:

1. On Apple's page for identifiers: a new App ID, "App", with the bundle ID `<prefix>.phone.watchkitapp`. No tick is needed.
2. On its page for profiles: a new one of the kind "App Store Connect" for that App ID, with the certificate that the
   iPhone's app has. Download it.
3. At GitHub the secret `XINU_WATCH_PROFILE` with that file as base64, as the other profiles are, and the variable
   `XINU_WATCH` with the value `YES`. For a build on the Mac the name of the profile goes into `Identity.local.xcconfig`.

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

| No connection                     | Passes when                                                                                  | Result |
| --------------------------------- | -------------------------------------------------------------------------------------------- | ------ |
| The phone has no network, locked  | opening it shows "This phone is offline"                                                     |        |
| The Mac is quiet for long, behind | opening it shows "Your Mac has been quiet since", with one notice that goes at the next word |        |

## Outside the app

| Try                                                                   | Passes when                                                                     | Result |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------ |
| Share a page, a picture and a file of 10 MB, the phone in flight mode | the app shows each one later and sends nothing before the tap                   |        |
| Lock while a share loads, shows an error or has a comment in progress | The cover hides the content. VoiceOver cannot read it and Save does nothing     |        |
| Switch away from the host while editing, then return with it locked   | No preview or comment appears before both unlock and host activation            |        |
| Unlock and return to the same share sheet                             | Editing and VoiceOver resume with the comment intact. Save adds one item        |        |
| Share, and force-quit the app before it opens                         | the next start shows it, and the talk has it once                               |        |
| Share a file of more than 50 MB                                       | the page says that it is too large                                              |        |
| Place each widget, then lock the phone                                | no name, no place and no title can be read; at most "Open Xinu Bot to see this" |        |
| Take a widget away and open the app                                   | placed again without opening the app, it is empty                               |        |
| Follow a task and lock the phone                                      | the lock screen shows the state and the steps, no title and no button           |        |
| Follow a task with two approvals in its talk. Tap on the Lock Screen  | after unlock only its card opens. No decision is sent or signed                 |        |
| Tap "Needs you" in the Dynamic Island for the same task               | the same card opens. Approving still requires Face ID in the app                |        |
| Answer that card elsewhere or let the activity go stale, then tap it  | the talk opens without selecting the other waiting card                         |        |
| Share a photo that the camera took, and look at it in the talk        | the app says once what happens to photos; the copy names no place and no camera |        |
| Choose "Show in Widgets" for a view you kept, and place its widget    | the widget offers this view and no other; "Take out of Widgets" empties it      |        |
| Follow a task, end the app, and swipe the task off the lock screen    | after the next start of the app the Mac sends nothing more for it               |        |
| Stop following                                                        | it is gone at once, and the task goes on                                        |        |
| Ask a bot through Siri while the phone is locked                      | the phone has to be unlocked first                                              |        |
| Ask "coffee near me", first allowing it once, then not allowing it    | an answer near you; then the question "Near which place?"                       |        |
| Remove the phone at the Mac                                           | the widgets are empty, nothing is followed, and what was shared is gone         |        |

## On the Watch

With the app for the Watch installed from the iPhone's Watch app. Both stand near the Mac's network unless the line says otherwise.

| Try                                                             | Passes when                                                                 | Result |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- | ------ |
| A reminder arrives while the iPhone is locked                   | the wrist offers "Done" and the two later times, and each does what it says |        |
| Answer a finished task from its notice, by voice                | the words stand in that talk once                                           |        |
| Say something in the Watch's app, the iPhone locked in a pocket | the words stand in the talk, and the answer is on the wrist                 |        |
| The same with the iPhone in flight mode, then out of it         | "Goes when your iPhone is near", then the talk has it once                  |        |
| The same with the Mac asleep or out of reach, then back         | "Goes when your iPhone reaches your Mac", then the talk has it once         |        |
| Ask for something that needs a yes                              | "Waiting for you on your iPhone"; no button on the wrist gives it           |        |
| Take the Watch off, then look at it                             | no name and no line can be read, also in the picture that the system kept   |        |
| Put it on without the passcode                                  | it asks for the passcode and shows nothing before it                        |        |
| Remove the iPhone at the Mac, then open the Watch's app         | "Open Xinu Bot on your iPhone", and no bot                                  |        |
