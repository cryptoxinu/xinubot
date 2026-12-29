Host measurements, run by hand.

`pnpm host:measure --out <folder>` takes what only the host can show: memory after a start and after ten turns, an hour
at rest, the growth of the data folder and ten starts. The owner or the builder runs it on the host, in the account of
Xinu Host, from a checkout after `pnpm install` and `pnpm build`, with the `xinu` client paired. It asks before each
step, says what the ten turns cost at most, at the dearest model with a known price, and leaves out what is answered with anything but `y`. A whole run takes
about two hours. The folder has to be outside every repository. `pnpm evals:gate --phase 1 --host <folder>
--live <folder>` then prints pass or fail, and only that goes into `PROGRESS.md`. It wants a run of `pnpm evals` and one
on the host at the same commit, and the files that `live.yml` has left.

`drill.sh` leads through the drills of `docs/operations/drills.md` and keeps the record. `drill.sh list` names them. It does
nothing to Xinu Bot itself: a person does each step and says what they saw.

The time of a start is taken from outside: it includes the client's own start, so the real one is a little shorter.

Building Xinu Host, for a job of GitHub. Neither publishes anything.

- `build-client.sh <folder> [version] [build number]` builds the release of the chat app for the Mac without a signature,
  and checks that nothing in it is only for tests.
- `build-host.sh <folder> [version] [build number]` builds the release without a signature, with the daemon and the
  embedder of memory in it, and checks its contents. Every job that needs the app uses it.
- `trial-sign.sh <app>` signs it with a certificate that lives as long as the script, so that the daemon in it can be
  tried: `node evals/memory/built-app.ts <app>` asks it the questions of memory, and `node evals/update/built-app.ts <app>`
  makes the starts of an update with it, the rescue too. It runs on GitHub's machines only, because it changes what a
  machine trusts.

Installing it, for an administrator: `install-mac.sh` and `verify-release.sh`, each with its use at its top.
`node tools/src/install-kit.ts <folder>` lays them with `home-setup.sh` and `gh` into the folder that goes
with a release as `Xinu-Install.dmg`, signed and notarised.

Once, by the person whose accounts at Apple and GitHub are used, on their own Mac:

- `owner-setup.sh <commit> <owner/name>` registers the names of the apps, asks for the certificates, makes the profiles and
  the test group, locks the four environments of GitHub and puts the secrets into three of them. It builds nothing and needs no
  package. It runs the program as it was at that commit, with the Node of this repository. It creates and never changes or
  removes anything at Apple, and says what Apple lets only a person do. One copy of what it made stays in the login
  keychain.
- `owner-setup.sh <commit> renew <owner/name>` is the same once more, before the profiles end after a year. Without this word a
  repository that has its secrets gets no new ones.
- `owner-setup.sh <commit> move <owner/name>` puts that copy into another repository, should there ever be one, and deletes it
  when its owner says so.
- `owner-setup.sh <commit> finish <owner/name> <tag>`, for each release: hands in the trials by hand on the signed draft, and how
  GitHub is locked. The workflow `release-offer.yml` then checks everything and waits for the owner's word.
- `owner-setup.sh <commit> models <owner/name>` puts another key of a model company in the place of one that was lost, ended or
  wrong, at GitHub and beside that copy.
