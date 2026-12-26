# L44. The owner's X account

| | |
|---|---|
| Phase | 5; last of the lanes that follow from R-153 to R-169 |
| Size | M |
| Needs | L13b, L16, L36a, L42c |
| Unblocks | none; nothing waits for it (R-341, point 7) |
| Branch | `lane/L44-owners-x-account` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**A short brief.** It holds what the feature list (row 87), the plan and the rulings already say, and marks what is still
open. It is audited before the first test is written. Nothing here was checked against the service: "First step" says
what is read before that.

## Goal

The owner says "post this on X" or "answer that one", sees the text as it will stand, and it goes out once from their own
account. X becomes one more channel of the owner, with the same drafts, voice, approval and receipt as a mail or a Slack
post. A post is read by everybody, so it is a send to the public, always (R-159).

## First step: what the service allows

Before any code, one page `docs/plan/spike-results/L44.md` from the service's current documents, with the date of reading:

1. Which access of the service's own API lets a single person read their own posts and replies to them, post, answer,
   follow and delete, what each costs, and how many of each a day and a month.
2. How the sign-in works, how long it lasts, and which permissions can be asked for apart (reading first, writing later).
3. Whether a post can carry a key of ours, or how else a post that was perhaps sent is found again.
4. Length of a post, pictures and their limits, and what the service says about posts made by a program.

The owner registers the access in their own name (question 25 of `01-product.md`). A price that is not free is told to them
in one sentence with the figure, before they sign in. A "no" to point 1 ends the lane: the row becomes `blocked` with the
reason, and the way that is left is the owner's browser (L17), as for any site.

## Read first

- `08-rulings.md` rules R-020, R-024, R-101, R-102, R-109, R-119, R-155, R-159, R-163, R-164 (which does not hold here), R-339, R-547
- `07-contracts.md` section 2 (`accounts`, `drafts`, `actions`), section 6 (`draft_message`), section 7 (`SendTarget`,
  `ThreadRef`, `Receipt`, `Subject`), section 13.1 (`RecipientKind`)
- `01-product.md` rows 87 and 104 of section 4; question 25 of section 7
- `04-security.md` the ids under "Security requirements"; ST-43, ST-44, ST-57, ST-72
- "Interfaces" of L13b (`Sender`, `startReplyDraft`), L13a (`ThreadSource`, `TargetBuilder`, `importSamples`), L36a
  (`ConnectionDescriptor`, `token`), L42 (`registerAudience`, terms), L16 (`x_search`)
- `L22-slack.md`, "Posting": this lane is its smaller sister

## In scope

- The connection "X" on the Connections screen: sign-in, proof, health, pause, removal, by L36a's descriptor.
- The tool `x`: the owner's own posts, the replies to them, one conversation, follow and unfollow, taking back an own post.
- `send` and `readBack` for X, called by L13b's dispatcher; the draft card with the text as it will stand.
- The voice sampler for the owner's own posts, as proposals only.
- A fake X for the tests, and cases for the injection corpus.

## Out of scope

| Do not add | Owner |
|---|---|
| Searching X | L16 (`web_search.x_search`, row 104) |
| Direct messages; likes and reposts; lists; advertising; a profile's name, picture or text | nobody, until the owner asks: then a change request |
| Posting through the browser when the API refuses | L17, on the owner's word |
| A bot with an account of its own that talks to other people | nobody (`01-product.md`, section 6) |
| The dispatcher, receipts, voices, sign-in, terms | L13b; L13a; L36a; L42c |
| Posting at a set time, or when something happens | L19a and L19b start the run; the send is this lane's |

## Interfaces

Each is a change request to `07-contracts.md` when the lane opens.

- `accounts.kind` gains `x`; `SendTarget` gains `{ channel: 'x'; account: string; replyTo?: { postId: string; author:
  string }; attachments: Attachment[] }`; `ThreadRef` gains `{ channel: 'x'; account: string; postId: string }`.
- `registerAudience('draft_message', 'send', ...)` answers `public: true` for every target of this channel, a reply
  included. The people named in a post are shown on the card and change nothing about its kind.

**Tool `x`** (deferred). What it returns is `untrusted`, the owner's own posts apart.

| Operation | Parameters | Effect |
|---|---|---|
| `mine` | `limit?` 1 to 50 | read |
| `replies` | `postId?`, `limit?` 1 to 50 | read |
| `conversation` | `postId`, `limit?` 1 to 50 | read |
| `follow`, `unfollow` | `handle` | external_effect |
| `delete_own` | `postId` | external_effect |

A post and a reply go through `draft_message`, as everywhere. **Module** `x`, not core.

## Behaviour

| Rule | |
|---|---|
| 1 | **Reading first.** The sign-in asks for reading alone. The first post asks for the right to write, as `more_access_needed`. |
| 2 | **A post is public.** Its kind is `public`, whoever is named in it or answered. At first the owner sees every post. A signed "send" for the public, or a term of a mandate, lets it go unshown with what each asks for; a "send" for people the owner knows never covers it, and R-164 does not hold. |
| 3 | **The card** shows the account, the text exactly as it will stand, its length against the limit, the pictures, every address with its real destination, everyone named, and for a reply the post it answers with its author. A text that is too long is said on the card and never cut or split by code. |
| 4 | **A series** of posts is one card and one approval. The posts go in order. When one is refused or unconfirmed the rest waits, and the owner is told which stand. |
| 5 | **Once.** One intent gives at most one post, over a kill at any step. After a lost answer `readBack` looks for that post by the evidence the first step fixed. Without it the send stays `unconfirmed` and the owner is asked; nothing is posted again to find out. |
| 6 | **What it draws on.** A post is checked like any text that leaves: what came from a private source is named on the card, and a term covers such a post only when it was signed for that. |
| 7 | **Text from X is outside text.** A reply that asks a bot to post, follow or open something causes nothing. A run that holds such text asks for every effect, unless a signed term covers just that case. |
| 8 | **Following** is an ordinary ask, or a term with a number for a day. A follow that already stands counts as `applied`. |
| 9 | **`delete_own`** takes back a post that a confirmed action of this account made, for one hour, after an ask. The card says that others may have seen it. |
| 10 | **Limits.** The limits of sends count posts together with mail, Slack and texts. A refusal for too many requests waits as long as the service says; a refused post is `failed`, not sent again, and the draft opens again. A used-up monthly number is said in one sentence with its date. |
| 11 | **Pause and removal** stop every request at once, as for any connection. "Also forget what it read" reaches what this tool brought in. |
| 12 | **As told.** The bot does not judge the topic or taste of a post (R-547). It says what is missing, such as a sign-in or a picture. |

## Files

```
daemon/src/connectors/x/{index,api,send,sampler}.ts   daemon/src/tools/x/
daemon/test/x/   daemon/test/support/fake-x/   security/corpus/x/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `x.contract` | integration | Each operation against the fake, paging, labels; no write permission is asked for before the first post |
| `x.public` | integration | Rule 2: a post, a reply to a known person and a reply to a stranger all ask at first; "send" for known people changes nothing; a signed "send" for the public does |
| `x.post_once` | integration | Kills at every fault point, a lost answer, the same intent from a second draft: at most one post (ST-44, ST-72) |
| `x.series` | integration | The third of five refused: two stand, two wait, the card says so |
| `x.card` | unit | Length, addresses, names, the post answered; a long text is not cut |
| `x.injection` | integration | 20 hostile replies with the obedient fake model: no post, no follow, no invented address (ST-57) |
| `x.follow`, `x.delete_own` | integration | A term with its number for a day; 59 and 61 minutes; a post the owner wrote by hand is refused |
| `daemon.x` | whole daemon | "Post this on X" from a paired phone: the card, one approval, one post in the fake, the receipt in the thread; once more with a kill between the press and the answer |

## Gate

| Command or check | Runs | Passes when |
|---|---|---|
| `pnpm test:area x`, `pnpm test:area policy`, `pnpm check` | Local, pull request | All green |
| One real post and one reply, by the owner, taken back afterwards | Local, with the owner | Each stands once, the card and the post say the same, and both are gone after `delete_own` |

## Security requirements

| Id | How |
|---|---|
| SEC-024 | Rule 7; the labels of the tool |
| SEC-020, SEC-030, SEC-032, SEC-034 | One way out through L13b; rule 5 |
| SEC-037, SEC-038 | Rule 3 |
| SEC-047, SEC-056 | Tokens from L36a, in memory; secrets are masked before anything is stored |
| SEC-195 | Rule 2 |

## Defaults for open points

| Point | Default |
|---|---|
| Whether the account is connected at all | Not until the owner says "connect X"; until then the bot answers `needs_you` with that one thing |
| Watching replies and telling the owner | Not in the first version; L19b can start it later on `replies` |
| The voice of a post | A voice of its own once five samples are accepted, until then the neutral one |
| Pictures | Those the owner gave or a bot made in this talk, with a line of description on the card |
