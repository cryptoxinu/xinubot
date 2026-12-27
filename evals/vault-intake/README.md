# Vault intake: what is recognised as a secret

The measurements behind lane L80 and spike E15: how much of what an owner types, pastes or dictates code can recognise as
a secret before anything is stored or sent to a model, and what a small model on the host adds. All data is made up.
The rules ship: they moved to `daemon/src/vault/`, and the sets are run on that code (`intake.sets`). The table below is
the study's, whose own version is in the history of `recognise.ts`.

## The one command

`XINU_READER_DIR=<folder> node evals/vault-intake/taken.ts <file>` reads a file of messages and prints for each what went
to the vault, as the daemon has it: every message goes through `Intake.take`, the one call that reads a message with the
ones before it, with the real rules, the real reader and a store of its own that is removed at the end. The folder holds
`llama-server` with its libraries and the model, both named in `tools/pinned-tools.json`.

The file has one message a line, or is a JSON list of them:

    {"id": "7", "before": ["the code for the shed changed", {"role": "bot", "text": "To what?"}], "text": "4471", "values": ["4471"]}

`before` may be missing, one text or a list, oldest first; a plain text there is the owner's. `values` may be missing: the
secret parts of `text` word for word, `[]` for a clean one. Then the end says how many were missed and wrongly taken.

Each message gives one line of JSON: `vault` (kind, title, who found it, the fields, and the words that are gone),
`stored` (the message as a model sees it), `dropped` (codes of a sign-in, kept nowhere), `how` (`code`: the reader was not
asked, `read`, or `unread`), `ms`, and `late` when it took longer than the two seconds that a message waits. The figures
come at the end on the other channel; with a message that nobody read the command ends with 1. `--code` leaves the reader
out. `set:<name>[,<name>]` in the place of a file is one of the sets here.

With `--steps` it writes what steps 1 to 4 leave of each message, as `evals/live/vault/steps.json` holds it for the hard
kinds. There the model that answers gets them, with the prompt and the tool that ship, and the gate is held over steps 1 to
5. It costs money and runs in the workflow `live.yml` alone:
`node evals/src/live.ts --suite vault --cap 5` says how much, and sends nothing. **It has not run yet.** Steps 1 to 4 leave
10 of 161 values there and take 4 of 137 clean messages wrongly, with the rules made in view of these sets.

`XINU_READER_DIR=<folder> node evals/vault-intake/hidden.ts <set.json>` reads a set that is kept outside the repository and
prints numbers and kinds alone, so that its run may be public. `--detail <file>` writes the words of each fault for who keeps
the set. It also says what `taken.ts` does not: a value that is taken in part, and one that the vault holds with words or
signs that are none of it. On Linux the reader runs without the sandbox and the graphics part, for what it finds and not
for its times.

`node evals/vault-intake/reader-times.ts` says how long a start and each message take, and the memory.

## The study

`pnpm test:area vault-intake` runs the hermetic part. The reader of the study is macOS's own on-device model:
`swiftc -O -o read apple/read.swift`.

| Command, in this folder              | Gives                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `node run.ts dev`, `held`, `check`   | The redactor of today and the code recogniser on one set; `DETAIL=1` lists misses |
| `node run-reader.ts <read> held`     | Code, then the on-device model for the messages code hands over                   |
| `node run-reader.ts <read> held all` | The same with every message given to the model                                    |

## The sets

| Set                         | With a secret | Secret values | Without | Used for                                                                              |
| --------------------------- | ------------- | ------------- | ------- | ------------------------------------------------------------------------------------- |
| `dev`                       | 86            | 106           | 90      | Working out the rules                                                                 |
| `held`                      | 85            | 108           | 89      | One run with the first rules; then the second round of rules was made from its misses |
| `check` (`corpus-check.ts`) | 55            | 64            | 55      | Written after that run and before the second round; one run, no rule changed for it   |

| `dev`, `kept` of L80b (`corpus-reader.ts`) | 60, 59 | 65, 62 | 73, 72 | The reader's question and its rules were worked out on `dev`. `kept`: one run at the end |
| `hard`, `hard-kept` (`corpus-hard.ts`) | 46, 46 | 46, 46 | 47, 47 | Spoken, split over messages, named by the message before, in a mail, German, Spanish. `hard` was run once unseen and then worked on; `hard-kept`: one run at the end |
| `last` (`corpus-last.ts`) | 45 | 45 | 60 | Written after rules had been repaired with the two kept ones in view; one run, then in view as well |
| `round`, `round-kept` (`corpus-round.ts`) | 60, 87 | 81, 115 | 65, 90 | The hard kinds alone: in pieces, several at once, told in passing, a plain word, a bare answer. `round` was worked on; `round-kept`: one run with the rules frozen, then in view |
| `fresh` (`corpus-fresh.ts`) | 50 | 63 | 60 | Written after the rules were frozen, committed before its one run, then in view |
| `everyday` (`corpus-everyday.ts`) | 28 | 31 | 32 | After the third round: messages of every day, with parcel numbers and bare answers among them. A commit of its own before its one run, then in view |
| `orders` (`corpus-orders.ts`) | 32 | 32 | 24 | An order behind the password, and the value in the next sentence. A commit of its own before its one run, then in view |

In `taken.ts` the sets of the study are `old-dev`, `old-held` and `check`.

The messages are typed, pasted, dictated (no signs, numbers as words), misspelt, mixed with other talk, with several
secrets at once, in four languages, and some name nothing ("spotify: dana.k / ..."). The clean ones talk about
passwords without giving one, carry order, flight and invoice numbers, sizes, times, slashes, code and addresses.

A secret counts as found only when every character of it is gone. A clean message counts as a false catch when
anything is taken from it. For the study the commits show the order: both sets before the rules that were run on them. For
L80b they do not: `corpus-hard.ts` and `corpus-last.ts` came in one commit with changes of the rules, so that they were
written and run before those changes is the word of who built it. `corpus-fresh.ts` has a commit of its own before its run.
A part of `round-kept` was seen by its builder in a wrong print before the end; no rule was made from it, and `fresh` was
written because of it.

## Results

Missed and false are for each 100 secret values and each 100 clean messages.

| Run                                                     | Set                               | Missed | False |
| ------------------------------------------------------- | --------------------------------- | ------ | ----- |
| The redactor as built (and what it finds is lost)       | `held`                            | 83.3   | 1.1   |
| Code, first rules                                       | `dev`, which they were made on    | 0.0    | 0.0   |
| Code, first rules                                       | `held`, unseen                    | 7.4    | 4.5   |
| Code, then the on-device model for what code hands over | `held`, unseen                    | 3.7    | 4.5   |
| Code, then the on-device model for every message        | `held`, unseen                    | 3.7    | 9.0   |
| Code, second rules                                      | `check`, unseen                   | 6.3    | 1.8   |
| Code, then the on-device model for what code hands over | `check`, unseen                   | 3.1    | 1.8   |
| Code, second rules                                      | `held`, which they were made from | 1.9    | 0.0   |

| Code, as the daemon has it (L80a) | `dev`, `held`, `check` | 0.0, 0.9, 3.1 | 0.0, 0.0, 0.0 |

The last row was measured with all three sets in view, so it says that nothing got lost and not how the rules do on
unseen text. `results/` holds the output of each unseen run. The on-device model took 0.55 seconds for a message at the median and
1.3 at the 95th percentile, refused one message in 328, and holds no memory of ours while it rests. Code handed it 8 in
100 clean messages.

## Results of L80b

Code and the reader of the daemon (Qwen3.5-4B), each set as it was **first** read, unseen:

| Set                        | Missed                        | False             |
| -------------------------- | ----------------------------- | ----------------- |
| `hard`                     | 9.8 (4 of 41, as it was then) | 6.8 (3 of 44)     |
| `kept`                     | 0.0 (0 of 62)                 | 5.6 (4 of 72)     |
| `hard-kept`                | 6.5 (3 of 46)                 | 4.3 (2 of 47)     |
| `last`                     | 8.9 (4 of 45)                 | 5.0 (3 of 60)     |
| `round-kept`, second round | **18.3 (21 of 115)**          | **7.8 (7 of 90)** |
| `fresh`, second round      | **4.8 (3 of 63)**             | **1.7 (1 of 60)** |
| `everyday`, third round    | **0.0 (0 of 31)**             | **0.0 (0 of 32)** |
| `orders`                   | **0.0 (0 of 32)**             | **4.2 (1 of 24)** |

Of `orders` code alone missed 6 of 32 and took nothing wrongly. In two of its messages words of the order went to the vault
beside the password, which these figures do not count. That was repaired afterwards.

**A set that the builder never saw** says more. The auditor's, read once after the second round, with 0.6 seconds at the
median and 1.3 at the 95th percentile (of the hard kinds 0.5 and 1.4):

| Hidden set                | Missed           | False            |
| ------------------------- | ---------------- | ---------------- |
| Messages of every day     | 0.6 (1 of 167)   | 4.0 (6 of 150)   |
| The hard kinds alone      | 8.0 (17 of 212)  | 8.3 (15 of 180)  |

The third round repaired two classes of its wrong takes, the number of a parcel and a bare answer to a question that asked
for no secret, and made no more rules for plain words. What is left of the hard kinds is the work of step 5 (R-538).

The third hidden set of the auditor, read once after the third round (333 ms at the median, 761 ms at the 95th percentile,
none late or unread):

| Hidden set, the third                                   | Missed             | False            |
| ------------------------------------------------------- | ------------------ | ---------------- |
| Messages of every day                                   | 2.4 (4 of 166)     | 2.0 (3 of 150)   |
| The hard kinds alone                                    | 17.9 (45 of 251)   | 9.4 (17 of 180)  |
| The same without corrections and values of one character | 16.0 (33 of 206)   | as above         |

In 23 of the 49 misses code never gave the message to the reader. The bar for messages of every day is missed by one value;
R-550 says what follows from it. Since then the short names of a list of recovery words, and an answer to a question that is
asked as yes or no, are found or read. **Two messages of the sets changed sides with R-551:** "my account no. is …" in
`check` and "meine Kundennummer …" in `round-kept` count as clean now. The tables of older rounds have them as secrets.

And all of them with the rules as they were at the end of the third round, in view, so this says only what a repair can reach:

| Set                                        | Missed          | False          |
| ------------------------------------------ | --------------- | -------------- |
| `dev`, `kept`, `hard`, `hard-kept`, `last` | 0.8 (2 of 264)  | 1.7 (5 of 299) |
| `old-dev`, `old-held`, `check`             | 0.0 (0 of 278)  | 1.3 (3 of 234) |
| `round`, `round-kept`, `fresh`             | 6.2 (16 of 259) | 2.3 (5 of 215) |

A value counts as missed also when only a word between its parts stayed ("turn to [vault] then back to [vault]").

**So the gate of 2 missed and 3 false in 100 is not met on unseen text.** On the builder's own sets of the second round it
missed about 5 in 100 on messages of every day and about 18 on the hard kinds. The sets that were worked on stand at 0 to 6, so the rules know those kinds and not all
that people write.

In the second round code asks the reader about each place that it would have held back, one by one, and the reader can
drop what code took by a word alone. What the one run then showed was repaired where it was a fault: only the last sentence
of a question of the bot was told to the reader, a plain word after "room" or "desk" passed for the number of one, and a word
that the reader had named together with what it opens was given up when it looked at the word alone.

**What stays is the limit of a model of 4 billion parameters.** Asked whether a plain word is a secret, it says so with
0.3 to 8 in 100 for "candlelight", "dinosaur" and "Regenbogen", where a real password mostly has more than 90, and as much
for names that are none. No bound between them separates the two. The last kinds: a plain word told in passing, two of a list
without a word that names them, a single digit "at the end", and `please` or `password` as the password itself.

On a Mac under heavy load (300 to 1000) a message took 302 to 535 ms at the median, 0.9 to 1.1 seconds at the 95th
percentile and 2.8 at most. The program holds 3.3 GB resident, of which 860 MB are its own and the rest is the file of
the model, which the system can drop. A first start took up to 27 seconds then. `llama-server` keeps up to 8 GB of
past prompts by default, which had it ended over and over by our limit; it is started with `--cache-ram 0`. At rest
there is no program. Of 30 short everyday messages five go to the reader, of ten long ones one.

**What one password costs in a long history** (LC-39), measured once with `history.ts` on 20,000 messages, on a Mac of
GitHub's (M1, three cores): an ordinary message is stored after 29 to 58 ms. A password that stands nowhere else takes 0.6
seconds, one that is an ordinary word 0.3. One that stands in 500 other messages takes 2.9 seconds, and for 2.5 of them in
one stretch the daemon does nothing else, as all of it is one transaction.

A text from outside can steer the small model, and what it reaches is this: words of its own message are marked and lie
in the vault with Undo, or the reader stays silent about that message. What code finds goes out all the same.

## What follows

1. **The gate of 2 missed and 3 false in 100 is not met on unseen text in this round**: 3.1 to 3.7 missed. Each set is
   small, so one message moves the figure by 1 to 1.5; the direction is clear all the same. Code alone is not enough,
   and the second reader halves what code misses without one more false catch.
2. **The second reader gets only what code hands over.** Given every message it finds nothing more and takes twice as
   much wrongly.
3. **What stays missed** is of three kinds: a plain word as the value ("security answer for the bank: ..."), a spoken
   value with nothing but words in it, and a value with nothing beside it that names it. No form marks these; the
   model that answers the owner sees them once and hands them back (rule R-311).
4. **What is taken wrongly** is a number after a word such as "alarm" or "door". Units, times and the words before a
   reference ("employee ID", "invoice") removed most of it in the second round.
5. **Faults of the built redactor**, for L80 to correct there: it takes the name of a function for a value
   (`password = input(...)`), a word about a value for the value (`password: required`), and it reads a card in the
   grouping 4-6-5 on into a digit that follows and then fails the check.
6. **Afterwards**, on all 334 clean messages: taking every value that was made to be a secret (letters with digits and
   a sign or a capital inside) wherever it stands costs no false catch and removes two of the four misses of `check`.
   That choice was made with `check` in view, so it is a proposal for L80 and no result.

The gate of L80 is therefore a set that its auditor writes and its builder never sees.

The fourth hidden set, of 2026-12-27, by somebody who had built none of it. Before it was frozen they had read the rulings
and the brief of the lane, the kinds of LC-38 among them, and neither the code nor the sets here. The code read it twice, as
the first run ended without the reader, and the reader once, at 33dd77a21, on Linux; no message was left unread:

| Hidden set, the fourth                                 | Missed           | In the vault with more than the value | False            |
| ------------------------------------------------------ | ---------------- | ------------------------------------- | ---------------- |
| Messages of every day, with the reader                 | 0.4 (1 of 228)   | 4.8 (11 of 228)                       | 4.0 (4 of 99)    |
| Clean messages that name a secret or carry a number    |                  |                                       | 7.2 (7 of 97)    |
| The same by code alone: every day, both sorts of clean | 6.6 (15 of 228)  | 3.9 (9 of 228)                        | 1.5 (3 of 196)   |
| Values built to be taken in part (LC-38)               | 4.8 (5 of 105)   | 1.9 (2 of 105)                        |                  |

The bar of R-550 for misses is held. That of 3 taken wrongly in 100 is not, and the reader makes most of those. **What the
column in the middle counts is new:** the message shows a stand-in and the vault holds a password that opens nothing, as the
full stop of the sentence or the next words are in it. All 11 are passwords, out of 78. Of the values of LC-38 7 were taken in
part: a sign at the beginning or the end, and a letter that stands apart from its number.

**One password in 20,000 messages (LC-39),** measured with `history.ts` on GitHub's Linux, twice: stored after 0.5 s when it
stands nowhere else and after 2.1 s when it stands in 500 other messages, of which the daemon does nothing else for 1.8 s in
one stretch. A plain message takes 0.04 to 0.09 s. `vault.long_history` holds that all older messages lose the value and that
no other one changes.

## Where a value begins and ends (`edges/`)

The builder of the repair (`CHANGES.md`, 1365) did not see the fourth hidden set, only the kinds of its faults. `edges/` has
nine kinds, each in English, German and one more language: a full stop behind the value, words behind it, words in front of
it, a user name with its password, codes with signs and letters, several at once, bank details, things that open nothing, and
words that are taken along. The rules were made on `dev`. `kept` was read with the old rules, and once with the new ones when
the last rule was written; no rule was made from it. **The same builder wrote both sets and the rules**, so the figures say what the
repair reaches and not how it does on the words of others. `node evals/vault-intake/edges/set.ts dev` prints a set for
`hidden.ts`. With the reader, on Linux, before and after:

| Set of the edges | Missed                | Kept in part     | In the vault with more than the value | Taken along | False                               |
| ---------------- | --------------------- | ---------------- | ------------------------------------- | ----------- | ----------------------------------- |
| `dev`            | 26 of 331, then 2     | 9, then 0        | 26, then 0                            | 6, then 1   | 32 of 270, then 6 (2.2 in 100)      |
| `kept`           | **16 of 156, then 0** | 10, then 0       | **19, then 5 (3.2 in 100)**           | 1, then 0   | **19 of 135, then 12 (8.9 in 100)** |

The clean messages are look-alikes on purpose, with a gate, a year or the name of a network in each, so they are harder than
those of every day. What is left of them in `kept` belongs to the kinds words behind (6 of 15), things that open nothing (4)
and words in front (2). Four of the five values with too much stand in lists of several. With the reader the older sets
`kept`, `hard`, `hard-kept`, `round` and `fresh` have the same misses and wrong takes as with the rules before. By code alone,
on all thirteen, five more values are found and one less (a password behind the name of its network, which the reader finds),
and no clean message is taken more.

`XINU_READER_SAID=<file>` writes down what the reader says, by a digest of each question. `XINU_READER_KNOWN=<file>` asks
it only what is not there yet, and `--again` runs no model at all. So a changed rule is measured in a minute.

**One password in 20,000 messages, again** (`history.ts` on GitHub's Linux, the value in 500 others): the message is stored
after 0.4 s in the place of 1.5, and all is clean after 5.8 s, behind it. The daemon does nothing else for 82 ms at most, in the
place of 1,282; a plain message on the same machine takes 44 to 49 ms of the same kind. The first message after a start has
0.45 s of it whatever it says, as the phrases that memory looks for are compiled then.
