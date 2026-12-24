# L80. The vault and what goes into it by itself

| | |
|---|---|
| Phase | 2, before the first real account |
| Size | L80a: L. L80b: M |
| Needs | L80a: E15, L01, L02, L08. L80b: L80a, L05 |
| Unblocks | L80a: L80b, L81. L80b: L82, L84 |
| Branch | `lane/L80a-vault-core`, `lane/L80b-reader-and-catch` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

What the owner types, pastes or dictates that is worth keeping is taken out of the message before it is stored or
sent to a model, sealed, and shown as a quiet chip where it stood. Nothing is lost, nothing asks, and a wrong catch is
one tap to put back. From this lane on the redactor loses nothing of the owner's.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L80a, the item, the envelope, intake by code, the chip | 2 | E15, L01, L02, L08 | 1 to 24 | all but those of L80b | first table | "Gate, L80a" |
| L80b, the reader and the late catch | 2 | L80a, L05 | 25 to 33 | `daemon/src/vault/{reader,catch}.ts`, `HelperCore/Vault/Reader.swift` | second table | "Gate, L80b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-310 to R-315, R-327, R-304, R-013, R-014
- `04-security.md` SEC-100, SEC-101, SEC-113, SEC-117, SEC-303, SEC-320 to SEC-326; ST-200 to ST-204; risk 14
- `07-contracts.md` section 1 (ranges), section 2 (`messages`, `owner_state`, `audit_log`), section 8, section 13.16
- `evals/vault-intake/README.md`, `recognise.ts` and the three sets
- `daemon/src/redact/`, `daemon/src/store/{tx,messages,owner-state}.ts`
- "Interfaces" of L02 (the message route, the operation id), L08 (`Helper`, the channel), L12 (rule 3 and `vault.pointer`)
- `spike-results/E15.md`

## In scope

- **L80a.** Tables and types of the item; `vault.seal`, `vault.put_back` and `vault.forget` in the helper; `Intake`
  with steps 1 to 3 of R-312; the hook in the gateway and the refusal in the store; the stand-in and the range kind
  `vault`; the chip's data; "Put back", "Save this", "Don't keep that"; versions and "the same again"; the three
  faults of the redactor named in the study; the canary test.
- **L80b.** Step 4, the reader in the helper; step 5, `vault_catch`; the line "seen once by a provider"; the gate on
  the auditor's set.

## Out of scope

| Do not add | Owner |
|---|---|
| The owner key, set-up, showing a value, the list and the item screen, backup and restore | L81 |
| Any release of a value to a page, a command, a service or a person; the choice's enforcement | L82 |
| Pictures, files, the share sheet, imports, a secret somebody else wrote | L84 |
| A second store of secrets, or a place for a value in `facts`, `chunks`, the journal or a vector | nobody (R-304) |

## Interfaces

```ts
// daemon/src/vault
type Kind = 'login' | 'card' | 'identity' | 'bank' | 'wifi' | 'code' | 'licence' | 'key' | 'recovery' | 'note' | 'address'
  | 'membership';   // R-377: a member number, a company code or a discount code; its place is that company's site
interface Found { start: number; end: number; kind: Kind; field: string; by: 'form' | 'word' | 'pair' | 'reader' | 'net' | 'owner' }
interface Taken {
  blocks: MessageBlock[];                 // each value replaced by its stand-in, with a range of kind `vault`
  items: SealedItem[];                    // what the same transaction writes
  codes: number;                          // sign-in codes removed and not kept
}
interface Intake { take(input: { blocks: MessageBlock[]; space: string; thread: string; op: string }): Promise<Taken> }
function recognise(text: string): Found[];                    // steps 1 to 3; pure, the same input gives the same output
function suspect(text: string): boolean;                      // hand this message to the reader
```

| Helper operation | Request | Result |
|---|---|---|
| `vault.seal` | `op`, `space`, items as kind, title, places and typed fields | For each: id, version, hint, envelope. Keeps the item's key for `put_back` for 10 minutes, in memory |
| `vault.put_back` | item, version | The fields, once, while the 10 minutes run; afterwards `needs_device` |
| `vault.forget` | item | Drops what it holds of it |
| `vault.read` (L80b) | the text of one message | The parts to take out, as offsets. Nothing is kept |

Tables, events, routes and the card are in `07-contracts.md`, section 13.16. Module: `vault`, core from L80a.

## Behaviour

### L80a: taking in
1. `Intake.take` runs on every block of the owner's own input on every route that takes it, before the store. A
   block of any other origin is not touched by it and keeps the redactor.
2. Order: R-313, points 1 to 5. The message, its items and its event are one transaction; the run is told after it.
3. A value becomes a field of an item. Values of one message that belong together are one item: a user name and a
   password, a card with its date and code, a network name and its password.
4. The stand-in is text a model may read, `[vault: Visa ending 1111]`, and its range holds the item's id. Where a
   name and a value form a pair, the range covers the name, the sign between them and the value, so that no stray
   "/" stays in the message, and the chip shows the user name exactly as the item holds it.
5. The title, the site and the person are taken from the words around the value and from the thread's last named
   site. What is unknown stays empty; nothing asks.
6. **The same again.** A value for a site and user name that an item on "Always" already holds, unchanged, makes no
   new version. For an item the host cannot open, it becomes a pending version that is dropped at the item's next
   opening if it was the same.
7. A new value for a known site and user name is a new version; ten are kept.
8. A sign-in code is found only with the words of a code that is good once around it (R-313), is removed and not kept,
   and `codes` counts it.
9. With no owner key yet, the envelope is sealed to the host key and marked `provisional` (R-313).
10. When the helper cannot be reached, a message with a find is answered `unavailable` and not stored.
11. The store refuses a block of the owner's in which the redactor still finds something; the gateway then takes
    what the redactor names as a `note` and writes again.
11a. **Files under `home/`** go through the same intake (R-311, point 7): the owner's edits on a route and in a proposal
    before the write, an edit by hand at the next look, with a line and Undo. A value that anybody else writes is refused,
    for new lines only and by the number of the line. The owner's own work in the git folder is never deleted: commits and
    staged texts keep a name of ours and go along into a new history.

### L80a: the chip and its taps
12. The event of the message carries the chip's data: item, kind, title, hint.
13. "Undo save" (`POST /vault/items/{id}/put-back`) says under it "Removes it from the vault and
    shows it in chat again." It writes the owner's text into the message again, marks that span
    as kept plain, removes the item, and starts the turn again. Within 10 minutes it needs the device only;
    afterwards the device opens the item (L81).
14. A span kept plain is not taken again by this lane, and the redactor leaves it; it is the owner's word that it is
    no secret.
15. "Save this" takes the whole message as a `note` when nothing was found. "Don't keep that" removes the item and
    leaves a marker; it is a purge of that item with a ledger line (SEC-147).
16. A model may change an item's title and person and nothing else, and only from the owner's own message.

### L80a: what the code recognises
17. Steps 1 to 3 as R-312 lists them, built against the sets of `evals/vault-intake/`.
18. The three faults of the redactor are corrected in `daemon/src/redact/`: a function's name taken for a value, a
    word about a value taken for it, a card in the grouping 4-6-5 read on into the next digit.
19. `recognise` is pure and has no network, no file and no model.
20. A value in a block the owner marked as a quote or as pasted code is still taken; a value inside a fenced block
    of code is taken only by step 1.

### L80a: where a value may be
21. Only `daemon/src/vault/intake.ts` holds a value in the daemon, as bytes that it overwrites after `vault.seal`
    answered. The seam check refuses an import of it from any module but the gateway's.
22. Nothing of a value is in an event, an audit row, a log line, an error, a metric or a notice. An audit row holds
    the item's id, the kind and `by`.
23. Memory capture reads the stored message, so it sees the stand-in and makes a pointer at most (R-304).
24. The seal, the put-back and the forget are counted in health; a seal that takes more than 200 ms is logged by its
    time alone.

### L80b: the reader and the late catch
25. A message goes to `vault.read` when code found something in it or `suspect` says so. No other message waits. When
    `earlier` names an open message before it, the reader is given both (R-312, step 4).
26. The reader adds parts and removes none. A part it names that is not in the text word for word is dropped.
27. It answers within 2 seconds or is not waited for: the message goes on as code left it.
28. The reader is macOS's on-device model where it meets the gate on the auditor's set; where it is not there or
    misses the gate, it is the local model E15 chose, as a job under R-168, started when the owner begins to type or
    speak and kept for ten minutes after its last use. Where neither can run, step 4 is left out and Health says so.
29. `vault_catch(message, quote)` is a tool of every bot. It works only on a message of the owner's in the bot's own
    thread, only on a quote that stands in it word for word, and does what step 5 of R-312 says.
30. An item made by `vault_catch` records the provider and the time. Its page shows them once.
31. The purge of rule 29 reaches the message, the index, the session and what memory drew from it, and rebuilds the
    session (SEC-101).
32. A model's text that repeats a value is caught by the redactor on its way into the store, as before.
33. Step 4 and step 5 are counted apart in health, so the owner and the designer see how often each was needed.
34. The reader is scored at the load that `suspect` gives it now: up to 25 in 100 everyday messages, and nearly every near
    miss. What it takes wrongly there counts against the 3 in 100 of the gate together with the code's own wrong takes.

**Before the first real value** the orchestrator tries, together with the owner, the app bundle of Xinu Host with its
provisioning profile, as the Keychain group of the host key needs it (E15). Until then every key is a stand-in.

## Files

```
daemon/src/vault/{kinds,recognise,intake,items,chip,module}.ts          daemon/test/vault/
daemon/src/vault/{reader,catch}.ts                                      (L80b)
daemon/src/redact/                                                      (rule 18)
apps/mac/Packages/HelperCore/Sources/Vault/{Seal,Envelope,Undo}.swift   HelperCore/Tests/VaultTests/
apps/mac/Packages/HelperCore/Sources/Vault/Reader.swift                 (L80b)
proto/schema/{store,helper,routes}.json
```

## Tests to write first

**L80a**

| Test | Level | Proves |
|---|---|---|
| `intake.sets` | unit | Steps 1 to 3 on the three committed sets: no worse than the figures of the study, and not one door code dropped as a sign-in code |
| `intake.net_clean` | property | After `take`, the redactor finds nothing in any block of any set, and in 10,000 texts made from them |
| `intake.order` | integration | A kill at each of the five steps: never a stored message with a value, never a value lost; the second send makes no second item |
| `intake.no_helper` | integration | Helper down: a message with a find is `unavailable` and not stored; one without goes through |
| `intake.net_refuses` | integration | A recogniser made blind: the store refuses, and the value is kept as a `note` |
| `chip.put_back` | integration | The owner's text is back to the character, the turn runs again, the item is gone, and the same text is not taken a second time |
| `item.versions` | unit | The same again: no version. A new password: version 2, and eleven changes keep ten |
| `provisional` | integration | Sealed to the host before set-up, sealed again for the owner after it, and the host's way in is gone |
| `canary.everywhere` (ST-200) | journey | Below |
| `redact.three_faults` | unit | Rule 18, each with the case from the study |

**The canary test.** One made-up value of each kind goes in by each way this lane has (typed, pasted, dictated text,
"Save this", a card answer with text, a shared text, a file under `home/`, a second message), and is typed as unsent
text, as the title of a thread and as the name of a file, where nothing is kept. Then the test searches for each value, whole and in its usual
spellings, in: the database and its write-ahead file, every table that its schema names, the index, every blob, `home/` and its git objects, every log
and the egress log, the audit rows, a crash text forced after the seal, a backup set opened with the test's key,
every request to the fake provider, every notice, the outbox and the mirror of both fake apps, and the helper's and
the daemon's memory after the seal, by a dump in the test build. It passes with 0 hits outside the envelope. L81,
L82 and L84 each add their ways in and out to the same test.

**L80b**

| Test | Level | Proves |
|---|---|---|
| `reader.adds_only` | unit | A reader that names nothing, something wrong, or text that is not there changes nothing code found |
| `reader.late` | integration | A reader that takes 5 seconds holds the message 2 seconds and no longer |
| `catch.quote` | integration | A quote that is in the message is taken and purged everywhere rule 31 names; one that is not, a message of another thread and a message that is not the owner's do nothing |
| `catch.seen_once` | integration | The item names the provider and the time, and the canary of that value is in no store afterwards |

## Gate

**Gate, L80a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area vault`; the helper's package tests | Local and pull request | All green |
| `canary.everywhere` | Pull request, and once on the real host | 0 hits |
| `intake.sets` | Pull request | Steps 1 to 3 at most 8 missed and 5 taken wrongly in 100 on each set |
| `pnpm check` | Pull request | Green |

**Gate, L80b**

| Command or step | Where | Passes when |
|---|---|---|
| The auditor's set: 150 messages with a secret and 150 without, written by the auditor from the kinds of R-310 and the ways people write, never shown to the builder, kept out of the repository until the audit | The audit | After step 4: at most 2 missed in 100 secret values and at most 3 taken wrongly in 100 clean messages. A failed run is reported with its figures; the builder gets the kinds of the misses, never the messages, and the auditor writes a new set for the next run |
| `reader.late` on the host | Local | The 95th percentile of a handed-over message is under 2 seconds |
| `pnpm check` | Pull request | Green |

## Security requirements

| Id | How |
|---|---|
| SEC-320 | Rules 2, 9 to 11; `intake.order`, `intake.no_helper`, `intake.net_refuses`. |
| SEC-322 | Rules 21 to 24; `canary.everywhere`. |
| SEC-100, SEC-113 | Rule 11 and `intake.net_clean`: the net stays under every block. |
| SEC-326 | Rules 25 to 33; the gate of L80b. |
| SEC-314 | Rule 23; L12's `vault.pointer`. |

## Audit notes

1. Follow one typed card number from the socket to the envelope and list every buffer it passes.
2. Kill the daemon and the helper at each step of rule 2, and look at the disk each time.
3. Write the gate's set from life, not from `recognise.ts`: dictate some, mistype some, mix some into long messages.
4. Try to make `vault_catch` take text out of a mail or out of another bot's thread.
5. Look for a value in a place the canary test does not search, and add that place to it.

## Defaults for open points

| Point | Default |
|---|---|
| A plain field the owner gives in passing, such as an address | Kept as an `address` item when the sentence says it is the owner's own; the text stays in the message |
| The longest value | 64 KB of text for a field; a file up to the blob limit of L01 |
| The 10 minutes of "Put back" | Ends early when the helper restarts |

## Owed

What L80a leaves to others, each with the lane that takes it.

| What | Lane |
|---|---|
| A HEAD on a branch that is not born yet goes back to `main` at the next look. No text is lost | L11 |
| After a kill right after the database was written, with a stash or a tag made before the next start, the old history stays with the value in it, and it is not proved that a line follows | L11 |
| A clock of the Mac set forward an hour empties the count of comparisons (`vault.guesses`): count by the time since the start as well, or accept it, as whoever sets the clock is an administrator | L81 |
| What the owner types into a field of a composed screen (`POST /views/{id}/act`) passes the redactor alone. It goes through `Intake.take` before it is stored or sent | L90b |
| "send Kim the wifi password marmaladejar" is missed by the code, and "send the wifi password marmaladejar to Kim" takes "to Kim" along. `suspect` hands both to the reader | L80b |
