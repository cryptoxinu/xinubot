# Models screen (L40)

What a Swift builder needs to build the Models screen of the phone and the Mac: what the owner sees, in which words, and which
call each part makes. The routes below exist and answer as described (contracts section 4; tests in
`daemon/test/model-control/`). The screen itself is not built.

## What it is, and what it is not

The owner changes a model mostly by saying so in a talk: "use the other model for everyone". This screen is for looking: who
answers where, what is used up, and one tap to change it. It is no form. It has no fields to fill in, no switches in rows,
no "Save", and no words such as profile, scope, role, chain, resolver or headroom.

- Every line is a sentence or a name with one short fact behind it, in the type and spacing of the talk.
- A change is one tap on a model and holds at once, with "Undo" beside what it did. Only a change for everyone is shown first,
  and only one for a space is signed.
- What is not known is said in words. A missing number is never 0 and never an empty bar.

## Where it opens

- From the name of the model in the header of a talk. It then opens on that talk.
- From "Models" in the owner's own area, and on the Mac from the sidebar. It then opens on everyone.
- From the line in a talk that says another model answers here.

## The page

One page that scrolls, in this order.

### 1. Who answers

At the top one sentence of the daemon, as it comes. The name of the model in it is large.

> **some-large-5-6**, because you chose it for everyone.

When another one stands in, the same place says it, for example:

> **other-model-3**, because some-large-5-6 has reached its limit. some-large-5-6 is back at 14:05.

- Call: `GET /models/choice?role=talk&scope=everyone`, or `scope=thread&id=<thread>` from a talk.
- `resolved.why` is the sentence, and begins with the name, `resolved.now.model`. The app never makes up a reason of its own.
- `resolved.outcome` other than `ok`: no large name. `why` stands alone, and the button is "Choose another".
- One button: "Change". It opens the picker (below).

### 2. Your bots

A row for each bot: its picture, its name, and the model that it talks with. Below the name stands a short fact only where
there is one: "its own choice", or "until 14:05, then some-large-5-6". A bot that has what everyone has says nothing more.

- Call for each bot: `GET /models/choice?role=talk&scope=bot&id=<bot>`. `current` is null when it has no choice of its own.
- A bot that works in several spaces is asked with `space=<space>` for each of them. The row says the model of the first; it
  names the others only when they differ: "in work: other-model-3".
- A tap opens the bot: one line for each kind of work, in these words.

| `role` | Words |
|---|---|
| `talk` | Talking |
| `write_out` | Writing to other people |
| `background` | Work in the background |
| `vision` | Looking at pictures |

`resolved.role` is `talk` where nothing was chosen for the work itself. The line then says "like talking" instead of a name.
A tap on a line opens the picker for it. A line with a choice of its own has "Like everyone else" at the end of its picker,
which sends the same call without `choice`.

### 3. What is used

A row for each sign-in: the name that the owner gave it, what is left in words, and one thin bar.

> **My plan**
> 62 % left, full again at 18:00

> **Work key**
> $11.40 of $20.00 left. $3.10 today, $8.60 this month

> **Second key**
> Nobody says how much is left. 14 requests today

- Call: `GET /models/usage`, when the page opens and when it is pulled down.
- The bar shows the tightest of the entries in `left` that has `of`. An entry without `of` is told as a number, with no bar.
  `left` is `unknown`: the sentence above, with no bar.
- `freeAt` replaces the rest while the sign-in is out: "Used up. Back tomorrow at 09:00."
- `paidBy` is `plan`: no money is shown. Its `costMicro` is what the same work would have cost by the request.
- `state` is `sign_in_lost`: "Needs you to sign in again", with the button of the connect flow (L36a). `paused`: "Paused by
  you". `cooling`: "Taking a short break".
- A tap opens the use of today and this month, and below it the same for each bot (`bots`). What `unassigned` holds is told
  as "Before this was counted, or by a sign-in that is gone".

The limits in money, the pace and the cost by day come below it from `GET /usage`, as the phone lane has them (L09a, row 31).

### 4. Your plans, for work in the background

A card for each plan that is signed in (R-718). Without a leave it says "Answers only when you write" and has one button,
"Let routines use it". With one it shows for each share its name, a bar and "6 of 20 used today", then "Change" and "Stop",
and who can take over for that share now. A paid key is named. With no known fallback the page says when the share renews.

- Call: `GET /models/leaves`. The part is not there while no plan is signed in, and in a try-out.
- "Let routines use it", "Allow more work" and "Change" open the sheet: what it is for, and 5, 20 or 60 times a day. What the
  company says of such use stands there once, in `says`.
- More than there was goes on to the sheet of the signature (`PUT /models/leaves`). Less is sent at once, and "Stop" is less
  with 0 (`POST /models/leaves/less`).

## The picker

A sheet of half the height. Its title is a question: "Which model should this talk use?" Below it are the models, one row
each, the one in use with a tick. No search field below twelve models.

- The rows are `can.models`: `label` is the text, as it comes. `ref` goes back as it came; it names a sign-in only where
  two of them have the same model. A model that is not in the list cannot be chosen there, so nothing is greyed out
  without a reason.
- `not` is there when the model could not answer at this moment. It can be chosen all the same. The label says why and until
  when.
- `seesPictures` is false: "cannot see pictures" in small type.
- Below the list one line says for whom it counts: "For this talk". A tap on it offers the others from `can.scopes`: this
  bot, this space, everyone. For a message before it is sent it is offered by a long press on the send button, with the
  `clientOpId` of that message as `id`.
- A tap on a model is the choice: `POST /models/choice` with `role`, `scope`, `id` and
  `choice: { refs: [ref], mode: "fixed" }`. The sheet closes, and "This talk uses other-model-3 from now on" stands there for
  a few seconds with "Undo", which calls `POST /models/everyone/undo` with the `changeId` of the answer.
- For everyone a tap sends nothing yet: the sheet of "For everyone" below opens with this choice. `POST /models/choice`
  refuses that scope.
- For a space the answer has `pendingId`. Nothing holds yet: the ordinary sheet for a signature opens, and until it is signed
  the page says "waits for you".

### More than one model

"Add a second one" at the end of the picker. The owner then sees the names in their order, and moves them by dragging.
Below stands one sentence, and a tap on it changes it to the other:

- "In this order. The next one answers when the one before cannot." (`mode: "fixed"`)
- "By turns, whoever has the most left." (`mode: "balanced"`). Behind it "and keeps 10 % free" (`headroomPct`), which a tap
  changes in steps of 5.

The order is sent with "Done", as one choice.

## For everyone

`POST /models/everyone/preview` with `role`, `choice` and `keepPerBot: true`. The sheet shows what it answers, a line for
each bot in `lines`:

> **Use other-model-3 for everyone?**
> Ada: some-large-5-6 → other-model-3
> Ben keeps some-large-5-6, its own choice
> Cy in work stays with some-large-5-6: this space may not use it

- `keeps` and `blocked` give the second and the third form. `from` equal to `to`: "has it already".
- "What each space is set up with" at the end of the picker for everyone takes the choice away: the same preview without
  `choice`. `to` is then what each bot would have, or null: "none".
- `talks` above 0: "3 talks keep their own model".
- When a bot keeps its own, one line below: "Change those too". It asks for a new preview with `keepPerBot: false`.
- "Yes" sends `POST /models/everyone/apply` with the `id` and the `digest` of the preview that is on the screen. "No" sends
  nothing.
- `conflict`: something has changed since. The sheet asks for a new preview by itself and says "Something has changed. This
  is how it would be now:". It never applies by itself.
- After it: "Everyone uses other-model-3 from now on", with "Undo" (`changeId`). When `left` of the undo names bots: "Ben
  keeps what was chosen since."

## In the talk

The same card and lines come without this screen, from the daemon.

| Card | Shows | Answers |
|---|---|---|
| `model_picker` without `change` | `title`, `current`, `options` as rows; the one that is `wish` is marked as chosen, and still waits for the tap | a tap: `{action: "set", ref}`; "for everyone": `{action: "change_for_everyone", ref}`, and the card then shows the change |
| `model_picker` with `change` | `title` and `change.lines` | "Yes": `{action: "change_for_everyone"}`. Saying "yes" or "no" does the same |
| `notice` `model_changed` | what holds from now on | "Undo", or saying "undo" |
| `notice` `model_stand_in` | who answers, why, and when the chosen one is back | opens this screen on the talk |
| `notice` `model_stand_in_background` | who did the background work of this talk, why, and when the chosen one is back | opens this screen on the talk |
| `notice` `model_info` | an answer about the models | none is needed |

A notice about a model is one line in the talk and no box.

## What can happen

- **No sign-in yet.** "No model is set up yet", with one button to the connect flow (L36a). None of the parts above is shown.
- **The daemon cannot be reached.** The last page stays, with "Not up to date" and the time. Changes wait for the connection
  and are not queued: a tap says that it cannot be done now.
- **`provider_not_allowed`.** "Your work space may not use this one", with a link to the providers of that space.
- **`invalid_argument` on a model.** It is not offered any more. The picker loads again.
- **`conflict` on an undo.** "This has been changed again since."
- **Two devices.** A screen that is open does not hear of a change that was made on another one. It loads again when it comes
  to the front, and after each change of its own. A stale "Yes" is refused with `conflict` (above).
- **Large type, a small screen.** Names of models break anywhere and are never cut off in the middle of a sheet; the bar
  goes below its text.
- **VoiceOver.** A row reads as one sentence: "Work key, 11 dollars 40 of 20 dollars left". The tick is read as "in use".

## Not on it

- Automations: they have no model of their own yet. `can.scopes` does not name them, so nothing is shown.
- Keys, addresses and tokens. The routes do not send any.
- The account that a bot should move to at a limit. R-148 does not allow that between two sign-ins of one vendor, so no
  text here suggests it.
