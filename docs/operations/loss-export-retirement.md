# If something is lost, and how to leave: the page to print

For the owner. Print this page from the menu of Xinu Host ("Print the Page for Loss"). It adds a last part, "The printed
list", with the names of your accounts, devices, keys and sessions and never a value. Keep the paper away from the Mac,
and **not** together with the recovery key. Each list works from another device alone. The rules behind it are SEC-125
and R-276 in `docs/plan/`.

## For now: trial data only

Until you have chosen a place for the backup and restored from it once (list 4), **what is on the Mac is there once**: when
the Mac is lost, so is everything in Xinu Bot. The backup and the export are new, so put nothing into Xinu Bot that you
could not do without.

## Before anything happens

- This page was printed after the last account or device was added. Xinu Host shows when that was.
- A backup runs every night to a place that is not the Mac. The recovery key is on paper, somewhere else.
- Two volumes of one external disk are lost together, and a cloud folder on this Mac counts as this Mac's own disk.
- You have restored once on a clean account with trial data, and you repeat that every 90 days.

## What the vault holds, and who can open it

- What you gave the bot to keep (logins, cards, papers, codes) is sealed. A phone or a Mac you use keeps the names
  and no value, unless you switched "Available offline" on for an item. Even then only your face or finger opens it.
- An item on "Ask me" or "Never" opens only with your face or finger on one of your devices, or with the recovery
  key from paper. Nothing on the Mac that runs Xinu Bot opens it.
- An item on "Always" can be opened by that Mac. If that Mac is lost or taken over, treat those items as seen:
  change their passwords and block those cards first. The printed list names them.
- "Who can open it", at the end of the vault's page, names every device that opens the vault, and the recovery key.
  Keep two ways in: two devices, or one device and the recovery key. With none left, nobody can open the vault again.

What a lost thing opens, and what you do then:

- **Your phone, or a Mac you use:** nothing without your face or finger. What was "Available offline" lies on it,
  sealed. Go through list 1, then "Change the vault's key".
- **The Mac that runs Xinu Bot:** what was on "Always", and what you gave a bot before your first Face ID in the
  vault. Go through list 2, then set new passwords for those.
- **A backup, without the recovery key:** nothing, and there is nothing to do.
- **The recovery key on paper:** everything, for somebody who also has a backup or that Mac. Make a new one, "Change
  the vault's key", and delete the older backups.
- **Your face or finger, set up again on a device:** nothing, as that device no longer opens the vault. Let it in
  from another device, or with the recovery key.

After a restore every item is there and none is on "Always": bots ask you each time. One card in the vault lists what
was on "Always", and one Face ID turns it on again.

## 1. A phone or a Mac you use is lost

1. From another paired device: remove the lost one in Xinu Bot. Do this first. It ends its connection within seconds.
   In the vault, "Who can open it" and "I lost it" do the same and change the vault's key too. To a bot you can also
   say "I lost my phone": it opens that page and changes nothing by itself.
2. If you removed it elsewhere: "Change the vault's key", on the same page. The key that the lost device had opens
   nothing on the Mac from then on. Older backups still hold the vault under the former key, but nobody opens a backup
   without your recovery key.
3. Look at what happened since you last held it: approvals, sends, grants.
4. Lock or erase it through its maker's "find my device" service.
5. Pair the replacement. It gets new keys, and asks to be let into the vault: another device or the recovery key does.

A device that is switched off hears nothing. It clears its copy when it next connects, and after 30 days offline by
itself.

## 2. The Mac that runs Xinu Bot is lost or stolen

The printed list at the end has these steps in the same order, with the names. Xinu Host also shows it on the screen,
under "Backup", "If This Mac Is Lost".

1. **The Mac.** If you can still reach it: **Stop** first, from the phone. Cutting it off the network alone does not
   stop work that is already running on it.
2. **The relay.** If you have one of your own, take this Mac's key out of its settings (`relay/README.md`).
3. **Web sign-ins.** End the sessions of Xinu Bot on the security page of each site.
4. **Suites.** Take the access away once for each, such as one account with mail, calendar and files together.
5. **Other accounts.** Every other mail, calendar, chat and connected service, and the Telegram bot.
6. **Keys.** Model providers, search providers and the push key. Make new ones later, on the new Mac.
7. **Logins in the vault.** Change the passwords of the sites that Xinu Bot was signed in to, and whatever else the
   list names here: that Mac could open it.
8. **Vendors and other Macs.** End the sign-ins of the tools that worked for it, and unpair every other Mac that did.
9. **Your devices.** Your phone and your Macs pair again with the new host. They keep what they hold until then.

Then:

- Erase the lost Mac through its maker's "find my device" service.
- Assume that someone could read what was on it if it was running when it was taken. A Mac that was off is protected by
  its disk encryption.
- Set up a new Mac with `set-up-once.md` and restore (list 4). The recovery key on paper goes on working, and nobody can
  open a backup with the Mac alone that was off when it was taken. If it was running, take a new key and a new
  folder once you are back ("Backup", "Try My Key…", "The Paper Is Lost…"), and delete the old sets.

## 3. One provider key is lost or misused

1. Pause that provider in Xinu Bot.
2. Revoke the key at the provider. Look at its usage and its bill.
3. Enter a new key through the secure form, with a spending cap at the provider where it offers one.
4. Resume. What was already sent with the old key stays with the provider under its terms.

## 4. Restore

1. On the new or cleaned Mac, after `set-up-once.md`: in Xinu Host open "Backup" and choose "Restore from a Backup…".
   Pick the folder, and type the recovery key from paper. On a Mac that still has the key you are not asked for it.
2. Xinu Bot asks whether the old Mac is gone. Say so only when it is: two at once would both act for you.
3. It checks the set and the list of deletions that belongs to it, and applies those deletions before it shows anything.
   A power cut or a restart in the middle does no harm; it goes on by itself.
4. If some files in the set are damaged, it names them and asks whether to go on without them. An older set may have them.
   "Cannot be read right now" is something else: connect the disk again, or answer the question of macOS on the screen.
   What was on this Mac before is put aside and not deleted. "Stop Restoring…" brings it back, and once the restore is
   done you delete it yourself under "Backup".
5. It starts **paused** and says what is not as it was. Pair your phone first, sign in to your accounts again, and look at
   what was waiting to be sent. Nothing old is sent by itself.
6. If the list of deletions is missing, Xinu Bot stays paused and uses no outside service until your other devices
   have connected. It tells you which deletions it cannot be sure of.

## 5. Export

An export is one sealed file with all of one space: chats, files, notes and what your bots know. You can read it without
Xinu Bot. It is no backup: nothing can be restored from it.

1. In the app on your phone or Mac: "You", "Export". Choose the space. The page says what comes along and what does not.
   Keys, sign-ins, what the vault holds and other spaces are never in it.
2. The app shows a key, once. Copy it into your password manager. The recovery key that you have on paper that day opens
   the file too. A recovery key that you make later does not, so keep the old paper or this key.
3. Export, with your face or finger. When the file is ready, the same page saves it where you say. This Mac keeps it for
   a day at most.
4. Open it once, before you delete anything: in Xinu Host choose "Open an Export…", or type
   `xinu export open <file> <folder>` on any computer that has the command line of Xinu Bot. The folder then holds plain
   files. Begin with `Start Here.html`.
5. From then on the file and the folder are yours to protect. Xinu Bot cannot delete anything in them later.

What the vault holds has a copy of its own, as no key and no password is in the one above: "Save a copy", at the end of
the vault's page on your phone or Mac. You type a few words twice, one Face ID opens the vault, and you choose where the
file goes. It is an ordinary `age` file: any program for those opens it with your words, also when Xinu Bot is gone.
Write the words down, apart from the file. Without them nobody opens it.

## 6. Retire Xinu Bot for good

1. Export each space that you want to keep (list 5), and check that it opens.
2. Stop all scheduled work.
3. End every session and key on the printed list (list 2, steps 3 to 8).
4. Unpair and wipe the apps on your phone and Macs, and every Mac that worked for it.
5. On the host, as administrator: run `install-mac.sh --remove` with the name of Xinu Bot's user. Then remove Xinu Host
   from the folder Applications, the folder `/Library/Application Support/Xinu Bot`, and Xinu Bot's user with its home
   folder. All that it stored is in there.
6. Where you have backups: delete the sets at their destination, older versions that the destination keeps included.
   Destroy the recovery key last, and only when you are sure that nothing should ever be restored.

## What Xinu Bot cannot delete

- A message, mail or post that was already sent, and whatever the person who got it did with it.
- What a model provider, a search service or a web site kept of a request. Their terms say for how long.
- The original mail, calendar entries and chats in your accounts. Removing a connection leaves them where they are.
- A file you saved, shared or exported to somewhere else.
- A backup set you chose to keep, and old versions that the backup destination keeps by itself.
- The copy on a device that is switched off, until it connects again.
- Anything that was published, such as a commit in a public repository.

Xinu Bot never tells you that something is deleted everywhere. It tells you what it removed from its own copies and
names what is left for you to do.
