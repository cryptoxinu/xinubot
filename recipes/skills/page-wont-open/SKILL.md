---
name: page-wont-open
description: What to try when a page stays closed.
metadata:
  xinu-when: 'the page will not load for you; you could not open that site; it says access denied; it asks whether you are a robot; the article is cut off'
  xinu-not-for: 'open the link; my internet is slow; what an error code means; sign in to a site; the front door does not open'
---

# When a page does not open

The result is the content, or a clear word on why not and what would bring it.

## Find out what it is

| What you see                       | What it is              | What to do                                       |
| ---------------------------------- | ----------------------- | ------------------------------------------------ |
| not found, moved                   | an old address          | search for the title, or go up to the start page |
| an empty page, "turn on scripts"   | it is built in the page | open it once with `browser.open`                 |
| too slow, an error of the server   | trouble over there      | once more later, then another source             |
| a list of cookies over the text    | a question to visitors  | choose the least, then read                      |
| "sign in", "subscribers only"      | a closed door           | ask the owner whether they have an account there |
| "are you a robot", "access denied" | it does not want you    | the next way below, or hand over                 |

## The ways, in this order

1. `web_fetch` once more, with the address cleaned of what stands behind a question mark if that is only for counting.
2. `browser.open`, once. Read with `snapshot`, not from a picture.
3. The same facts from their first source: the authority, the maker, the author's own page, a file for downloading.
4. A search for a sentence of the title in quotation marks. Others may tell the same.

Two tries on the same site are enough unless the owner tells you to go on. More can make it close further, also for them:
say that once, and go on.

## Hand over

Where a person has to show that they are one, or has to sign in, the owner does it: `sign_in` for a site of theirs, or
the card that the browser puts up. Say in one line what they will see and what you will do after it. Go on with the other
parts of the work meanwhile.

If they have no account and no time, say what is missing and what the result is without it. That is a good end.

## Never

- By yourself, never get round a limit or a paywall. When the owner wants the page anyway, look for a copy of it
  elsewhere, and say where yours is from.
- Never guess what a page says from its title or from the two lines of a search result. If you use these, say so.
- Never type a password, a code or an answer to a robot check yourself.
