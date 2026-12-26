# How Xinu Bot is built

This page describes the code as it is. What is planned and not here yet is named as such. Exact names of tables, routes,
events and tools are in [contracts.md](contracts.md).

## The parts

```
  iPhone app                          command line `xinu`
      |                                      |
      |  signed requests, one stream         |
      v                                      v
 +-------------------------------------------------------+
 | the daemon (TypeScript on Node, one process)          |
 |                                                       |
 |  gateway    runs and their steps    rules, approvals  |
 |  store      agent loop, tools       memory            |
 |  backup     models                  vault intake      |
 +-------------------------------------------------------+
      |                  |                    |
      | private channel  | sandbox            | HTTPS
      v                  v                    v
  Xinu Host          commands, scripts,    model providers,
  (Swift, on the     local MCP servers     search, web pages,
  same Mac)                                remote MCP servers
```

**The daemon** (`daemon/`) does nearly everything. It holds the talks, runs the bots, calls the models, decides what is
allowed and keeps the data. It is one process with one SQLite database, so there is one place that knows what happened.

**Xinu Host** (`apps/mac/`) is a signed Mac app on the same machine. It starts the daemon, starts it again when it ends, and
speaks to it over a private channel that no other program can open. It holds the secrets in the Keychain, shows the code for
pairing, and has the menu with pause and stop. The daemon asks it for things only a signed app may do. The daemon does not
start without it, except in tests.

**The iPhone app** (`apps/ios/`, with its packages in `apps/shared/`) shows talks and cards, keeps a copy on the phone, and
signs approvals. The app for the Mac you sit at will use the same packages. It is not built.

**The command line** (`cli/`) speaks the same protocol. It can talk, read, refuse, pause and stop. It cannot approve.

**The protocol** (`proto/`) is a set of schemas. The types for TypeScript and Swift are generated from it, and a check fails
when they differ from it.

**The relay** (`relay/`) is a small server that passes sealed bytes between a phone and the Mac when they cannot reach each
other directly. It is optional. The library that would use it is not in the apps yet.

## How the daemon starts

`daemon/src/modules.ts` lists every part of the daemon in the order in which they start. A part that is not in that list is
not in the program. Each one says what it needs and what it offers to the others. When one that is not essential fails, it
is switched off and the rest goes on.

## What happens with a message

1. The phone sends a signed request. The gateway checks the signature, the time and that the request is new.
2. The vault looks for passwords, card numbers and the like. What it finds is sealed, and a stand-in such as
   `[vault: Visa ending 1111]` takes its place, before the message is stored or a model sees it.
3. The message is written to the database, and a run is queued.
4. The run builds the text for the model: rules that hold for every bot, what is known about you, the bot's own files and
   memory, the talk so far, and the new message. The parts that rarely change come first, so that providers can reuse
   them at a lower price.
5. Before each request the daemon checks that this provider may see this text, and holds the highest cost it could have
   against your limits.
6. The model answers with text or asks for a tool. Each use of a tool goes through the rules first. They allow it, block it,
   or ask you.
7. Results are stored with their labels: which space they came from, whether they are private, and whether somebody else
   than you wrote them.
8. The phone gets every step as an event with a number. After a break it asks for everything after the last number it has.

An effect outside, such as a call that changes something at a service, is written down before it is tried. After a crash
the daemon looks what became of it, or asks you. It does not simply try again.

## Bots, spaces and memory

A **bot** has a name, a job, rights and files of its own. Its files are plain Markdown in a Git repository on the Mac, so
you can read them, change them and go back.

A **space**, such as Personal or Work, keeps things apart. A talk belongs to one space, and the space decides which accounts and
which model providers it may use.

**Memory** holds facts with the place they came from. A bot finds them by words and by meaning, and you can have one
forgotten.

A **task** is something you teach a bot once, in your own words: when it applies, the steps, and your rules for it. The bot
keeps your sentences as you said them, and an undo takes a change back.

**Skills** are folders with instructions that a bot reads when it needs them. The ones that come with the program are in
`recipes/`.

## Models

There are adapters for Anthropic, OpenAI and Google, one for services that speak the same protocol as OpenAI's, and one for a
model server at a socket on the same Mac. They sit behind one interface, and a run can go on with another model when one
fails.

A second way uses a Claude plan. There the daemon starts Anthropic's own agent program with its tools switched off and gives
it the tools of Xinu Bot. Every use of a tool passes the same rules.

## Tools

These are built: files, reading documents and spreadsheets, shell commands, web search, reading web pages, memory,
search in earlier talks, handing work to other bots, tasks that you teach, skills, questions and cards to you, servers
of the Model Context Protocol, and things at home.
For the home a development build brings a simulated house, and a release has none.

These are not built: mail, calendar, texting, Slack, a browser, a schedule, and anything that writes to another person.

## The repository

| Folder | Holds |
|---|---|
| `daemon/` | The daemon and its tests |
| `apps/mac/` | Xinu Host |
| `apps/ios/`, `apps/shared/` | The iPhone app and the packages it shares |
| `proto/` | Schemas and generated types |
| `cli/`, `relay/` | The command line and the relay |
| `recipes/` | Starter bots and skills |
| `evals/` | Measurements of the assistant, with a model played from a script |
| `fakes/` | The simulated house |
| `security/corpus/` | Hostile texts that the tests feed to the bots |
| `tools/` | Checks, builds and signing |
| `docs/` | These pages, the design and the pages for running it |
