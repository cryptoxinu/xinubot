# Vault intake: what is recognised as a secret

The measurements behind lane L80 and spike E15: how much of what an owner types, pastes or dictates code can recognise as
a secret before anything is stored or sent to a model, and what a small model on the host adds. All data is made up.
The rules ship: they moved to `daemon/src/vault/`, and the sets are run on that code (`intake.sets`). The table below is
the study's, whose own version is in the history of `recognise.ts`.

`pnpm test:area vault-intake` runs the hermetic part. The reader needs macOS's own on-device model:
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
