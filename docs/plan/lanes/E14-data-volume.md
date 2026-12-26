# E14. The separate encrypted volume

| | |
|---|---|
| Phase | 1 (not part of the Phase 0 gate; its result is needed before any real data) |
| Size | S |
| Needs | L00; the signing identity and the packaging that E6 settles |
| Unblocks | The volume step of Xinu Host (L08), the update and print steps of L33, the staging of L34, the first row of "Set up" |
| Branch, code, result | `spike/E14-data-volume`, `spikes/E14/`, `docs/plan/spike-results/E14.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**Result:** `spike-results/E14.md`. The helper cannot open the volume by itself; a job of root does (R-561). The locked screen
and the restart are still open.

## Goal

Prove that an installation can keep everything it writes on one separate encrypted APFS volume that only its own
signed helper opens (R-260, SEC-290): created for a standard account, unlocked after that account's sign-in without the
secret leaving the helper, recognised by identity, and safe to lose while running. Measure what the encryption costs
the database. Write down the way back if it does not hold.

## What needs the owner

- An administrator at the development Mac, once, to create a standard test account and, if macOS asks for it, the
  volume. The spike records exactly which steps needed an administrator.
- Go-ahead for each host step, and for the one planned restart, which is shared with E3 and E6.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Can the volume be created with a secret of its own, owned by the standard account, and which step needs an administrator? | `create` |
| Q2 | Can the signed helper unlock and mount it after the account's sign-in, with the secret read from its device-only Keychain item and passed neither as an argument, nor in the environment, nor into a log? | `unlock`, `args` |
| Q3 | Does it stay open, and do writers go on, while the screen is locked? | `locked_screen` |
| Q4 | After a restart, is it closed until the account has signed in, and does the helper then open it without a question? | `restart` |
| Q5 | Is a missing volume, a locked one and another volume of the same name each recognised, with nothing written to the start disk? | `missing`, `impostor` |
| Q6 | What does a writer see when the volume is unmounted while it writes, and is every accepted write still there afterwards? | `unmount` |
| Q7 | How fast is SQLite with a write-ahead log, exclusive locking and full sync on the volume, against the start disk? | `sqlite_speed` |
| Q8 | Is the volume out of Spotlight, Time Machine and file sharing, and closed to another standard account while it is open? | `exclusions`, `other_account` |
| Q9 | Can Stop close the stores and unmount the volume, so that it is locked again? | `stop` |

## Read first

- `08-rulings.md`: R-260, R-267, R-272. `04-security.md`: SEC-015 to SEC-018, SEC-290, SEC-300, SEC-303, ST-180,
  ST-188, accepted risks 1, 43 and 44, and section 8.
- `03-decisions.md`: D90. `07-contracts.md`: section 12.
- `lanes/E6-packaging.md` for the signed helper and its Keychain item, `lanes/L08-mac-app-shell.md` for the start of
  the daemon.
- Apple's current documentation for APFS volumes, their encryption and the commands or calls that unlock one. Do not
  work from memory: the spike exists because this path is not known to hold.

## In scope

- A small signed app with the helper's entitlements, a script that plays the daemon as a writer, and the measurements.
- The standard test account, the volume and one Keychain item, all removed at the end.
- Synthetic data only: a database of generated rows, generated blobs, canary strings.

## Out of scope

- Any product code, any real account, any real conversation, any backup destination.
- An encrypted database library or encryption of single fields: D90 rejected both.
- The owner's own account, its Keychain and its files. Other software on the host.

## Interfaces

None is fixed here. The spike reports, for L08, the one call or command that unlocked the volume, how the secret reached
it, and how the volume's identity was read. Candidates to try, each checked against the current documentation first:
the system's disk tool with the secret on standard input, and the disk arbitration framework from the signed app.

## Behaviour

1. Everything runs first on a development Mac, in the standard test account, and only then on the host.
2. **Create.** One APFS volume in the container of the start disk, encrypted with a random secret of 32 bytes that the
   helper makes and stores in its device-only, non-syncing Keychain item. Ownership is on, the owner is the test
   account, the top folder is 0700. Record whether a standard account can do each step.
3. **Unlock.** After sign-in the helper reads the secret and unlocks. While it does, a second process lists the
   arguments and environment of every process of the account five times a second and searches them, the unified log
   and the helper's own log for the secret. One hit fails Q2.
4. **Identity.** The helper records the volume's identifier at creation and compares it at every start, together with
   "encrypted" and the owner. A volume with the same name and another identifier is the impostor of Q5.
5. **Writer.** The stand-in daemon opens a database with a write-ahead log, exclusive locking and full sync, and
   commits numbered rows. It starts only after the helper has said that the volume is good, and it refuses a path that
   is not on it.
6. **Locked screen, restart.** Lock for ten minutes with the writer running. Restart: note what is mounted before any
   sign-in, after the first sign-in at the disk, and after the account's sign-in.
7. **Missing, locked, impostor.** For each, the app shows "Locked" and the writer does not start. Afterwards search the
   start disk, the account's home and the system temporary folders for the canary and for any new folder.
8. **Unmount while writing.** Three ways: an ordinary eject, a forced unmount by an administrator, and deleting the
   volume. Record the error the writer gets, then mount again where possible and compare the highest committed row
   with the last one the writer was told had been committed.
9. **Speed.** 10,000 single-row commits and one transaction of 10,000 rows, on the volume and on the start disk, three
   runs each. Report the median and the 95th percentile of a commit.
10. **Exclusions.** Mark the volume as not indexed and not backed up; check after a restart that both still hold. From
    another standard account try to list and read it while it is open.
11. **Stop.** The writer closes its stores, then the helper unmounts. Check that the volume is locked again.
12. No real data, no network, nothing installed outside the test account. Spending is 0 dollars.

### Measurements

Commit times as in rule 9. Seconds from the account's sign-in to an open volume. Space used by the empty volume. Which
steps asked for an administrator, and how often.

## Files

```
spikes/E14/App/            the signed test app with the helper's entitlements
spikes/E14/writer.ts       the stand-in daemon
spikes/E14/watch-args.sh   the search of arguments, environment and logs
spikes/E14/run.sh          one name for each test of the table below
docs/plan/spike-results/E14.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `watch.finds` | integration | A secret planted in an argument, in the environment and in a log line is found, so an empty result means something |
| `writer.refuses` | integration | The stand-in refuses a path outside the volume and does not start without the helper's word |
| `create`, `unlock`, `args` | dev Mac, host | Rules 2 and 3 |
| `locked_screen`, `restart` | dev Mac, host | Rule 6, each state with what was mounted |
| `missing`, `impostor` | dev Mac, host | Rule 7: "Locked", no writer, nothing new on the start disk |
| `unmount` | dev Mac | Rule 8, each of the three ways with the writer's error and the row count |
| `sqlite_speed` | dev Mac, host | Rule 9 |
| `exclusions`, `other_account`, `stop` | dev Mac, host | Rules 10 and 11 |

## Gate

`spikes/E14/run.sh all` has run on the development Mac and on the host, every question has a yes or a no in
`docs/plan/spike-results/E14.md`, and the result file holds no account name, volume name, identifier or path.

**Pass** when all of these hold: the helper unlocks without an administrator and without the secret appearing anywhere
(Q2); the volume is closed before the account's sign-in and open after it without a question (Q4); a missing, locked or
wrong volume is recognised and nothing is written to the start disk (Q5); after every kind of unmount each row the
writer was told was committed is there (Q6); a commit at the 95th percentile takes at most twice as long as on the start
disk (Q7); another standard account reads nothing (Q8).

### What each outcome changes

| Outcome | What follows |
|---|---|
| Pass | D90 stands. L08 builds the unlock and the identity check as found, L34 keeps staging on the volume, and SEC-290 is tested by ST-180 |
| Creating needs an administrator, the rest passes | Still a pass. The step joins `docs/operations/set-up-once.md`, where an administrator is present anyway |
| Q7 fails alone | The designer rules with the numbers. Default: accept up to four times as slow, since a commit is not on the path of a typed answer |
| Q2, Q4, Q5 or Q6 fails | **The way back.** The installation keeps its own standard account and FileVault. `data/` is the folder in that account's home, 0700 and 0600 as before. "Set up" and Health say once: "This Mac keeps Xinu Bot's data in its own account under FileVault. A separate locked volume could not be set up." Accepted risk 44 applies. SEC-290 is recorded as not met, with the reason, and ST-180 runs without its volume cases. Nothing else in the plan depends on the volume |
| Q8 fails | The volume is not used until the reason is found: a volume that others can read is worse than a folder they cannot |

### Clean-up

Delete the volume, the Keychain item, the test app and the standard test account on both machines. Check with the
administrator that the container shows no volume of the spike.

## Security requirements

| Requirement | Where it is met here |
|---|---|
| SEC-290 | Rules 2 to 8 are its proof or its refusal |
| SEC-303 | Rule 3: the secret is in no argument, environment or log |
| SEC-015, SEC-016 | The test account is a standard user; the top folder is 0700; rule 10 |
| SEC-150 | Synthetic data only; no account is connected |
| R-092 | The result file holds yes, no and numbers; detail stays private |

## Audit notes

- Was the watch of rule 3 running during the unlock, and does its own test fail when the plant is removed?
- Is the identity a value that another volume cannot be given, and not a name?
- Did the unmount test compare against what the writer was told, not against what it sent?

## Defaults for open points

| Point | Default |
|---|---|
| Size of the volume | No fixed size; a quota is added only if other work on the host needs the room |
| Secret | 32 random bytes, made by the helper, never shown, never in a backup; recovery goes through L34's sets, not through this secret |
| Speed limit | Twice the start disk at the 95th percentile of a commit |
