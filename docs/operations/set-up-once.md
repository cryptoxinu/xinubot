# Setting up the Mac, once

For the owner. These are the steps you take one time at the Mac that will run Xinu Bot. Plan about half an hour. You
need the administrator password of that Mac, your phone and your password manager. The rule behind this page is R-260
in `docs/plan/08-rulings.md`.

## For now: trial data only

This page says what there is today. Two things are missing that real data needs:

- **No restore that you have tried.** Until you have chosen a place for the backup (step 12) and passed the full drill of
  `restore-drill.md` once, count what Xinu Bot stores as being on this Mac and nowhere else. There is no export yet.
- **No locked volume by itself.** Xinu Host makes none. Only `scripts/home-setup.sh` does (step 3). Without it the
  data lies in the home folder of Xinu Bot's user, protected by FileVault and by the rights of that folder.

So put nothing into Xinu Bot yet that you could not do without, and nothing that must not be read by an administrator of
this Mac.

## Why these steps

Xinu Bot gets a user account of its own on the Mac. Other users and their programs then cannot read its files, its keys
or its browser, and it cannot read what they keep closed to it. You set this up once. After that it asks you nothing about
it.

## The steps

1. **Check the Mac**, in your administrator account.
   - In System Settings: FileVault is on, automatic login is off, the screen locks by itself, and the firewall is on.
   - Google Chrome from its maker lies in the folder Applications.
   - Terminal has "Full Disk Access" (System Settings, Privacy & Security), and was quit once afterwards. Without it macOS lets
     nobody keep the data out of Time Machine. Switch it off again when all is done, if you like.
   - If the Mac has other work to do as well, read `shared-mac.md` first.
2. **Download and look who made it.** Sign in as the owner and follow [Private updates](private-updates.md). Download the four files of the checked draft into one private folder: `Xinu-Host.dmg`,
   `Xinu-Host.dmg.sigstore.json`, `release.json` and `Xinu-Install.dmg`. Open Terminal, go to that folder and type this one
   line:

```
spctl --assess --type open --context context:primary-signature -vv Xinu-Install.dmg && mkdir kit && hdiutil attach -quiet -readonly -nobrowse -mountpoint kit Xinu-Install.dmg
```

macOS now says who made the installer. Go on only when it says `source=Notarized Developer ID`, and `origin=` ends with your
own Team ID. Compare it with the one at developer.apple.com/account, under "Membership details", and with nothing that is
written in a release: whoever could change the installer could change that too. If it says anything else, start nothing and
delete the files. What you start next gets your administrator password.

3. **One command** makes the user for Xinu Bot, the locked volume for its data, and installs the app:

```
bash kit/scripts/home-setup.sh Xinu-Host.dmg
```

Do not make a user first. The command looks at everything that could stop it before it asks for a password, and names all of
it at once. Then it says which passwords come and in which order: yours, a **new** one that you make up for Xinu Bot, then
both once more. Take a long new one and keep it in your password manager. Fetching what the app needs takes some minutes
(2.7 GB), and asks you nothing more. With `--dry-run` before the name of the image it shows each step and changes nothing.
If you want no locked volume, "Step 3 by hand" below does the rest without it.

4. **Sign in as Xinu Bot's user, once.** Open Xinu Host. It leads you through two things:
   - starting by itself when this user signs in;
   - the permissions it lists, one "Grant" click each.
5. **Look at "Setup" and "Health".** Xinu Host shows what it checked: this user is no administrator, its home folder is
   private, and who the administrators of this Mac are. Read that list and confirm it.
   Follow [Give one installation read access](private-updates.md) to enable update checks after the trial.
6. **Lock the screen. Do not sign out.** Xinu Bot keeps working behind the lock.
7. **Nothing to open.** Your phone and your Mac find this Mac by themselves: no VPN app, no router setting, no account.
   Allow "Local Network" when it is asked; it makes the way at home faster.
8. **Pair your phone** with the code that Xinu Host shows. Right after pairing the phone asks you to confirm the list
   of administrators with Face ID. From then on a new administrator on this Mac is reported to you as a fault.
9. **Optional: texts.** If Xinu Bot should read or send texts itself, sign its user in to Messages only, with iCloud
   left off. Until that has been tested on your Mac, a text opens on your phone for you to send.
10. **Optional: a relay of your own.** Until then a free public one passes the sealed bytes when no direct way exists. Your
    own costs about a dollar or two a month in use: `relay/README.md` has the steps, and Settings, Connection the switch.
11. **Go on with "Set up" on the phone:** spending limits, one model key, a first question, your accounts.
    Google and Microsoft each need one registration of your own first: `connect-accounts.md`.
12. **Choose a place for the backup.** In Xinu Host open "Backup" and pick a folder on a disk that is not in this Mac.
    Write the recovery key on paper, and keep it away from this Mac.
13. **Print the page for loss** from the menu of Xinu Host, and keep it away from this Mac and from the recovery key. Print it
    again when you have added an account or a device.

## Step 3 by hand

Only if you do not want the one command. It makes no locked volume: the data then lies in the home folder of Xinu Bot's user.

- **Create a user for Xinu Bot.** A **standard** user, not an administrator. Give it a long password and keep that in your
  password manager. Do not sign this user in to an Apple Account or to iCloud.
- **Install as administrator.** Type this in the folder with the four files, with the name of that user in the place of
  `botuser`:

  ```
  bash kit/scripts/install-mac.sh --dry-run --account botuser Xinu-Host.dmg
  bash kit/scripts/install-mac.sh --account botuser Xinu-Host.dmg
  ```

  The first run of the installer makes every check, says what it would change and changes nothing. The second one asks for the
  administrator password and installs. It also fetches the reader once, the model that looks for passwords in what is written to
  a bot (2.7 GB, some minutes). It reads on this Mac alone.

Then go on with step 4.

**In both ways** the password is asked for on purpose: Xinu Bot's own user cannot replace the app. Never copy a newer build over
the app in its folder, with `ditto` or `cp -R`: run the installer of that version, which lays a new one in its place.

## The chat app on a Mac

On each Mac that you chat from, download `Xinu-Bot.dmg` from the same checked draft, open it and drag Xinu Bot into Applications.
It starts from there and from nowhere else. macOS checks who made it before it opens the first time. A newer one goes the
same way: quit the app, then replace it.

## After a restart

**Somebody has to sign in at that Mac.** Until then nothing of Xinu Bot runs, and no app can start it from afar. The disk
is locked until a password is typed at the first screen, and Xinu Bot runs only while its own user is signed in. So sign
in there as Xinu Bot's user, then lock the screen again. Your phone tells you when the Mac has been quiet and is waiting
for this.

If you pick Xinu Bot's user at the first screen already, one sign-in should be enough for both. Nobody has tried that on
a real Mac yet, so plan for two.

If a window asks for the password of a volume whose name begins with `XinuBot-`, press Cancel. Nobody has that password, and you
need none: a small job of macOS opens the volume by itself.

## What this does not do

It does not protect Xinu Bot from an administrator of this Mac. Someone with administrator rights can read everything
a running Xinu Bot knows. If that is not acceptable, Xinu Bot needs a Mac of its own.

## Later, only when something changes

| When | What you do |
|---|---|
| A new version comes out | On the phone open "You", then "Update", and allow it with Face ID. Nothing is installed without that, and the version before comes back by itself when the new one does not come up. When Xinu Host says that its installer is older than the app, download it anew and do steps 2 and 3 once more: what is there stays |
| Someone becomes an administrator of the Mac | Xinu Bot reports it. Confirm the new list on the phone, or remove the rights |
| You replace the Mac | Restore on the new one from the backup: `loss-export-retirement.md`, list 4. List 2 there says what to end on the old one |
