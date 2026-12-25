# Setting up the Mac, once

For the owner. These are the steps you take one time at the Mac that will run Xinu Bot. Plan about half an hour. You
need the administrator password of that Mac, your phone and your password manager. The rule behind this page is R-260
in `docs/plan/08-rulings.md`.

## Why these steps

Xinu Bot gets a user account of its own on the Mac, and a locked volume of its own for everything it stores. Other users
of the Mac then cannot read its files, its keys or its browser, and it cannot read what they keep closed to it. You set
this up once. After that it asks you nothing about it.

## The steps

One command does steps 2 and 3 and makes the locked volume: `scripts/home-setup.sh <image of Xinu Host>`, from your
administrator account. It makes the user itself, so do not make one first. With `--dry-run` it shows each step and changes
nothing. If the Mac has other work to do as well, read `shared-mac.md` first.

1. **Check the Mac.** In System Settings: FileVault is on, automatic login is off, the screen locks by itself, and the
   firewall is on.
2. **Create a user for Xinu Bot.** A **standard** user, not an administrator. Give it a long password and keep that in
   your password manager. Do not sign this user in to an Apple Account or to iCloud.
3. **Install as administrator.** From your administrator account, install Xinu Host and a copy of Chrome for it. The
   installer asks for the administrator password. That is on purpose: Xinu Bot's own user cannot replace the app.
4. **Sign in as Xinu Bot's user, once.** Open Xinu Host. It leads you through three things:
   - the locked volume for its data, which may ask for the administrator password one time;
   - starting by itself when this user signs in;
   - the permissions it lists, one "Grant" click each.
5. **Look at "This Mac".** Xinu Host shows what it checked: this user is no administrator, its home folder is private,
   the volume is locked to it, and who the administrators of this Mac are. Read that list. Everything must be green
   before it shows a pairing code.
6. **Lock the screen. Do not sign out.** Xinu Bot keeps working behind the lock.
7. **Nothing to open.** Your phone and your Mac find this Mac by themselves: no VPN app, no router setting, no account.
   Allow "Local Network" when it is asked; it makes the way at home faster.
8. **Pair your phone** with the code that Xinu Host shows. Right after pairing the phone asks you to confirm the list
   of administrators with Face ID. From then on a new administrator on this Mac is reported to you as a fault.
9. **Optional: texts.** If Xinu Bot should read or send texts itself, sign its user in to Messages only, with iCloud
   left off. Until that has been tested on your Mac, a text opens on your phone for you to send.
10. **Optional: a relay of your own.** Until then a free public one passes the sealed bytes when no direct way exists. Your
    own costs about a dollar or two a month in use: `relay/README.md` has the steps, and Settings, Connection the switch.
11. **Go on with "Set up" on the phone:** spending limits, one model key, a first question, the backup, your accounts.
    Google and Microsoft each need one registration of your own first: `connect-accounts.md`.

## After a restart

**Somebody has to sign in at that Mac.** Until then nothing of Xinu Bot runs, and no app can start it from afar. The disk
is locked until a password is typed at the first screen, and Xinu Bot runs only while its own user is signed in. So sign
in there as Xinu Bot's user, then lock the screen again. Your phone tells you when the Mac has been quiet and is waiting
for this.

If you pick Xinu Bot's user at the first screen already, one sign-in should be enough for both. Nobody has tried that on
a real Mac yet, so plan for two.

## If the locked volume cannot be set up

Xinu Host says so in one sentence and keeps the data in the home folder of Xinu Bot's user, protected by FileVault.
Everything else on this page stays the same.

## What this does not do

It does not protect Xinu Bot from an administrator of this Mac. Someone with administrator rights can read everything
a running Xinu Bot knows. If that is not acceptable, Xinu Bot needs a Mac of its own.

## Later, only when something changes

| When | What you do |
|---|---|
| A new version is offered | Confirm it on the phone with Face ID, then type the administrator password at the Mac |
| Someone becomes an administrator of the Mac | Xinu Bot reports it. Confirm the new list on the phone, or remove the rights |
| You replace the Mac | Follow "Restore" on the page `loss-export-retirement.md` |
