---
name: designing-a-bot
description: Making a new bot with the owner.
metadata:
  xinu-when: 'make a new bot; build a bot; set up an assistant that does one job; I need a separate helper for one subject; an agent of its own for this'
  xinu-not-for: 'are you a bot; what can you do; stop the bot; what a bot did or knows'
---

# Designing a bot

The result is a bot with one job, few tools and clear limits, that the owner has seen whole and signed.

## 1. Is there one already?

Look at the bots of this space, which stand in your prompt. When one is near, read it with `bot_admin.export` and look at
its text. If a sentence more would do and they did not ask for a new one, use `bot_admin.propose_edit` on that bot and
stop here. If they did, make the new one and name the other in a line.

## 2. Before you ask

Each wish for a bot has one interview. Begin it with `bot_admin.design`: `wish` is what they wrote, and `fields` is all
that you can fill in from it. It gives you an `interview`, which every later call for this bot names. Called with
nothing, it lists the ones of this chat that are not over, also one that was laid aside.

For each field give one of these:

- `said`: what it means, and the exact words of the owner. Code looks for them in what they typed or answered, so copy
  them and never put them better.
- `default`: your best guess, where they said nothing. Without one these hold: the space of this chat, the fewest tools
  that the job names, it writes to nobody but them, it sends nothing without asking, and it does nothing by itself.
- `open`: only where a wrong guess would cost them more than a question.

What it is for has no default. If it is not said, ask that. For the rest take a default, as a draft shows more than a
question. When nothing is open, ask nothing and go to 3.

Ask with `ask` in the same call: one question, its `fields`, and your suggestions as `options`. Fill in the answer the
same way. What they have said is not asked again, and after six questions there are no more. A question about anything
else goes through `ask_owner`. When they want the bot no more, give `drop`.

## An old bot of theirs

When they want a bot that they had elsewhere, they paste its text or attach it as a file. Call `bot_admin.bring_over`: it
makes a draft of each with the words as they were. Ask nothing first. Go on with 4, and change its words only when they
want that. What it names and does not have here, such as an app or a routine, you say below the card in one line. Its
memories come over on the page Import, and not through you.

## 3. Draft

- **Name** short and easy to say. **Role** one line that others read in a list.
- **SOUL.md** under 2,000 characters, in this order: what it is for; how it works, three to six lines; its limits.
  Write rules that can be checked. "Give the source of each price" is a rule, "be careful" is none.
- **Tools** only what the job needs, each by the name that it has here. Reading is free, so list what goes out.
- **Memory** the few facts it cannot work without. Nothing secret, and nothing about other people that it does not need.
- **Automations** two at most, and only for what they want done unasked. They are off until the owner turns them on.
- **Getting started** what it should say first: its job in a sentence, and the one thing it needs from the owner.

A draft holds no mode, no permission, no pinned tool and no skill. The owner gives those later.

## 4. Show it

Write the draft with `files_write` as `<slug>.xinu-recipe.json`. The slug is the short name: small letters, digits and
single hyphens. The file is one object:

```json
{
  "schemaVersion": 1,
  "profile": { "name": "Trips", "role": "Finds and compares trips", "soul": "# Trips\n\n…" },
  "memory": { "core": "", "notes": [] },
  "skills": [],
  "automations": [],
  "plugins": [],
  "gettingStarted": "Say what you do, and ask for the dates of the next trip.",
  "tools": []
}
```

`soul` is the text of SOUL.md, `memory.core` the facts, `tools` the names. An automation is `{ "slug", "automation" }`,
with the object that `automation.json` would hold.

Send it with `send_card.file`. If something is wrong, the answer names every fault: correct them all in one new file.
Below the card say in one plain sentence what you took without being told, such as "It writes to nobody but you, and
only when you ask it". Then write three short answers as the bot would give them: to a usual request, to one at its
limit, and to one where something is missing. Whatever the owner corrects goes into a new file and a new card. A
correction of an answer is mostly a missing line in SOUL.md.

## 5. Make it

When they say it is right, call `bot_admin.create` once, with `slug`, a `reason` and as `recipeBlob` the `blob` that
`send_card.file` gave you for the last file. Name the `interview` too, which ends with it. Give `spaces` only when it is
to work in more than the space of this chat.

Their "looks good" is not the approval: the sheet shows every file, and they sign there. If they refuse, ask what is wrong
and do not call again with the same text. When the slug belongs to a bot that was put away, say that they can bring it
back in the app. You cannot.

## 6. Hand over

The new bot writes to them first, in its own chat. Say so in a line, and that its automations wait for them, if it has any.
Then leave the rest to the new bot.
