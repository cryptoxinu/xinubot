# L97. Calls to businesses

| | |
|---|---|
| Phase | 5 |
| Size | L |
| Needs | First half, on a fake line: L13b, L16, L36a. Second half, the voice: L26 |
| Unblocks | none |
| Branch | `lane/L97-calls-to-businesses` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request. The ruling is
R-643, with R-697 (how the bot speaks, reading along, taking over) and R-698 (answering). This lane was named L96 in CHANGES 1318; that id had been taken by the answer of a second company's model (R-591).

## Goal

The owner says "book a table there for eight", signs one sheet, and the bot makes that one call to the business. It says
who it is by name, agrees to nothing that was not signed, and the owner reads along, can take over and gets a short note.
Off until the owner connects a phone service.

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
- **Do not** add a repeat, a mandate, an automation or a recording. The phone service is a purchase of the owner.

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

What only the owner can do, and no gate: connect a phone service with a limit a month, and a first real call.

## What a phone service has to do

The code of one service is one file behind `Carrier` (`daemon/src/calls/lines/carrier.ts`). It needs:

1. The sound of a call in both directions over one open connection, as it comes, with a way to clear what is not played yet.
2. A second telephone on the same call, for the owner who takes over. Whispering needs nothing of the service: it goes to the bot.
3. Hanging up by itself after a time that goes out with the dialling, also when the host is dead.
4. Finding a call by our own name of it, after an answer that was lost.
5. Signed messages for what happens on a call, and keys that are pressed, both ways.
6. No recording, and prices for each minute that are known before.

| Read on 2026-12-28 | Telnyx (built) | Twilio | Bandwidth |
|---|---|---|---|
| A number in the United States, a month | $1.00 | $1.15 | not published as one price |
| A minute out / in | $0.007 / $0.0052 | $0.014 / $0.0085 | not published as one price |
| The sound both ways, a minute | $0.0035 | $0.0044 | not published as one price |
| Look-up of the kind of a number | $0.0025 | not read | not read |
| Its rules on such a call | Its acceptable use policy forbids an AI voice that misleads somebody into believing that a person is speaking, and wants people told where the law asks for it or it is not plain. It can close the account | Forbids deceptive use and a misleading identity. **Not clear for this opening: ask them in writing** | Forbids deceptive behaviour. Not clear either |

Plivo is left out: it offers AI calls for one-time codes alone.

| Voice (read on 2026-12-28) | Price | Its rules on such a call |
|---|---|---|
| Gemini Live, the first one | Text in $0.75, sound out $12, text out $4.50 for a million tokens; hearing $2.50 in and $15 out | Nobody may be told that something was made by a person alone in order to deceive them. Only a paid key: what goes through a free one is used for training |
| OpenAI | Sound out $64, text in $4, text out $24 for a million tokens; hearing $0.017 a minute | The customer sees to consent, to lists of those who want no calls and to what the law wants said. No imitation of a person |
| Grok | $0.08 a minute and $0.004 for each text; hearing $0.20 an hour | No deceptive imitation of a real person |

**The listening test.** `node evals/live/calls/listen.live.ts --out <folder>` plays the same five calls through each voice whose key is in
the environment (`XINU_LIVE_GOOGLE_KEY`, `XINU_LIVE_OPENAI_KEY`, `XINU_LIVE_XAI_KEY`) and writes one page with the sounds side by side, the
measured waits, the price a minute and each answer that code would have held back. Nobody is called, and it stops at three dollars.

## What stays open in law

For a lawyer, once the owner wants one. Nothing waits for it: the owner has taken the risk (R-697).

1. R-643, point 3: do calls to a business for a table, a time or a question need consent beforehand when the voice is made?
2. R-643, point 4: is a landline of a business really outside the rules for artificial voices? That is our reading alone.
3. R-643, point 8, as R-697 changes it: does the opening say who is responsible for the call in the way that 47 CFR 64.1200 (b) wants?
4. Is "I'm taking notes while we talk" enough in the states where everybody on the line has to agree, when no sound is kept and only text
   is written down while the call runs?
5. In which states does a first-person opening with a made voice need a word that it is made, also when nobody asks?
6. In which states must that be said when somebody asks outright? The bot then neither claims nor denies it and calls the owner.
7. For calls that are answered (R-698): does the greeting need such a word where the caller has rung by themselves?

## What to know of the app

- The phone app has the background mode for sound, as a call that the owner has taken over goes on with the screen off. Its sentence
  about the microphone says that the sound leaves the phone only then.
- Taking over from the lock screen opens the app and asks for Face ID when it is locked.
- The lock screen names with whom the call is. It shows no word of what is said.
- A call that somebody else begins starts no Live Activity on a closed phone: that needs a push that starts one, which is not built.
- The sound of a real microphone and loudspeaker can be proved on a phone alone.
- Telnyx takes no longest time with an answer, so for calls that come in the time is kept here (R-698, point 6).
