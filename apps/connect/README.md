# Connecting one Mac

These connections are on trial. Each has its own switch in
[open.ts](../../daemon/src/connectors/more/open.ts). The Chrome page is on in the shipping build, and every other one
is off. Use a trial build with just the connections being tried enabled. Connect each in its own space in Connections. Removing or pausing that account
ends its access. Use the same signed-in macOS user as the daemon. A phone can ask for work there, but it cannot
share a tab on a different Mac.

## One Chrome page

On that Mac, open Chrome’s extension manager, enable Developer mode, load the unpacked
[chrome](chrome) folder and pin Xinu. Copy the extension ID shown there. From this folder run
`./link-chrome "/absolute/path/to/the/daemon/data/folder" extension-id` once, substituting the path and ID.
The installer registers one extension ID for this user in Google Chrome. Keep the unpacked folder in place.
This path needs neither the helper app below nor remote debugging.

Click the pin on the page you want to share and check **Your Chrome tab** in Connections the first time.
The red STOP badge means the page is shared. Ask the bot to read it. A click or typing uses one control
from that read. The usual approval rules apply. For a purchase, check the page’s own payment lines on
the sheet. If they change before the click, nothing is pressed. The new details need fresh approval.
Click the pin again to stop, even from another tab. A new page, a closed
port or ten minutes ends the handoff. The next run needs a fresh handoff. Keep the tab in front for work.
Only the top document on an ordinary web page is available. Password fields, cross-frame controls,
downloads and links targeting other windows are outside this interface. Websites may respond to a click
by navigating or opening another window. The extension never follows into another document. It has no
access to the browser’s cookie store. Remove the extension to uninstall, then delete `org.xinu.tab.json`,
`xinu-tab` and `xinu-tab.path` in Chrome’s NativeMessagingHosts folder for this user.
Safari would need a separate [Safari web extension app](https://developer.apple.com/documentation/safariservices/safari-web-extensions).

Google documents [temporary tab permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab),
[script injection](https://developer.chrome.com/docs/extensions/reference/api/scripting),
[toolbar actions](https://developer.chrome.com/docs/extensions/reference/api/action) and
[native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).

## Drafts

Connect the mail account that Mail uses and allow mailbox changes. Ask for a draft, naming the account
or original message and any files. The bot first makes its usual review card. Saving a specific revision
copies its text, recipients and attachments to that account’s Drafts. Subsequent edits on either side
are separate. Sending stays a separate decision. Check Drafts before retrying after a lost reply.

[Gmail drafts](https://developers.google.com/workspace/gmail/api/guides/drafts) use
[thread IDs and reply headers](https://developers.google.com/workspace/gmail/api/guides/threads).
Microsoft Graph accepts MIME for [new drafts](https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0)
and [reply drafts](https://learn.microsoft.com/en-us/graph/api/message-createreply?view=graph-rest-1.0).
The encoded request must fit 35 MiB for Gmail or 4 MiB for Graph. Other accounts use
[IMAP APPEND](https://www.rfc-editor.org/rfc/rfc9051) with Draft and Seen in a unique Drafts mailbox,
preferring its [special-use flag](https://www.rfc-editor.org/rfc/rfc6154).
Only when there is no unambiguous IMAP destination does the Mac helper try Mail. Mail needs a unique enabled
account with that address and the original message locally for replies. Apple documents
[AppleScript events](https://developer.apple.com/documentation/foundation/nsapplescript).
The installed Mail app’s scripting dictionary defines reply, outgoing message, attachment and save.

## Local apps

For Things, Bear and the Mail fallback, build once with `./build /path/to/new/output` on a Mac with Xcode.
Set SIGN_AS to the development signing identity for a stable local build. The default ad hoc signature is for
testing. Install Xinu Connect.app in Applications, launch once to register its callback, and allow Automation
for Mail or Things when prompted. Keep Things3.app and Bear.app in Applications. Xinu Connect runs for one
request. If an app does not answer, check it before repeating a change.

- Enable Things URLs in Things settings and enter its authorization token in Connections.
  [AppleScript](https://culturedcode.com/things/support/articles/4562654/) reads and finds up to 50 to-dos.
  [Things URLs](https://culturedcode.com/things/support/articles/2803573/) add and update a to-do, including
  notes up to 10,000 characters, start date, deadline and completion. Relative dates use the owner’s time
  zone. Connecting checks the app version. The first update checks the token. This connector has no
  database access or repeating-rule editor.
- Use the token from Bear’s settings. [Bear callbacks](https://bear.app/faq/x-callback-url-scheme-documentation/)
  search up to 50 results, read by identifier, create notes and append, prepend or replace body text.
  Encrypted notes stay in Bear.
- Trello works without the Mac helper. Use a [Power-Up key and personal read/write token](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/).
  Choose from [your boards](https://developer.atlassian.com/cloud/trello/rest/api-group-members/) and
  [their lists](https://developer.atlassian.com/cloud/trello/rest/api-group-boards/),
  [search](https://developer.atlassian.com/cloud/trello/rest/api-group-search/), read, add, edit or move
  [cards](https://developer.atlassian.com/cloud/trello/rest/api-group-cards/). A due date without a time means
  5 pm in the owner’s time zone. List attachments or attach one file from this chat up to 10 MiB.
  Search returns up to 40 cards per page. Board members may see changes and attachments.

## Issue notices

Choose Linear notices with a read-only personal API key or Sentry notices with a token for project and
event reads plus the organization and project slugs. These are separate from the plug-ins. Ask for a routine
and sign its account, prompt and daily limit. The first check starts nothing. Every five minutes the daemon
checks up to 1,000 issues and confirms a new issue is still present before handing its title to the routine.
Short-lived issues and issues beyond that window can be missed. Sentry uses the first-seen date. Linear
reports newly seen open issues assigned to you. These may include previously unseen reopened issues.
If there are more than 1,000, it warns once and tracks newly created issues until the list fits again.
If a service is down or asks the bot to wait, the check resumes
automatically from its previous list. Confirmations share that waiting period. Pending issues remain
queued even after the bot tells you a check has gone unanswered for a day.
Five runs a day is the default, selectable from one to twenty.
The routine has no tools. It runs with the app closed.

[Linear GraphQL](https://linear.app/developers/graphql) uses a fixed query with
[filters](https://linear.app/developers/filtering) for open issues assigned to the connected user,
[paging](https://linear.app/developers/pagination) and [rate limits](https://linear.app/developers/rate-limiting).
Sentry’s hosted API looks up [one project](https://docs.sentry.io/api/projects/retrieve-a-project/)
and [pages](https://docs.sentry.io/api/pagination/) through [unresolved issues](https://docs.sentry.io/api/events/list-an-organizations-issues/) there.
For confirmation, the bot checks only pending IDs using the [Linear issue filter](https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql)
or [Sentry’s individual issue lookup](https://docs.sentry.io/api/events/retrieve-an-issue/).
Both use the [GitHub notices](../../docs/plan/lanes/work-from-github.md) signed polling path.
