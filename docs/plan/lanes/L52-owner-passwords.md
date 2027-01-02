# L52. The owner's passwords

| | |
|---|---|
| Phase | 4 |
| Size | L52a: M. L52b: S |
| Needs | L52a: E12, L09b, L18a, L35a, L54; for "Keep it" the vault's lane that takes an item in (L80 onward). L52b: L52a |
| Unblocks | L52a: L52b. L52b: nothing |
| Branch | `lane/L52a-fill-from-passwords`, `lane/L52b-bring-over` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

On a sign-in card the owner picks the login from Apple Passwords with the system's own picker, and the bot is signed
in, and the login is kept in the vault (R-310 onward) unless the owner unticks "Keep it". How a kept login may be
used, "Always", "Ask me" or "Never", is the vault's choice for each item and starts at "Ask me". A kept login that stopped working is repaired the same way. Nothing reads Apple Passwords, and no
file is ever read.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L52a, fill, keep, repair | 4 | E12, L09b, L18a, L35a, L54 | 1 to 19 | all but those below | first table | "Gate, L52a" |
| L52b, bring several over | 4 | L52a; built only if E12 passed for it | 20 to 25 | `Passwords/BringOver`, the extension targets | second table | "Gate, L52b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-016, R-020 (steps 4 and 6), R-064 as amended, R-106, R-153, R-163, R-194, R-195, and of R-310
  onward the rules on taking a login in and on who may use one
- `03-decisions.md` D21, D61; `02-architecture.md` section 9
- `04-security.md` section 3.4, SEC-046 to SEC-056, SEC-239 to SEC-243; ST-124 to ST-126; accepted risks 14 and 30
- `07-contracts.md` section 13 (the names of L18 and of this lane)
- `06-verification.md` section 4.7 ("Credentials") and journey S21
- "Interfaces" of L18, revised as a whole under R-490 to R-493 (`cred.stage_*`, `site_fill`, the fill, the
  hold), L17 (the `sign_in` card), L54 (the cover of a tab), L09b and L08 (secure entry), L35a
- `spike-results/E12.md`

## In scope

- **L52a.** The sheet "Fill from Passwords" in both apps and its path to the helper's staging; the tick "Keep it",
  on by itself, under the same signature; the `login_repair` card; the rule that no bot changes a password.
- **L52b.** Receiving Apple's transfer of chosen entries, the list, and the hand-over of those the owner ticks.

## Out of scope

| Do not add | Owner |
|---|---|
| Staging in the helper, the release of a stage against a signature, the fill into the page, the hold, a typed code | L18a |
| The use of a kept login under the owner's choice | L82a |
| Keeping anything: kinds of items, how they get in, encryption, which bot may use one, showing one after Face ID, any limit on number or kind | The vault (R-310 onward, lanes L80 to L84). This lane has no store |
| Any reading of Apple Passwords, a keychain or another app's store; a script; a private call; an exported file | nobody |
| Apple's extension in the bot's Chrome; a shared group with a second Apple Account | nobody (D61) |
| Offering our logins to the system's AutoFill; saving new passwords for the owner | nobody: the extension offers nothing |

## Interfaces

**Apps** (shared packages, registered for iPhone and Mac).

- `LoginSheet`: the account's site and sign-in address in full, two fields of the app's own with the system's content
  types for a user name and a password, "Sign in", and "Keep it". A field for a code appears only when the site
  asks for one.
- `login_repair` card: account, site, "Fill from Passwords".
- `BringOver` (L52b): the list a transfer produced, in memory; the extension target `XinuCredentials`, which
  declares the exchange and offers no credential. As built (R-728): the list stands in `Sources/Vault/BringOver.swift`, the
  extension in `apps/shared/Credentials/`, and only a build with `XINU_TRANSFER=YES` has it. Each entry is one request.

**What the sheet sends.** Each field goes to `POST /secrets/stage/{stageId}/{field}` over the pinned channel, never
to a durable name. "Sign in" signs one `OwnerBody` of kind `site_fill` (L18): the account, the address, the attempt
and the helper's token, and whether to keep. Keeping needs no signature of its own: the vault takes the login in at
"Ask me" (R-316).

**Module:** none in the daemon.

## Behaviour

### L52a: the fill
1. The `sign_in` card of L17, the button "Sign in" on a line of a run card and the step `sign_in` of an errand
   open `LoginSheet` for that account: one door (R-499). Under its fields one line, "Sign in on the page instead",
   opens the view at that tab. The card has no second button.
2. Before the sheet takes a key, the daemon holds the tab (`hold fill`) and the helper opens a stage for this device,
   account, space, address and attempt. With no stage the sheet does not open.
3. The fields are native fields of our app. The system's picker fills them after its own authentication; the app
   calls no interface of Passwords.
4. The first time ever, the sheet shows the sentence of accepted risk 14 before "Sign in", for a single fill too.
5. "Sign in" asks for Face ID or Touch ID once and sends the fields and the signed body. A device with no approval
   key has no sheet: there the owner signs in by hand.
6. A send that fails is not queued. The fields are in no chat message, card answer, event, outbox row or store of
   the app, and the sheet clears them after 2 minutes, on close and when the app leaves the foreground.
7. With "Keep it" unticked the helper drops the stage when the fill has ended, in every outcome.
8. After the fill the tab stays covered until L18's check of a new page has passed (R-194).

### L52a: keep and repair
9. "Keep it" is ticked at every opening. The owner can untick it for that fill.
10. A kept login starts at "Ask me". The choice "Always", "Ask me" or "Never" is the vault's, for each item, and is
    changed on the vault's own screen; the sheet shows it and links there. This lane adds no choice.
11. No kind of login is refused or treated apart: any login the owner fills can be kept.
12. The stage is handed to the vault only when the sign-in worked and the signed body asked for it, all fields at
    once. Any other end drops the stage and leaves an older kept login as it was.
13. With "Keep it" the sign-in flow that worked is recorded with the login: the page's address and the names of its
    fields. A later fill without the owner needs the same flow; another one asks.
14. Changing the stored sign-in address is a new fill and a new signature. Changing the choice, which bot may use the
    login, and removing it are the vault's.
15. When the site clearly refuses a kept login, the account stops and one `login_repair` card is raised; code does
    not try that login again. An unclear answer is no refusal: the run asks. The card opens the sheet; a fill that
    works replaces the kept login, under the owner's choice as it was, with one signature; a cancel leaves the old
    one.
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
21. The list shows title and site for each entry and never a password. Which kinds of entry can be kept is the
    vault's rule; an entry of a kind it does not take is counted and dropped unread.
22. Every entry the owner chose in Passwords is ticked, because choosing it there was the choice; the owner may
    untick any. A saved login starts at "Ask me", as every item does. Which bot may use an entry is asked as the
    vault asks it.
23. "Save" sends the ticked entries to the vault by `POST /secrets/vault`, 50 a request, with no signature for
    keeping: every entry starts at "Ask me", so keeping widens nothing, and a signature is asked only when the
    owner sets one to "Always". This lane sets no limit on how many.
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
| `sheet.one_door` | UI and integration | The card, the line of a run card and an errand's step open the same sheet for the same account and tab; "Sign in on the page instead" opens the view there; a first sign-in costs one Face ID on the sheet and two on the page, never a third (R-499) |
| `sheet.stage_first` | integration | No key is taken before the hold and the stage exist; a field sent to a durable name is refused |
| `once.dropped` | integration | Without "Keep it" the helper holds nothing after `ok`, `rejected`, `unconfirmed`, a cancel and a crash |
| `keep.on_by_itself` | UI and integration | Ticked at every opening; a fill that works puts the login into the vault at "Ask me"; unticked, the helper holds nothing afterwards |
| `keep.any_login` | unit | No kind of login is refused or set apart by this lane; every kept one starts at "Ask me" |
| `keep.all_or_nothing` | integration | A second field that fails, a cancel, an expiry and a wrong token keep nothing and leave the old login whole |
| `repair.card` | integration | One clear refusal raises one card and no second try; an unclear answer does neither; a working fill replaces; a cancel leaves the old login |
| `no_key.by_hand` | UI | A device with no approval key shows no sheet |
| `scan.recorded_run` | journey | A canary filled from the sheet: 0 hits in prompts, events, logs, blobs, the database, screenshots and crash files |

**L52b**

| Test | Level | Proves |
|---|---|---|
| `bring.memory_only` | UI and integration | 30 entries in: titles and sites shown; what was ticked is in the vault and nowhere else of ours; unticked ones gone at close |
| `bring.no_file` | unit and UI | The app declares no document type for a password export and has no code that reads one |
| `bring.starts_ask` | unit | Every entry brought over starts at "Ask me"; the list offers no other choice |

## Gate

**Gate, L52a**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests on both platforms; `pnpm test:area credentials` | Local and pull request | All green, L18a's tests included |
| `scan.recorded_run`, `sheet.fields_only` | Pull request | 0 hits for a canary in any store of ours |
| With the owner, a login made for the test: fill on iPhone and Mac, once kept and once with "Keep it" unticked; change it at the site; repair | Local | One card, the system's picker and one Face ID of ours for each fill; own taps at most E12's count plus one; the repair is one card |
| `pnpm check` | Pull request | Green |

**Gate, L52b**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests | Pull request | All green |
| With the owner, two test logins, one chosen | Local | One arrives and is in the vault; nothing else is held after the list closes; no file exists at any step |

## Security requirements

| Id | How |
|---|---|
| SEC-239 | Rules 2, 3 and 6; no interface of Passwords is called; `sheet.fields_only`, `sheet.stage_first`. |
| SEC-240 | Rules 5, 7 and 12; `once.dropped`, `keep.all_or_nothing`. |
| SEC-241 | Rules 9 to 11 and 20 to 25; `keep.on_by_itself`, `keep.any_login`, `bring.*`. |
| SEC-242 | Rule 16. |
| SEC-243 | Rule 17; `origin.*` of L18a and `always.origin` of L82a. |

## Audit notes

1. Follow a password from the sheet's field to the page and list every place it rests, on the phone and the Mac.
2. Sign a fill and swap the fields before the helper has them; send a field without a stage.
3. Get a login to "Always" without the owner's own act in the vault: by the sheet, by the list, by full access.
4. Tick nothing, close the list, and look for the transfer in memory, the pasteboard and temporary files.

## Defaults for open points

| Point | Default |
|---|---|
| The main mail account | The one the owner marks; at most one in each space |
| L52b when E12 said no | Not built; logins are kept one at a time |
| The vault's lane is not built yet when L52a is | "Keep it" is not shown and nothing is kept; the fill still works |
| A site with a sign-in in two steps | The sheet shows the second field when the page asks for it; L18a fills step by step |
