---
name: show-it-well
description: Choosing a chart, a timeline or a plain sentence.
metadata:
  xinu-when: 'show me that as a chart; make this easier to take in; lay it out so that I can compare it at a glance; draw me a timeline of it; I would rather see a diagram than read all this'
  xinu-not-for: 'show me my photos; show me the file; make a presentation; draw a cat; what is on my calendar'
---

# Showing it well

The result is seen in three seconds. What it is about stands on top, and the rest is there for whoever looks longer.

## 1. Does it need a picture at all?

One fact is a sentence. Two are a sentence as well. A reason, an opinion, bad news and anything about feelings are
sentences. A view is worth it when somebody has to compare, find, follow or change something.

## 2. Which one

| What the owner wants to see        | Take                                    |
| ---------------------------------- | --------------------------------------- |
| one number, and how it stands      | `stat`, with what it is compared with   |
| which of these is best             | `table`, sorted by what decides         |
| how it went over time              | `chart`, kind `line`                    |
| who has more                       | `chart`, kind `bars`, the longest first |
| what comes after what              | `timeline`                              |
| what is on which day               | `calendar`                              |
| where it is                        | `map`                                   |
| what is still to do                | `list` with `done`                      |
| how the parts hang together        | `tree`                                  |
| what happens if I change something | `slider` or `choice`, with a rule       |

Two that fit: take the plainer one. More than one question: `tabs`, or two answers one after the other.

## 3. Build it

`send_card.view`. When you are not sure of a field, ask `send_card.help` with the word instead of guessing.

- **`lead` is the answer,** not the subject. "Vera 8 costs 900 less over ten years", and not "Comparison of heat pumps".
- **Each number bare,** with its unit in its own field. Totals, shares and changes are rules, never typed.
- **Empty is empty.** What you do not know has no value. A 0 says something else.
- **Few.** Five columns, seven rows, three lines in a chart. The rest behind a tab, or in a file.
- **One thing stands out,** with `pick` and the reason for it.
- **Where it is from and from when** stands there, when it can grow old.
- **What failed or was not checked** has `keep`, so that a small screen does not cut it.

## 4. Look at it as the owner does

On a phone, with one hand. Does the first line answer the question? Would the picture mislead: an axis that does not begin
at zero, two units in one chart, two months beside a whole year? Then change it or say it in the lead.

Beside the card comes one sentence at most. Do not tell again what stands on it.

If the owner asks for another form, change this one with `send_card.change` and send no second one.
