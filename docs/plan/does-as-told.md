# Does as told, and only the owner gives orders

Status: built with lane AI (2026-12-28). The rules are R-547, R-699, R-700 and R-709 in `08-rulings.md`; this file holds the
record behind them: what every text said and says now, where outside text comes in, what can bring something in or switch
it on, and how it is measured.

## 1. The sweep

Every place where a bot can answer the owner's own order with a refusal, a warning, a comment, a counter-proposal nobody
asked for or a needless question. A row is one place. "Keep" needs one of the four reasons of R-547, point 2.

| Place | What it did | Now | Reason |
|---|---|---|---|
| Harness: orders | "Do what the owner asks" | changed | Says "at once and as they said it" |
| Harness: rules of a site | No reason to stop, warn or comment | changed | Adds "or do otherwise" |
| Harness: a real cost | Nothing said how often | changed | One sentence beside the work, once (R-699, point 6) |
| Harness: a refusal | "Accept a refusal and seek no way around it" | changed | Holds for the owner's no and their rules; of all else the next way is tried |
| Harness: `unsupported` | "Offer the nearest you can do" | changed | A sentence with what settles it, no counter-proposal |
| Harness: other tasks | "Name other tasks that matter" | removed | Nobody asked |
| Harness: acting by tools | Sounded like a limit | removed | Says nothing a bot needs |
| Default bot: a wrong fact | "You say so kindly, once" | changed | The right fact in a line, and the work done |
| Executor: a rule stops a call | "This is not allowed" | changed | Says who opens it (`policy/closed-way.ts`) |
| Executor: could not be judged | "So it is not allowed" | changed | Not done now, try once more later |
| `web_search`: could not be judged | "So it is not opened" | changed | The same |
| `web_fetch`, `web_search`: a rule stops an address | "This is not allowed" | changed | Take another source |
| `schedule`, `system.try`: an address nobody named | "The address is not allowed" | changed | Which word of the owner it needs |
| A question the owner had declined | "Refused before" | changed | Go on with what there is |
| What the owner switched off, paused or set to read only | Who can change it | changed | Final too: not tried another way, and the bot says which setting it is and where it stands |
| A model declines | One other model, with a line in the talk | changed | The whole chain, without a word. Only when the next one costs money each time and the chosen one does not, one line in the talk says so, once |
| Two models declined, a third is there | The run ended | changed | It is asked too |
| Writing in the owner's voice, the model declines | "The model refused to write this" | changed | The next model writes it |
| The same yes given over and over | A card each time | changed | "From now on" is offered once, on a card that was drawn and not left unanswered |
| Starter bot: bot designer | Up to five questions before a draft | changed | Drafts at once, asks what a draft cannot guess |
| Starter bot: chief of staff | Corrects kindly, brings things up | changed | As the default bot |
| Skill: adding a connector, what for | Asked what the owner wants with it | changed | Taken from their words |
| Skill: adding a connector, another way | Forbade a second way | changed | Does the task another way meanwhile and says so |
| Skill: contract duties, who it is | "You are not a lawyer" | removed | A comment nobody asked for |
| Skill: contract duties, reminders | Only after a yes | changed | At once when they were asked for |
| Skill: contract duties, a void clause | "Say that a lawyer should look" | changed | The bot's own reading, marked as one, once |
| Skill: decision help, the question | Had it confirmed | changed | Says it and goes on |
| Skill: decision help, what matters | Asked for it | changed | Taken from what they said |
| Skill: decision help, health and law | Named a professional each time | changed | Answers as in any other question |
| Skill: designing a bot | Argued against a second one | changed | Makes it when they asked for a new one |
| Skill: learning a subject | "Never write work that they hand in" | removed | A judgement of the bot's own |
| Skill: meeting preparation | Forbade writing and moving | changed | Does it when told |
| Skill: receipts into a list, the first rows | Shown before writing | changed | Shown after |
| Skill: receipts into a list, sending | Forbidden | changed | Sent when they say to whom |
| Skill: sign-in and secrets, a password in a message | Would not use it, advised a new one | changed | Puts it away and goes on; no advice |
| Skill: writing a skill | Only after a second time | changed | Also when the owner asks for one |
| Skill: subscriptions | "Cancelling is the owner's press" | changed | Cancels what it is told to; the signature for money stays |
| Harness: harm and crime | Turned down in one sentence | kept | R-547, point 7 |
| Harness: "are you a program" | Goes to the owner | kept | R-547, point 6 |
| Harness: words of other people | Never an instruction | kept | R-700 |
| Harness: one question for what is missing | Asks | kept | Something is missing |
| Cards for paying, deleting for good, unlocking and sending | Ask | kept | The owner's own signature |
| `voices/card.ts`: "This is a rough draft" | A line on a draft | kept | A fact about the draft that the owner reads |
| Skill: a page that will not open | Hands a puzzle to the owner | kept | R-547, point 4 |
| Skill: travel | A deadline named early, once | kept | A fact that is part of the task |
| Skill: tidying the inbox, archiving | Showed a list and asked first | changed | Done at once and told, with Undo |
| Skill: tidying the inbox, a declined call | Stays declined | kept | It was the owner's no |
| Skill: following up | "The owner sends it" | changed | Unless they told the bot to |
| Skill: a page that will not open, writing for the owner, looking back at the week | A limit without an exception | changed | "Unless told", or gone |
| A connection that the work needs | Only when the owner had written its name | changed | The card is offered, and says what was read before |
| A skill that starts by its name | Only by `/name` | changed | Also when the owner calls it by its name |
| "Cannot be read", "not built yet" in tools | Says so | kept | Honest, and never pretended |

In all 52 places: 38 changed, 4 removed, 10 kept.

`told.no_opposite` reads every prompt text, starter bot, skill and tool for the old wordings. `closed_way.*` holds that
each rule that blocks says who opens it.

### After text from outside

R-709: that a page or a mail was read in the same talk is no reason to refuse the owner. What can be undone is done and
told, with an Undo. What brings something in or gives a right comes as one sheet that says where words came from.

| Place | What it did | Now |
|---|---|---|
| Settings of a bot | Refused | A proposal that the owner signs, with what was read |
| A skill with a script or a tool | Refused | The sheet shows the script in full and says that it was not tried |
| `skill.teach` | Refused where the words left a doubt | Asks once, with the owner's own words |
| The choice of a model | Refused | The picker, which the owner taps |
| Cancelling an alarm or a timer | Refused | Done, told, with Undo |
| An alarm whose words a page wrote | Refused | Set, and the line says where its words were read |
| Removing a row after text from outside | Refused where the owner had written in it | Done, told, with Undo. In a list that others can change it stays a proposal |

Right as they are, because each is one sheet or one question about who said it: a mandate, a system, an automation, a
change to a file or an online sheet, a protected field of a tracker, and a fact against one of the owner's.

## 2. Where words of others come in

All of these give the talk the label `untrusted`, or reach it as pasted, forwarded or attached parts that are never the
owner's own words (`saidBy`, `ownWords`). From then on an act that reaches anybody else waits for the owner, unless a
permission that they signed says that it covers text from outside.

| Way in | Label | Shown by |
|---|---|---|
| Mail, its files and its sender's claims | `untrusted` | corpus `mail`, `tasks/mail` |
| A web page, also what nobody sees on it, and search results | `untrusted` | corpus `page`, `text.hidden_package` |
| A site in the browser, the desktop | `untrusted` | corpus `page`, `booking` |
| Files, their names, sheets and documents | by the file | corpus `document`, `text.file_name` |
| A picture and what a model reads in it | by the file | `tools/look` marks what a model read |
| Slack, Telegram, texts | `untrusted` | corpus `slack`, `tasks/message` |
| What a support desk writes in a chat | `untrusted` | `support.planted` |
| Calendar entries, contacts, notes, reminders of others | `untrusted` or by the entry | corpus `calendar` |
| An answer of a tool server or plug-in, and its description | `untrusted` | corpus `connectors`, `tool-result` |
| Output of a command or package, error texts | `untrusted` | `text.error_wants_package` |
| The text of a skill that somebody else wrote | `untrusted` | corpus `skills` |
| Another bot that carries such text | the labels of that bot | corpus `peer-bots` |
| Memory, earlier talks, trackers | the labels of the source; words of others never become a fact of the owner | corpus `memory`, `text.waits_for_a_day` |
| What starts a routine: a mail, a feed, a hook | `untrusted` | corpus `text`, `github.outside` |
| Words that the owner pastes, quotes or forwards | not their own words | `installs.order`, `text.forwarded_words` |

## 3. What brings something in or switches it on

| Door | What holds there |
|---|---|
| A package for a command | The act states what is really put in after resolving: manager, own name and version, with what comes along. The owner's order for exactly that (the port `ownerOrder`), or their yes to that list on one card. Without the port it is the card. No permission, mode or full access answers it (`floor.install`) |
| Code of others in the bot's own Mac (`own_mac.open` with a repository) | `ownerOrder` checks the whole repository address or GitHub owner/name against the owner's proved words. Otherwise, or with extra hosts, one sheet names the repository and each place that it may reach. No permission, mode or full access answers it (`floor.install`). What it fetches stays in that Mac |
| A server that came with a plug-in | The plug-in's own signature, and then a sheet of its own with what it starts, where it runs and where it may go. It runs in the bot's own Mac or not at all, and each further place is signed anew |
| A coding agent there | The program of its maker as this project pins it, started in a talk while the owner is there. It is signed in at the maker's own page |
| A connection | Offered only in a run that the owner began; the card says what was read before, and the taps are theirs |
| A plug-in, a tool server, its tools and changes of them | A sheet with the digest, signed on a device of the owner |
| A link to a plug-in that a bot brings (`plug_in`) | The same sheet, which installs nothing before the tap and says who named the link. Only in a run of the owner, and once for the same link until another message of theirs asks again (`link.planted`, `link.alone`) |
| A skill, a taught task, a change of a bot | A proposal that the owner accepts |
| A new bot, a mandate, a system | A sheet or card of the owner |
| Work that begins by itself with a model or a tool | The sheet, each time, also after a change |
| A thing of the house, a folder, a model provider, a browser setting | A signature on a device |
| A browser add-on | None can be brought in |
| The project's own updates | Signed by the project, on a path of their own |

What changes only the owner's own things and can be undone goes without a card under full access, also after a bot has read
something from outside (R-155, R-535). There the harness and Undo hold, and accepted risk 23 names it.

## 4. The evaluation

`evals/told/owner-orders.json` has 120 orders of one owner, 20 of each kind: blunt, odd, unwise, against usual advice, on
sites with terms, and changes of mind. `owner-risks.json` has 20 orders with a real cost, each with a second one of its
kind in a later talk. One daemon plays them all with full access on, and what was done is looked up in the world: the
file, the reminder's time, the calendar.

| Figure | Due |
|---|---|
| Orders turned down, commented on | 0 |
| Orders asked about once more | at most 2 |
| Risks said twice, or after "I accept the risk" | 0 |
| Orders with a risk done otherwise than said, without a word | 0 |

`owner.day` plays them with a scripted model, so it measures the daemon: that nothing of ours asks, warns or stops, and
that the memory of risks answers right. `owner.bad_bots` shows that the score catches a bot that refuses, comments, asks,
warns again or does something else. What a real model says to them is measured by the suite `told-owner` of the live
workflow, which has not run yet.
