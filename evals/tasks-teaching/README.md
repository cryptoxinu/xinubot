# Taught tasks: dictations and requests

Both sets are the builder's own.

- `dictations.yaml`: 30 teachings as speech becomes text. `daemon/test/tasks/dictations.test.ts` says each of them to a
  whole daemon and holds the first answer to R-371: the right parts, nothing that the owner did not say, in time. The
  writer is scripted: in some answers it makes things up, in one it changes the words, and five times it gives none, so
  the figure is that of the code and says nothing of how well a model writes. At the first try 27 of 30 were right; the reader then learned "check Ticketry" and
  "look on Homefinch" without a comma before them, and all are.
- `requests.json`: 8 taught tasks, 50 requests in other words that fit one of them, and 50 that fit none (R-375). Which
  one is meant is the model's to say. `daemon/test/tasks/pick.test.ts` proves that it is shown each task, that its pick
  runs, and that code starts none by itself. How well a real model picks is measured by `evals/live/tasks/pick.live.ts`
  alone, the suite `task-picks` of the workflow `live.yml`: at least 48 of 50, and at most 1 of the other 50.

The tasks K49 and K50 of `06-verification.md`, section 4.19, are in `evals/src/tasks/taught.ts`.
