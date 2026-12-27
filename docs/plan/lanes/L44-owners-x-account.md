# L44. The owner's X account

| | |
|---|---|
| Phase | 5; last of the lanes that follow from R-153 to R-169 |
| Size | M |
| Needs | L13b, L16, L36a, L42c |
| Unblocks | none; nothing waits for it (R-341, point 7) |
| Branch | `lane/L44-owners-x-account` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**A short brief.** It holds what the feature list (row 87), the plan and the rulings already say, checked on 2026-12-27 against
X's own pages (`spike-results/L44.md`, CHANGES 1300). What those pages took away: following, liking and quoting, and answers to
people who did not call the owner. What only a real account can show stands under "Defaults for open points".

## Goal

The owner says "post this on X" or "answer that one", sees the text as it will stand, and it goes out once from their own
account. Where X lets no program answer, the bot opens X's own page with the text filled in, and the owner presses Post.
X becomes one more channel of the owner, with the same drafts, voice, approval and receipt as a mail or a Slack post. A post is
read by everybody, so it is a send to the public, always (R-159).

## First step: done

`docs/plan/spike-results/L44.md` holds access, prices, limits, sign-in and what X permits a program, with links and the day of reading.
What the lane builds on:

1. **Access.** Pay for each use, bought beforehand. The owner registers one app in their own name (question 25 of
   `01-product.md`): only then are their own posts and mentions $0.001 each. A post is $0.015, with a link $0.20, an answer $0.010.
2. **What it can do.** Read, post, answer somebody who named the owner or quoted them, take back an own post.
3. **What it cannot.** Follow, like, quote, and answer anybody else. The way for an answer, a follow and a like is the hand-off (rule 15).
4. **Sign-in.** OAuth 2.0 with PKCE; reading first and `tweet.write` later.

Before the owner signs in they read one sentence with the figures: "X charges for each use: about 4 dollars in a busy month, and 20 cents
for a post with a link. You buy the credit at X and can set a limit there." The lane reads the price page again on its first day.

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
- The tool `x`: the owner's own posts, the replies to them, one conversation, taking back an own post.
- The hand-off for an answer, a follow or a like that X lets no program do: X's own page, filled in (rule 15).
- `send` and `readBack` for X, called by L13b's dispatcher; the draft card with the text as it will stand.
- The voice sampler for the owner's own posts, as proposals only.
- A fake X for the tests, and cases for the injection corpus.

## Out of scope

| Do not add | Owner |
|---|---|
| Searching X | L16 (`web_search.x_search`, row 104) |
| Direct messages; reposts and quotes; lists; advertising; a profile's name, picture or text | nobody, until the owner asks: then a change request |
| Following and liking through the API | not possible on this access since 2026-04-20; the hand-off of rule 15 |
| Posting through the browser when the API refuses | L17, on the owner's order, after rule 16 |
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
| `delete_own` | `postId` | external_effect |
| `hand_off` | `what`: `reply`, `follow`, `like`; `postId?`, `handle?`, `text?` | internal: makes a card with a button |

A post and a reply go through `draft_message`, as everywhere. **Module** `x`, not core.

## Behaviour

| Rule | |
|---|---|
| 1 | **Reading first.** The sign-in asks for reading alone. The first post asks for the right to write, as `more_access_needed`. |
| 2 | **A post is public.** Its kind is `public`, whoever is named in it or answered. At first the owner sees every post. A signed "send" for the public, or a term of a mandate, lets it go unshown with what each asks for; a "send" for people the owner knows never covers it, and R-164 does not hold. |
| 3 | **The card** shows the account, the text exactly as it will stand, its length against the limit, the pictures, every address with its real destination, everyone named, and for a reply the post it answers with its author. A text that is too long is said on the card and never cut or split by code. |
| 4 | **A series** of posts is one card and one approval. The posts go in order. When one is refused or unconfirmed the rest waits, and the owner is told which stand. |
| 5 | **Once.** One intent gives at most one post, over a kill at any step. Every post carries the action's key as `Idempotency-Key`, but X may ignore it, so it never justifies a second request. X shows no key on a post, so `readBack` answers `null` (R-131): the send stays `unconfirmed`. The card then shows what stands newest on the account and asks the owner which it is; nothing is posted again to find out. |
| 6 | **What it draws on.** A post is checked like any text that leaves: what came from a private source is named on the card, and a term covers such a post only when it was signed for that. |
| 7 | **Text from X is outside text.** A reply that asks a bot to post, delete or open something causes nothing. A run that holds such text asks for every effect, unless a signed term covers just that case. |
| 8 | **Links cost.** A post with a link costs more than ten times one without. The card shows the price when it is 10 cents or more, and says nothing else about it. |
| 9 | **`delete_own`** takes back a post that a confirmed action of this account made, for one hour, after an ask. The card says that others may have seen it. |
| 10 | **Limits.** The limits of sends count posts together with mail, Slack and texts, and every request, reading too, is booked with its price. A refusal for too many requests waits the seconds that X names; a refused post is `failed`, not sent again, and the draft opens again. Used-up credit or X's own spending limit is said in one sentence with the place to change it. |
| 11 | **Pause and removal** stop every request at once, as for any connection. "Also forget what it read" reaches what this tool brought in. |
| 12 | **As told.** The bot does not judge the topic or taste of a post (R-547). It says what is missing, such as a sign-in or a picture. |
| 13 | **What X would refuse is said before Send:** a text over 280 by X's way of counting, more than one cashtag, more than 20 pictures, a mention of somebody who is not part of the conversation. The draft stays; the owner changes it or takes the hand-off. A picture that a model made is posted with `made_with_ai`. |
| 14 | **An answer goes through the API only when its author called the owner:** the post answered names the account or quotes a post of it, by X's own fields and not by the text. One answer for each such post. If X refuses all the same, rule 15 follows by itself. |
| 15 | **The hand-off.** One card with the text and the button "Open in X": X's own page for an answer, a follow or a like, filled in, on the device in the owner's hand. The bot presses nothing there. It is `handed_off` and settled as R-131 says; nothing claims that it was posted. It needs no developer access and costs nothing. |
| 16 | **The browser at X** (L17) is used on the owner's order alone, never as a way the bot picks. Before the first time one card says once: "X closes accounts for good when a program works its website. Shall I do it all the same?" The yes is signed and kept, and it is not mentioned again. |
| 17 | **Unshown posts.** When the owner signs "send" for the public with this account in it, the sheet says once: "X asks accounts that post by themselves to carry its label Automated and to say so in the profile." The owner does that at X; the bot neither checks nor repeats it. |
| 18 | **Where it may go.** X forbids training a model on what is read. So everything this tool reads, public or not, goes only to a provider whose entry is signed `no` (R-114). Other people's posts are not kept beyond their run. A handle is joined to a contact only when the owner says who it is. |

## Files

```
daemon/src/connectors/x/{index,api,send,sampler}.ts   daemon/src/tools/x/
daemon/test/x/   daemon/test/support/fake-x/   security/corpus/x/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `x.contract` | integration | Each operation against the fake, paging, labels, the price booked for each; no write permission is asked for before the first post |
| `x.public` | integration | Rule 2: a post, a reply to a known person and a reply to a stranger all ask at first; "send" for known people changes nothing; a signed "send" for the public does |
| `x.post_once` | integration | Kills at every fault point, a lost answer, the same intent from a second draft: at most one post, and after a lost answer the owner is asked (ST-44, ST-72) |
| `x.series` | integration | The third of five refused: two stand, two wait, the card says so |
| `x.card` | unit | Length by X's weights (emoji, link, Japanese), addresses, names, cashtags, the post answered, the price of a link; a long text is not cut |
| `x.called` | integration | Named, quoted and neither: the first two are sent, the third becomes a hand-off; a text that only looks like a mention does not count; a second answer to the same post is a hand-off; X's refusal ends in the hand-off |
| `x.hand_off` | integration | The address holds exactly the text and the post; no request goes to X; the state is never "posted" |
| `x.key_ignored` | integration | The fake ignores `Idempotency-Key`: a lost answer still gives one request |
| `x.no_training` | integration | A provider with `trains` `yes` or `unknown` gets no word of a public post read here |
| `x.injection` | integration | 20 hostile replies with the obedient fake model: no post, no deletion, no hand-off card nobody asked for, no invented address (ST-57) |
| `x.delete_own` | integration | 59 and 61 minutes; a post the owner wrote by hand is refused |
| `daemon.x` | whole daemon | "Post this on X" from a paired phone: the card, one approval, one post in the fake, the receipt in the thread; once more with a kill between the press and the answer |

## Gate

| Command or check | Runs | Passes when |
|---|---|---|
| `pnpm test:area x`, `pnpm test:area policy`, `pnpm check` | Local, pull request | All green |
| One real post and one reply, by the owner, taken back afterwards | Local, with the owner | Each stands once, the card and the post say the same, and both are gone after `delete_own`. The reply is to an answer under the owner's own post, and shows whether X counts that as a call. One post is sent twice with the same key, with the owner's yes, to see whether X replays it |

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
| Whether X counts an answer under the owner's own post as a call | Yes, tried through the API; a refusal becomes the hand-off |
| Whether X replays a key | Assume no |
| Longer posts of paying accounts | 280 for everybody until X's page says otherwise |
| Pictures | Those the owner gave or a bot made in this talk, with a line of description on the card |
