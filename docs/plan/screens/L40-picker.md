# The picker, Automatic and the sign-ins (L40, R-563)

What a Swift builder needs for the three surfaces that R-563 adds. They stand beside `L40-models.md`, which keeps the page
"Models" (who answers, your bots, what is used). Where both describe the picker, this file counts. Tokens and parts are
those of `docs/design/DESIGN.md`; nothing here is a form.

## 1. The picker

**Where it opens.** From the name of the model in the head of a talk: one tap from the talk, on the phone and the Mac. It
is one sheet, on the phone half as high as the screen until it is drawn up. The app shows one sheet at a time, so the
bounds (section 2) and the look at everyone are pages of this one with "Back", and a signature or the sheet of a sign-in
comes when it has closed. Also from the page of a bot ("Thinks with") and from "Models" (for everyone, "Who answers").
In the talk it is a small pill under the head: "Automatic", the name of the model that answers (the chosen one, or while that
is out the one that stands in for it), or "No model yet". It looks again when the talk gets a notice about its model, so a
model that was changed in words is on it at once.

**What it shows,** from top to bottom, all from `GET /models/picker?scope=&id=`:

1. *Who it is for:* three pills, "This chat", "Ada", "Everyone". The one the sheet was opened for is
   chosen. Under it who is answering now and why: "Opus 5.6, because this is hard work."
2. *Automatic,* a row of its own, first and larger: "Automatic. Small things go to Haiku 5.5, ordinary ones to Sonnet 5.6,
   hard ones to Opus 5.6." (`automatic.words`). A tick when it is chosen. Below it "What it may take", which opens section 2.
3. *The groups:* Claude, OpenAI, Ambient, then others by the name of their sign-in. The head of a group says how it is
   paid: "On your plan", "Paid by use", or both when there are two sign-ins. A row for each model:

   > **Opus 5.6** ✓
   > Hard work · about 4 cents an answer

   Name; what it is good for; on the plan or the price in cents of a usual answer (8,000 tokens in, 600 out, called
   "about"). "Answers now" stands in small type at the one that does. Of a family only the newest is shown; "Older
   versions" at the end of the group opens the rest.
4. *One that cannot be used now* is dimmed but not hidden, and its second line says why: "At its limit until 18:00",
   "Work may not use it yet", "Its price is not known", "Needs you to sign in again". When something can be done, the
   line ends with one button: "Allow", "Sign in", "Tell the price". "Allow" asks for a signature for this one model; where
   nothing of its sign-in is allowed yet it leads to the page of section 3 that allows all of it at once. A model can be
   chosen all the same when it only waits; then the line under Automatic says who answers until then. "Tell the price"
   opens a page of the picker with the two numbers of a price list, for a million tokens in and out.
5. *At the end* "Add a sign-in", which opens section 3.

**What a tap does.** For this chat or a bot it holds at once: `POST /models/choice` with `mode: "fixed"` and the `ref` as it
came, or `mode: "automatic"` and no `refs`. The sheet closes and one line stands above the composer for some seconds: "This
chat uses Opus 5.6 from now on", with "Undo". For everyone it first shows the change (`L40-models.md`, "For everyone").

**States.** *Loading:* the last list of this place stays; the first time, and for another place, three quiet rows, since a
tap would change that place. *No sign-in:* no groups; "No model is signed in
yet" and the four doors as rows. *One out of order:* as in 4. *Everything out:* the sentence of the daemon in the place of
"Now". *Mac not reached:* the last list with "Not up to date"; a tap says that it cannot be changed now. *Large text:* the
price goes below what it is good for, buttons below their row; nothing is cut. *VoiceOver:* a row is one sentence, "Opus
5.6, hard work, about 4 cents an answer, chosen".

## 2. Bounds of Automatic

A page of the picker, from `automatic` of the same answer, changed by `POST /models/automatic`.

- "Automatic may take": a row for each family with its tick; the top ones are off at first and say why: "Fable 5.2. The
  hardest work, about 9 cents an answer. Off until you allow it." Turning a top one on asks for Face ID; all else holds at
  once.
- "Ask first": the vendor that is asked before the others; at first "your plans", and without
  one "the oldest sign-in" (R-563, point 5).
- "Careful from": one amount, at first "$6.00, 60 % of the day's limit". "From there on only small models and your
  plans, where there are any."
  It can be 40, 60, 80 or 100 % of the limit of the day, or "As at first"; changing that limit is a signature and stands
  under "Limits".
- When today has reached that amount: "Use the strong model today anyway", and once it is used "Undo".

Each other change holds at once, and the same tap takes it back.

## 3. Sign-ins

A page, "Sign-ins", from the picker, from "Models" and from "Set up". From `GET /models/doors`: a row for each door, first
those in use.

| Door | Asks for | Says when it is open |
|---|---|---|
| "Set up Claude" (its plan) | the sign-in at Claude, by its own program | "Signed in. 62 % left, full again at 18:00" |
| Claude key | a key | "Works. $3.10 this month" |
| "Set up ChatGPT" (its plan) | the sign-in at OpenAI, by its own program | the same as the Claude plan |
| OpenAI key, Google key | a key | the same as the Claude key |
| Ambient key | a key; the address stands there already and can be changed | the same |
| Another address | an address, a name, a key or none | the same |

- *Its face:* a company has one, on a door, in the list and in the sheet: the first letter of the name in the row, on the
  colour of the company. `CompanyFace` alone gives it. An address of the owner's own has the colour that is no company's.
- *A key:* one secret field and one button, "Hand it to my Mac". The key goes from the app to the Mac and is not kept by
  the app. Then "The key works" with the models that it opens, whether the company trains on what it is sent, and for which
  spaces it is. One sentence stands over the signature: "Personal may use every model of OpenAI through this sign-in, also
  those that come later, within your limit of 5 dollars a day." A single model is allowed from its row in the picker.
  Below, small, what asks again on its own: "Fable, models dearer than 30 dollars for a million tokens, and models without
  a price." Nobody is asked which model does what: that is Automatic.
- *A plan:* one page for every vendor, drawn from its `PlanDoor`. First the program ("Getting ready", or why it could not be
  put in place), then the sign-in: a button "Sign in"; while it waits the address as a button and "Cancel", and the one-time
  code: in large letters with "Copy" where the page asks for one, or a field to paste it into where the page shows one
  (R-579). A code that is pasted goes to the Mac and stays nowhere on the device; then "Signed in", the plan and the masked address; or lost since when, with "Sign in
  again". After it the one question about training, in the words of the door and with the exact place of the setting, and
  one signature. Until that is given only public things go there, and the row says so. The same page has a second row for paid
  extra use (`extraUseAsk`), as only the owner can see that; without it the plan answers nothing. Both are statements that the
  owner ticks ("Paid extra use is off in my account, …"), never questions: a tick beside a question says neither yes nor no.
  Under a grey button stands what is still to be ticked.
  Each vendor has its own sentence for it in `daemon/data/vendor-models.json`, as what costs more differs: at ChatGPT it is
  the automatic reload of credits and a balance of bought ones.
- *Who may use it:* the page comes by itself after a sign-in or a key that works. It begins with what is signed: its
  spaces, and the words on training and on paid extra use. A space that is taken out may not use the sign-in any more once
  that is signed, and with the last one the button reads "Turn it off for all". When another account signed in at a plan,
  both words are asked again.
- *Another address:* the host stands on the sign-in and on this page as "Address", and what is said of training is said of
  that host. The name is only what the owner calls it, also when it is the name of a company.
- *What a plan is for:* one line, "The plan answers when you write. Whether routines may use it too, you say on the page
  Models." (R-718). What is left of it are the
  numbers of its own program: "62 % left, full again at 18:00". The line of an OpenAI plan adds "shared with ChatGPT".
- *A key that is not taken:* the Mac tries each key at the company first. One that is refused is not kept, the field is empty
  again and the sheet says so. When the company does not answer, the one before stays and the new one stays in the field, as
  a company shows a key only once. A key that nobody touches leaves the field after two minutes, and at once when the app is
  no longer in front.
- *A key that waits:* when the device is not trusted at the Mac yet, the key is kept aside there and the sheet says so.
- *State:* working, at its limit until, needs a new sign-in, paused, the address does not answer ("Look again", "Another
  key"), not there any more.
- *Take away:* at the end of a sign-in, in the words "Remove sign-in". It asks once, says which bots chose one of
  its models, and holds at once. Of a plan it says no more than is known: it is not used from then on, and the Mac tries for a
  day when nobody answers at the company.

## 4. In the talk

- Under the last message of a run that Automatic answered, and under no other of the same run: one quiet line in the
  small letters, `answeredBy` of the message: "Opus 5.6, because this is hard work". It comes when the run is over. A tap opens the picker.
  With a fixed choice there is none.
- When only small models are left because of money, the line says so: "Haiku 5.5, because today's spending has reached
  $6.00". Under hard work a button stands at its end, "Use the strong model today anyway" (`offer: "strong_today"`,
  `POST /models/automatic` with `strongToday: true`). It lifts "careful from" until the day ends; the limit of the day
  stays. The line then says "Strong models are back for today" with "Undo".
- The card about a plan that is signed out names that sign-in as the page does, and its button "Sign in again" opens its
  sheet. Nothing about it has to be done at the Mac.
- The card `model_picker` is drawn with the same rows; its action `automatic` stands first.
