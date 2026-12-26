# E23: is the frame of a free page closed

The answer stands in `docs/plan/lanes/E23-closed-page.md`. This folder is what produced it. Invented content only.

| Part | What it is |
|---|---|
| `pages/escape.*` | A page that tries every way of ST-270 |
| `pages/scripts-off.html` | The same ways without a script |
| `pages/worker.*` | The narrower form: the bot's script in a worker, without a document |
| `pages/leash.*`, `pages/still.html` | A page that counts, spins and eats memory; one that does nothing |
| `app/Sources/FreeFrame.swift` | The one file with the web view. Each setting is a layer that can be left out |
| `app/Sources/Listener.swift` | The witness inside the app: what arrives at this device's own address |
| `app/Sources/Run.swift` | Every case after the other, one line of JSON for each step |
| `measure/measure.sh` | Runs the app with a capture of the network beside it; searches the disk and the memory from outside |
| `measure/judge.ts` | Reads what was seen and says yes, no or not shown for each point |

A way counts as closed only when the same way was seen getting out of the open page. Each way tries three places: a name that nobody has,
under `example.com` (its look-up shows), an address kept for documents (its first packet shows) and the listener in the app.

`app/project.yml` needs `xcodegen`. The app has a language mode of Swift 5 and uses one name of the system's own,
`_webProcessIdentifier`, only to measure; the product must not use it.
