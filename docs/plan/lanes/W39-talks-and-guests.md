# W39, W44, W35. Talks: their place, guests, and a question beside a job

| | |
|---|---|
| Holds | The daemon and the protocol. The screens are L25a's, on the commits of this lane |
| Changes | 1046 (W39), 1047 (W44), 1048 (W35); migration 0053 |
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

`consult_bot` asks another bot today, and its answer comes back to the bot that asked. New is that the owner calls it, by
`@name`, and hears it under its own name and face. See the rules under entry 1047.

## W35. A question beside a job

A message during a job steers the job. A side question has a run of its own beside it. See the rules under entry 1048.

## Tests

| Piece | Tests |
|---|---|
| W39 | `gateway/shelf.test.ts` (`shelf.*`), `gateway/talk-file.test.ts` (`file.*`), both through the whole daemon |

Without the change each of them is red, as the routes are not there; the rule that a card brings a talk back and the
quotation of the file are tried once more with only that line taken out.
