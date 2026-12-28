# L95. Keep growing: releases that do not break the bots

| | |
|---|---|
| Phase | 3 (L95a before the first release that is offered to the owner's Mac; L95b, L95c); 5 (L95d) |
| Size | L95a L, L95b L, L95c M, L95d L |
| Needs | L95a: L86, L08, L11, L27a. L95b: L95a, L13a, L19a. L95c: L95b, L91a. L95d: L95a, L07, L35a, L88a |
| Unblocks | The first release; L33 takes the act of L95a into its hardening |
| Branch | `lane/L95a-release`, `lane/L95b-bots-get-new`, `lane/L95c-upkeep`, `lane/L95d-try-out` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner wants to push updates, keep the bots working, and be able to add to them years from now. When this lane is
done, a green commit becomes a release by one command, and only after the new build has upgraded a kept copy of every
release before it and done there what a user does. The bots get what is new and keep what is theirs. A new part can be
switched off at once. What ages outside is said in time. A person or an agent who comes back in a year finds one short
guide that cannot be wrong without a red check.

## Slices

| Slice | Holds | Rules | Tests | Gate |
|---|---|---|---|---|
| L95a-1 | What each release leaves behind; the proof (a) to (e) in `ci`; the checks on `proto/` and migrations; the record of what shipped to a bot; the reader of an older app. Merges first, before the first release | 9, 10, 12, 13, 15, 16; 11 (a) to (e); the reader of 14 | `kept.*`, `released.*` | list a |
| L95a-2 | The one act; `prove` with 11 (f) to (h) and 14; the guide; a made-up installation to try on | 1 to 8a, 17 to 21 | the other rows a | list a |
| L95b | New versions of skills, starter bots, voices and automation ideas reach the bots that exist; switches for new parts; what is new for each bot on the page | 22 to 34 | rows b | list b |
| L95c | "Tonight"; the quiet line; dates of what ages; the monthly look; the rest of the page | 35 to 43 | rows c | list c |
| L95d | The try-out on the host, on a copy of the owner's data | 44 to 50 | rows d | list d |

## What is there already

Read at `ac9e21ba1`. Where the wish list and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Install, trial, way back, rescue and the page are built | `daemon/src/update/`, `Placer`, `HelperCore/Sources/Update`, `UpdateScreen.swift` | Nothing here changes how a build is placed |
| An installed Xinu Host sees a release only once its draft is published as the latest one. Nothing publishes it: `publish` ends with a draft | `update/fetch.ts` (`releases/latest/download`), `release-mac.yml` | The act has a last step, "offer it", and says when a release is still a draft (rules 7 and 8) |
| Only an administrator may make a tag `mac-v*`, so no workflow's token can. The environment `release` is open to that tag alone, `testflight` to `main` alone | `owner-setup/github.ts` (branch `t3/owner-setup`) | The one act is a command at the desk and no workflow (rule 1) |
| The daemon refuses a request with a field it does not know. An app reads around what it does not know | `gen-validators.ts` (`additionalProperties: false`), `decode.ts` | TestFlight updates the phone by itself while the Mac waits for the owner. So a **new app with an older daemon** is the usual case, and its first new field would be refused (rules 13 and 14) |
| The range in the greeting is `1` to `1`, and no check says when it has to move | `proto/src/wire.ts` | Rules 12 to 14 |
| A migration may have a lower number than one that ran already, and runs later. A changed one stops the start | `store/migrate.ts`, test `migrate.any_order` | Right while lanes are built side by side. After a release only a higher number is taken (rule 15) |
| No row says that a bot came from a starter, or of which version | `bots/starters.ts`, `bot_admin` | A bot would keep its first text for good. The first release has to write it down (rule 10) |
| Built-in skills are read from the app, so a new text is there at once. One that ships off and that the owner has switched on goes **off again when its text changes**, as the owner's setting names the old digest | `skills/settings.ts` (`whyOff`) | A fault that shows only at the second release (rule 24) |
| A merge by lines that says when both sides changed the same, a merge by key, one commit for each change, and taking a change back with later edits kept | `bots/git/lines.ts` (`merged`), `memory/purge/undo-merge.ts` (`rebased`, branch `t3/forget-whole`), `Home.inverse` | No merge of our own is written |
| What gives a bot more is split off and waits for a signature, whoever writes the file | `bots/edits.ts` | The text of an update goes the same way (rule 27) |
| One list of dates, with a notice 14 days ahead | `helper/dates.ts` | L95c adds rows and no second list |
| The leak check refuses a file that it cannot read | `tools/src/leak-rules.ts` | It learns to open the kept installations (rule 9) |

## Read first

- `08-rulings.md` R-566 to R-569 (this lane), R-334, R-542, R-263, R-254, R-122, R-343 point 2
- `lanes/L86-updates-from-afar.md`, all; `lanes/L33-hardening-and-release.md` rules 3 to 9, 16, 19 and S1
- `04-security.md` SEC-131 to SEC-139, SEC-144, SEC-291, SEC-343, SEC-091
- "Interfaces" of L11 (`HomeRepo`, recipes, proposals), L27 (settings of a skill), L34 (a set and its restore)

## Out of scope

| Do not add | Why, or who owns it |
|---|---|
| How a build is checked, placed, judged and taken back | L86 |
| The jobs that sign, notarise and upload; the owner's accounts and keys at Apple and GitHub | L33, L09b, `t3/owner-setup` |
| An update that nobody signed, also a small one | nobody (R-568) |
| Switches that somebody can turn from outside, percentages, tests of two variants | nobody: there is one owner |
| Several old lines of releases that are kept alive | nobody: a repair starts at the release that is offered now (rule 6) |
| A deploy of the owner's own relay | the owner, by `relay/README.md`; the act says whether it changed (rule 4) |

## Interfaces

```
releases/next/<any-name>.md            one note of a lane, written with its change (rule 5)
releases/<version>/notes.json          what the owner reads, and what each bot gets
releases/<version>/installation.xkeep  the kept installation (rule 9)
releases/<version>/proto.json          the schemas of proto/schema as they were
releases/<version>/migrations.json     number, name and digest of each migration
releases/<version>/recipes.json        path and digest of every file of recipes/
releases/<version>/made-from.json      commit, and the digests of daemon/src, proto/schema and recipes/
```

**Commands.** `pnpm release` (the next step of the usual release), `pnpm release anew` (a new number, when one with a tag cannot be built or is let go of before anybody was offered it), `pnpm release repair <commit>...`,
`pnpm release withdraw <version>`, `pnpm release state`. `pnpm kept make <version> <commit>`, `pnpm kept try [<version>]`,
`pnpm kept prove [<version>]`, `pnpm kept versions`, `pnpm kept say <version> <folder>`; `pnpm kept leave <version> <folder>`, `use <folder>` and
`return <folder>` for the way back, of which the first and the last are run from the tag of an older release and so never change; `pnpm try`,
`pnpm check:released`, `pnpm check:kept`, `pnpm check:guide`. No option skips a check.

**Workflows.** `prove.yml` (L95a), by hand and for `release/**` and `repair/**`; no secret, reads only. A job `offer` in
`release-offer.yml` (CHANGES 1303), in an environment `offer` for the tag `mac-v*`, without a secret or a waiting time.
`testflight.yml` gains the input `tag`. `upkeep.yml` (L95c), once a month and by hand.

**Protocol.** `x-since: <n>` on a field, a member of a union or a route of `proto/schema`, `x-valuesSince: { value: n }` for
the values of a list (L95a). `GET /update` gains
`news[]`, `bots[]` and `upkeep` (L95b, L95c); what waits is in `available.notes`. `POST /bots/{slug}/shipped/{version}/undo`, `GET /features`,
`POST /features/{id}` and the event `features.changed` (L95b). The signed body of `POST /update/start` gains `tonight`, and `DELETE /update/tonight` takes it back (L95c).
`07-contracts.md` takes these names with the slice that builds them.

**Migration 0040** (L95a-1) has `shipped_parts`: what a bot was given cannot be found out later, so the first release
writes it down already. L95b brings `shipped_updates` and `feature_switches` with a number of its own. All three are
`metadata`, since every word in them is ours or a switch. What became of an update is of a bot and a version, and not of
one file, so it has rows of its own and is no column of `shipped_parts`:

| Table | Columns |
|---|---|
| `shipped_parts` | `bot`, `part` (the path below its folder), `recipe`, `version`, `given` (the text as it shipped), `change_id?`, `created_at`. Written anew with each version that is given |
| `shipped_updates` | `bot`, `version`, `state` (`given`, `skipped`, `taken_back`), `change_id?`, `created_at` |
| `feature_switches` | `feature`, `bot` (empty: all), `is_on`, `device_id?` (empty after a rescue), `created_at` |

## Behaviour

### The one act (L95a)

| # | Rule |
|---|---|
| 1 | **`pnpm release` is the act.** It is run at the desk with the owner's GitHub login, by the owner or by an agent that was told "release it". It keeps no state of its own: it reads from git and GitHub how far the release is, does the next step and never another one than was asked for, and says in one sentence where it stands and what comes next. Run again, it goes on. It builds and tests nothing on the Mac where it runs. |
| 2 | **Steps.** (1) The checks of rule 3 on the tip of `main`. (2) `prove.yml` makes the kept installation and the other files of `releases/<version>/` from that commit. (3) One commit with them and the joined notes, as a pull request to `main`. (4) When `ci`, `mac` and `prove` are green: the tag `mac-v<version>`. (5) `release-mac.yml` at the tag, `testflight.yml` on `main` with the tag. (6) The owner approves. (7) `release-check` of L33, rule 19, on what was signed. (8) The offer. **Which run counts:** only one of this repository, on this branch or tag, for this commit, and started as it has to be: `prove` by a push or by hand, `ci` and `mac` by a push, or by the release's own request when it is no draft, the two builds by hand. A request from a fork can bring a workflow of the same name with any title and any files. So what GitHub made is worked out again from the commit, all but the installation, and nothing is taken when a byte differs. **What was proved is what gets the tag:** when anything but `docs/` and `releases/` has changed on `main` since, it begins again. A tag that names another commit than the one that was proved starts nothing, whoever made it. |
| 3 | **It refuses with the reason and the next step,** and lists all reasons at once: the commit is not on `main` or not green; no note since the last release; a break that rules 12 to 15 name; a feature whose end has passed (rule 34); an advisory without an exception; an environment or a secret that is missing, by name; a release under way; the last one still a draft; a file under `releases/` that is missing or changed; a branch or a squashed request that changed an app or a bot since the last tag on `main` and has no note. What a release has told, also in a repair, counts as no new note. |
| 4 | **One version for all parts:** Xinu Host, daemon, phone, Mac chat app and relay. It is the tag and stands in no source file. The build number stays the run number of each workflow. A part that is not built yet, or failed, goes out later under the same version, and the act says so. For the relay it says "changed" or "not changed" since the last release. The middle number goes up for a release, the last one for a repair. |
| 5 | **Notes.** A lane that changes what the owner sees or a bot can do adds one file under `releases/next/`: for whom (`owner`, a starter bot, a skill) and one to three sentences. Files never collide between lanes. `check:released` refuses the id of a lane or a rule, a file name, a word of our code, a sentence over 20 words and a dash. No model writes or sorts them. The act joins them, the newest first, in at most 4,000 characters, moves them to the version, and `release.json` gets them, followed by those of the versions before as far as there is room. So the page says what came with every version that was skipped. A branch that brings nothing says `for: none` with the reason. |
| 6 | **Repair.** `repair <commit>...` starts at the tag that is offered now, takes only these commits, which must be on `main` already, and raises the last number. It refuses a migration, a change of `proto/schema`, of a right or of `recipes/`: such a repair is a usual release. All other checks and approvals are the same; only the notes shrink to one sentence. It can also begin while a newer version is withdrawn or can never be built, and then it goes on first. |
| 7 | **The offer is part of the act.** The job `offer` runs last, in `release-offer.yml`, when the owner has handed in the trials by hand and every line of `release-check` has passed, and waits for the owner's approval in GitHub's page or app. It then publishes the draft as the latest release. It reads the answer back the way an installed Xinu Host does, from `releases/latest/download/release.json`, and fails when another version answers. |
| 8 | **A draft is never called released.** Until then every answer of the command begins with "Still a draft. No Mac is offered [version] yet." and names what it waits for. When a release is offered it says so and what comes last: the owner's tap in the app. The command approves nothing by itself, it prints the link. |
| 8a | **Withdraw.** `withdraw <version>` makes the release before it the latest again, so that no further Mac is offered a bad one. It deletes nothing. A Mac that has the version goes back by its own page (L86) or waits for the next usual release: a repair of the one before has a lower number, so that Mac never hears of it. The answer of the command says so. |

### What each release leaves behind, and the proof (L95a)

| # | Rule |
|---|---|
| 9 | **The kept installation.** Made on GitHub from the commit that is released, on made-up data that begins on a fixed night: the whole data folder as a power cut leaves it, a backup set, what the stand-in for Xinu Host holds, and a list of what a user should find. No private key is in it: all of them are worked out from a word in it that anybody may read. One file of at most 4 MB, packed; most of it is the backup, which is sealed and gets no smaller. The leak check and the secret check open it and read every file in it but the backup set, which is sealed and holds only what lies open in the data folder. A file of a kind that they cannot read is a finding. It is never made again: a later build that cannot open it is the fault. `check:kept` reads the whole history and misses each file that was once kept and is gone or another one; `releases/left-out.json` names a release that was taken out on purpose, with its reason. |
| 10 | **Parts.** `daemon/test/kept/parts/<name>.ts` gives `put` (makes the data), `tries` (does what a user does) and `since`. The first: bots from all seven starters and one made by hand, own and built-in skills, tasks, rules ("Always", "Ask me", "Never"), memory, a schedule that fell due while all was off, a connection, a limit partly spent, an action that waits, one that was cut off while it was sent, files, a house, the vault, a backup. A lane adds its part with its feature. A table with no row in an installation that the build of today makes fails the check, unless it is listed with a reason; "nothing writes it yet" fails as soon as code does. What lies outside the data folder, such as a folder of the owner, is not kept: a later build knows it and finds it gone. `put` also writes down which starter each bot came from and its text, which is what L95b merges on. |
| 11 | **The proof,** for every kept installation, each upgraded straight to the new build, since an owner skips releases: (a) all migrations run and the schema is the same as that of a new database; (b) each bot answers a question; (c) each task runs; (d) each rule holds, "Never" and "Ask me" first; (e) what was sent is not sent again, what waited still waits, what was cut off is told and not repeated, and the missed schedule runs once (the backup of the night, until L13a brings automations and adds one here); (f) the backup of that release is restored by the new build; (g) a kill in the middle of the upgrade ends well; (h) the way back gives the older data byte for byte: every row, every file of `home/` and `house/` and every file that a row needs, as they lay there before the update and not as its copy has them, but for the state of the update itself and what is written anew from the rows, which `way-back.ts` names; and **the older daemon, built from its own tag, does (b) to (e) on it**. `ci` runs (a) to (e) for the oldest and the two newest, and all of it on an installation of today; `prove` runs (a) to (g) for every one, and (h) for the oldest and the two newest, as each of them is built from its tag. One that was let go before it had a tag (`anew`) is left out there, with a word in the log. Where the data itself comes back, in (f) and (h), a part may say in `returns` what is less than after an update, such as a sign-in that is asked for again. In (h) the later build is used before the owner goes back: a part says in `between` what they do with it there, such as a mail that is sent, a new job on a file, a file of a bot that is edited by hand, a bot that is put away, a part that is switched off, an automation that is paused, a lower limit, another account or another name for a lamp, and its `returns` then holds that against the older data. The program of a release is also started on each, as Xinu Host starts it. |
| 12 | **An older app.** `check:released` compares `proto/schema` with that of the releases of the last two versions and refuses: a route, a field or a value that is gone; a type or a limit that got narrower; a new field that an app must send or must find in an answer; any change of a signed body that exists; a new kind of frame that an app sends over a stream. A new kind of signed body is an addition (rule 13), since an older daemon is never sent it. Only a row in `proto/breaks.json` allows one, with its reason and with `PROTOCOL.min` raised, and then the act says "The phone has to be updated first". |
| 13 | **A newer app.** Each addition to what an app sends carries `x-since`, the number of the protocol that brought it, and a release with additions raises `PROTOCOL.max` by one. The code made for Swift and TypeScript leaves out a field whose number is above that of the daemon, and says of a route whether it is there. A screen that needs it says "Update Xinu Bot on your Mac" in its own place; the rest of the app works. |
| 14 | **The old app itself.** `prove` builds the shared Swift packages of the tag two releases back on one Mac and lets its own reader, `ReadsWhatIsSaid`, read every answer with a type and every event that the new daemon gives (`pnpm kept say`): what is read is asked of the kept installation, and what is done is done on one of today. A route or an event that is not among them has its reason in `said.ts` or `more.ts`. The new packages read what the daemon of the tag before says. The reader takes a folder of files, so it has to be in the first release already. |
| 15 | **Migrations.** A migration in any `releases/*/migrations.json` never changes and never goes. A new one has a higher number than every released one; a lane that comes later takes a new number. Each runs in one transaction and forward only. There is no way down: the way back is the copy (L86). |
| 16 | **Before the first release** nothing is kept yet. The tests make an installation with the build of today and open it with the same build, and with one that has a planted fault for each letter of rule 11, which must be found: (a) to (e) in `kept.test.ts`, (f) to (h) in `ways.test.ts`; that of (h) is a row, a file of a bot, a file of the home and a picture which the copy never took. For (g) the build always has one migration of the test's own outstanding, so the kill in the middle is never of nothing. |

### The guide, and a place for a builder to try (L95a)

| # | Rule |
|---|---|
| 17 | `docs/MAINTAIN.md`, at most 250 lines, for a person and for an agent who knows nothing: what runs where; the map of the code; one recipe each for a skill, a tool, a starter bot, a route, a page, a migration, a model, and with L95b a feature with a switch; how to try, release, repair, withdraw and take back; what never to do; what to do after a year away. |
| 18 | **A recipe is tried.** Each step names one file or command and the check that misses it. `daemon/test/guide/recipes/` has the same steps with an example, in the same order, and `daemon/test/guide/` follows them in a copy of the tree: with every step each check is green, and with one left out the check that the step names turns red and says why. A recipe that adds code begins with a test of its own, which is red before the first step. A page that is not in the list, or that nothing opens, is found by `guide.pages`, since the compiler says nothing about it; one Swift test shows the example. `check:guide` refuses a recipe without its test, a step without a check, and a path, command or test in the guide that is not there. |
| 19 | The guide holds nothing that code can say better: it names the list and does not copy it. |
| 20 | `pnpm try [<version>]` opens a kept installation, brought up to the build of the working tree, in a folder of its own, with a scripted model and the stand-ins of `fakes/` in place of every service. It prints the line that starts the phone app in the simulator and connects it: the simulator has no camera, so a debug build there takes the text of the code from `XINU_CODE`. Without a release it makes an installation first. It shows the hour it is now. It knows no other data folder, takes no key and goes with Ctrl-C. This is the place to try a change for whoever builds; L95d is the one for the owner. |
| 21 | `prove` and the tests take no secret, no account and no paid call. |

### The bots get what is new (L95b)

| # | Rule |
|---|---|
| 22 | **When.** After an update has been called good (L86: ten minutes of work), never during its trial. One commit in `home/` for each bot and version, by the actor `system:update`. A version older than the one a bot was given changes nothing, so a way back does not undo a bot's text and the next update does not do it twice. |
| 23 | **What was given is known.** `shipped_parts` holds each text as it shipped. It does so for every way to a starter: the first bot, one that a bot makes, and one that the owner makes in an app, where it holds the words of the starter without those that the owner wrote below them. There is no installation from before it but those of the builders, so a bot without a row is the owner's own and gets nothing. |
| 24 | **Built-in skills** are in the app and new at once. A switch that the owner has set for one, on or off, for some bots or with a line of their own, holds for its next text too: these words came with a release that the owner signed. This is for the origin `builtin` alone; an import still goes off when a byte changes. A copy of a built-in skill in `home/` hides it as before; when both changed the owner gets an offer. |
| 25 | **Texts** (`SOUL.md`, skills of a bot) join by lines with `merged`: base is what was given, one side is what stands now, the other is what ships. **Values** (`BOT.yaml`, automations) join by key. What only we changed comes in. What the owner or the bot changed stays. A skill and an automation are one thing: each comes in as a whole or is offered as a whole, since half of a new one beside half of an old one is a third that nobody wrote. |
| 26 | **Both changed the same:** nothing is written. The owner gets one offer for the words of a bot, "New for Travel", and one for each automation, which needs the approval key. It shows both sides and has everything that they changed elsewhere: "Keep mine", which is what happens when nobody answers, and "Take the new one". It never comes up again for that version, sends no push and no card, and shows on the page and in the list of proposals. When a later version changes the same thing, its offer has the one that still waits in it. |
| 27 | **Rights never grow.** Everything goes through `Edits`, which splits off what gives more. A new tool, a wider reach, another account, a higher budget, a new or wider trigger or delivery is a proposal that needs the approval key, as if a bot had asked. Until then the bot has the new words without the right, so the words must be true without it, and a test of each starter proves that. |
| 28 | **Never touched:** memory, conversations, the owner's files, `allow`, mode, models that the owner chose, the name and the look. A new automation comes as an idea that is off. An automation that runs keeps running as it was signed: a new wording is an offer, since the signature names its digest. A bot that was removed stays removed, and one that is put away gets the new texts too, so that it has them when it is back. A skill that the owner has a setting for is like an automation that runs: its new text is an offer. |
| 29 | **Back.** "Undo" for a bot takes back that one commit with `Home.inverse`: later edits stay, and where they touch the same lines the owner sees both. What was undone counts as given, so it does not come back with the next update. |
| 30 | A broken recipe, or one bot that cannot be read, skips that bot, says so on the page and stops nothing. |

### Switches for new parts (L95b)

| # | Rule |
|---|---|
| 31 | `daemon/src/features/list.ts` is the one list: id, a name and a line for the owner, where its code is, the day it joined, the day by which the switch goes, and `off`, one bot or `on` as the start. A day and no version, since nobody knows the number of a release before it begins. A part joins it when it is on trial; finished parts have no switch. |
| 32 | `isOn(r, id, bot)` is asked at each use, in the transaction that uses it. "Off" holds from the next step of a run, without a build and without a restart. The data of the part stays and is there again after "on". The executor asks before each call, and the search for tools and the prompt leave the tool out. An approved act of such a part is not done, and the bot is told why. The owner still reads and corrects what the part has kept. A switch only narrows: it never stands in for a right, a rule or a signature. |
| 33 | Any paired device of the owner may turn one, as it may pause. No tool, bot, page, release file or address on the network can. After a rescue (L86) all parts on trial start off, and one line says so. |
| 34 | The date is at most 180 days after the day it joined, or after the day on which it was moved with a reason. When it has passed, the release is refused until the switch is taken out or the date is moved. The usual checks only warn, so that no lane turns red by the calendar. L95b puts one real part on it, the newest: the lists that bots keep (`tracker`). |

### Tonight, the quiet line and upkeep (L95c)

| # | Rule |
|---|---|
| 35 | **The tap stays, also for a small repair (R-568).** What gets easier is the time: the page has "Update" and beside it "Tonight". The owner signs at once, and what they sign says "tonight". The order lies with Xinu Host and waits for the first quiet time between 02:00 and 06:00 of the owner's time, within the 24 hours that the signature counts (R-542, point 7). Quiet: no run, no computer of a bot in the owner's hands, nothing on its way out, no message for 10 minutes. It is asked again after the download and the backup, just before the change. A line that is down is tried again while the night lasts, and an image that has come whole is not fetched twice for it. If there is no quiet time, nothing is installed, and the page and one notice say so. The order is in memory alone: when Xinu Host starts anew the daemon sees within minutes that it is gone, and says it by day. "Not tonight" takes it back without a signature, and Xinu Host forgets the order. |
| 36 | **One quiet line.** A release that waits is one line on the page and a dot at its entry, and one line in the next morning card. No push, no badge, no second line for the same version. Whoever has no morning card has the page and the dot. A repair of a fault in safety, `safety: yes` in its note, may send one push, once. It may not wait for the weekly look, so the list is also asked for once a day, and of that daily look nothing but such a repair comes: no offer and no line. The request is the same small one, for the list alone, and names nobody. After the update one line says what is new. |
| 37 | **Dates.** The list "Dates" has rows for: the end of the test build and of the device build (L09b fills them); the certificate and the profile (Xinu Host reads them); the trusted roots of rule 38; Node; a model that a bot has used in the last 30 days and that its maker has named an end for; the lists of models and prices when nobody has read them for 90 days; and Xinu Bot itself, once its build is over 120 days old: "Nobody has looked after Xinu Bot since March 2027." That one is no row before it is true. Each says what stops, when, and what to do. The notice 14 days ahead is the one that is there; the age of the prices is on the page alone. The Claude and OpenAI programs that we pin have no end that their makers have named; `upkeep.yml` compares them, and one that gets an end gets a row in `ages.json`. That `xinu-place` is older than Xinu Host stands at the foot of the page since L86. |
| 38 | `daemon/data/ages.json` holds the dates that no program can ask for, each with its source and the day on which somebody last read it. The end of the roots is in no file: the daemon reads it out of `trusted-root.json`, so it cannot differ from what is checked with. The build writes in one thing, the day of its commit. A build of somebody who is at work has none, and never says that nobody looks after it. |
| 39 | **The monthly look** is `upkeep.yml`. It compares with what is out: Node, the actions, npm and Swift packages (older than 7 days, SEC-137), the programs in `pinned-tools.json` and `sdk-pins.json`, the roots of Sigstore, advisories, Xcode and the systems on GitHub's machines (they have a heading of their own, as nobody says since when each is there), and the age of `ages.json`. It writes **one issue, "Upkeep"**, and brings it up to date each month: what is needed now, what can wait, which recipe of the guide to follow. It closes it when nothing is left. It changes no code. What we stand on is read out of the files that say so (`tools/src/upkeep/have.ts`), so a new package or action is looked at by itself. A place that does not answer, or in a new form, is named in the issue and never passes for "nothing new". |
| 40 | The job that looks has no right to write. A second one writes the issue, with `issues: write` alone; it installs nothing and takes from the first only a list in a fixed form with names, versions and dates. Anything else in the list, and it writes nothing. `check:workflows` lets no other job write, and holds the look to one day a month. |
| 41 | GitHub stops monthly runs of a public repository after 60 days without activity. So the row "Xinu Bot itself" of rule 37 does not depend on them. |
| 42 | **The page "Update"** keeps its name and has, in this order: the version that runs and since when; what waits, with "Update" and "Tonight"; what is new for the owner; what is new for each bot, with "Undo" and, where the owner had changed the same, "Compare"; parts on trial with their switches; what runs out; the way back. An empty part is not shown. It is the page of L86, in its words and look. |
| 43 | Texts are at most 8th-grade English. Light, dark, the largest text size and VoiceOver are checked in pictures and tests on iPhone and Mac. |

### The try-out on the host (L95d)

| # | Rule |
|---|---|
| 44 | **What it is.** A second `xinud`, the one that runs or the release that is offered (rule 48), on a copy of the database, the files it names and `home/`, in `try/<id>`, a new folder for each copy. It is no installation (L70): no account, no entry in the registry, no key of the link, no Xinu Host behind it. One at a time, at most 7 days. It has the lowest priority on the Mac, needs 6 GB beside the copy to begin, and goes when less than 2 GB are free, which is looked at every second while it runs and at each step while it is made. One of the 6 is a file that is written before the program starts and that goes first at every end, so the real bots can write while the copy is taken away. It also counts as a large part of the memory of this Mac (R-560): it takes 1 GB of it, none starts while the memory is short, and it is the first to be stopped then; its copy stays, and the owner can start it again. The folders are measured in a thread too. The copy is made in a thread of its own, so the real bots answer meanwhile. What they are doing or have paused is not done a second time, and not paused, in it. **It is shut in every build until `daemon/src/try/open.ts` says otherwise.** |
| 45 | **Nothing can go out, because there is no way out.** Four walls, and each would do alone: (1) the sandbox of macOS denies the process all network, starting another program, all services, thus also the Keychain and the log of the Mac, every other program, and every path outside `try/`, also whether it exists; our rules name each thing that a program needs to start and take in no file of rules of macOS, as a name that such a file opens stays open whatever is refused later; (2) no Xinu Host answers it, so it never gets a key, a permission or a login; (3) the copy is stripped before the first start: tokens of push, sealed values, the vault, sign-ins, the keys of the devices. The public half of each approval key stays, as by it the try-out knows what the owner has signed, such as which model may be asked; it signs nothing, and each signed rule counts there as it stood in the copy; (4) the parts that send are not in its list of modules, `daemon/src/try/modules.ts`, and a new part of the daemon is out until somebody puts it there. Before each start the folder of the copy and its database are looked at: they are a folder and files of their own, never links, or the copy goes. What it would have told the owner stands in its own list of notices. No setting opens one of them. |
| 46 | **One door,** a socket to the real daemon, which passes a question to a model the owner uses already: text and the calls of our own tools, built anew from typed fields on both sides, no tool of the maker, no picture, with a limit of 1 dollar for each try-out and 4 questions at once. Every question is private, never for everybody, and held to the rules of each space that has something in the copy, whatever it says of itself: a model that is allowed for one space alone is not asked while another one is in the copy. What it may cost at most is on the disk before it goes out, and counts as spent when nobody can say any more. A question of the try-out changes nothing that is known of a model: a limit that it runs into holds back no real bot, and the try-out rests for a minute. "Pause everything" ends its questions too. "No model" is the start. The door leads nowhere else. The dollar is shown on the page and is not part of the month's budget, since no run of the real bots spends it. What a bot does by the clock goes on in the try-out and counts too. The real daemon speaks to it by a socket beside the door, `try/gateway.sock`, the one thing that it makes outside of its copy: in the copy its path would be too long for a socket on some Macs, and what runs there could put something else in its place. A bot on a plan of its maker does not answer there, as its program is one that a try-out may not start. |
| 47 | **In the app** it is reached from "Updates" through the real daemon, under `/try/on/<id>/` (contracts, section 4), so that no app that still has a former copy open reads or writes in the next one: the app signs as always, the daemon checks it and asks the try-out with a key that it makes at each start of it. Only the routes in `daemon/src/try/routes.ts` are open there. The app keeps a mirror of its own for it. A band stands on every page of it, in both looks, and is read out by VoiceOver: "Try-out. Nothing is sent." without a model, and "Try-out. Only your models are asked." with one. On a page it also says which version runs, and that what its bots are asked leaves the Mac and costs up to the limit. A copy that is gone is said to be gone: "Start it again" names its copy and never makes a new one, and the question about "Delete" keeps the copy that it was asked about. "Leave" goes back to the bots, and only "Delete" on the page "Update" ends it. "Pause everything", Export, Computers and Import are not in it. No notice, widget or badge comes from it. An approval in it is signed by nobody: the button says "Would ask you here", and a request that carries a signature of the owner is refused before it goes in. Nothing that it says about a device reaches the app. |
| 48 | **The release that is offered can be tried before it is installed.** The page asks "With the new version, before you install it", and that is the start when there is one. The daemon fetches it into `try/build/` and checks its digest and its origin; Xinu Host checks signature, notarisation, team, version and build number, as for one that is installed (SEC-144), and lays the app beside. Only the folder of its daemon stays there, `try/build/daemon`, as macOS could open a whole app by its name, outside of the walls. It is started from there, in the same four walls, and at each start only while its digest is still that of the app that was checked. It counts as on once it has answered one question and one stream in a way that the older one understands. **It needs no signature of the owner,** as SEC-291 guards what is installed: a try-out runs in the walls on a copy, and nothing puts a build from `try/` in the place of the app. The part that root owns has no share in it. So there is no second kind of signature that could be taken for the first. An older Xinu Bot starts a newer one here, so the words it starts it with, where its program lies in the app, and what goes through the door of rule 46 never change (`docs/MAINTAIN.md`). |
| 49 | **It goes without a trace:** `try/` is in no backup of ours and in none of Time Machine, in no copy of an update and no index, also not in that of Spotlight, and its own log lies in it. "Delete", the 7 days, an update, a restore, a short disk, every purge and every word that the vault takes out of the messages remove it whole. What runs in it is stopped before anything is written, as it may be what has filled the disk; while the store cannot be told, it is told again and again. A purge stops it too, and does not wait for its files: nothing that ran in a copy can keep what the owner forgets in the real data. Its folder is opened and taken apart whatever was left in it, folders that nobody may open and paths that are too long too. Which copy is wanted stands in the store, so a late repeat of a request neither ends the next one nor makes one. All that it had started ends with it. While something of it cannot be taken away, it is said that it is being removed, and it is tried again. An update and a restore are seen at the next start, by the version and the epoch that its note names. In a rescue and while Xinu Bot waits for the owner after an update no try-out runs, and a copy that is there goes at the start. After any other start of Xinu Bot it goes on where it was. |
| 50 | **Nothing comes back from it.** What a bot learned or wrote in a try-out stays there and goes with it. What a new version brings to the bots comes with the update, and can be compared and undone there (L95b). A way back from the copy would be a fifth way out. |

## Files

```
tools/src/release/{main,act,state,steps,facts,remote,tree,keep,notes,repair}.ts   tools/src/released/
tools/src/guide.ts  tools/src/upkeep/  releases/  proto/breaks.json  .github/workflows/{prove,upkeep}.yml
daemon/test/kept/{installation,beside,tries,said,more,killed,restored,way-back,main,try,empty,parts/}.ts  daemon/test/guide/  tools/test/{release,released,guide,upkeep}/
docs/MAINTAIN.md
apps/shared/Packages/XinuProtocol (the made code)  apps/shared/Packages/XinuProtocol/Tests/ReadsWhatIsSaid
daemon/src/shipped/{given,join,turn,bots,news,module}.ts  daemon/src/features/{list,switches,module}.ts  daemon/src/update/ages.ts
daemon/src/try/  apps/shared/Packages/XinuFeatures/Sources/Update/
```

## Tests to write first

| Slice | Test | Level | Proves |
|---|---|---|---|
| a | `release.refuses`, `release.goes_on` | unit | Each reason of rule 3 alone, and all together, is named. From every state GitHub can be in, the next step is right; two runs at once make one tag |
| a | `release.draft` | unit | While the draft is not published no answer says "released"; `offer` fails when `latest` answers another version; `withdraw` gives the one before |
| a | `release.repair`, `release.notes` | unit | A migration, a schema, a right or a commit that is not on `main` is refused. Each forbidden word is found; two lanes with notes join without a conflict |
| a | `kept.upgrade`, `kept.planted` | integration | Rule 11, (a) to (g), for each kept installation; one planted fault for each letter is found |
| a | `kept.back` | CI, `prove` | Rule 11 (h), with the daemon of the older tag |
| a | `kept.every_table` | integration | A new table without a part fails, by name |
| a | `released.proto`, `released.since` | unit; Swift | Each break of rule 12. A new app sends an older daemon no field or route above its number, and the page says which side to update |
| a | `released.migrations` | unit | A changed, a removed and a lower one are refused |
| a | `guide.<recipe>`, `guide.pages`, `guide.paths` | integration; Swift | Rule 18 |
| a | `kept.try_out` | integration | Rule 20: another phone connects and finds the bots, at the hour it is now |
| b | `shipped.join` | unit | A table of changes by us, by the owner and by both, for each kind of file; a hidden set by another hand |
| b | `shipped.no_rights` | integration | No update changes a right, a budget, a trigger or a signed digest; what gives more is a proposal with a key |
| b | `shipped.undo`, `shipped.trial` | integration | Later edits stay, and nothing comes back. Nothing is given during a trial or by an older build |
| b | `shipped.skill_stays_on` | integration | Rule 24, red today |
| b | `features.off_now`, `features.owner_only`, `features.ends`, `guide.switch` | integration, unit | Off between two steps of a run, with the data still there; no tool, bot, file or network turns one; a switch goes in time |
| b | `GrowthTests` | Swift | The page: each bot's newest and what still asks, "Undo", "Keep mine" and "Take the new one", the signature for an automation, a switch for all bots or for one, and nothing of it while the Mac is busy |
| c | `tonight`, `quiet_line` | integration | Installed in the quiet hour, at most once, never after 24 hours; one line for each version, over 30 days |
| c | `UpdateTests` | Swift | "Tonight" signs for the night, "Not tonight" takes it back, and the entry of the page says only what waits for the owner; Xinu Host names the order that still counts |
| c | `ages.rows`, `ages.read` | integration, unit | Over 60 days each row of rule 37 is said once, 14 days ahead, and stands on the page before; each date kept by hand has its page and the day on which it was read |
| c | `upkeep.issue`, `upkeep.look`, `upkeep.apart` | unit | One issue however often it runs; no text from outside in it; nothing younger than a week, a first try or a draft is named; the job that writes has no package |
| d | `try.walls` | integration, macOS | A program that tries each way out, one for each rule and each service that macOS names, gets through without the sandbox and through none with it; no sandbox of ours takes in rules of macOS; what stands for Xinu Host gives nothing; the list of the parts that are left out |
| d | `try.door` | unit | Only text and our own tools go on; 1 dollar, also with two questions at once; "No model" asks nobody |
| d | `try.on` | integration | An app talks to the bots of a try-out over the real daemon, and no row, event or line of the real one changes; what is closed is not found; a device that came later is not told that it was removed; it goes on after a start; it comes up wherever the real one does, also where the path of the data has no byte to spare |
| d | `try.newer` | integration | The release that is offered runs on the copy while the real one stays what it was and nothing is ordered or installed; one that is not ours, cannot be fetched or needs a newer macOS leaves nothing and says why; "Delete" in the middle; the words with which an older one starts a newer one |
| d | `TryBuildTests`, `UpdateTests` | unit, macOS | Xinu Host lays only a newer build that is ours, without a signature, and that is no way to install it |
| d | `try.found`, `try.child`, `try.way`, `try.routes` | integration, unit | What two reviews have found: a link in the place of the copy, a program that outlives it, a build that speaks otherwise, a route that nobody has decided about, a repeat, a limit, a pause, a crash and a short disk |
| d | `try.packets` | by command, in `ci` and on a Mac | A listener counts every packet of a try-out in full use, over 75 seconds and its end: 0. The control is counted, and a count below zero is no result (`listener.test.ts`). `sh daemon/test/try/packets.sh` on Linux without the sandbox, `sh daemon/test/try/packets-mac.sh` on a Mac with it |
| d | `try.ends` | integration | It ends whatever goes wrong meanwhile: a disk with no byte left, a look that fails, a file that will not go, folders that nobody may open, memory that others need. A purge does not wait for it, a bill that could not be written counts, and an app that is still in a former copy reaches nothing |
| d | `try.gone` | integration | After each way of rule 49 no file, row, index or line of a log names what was in it |

## Gate

| Slice | Passes when |
|---|---|
| a | `pnpm check`, `prove` on a made-up release and on the one before it, and a dry run of the act against a stand-in for GitHub, from commit to offer, with each refusal once. No real release is made by the lane |
| b | The seven starters go from a first to a second version with edits by the owner in between: 0 lost words, 0 rights more, and every conflict is an offer. Pictures of the page in light, dark and the largest text |
| c | 60 days on a test clock: every date said in time, 1 issue, 0 pushes for a usual release |
| d | With the owner: a day on a copy of their data; a listener on the Mac's network sees 0 packets from it |

## Security requirements

| Id | How |
|---|---|
| SEC-291, SEC-131 | Every update needs the owner's signature for its digest (rule 35). The act ends at the offer |
| SEC-133, SEC-139 | The tag needs an administrator, signing and offering need the owner's approval each. `testflight.yml` stays on `main` and builds only a tag `mac-v*` that is an ancestor of `main`, or a repair of rule 6 |
| SEC-134 to SEC-137 | `prove` and `upkeep` have no secret; the one job that writes an issue installs nothing (rule 40) |
| SEC-091, SEC-343 | Rules 26 and 27; rules 12 and 13: an older app gets no weaker check, as a signed body never changes without `min` |

## Audit notes

1. Get a bot a right through an update: a recipe with `allow`, a second version that differs from the first only in a
   trigger, a skill of ours that is hidden by one that the bot wrote.
2. Make an effect of a kept installation go out twice: kill the upgrade at every step.
3. Give `prove` a kept installation that passes although a part of it was not looked at.
4. Offer a build whose `release-check` has failed. Put words of a package's maker into the upkeep issue.
5. L95d: send one packet.

## Defaults for open points

| Point | Default |
|---|---|
| How many kept installations | All of them. Over 40 MB together the oldest with the same schema as its neighbour goes |
| Notes that a lane forgot | The act lists the merged branches that touched an app or `recipes/` and brought no note, and refuses until each has one or the word `none` with a reason |
| Two approvals for one signing job, as the job `sentinel` asks too | Done by L33: its check is the first step of the job that signs, so the owner approves the Mac, the phone and the offer once each |
| A part that has no kept data yet, since its lane is not merged | It joins with its lane. The list of tables says which are missing |
