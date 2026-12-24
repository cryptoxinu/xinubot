# E15. The vault's keys and its reader, on the real machines

| | |
|---|---|
| Phase | 2 (a prerequisite inside the phase; not part of the Phase 0 gate) |
| Size | M |
| Needs | L00, E6, E7 |
| Unblocks | L80, L81 |
| Branch, code, result | `spike/E15-vault-keys`, `spikes/E15/`, `docs/plan/spike-results/E15.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Show on the host Mac and on a real iPhone, with made-up values only, that the keys of R-314 work as the rule needs,
that one gesture covers a signature and an opening, that a model on the host can be the reader of R-312 inside the
installation's own account, and how far a view can be kept out of pictures. Each answer chooses between the rule and
its stated fallback.

## What needs the owner

- About 40 minutes with the host Mac and the iPhone, once.
- Installing the test builds and removing them at the end; approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does a key-agreement key in the Secure Enclave of the host Mac, without a presence check, serve as the recipient of the public-key wrap, also while the account that owns it waits behind the lock and after a restart and first sign-in? | 1,000 wraps and openings in each of those states |
| Q2 | On the iPhone and on a Mac with Touch ID: does one Face ID or Touch ID cover a signature with the approval key and an opening with a second Enclave key? How many prompts does the owner see? | The count of prompts over 20 tries, and after 5 minutes in the background |
| Q3 | How long do 500 items take to wrap again for a new owner key, on the phone? | The time, and the battery cost as the system reports it |
| Q4 | Is macOS's on-device model there in an account that is signed in to no iCloud (R-260), and how does it do on the sets of `evals/vault-intake/`? Time, refusals, memory of ours while it rests | The three sets, run on the host |
| Q5 | If Q4 is no: which small local model, as a job under R-168 (256 MB at rest: none; a start under 2 seconds; under 4 GB while it runs), reaches the same figures? | The same sets with at most three candidates |
| Q6 | Which way of hiding a view keeps a shown value out of a screenshot, a screen recording, screen sharing and the app switcher, on iOS and on macOS? | One made-up value, each kind of picture, each system |
| Q7 | Does a pasteboard entry marked as concealed, local and expiring behave so on both systems, also with a second Apple device near? | The entry read from another app and from another device after 10 and after 70 seconds |
| Q8 | Can another account of the host read the environment of a process of the installation's account? | The system's own tools, from a second standard account (with E13's set-up) |
| Q9 | Does the system's text reader find the number and the date on a test card, and the machine line of a specimen passport, on the phone and in the helper on the host? | Five printed specimens |

## Read first

- `08-rulings.md` R-260, R-312, R-314, R-315, R-320; R-168
- `04-security.md` SEC-047, SEC-157, SEC-303, SEC-320 to SEC-324
- `evals/vault-intake/README.md`
- Apple's current pages for CryptoKit's Secure Enclave keys and HPKE, LocalAuthentication contexts, the Foundation
  Models framework, and the pasteboard options of UIKit and AppKit

## In scope

- A command-line program and a small app for the host; a small app for iPhone and Mac. Made-up values only.

## Out of scope

- Any real secret, account or picture of a real card or paper. The daemon, the helper and the vault's store.
- Choosing a cipher: R-314 names the scheme, and the spike only shows that the platform carries it.

## Interfaces

The result file holds a yes or no and the figures for each question, the system versions and the hardware kind. It
holds no value, no picture and no name of the machine.

## Behaviour

1. Q1 and Q2 use keys made for the spike and deleted at its end.
2. Q4 and Q5 run the committed sets; nothing of the sets is changed for the spike.
3. Q6 records, for each system and each kind of picture, "hidden", "shown" or "black frame".
4. Every scratch folder is made with `mktemp -d` and removed on exit; no model file stays on the host unless Q5 chose
   it, and then its name, licence and digest go into the result.
5. At the end the builds, the keys and the test accounts are removed.

## Files

`spikes/E15/`; `docs/plan/spike-results/E15.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `wrap.round_trip` | unit | A wrap to a software key of the same curve opens, with the item's header bound in; a changed header does not |
| `sets.unchanged` | unit | The sets have the digests of the commit the result names |

## Gate

| Step | Passes when |
|---|---|
| Q1 | Yes in all three states, or the fallback of R-314 point 4 is taken and written into the result |
| Q2 | One prompt, or the result says two and R-314 point 4 decides between two prompts and the helper's check alone |
| Q4, Q5 | One reader is named with its figures on the three sets. With none, L80b ships steps 1 to 3 and 5 and says so on the item's page |
| Q6, Q7 | A table for both systems. What cannot be hidden is named in L81's "Defaults for open points" and on the screen |
| Q8 | Yes or no. With yes, R-318's environment case goes, and a command gets a value by standard input or a pipe only |
| Rule 5 | Nothing of the spike is left on either machine |

## Security requirements

| Id | How |
|---|---|
| SEC-320, SEC-321 | Q1 to Q3 measure what the rules assume. |
| SEC-303 | Q8. |
| R-092 | The result holds no owner data. |

## Audit notes

Spikes are not audited. The designer checks that L80 and L81 claim nothing the result does not show.

## Defaults for open points

| Point | Default |
|---|---|
| Q2 gives two prompts | Two prompts for "Ask me" on that system; "Always" is unchanged |
| Q4 yes on the host, in another language than English | The reader is used for the languages it knows; for the others steps 1 to 3 and 5 |
