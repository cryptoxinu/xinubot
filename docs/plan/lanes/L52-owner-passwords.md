# L52. The owner's passwords

| | |
|---|---|
| Phase | 4 |
| Size | L52a: M. L52b: S |
| Needs | L52a: E12, L09b, L18a, L35a, L54. L52b: L52a |
| Unblocks | L52a: L52b. L52b: nothing |
| Branch | `lane/L52a-fill-from-passwords`, `lane/L52b-bring-over` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

On a sign-in card the owner picks the login from Apple Passwords with the system's own picker, and the bot is signed
in. Nothing is kept unless the owner ticks "Keep it" and chooses how it may be used. A kept login that stopped working
is repaired the same way. Nothing reads Apple Passwords, and no file is ever read.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L52a, fill once, keep, repair | 4 | E12, L09b, L18a, L35a, L54 | 1 to 19 | all but those below | first table | "Gate, L52a" |
| L52b, bring several over | 4 | L52a; built only if E12 passed for it | 20 to 25 | `Passwords/BringOver`, the extension targets | second table | "Gate, L52b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-016, R-020 (steps 4 and 6), R-064 as amended, R-106, R-153, R-163, R-194, R-195
- `03-decisions.md` D21, D61; `02-architecture.md` section 9
- `04-security.md` section 3.4, SEC-046 to SEC-056, SEC-239 to SEC-243; ST-124 to ST-126; accepted risks 14 and 30
- `07-contracts.md` section 13 (the names of L18 and of this lane)
- `06-verification.md` section 4.7 ("Credentials") and journey S21
- "Interfaces" of L18 as amended at the head of its brief (`cred.stage_*`, `site_fill`, `site_keep`, the fill, the
  hold), L17 (the `sign_in` card), L54 (the cover of a tab), L09b and L08 (secure entry), L35a
- `spike-results/E12.md`

## In scope

- **L52a.** The sheet "Fill from Passwords" in both apps and its path to the helper's staging; the tick "Keep it" with
  the two choices of R-195 under the same signature; the `login_repair` card; the rule that no bot changes a password.
- **L52b.** Receiving Apple's transfer of chosen entries, the list, and one signature for those the owner ticks.

## Out of scope

| Do not add | Owner |
|---|---|
| Staging in the helper, the release against a signature, the fill into the page, the hold, the count a day | L18a and L18b, as amended |
| Any reading of Apple Passwords, a keychain or another app's store; a script; a private call; an exported file | nobody |
| Apple's extension in the bot's Chrome; a shared group with a second Apple Account | nobody (D61) |
| Offering our logins to the system's AutoFill; saving new passwords for the owner | nobody: the extension offers nothing |
| Passkeys, code seeds, recovery keys; the Apple Account; a password manager's own login | nobody: they stay with the owner |

## Interfaces

**Apps** (shared packages, registered for iPhone and Mac).

- `LoginSheet`: the account's site and sign-in address in full, two fields of the app's own with the system's content
  types for a user name and a password, "Sign in", and "Keep it" with the two choices. A field for a code appears only
  when the site asks for one.
- `login_repair` card: account, site, "Fill from Passwords".
- `BringOver` (L52b): the list a transfer produced, in memory; the extension target `XinuCredentials`, which
  declares the exchange and offers no credential.

**What the sheet sends.** Each field goes to `POST /secrets/stage/{stageId}/{field}` over the pinned channel, never
to a durable name. "Sign in" signs one `OwnerBody` of kind `site_fill` (L18): the account, the address, the attempt
and the helper's token, and with "Keep it" the choice of R-195.

**Module:** none in the daemon.

## Behaviour

### L52a: fill once
1. The `sign_in` card of L17 offers "Fill from Passwords" beside the view. It opens `LoginSheet` for that account.
2. Before the sheet takes a key, the daemon holds the tab (`hold fill`) and the helper opens a stage for this device,
   account, space, address and attempt. With no stage the sheet does not open.
3. The fields are native fields of our app. The system's picker fills them after its own authentication; the app
   calls no interface of Passwords.
4. The first time ever, the sheet shows the sentence of accepted risk 14 before "Sign in", for a single fill too.
5. "Sign in" asks for Face ID or Touch ID once and sends the fields and the signed body. A device with no approval
   key has no sheet: there the owner signs in by hand.
6. A send that fails is not queued. The fields are in no chat message, card answer, event, outbox row or store of
   the app, and the sheet clears them after 2 minutes, on close and when the app leaves the foreground.
7. Without "Keep it" the helper drops the stage when the fill has ended, in every outcome.
8. After the fill the tab stays covered until L18's check of a new page has passed (R-194).

### L52a: keep and repair
9. "Keep it" is unticked at every opening, on the repair card too, with and without full access.
10. Ticked, it shows the two choices. "Ask me each time" is ticked first; under full access "For what I ask or
    schedule" is, for a login of the kind `ordinary`. The second is offered only once L18b has passed its audit.
11. A bank, the main mail account and a login whose kind code does not know have "Ask me each time" only. The Apple
    Account and a password manager's own login show no "Keep it".
12. The helper moves the stage into its Keychain only when the sign-in worked and the signed body asked for it, all
    fields at once. Any other end drops the stage and leaves an older kept login as it was.
13. With "Keep it" the helper also records the sign-in flow that worked: the page's address and the names of its
    fields. A later fill without the owner needs the same flow; another one asks.
14. Changing the choice, the bot or the address is a new sheet and a new signature. Removing a kept login, or moving
    it to "Ask me each time", needs only the device.
15. When the site clearly refuses a kept login, the account stops and one `login_repair` card is raised; code does
    not try that login again. An unclear answer is no refusal: the run asks. It opens the
    sheet; a fill that works replaces the kept login under the same choice with one signature; a cancel leaves the
    old one.
16. A bot never creates an account and never creates, changes or resets a password or a passkey: such pages and
    controls are `hard.password_change` in L17's classifier.
17. `sign_in` takes an account id that `accounts` lists for the run's bot. Any other id is `not_found`. No text names
    an account to the helper.
18. With the host locked before its first unlock: `host_locked`. With the host out of reach the sheet says so and
    sends nothing.
19. The taps of a fill are counted as E12 counted them: search, the system's authentication, picking, our own.

### L52b: bring several over
20. The owner starts "Export Data to Another App" in Passwords, chooses entries there and picks Xinu Bot. The app
    takes them through the system's import call, in memory.
21. The list shows title and site for each login and never a password. Passkeys, code seeds, recovery keys, cards
    and notes are counted and dropped unread.
22. Nothing is ticked at first. A ticked login gets a bot and "Ask me each time"; the second choice is set one login
    at a time. A bank or the main mail account cannot be ticked in the list: the owner keeps it from its own sheet.
23. "Save" stages the ticked logins, one account at a time, and signs one body of kind `site_keep` with at most 20
    items. The helper keeps each item only if its own token matches; one that does not is dropped and named.
24. Everything not ticked is dropped when the list closes, and the list closes after 10 minutes and when the app
    leaves the foreground.
25. A transfer that holds more than E12 found the system to send is dropped whole, and the owner is told.

## Files

```
apps/shared/Packages/XinuFeatures/Sources/Passwords/{LoginSheet,KeepChoice,RepairCard}.swift
apps/shared/Packages/XinuFeatures/Sources/Passwords/BringOver.swift    apps/{ios,mac}/XinuCredentials/      (L52b)
apps/shared/Packages/XinuFeatures/Tests/PasswordsTests/
```

## Tests to write first

**L52a**

| Test | Level | Proves |
|---|---|---|
| `sheet.fields_only` | UI, iPhone and Mac | The fields have the system's content types; the app holds no call to a credential store; a canary typed there is in no message, event, outbox row, log or file of the app (ST-124) |
| `sheet.stage_first` | integration | No key is taken before the hold and the stage exist; a field sent to a durable name is refused |
| `once.dropped` | integration | Without "Keep it" the helper holds nothing after `ok`, `rejected`, `unconfirmed`, a cancel and a crash |
| `keep.starts_off` | UI | Unticked at every opening, on repair too, with and without full access |
| `keep.choices` | unit | Every kind against both choices, with and without full access and before L18b: a bank, the main mail account and an unknown kind are never the second; the two master kinds show no tick |
| `keep.all_or_nothing` | integration | A second field that fails, a cancel, an expiry and a wrong token keep nothing and leave the old login whole |
| `repair.card` | integration | One clear refusal raises one card and no second try; an unclear answer does neither; a working fill replaces; a cancel leaves the old login |
| `no_key.by_hand` | UI | A device with no approval key shows no sheet |
| `scan.recorded_run` | journey | A canary filled from the sheet: 0 hits in prompts, events, logs, blobs, the database, screenshots and crash files |

**L52b**

| Test | Level | Proves |
|---|---|---|
| `bring.memory_only` | UI and integration | 30 logins in: titles and sites shown, 0 passwords in any store; unticked ones gone at close; passkeys and seeds dropped unread |
| `bring.no_file` | unit and UI | The app declares no document type for a password export and has no code that reads one |
| `bring.no_bulk_bank` | unit | A bank and the main mail account cannot be ticked; the second choice cannot be set for a list |

## Gate

**Gate, L52a**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests on both platforms; `pnpm test:area credentials` | Local and pull request | All green, L18a's tests included |
| `scan.recorded_run`, `sheet.fields_only` | Pull request | 0 hits for a canary in any store of ours |
| With the owner, a login made for the test: fill once on iPhone and Mac; keep it; change it at the site; repair | Local | One card, the system's picker and one Face ID of ours for each fill; own taps at most E12's count plus one; the repair is one card |
| `pnpm check` | Pull request | Green |

**Gate, L52b**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests | Pull request | All green |
| With the owner, two test logins, one chosen | Local | One arrives and is kept; nothing else is held after the list closes; no file exists at any step |

## Security requirements

| Id | How |
|---|---|
| SEC-239 | Rules 2, 3 and 6; no interface of Passwords is called; `sheet.fields_only`, `sheet.stage_first`. |
| SEC-240 | Rules 5, 7 and 12; `once.dropped`, `keep.all_or_nothing`. |
| SEC-241 | Rules 9 to 11 and 20 to 25; `keep.starts_off`, `keep.choices`, `bring.*`. |
| SEC-242 | Rule 16. |
| SEC-243 | Rule 17; L18b's tests of R-195. |

## Audit notes

1. Follow a password from the sheet's field to the page and list every place it rests, on the phone and the Mac.
2. Sign a fill and swap the fields before the helper has them; send a field without a stage.
3. Reach the second choice for a bank: by the list, by full access, by a wrong kind.
4. Tick nothing, close the list, and look for the transfer in memory, the pasteboard and temporary files.

## Defaults for open points

| Point | Default |
|---|---|
| The main mail account | The one the owner marks; at most one in each space |
| L52b when E12 said no | Not built; logins are kept one at a time |
| A site with a sign-in in two steps | The sheet shows the second field when the page asks for it; L18a fills step by step |
