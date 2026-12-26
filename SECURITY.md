# Security

## Report a problem

Please report it privately: open the repository's **Security** tab on GitHub and choose **Report a vulnerability**. Do
not open a public issue for it, and do not put a real key, password or message into the report.

Say what you did, what happened, what you expected, and the commit you looked at. A small example helps more than a long
text.

## What counts

- Somebody other than the owner reads the owner's data or gives the bot orders: over the network, through the relay,
  through pairing, or as another person who uses the same installation.
- Something the bot reads, such as a web page, a mail, a file or an answer of a tool, makes it do what needs the owner's
  approval, or carries data out.
- A stored login or key leaves the vault, or stands in a log, a backup or a message.
- A program that the bot runs gets out of its sandbox.
- A way to put foreign code into a build or an update.

Not in scope: attacks by somebody who already controls the owner's account on the Mac, and faults of services that the
bot only uses. Please report those to their makers.

Try things on an installation of your own, never on somebody else's.

## What to expect

One person looks after this project in their own time, so there is no promised time for an answer or a repair, and no
reward. You get an answer in the report itself, and word there when the problem is repaired. If you like, the published
note names you.

There is no release yet. Repairs go into the newest version of the code only.
