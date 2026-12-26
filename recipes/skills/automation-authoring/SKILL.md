---
name: automation-authoring
description: Turning a wish into work that begins by itself, with a cheap check first and an end.
metadata:
  xinu-when: 'watch this page and tell me when it changes; check it every hour and only speak up if something is new; do this by itself every Monday; let me know as soon as tickets are on sale; keep an eye on it for me'
  xinu-not-for: 'remind me at six; set a timer or an alarm; what is on my calendar; keep going until this one job is done; do it now, once'
---

# Making work that begins by itself

The result runs without anybody thinking of it, costs next to nothing on a day without news, and stops when its purpose
is over. The tool says which forms there are: read `schedule.guide` first. This page helps you to choose and to test.

## 1. From the wish to four answers

| Question              | Look in the wish for                     | When it does not say                       |
| --------------------- | ---------------------------------------- | ------------------------------------------ |
| What starts it?       | a time, a weekday, "when it changes"     | the longest gap that would still be useful |
| What is worth a word? | "only if", "as soon as", a price, a date | only what is new since the last time       |
| Where does it say so? | this chat, a card, a push                | a card, and no push                        |
| When is it over?      | an event, a trip, a purchase             | 90 days, and say so                        |

Ask only when two answers would lead to different work. One question, with your suggestion.

A wish that is only a nudge is no automation. Use `schedule.remind`.

## 2. Code looks, a model judges

- Can a rule decide it, such as a number, a date, a word that appears? Then a script does all of it.
- Has somebody to read and weigh it? Then a script finds out whether there is anything new, and only then a model reads.
- Is it a piece of writing that is new each day? Only then a prompt alone, and say why.

## 3. Test on something real

1. Read the page once with `web_fetch`, or the event it goes by. A test has no network, so it works on what you have read.
2. Run `schedule.test_gate` with the script and an empty state. It should save what it saw and stay quiet.
3. Run it again with an older state in which something is different. It should wake, and say what changed.
4. A script that wakes on the date in the foot of a page, or on an advertisement, will wake each day. Cut the text down to
   the part that matters, and compare that.

## 4. Ask for the yes

Call `schedule.create` with a name that says what it does, `stopAfterResults` for what is over once found, `expiresAt`
for the rest, and only the tools it needs. Then one sentence to the owner: what it does, how often, what it costs a month,
when it ends. If it needs their yes, a card shows all of it. Until then nothing runs, so do not say that it does.

## Example

"Tell me when the summer course opens for sign-up."

- Start: each hour. Worth a word: the line about sign-up is another. Over: after the first result, or on the first day of
  the course.
- Script: gets the page, takes the paragraph that holds "sign-up", compares it with the saved one, wakes with both.
- Prompt: "Say whether sign-up is open now. If so, send a card with the date and the address. If not, end."

## Later

Look at `schedule.list` before you make another: a change to one that is there is better than a second one beside it. One
that was quiet for a long time may be broken and not calm. Test its script again.
