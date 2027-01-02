# Leaving the Mac alone, and restarting it

For whoever is the administrator of the Mac that runs Xinu Bot. Xinu Bot never changes a setting of the Mac and never
restarts it. It says what is wrong, stops its own work when you ask it to, and goes on by itself afterwards.

## Before you leave it alone

Ask "Is the Mac ready to be left alone?" in any talk, or look at Health. Each row names one thing. "Leave it" is an answer
too: that row then says that you chose it.

| Row | What it needs | Where you change it |
|---|---|---|
| Power | The Mac is plugged in | At the Mac |
| Battery | Not low. Under 20 percent nothing new begins in the background, and under 10 percent everything pauses until it is plugged in and above 15 percent | At the Mac |
| Sleep | It does not fall asleep by itself while it is plugged in | System Settings, Battery, Options |
| Lid | See below | At the Mac |
| After a power cut | It starts again by itself | Terminal: `sudo pmset -a autorestart 1` |
| macOS updates | macOS does not restart it for an update | System Settings, General, Software Update |
| Clock | It sets itself | System Settings, General, Date & Time |
| Signing in from elsewhere | See "After a power cut" | System Settings, General, Sharing |

**A laptop on its battery falls asleep as soon as its lid is closed.** Xinu Bot asks macOS to stay awake, and macOS closes
down all the same. Your bots then wait until somebody opens the lid. Keep the Mac plugged in when you close it, or leave the lid
open.

Three rows say "unknown" today, because nobody has measured them on a real host yet: what a closed lid does while the Mac is
plugged in, how far its clock is off, and whether somebody can sign in from elsewhere after a restart. Until then count on
having to go to the Mac.

## A restart that you plan

1. On your phone, say when the Mac will be back and confirm it with your face or your finger. "I am going to restart the Mac"
   in a talk opens the same place. Ten minutes is a good guess, and two hours are the most.
2. Wait for "Everything has stopped, and the Mac may be restarted now". What is on its way has up to 30 seconds to end. Nothing
   new begins after it.
3. Do the steps at the Mac.
4. One card tells you how long it was away, what was due in that time, and whether an action was on its way of which nobody
   knows the result. Nothing is sent a second time.

If you do not restart it after all, choose "Go on". When you forget that, everything goes on by itself 30 minutes after the
time that you gave.

## The steps at the Mac

1. At the Mac, open Terminal in the account of an administrator.
2. Type "sudo fdesetup authrestart" and press Return. It asks for the password of the administrator, and then who opens the disk. The Mac restarts, and its disk is open afterwards.
3. If it says that FileVault is off, choose Restart in the Apple menu instead.
4. Someone has to sign in at the Mac: first the account in which Xinu Bot runs, then every other account that has work to do.
5. Lock the screen with Control-Command-Q and do not log out. Xinu Bot goes on by itself and says what was missed.

There are two passwords in this. The one of the administrator opens the disk. The one of the account in which Xinu Bot runs
starts Xinu Bot, as its data is open only while that account is signed in. Other accounts with work to do, such as builds,
have to be signed in as well: signing in to one does not start the work of another.

## After a power cut, or a restart that nobody planned

The disk is locked until somebody types the password of an administrator at the Mac, and Xinu Bot does not run before its own
account is signed in. So:

1. Go to the Mac. If it is off, switch it on.
2. Sign in to the account in which Xinu Bot runs, then to the others that have work to do.
3. Lock the screen with Control-Command-Q. Do not log out: that ends Xinu Bot.
4. The card says that the Mac restarted by itself, when, and what was missed.

If no card comes within two minutes, open Xinu Host in that account. Its window says what is missing.
