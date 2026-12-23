# E12. The system's doors to Apple Passwords

| | |
|---|---|
| Phase | 4 (a prerequisite inside the phase; not part of the Phase 0 gate) |
| Size | S |
| Needs | L00, E7 |
| Unblocks | L52 |
| Branch, code, result | `spike/E12-passwords-doors`, `spikes/E12/`, `docs/plan/spike-results/E12.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Show on the owner's iPhone and Mac, with one login made for the test, what the two documented ways really give a
build signed for the owner's devices: AutoFill into fields of our own, and Apple's transfer of selected entries to
another app. An exported password file is not tried: it holds every login and is not used (R-194).
Nothing reads Passwords: every step is the owner's own act in the system's own windows.

## What needs the owner

- About 30 minutes with the iPhone and the Mac.
- Two logins that the owner makes in Passwords for a test site of the spike, one with a verification code set up,
  and deletes afterwards. No real login is used, shown or transferred.
- Installing the test build on both devices and removing it at the end.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does a field of our own app offer the system's picker, on both systems, and in how many taps? | The fill steps |
| Q2 | Is the test build offered by Passwords in "Export Data to Another App", on each system? | The exchange steps |
| Q3 | What does the exchange hand over for the test login: password, code seed, a passkey flag? | The received structure, values hidden |
| Q4 | Does the transfer let the owner select single entries, and does only that selection arrive? | Two test logins, one selected |
| Q5 | Does the extension have to be switched on in the system's settings, and does it then appear as a place to save or fill? | The settings check |

## Read first

- `08-rulings.md` R-194, R-195; `03-decisions.md` D61
- `04-security.md` SEC-239, SEC-241
- `lanes/L52-owner-passwords.md`: "Interfaces" (`LoginSheet`, `BringOver`)
- Apple's current pages for the credential import and export managers and for credential provider extensions

## In scope

- A test app for iPhone and Mac with the two fields, the extension target that declares the exchange and offers no
  credential, and the receiving code.
- A screen that shows what arrived as field names and lengths only.

## Out of scope

- Any login but the two test ones. Any exported file. Any call that reads a keychain or Passwords. A helper, a daemon or a network call.
- Distribution through TestFlight, unless Q2 fails for the device build; then it is tried once and recorded.

## Interfaces

The result file holds, for each system: yes or no for Q1, Q2 and Q5, the taps of Q1, the field names of Q3 and Q4, and
the system version. It holds no site, user name, value or screenshot.

## Behaviour

1. Q1: with the test login in Passwords, the owner opens the sheet and fills both fields from the system's picker.
   The spike counts taps from the sheet to both fields filled, and records whether the login was suggested at once
   or had to be searched.
2. Q2 and Q3: the owner starts the export in Passwords and looks for the test app. If offered, the test login is
   sent; the app shows which fields arrived.
3. Q4: with two test logins in Passwords, the owner selects one for the transfer. The app shows how many entries
   arrived and of which kinds.
4. Q5: the settings are looked at before and after the install; the extension is switched on only if Q2 needs it.
5. Every value the app received is overwritten when its screen closes. The spike writes nothing to disk but the
   result's yes and no.
6. At the end the test logins, the test site's account and both builds are removed.

## Files

`spikes/E12/` (the two app targets, the extension); `docs/plan/spike-results/E12.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `no_store_calls` | unit | The spike's code names no keychain or credential-store call |
| `values_not_kept` | unit | After the screen closes no received value is in memory the app still holds, and none was written |

## Gate

| Step | Passes when |
|---|---|
| Q1 | Both systems fill both fields. If one does not, L52's sheet on that system keeps the view of the page as its only way, and the result says so |
| Q2 | Recorded as yes or no for each system. "No" is a valid answer: L52 then builds "Add logins", one AutoFill pick for each login, and no transfer |
| Q3, Q4 | The field names are recorded. If more than the selected entry arrives, the transfer counts as "no" |
| Rule 6 | Nothing of the spike is left on either device |

## Security requirements

| Id | How |
|---|---|
| SEC-239 | Only the app's own fields and the system's own calls for receiving are used. |
| SEC-241 | Values are held in memory and overwritten; nothing is stored. |
| R-092 | The result holds no owner data. |

## Audit notes

Spikes are not audited. The designer checks that L52 claims nothing the result does not show.

## Defaults for open points

| Point | Default |
|---|---|
| Q2 yes on one system only | The transfer is built for that system, "Add logins" for the other |
| The picker needs more than 6 taps | L52 keeps the sheet and adds nothing; the count is reported to the owner |
