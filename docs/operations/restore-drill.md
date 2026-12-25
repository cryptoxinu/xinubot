# Trying the backup, before you need it

For the owner. A backup that nobody has opened is a hope. There are two drills: a short one that you repeat, and a full
one that is done once, before the first real account is connected.

## The short one: about five minutes, every 90 days

The first is due within 7 days of your first account. Xinu Bot reminds you of each. You need the paper with the recovery
key and the disk with the backups.

1. In Xinu Host open "Backup" and choose "Try My Key…".
2. Type the key **from the paper**, not from memory or from a file. That is the point of it.
3. Xinu Bot reads the newest backup back from the disk, opens every file in it and carries out a whole restore on a copy,
   which it then deletes. It sends nothing and uses no network. You can go on working.
4. The window says "Tried with your key" and the time. If it does not, it says what is wrong. Keep the older backups until
   a drill has passed.

If the paper is lost, or does not open the backup, nobody could open it after a loss: choose "The Paper Is Lost…" in the
same window at once. You get a new key and pick a new folder for it. The old backups stay until you delete them.

## The full one: about an hour, on trial data

On a Mac account that holds nothing of yours, and never beside a running Xinu Bot that uses the same accounts.

**First, on a used Xinu Bot with invented data:**

1. Two bots with a few chats, one of them with a picture, a fact that a bot remembers, and a routine.
2. An external disk as the place for the backups. Wait for "Your backup is up to date".
3. **After** that backup: delete one message for good, forget one fact, and remove one paired device.
4. Ask a bot for something that needs your yes, and leave the question open. Note the time.
5. Wait until Xinu Host shows the disk as connected and nothing as running. Stop Xinu Bot and take the disk out.

**Then, on the clean account:**

6. Install as in `set-up-once.md`. Open "Backup", choose "Restore from a Backup…", and type the key from the paper.
7. Say that the old Mac is gone. It is: you have stopped it.
8. While it works, end Xinu Host once by force and open it again. It has to go on by itself.
9. Read what it says has changed, and choose "I Have Read This".

**It has passed when all of this is true:**

| Look at | It has to be so |
|---|---|
| The report | No line about a missing list of deletions and none about damaged files |
| The chats, bots and facts | As they were at the time of the backup |
| The message you deleted, the fact you forgot | Not there, not in the search either |
| The device you removed | It cannot connect, and pairing it again asks you like any new one |
| The open question | Expired. Nothing was sent, before or after "Resume" |
| The routine | On hold until you sign |
| Your phone | It pairs again with its code, keeps what you had typed and not sent, and sends none of it by itself |
| A Mac app | It pairs after the phone, and the same holds |
| The disk | A first backup of the restored Xinu Bot, made without being asked |

Write the day and the result in the notes of the build (`PROGRESS.md`). Then delete the clean account with its data, and
erase the disk if nothing else is on it.
