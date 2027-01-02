# L84. More ways into the vault, and a bot that may read

| | |
|---|---|
| Phase | 5 |
| Size | L84a: M. L84b: M |
| Needs | L84a: L80b, L81a, L25a, L25c. L84b: L84a, L82b, L20a, L52 |
| Unblocks | nothing |
| Branch | `lane/L84a-scan-share-import`, `lane/L84b-keep-and-read` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**As built:** R-705 and R-728 say how, and win over the rules below where they differ: rules 1, 3 and 5 (who reads a file),
7 (the extension seals the thing and reads nothing in it), 9 (one item a request), 22 and 28 (the choice of who may read
stands on the card and not in a switch of its own).

## Goal

A card held to the camera, a picture or a file dropped into chat, a thing shared from another app and the export of
another password manager all end in the vault with nothing left lying about. A secret that somebody else sent can be
kept with one tap. For one item at a time the owner can let a bot read the text.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L84a, camera, pictures and files, share sheet, import | 5 | L80b, L81a, L25a, L25c | 1 to 17 | all but those of L84b | first table | "Gate, L84a" |
| L84b, "Keep" for a received secret, reading, expiry | 5 | L84a, L82b, L20a, L52 | 18 to 28 | `daemon/src/vault/{received,read,expiry}.ts` | second table | "Gate, L84b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-311, R-315, R-319, R-320; R-194 (no file of Apple Passwords), R-191, R-262, R-266, R-304
- `04-security.md` SEC-056, SEC-111, SEC-296, SEC-322, SEC-329, SEC-334; ST-215, ST-216
- `07-contracts.md` section 13.16
- "Interfaces" of L80 (`Intake`, `vault.seal`), L81 (`POST /secrets/vault`, `VaultKeys`), L25 (the share extension,
  attachments), L48 (how a picture is described), L20a (masking in mail), L52 (`BringOver`)
- `spike-results/E15.md` (Q9)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| There is one recogniser, `recognise(text)`, and it is the daemon's. No package of the apps and no part of the helper holds a second one | `daemon/src/vault/recognise.ts`, `kinds.ts`, `cues.ts` | Nothing is sorted into fields on the phone or in the helper. The scan, the share sheet and an attachment send text to the host, which sorts it (rules 1, 3 and 7, R-522) |
| `Intake.take({ blocks, space, thread, op })` takes what it finds out of the text blocks of a message and seals it in one transaction with the message. An attachment block passes with its name only | `daemon/src/vault/intake.ts`, `daemon/src/gateway/accept.ts` | Rule 3 adds the step before the blob store: the text of the file is read and given to the same `take`. No second path seals |
| The helper seals, puts back, forgets and settles: `vault.seal`, `vault.put_back`, `vault.forget`, `vault.settle`. No method of it reads the text of a picture | `proto/schema/helper.json` | L84a adds one method, `vault.file_text` (07 section 13.25). It answers text and keeps nothing |
| "Put back" is a built route, signed by the device: `POST /vault/items/{id}/put-back` | `proto/schema/routes.json` | Rule 6 calls it and builds no other |
| `POST /secrets/{name}` is built; the name `vault` is answered by L81a | `proto/schema/routes.json` | Every way in of this lane ends there (SEC-329). The field `sort` is new with L84a |
| The redactor knows a sign-in code as `one_time_code` and masks it for store, provider and log | `daemon/src/redact/` | "Keep" is never offered on one (R-310); rule 21 for links stands beside it |
| A tool says what it cannot do yet in a typed way (`Unsupported`, `needs_you`) | `daemon/src/tools/types.ts` | Rule 28: `vault read` on an item whose switch is off answers so, and one card opens the switch |
| A file that is picked, taken, scanned, pasted or dropped in a talk comes in at one place, `ComposerState.take(_:as:)`. It holds the bytes in memory, before a copy is made or stored. The state belongs to the talk, so no screen need be there | `apps/shared/Packages/XinuFeatures/Sources/Attachments/Attaching.swift` | A check of cards and passwords on the device, before Send, stands there. What it has to say to the owner goes into the same state, as `leftOut` does |
| The apps' vault screens (L81a), the fill and its use log (L82), mail (L20a) and the phone's share extension (L25) are not merged | | L84a and L84b start after them and read their code then |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The name of the password manager he moves from, in one sentence | Before L84a starts | Rule 8 reads the plain file with a header and the two most used managers' formats; his is "named as unknown" if it is another one |
| A real iPhone at the live check, for the scanner of the system. The specimens are printed made-up cards | Gate of L84a | The scanner is checked with pictures only, and the gate says so |
| Nothing for L84b. Which model may read which item is his choice on each item, never a default | | |

## In scope

- **L84a.** Scanning a card or a paper in the app; a picture or a file sent in chat; the share sheet on both
  platforms; importing the export of another password manager.
- **L84b.** "Keep" on a masked secret in a mail, a message or a page; "Let bots see the password"; a card past its date.

## Out of scope

| Do not add | Owner |
|---|---|
| Reading Apple Passwords or its export file | nobody (R-194); several logins from there come by L52b |
| Offering our items to the system's AutoFill | nobody |
| Sending a picture of a card or a paper to a provider to read it | nobody |
| Keeping a sign-in code | nobody (R-310) |

## Behaviour

### L84a: camera and pictures

Until this lane is built, a photo in which the host reads the number of a card, a password or a code goes to no model and
stays in the conversation, and code tells the owner so (L48, entry 749). One that the reader takes for something else goes
to the model as any other picture.

1. "Scan" in the vault and in the composer opens the system's own scanner. The text it reads goes as it is by
   `POST /secrets/vault` with `sort: true`: the host's one recogniser sorts it into fields and seals them (R-522).
   The app then shows the new item through its envelope, as L81a shows any item, and the owner corrects a field
   there. With the host out of reach the text waits sealed in the outbox of L25 and the app says "Saved. It is
   sorted when your Mac is in reach."
2. The picture is kept only when the owner ticks "Keep the scan"; then it is a sealed file of the item. Otherwise it
   never leaves the scanner's memory.
3. A picture or a file attached in chat goes to the helper before it is stored: the helper reads its text with the
   system's reader (`vault.file_text`) and answers it to the daemon, which runs the built `Intake.take` on it in
   memory, as on a typed message. With a find, the file becomes a sealed item, the message shows its chip,
   and the blob store, the index, picture descriptions (L48) and every model get nothing of it.
4. Without a find the attachment goes on as before, within 2 seconds at the 95th percentile for a picture.
5. A PDF and an office file are read as text the same way; it is read up to the upload's own limit, the first 30 pages,
   inside the time of rule 4. What was not read is said in one line under the file, and the file goes on. Test: files
   of 19, 21 and 49 MB with a card number on page one.
6. "Put back" on such a chip stores the file as an ordinary attachment.

### L84a: share and import
7. The share extension of L25c, on the iPhone, gains the action "Put into the vault". It takes text, a picture or a
   file, reads a picture with the system's reader, and seals the text as one envelope of L25 rule 48: it talks to
   no host and holds no key (R-523). At the next unlock the app sends the text of that envelope by
   `POST /secrets/vault` with `sort: true`, as rule 1, asks for no bot, and shows the item's title and the names of
   its fields, never a value. The extension writes nothing to the shared container but that envelope. On the Mac
   there is no extension (L35, exception `optional-surfaces`): the same thing is done by dropping the text or the
   file on the vault's window, which is rule 3.
8. "Import" in the vault opens the system's file picker. The app reads the chosen file in memory, in the formats it
   names (comma-separated files of the common managers, and their documented export formats), and shows titles and
   sites, never a value.
9. Nothing is ticked off: every row is imported unless the owner unticks it. Each row goes by `POST /secrets/vault`,
   at most 50 a request; a row that fails is named and the rest go on.
10. An imported item has its site from the file as a place, starts at "Ask me", and is the same item as one already
    there when site and user name are equal (L80 rule 6).
11. When the last row is kept, the app deletes the file where the picker gave it the right, and otherwise says in
    one line where the file lies and that it is plain text.
12. The app declares no document type for such files, so the system offers Xinu Bot for none; the picker is the one
    way in.
13. An export of Apple Passwords is refused by name and by its header, with one line that points to "Fill from
    Passwords".
14. Passkeys in a file are counted and dropped: a passkey cannot be typed into a page.
15. A code seed in a file is kept as a field of its login.
16. An import is cut off by leaving the app: what was sent is kept, the rest is dropped from memory, and the file is
    left.
17. 1,000 rows import in under 60 seconds on the phone and hold the list and search under L25's budgets.

### L84b: a secret somebody else sent
18. A secret in a mail, a message, a page or a file that the owner did not write stays masked for every model and is
    not saved by itself.
19. Its card, and the masked place in the thread, offer "Keep". One tap has code read the source again through its
    connector, take the value with L80's steps 1 to 3, and seal it with the source as its origin.
20. An item kept so starts at "Ask me", has no place from the source's own words, and names who sent it.
21. A link to sign in or to reset a password is never kept (SEC-056).

### L84b: a bot may read
22. The switch names the thing, "Let bots see the password" (the card number, the note), with "Off: bots can fill it in
    but never see it." under it. It is off on every item. Switching it on asks for Face ID and offers, in this order,
    "on this Mac only", where a local model is set up for the space, and each provider allowed for the space, by name,
    with the sentence "<provider> will then see this text when a bot reads it." For a card it covers the number alone.
23. `vault read(item)` then gives the text as the result of that one call, to a model of the chosen kind only. Any
    other model gets `not_readable`.
24. The result is not stored, not indexed, not remembered (R-304), not in a child's context unless that child's
    model is of the chosen kind, and is dropped when the session is next shortened.
25. In a space set to "this Mac only" (R-266) only the first choice exists.
26. Each reading is a row of the item's use log, with the model.

28. **Asked for in a sentence.** When the owner tells a bot that it may see a thing ("you can read the door code"),
    or a bot calls `vault read` on an item whose switch is off, the call answers `needs_you` and one `notice` with
    the action `open` opens the switch of that item. Nothing is switched by the sentence: the switch asks for Face ID
    and the kind of model, as rule 22. At most one such card for an item in a day. A run that has read `untrusted`
    content raises none and gets `not_readable`, so that a page cannot make the host ask him.

### L84b: dates
27. A job of code looks once a day at the dates among the plain fields. For an identity document that is `expiry`. A
    card or a paper past its date gets a line on its item, a line on the card when it is about to be used, and one line
    in a brief. Nothing asks.

## Files

```
apps/shared/Packages/XinuFeatures/Sources/Vault/{Scan,Import,ShareFields}.swift      apps/{ios,mac}/XinuShare/
apps/mac/Packages/HelperCore/Sources/Vault/ReadFile.swift
daemon/src/vault/{attachments,import}.ts     daemon/src/vault/{received,read,expiry}.ts (L84b)     daemon/test/vault-ways/
```

## Tests to write first

**L84a**

| Test | Level | Proves |
|---|---|---|
| `scan.fields` | UI, with five printed specimens | Number and date of a card and the machine line of a passport become fields of the item that the host sealed; the picture is nowhere unless "Keep the scan" is ticked |
| `scan.one_recogniser`, `scan.host_away` | integration | Rules 1, 3 and 7: the text of each specimen gives the same fields when it is scanned, shared, attached and typed in chat, since all four run the host's `recognise`. With the host away the scan is one sealed row of the outbox, is sorted once when the host is back, and the row is gone |
| `attach.sealed` (ST-215) | integration | A picture of a specimen card sent in chat: no blob, no description, no index row and no model request holds it or its text |
| `attach.plain_goes_on` | integration | A holiday picture and a PDF without a find are stored as before, within the time of rule 4 |
| `share.no_trace` | UI | After a share, the shared container holds one sealed envelope and then none; the extension made no request; a file dropped on the vault's window of the Mac ends as the same item |
| `import.memory_only` | UI and integration | 300 rows in: 0 values in any store of the app; the file gone where the app may delete it; the line shown where it may not |
| `import.same_item` | integration | A login already there is not doubled; a changed password is a new version |
| `import.not_apple` | unit | The export of Apple Passwords is refused by its header |
| `canary.everywhere` | journey | L80's test with each way in of this slice |
| `daemon.vault_ways` | whole daemon | The daemon as `modules.ts` starts it, with the fake helper: a picture of a specimen card is attached to a message; the helper is asked for its text once; the message stands in the thread with a chip and no blob; the bot's request to the fake provider holds the stand-in and no digit; "Put back" stores the picture as an ordinary attachment; a holiday picture passes untouched |

**L84b**

| Test | Level | Proves |
|---|---|---|
| `received.masked` | integration | A password in a mail reaches no model before and after "Keep", and is in the vault after it |
| `read.only_chosen` (ST-216) | integration | With reading on for a local model, a request to a provider never holds the text, also after fail-over, in a child and in a summary; with it on for one provider, no other gets it |
| `read.not_kept` | integration | After the call the text is in no store, index, memory row or later request |
| `expiry.line` | integration | A card past its date: one line on the item and in one brief, no card and no question |
| `read.asked` | integration | Rule 28: "you can read the door code" gives one card that opens the switch and changes nothing; the same call again that day gives no second card; a run that read a web page gets `not_readable` and no card |
| `daemon.received` | whole daemon | The daemon as `modules.ts` starts it, with the fake mail service and a fake local model: a mail with a password is masked in the bot's context; "Keep" reads the mail again by code and seals the value with its sender; after the switch is signed for the local model, `vault read` gives it the text once, the fake provider never sees it, and the next request of the session does not hold it |

## Gate

**Gate, L84a**

| Command or step | Where | Passes when |
|---|---|---|
| UI tests on both platforms; `pnpm test:area vault-ways` | Local and pull request | All green |
| `canary.everywhere`, `attach.sealed` | Pull request | 0 hits |
| With the owner: a specimen card scanned; an export of made-up logins imported and its file gone | Local | The items are there, nothing else is |
| `pnpm check` | Pull request | Green |

**Gate, L84b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area vault-ways` | Pull request | All green, `read.only_chosen` on every path of R-262 |

## Security requirements

| Id | How |
|---|---|
| SEC-322 | Rules 2, 3, 7, 11; `attach.sealed`, `share.no_trace`, `import.memory_only`. |
| SEC-329 | Rules 1, 7 to 9: every way in ends at the secret route. |
| SEC-334 | Rules 22 to 26; `read.*`. |
| SEC-056 | Rules 18 to 21; `received.masked`. |

## Audit notes

1. Import a file, kill the app in the middle, and look for values on the phone.
2. Send a picture of a specimen card through every attachment path and search the host for its digits.
3. Switch reading on for a local model and force a fail-over to a provider.

## Defaults for open points

| Point | Default |
|---|---|
| The export formats read | Comma-separated files with a header that names title, address, user name and password, and the two most used managers' own formats; another one is named as unknown |
| A scan the reader cannot sort | Shown as one text field for the owner to correct; nothing is guessed |
