<img src="assets/icon.svg" width="64" height="64" alt="">

# Xinu Bot

An assistant for one person that runs on a Mac they own. A program on a Mac that stays on does the work and keeps the
data, and an iPhone app is how you talk to it.

**It is not ready to use.** There is no release to install, there is no screen yet to enter the key of a model, and other
parts are missing. Do not give it real passwords or accounts.

<table>
  <tr>
    <td><img src="docs/pictures/bots-light.png" width="200" alt="The list of bots, light"></td>
    <td><img src="docs/pictures/talk-light.png" width="200" alt="A talk with a bot that asks for an approval, light"></td>
    <td><img src="docs/pictures/approval-light.png" width="200" alt="The sheet on which an action is signed, light"></td>
    <td><img src="docs/pictures/inbox-light.png" width="200" alt="Everything that waits for an answer, light"></td>
  </tr>
  <tr>
    <td><img src="docs/pictures/bots-dark.png" width="200" alt="The list of bots, dark"></td>
    <td><img src="docs/pictures/talk-dark.png" width="200" alt="A talk with a bot that asks for an approval, dark"></td>
    <td><img src="docs/pictures/approval-dark.png" width="200" alt="The sheet on which an action is signed, dark"></td>
    <td><img src="docs/pictures/inbox-dark.png" width="200" alt="Everything that waits for an answer, dark"></td>
  </tr>
</table>

These are screens of the iPhone app in the simulator. The bots, the names and the messages are invented. The calendar and
the mail that you see in them are not built yet: the screens are there, and nothing behind them.

## How it works

You have one or more bots, each with a job, a memory and its own rights. You write to one, it works with its tools, and
it asks you before it does something that reaches other people. You answer on the phone, and an approval is signed with a key
that needs your face.

The model that answers is meant to be your choice: Claude, OpenAI or Google with your own key, another service that speaks
the same protocol as OpenAI's, or a model on your own Mac.

## What works and what does not

"Works" means that the code is here and its tests pass, with invented data and with stand-ins for the services outside. It
has not been used every day by anybody.

| Part | State |
|---|---|
| Talks with bots, their memory, their files, work that one bot hands to another | Works |
| Teaching a bot a task in your own words | It keeps the task and your rules for it. Working through a task by a plan, with a check of each rule, is not built |
| Models by API key, and a model on your own Mac | The program can ask them and change between them. The screen that sets one up is not built |
| Claude on your own Claude plan, through Anthropic's own agent program | In the code, tested against a stand-in. The step that adds such a sign-in is not built |
| Approvals, rules for each bot, limits on spending | Works |
| Web search and reading web pages | Works |
| Reading Excel, Word, PowerPoint, PDF and CSV files, and questions about the tables in them | Works. Scans and changing such a file are not built |
| Commands in a sandbox without network | Works |
| Servers of the Model Context Protocol (MCP) | Works |
| The vault for logins, cards and papers | Takes them in and seals them. Using one is not built |
| Signing in to a Google or Microsoft account | The sign-in is built. The tools for mail and calendar are not |
| Backup and restore | In the code, tested with invented data. Nobody has yet brought back a real Mac with it |
| Lights and other things at home, with rooms in the app | Against a simulated house only |
| The iPhone app | Runs in the simulator with invented data. It reaches a real Mac only over a private network that you set up yourself |
| The app for the Mac you sit at | Not built |
| Mail, calendar, Slack, texting | Not built |
| A browser that the bot drives | Not built |
| Work at set times, notices on the phone, voice | Not built |
| Installer, and updates that you allow on the phone | The code is here. No release has been made with it |

## Try it

You cannot install it yet. [Running your own](docs/self-hosting.md) says what is missing. What you can do today:

**Run the tests.** You need Node at the version in `.node-version` and pnpm at the version in `package.json`. Some tests of
the sandbox need macOS.

```sh
pnpm install --frozen-lockfile
pnpm test
```

**Look at the iPhone app.** You need a Mac with the Xcode named in `docs/dependencies.md`.

```sh
pnpm install --frozen-lockfile
pnpm xcode:generate
open apps/ios/XinuPhone.xcodeproj
```

In Xcode choose Product, Scheme, Edit Scheme, Run, Arguments, and add the environment variable `XINU_DEMO` with the value
`talks`. Then run it in a simulator. The app brings its own invented Mac and connects to nothing.

## What it costs

The program is free. What costs money is the model: you pay its maker directly, for each request, with your own key.
As an example, Claude Opus 5.6 cost 4 dollars for a million tokens of input and 20 dollars for a million tokens of
output on 23 December 2026. The prices the program knows, with their dates and sources, are in
`daemon/data/vendor-models.json`. A model on your own Mac costs nothing for each request.

Nothing that costs money goes out before you have set a limit for the day and one for the month, and a model without a known
price is not used.

You also need a Mac that stays on, and an Apple developer account to sign the apps for your own devices.

## Privacy and security

- Talks, memory and files lie on your Mac. There is no server of ours, and the program sends no usage data to us.
- Once a week it asks GitHub whether there is a newer version. Nothing is installed without your consent.
- What a model needs to answer goes to the company that runs that model. You choose which one each space may use, and you can
  keep a space on models of your own Mac.
- What the bot reads on the web or in a document can try to give it orders. The rules that decide what it may do are
  code outside the model, and what it read from strangers makes them stricter.
- An administrator of the Mac can read everything. If that is a problem, Xinu Bot needs a Mac of its own.

[The security model](docs/security-model.md) has the details and the known limits. Nobody from outside has audited the
code yet.

## More

- [How it is built](docs/architecture.md)
- [Map of the code](docs/MAP.md)
- [Running your own](docs/self-hosting.md)
- [Contributing](CONTRIBUTING.md)
- [Reporting a security problem](SECURITY.md)
- [What changed](CHANGELOG.md)

Xinu Bot is under the [MIT licence](LICENSE). It is not connected with Apple, Anthropic, OpenAI, Google or Microsoft.
