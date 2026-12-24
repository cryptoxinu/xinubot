# Where the owner's sentences go

Four sets of sentences for the one call that reads a sentence, `readSentence` in `daemon/src/tasks/route/read.ts`. They
are the builder's own. The gate of R-374 uses another set of 200, which the auditor wrote and the builder has not seen.

The reader was made to fit `sentences.yaml`. Each of the others was written afterwards and measured once before the
reader was changed for it, so its first figure says how the reader does with sentences nobody tried on it:

| Set | Sentences | Right home at the first try | Now |
|---|---|---|---|
| `sentences.yaml` | 200 | 172 | all |
| `sentences-2.yaml` | 175 | 159 (91%) | all |
| `sentences-3.yaml`, harder on purpose | 100 | 84 (84%) | 99 |
| `sentences-4.yaml` | 100 | 98 (98%) | all |

These are figures of the words alone. Where the reader is not sure of a sentence, the model that answers decides in the
turn it runs anyway.
