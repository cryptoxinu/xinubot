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
15. "Save this" takes the whole message as a `note` when nothing was found, and what is left of it when a part is in the
    vault already. Words that say nothing by themselves stay. "Don't keep that" removes the item and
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
25. A message goes to the reader when code found something in it or `suspect` says so. No other message waits. A short
    message after one about a secret is read with what was said just before (`saidBefore`): at most three messages of the
    owner's and the question of the bot when that came last, within five minutes, with stand-ins (R-312, step 4).
26. The reader names parts, and is then asked how sure it is of each, and of each place where code would have held words
    back. A part that is not in the text word for word is dropped, and so is the word that names a secret, an address, the
    number of an order, a time, a part of a date or of a longer number, what stands before the colon of a value, and
    anything inside a stand-in. Nothing else that it writes has an effect, so a text from outside can at most have a word
    marked that stands in the message. **It can take back what code took by a word beside it alone**, several plain words
    sooner than one, and never what has the form of a secret or what the redactor finds.
26b. **A value that is given without a word for a secret** (`vault/given.ts`; `CHANGES.md`, 1802). Code takes one word that is made
    like a password when a verb hands it over ("use", "try", "log in with") and a device or an account stands in the same
    sentence. Neither says so alone. Names of settings, models, coupons, addresses and user names stay. The reader can take it
    back like any guess of code, and the owner with Undo. A plain word that is given so is for the reader.
27. It answers within 2 seconds or is not waited for: the message goes on as it was written, and only a part with **a clear
    sign of a secret** stays back (`CHANGES.md`, 511, 1806): a value in one sentence with the word for a lock or a password,
    one unusual word that is said to be a password or the word for something, what is given for a sign-in, the words of a
    wallet. A name with a capital inside, a time and a price are none. It lies in the vault as "Held
    back" until the answer comes. Then it has its item, or it is back in the message. A doubtful part without such a sign goes
    on, and what the reader finds in it later is taken out behind it. A run that had read the message is told when it gets it
    again, and that no step of it is done a second time (`messages.read_before`); one that gave up for want of a held word
    goes on by itself when the reader has named it (`gateway/gave-up.ts`). While it still reads one message, the next one does not
    wait at all.
27a. When nobody reads (no program, another file, too little memory, three failed starts in ten minutes), the same parts stay
    in the vault, with Undo, and Health says why, once. So it never costs the owner more than a tap, and at most one of 100
    ordinary messages is held (`evals/vault-intake/corpus-daily.ts`).
27b. Messages of one thread are stored in the order in which they came, also when one waits for the reader. Two that are
    under way are read at the same time. A word that stops a run waits for none.
27c. **Where an unquoted password ends.** Before a job ("and check …", "then …", a comma and a verb) it ends for sure, in
    English, German, Spanish and French. Behind an "and" that begins no job nobody can know, so all of it leaves the text:
    the field `password` has the shorter reading, which is tried first, and `longer` the longer one. Several words without
    quotes are marked `doubtful` in the hint, and the stand-in says "end in doubt", so that the bot can ask whether the
    password ended before, without the words. Marks around it are no doubt.
27d. **Where a value begins and ends, sign for sign** (`vault/edges.ts`; `CHANGES.md`, 1365). The rest of the message decides
    it, and no guess: a full stop ends the sentence when another one begins behind it, or when the message ends its other
    sentences with one; a bracket belongs to it when none was opened before it; marks around the value say where it ends; and
    the same value once more in the message says which reading is right. Of several words of which one was made up, that one
    is the value when a link leads to it and the rest goes on as a sentence does. A user name and a password that stand side
    by side are two fields where somebody signs in or a service is named. The signs of a keypad and a letter that stands
    apart go with their code. **What stays open is never guessed:** both readings are kept, `password` with the shorter one
    and `longer` with the whole, the item is `doubtful`, and `hint.edge` says by what they differ (`sign`, `words`).
27e. **A long history is cleaned behind the message** (`vault/withdraw-slowly.ts`, `gateway/cleaning.ts`). In a space with more
    than 1,000 messages, the transaction of the message stores it clean, with the item and a note of what is still to be
    done (`meta`, `vault_withdrawal:<tombstone>`). The rest follows in transactions of about 12 ms with a pause of 8 ms, each
    of which leaves right what it touched. From the first moment, and after a start before any run goes on, the redactor
    keeps the value out of everything that is stored or sent. A stop or a kill loses nothing: what is left is looked for once
    more. The note holds the value until the last slice, no longer than the older messages of the same database do, and goes
    in the same transaction as the end. What was sealed of the older messages is sealed anew with its item when the key or
    the choice of the owner changes meanwhile. The apps are told once, at the end. "That is no secret" ends it at any time.
27f. **The owner says with one tap where it ends.** The chip of such an item says "check its end", and its menu has the two
    readings in words: with the sign or without it, all of it or the shorter one. `POST /vault/items/{id}/edge` writes the
    choice into the hint (`reads`) and takes "end in doubt" out of the stand-in; no value is opened, there is no end of ten
    minutes, and the other choice can be made later. Whoever signs in then tries that reading alone. The menu
    also opens the page of the item, where Face ID shows both readings (`longer` is the longer one). The card of an answered
    question knows only the names of its things, so it has no such choice yet.
28. The reader is macOS's on-device model where it meets the gate on the auditor's set; where it is not there or
    misses the gate, it is the local model E15 chose, as a job under R-168, started when the owner begins to type or
    speak and kept for ten minutes after its last use. Where neither can run, step 4 is left out and Health says so.
    **Built: the local model alone** (`CHANGES.md`, 510), as a child of the daemon: `llama-server` with Qwen3.5-4B, in a
    sandbox without network, on a socket in the folder of the daemon. The digest of the file of the model is compared before
    its first start; that of `llama-server` is not, as it is a part of the signed app. The memory pressure is asked right
    before each start, and it starts only when that is normal. It keeps no past prompts (`--cache-ram 0`), is ended above
    4 GB, which the log says, and ends with the daemon.
29. `vault_catch(quote, message?)` is a deferred tool of every bot; one line of the prompt says how to call it. It works only on a message of the owner's in the bot's own
    thread, only on a quote that stands in it word for word, and does what step 5 of R-312 says.
30. An item made by `vault_catch` records the provider and the time. Its page shows them once.
31. The purge of rule 29 reaches the message, the index, the session and what memory drew from it, and rebuilds the
    session (SEC-101). A run that has read the value still holds it in its memory. Until the runs of that conversation
    have ended, the redactor writes the stand-in in its place in all that is stored or sent (`CHANGES.md`, 513).
32. A model's text that repeats a value is caught by the redactor on its way into the store, as before.
33. Step 4 and step 5 are counted apart in health, so the owner and the designer see how often each was needed.
33a. **The number of a parcel or an order is no secret,** also behind "code" or "number", unless the sentence says what it
    opens. The same holds for the number of a customer, an account or a subscription (R-551), and for a serial, member, patient
    or booking number (1806): it is taken only beside the PIN or password that goes with it, or when it is given for use. A bare answer is taken only
    after a question of the bot that asked for a secret. When it did ask for one, the whole short answer stays back with
    Undo, also when nobody reads.
33b. A list of recovery words goes as a whole, also behind its short name alone ("seed:", "the seed is") when it has 12, 15,
    18, 21 or 24 words. Four of them or more behind such a name, and twelve plain words in a row anywhere, go to the reader.
    No title is made of a word such as "says" or "wait".
33c. **What is taken goes out of the whole space** (R-545), by the one withdrawal of `vault/withdraw.ts`, however many
    messages of the owner have it: the helper gets their words 199 messages at a time (`vault.seal`, then `vault.seal_more`).
    The tasks that bots note or hand to each other lose it as well, and stay; so do the plans of a taught task's runs and
    the questions on its cards. The sentence that taught something is known by its place in the message, and that place
    moves with the words when a value goes into the vault or comes back (`store/taught-places.ts`).
33d. While a message is held back, the next one that says a word of it is held as well, and settled after it (`vault/holding.ts`,
    in memory alone). Words that nobody could read are known for five more minutes.
33e. A late find that is longer takes the place of the shorter one, in the item and in the chat. Whose a value is and what it
    puts right is asked of a late find as of one in time (`vault/belongs.ts`): what stands in the words of somebody else
    is offered and replaces nothing (R-529), and what replaces something is told, with Undo.
33f. A message that fails, is undone or is read once more keeps its place in line, so none that came later passes it.
33g. **An order behind a password is none of it:** "with the password … and find me a flight", in seven languages, also after
    "you can get in", after the end of a German verb ("… an und such mir …") and after a comma. An order is no second secret
    either. Where the words can be both, the shorter reading is `password` and the longer one `longer` (rule 27c).
33h. **The value may stand in the next sentence, or in the next message:** "I have a new password for the airline. It is …".
    The first one has to name a secret and say that it is new or was changed; the second one begins with "it is" or the like.
    One word that is made up, or that is no word of every day, is taken by code alone. Several words wait for the reader.
33i. **Asked as yes or no** ("Do you have the PIN?") a question that names a secret counts like one that asks for it: a short
    answer stays back and is read, and only a plain yes or no gives nothing. When something else about a secret is asked
    ("Where is the code printed?"), the reader sees a bare answer and nothing is held.
34. The reader is scored at the load that `suspect` gives it now: up to 25 in 100 everyday messages, and nearly every near
    miss. What it takes wrongly there counts against the 3 in 100 of the gate together with the code's own wrong takes.

**Before the first real value** the orchestrator tries, together with the owner, the app bundle of Xinu Host with its
provisioning profile, as the Keychain group of the host key needs it (E15). Until then every key is a stand-in.

## Files

```
daemon/src/vault/{kinds,recognise,intake,items,chip,module}.ts          daemon/test/vault/
daemon/src/vault/{catch,withdraw,space-scan,holding,rest,moment}.ts, daemon/src/vault/reader/    (L80b)
daemon/src/gateway/late-words.ts, daemon/src/redact/withheld.ts         (L80b)
daemon/src/redact/                                                      (rule 18)
apps/mac/Packages/HelperCore/Sources/Vault/{Seal,Envelope,Undo}.swift   HelperCore/Tests/VaultTests/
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
| `reader.late` | integration | A reader that takes 5 seconds holds the message 2 seconds and no longer; what is open stays back, and comes back or gets its item with the answer |
| `reader.child`, `reader.sandbox` | integration | A stand-in program: it starts for the first message, ends after ten minutes, with another file, too little memory or three failures it is not asked; in the sandbox it reaches no network and no file of the owner |
| `catch.quote` | integration | A quote that is in the message is taken and purged everywhere rule 31 names; one that is not, a message of another thread and a message that is not the owner's do nothing |
| `catch.seen_once` | integration | The item names the provider and the time, and the canary of that value is in no store afterwards |
| `catch.purge`, `catch.kill` | journey | A question, an approved action and a long result lose the value too; a kill before and after the write leaves it in one place or the other, never in both |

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
| What the owner types into a field of a composed screen (`POST /views/{id}/act`) passes the redactor alone. It goes through `Intake.take` before it is stored or sent | L90b |

What L80b leaves to others:

| What | Lane |
|---|---|
| Done: `llama-server` lies in the signed app, and the installer puts the model (2.74 GB) at `/Library/Application Support/Xinu Bot/models/` (R-299a). Without it Health says so | L33 |
| A catch also takes the value out of drafts and trackers and of what the web cache kept, each when its lane has its table: `Withdrawals` in `vault/withdraw.ts` is the one place. What memory made of the message goes by memory's own purge (`daemon.caught`) | L13, L16, L24 |
| Words that a bot wrote into a file under `home/` before the catch stay in that file | L11 |
| Undo of a caught item puts the words back into the message alone; answers and results keep the stand-in | L81 |
| `text_digest` and `target_key` of an action, and the digest in the audit row of an approval, stay after a catch, as they stop the same thing from being sent twice. Made with a key of the host, nobody could try guesses against them | L05, L06 |
| A login with the field `longer` tries `password` first and `longer` after it, and with `hint.reads` that one alone; a hint with `doubtful` lets the bot ask where the password ends. Nothing signs in with either yet | L18a, L81 |
| The choice of rule 27f on the card of an answered question, and on the page of the item beside the two readings | L81a |
| The page of an item says once which providers saw it (`seen_by`), and an item "Held back" has a line that says why | L81 |
