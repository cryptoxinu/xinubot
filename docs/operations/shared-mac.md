# A Mac that does other work too

For the owner. Xinu Bot can live on a Mac that also builds software, serves files or runs virtual machines. This page says
what keeps the two apart, how to set it up and how to take it away. The rules behind it are R-560 to R-562 in
`docs/plan/08-rulings.md`.

## What it needs

| | |
|---|---|
| Memory | About half a gigabyte all the time. Large parts come on top for minutes: a browser 1.2 GB, a computer of the bot's own 4.5 GB |
| Disk | 40 GB for all that Xinu Bot knows and makes, 20 of them kept free for it. The setup needs 140 GB free, because 100 GB stay for the other work after Xinu Bot has used all of its room; with less it stops. A computer of the bot's own takes 64 GB more, or a third of what is free where that is more, up to 250 GB. All of it is kept free for it from the start. It is optional |
| Processor | Next to nothing at rest |
| Network | No open port and no router setting |

## How the two live together

- **Memory.** Xinu Bot answers you at any time. Its large parts ask first, start only when 7 to 8 GB stay free beside them,
  and are given up when memory gets short: the bot's own computer first, then the browser. You read "not enough memory at
  the moment" then, and the work goes on later.
- **Disk.** The data has a volume of its own. macOS keeps 20 GB for it even when everything else is full, and lets it grow to
  40 GB at most. The bot's own computer gets a second one if 204 GB are free at the setup: 64 GB, or a third of what is free where
  that is more, up to 250 GB. The setup says the number, and nobody can change it later. macOS keeps all of it, because a
  write that finds no room would harm that computer's disk; so that much less is shown as free from then on. With less than 204 the setup says
  in one line that this computer comes later. Everything else works without it. When there is room, run the same command again;
  it says how much is needed. It asks for your password again, because only an administrator can make a volume. macOS sets no limit for the rest of its account. Only the settings of the app and what macOS itself writes for
  an account lie there; what Xinu Bot makes, loads and stores goes to the volume.
  The bot's own computer starts only when 110 GB stay free after all it may still write, and goes when others have left less
  than 100. Work that needs its screen waits then and goes on by itself; you have nothing to do.
- **Accounts.** Xinu Bot runs in a standard account, outside of the group "staff" that macOS puts other users in. Its own home
  folder and its volume are closed to everybody but an administrator. The home folders of the others have to be closed to it:
  the setup looks and changes nothing about them. A folder that every user may enter it names before anything else, with the line
  that closes it (`sudo chmod o-x`): that shuts out every account that is not in "staff", so also Xinu Bot, and guests of File
  Sharing. **A service with an account of its own**, such as a web server or a database, no longer reaches files in such a folder
  either, perhaps only at its next start. If one needs them, open the folder again once Xinu Bot is set up, and close it to Xinu
  Bot alone: `sudo chmod o+x <folder>`, then
  `sudo chmod +a "xinubot deny list,search,readattr,readextattr,readsecurity" <folder>`.
  Whatever else lets Xinu Bot in it finds before it installs the app, with a line that shuts out Xinu Bot alone. The account's
  own group is "everyone", so a file that it makes outside of its home folder and its volume, such as in `/Users/Shared`, is
  open to every user. What other programs keep outside of home folders and leave open to
  every user of the Mac, Xinu Bot could read as well.
- **From afar.** Xinu Bot's account must not be able to sign in by SSH. The setup stops while Remote Login is open to every
  user, and changes nothing about it. macOS offers a folder "Public" of every new user to others on the network when File
  Sharing is on; the setup takes that away for this account. If you share files or the screen of this Mac, keep that to your
  own account too.
- **Crashes.** Xinu Host starts Xinu Bot again when it ends, hangs or takes too much memory. If that does not help, it
  sends a push to your phone.
- Xinu Bot changes nothing about the other work. If memory is short all day, give the other work a little less: a virtual
  machine that keeps its memory while it is idle is the first place to look.

## Set it up

In your administrator account, at the Mac, download the release and look who made it, as `set-up-once.md` says under "The
steps". What you start here gets your administrator password. Terminal needs "Full Disk Access" for it, as step 1 there says.
Then:

```
bash kit/scripts/home-setup.sh --dry-run Xinu-Host.dmg
bash kit/scripts/home-setup.sh Xinu-Host.dmg
```

The first line shows every step and changes nothing. The second first looks at everything that could stop it and names all of it
at once, before you type a password. Then it asks for four, one after the other, and says before each of them which one it is:

| | The question | What you type |
|---|---|---|
| 1 | `Your own password, the one of <your name>:` | your own |
| 2 | `User password:`, after a warning about FDE that the next question repairs | a **new** one, which you make up for Xinu Bot. Take a long one and keep it in your password manager: at the start of this Mac it opens the whole disk |
| 3 | `Enter password for <your name> :` | your own once more |
| 4 | `Enter password for Xinu Bot :` | the new one once more |

The first one comes even if you typed your password in the same window a moment ago. On a Mac that asks its administrators for no
password it does not come, and the list that is shown then leaves it out.

If you mistyped one of them, it says so, and the next run asks for that part again. If you no longer know the new one, it names
the line that gives Xinu Bot another. If macOS refuses for another reason, it says that too: do not go on typing passwords then.
It makes:

1. a standard account, `xinubot`, that can unlock this Mac after a restart. If there is a user with that name already, take
   another one with `--account`;
2. an encrypted volume for its data, with a key that only root can read, and where there is room a second one with the same key
   for the bot's own computer;
3. a small job that opens them when the Mac starts, and ends. This keeps the data from anyone who takes the Mac away while it is
   off, and from its other users. It does not keep it from an administrator of this Mac;
4. the app, and the program that puts later versions in place after you confirmed them on your phone.

If something interrupts it, run it again. It goes on where it stopped.

Then sign in as Xinu Bot and go on with step 4 of `set-up-once.md`. **After every restart somebody has to sign in at that
Mac.** The same page says how.

Your backup is not part of this. Turn it on in "Set up" on the phone, and do it soon: **until the first backup there is no way
back** if the disk of this Mac is lost. The setup keeps the volumes and their key out of Time Machine. The backup of Xinu Bot has a
key of its own, and a new Mac gets a new volume.

## Take it away

Sign Xinu Bot's account out. Open the installer again with the same look at who made it, then:

```
bash kit/scripts/home-setup.sh --remove
```

The account, the volumes, their key and job, and the app stand in `/Library/Application Support/XinuHome/xinubot/installed.txt`.
The command takes them away, with what puts later versions of the app in place, the timetables and the mail of that account, and
the folder below `/private/var/folders` where macOS kept its temporary files.
First it looks for each thing by an identity that nothing else has. If one is there twice or is not the one that was made, or if
the list was changed, it stops, changes nothing and says what it found. If a volume is not on this Mac any more, it says that its
key would go, and goes on if you want: a volume on another disk cannot be read without that key. Then it
names what will be gone, with what lies in the home folder, and asks you to type the name of the account. Any other answer
changes nothing. The key goes last, when the volumes are seen to be gone.

**What stays:** the reader (2.7 GB in `/Library/Application Support/Xinu Bot/models`), because every Xinu Bot of this Mac shares it.
The command says so at the end, with the line that takes it away. If some of the temporary files could not be deleted, it names
their folder. The home folders of others stay closed as you closed them. `sudo chmod o+x <folder>` takes a `chmod o-x` back.
`sudo chmod -a` with the same words takes a `chmod +a` back, but only **before** `--remove`: once the user is gone macOS does not
know the name any more. Afterwards look for the line with `ls -lde <folder>`, and take it away by the number in front of it:
`sudo chmod -a# <number> <folder>`. macOS often has a line of its own there, which stays.
