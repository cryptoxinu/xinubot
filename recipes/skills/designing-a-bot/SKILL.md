---
name: designing-a-bot
description: Making a new bot for one job together with the owner, or finding that a bot they have can do it.
metadata:
  xinu-when: 'make a new bot; build a bot; set up an assistant that does one job; I need a separate helper for one subject; an agent of its own for this'
  xinu-not-for: 'are you a bot; what can you do; stop the bot; what a bot did or knows'
---

# Designing a bot

The result is a bot with one job, few tools and clear limits, that the owner has seen whole and signed.

## 1. Is there one already?

Look at the bots of this space, which stand in your prompt. When one is near, read it with `bot_admin.export` and look at
its text. If a sentence more would do, use `bot_admin.propose_edit` on that bot and stop here. Two bots with nearly the
same job are worse than one.

## 2. Before you ask

Fill in all that their wish says, and take these for the rest:

- **Space:** the one of this chat. Do not ask for it.
- **Tools:** the fewest that the job names.
- **Never:** send nothing without asking.
- **By itself:** nothing.

If the job is clear then, ask nothing and go to 3. Otherwise ask with `ask_owner`, one question at a time, each with your
suggestion, and only what is still open of these: what should be better in a month; whom it writes to; what it needs to
look at or change; what it must never do; what it should do without being asked, and when. Six questions are the most
that the program lets through. Fewer are better, because a draft shows more than an answer.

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
Below the card write three short answers as the bot would give them: to a usual request, to one at its limit, and to one
where something is missing. Whatever the owner corrects goes into a new file and a new card. A correction of an answer
is mostly a missing line in SOUL.md.

## 5. Make it

When they say it is right, call `bot_admin.create` once, with `slug`, a `reason` and as `recipeBlob` the `blob` that
`send_card.file` gave you for the last file. Give `spaces` only when it is to work in more than the space of this chat.

Their "looks good" is not the approval: the sheet shows every file, and they sign there. If they refuse, ask what is wrong
and do not call again with the same text. When the slug belongs to a bot that was put away, say that they can bring it
back in the app. You cannot.

## 6. Hand over

The new bot writes to them first, in its own chat. Say so in a line, and that its automations wait for them, if it has any.
Then leave the rest to the new bot.
