# E5. Connecting the owner's accounts

| | |
|---|---|
| Phase | 0 (part of the Phase 0 gate) |
| Size | M, in one or two sittings with the owner; one refresh check on day 8 may arrive after the gate |
| Needs | L00 |
| Unblocks | L20a (mail), L21 (calendar and contacts), L22 (Slack), L36a (Connections); decides whether L17 moves into Phase 3 |
| Branch, code, result | `spike/E5-connector-auth`, `spikes/E5/`, `docs/plan/spike-results/E5.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find out, with the owner present, which of the accounts they depend on can be reached through official APIs, and how
each reports new items when Xinu Bot has no public address. Find out also what one sign-in can cover at each provider
and how it returns to the app on an iPhone and on a Mac, so that Connections rests on tested facts. Real accounts are
touched only to prove that they can be reached: read-only, nothing written to disk, and every authorisation revoked at
the end. Everything that writes is tried on test accounts.

## What needs the owner

Before the sitting:

- The list of critical accounts, those that daily use cannot do without. The list stays private; only the count is
  recorded.
- For each work account, whether the employer's rules allow a private app. If the owner is unsure, that account is
  skipped and recorded as "not tested, rule unknown".
- Test accounts at the same providers: one mail and calendar account each, a second one to receive, and one Slack test
  workspace. The registrations that the checks need are made in these.
- One iPhone registered for development, and development signing, as for E7. It carries a small test app for an hour.
- A request to the workspace or domain administrator where one is needed. The builder drafts it; the owner sends it.

At the sitting, about one to two hours:

- Signing in, reading each consent screen and pressing every consent button.
- Sending one message to each real mail account from another account of their own, and one Slack message to themselves.
- Watching each authorisation being removed at the provider, and confirming that it is gone.
- For each account that cannot be reached, whether the agent's browser may be used for it later.
- Approval of the push.

## Questions

| # | Question | Accounts | Settled by |
|---|---|---|---|
| Q1 | Can each critical account be reached by API or IMAP? | real | `real.read` |
| Q2 | Does each report new items without a public endpoint? | real | `real.new_item` |
| Q3 | Does each mail provider send a frozen message directly, as it was frozen, and can it be found again? | test | `test.send` |
| Q4 | Does each mail provider keep a custom `Message-ID` and a custom header? | test | `test.mail_markers` |
| Q5 | Does Slack accept and return message metadata with a user token? | test | `test.slack_metadata` |
| Q6 | How long does sign-in last, and how does its loss show? | test | `test.expiry` |
| Q7 | Which redirect, app scheme or loopback, does each provider accept on iPhone and on Mac? | test | `test.redirect` |
| Q8 | Does one consent cover reading mail, calendar and contacts, at Google and at Microsoft? | test, then real | `test.suite`, `real.suite` |
| Q9 | What comes back when the owner unticks one scope, and does the answer name what is missing? | test | `test.unticked` |
| Q10 | Does the existing refresh token keep working when a scope is added later? | test | `test.add_scope` |
| Q11 | Does a Google client in personal mode avoid the unverified-app screen and the 7-day expiry? | test | `test.google_personal` |
| Q12 | Do the work tenants at Google and Microsoft need an administrator? | real | `real.admin` |
| Q13 | Do Slack's manifest link, PKCE without a secret and the app-level token for Socket Mode work together? | test | `test.slack_setup` |
| Q14 | Is anything from the spike left behind? | real, test | ST-64 |
| Q15 | Does one Google registration serve several accounts, a personal and a work one among them? | test | `test.one_registration` |
| Q16 | Can the owner's signature block be read at each mail provider? | test | `test.signature` |
| Q17 | Which id stays the same for one identity at each service? | test | `test.identity` |
| Q18 | Does iCloud give a program its calendars and address books over CalDAV and CardDAV with an app-specific password: read, create, change, delete, the server's own expansion of a repeating event, a sync token, and what it says of a shared calendar? (R-520) | test, then real | `test.dav`, `real.dav` |

A refused account needs the browser instead, which changes the order of the lanes, so it must be known before Phase 1.

## Read first

- `08-rulings.md`: R-001 (the last paragraph), R-018, R-065, R-092, R-098, R-099, R-110, R-118, R-119; section 11, line
  "30 (E5 extra checks)"
- `07-contracts.md`: section 2, `accounts` and `cursors`; section 7, `Connector`, `SendTarget` and `Receipt`; section 9,
  `needs_sign_in`
- `03-decisions.md`: D20
- `02-architecture.md`: section 9, "API accounts"; section 15, "Connector sign-in"
- `04-security.md`: SEC-106, SEC-107, SEC-117, SEC-142, SEC-149, SEC-150, SEC-152, SEC-153; test ST-64
- `06-verification.md`: section 4.9; section 6, row 0
- `05-build-plan.md`: section 4, "The E5 condition"; section 5, row E5
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands
- `lanes/L36-connections.md`: "Interfaces"; rules 5 to 16 and 41 to 45; "Defaults for open points"

## In scope

**Real accounts**, read-only scopes and nothing else:

| Provider | Scopes | New-item method | Known catch |
|---|---|---|---|
| Google mail | `gmail.readonly` | `users.history.list` from a `historyId` | An expired `historyId` needs a new baseline. The scope is "restricted" |
| Google calendar | `calendar.readonly` | `events.list` with `syncToken` | A 410 reply means a full resync |
| Microsoft mail and calendar | `Mail.Read`, `Calendars.Read`, `offline_access` | Graph delta queries | The organisation may block user consent |
| Google and Microsoft contacts | `contacts.readonly`; `Contacts.Read` | None: read once, as a count | Asked for in the same consent as mail and calendar, with `openid` and `email` for the identity |
| Slack | User token with read scopes for channels, private channels, direct messages and users, and `search:read` | Socket Mode events | Socket Mode also needs an app-level token with `connections:write`. That scope only opens the event socket |
| Other mail | `EXAMINE` with an app password for the test: see rule 6 | `IDLE`, renewed before 29 minutes, then a fetch by UID | A changed `UIDVALIDITY` needs a new baseline |

**Test accounts**, for everything that writes: `gmail.modify`, `calendar.events`, `Mail.ReadWrite`, `Mail.Send`,
`Calendars.ReadWrite`, SMTP over TLS with an app password, and Slack `chat:write` and `reactions:write` in the test
workspace.

Check scope names and terms against the vendors' current pages before the sitting. Request the smallest set that works.

## Out of scope

- The product's sign-in flow, guides and Connections screen (L36a), the shared mail modules (L20a), send and receipts
  (L13b, L20b, L22), provider calendars (L21).
- Telegram. Nothing is registered, connected or tried before L34's `mayConnect()` allows it; L37 owns all of it.
- Apple's own mail, calendar and message stores (E6, L21, L23). Any browser route to an account (L17).

## Interfaces

**The probe** has the shape of `Connector` in contracts section 7: `connect`, `poll(account, cursor)`, `send` and
`readBack`. `send` exists only in the build for test accounts. Its output is counts, timings and yes or no.

**The sign-in app** is one throwaway SwiftUI target for iPhone and Mac with one button for each case. It opens the
system's web sign-in session, takes the answer by app scheme or by a listener on `127.0.0.1` whose port it opens before
it builds the start address, exchanges the code in memory and shows "accepted" or the error. It knows test accounts
only.

**Handed on:**

- To L20a, L21 and L22: for each provider, the client type, the redirect forms it accepts, whether a client secret is
  needed beside PKCE, the scopes, the new-item method, the polling interval, the error that means `needs_sign_in`, the
  marker that `readBack` can rely on, the largest message a direct send takes, whether the provider files the sent copy,
  and how the signature block is read.
- To L36a: for each provider, the redirect and client type that work on iPhone and on Mac, whether the answer carries
  `iss`, the stable id of the identity (service, tenant, principal) and the sign of a managed account, the scopes
  returned after a full, a partial and an added consent, the way to register at Google once for all accounts, how long a
  sign-in lasts, the error that names an administrator, and the steps of the guide.
- To the designer: how many critical accounts are reachable, and which triggers the browser cannot replace.

**Result file**, one page, public: "n of m critical accounts reachable", for how many the administrator allows sending,
how many need an administrator, how many are not reachable, and pass or fail for Q2 and Q8; a table for each provider
from the test accounts, yes or no for Q3 to Q11, Q13 and Q15 to Q17; ST-64 as pass or fail; the proposed text for D20;
notes for the lanes above. It names no account, employer, domain or alias. Which account uses which method stays in the
private research folder, and the owner enters it when the account is added.

## Behaviour

Rules 9 to 18 and 21 to 23 use test accounts and the test workspace only, and are finished before the first sitting.
Rules 4 to 8 and 19 are the sitting. The others hold throughout.

| # | Rule | What is done |
|---|---|---|
| 1 | Order | Run every step against a fake server, then against the test accounts. Do not debug in the owner's mailbox |
| 2 | Memory only | Tokens, codes, client secrets and everything read from an account live in the memory of one process. There is no cache, log, temporary file or crash dump: core dumps are off. If the process dies, the authorisation is revoked at the provider's page and the owner signs in again |
| 3 | Secrets | The owner enters a client secret or an app-level token at a hidden prompt of the probe, with no echo and no shell history. No token is ever printed |
| 4 | Sign-in | The probe uses the system browser, the authorisation-code flow with PKCE (S256) and a `state` value, and a one-time redirect to `127.0.0.1`. The listener is opened first, on the first free of the three ports of L36's rule 9, and the start address names that port. It closes after one use or 2 minutes. Real accounts sign in through the probe only, so their tokens are in one process. At Google and Microsoft one consent asks for the read scopes of mail, calendar and contacts together, and each part is read once. If that is refused, each part is asked for alone, so that one part does not hide the others |
| 5 | Read a real account | List the 10 newest items, open the one thread the owner chooses, and list 7 days of calendar. Keep it in memory, report counts, and drop it. Never mark read, label, archive, accept, react, delete or draft. The probe refuses any scope that is not on the read-only list for a real account |
| 6 | An account that only IMAP reaches | IMAP has no read-only scope. The owner creates an app password for this test alone. The probe opens the mailbox with `EXAMINE`, never `SELECT`, so nothing in it can change, and holds the password in memory only. It proves reading and `IDLE`, then the owner revokes the password in the provider's settings and the probe shows that signing in now fails. If the provider offers no app password, the account is listed as not reachable |
| 7 | New items on a real account | Take a baseline cursor. The owner sends one message to it, or posts one in Slack to themselves. It must appear once, by polling every 60 seconds or by a Socket Mode event |
| 8 | Consent screens and administrators | Record verified or not, the number of screens, and the publishing status. For a work domain at Google record whether an internal app can be made, since its sign-in does not expire after 7 days. For each work tenant record whether consent went through, was refused with an error that names an administrator, or can be requested on the page. Whether sending would be allowed comes from the administrator's written answer or the tenant's settings page, never from asking a real account for a scope that writes |
| 9 | Direct send | Build one reply in a thread, with two attachments, non-Latin text, a `Message-ID` we chose, one custom header, `In-Reply-To` and `References`, and freeze its bytes. Send those bytes to the second test account by `messages.send` with the thread id at Google, `sendMail` in MIME form at Microsoft, and SMTP over TLS for an IMAP account. No draft is made at the provider. Compare what arrives with what was frozen: text, attachments by digest, recipients, thread, both markers. Record each header the provider changed, the largest message it takes, and what the answer holds. Look in the sender's sent folder: a copy filed by the provider, none, or two; for IMAP record whether ours must be added with `APPEND`. Find the message again by each marker. For calendars, create a private event without guests, change it, read it back and delete it |
| 10 | New items | Send 5 messages and check that all 5 appear once. Disconnect, send 3, reconnect from the saved cursor, and check that exactly 3 appear. Replay the old cursor and record which items repeat and which id removes them. Repeat for the calendar with one new, one changed and one deleted event |
| 11 | Slack | In an internal app with Socket Mode on and no public request address, read a channel, a thread, a direct message and the last-read position without changing it. Receive 5 messages, acknowledge each, force a reconnect and check for loss and repeats. Post one message with metadata using the user token and read the metadata back. Stop for 5 minutes, post 3, and prove that a history read from the last timestamp finds them |
| 12 | Expiry | Force one token refresh for each provider. Revoke one grant and record the error that must map to `needs_sign_in`. Leave one poll for each running for 24 hours and record errors and rate limits |
| 13 | Redirects | With the sign-in app on a real iPhone (a simulator shares the Mac's network and does not count) and on the Mac, for Google, Microsoft and Slack and for each client type they offer: sign in once by app scheme and once by loopback. The app reserves the scheme or the port before it asks for the start address; with the first port taken it uses the second and says so. "Accepted" means that the code arrives with the right `state` and is exchanged with PKCE and no secret. If a secret is asked for, record it and repeat the exchange in the probe with the secret. Record whether `iss` comes back and whether each of the three ports must be registered. For Slack register `http://localhost` and `http://127.0.0.1` in turn: its pages name only the first. **Leave for a code and come back:** on the real iPhone, with the consent page open, go to an authenticator app for one minute and then for five, return, and finish the sign-in. Accepted means that the code still arrives. Record whether the listener had to be opened again. If it fails, Google gets a client of the kind iOS with its own callback scheme. **Another account:** with the browser signed in as one person, repair the connection of another; the page has to ask, with the right address filled in |
| 14 | One consent | Ask Google and Microsoft for the identity and the read scopes of mail, calendar and contacts in one request. It passes with one trip to the provider, one refresh token, and one read of each part. Record what marks a managed account |
| 15 | One scope unticked | Untick calendar, then every part, then cancel. Record whether the token answer lists the scopes given, so that the missing ones can be named without a read, which of the three reads work, and each error. If the page has no tick for each part, that is the answer |
| 16 | A scope added later | Sign in for mail alone and keep that refresh token. Ask for mail and calendar, and cancel; then ask again and allow. Refresh the first token and read mail after each step. Record the scopes each token carries, and whether revoking one ends the other |
| 17 | Google personal mode | Compare a project left in "Testing" with one in the state that Google's current pages give for an app only its owner uses. For each, sign in with a personal test account and record whether the unverified-app screen appears, the presses to pass it, and the refresh token's stated lifetime. Keep both tokens in the probe's memory and refresh each on day 8 |
| 18 | Slack set-up | Open the link that fills in our manifest, with Socket Mode, PKCE and both redirects set, and create the app. Make the app-level token by hand. Sign in with PKCE and no secret, refresh the token without a secret, open the socket with the app-level token and receive one event. It passes only if all of this works in one app. Record each value the owner still has to paste |
| 19 | End of the sitting | For each real account, revoke the authorisation at the provider, remove the app from the account or workspace, and try every token again. Each must be refused. A provider that honours an issued access token until it expires is tried again after that time, and the spike is not finished before. Only then are the tokens dropped from memory |
| 20 | Limits | Send only from and to test accounts. No public endpoint, tunnel or webhook. Keep requests under 10 percent of any limit. Spending is 0 dollars and no model is called |
| 21 | One registration | With one Google project and one client, sign in to a personal and a work test account, then to a second personal one. Record the state of the project that lets all three in, each screen and warning, and the lifetime of each refresh token. Revoke one and refresh the others. Time the set-up in the developer console from nothing, by someone who follows only the guide's steps |
| 22 | Signature block | Give each test mailbox a signature with a name, a link and a picture. Read it by the provider's interface with the read scopes, or record which scope it needs, or that there is no way. Record its form (HTML, text) and whether a mailbox can have several |
| 23 | Identity | At Google the subject of the identity token, at Microsoft the tenant and object id, at Slack the team and user, for IMAP the server and login. Sign in twice, change the display name and, where it can be done, the address, and sign in again: record what stayed. Two accounts must never give the same value |

### Measurements

Test accounts, one row for each provider. For real accounts, only the first two rows, in the private evidence.

| Measurement | Unit |
|---|---|
| Connected; administrator approval needed; consent steps | yes, no or pending; count |
| New items seen, missed, repeated; delay from arrival to detection | counts; seconds, median and worst |
| Items recovered after an offline gap | found / expected |
| Direct send; read-back; bytes unchanged; largest message; sent copy | yes or no each; MB; provider, ours or both |
| `Message-ID` kept; header kept; Slack metadata returned | yes or no each |
| Requests a day at the chosen interval, against the limit | % |
| Redirect accepted, by client type, on iPhone and on Mac; secret needed | yes or no each |
| Stated lifetime of a refresh token | days, or "no fixed limit" |

## Files

```
spikes/E5/package.json  pnpm-lock.yaml       scripts: test, probe, leaves-nothing
spikes/E5/src/{oauth,google,microsoft,imap,slack,prompt,report}.ts
spikes/E5/src/fake/                          fake providers with seeded, invented content
spikes/E5/app/                               the sign-in app for iPhone and Mac
spikes/E5/test/{oauth,scopes,cursor,report}.test.ts
docs/plan/spike-results/E5.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `scopes.real_is_read_only` | unit | A real account with any other scope is refused before the browser opens; the real build has no `send` |
| `report.counts_only` | unit | A canary in a subject, body, address or id never reaches the output |
| `oauth.once` | integration, probe and app | A wrong `state`, a second use and a late redirect are refused; the listener answers on `127.0.0.1` only |
| `cursor.gap`, `cursor.replay` | integration | Items after a gap appear once; repeats are removed by a stable id |
| `leaves_nothing.finds` | integration | The check notices a planted token and a planted canary on disk |
| `real.read`, `real.new_item`, `real.suite`, `real.admin` | live, with the owner | Each account is read, in one consent where it is a suite; one new item is seen once; each work tenant's answer is recorded |
| `test.send`, `test.mail_markers`, `test.slack_metadata`, `test.expiry` | live, test accounts | A recorded yes or no for each provider |
| `test.redirect`, `test.suite`, `test.unticked`, `test.add_scope`, `test.google_personal`, `test.slack_setup`, `test.one_registration`, `test.signature`, `test.identity` | live, test accounts | Rules 13 to 18 and 21 to 23, each with a recorded answer |
| `frozen.same` | integration | The comparison of rule 9 notices one changed byte, a lost attachment and a missing header |
| ST-64 | live, at the end | Scopes were read-only, no content or token is on disk, every token is refused by its provider |

## Gate

The criteria are fixed now.

| Command | Passes when |
|---|---|
| `pnpm --dir spikes/E5 test` | All pass |
| `pnpm --dir spikes/E5 probe --stage test` | Q3 to Q11, Q13, Q15 to Q17 and new-item detection have a recorded answer for each provider they concern. A missed item, or a repeat that no stable id removes, is a no |
| `pnpm --dir spikes/E5 probe --stage real` | Reading and new-item detection work for each real account, or the account is listed as not reachable, with the reason. Q8 and Q12 have an answer for each Google and Microsoft account |
| `pnpm --dir spikes/E5 leaves-nothing` | ST-64 passes, and the owner has seen each authorisation gone |
| `pnpm check:secrets && pnpm check:leaks` | No hit, the result file included |

Only the suite the owner has, Google or Microsoft, is needed before Phase 1; the other is tested when they have such an
account (R-126). A "no" to any question but Q14 is a valid answer. A question without an answer, or a token or
authorisation left behind, is a failure. Only the day-8 refresh of rule 17 may follow later: until it is in, the answer
to Q11 is "7 days".

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md` and `PROGRESS.md`.

| Outcome | What the plan does |
|---|---|
| Every critical account is reachable | D20 stands. The order of the lanes stays |
| A critical account is not reachable, or its approval is pending or unknown | The E5 condition: L17 moves into Phase 3 ahead of L22 to L24, and the Phase 3 gate lists the triggers the browser cannot replace. The browser is used for that account only if the owner said so here |
| New items cannot be detected at a provider | Its accounts count as not reachable, because their triggers would not work |
| Only IMAP reaches a critical account | Reachable if rule 6 passes, else not reachable |
| A provider changes the text or an attachment of a direct send | L20b shows on the card what will differ, or the designer rules before L20b opens |
| The owner's critical accounts need more than one Google registration | The guide says for which account it is done again, and "about 15 minutes" counts for each |
| The signature block cannot be read | The card has no signature switch for that provider, and the owner may paste one in Settings |
| A provider changes `Message-ID` but keeps the header; keeps neither | `readBack` in L20b looks for the header; its sends stop at `submitted`, and a lost answer is `unconfirmed` and never sent again |
| Slack does not return metadata with a user token | The same for Slack in L22 |
| A redirect works on iPhone and on Mac | L36a uses it for that provider. Where both work, Google uses `loopback`, as L36's default says, and the others the app scheme |
| A provider accepts neither redirect on iPhone | Its consent runs on the Mac, as L36's default says, and the phone sends the owner there |
| A provider wants a client secret beside PKCE | The secret is one more entry of its set-up-once guide and stays in the bundle (SEC-153) |
| One consent cannot cover the three parts | The designer rules before L36a opens, because R-098 promises one consent |
| The answer does not name the scopes given, or a scope cannot be unticked | L36a finds a missing part by one cheap read of each; without ticks, a refusal is of the whole suite |
| Adding a scope ends the earlier refresh token | L36a stores the new token in its place at once. If a cancelled consent ends it too, the designer rules, because the other parts must keep working |
| Personal mode still expires, or still shows the screen | If it expires, `signInLasts` is 7 days and is shown before connecting. If the screen appears, the guide says so beforehand |
| A work tenant needs an administrator | L36a answers `admin_must_approve` with the request to copy, and it counts as not reachable until there is a written yes |
| Slack's three parts do not work together | A missing secret becomes a step of the guide. If the socket cannot open, new items count as not detected |
| Scopes that write need a separate approval | L20b, L21 or L22 stays read-only for that account until the owner has the approval |

### Clean-up

Delete test messages and events, the Slack test app and the sign-in app. Revoke every test grant, the two of rule 17
after day 8. Delete the OAuth clients unless the owner keeps them for L36a; never record their ids. Delete all probe
output, and `spikes/E5/` once L36a, L20a and L22 have taken the fake providers.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-106 | Reading triggers no receipt, link visit or calendar answer; no remote image is loaded |
| SEC-107 | `readBack` markers show which receipts can be `read_back` |
| SEC-117, SEC-142 | Output is counts; the result has no account, domain or id |
| SEC-149 | PKCE and `state` as the product will use them. Consent in the apps and Keychain storage are L36a's |
| SEC-150 | Rules 2, 4 to 6, 8 and 19; ST-64 |
| SEC-152, SEC-153 | Rules 13, 14 and 23: a stable identity; app scheme or loopback only, never an address of a network |

## Audit notes

Spikes are not audited. The designer checks first: the scopes on each real consent screen; whether every token was tried
after revocation, and after the access token's stated lifetime where needed; whether the public file could identify an
account or employer.

## Defaults for open points

| Point | Default |
|---|---|
| Critical accounts, if the owner gives no list | Work mail, work calendar and personal mail; Slack only once a workspace is connected (R-146, `01-product.md`, section 7, line 17) |
| A real account that only IMAP reaches | Opened with `EXAMINE` and a password made for the test (rule 6, R-001, SEC-150) |
| Polling interval | 60 seconds |
| "Personal mode" at Google | Published for external users without verification, unless Google's current page names another state for an app only its owner uses |

## What calendars and address books leave to a real account

L21 and L21b are built against stand-ins that follow the services' own pages. These points are looked at with a test
account before the parts count as proven:

| Service | To see |
|---|---|
| Microsoft | Events by their address below `/me/calendars/{id}`, with their instances and the answers to them. Whether `If-Match` holds for a change and a deletion, and that an answer takes no condition. What `calendarPermissions` needs as a scope, and what an empty list means: it counts as unknown. What a second event with the same `transactionId` answers. `$filter` on `createdDateTime`. Days without a time, the names of the zones, `getSchedule`, and the fields for reminder, category and place. How long after a request that was cut off an event may still appear, and whether a deleted event answers 404 at once |
| Google | A repeated event id answers 409. Bringing a deleted event back, and reading its guests while it is deleted. A change with an offset in the hour that comes twice. The pages of the People API, and that an empty list is left out |
| iCloud | The hosts, an app password, `If-Match`, how it says who else sees a calendar, its change tag, and whether it expands a rule. Whether it finds an entry by its number (`UID`), whether it gives the mark (`ETag`) of what was written, and whether its answer about many cards leaves one out |
| Other servers | Fastmail, GMX, WEB.DE, Yahoo and mailbox.org: the hosts that code knows by name |
| All | Groups of contacts (R-630): that a label of Google, a folder and a category of Microsoft, and a list of iCloud come as the stand-ins give them, that somebody taken out is out within a minute, and what an address book of an organisation or a shared one says of itself |
| All | A calendar that was published as a link and whose service does not say so. The guide tells the owner of it |
