# The security model

This page says what Xinu Bot protects, how, and where the protection ends. It describes the code that is here. Nobody from
outside has audited it, and there is no release. Please do not trust it with real passwords or accounts yet.

[SECURITY.md](../SECURITY.md) says how to report a problem.

## What could go wrong

An assistant like this one reads text from strangers, knows private things and can act. The first concern is a page, a
document or a message that contains orders for the bot: "send this file to ...". A model can fall for that. So no protection
here relies on the model refusing. The rules are code, they run outside the model, and the model cannot change them.

Other concerns are another account on the same Mac, a lost phone, a stolen pairing code, a bad add-on, and a backup in
the wrong hands.

## Who may talk to the daemon

- Every request of a device is signed with that device's key, carries a time and is accepted once. That also holds for
  requests from the same Mac, because other accounts can reach a port there.
- A device is added with a code that Xinu Host shows for five minutes. Then six digits have to match on both screens, and the
  owner confirms them on both. A device can be removed from another one.
- On the iPhone both signing keys are made in the Secure Enclave and cannot leave the phone. The key for approvals needs
  Face ID or Touch ID each time, and it stops working when the enrolled faces or fingers change.
- The command line can refuse, pause and stop. It has no key for approvals.

## What a bot may do

Each use of a tool is judged before it happens. The answer is allow, block or ask. The checks run in this order:

1. **Blocks that nothing lifts.** Among them are payments, password managers, the program's own files, private network
   addresses, folders with keys such as `.ssh`, and the sites that control the accounts behind the assistant itself.
2. **What you refused for good.**
3. **Your settings** for the bot and the tool.
4. **Things that always need a signature on that exact action**, such as deleting for good, installing something, a new
   bot, or writing to somebody for the first time.
5. **The mode and your earlier permissions.**
6. **What the talk has read.** If it holds text from strangers, an effect outside asks, even where it would not ask otherwise.

When the check itself fails, the answer is no.

An approval names the action with a digest over its content. If the content changes, the approval is worth nothing. It is
used once.

Labels do the work of step 6. Every piece of text carries the space it came from, whether it is private, and whether
somebody else wrote it. What is made from it carries the same labels. The model cannot remove one.

## What can leave the Mac

- **Model providers** get what a request needs. Each space has a list of providers that may see its text, and a space can
  be set to models on this Mac only.
- **Search providers** get the words of a search, 200 characters at most.
- **Web pages** are fetched through one place in the daemon. It refuses private addresses, looks a name up once and uses
  that answer, and limits how much text the model can put into an address after it has read something private or foreign.
- **MCP servers and accounts** that you connect get what the calls to them contain.
- **GitHub** is asked once a week whether there is a newer version. A new one is checked for where it was built, and it is
  installed only when you sign for it.
- **The backup** goes to the folder you choose, sealed.

## Commands and add-ons

A shell command runs in the sandbox of macOS. It can write in its own workspace, read the folders you gave it, and has no
network. It cannot see the arguments or the environment of other programs. A local MCP server runs in the same kind of
sandbox from a copy that is pinned by its digest. If it needs the network, a proxy in the daemon decides where it may
connect.

`sandbox-exec`, the program behind this, is marked as outdated by Apple but still works. A flaw in it would open the
account that Xinu Bot runs in.

## Secrets

- Keys of providers and tokens of accounts lie in the Keychain, which Xinu Host reads and the bots cannot.
- What you type is searched for passwords, card numbers and the like before it is stored or sent to a model. What is found
  is sealed for a key in the Secure Enclave of the Mac, and the model sees a stand-in. A key of your own, without which
  not even the Mac can open an item, is planned and not built.
- Logs hold ids, sizes and names of fields, and every line passes a filter for secrets.

The search uses patterns, so it misses some values and takes some harmless ones. A password that it misses goes to the model
like any other text. How often that happens in a test set is in `evals/vault-intake/`.

## What is kept, and how it goes

Logs go after 7 days and the details of runs after 30. You can have a memory forgotten or a talk purged. A purge
cannot reach what a provider kept or what was already sent, and a backup made before it keeps the content until that backup is
deleted.

Decisions, approvals and effects are written into a log whose rows are chained by digests, so that a row that is changed or
missing shows.

Backups are sealed with `age` for one key. You get that key once, on paper. Without it nobody can open them, and nobody can
restore it for you.

## Where the protection ends

- **An administrator of the Mac** can read everything and replace the programs. So can somebody who takes over the
  account that Xinu Bot runs in.
- **The Mac while it runs.** FileVault protects it when it is off. A running Mac has its disk open.
- **What others keep.** Providers, search services and sites keep what they were sent, under their own terms.
- **A fooled model** still says wrong things. The rules limit what it can do and not what it can claim.
- **An approval of something harmful.** The card shows what will happen. It cannot decide for you.
- **Small leaks through allowed ways.** A search may carry up to 200 characters, and choosing among links can carry a
  little information too. There are limits, and they are not zero.
- **The vault** can be opened by the Mac without you, until the key of your own is built.
- **Flaws in macOS, in the sandbox, in Node and in the libraries** in use.

## What is not built yet

The way from the phone to the Mac that needs no private network, the browser, signing in to sites from the vault, and
sending anything to other people are not built. Their rules exist in part and have not been proven with the real thing.
Updates are not built either, so today a repair means building the program again.
