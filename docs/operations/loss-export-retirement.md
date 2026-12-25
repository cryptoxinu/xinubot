# If something is lost, and how to leave: the page to print

For the owner. Print this page from Xinu Host ("Print"), which fills in the names of your accounts, devices, keys and
sessions and never a value. Keep the paper away from the Mac, and **not** together with the recovery key. Each list
works from another device alone. The rules behind it are SEC-125 and R-276 in `docs/plan/`.

## Before anything happens

- A backup runs every night to a place that is not the Mac. The recovery key is on paper, somewhere else.
- You have restored once on a clean account with trial data, and you repeat that every 90 days.
- This page was printed after the last account or device was added.

## What the vault holds, and who can open it

- What you gave the bot to keep (logins, cards, papers, codes) is sealed. A phone or a Mac you use keeps the names
  and no value, unless you switched "Available offline" on for an item. Even then only your face or finger opens it.
- An item on "Ask me" or "Never" opens only with your face or finger on one of your devices, or with the recovery
  key from paper. Nothing on the Mac that runs Xinu Bot opens it.
- An item on "Always" can be opened by that Mac. If that Mac is lost or taken over, treat those items as seen:
  change their passwords and block those cards first. The printed list names them.
- "Who can open it", at the end of the vault's page, names every device that opens the vault, and the recovery key.
  Keep two ways in: two devices, or one device and the recovery key. With none left, nobody can open the vault again.

| What is lost | What it opens | What you do |
|---|---|---|
| Your phone, or a Mac you use | Nothing without your face or finger. What was "Available offline" lies on it, sealed | List 1. Then "Change the vault's key" |
| The Mac that runs Xinu Bot | What was on "Always", and what you gave a bot before your first Face ID in the vault | List 2, then new passwords for those |
| A backup, without the recovery key | Nothing | Nothing |
| The recovery key on paper | Everything, for somebody who also has a backup or that Mac | Make a new one, "Change the vault's key", and delete the older backups |
| Your face or finger set up again on a device | Nothing: that device no longer opens the vault | Let it in from another device, or with the recovery key |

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

1. If you can still reach it: **Stop** first, from the phone. Cutting it off the network alone does not stop work that
   is already running on it.
2. If you have a relay of your own, take this Mac's key out of its settings (`relay/README.md`).
3. End every session and key on the printed list, in its order: mail and calendar accounts, Slack, Telegram, other
   connected services, model providers, search providers, the push key, web sign-ins. Change the passwords of sites
   Xinu Bot was signed in to.
4. Unpair every other Mac that worked for it.
5. Erase it through its maker's "find my device" service.
6. Assume that someone could read what was on it if it was running when it was taken. A Mac that was off is protected
   by its disk encryption.
7. Set up a new Mac with `set-up-once.md`, restore (list 4), and make a new recovery key.

## 3. One provider key is lost or misused

1. Pause that provider in Xinu Bot.
2. Revoke the key at the provider. Look at its usage and its bill.
3. Enter a new key through the secure form, with a spending cap at the provider where it offers one.
4. Resume. What was already sent with the old key stays with the provider under its terms.

## 4. Restore

1. On the new or cleaned Mac, after `set-up-once.md`: choose "Restore" and type the recovery key.
2. Xinu Bot checks the set and the list of deletions that belongs to it, and applies those deletions before it shows
   anything.
3. It starts **paused**. Pair your devices again, sign in to your accounts again, and look at what was waiting to be
   sent. Nothing old is sent by itself.
4. If the list of deletions is missing, Xinu Bot stays paused and uses no outside service until your other devices
   have connected. It tells you which deletions it cannot be sure of.

## 5. Export

1. Choose what to export, one space at a time, and where to. The export is encrypted and comes with a list of what is
   in it.
2. It holds no keys, no web sign-ins and nothing from other spaces.
3. Open it once to see that it can be read, before you delete anything.
4. From then on that copy is yours to protect. Xinu Bot cannot delete it later.

What the vault holds has a copy of its own, as no key and no password is in the one above: "Save a copy", at the end of
the vault's page on your phone or Mac. You type a few words twice, one Face ID opens the vault, and you choose where the
file goes. It is an ordinary `age` file: any program for those opens it with your words, also when Xinu Bot is gone.
Write the words down, apart from the file. Without them nobody opens it.

## 6. Retire Xinu Bot for good

1. Export what you want to keep (list 5) and check that it opens.
2. Stop all scheduled work.
3. End every session and key on the printed list (as in list 2, step 3).
4. Unpair and wipe the apps on your phone and Macs, and every Mac that worked for it.
5. On the host: remove the browser profiles, the data volume, the kept previous version and Xinu Bot's user.
6. Delete the backup sets at their destination, older versions that the destination keeps included.
7. Destroy the recovery key last, and only when you are sure that nothing should ever be restored.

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
