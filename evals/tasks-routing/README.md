# Where the owner's sentences go

Sentences for the one call that reads a sentence, `readSentence` in `daemon/src/tasks/route/read.ts`. They are the
builder's own. The gate of R-374 uses another set of 200, which the auditor wrote and the builder has not seen.

**What counts is "sure and wrong", and it is 0 (R-529).** Code acts alone only where a closed form takes the whole
sentence, and hands every other one to the model that answers. Of the 712 sentences here code is sure of 74: 51 it keeps
or does by itself, and of 23 it is sure that they teach nothing. None of them is wrong. `daemon/test/tasks/sure.test.ts`
also makes some thousands of sentences, from templates, objects, fillers and typing errors whose home is known, and
allows none that is sure and wrong.

**These sets hold single sentences, and people write several.** A sentence that is right alone can be wrong beside
another: a question, "scrap that", or "translate this:". `daemon/test/tasks/beside.test.ts` makes 5,000 messages of two
and three sentences, and allows none that is sure and wrong there either.

**These sets say little about sentences that nobody has seen.** The reader was changed for each of them. On the
auditor's first 180 its earlier form was sure and wrong in about 22, though all sets here were right. So the guess that
the table below measures is only what the model gets as a hint.

With a model in the loop the sets run as the suite `task-routes` of `live.yml`: 200 of these sentences, at least 190 in
their home, and none where code was sure and wrong. `node evals/live/tasks/route.live.ts <file>` takes another set in the
same form; its list `known` names the tasks that are there. No real model has been measured yet, as there is no key.

Every call of the model counts. A sentence that goes to two homes is wrong, though one of them is right, and so is a call
that the tool would refuse. **What memory, the vault and routines keep is not measured here:** of such a sentence the
suite only sees that no task and no rule takes it.

**One run cannot ask everything.** All 200 sentences to all four providers cost about 13 dollars, and a run may spend 5.
`pnpm evals:live --suite task-routes --cap 5` sends nothing and lists the runs that are needed, each with its cost: six
now, one for each provider and two where one half is enough for a run. Each of them says its cost again before the first
request, and refuses to begin when it could not end. A run leaves a file with counts and no sentence;
`gh run download <run> --dir <folder>/<run>` fetches it, and `node evals/live/tasks/route.sum.ts <folder>` adds all of
them up to one table and one verdict over the 200. A part that is missing, broke off, or is of another commit or set is
no pass. A part that was started again counts with its worst try, so nobody can repeat it until it is good.

- `acts.yaml`: what takes away, renames or takes back.
- `traps.yaml`: what looks like teaching and is not, or belongs somewhere else than its first words say.

The reader was made to fit `sentences.yaml`. Each of the others was written afterwards and measured once before the
reader was changed for it. The figures are of the guess, right or wrong, and not of what code does by itself:

| Set                                   | Sentences | Guess right at the first try | Now      | Code is sure of |
| ------------------------------------- | --------- | ---------------------------- | -------- | --------------- |
| `sentences.yaml`                      | 200       | 172                          | 200      | 17              |
| `sentences-2.yaml`                    | 175       | 159 (91%)                    | 174      | 10              |
| `sentences-3.yaml`, harder on purpose | 100       | 84 (84%)                     | 99       | 1               |
| `sentences-4.yaml`                    | 100       | 98 (98%)                     | 100      | 10              |
| `acts.yaml`                           | 30        | not measured                 | 30       | 0               |
| `traps.yaml`                          | 107       | not measured                 | 65 (61%) | 13              |

The last column counts what code keeps or does by itself. The traps show what the guess is worth where the first words
mislead, and why nothing is done on a guess.
