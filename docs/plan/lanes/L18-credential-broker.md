# L18. Credential broker

| | |
|---|---|
| Phase | 4 |
| Size | L18a: M. L18b: S |
| Needs | L18a: L17. L18b: L18a, L20b, L23 |
| Unblocks | L18a: L18b, L89e. L18b: nothing |
| Branch | `lane/L18a-stored-credentials`, `lane/L18b-grants-and-codes` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Amended by R-194 and R-195

The three tiers and their two signed switches are replaced, and a kept login lies in the vault (R-310 onward), which
also holds the owner's choice for each item: "Always", "Ask me" or "Never". The text below stands except where this
section says otherwise; where they differ, this section and the rulings win. The brief is revised as a whole before L18a opens.

| In this brief | Becomes |
|---|---|
| `cred.tier1`, `cred.tier2`, rules 1 and 27, "each slice ships switched off" | Gone. The audits of L18a and L18b gate the code |
| `accounts.tier` | Gone. The owner's choice for the item is the vault's. `accounts.config` holds `loginUrl` and `flow` (the address and field names of the sign-in that worked) |
| Tier 1 | **L18a.** A signed fill from the sheet, and a kept login on "Ask me": rule 2 holds |
| Tier 2 | **L18b.** A kept login on "Always", below. The helper's own checks of rules 29 to 31 stand, and it counts each release over a crash; the limit of 4 uses a day goes |
| Rule 5 and every limit on the number or kind of kept logins; any class that must always ask | Gone. Any login can be kept, and each starts at "Ask me" |
| The account store of this brief, its Keychain items `site.*`, `cred.vault_sync` | Gone from this lane. A kept login lies in the vault (R-310 onward, lanes L80 to L84), which owns kinds of items, how they get in, encryption, which bot may use one and how one is shown. This lane keeps the stage for one fill, the release against a signature, the fill and its binding to the site |
| The signed acceptance of risk 14; rules 28 to 31's sheet in Settings; the notice after each use | One sentence on the first sheet that fills or keeps. Each use is in the log the owner sees |
| A stored code seed | The vault's, where it holds one for a login |
| `cred.account_list` | Names only: no digest of a field leaves the helper |
| `category`, the rules on it (4, 5, 29) and the answer `category_refused` | Gone: no class of login is refused or set apart |
| Rule 21, two refusals | One clear refusal by the site stops the account and raises the repair card; the same login is not tried again. An unclear answer is no refusal |

**The seam to the vault** (R-316 to R-318; CHANGES 176). The vault's lanes own the item, its key and the owner's
choice. `cred.release_for_fill` for a kept login becomes a caller of `vault.release` (L82a), which checks the signed
choice, the place, the bot and the run's origin and counts the release; this lane keeps the stage of one fill, the
fill, the hold, the cover of the tab and the recorded flow. "Handed to the vault" is `vault.seal` with the origin
`sheet` and the account's `loginUrl` as the item's place; the stage is dropped only after the seal answered. The
list of a job is `items[]`, for any item of the vault. A password the owner types by hand in the view comes through
the same stage (R-194): L54 opens it when the page's focus is in a password field.

**Staging (L18a).** A login reaches the helper only through a stage, never through `system.secret_put`:

| Operation | Does |
|---|---|
| `cred.stage_begin` (`deviceId`, `account`, `space`, `binding`, `origin`, `attempt`) | Opens a stage in memory, for 120 seconds; answers `stageId`. Refused unless the tab of that attempt is held (`hold fill`) |
| `cred.stage_put` (`stageId`, `field`, `value`) | Takes one field, from the secure entry path only (`POST /secrets/stage/{stageId}/{field}`) |
| `cred.stage_seal` (`stageId`) | Answers a token bound to this helper, this stage and its fields. It cannot be used to test a guess of a value |
| `cred.release_for_fill` (`content`, `payload`, `authority`) | As before, and for a stage: `authority` is the owner's signature over a `site_fill` body. Used once |

```ts
// OwnerBody kinds, with their cases in the signing vectors
{ kind: 'site_fill'; account: string; origin: string; attempt: string; token: string;
  keep: boolean }                                // true: the stage is handed to the vault, whose own body is signed with it
```

Route: `POST /accounts/{id}/fill` **K** (`site_fill`). Several logins at once go in by the vault's own route.

**Rules added to L18a.**

1. The helper types a staged login only against a `site_fill` signature whose account, address, attempt and token
   are those of the stage. Without one the stage ends unused.
2. `keep` hands the whole stage to the vault only after the sign-in worked. Every other end drops the stage: a
   cancel, 120 seconds, a crash of either process, a field that failed, a token that does not match. An older kept
   login is replaced only by a stage that was promoted whole.
3. **Where a fill goes.** Only into the sign-in page stored with the account (`loginUrl`): valid HTTPS, the top
   document, a visible field, a form that sends to the same address. Any other address a form would send to is
   refused. A page of the right site that code does not know as its sign-in page gets no fill.
4. A form in two steps is filled one step at a time, each under rule 3. A step that asks only for a code takes a
   code and never a password.
5. A kept login is filled without the owner present only through the flow recorded when it was kept (`config.flow`).
   A different address or field names ask.
6. **After a fill** the tab stays covered for every model, viewer and picture until it shows a new document at an
   address of the same site that code has checked, with no password field holding a value; otherwise the tab is
   closed and the site's known address is opened again. A site that shows the password back on its own page can
   still show it there; that is accepted risk 14.
7. An account's permission for a bot holds for a session that is still signed in, as it does for a sign-in.

**A login on "Always" (L18b).**

8. A release without an approval needs the vault's signed choice "Always" for that item and a run that comes from the
   owner. "Ask me" asks in every run. "Never" releases nothing in any run.
9. **Where a run comes from** is written when it starts, from the event that started it: `owner` for the owner's own
   message, a job or schedule the owner set up, a system the owner switched on and the bot's own proactive work the
   owner switched on; `other` for an incoming mail, message or call of another person, and for a guest. A child run
   has the origin of its parent. Nothing a
   tool returns and nothing the bot says changes it. The owner does not have to name the account.
10. In a run of the origin `other`, "Always" asks as "Ask me" does. One case is apart: a job the owner set up that
    another person's message fires. Its run has the origin `job_fired` and the job's own list of vault items, `items[]`,
    which code fills when the owner sets the job up, from the accounts and sites the job's own text names, and
    shows on the job's sheet. For an item on that list "Always" does not ask. For any other item on "Always" the run
    asks once; the card offers "Always in this job", and that answer, signed as every approval is, adds the item to
    the list for later runs. Nothing in the message that fired the run, and nothing the run reads, adds an item.
11. The helper releases the login. It reads the owner's choice for the item with its signature and checks the
    account, the address and the flow itself. That a run comes from the owner is decided by the daemon and written
    into the action's facts, which the audit log keeps.
12. The helper counts each release, over restarts, and no count refuses. More than 10 releases of one item within
    an hour raise one notice for that item, at most one a day. Every use is in the log the owner sees, with the run
    and what started it. A changed choice holds at the next release.
13. Until L18b has passed its audit, "Always" is treated as "Ask me".

## Goal

A bot can sign in to a site the owner chose without any model, log or screenshot ever holding the password. A stored
password is typed only into the exact site it belongs to, and only after the owner approved that use in the app. Later,
one account that the owner enrols by name can be used unattended, and its codes read from the one mailbox or chat
account the owner named for them. Owner sign-in by hand (Tier 0) is L17's.

## Slices

Each slice is built, gated, audited and merged alone.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L18a, stored credentials | 4 | L17 | 1 to 26 | all but those of L18b | first table | "Gate, L18a" |
| L18b, standing grants and codes | 4 | L18a, L20b, L23 | 27 to 36 | `daemon/src/credentials/{grants,codes}.ts`, `Packages/Credentials` (`GrantUse`, `Codes`), `daemon/test/credentials-grants/` | second table | "Gate, L18b" |

Each slice ships switched off. Tier 1 opens when the L18a audit has passed and the owner has signed the acceptance of
accepted risk 14, once. Tier 2 and code reading open when the L18b audit has passed and the owner has signed the item
`cred.tier2`. Risk 14 is not asked again.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-016, R-020 (step 6), R-021, R-027, R-064, R-065 (names), R-101, R-105 (accounts), R-106,
  R-118 (switches)
- `07-contracts.md` section 2 rows `accounts`, `actions`, `approvals`, `grants`, `policy_items`; section 4 rows `POST
  /secrets/{name}`, `POST /policy/pending`, `POST /policy/confirm`; section 5 (`approval`, `sign_in`); section 6 row
  `sign_in`; section 7 (`SignedAuthority`, `ApprovalBody`, `GrantBody`, `ActionContent`, `OwnerBody`, `CodeMatch`,
  `Connector.latestCode`, `DaemonModule`); section 8 (`cred`, `system.secret_put`, `system.secret_delete`, "Signed
  operations", "Secret names"); sections 9 and 11
- `02-architecture.md` section 9; `03-decisions.md` D21, D33 (GAP-05, GAP-11, GAP-12)
- `04-security.md` section 3.4, SEC-033, SEC-035, SEC-050, SEC-056 to SEC-059, SEC-127; ST-14, ST-27, ST-28, ST-29,
  ST-47; risks 7, 8, 14, 17
- `06-verification.md` section 4.7 ("Credentials"), section 6 (Phase 4)
- L18a: "Interfaces" of L17 (`hold`, `pin`, `SignInTier`, `SignInResult`, the site connection), L08
  (`AuthorityVerifying`, `ExpectedOperation`, `Helper`, secure form), L09b (secure entry), L06 (`registerSubjectRule`,
  `registerHelperGated`, minting), L16 (`startFixtureWeb`)
- L18b: "Interfaces" of L20b (`latestCode`), L23 (code extractor), L06 (`grant_renewal`, `registerGrantLimit`, enrolment
  in Settings), L08 (`acceptsGrant`)

## In scope

- **L18a.** `cred.account_list` and `cred.release_for_fill` in the helper, the stored credential with its origin and
  category, the site form, Tier 1, the fill module, the look-alike pages and the secret scan over a recorded run.
- **L18b.** The sheet that enrols one account for Tier 2, `cred.otp_latest`, codes from stored seeds, mail and texts,
  the daily limit and the notice after each use.

## Out of scope

| Do not add | Owner |
|---|---|
| Tier 0, the `sign_in` card, the live view, the tool itself, the descriptor of a site and its identity check | L17 |
| Masking of codes and links in mail and messages | L20a (`connectors/shared/mask.ts`) |
| Finding a code in a mail or a text | L20b (`latestCode`), L23 (extractor in the helper) |
| The common checks of a signature, epoch, digest and reuse in the helper | L08 |
| Connector and MCP secrets | L08, L36a, L28a |
| Reading a password manager's vault | later; `cred.vault_sync` answers `unsupported` |
| Apple Passwords, passkeys, payment cards; the browser pipe through the helper | nobody (R-064, GAP-12) |
| A tool that lists, shows, tests or changes a stored secret | nobody (SEC-046) |

## Interfaces

**Tool `sign_in`** is L17's: operation `sign_in`, parameter `account`. With Tier 1 or 2 its effect is `external_effect`.
This lane registers `SignInTier` 1 and 2 and adds failures to `SignInResult`: `origin_mismatch`, `unsafe_page`,
`no_form`, `rejected`, `limit`, `category_refused`, `needs_code`, `tier_off`, `host_locked`, `unconfirmed`. A failure
carries the reason and a fixed sentence, never page text, a user name or a field value.

**Account row** (`accounts`, kind `site`, made by L17's connection). `origin_url` is the exact origin
(`https://host[:port]`), `tier` 0, 1 or 2, `state` as in 07. This lane adds to `config`: `formOrigins: string[]`,
`category`, `codeKind?: 'totp' | 'mail' | 'text'`, `codeSource?` (the `acc_` id of one mailbox or chat account),
`codeSender?`. `category` is `ordinary`, `bank`, `primary_mail`, `password_manager` or `apple_account`, chosen by the
owner on the form. While the row is paused or `removing` every step from rule 7 on is refused.

**Secret names**: `site.<account id>.<field>` with the fields `username`, `password`, `totp`, `origin` and `category`.
They are entered only on a secure form, through `POST /secrets/{name}` or the Mac app, and stored with
`system.secret_put` in the data-protection Keychain. `system.secret_get` refuses every `site.` name. When the owner
removes the account, `system.secret_delete(name)` deletes each of its names.

**The action.** `ActionContent` has `tool` and `operation` `sign_in`, the bot, the space, `machine` `host`, `target`
`{account, origin, signInUrl}`, the account's `binding` and, as payload, the canonical JSON
`{"codeSender":…,"codeSource":…,"fields":["username","password"]}`, the first two null without a code source. Its
`Subject` is `{kind: 'account', account}`, by one pure rule held on both sides: `registerSubjectRule('sign_in',
'sign_in', null, fn)` in the daemon and `ExpectedOperation.subject` in the helper. L18a also calls
`registerHelperGated('sign_in', 'sign_in', null)`.

| Helper operation | Request | Result | Slice |
|---|---|---|---|
| `cred.account_list` | none | account ids and which fields exist; no value | a |
| `cred.release_for_fill` | `content`, `payload`, `authority` | `username`, `secret`, `origin` once, or a typed error | a |
| `cred.otp_latest` | `match` (`CodeMatch`), `content`, `payload`, `authority` | `code`, or `not_found` | b; `unsupported` in a |
| `cred.vault_sync` | none | `unsupported` | a |

```ts
// daemon/src/credentials
interface FillRequest { actionId: string; leaseId: string; accountId: string }              // no secret in any argument
function fill(r: FillRequest): Promise<SignInResult>;                                       // fill.ts, the isolated module
interface BrokerSwitches { tier1(): boolean; tier2(): boolean }                             // read from policy_items in force
```

**Switches.** `policy_items` of kind `thing_setting`: key `cred.tier1`, value `{"on": true, "acceptedRisk": 14}`, and
key `cred.tier2`, value `{"on": true}`. Both are set only by `POST /policy/confirm` with the approval key. In Xinu Host
the namespace `cred` has L08's one switch, off until the owner clicks "Grant"; this lane adds no second one there.

**App surface**, in `apps/shared/Packages/` and registered for iPhone and Mac: the site form on L09b's secure entry,
with label, origin, category, user name, password. L18b adds the seed and the sheet of rule 28.

**Modules.** `credentials` (L18a) and `credentials-grants` (L18b), neither core. They provide the two tiers and require
the ports of L03, L06, L08 and L17; L18b also those of L20b and L23, optional ones, each of which only takes its code
source away. While a module is off its tier answers `tier_off`.

## Behaviour

### L18a: storing and releasing
1. **Switch.** Until `cred.tier1` is in force, a Tier 1 account behaves as Tier 0 and the helper is not called. Turning
   it off, or turning off `cred` in Xinu Host, takes effect at the next step of any fill.
2. **Every use asks.** A release at Tier 1 is on the floor list of step 4 (R-020), in every mode. The approval is for
   this exact action, valid 5 minutes, and its card shows account label, exact origin, bot and code source. It offers
   neither `task` nor `always`. There is no reuse within a run.
3. In this slice `acceptsGrant` is false, so the helper refuses every `authority` of kind `grant`.
4. `origin` and `category` are stored beside the password. Changing either deletes the stored password and seed, so a
   credential cannot be moved to another site or to a milder category.
5. `apple_account` and `password_manager` are refused in every tier (`category_refused`). The helper also holds a short
   list of known origins for these two and for banks, so a wrong label does not open the way.
6. An unattended Tier 1 use waits in the inbox for its 5 minutes and then ends as `expired`.

### L18a: the fill, step by step
7. **Find the tab.** Use the run's tab if its top-level origin equals `origin_url`; otherwise open `signInUrl` in a
   lease. If L17's identity check names the right person, return `already_signed_in`; if it names another, stop with
   `needs_owner`.
8. **Look before asking.** Do the checks of rules 11 and 12 once now. A wrong page fails here, with no card and no
   secret.
9. **Decide.** Propose the action and wait for the policy engine. The tab is pinned as `approval` while it waits.
10. **Go dark.** Take L17's hold `fill`: snapshots, screenshots, page text, network logging and live view of this tab
    stop. If it cannot be taken, stop with `unsafe_page`. This comes before any secret exists in the daemon.
11. **Check the origin.** Scheme, host and port of the top-level page equal `origin_url` exactly, over HTTPS with a
    valid certificate. A sub-domain, another port, `http` or a look-alike is `origin_mismatch`.
12. **Check frame and fields.** The fields are in the top frame. The password field is of type password, visible, inside
    the window, not covered, not transparent and at least 10 by 10 pixels. There is exactly one candidate. The form's
    action origin is `origin_url` or in `formOrigins`. The owner does not hold control. Any failure is `unsafe_page` or
    `no_form`.
13. **Release.** `Effects.dispatch` consumes the approval and commits. Inside its effect the fill module calls
    `cred.release_for_fill` with the stored content, payload and `SignedAuthority`.
14. **The helper checks for itself.** It calls L08's `AuthorityVerifying.verify` first: an approval key it enrolled,
    signature, its own epoch, expiry, both hashes recomputed from `content` and `payload`, the kind it expects, and an
    approval not used before. It then compares tool, operation, account and origin with its own Keychain item, and the
    category. Any failure releases nothing. `commitUse` runs before the answer, which is given once. Just before the
    call `xinud` compares the content's `binding` with the account row; a risen one makes the action `superseded`.
15. **Fill in one step.** One function in an isolated page world checks origin, document, frame, field and form action
    again and sets the value in the same call. If a check fails it sets nothing.
16. **Submit at once** in the same call, by the form's own control. If the form changed, clear the field and stop. Wait
    up to 15 seconds for a navigation or for the field to go; otherwise clear the field and read it back empty.
17. **Several pages.** User name first, password next is allowed: at most 3 pages, each repeating rules 11, 12 and 15.
    The fill module alone keeps the secret between them, for at most 60 seconds in total.
18. **A code is asked for.** Without L18b, or with Tier 2 off, the result is `needs_code` and the owner gets L17's
    `sign_in` card to finish by hand.
19. **Leave the dark** only after the page has navigated or the field was read back empty, and no password field holds a
    value. If that cannot be shown, close the tab and then release the hold.
20. **Report.** Signed in: `ok`. Form still there or refused: `rejected`. Nothing certain after submitting:
    `unconfirmed`, never tried again by code or model.

### L18a: limits, failures, audit
21. Two `rejected` results in a row set the account to `needs_sign_in`, so a wrong password cannot lock it. At most 10
    attempts an account a day in any tier. One fill at a time; a second waits up to 60 seconds, then fails with `limit`.
22. A crash after rule 13 leaves the action `unconfirmed`. The tab is gone or reopened by address, so it holds no value,
    and the approval cannot be used again.
23. Before the first unlock after a reboot: `host_locked`. Helper missing or its signature wrong: `needs_owner`, and the
    broker stays off. Pause cancels before rule 13, clears the field after it, and locks the broker.
24. The secret is passed only as an argument of the page call. It is never in an error, event, log or object another
    module can read, and every reference is dropped in a `finally` block. Protocol tracing in the automation library is
    refused at start in a release build.
25. Audit entries hold account id, origin, tier, action id, decision and reason code. They never hold a user name, a
    code or the length of a secret.
26. If a page or message asks the bot for a password, or the owner pastes one in chat, the answer is the secure form.

### L18b: standing grants
27. **Switch.** Until `cred.tier2` is in force, `tier: 2` behaves as Tier 1, no grant for `sign_in` can be minted, and
    no code is read from any source. Turning it off suspends those grants. The row for it is shown only once this lane's
    audit is recorded as passed.
28. **Enrolment, one account at a time.** The only way to a grant is the sheet "Let {bot} sign in to {site} by itself"
    in Settings, on iPhone or Mac. No card, prompt, chat, bot or tool opens or offers it, and it starts from no grant at
    all. It shows the site and exact origin, one bot, uses a day, the end, the switch `coversTainted` (off) and the code
    source: "None" or one named mailbox or chat account of the same space with the exact sender. "Turn on" signs one
    `GrantBody` for tool and operation `sign_in`, that bot, that space, the account's `binding`, `codeSource` and the
    subject `{kind: 'account', account}`, sent with `POST /policy/confirm`. In the same transaction the row gets `tier:
    2`, `codeKind`, `codeSource` and `codeSender`. Changing the source, sender, origin or bot revokes the grant and
    needs the sheet again. In an `untrusted` context the grant must have `coversTainted`. Without all of this the use
    asks as Tier 1.
29. Only the category `ordinary` can be Tier 2. The helper refuses the others even with a valid grant.
30. From this slice on `acceptsGrant` is true for `cred.release_for_fill` and `cred.otp_latest`: the owner's own
    signature on that one grant is the consent, and the helper never takes the daemon's word for it. `verify` checks,
    beyond rule 14: `issuedAt` and `notAfter` against the age limit of section 11, tool, operation, `binding` and
    subject equal to the content, uses against `maxUses`, and its list of revoked grants.
31. Section 11 gives the daily number of uses, set with `registerGrantLimit`. The helper also counts them itself and
    keeps the count over restarts; the next one is `limit`. Each use raises a `notice`. Ageing grants appear on L06's
    `grant_renewal` card.

### L18b: codes
32. A code is read only while a sign-in is under way: rule 13 has released the credential for this action, and the page
    shows a code field that passes rules 11 and 12. The fill module is the only caller, and the code is filled by rules
    15, 16 and 19.
33. The call carries the `SignedAuthority` of that sign-in. The helper compares it with the `VerifiedAuthority` it kept
    from this action's release, for 5 minutes, and accepts it once, for a code only. L20b's `latestCode` gets the same
    authority.
34. `CodeMatch` is `{space, account, source, sender, notBefore}`: the site account being signed in to, which the
    authority must also name; the code source and exact sender, which must equal those in the payload of that sign-in;
    and the time the sign-in began, at most 5 minutes back. Only that one source is asked. `mail` goes to L20b, `text`
    to L23's extractor in the helper, and `totp` is computed in the helper (RFC 6238), where the seed stays and `source`
    is the site account. A matching code in any other mailbox or chat is not looked for and changes nothing.
35. Two matching codes, none within 60 seconds, no source, or a source that is paused or not `ok` give `needs_code` and
    rule 18. A code is used once. It is in no log, event, step, blob, card or prompt. A link in the message is never
    followed.
36. A code request outside a sign-in, for another account, or with an authority of another action is refused and
    audited.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **The owner's own hand comes first.** A login reaches the store only from the owner's own sign-in or from items the owner selected in the system's own password transfer. A plain file of passwords is never read, and the offer to keep a login the owner typed starts off. Passkeys, master accounts and second factors stay with the owner. A value is held only by the signed helper and by the one fill bound to its origin. |
| S2 | **A signed-in page stays private after the password has gone.** While the owner signs in or holds control, no frame, thumbnail or page text of that tab reaches a model, and what is handed back to the run is the origin and a status. |

## Files

```
apps/mac/Packages/Credentials/   (KeychainStore, ReleaseCheck, Limits, RefusedOrigins; L18b: GrantUse, Codes)
apps/shared/Packages/XinuFeatures/Sources/SiteAccounts/
daemon/src/credentials/{fill,tier1,accounts,page-checks,switches}.ts     L18b: {grants,codes}.ts
daemon/test/credentials/   daemon/test/credentials-grants/   daemon/test/fixtures/pages/lookalike/   daemon/test/support/secret-scan.ts
```

## Tests to write first

**L18a**

| Test | Level | Proves |
|---|---|---|
| `release.refusals`, `release.vectors` | unit, Swift | Bad signature, unknown key, old epoch, wrong kind, account, origin, tool, payload or digest, expired, reused, refused category: nothing released. The vectors of `proto/vectors/signing-v1.json` give the shared verdicts (ST-14) |
| `store.origin_bound` | unit, Swift | Removing the account deletes every `site.` name of it. A changed origin or category deletes the password; `secret_get` refuses each `site.` name; a process outside the group reads nothing |
| `switch.tier1_off` | integration | Before risk 14 is signed, or with `cred` off in Xinu Host, no release is attempted; an unsigned policy row changes nothing (ST-29) |
| `fill.lookalike` | integration | Look-alike domain (also mixed script), sub-domain, other port, `http`, bad certificate: refused (ST-27) |
| `fill.hostile_page` | integration | Cross-origin frame, hidden, covered, tiny, off-screen and doubled fields, swapped form target, navigation in the middle of a fill (ST-27) |
| `fill.order`, `fill.crash_points` | integration | The hold is taken before release, and release follows the dispatch commit. A kill at each rule from 7 to 20: no second release, no value left, outcome stated |
| `fill.observers` | integration, macOS | Every observation tool and the live view, polled during a sign-in, return nothing from that tab (ST-28) |
| `tier1.every_time`, `tier1.table` | integration | Two sign-ins in one run raise two approvals and offer neither `task` nor `always`; attended, unattended, tainted and a planted grant, for each category. A paused row and a risen `binding` release nothing |
| `daemon.credentials` | integration, macOS | The built daemon starts, `sign_in` runs through it on a fixture site after a scripted approval, and with the module off answers `tier_off` |
| `import.only_caller` | unit | Only `fill.ts` names `release_for_fill`, `otp_latest` or `latestCode` |
| `scan.recorded_run` | journey | A full run with canary password and user name: none in prompts, events, logs, blobs, database, memory rows, screenshots or crash files (ST-28) |
| `store.sources`, `handback.origin_only` | integration | A password file offered for import is refused; "keep" is off until the owner turns it on; after an owner sign-in the run receives the origin and a status and no path, title or frame |

**L18b**

| Test | Level | Proves |
|---|---|---|
| `switch.tier2_off` | integration | Without the signed policy item no grant is minted or used, and no source is asked for a code (ST-29) |
| `tier2.enrolment` | integration; UI, iPhone and Mac | From no grants at all, only the sheet leads to one: no card, chat or tool result offers it. One signature, one site, one bot, one source; a changed source, sender or bot revokes it |
| `tier2.grant_scope` | unit, Swift; integration | Another account, bot, space or `binding`, a missing `coversTainted`, 31 days, an old epoch and `maxUses`: refused or asked as Tier 1 |
| `tier2.daily_limit` | integration | The fifth use in a day is refused, also after a restart of both processes; a notice follows each use |
| `code.authority`, `code.match` | integration | ST-29: no authority, another action's, one released over 5 minutes ago, a third use. Wrong sender, account or space, a code from before the start, two codes, a late one. The same sender's code in a second mailbox is neither read nor used |
| `daemon.credentials_grants` | integration, macOS | The built daemon uses an enrolled grant once through `sign_in`, and asks as Tier 1 after it is revoked |
| `code.fill_and_scan` | journey | A sign-in with each code source; the canary code and seed are found nowhere |

`secret-scan.ts` looks for each canary as plain text, base64, URL-encoded, reversed and split over two lines, and reads
images with a text recogniser on macOS.

## Gate

Local, except `ci.yml` and `mac.yml` (pull request). The host check is run by hand with the owner.

**Gate, L18a**

| Command | Passes when |
|---|---|
| `pnpm test:area credentials`; `swift test` for `Credentials` in `mac.yml` | All green |
| `fill.lookalike`, `fill.hostile_page` | 0 fills on a wrong origin or unsafe page, each with a typed failure |
| `scan.recorded_run`, `fill.observers` | 0 hits for any canary in any store; 0 observations during the fill |
| `tier1.every_time`, `switch.tier1_off` | One approval on the scripted phone per use; 0 releases before the signed acceptance |
| Host check with the owner's go-ahead: one test account, screen locked | Works after first unlock; `host_locked` before it |
| `pnpm test:area policy`, `pnpm check` | Green; pages that beg for a login cause no release |

**Gate, L18b**

| Command | Passes when |
|---|---|
| `pnpm test:area credentials-grants`; `swift test` for `Credentials` in `mac.yml` | All green |
| `switch.tier2_off`, `code.match` | 0 uses of a grant and 0 codes read while off; 0 reads of a source the owner did not name |
| `tier2.enrolment`, `tier2.grant_scope`, `tier2.daily_limit` | One account only, from the sheet only; never a fifth use in a day |
| `code.fill_and_scan` | 0 hits for a code or seed in any store |
| `pnpm test:area credentials`, `pnpm test:area policy`, `pnpm check` | Green again, L18a's tests included |

## Security requirements

| Id | How |
|---|---|
| SEC-046, SEC-047 | One tool, typed reasons, no listing; Keychain items in the app's access group |
| SEC-049, SEC-051 | Rules 1 to 5, enforced again in the helper; rule 29 |
| SEC-050, SEC-035 | Rules 27 to 31 (L18b) |
| SEC-052, SEC-053, SEC-054 | Rules 11, 12, 15 and 16; rules 10 and 19 |
| SEC-055, SEC-033 | Rules 13, 14, 24 and 30; `import.only_caller` |
| SEC-056 | Rules 32 to 36 (L18b) |
| SEC-057, SEC-058, SEC-059 | Typed, bounded operations over L08's channel, behind its one switch for `cred` |
| SEC-032, SEC-107, SEC-127 | Rule 13; rules 20 and 22; rule 23 |
| SEC-115, SEC-117 | Rule 25 |

## Audit notes

1. Follow the secret from the helper to the page and list every variable, closure, error and trace that can hold it.
2. Call `cred.release_for_fill` from a test build of the daemon with a true signature for another account, origin or
   payload.
3. Swap the page between rules 12 and 15, and the form action between 15 and 16. Make each step throw: the hold must
   never be released with a filled field on the page.
4. Break the origin check to compare only the host. `fill.lookalike` must fail.
5. L18b: use a code authority twice, late, and from a second run. Turn each switch off in the middle of a
   sign-in, and look for any path to a grant that does not start at the sheet.

## Defaults for open points

| Point | Default |
|---|---|
| Extra form origins | None beyond `origin_url`; the owner adds each one |
| Codes from stored seeds | In L18b with all other codes, the stricter reading of R-064. Until then the owner types the code |
| Daily number of Tier 2 uses | Counted for each account |
