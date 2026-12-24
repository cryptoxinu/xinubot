# Letting Xinu Bot ask Google and Microsoft

For the owner. Done once, before the first Google or Microsoft 365 account is connected. About 15 minutes for Google
and 10 for Microsoft; do only the one you use. Every step is also in the app, one sentence and one button at a time:
Connections, Google, "Connect to Personal". This page is there to read first, or to do the steps at a big screen.

## Why it is needed

Google and Microsoft let a program ask for your mail and calendar only when they know the program. Xinu Bot belongs to
no company that could register it for everybody, so you register your own copy. The registration is a name on their
side. It holds none of your mail, and nobody can sign in with it without you. You need it once: every further account,
Work or Personal, uses the same one.

## Google

You need a Google account of your own to own the registration. It does not have to be one that you connect.

1. Open <https://console.cloud.google.com/projectcreate>. Call the project **Xinu Bot**. Press **Create**.
2. In the app press **Open Google** at step 2. The page switches on Gmail, Calendar and Drive in one go: choose the project
   Xinu Bot, press **Next**, then **Enable**.
3. Open <https://console.cloud.google.com/auth/overview>. Press **Get started**. Call the app **Xinu Bot**, choose
   **External**, and give your own address both times it asks.
4. Open <https://console.cloud.google.com/auth/audience>. Press **Publish app** and confirm. If you skip this, Google
   signs you out every seven days.
5. Open <https://console.cloud.google.com/auth/clients/create>. Choose **Desktop app**, press **Create**, then
   **Download JSON**.
6. In the app press **Choose file** and pick that download. Delete the download afterwards.

When you sign in later, Google shows **"Google hasn't verified this app"**. That is your own registration: Google checks
only programs that are offered to the public. Press **Advanced**, then **Go to Xinu Bot**. Google asks this once for
each account. Up to 100 accounts can use one registration.

An account of a company or a school can refuse programs that its administrator has not allowed. Xinu Bot then says so
and gives you a text to send to the administrator.

## Microsoft 365

You need a Microsoft account that can open Microsoft's page for app registrations. A work account can usually do it. A
purely personal one is asked to open a free Azure account first.

1. Open <https://entra.microsoft.com>, then **App registrations**, **New registration**. Call it **Xinu Bot**. Choose
   the widest kind of account: any organisation and personal accounts.
2. On the same page, under **Redirect URI**, choose **Public client** and paste `http://localhost`. Press **Register**.
3. Copy the **Application (client) ID** from the page that opens, and paste it in the app.

There is no password to copy. If the page offers a client secret, you do not need one.

## The check

The last step of both guides is **Check**. Xinu Bot asks Google or Microsoft whether it knows the registration. No
account is touched and nothing is run in a terminal. If something is missing it says what, and where to mend it:

| What the app says | What is wrong | What to do |
|---|---|---|
| This is not the file of a Desktop app. | Another file, or a client of another kind | Step 5 of Google again, with **Desktop app** |
| Google does not know this file any more. | The client or the project was deleted | Step 5 of Google again |
| This is not an Application (client) ID. | Another number of the page was copied | Step 3 of Microsoft again |
| Microsoft does not know this ID. | The directory's or object's number was copied, or the registration is gone | Step 3 of Microsoft again |
| Under Redirect URI the kind Web was chosen. | The address stands under Web | Authentication, **Add a platform**, **Mobile and desktop**, `http://localhost` |
| The address http://localhost is missing. | Step 2 was skipped | The same place |

Two things the check cannot see, because Google tells them only at a sign-in. If the app was not published (step 4), the
sign-in is lost after seven days. If one of the three services was not switched on (step 2), its part stays off after
the sign-in. In both cases do the step, then press **Sign in** on the connection.

## Afterwards

- Connect an account: choose Google or Microsoft 365, choose Personal or Work, sign in on their page.
- The registration cannot read anything by itself. Taking it away ends every sign-in made with it.
- Removing an account in Connections also ends its access at Google. Microsoft has no way for a program to do that, so
  the app shows you the page where you can end it yourself.
