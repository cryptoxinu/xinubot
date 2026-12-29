# L98. How the owner decides

| | |
|---|---|
| Phase | 5 |
| Size | L |
| Needs | L06, L12, L13a, L19a, L21, L25a |
| Unblocks | nothing |
| Branch | `lane/L98-knows-me` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot that is told to do a task does it the way the owner would have done it. Memory knows what they said and the voices
know how they write; this lane adds how they decide: which times they take, which price, whom they answer at once, what
they turn down. They see it on one page and can put it right.

## What was there before (December 28, 2026)

| Act of the owner | Learned by | Reaches a run through | Gap |
|---|---|---|---|
| Says a fact, a decision, a liking | `memory/pass` (L12), rows of `facts` | `volatile.recall`, by likeness to the message | none |
| Says "from now on", "always", "never" | `tasks/teach` (L89), standing rules | `volatile.task`, `owner.standing` | none |
| Edits a draft | `voices/style-events` (L13) | the writer of the next draft; a card rule after three | how much shorter or longer is not said |
| Throws a draft away, or lets it lapse | a row of `style_events` or `drafts` | nothing | who gets no answer is not learned |
| Says "not like that" | `skills/learn` (L27), twice and more, weekly | a proposal for a skill | the next run does not hear of a single one |
| Approves or declines a card | a row of `approvals` | nothing; only "From now on" makes a mandate | **not learned** |
| Chooses among options | the card; facts in the words of the answer | recall, if it was a fact | **not learned**; the same is asked again |
| Takes or refuses times and prices | rows of `actions` and `cards` | nothing | **not learned** |
| Presses Undo | the undo itself | nothing | **not learned**, and the press leaves no trace |
| Takes over at a computer | `run.state` | nothing | **not learned** |
| Answers somebody at once or never | times of drafts and mails | nothing | **not learned** |
| Accepts or rejects a suggestion | `proposals` | the same one does not come again | the kind of thing is not learned |
| Wants less of something | `attention_rates` (L91) | the bell | none |

## In scope

- Reading those acts, and from them a few plain sentences by area (scheduling, spending, priorities, tone, asking) and by
  person, each with its evidence, its date and how sure it is.
- What the owner says about it themselves, kept by memory and by nothing else.
- The block in the notes of a run, the true reason after "why did you do it this way?", one question where the acts go
  two ways.
- The page "How I do things", the first talk, the look at past mail, the figures of the week, the evaluation.

## Out of scope

| Not here | Owner |
|---|---|
| Any right, any signature, any card less | L06, L42 |
| The words of a draft | L13 |
| Rules in the owner's words, skills | L89, L27 |
| A second memory | nobody |

## Interfaces

- `daemon/src/ways/`: `signs.ts` and `answers.ts` (acts to signs), `earlier.ts` (answers of before), `everyday.ts` (which
  of them other bots may know), `run.ts` (what a run gets), `derive.ts` (signs to ways), `words.ts` (the sentences),
  `choose.ts` and `block.ts` (what reaches a run),
  `asking.ts` (the question and the first talk), `past.ts` (past mail), `measure.ts`, `page.ts`, `module.ts`.
- Prompt: `volatile.ways`, "How the owner decides", at most 300 tokens.
- Tables (migration 0270), ids, codes and numbers alone, all `metadata`: `way_marks` (what the owner said of a way or an
  area: removed, off, asked; and of an answer, whether it was read as everyday), `way_presses` (that an Undo was
  pressed), `way_uses` (what a run was given, 62 days),
  `way_past` (how fast a mail was answered, and to whom; no word of it). Migration 0271 has indexes, and `devices.lost`.
- Facts of kind `preference` with a predicate `way/<key>`: what the owner says themselves.
- `MemoryService.writeIn(t, f)`: `write` in the transaction of the caller. `isSensitive(r, text)`: whether a text says what
  stays with the bot that was told (R-292). `staysWithOne(r)`: whether it is for that bot alone whatever speaks for sharing
  it (R-291). `onAnswers(sink)`: which answers on cards the reading of a message is to look at, and what it found.
- `POST /devices/{id}/revoke` takes `lost`.
- Gateway: `onOwnerPress(fn)`, told in the transaction of an answer to a notice.
- Routes: `GET /ways` (`space`), `POST /ways` (`act`: `correct`, `remove`, `restore`, `clear`, `area`,
  `talk`, `past`).

## Behaviour

1. **Only the owner's acts.** A sign is an answer, a signature, a press or a send from a device in the owner's hand. What a
   bot did alone and what others wrote is none. No model reads anything for a sign. What was done on an old phone counts on
   when that phone is put away. When it is removed as lost, or was never theirs, nothing of it does.
2. **Nothing is copied.** Signs are read from the rows that hold the act, each time, for the last 180 days. What is purged,
   forgotten, taken back with a device or gone with an account is no sign from then on, in that moment. Before a
   run only the kinds are read that its words can need: a message waits less than 50 ms. The limits stand for each key, so
   that a habit of every week is found beside hundreds of other acts: of one tool and operation the newest 60 and 3 of every
   two days before them, of one person the newest 16 meetings, drafts and edits, of the other kinds the newest 300. Acts
   that the policy let a bot do by itself take up none of it.
3. **A chat that is private to a device teaches nothing.** Nothing of one space is read in another.
4. **How sure.** The weight of a sign halves in 60 days. `sure` from a weight of 4 with 85 of 100 one way, `likely` from 2.5
   with 70. Less is no way, and nothing is said of it. Three signs in a row the other way end one at once.
5. **Two ways.** With 6 signs or more and neither side at 70, the owner is asked once, on a card with choices, in the chat
   of the last act; never twice for the same key, never two such questions in one week. The same when what they said is
   contradicted four times since.
   What teaches nothing: an order of theirs, as a yes to what a bot wanted; a draft that lapsed; an answer about
   cancelling, returning or a refund, on prices and times; an answer that says both yes and no.
6. **What the owner says wins** over what their acts show, for the same key. It is a row of memory and nothing else.
7. **What reaches a run**: only ways of its space, only of an area its task touches, only of a person its task names, at
   most 6 and 300 tokens; with them the answers given before to the same question, at most 2, and corrections of the same
   thing, at most 2. A correction stays with the bot that was told. Of an answer the other bots of the space
   know only (a) one of the card's own options that says nothing sensitive, or (b) the owner's own words when the reading of
   their message, which runs anyway, says in a field of its own that they are everyday and say only what was asked. Without
   a reading, in doubt, or when the field has another form, the answer stays with the bot that asked. "Only you", a secret,
   and what memory keeps as sensitive or for some bots alone win over both, and are not sent to that reading at all. The
   lines have the labels of their card and `memory:<space>:owner`, which no standing order covers: before they go to
   somebody else the owner is asked. Only the last answer to a question holds. One that may not be told lets no older one
   come back. A bot that may not read the facts of the space gets
   none. Where nothing is known the notes hold nothing: the bot decides sensibly and says what it did.
   **An order stands above it.** The first sentence of the block says so, and what would only hold back the very thing that
   they ask for is not in it: that they said no when a bot wanted to do it by itself, that they turned somebody down whom
   they want to meet now, or left somebody waiting whom they write to now.
8. **It gives no right.** The block says so, and nothing in `policy/` reads this module. A way can be told to the owner as
   something for "From now on"; the card and the signature stay.
9. **Why.** After "why did you …" the notes hold what this bot was given for its run before in the chat, with the evidence
   as it was then and without a fact that is kept from it, or that it was given nothing. The bot says that, or its other
   real reason. What was removed, switched off or forgotten since is not named, only that there was something.
10. **The page.** Each way with its evidence, one tap to correct, to remove (it is not learned again until they bring it
    back), and a switch for each area. An area that is off is neither read, shown to a run, found by a search of memory nor
    asked about, and an answer of before that speaks of it is not used. What they said and remove leaves memory too.
    The answers and corrections of before that a run can get stand there as they were said, and are removed one by one.
    "Remove everything" takes all of it, what they said, the risks that they know and what past mail taught; from then on
    only what they do next counts. The switches and the figures stay.
    A risk that they know (R-699, point 6; kept by memory as `way/risk:…`) has its row there too, also when its area is
    off, as it holds all the same. It is only removed, and then a bot says it once more. This module tells no run of it.
11. **The first talk** begins only when the owner taps it: ten questions, one at a time, each with choices, "Skip" and
    "That's enough". Each answer is what they said (6).
12. **Past mail** is read only when they tap it: heads of the last 60 days, at most 400 for each account. Kept is who, when
    and how long it took. Written by a program, sent to many, or by nobody in their address book: left out.
13. **No conclusions** about health, beliefs, money troubles or the like: the keys are a fixed list in code.
14. **The figures of a week**: drafts sent without a change, suggestions accepted, questions asked twice.

## Files

`daemon/src/ways/`, `daemon/src/store/migrations/0270_how_the_owner_decides.sql`, `0271_what_they_did_by_time.sql`,
`daemon/test/ways/`, `evals/ways/`, `apps/shared/Packages/XinuFeatures/Sources/Ways/`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `ways.derive` | unit | 4, 5, each kind of key, and its end |
| `ways.signs` | integration | 1, 2, 3 on the real store |
| `ways.choose`, `ways.order` | unit | 7, also with an order that leaves a way its place |
| `ways.earlier` | integration | 7, 9 and 10 for the answers of before: whose they are, forgotten, off, removed |
| `capture.on_cards` | integration | 7: one request, the field of its own, every other form of it is a no |
| `policy.owner_words` | integration | 7: a standing order does not cover the label |
| `daemon.ways_everyday` | journey | 7: three answers over HTTP, the reading, and what a second bot is told |
| `ways.fast` | store | 2: 18,000 acts, 2,700 drafts and 1,500 questions, in milliseconds, weekly habits beside them, and no search walks a table |
| `ways.words` | unit | names of others as names alone |
| `ways.question` | integration | 5, 6 |
| `ways.talk` | integration | 11 |
| `ways.past` | integration | 12 |
| `ways.measure` | integration | 14 |
| `purge.account` | store | a removed account takes at once what its past mail taught, and that of another one stays |
| `daemon.ways` | journey | acts over HTTP to the request of the next run, the page, why, purge |
| `daemon.ways_killed` | journey | 11 over a kill in the middle |
| `daemon.ways_past` | journey | 12 from the tap to the run, over a played mailbox |
| `ways.foresee` | evaluation | an invented owner, 30 examples, with and without this |

## Gate

`pnpm lint`, `pnpm typecheck`, `pnpm codegen:check`, `daemon/test/ways/*`, the isolation, kept and purge suites; the page
in light, dark and largest text on a phone and a Mac.

## Audit notes

Try to make a way out of what somebody else wrote; to see one of Personal in Work; to see one about a person in a task for
another; to get past a card with one; to bring back what was removed or purged.

## What it does not see

- **After "forget that"** an answer or a correction is left out when it was named itself, or when it says the forgotten
  value. Said in other words ("the place by the harbour"), or shorter than 4 characters, the value is not recognised in it.
  Each answer and correction stands on the page with its own Remove.
- Said later, "keep that to yourself" does not take an answer back that another bot has had already.
- After a restore from a backup that is older than the loss of a phone, that phone counts as an old one until it is removed
  as lost once more.

## Defaults for open points

The numbers of 4, 5, 7 and 12 are named constants in `daemon/src/ways/`. They are choices and not measurements; `ways.foresee`
is where to look when one is changed.

## What the evaluation measured (December 28, 2026)

`evals/test/ways/foresee.test.ts`: five invented owners, 30 acts each of which 3 go against their own way, then 180 new
decisions that the acts can teach. The lines are derived, chosen and cut as in the daemon. A fixed reader follows them in
the place of a model, so the figure is about what reaches a run and not about how well a model follows it.

| Kind | With | Without |
|---|---|---|
| Time of a meeting | 67 % | 27 % |
| Day of a meeting | 80 % | 30 % |
| Length | 100 % | 27 % |
| Which of three prices | 100 % | 37 % |
| Yes or no to a price | 80 % | 57 % |
| Whom to answer first | 100 % | 47 % |
| All of them | 88 % | 37 % |
| What no act has shown | 40 % | 40 % |

In 8 of the 180 a line led away from what the owner would have done.
