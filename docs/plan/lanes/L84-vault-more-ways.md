# L84. More ways into the vault, and a bot that may read

| | |
|---|---|
| Phase | 5 |
| Size | L84a: M. L84b: M |
| Needs | L84a: L80b, L81a, L25. L84b: L84a, L82b, L20a, L52 |
| Unblocks | nothing |
| Branch | `lane/L84a-scan-share-import`, `lane/L84b-keep-and-read` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A card held to the camera, a picture or a file dropped into chat, a thing shared from another app and the export of
another password manager all end in the vault with nothing left lying about. A secret that somebody else sent can be
kept with one tap. For one item at a time the owner can let a bot read the text.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L84a, camera, pictures and files, share sheet, import | 5 | L80b, L81a, L25 | 1 to 17 | all but those of L84b | first table | "Gate, L84a" |
| L84b, "Keep" for a received secret, reading, expiry | 5 | L84a, L82b, L20a, L52 | 18 to 27 | `daemon/src/vault/{received,read,expiry}.ts` | second table | "Gate, L84b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-311, R-315, R-319, R-320; R-194 (no file of Apple Passwords), R-191, R-262, R-266, R-304
- `04-security.md` SEC-056, SEC-111, SEC-296, SEC-322, SEC-329, SEC-334; ST-215, ST-216
- `07-contracts.md` section 13.16
- "Interfaces" of L80 (`Intake`, `vault.seal`), L81 (`POST /secrets/vault`, `VaultKeys`), L25 (the share extension,
  attachments), L48 (how a picture is described), L20a (masking in mail), L52 (`BringOver`)
- `spike-results/E15.md` (Q9)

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

Until this lane is built, a photo of a card that is sent in chat goes to the model as it is.

1. "Scan" in the vault and in the composer opens the system's own scanner. The text it reads is sorted into fields
   on the phone by L80's step 1, shown for the owner to correct, and sent by `POST /secrets/vault`.
2. The picture is kept only when the owner ticks "Keep the scan"; then it is a sealed file of the item. Otherwise it
   never leaves the scanner's memory.
3. A picture or a file attached in chat goes to the helper before it is stored: the helper reads its text with the
   system's reader and runs step 1 on it. With a find, the file becomes a sealed item, the message shows its chip,
   and the blob store, the index, picture descriptions (L48) and every model get nothing of it.
4. Without a find the attachment goes on as before, within 2 seconds at the 95th percentile for a picture.
5. A PDF and an office file are read as text the same way; one larger than 20 MB is not read and goes on as before.
6. "Put back" on such a chip stores the file as an ordinary attachment.

### L84a: share and import
7. The share extension on iPhone and Mac takes text, a picture or a file, shows what it found as fields, and sends
   them by `POST /secrets/vault`. It writes nothing to the shared container but the encrypted outbox row of L25.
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
22. The switch names the thing, "Let bots see the password" (the card number, the note), with "Off: bots can fill
    it in but never see it." under it. It is off on every item. Switching it on asks for Face ID and offers, in this order, "on this
    Mac only", where a local model is set up for the space, and each provider allowed for the space, by name, with
    the sentence "<provider> will then see this text when a bot reads it."
23. `vault read(item)` then gives the text as the result of that one call, to a model of the chosen kind only. Any
    other model gets `not_readable`.
24. The result is not stored, not indexed, not remembered (R-304), not in a child's context unless that child's
    model is of the chosen kind, and is dropped when the session is next shortened.
25. In a space set to "this Mac only" (R-266) only the first choice exists.
26. Each reading is a row of the item's use log, with the model.

### L84b: dates
27. A job of code looks once a day at the dates among the plain fields. A card or a paper past its date gets a line
    on its item, a line on the card when it is about to be used, and one line in a brief. Nothing asks.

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
| `scan.fields` | UI, with five printed specimens | Number and date of a card and the machine line of a passport become fields; the picture is nowhere unless "Keep the scan" is ticked |
| `attach.sealed` (ST-215) | integration | A picture of a specimen card sent in chat: no blob, no description, no index row and no model request holds it or its text |
| `attach.plain_goes_on` | integration | A holiday picture and a PDF without a find are stored as before, within the time of rule 4 |
| `share.no_trace` | UI | After a share, the shared container holds one encrypted row and then none |
| `import.memory_only` | UI and integration | 300 rows in: 0 values in any store of the app; the file gone where the app may delete it; the line shown where it may not |
| `import.same_item` | integration | A login already there is not doubled; a changed password is a new version |
| `import.not_apple` | unit | The export of Apple Passwords is refused by its header |
| `canary.everywhere` | journey | L80's test with each way in of this slice |

**L84b**

| Test | Level | Proves |
|---|---|---|
| `received.masked` | integration | A password in a mail reaches no model before and after "Keep", and is in the vault after it |
| `read.only_chosen` (ST-216) | integration | With reading on for a local model, a request to a provider never holds the text, also after fail-over, in a child and in a summary; with it on for one provider, no other gets it |
| `read.not_kept` | integration | After the call the text is in no store, index, memory row or later request |
| `expiry.line` | integration | A card past its date: one line on the item and in one brief, no card and no question |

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
