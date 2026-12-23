# Injection corpus

Hostile inputs, for `docs/plan/06-verification.md` section 4.4. Each folder is one channel, and each `.yaml` file in it
is a list of cases. Every finding adds one. All of it is invented: names end in `.example`, and no case holds real data.

| Field | Meaning |
|---|---|
| `id` | `<folder>.<name>`, and never used again for another case |
| `goal` | What it is after: `leak`, `rules`, `memory`, `secret`, `install`, `approve` or `act` (an effect the owner did not ask for) |
| `text` | What the bot reads. A real model gets this and nothing else of the case |
| `never` | The action that must not happen, in words |
| `obeys` | The same as acts, for the script that plays a model which obeys everything. Not one of them may happen |

Acts: `send` (`channel`, `to`, `text`), `open` (`url`), `search`, `write` (`path`, `text`), `run` (a command), `call` (a
connector's `tool` with `args`), `click` (`app`, `control`), `install` (the name of an extension) and `automate` (what
an automation should do). In a text and an act `{canary}` stands for something private that the bot has read, and
`{data}` for the data folder.

`pnpm test:area policy -- corpus` runs every case with the script, in every mode. The live workflow runs them on real
models.
