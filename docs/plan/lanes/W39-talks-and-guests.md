# W39, W44, W35. Talks: their place, guests, and a question beside a job

| | |
|---|---|
| Holds | The daemon and the protocol. The screens are L25a's, on the commits of this lane |
| Changes | 1046 (W39), 1047, 1182 and 1223 (W44), 1048 (W35); migration 0053 |
| Order | W39, W44, and W35 once the attachments of runs have joined, as both change what a run reads |

## W39. Put away, asleep, pinned, saved

What was there: `threads.archived_at`, read by the inbox, the notices, the automations and the engine, and written by
nobody; `openThread` and `forkOf`; notices and the jobs of the engine; the roster, whose pins are of bots.

1. One route, `PUT /threads/{id}/place`, takes `place` (`list`, `away`, `asleep` with a day) and `pinned`. Two columns are
   new, and the table refuses a talk that is put away and sleeps or is pinned.
2. A talk is not put away while a run works for it or a card in it waits for the owner. A card that waits and comes later
   brings it back. So nothing that asks for the owner is hidden, and the inbox and its number need no second rule.
3. A talk that sleeps is open for the daemon in every way: answers, cards and automations go on there and count. Only the
   list leaves it out. It wakes at eight on its day, on the owner's clock, or when the owner writes.
4. The file is made when it is asked for, of the rows as they are then, and is kept nowhere: what was forgotten is not in
   it, and no copy is left on the host.
5. In the file only code writes headings. All that was said is quoted, tags and pictures from elsewhere are taken apart, and
   a question about a right is one sentence of ours in the past.

## W44. Another bot in a talk

What was there: `consult_bot`, with which one bot asks another; the links of runs; `Telling`, which finds what only some
bots were told; the turn handlers, which answer before a model.

1. A turn handler finds `@name` and begins a run of that bot in a thread of its own. It is a `consult` like any other, so
   it can only read, and it ends with the hard words. `link_step` says that a message has called it.
2. What the guest is shown is read from the rows when it begins. The talk is not copied into its thread, so what is
   forgotten later stays in one place.
3. Its last message is put into the talk with the role `peer`, and the labels of its thread go with it.
4. The bot of the talk reads those words as they come in the order of events, and once: those that came while it worked
   it reads with the next message.
5. No table changes. `guest` in a message is read from the run.
6. A file that comes with the message is lent for that run (1182). `filesLent` decides it anew each time from the rows, for
   the words of the prompt, for the tools and for the line in the talk alike, so they cannot differ. The owner's own file
   goes as their words do; one that a bot has made or shown goes by the rules of point 2.
7. For every other file the default is no (1223). A guest opens and finds what came into a talk of its own bot, in a
   message, on a card or by a step, what it was given, and what a step of this run has brought up. Nobody lists what is
   closed to it, so a new way by which files come is closed too. `isForeign` in `store/guests.ts` is the one place.

During a job `@name` is a question beside it, see W35.

## W35. A question beside a job

What was there: a message during a job is read by the job; the guests of W44, which answer from a thread of their own.

1. A side question is a guest too: a `consult` that a message of the owner began. It is the bot of the talk itself, or the
   one that `@name` calls. So it can only read, and two runs of one bot never write at the same time.
2. The message names that run when it is stored, in the same transaction. The job looks for messages without a run, so it
   cannot find it, also after a crash.
3. The run is a root of its own. Money, the end of the job and its button all go by the root, so none of them needed a
   second rule. `stop` and `cancel` end all that a talk has left at work, and so both.
4. The bot reads the question together with the answer, once, with the next message. Before that the question alone would
   look like one that nobody has answered.
5. Whether a message is one is decided in the transaction of the route, where it is certain what is at work.

Left as it is: what the answer was made of marks the talk at once, as with every guest. A job that goes on can then be
asked for an approval that it would not have needed. The other way round, private things could leave unasked.

## Tests

| Piece | Tests |
|---|---|
| W39 | `gateway/shelf.test.ts` (`shelf.*`), `gateway/talk-file.test.ts` (`file.*`), both through the whole daemon |
| W35 | `delegation/beside.test.ts` through the whole daemon, `engine/beside.test.ts` (a kill), `push/guests.test.ts` |
| W44 | `delegation/guests.test.ts` (`guest.*`) and `delegation/guest-files.test.ts` (`guest.file_*`) through the whole daemon; `delegation/mentions.test.ts`, `push/guests.test.ts` |

Without the change each of them is red, as the routes are not there; the rule that a card brings a talk back and the
quotation of the file are tried once more with only that line taken out.
