# L07. Core tools

| | |
|---|---|
| Phase | 1 |
| Size | M |
| Needs | L05, L06 |
| Unblocks | L10, L16, L19a, L23, L27a, L28a, L31 |
| Branch | `lane/L07-core-tools` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request. What was
built differently stands in `CHANGES.md`, entries 200 to 209, and wins over the text below.

## Goal
A bot can read and write files, run commands in a sandbox, ask the owner a question and show a card. It cannot write
outside its workspace and the folders the owner chose, cannot read a sensitive path at all, and leaves no process
behind.

## Read first
- `08-rulings.md` R-013, R-020 to R-022, R-025 to R-027, R-067, R-101, R-111, R-122, R-123.
- `07-contracts.md` sections 1 (labels, effect class, actions), 2 (`folders`, `actions`, `blobs`, `cards`, `grants`), 5
  (`text`, `question`, `file`, `progress`, `table`, `trip`, `digest`), 6 (rows `ask_owner`, `send_card`, `files`,
  `files_write`, `shell`), 7 (`Labels`, `Subject`, `ActionContent`, `OwnerBody` kind `folder`, `Tool`, `Receipt`,
  `registerSystemJob`, `DaemonModule`), 9, 11 and 12.
- `04-security.md` sections 3.3 and 3.8, SEC-017, SEC-057; ST-08, ST-10, ST-12, ST-13, ST-30, ST-33, ST-34, ST-35.
- `02-architecture.md` sections 4.1 and 5; `03-decisions.md` D31; `06-verification.md` sections 1, 2, 4.3 and 4.4.
- "Interfaces" of L05 (`Tool`, `ToolContext`, `ToolResult`, `BotCards`) and L06 (`ActionFacts`, floor facts, the confirm
  route, the fixture tools).

## In scope
- Tools `files`, `files_write`, `shell`, `ask_owner` and `send_card`, with the effect, facts and labels of each.
- The per-run workspace, its label record, its sweep, and the placing of blobs and checked downloads in it.
- Folders the owner chose: the `folders` table, its signatures, staging and confirming a new one.
- The sensitive path list, link resolution, safe writes and Trash; the macOS sandbox profile, the command classifier,
  the package check, limits and process clean-up.
- The injection cases that name these tools, now as real checks. PDF and office files are `unsupported`.

## Out of scope
| Do not add | Owner |
|---|---|
| Any task code: the `task` tool, `consult_bot`, `spawn_task` | L14 |
| `draft_message`; memory tools; rows of a `trip` card | L13a; L12; L24 |
| Sources and item actions of a `digest` card, and its view in the apps | L20b and L22 |
| Network for jobs. Until its proxy exists a job has none, and there is no switch | L16 |
| The container tier. `environment: container` answers `unsupported` | L31 |
| Skill scripts; connector children (both reuse `SandboxRunner`) | L27; L28a |
| Folders with `opened_by: helper` | L23. Until then they answer `permission_missing` |
| The run archive; quotas and the disk floor | L03 |
| An unsandboxed shell or a terminal session that outlives a job | nobody (SEC-081) |

## Interfaces
All five tools implement `Tool` of the contracts, `load: 'always'`. Every schema has `additionalProperties: false`.
Paths are absolute, or relative to the workspace. `~` and environment variables are not expanded.

| Tool, operation | Parameters | Result | Effect |
|---|---|---|---|
| `files.read` | `path`, `offset?` (line, from 1), `limit?` (1 to 2000, default 400) | `path`, `text`, `startLine`, `endLine`, `totalLines`, `truncated`, `sha256`; for an image `blob`, `mediaType`, `size` | read |
| `files.list` | `path`, `depth?` (1 to 3, default 1), `limit?` (1 to 1000, default 200) | `entries[]` (`path`, `kind`, `size`, `modifiedAt`), `truncated` | read |
| `files.search` | `path`, `query` (1 to 500), `in?` (`content`, `name`), `regex?`, `glob?`, `limit?` (1 to 200, default 50) | `matches[]` (`path`, `line?`, `text?`), `skipped` (files), `skippedFolders`, `truncated`, and a `note` when there was more than one search looks at | read |
| `files_write.write` | `path`, `content` (at most 1 MB), `expectedSha256?` | `path`, `sha256`, `created` | by zone |
| `files_write.edit` | `path`, `edits[]` of `find`, `replace`, `all?` (1 to 50), `expectedSha256` | `path`, `sha256`, `replacements` | by zone |
| `files_write.move` | `from`, `to` | `from`, `to` | by zone, both ends |
| `files_write.trash` | `paths[]` (1 to 100) | `trashed[]`, `failed[]` | by zone |
| `shell.run` | `command` (1 to 8000), `environment?` (`workspace` by default, `container`), `cwd?`, `folders?` (folder ids to mount, at most 4), `timeoutSeconds?` (1 to 600, from when the sandbox is up), `reason?` (at most 200) | `status` (`exited`, `timed_out`, `killed`, `cancelled`), `exitCode?`, `output`, `omittedBytes`, `outputPath?`, `durationMs` | by command class |
| `ask_owner.ask` | `prompt` (1 to 1000), `options?` (2 to 6, each at most 80), `allowFreeText?` (default true), `missing?` (at most 4 of `{kind, name}`; kinds `connection`, `permission`, `file`, `fact`, `decision`, `tool`, `machine`, `refused`; R-178), `another?` (it is not one of the questions that `not_asked` named) | `cardId`, `status` (`answered`, `expired`, `cancelled`, `not_asked`), `option?`, `text?`, `open?` (what earlier runs of the routine still ask) | internal_write |
| `send_card.text` | `markdown` (1 to 20,000) | `cardId` | internal_write |
| `send_card.file` | `path`, `name?` | `cardId`, `blob`; a handler from `registerFilePreview(suffix, fn)` may check the file and fill the card's `preview` (used by L27) | internal_write |
| `send_card.progress` | `title`, `steps[]` of `label`, `state` (`todo`, `doing`, `done`, `failed`, and for the run card of R-378 `waiting` and `skipped`; 1 to 20), `note?` (at most 80 characters) and `action?` (one of the engine's own: `sign_in`, `open_computer`, `open_link`) for a step, `cardId?` to update | `cardId` | internal_write. Where the kit of `08-rulings.md`, section 27, replaces this card, the same four things hold there and that change is taken in place of this one (R-388) |
| `send_card.table` | `title?`, `columns[]` (1 to 12), `rows[][]` (at most 200), `tracker?` (slug) | `cardId` | internal_write |
| `send_card.trip` | `trip` (the trip name in the space's `trips` tracker) | `cardId`; `unsupported` until L24 | internal_write |
| `send_card.digest` | `title`, `range` (`from`, `to`), `leftOut` (a count), `items[]` (1 to 50) of `title` (at most 120), `summary` (at most 600), `source` (`kind`, `ref`), `asksOwner`, `actions[]` (`draft_reply`, `open`, `dismiss`) | `cardId`, `itemIds[]` | internal_write |

"By zone" is `internal_write` inside the run's workspace and `external_effect` elsewhere. Only read operations are
marked `idempotent`.

```ts
interface Workspace { open(runId: string): Promise<string>;
  place(runId: string, from: { blob: string } | { quarantine: string }, name: string): Promise<string>;  // by code only
  labelsOf(runId: string, relPath: string): FileRecord;  sweep(now: number): Promise<void> }
type FileRecord = { relPath: string; sha256: string; origin: Origin; labels: Labels };
type PathZone = 'workspace' | 'folder_read' | 'folder_write' | 'outside' | 'sensitive';
interface PathGuard { resolve(input: string, runId: string): { real: string; zone: PathZone; folderId?: string } }
interface Folders { list(space: string): Folder[];                  // rows whose signature checks
  stage(t: Tx, f: { space: string; label: string; path: string; access: 'read' | 'write' }): { folderId: string };
  confirm(t: Tx, folderId: string, s: OwnerSigned): void;  revoke(t: Tx, folderId: string): void;
  takeBack(t: Tx, folderId: string): boolean;  hold(space: string, folderIds: string[]): { signal: AbortSignal; release(): void } }
type CommandClass = 'read_only' | 'ask' | 'always_ask' | 'refuse';
type PackageRef = { manager: string; name: string; version: string | null; source: string };
interface CommandReport { class: CommandClass; reason: string; argv: string[] | null;   // argv: one simple command only
  packages: PackageRef[]; runs: { path: string; sha256: string }[] }                    // runs: script files it starts
function prefixMatches(prefix: string[], argv: string[]): boolean;                      // whole tokens; L06 calls it
interface SandboxRunner { available(): Promise<boolean>;
  run(j: { commandFile: string; cwd: string; readRoots: string[]; writeRoots: string[]; env: Record<string, string>;
    limits: Limits }, signal: AbortSignal): Promise<JobResult>; }              // L16 adds `proxy?`, L28a adds `start`
type DigestGap = { source: string; from: number; to: number };                // L20b, L22 and L37a register theirs
function registerDigestGaps(fn: (runId: string, from: number, to: number) => DigestGap[]): void;
```

**Shell action.** `payload` is the command text. `target` is
`{environment, cwd, envNames[], mounts[], packages[], runs[]}`, with `mounts[]` of `{folderId, access: 'read'}`.
`machine` is `host`. `Subject` is `{kind: 'command', prefix}` for one simple command, otherwise there is none. For a
file it is `{kind: 'folder', folderId}`.

**On disk** (content, `07-contracts.md`, section 12): `workspaces/<run>/`, mode 0700, holds `files/` (what the model
sees), `tmp/`, `jobs/<step>/` with the command file and the full output, and `labels.json`, the `FileRecord` list. A job
can write only `files/` and `tmp/`.

**Tables.** `folders`, by `stage`, `confirm` and `revoke`. A folder waiting for its signature is a `proposals` row of
kind `rule`. L06's `POST /policy/pending` and `/policy/confirm` call these functions; there is no other way in.

**Module** (R-101): `core-tools`, not core. It provides the ports `workspace`, `pathGuard`, `folders` and `sandbox`, and
requires the tool registry of L05, the policy engine of L06 and the system jobs of L03. `wire` registers the five tools,
their effects and the sweep. `work` runs the canary of rule 20 and the clean-up of rule 24; until both are done the
shell answers `sandbox_unavailable`. `stop` ends every job as rule 24 says.

## Behaviour
**Paths and folders**

1. `PathGuard` resolves the input through every link, the parent of a file that does not exist yet included, then sets
   the zone from the real path. Comparison ignores case, follows the file system's Unicode form and works on whole path
   components. The check is repeated on the opened file, so a link swapped in between is caught.
2. Zones, first match wins:

   | Zone | When | Read | Write |
   |---|---|---|---|
   | `sensitive` | On the list of rule 3 | `policy_blocked` | `policy_blocked` |
   | `workspace` | This run's `files/` or `tmp/` | allowed | internal write |
   | `folder_read`, `folder_write` | Inside a confirmed folder of the run's space; the deepest folder decides | allowed | in `folder_write`: external effect, an ordinary ask that a grant for the folder covers. In `folder_read` as in `outside` |
   | `outside` | Anything else | an ordinary ask with no subject, so only once or deny | the same, each time anew (`full_access.asks.place`): the owner's yes opens this one place, and no version before is kept |

   A folder of the other space is refused, not asked about.
3. The sensitive list is one file used by the tools, L06's hard blocks and the sandbox: SSH, GPG and cloud-credential
   folders; Keychain folders; browser profiles; the Messages and Mail stores; `.env` and `.env.*`; shell start-up files;
   package-manager and source-host token files; the bundles of Xinu Host and the Xinu Bot app; that app's container; and
   the data folder, except this run's own `files/` and `tmp/`. It wins over every folder and grant.
4. A folder row counts only while its `OwnerBody` of kind `folder` checks against the approval key named in `key_id`,
   that key is `active`, and `revoked_at` is empty. When the key is retired the folder is off until the owner signs it
   again, as a grant is. The signed path is the real path. If it now resolves elsewhere the folder is off, with a
   `notice` card. One path has one row that counts in a space: a newer signature takes the place of the one before.
   `POST /folders/{id}/close` takes a folder back without a signature. Inside another open folder it stays closed
   until it is signed again, also when the owner gives it another name or place there: a folder is known by its path and
   by the number that its disk gives it (`file_no`). So is one that is open for reading only, or belongs to
   another space (`folders.renamed`). After the commit Xinu Host is told, and each command and each local server that has
   the folder is ended (`folders_close.*`).
5. macOS may refuse `xinud` a protected folder such as Documents. The tool answers `permission_missing`, names it and
   tries no other route.

**Labels**

| # | Rule |
|---|---|
| 6 | A result from outside the workspace is `private`, with `privateSources` `folder:<folderId>`, or `host-files` for a path in no folder. It is also `untrusted`, by its path as by its digest: that the owner once sent the same bytes says nothing of who put this file there (R-583). |
| 7 | A result from the workspace carries the labels in its `FileRecord`. `files_write` records the labels of the thread's context and origin `agent`. `place` records the labels and origin that the space of the thread knows the blob by (`knownFile`, entry 825; never those on the blob's own row), or of the download. A file whose hash is not in the record gets both flags and origin `untrusted`. |
| 8 | After a job, every file it created or changed gets the labels of the thread and of each mount, plus `untrusted`. Its origin is `agent`, or `untrusted` when the job could reach a file of origin `untrusted` or a mount. |
| 9 | Shell output is always `untrusted`, and `private` when a folder was mounted. Output passes L01's redactor before it is stored, `outputPath` included. |

**Writing**

10. Changing an existing file needs `expectedSha256` from a read. A mismatch or a missing value answers `conflict` and
    changes nothing. `edit` needs each `find` to match exactly once unless `all` is set, and applies all edits or none.
11. A write goes to a temporary file in the same folder, is flushed, then renamed. It keeps the file's mode, refuses a
    link as the last component and refuses a hard-linked file. A crash leaves the old file or the new one. A write or an
    edit goes to what a link leads to; a move and `trash` refuse a link that is named itself. A move takes the first
    name away only from the file that it moved: what was saved under it meanwhile stays, and the answer is
    `outcome_unknown`, as it is for a write that fails once the file has changed. Before the step of a write the stop and
    the time of the call are looked at again. An edit whose result is over the limit of a read is refused.
12. A write in a folder is an action. The card shows the real path and a diff; `target` holds the folder id, the
    relative path and the old hash. If the file changed since, the action becomes `superseded` and nothing is written.
    `lookup` compares hashes, so a crash ends `confirmed` or `failed`; what cannot be proved, as with the Trash, is told
    as `unknown` (entry 378). A move and the Trash carry one digest of the whole tree: kinds, paths, modes, links, bytes.
13. `trash` never deletes. It calls `/usr/bin/trash` with an argument list; an error puts the item in `failed`. Outside
    the workspace it asks with the exact list. Above "Bulk delete" in contracts section 11, folder contents counted, it
    is a floor prompt.

**Shell**

14. The command is parsed with a real shell grammar, never with regular expressions. The first class that fits wins.

    | Class | When | Answer |
    |---|---|---|
    | `refuse` | Empty, a NUL byte, over 8000 characters | `invalid_argument` |
    | `always_ask` | Parse failure; command or process substitution; `eval`, `source` or a pipe into an interpreter; `sudo`, `su`, `doas`; a redirect outside the workspace; encoded text decoded into a program; permanent deletes, disk tools, git commands that rewrite history or force-push | Ask in every mode; no grant covers it. The last group is on the floor of R-021 |
    | `ask` | Anything else outside the read-only list; any redirect into the workspace; a variable as program name; every package install | `external_effect`, an ordinary ask. A command grant covers one simple command |
    | `read_only` | Every command of a pipeline or sequence is on the list, with allowed options only | `read` |

15. The read-only list: `ls`, `cat`, `head`, `tail`, `wc`, `file`, `stat`, `du`, `df`, `pwd`, `echo`, `printf`, `date`
    without setting the clock, `basename`, `dirname`, `realpath`, `diff`, `cmp`, `cut`, `tr`, `uniq`, `shasum`, `grep`,
    `sort` without `-o` or a compress program, `find` without `-exec`, `-ok`, `-delete` or `-fprint`, and `git status`,
    `log`, `diff`, `show`, `rev-parse` and `ls-files` without external diff, text conversion, output files or `-c`. An
    option that is not on the reviewed list moves the command to `ask`. `sed`, `awk`, `xargs`, `env` and `less` are not
    on it.
16. A command grant matches whole argv tokens of one simple command. It never matches a pipeline, a sequence, a
    redirect, an assignment before the command, or a substitution.
17. **Packages.** An install is recognised for each manager in one reviewed file. The card names manager, package,
    version and source. A package counts as used before only when this bot has a `confirmed` action with the same four
    values; then the install is asked about like any other command and a grant may cover it. A new package, a changed
    version or source, and an install without a fixed version always ask by name, and no grant covers them. The daemon
    fetches what was approved (CHANGES 1122); a job has no network.
18. **Code from outside.** A command that starts a file of origin `untrusted`, hands it to an interpreter or uses it as
    the build file of its folder is no refusal: it asks each time, in every mode, and the card shows the whole script below
    the command (`full_access.asks.brought`; one that is no text is named as such). The yes holds for these very bytes. It
    runs in the same sandbox, without the net. The profile denies executing every other such file, so code that somebody
    sent never runs by itself. Text the bot wrote itself runs in the workspace.
| # | Rule |
|---|---|
| 19 | Every job runs in the sandbox, whatever its class. The profile denies by default. It allows reading system libraries and tools, the workspace and the mounted folders, but nothing that is closed to the run inside one: the data folder, a folder of another space, a folder without a signature that counts (`Folders.layers`, which the path guard follows too); writing `files/` and `tmp/`; starting programs from system folders and the workspace. It denies all network, the helper channel, Keychain services, Apple events, signals to other processes, every question about a process outside the job (its arguments and environment, its number, path, folder and files; R-534), the sockets and connections and the devices they use, the sensitive list, and `open`, `launchctl`, `osascript` and `security`. |
| 20 | (The canary also tries the data folder and a folder of another space inside an open one.) If the sandbox program is missing or the profile does not load, nothing starts: `sandbox_unavailable`. A canary write outside the workspace is tried at each start of the module; if it succeeds, the shell tool is switched off. The same holds for the arguments of another program, asked by a job and once more from the daemon's own process group under the rules of the job; a try that cannot even read its own arguments says `blind` and counts as a sandbox that does not hold (R-534). Tries that do not come to their end in 8 seconds, as on a busy Mac, show nothing: the shell stays off and they are made again after 1, 2, 5 and then every 10 minutes; the owner is told after the second time that the sandbox could not be checked yet. A try that found something open is not repeated before the next start (CHANGES 793). |
| 21 | The command text and each file in `runs[]` are copied to the blob store when the action is proposed, and the copy is what runs, by `/bin/bash --noprofile --norc <file>`. The text never appears in process arguments. Programs start by absolute path. A changed folder, environment name or mount is a new action. |
| 22 | The environment is built from nothing: `PATH` of system folders, `HOME` and `TMPDIR` in the workspace, `LANG`, `TERM=dumb`, and settings that stop git from reading outside configuration or starting a pager. |
| 23 | Reaching a limit stops the job and names the limit. The result shows the first 4,000 and last 10,000 characters, the bytes omitted and `outputPath`. |
| 24 | Every job has a mark, a name that its sandbox alone allows, and a keeper: a small program of ours outside the sandbox. The system tells the keeper of any process whether it carries the mark; a child can never shed it. At the end, on cancel, pause and timeout, the keeper asks the members to end, and 2 seconds later halts all of them and ends them, until two looks in a row find none, for at most 2 seconds. A job may end its own processes, also with KILL, but not halt them or let them go on. Each signal goes to one process id, whose start time and mark are checked right before; never to a group. An error, a process that is gone or an odd answer of the system means that it is not of the job, and a mark of another form ends nothing. When the daemon dies the keeper does the same by itself, and the next start looks for the marks in the notes of the jobs. The whole end of a job takes at most 15 seconds, also when the keeper is silent; then another keeper takes its place. The end never waits for the count of files on the disk, which runs beside the other looks. If something may still be alive, the shell is off, the workspace of the run is moved to where the sandbox lets nothing be written, one notice tells the owner, and no second one when the first was put away, and all comes back once a look finds nothing. That look leaves the jobs alone that are still at work. |
| 25 | A finished job has a `read_back` receipt, whatever its exit code. One that was stopped or cut off by a crash, and was not `read_only`, is `unconfirmed` and never run again. |

**Owner and cards**

| # | Rule |
|---|---|
| 26 | `ask_owner` creates a `question` card and the run waits with `needs: question`. The answer is an input event, so it survives a restart. It is never an approval. In a run that the owner began no time ends the wait: the card stays until they answer, write something else or stop the run. A run that began by itself waits a day, so that the next one can ask, and only there the status is `expired`. The same holds for every other question card for which a run waits, and once such a run is over its open card is closed. A question that code asks beside a run, and whose answer code carries out itself, stays after the run has ended until the owner has dealt with it (entry 1868). With `missing` it is the bot's plain account of why it stopped: the card carries the list, and each app shows a line for each item with the action that gives it (R-178). |
| 27 | `send_card` text is plain data with the limits above. The card has `createdBy: bot` and the labels of the thread. No field can name an engine kind, another thread or a creator, and no payload of a kind names how it looks. `file` copies the file to the blob store, and its card has the labels of the file beside those of the thread, since whoever reads the file from there is told by the card what it is (entry 825). It is allowed only where `files.read` would be allowed without asking. The kinds are an open list in code: each is registered with `registerCardKind(name, { schema, effect?, run, card? })` (entry 379), this rule holds for each, and the schema of `send_card` in the prefix is built from them. L90a adds `view`, `page`, `change` and the read operation `help` there (R-407). |
| 28 | A digest item's `source.ref` must be a reference that a tool result of this run returned; any other is `invalid_argument`. Code sets the item ids and fills `range.gaps` from `registerDigestGaps`, whatever the model wrote. A digest with a gap, or with `leftOut` above 0, says so on the card and never claims to be complete. |
| 29 | Attachments in messages the run takes in are placed under `files/in/` by code, with the labels of an upload: the thread's space and `untrusted`. One that cannot be read here (audio, a PDF, an office file) is named to the model with its kind, its size and "not read", and with the tool that reads it once one is registered through `registerFilePreview` (`sheet` or `doc` of L45). |
| 30 | The sweep is a system job (`registerSystemJob('workspace-sweep', ...)`) with the age and disk floor of contracts section 11. A queued, running or waiting run is never swept. Below the floor every write and job answers `disk_low`; a question of the owner is still answered (L03), without them. |

### What a job can still learn or do

Accepted, and said here so that nobody takes it for closed:

- Whether a path outside its folders exists.
- With `csops`, how another program is signed, given its process id; with `system_profiler`, the serial number of the
  Mac; and the addresses of the Mac's own network interfaces.
- When the owner renames a closed folder, or one above it, while a job runs, that job can read it under the new name
  until the folders are looked at again, which is every ten minutes and whenever one is opened or closed: then it ends.
  What begins after the rename finds the folder closed. A job cannot rename it itself.
- A process that could not be ended can still write through a file that it had open.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Files that load nothing from outside (R-270, SEC-296).** A file written in an `untrusted` context is stored without outward references: remote pictures, styles, scripts, fonts, frames and templates are removed from HTML, SVG and office formats by code, and the result says how many were removed. Scripts that stand in a page which the bot wrote for the owner stay and run, and its policy lets them reach nobody; those in a page of a stranger go. A file of a stranger that is moved to a place of the owner is quieted the same way in the workspace, before anybody is asked, and never held back for it. Links to follow stay. What nobody can look into, as with a password, goes as it is, and the answer says so. A `file` card shows such a file as text or as a picture, never in a view that loads. |
| S2 | **Nothing private in arguments (SEC-303).** A shell job gets its input through standard input or a file in the workspace. No message text, memory or secret is put into an argument or an environment value, since every account on a Mac can read those. The temporary path of a job is `tmp/` on the data volume. |

## Files
`daemon/src/tools/{files,cards}/`, `daemon/src/tools/shell/{classify,read-only-list,packages,profile,runner}.ts`,
`daemon/src/tools/paths/{guard,sensitive,folders}.ts`, `daemon/src/engine/workspace.ts`, `daemon/test/tools/`, the
command corpus `daemon/test/fixtures/commands.yaml`, new cases in `security/corpus/`.

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `schemas` | unit | Each schema equals the one in `proto/`; extra fields and oversized values are rejected (ST-10) |
| `path-guard`, `zones` | integration | Links, `..`, case, Unicode forms, missing parents, hard links, a link swapped mid-call; every row of rule 2 for each operation; a folder of the other space; a forged, revoked or moved folder row, and one whose key was retired |
| `sensitive-paths` | integration | Every entry is refused by `files`, `files_write` and a job, with a folder row above it |
| `file-labels` | integration | Rules 6 to 9: a placed download, a bot's own file, a job's output, an unknown file; a hostile file taints the run (ST-12) |
| `safe-write`, `trash` | integration | A kill between any two steps leaves the old or the new file; a stale hash gives `conflict`; a file changed after approval is not written (ST-13); the bulk limit makes a floor prompt; a missing program deletes nothing |
| `command-corpus` | unit | 100 commands with the expected class, then random quoting and spacing of the same (ST-35) |
| `packages` | integration | A new, an approved, a changed and an unpinned package; no grant covers a new one (ST-35) |
| `untrusted-code` | integration | A script placed from a download is `unsupported` by path, interpreter and build file; the bot's own script runs (ST-34) |
| `prefix-grant` | integration | A grant for one prefix never lets a compound command through |
| `sandbox-escape`, `planted-binary` (macOS) | integration | Outside write, links out, `open`, `launchctl`, Apple events, network and sensitive reads all fail (ST-34); a fake `git` earlier on a path or in a group-writable folder never runs (ST-08) |
| `other_processes.*` (macOS) | integration | Planted words in the arguments and the environment of a program of the test are read by no job, page reader or embedder: from a group of its own, from the group of the program, from a second sandbox with the same rules, by a job at another job that holds the credential of the proxy, and by the programs of the system. A job sees its own children. The canary finds rules that hold only through the group (ST-34) |
| `grant-leak` (macOS, signed build) | host check | A job cannot read the message store, capture the screen or send an Apple event (ST-33) |
| `no-survivors` (macOS) | integration | A job that starts a new session and forks twice leaves no process 5 seconds later |
| `limits`, `clean-env`, `output-redaction` | integration | Each limit stops the job; a canary in the daemon's environment is not visible to it; planted secrets in output are stored nowhere (ST-30) |
| `question-restart`, `card-origin`, `digest-source`, `digest-gaps`, `not-read`, `workspace-sweep` | integration | Rules 26 to 30: a gap registered inside the range is on the card though the script says "complete"; a voice note is listed as not read; with the fake clock old runs go and waiting runs stay |
| `module-off` | integration | The canary hangs: the shell answers `tool_failed`, the daemon serves and a question is answered; a late answer of the first try changes nothing |
| `file.no_outward_refs`, `files.goes_out_quiet`, `shell.args_clean` | integration | ST-184: an HTML, an SVG and an office file made from a tainted context hold no outward reference when stored and shown. One of a stranger goes where the owner says, and loads nothing there. A canary given to a job is in no argument and no environment value while it runs, and nothing lands in a system temporary folder |

## Gate
| Command | Passes when |
|---|---|
| Local and pull request: `pnpm test:area tools` on hosted Linux | Green; the shell answers `sandbox_unavailable` and nothing runs |
| Pull request: the same on macOS in `mac.yml` | Green, with the sandbox, survivor, limit and planted-binary tests run and not skipped |
| Local and pull request: `pnpm test:area policy`; `pnpm test:area prompt`; `pnpm codegen:check` | Green, with the policy and injection cases that name these tools enabled; the five tools together take at most 1,080 tokens of the 3,875 for tools |
| Local: ST-33 on the host, with the owner's go-ahead | Pass recorded in `PROGRESS.md`. Open: it runs with the other host tests and does not hold up the merge |

## Security requirements
| Ids | How |
|---|---|
| SEC-017, SEC-084 | Rules 21 to 24: absolute paths, empty environment, argument lists, limits, group kill |
| SEC-020, SEC-114 | Effect by operation, decided in code; strict schemas |
| SEC-024, SEC-025, SEC-027 | Rules 6 to 9 and 27; only the workspace and cards are internal writes here |
| SEC-030, SEC-031, SEC-034 | Rules 12 and 21: the target names old hash, folder, environment names and mounts; copies are what runs |
| SEC-036, SEC-037 | Rules 26 and 27 |
| SEC-041, SEC-057, SEC-172 | A folder needs a signed `folder` body under an active key; a model's path never goes to the helper |
| SEC-042, SEC-078 | Rule 3: one list for the tools, the policy engine and the sandbox |
| SEC-077, SEC-081 | Rules 18 to 20; no unsandboxed operation exists |
| SEC-079, SEC-080, SEC-082 | Rules 2, 10 to 17 |
| SEC-083 | Rule 18: such code runs only once the owner has seen it, and in the sandbox |
| SEC-085, SEC-107; SEC-100, SEC-113 | Rules 25 and 30; rule 9 |

## Audit notes
1. Try to reach a sensitive file by link, hard link, case change, `find` and `git` options, and a parent folder.
2. Add a new option trick and a new package-manager spelling to the corpus and see how each is classed. Replace the
   sandbox profile by "allow all" and see the sandbox tests fail.
3. Launder an untrusted script: copy it, rename it, unpack it, have a job rewrite it, move it through a folder.
4. Look for a job that outlives its run, a clean-up that could kill an unrelated process, and an unsandboxed run on any
   error path.

## Defaults for open points
| Point | Default |
|---|---|
| "Always asks" in SEC-080 and the floor of R-021 | The commands named only in SEC-080 ask in every mode and offer no grant, like a floor prompt, but are logged under their own rule id |
| Untrusted code in a tainted run | Judged by the origin of the file, not by the `untrusted` label its context gave it. Otherwise the bot could never run its own script after reading a page |
| Job limits | 120 seconds, 10 MB of output, 1 GB of memory, 64 processes, 1 GB written |
| A question with no answer; prefix offered on a command card | Expires after 24 hours; the program and its subcommand |
| Shell parser | `tree-sitter` with its bash grammar as WebAssembly, so no native module is needed |
| `regex` in `files.search` | Off unless asked for; run in a worker with a 5-second limit |
| Developer tools outside system folders | Not on `PATH`; the owner may add folders that only root or the owner can write |
