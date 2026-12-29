# Getting Xinu Host privately

Only the release operator needs a GitHub login. Once set up, the Mac checks by itself. Read the notes in Updates
and tap to install now or tonight. A safety repair still needs your tap. If you have to go back, open Updates and
choose the previous version. Read which data would be put aside before you confirm.

## Before the first build, at the release desk

1. Check the public source repository's **Settings → Collaborators**, teams, installed apps and deploy keys. Only the
   owner may have push access. GitHub lets [writers see drafts](https://docs.github.com/en/rest/releases/releases).
   If someone else can write, stop here. Keep the protected tags and the release, offer and testflight environments
   with owner review. Keep Actions debug logging off. Review the tag's workflow changes before approval.
2. In GitHub, choose New repository under the same account. Append `-updates` to the source repository name.
   Choose **Private**, no template, no fork and no collaborators. Initialize with a README on `main`. Disable Actions
   under Settings → Actions → General, keep Pages off and grant no installed app access. Keep it private permanently.
   Add `index.json` on main with exactly `{"lists":{},"withdrawn":[]}`. Keep only release data here.
3. At the desk, use the existing owner login in `gh`. Run `pnpm release state` from the source checkout. Check that
   it sees an empty list. No workflow needs a credential to this second repository. No write token goes on a host.
4. In App Store Connect use only an internal TestFlight group. Check that the export is marked internal and that
   there is no public invite. Do not invite a friend to the owner's developer account for this.

The operator runs `pnpm release` one step at a time as in [the maintenance guide](../MAINTAIN.md). The signing job
writes directly to a **draft** under Releases. Never click Publish. Start with the signed draft for the
[hand trials](drills.md). Use only the fields provided in the sheet. Hand it in with
`scripts/owner-setup.sh <tag> finish <owner/name> <tag>`. Check the commit and approve the offer job. After green,
run `pnpm release` again at the desk. It matches all seven draft files to the approval, writes the host in 32 MiB
parts, and changes main once. It reads the result back. Check `pnpm release state` for that version. The source
release stays a draft. The operator does this for each build, once for all Macs.

An interrupted copy leaves the previous offer in place until the branch advances. If the connection broke at that
moment, read the state before retrying. If the approval receipt expired, repeat the hand checks and offer for the
same draft. If the signing fingerprints expired or the draft changed, stop and investigate before signing a fresh
version. Never fill a missing receipt by hand. Check private repository size during release prep. Git history retains
the images even after withdrawal. Plan fresh private storage before reaching GitHub's repository limits.

## The first installation

Use the owner's authenticated Releases page of the source repository. Choose the **draft** with the exact tag and
commit checked above. For trials before approval, use the tag whose signing and pre-trial checks passed. Compare the
SHA-256 of each download with the `fingerprints` file of that signing run, using `shasum -a 256 <file>` on each download.
A missing or different entry stops the install. Follow [the setup](set-up-once.md), including the independent
Team ID check before opening the kit. The kit checks the host image, build proof and Apple signature. Keep these
downloads in a private folder outside sync and remove them after setup. The separate Mac chat client comes from
that draft too. Its replacement is manual. Only Xinu Host has the automatic check.

## Give one installation read access

Leave this off until review and the trial on disposable data. In the owner's GitHub Settings → Developer settings →
Personal access tokens → Fine-grained tokens, create one per installation. Select the owner and **Only select
repositories**, select only the private updates repository. Give **Contents: Read-only** and only the required
metadata read access. Grant no account permissions. Save the expiry date and arrange renewal before it. Do not use
a classic token. Never paste the value into a command, chat, file in the checkout or Actions.

In the Xinu Bot account with its data volume open, choose **Xinu Host → Setup → Private Updates**.
Enter the token in the hidden field. Set the date from GitHub, check the access list and tick the confirmation.
Choose **Check and Connect**. The Mac checks the private repository and reads its index before saving anything.
Clear the clipboard. Open Updates and confirm the check. Allow a minute for a previous failed check to retry.
A missing or revoked reader cannot fetch a build. There is no public fallback.

The date is the one you entered. The Mac reminds you starting a week before it. Use **Check and Renew** with
a fresh read-only token and date. The old one stays if the test fails. After a successful check, revoke the
previous one in GitHub. After a restore, repeat the connection check. To disconnect, choose **Disconnect**
and revoke the token in GitHub. The weekly check and the daily safety check go straight to
GitHub. The relay can be down. A phone away from home may have to reconnect to see the offer or send its answer.

## Trial on the work Mac

Allow 60–90 minutes **after** the builds, Apple's checks and drill 5. Use a spare installation with disposable data
and a working backup. Prepare three signed builds in sequence, A, B and C, with a compatible internal phone build.
Run the following before relying on the feed.

1. From a signed-out browser and a separate read-only source account, verify that the draft and signed files cannot
   be fetched. Check both workflows' logs, summaries, attestations, artifacts, caches and Pages for the Apple name,
   profiles and images. Only unsigned inputs, file names, digests and provenance may be public. Stop on any exposure.
2. Install A from the checked draft. Pair, verify Health, enable start at login, make a conversation, and confirm the
   backup. Provision the reader. Close the clients before offering B and C in turn. Leave B uninstalled.
3. With the relay unavailable but direct access working, open Updates on the local network. Allow ten minutes after
   the last check. See C and its notes. Leave it alone and verify A still runs. Revoke the trial reader and confirm
   a check fails closed. Replace it. Approve C once. Verify C starts and the same phone can read and add to the
   conversation. Check the login item, permissions, new backup and startup after signing in again.
4. Run [drill 4](drills.md) including a failed start on the spare installation. Confirm the working copy returns or
   waits for your signed choice if data changed. Test the explicit way back too. Keep the removed phone removed and
   check the newer data set aside. Stop on an unexpected install, missing history, a repeat send or a new pairing.
5. At the desk use `pnpm release withdraw <C-version>`. Check that the feed now offers B and a fresh proof for C
   is unavailable. A Mac already running C needs a local return or a newer repair. Withdrawal cannot recall copies.
   On a separate test feed, withdraw the only approved version too. The next check must clear the offer.
6. Repeat with work underway. Keep a request busy for more than two minutes and verify it finishes once after
   restart. A send already in flight must never repeat. An uncertain model call waits for a single retry choice.
   Withdraw during the backup and verify the Mac stays on the old version with a notice. A timeout or temporary
   service outage can use the same attempt's verified proof for **less than two minutes**. That allows one short
   reconnect. A longer interruption, explicit refusal or missing proof must prevent the switch.

## Separate trial before enabling Try-out

The installed-copy drill does not enable the optional preview of a release on a copy of real data. Leave
`TRY_OUT.open` in `daemon/src/try/open.ts` false for normal builds. The release operator owns this check with the
owner under R-569. First run `sh daemon/test/try/packets-mac.sh` in the isolated Mac lab with trial data and a
reviewed build. Allow three minutes. Require the control traffic and zero packets from the sandboxed process.
Keep no packet recording. After review, use an isolated test build with that switch on. In Updates choose the new
version on a copy, leave models off, check the banner, ask a question and open a stream. The running installation,
its files and its reader must stay separate. Verify Delete removes the copy. Repeat with the owner's approval for
one day on a copy of their data, with the packet check in place. Any outbound packet, missing control, exposed
credential or surviving copy stops activation. Only after that proof may a reviewed following release enable it.

## Friends and alternatives

For an installation operated on the owner's equipment, give its account its own reader as above. The operator
provisions it on that account's data volume. Keep the signed files with the operator. The friend sees the version
and notes in Updates even without a local installer. Use a signed-in test account and a separate backup disk.
Allow another 20 minutes for this check, plus backup time.

1. The friend opens Updates, checks the version and signs once. Their installation checks the offer, makes
   a backup and a local snapshot. Run `sudo xinu-install list` and compare the ready version and SHA-256
   with the approved draft. An absent or different digest stops placement.
2. Run `sudo xinu-install place <number> /absolute/path/to/Xinu-Host.dmg` with the original disk image.
   The app inside has a different digest. The running installation checks the proof again when asked to place.
   Watch for `healthy`. A stale check, withdrawal or missing snapshot must leave the old build running.
   Repeat with the account stopped and its data volume open. The operator runs the installed verifier as
   that account without starting the bot. Withdraw the offer seconds after approval and check that placement
   refuses it. Only a timeout or temporary outage on this request allows a matching proof under two minutes old.
   Interrupt the connection for longer. Placement must wait with the old app in place. Restore the connection
   and retry the command. A running bot checks again within a minute and needs no new signature after an outage.
3. On the disposable copy, interrupt placement, check `sudo xinu-install list` and repeat the operation if
   the old version remains. For `needs_operator` or a failed change use `sudo xinu-install place --back <number>`.
   Repeat the same command after an interruption on the way back. Require the old version, a paused bot and
   a separate copy of later data when the store changed. Verify a neighbouring installation was unaffected.

A hosted friend never needs the owner's GitHub login. This route needs operator placement. On a friend's own Mac give a separate revocable reader only if the owner accepts that the
friend can inspect the signed app and every build in that repository. Apple identifies the signer to recipients.
To keep the membership private from that person too, they need a separately signed build and their own feed.

This uses the existing GitHub account. A relay would need its own storage and authorization and could delay an
update during an outage. Sending files from a phone or Mac would need that device and another transfer every time.
Treat [workflow artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
and [logs](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) as public.
The [Contents API](https://docs.github.com/en/rest/repos/contents) serves the parts directly with read permission.
