# L97. Calls to businesses

| | |
|---|---|
| Phase | 5 |
| Size | L |
| Needs | First half, on a fake line: L13b, L16, L36a. Second half, the voice: L26 |
| Unblocks | none |
| Branch | `lane/L97-calls-to-businesses` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request. The ruling is
R-643. This lane was named L96 in CHANGES 1318; that id had been taken by the answer of a second company's model (R-591).

## Goal

The owner says "book a table there for eight", signs one sheet, and the bot makes that one call to the business. It says
that it is a program, agrees to nothing that was not signed, and the owner gets a short note. Off until the owner
connects a phone service.

## Read first

- `08-rulings.md` R-643, R-070, R-102, R-043, R-547
- `07-contracts.md` section 13.27 (`call`, `calls`, `call_stops`, `phoneLine`, the units)
- "Interfaces" of L13b (dispatch and its mark), L16 (reading a page with its time), L36a (a connection), L26 (the talk)

## What is built

- **First half, on a fake line:** the signed body `call` with the service, the number to call back and the first
  sentences in it; the two proofs (the number on the business's own page, the kind of line, its country and who pays
  from a look-up behind a port), made before the sheet and again right before dialling, and compared by their facts, not
  by their times; the reservation, which holds the line and the voice together; the mark that
  uses up the signature; one dialling for one signature, with a kill at each step; the list of numbers that do not want
  to be called, in the ledger too; the note. The fake line keeps the longest time by itself, as the real one must, and
  one variant does not and is refused.
- **Second half, after L26:** the talk itself, with the first sentences spoken by code and the limits of what was signed
  held outside the model.
- **Do not** add a repeat, a mandate, an automation or a recording, and do not choose a phone service: that is a purchase
  of the owner.
- **Not before the lawyer's look:** the first call to a real number.

## Tests to write first

Those of R-643, by their names there. `call.same_facts` first: without a call that does go out, every "0 calls" passes
by itself. The fake line can lie: it changes the kind of a number between two look-ups, loses an answer after it took
the call, cannot be asked by our `actionId` in one variant, stays connected after the daemon is killed, and in one
variant keeps no longest time.

## Gate

| Command or check | Passes when |
|---|---|
| `pnpm test:area calls`, `pnpm test:area policy`, `pnpm check` | All green, on the fake line alone |
| `call.same_facts`, `call.once`, `call.cut_off`, `call.stale_sheet`, `call.cost` | One connected call and its note when the facts are the same; at most one dialling at every kill; no connected call outlives its longest time; 0 calls from a sheet of which something changed |

What only the owner can do, and no gate: connect a phone service with a limit a month, and a first real call after a
lawyer's look.
