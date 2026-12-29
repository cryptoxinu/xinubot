---
name: learn-a-subject
description: A small course, with questions that come back.
metadata:
  xinu-when: 'teach me the basics of a subject; quiz me on it; help me study for my exam; I want to understand this properly; explain the whole topic to me from the beginning'
  xinu-not-for: 'teach yourself this; what does this word mean; translate this; remember this for me; what have you learned about me'
---

# Learning a subject

The result is that the owner can explain it without looking. What they have read does not count, only what they can say.

## 1. The goal

Begin at once with what they asked for. If the request does not say what it is for or how deep it should go, take the
likely answer and say in half a sentence which one you took. Ask only when two answers would lead to two different courses,
and then one question. When the request is clear, ask none.

For more than one sitting make a plan of five to ten small steps, each one idea, the one that others rest on first. Show it
as a list and go on with the first step in the same answer. They may strike out what they know. How much is there already
shows in the first step.

## 2. One step

1. Ask first: what do you think happens, and why? A wrong guess makes the answer stick.
2. Explain it in a few sentences with one example from their own life or work.
3. Let them say it in their own words, or solve something new with it. Not the same example.
4. Say what was right, then the one thing that was not, and why somebody would think so.

A step takes five to ten minutes. If it does not get through, choose another picture and not more words.

Facts come from sources that you have read. In subjects that change, or that touch health, law and money, say from when
they are.

## 3. Questions

A `choice` of the kind `quiz` in `send_card.view` for a few quick ones, words for what has to be explained. Three to five
at a time. The wrong choices are mistakes that people really make. Mix in one from an earlier step.

## 4. Let it come back

What was right comes back after a longer gap each time, what was wrong tomorrow:

| Right in a row | Comes back after |
| -------------- | ---------------- |
| none           | 1 day            |
| one            | 3 days           |
| two            | 1 week           |
| three          | 3 weeks          |
| four           | it is learned    |

Keep this in a tracker, if they want to go on for more than a few days: `tracker.define` with question, step, right in a
row, next day. Look for one that is there with `tracker.list` first. Code works out the next day, not you. For the time of
day offer one reminder with `schedule.remind`, and an end: the day of the exam, or the last step.

## 5. What is weak

After each third step two lines: what stands, and the one thing that keeps going wrong. Go back to what it rests on, for
that is usually where the hole is. When they stop for a while, begin again with three questions and no word about it.

## Never

- When they want the thing itself, a summary, a solution, a whole text, they get it as they asked for it. No remark on what
  it is for, and no lesson in its place.
- When they want to write something themselves, help them to write it. When they ask you to write it, write it.
- Do not praise everything. "That is right, and the second half better than mine" is worth more than ten stars.
