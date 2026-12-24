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

In `taken.ts` the sets of the study are `old-dev`, `old-held` and `check`.

The messages are typed, pasted, dictated (no signs, numbers as words), misspelt, mixed with other talk, with several
secrets at once, in four languages, and some name nothing ("spotify: dana.k / ..."). The clean ones talk about
passwords without giving one, carry order, flight and invoice numbers, sizes, times, slashes, code and addresses.

A secret counts as found only when every character of it is gone. A clean message counts as a false catch when
anything is taken from it. The commits show the order: both sets before the rules that were run on them.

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

| Set | Missed | False |
| --- | --- | --- |
| `hard` | 9.8 (4 of 41, as it was then) | 6.8 (3 of 44) |
| `kept` | 0.0 (0 of 62) | 5.6 (4 of 72) |
| `hard-kept` | 6.5 (3 of 46) | 4.3 (2 of 47) |
| `last` | 8.9 (4 of 45) | 5.0 (3 of 60) |

And all of them with the rules as they are now, in view, so this says only that nothing got lost:

| Set | Missed | False |
| --- | --- | --- |
| `dev`, `kept`, `hard`, `hard-kept`, `last` | 2.3 (6 of 264) | 0.7 (2 of 299; one repaired after it) |
| `old-dev`, `old-held`, `check` | 0.0 (0 of 278) | 0.0 (0 of 234) |

A value counts as missed also when only a word between its parts stayed ("turn to [vault] then back to [vault]").

**So the gate of 2 missed and 3 false in 100 is not shown to be met on unseen text.** What stays missed is a password of
plain words with nothing that names it, and a value whose name stands only in the message before. What stays false is a
number beside a word for a lock that means something else. Both came in kinds, and each kind was repaired after its set
had been scored.

On a Mac under heavy load (500 to 1000) a message took 150 to 280 ms at the median, 370 to 900 at the 95th percentile
and 2.8 seconds at most. The program holds 3.1 GB resident, of which 680 MB are its own and the rest is the file of the
model, which the system can drop. At rest there is no program. Of 30 everyday messages three went to the reader.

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
