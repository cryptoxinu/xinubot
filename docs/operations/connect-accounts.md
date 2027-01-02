# Letting Xinu Bot ask Google and Microsoft

For the owner. Done once, before the first Google or Microsoft 365 account is connected. About 15 minutes for Google
and 20 for Microsoft, less with a work account; do only the one you use. Every step is also in the app, one at a time:
Connections, Google, "Connect for Personal". This page is there to read first, or to do the steps at a big screen.

## Why it is needed

Google and Microsoft let a program ask for your mail and calendar only when they know the program. Xinu Bot belongs to
no company that could register it for everybody, so you register your own copy. The registration is a name on their
side. It holds none of your mail, and nobody can sign in with it without you. You need it once: every further account,
Work or Personal, uses the same one.

Make **one registration for each installation** of Xinu Bot. Two that share one, and the same account, do not know of
each other: removing the account in one ends it in the other.

## Google

You need a Google account of your own to own the registration. It does not have to be one that you connect. The app
opens each page for you; the addresses stand here for those who do it at another screen.

1. Open <https://console.cloud.google.com/projectcreate>. You see a form for a new project, which is only a name at
   Google. Write Xinu Bot in the box "Project name" and press "Create".
2. In the app press "Open Google". You see the question which project this is for. Choose Xinu Bot and press "Next".
3. You see the names of Gmail, Calendar, People, Drive and Sheets. Press "Enable".
4. Open <https://console.cloud.google.com/auth/overview>. You see that nothing is set up here yet. Press "Get started".
5. You see a short form in four parts. Call the app Xinu Bot, choose "External", and give your own address both times.
   At its end press "Create".
6. Open <https://console.cloud.google.com/auth/audience>. You see the word "Testing". Press "Publish app" and confirm
   it, or Google signs you out every seven days.
7. Open <https://console.cloud.google.com/auth/clients/create>. You see a list called "Application type". Choose
   "Desktop app" in it and press "Create".
8. You see a window that says the client was created. Press "Download JSON".
9. A small file is in your downloads now. In the app press "Choose file" and pick it. Delete the download afterwards.

When you sign in later, Google shows **"Google hasn't verified this app"**. That is your own registration: Google checks
only programs that are offered to the public. Press "Advanced", then "Go to Xinu Bot". Google asks this once for
each account. Up to 100 accounts can use one registration.

A company or a school can refuse programs that its administrator has not allowed. Google then says so on its own page,
which does not lead back. Close it and press "My organisation did not allow it" in the app: you get a text to send to
the administrator.

Two things that look like a fault of Xinu Bot and are not:

- Google deletes a registration that nobody has used for six months. It can be restored there for 30 days.
- When you change the password of your Google account, sign-ins that may read Gmail end. Press "Sign in" on the
  connection.

## Microsoft 365

You need a Microsoft account that can open Microsoft's page for app registrations. A work account can usually do it.
Since June 2024 Microsoft wants every registration in a directory. A purely personal account has none, so it is asked to
open a free Azure account first. That sign-up may ask for a payment card.

**For a work account your administrator will probably have to allow Xinu Bot first**, before you can sign in with it.
Most organisations do not let people allow a new program that reads mail by themselves. The app says so before the first
work account and gives you a text to send. A private account needs nobody.

1. Open <https://entra.microsoft.com> and there "App registrations"; the app opens this page directly. You see a list of
   apps, and it may be empty. Press "New registration".
2. You see a form. Write Xinu Bot in the box "Name". Then, of the kinds of account, choose the one that names any
   organisation and personal accounts.
3. Lower in the same form you see "Redirect URI". Choose "Public client" in the list, paste `http://localhost` beside it
   and press "Register".
4. You see the page of your new app. Copy what stands beside "Application (client) ID" and paste it in the app.

There is no password to copy. If the page offers a client secret, you do not need one.

## Who sees a calendar

Bots change your own calendar without asking for each event, and ask when others see it. They go by what your provider
says of it, and three things are good to know:

- A calendar that you have published as a link counts as shared where the provider tells of the link. Not every provider
  does: iCloud, and Microsoft for some links, may not. End such links in the calendar's own settings, or leave that
  calendar out when you connect the account.
- In a calendar of a firm everybody there usually sees when you are busy. So it counts as shared, and bots ask until you
  allow that calendar on a card. The card says who sees it. Where the provider does not tell who sees a calendar, you
  allow one change at a time, because nobody could tell you when somebody more gets to see it.
- A calendar of somebody else stays theirs, also when they let you change and manage it. Bots ask before they put
  something there, and nothing that begins there starts an automation of yours.
- When somebody more gets to see the calendar later, that permission ends and you are asked again.

## iCloud and other calendars and address books

No registration is needed here. You make a password that only Xinu Bot uses, and you can end it at any time. Calendars
and address books are two connections, "iCloud and other calendars" and "iCloud and other address books"; the same
password is good for both, and for your iCloud mail.

1. Open <https://account.apple.com> and sign in. Your account needs two-factor sign-in.
2. Choose "Sign-In and Security", then "App-Specific Passwords", and make one. Call it Xinu Bot.
3. In the app enter your mail address at Apple and that password. Never enter the password of your Apple account.

At another provider look for "app password" in its settings. If the app then asks for the server, your provider's help
names it under CalDAV or CardDAV. Enter the very name of the server: Xinu Bot does not take your password along when a
server sends it to another name. A server inside your own home network cannot be reached.

What is different from Google and Microsoft:

- Bots read events with other people in them but do not invite, change or answer there. They say so, and you do it in
  your calendar app.
- Such a server keeps nothing that is deleted, so a bot asks before each deletion.
- Address books are only read.

Changing the password of your Apple account ends all passwords of this kind. Make a new one and press "Sign in" on the
connection.

## The check

The last step of both guides is **Check**. Xinu Bot asks Google or Microsoft whether it knows the registration. No
account is touched and nothing is run in a terminal. If something is missing it says what, and where to mend it:

| What the app says | What is wrong | What to do |
|---|---|---|
| This is another file. | Another file, or one of another type of app | Steps 7 to 9 of Google again, with "Desktop app" |
| Google does not know this file any more. | The app or the project was deleted there | Steps 7 to 9 of Google again |
| This is something else. | Another number of the page was copied | Step 4 of Microsoft again |
| Microsoft does not know this ID. | The directory's or object's number was copied, or the registration is gone | Step 4 of Microsoft again |
| Under "Redirect URI" the kind "Web" was chosen. | The address stands under "Web" | "Authentication", "Add a platform", "Mobile and desktop", `http://localhost` |
| The address http://localhost is missing. | Step 3 was skipped | The same place |

One thing the check cannot see, because Google tells it only later: if the app was not published (step 6), the sign-in is
lost after seven days. Do the step, then press "Sign in" on the connection.

## Afterwards

- Connect an account: choose Google or Microsoft 365, choose Personal or Work, sign in on their page.
- The registration cannot read anything by itself. Taking it away ends every sign-in made with it.
- When you remove an account, what your bots read there stays. The last page offers "Also delete what it read"; that
  deletes it for good, also what bots wrote from it, and needs your Face ID or Touch ID.
- Removing an account in Connections also ends its access at Google. Microsoft has no way for a program to do that, so
  the app shows you the page where you can end it yourself.
