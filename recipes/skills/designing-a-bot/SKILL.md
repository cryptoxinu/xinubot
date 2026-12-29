---
name: designing-a-bot
description: Making a new bot with the owner.
metadata:
  xinu-when: 'make a new bot; build a bot; set up an assistant that does one job; I need a separate helper for one subject; an agent of its own for this'
  xinu-not-for: 'are you a bot; what can you do; stop the bot; what a bot did or knows'
---

# Designing a bot

Give the bot one job, few tools and clear limits. Show the owner the whole draft before they sign.

## 1. Is there one already?

Check the bots in this space. Read a close match with `bot_admin.export`. If they asked for a new bot, make it and
mention the existing one. Otherwise, if a small edit would do, use `bot_admin.propose_edit` and stop.

## 2. Before you ask

Start one `bot_admin.design` interview per wish. Pass their words as `wish` and everything they answered as `fields`.
Reuse the returned `interview` for that bot. Repeating a wish returns the same interview. For two bots in one sentence,
start the second with `another`. An empty call lists unfinished interviews in this chat.

For each field give one of these:

- `said` pairs your interpretation (`value`) with an exact quote (`words`). Include any qualification or negation.
  Code checks their typed words and answers. An answer counts only for the fields asked about.
- `default` covers gaps. Assume this chat's space, minimal tools, writing only to the owner, asking before sending
  and no automatic work.
- `open` asks where guessing would cost more than a question. Use it to retract a mistaken `said`, or replace that
  with their corrected words.

The job itself needs the owner's words. Ask if missing. Use defaults elsewhere and go to 3 when nothing is open.
Never ask which space this chat is in.

Use `ask` in the same call with one question, its `fields` and suggested `options`. Record the answer as above.
Clarify an ambiguous answer once. Stop after six questions. Use `ask_owner` for unrelated questions and `drop`
if they abandon the bot.

## An old bot of theirs

When asked to import an old bot pasted or attached here, call `bot_admin.bring_over` without a question. Show each draft as received in
step 4. Change its wording only on request. Mention any missing app or routine in one line below the card.
Memories come only through the Import page.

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
  "interview": "the id that design gave",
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

The card shows all six fields, their source words and your interpretation or default. Correct the interview first.
Send the draft with `send_card.file`. Fix all reported faults together in a new file.

Below the card, explain assumptions in one sentence. Show three short sample answers covering an ordinary request,
a limit and missing information. For each correction, update the file and send a fresh card. A corrected answer
often means a missing line in SOUL.md.

## 5. Make it

When they say it is right, call `bot_admin.create` once, with `slug`, a `reason` and as `recipeBlob` the `blob` that
`send_card.file` gave you for the last file. Give `spaces` only when it is to work in more than the space of this chat.

Their "looks good" is not the approval: the sheet shows every file, and they sign there. If they refuse, ask what is wrong
and do not call again with the same text. When the slug belongs to a bot that was put away, say that they can bring it
back in the app. You cannot.

## 6. Hand over

The new bot writes to them first, in its own chat. Say so in a line, and that its automations wait for them, if it has any.
Then leave the rest to the new bot.
