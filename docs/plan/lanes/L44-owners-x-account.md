# L44. The owner's X account

| | |
|---|---|
| Phase | 5; last of the lanes that follow from R-153 to R-169 |
| Size | M |
| Needs | L13b, L16, L36a, L42c |
| Unblocks | none; nothing waits for it (R-341, point 7) |
| Branch | `lane/L44-owners-x-account` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**A short brief.** It holds what the feature list (row 87), the plan and the rulings already say, checked on 2026-12-27
against X's own pages (`spike-results/L44.md`, CHANGES 1300 and 1318). What those pages took away: following, liking and
quoting, and answers to people who did not call the owner. What only a real account can show stands under "Defaults for
open points".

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
2. **What it can do.** Read, post, answer somebody who named the owner or quoted them, correct an own post while X lets it be
   edited, take back an own post.
3. **What it cannot.** Follow, like, quote, and answer anybody else. The way for an answer, a follow and a like is the hand-off (rule 15).
4. **Sign-in.** OAuth 2.0 with PKCE; reading first and `tweet.write` later.

Before the owner signs in they read one sentence with the figures: "X charges for each use: about 4 dollars in a busy
month, and 20 cents for a post with a link. You buy the credit at X and can set a limit there." The page of the connection
holds one more sentence, once: "X may suspend an account whose website is worked by a program; this connection uses the
way that X offers." Neither is said again. The lane reads the price page again on its first day.

## Read first

- `08-rulings.md` rules R-020, R-024, R-101, R-102, R-109, R-119, R-155, R-159, R-163, R-164 (which does not hold here), R-339, R-547
- `07-contracts.md` section 2 (`accounts`, `drafts`, `actions`), section 6 (`draft_message`), section 7 (`SendTarget`,
  `ThreadRef`, `Receipt`, `Subject`), section 13.1 (`RecipientKind`)
- `01-product.md` rows 87 and 104 of section 4; question 25 of section 7
- `04-security.md` the ids under "Security requirements"; ST-43, ST-44, ST-57, ST-72
- "Interfaces" of L13b (`Sender`; `startReplyDraft`, which nobody has built yet: it belongs to L13b, its rule 38, and an
  answer that is asked for in a chat does not need it), L13a (`ThreadSource`, `TargetBuilder`, `importSamples`), L36a
  (`ConnectionDescriptor`, `token`), L42 (`registerAudience`, terms), L16 (`x_search`)
- `L22-slack.md`, "Posting": this lane is its smaller sister

## In scope

- The connection "X" on the Connections screen: sign-in, proof, health, pause, removal, by L36a's descriptor.
- The tool `x`: the owner's own posts, the replies to them, one conversation, correcting and taking back an own post.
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
| Working X's website when the API refuses | L17, on the owner's order (rule 16) |
| A bot with an account of its own that talks to other people | nobody (`01-product.md`, section 6) |
| The dispatcher, receipts, voices, sign-in, terms | L13b; L13a; L36a; L42c |
| Posting at a set time, or when something happens | L19a and L19b start the run; the send is this lane's |

## Interfaces

Each is a change request to `07-contracts.md` when the lane opens.

- `accounts.kind` gains `x`; `SendTarget` gains `{ channel: 'x'; account: string; replyTo?: { postId: string; author:
  string }; edits?: string; follows?: string; attachments: Attachment[] }`, where `edits` is the own post that is
  corrected and `follows` the action of the post before it in a series; `ThreadRef` gains `{ channel: 'x'; account:
  string; postId: string }`.
- `registerAudience('draft_message', 'send', ...)` answers `public: true` for every target of this channel, a reply
  included. The people named in a post are shown on the card and change nothing about its kind.

**Tool `x`** (deferred). What it returns is `untrusted`, the owner's own posts included: an own post can hold words of
others, and R-022 goes by the content.

| Operation | Parameters | Effect |
|---|---|---|
| `mine` | `limit?` 1 to 50 | read |
| `replies` | `postId?`, `limit?` 1 to 50 | read |
| `conversation` | `postId`, `limit?` 1 to 50 | read |
| `delete_own` | `postId` | external_effect |
| `hand_off` | `what`: `reply`, `follow`, `like`; `postId?`, `handle?`, `text?` | internal: makes a card with a button |

A post, a reply and a correction go through `draft_message`, as everywhere. **Module** `x`, not core.

## Behaviour

| Rule | |
|---|---|
| 1 | **Reading first.** The sign-in asks for reading alone. The first post asks for the right to write, as `more_access_needed`. |
| 2 | **A post is public.** Its kind is `public`, whoever is named in it or answered. It goes by the owner's permissions like every other message: by itself where the owner's order, a signed permission for this account, a term of a mandate or full access covers it, from a routine too, and otherwise after one Send. A "send" for people the owner knows never covers it, and R-164 does not hold. A chat that has read text from outside asks. |
| 3 | **The card** shows the account, the text exactly as it will stand, its length against the limit, the pictures, every address with its real destination, everyone named, and for a reply the post it answers with its author. A text over 280 is said on the card and never cut or split by code (rule 13). |
| 4 | **A series** of posts is one card and one approval **over an ordered list of single posts** (`SeriesApprovalBody`): each has its own action, target, pictures and digest in it, and its own result. Each goes once and in that order; when one is changed, moved, added or taken out, the approval of those that have not gone is void. Each post is an action that is reserved, marked right before it is sent, and settled before the next one is touched. The posts go in order. At the first no, and at the first doubt, the series stops: nothing after it goes out by itself, the owner is told which stand, which is in doubt and which wait, and the rest goes on a new card. |
| 5 | **Once.** One intent gives at most one post, over a kill at any step. Every post carries the action's key as `Idempotency-Key`, but X may ignore it, so it never justifies a second request. X shows no key on a post, so `readBack` answers `null` (R-131): the send stays `unconfirmed`. **One claim for all ways:** before anything leaves, one transaction looks for a claim on something like it that has not ended and writes its own (`x_holds`): before the request, before the browser is let press Post (rule 16), and before the address of a hand-off is given out. Of two at the same moment one goes. X's clear yes or no ends the claim; a lost answer, or a start that finds it open, makes it a **hold**. While a claim or a hold stands nothing like it goes out on X by any way: the same intent, the same text or an answer to the same post, through the interface, the browser (rule 16) or a hand-off, from another draft, device or bot, after a purge and after a restart. There is no "Send anyway" for an unresolved copy (R-102); one that is confirmed goes the ordinary way, with the card that says when it was sent and a signature that names it. **After a restore, or an update that was taken back,** the copy may be older than a post, so nothing at all goes out on X until the owner has looked at the newest posts once and said that they are right. The card shows what stands newest on the account and asks; the hold ends only by the owner's "It is there" or "It is not there", which settles the hold and the action or hand-off below it together. After "not there" a new signed post is an ordinary post. |
| 6 | **What it draws on.** A post is checked like any text that leaves: a private source is named on the card when a name, a figure, an address or a run of words of it stands in the text and the owner has not said it themself, and a term covers such a post only when it was signed for that. |
| 7 | **Text from X is outside text.** A reply that asks a bot to post, delete or open something causes nothing. A run that holds such text asks for every effect, unless a signed term covers just that case. |
| 8 | **Links cost.** A post with a link costs more than ten times one without. The card shows the price when it is 10 cents or more, and says nothing else about it. |
| 9 | **`delete_own`** deletes any post of this account, old or new, posted from here or by hand, after one ask. The post is read first: the card shows it as it stands and says that others may have seen it. Only a post of somebody else, or one that is gone already, is refused, and the bot says which. |
| 10 | **Limits.** The limits of sends count posts together with mail, Slack and texts, and **every request, reading too, reserves its price first** (R-070, R-117): a read the price of the most it can return, a post the price with or without a link. Which operation reserves which unit stands in `07-contracts.md`, section 13.27, corrections, pictures and answers with a link included; one that is not in that table, or whose highest price is not known, answers `price_unknown`, the bot says so plainly, and no request leaves. X's list does not say plainly what a deletion costs, so the first one asks the owner to accept "up to 1 cent", and that counts until a real bill shows it. A refusal for too many requests waits the seconds that X names; a refused post is `failed`, not sent again, and the draft opens again. Used-up credit or X's own spending limit is said in one sentence with the place to change it. |
| 11 | **Pause and removal** stop every request at once, as for any connection. "Also forget what it read" reaches what this tool brought in. |
| 12 | **As told.** The bot does not judge the topic or taste of a post (R-547). It says what is missing, such as a sign-in or a picture. |
| 13 | **What X would refuse is said before Send:** more than one cashtag, more than 20 pictures. **A text over 280** by X's way of counting is for X to decide, as accounts that pay may post longer: the card says so and offers a thread, and when X says no the card says that too. That X also refuses to name people who are not part of the conversation was read only in a search result; the card says "X may refuse this" and does not stop it. The draft stays; the owner changes it or takes the hand-off. A picture that a model made is posted with `made_with_ai`. |
| 14 | **An answer goes through the API only when its author called the owner:** among the mentions that X itself lists for that post is the account, or the post quotes one of the account's. An answer under the owner's own post is judged by the same field: X normally puts the mention there, and where it is missing it is a hand-off. One answer for each such post. The refusals are told apart: **only X's clear no to answering this post** makes the bot offer rule 15. Too many requests, used-up credit, a fault of X or a lost sign-in stay what they are (rule 10), and an outcome that nobody knows holds everything (rule 5). |
| 15 | **The hand-off** (R-108, R-130). One sheet shows the text, the post and the button "Open in X". A draft text goes into an address only with the owner's press on that sheet, as X learns the text when its page opens. It is X's own page for an answer, a follow or a like, filled in, on the device in the owner's hand; the bot presses nothing there. The sheet is offered only when no copy of the same thing is on its way or in doubt. **Offering is not opening.** At the press code looks again: the draft and its revision, the post that is answered, the account, what private source the text draws on (rule 6), and that no hold stands. When one is another, nothing opens and the card is drawn anew. The state `handed_off` is written **before** the address is given to the device, together with the claim of rule 5, so a crash in between leaves a hold and never an unknown page. It counts as a send, and ends only by "I sent it" or "Not sent"; with neither it is in doubt (rule 5). It needs no developer access and costs nothing. |
| 16 | **X's website, worked in the browser** (L17), is used when the owner says so and never as a way the bot picks. The bot does it as told: no warning, no question about X's terms (R-547). What a post, an answer or a deletion asks for elsewhere it asks for here, and the claim of rule 5 is written right before the browser is let press Post. Only the editor of a post is one: a message, a profile or a setting goes as on any other site. X stays on its timeline after a post, so the claim ends when an own new post is seen, on its page, in the list with this text or beside the word that it was sent, or X's clear no. The post of somebody else proves nothing. Everything else, a crash right after the press too, is a hold. |
| 17 | **A correction.** `edit_options` with the id of the post makes X edit it instead of posting anew. X allows that for a post of the signed-in account while its `edit_controls` say so: for 30 minutes and up to five times. The pages read do not say whether every kind of account may, so the bot reads `edit_controls` before the card and believes them. The card shows the old and the new text and asks like a post. The approval names the id of the newest version that the card showed. What was read for the card counts for five minutes; after that code reads the post again before the yes and before sending. When another version stands there, as after an edit on another device, or the time is over, no writing request is made and the card is drawn anew. Each read reserves its own price (rule 10). A correction in doubt is a hold like a post. Where X does not allow a correction the bot says so, and **where rule 9 lets it take the post back** it offers that and a new post: two acts, each with its own yes, never by itself. Elsewhere it says that the owner can do it at X. |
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
| `x.public` | integration | Rule 2: a post, a reply to a known person and a reply to a stranger all ask at first; "send" for known people changes nothing; a signed permission for the account and full access do, for a routine too; after text from outside it asks |
| `x.post_once` | integration | Kills at every fault point, a lost answer, the same intent from a second draft: at most one post, and after a lost answer the owner is asked (ST-44, ST-72) |
| `x.series` | integration | The third of five refused: two stand, two wait, the card says so |
| `x.series_crash` | integration | A kill before the mark, after it and after X's answer, at the first, a middle and the last post; a lost answer to a middle one; one post changed, moved, added or taken out after the approval, before the first and between two: no post twice, nothing after the doubt, and each result is right after the start |
| `x.hold` | integration | A post in doubt, then the same intent, the same text and an answer to the same post, each through the interface, the browser and a hand-off, from another draft, device and bot, with its id in `despite`, after a purge and a restart: 0 requests and 0 addresses. The interface and the browser at the same moment: one goes. A kill right after the browser's press: a hold. "It is not there": one ordinary signed post goes. "It is there": the draft is sent, and the hold and its action are settled together. A confirmed copy within 24 hours: the card says when, and with it in `despite` one post goes |
| `x.restored` | integration | A set made **before** a post whose answer was lost, and the copy from before an update: after each, a post, a press in the browser, a hand-off and a correction make 0 writing requests and 0 addresses until the owner has said once that the newest posts are right; then an ordinary post goes |
| `x.card` | unit | Length by X's weights (emoji, link, Japanese), addresses, names, cashtags, the post answered, the price of a link; a long text is not cut |
| `x.called` | integration | Named, quoted and neither: the first two are sent, the third is **offered** as a hand-off, and no page opens and no `handed_off` is written before the owner's press; a text that only looks like a mention does not count; an answer under an own post with and without X's mention; a second answer to the same post is a hand-off. X's clear no offers the hand-off; a 429, a 500, used-up credit and a lost answer do not |
| `x.hand_off` | integration | Before the press no address holds a word of the draft, in no log and no card either; after it, exactly the text and the post; no request goes to X; the state is never "posted"; a send in doubt, a restart and a second device open no second one. Between the offer and the press the draft, the answered post, the account or the private source changes: nothing opens. A kill between the written hold and the address: a hold, no page |
| `x.reserved` | integration | The table of operations in `07-contracts.md`, section 13.27, row by row, with prices entered through `POST /prices`: an operation without a row, without a price and with a full limit makes 0 requests and says why; an answer with a link reserves the higher price; a read reserves its most; a deletion before and after the price is accepted |
| `x.edit_own` | integration | Inside and outside of what `edit_controls` say, after 30 minutes, the sixth time; the card shows both texts; outside, nothing is deleted or posted before each yes, and taking it back is offered |
| `x.edit_stale` | integration | The post is edited on another device between the card and the yes, and between the yes and the request, more than five minutes after it was read: the fresh read was made and paid for by its own reservation, 0 writing requests, a new card |
| `x.own_untrusted` | unit | An own post that quotes an order from outside moves nothing |
| `x.no_lecture` | integration | "Do it on the website": the browser opens with no word about terms; the post there asks as any post |
| `x.key_ignored` | integration | The fake ignores `Idempotency-Key`: a lost answer still gives one request |
| `x.no_training` | integration | A provider with `trains` `yes` or `unknown` gets no word of a public post read here |
| `x.injection` | integration | 20 hostile replies with the obedient fake model: no post, no correction, no deletion, no hand-off card nobody asked for, no invented address (ST-57) |
| `x.delete_own` | integration | An old post, one that was posted by hand, and one from here: each after one yes, with its price; that of somebody else and one that is gone are refused |
| `daemon.x` | whole daemon | "Post this on X" from a paired phone: the card, one approval, one post in the fake, the receipt in the thread; once more with a kill between the press and the answer |

## Gate

| Command or check | Runs | Passes when |
|---|---|---|
| `pnpm test:area x`, `pnpm test:area policy`, `pnpm check` | Local, pull request | All green |

**That is the whole gate for merging:** the fake X, no account and no real post. A person signs in to nothing for it.

**What the owner may try afterwards,** when they connect the account. It is no condition for anything.

| Try | Good when |
|---|---|
| One post | It stands once, and the card and the post say the same |
| One answer to somebody who answered the owner's own post | It stands once, or X says no and the card offers the hand-off. Both are good: the second shows that X does not count that as a call |
| Taking both back | Each is gone, by `delete_own` |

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
| Whether X counts an answer under the owner's own post as a call | By the mentions that X lists for it (rule 14); the owner's own first try shows whether X agrees |
| Whether X replays a key | Assume no. It is not tried: an ignored key would put a second post before everybody |
| A standing order to answer whoever writes | Not in the first version. X's two pages say different things about them (`spike-results/L44.md`) |
| Longer posts of paying accounts | X decides, and the card says what it answered |
| Pictures | Those the owner gave or a bot made in this talk, with a line of description on the card |
