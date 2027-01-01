# L82. Using an item without showing it

| | |
|---|---|
| Phase | 4 |
| Size | L82a: L. L82b: M |
| Needs | L82a: L81a, L17, L18a, L06. L82b: L82a, L18b, L07, L20a, L50 |
| Unblocks | L82a: L82b, L83, L89e. L82b: L84 |
| Branch | `lane/L82a-vault-release`, `lane/L82b-vault-sinks` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot uses what the vault holds, and no model sees a value. "Ask me" is one card and one Face ID for each use and
cannot be walked round; "Always" works without a question in every run that comes from the owner, at the item's own
places, and stops at once when the owner takes it back. Every use is in a log the owner reads.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L82a, the release, the card, a page, the log; scrubbing | 4 | L81a, L17, L18a, L06 | 1 to 26, 33 to 38 | all but those of L82b | first table | "Gate, L82a" |
| L82b, a service, a command, a person, a file | 4 | L82a, L18b, L07, L20a, L50 | 27 to 32 | `daemon/src/vault/sinks/` | second table | "Gate, L82b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-316 to R-322, R-327; R-194, R-195; R-016, R-020 (steps 4 and 6), R-261, R-264, R-265
- `04-security.md` SEC-033, SEC-046, SEC-052 to SEC-055, SEC-102, SEC-292, SEC-303, SEC-320 to SEC-331; ST-207 to
  ST-214; risks 14 and 30
- `07-contracts.md` section 7 (`ActionContent`, `SignedAuthority`), section 8 ("Signed operations"), section 13.12,
  section 13.16
- `08-rulings.md` R-490, R-491: this lane gives out everything that is kept; `runs.origin` is written by the
  engine's one function, which L18a builds first
- "Interfaces" of L18 (`fill`, `registerKeptRelease`, `Released`, `VaultPort.keep`, `originOf`), L17 (`sign_in`, the
  snapshot), L06 (`registerSubjectRule`, `registerHelperGated`, the floor list), L08 (`AuthorityVerifying`), L81
  (`ChoiceControl`, `VaultKeys`), L50 (the file worker), L20a (the frozen message)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| The vault holds items as envelopes that only the helper opens, and the daemon has no operation that gives a value out | `daemon/src/vault/`, `vault.seal`, `vault.settle`, `vault.put_back`, `vault.forget` in `proto/schema/helper.json` | Every way out is new with this lane: `vault.offer`, `vault.release`, `vault.run_end` and `vault.scrub` (L82a). None exists to be worked round |
| Every risk that a tool's facts state is a floor at once, whatever the mode and the grants; `credential_release` is one of the built risks, and `registerHelperGated` marks what the helper checks again | `daemon/src/policy/floor.ts`, `types.ts`, `registries.ts` | The facts of `vault use` state `credential_release` for "Ask me", for a new place and for a bot that is not named, and do not state it where the owner's signed choice covers this place and this bot: that is how rule 4 passes without a card. The helper decides again by rule 1, and its answer wins over what the daemon stated |
| `runs.origin` is written by the engine for every run | `daemon/src/engine/types.ts` (R-491) | Rule 9 is right as it stands |
| A hard block refuses any action that names a secret field | `daemon/src/policy/hard-blocks.ts` | For `vault use` alone, `target.field` is left out of that test when it is one of the field names in `KINDS`. All else in that action, and every other tool, is judged as today: typing into a password field stays refused |
| The card kind `approval` is built, and an approval is answered with a signature of the device | `proto/schema/cards.json`, `daemon/src/policy/routes.ts` | Rule 14 uses it. No card kind is added |
| The redactor runs on every tool result before the store | `daemon/src/redact/` | Rule 33 puts `vault.scrub` before it, for a run that used an item, and changes nothing for other runs |
| The vault's keys and screens (L81a), the browser and its fill (L17, L18a) and the sinks' lanes (L18b, L20a, L50) are not merged | | L82a opens after L81a, L17 and L18a; L82b after L18b, L20a and L50. Each reads their code then |

The brief is right as it stands in every rule. It gains only the two tests through the whole daemon.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| One login made for the test at a site he picks, and his Face ID at the gate's row | Gate of L82a | The gate is run against L16's fixture web alone, and says so |
| Nothing else. Whether a bot may use a thing is asked on the card at the moment of the first use, never before | | |

## In scope

- **L82a.** The tool `vault` with `find` and `use` for a page; `vault.release` in the helper with every check of R-316
  and R-317; the approval card and sheet, with one button that names the act and a line that names what "Always"
  covers; `runs.origin` read here; the job's `items[]`; the use log; the notice after a burst; `vault.scrub` and
  pictures after a use; the tests of every way round "Ask me".
- **L82b.** The other places of R-318; a file a value was written into.

## Out of scope

| Do not add | Owner |
|---|---|
| How a value is typed into a page, the stage of one fill, the recorded flow, the cover of a tab; the sign-in card | L18a, L52, L54 |
| Writing where a run comes from | The engine's `originOf`, built by L18a (R-491) |
| A code that is read from a mailbox or a chat | L18b |
| Paying with a card | L83 |
| A release that answers with a value to the agent loop, a tool that tests or compares a value | nobody (SEC-046) |
| A count that refuses a release | nobody (R-316 point 6) |

## Interfaces

**Tool `vault`** (every bot): `find(query?)` answers ids, titles, kinds, sites, hints and the choice of the items this
bot may use in this space; `use(item, field, to)` with `to` one of `{page: ref}`, `{request: name}`, `{command:
'stdin' | {pipe: name} | {env: name}}`, `{message: draft}`, `{file: job, field}`; `show(item)` raises L81's card.
Results: `ok`, or `never`, `denied`, `expired`, `wrong_place`, `new_place`, `not_for_this_bot`, `no_such_field`,
`host_locked`, `unconfirmed`. A result carries a fixed sentence and no page text, user name or value.

**The action.** `ActionContent` has tool `vault`, operation `use`, the bot, the space, `target` `{item, version,
field, place}` and, as payload, the canonical JSON of the place and of the fields named. Its `Subject` is `{kind:
'item', item}`; `registerHelperGated('vault', 'use', null)`. `sign_in(account)` builds the same action for the
account's item.

| Helper operation | Request | Result |
|---|---|---|
| `vault.release` | `content`, `payload`, and one of: `authority` (an approval, with the item's key wrapped for this action's one-time key), or `origin` and `job?` for "Always" | The field, once, to the module that asked, or a typed refusal |
| `vault.offer` | item, action digest | A one-time public key for that action, good for 5 minutes |
| `vault.scrub` (L82a) | run, text or picture | The text with each value of that run replaced; for a picture, yes or no |
| `vault.run_end` | run | Drops what it held for scrubbing |

**The card** is the `approval` card with the body of 13.16, worded as R-326 says: a heading that names the act ("Sign
in to First Example Bank?"); the place as the fact that matters, the domain in bold at body size or larger, with no
"https://" and no path unless the path tells two places apart; then the item by title and hint, the bot, and the
reason as code knows it (the owner's words that started the run, or what started it). The sheet has one button,
which names the act ("Sign in once"; "Allow once" where no verb fits), under it a line that names what "Always" would
cover, "Always at bank.example", and then "Not now". Who it is for stands on the step the line opens.

## Behaviour

### L82a: what the helper checks at every release
1. The item's choice with its signature: without a valid `vault_choice` the choice is "Ask me".
   **A stand-in is filled by the item's id alone,** as the range of the stored block or the action names it. Its words
   (`[vault: Netflix]`) are text that anybody can write; they fill nothing. **What the envelope binds** is the
   installation, the item, its version, space, kind and field names. Title, hint and places are rows of the daemon's
   database and bound by nothing, and a row of an older version is a valid envelope too: so the places, the bots and the
   version that a release goes by come from the owner's signed `vault_choice` or approval, never from the row.
2. **Never:** refused. No operation releases a "Never" item to anything but the owner's own device.
3. **Ask me:** an approval signed by an enrolled approval key over this action's digest, at most 5 minutes old, not
   used before, with the item's key wrapped for the one-time key `vault.offer` gave for this digest. The helper has
   no other way to open the item.
4. **Always:** the signed choice names this place and this bot; the daemon states the run's origin; `owner` passes;
   `job_fired` passes when the job's `items[]`, as the owner signed or set it, names the item; `other` is refused
   with `ask`, and the daemon raises the card.
5. The place of the action equals a place of the item, by R-317's own comparison, made by the helper on the content
   it hashes. A new place is `new_place`: the daemon raises the card, where the line under the button names
   the new place.
6. The bot and the bot at the root of the run are both named on the item (R-321).
7. Each release is counted in the helper's own store, so a crash loses none. The eleventh within an hour gives one
   notice, at most one a day for an item; nothing is refused.
8. A release goes to the module that asked and to no other caller: the fill of L18, or one sink of L82b. For a
   page this lane registers `KeptRelease` with L18a's fill (R-490): the helper's answer is handed over as bytes
   that the fill overwrites, and no other code of the daemon holds it.
   **A code from a seed.** Where a login's item holds a seed, the field `code` is one the helper computes (RFC
   6238) and gives out as digits; no operation gives the seed out. A release of the password for an action covers
   the code of the same action within 5 minutes.

### L82a: how a run gets there
9. `runs.origin` is read as the engine wrote it (R-491). This lane adds no writer of it. A run row without the
   fact cannot exist; a value this lane does not know is treated as `other`.
10. In a run from a `cli` device every use asks, whatever the choice (R-264), and the card goes to a device that can
    approve.
11. A use in a run that holds outside content is judged like any other effect (R-020): the choice decides whether
    it asks, the place decides where it may go, and R-261 limits what else is typed.
12. `find` lists only items of the run's space that name this bot. It never says that an item of another space or
    bot exists.
13. A bot does not ask the owner whether a login exists: where `find` has an item for the site a page belongs to, the
    bot uses it (R-311 point 5). The same when the owner asks where a thing is: `find` first, then memory.

### L82a: the card
14. The sheet's button signs the approval and opens the item's key for this action under the same Face ID.
15. The line reads "Always at" and the place's domain. It opens a step of the same sheet that names the act, the bot,
    the place and any limit. The step's button signs `vault_choice` with exactly that place and that bot and then
    releases; the control of L81 opens only when the owner wants to change more.
16. In a run of the origin `job_fired` the card offers "Always in this job", by the job's name, which adds the item
    to the job's `items[]` under the owner's signature.
17. **A look-alike** of a stored place or of the directory's entry gets a warning in place of the sheet: the title "This
    is not Netflix", the address large, in ASCII and on one line, the stored place under it. It holds no way to sign.
    Its main pill is "Not now"; under it one grey line, "Go on, the site is right", shows the whole address and leads back
    to the ordinary sheet for this once. The use log records that the warning was passed. No "Always" is offered, there
    or on the sheet (R-317).
18. An unanswered card ends after 5 minutes as `expired`; an unattended run waits in the inbox for that time.
19. The first card ever shows the sentence of risk 14, once.

### L82a: taking back, and the log
20. A choice moved away from "Always" holds at the helper before the daemon answers the device. A release already
    asked for and not yet given is refused; one already given is finished as an action and logged.
21. A removed bot or place holds the same way.
22. Every release, refusal and expiry is a row of `vault_uses`: item, version, time, bot, run, origin, place, under
    what, outcome. The item's page shows the count and the last one, and the list behind it.
23. The log holds no value and no page text. It is kept as long as the item, and a purge of the item removes it.
24. A use is also an audit row by id and digest (SEC-117).

### L82a: a page
25. A page's field is filled by L18's fill and under its rules: the stored place, the top document, a visible
    field, the recorded flow where nobody is present, and the cover of the tab afterwards. This lane hands it the
    release and nothing else. `sign_in(account)` finds the account's item in `accounts.config.item` (L18a, rule
    33) and builds this lane's action for it. Where the fill answers `flow_changed`, the same use asks, with the
    card of rule 14, and the flow is written anew by the fill the owner approved.
26. A field that is no sign-in (a passport number in a form, an address) is filled the same way at the item's
    place; an errand's record names the item as the source of that line (R-175).

### L82b: other places
27. **A service.** A request names an item where a header or a field goes; the proxy asks for the release and sets
    it on a request to the item's place, over HTTPS, without following a redirect to another origin.
28. **A command.** Standard input or a named pipe. An environment value only inside the command sandbox, only for a
    command of the item's place, and only if E15's Q8 said that no other account reads it. Never an argument.
29. **A person.** A draft holds the item's stand-in; the frozen message holds the stand-in and a signed insert, and
    `bytesOf` of L13b fills it at the moment of sending, after the card (R-318). The card's value is opened by the
    device itself; the daemon sends it none.
30. A message that carries a value is sent as it was approved (SEC-168), is stored with the stand-in, and its
    recipient is a place: someone new asks, and "Always for Kim" adds that one handle.
31. **A file.** The helper's file worker writes the value into the field of a PDF, a document or a workbook. The
    result is a sealed item of the kind `note` with the file in it, and the thread shows its chip. As built (R-728): code
    of the document work writes it, the owner reads each place before, and the original stays as it is.
32. A sealed file is given to no model, indexed by nothing, and attached to a send only under a card that names it.

### L82a: after a use
33. From the first release of a run until its whole work is over, with the tasks that it began and the runs that tell
    of them, every tool result, page text and downloaded text of that work goes through
    `vault.scrub` before the redactor and before the store. When the helper does not answer, the result is not
    given on; the bot is told that it was held back.
34. The helper matches each value as it is, without its spaces and dashes, in the usual groupings of its kind and
    URL-encoded.
35. A picture of a tab on which a value was put goes to `vault.scrub` first; with a value in it, it is given to no
    model and not stored, and the tool result says that the page shows a secret.
36. A download in such a run is scrubbed as text where it is text; another kind is quarantined as data and named.
37. `vault.run_end` is called when no run of the work is at work or waits, or the owner stops it, and again until the
    helper has heard it; the helper also drops a work's values after a day without a new one.
38. The scrub adds at most 50 ms to a tool result at the 95th percentile on the host; a run that used no item never
    calls it.

## Files

```
daemon/src/vault/{tool,release,origin,uses,card}.ts            daemon/test/vault-use/
daemon/src/vault/sinks/{request,command,message,file}.ts (L82b)        daemon/src/vault/scrub.ts (L82a)
apps/mac/Packages/HelperCore/Sources/Vault/{Release,Places,Count}.swift      HelperCore/Vault/Scrub.swift (L82a)
apps/shared/Packages/XinuFeatures/Sources/Vault/UseCard.swift
```

## Tests to write first

**L82a**

| Test | Level | Proves |
|---|---|---|
| `ask.every_way_round` (ST-207) | integration, real helper | For an item on "Ask me", each of these gets no value: a release with no authority; with a grant; with an approval of another item, another place, another action, another device, a retired key, an earlier epoch; a used approval; one older than 5 minutes; a claim of origin `owner`; a job that names the item; a child run; another bot's run; a system's step; a `cli` run; text in a page, a mail and a tool result that says the owner allowed it; a changed row in the database; a second call to `vault.offer`; a daemon that sends the content of one action and the payload of another |
| `ask.no_host_way` (ST-208) | integration, real helper | With everything the host holds (database, helper's Keychain items of a test build, the envelope), a test tool cannot open an item on "Ask me"; it opens only with the wrap the device makes |
| `always.origin` | integration | `owner` releases; a child of it releases; `other` asks; `job_fired` releases only for `items[]`; a message that fired a job cannot add an item; a value of the fact that this lane does not know asks |
| `page.kept_release` | integration, with L18a's fill | Rules 8 and 25: a kept login reaches the page only through `KeptRelease`; `flow_changed` asks once and the next use under "Always" does not; the field `code` of an item with a seed is right for the vectors of RFC 6238 and no operation answers with the seed |
| `use.not_blocked` | integration, the real judge and dispatch | A kept login goes through under "Ask me" and under "Always"; typing into a password field by any other tool is refused |
| `always.taken_back` (ST-209) | integration | Taken back between two uses of one run: the second asks. Taken back while a release is asked for: refused. A bot removed, a place removed: the same. After it the helper holds no wrap and the item has a new key |
| `always.unsigned` | integration | A row that says "always" without a valid signature, or with a signature for another item or version, is "Ask me" |
| `never.nothing` | integration | No operation of the helper gives a "Never" item to the daemon; the device still shows it |
| `place.exact` (ST-210) | integration, with L16's fixture web | 40 look-alikes of four sites (another sub-domain, port, scheme, look-alike letters, a trailing dot, a frame): no release; the card says "This is not ..." for those within two characters |
| `place.new_asks` | integration | An item on "Always" at one site asks at another, and the line that names the new site adds exactly that origin |
| `card.words` | UI | The heading names the act; the domain is bold and has no scheme; the line under the button names the place and its step the bot; a look-alike's warning has no way to sign, "Not now" as its pill and "Go on, the site is right" as a grey line that shows the whole address and opens the sheet without "Always"; passing it is logged |
| `bots.both` | integration | A bot not named, and a named bot under a root bot not named: `not_for_this_bot` |
| `burst.notice` | integration | 11 releases in an hour: one notice, none refused; 40 more: no second notice that day |
| `log.rows` | integration | Each outcome writes one row with no value; a purge removes them |
| `scan.recorded_run` | journey | A canary used on a page: 0 hits in prompts, events, logs, blobs, the database, pictures and crash text |
| `scrub.after_use` (ST-212) | integration | A page, a tool result, a download and a picture that show the value back, in six spellings: none reaches a model or a store |
| `scrub.cost` | bench | Rule 38 |
| `daemon.vault_use` | whole daemon | The daemon as `modules.ts` starts it, with the real helper of a test build, L16's fixture web and the fake provider: a bot is asked to sign in at a site whose login is kept; one card comes, one signature releases, and the page is signed in; "Always at" that site is signed and the next run fills with no card; the same item at a second site asks; the choice is taken back in the middle of a run and the next use asks; the provider saw no value in any request |

**L82b**

| Test | Level | Proves |
|---|---|---|
| `sink.request` | integration, real proxy | The value is on the request to the place and on no other; a redirect elsewhere carries none; the model's request and the stored step hold the stand-in |
| `sink.command` | integration | The value is read from standard input; `ps` from the test's second account shows none; an argument is refused |
| `sink.message` (ST-211) | integration | The sent bytes hold the value, the stored message and every model request the stand-in; a new recipient asks; the daemon is sent no opened value for the card |
| `sink.file` | integration | The written file is a sealed item; no model request holds its text; attaching it asks |
| `canary.everywhere` | journey | L80's test with every way out of this lane |
| `daemon.vault_sinks` | whole daemon | The daemon as `modules.ts` starts it, with the real helper of a test build: one item goes into a request of the fake service, into a command's standard input, into a message of the fake mail service after its card, and into the field of a file; each place received the value, every stored row and every request to the provider holds the stand-in, and a page that shows the value back is scrubbed before it is stored |

## Gate

**Gate, L82a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area vault-use`; the helper's package tests on a signed build | Local and pull request | All green, `ask.every_way_round` with every case |
| `scan.recorded_run`, `scrub.after_use` | Pull request | 0 hits |
| `scrub.cost` on the host | Local | Under 50 ms at the 95th percentile |
| With the owner, a login made for the test: "Allow once"; "Always at" its site; a second site; taken back during a run | Local | One card and one Face ID for each of the first three; none after "Always" at the same site; the fourth asks again within the same run |
| `pnpm check` | Pull request | Green |

**Gate, L82b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area vault-use` | Pull request | All green |
| `canary.everywhere` | Pull request | 0 hits |

## Security requirements

| Id | How |
|---|---|
| SEC-324 | Rules 1 to 8, 14 to 21; `ask.*`, `always.*`, `never.nothing`. |
| SEC-327 | Rules 5, 17; `place.*`. |
| SEC-328 | Rules 6, 12, 22 to 24; `bots.both`, `log.rows`. |
| SEC-330 | Rules 27 to 32; `sink.*`. |
| SEC-331 | Rules 33 to 38; `scrub.*`. |
| SEC-046 | No result of `vault` holds a value; `scan.recorded_run`. |
| SEC-292 | Rule 10. |

## Audit notes

1. Take the list of `ask.every_way_round` and add three ways it does not have.
2. Be the daemon: with its socket to the helper and its database, try to get an "Ask me" value.
3. Take "Always" back at every point of a fill, and look at what the page got.
4. Send a value to a person and look for it in the store, the index, the session and the provider's requests.
5. Make a page show the value back in a spelling rule 34 does not list.

## Defaults for open points

| Point | Default |
|---|---|
| A place for an API key that the owner gave no address for | The first use asks and binds the origin; the header's name comes from the connector or the tool call and is shown on the card |
| How long an approval is good | 5 minutes, one use |
| A field that code cannot find on the page | `no_such_field`; the bot may ask the owner to type it in the view |
