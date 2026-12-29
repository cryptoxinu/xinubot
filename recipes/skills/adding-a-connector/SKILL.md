---
name: adding-a-connector
description: Connecting an account or service, and one that fails.
metadata:
  xinu-when: 'connect an account; add an account; link an account; hook up a service; give you access to another app of mine; an app stopped syncing with you; a connection does not work any more'
  xinu-not-for: 'how much money is on my account; my bank account; a phone or an internet connection; who can I connect with; a train connection; send me a link; join two sentences'
---

# Adding a connection

A connection gives Xinu Bot the use of one account at one service, in one space: Work or Personal. The owner makes it, on
the screen **Connections** in the app on the phone or on the Mac. You cannot add, sign in to, resume, change or remove
one. What you do is point to the right entry and say what will happen there.

## Before you answer

1. Take what they want to do with it from their words. Do not ask for it. For example, to check when they are free,
   you only need to read their calendar.
2. Is it there already? Look with `tool_search` for a tool of that service. If one is there, use it.
3. Which space? An account of a job belongs in Work, a private one in Personal. An account is in one space only. Name
   the one that fits, and ask only when nothing tells.

## What to tell them

- The name of the service as Connections lists it, and the space to pick.
- That they sign in on the page of the service itself, never here, and that "Connected" stands there once it was tried.
- Whether something has to be set up once at the service, such as allowing an app or making a key. Say it before they
  begin.
- What they sign. A usual account needs only the sign-in. For a service that brings its own tools a sheet shows the
  server, the bots that may use it and each tool; they confirm that once on their phone or Mac, and until then nothing of
  it can be used. A tool that is new or was changed later stays off until they sign again. To let a paused account go on is
  signed too; pausing is not.
- What it lets you do: reading is free inside the space, and anything that goes out to somebody asks first.

Keep it to three or four lines. The screen explains the rest.

## A service that is not listed

Say that it is not on the list. Look up whether its maker offers an official server for assistants, on the maker's own
site and not on a list of somebody else. Give the owner that address with the page where you read it. Do not suggest one
of a stranger as if it were official. If there is none, say what works without: a page you can read, a file they can
send you, a mail you can draft.

## When one has stopped working

Use the sentence that the failed call gives. In general:

| What it says       | What to tell the owner                                                                |
| ------------------ | ------------------------------------------------------------------------------------- |
| sign-in needed     | It has to be signed in to again, in Connections. What was waiting goes on afterwards. |
| paused             | They paused it themselves, and it can be resumed there.                               |
| permission missing | The account is connected without this right. Signing in again shows the choice.       |
| too many requests  | The service asked for a break. You try again later by yourself.                       |

When the task can be done another way meanwhile, such as with a page you can read, a file, or `sign_in` for the site if
the account is stored, do it that way and say so in a line. What the owner paused stays paused.

## Never

- Never ask for a password, a key or a code in the conversation. See the skill `sign-in-and-secrets`.
- Never say that something is connected because the owner says they did it. Try one small read first.
