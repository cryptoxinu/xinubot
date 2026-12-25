# If something is lost, and how to leave: the page to print

For the owner. Print this page from the menu of Xinu Host ("Print the Page for Loss"). It adds a last part, "The printed
list", with the names of your accounts, devices, keys and sessions and never a value. Keep the paper away from the Mac,
and **not** together with the recovery key. Each list works from another device alone. The rules behind it are SEC-125
and R-276 in `docs/plan/`.

## For now: trial data only

Xinu Bot has no window yet for the backup and its recovery key, for a restore, or for an export. Until it has, **what is
on the Mac is there once**: when the Mac is lost, so is everything in Xinu Bot. Put nothing into it that you could not do
without. Where this page says "not yet", it describes how the thing will work.

## Before anything happens

- This page was printed after the last account or device was added. Xinu Host shows when that was.
- Not yet: a backup runs every night to a place that is not the Mac. The recovery key is on paper, somewhere else.
- Not yet: you have restored once on a clean account with trial data, and you repeat that every 90 days.

## What the vault holds, and who can open it

- What you gave the bot to keep (logins, cards, papers, codes) is sealed. A phone or a Mac you use keeps the names
  and no value, unless you switched "Keep on this device" on for an item.
- An item on "Ask me" or "Never" opens only with your face or finger on one of your devices, or, once there is one,
  with the recovery key from paper. Nothing on the Mac that runs Xinu Bot opens it.
- An item on "Always" can be opened by that Mac. If that Mac is lost or taken over, treat those items as seen:
  change their passwords and block those cards first. The printed list names them.

## 1. A phone or a Mac you use is lost

1. From another paired device: remove the lost one in Xinu Bot. Do this first. It ends its connection within seconds.
2. Look at what happened since you last held it: approvals, sends, grants.
3. Lock or erase it through its maker's "find my device" service.
4. Pair the replacement. It gets new keys.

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
7. Set up a new Mac with `set-up-once.md`. Until there is a restore (list 4) you begin there from nothing.

## 3. One provider key is lost or misused

1. Pause that provider in Xinu Bot.
2. Revoke the key at the provider. Look at its usage and its bill.
3. Enter a new key through the secure form, with a spending cap at the provider where it offers one.
4. Resume. What was already sent with the old key stays with the provider under its terms.

## 4. Restore (not yet)

1. On the new or cleaned Mac, after `set-up-once.md`: choose "Restore" and type the recovery key.
2. Xinu Bot checks the set and the list of deletions that belongs to it, and applies those deletions before it shows
   anything.
3. It starts **paused**. Pair your devices again, sign in to your accounts again, and look at what was waiting to be
   sent. Nothing old is sent by itself.
4. If the list of deletions is missing, Xinu Bot stays paused and uses no outside service until your other devices
   have connected. It tells you which deletions it cannot be sure of.

## 5. Export (not yet)

1. Choose what to export, one space at a time, and where to. The export is encrypted and comes with a list of what is
   in it.
2. It holds no keys, no web sign-ins and nothing from other spaces.
3. Open it once to see that it can be read, before you delete anything.
4. From then on that copy is yours to protect. Xinu Bot cannot delete it later.

## 6. Retire Xinu Bot for good

1. Export what you want to keep (list 5) and check that it opens. Until there is an export, copy out by hand what you
   want to keep.
2. Stop all scheduled work.
3. End every session and key on the printed list (as in list 2, step 3).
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
