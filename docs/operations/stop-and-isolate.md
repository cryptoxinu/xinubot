# Stop, then isolate

Use this when Xinu Bot does something you do not want, or when a device or an account of yours may be in other hands.
Do the steps in this order: **stop first, then isolate.** Isolating only cuts the access from outside. It does not end
work that is already running on the Mac.

## 1. Stop

At the Mac, go to the account that Xinu Bot runs in and choose **Stop Everything…** in the menu of Xinu Host.

If the menu does not open, or the Mac is out of reach but you can sign in to **that same account** over SSH, run:

```sh
"/Applications/Xinu Host.app/Contents/MacOS/xinu-stop"
```

If Xinu Host lies in a folder of its own in the Applications folder, put the name of that folder into the path. `xinu
stop` finds the copy that runs by itself, wherever it lies.

It ends the daemon, its browser, its containers and its jobs, also when the daemon hangs, and it turns the start at login
off. It says "Stopped" and answers 0 only when it saw that nothing runs any more. It ends only what Xinu Bot wrote down
as its own. When another copy of Xinu Host runs that is not written down, it leaves that one alone, says which folder it
runs from, and does not say "Stopped": stop that one in its own menu.

**If the menu says "Stop incomplete", or the command says anything else,** something may still run, and nothing here is
certain. Read what it names, then run the command once more. If it still does not say "Stopped", restart the Mac and
**leave the account of Xinu Bot logged out** until you know why: the start at login may not have been turned off.

From another account the command stops nothing and says so. If you cannot get into the account of Xinu Bot, restart the
Mac and leave that account logged out: Xinu Bot does not run before somebody logs in to it.

**Pause** in the menu or on your phone is for less serious moments. It holds back new work and lets you read on.

Xinu Bot cannot take back what has already left the Mac, such as a mail that was sent. After the next start it lists what
may have taken effect.

## 2. Isolate

1. Choose **Isolate** in the menu of Xinu Host. Your phone and the other Macs are cut off at once, and they stay so, also
   after a restart of the Mac, until you choose **Connect Again** there. Work on the Mac goes on, so stop it first.
2. If the menu has no such line, your devices come over your private network. In its console, remove the server Mac or turn
   its access off. On the Mac itself you can also quit the private-network app.
3. If only one device is in doubt, revoke it (section 3). Over a private network, remove it in that console too.
4. If the Mac itself is in doubt, turn off its Wi-Fi and unplug its network cable.

## 3. Take rights away

These steps need no running daemon unless it is said.

- **A lost phone or Mac:** open Xinu Host, start it, and choose **Health… > Paired Devices > Revoke…**. The device cannot
  approve from then on, and it can no longer read or write once Xinu Bot has taken the revocation over. Until then the
  list says **Revocation pending**. Leave Xinu Bot running, or cut the device off by section 2 until the words are gone.
- **An account:** change its password, or withdraw the access of Xinu Bot, at the service itself.
- **A model key:** revoke it at the provider, then enter a new one under **Keys and Passwords…**.
- **An app on the Mac:** turn the right off under **System Settings > Privacy & Security**.

## 4. Start again

Choose **Start…** in Xinu Host and confirm with Touch ID or your password. Xinu Bot comes back **paused**. Look at the
list of what may have taken effect and at the open approvals, then choose **Resume…**. Choose **Connect Again**, or turn
the private network on, last.
