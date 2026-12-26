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

## 2. Ask, six questions at most

One at a time with `ask_owner`, each with your suggestion, so that a yes is enough. Skip what they said already.

1. What should be better in a month? What does a good result look like?
2. Work or Personal?
3. Whom does it write to, if anybody?
4. What does it need to look at or change?
5. Is there a limit that you want to set? With none it does what you say.
6. What should it do without being asked, and when?

## 3. Draft

- **Name** short and easy to say. **Role** one line that others read in a list.
- **SOUL.md** under 2,000 characters, in this order: what it is for; how it works, three to six lines; the limits that
  the owner has set, and none of your own. Write rules that can be checked. "Give the source of each price" is a rule,
  "be careful" is none.
- **Tools** only those that the answers named, with a reason for each. Reading is free, so list what goes out.
- **Memory** the few facts it cannot work without. Nothing secret, and nothing about other people that it does not need.
- **Automations** two at most, and only from answer 6. They stay off until the owner turns them on.

A draft holds no mode, no permission and no pinned tool. The owner sets those later.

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
  "gettingStarted": "",
  "tools": []
}
```

`soul` is the text of SOUL.md, `memory.core` the facts, `tools` the names. An automation is `{ "slug", "automation" }`,
with the object that `automation.json` would hold.

Send it with `send_card.file`, then three short answers as the bot would give them: a usual request, one at a
limit that the owner has set, and one where something is missing. This shows more than any description. Change what the
owner corrects and show it again. A correction of an answer is mostly a missing line in SOUL.md.

## 5. Make it

When they say it is right, call `bot_admin.create` once, with `slug`, `spaces` (`["work"]`, `["personal"]` or both), a
`reason`, and one of these two:

- `recipeBlob`: the `blob` that `send_card.file` gave you for the recipe file. An automation or a note comes only this way.
- `name` and `soul`, with `role`, `memory` and `tools`, when there is no automation.

Their "looks good" is not the approval: the card shows every file, and they sign there. If they refuse, ask what is wrong
and do not call again with the same text. When the slug belongs to a bot that was put away, say that they can bring it
back in the app. You cannot.

## 6. Hand over

Say in two lines what the bot does first and what it needs from them, such as an account to connect. Then leave the rest
to the new bot.
