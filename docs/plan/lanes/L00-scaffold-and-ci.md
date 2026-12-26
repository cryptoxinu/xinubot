# L00. Scaffold and CI

| | |
|---|---|
| Phase | 0 |
| Size | S |
| Needs | none |
| Unblocks | the Phase 0 spikes E1, E3, E5, E6 and E7; L01, and through it every other lane |
| Branch | `lane/L00-scaffold-and-ci` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The repository builds, lints, typechecks and tests an empty daemon, CLI, host app, phone app and shared Swift package,
on a developer Mac and on hosted CI. A secret, a private path or a badly licensed package cannot be merged unnoticed.
This is the first thing anyone builds, so the checks exist before any spike or lane code can reach the public
repository.

## Read first
Only these. Do not load the rest of the plan.

- `05-build-plan.md` sections 1.2 to 1.5 (the loop, where a gate command runs, the live tracker), 2 (repository
  layout), 3 (workflows) and 6, the first column of each table only (the ids the tracker test expects)
- `03-decisions.md` entries D02, D23, D32
- `04-security.md` section 3.18 (SEC-134 to SEC-143), SEC-133, and tests ST-50, ST-51, ST-52
- `06-verification.md` section 1
- `08-rulings.md` rules R-090, R-092, R-093, R-095, R-124 (its last sentence), R-126 (gate labels) and, in section 11,
  the row "29 (licences)"

## In scope
- pnpm workspace with `proto`, `daemon`, `cli`, `evals`, `tools`; the folders `apps/mac` (the host app, Xinu Host),
  `apps/ios`, `apps/mac-client` (Xinu Bot for the Mac, only a README until L35a), `apps/shared/Packages` (the Swift
  packages of both chat apps), `recipes`, `security/corpus`, `scripts`, `spikes`, `docs/operations`, each with a
  one-line `README.md` when otherwise empty.
- TypeScript settings, lint, format, test runner, bundler, and the root scripts in "Interfaces".
- One empty entry point per package with one passing test, so every later command already works.
- Host and phone Xcode projects generated from a checked-in spec. Each builds one empty target with one test. One shared
  package, `XinuProtocol`, empty with one test; L01 fills it, and L09a adds the others beside it.
- `tools/check-seams.ts` and `tools/check-parity.ts` as stubs, already called by `mac.yml` (rule 23).
- Six workflows: `ci.yml` and `mac.yml` complete; `evals.yml`, `live.yml`, `testflight.yml`, `release-mac.yml` stubs.
- Secret scan, leak check, licence check, workflow check, vulnerability check, and the local pre-push hook.
- `docs/plan/dependencies.md` and `docs/plan/optimisation-log.md` in the formats below, and the tracker test. The public
  `PROGRESS.md` and `CHANGES.md` exist: keep their format and fill in the L00 row.
- `CONTRIBUTING.md` (clean-room rule, synthetic data, how to set up the hook) and a larger `.gitignore` that keeps every
  entry it has today, those for local working notes among them.

## Out of scope
| Do not add | Owner |
|---|---|
| Protocol schema, code generation, `proto/INVENTORY.md`, database | L01 (L00 leaves the `codegen` scripts as no-ops that succeed) |
| Signing, notarisation, the login item, any real app screen | L08 (first notarised build), L09a, L09b (`testflight.yml`); L33 hardens |
| The seam and parity checks themselves, `parity-exceptions.json`, the Mac chat app | L35a |
| Eval suites, the metrics table, the nightly schedule of `evals.yml`, the host measurement script | L10 |
| The weekly directory probe, a job of `evals.yml` | L36b |
| Real-provider tests | L04 adds the first job to `live.yml`; L10 completes it |
| Registering a runner, storing a secret, creating an environment, changing repository settings, approving a push | the owner |

## Interfaces
**Root scripts.** Every later brief uses these names.

| Command | Does | Fails when |
|---|---|---|
| `pnpm lint` | ESLint and Prettier check over TypeScript | any error or unformatted file |
| `pnpm typecheck` | `tsc --noEmit` for every package | any type error |
| `pnpm test` | all unit and integration tests in every package | any failure, or a package with no test |
| `pnpm test:area <area>` | tests under `<package>/test/<area>/` in any package | any failure, or no matching file |
| `pnpm build` | bundles `daemon` and `cli` into `dist/xinud.mjs` and `dist/xinu.mjs` | build error |
| `pnpm codegen`, `pnpm codegen:check` | no-op here; L01 fills them in | later: stale generated files |
| `pnpm check:licences` | licence of every resolved package | licence outside the allowed list without an exception |
| `pnpm check:secrets` | secret scan of the full history and the working tree | any hit |
| `pnpm check:leaks` | leak check of the full history and the working tree | any hit |
| `pnpm check:workflows` | "Behaviour" 10 to 14, over `.github/` | any violation |
| `pnpm check:seams`, `pnpm check:parity` | run the two stubs; L35a fills them in | rule 23; later: a platform import outside the seams, a surface on one platform with no exception |
| `pnpm check:vulns` | known high or critical vulnerabilities in shipped dependencies | any without a live exception |
| `pnpm check` | lint, typecheck, test, codegen:check and all `check:*` | any of them fails |
| `pnpm hooks:install` | sets `core.hooksPath` to `tools/hooks` for this clone | not a git checkout |
| `pnpm xcode:generate` | writes one Xcode project for each `apps/*/project.yml` (macOS only) | spec error |

**Build kind.** `daemon/src/build-info.ts` exports:
```ts
export type BuildKind = 'development' | 'release';
export const BUILD_KIND: BuildKind;    // replaced by the bundler, never read from the environment or a file
export const VERSION: string;          // from daemon/package.json
export const COMMIT: string;           // full hash, or 'uncommitted'
```
`pnpm build` gives `development`. `pnpm build --release` gives `release`. Unbundled code in tests is `development`. Each
bundle answers `--version` with version, build kind and commit, then exits 0.

**TypeScript base settings** (`tsconfig.base.json`; packages may add, never loosen): `strict`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`,
`noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `isolatedModules`, `verbatimModuleSyntax`,
`erasableSyntaxOnly`, module `nodenext`. ESLint must fail on floating promises, on `any`, and on a `switch` that misses
a union member.

**Workflows and jobs.** Every job starts from the local composite action `.github/actions/setup`: pnpm at the version in
`packageManager`, Node at the version in `.node-version`, then `pnpm install --frozen-lockfile`.

| Workflow | Triggers | Job: what it runs |
|---|---|---|
| `ci.yml`, hosted Linux, 15 minutes a job | `push`, `pull_request` | `static`: `pnpm lint`, `pnpm typecheck`, `pnpm codegen:check`, `pnpm build`. `test`: `pnpm test`. `supply`: `pnpm check:licences`, `check:vulns`, `check:workflows`. `history`, with full history: `pnpm check:secrets`, `check:leaks`. `guard`: "Behaviour" 15. `ci`: always runs, fails unless every other job passed |
| `mac.yml`, hosted macOS, 40 minutes a job, 60 for `phone`, for `daemon` and for `shared`, which runs once for the Mac and once for the simulator | `push`, `pull_request` | `changes`: did anything change that a Mac job builds, runs or reads (a list in the job, held by `workflows.draft`). `host`, `phone`: the commands below. `shared`: every package in `apps/shared/Packages/`, for iOS and for macOS, then `pnpm check:seams` and `check:parity`. `mac_client`: rule 23, until L35a builds and tests the app there. `daemon`: the daemon's tests in three parts, with the long suites shared out between them. `pictures`: what `host`, `phone` and `shared` drew, in one artifact. `mac`: always runs, fails if a job failed, passes if they were skipped because nothing changed. A draft takes no Mac, and `mac` is red for it until it is marked ready and tried |
| `evals.yml`, hosted Linux | `workflow_dispatch` | `evals`: prints "no suites yet" |
| `live.yml`, hosted Linux | `workflow_dispatch` with the inputs `suite` and `cap_dollars` (default 2, at most 5) | `sentinel`, in environment `live` |
| `testflight.yml`, hosted macOS | `workflow_dispatch`, `main` only | `project` without a secret, and `upload` in environment `testflight` |
| `release-mac.yml`, hosted macOS | `workflow_dispatch`, a tag `mac-v*` only | `host_app_build` and `host_app` (L08 fills them in: Xinu Host); `mac_client_build` and `mac_client` (L35a: the Mac chat app). The two build jobs hold no secret; the two signing jobs run in environment `release`. The last four print "nothing to build yet". In the end both build, sign, notarise and attach their artefact with its digest, and one can fail without the other. `offer`, last, in environment `offer` without a secret, publishes the draft (R-566) |

The four stubs are merged to `main` now, because GitHub starts a workflow by hand only when it is on the default branch.
The required checks on `main` are `ci` and `mac`. Each Swift job also runs `xcrun swift-format lint --strict --recursive
apps`. The commands of the Xcode jobs, after `pnpm xcode:generate`:
```
xcodebuild test -project apps/mac/XinuHost.xcodeproj -scheme XinuHost -destination 'platform=macOS' \
  -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO
xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone \
  -destination "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" \
  -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO
# job `shared`, for each folder $PKG in apps/shared/Packages and each of the two destinations above, inside that folder
xcodebuild test -scheme "$PKG" -destination "$DEST" -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO
```

**Plan files.** Exact table headers:

| File | Header |
|---|---|
| `PROGRESS.md`, each phase table | `Id`, `Name`, `Status`, `Session`, `Branch`, `Resume commit`, `Blocking reason`, `Gate evidence`, `Audit`, `Pull request`, `Next step or note` |
| `CHANGES.md` | `#`, `Date`, `Raised by`, `Lane`, `What and why`, `Touches`, `Ruling`, `Ruled by` |
| `dependencies.md` | `Package`, `Version`, `Licence`, `Interface it sits behind`, `Shipped` (yes, no), `Lane`, `Date` |
| `optimisation-log.md` | `Date`, `Hypothesis`, `Change`, `Before`, `After`, `Kept` (yes, no) |

`dependencies.md` starts with a "Toolchain" table: Node, pnpm, TypeScript, runner image, image version, Xcode, Swift.

**Tool files.** `tools/licence-exceptions.json` and `tools/vuln-exceptions.json`: arrays of `{ "package", "version",
"reason", "expires" }`; an entry past `expires` counts as absent. `tools/leak-allow.json`: `{ "rule", "path", "reason"
}`, accepted only for the rules on addresses, hosts and phone numbers. `tools/pinned-tools.json`: `{ "name", "version",
"platform", "url", "sha256" }` for each downloaded program.

## Behaviour
| # | Rule |
|---|---|
| 1 | A clean clone passes `pnpm install --frozen-lockfile && pnpm check` with no other step on macOS and Linux. |
| 2 | Node is pinned to one exact version in `.node-version` and `engines`, and pnpm in `packageManager`. A different Node version makes `pnpm install` fail with a message naming the expected one. |
| 3 | Dependencies are exact versions, no ranges. `pnpm-lock.yaml` and each `Package.resolved` are committed. |
| 4 | Install scripts of dependencies are off. The exception list starts empty. A package that needs one makes the install fail and is named. The repository's own `postinstall` only runs `tools/src/fetch-tools.ts`, which downloads the pinned programs for this platform into the ignored folder `tools/.cache/` and refuses one whose SHA-256 differs. No test downloads anything. |
| 5 | A version published less than 7 days ago does not resolve. An exception needs a reason in `dependencies.md` naming the vulnerability it fixes. |
| 6 | **Licence check.** Allowed: `MIT`, `MIT-0`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `ISC`, `BlueOak-1.0.0`. A missing or unreadable licence fails. A shipped package can never use the exception file. A tool used only in development can, with a reason and an end date. |
| 7 | **Secret scan.** A pinned release of an open-source scanner. The scan redacts. Output holds rule id, file, line and commit, and never the matched text. |
| 8 | **Leak check.** Our own script, over the whole repository, `docs/plan/spike-results/` included. It scans file contents, file names and commit messages for: any path that `.gitignore` excludes, database files, logs, key files, absolute home paths with a real-looking user name, private-network host names, private IP addresses other than loopback, e-mail addresses outside reserved domains, phone numbers outside reserved ranges, and account-shaped identifiers (workspace and user ids, developer team ids, device ids). Attribution trailers in commit messages are allowed by exact match. Output is rule id, file, line and commit only. |
| 9 | **Pre-push hook.** Runs the secret scan and the leak check on every outgoing commit, plus a private word list read from the path in `XINU_PRIVATE_WORDS`, default `~/.config/xinu/private-words.txt`. The words are also compared with author and committer names. For a branch the remote does not have, every commit the remote lacks is outgoing. A hit stops the push and names file and line, not the word. A missing or empty list stops the push with instructions. It refuses a commit whose author or committer address is not a no-reply address. The list, its contents and its length never enter the repository. |
| 10 | Every action, `actions/*` included, is pinned to a 40-character commit hash with the version in a trailing comment. A tag or branch reference fails `check:workflows`, also inside a composite action or a reusable workflow. |
| 11 | Every workflow sets top-level `permissions: contents: read`. A job that needs more declares it on the job. |
| 12 | A workflow starts by `push`, `pull_request`, `workflow_dispatch`, `schedule` or `workflow_call`. Any other event, `pull_request_target`, `workflow_run` and comments among them, a self-hosted label, and `${{ github.event.* }}` or `github.head_ref` inside a `run:` block each fail `check:workflows`. Pass such values through `env:`. A `schedule` trigger is refused in every workflow but `evals.yml`, which may hold at most two: one nightly (L10 adds it) and one weekly for the job `directory_probe` (L36b adds it). A job of `evals.yml` that names an environment, reads `secrets.*` or asks for a write permission is refused. The stub has no schedule yet. |
| 13 | A workflow that reads `secrets.*` names a protected environment and starts only by `workflow_dispatch`: `live`; `testflight` on `main`; `release` on a protected tag. The single exception is the `guard` job of `ci.yml`, which may read `secrets.XINU_SENTINEL` and nothing else. No other combination passes. |
| 14 | Checkout uses `persist-credentials: false`. Release and upload jobs use a clean checkout and no cache. |
| 15 | **Sentinel.** `XINU_SENTINEL` is a synthetic secret that the owner stores in the three environments and nowhere else. It is asserted to be present (64 hexadecimal characters): in `live.yml` by a job `sentinel`, in the two workflows that sign by the first step of the job that signs, so that the owner approves each run once. The `guard` job asserts that it is absent, on every event, and that the token is read-only: a request to create a git ref at the all-zero commit must answer 403, and any other answer fails. Neither job prints the value, its length or a digest of it. |
| 16 | `mac.yml` names the runner image explicitly (default label `xcode-27`), selects Xcode by full path (default the newest non-beta 27.x on the image) and prints image version, Xcode version and SDK list. `macos-latest` is not used, because it lacks the iOS 27 SDK. A missing Xcode path or simulator fails the job with the list of what is installed. |
| 17 | Generated `.xcodeproj` folders are not committed. |
| 18 | **Tests clean up.** `pnpm test` gives the run a new, empty `TMPDIR`, fails if anything is left in it, and removes it. |
| 19 | **Tracker test.** The test reads `docs/plan/PROGRESS.md` and `05-build-plan.md`. Every phase table has the header above. Each spike of section 5 and each lane or slice of section 6 (`L09a`, `L09b`; never a bare `L09`) has exactly one row, and no other id has one. The status is `todo`, `open`, `in_audit`, `changes_requested`, `done`, `blocked` or `dropped`. Session, resume commit and blocking reason are empty in the public copy. The phase gate table has phases 0 to 6. Every id has a brief in `lanes/`. A second test, `plan.prose`, fails on an em dash or an en dash in any file under `docs/plan/`, `spike-results/` included. A third, `plan.rulings`, fails when a tracked file outside `tools/test/` names a ruling that has no entry in `08-rulings.md`. |
| 20 | The folder of local working notes is never tracked. If the live tracker is missing, the session creates it there as a copy of the public file and claims the L00 row. |
| 21 | Spikes live outside the pnpm workspace with their own lock files. Lint, typecheck, tests and the licence check skip `spikes/`; the secret, leak and workflow checks cover it. |
| 22 | CI logs contain no owner data. No step prints the environment. |
| 23 | **Stubs of L35a.** `check-seams`, `check-parity` and the job `mac_client` print "nothing to check yet" and pass. Each fails as soon as `apps/mac-client/project.yml` exists, so the app cannot arrive with its checks still empty. |

## Files
```
package.json  pnpm-workspace.yaml  pnpm-lock.yaml  .node-version  tsconfig.base.json  eslint.config.js  .prettierrc.json
.gitignore  CONTRIBUTING.md
proto/ daemon/ cli/ evals/ tools/        each with package.json, tsconfig.json, src/, test/
tools/src/{licences,leaks,secrets,workflows,vulns,run-tests,fetch-tools,build}.ts
tools/check-seams.ts  tools/check-parity.ts   tools/hooks/pre-push
tools/{licence-exceptions,vuln-exceptions,leak-allow,pinned-tools}.json
tools/test/{secrets,leaks,hook,licences,workflows,deps,plan,build,parity}/
apps/mac/project.yml  apps/ios/project.yml  apps/shared/Packages/XinuProtocol/Package.swift   with Sources/ and Tests/
.github/actions/setup/action.yml   .github/workflows/{ci,mac,evals,live,testflight,release-mac}.yml
docs/plan/{dependencies,optimisation-log}.md
```
**Order of work.** (1) Claim the row as in rule 20. (2) Workspace, settings, empty packages, `pnpm check` green. (3) The
five checks and the hook, tests first; run `pnpm hooks:install`. (4) If `docs/plan/` is not in git yet, commit it by
itself once the leak check passes on it. (5) Xcode specs and the workflows. (6) Run the gate locally, scan the whole
outgoing history, and ask the owner to approve the push.

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `secrets.finds_planted_key` | integration | In a scratch repository, a fake key built at run time from parts fails the scan and is absent from the output |
| `secrets.finds_key_in_history` | integration | A key added then deleted in a later commit still fails |
| `leaks.rule_table` | unit | One hit and one near miss for every rule in "Behaviour" 8; an allow entry works only for its own rule and path |
| `leaks.output_has_no_match` | unit | A canary in the matched line never appears in stdout or stderr |
| `hook.blocks_push` | integration | ST-50 (a): a push to a local bare repository is stopped for each of canary key, ignored note, database, private word, private author address |
| `hook.missing_word_list` | integration | The push stops and says how to create the list |
| `ci.scan_fixture` | integration | ST-50 (b): the commands of the `history` job, run on a synthetic tree and history with the same five faults, fail without printing a value |
| `licences.table` | unit | Each allowed licence, refused, missing, expired exception, exception on a shipped package |
| `workflows.table` | unit | ST-51: one bad fixture for each clause of rules 10 to 14 is refused, among them a schedule in each workflow other than `evals.yml`, a third schedule in `evals.yml`, and a scheduled job that reads a secret; a nightly and a weekly schedule in `evals.yml` pass, and so do the real workflows |
| `workflows.guard_scripts` | integration | ST-51: the sentinel and token scripts against a stub server pass and fail as rule 15 says, and never print the value |
| `deps.policy` | integration | ST-52: an install script, a range version and a one-day-old version are each refused, against a local fixture registry; a pinned program with a wrong digest does not run |
| `plan.tracker` | unit | Rule 19 on the real files; a missing slice, an unknown status, a changed header and a filled session cell each fail on a fixture |
| `plan.prose`, `plan.build_folder_ignored` | integration | Each dash fails on a fixture, one in `spike-results/` too; `git check-ignore` accepts the live tracker, and nothing beside it is tracked |
| `build.kind_is_constant` | unit | Setting environment variables does not change `BUILD_KIND` in a bundled script |
| `parity.stub_guard` | unit | Rule 23: both stubs pass on the tree as it is and fail on a fixture tree with a Mac client spec |
| `daemon.smoke`, `cli.smoke` | integration | The bundled script answers `--version` and exits 0 |

Fixtures that look like secrets are assembled at run time, so the repository's own scan stays clean.

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `pnpm install --frozen-lockfile && pnpm check` on a clean clone | Local | exit 0, the areas `secrets`, `plan` and `parity` included |
| `pnpm hooks:install`, then `pnpm test:area hook` | Local | every blocked case blocked, the clean case pushes |
| `pnpm check:workflows` | Local | zero findings on the six workflows and the composite action |
| `pnpm check:secrets && pnpm check:leaks` before the first push | Local | exit 0 over the whole outgoing history |
| `gh pr checks`, after the owner approved the push | Pull request | `ci` and `mac` green, `guard` included |
| A draft that changes `apps/` | Pull request | no job on a Mac starts, `mac` is red and says why |
| A second push with an empty commit | Pull request | `ci` and `mac` green, the Xcode jobs skipped |
| `dependencies.md` | Local | lists every direct dependency and the full toolchain table |
| `gh workflow run` for each of the four stubs | Protected branch | `evals` and each `sentinel` job green. Needs the owner's environments, and is due before the Phase 1 gate |
| A pull request from a fork, after the merge | Pull request | its `guard` job green; due before the Phase 1 gate |

Every brief's gate uses these three labels, as `05-build-plan.md` section 1.2 defines them. Never plant a fake secret on
a pushed branch: public history is permanent. The proof is the scratch-repository test.

## Security requirements
| Id | How |
|---|---|
| SEC-133 | Release and upload workflows are stubs, already limited to their environments as in rule 13 |
| SEC-134 | `check:workflows` refuses any label outside the hosted list |
| SEC-135 | No forbidden trigger; secrets only where rule 13 allows; the `guard` job proves it on a fork |
| SEC-136 | Commit pins, read-only default permissions, no untrusted field in a script |
| SEC-137 | Exact versions, integrity hashes, install scripts off, 7-day wait |
| SEC-138 | `check:vulns` with dated exceptions. L08 adds the parts list to its release |
| SEC-139 | The pull request lists the settings the owner must turn on: required checks `ci` and `mac`, no force push, protected `mac-v*` tags, the three environments with approval, a hardware key or passkey |
| SEC-140 | The pre-push hook and `.gitignore`; the whole outgoing history is scanned before the first push of the plan |
| SEC-141 | Full-history secret scan and leak check in `ci.yml`, output without matches |
| SEC-142 | Leak rules for addresses, hosts and identifiers; synthetic fixtures; the no-reply author check |
| SEC-143 | `CONTRIBUTING.md` states the clean-room rule and asks for the origin of borrowed code |

## Audit notes
1. Commit a fake key to a scratch repository in five encodings and file types. Look for a miss and for a printed value.
2. Add a workflow with a tag-pinned action, a composite action and a reusable workflow. All three must be caught.
3. Look for a way a fork's pull request can change what `check:workflows` checks and still pass.
4. Confirm `BUILD_KIND` cannot be changed at run time. L02 relies on it to refuse software approval keys.
5. Read the CI log as an outsider and look for host paths, names, addresses and the sentinel.
6. Confirm every downloaded program is checked against a stored digest before it runs.
7. Delete one slice row, then misspell a status. `plan.tracker` must fail each time.

## Defaults for open points
| Point | Default |
|---|---|
| Node version | Newest 26.x LTS that is at least 7 days old |
| Test runner | Node's built-in runner with TypeScript type stripping; `fast-check` (MIT) for property tests |
| Lint and format | ESLint with type-aware rules, Prettier; `swift-format` from the Xcode toolchain |
| Bundler | esbuild (MIT). Its binary comes from the platform package, so no install script is needed |
| Secret scanner; Xcode project generator | gitleaks (MIT); XcodeGen (MIT); both in `pinned-tools.json` |
| Actions used | `actions/checkout`, `actions/setup-node`, `pnpm/action-setup`; no others here |
| Vulnerability source | `pnpm audit --prod --json` |
| Workspace package names | `@xinu/proto`, `@xinu/daemon`, `@xinu/cli`, `@xinu/evals`, `@xinu/tools`, all private |
| Bundle ids | placeholder `dev.example.xinubot.*`; the owner supplies the real ones in L08 |
| Sentinel value | The owner runs `openssl rand -hex 32` and `gh secret set XINU_SENTINEL --env <name>` for each environment |
| Published commits with a bad author address | Reported once to the owner, not rewritten; the author check covers outgoing commits |
