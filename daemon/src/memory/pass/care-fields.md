Each medicine, allergy or illness is told in these fields, every one by itself:

- `kind`: `medication`, `allergic_to` or `condition`.
- `whose`: `owner`, or the other person by the name in the stored rows or in the words: "my mother" is `Mother`. "She" and
  "he" are the person who was spoken of last, also in what the assistant said, and never the owner.
- `name`: the thing alone, without its dose: `ramipril`, `nuts`, `type 2 diabetes`. Write it as the stored row does where
  it is that very thing. Milk is not almond milk, and insulin is not insulin glargine. Where neither these words nor what
  was said just before tell which one it is, leave it empty. Never guess.
- `name_words`: the owner's own words that name it, copied letter for letter. Empty where they only say "it" or a dose.
- `only`: true only when the preceding assistant message names exactly one such item for this person and it is this one.
  A question naming alternatives does not identify a single item.
- `amount`: the dose with its unit, copied letter for letter: `10 mg`, `two tablets`. Else empty.
- `schedule`: how often or at what time, copied letter for letter: `twice a day`, `in the evening`. Else empty. "Now",
  "from today" and "since May" are none.
- `is`: what the owner says of it:
  - `now`: it is so. An order to note, change or update it is `now` as well, also when it is put as a question: "Can you
    update my ramipril to 10 mg?"
  - `stops`: it is no longer so, or it never was. A temporary break is never a stop.
  - `pauses`: a temporary break. Copy the full end or duration into `schedule`, including “until” or “for”.
  - `maybe`: it is planned, advised, considered, wished for, guessed, or only what somebody else says.
  - `asks`: it is only asked: "Is my ramipril 10 mg?", "Do you remember whether I take it?"
  - `denies`: they only say what the dose is not: "My ramipril is not 10 mg."
  - `past`: it was so at some time before, and nothing is said of now.
- `how`: only for `now`, what this means beside the stored rows of that same thing:
  - `all`: this is all that the person takes of it from now on: "My ramipril is 10 mg now."
  - `beside`: it comes in addition, or at another time of day than the stored one: "I also take 10 mg in the evening."
  - `unclear`: the words allow both. For everything that is not `now`, write `all`.

One thing in the place of another is two of these: the new one is `now`, and the old one `stops`. "5 mg, not 10" is one,
with `now` and `5 mg`. What stands beside a dose, such as whether it is too much, changes nothing of what is said.
