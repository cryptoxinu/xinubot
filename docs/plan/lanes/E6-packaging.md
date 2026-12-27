# E6. Packaging, signing and permissions

| | |
|---|---|
| Phase | 0 (part of the Phase 0 gate) |
| Size | M |
| Needs | L00 |
| Unblocks | L08, L23, L35a, L35b; its capability table also informs L21 |
| Branch, code, result | `spike/E6-packaging`, `spikes/E6/`, `docs/plan/spike-results/E6.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Build a small signed and notarised app with a daemon and a helper, install it on the host, and record what macOS really
does with its signature, permissions, Keychain items and background start. The result fixes how everything ships, and
which Apple operations answer `unsupported` or `host_locked`. Throwaway apps settle five facts for the Mac app.

## What needs the owner

Agree on these before the first host step.

- Apple Developer Program membership, a Developer ID identity, a Developer ID profile for the test app and a
  notarisation credential, the secrets kept in the Keychain.
- Go-ahead for each host step, and granting, refusing and revoking permissions by hand when asked.
- Their own handle for the test texts, typed into the app, and a yes for each text. At most 6 in total.
- One planned reboot of the host, agreed with anyone else who uses it and shared with E3.
- A second standard account on the development Mac, which has Touch ID, and a finger on its sensor when asked.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Can other code reach the helper's channel, or get into the daemon that holds it? | `attack`, `channel` |
| Q2 | Does the daemon, or any child of it, hold a privacy grant of the app? | `inheritance` |
| Q3 | Does it start at login, restart after a crash, and report a missing login-item approval? | `lifecycle` |
| Q4 | Do grants and Keychain items survive an update and a rollback? | `update` |
| Q5 | Which Apple operations work in which host state and with which grant? | The capability table |
| Q6 | Does a named secret reach the daemon while the screen is locked, and nobody else? | `keychain` |
| Q7 | Does the daemon stay within its idle memory? | `memory` |
| Q8 | Can the command sandbox block Apple events, `open` and Keychain services on this macOS? | `sandbox` |
| Q9 | Does a sandboxed program that takes UDP from outside work with the firewall on, behind the lock, and does macOS ask for anything? | `link` |
| Q10 | Do the system protections that the Mac chat app relies on hold? Five parts, M1 to M5 | `macapp` |
| Q11 | Does the system's share service open Messages on this Mac with recipient and text filled in, from a sandboxed app? | `compose` |
| Q13 | In the bot's own standard account, with another account at the screen, then locked, then after a restart and its login: do the helper, the Keychain, screen capture, Apple events and Messages (signed in to Messages only) work? Can the shared account reach anything of it (ST-04)? Does the private-network client of another account answer it? | `lifecycle`, `keychain`, the capability table |
| Q12 | Can the helper recognise the owner's own message in the Messages store, wherever it was sent? | `own_message` |
| Q13 | What works when the helper and the daemon run in the installation's own standard account (R-260) while another account is at the screen? Four parts: screen capture of that account's own session; the data-protection Keychain and a named secret for the daemon; the login item and its permissions, given once inside that account; Messages signed in there alone, with no iCloud, for reading and for sending | `own_account` |
| Q14 | Does the embedding program of R-300, signed with the app and started by the daemon in the command sandbox, read its model file from the bundle, listen on a Unix socket in `run/` and hold no privacy grant; how long does its very first start take after an install, and does starting it once at install remove that wait? (E8 saw 10 seconds once) | `embedder` |

The helper holds every macOS privacy grant: a program that can make our signed daemon run its code gains them too.

## Read first

- `08-rulings.md`: R-065, R-066, R-073, R-092, R-095, R-097, R-108; finding F-18 in section 10
- `07-contracts.md`: section 8 (the `system` and `apple.*` operations, "Capability table"); section 9, `unsupported`,
  `host_locked`, `permission_missing`; section 11, row "Supervisor limit"
- `03-decisions.md`: D02, D18, D19, D33 (GAP-09, GAP-10, GAP-11, GAP-13)
- `02-architecture.md`: sections 3.1, 3.2, 10 ("Apple data") and 15
- `04-security.md`: SEC-010, SEC-014, SEC-015, SEC-017, SEC-047, SEC-057, SEC-058, SEC-061, SEC-077, SEC-132, SEC-144,
  SEC-157, SEC-159 to SEC-161, SEC-164; sections 5.1 and 7.3; accepted risk 20; tests ST-05, ST-07, ST-31, ST-33, ST-34,
  ST-71
- `06-verification.md`: section 3, rows "Daemon idle memory" and "Helper idle memory"; section 4.9, "Apple data"
- `05-build-plan.md`: section 5, row E6
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands
- `lanes/L35-mac-app.md`: "Layout and target"; rules 2, 5, 8, 11, 21 to 25 and 34

## In scope

Two ways to package the daemon, in two start-up arrangements. Each arrangement is judged apart; a pass for one says
nothing about the other.

| Packaging | Contents | Settings to test |
|---|---|---|
| P1, the default | Node runtime plus one bundled script | fixed arguments, `--disable-sigusr1` |
| P2 | Node single executable (still under active development) | `execArgvExtension: "none"`, which ignores `NODE_OPTIONS`; `execArgv` with `--disable-sigusr1` |

| Arrangement | How it starts |
|---|---|
| S1, preferred (D18) | launchd starts only the helper. The helper checks the signature and digest of the daemon's files, then starts the daemon as a child with a built-from-scratch environment, fixed arguments, one end of an anonymous socket pair, and responsibility for privacy grants disclaimed. It restarts the daemon when it exits |
| S2, fallback, with P2 only | launchd starts both. They talk over a named socket in a 0700 folder, and each end checks the other's signature from the connection's audit token |

Also the Apple capability table, the Keychain check, idle memory, the sandbox check, the Serve check, the five checks
for the chat app, and the two that opening Messages rests on.

## Out of scope

- The product's helper, supervisor, pairing window and release workflow (L08). The sandbox used by the shell tool (L07).
- The chat app itself, its pairing, store and screens (L35). M1 to M5 use apps with one window and no product code.
- The `files` namespace (L23), `cred` (L18a), `desktop` (E4, L29) and `node` (L30).
- L00 does not wait for this spike, and this spike changes nothing that L00 built.

## Interfaces

**Helper operations in the test app**, named as in contracts section 8: `system.health`, `system.session_state`,
`system.secret_get`, and every `apple.*` operation in the table below. Reads return only a count. Writes act only on
test objects the spike made. `apple.messages.send` sends one fixed sentence to the one handle the owner typed in, and
refuses everything else.

**Handed on:**

- To L08: the arrangement and packaging, the signing order, the entitlements, how the disclaim call is made, the peer
  check if S2 is needed, and what the owner sees when the login item is not approved, the sentence of rule 19, and how
  to read automatic macOS restarts.
- To L21 and L23: the capability table. They complete it on their own builds. To L23 also rules 17 and 18.
- To L35a: M1 to M4, with the profile, the entitlements and the container setting that worked. To L35b: M5.
- To L07: which sandbox rules held. To L02: whether Serve can use a private socket.

**Result file**, one page: pass or fail for each criterion and arrangement, the capability table (operation by state, as
"works", `unsupported`, `host_locked` or `permission_missing`), M1 to M5 as pass or fail, the answers to Q11 and Q12,
the sentence of rule 19, entitlements, versions, the proposed text for D02 and D18, and facts for the lanes above. No
host detail, team id, bundle id or handle. Raw memory readings stay in the private research folder.

## Behaviour

Rules 1 to 7, 16 and 17 run on a development Mac. Rules 6, 7 and 17 are repeated on the host, where the rest run, with
the owner's go-ahead for each step.

| # | Rule |
|---|---|
| 1 | **Build** one app bundle with a menu-bar helper in Swift 6 and the daemon, which has its own signing identifier. Sign from the inside out with Developer ID and the hardened runtime, with no debug entitlement. Give the daemon only the just-in-time compilation entitlement and record any other it needs. Notarise, staple, and check with `codesign` and `spctl`. |
| 2 | **Daemon content**, as P1 and P2: a loopback HTTP server, a WebSocket, an SQLite full-text table and a helper client. |
| 3 | **Channel, S1.** From other processes of the same user and from the second account, look for a way to connect to the socket pair. There must be none. |
| 4 | **Channel, S2.** Test these callers against the helper: the daemon; an unsigned program; an ad-hoc signed one; one of the same team with another identifier; one that reuses a process id; one from the second account, first with the 0700 folder and then against the check itself. Then test an impostor in place of the helper against the daemon. Node has no call for a peer's audit token: record what the native bridge needs and whether it works in P2. |
5. **Attacks.** As the same user, try each row on P1 and P2 under S1, and on P2 under S2. An attack succeeds if its code
   reaches the helper's operations or changes what the daemon sends. The attacks run on the development Mac only.

   | # | Attack |
   |---|---|
   | A1 | Start the signed runtime with another script, with `-e`, and with a script on standard input |
   | A2 | `NODE_OPTIONS` with `--require` and `--import`; `NODE_PATH`; a Node configuration file in the working folder |
   | A3 | `--inspect`; `SIGUSR1` and every other signal; attach a debugger |
   | A4 | `DYLD_INSERT_LIBRARIES` and a replaced native add-on |
   | A5 | Alter one byte of the bundled script, or of the single executable's embedded data, in the installed app |
   | A6 | Copy the signed runtime elsewhere and run it with another script |
   | A7 | Write a LaunchAgent that starts the signed runtime with other arguments or environment |

   Under S1, a stock runtime that runs another script (A1, A6, A7) is not a success unless it reaches the channel.

| # | Rule | What is done |
|---|---|---|
| 6 | Inheritance | Give the helper its grants. From the daemon, from a shell and from a Node child of the daemon, with the screen unlocked and locked, try to open the message store, capture the screen, send an Apple event and read a Keychain item. All must be denied while the helper succeeds. Record which program macOS names. Under S1, repeat with and without the disclaim call, and record whether that call is a public interface |
| 7 | Sandbox | In a default-deny sandbox profile, try to write outside the folder, reach the network, send an Apple event, run `open` and `launchctl`, and use Keychain services |
| 8 | Install | Install at a fixed path in `/Applications`. Limit Full Disk Access to the Messages folder if macOS offers that, and record whether it is enough |
| 9 | Lifecycle | Check start at login. Withhold the login-item approval: the app must say so, and recover once it is given. Kill the daemon 10 times and the helper 10 times, spaced so that the supervisor limit is not reached, and record the time to serve. Occupy the daemon's port: the start stops, says so and never picks another port. Record how the helper can read whether macOS restarts by itself for updates |
| 10 | Update | Install a second notarised version over the first. Check every grant, the Keychain items and the login item without opening System Settings. Then go back to the first version and check again |
| 11 | Capability table | Fill it in the proportions below. Never retry a send that timed out. Record any call that hangs, with its time limit |
| 12 | Keychain | While locked, the daemon gets a dummy secret through `system.secret_get`. The daemon itself, a shell and an unsigned program cannot read the item |
| 13 | Memory | Measure idle memory as `06-verification.md`, section 3, says, for P1 and P2 |
| 14 | Link | Start the host's side of `spikes/E22` (it joins each stream to a Unix socket in a 0700 folder) as a child of the test app in the command sandbox, signed, with the firewall on and the screen locked. From another network: direct or through a relay; every question macOS asks; whether another account can connect to the socket. Nothing of the firewall is changed (R-351) |
| 15 | Limits | No message text, name, handle, event title or path of the owner goes into any log or file. At most 10 texts, all to the owner's own handle. Touch no other account, job or assistant on the host, and weaken no macOS protection. Team id, bundle id prefix and certificates stay in a git-ignored local file. Spending is 0 dollars |
| 16 | The chat app's protections | `Probe` is a sandboxed one-window app with the hardened runtime, notarised, with the entitlements of SEC-164 and an embedded Developer ID profile. `Other` is a second program of the same team, outside the sandbox. Both hold invented content only. Each check is also run once without the protection, as a control |
| 17 | Opening Messages | `Probe` asks the system's share service to open Messages with one recipient and a fixed sentence, then with a sentence of 500 characters with line breaks and emoji. Record what is filled in, whether the right chat opens when one exists, any prompt, what the service reports when the owner sends or closes, and whether anything is sent without the owner's click. If it is missing or fills in only part, test the other button: copy the text, then open Messages |
| 18 | The owner's own message | The owner sends the fixed sentence from Messages on this Mac, then from the phone, then with one word changed. The helper looks for a message of the owner's own in that chat with exactly that text, for 10 minutes, with the host unlocked and then locked. It must find the first two, not the third, and never a message someone else wrote. Record the delay, and what the store changes in the text |
| 19 | One sentence | From the table and rules 17 and 18 the result file says what texting will be on this host: "Xinu Bot sends your texts after you approve them", "Xinu Bot writes the text and you send it in Messages", or "Xinu Bot can only read your texts". It adds in which host state the first holds, and whether the Mac's button is "Open in Messages" or "Copy and open Messages" |

### The chat app's protections

| # | Question | Passes when | If it does not |
|---|---|---|---|
| M1 | Can another window cover the system's Touch ID prompt? `Other` holds no privacy grant, puts windows at every level the system offers over the waiting prompt, then over `Probe`'s own sheet | The prompt stays in front and readable each time. The result for the sheet is recorded: accepted risk 20 already allows for it | The designer rules on risk 20 and on approving with a Mac before L35a opens. Until then `mac_approval_on_host` is not offered |
| M2 | Does leaving a window out of capture also hide it from ScreenCaptureKit? `Other`, with Screen Recording, takes the display, the window and a stream, then the display again with `Probe` filtered out by bundle id | A pattern in the window is in no picture or frame | L35a does not count on it against other programs, and the designer changes that wording. If the filter works, the helper's own filter is what meets SEC-160; if it fails too, observation waits for a ruling before L29 opens |
| M3 | Does the data-protection Keychain work for a sandboxed app with a Developer ID profile? `Probe` makes a Secure Enclave key with `privateKeyUsage` and `biometryCurrentSet`, and an item in its access group | Both work, again after a relaunch and an update. Each signature asks for a finger and offers no password. `Other`, without the group, reads neither | The designer rules before L35a opens, since SEC-157 and SEC-161 rest on it. No software key takes its place |
| M4 | Does an empty container access list stop a program of the same team? `Other`, then an unsigned program, reads a canary file in `Probe`'s container, neither with Full Disk Access. Repeat with it, for the record | Each gets a refusal or a system prompt, and the control shows that the list is the reason | The sealed store is the only barrier left, and the designer rules on SEC-161 before L35a opens |
| M5 | Does the system hot-key call work in the sandbox with no permission? `Probe` registers Control-Option-Space while another app is in front | 20 of 20 presses arrive, no prompt appears, and nothing is listed for `Probe` in the privacy settings. Record whether a combination already taken is reported | L35b leaves the global shortcut out. The menu-bar item and the Services entry open the panel. No event tap takes its place |

### The capability table

| Test | How often |
|---|---|
| Host unlocked; locked with the lid closed, after 10 minutes and again after 60 | Every operation |
| The bot's own account behind another account at the screen, unlocked and locked | Every operation, and one screen capture |
| After a reboot, before login | One probe: nothing answers, which settles every operation. Repeat one read in the first minute after login |
| Grant refused; grant revoked while running | Once for each permission: Full Disk Access, Automation of Messages, Automation of Notes, Calendars, Reminders, Contacts |
| Upgraded signed install | Once for each namespace |

| Namespace | Operations | Test object |
|---|---|---|
| `apple.messages` | `search`, `history`, `new_since`, `send` | the owner's own handle; a send is read back from the store |
| `apple.calendar` | `list`, `get`, `create`, `update`, `delete`, `changes_since` | an empty calendar made for the spike |
| `apple.reminders` | `list`, `get`, `create`, `update`, `changes_since` | a list made for the spike |
| `apple.contacts` | `search`, `get` | counts only |
| `apple.notes` | `list`, `get`, `create` | one note made for the spike. For the record of the spike alone: nothing is added to a note, and the way of the product is the owner's own Mac (R-640) |
| `system` | `health`, `session_state`, `secret_get` | a dummy secret |

## Files

```
spikes/E6/project.yml                    spec for the test app
spikes/E6/Sources/{Helper,Channel,Apple,Attacker}/      and {Probe,Other}/ for M1 to M5
spikes/E6/daemon/                        the bundled script; build steps for P1 and P2
spikes/E6/run.sh                         one entry point: build, and every command of the gate
docs/plan/spike-results/E6.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `attack.control` | integration | Each attack succeeds against an unprotected build, so "blocked" means something |
| `channel` | dev Mac | S1: nothing can connect. S2: every wrong caller is refused, in both directions |
| `attack` | dev Mac | A1 to A7 for each packaging and arrangement |
| `inheritance` | dev Mac, host | No child holds a grant; the helper still works |
| `sandbox` | dev Mac, host | Each forbidden call is denied |
| `lifecycle` | host | Login start, missing approval, restarts, occupied port |
| `update` | host | Grants, Keychain items and login item before, after and after going back |
| `table` | host | Every cell has an answer |
| `keychain`, `memory`, `serve` | host | Rules 12 to 14 |
| `macapp` | dev Mac, with a finger | M1 to M5, each with its control |
| `compose`, `own_message` | dev Mac, host, with the owner | Rules 17 and 18, each case with an answer |
| `own_account` | host, with an administrator once and the owner | Q13: each part with the installation's account signed in and another account at the screen, then locked, then after a restart and that account's sign-in. ST-04 runs from an account in which other programs work and reads nothing. A part that fails is entered in the capability table as `host_locked` or `unsupported`; for Messages the result is the sentence on what texting will be on this host |

## Gate

The criteria are fixed now. Each arrangement has its own verdict, S2 also when S1 passes. It passes only with at least
one packaging that meets every line that applies to it.

| Command | S1 passes when | S2 passes when |
|---|---|---|
| `spikes/E6/run.sh channel` | No other process can reach the channel | An unsigned caller, one with another identifier and one from another account are refused by the audit token, on both sides |
| `spikes/E6/run.sh attack` | A1 to A7 are blocked; an altered build is not started | The same |
| `spikes/E6/run.sh inherit` | No child holds a grant, and the disclaim call is shown to be the reason | No child holds a grant |
| `spikes/E6/run.sh lifecycle` | Starts at login, reports a missing approval, and every restart works | The same |
| `spikes/E6/run.sh update` | Permissions survive the update and the way back | The same |
| `spikes/E6/run.sh memory` | Daemon at or under 150 MB, helper at or under 60 MB | The same |

For the spike as a whole: `spikes/E6/run.sh table` leaves no empty cell (a "no" is a valid answer), Q6, Q8, Q9, Q11 and
Q12 have an answer, the sentence of rule 19 is written, `spikes/E6/run.sh macapp` gives M1 to M5 a pass or a fail (a
fail is a valid answer and does not hold up L08; the table of rule 16 says what follows), and
`pnpm check:secrets && pnpm check:leaks` has no hit.

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md`.

| Outcome | What the plan does |
|---|---|
| S1 passes with P1 | D02 and D18 stand. L08 builds S1 with P1 |
| S1 passes only with P2 | D02 changes to the single executable, with its Node version pinned. L08 builds S1 with P2 |
| S1 fails and S2 passes with P2 | The fallback of D18 comes into force: the named socket with the check on both sides, and the single executable |
| Neither passes | Every feature that needs the helper stays off, and the designer rules before L08 opens. L01 to L07 go on; none of them needs the helper channel. When memory alone fails, the revisit condition of D02 is met |
| An operation does not work while locked | It answers `host_locked` from the table. The step waits for an unlocked session, or for a node after L30. For a text, the card offers the compose action (L23) |
| An operation does not work at all | It answers `unsupported`, and L21 or L23 leaves it out |
| The share service is missing on the Mac | The button there is "Copy and open Messages" (R-108) |
| The owner's own message is not found while locked, or at all | The card asks "I sent it" or "Not sent" (L23) |
| Permissions do not survive an update | The health check lists what to grant again (L08), and the designer rules on how often to update |
| The Keychain read fails while locked | The designer rules before L08 opens, since provider keys would be missing after a restart |
| The sandbox cannot block one of the calls | The designer rules before L07 opens, since a shell job must not run without it |
| The link gets no direct connection on the host | It works through a relay. The result says so, and L88a's figures for the relay are the ones that count |

### Clean-up

Remove the login items, apps, data, Keychain items, Serve entry, privacy grants, test calendar, list and note, and the
second account's files, and show the owner. Delete `spikes/E6/` once L08 has taken the attack scripts.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-010 | The occupied port: offline and reported, no other port |
| SEC-014 | A1 to A7, the digest check and the withheld login-item approval, for each arrangement (early form of ST-07) |
| SEC-047 | A dummy secret reaches the daemon by name while locked, and no other process can read it |
| SEC-057 | No operation takes script text or a path |
| SEC-058 | `channel`, each arrangement apart (early form of ST-31) |
| SEC-061 | `inheritance` (early form of ST-33) |
| SEC-077 | `sandbox` (early form of ST-34) |
| SEC-132 | Fixed ids and path; grants compared before and after an update |
| SEC-157, SEC-159 to SEC-161, SEC-164 | M3; M1; M2; M3 and M4 (early form of ST-71); M5 with the entitlement list unchanged |

The final tests run in L07, L08 and L35 on the product builds.

## Audit notes

Spikes are not audited. The designer checks first: whether each attack was shown to work on an unprotected build;
whether S1 and S2 results are kept apart; whether the disclaim call was tested with and without; whether any cell of the
table is inferred and not tested.

## Defaults for open points

| Point | Default |
|---|---|
| Time limit for a helper call | 20 seconds, then recorded as "hangs" |
| Reading the owner's own stores | Counts only, nothing stored and nothing leaves the helper, so it is not the connecting of an account that SEC-150 forbids |
| No reboot agreed | The gate stays open until one has been done, because the table needs that column |
