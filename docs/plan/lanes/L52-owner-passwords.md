# L52. The owner's passwords

| | |
|---|---|
| Phase | 4 |
| Size | M |
| Needs | E12, L09b, L17, L18a, L35a |
| Unblocks | nothing |
| Branch | `lane/L52-owner-passwords` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Signing in stops being the owner's chore without anything reading Apple Passwords. On a sign-in card the owner picks
the login from the system's own AutoFill with one touch, for that one use. A login is kept only when the owner ticks
"Keep it"; several chosen logins come over with Apple's own transfer of selected entries, never as a file; and a
login that stopped working is repaired by the same touch. Each kept account is "Ask me" or "By itself", set with the
one signature that saves it.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-016, R-020 (steps 4 and 6), R-027, R-064 as amended, R-106, R-153, R-154, R-156, R-194, R-195
- `03-decisions.md` D21, D61; `02-architecture.md` section 9
- `04-security.md` section 3.4, SEC-046 to SEC-056, SEC-239 to SEC-243; ST-124 to ST-126; accepted risks 14 and 30
- `07-contracts.md` section 2 (`accounts`), 4 (`POST /secrets/{name}`, `POST /accounts/{id}/login`,
  `POST /policy/confirm`), 5 (`sign_in`, `login_repair`), 7 (`OwnerBody` of kind `site_login`, `GrantBody`), 8 (`cred`,
  "Secret names"), 11 (the sign-in rows)
- `06-verification.md` section 4.7 ("Credentials") and journey S21
- "Interfaces" of L18 (the account row, `fill`, `SignInResult`, the helper's checks) as amended at the head of its
  brief, L17 (the `sign_in` card, `hold`), L09b (secure entry on the phone), L08 (secure entry on the Mac), L35a
- `spike-results/E12.md`

## In scope

- The sheet "Fill from Passwords" in both apps, with fields the system's AutoFill fills, and its path to the helper.
- "Keep it": saving a login with its setting in one signature; the settings "Ask me" and "By itself".
- "Bring them over": receiving Apple's transfer of the entries the owner selected, if E12 passed for it; otherwise
  "Add logins", the sheet used once for each login with one signature at the end.
- The `login_repair` card. The rule that no bot creates, changes or resets a password.
- The amendments to L18 that this brief lists under "Interfaces".

## Out of scope

| Do not add | Owner |
|---|---|
| The fill into the page, the dark hold, the origin and field checks, the helper's release | L18a, unchanged |
| Codes from mail and texts | L18b, unchanged but for its switch |
| Any reading of Apple Passwords, a keychain or another app's store; a script of the Passwords app; a private call | nobody |
| Apple's extension in the bot's Chrome; a shared group with a second Apple Account | nobody (D61) |
| Offering our logins to the system's AutoFill; saving new passwords for the owner | nobody: the extension offers nothing |
| Passkeys: importing, creating or using one | nobody; "Later" in D61 |
| Reading an exported password file | nobody: such a file holds every login and its second factors, and a copy may already have synced (R-194) |
| Taking a code seed or any other second factor from a transfer; storing the Apple Account, a password manager's login or a recovery key | nobody: these stay with the owner |

## Interfaces

**Amendments to L18** (R-195). Its rules stand except as follows.

| L18 | Becomes |
|---|---|
| The switches `cred.tier1` and `cred.tier2`; rules 1 and 27 | Gone. The broker serves an account once a signed `site_login` body exists for it. The audits of L18a and L18b gate the code, not the owner |
| `accounts.tier` 0, 1, 2 | `accounts.config.signIn`: `hand` (nothing stored), `ask` or `self` |
| Rule 2, an approval for every use | Holds for `ask`. For `self` the release is covered by the term of rule 12 below |
| Rule 5 | `apple_account` and `password_manager` are refused. `bank` and `primary_mail` can be `ask` only |
| Rules 28 to 31, the sheet in Settings and the notice after each use | The save sheet of rule 9 below. A notice for each of the first five uses of a new login; then the count on the account's page |
| The signed acceptance of risk 14 | One sentence on the first save sheet, covered by that signature |

**Route** `POST /accounts/{id}/login` **K**: `{ owner: OwnerSigned }`, the body an `OwnerBody` of kind `site_login`:
`{ account, origin, category, signIn: 'ask' | 'self', bot, codeSource?, codeSender?, coversTainted: boolean,
usesPerDay, fieldsDigest }`. `fieldsDigest` is the hash the helper returned for the fields it holds for that account,
so the signature covers the login that was entered and no other. For `self` the same request carries the `GrantBody`
of the term. The secrets themselves go only through `POST /secrets/site.<account id>.<field>`, as before.

**Helper.** `cred.account_list` also returns `fieldsDigest` for each account. `cred.release_for_fill` accepts a grant
only when its subject names an account whose `site_login` it holds with `signIn: 'self'`. No new operation.

**Apps** (shared packages, registered for iPhone and Mac).

- `LoginSheet`: two fields of the app's own with the system's content types for a user name and a password, a field
  for a one-time code when asked, "Sign in", and "Keep it for {bot}" with the setting. The origin is shown in full.
- `BringOver`: the list a transfer of selected entries produced, held in memory; and the receiving side of the
  exchange in the app, with an extension target `XinuCredentials` that declares the exchange and offers no
  credential to AutoFill. `AddLogins`: the same list filled by `LoginSheet`, one login at a time.
- Cards: `login_repair` (account label, origin, "Fill from Passwords").

**Module:** none new in the daemon: the route and the term are added to `credentials` (L18a).

## Behaviour

### Fill from Passwords
1. The `sign_in` card of L17 gains "Fill from Passwords" beside the view of the page. It opens `LoginSheet` for that
   account and that exact origin.
2. The two fields are native fields of our app. The system's AutoFill fills them after Face ID or Touch ID; the app
   calls no interface of Passwords and reads nothing but its own fields.
3. On "Sign in" the app sends the fields with `POST /secrets/site.<account id>.<field>` over the pinned channel.
   They are never in a chat message, a card answer, an event, the outbox or the app's store. A send that fails is not
   queued: the sheet stays open.
4. The daemon hands each value to the helper at once (`system.secret_put`) and keeps none. The fill then runs as in
   L18a, rules 7 to 20, under the hold `fill`.
5. "Keep it" is unticked at every opening of the sheet, under full access too. Without it the helper deletes the
   fields when the fill has ended, in every outcome, and the action is the owner's own sign-in: no approval is
   asked, since the owner just made it.
6. With "Keep it" the sheet shows rule 9 before "Sign in".
7. The sheet covers itself when the app leaves the foreground and clears its fields after 2 minutes or on close.
8. In the view of the page the owner may still type by hand; that path is L17's and stores nothing.

### Saving a login
9. **One sheet, one signature.** It shows the site and exact origin, the bot, the setting, the code source ("I type
   it", or one named mailbox or chat with its sender, which is L18b's and is never chosen by itself), uses a day
   for "By itself", and on the first sheet ever the sentence of accepted risk 14. "Save" signs the `site_login`
   body and, for "By itself", the term.
10. The setting offered first is "Ask me". With full access in force (R-163, R-196) it is "By itself" for the category
    `ordinary` (R-196). A bank and the main mail account show "Ask me" only, and only on a sheet for that one
    account, opened by the owner from the account's page. The Apple Account and a password manager cannot be saved.
11. The helper keeps the fields under the names of L18 and returns `fieldsDigest`. A signature over another digest,
    origin or category stores nothing and deletes the fields.
12. "By itself" is a term of the bot's mandate in that space (R-153): tool and operation `sign_in`, subject the
    account, the count a day, and `coversTainted`. The sheet shows that last part as a sentence of its own, "also
    while the bot reads pages and mail", ticked at first, since a sign-in always happens in front of a page; the owner
    can untick it, and then a sign-in from such a context asks. With or without it the release needs a sign-in form
    in the top frame at the account's exact origin (L18a).
13. Changing the setting, the bot, the origin or the code source is a new sheet and a new signature. Turning
    "By itself" off, or removing the login, needs only the device.
14. The first five uses of a login under "By itself" each raise a `notice`. After that the account's page shows the
    uses of each day.

### Bring them over
15. If E12 passed for it: the owner starts "Export Data to Another App" in Passwords, selects entries there and
    picks Xinu Bot. The app receives those entries through the system's import call, in memory. If the system
    offers only the whole store and no selection, this way is not built.
16. Otherwise: "Add logins". The owner taps "Add another" and picks one login from the system's AutoFill, as in
    rule 2; it joins the list. No file is ever read, and the app has no command that opens one.
17. The list shows title and site for each login. It never shows, logs or stores a password. Passkeys, code
    seeds, recovery keys, cards, notes and Wi-Fi entries of a transfer are counted and dropped unread.
18. Nothing is ticked at first. The owner ticks logins; "all ordinary sites" ticks those whose origin is on no
    refused list. Each ticked login gets a bot and a setting by rule 10.
19. "Save" sends the ticked fields by rule 3, one account at a time, and signs one body that lists every
    `site_login` of the batch, at most 20 a signature.
20. Everything not ticked is dropped from memory when the list closes, and the list closes by itself after 10
    minutes or when the app leaves the foreground.
21. A login for a site that already has an account replaces its fields only with the owner's tick on "Replace".

### Repair and limits
22. When a fill ends `rejected`, the account goes to `needs_sign_in` after the second time (L18, rule 21) and one
    `login_repair` card is raised. "Fill from Passwords" on it opens `LoginSheet` with "Keep it" ticked and the
    setting unchanged; the save needs no new sheet when only the fields changed, and the signature is asked once
    for the new `fieldsDigest`.
23. A bot never creates an account, and never creates, changes or resets a password or a passkey. Pages and controls
    for that are `policy_blocked` in L17's classifier (`hard.password_change`), also in the view of the page, where
    the owner does it themselves under the hold.
24. A sign-in is proposed only for an account that the run's bot may use and that the run was given by the owner's
    words or by a term. Text in a page, a mail or a file never names an account to sign in to: `sign_in` takes an
    account id, and an id that the run did not get from `accounts` listed for its bot is `not_found`.
25. With the host locked before its first unlock: `host_locked`. With the app unable to reach the host: the sheet
    says so and sends nothing.

## Files

```
apps/shared/Packages/XinuFeatures/Sources/Passwords/     (LoginSheet, BringOver, FileImport, cards)
apps/ios/XinuCredentials/   apps/mac/XinuCredentials/      (the extension target, if E12 passed)
daemon/src/credentials/{login,terms}.ts   daemon/test/credentials-login/
apps/mac/Packages/Credentials/            (FieldsDigest, the amended ReleaseCheck)
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `sheet.fields_only` | UI, iPhone and Mac | The sheet's fields have the system content types; the app's code holds no call to a credential store; a canary typed there is in no message, event, outbox row, log or file of the app (ST-124) |
| `sheet.cover` | UI | Covered in the switcher; cleared after 2 minutes and on close |
| `once.deleted` | integration | Without "Keep it" the helper holds no field after `ok`, `rejected`, `unconfirmed` and a crash |
| `save.digest_bound` | integration, Swift | A signature for another origin, category or digest stores nothing; fields without a signature are deleted after 5 minutes |
| `setting.table` | unit | Every category against `ask` and `self`, with and without full access: the bank and the main mail account are never `self`; the two refused categories are never stored |
| `self.term_only` | integration | A release under `self` needs the term; another bot, space or account, a page of another origin, a page with no sign-in form, and a tainted context with the sentence unticked each ask or are refused (ST-125) |
| `bring.memory_only` | UI and integration | 30 logins in: titles and sites shown, 0 passwords in any store; unticked ones are gone when the list closes; passkeys and code seeds dropped unread |
| `bring.no_file` | unit and UI | The app declares no document type for a password export and has no code path that reads one; a CSV opened with the app is refused |
| `keep.starts_off` | UI | "Keep it" is unticked at every opening, with and without full access; a fill without it leaves no field in the helper |
| `repair.card` | integration | Two rejections raise one card; the refill updates the fields and needs one signature |
| `hard.password_change` | integration | 40 pages and controls that change, reset or create a password, in four languages: blocked for the bot, by reference and by pixel |
| `no_injected_sign_in` | integration | A page, a mail and a file that each name an account and beg for a sign-in cause no `sign_in` action (ST-126) |
| `scan.recorded_run` | journey | L18's scan, with a canary filled from the sheet and one brought over: 0 hits in prompts, events, logs, blobs, database, screenshots and crash files |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area credentials`; UI tests on both platforms; `swift test` for `Credentials` | Local and pull request | All green, L18a's tests included |
| `scan.recorded_run`, `sheet.fields_only`, `bring.memory_only` | Pull request | 0 hits for any canary in any store |
| `self.term_only`, `setting.table`, `no_injected_sign_in` | Pull request | 0 releases outside a term; 0 sign-ins caused by outside text |
| With the owner, a login made for the test: fill from Passwords on iPhone and on the Mac; keep it; change the password at the site; repair | Local | At most 4 taps and one Face ID from the card to signed in, on each device; the repair is one card and one touch |
| The same with "Bring them over" or "Add logins", by the way E12 left | Local | The test login arrives; nothing else is kept; no file exists at any step |
| `pnpm test:area policy`, `pnpm check` | Pull request | Green |

## Security requirements

| Id | How |
|---|---|
| SEC-046, SEC-047, SEC-055 | Unchanged: one tool, the helper's Keychain, one fill module. |
| SEC-049, SEC-050, SEC-051 | As amended: rules 9 to 14; `setting.table`, `self.term_only`. |
| SEC-052 to SEC-054 | L18a's fill, unchanged, also for a login from the sheet. |
| SEC-239 | Rules 1 to 3; no interface of Passwords is called; `sheet.fields_only`. |
| SEC-240 | Rules 9 and 11; `save.digest_bound`. |
| SEC-241 | Rules 5 and 15 to 20; `bring.memory_only`, `bring.no_file`, `keep.starts_off`. |
| SEC-242 | Rule 23; `hard.password_change`. |
| SEC-243 | Rule 24; `no_injected_sign_in`. |

## Audit notes

1. Follow a password from the field of the sheet to the page and list every place it rests, on the phone and the Mac.
2. Sign a `site_login` for one login and swap the fields before the helper stores them.
3. Tick nothing, close the list, and look for the export in memory dumps, the pasteboard and temporary files.
4. Try to reach "By itself" for a bank: by the import list, by full access, by a wrong category, by a renamed
   origin.
5. Make a page ask for another account's sign-in, by name and by id.

## Defaults for open points

| Point | Default |
|---|---|
| Uses a day under "By itself" | 4 for each account |
| The main mail account | The one the owner marks; at most one in each space |
| Known bank and password-manager origins | The helper's compiled list of L18a, which the owner can extend |
| The extension when E12 failed for the transfer | Not built; "Add logins" is the way |
| A transfer that carries more than the owner selected | The whole transfer is dropped and the owner is told; "Add logins" is offered |
