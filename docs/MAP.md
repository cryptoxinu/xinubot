# Map of the code

Where things are, in one read. How to change them, with a tried recipe for each kind of change: `docs/MAINTAIN.md`.
Look a name up here, open that one file, and search from there.

## Folders

- `proto/`: the protocol. `proto/schema/` is the source of truth; TypeScript and Swift are generated from it.
- `daemon/`: `xinud`, the TypeScript daemon. It owns the data, the agent loop, the tools, the rules and the schedule.
- `cli/`: the `xinu` command line. Starts in `cli/src/main.ts`; the commands are in `cli/src/commands/`.
- `relay/`: the container that passes sealed bytes between the apps and the host.
- `apps/shared/Packages/`: the Swift packages that both chat apps are built from.
- `apps/ios/`, `apps/mac-client/`: the iPhone app and the Mac chat app. Thin: targets, extensions, platform seams.
- `apps/mac/`: Xinu Host, the signed app on the always-on Mac. Permissions, keys, supervisor, updates.
- `apps/connect/`: the Chrome extension and the helper app for the connections in `daemon/src/connectors/more/`.
- `recipes/`: starter bots, skills, voices, trackers and sites that ship, as data.
- `shared/grammar/`: word lists that the daemon reads, as JSON.
- `evals/`: suites and journeys on made-up data (`evals/src/runner.ts`); `evals/live/` is run by hand.
- `fakes/`: a made-up house for tests and `pnpm house`. Stand-ins for services are in `daemon/test/support/`.
- `tools/`: the checks, the test runner, build, release and Xcode generation. Most code is in `tools/src/`.
- `scripts/`: shell for hosts, releases and drills. `security/`: hostile fixtures. `patches/`: patched packages.
- `releases/`: what each release leaves behind, and the notes of the next one in `releases/next/`.
- `docs/`: this map, `docs/MAINTAIN.md`, `docs/design/DESIGN.md` for the look, `docs/operations/` for the owner.

Tests are in `<package>/test/<area>/`. The area mostly has the name of the folder in `src/`.

## How the daemon starts

1. `daemon/src/main.ts` reads the arguments, and `daemon/src/program.ts` opens the data folder and starts the parts.
2. `daemon/src/modules.ts` lists every part in start order; they stop in reverse. A part that is not there does not exist.
3. `daemon/src/host.ts` has the interface `DaemonModule`. Parts reach each other through the ports of its `PortMap`.
4. `daemon/src/parts.ts` names the parts that the daemon can start without. All others are core.

A message goes through `gateway/`, `engine/`, `runtime/`, `prompt/` and `models/`. What a model wants to do goes through
`tools/` and `policy/`.

## Parts of the daemon

Paths here are below `daemon/src/`. Where a folder has a `module.ts`, the part starts there. These folders have none:

- `helper/host-ports.ts` and `tools/core-tools.ts` start their parts; `tools/shell/` has a `module.ts` of its own.
- `connectors/`: each service has a `module.ts` of its own, but `contacts` begins in `connectors/contacts/index.ts`, and
  `dav` and `shared` are code for the others.
- `audit/log.ts`, `link/choice.ts`, `local-model/runner.ts`, `news/job.ts`, `prompt/assemble.ts`,
  `redact/pattern-redactor.ts` and `reminders/talk.ts` are no parts of their own: others call them. Read these first.
- `sources/origins.json` is data.

**Core and data**

- `store/`: SQLite, blobs, migrations. Every write is in a transaction (`store/tx.ts`).
- `engine/`: runs, leases, effects, receipts and budgets. What makes work survive a crash. Which plan accounts a run has
  asked is `engine/plans-asked.ts`; words that were for one model alone and got no answer are `engine/unheard.ts`.
- `gateway/`: the way in for devices and apps. Routes in `gateway/routes/`, notices to phones in `gateway/push/`.
- `helper/`: the channel to Xinu Host. `helper/host-ports.ts` starts it and has its ports; the wire is `helper/client.ts`.
- `link/`: which relay the link uses (`link/choice.ts`). `host/`: the Mac underneath: power, readiness, restarts.
- `audit/`: the chained record of what was decided, approved and done (`audit/log.ts`).
- `ledger/`: the record beside the backups, so that what was purged stays purged after a restore.
- `redact/`: takes secrets and codes out of text. `retention/`: deletes operational data when its time is over.
- `features/`: switches of parts on trial. `installation/`: whose computer this is, for a person who is hosted.

**Thinking**

- `runtime/`: the agent loop, `runtime/native.ts`. Programs of vendors on a plan: `runtime/claude-plan/`,
  `runtime/codex-plan/` and, behind its switch, `runtime/antigravity-plan/`. Whether a run may go on with another account
  of the same company is `runtime/same-account.ts`: never once one of its tools has begun.
- `prompt/`: builds the prefix of each request. `prompt/assemble.ts`, base text in `prompt/harness.md`.
- `models/`: providers, catalogue, prices, fallbacks. Adapters in `models/adapters/`.
- `model-control/`: which model works where, as the owner chose. `resolver.ts` finds it, `automatic.ts` weighs the work.
  - Several accounts at one company: `account-pool.ts` (what each has left), `accounts-before.ts` (who may take over from
    whom). Manual or Automatic is `models/switch-policy.ts`.
  - A bot kept to one sign-in or model: `agents.ts` (the choice), `only.ts` (the rule). For one message: `named.ts`.
- `local-model/`: runs a model file on this Mac, closed in. `second-opinion/`: asks a model of another company too.
- `memory/`: facts, people, notes and search (`memory/retrieve/`). Deleting for good is `memory/purge/`.
- `ways/`: how the owner decides, learned from what they do.
- `skills/`: finds and loads written ways of doing things.

**Permission and safety**

- `policy/`: judges every action and makes the approval cards. `policy/engine.ts`, its steps in `policy/judge.ts`.
- `access/`: what the choice "Full access" turns on.
- `vault/`: the owner's secrets. Their use by a bot is `vault/use/`.
- `credentials/`: types logins into pages; codes for a sign-in are `credentials/codes-module.ts`.
- `unlock/`: the lock of the owner's apps. `tries/`: what others tried.
- `protection/`: marks imitators and harmful files.

**Bots and their work**

- `bots/`: the folders of the bots, proposals, history. Handing work on is `bots/delegation/`, bringing in another
  assistant is `bots/import/`.
- `bots/share/`: a bot as a link or a file for somebody else. `blueprint.ts` is the list of what may go, `scrub.ts` takes
  out what is private, `out.ts` gives, `link.ts` packs and reads, `in.ts` takes in.
- `tools/`: one folder for each family of tools. `tools/core-tools.ts`, `tools/registry.ts`, `tools/executor.ts`.
- `tasks/`: what the owner teaches a bot. Rules in `tasks/rules/`, routines in `tasks/routine/`.
- `scheduler/`: automations, alarms, the morning brief. What starts them is in `scheduler/triggers/`.
- `reminders/`: understands and changes reminders by code. `reminders/talk.ts`.
- `attention/`: when and how loudly the owner is told. `finders/`: what bots notice in mail and calendars.
- `trackers/`: typed tables. `capture/`: puts what the owner tells into them. `money/`: holdings and accounts in them.
- `sheet-links/`: trackers in step with a spreadsheet. `systems/`: code that a bot builds and the clock starts.
- `views/`: screens that bots compose. `wiki/`: pages on people and projects. `news/`: follows feeds (`news/job.ts`).
- `meetings/`: notes of a meeting. `transcripts/`: what is said in recordings. `health-days/`: four numbers a day.

**Files**

- `documents/`: reads and writes documents, workbooks, slides, PDF and CSV. `compose/`: letters and reports.
- `file-jobs/`: work on whole PDFs with a second reader. `pictures/`: reads and makes pictures.
- `find/`: finds a file of the owner over all places.

**The world outside**

- `web/`: search and page reading. The guarded way out is `web/egress/`. `lookups/`: weather, places, rates.
- `sources/`: data only, the public addresses that shipped jobs may ask.
- `browser/`: a real Chrome. `errands/`: forms on the web. `checkout/`: paying at a shop.
- `connections/`: signing in to accounts and keeping that alive. Cloud files are `connections/files/`.
- `connectors/`: a folder for each service: `mail`, `calendar`, `contacts`, `slack`, `telegram`, `apple-messages`,
  `notes`, `x`, `github`, and `more` for small ones. `dav` and `shared` hold what several of them use.
- `mcp/`: outside tool servers (`mcp/hub.ts`). Plug-ins are `mcp/extensions/`.
- `voices/`: drafts as the owner would write. `outbound/`: sends exactly what is on the card, once.
- `answering/`: conversations that a bot answers by itself.
- `calls/`: telephone calls. Begin at `service.ts`; `make.ts` puts up the sheet, `dial.ts` dials, `line.ts` has the ports.
  - `calls/lines/`: the phone service and the sound. `calls/voices/`: the voices of the vendors, one port for all.
  - `calls/talk/`: what is said and what may not be. `calls/answer/`: calls that come in, and appointments moved in them.
- `house/`: devices of the home. What the home does by itself is `house/rules/`.
- `computers/`: the owner's view of the computers that bots use. `desk/`: the bot's own Mac. `nodes/`: further Macs of the
  owner. `lent/`: one of those, lent for a piece of work.

**Life of an installation**

- `update/`: puts in new versions and goes back. `shipped/`: brings new texts to the bots that are there.
- `backup/`, `restore/`, `export/`: copies out, copies back, and a space to take along.
- `try/`: the try-out, on a copy of the data.

## Swift

- Starts: `apps/ios/App/XinuPhoneApp.swift`, `apps/mac-client/App/XinuMacApp.swift`, `apps/mac/App/XinuHostApp.swift`.
- Every card and page is a line in `apps/shared/Packages/XinuFeatures/Sources/Registry/Registrations.swift`.
- Shared packages:
  - `XinuProtocol`: generated types. `XinuPlatform`: its folder `Compat` alone may tell iPhone and Mac apart.
  - `XinuSecurity`: keys and checks of signatures. `XinuStore`: the local database. `XinuLink`: the sealed link.
  - `XinuSync`: talks to the daemon. `XinuSpeech`: speech. `Look`, `XinuSeal`: the look, and the mark of signing.
  - `XinuCards`, `XinuKit`, `XinuRooms`, `XinuReminders`, `XinuWrist`: cards, views of bots, home, reminders, Watch.
  - `XinuFeatures`: the pages, a folder for each part.
- Xinu Host, in `apps/mac/Packages/`: `HelperCore` answers the daemon, `DaemonHost` keeps it running, `Placer` puts builds
  in place. `Backup`, `Permissions`, `Docs`, `Installations`, `OwnMac` and `LentMac` are named for what they serve.

## Switches

A part that is built and not yet let out stands behind a constant in the code; no setting of the owner turns it. The comment
above it says what opens it. This list can age, and the code cannot (`CALLS`, `MORE` and `PROVEN` are written in other ways):

```
git grep -nE '= \{ open: (true|false) \}' -- daemon/src
git grep -nE '^(export )?const [A-Z_]+(: boolean)? = (true|false);' -- daemon/src
git grep -nE 'static let (isOn|isOpen|isBuilt|enabled) = (true|false)' -- 'apps/*.swift'
```

**In the daemon.** Paths are below `daemon/src/`. On since 2027-01-01 by the owner's decision, all but these, which are
off: `HELPERS`, `LENT`, `FREE`, `TRY_OUT`, `WEB_LINKS`, `importer`, and of `MORE` all but `chrome`. What a part that is on
still owes is in the comment above its switch.

- `ANSWERS`, `answering/open.ts`: conversations that a bot answers by itself
- `ANTIGRAVITY`, `runtime/antigravity-plan/open.ts`: the owner's Google plan
- `CALLS`, `calls/open.ts`: telephone calls; `open` for those that a bot makes, `answering` for those that come in
- `CHECKOUT`, `checkout/switch.ts`: paying with a kept card
- `FORMS`, `errands/open.ts`: forms on the web; `FREE`, `views/bundle.ts`: free pages, with `FreeRelease` in the apps
- `GITHUB`, `connectors/github/open.ts`: its notices; `GOOGLE_PICKED`, `connections/files/module.ts`: picked files at Google
- `HELPERS`, `nodes/open.ts`: further Macs, with `HelperDesk` in Xinu Host
- `LENT`, `lent/open.ts`: a lent Mac; needs `HELPERS`, and `LentWork` in Xinu Host
- `MAKING_IS_OPEN`, `desk/module.ts`: making the bot's own Mac at all
- `MAC_HANDS`, `desk/hands-open.ts`: a bot's hands in that Mac; `WORK`, `desk/work-open.ts`: programs in it
- `MORE`, `connectors/more/open.ts`: `chrome`, which is on, and `drafts`, `things`, `bear`, `trello`, `linear`, `sentry`
- `LOCK`, `unlock/open.ts`: the lock of the apps; `PROTECTION`, `protection/open.ts`: imitators and harmful files
- `PROVEN`, `house/module.ts`: things at home of other makers. They start once `housePlan` and the plan of `NearKeeper` in
  `apps/mac/App/Assembly.swift` are there, which are no switches and are empty today
- `SITES`, `connections/sites.ts`: sites where the owner signs in; `TRY_OUT`, `try/open.ts`: the try-out
- `TEXT_WORK`, `policy/text-work.ts`: signed orders for texts; `TextOrders` in the apps
- `WEB_LINKS`, `bots/share/link.ts`: a link to a shared bot that a browser opens; one that comes in is read already
- `VAULT_USE`, `vault/use/switch.ts`: a bot uses the vault; `VAULT_READ`, `vault/read-switch.ts`: a model reads a value
- `VAULT_KEEP`, `vault/keep.ts`: a typed login is kept; `VAULT_SENT`, `vault/sent-switch.ts`: a secret that was sent
- `VAULT_SCAN`, `vault/scan-switch.ts`: a photo of a card or paper; `VAULT_FILES`, `vault/files-switch.ts`: sealed files
- `VAULT_EXPIRY`, `vault/expiry.ts`: papers and cards that run out
- `BROWSER_BEHIND_OTHER_SESSION`, `browser/service.ts`: the browser while another account is at the screen
- `WORKBOOKS_CHECKED`, `documents/module.ts`: changing a workbook in its place; while it is off the change goes into a copy
- `importer`, an option in `modules.ts` that only tests and evals give: bringing in another assistant

**In the apps and Xinu Host.** All on but `FreeRelease.enabled`, `HelperDesk.isOpen` and `LentWork.isOpen`

- `RealCarrier.isBuilt`, `apps/shared/Packages/XinuLink/Sources/LinkReal/RealCarrier.swift`: the link of a release
- `VaultSetUp.isOn`, `apps/shared/Packages/XinuSync/Sources/XinuSync/VaultDesk.swift`: setting up the vault
- `VaultScan`, `VaultSent`, `VaultFiles`, `LoginsFile` and `ReadAloud`, each with `isOn`, in
  `apps/shared/Packages/XinuFeatures/Sources/Vault/`; the first three go together with theirs in the daemon
- `SharesToVault.isOn`, `apps/ios/Packages/XinuShared/Sources/XinuShared/ShareEnvelope.swift`: sharing into the vault
- `TextOrders.enabled`, `apps/shared/Packages/XinuSync/Sources/XinuSync/TextOrders.swift`: signing orders for texts
- `DayServices.enabled`, `apps/shared/Packages/XinuPlatform/Sources/Compat/DayRound.swift`: Apple data for the day
- `FreeRelease.enabled`, `apps/shared/Packages/XinuPlatform/Sources/Compat/FreePage.swift`: free pages; only a build flag
  for that system turns it on
- `HelperDesk.isOpen` and `LentWork.isOpen`, in `apps/mac/App/Helper/`

**In the Xcode projects**, off unless the variable is `YES` for `pnpm xcode:generate`: `XINU_SURFACES`,
`XINU_HOUSE_PAIRING`, `XINU_WATCH`, `XINU_TRANSFER`.

**On trial, turned by the owner** on the page "Update": `daemon/src/features/list.ts`. It holds `trackers`, which starts on.
No switch: `isBuilt` in `daemon/src/voices/ports.ts` says whether a connector can write to that channel.

## Protocol and generated code

`proto/schema/*.json` → `pnpm codegen` (`proto/src/codegen.ts`) → these files, which nobody edits:

- `proto/gen/ts/`: types, validators and checks for TypeScript, imported as `@xinu/proto`
- `apps/shared/Packages/XinuProtocol/Sources/XinuProtocol/`, and `AllTypes.swift` in the tests of that package
- `apps/mac/Packages/HelperCore/Sources/Schema/HelperSchemaText.swift`: the operations of Xinu Host
- `proto/INVENTORY.md`: every table, event, route, card and tool. `proto/fixtures/types.json`: a sample of each type

`pnpm codegen:check` fails when one of them is out of date, or when `docs/plan/07-contracts.md` lacks a name of the schema.
Commit the schema, the contracts and the generated files together.

## Access manifest

The owner signs the list of what "Full access" turns on, so each operation of a tool is on it or kept off it.

1. Say which in `daemon/src/access/rows.ts`, with the line that the owner reads in `daemon/src/access/words.ts`.
2. `pnpm manifest:write` (`node tools/src/manifest-check.ts --write`) writes the list into `daemon/src/access/manifests/`.
3. `pnpm run check:manifest` compares it with what the daemon registers. `shipped.json` there grows by a release alone.

## Migrations

`daemon/src/store/migrations/<number>_<name>.sql`, run by `daemon/src/store/migrate.ts`.

- Four digits, and higher than all before: `ls daemon/src/store/migrations | tail -1`. Gaps are fine, as branches that are
  built side by side each take numbers of their own. Look at the open branches before you take one.
- There is no way down. The database keeps the digest of each, so one that has run is never changed or removed.
- A table also has places in the schema, the backup, the export and the purge. All steps: "A table, or a new column" in
  `docs/MAINTAIN.md`.

## Checks

- All: `pnpm check`. GitHub runs them in `.github/workflows/ci.yml`, and those of the apps in `.github/workflows/mac.yml`.
- Tests: `pnpm test:area <area>` for a folder below `test/`, `pnpm --filter @xinu/daemon test -- <name>` for the tests whose
  name begins so, `pnpm test --package cli` for a package. All go through `tools/src/run-tests.ts`, which keeps a test away
  from the folders and the Trash of whoever runs it. Node's own test command, called by hand, has no such guard.
- Types and lint: `pnpm typecheck`, `pnpm lint`; for one folder `pnpm lint:part <path>`.
- Format: `pnpm format` for TypeScript and JavaScript; `xcrun swift-format lint --strict --recursive --parallel apps`.
- Nothing private: `pnpm check:leaks` for addresses, paths and hosts, `pnpm check:secrets` for keys. Both read the history.
- Apps: `pnpm check:seams`, `pnpm check:parity`. Connections: `pnpm check:descriptors`. Generated: `pnpm codegen:check`.
- Guide and releases: `pnpm check:guide`, `pnpm check:released`, `pnpm check:kept`. Supply: `pnpm check:licences`,
  `pnpm check:vulns`, `pnpm check:workflows`.
- `pnpm xcode:generate` writes the Xcode projects, which are not in the repository.

## The plan

`docs/plan/` says why things are as they are, in about 5 MB. Begin at `docs/plan/README.md`; the brief of one piece of work is
in `docs/plan/lanes/`. Comments in the code name a rule by its id, such as `R-101`: search `docs/plan/08-rulings.md` for
it, and never read that file, `CHANGES.md` or `07-contracts.md` whole.
