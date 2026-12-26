# Running your own

**You cannot do this yet.** This page says what is missing, what you will need, and how to look around until then.

## What is missing

- **A release.** Xinu Host starts only from the Applications folder and only when it is signed. The scripts that build,
  sign and check it are here (`tools/src/host-app.ts`, `scripts/install-mac.sh`), but no release has been made with them, and
  nobody has followed them from start to end on a second Mac.
- **The screen "Set up".** Some pages here speak of it. It is where you will enter the key of a model and your limits for
  spending. Without it the program has no model to ask.
- **The way from the phone to the Mac.** The library that makes it is not in the build. Without it the phone reaches the
  Mac only over a private network that you run yourself, by its name there and with HTTPS.
- **A trial of the updates.** The code that fetches a new version, checks where it was built and goes back when it does not
  come up is here. It has only met releases made up by the tests.
- **Most of the services** a real assistant needs. The table in the [README](../README.md) lists them.

## What you will need

| | Why |
|---|---|
| A Mac with Apple silicon that stays on | The daemon runs there and holds the data. A separate user account on it is enough, but an administrator of that Mac can read everything |
| An iPhone with iOS 27 | The app, and your face for approvals |
| Membership in Apple's developer programme | To sign the Mac app and to put the phone app on your phone. There is no copy signed by us |
| A key from a model provider, or a model on that Mac | [A model on your own Mac](operations/local-models.md) describes the second way |
| A place for the backup that is not that Mac | A folder on another disk or another machine |

The names of the builder are placeholders in this repository. You put your own team and your own prefix into
`apps/mac/Config/Identity.local.xcconfig`, which Git ignores.

## What you can do today

**Run the checks.** `pnpm install --frozen-lockfile`, then `pnpm check`. It takes a while. On Linux some tests of the sandbox
are left out.

**See the phone app with invented data.** The [README](../README.md) says how. `scripts/pictures.sh <folder>` takes the pictures
that you see there. The variables of the environment that it uses open other pages too; `apps/ios/App/DemoStart.swift` lists
them.

**Run the assistant's measurements.** `pnpm evals` plays whole tasks with a model that reads from a script. It costs nothing
and sends nothing.

**Try the whole assistant with made-up data.** `pnpm try` starts the real daemon on an installation that a script has made, with
its bots, tasks and conversations, and prints the line that connects the phone app in the simulator. A script plays the model.

**Start the real daemon for development.** Two terminals, on a Mac, with a folder that you can throw away:

```sh
mkdir -m 700 /tmp/xinu-try
node daemon/test/support/mac-server.ts --data /tmp/xinu-try --port 47700
```

This puts a stand-in for Xinu Host beside the daemon that says yes to everything. It is made for tests. Never use it with a
real key or a real account.

```sh
pnpm house simulate --data /tmp/xinu-try
```

This adds a simulated house to it.

## The pages for later

[docs/operations](operations/README.md) has the pages for setting it up, for a loss and for stopping. They describe the program as
it is meant to be when it is released, and they are published so that they can be read and corrected.
