# A Mac that does other work too

For the owner. Xinu Bot can live on a Mac that also builds software, serves files or runs virtual machines. This page says
what keeps the two apart, how to set it up and how to take it away. The rules behind it are R-560 to R-562 in
`docs/plan/08-rulings.md`.

## What it needs

| | |
|---|---|
| Memory | About half a gigabyte all the time. Large parts come on top for minutes: a browser 1.2 GB, a computer of the bot's own 6 GB |
| Disk | 20 GB kept free for Xinu Bot, 70 GB at most. The setup wants 120 GB free before it begins |
| Processor | Next to nothing at rest |
| Network | No open port and no router setting |

## How the two live together

- **Memory.** Xinu Bot answers you at any time. Its large parts ask first, start only when 7 to 8 GB stay free beside them,
  and are given up when memory gets short: the bot's own computer first, then the browser. You read "not enough memory at
  the moment" then, and the work goes on later.
- **Disk.** The data has a volume of its own. macOS keeps 20 GB for it even when everything else is full, and lets it grow to
  70 GB at most, so neither side can fill the disk of the other.
- **Accounts.** Xinu Bot runs in a standard account. It cannot read the files of the others, and only an administrator can
  read its files.
- **Crashes.** Xinu Host starts Xinu Bot again when it ends, hangs or takes too much memory. If that does not help, it
  sends a push to your phone.
- Xinu Bot changes nothing about the other work. If memory is short all day, give the other work a little less: a virtual
  machine that keeps its memory while it is idle is the first place to look.

## Set it up

In your administrator account, at the Mac:

```
scripts/home-setup.sh --dry-run <image of Xinu Host>
scripts/home-setup.sh <image of Xinu Host>
```

The first line shows every step and changes nothing. The second makes:

1. a standard account, `xinubot`. You choose its password; keep it in your password manager;
2. an encrypted volume for its data, with a key that only root can read;
3. a small job that opens this volume when the Mac starts, and ends;
4. the app, and the program that puts later versions in place after you confirmed them on your phone.

If something interrupts it, run it again. It goes on where it stopped.

Then sign in as Xinu Bot and go on with step 4 of `set-up-once.md`. **After every restart somebody has to sign in at that
Mac.** The same page says how.

Your backup is not part of this. Turn it on in "Set up" on the phone. The key of the volume is in no backup on purpose: a
backup has its own key, and a new Mac gets a new volume.

## Take it away

Sign Xinu Bot's account out, then:

```
scripts/home-setup.sh --remove
```

Everything that was made stands in `/Library/Application Support/XinuHome/xinubot/installed.txt`. The command takes away what
is on that list and nothing else. Before it deletes the data it asks you to type the name of the account. With any other
answer the volume stays, together with its key and the account.
