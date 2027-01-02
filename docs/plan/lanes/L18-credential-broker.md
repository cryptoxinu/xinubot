# L18. Credential broker

| | |
|---|---|
| Phase | 4 |
| Size | L18a: M. L18b: S |
| Needs | L18a: L17, L54, L80a. L18b: L18a, L82a, L20b, L23 |
| Unblocks | L18a: L52a, L82a, L89e, L18b. L18b: L82b |
| Branch | `lane/L18a-stage-and-fill`, `lane/L18b-codes` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

Revised as a whole on 2026-12-24 (R-490 to R-493), against the vault as it is built. It replaces the brief with
three tiers and the table "Amended by R-194 and R-195".

## Goal

The owner gives a login once, with the system's picker or by typing it, and a bot is signed in: the password is
typed by code into the one sign-in page it belongs to and is seen by no model, log, event or picture of ours. It
is kept without being asked for, in the vault, and from then on the owner's choice for it holds, "Always", "Ask
me" or "Never". Where a site wants a code, the owner types it once, and after that code reads it where it
arrives. This lane is the hands: it has no store and makes no choice.

## What a kept login passes through (R-490)

| Part | Owner | What it does |
|---|---|---|
| The sheet, "Keep it", the repair card | L52a | Takes the two fields and the Face ID |
| The masked field in the view | L54 | The same, for a password typed by hand |
| The stage, the signed fill, **the one module that types a value into a page**, the cover, the recorded flow, the hand-over to the vault | **L18a** | This brief |
| The item, its envelope, the owner's choice, the screens | L80, L81 | The vault |
| Every release of something kept: "Never", "Ask me", "Always", the place, the bot, where the run comes from, the card, the log, the count | L82a | `vault.release`; it hands this lane's fill the value and nothing else |
| A code that is read or computed | **L18b** | This brief |

So `cred.release_for_fill` gives out a stage and nothing kept, and this lane has no rule about "Always", a job's
`items[]` or a count: those are L82a's. Between the merge of L18a and that of L82a a kept login is kept and not
yet used by a bot; the sign-in card then offers the sheet and the view, as for a login that is not kept.

## What is there already

Read the code, not only this brief. On `build/next` and on the vault's branch:

- **The helper** (`apps/mac/Packages/HelperCore`) has the namespace `cred` in its schema from L08 with four names
  that all answer `unsupported`: `cred.account_list`, `cred.release_for_fill`, `cred.otp_latest`,
  `cred.vault_sync`. This lane removes the first and the last (R-493) and fills the other two.
  `Authority/Authority.swift` checks a signed authority: key, signature, epoch, expiry, both digests, the kind
  expected, used once. A new kind is added there and in `proto/vectors/`.
- **The vault** (migration `0013_vault.sql`, `daemon/src/vault/`, `HelperCore/Sources/Vault/`) seals with
  `vault.seal`, which takes the fields, the envelopes of items that may be the same and no title and no place,
  and answers the item, the version, `new`, `version`, `same` or `pending`, the ending that may be shown and the
  envelope. `vault_items` has `places`, `bots`, `choice` and `origin` with the member `sheet`. The port `vault`
  has `settle` and `rename`. Only the gateway may import `vault/intake.ts`.
- **A route that takes a secret** answers `blind: true` from `RouteHandler.handle`, so that the stored digest of
  the request is one without its body.
- **The run engine** writes `runs.source` (`owner` for the owner's message) and has no `runs.origin`.
- **The policy registries** (`daemon/src/policy/registries.ts`): `registerSubjectRule`, `registerHelperGated`.
- **L17 is not built.** Code against its "Interfaces" (`hold`, `pin`, `holdAccount`, `form`, `registerSignInTier`)
  with a fake in `daemon/test/support/`, and run the tests marked "real Chrome" once it is merged.

## Slices

Each slice is built, gated, audited and merged alone. No switch turns either on: its audit does.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L18a, the stage, a signed fill, keeping | 4 | L17, L80a | 1 to 34 | all but those of L18b | first table | "Gate, L18a" |
| L18b, codes read for a sign-in | 4 | L18a, L82a, L20b, L23 | 35 to 45 | `daemon/src/credentials/codes.ts`, `HelperCore/Sources/Cred/Codes.swift`, `XinuFeatures/Sources/SignIn/CodeSource.swift`, `daemon/test/credentials-codes/` | second table | "Gate, L18b" |

**L18a opens with one pull request of its own:** rules 1 to 5, where a run comes from (R-491). L89d, L82a and
L83 read that fact; it is merged before the rest of the slice so that none of them waits.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-194, R-195, R-490 to R-493; R-316 (points 2 and 4), R-317 (the row "A site", point 1), R-318
  (the row "A field of a page"), R-319 (point 1); R-016, R-020 (step 6), R-101, R-264, R-265
- `07-contracts.md` section 2 rows `accounts`, `runs`, `actions`; section 7 (`SignedAuthority`, `ActionContent`,
  `OwnerBody`, `CodeMatch`, `Connector.latestCode`, `DaemonModule`); section 8 (`cred`, "Signed operations");
  sections 13.12 and 13.16
- `04-security.md` SEC-033, SEC-046, SEC-050 to SEC-056, SEC-239 to SEC-243, SEC-322; ST-14, ST-27, ST-28, ST-29,
  ST-125, ST-126, ST-135; accepted risks 14 and 30
- `06-verification.md` section 4.7 ("Credentials"), section 6 (Phase 4)
- "Interfaces" of L17 (`hold`, `pin`, `holdAccount`, `form`, `SignInResult`, `registerSignInTier`, the site
  connection), L08 (`AuthorityVerifying`, `ExpectedOperation`), L09b (secure entry), L06 (`registerSubjectRule`,
  `registerHelperGated`), L16 (`startFixtureWeb`), L80 (`vault.seal`), L82 (`vault.release`, the tool `vault`),
  L52 ("What the sheet sends"), L54 (rule 1 of its head)
- L18b: "Interfaces" of L20b (`latestCode`), L23 (the code extractor in the helper)

## In scope

- **L18a.** `runs.origin` and its one writer. The stage in the helper's memory. The body `site_fill` and the
  release of a stage against it. The fill module with its checks of the page, its steps, the cover of the tab and
  the recorded flow. A code the owner types. The hand-over of a stage to the vault, and the link between an
  account and its item. The port through which L82a hands the fill a kept value.
- **L18b.** A code computed from a seed the vault holds. A code read from the one mailbox or chat the owner
  agreed to, and the line that offers that source once, where code found it (R-492).

## Out of scope

| Do not add | Owner |
|---|---|
| Signing in by hand, the `sign_in` card, the tool `sign_in`, the site connection and its identity check | L17 |
| The sheet with the system's picker, "Keep it", the repair card, "Bring over" | L52 |
| The masked field in the view | L54 |
| The release of anything kept, its card, "Always at ...", a job's `items[]`, the use log, the notice after a burst | L82a |
| Masking of codes and links in mail and messages; finding a code in a mail or a text | L20a, L20b, L23 |
| A form in Settings for a site, a login or a code source; a class of login; a count that refuses; a switch | nobody (R-493) |
| Reading Apple Passwords or a file of passwords; passkeys; creating an account; changing or resetting a password | nobody (R-194) |
| A tool that lists, shows, tests or changes a secret | nobody (SEC-046) |

## Interfaces

**Where a run comes from** (rules 1 to 5; the engine's fact, built here).

```ts
// daemon/src/engine/origin.ts: the one writer of runs.origin
type RunOrigin = 'owner' | 'job_fired' | 'other';
type RunCause =
  | 'owner_message'      // a message, a tap or a spoken sentence of the owner, on a paired device or the command line
  | 'schedule'           // a job, a reminder or a routine of the owner's that a time fired
  | 'owner_event'        // a job of the owner's fired by a thing of the owner's own: a file, a calendar, a tile, a page watched
  | 'system_step'        // a step of a system the owner switched on (L41)
  | 'proactive'          // the bot's own work that the owner switched on (L91)
  | 'others_event'       // a job of the owner's fired by a mail, a message or a call of another person
  | 'inbound'            // a mail, a message or a call of another person that starts a run by itself
  | 'guest';
function originOf(cause: RunCause | undefined, parent?: { origin: RunOrigin }): RunOrigin;
```

`RunPlanner` takes `cause` wherever a run is made. A trigger kind states who fires it at
`registerTrigger(kind, { firedBy: 'time' | 'owner' | 'others', ... })` (L19).

**The stage** (helper, namespace `cred`).

| Operation | Request | Result |
|---|---|---|
| `cred.stage_begin` | `deviceId`, `account`, `space`, `address`, `attempt`, `from` (`sheet`, `view`, `code`), `fields` (names) | `stageId`. In memory, 120 seconds |
| `cred.stage_put` | `stageId`, `field`, `value` | Takes one field. Only from the secure entry route |
| `cred.stage_seal` | `stageId` | `token`: 32 random bytes bound to this helper, this stage and its field names. It says nothing about a value |
| `cred.release_for_fill` | `stageId`, `authority` (`OwnerSigned`) | The staged fields, once, to the fill module; or a typed refusal |
| `cred.stage_keep` | `stageId`, `op`, `item` (a new name), `known?` (the account's item, as `vault.seal` takes it), `ownerPub?` (the key that the devices hold, as `vault.seal` takes it; without it the item is provisional) | What `vault.seal` answers for one item. The helper seals inside itself; the value does not come back |
| `cred.stage_drop` | `stageId` | Overwrites and forgets it |
| `cred.otp_latest` (L18b) | `match` (`CodeMatch`), `content`, `payload`, `authority` | `code`, or `not_found`. `unsupported` in L18a |

Routes: `POST /secrets/stage/{stageId}/{field}` (the body is the value; `blind`); `POST /accounts/{id}/fill` **K**
(`site_fill`); L18b: `POST /accounts/{id}/code-source` **K** (`code_source`), `DELETE /accounts/{id}/code-source`.

```ts
// OwnerBody kinds, with their cases in the signing vectors
{ kind: 'site_fill'; account: string; address: string; attempt: string; token: string; keep: boolean }
{ kind: 'code_source'; account: string; source: string; sender: string }      // L18b: source is an `acc_` id
```

**The act (R-619).** A login that the owner gives at the sheet is an act of the owner's: their signature `site_fill` is
its authority, the audit log has a line `sign_in` before anything is typed, and no action of a bot is written for it. For
a kept login L82a builds the action (`vault`, `use`), which is written before it happens, judged by the policy engine and
run at most once, with the target `{account, origin, address}`, the account's `binding` and the `Subject`
`{kind: 'account', account}`.

**The fill module** (`daemon/src/credentials/fill.ts`), the only code of the daemon that holds a login.

```ts
interface Released { fields: { name: string; value: Uint8Array }[]; wipe(): void }   // bytes, overwritten by wipe()
interface FillRequest { actionId: string; leaseId: string; account: string;
  from: { stage: string } | { item: string; version: number };   // never a value
  present: boolean }                                               // an approval or a site_fill of this action is its authority
function fill(r: FillRequest): Promise<SignInResult>;
// L82a registers how a kept value is fetched. Without one, a kept login is not used by a bot.
interface KeptRelease { release(a: { actionId: string; item: string; version: number; fields: string[] }): Promise<Released | { refused: SignInFailure }> }
function registerKeptRelease(k: KeptRelease): void;
// What the vault's module gains for the hand-over (in L18a's pull request, with L80's owner told):
interface VaultPort { keep(t: Tx, k: { space: string; account: string; title: string; places: Place[]; origin: 'sheet';
  sealed: SealedItem }): VaultChip }
```

**`SignInResult`** gains the failures `wrong_page`, `unsafe_page`, `no_form`, `rejected`, `unconfirmed`,
`flow_changed`, `needs_code`, `host_locked`, `not_kept_yet`, `cancelled`, `replaced`, `page_changed`,
`account_changed`, `new_account`, `to_confirm`. Each carries a reason and a fixed sentence, never page
text, a user name or a field value.

**Account row** (`accounts`, kind `site`, L17's). This lane adds to `config`: `loginUrl`, `flow` (for each step a
digest of its path and the names of its fields, no value), `item?` (the vault item of this account's login), `refused?` (`{item,
version}` after a clear refusal), and in L18b `codeSource?`, `codeSender?`, `codeBody?`, `codeSignature?`,
`codeOffered?`. `accounts.tier` is gone (CHANGES 1148).

**Modules.** `credentials` (L18a) and `credentials-codes` (L18b), neither core. `credentials` provides `fill`,
`registerKeptRelease` and the origin's writer (which is part of the engine and core); it requires the ports of L03,
L06, L08, L17 and `vault`. `credentials-codes` requires L20b and L23 as optional ports: without one, that source
is not offered.

**For the suite that keeps two installations apart:** the two signed bodies get their lines in `SIGNED`, the fill
its line in `ACTS`; both routes need a device key, so `OPEN` gains none; `runs.origin` is covered by the seed of
`runs`.

## Behaviour

### L18a: where a run comes from (the first pull request)

1. `runs.origin` is a column that is never empty, with the values `owner`, `job_fired` and `other`. The migration
   takes the next free number; a row that exists gets `owner` where its `source` is `owner` and it has no parent,
   and `other` in every other case.
2. `originOf` is the one writer, called in the transaction that makes the run. `owner_message`, `schedule`,
   `owner_event`, `system_step` and `proactive` give `owner`. `others_event` gives `job_fired`, and the run names
   its job in `runs.automation`. `inbound`, `guest` and a start that names no cause give `other`.
3. A child run has the origin of its parent, whatever cause it names: a consultation, a hand-over, a spawned task
   and a step of a system all keep it. It is never widened.
4. A trigger kind without `firedBy` is `others`. A kind whose event is a mail, a message, a call or a request
   from outside is `others` whatever it says: the list of such kinds is data of the engine, and a test names every
   registered kind.
5. Nothing else writes the column: no route, no tool, no result of a tool, no sentence of a model. A run that is
   compacted, resumed after a crash or continued in a new leg keeps it.

### L18a: one sign-in is one attempt (CHANGES 1149, 1207 and 1219)

Two readers went through L18a as it was joined. Most of what they found has one cause: a sign-in was known to the
route, the card, the page and the helper, and each had its own idea of whether it still ran. So it is one thing now, and
rules 6 to 28 are about it. Where an older sentence below says something else, this section holds.

a. **One row.** `sign_ins` has one row for each attempt: its name (the `attempt` that the owner signs), the account and
   its `binding`, the card, the device, the run, the tab with its lease, the document that the owner had in front of them,
   whether it is to be kept, the names of its stages, how many codes went, its phase, its end in time and its outcome. It
   never has a value, a token, a text of the page or a whole address of which a part could be a secret.
b. **Its phases** only go forward: `waiting` (the owner types), `released` (the signature is spent and the helper may be
   asked), `sent` (written before the password or a code goes into the page), `code` (the site waits for one),
   `confirm` (rule h), `over`. From `code` it goes to `sent` again with the next code. `over` has the one outcome, and
   nothing writes it a second time.
c. **Written before it happens.** The transaction that accepts the owner's signature spends it, writes the audit line and
   sets `released`. Only after that commit is the helper asked, so an authority that ends meanwhile, a lost answer or a
   kill never leaves a login given out of which nobody knows. The route answers from the row, so the same request sent
   again gets the same outcome and starts nothing.
d. **One end in time.** Two minutes from the tap, and once, at the release, moved to five minutes from there. No step, no
   second code and no other device moves it again. The row's end counts also where no timer has run yet, as on a Mac that
   slept: nothing that comes after it is a success of the attempt. The helper counts five minutes of its own from the moment
   at which it gives the login out, which is never earlier, so the row's end is the one that is met first. When it is over, an attempt that has sent something is `unconfirmed`, and one that has not is `expired`: "nothing was typed" is
   said only where that is so.
e. **One way to stop it.** The owner's cancel under any name that a stage of it had, another device that takes over, Pause,
   a revoked device, an account that became another one, the card that is given up or over, the run that ends, the tab or
   Chrome that is gone, the stop of the daemon: each only writes its reason into the attempt. The attempt asks for it
   after every wait and once more right before a value goes into the page. Before `sent` it ends with that reason and
   nothing is typed. A stage or a value that comes after it ended is dropped. `sent` is written in the last moment, after
   every look at the page and right before the one call that types: a stop that comes earlier is a stop.
   **One place decides the end, in one transaction:** the account, the attempt, its link and the card. Who is signed in is
   only seen before that, and noted in it. When the account is no more the one that the attempt began with, the attempt is
   `unconfirmed`, nothing is noted, and the card is not solved either. The table lets a card be settled by code or in the name
   of the device that gave up, and an attempt have the outcome `ok` or not: from these two every reader knows whether it
   was the attempt, the owner by hand, or nobody. A run that goes on hears the same from them in the process that saw it
   and after a restart. What the last process left open is closed at the start also while everything is paused.
f. **Once sent, nobody guesses.** From `sent` on the outcome is `ok` when the site names the right person, `rejected`
   when the site says so in clear words, and else `unconfirmed`: "sent, not known". Code never sends a login a second time
   by itself. After a kill the start ends what was left: `unconfirmed` from `sent` on, and else `expired`, for then
   nothing was typed. A run that goes on before that start is done reads the same out of the open row. The phase in the row is
   the truth: whatever the part that types says at the end, from `sent` on nobody says that nothing was typed. That holds
   also for a value that stood in the page for a moment and was taken out again, and for three codes that did not work: that
   is `unconfirmed`, with a sentence of its own. A word of the site against a code is none against the login.
   For a run the last login that was sent counts. A sheet that was opened and closed after it takes nothing from it.
g. **Its page.** The attempt belongs to one document of one tab. A page that was loaded anew, also at the same address, a
   tab that was closed and opened again, and a window in front of the page get nothing: for them the owner taps again. The
   document is asked for before and after each look, before each value and for the page of the code, so a page that changed
   between two of these is another page. The account is held to its `binding` in the same way: one that became another
   account meanwhile gets no result, no link to a kept login and no new flow.
h. **A site that shows no name.** There no code can tell who is signed in. When the site asks for no login any more, the
   phase is `confirm`: the owner sees the page, and one tap on "Done" of the same card says that it is them. Only that
   makes it `ok`. A look that a run asks for never settles such a site, and a site with a name only while the page shows
   that name and no field for a password or a code beside it. "Done" that comes after the five minutes, or after a login that
   did not work, is the owner's own word: the card is solved by hand, and the attempt keeps the outcome that it had.
i. **The covered page is what the bot gets.** The page that was looked at after the sign-in is handed back as it is, or
   an empty one. It is not opened a second time. When it cannot be covered, the tab goes, and phone, card and run say
   the same. A page that went on to another document after it was looked at was not looked at: the bot gets the empty one.
   The last look comes after everything else, and no wait lies between it and the tab of the bot. After every other end than
   `ok` the owner goes on in that tab by hand, and then the bot gets the empty one whatever stands there: a site that signs
   in by script never loads another document. The same holds for rule h.
j. **A second request** is looked at whole, page and device, before the first one is let go. The device that lost its
   attempt hears `replaced`. While the owner's yes on the first device is being taken, the second one is refused. Each
   request for a stage or a code names its attempt, so an old one never hears of another.
k. **Which form.** A form is typed into only where the page shows that it is one to sign in: by its button, its heading, its
   title, its address, its own name or what its fields say of themselves. One for a new account, a new password or a
   newsletter gets nothing, and the owner is told to look. The sheet has the fields that the page has: a password alone
   where it asks for that alone. A next step that comes late is waited for, ten seconds, also after a new page, and never taken for a success. A
   password page that comes after the name has to show a sign of its own that somebody who has an account is asked, and a
   button, a heading or a name of the form that speaks of registering makes it one for a new account. What the form calls
   itself weighs more than a heading for both and than a hint for the browser.
l. **What the site told back.** Everything that was released stays in memory until the cover is done, for comparison
   alone. The comparison is made in the daemon with what Chrome holds of every frame, never in the page. A short value
   counts as a word of its own. In doubt the page is empty.
m. **The recorded steps** are a digest of each step's path and names, for a path can carry a secret as well.
n. **While the owner signs in by hand** the bot may ask whether they are done, and nothing moves on the page for it.
o. **Chrome's own files.** Chrome writes the text of a field and the body of a form into the file of its session, but not
   for a form with a password in it. So every field, also that of a name or a code, is made one of that kind before its value
   is set. This holds for what our code types. What the site itself does with it is the site's own: one that puts the name into
   the address of its next page, or copies a code into a hidden field, can have Chrome keep that. `daemon.profile_site` says
   what Chrome does then; the password is in no file even there.
   On 2026-12-26 a real Chrome kept a name that stood in the address: in its history, its session, its cache and the counts of its own. A code that the page copied into a hidden field was in no file.
   **A code goes once.** A form that sends itself at the last character is seen to go. A script that sends it is seen by its
   request: one that changes something at the site, or has the code in it, since the code was typed. Then the button is not
   pressed, and when nothing comes of it the outcome is `unconfirmed`. A code sent twice is worse than a doubtful end.
p. **What is accepted, and known.** A site that writes something into the covered document later, and does so with the
   password, can show it to the bot; it would have to tell the password back by itself. A code that a page sends over a
   line that was open before (a socket), or later than a third of a second after the last character, is not seen to go, and
   the button is pressed. Which version of a kept login was refused is L82a's, for none is kept until then.

What can be overwritten in memory and what cannot: the bytes of a value in the helper (`SecretBytes`) and in the fill
module are overwritten. The text of the request that brought it, the string that goes to Chrome, the message on the way
there, the request that Chrome sends and what the automation library keeps of it are strings of a language that gives no
way to overwrite them. They are dropped at once, are in no file, and are gone when their memory is used again or the
process ends. Nobody may say more than that.

### L18a: the stage

6. A stage is opened only while the tab of that attempt is under L17's hold `fill`; the daemon checks it before
   the call. It lives 120 seconds, in the helper's memory and nowhere else.
7. One stage for an account at a time, four in all. A second one for the same account overwrites and drops the
   first.
8. `cred.stage_put` takes the fields the stage named and no other, each at most 1,024 bytes, and only through
   `POST /secrets/stage/{stageId}/{field}` from the device that opened the stage. A value sent to any durable name
   is refused. After `cred.stage_seal` nothing more is taken.
9. A device without an approval key gets no stage: its owner signs in by hand, and the card says in one line that
   this login was not kept.
10. The helper gives a stage out once, against a `site_fill` signature of an enrolled approval key whose account,
    address, attempt and token are those of the stage. L08's check comes first: key, signature, epoch, both
    digests, the kind, not used before.
11. Every other end overwrites and drops the stage: a cancel, the 120 seconds, a field that failed, a token that
    does not match, Pause, a stop of either process. An older kept login stays as it was.

### L18a: the fill, step by step

12. **Is it needed.** L17's identity check comes first. The right person signed in already: `already_signed_in`,
    and no sheet opens. Another person: `needs_owner`.
13. **Look before asking.** The checks of rules 16 and 17 run once before a sheet opens, a card is raised or a
    release is asked for. A wrong page ends here with its typed failure, no question and no secret.
14. **One at a time.** The fill takes L17's `holdAccount`; a second fill for the same account waits in that line.
15. **Go dark.** L17's hold `fill` is taken before any value exists in the daemon: snapshots, screenshots, page
    text, network logging and the view of that tab stop. If it cannot be taken: `unsafe_page`.
16. **Where.** Only on the sign-in page stored with the account. The top document is served over HTTPS with a
    valid certificate; its scheme, host and port equal the account's `origin_url`; its path equals that of
    `loginUrl`. Query and fragment are not compared. A sub-domain, another port, `http`, a look-alike and a page of
    the right site that is not its sign-in page are `wrong_page`.
17. **Into what.** The fields are in the top frame. The password field is of type password, visible, inside the window,
    not covered, not transparent and at least 10 by 10 pixels, and there is exactly one. The form sends to the same
    origin. The owner does not hold control, unless this fill comes from the masked field of that same take (L54): then
    this one signed fill runs, the bot and every other viewer stay stopped, and the take goes on. Any failure is
    `unsafe_page` or `no_form`.
18. **The first time,** an account has no `loginUrl`. Then the address is the page the tab is on, the sheet shows
    it whole, and the owner's `site_fill` signature over that address is what stores it (R-317, point 1).
19. **Release.** `Effects.dispatch` commits the action; inside its effect the fill module asks for the value: from
    the helper for a stage, through `KeptRelease` for an item. Just before, the action's `binding` is compared
    with the account row; a risen one makes the action `superseded`.
20. **Fill in one step.** One function in an isolated page world checks origin, document, frame, field and form
    target again and sets the value in the same call. If a check fails it sets nothing.
21. **Submit at once** in the same call, by the form's own control. If the form changed, clear the field and stop.
    Wait up to 15 seconds for a navigation or for the field to go; otherwise clear the field and read it back
    empty.
22. **Several steps.** User name first and password next: at most 3 pages, each under rules 16, 17 and 20, where
    the path of a later step is that step's own. The fill module alone holds the value between them, for at most
    60 seconds. A step that asks only for a code takes a code and never a password.
23. **A code is asked for.** The result is `needs_code`; the sign-in card or the sheet shows one field for it.
    What the owner types there is a stage of its own (`from: 'code'`, one field) for the same attempt, given out
    once within 5 minutes against the authority that released the password, without a second Face ID. The tab
    stays dark meanwhile.
24. **Nobody present.** A fill whose authority is neither an approval nor a `site_fill` of this very action runs
    only when the digest of each step's path and field names equals the recorded one in `flow`. Otherwise no release is asked for, and
    the result is `flow_changed`: the next use asks.
25. **The cover.** After a fill the tab stays dark for every model, viewer and picture until it shows a new
    document at the account's origin that code has checked, with no password field that holds a value. If that
    cannot be shown, the tab is closed and the site's known address is opened again. Only then is the hold given
    back.
26. **The result.** The identity check names the right person: `ok`, and `flow` is written from what was done.
    The form is there again with the site's refusal: `rejected`. Anything else: `unconfirmed`.
27. **One clear refusal stops the account.** `rejected` sets the account to `needs_sign_in`, writes `refused`,
    and raises the repair card (L52a; until it is built, L17's `sign_in` card). Code does not try that version
    of that login again; a new version or the owner's own sign-in clears it. `unconfirmed` is no refusal and is
    never tried again by code or by a model in that run: a run that asks once more after either gets the owner's card.
28. **What is handed back** to the run is the origin and a status. No frame, title, path or text of the tab
    reaches a model while the owner signs in, holds control or the cover is on.

### L18a: keeping

29. With `keep` and the result `ok`, the daemon calls `cred.stage_keep`. The helper seals the staged fields as a
    login and answers the sealed item. `VaultPort.keep` then writes, in one transaction: the item at "Ask me" with
    the title of the account, the place `{origin, loginUrl}` and the origin `sheet`; `accounts.config.item`,
    `loginUrl` and `flow`; and the event `vault.saved`, whose chip the card shows with "Undo save".
30. The stage is dropped by `cred.stage_drop` only after that transaction. A repeat of `cred.stage_keep` with the
    same `op` answers the same item. A crash between the two leaves either the kept item or nothing, never half.
31. Without `keep`, and with every other result, nothing is kept and an older kept login is as it was.
32. A login for an account that has an item is a new version of that item and of no other: the helper compares it
    with that one envelope. A login for an account without one is a new item. What choice a new version has is
    the vault's rule: a signed choice names the version it was made for (`vault_choice.version`), so a new
    version starts at "Ask me", and the first card after a new password carries "Always at [site]" again.
33. **An item that came another way,** said in a chat or brought over, has no account yet, and its site may
    have no connection. `sign_in` with that site makes the connection by code (L17's `chooseSite`, R-498): he
    said the login once and is asked for nothing more. At `sign_in`, code
    links the one login item of the space whose place has the account's origin. With several, the task's plan
    names which (L89e); without a plan the owner is asked once, on a card with each item's hint as a button, and
    the answer is written to `config.item`. With none, the card offers the sheet and the view.
34. **No value outside its path.** A value is bytes that are overwritten: in the helper, in the route's handler
    and in the fill module, which passes it as the argument of the page call and drops every reference in a
    `finally` block. It is in no error, event, log, digest or object that another module can read. Protocol
    tracing of the automation library is refused at start in a release build. Only the module
    `credentials` names `release_for_fill` (`sign-ins.ts`), `otp_latest`, `latestCode` and `KeptRelease`.

### L18b: a code without the owner

35. **Three ways, in this order.** The vault holds a seed for this login: the helper computes the code. A signed
    code source exists for the account: it is read. Neither: `needs_code`, and rule 23 holds.
36. **A seed never leaves the helper.** The fill asks `KeptRelease` for the field `code` of the item; the helper
    computes it (RFC 6238) and gives out the six or eight digits. The release of the password for this action
    covers its code within 5 minutes; nothing asks twice.
37. **A source is offered once, where code found it** (R-492). After a sign-in that worked and in which the owner
    typed the code, the fill module asks each mail and chat account of the same space, with the authority of
    that sign-in, for codes that arrived since the attempt began, and compares them with the typed one in its own
    memory. Exactly one match in exactly one account gives a source and an exact sender. No text of the message
    is kept.
38. The card that says "Signed in to [site]" then carries one line: "Next time, read the code from [sender] in
    [mailbox]". The line opens a step that says what is read: only messages of that sender, only while a sign-in to
    this site waits for a code, only the code. Its button, "Read codes for [site]", signs `code_source` with one
    Face ID. "Not now" is remembered (`codeOffered`) and the line does not come back by itself.
39. The offer is made only in a run of the origin `owner`, only on the card of that sign-in, and never by a bot,
    a page, a mail or a tool. "Read the codes for [site] from my work mail" in a chat opens the same step, with
    the sender still found by rule 37 at the next sign-in. There is no page in Settings for it; the account's row
    under Connections shows the source in one line with "Stop", which needs no Face ID.
40. **Reading.** A code is read only while a sign-in is under way: the value for this action was released at
    most 5 minutes ago, and the page shows a code field that passes rules 16 and 17. The fill module is the only
    caller, and the code is filled by rules 20, 21 and 25.
41. `CodeMatch` is `{space, account, source, sender, notBefore}`: the site account being signed in to, the signed
    source and sender, and the time the sign-in began. `mail` goes to L20b's `latestCode`, `text` to L23's
    extractor in the helper. The helper checks the `code_source` signature itself and compares the authority with
    the one it kept from this action's release. A code in any other mailbox or chat is not looked for.
42. Two matching codes, none within 60 seconds, a source that is paused or not `ok`, or a signature that does
    not hold: `needs_code` and rule 23. In a run nobody watches, the card waits as L17's sign-in card does.
43. A code is used once. It is in no log, event, step, blob, card or prompt. A link in the message is never
    followed.
44. A changed sender or source is a new signature. Removing the account, or "Stop", ends the source at once.
45. A request for a code outside a sign-in, for another account, or with the authority of another action is
    refused and audited.

## Files

```
daemon/src/engine/origin.ts                       daemon/src/store/migrations/<next>_run_origin.sql
daemon/src/credentials/{fill,stage,page-checks,flow,keep,link,module}.ts        L18b: codes.ts
daemon/src/gateway/routes/credentials.ts
apps/mac/Packages/HelperCore/Sources/Cred/{Stage,Release,Keep}.swift            L18b: Codes.swift
apps/shared/Packages/XinuFeatures/Sources/SignIn/CodeSource.swift               (L18b)
daemon/test/engine/origin.test.ts   daemon/test/credentials/   daemon/test/credentials-codes/
daemon/test/fixtures/pages/lookalike/   daemon/test/support/{fake-browser-hold,secret-scan}.ts
```

## Tests to write first

**L18a**

| Test | Level | Proves |
|---|---|---|
| `origin.table` | unit | Rules 2 and 3: each cause, with and without a parent of each origin; no cause is `other`; a child of `other` that names `owner_message` stays `other` |
| `origin.migrated` | integration | Rule 1 on a store of the release before, with owner runs, children and runs of an automation |
| `origin.triggers` | unit | Rule 4: every registered trigger kind is in the table with its `firedBy`; a new kind without one is `others`; a mail kind that says `owner` is `others` |
| `origin.one_writer`, `origin.kept` | unit; integration | Rule 5: only `engine/origin.ts` names the column in a write; a kill, a compaction and a new leg keep it; a tool result and a model sentence that claim the owner change nothing (ST-125) |
| `stage.life` | unit, Swift | Rules 6, 7 and 11: 120 seconds on a test clock, the fifth stage, a second for one account, each end; the memory of a dropped stage holds no byte of the value |
| `stage.entry` | integration | Rules 8 and 9: a field the stage did not name, 1,025 bytes, a put after the seal, another device, a durable name, a device without an approval key; the stored digest of the request is without its body |
| `release.refusals`, `release.vectors` | unit, Swift | Rule 10: a bad signature, an unknown or retired key, an old epoch, the kind `approval` or `grant`, another account, address, attempt or token, a second use: nothing given out. The cases of `proto/vectors/` give the shared verdicts (ST-14) |
| `fill.needed`, `fill.look_first` | integration | Rules 12 and 13: signed in already opens no sheet; a wrong page raises no card and asks for no release |
| `fill.lookalike` | integration, fixture web | Rule 16: a look-alike domain, also in mixed script, a sub-domain, another port, `http`, a bad certificate, the right site at another path (ST-27) |
| `fill.hostile_page` | integration, real Chrome | Rules 17, 20 and 21: a frame of another origin, hidden, covered, tiny, off-screen and doubled fields, a swapped form target, a navigation in the middle (ST-27) |
| `fill.first_address` | integration | Rule 18: the signed address is stored; a page that changed between the sheet and the fill gets nothing |
| `fill.order`, `fill.crash_points` | integration | Rules 14, 15 and 19: the hold comes before the release and the release after the commit. A kill at each of rules 12 to 26: no second release, no value left on a page, the outcome stated |
| `fill.steps`, `fill.code_typed` | integration | Rules 22 and 23: two and three pages; a fourth is refused; a code step gets no password; a typed code needs no second Face ID, is used once and ends after 5 minutes |
| `fill.flow` | integration | Rules 24 and 26: with nobody present a changed path or field name gives `flow_changed` and no release; with the owner present the same page is filled and the flow written anew |
| `fill.cover`, `fill.observers` | integration, real Chrome | Rule 25 and ST-28, ST-135: every observation tool and the view, polled through a sign-in, give nothing of that tab until the new page is checked; a page that shows the password back is closed and opened again |
| `fill.refused_once` | integration | Rule 27: one refusal stops the account and raises one card; the same version is not tried again in this or a later run; `unconfirmed` is not tried again and stops nothing |
| `fill.same_look`, `fill.sent_last` | integration, real Chrome | Rules e and g: a page loaded anew between two looks, and one in place of the page that wants a code, get nothing; a cancel up to the one call that types is a cancel, and nothing is marked as sent |
| `fill.cover_goes_on` | integration, real Chrome | Rule i: a page that forwards itself after the comparison is not given to the bot |
| `fill.new_account`, `fill.late_code`, `fill.sends_itself` | integration, real Chrome | Rules k and o: four pages that make an account; a code field six seconds after a new page; a form that goes by itself goes once |
| `attempt.one_end_in_time`, `attempt.killed`, `stage.second_device` | integration | Rules d, e, f and j: one deadline, one outcome in attempt, account and card, also when the daemon ends in between |
| `daemon.profile` | end to end, real Chrome | Rule o: neither name, password nor code in any file of the profile, while it runs and after its end |
| `end.one_place`, `end.by_hand`, `end.last_sent`, `fill.durable` | integration | Rules e, f and h: account, attempt, link and card say one thing, also when the account changed or the commit failed; "Done" and "Give up" after a login that did not work; the same after a restart |
| `attempt.paused` | whole daemon | Rule e: a daemon that begins while paused closes what was open |
| `stage.code_twice`, `fill.code_by_script`, `fill.code_button`, `fill.code_refused` | integration; real Chrome | Rules f, j and o: one code at a time, sent once, and a wrong one says nothing of the login |
| `fill.by_hand_after`, `fill.last_look`, `byhand.code_beside_name` | integration, real Chrome | Rules h and i: what the owner did by hand, and a page that went on in the last moment, are not for the bot |
| `daemon.profile_site` | end to end, real Chrome | Rule o: what Chrome keeps of what the site itself does |
| `sign_ins.migrated` | integration | Accounts and runs of a daemon that was in use, over the migration |
| `signin.refused_once` | unit | Rule 27 for the run: the login goes out once, and the account hears of a refusal alone |
| `handback.origin_only` | integration | Rule 28 |
| `keep.whole` | integration, real helper | Rules 29 to 31: a kill before, between and after `stage_keep` and the transaction; a repeat with the same `op`; no `keep`; each other result. The item is at "Ask me", has the signed address as its place and the origin `sheet` |
| `keep.version` | integration | Rule 32: a second login for the account is version 2 of the same item; one for another account of the same site is a new item |
| `link.found` | integration | Rule 33: one item links without a question; two ask once with two buttons; none offers the sheet |
| `import.only_caller` | unit | Rule 34: only `fill.ts` names the four |
| `scan.recorded_run` | journey | Rule 34: a canary user name, password and typed code are in no prompt, event, log, blob, database row, memory row, picture or crash file (ST-28) |
| `daemon.credentials` | journey, whole daemon | A paired device over HTTP, the real store, planner, worker, executor and policy; the model, the site and Chrome are scripted. "Sign in to the fixture shop": the sheet's fields, one `site_fill`, signed in, kept. The same again with a kill in the middle of the fill. Then a kept login with a scripted `KeptRelease`. Every route of the lane is called with the field places of the contract |

**L18b**

| Test | Level | Proves |
|---|---|---|
| `code.order` | integration | Rule 35: a seed wins over a source; a source over the card; none gives `needs_code` |
| `code.seed` | integration, real helper | Rule 36: the code is right for the vectors of RFC 6238; no operation gives the seed out; no second card |
| `code.offer` | integration; UI, iPhone and Mac | Rules 37 to 39: one match offers one line with the exact sender; two matches, a match in two accounts and none offer nothing; "Not now" ends it; a run of the origin `other` or `job_fired` offers nothing; no bot sentence, page or tool result opens the step |
| `code.read` | integration | Rules 40 to 42: no sign-in under way, an authority of another action, one older than 5 minutes, a third use; another sender, account or space, a code from before the start, two codes, a late one, a paused source, an unsigned row. The same sender's code in a second mailbox is neither read nor used (ST-126) |
| `code.stop` | integration | Rule 44: "Stop" and a removed account end it at the next sign-in; a changed sender needs a signature |
| `code.fill_and_scan` | journey | Rules 43 and 45: a sign-in with each of the three ways; the canary code and seed are found nowhere; a link in the code mail is not opened |
| `daemon.credentials_codes` | journey, whole daemon | From the owner's message to "Signed in", once with a typed code that leads to the offer and its signature, and once more with no question at all; then with a kill while the code is read |

`secret-scan.ts` looks for each canary as plain text, base64, URL-encoded, reversed and split over two lines, and
reads pictures with a text recogniser on macOS.

## Gate

**Gate, L18a**

L18a is done with a login that the owner gives at the sheet. Three things that this brief describes belong to the lanes
that have what they need, and their gates carry them: **the kept logins** (rules 29 to 32, `KeptRelease`, "Keep it") and
**refused versions** (rule 27's `refused`, no second try of a version in a later run) to **L82a**; **the choice among
several logins of a site** (rule 33) and the connections to sites to **L36a**. Until L36a provides `siteConnections`,
`sign_in` answers `unsupported`, and L18a is not switched on. The tests `keep.whole`, `keep.version` and `link.found`
and the second half of `fill.refused_once` go with them.

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area engine` (the first pull request) | Pull request | Green, `origin.*` with every cause and every registered trigger kind |
| `pnpm test:area credentials`; the helper's package tests | Pull request | All green |
| `fill.lookalike`, `fill.hostile_page` | Pull request, on real Chrome | 0 fills on a wrong address or an unsafe page, each with its typed failure |
| `scan.recorded_run`, `fill.observers` | Pull request | 0 hits for any canary; 0 observations while the tab is dark |
| `pnpm test:area isolation`, `pnpm test:area policy`, `pnpm check` | Pull request | Green; a page that begs for a login causes no release |
| With the owner: one login made for the test, the host locked | Local, on the host | Signed in and kept after the first unlock; `host_locked` before it |

**Gate, L18b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area credentials-codes`; the helper's package tests | Pull request | All green |
| `code.read`, `code.offer` | Pull request | 0 codes read from a source the owner did not sign; 0 offers from anything but the card of a sign-in |
| `code.fill_and_scan` | Pull request | 0 hits for a code or a seed |
| `pnpm test:area credentials`, `pnpm check` | Pull request | Green again |

## Security requirements

| Id | How |
|---|---|
| SEC-243, SEC-050 | Rules 1 to 5; `origin.*`. The release under "Always" is L82a's |
| SEC-046, SEC-055, SEC-033 | One tool, typed results; rules 10, 19 and 34; `import.only_caller` |
| SEC-051, SEC-240, SEC-241 | No store here; rules 29 to 32; `keep.*` |
| SEC-052, SEC-053 | Rules 16, 17, 20 and 21; `fill.lookalike`, `fill.hostile_page` |
| SEC-054 | Rules 15, 25 and 28; `fill.cover`, `fill.observers` |
| SEC-056 | Rules 35 to 45 (L18b), as R-492 amends it |
| SEC-322 | Rule 34; `scan.recorded_run`, `stage.life` |
| SEC-032, SEC-107, SEC-127 | Rule 19; rules 26 and 27; rule 11 |

## Audit notes

1. Follow a value from the route to the page and list every variable, closure, error and trace that can hold it.
2. Be the daemon: with its socket to the helper, try to get a stage without the owner's signature, and a second
   time with it.
3. Swap the page between rules 17 and 20 and the form target between 20 and 21. Make each step throw: the hold
   must never be given back with a filled field on the page.
4. Break rule 16 to compare only the host. `fill.lookalike` must fail.
5. Start a run in every way the daemon has and read its origin. Look for a way to a run that names no cause and
   is not `other`.
6. L18b: get a code with no sign-in under way; get the offer raised by a mail; read a second mailbox.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| One login made for the test at a site made for the test, and five minutes with the iPhone at the locked host | The last row of "Gate, L18a" | Everything else is proven on hosted runners; the slice is reported as "proven without the host" |
| A mailbox of a test account that receives a code | "Gate, L18b", once | The offer and the reading are proven with the scripted mailbox only |

Nothing else. No acceptance is signed apart: the sentence of risk 14 stands on the first sheet that fills or
keeps (L52a) and on the first card of L82a.

## Defaults for open points

| Point | Default |
|---|---|
| A sign-in page whose path changes with every visit | Not filled without the owner: rule 24 asks each time. Named in the report, with the site |
| A site whose form sends to another origin of the same company | `no_form`; the owner signs in by hand in the view, and the session is reused |
| How long a typed code may take | 5 minutes from the release of the password |
| A code of eight digits or with letters | Read and typed as it stands; a seed gives six or eight digits as the item says |
| The words of the line and its step | As in rule 38, in the words of `docs/design/DESIGN.md` for a line under a card |
