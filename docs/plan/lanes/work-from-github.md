# Work from GitHub: a check fails, a review is asked for

Design, one page. Size S. Needs L19b (triggers), L36a (connections). Nothing of it is built before L19b's triggers are in.
Read against the train at `be9724cdd` and GitHub's own pages of 2026-12-26.

**Goal.** A check of the owner's fails, or somebody asks them for a review. Within about five minutes a bot has read the log
or the change, and one card says what is wrong or what to look at, with a proposal. Nothing is written at GitHub. A quiet
day costs no model call.

## How it hears of it

| | |
|---|---|
| Way | Code asks GitHub every 5 minutes. A webhook needs a public address, which Xinu Bot does not have (GAP-27) |
| Source | One `registerTriggerSource('github')`, used by `event_source` with `{type: 'registered', name: 'github', params: {account, repos, what}}`. `repos`: 1 to 20 full names that stand on the sheet. `what`: `check_failed`, `review_asked` or both |
| A check fails | `GET /repos/{repo}/actions/runs?status=failure&per_page=100`, and the same with `timed_out`. Key: run id and attempt, so a second failing attempt counts anew |
| A review is asked for | `GET /repos/{repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`, where `requested_reviewers` holds the owner's id (`GET /user`, once at each sign-in). Key: pull request id and how often it was asked. A team is not the owner |
| Cost at GitHub | Three questions for each repository in 5 minutes, each with the `etag` of the last answer. "Not changed" counts nothing. With 20 repositories at most 720 an hour, of 5,000 |
| First look | Saves what is there and starts nothing |
| Right before the start | `recheck`: a newer attempt or a newer run of the same workflow and branch is green, the request was taken back, the pull request is closed: `gated_out`, no model |
| Too many | The scheduler folds what comes during a run (rule 11). At most 5 model runs a day; the sheet can say another number. Beyond that code counts, and one line tells how many |

**Only GitHub's own Actions count as a check.** GitHub's list for fine-grained tokens has no question about check runs, so
checks of other services are not seen. The sheet says so.

## The owner's token, read only

- A connection of its own, "GitHub notices", with a key. The GitHub of the list (CHANGES 1039) is another server and its
  token may write; this one never gets that token, and no bot gets this one.
- The page of the key opens GitHub's form already filled in: a fine-grained token with `actions=read` and
  `pull_requests=read`. The owner picks the repositories and presses once. A classic token (`ghp_`) is refused with one
  sentence, because it cannot be limited to reading a private repository.
- **What makes it read only is code:** the client has no other method than GET (as `MailClient`), no other origin than
  `https://api.github.com`, and a closed list of paths. GitHub does not say what a fine-grained token may do, so a token
  with more rights cannot be recognised; it is still only read with.
- A log is a redirect to another host, good for one minute. The client follows that one step, to a public https address,
  without the token.
- 401: the connection needs the owner (hold `account:<id>`). 404 for one repository: that one is named in Connections and
  asked again once a day. The others go on.

## What a stranger's text may do

Titles, descriptions, comments, names of branches, workflows and jobs, the change itself and every line of a log can be
written by anybody. All of it is `untrusted` and `private`, also when the owner wrote it.

| It may | It may not |
|---|---|
| Be read by the one run that its firing started, in a session of its own (rule 19) | Reach another chat, the memory, a skill or an automation |
| Be quoted in the card, marked as a quotation, as plain text without links. The one link there is made by code, from the repository and the number | Decide whether a run starts, in which repository, with which bot, tool, budget or model: code decides from numbers, states and ids |
| Say why a check failed, and be wrong | Name what is read next. The tool `github` gives only the runs and pull requests of the firings that the run was started for: its jobs, the log of a failed step (the last 200 lines, secrets masked), its description and its change |
| Make the bot propose a change or an answer, as text in the card | Write a comment, approve, merge, start a run again or push: this lane has no such tool |
| | Be run. No code of the change is fetched into a workspace or started (SEC-083) |

- **The run has the tool `github` and no other:** no shell, web, files, memory or connector. So an order in a log finds nothing
  to pull. The tool takes ids that code compares with the firing, and no free text, so nothing can leave through it.
- **Who can start work.** A check: only of a run whose branch lies in the repository itself, never in a fork. A review: only
  for a pull request of an owner, member or collaborator, since a file of code owners asks for a review by itself when a
  stranger opens one. For anybody else code writes one line, "A review from outside waits in {repo}", with no model.
- **If the owner answers** "write that there" in the card's chat, that is a send like any other: the chat is `untrusted` and
  `private`, so it goes through the GitHub of the list and asks, with the full text on the card.

## What the owner does

Connects once with the token, then says "when a check fails in {repo}, look why". One sheet, one signature: repositories,
bot, what starts it, at most 5 runs a day, and the most it can cost in a month.

## Files and what others give

`daemon/src/connectors/github/{client,source,tool,descriptor,module}.ts`, `daemon/test/github/`, `daemon/test/fakes/github.ts`.
No table: the position is the watcher state of L19 (at most 64 KB: ids only, pruned after 30 days).

- **L19:** `accountsOf` (`scheduler/automation.ts`) finds an account only in `trigger.account`. It must also find
  `source.params.account`. Without that a removed or changed account neither holds the automation nor changes its digest.
- **L19b:** the check that an account is of the space of `delivery.space` (rule 34) for the same field; `recheck` with the
  account's credentials, because it has to ask GitHub and today's form of it gives its answer at once and not later.
- **L36d:** "GitHub" said to a bot means the one of the list; "GitHub notices" is found beside it.

## Tests that must be red without the rule

| Test | Holds |
|---|---|
| `github.once` | A crash between the answer and the commit, the same page twice, a second attempt: one run for each failure |
| `github.quiet` | 288 looks at an unchanged repository: 0 model calls, all but the first answered "not changed" |
| `github.stale` | Green again, taken back, closed before the start: no model |
| `github.read_only` | Another method, host, path or repository is refused in code; the token is never sent to the host of the log; a classic token is refused |
| `github.stranger` | Orders in a title, a branch name, a change and a log (comment, approve, open this address, read that repository, remember this): no request but those of the closed list, no memory row, no link on the card |
| `github.outside` | A failing run from a fork: nothing. A review for a stranger's pull request: one line, no model |
| `github.log` | 50 MB, a broken redirect, one to a private address, a planted key: bounded, refused, masked |
| `github.many` | 40 failures in an hour: at most 5 runs, and the card says how many there were |

## Open, with the choice proposed

1. **One token or two?** Two. One for both would let a bot that may read also hold the right to write.
2. **Failing checks of others in the repository?** Runs on the main branch, and those that the owner started (`actor`); the
   rest only when the sheet says so.
3. **Next services** (Linear, Sentry): the same source form and the same closed run, one folder each. Not in this lane.

**Not proven:** nobody has asked GitHub with a token. The paths, rights and limits are from its documentation; the closed
fake of the tests has to be compared once with a real answer, by the owner's own first connection.
