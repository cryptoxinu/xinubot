# L34. Backup, restore and the revocation ledger

| | |
|---|---|
| Phase | 2 |
| Size | L |
| Needs | L03, L08, L11, L12 |
| Unblocks | L20a's first real account; L33's drill, rollback and backup before an update |
| Branch | `lane/L34-backup-and-restore` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by R-315

The vault's envelopes are rows and blobs like the rest and are in every set; they hold no value that the set's key
alone opens. When the recovery key is made, Xinu Host also derives a second key pair from it under the label
`vault-recovery-v1` and keeps the public half as `vault.recovery_pub`; the private half exists only while the key is
typed from paper. Lane L81b adds the vault's steps to a restore and one made-up item to the drill of rule 29. This
lane changes no format for it.

## Goal

Every night an encrypted, checked backup set leaves the data folder, and no real account is connected before a set has
been read back and tested. A restore can always finish. It never brings back what the owner purged, hid or revoked,
never sends anything by itself, leaves the system paused until the owner has read what changed, and then helps to put
sign-ins, grants and automations back on one sheet.

## Read first

Only these. Do not load the rest of the plan.
- `08-rulings.md` R-005, R-010 to R-017, R-042 to R-044, R-070, R-084 to R-086, R-095 to R-098, R-100, R-101, R-111 to
  R-113, R-118, R-120, R-122; `02-architecture.md` 4.1, 4.3, 7.5, 15; `06-verification.md` 1, 2, 4.10, 6;
  `04-security.md` SEC-005, SEC-100, SEC-101, SEC-115 to SEC-117, SEC-122 to SEC-126, SEC-147, SEC-150, SEC-158,
  SEC-159, SEC-172, SEC-173, ST-41, ST-45, ST-48, ST-70, ST-80, ST-81, risk 16
- `07-contracts.md` section 2 (`meta`, `devices`, `approval_keys`, `client_ops`, `owner_state`, `policy_items`, `cards`,
  `drafts`, `blobs`, `runs`, `leases`, `actions`, `approvals`, `grants`, `audit_log`, `reservations`, `automations`,
  `occurrences`, `system_jobs`, `accounts`, `telegram_messages`, `cursors`, `cache`, "After a restore", "Content
  marks"); section 4 (`/pair/complete`, `/devices/enrol`, `/sync/ledger`, `/snapshot`, `/resume`, `/setup`, `/health`,
  `/policy/confirm`, `/automations/enable`); sections 5 (`notice`, `grant_renewal`), 7, 8, 9, 11 and 12
- "Interfaces" of L01 (`Store`, `BlobStore`, `bumpEpoch`, its rules 8, 9, 24 to 27), L02 (`LedgerPort`,
  `DeviceService`, `rePair`), L03 (`epochChanged`, `ActionPurge`, faults), L06 (`AuditLog`, `Grants`), L08
  (`secret_get`, `local_auth`, `Dates`), L09 (`Surface`, `Pairing`, `SetupRows`, `ledger`), L11 (`HomeRepo`), L12 (the
  ledger seam, its rules 25 and 26); L19 (`Holds`); L35 rule 7, L36 rules 4, 25 and 29, L37 rules 19 and 21

## In scope

- The backup run, the `Destination` interface with its folder implementation, retention, checks, health and cards.
- The recovery key, made and checked in Xinu Host; the working key in the Keychain; the helper's `backup` namespace.
- `ledger/revocations.jsonl` behind L12's `RevocationLedger` and L02's `LedgerPort`; its destination copy; replay.
- Restore in steps 3, 6 and 8 of the start, with its journal and report; Xinu Host's two windows; the CLI commands.
- The surfaces `re-pair` and `put-back` for both chat apps on L09a's framework.
- The weekly light test, the owner's drill with its dates, and the answer whether a real account may be connected.
- The first drill on a clean account; the loss checklist and `daemon.loss_list`.

## Out of scope

| Do not add | Owner |
|---|---|
| A remote destination client, incremental database backup, a second format, key escrow, sealing old sets again | nobody at launch |
| The update snapshot and rollback, the drill repeated on the finished product, the "Print" window and loss walk-through | L33, with this code |
| What a purge or forget removes and its screen; a client's outbox, `held` state and audit head check | L12; L09a |
| Backing up `extensions/`, browser profiles or machine images | nobody; L28b disables an extension after a restore and offers it again |

## Interfaces

```
<destination>/                                names show times and digests only; every .age file is sealed (see Keys)
  format.json   { v: 1, fingerprint }         plain; holds nothing secret
  claim.age     { installId, epoch, at, twin?, ledger?, lacks? }   the one install that may write here; `twin`: rule 34;
                                              `ledger`: the last line that `ledger.age` had, `lacks`: that it may lack
                                              lines which only the owner's devices know, both rule 23
  ledger.age    the whole ledger and the public identity key of every install that wrote it; replaced after every change
  sets/<UTC yyyymmddThhmmssZ>-e<epoch>-s<head seq>/   db.age, home.age, manifest.age (written last), kept.age (optional)
  blobs/<SHA-256 of the sealed file>.age              shared by all sets
<data folder>/                                0700 and 0600; `content` (contracts section 12), .json files `metadata`
  backup/{staging,outbox,inbox}/              emptied after every run and at every start
  backup-index.json                           names of the blobs at the destination, when each was read last, which do not
                                              open and which perhaps no manifest names; rebuilt from the manifests
  restore/staging/, restore/journal.json, restore/report.json
  restore/aside.json, restore/aside/<UTC time>[-restored]/     what a restore found here, or what one that was given up
                                              had put in place; Xinu Host alone writes them, rule 22
                journal: { v, kind: 'restore' | 'rollback', set, minEpoch, startedAt, step, error?, without? }
                restore/staging/lost.json: what a restore cannot bring back, in the words of rule 23; `content`
```

**Keys.** The recovery key `M` is 32 random bytes made by Xinu Host, written as 52 Crockford base32 characters plus 4
check characters in 14 groups of four. HKDF-SHA-256 gives `ageIdentity` (info `xinu-backup/age/v1`, an X25519 secret)
and `macKey` (info `xinu-backup/mac/v1`); `fingerprint` is the first 16 hex characters of the SHA-256 of the age
recipient. Two more pairs follow from `M`: the vault's (R-315) and, under `xinu-export/recovery/v1`, the second lock of an export
(R-532). The helper keeps `{ ageIdentity, macKey, fingerprint, vaultPoint, exportPub }` as the Keychain item `backup.key`, a new name on the
`secret_get` list; of the last two it has the public halves alone. It writes the item and `vault.recovery_pub` both or neither. `M` is never stored. The
private half under `vault-recovery-v1` goes from `RecoveryKey.vaultKey()` to `VaultOpening`, a port of the window that L81b
fills with the helper: once when a restore begins, before the daemon starts, and once in a drill, so nobody types the
paper twice. On the Mac that has the key a restore asks for no paper, so nothing goes there. **Sealed** means an age file for that one recipient. The plain text of
`manifest.age`, `claim.age`, `kept.age` and `ledger.age` ends with an HMAC-SHA-256 under `macKey` over what precedes
it. Vectors: `proto/vectors/backup-v1.json`, in both languages. `ProofBody`, `Proof` and `ClientEntry` are contracts 7.

```ts
type TrustEntry = { v: 1; at: number } & (                                   // the rest of L12's LedgerEntry
    { kind: 'device'; deviceId: string; keyIds: string[] }
  | { kind: 'key'; keyId: string; deviceId: string; why: 'dropped' | 'replaced' }
  | { kind: 'host_approval'; id: string }                                    // item id: approval at the host is off
  | { kind: 'stopped'; thing: string; id: string });                         // the owner may sign it on again
type LedgerLine = { n: number; prev: string; proof?: Proof } & LedgerEntry;  // prev: hash of the line before
interface RevocationLedger {               // L12's port, widened here. L02's LedgerPort is implemented as it stands
  append(e: LedgerEntry): Promise<void>;   // resolves when the line is synced and a running backup is stopped and wiped
  lines(): LedgerLine[];  proof(id: string): Proof;        // a proof is made at append with L02's signProof
  reconcile(): Promise<{ applied: number; remaining: string[]; unresolved: string[] }>;              // rule 20
  copyOut(): Promise<'copied' | 'pending'> }
interface Destination {                    // names are relative and checked against the layout above
  stat(): Promise<{ present: boolean; freeBytes: number | null; sameVolumeAsData: boolean }>;
  list(prefix: string): Promise<{ name: string; size: number }[]>;  remove(name: string): Promise<void>;
  put(name: string, fromOutbox: string): Promise<Stored>;  get(name: string, toInbox: string): Promise<Stored> }
type Stored = { sha256: string; size: number };  type Check = { name: string; ok: boolean; detail?: string };
interface BackupManifest { v: 1; set: string; at: number; reason: 'nightly' | 'owner' | 'pre_update' | 'pre_prune';
  installId: string; epoch: number; headSeq: number; schemaVersion: number; appVersion: string; homeCommit: string;
  auditHead: { n: number; hash: string }; identityPub: string; ledgerN: number;     // ledger lines at the snapshot
  purges: string[];                                          // the purges that this set knows, by id: numbers can change
  lost?: { plain: string; size: number }[];                  // files that were damaged on the Mac already (rule 5)
  files: { name: 'db.age' | 'home.age'; sha256: string; plainSha256: string; size: number }[];
  blobs: { plain: string; stored: string; size: number }[] }
interface BackupService { run(reason: BackupManifest['reason']): Promise<{ set: string; bytes: number; ms: number }>;
  verify(set?: string): Promise<Check[]>;  keep(set: string, keep: boolean): Promise<void>;
  olderSets(): { count: number; deleteBy: number | null; waitsForNewSet: boolean };   // for L12's purge screen
  mayConnect(): 'restore_not_proven' | 'drill_overdue' | null;                        // rule 40, for L20a's guard
  status(): { state: string; lastGoodAt?: number; lastTestAt?: number; lastDrillAt?: number; drillDueAt?: number;
    sets: { name: string; at: number; kept: boolean; stale: boolean; damaged?: number }[];
    reason?: string; testReason?: string;                  // one sentence each: why the last run or test failed, what to do
    filesLost?: number; filesToPutBack?: number } }                    // damaged on this Mac, with no good copy; with one that could not be put back: rule 5
function placeRestore(helper: Helper, dataDir: string): Promise<void>;       // step 3; at once when there is no journal
interface RestoreService { test(mode: 'light' | 'drill', set?: string): Promise<RestoreReport> }
interface RestoreReport { kind: 'restore' | 'rollback'; set: string; setAt: number; epoch: number; installId: string;
  checks: Check[]; ledgerCopy: 'ok' | 'missing'; replayed: number; remaining: string[]; unresolved: string[];
  devicesRevoked: number; olderThanPurges: number; expired: number; unconfirmed: string[]; draftsExpired: number;
  grantsSuspended: string[]; automationsHeld: number; accountsToSignIn: string[]; lost: string[]; lostBefore: string[];
  newer?: string }                                          // the version that made the set, when it is newer
type LossItem = { step: number; kind: string; name: string; where: string };   // a name, where to end it, never a value
interface LossList { source(fn: () => LossItem[]): void; list(): LossItem[] }
```

**Modules** (R-101), in this order in `modules.ts`. `restore`, core, right after `store`: its `reconcile` runs the
restore transaction; it requires the ports of L03 and L06 and, where it exists, L19a's `Holds`. `ledger`, core, after
L06 and before L12's `purge`: it provides `revocationLedger` and L02's `LedgerPort`, requires `purger` and `devices`,
and replays the ledger in `reconcile`; `purge` and `memory` come right behind it, as they ask for its port. `backup`, not core, one of the modules that also work while paused: it provides
`backupService` and `lossList`, fills the row `backup` through `SetupRows` and the date of the drill through `Dates`,
and in `work` ends a restore, empties `backup/` and starts its jobs. `placeRestore` belongs to no module: `main.ts`
calls it in step 3.

| Route or command | Who | Does |
|---|---|---|
| `GET /backup` (new in section 4) | phone, mac, cli | `BackupService.status()` with the destination and ledger states |
| `POST /backup/run`, `POST /backup/test` (new) | phone, mac, cli | Start a run; start `verify` or a light test. `conflict` while one runs |
| `GET /restore` (new) | phone, mac, cli | What the last restore changed, for the page of rule 41; `{}` when there was none. Refused to a device that the owner is still asked about |
| `POST /restore/seen` (new) | phone, mac | `{restore}`: the owner has read it (R-564). `conflict` for any but the last one. Refused to a device that the owner is still asked about |
| `POST /sync/ledger` | phone, mac, cli | L02's route, `{entries: ClientEntry[]}`, answered `{applied[], open[]}`; this lane is its `LedgerPort` (rule 30). A `cli` hands in an empty list |
| `xinu backup status`, `run`, `verify [set]` | cli | The routes above; exit 1 when the result is not good |
| `xinu restore test`, `xinu restore status` | cli | A light test now; the journal step, then the report |
| `xinu restore inspect <folder>` | cli, local | No daemon and no key: the sets by name, the format version and fingerprint |
| `xinu restore start --from <folder> --set <name>` | development builds | Writes the journal for the next start, with the fake helper |

No route or command takes or prints a key, keeps a set or resumes. **Helper.** New namespace `backup`: `stat`, `list`,
`put(name)`, `get(name)`, `remove(name)`, between `backup/outbox/` or an inbox and the folder the owner chose in Xinu
Host, and no other path. Xinu Host calls `daemon.backup_configure({ label, fingerprint })`, `daemon.backup_status`,
`daemon.backup_keep({ set, keep })`, `daemon.backup_look`, `daemon.backup_put_back`, `daemon.backup_let_go({ files })`, `daemon.restore_status`, `daemon.restore_seen({ epoch })` and `daemon.loss_list`, and uses L08's `local_auth`
purposes `restore` and `backup_keep`. While the daemon is down it reads `restore/journal.json` itself. **Chat apps:**
`Surface` `re-pair`, shown when the link is `notVerified`, and `Surface` `put-back` (rule 41).

**State.** No new table. `meta` keys, all `metadata`: `install_id`, `backup_destination`, `backup_last_good_at`,
`restore_last_tested_at` (with the set), `restore_last_drill_at`, `restore_drill_due_at`, `restored_from`, `restore_report`, `ledger_n`, `ledger_switches`,
`ledger_synced`, `ledger_owed`, `ledger_rebuilt` (so many more runs remove nothing), `backup_wrote` (rule 34),
`backup_last_why`, `backup_files_told` (each file with what the owner was told of it), `backup_repairs` (which files were
put back when), `backup_tries`, `backup_unfinished` (rule 15), `backup_keeps_done` (the purges whose sets have their marks, rule 21), `restore_test_failed_at`, `restore_test_why`, `export_recovery_pub` (R-532). **System jobs:** `backup-nightly` (03:30 local), `backup-housekeeping` (hourly),
`restore-test` (weekly). **Health:** `backup` (`ok`, `not_configured`, `running`, `late`, `destination_missing`,
`destination_full`, `destination_unreadable`, `destination_silent`, `switched_off`, `failed`, `prune_pending`, `superseded`, `second_copy`, `damaged`), `ledger` (`ok`, `behind`, `corrupt`), `restore_test`
(`ok`, `never`, `failed`, `drill_due`), `restore` (`none`, a journal step, `awaiting_owner`, `failed`). **`notice`
codes:** `backup_failed`, `backup_data_damaged`, `backup_file_lost`, `backup_file_damaged`, `backup_second_copy`,
`backup_second_copy_there`, `disk_failing`, `backup_same_disk`, `backup_sets_stale`, `backup_superseded`, `restore_report`,
`restore_test_failed`, `restore_test_not_read`, `restore_drill_due`, `ledger_from_client`, `backup_place` and `backup_off` (R-546). Errors use section 9 codes with `details.reason`.

## Behaviour

| # | Rule |
|---|---|
| 1 | **The set.** One run at a time; a second answers `conflict`. Order: space checks, ledger copy, snapshot, cache rows out, `home/` pack, blobs, `db.age`, `home.age`, manifest, check, mark good, mend (rule 9), prune. A stop that comes before the set is marked good leaves the old state, and one that comes later leaves the new set. A run uses no model and no child process, and works while paused. |
| 2 | **Snapshot.** L01 holds `xinu.db` in exclusive locking mode, so no second connection can read it. `snapshotInto` runs SQLite's online backup through the store's own connection, 256 pages a step, into `backup/staging/db.sqlite`. The daemon answers between steps; a step that meets an open write is tried again; commits made meanwhile are carried into the copy, so it never starts over. The copy is the database as it stood at the last step. |
| 3 | **The copy is cleaned, then checked,** in a worker thread with its own connection to it, so the daemon keeps answering. With `secure_delete` on, the rows of `cache` and `kept_files` are deleted there, the references they held are taken off `blobs.refs` in the copy, and blobs left at 0 are not in the set. Then the run syncs the copy and runs `integrity_check` and `foreign_key_check`; a failure writes no set. Past 15 minutes it stops with `snapshot_slow`. The online backup copies free pages too; L12's purge ends with `VACUUM`, so they hold no purged text. The copy of a rollback is cleaned in the same way but keeps the rows for Undo (`FOR_UNDO`): it never leaves this Mac. |
| 4 | Epoch, head `seq`, schema version, audit head, `meta.home_commit` and the list of blobs with `refs` above 0 are read from the cleaned copy, never from the live database. `home.age` is `HomeRepo.exportAt` of that commit, run on the commit queue; It is a git bundle: `main` at that commit, and what the owner made by hand under `refs/xinu/kept` and `refs/xinu/done`, less what git itself cannot read; a restore checks each name and puts it back. The bare pack of older sets is still read. L11 records a commit only after its objects exist. A file that the owner puts into `home/` by hand is in the first set after L11's scan has taken it in. |
| 5 | **Blobs.** Each blob that `backup-index.json` does not list is hashed, sealed into the outbox and `put` under the SHA-256 of the sealed file. The index lies outside `backup/`, so an unchanged blob is stored once and never sent again; a lost or unreadable index is built again from the manifests. A blob that is absent or fails its hash: if its live row is gone or has no reference (a sweep ran), the run starts once more from a new snapshot. Otherwise the file is damaged on this Mac, and that never ends the backups (entry 476): the set is published with the file under `lost`. When the destination has a good copy, the set names that copy, it stays there, and the daemon puts it back by itself, in the same run or within the hour: it fetches the copy to a temporary place, compares it with the name, which is the digest, and swaps it in. It does that only while a row still names the file, asked in the step that swaps it in, and only where the disk has room for it. The next notice of the backup says it in one line, once it is done. **Repeats are counted**: the third repair of the same file, three repairs within 90 days or ten files at once raise `disk_failing`, as a disk that spoils files is dying; the count then begins anew. Only when that failed twice, or when this Mac cannot open the set without the recovery key, is the owner offered it (`backup_file_damaged`; `daemon.backup_put_back` from Xinu Host). When nobody has a good copy, `backup_file_lost` says so once, in the talk where the file stands, and again when a copy that the owner was promised ("the backup still has it") is gone too, and `daemon.backup_let_go` ("Let It Go") takes it out of the count: the attachment or the card `file` has `lost: true`, the audit keeps the name and the digest, and a good copy that turns up later takes the mark away. It goes by digest and never for a whole set, and it ends the alarm only: manifest and report name the file as before. A changed byte is seen when the weekly test or the drill reads both copies. **A damaged database** makes no new set, older good ones stay, and `backup_data_damaged` tells the owner at once. |
| 6 | **Left out:** Keychain items (a key must not lie beside what it opens; each is made or entered again); `profiles/` (live sessions; the owner signs in again); `workspaces/`, `quarantine/`, `logs/`, the rows of `cache` and blobs only they use (scratch, untrusted downloads, copies); the rows of `kept_files` and theirs (versions of the owner's own files, promised for 30 days, while a set stays for months); `runtimes/`, `vm/`, `extensions/` (installed again); `telegram/` when L37b is built (a session; signed in again); `run/`, `previous/`, `backup/`, `restore/`, `backup-index.json`; the ledger, which travels alone. |
| 7 | **Purge during a run.** `append` of a `purge` stops the run, removes its partial set and empties `backup/` before it resolves, so L12 removes nothing while a plain copy exists. Just before the manifest the run reads the ledger again; a purge line beyond its `ledgerN` discards the set. The job runs again when the purge has finished. `backup/` and `restore/` are registered as `PurgePlace`s that clear only as a whole. A purge also drops the rows of `kept_files` it reaches (by path, folder, run or conversation) and the reference to `old_blob` of each: these bytes are content, and Undo ends with them (L42a, `04-security.md` 8). |
| 8 | **Publish.** Every file is written under a temporary name, synced and renamed; `manifest.age` is last. A folder without a manifest is not a set, and a later run removes such folders once they are a day old. |
| 9 | **Check after writing.** `put` reads each file back and compares its SHA-256. After the manifest the run fetches it, opens it, checks the MAC, and lists every file and blob it names with its size. Only then is the set good, or **verified**, and `backup_last_good_at` moved. A set that fails is removed, manifest first, and nothing else is. **A file that the disk would not read just now is not one that does not open** (entry 685): nothing is said against it and the next look tries it again. It counts as damaged once that has gone on for six days while the disk gave the others. **A file that does not open** (entry 475), whoever finds it (run, light test, drill, `verify`), leaves the index for good, and every set that names it is marked with the number of its damaged files, in `GET /backup` too. The next run sends the file again under a new name and writes the manifests of the older sets anew with that name; a set is good again once all its files are. The hour after such a find begins that run by itself. |
| 10 | Plain files exist only in `backup/staging/`. `backup/` is emptied after every run and at every start. |
| 11 | **Key.** Xinu Host makes `M`, shows it once as text and as a code to print, and asks for three groups chosen at random. The page says "Close screen sharing and recordings first"; the window asks the system to be left out of captures, which macOS does not promise, so nothing in the product says that it is. The code starts with `xinu-recovery:`, so that no camera offers to search for it. The window clears like the secure form; `M` reaches no disk, log or clipboard. Key, folder and switch are kept only while the page on which the owner said yes is still there, asked again after each wait for the disk; from then on no page says that the paper is for nothing. A typed key is checked by its check characters and then by the fingerprint, before anything is opened. |
| 12 | The daemon reads `backup.key` for one run and drops it; `host_locked` means try again each hour, as it costs nothing. The host can therefore open its own sets. The recovery key exists so that losing the host does not lose the key. |
| 13 | **Destination.** The daemon holds no privacy grant, so in a release build every `Destination` call goes through the helper's `backup` namespace. Tests and development builds use direct file calls behind the same interface. A remote destination is a later second implementation and receives sealed files only. |
| 14 | **Space.** A run needs twice the database size free on the data volume above the free disk floor, else `disk_low` and nothing written. At the destination it needs its new bytes plus 64 MB, else `destination_full`. When there is too little room at the destination, the clearing at the end of rule 1 comes first and the room is asked again; beyond that no good set goes to make room. A destination on the data volume raises `backup_same_disk` once. |
| 15 | **Missing destination.** Health says so at once and the job looks again each hour. **A run that goes on failing costs no more than it must (entry 732).** One that failed is tried again after 1, 2, 4 and then every 8 hours (`backup_tries`), and at once when the owner asks or when the disk was away and is back. When only the clearing failed and the newest set is good and less than a day old, the next try repeats the clearing and writes no new set. At most three sets of runs that did not end well lie there (`backup_unfinished`): the oldest of them goes before a new one is written, and when none can go, none is written. After two nights without a good set a `backup_failed` notice is raised, again after seven days and then every fourteen, each time with the reason and what to do. A folder that cannot be read (`destination_unreadable`) and a disk that does not answer (`destination_silent`) are said as what they are, never as an empty or a missing one: a listing is whole or an error. In Xinu Host each look at the disk is off the main thread and ends after a while with "This disk does not answer. macOS may be asking for permission on this Mac's screen." Choosing the folder, showing or making the key and turning the backups off follow R-546. A run is due when the last good set is more than 24 hours old or lies in the future, by the time between them and not by the calendar. A clock that is put right while the daemon runs, in either direction, has every job's time counted anew. Ledger copies wait. When it returns, however long it was away: first the ledger, then a run, and only once that set is verified the stale sets go. If the run fails, every older set stays, `backup` is `prune_pending`, and the next hour tries again. |
| 16 | **Retention** runs only after a new good set. Sets are ordered by epoch, then head `seq`. Kept: the newest set of each of the 14 most recent local days that have one, and of each of the 8 most recent weeks before those. It counts sets, never ages, so a wrong clock cannot empty the destination. Sets with `kept.age` are outside the count, and so is the set of a restore for 14 days after it; only a purge (rule 21) takes that one earlier. The last verified set, and what is newer than it, is never among those removed. Of one day or week a set that is whole is kept before a newer one that is damaged. After a ledger that had to be made again the next two runs remove nothing. Then blobs that no remaining manifest names are removed; the index notes those of a set that was never finished or that somebody took away, so the next clearing looks for them (entry 865). **Nothing goes before all that stays was found and read** (entry 685): the listing succeeded as a whole, no set that the index knows is missing from it unless the set itself, asked for, is gone too, and the manifest of each set that stays was read. When the disk refuses one of these, nothing is deleted, the run is not good and says so; when a manifest is damaged, the blobs stay. |
| 17 | **The ledger.** L12 commits the tombstone, calls `append`, then removes or hides; an undo appends `forget_undone` before the tombstone goes. A line is one write, then a sync of the file and its folder; an id the ledger holds under that kind adds no second line. A crash before the sync: nothing was removed, and L12 calls again at start. After it: L12 resumes from the tombstone. `deviceRevoked`, `keyRetired` and `hostApprovalOff` write and sync their line inside the caller's transaction, and nothing is added in `onRevoked`. After a crash such a line can exist without its row change; `reconcile` then makes the change. Nothing is ever removed, hidden, revoked, retired or switched off unrecorded. |
| 18 | A line holds ids, digests, key ids and times, and no text, reason, name or path. A `purge`, `device` or `key` line also gets its `proof` when it is written: the daemon's identity key over `ProofBody`. L12 puts it in `purge.applied`, L02 in `device.changed`, and clients keep it with the ids. With no ledger file on a start that is not a restore (normal when L12 purged before this lane existed) the file is built from `Purger.entries()`, the revoked rows of `devices` and the retired rows of `approval_keys`, without pausing. At the end of each `reconcile` and with each append `meta.ledger_n` takes the line count. A torn last line is dropped and entries the file lacks are appended. A break in `prev`, or fewer lines than `meta.ledger_n`, sets `ledger` to `corrupt`: the daemon starts paused and rebuilds it as the union of file, destination copy and database. A broken file is written anew also when nothing of it can be read, and `ledger_last` keeps the highest number that was ever used, so that none comes twice. |
| 19 | `copyOut` follows every append and opens every run. It reads the claim (rule 34), fetches `ledger.age`, checks its MAC, joins both sides by kind and id, applies what the host lacked, adds this install's public identity key to the list in it, and replaces the file. The ledger only grows. While the destination is missing, `ledger` is `behind` and the purge answer says so; the purge itself does not wait. |
| 20 | **Replay.** `reconcile` runs in step 6 at every start, restore or not. It goes through the file in ledger order: each `purge`, `forget`, `forget_undone` and `service_delete` line goes to `Purger.reapply`, so a later undo wins and L12 skips what is done; trust lines follow rule 39. Nothing replays by `seq`: a number above the set's head now names another event. **A purge that meets a send** in `dispatched` or `unconfirmed`, or its `sending` draft, is not an error and never waits: L12 blanks the text and its copies through `ActionPurge.blank`, and id, state, `intent_id`, `target_key` and `text_digest` stay, so a second send still answers `duplicate_unresolved`. `unresolved` names each such action, and the report shows it as "A message whose text you purged may have been sent. Did it go out?" with the owner's two answers. |
| 21 | **Sets older than a purge.** A set that does not name a purge among its `purges` is stale: by id, as a line of a ledger that was made again can have another number. It goes 7 days after the purge, and only once a newer verified set holds that purge: housekeeping runs `pre_prune` on day 5 and then each hour until one succeeds. The last verified set is never deleted without the owner's word. When day 7 passes without a new set, `backup_sets_stale` says which sets still hold purged content and why no new one exists. In Xinu Host, after `local_auth` (`backup_keep`), the owner may delete such a set now, the last one included (`keep: false`), or keep it. `keepOldSets` and "Keep" write `kept.age` with those purges; a later purge makes the set stale again, and the window asks again. For `keepOldSets` the next run marks each set from before the purge, once; from then on the owner's word on each set counts. What a set is kept for is read from its mark at the destination before anything is chosen to go. When the last good set goes on the owner's word, `backup_last_good_at` is empty and a new set is made at once (entry 865). |
| 22 | **Restore: before the daemon starts,** in Xinu Host, where "Restore from a Backup…" stands always, also beside a key and paired devices, and the page for damaged data leads there. What is in use here is never written over (entry 686): the page says so, and the restore puts it aside whole, by renaming, into `restore/aside/<UTC time>/`, with a copy of each item of the Keychain that it ends (`before.<name>`, for which the daemon has no name) and the helper's state. `AtRestore` says for each name of the Keychain whether a restore ends it (the identity, the key of the link, connectors, MCP servers, hooks, `vault.owner_pub`), may change it (the backup's key and the vault's recovery point, installation and host key: set aside, and left in place, as they open a set of this same Mac) or leaves it alone (also `vault.guesses`, where an older count would allow more guesses); a test fails for a name or a part of the helper's state that nobody put there. Everything in the data folder that no first start fills counts as in use, also when the database is gone. `restore/aside.json`, with a second copy in `aside.copy.json` that is read when the first is damaged, is written before the first of these changes and the journal after the last, and `settle` ends whatever was cut in between before any start of the daemon. For each of these Xinu Host takes `run/writer.lock` as the daemon does, and lets go before the start: while a daemon that outlived its Xinu Host still has it, nothing is moved, and the page says that another Xinu Bot uses the data folder (entry 1135). The copies in the Keychain go when the report is accepted; the folder goes only when the owner deletes it in Xinu Host, after `local_auth`. The rest is as before: no daemon runs here; the format version is known; the typed key passes rule 11, or this Mac holds the key of these backups and the paper is not asked for; the clock is not earlier than the set; the owner ticks that the old host is stopped, erased or lost; `local_auth` (`restore`). It then deletes `daemon.identity`, the approval keys and every `connector.`, `mcp.` and `hook.` secret, stores `backup.key`, writes the journal, `minEpoch` one above the helper's epoch, and starts the daemon, whose step 2 makes one new identity key. A restore from a set has no other path. |
| 23 | **The journal** moves through the steps of the first table below, spread over the start as R-101 orders it: step 3 only checks and places files; the database is opened and migrated once, by L01 in step 4; everything that changes a row waits for step 6. Each step can run twice, and the journal moves only after a step is synced, so a kill anywhere ends, after the next start, in the same finished restore. An error in step 3 is written to `error` and stops the start; Xinu Host shows it, does not restart by itself, and offers "Try Again" first. Beside it, as long as nothing is in place yet, stand the next older set, when the set is what is wrong, and another folder; and, until the restored daemon serves, "Stop Restoring…". That says what comes back, by its day, or that this Mac starts anew, asks `local_auth`, and then puts away what the restore had put in place, brings back files, Keychain, helper state and the folder of the backups as they were, and starts the daemon. Going on without files is never the main button. A journal that cannot be read beside `update/back.json` belongs to the way back of an update: the page then says that going back has stopped and is tried again, and there is nothing to give up (entry 1135). **Files that do not open** stop it with `files_lost` before anything is in place, or with `files_unread` when the disk would not read some of them just now: the page then says "cannot be read right now" and not "damaged"; what was fetched stays, and `restore/staging/lost.json` says of each what the owner knows it as: a picture or a file, its name, its day and its talk, and `unread` for one that another try may bring. Xinu Host names them, offers "Go on without these", which needs the same local authentication as the restore itself, and writes the names of those files into the journal as `without`; the restore goes on without them and no others, and the report has them under `lost`. **Only what the set promises can fail it**, and a light test or a drill: a file that was lost before the set was made stands in its manifest as lost and in the report under `lostBefore`, whether the owner has let it go or not; one more file that does not open fails. A missing or unreadable `ledger.age`, and one that ends before a line that any set there has known or lacks one of their purges, is rebuilt from the set's database, as in rule 18, and the report says `ledgerCopy` `missing`. So does a `ledger.age` that ends before the line that `claim.age` names, and one beside a newest manifest that does not open, as nobody can say what it lacks. And so does any restore from a place whose claim says `lacks`: an installation that came back without a ledger writes one of its own, and until each device was heard or given up that one is not whole. The devices that a set itself was still waiting for are waited for again (entry 866). A light test and a drill do not ask this. **Another try** counts only the room for what is not fetched yet. **What stays open:** when `ledger.age` and `claim.age` went back together, only the sets know better, so the lines since the newest set, at most a day of them, are missed; when the whole folder went back, as with a disk that was itself restored, all since that day are. A phone or Mac that brings such a line has it done again at once, and `ledger_from_client` says so (rule 30). |
| 24 | **The restore transaction** is the second table below, in one transaction, the first act of step 6, skipped when `meta.restored_from` already names this journal. The epoch becomes the larger of the Unix time in seconds and one more than the highest of the set, the claim and `minEpoch`, so no two restores share one. **Rollback:** L33 writes a journal of kind `rollback` over `previous/snapshot/` after its own local authentication. Before it is written, L33 notes in it, from the live database, each account's id, `space`, `kind`, `identity_key`, `state`, `paused`, `binding`, `generation`, slot in force, suite and `localOnly`, without a label or a secret. The same steps and the same transaction run, except that the accounts follow rule 42, that identity key, `install_id`, approval keys, paired devices and push tokens stay, the ledger file in the data folder is never replaced, and the claim is only read. What was revoked, retired or switched off since the snapshot comes back into force by rule 39, before the gateway listens and so before any signature is taken. A device or key enrolled since is unknown and enrols again. |
| 25 | **Nothing repeats.** A send needs an `approved` action: none is left, and an `unconfirmed` one is never sent again. A missing cursor is a baseline: the first poll records the position and fires nothing, so mail that arrived before the owner resumed fires no trigger. Automations and grants return only through a signature under the new epoch (rule 41). No look-up runs before the owner resumes. For Telegram the position is gone too: L37 gives its gap notice, and what the service no longer holds is missing. |
| 26 | Xinu Host shows the report. Accepting it asks `local_auth` (`restore`) again; the helper takes the report's epoch. Until then this Mac signs nothing, so the report is kept twice: in `restore/report.json`, and whole in `meta` (`restore_report`), which is read when the file is gone or damaged and counts only for its own epoch (entry 784). The system stays paused until `POST /resume` under the new epoch or `daemon.resume` at the host, and both are refused until the owner has read what the restore changed (R-564): on the page of rule 41, or here, where accepting the report says so with `daemon.restore_seen`. It never says that nothing was sent, only that putting it back sent nothing: what was under way before the set was made may have gone out, and has its own line. When journal and report were lost, the report is drawn from the rows, and the names of the files that did not come back stand in `restored_from`. After the way back of an update Xinu Host shows no report, unless it could not take the new epoch by itself (R-564, point 6). The first new set is made as soon as the claim is written, still paused, so a second loss does not fall back to the old set. |
| 27 | **What the report admits.** A set older than any purge sets `olderThanPurges`: those purges were applied again by id and by digest, and a copy inside other text, deleted before the purge, may be back. With `ledgerCopy` `missing`: only the ids a client brings can still be applied, text in files no index covers cannot be found by id, and a forget made after the set is lost (R-043). Always: spending between the set and the loss is not booked; a purge a client brings later takes effect only then; a connection removed after the set is back as "Sign in again" and works only if the owner signs in; a Telegram message deleted at the service is back only if this system never saw that deletion, and then until its 90 days end. |
| 28 | **The light test** takes the newest good set into `backup/inbox/`, and runs the very functions of `verified` to `replayed` on that copy, with a sample of the blobs as their one parameter: MAC, `integrity_check`, audit chain, every `home/` object and the ledger in full; every blob named by the manifest is listed with its size at the destination, and 20 of them, or an eleventh of all when that is more, are fetched one by one, opened and hashed: those that were read longest ago, so that each file is read within 90 days, also when one test is missed. The migration, the restore transaction with `epochChanged` and the replay run in full on the copy, with a `PurgePlace` root inside it. Only the drill hashes every blob. It wires the real modules of the daemon over the copy, in a thread of its own, because only that finds one that cannot read it. They serve nothing and begin no work, have a stand-in for Xinu Host with a throw-away key, and no way to the network. It writes nothing at the destination, and deletes the copy. The live database is untouched. It runs each week, and by itself right after the first good set made with a new key. |
| 29 | **The drill** is the owner's: Xinu Host derives the bundle from the key typed from paper and compares it with `backup.key`, then calls `daemon.restore_drill`, which runs the test with every blob. It is due within 7 days of the first real account and then every 90 days; within the first 7 days further accounts may be added. `restore_drill_due_at` is set once, 7 days ahead, in the transaction that puts the first real account in force (L36 rule 49), and by each drill 90 days ahead. Housekeeping gives it to `Dates` and raises `restore_drill_due` when it is reached. Xinu Host and `GET /backup` show the last good set, the last test, the last drill and the next date. |
| 30 | **Clients.** After a restore a phone, a device that can approve, pairs first at Xinu Host; a Mac client pairs after it through `/devices/enrol`, or at Xinu Host (SEC-158). `Pairing.begin(.afterRestore)`, on the phone and on the Mac, keeps the device signing key and the local ledger, makes a new approval key, since the old key id is retired for good, and sends `rePair` where it pairs at Xinu Host; the device id is new (R-135). Each brings its own entries, perhaps days apart. `LedgerPort.revoked` is true for a device or key a ledger line names. `pending` is true for each client but a `node`, which holds no ledger, enrolled after the restore until its `/sync/ledger` call has succeeded and what was taken is applied; until then L02 answers it `conflict` on every other route. `apply` works once for each enrolment and takes an entry only when its `proof` checks, over its own ids, against the present identity key or one in `meta.former_identity_keys`. An entry with a forged, altered, missing or unknown proof is `open`: it changes nothing, is never counted as merged, is audited, and is named to the owner on that client and in a `ledger_from_client` notice, with "Purge it now" where the id still exists. A device key alone therefore removes and revokes nothing. What is taken is owed from the moment its line is on the disk, also when a later line of the same call fails: then the device says all of it again, and the first is done all the same. A line that another client brought and that is not done yet holds this one back too, and while any is owed a resume is refused with `ledger_owed` (entry 867); one that could not be done refuses none, as it closes its spaces instead (entry 671). A restore empties `ledger_merged`, so whoever was heard before it is heard again. A `purge` goes through `Purger.reapply`, a `device` or `key` through rule 39. `since(n)` gives the signed entries of all `purge`, `device` and `key` lines after `n`, all of them to a client that paired again. |
| 31 | A client that was away during the restore may pair days later and bring a proven purge the daemon lacks. It is applied then, before that client's first snapshot and while the system runs: L12 cancels the runs that hold the item, the line joins the ledger, sets taken since the restore become stale (rule 21), and a `ledger_from_client` notice says the item was in use again from the restore until now and lists what `reapply` left as `remaining`. `apply` also copies the `client_ops` rows of a revoked device with the same `sign_pub` to the new device id, so a message the old daemon had accepted returns its stored answer and is not taken twice. |
| 32 | The page of the six digits is the surface `re-pair`, one for both apps. When the scanned Mac has proved that it is the restored one (`POST /pair/successor`), the page says before the owner's yes: that it came back from a backup; that the mirror is read again and what was written on this device stays (outbox, ledger ids and audit head); and how many messages wait. The waiting messages stand in their talks with "Send again" and "Delete"; a decision is void and is never sent again. The app meanwhile calls `/hello` at the Mac it was paired with; a valid answer under the old key shows "Your earlier Mac still answers" and one button that sends it `POST /pause`, once however often it is tapped. The question goes out before the digits are shown, and again at each live connection for 30 days after the pairing. What was written in a talk that the backup lacks is listed under "Not in the backup" and can be moved into another talk (CHANGES 806). The set's time and the gap between the stored audit head and the restored one are not on this page: a device that is not paired yet is told nothing of the set. They are shown right after pairing, on `put-back`, before the owner can let the bots go on (R-564). |
| 33 | **Two hosts.** A restore cannot see a Mac it cannot reach. Four things bound the harm: the owner's tick (rule 22); the claim; the client's check (rule 32), after which it signs nothing for the old host; and the loss checklist. |
| 34 | Every run and every `copyOut` reads `claim.age` first. Another `installId` with an equal or higher epoch means this install was replaced: it pauses, sets `backup` to `superseded`, raises `backup_superseded` and stops writing there. **A second copy** of the same installation, as a cloned disk makes one, has the same `installId` and epoch: a Mac that finds a newest set there which it did not write stops writing (`second_copy`), says so on that Mac, and leaves `twin` in the claim, from which the other one tells its owner too. `backup_configure` on the Mac that should go on ends it. |
| 35 | **Loss checklist (SEC-125).** `docs/operations/loss-export-retirement.md`, list 2, is public and generic: steps only, each done from another device, no real name. Lost host, in order: stop it if it still answers; replace its link key at the restore and take the old one out of the relay's `HOST_KEYS` (R-352, R-356); end the agent's web sessions; revoke each suite once, then every other mail, calendar, chat and connector token and the Telegram bot token; revoke model and search keys and the push key; change the logins in the agent's vault; end vendor logins and unpair nodes; erase the Mac remotely; restore elsewhere. |
| 36 | Lost phone, or lost Mac that ran the chat app (R-097): revoke the device at the host, from another paired client or with `xinu revoke`, which also ends its approval key; read the audit log since it was last held; erase it remotely; pair a new one. Such a Mac holds no secret of a provider or an account, and its sealed mirror is destroyed when it next hears the signed revocation. If it was also the host, the host list comes first. |
| 37 | `daemon.loss_list` returns `LossList.list()`: every name to end, in checklist order, never a value. This lane's sources are `accounts` (a suite once, not its parts), `devices` and the secret names the daemon uses. L30 adds nodes and L32 vendor logins; any lane that adds an account type, key or web session adds a source. The backup window shows the list; printing it is L33's. |
| 38 | **A proof that outlives its host.** The restore transaction adds the set's `identityPub` and every key listed in `ledger.age` to `meta.former_identity_keys`. So when the same old set is restored a second time, an entry a client got from the host in between still checks. |
| 39 | **Trust lines** (SEC-172). `device` revokes the row and retires its keys as `revoked`; `key` retires that key id with its `why`; both are true for good, so a repeat changes nothing, and an id the database does not know stays refused by `LedgerPort.revoked`. `stopped {thing, id}` stops again what the owner stopped or made smaller; the lane that owns the thing writes it with `RevocationLedger.stopped` in the transaction of the stop, and says with `onStopped` how it is done again. `host_approval` takes the item `mac_approval_on_host` out of force. Both only when the line's `n` is above the `meta.ledger_n` the database came with: a switch the owner signed on again after that line stands. L06's `onRevoked` hook suspends the grants of each key in the same transaction, and L02 sends the retirements to the helper after its attach. All of this is done in step 6, so the first request a client signs already meets it. A trust line that cannot be applied stops the start by name, and nothing listens. **A line about removed content that cannot be done never stops the start** (L80b, `CHANGES.md` 671): it stays owed and is tried again, the log and one notice say so, and nothing runs in the spaces it may be about until it is done. A line that names no id, or something of no space, closes all of them. A later line about the same thing waits for it. Memory reads nothing in a closed space either, and the notice closes itself when no such line is left. A switch above the open line is done once: `ledger_switches` in `meta` names those that this database has done (`CHANGES.md` 766). **A part that purges by itself** (the vault) writes its line with `purged` inside its own transaction and says with `onPurged` which purges its rows know and how one is done again; the purger of memory is not asked about those. |
| 40 | **Before a real account** (R-118, SEC-124, SEC-150). `mayConnect()` answers `restore_not_proven` until all three hold for the present recovery key: a verified set exists; the owner has typed the three groups back, which is what lets Xinu Host call `daemon.backup_configure`; the light test has passed on such a set. To make that one sitting, `backup_configure` starts a run and the run is followed by a light test. From the first real account on, further ones may be added until `restore_drill_due_at`. When that time is over and no drill has ever passed, `mayConnect()` answers `drill_overdue`. After the first drill a late one only reminds. A real account is an `accounts` row of any kind but `provider`; a model key is never held back, and signing in again is not a new account. L20a's guard calls this function and holds no rule of its own. It reads local rows only, so L36 can ask it again inside the transaction that puts a new identity in force: a row begun on day 6 and finished on day 8 is refused. The `backup` row of `GET /setup` is `done` once the first answer no longer applies, else `next` with what is missing: destination, key, first set, or the test and its failed check. |
| 41 | **What came back, and one sheet to put things back.** The surface `put-back` opens by itself in both apps right after pairing, while the last restore has not been read, and by a resume that is refused with `restore_unread`; later it is in Settings. It begins with the time of the set and with how many entries of the audit log came after it: the app counts them from the last entry it had seen to `auditN`, and says so when it had seen none. When a restore came before anyone had read the one before it, both numbers are those of the first in that row, here and in Xinu Host. Then stands what cannot be made good later: how many messages may have gone out though nobody can say so, and how many files did not come back. An answer that is lost while the page would open by itself is asked for again. While the system is paused its one act is "Go on": it sends `POST /restore/seen` with the restore that was shown, and then asks for the signature of the resume (R-564). `GET /restore` gives the time, `auditN`, whether it was read, whether the system is paused, the two counts, and what the lists below draw. After the way back of an update nothing opens and nothing is asked; the page is in Settings while something waits. What follows, signing the lists with one touch, is not built yet: until then each is signed where it always is. Its first list has the connections to sign in to and the model and service keys to enter, a suite once, each with one button of L36a's screens and a count of how many are done. Its second list has every suspended standing grant, every automation with the hold `restore` and every signed setting whose trust is `lapsed`, in plain words, each with its full contents and ticked, so that the bot answers again within a minute. One that is wider than what this version allows by itself is marked, and not ticked until the owner does it. A setting that the ledger shows as ended after the set was made is not in the list. One Face ID or Touch ID signs what stays ticked: a new `GrantBody` each to `/policy/confirm`, one `automation` body with `purpose: 'restore'` to `/automations/enable`, which ends that hold and no other (R-132). A task grant is not offered; a grant for one thread is a standing grant and is listed after the others. Before it asks for the signature the app reads the list again: an item whose digest or policy version has moved is unticked, with the reason. When one moves after that, the automations' body is refused as a whole, the sheet is drawn again and the owner signs the rest once more. An automation that has another hold, or was switched off, shows it and keeps it. What is not ticked stays suspended or held. The sheet is drawn from the tables each time and stores nothing; a list whose lane does not exist yet is absent. |
| 42 | **Connections after a rollback** (R-134). The snapshot is older than the Keychain, so the journal's note decides, inside the restore transaction and before any slot is looked at or any renewal starts. For an account in both: `paused` is on when either says so, also for each part; `binding` and the slot in force are the note's, `generation` one above it, and `state` the note's. One the note has as `removing` stays so, with its `localOnly`, and rule 24 of L36 finishes it. One the note lacks had been removed or moved to the end: it becomes `removing` and `localOnly`, so what is left of it goes here and nothing is asked of the service, where the same account may be connected under another id. A suite is settled as one: a part the note lacks loses its row and positions only, and the suite's bundle and other parts stay (R-141). One the snapshot lacks was connected since: its bundle is deleted on this Mac and the report names it as one to connect again. The order stands in `meta` as `connections_left` until each is gone, and is tried when the owner goes on, at each start and each hour; nothing works while all is paused (entry 867). When the live database could not be read, there is no note: every account is `needs_sign_in`, `paused` stays as in the snapshot, and each row is marked `slotsUnknown`, so that no slot is taken out until the owner has signed in. |

| Step (rule 23) | Start step | Does | A crash here |
|---|---|---|---|
| `fetched` | 3, lock held | Gets `format.json`, the claim, the ledger, the set and its blobs into `restore/staging/`. A rollback reads `previous/snapshot/` | Files with the right digest are kept |
| `verified` | 3 | MAC, every digest, `integrity_check`, the audit chain against `auditHead`, every `home/` object and blob hashed again, schema not newer than the binary; `importInto` a folder in staging | Runs again. A failure empties staging and stops; the data folder stays as it was |
| `placed` | 3 | An old `-wal` and `-shm` go first; then database, `home/`, blobs and ledger are renamed into place, one by one. No row is written and nothing is migrated | A file already in place with the right digest is skipped |
| `committed` | 6, first | The one transaction of rule 24, after L01's one open and migration in step 4 | All or nothing, and never twice |
| `replayed` | 6, after L06's check of the audit chain | Rule 20 over the whole ledger, then the report is written. No network | Runs again; `reapply` skips what is done; no listener until it ends |
| | | A `rollback` is over here (R-542): its journal goes, and `restore/first-set.json` asks for the first new set until one is made, also when there is no destination yet | At the next start step 6 ends it |
| `claimed` | 8, `work` of `backup`, paused. Of a `restore` alone | Writes `claim.age`, copies the ledger out, makes the first new set | Runs again. A missing destination is a failed check in the report, not a stop: the next run that finds it does all three |
| `done` | 8 | Empties staging and removes the journal | The next start is a normal one |

| What (rule 24) | Becomes |
|---|---|
| `meta` | The new epoch through `bumpEpoch('restore', atLeast)`, which also sets `paused`; a new `install_id`; `restored_from`; `former_identity_keys` by rule 38. `ledger_n` stays the set's until `replayed` ends. In `link` "Our relay only" becomes "Automatic" and the address stays, for our relay does not know the new link key yet; a rollback keeps the key and the choice |
| Devices, approval keys, push tokens | Every device `revoked` and its keys `retired` (`revoked`), with no ledger line; tokens deleted. A rollback leaves all three |
| Actions, approvals, runs, leases, reservations | L03's `epochChanged`: `proposed` and `approved` to `expired`, those inside their undo time included; `dispatched` to `unconfirmed`, with no look-up; active runs `failed`, reason `restore`, or `outcome_unknown`; leases deleted; open reservations settled in full, usage `estimated` (R-070). An old approval fails as `stale_epoch`. Unread owner messages are marked read, so nothing starts by itself |
| Drafts, cards | `open` and `prepared` drafts `expired`; `sending` stays with its action, and `handed_off` stays until the owner says sent or not sent; L13b's `work` makes a fresh card for each (L13 rule 35). Open `approval`, `question`, `draft` and `sign_in` cards `expired`; `challenge` `lost`. No notice of L42a offers Undo any more or says that it tries again: what is in the files now nobody has compared. After a rollback the versions are still there, and Undo compares each file itself |
| Grants | L06's `Grants.suspendAll(t)`: `in_force` to `suspended`; task grants `revoked` |
| Automations, occurrences, system jobs | `Holds.add(t, 'all', 'restore')`; `enabled` and `approved_digest` stay, so the signed enable has only to end the hold; no `next_due_at`; `due` and `running` to `skipped`; jobs due from now, with no catch-up |
| Accounts, cursors | Every `ok` account becomes `needs_sign_in`, a `suite` and its parts alike, so one sign-in restores a suite; `paused` stays as it was and still needs its signed resume; `generation` rises, so a sign-in begun before is refused. A rollback on the same Mac follows rule 42, because the bundles are still in the Keychain. Every `cursors` row deleted |
| `vault_items`, `vault_versions`, `vault_takes`, `vault_kept`, `vault_files` | As in the set: titles, hints and plain fields are readable, and each envelope is there byte for byte; the restore opens none. On the same Mac all open as before. On a new Mac the wrap for the host opens nothing. An item with the wrap for the owner's key opens with a device of the owner's or the recovery key (L81b, which owns the wraps and makes the new one for the host); a provisional one, saved before the owner had a key, has the wrap for the host alone and cannot be opened there, which `vault` in health says with the count. A new Mac also has another `vault.installation`, and the helper opens no envelope that carries a different one, so L81b takes over the name that the envelopes of the set carry, before the first item is saved there. What the owner said not to keep after the set is removed again by its line of the ledger |
| `vault_keys` | As in the set. Each row is the owner's key, sealed for the chip of one device, so a set opens nothing with it. On the same Mac the phone opens every item as before; on a new Mac L81b takes it from there |
| `owner_state`, `telegram_messages` | Left as in the set. Clients put their read marks, unsent text and roster again once paired and after clearing what was purged (R-112): a mark is only raised, and unsent text is offered beside the stored one. Telegram rows keep their age and leave by `keepDays`. A deletion the ledger holds is applied before the daemon serves; only one that never reached the host returns, and it leaves at 90 days |
| Sessions, `cache`, `breakers` | Every thread starts a new session at its next turn; both tables emptied |
| Audit, events | Audit row `restore`: the set, its time, the head resumed from, the epoch. Event `system.paused` |

| Failure | Result |
|---|---|
| Disk full, either side; the first new set fails after a long absence | Rules 14 and 15. No partial set, no older set removed |
| A blob that does not open; one that cannot be read right now | Rule 23: named to the owner, each as what it is, who says whether to go on without it. In a run, rules 5 and 9 |
| A folder that cannot be listed, a set that a listing lacks, a disk that hangs | Rules 15 and 16: nothing is deleted, the run is not good, and its reason is told. Xinu Host's windows go on answering |
| Corrupt or changed manifest, database or `home/`; a set from another key; a wrong key | Refused at `verified`, where a manifest without a valid MAC is not a set; rule 23 offers the next older set. A wrong key is refused by rule 11 before anything is opened |
| Partial set | No manifest: not listed, not restorable, removed after a day |
| Schema newer than the binary; a database that names other blobs than its manifest | Refused at `verified` with `schema_newer` or `blob_missing`, nothing in place. Xinu Host names the version that made the set |
| A set from a newer version whose schema is known here | It comes back, and the report says from which version it is |
| Clock jump | Retention counts sets; a job whose last run lies in the future is due now; a due time beyond the next one from now on is counted anew at a start; rule 22 checks the clock |
| Kill at any point | Runs: the last good set stays and `backup/` is emptied at start. Restores: rule 23, also between two files of `placed` and inside one purge |
| Old daemon alive on this Mac; on another | Xinu Host ends its own daemon first and does nothing when that lives on; rules 33 and 34 |
| An update while a restore is under way or stopped | `mayChangeBuild` is false and the daemon stands as `waitsForOwner`: no build is judged and none is put in place (L86) |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Staging is on the data volume (R-260, SEC-290).** `backup/`, `restore/` and the pre-update snapshot are on the installation's encrypted volume. Only sealed files leave it, through the helper's `backup` operations. The volume's own secret is in no set: a new host makes a new one. |
| S2 | **A restore without its ledger stays paused and local (R-267, SEC-299).** With `ledgerCopy` `missing` the daemon stays paused, uses no provider, indexes no restored text, runs nothing unattended and exports nothing, until every client that was enrolled has merged its ledger or the owner has signed for each one that will not return. The report names the deletions that are uncertain. No text says "deleted everywhere". |
| S3 | **One page (R-276).** The checklist of this lane is the page `docs/operations/loss-export-retirement.md`: loss of a phone, a Mac client, the host and one provider key, restore, export, retirement and what cannot be deleted. The export is part 5 below. An export is chosen by the owner, one space at a time, encrypted, with an inventory and no key, cookie or grant in it. |
| S4 | **Vectors are left out and made again (R-298, SEC-310).** The rows of `vectors` are not in a set, like the rows of `cache`, and no export holds one. After a restore L12's job makes them again in the background while recall answers by words; a restore without its ledger makes none until rule S2 is satisfied. Test: `vectors.not_in_set`: a set and an export hold no row of `vectors`, and a restored store has them again without any request to a provider. |
| S5 | **What carries the label `health` is in no set (R-642, point 6).** The days, and the messages, digests, events, steps and files with that label, are emptied in the copy at the same places as by a purge (R-042), before it is sealed. This holds for the nightly set, a carried copy and the copy from before an update. A restored chat says in that place that a health answer was not kept, and after a restore the switch is off. One function does it, and `update/snapshot.ts`, which makes that last copy by itself, calls it too. Built by slice L25e in this lane's files and the updater's. Tests: `health.no_backup`, `health.no_rollback`, `health.restored`. |

## Files

```
daemon/src/backup/{module,service,snapshot,set,manifest,seal,destination,folder-destination,retention,index}.ts
daemon/src/backup/{jobs,health,may-connect,claim,loss-list}.ts   daemon/src/ledger/{module,ledger,port,trust}.ts
daemon/src/restore/{module,place,transaction,report,test}.ts   daemon/test/{backup,ledger,restore}/**
daemon/src/gateway/routes/backup.ts   cli/src/commands/{backup,restore}.ts   daemon/test/support/fake-destination.ts
apps/mac/Packages/Backup/Sources/{Key,Place,Restore,Windows}/   daemon/test/support/clearing.ts (for `ClearingTests`)
apps/shared/Packages/XinuFeatures/Sources/{RePair,PutBack}/   proto/vectors/
docs/operations/{restore-drill,loss-export-retirement}.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `snapshot.under_writes`, `set.consistency`, `set.allowlist`, `set.no_cache` | integration | 200 snapshots under a busy writer each pass both checks and an invariant across tables, no commit waits over 100 ms, none starts over; with commits, new blobs and a sweep during a run the restored set has the recorded commit and every referenced blob; a canary in each place of rule 6 is in no set, one in a `cache` row and one in a blob only it uses also not in the raw bytes of the opened copy. Emptying `backup/` sends no unchanged blob again, and the next set is complete |
| `backup.crash_matrix` | integration | A kill at L03-style fault points `before_` and `after_` each of `snapshot`, `home_pack`, `blob_put`, `db_put`, `manifest_put`, `verify`, `mend`, `prune`: the last good set restores, no manifest names a missing file, `backup/` is empty after start |
| `seal.vectors`, `seal.forged` | unit | Key text, derivation and MAC equal the vectors in both languages; a set sealed to the right recipient without `macKey` is refused; a wrong key opens nothing |
| `retention.table`, `space.floors`, `destination.missing`, `prune.new_set_first` | integration | 120 days on the fake clock with clock jumps; rules 14 and 15. ST-81: the destination is away for 40 days with a purge in between, returns, and the first new set fails: every old set is still there; the next succeeds and only then do the stale ones go. With no new set at all the last one outlives day 7 and goes only on the owner's word |
| `blob.damaged_there`, `blob.damaged_here`, `blob.let_go`, `database.damaged`, `restore.files_lost`, `restore.old_ledger`, `ledger.rebuilt`, `restore_test.rotation` | integration, the first two also through the whole daemon | Entries 475 and 476: a changed byte or a missing file at the destination marks every set, is told, is repaired by the next run and stops no restore for good; the same on this Mac ends no backup, is put back by itself, also after a kill, and is asked about only when that failed twice or nobody has a copy; an older ledger passes for none; a rebuilt one removes no set |
| `place.unreadable`, `clearing.unreadable`, `blob.unreadable`, `backup.why`, `backup.told`, `export.recovery_pub` | integration | Entry 685, R-546: a disk that refuses a folder, a manifest or a file at each look costs a night, a reason and no file; a set that a listing hides is not taken for gone; a file that stays unreadable for days is sent again; each reason is a sentence with what to do; a new folder, a new key and backups turned off reach the devices; the public half of the second lock equals the vector |
| `ClearingTests` (with `XINU_CLEARING`, on GitHub) | Xinu Host's listing and the daemon's clearing, joined over the real channel | A folder that is interrupted, that may not be opened or that vanishes, at each look of a night: every set still opens with the key alone, and the next night is good and leaves nothing over |
| `AsideTests`, `restore.is_no_bad_build` | Swift | A kill at each change of putting aside and of giving up, and a second one while that is mended: this Mac is either the one from before, to the last item of the Keychain, or a restore that goes on; a stopped restore is no fall of the daemon and no other build is put in place in the middle of it |
| `ledger.order`, `ledger.no_content`, `ledger.first_start`, `ledger.union`, `ledger.unusable` | integration | A kill around `ledger_append` and `ledger_copy` leaves nothing removed, hidden, revoked, retired or switched off unrecorded; one revocation gives one line; canary text is in no ledger byte; a missing file is built without a pause; a torn tail, a shortened file and a short destination copy all heal; a row of the database that makes no line is logged and left out, and stops no start |
| `ledger.trust_lines` | integration | ST-80: drop a key, replace one, revoke a device and switch approval off at the host, then roll back to a snapshot from before. All are in force before the listener opens, and a body signed with each old key is refused. A switch signed on again after its line survives an ordinary restart |
| `purge.during_backup`, `sets.stale` | integration | A purge at each step of a run: no published set and no file under `backup/` holds the canary; with a newer verified set stale ones go on day 7, and kept ones stay, by the mark at the destination; files of a set that was never finished go too |
| `restore.rehearsal` | journey | The rehearsal of `06-verification.md` 4.10 and both variants of ST-48, with the fake helper and two scripted clients, a phone and a Mac |
| `restore.crash_matrix`, `restore.refusals` | integration | ST-81: a kill before and after each step of rule 23, between any two files of `placed`, during migration and inside a purge ends in the same final state and one report, with one epoch change, one open and one migration in a start, and no listener before `replayed`; every row of the failure table |
| `restore.purge_unconfirmed` | integration | A set taken while an action was `dispatched` and its draft `sending`, purged later: the replay ends, the text is in no place of the inventory, the report names the send, and the same intent or the same text answers `duplicate_unresolved`. Killed inside the replay and run again |
| `purge.calls` | integration | What a bot asked of a tool after it had read an item goes with that item, in whatever words, with the call as it stood while it waited; what it asked before stays (added to L12's purge) |
| `gate.first_account`, `restore.put_back` | integration, UI | Rule 40, one missing condition at a time; the first account and a second on day 2 accepted, one on day 8 refused until the drill passes, as are one begun on day 6 and finished on day 8 and an account switch on day 8, while a renewed sign-in and an added part of a connected suite pass; a light test and a drill on the same set differ only in the number of blobs hashed; a provider key always taken; the `backup` row of `/setup`. Rule 41 on both apps: two grants, one of them for a thread, and three automations return with one signature; one whose digest moved before the signature is left out with its reason, and one that moves after it refuses the automations' body, after which the rest goes through; one unticked stays held; ones that also had `owner`, `budget`, `failures` or `account:` keep it; none is active before |
| `restore.vault`, `home.pack_round_trip`, `ledger.own_purge` | integration, the first through the whole daemon | Each envelope returns byte for byte and no set holds a value; an item removed after the set does not come back; what only the old Mac could open is said; commits made by hand travel under their names and git reads the bundle |
| `restore.unread` | whole daemon | R-564. Before the restore was read: `POST /resume`, the engine and `daemon.resume` are refused with `restore_unread`, also after a restart; a device that is unknown or was revoked is told nothing; reading it for another restore is `conflict`; to have read it lets nothing go on by itself, is one row of the audit log and stands after a restart. A second restore asks again, from a set in which the first had been read; when nobody had read the first, the second is told with the gap of the first. The old Mac that still answers can say nothing for the new one. An owner without a phone goes on in Xinu Host, also when journal and report were lost, and is told which files did not come back. No update begins before it was read (`update.signed_only`) |
| `PutBackTests`, `PutBackUITests` | unit and UI (Swift) | The page opens after pairing and by a refused resume, shows time, gap, what may have gone out and what is missing before "Go on", asks again when an answer is lost, and says so when the gap is not known; nothing is sent until the owner taps |
| `restore.no_undo` | integration | A changed file and an Undo that waits, a set, then the owner edits the file: after the restore, the resume and the folder signed again no notice has the button, a press is refused, both files are as the owner left them, and no set holds a version |
| `rollback.undo_stays` | integration | Two files that a bot changed, the copy, then the owner edits one: after the way back both notices still offer Undo, which brings one file back and leaves the other |
| `restore.nothing_sent` | integration | Seeded approved, dispatched and due work, an action inside its undo time and a held message: the counting service sees zero effects, also after resume; seeded scheduler rows, holds, cursors, `owner_state` and accounts (one paused, one suite) end as rule 24 says |
| `rollback.connections` | integration (Mac) | After the snapshot: one account paused, one part of a suite paused, one removed, one connected, one signed in again so that the slot changed and the old one is gone. After the rollback and the resume: nothing paused polls or renews, the removed one is gone, the rotated one works without a sign-in, the new one is listed. Also one moved to the other space, with the source row still there and already gone, and one part removed from a suite whose mail goes on working: the fake counts no revocation in any of these. The same without a readable live database: each asks for a sign-in and no slot was deleted, also after L36's first repair and a second start; after the sign-in only its slot is left. After a purge, which removed the snapshot, the rollback uses a backup set and rule 24's row |
| `restore.replay_order`, `restore.old_set`, `restore.epoch_fresh` | integration | A later purge, forget, undone forget, deletion seen at a service and revocation all hold, in ledger order; a kept set warns; with no ledger copy the report says what is lost; one set restored twice gives two epochs, and an entry proven by the host in between is applied; without a ledger the devices are asked at every restore from that place until all were heard |
| `restore.purged` | whole daemon | With L12's purger: words, file and history of `home/` that were purged after the set are in no byte of the restored Mac, killed at each of the seven steps of the purge done again; the next set names the purge by its row `purge_done`; from a disk that went back as a whole they come back until the phone brings its line, and are gone before its first snapshot |
| `blob.lost_for_good`, `clock.put_right` | whole daemon | A file that was lost before the set fails no test, drill or connection, one more does; a clock put right by a year in either direction stops no job |
| `ledger_port.clients`, `ledger_port.proofs` | integration | ST-70 (d): a phone pairs at once and a Mac two days later. An entry the destination copy lacks is applied before that client's first snapshot; a second client that pairs after resume brings another, and rule 31 holds; a revoked key cannot pair; a held message is not taken twice; a real phone and an approving Mac that are both in the set come back with their old signing keys and new approval keys, an item each had sent before the set is answered from its stored result, and their old approval keys are refused; `since` returns every purge, revoked device and retired key with its proof. A forged, altered, missing or unknown proof is `open`, changes nothing and is shown, for a purge and for a revocation; a proof from the key before the restore is accepted; a stolen client with its device key purges and revokes nothing the owner did not |
| `restore_test.isolated`, `claim.two_hosts`, `loss.list` | integration | With sockets patched to throw the light test passes, the live database is byte-identical and the copy is gone; the older install pauses itself. Seeded accounts, devices and secrets all appear by name, a suite once, and a canary secret value does not; every `kind` has a step in the document; the document holds no name from the seed |
| `RecoveryKeyTests`, `RestoreFlowTests`, `RePairUITests` | unit and UI (Swift) | Rules 11, 22 and 30 to 32, the surface on both platforms, the error and "Try again" of rule 23 with the daemon down; a canary key is in no file, log, pasteboard or screenshot |
| `restore.no_ledger_local`, `export.contents` | integration | ST-187: with the ledger missing no provider request, index write, unattended run or export happens until the clients are merged, and the report names what is uncertain. An export holds the chosen space, its inventory and no key, cookie, grant or text of another space |

## Gate

| Command or step | Passes when |
|---|---|
| `pnpm check`; `pnpm codegen:check`; `pnpm test:area backup`; `pnpm test:area restore`, which has the rehearsal through the whole daemon | All green; both crash matrices print their seeds; every line of the rehearsal passes with zero effects recorded |
| `mac.yml` | Swift tests green; `pnpm test:area backup` green on macOS with the real helper namespace |
| `export.contents`, through the whole daemon | Green, with every other test of part 5 |
| A 1 GB database with 2,000 blobs on the CI runner, as a guide | A run ends within 10 minutes and delays no answer over 100 ms; an idle hour makes no model call and no child process |
| One full restore on a clean macOS account of a development Mac, on trial data, before any real account exists, by `docs/operations/restore-drill.md`: seed, back up to an external disk, purge one item, forget one, revoke one device, restore with the typed key | Report all `ok`; threads, bots and facts match the seed; the purge, the forget and the revocation hold; nothing dispatched; a phone and a Mac client pair again and a `held` message waits |
| The owner, on the host, before L20a connects an account | A verified nightly set, the three groups typed back and a passed light test, shown by the `backup` row of "Set up"; the loss checklist read and the list copied off the host. The owner's own drill with the key from paper follows within 7 days of the first account; both are recorded in `PROGRESS.md` |

## Security requirements

| Id | How |
|---|---|
| SEC-005, SEC-147, SEC-172 | Rules 17 to 21, 30, 31, 38 and 39; every purge, forget, revocation, retired key and switched-off host approval is a ledger line before it takes effect elsewhere and is applied before a signature is taken; a client's entry counts only with the daemon's proof. ST-80 |
| SEC-101 | Rules 7, 20, 21 and 27; ST-41's restore half |
| SEC-100, SEC-115 to SEC-117 | Manifests, journal, report, ledger and logs hold ids, counts and digests, and no key or text. Each run, prune, keep, test and restore is an audit row; the chain is checked at `verified`; row `restore` |
| SEC-122 | Rules 2 to 12, 15, 16 and 21. The recovery key is on paper only; the working key is in the Keychain and in no set; no cache row is in a set; the last verified set goes only on the owner's word. ST-81 |
| SEC-123, SEC-126, SEC-158, SEC-159 | Rules 22 to 26, 30 to 32, 39 and 41; ST-48, ST-70 (e). Pairing again wipes nothing on a client. After a rollback a key ended because Xinu Host appeared stays ended |
| SEC-173 | Rules 20, 23 and 24; ST-81 |
| SEC-124, SEC-150 | Rules 28, 29 and 40; the last two rows of the gate |
| SEC-125 | Rules 35 to 37; the restore report names every account and secret to enter again |

## Audit notes

1. Restore an old set beside a live copy and resume both. Try to get one message sent twice or one trigger fired twice.
2. Purge during a run; look for the canary in every set, in `backup/`, in the ledger and after a kept set's restore.
3. Truncate, reorder and forge the ledger and a manifest at the destination. Forge a proof from a stolen client.
4. Look for `M`, the bundle or a plain snapshot on disk after a run, a crash, a failed restore and a drill.
5. Kill the restore around rule 24: look for a second epoch change, a second migration, an early listener.
6. Roll back over a dropped key and try to get one signature of it accepted, at xinud and at the helper.
7. Make every new set fail for 40 days and try to lose the last good one.

## Defaults for open points

| Point | Default |
|---|---|
| The host can open its own sets | Needed by rules 9 and 28. SEC-122 is read as: the recovery key never rests on the host |
| Sealing | `age`, one X25519 recipient, through a permissive streaming library; a MAC because age alone proves no origin |
| Drafts after a restore | Open ones expire: one may have been sent after the set was taken |
| Spending between the set and the loss | Not booked, and the report names the gap |
| A deletion at the service that this system never saw | The message returns with the set and leaves when its 90 days end; the service cannot be asked. The report says so, and the owner can purge the chat |
| Triggers missed in the gap | Lost, by rule 25; R-084's "never dropped" does not cover a restore. L19b and L20a treat a missing cursor as a baseline |
| Key change; light test time | "The Paper Is Lost…" beside the drill makes a new key, kept only once three groups were typed back. A new key means a new destination folder, the old sets stay, L80 seals its items to the new `vault.recovery_pub`, and rule 40 afresh for further accounts; Sunday 04:30 local |
| "Keep" in Xinu Host | Local authentication, purpose `backup_keep`: a kept set holds what a purge removed |

## Part 5: the owner's export

Decided on 2026-12-24 (CHANGES 620 to 624, R-532 and R-533). Built after part 4, once L36a is merged. It is rule S3 made exact.

**What it is for.** The owner keeps everything of one space, readable without Xinu Bot, also years after it was retired. It is no backup: nothing restores from it, and an importer that reads one is not part of this lane.

### In the owner's hands

1. "You", "Export", and the space. One sentence says what comes along and how large it is, one says what does not. There
   is nothing to choose: all of the space goes, and only that space.
2. The device makes an **export key** and shows it once, with "Copy" for a password manager. It has the form of the
   recovery key, 14 groups of four with a check. Below it stands "Your recovery key opens it too." So the paper that the
   owner has already is enough, and nothing need be written down. Without a recovery key the line is "Write this down.
   Without it nobody can open the export, not even Xinu Bot."
3. Face ID or Touch ID signs. The host packs; the owner may go on chatting or close the app.
4. When it is ready, the card on "You" and the page say so, and the system's own sheet asks where to keep the file.
5. "Open an Export…" in Xinu Host, or `xinu export open`, asks for the file, the key and an empty folder, and leaves
   plain files there, with `Start Here.html` on top.

The key is made and not chosen, because a phrase that somebody thinks up can be guessed from a file that lies in a cloud
folder for years. A device sends only the public half. So the key is in no request, no outbox, no log and no backup, and
the daemon cannot open the export that it has just made.

**The second lock (R-532).** The export is sealed for the export key and for a pair that follows from the recovery key.
The host has the public half of that pair alone, and never uses the lock of the backups for it. An export opens with the
recovery key of the day it was made: a new recovery key does not open an older one, and the page of the export and the
page that makes a new recovery key both say so.

### Interfaces

| Route | Body and answer |
|---|---|
| `GET /exports/preview?space=` | `{ threads, messages, files, facts, notes, size, leftOut: LeftOut[], recovery?: Recipient }`, `size` in bytes and rounded up, `recovery` when a recovery key exists, `short` the bytes that are missing on the host. It works on a copy of the database, as the export does, and leaves none |
| `POST /exports` | `{ space, recipients: { key: Recipient, recovery?: Recipient }, authority }` to `{ exportId }`. `authority` is an own approval of the kind `export` over `{ space, recipients }`: it holds for this space and these locks alone. `conflict` when `recovery` is not the one that the host has now, or is missing while it has one |
| `GET /exports` | `{ exports: ExportState[] }`: what this device asked for, the newest first, so that an app that was closed finds it again |
| `GET /exports/{id}` | `ExportState` |
| `GET /exports/{id}/file` | The sealed bytes, for the device that signed; `Range: bytes=<n>-` goes on where a line broke. The answer is signed for by the SHA-256 of the whole file, which `ExportState` has too |
| `POST /exports/{id}/saved` | `{ sha256 }` once the device has written the file and read it back. Ends the export; the host deletes its copy |
| `DELETE /exports/{id}` | Stops it or deletes its copy |

```ts
interface ExportState {
  id: string; space: string; at: number;
  state: 'waiting' | 'making' | 'ready' | 'saved' | 'stopped' | 'failed';
  done?: number; size?: number; sha256?: string;       // of the sealed file
  why?: 'disk_full' | 'purged' | 'expired' | 'owner' | 'damaged' | 'restored' | 'error';
  short?: number;                                      // with disk_full: the bytes that are missing
  leftOut: LeftOut[];
}
interface LeftOut { what: LeftOutKind; n?: number }     // counts, and never a name or a word of it
type LeftOutKind = 'vault_values' | 'other_spaces' | 'not_known_of_which' | 'private_chats' | 'forgotten'
  | 'lost_files' | 'sign_ins' | 'permissions' | 'log' | 'working_copies';
```

- Event `export.state` with an `ExportState`. The table `exports` (migration 0049) has
  the public locks, since an export is made again without the device; it holds no content and is in every set. An export that
  was open when its set was made ends as `restored` in a restore. The folder `exports/` is in none.
- Export key: 32 random bytes, written by `writeKey`; the age identity follows from it with HKDF under the label
  `xinu-export/age/v1`. The check has a label of its own too, so that the program knows which
  of the two keys was typed. TypeScript and Swift share `proto/vectors/export-v1.json`. `Letters`, `KeyForm` and the derivation
  move from the package of Xinu Host into the shared package `XinuProtocol`, for the phone.
- The second lock: an X25519 pair that follows from the recovery key with HKDF under the label
  `xinu-export/recovery/v1`. Xinu Host makes it in the same moment as the pair of the backups and as `vault.recovery_pub`,
  and the daemon keeps the public half as `export.recovery_pub` in `meta`, which is in every set. An installation whose
  recovery key is older than this gets it the next time the whole key is typed, and until then its exports have one lock.
- CLI: `xinu export open <file> <folder>` reads the key from the terminal without showing it, or from standard input,
  and never from an argument. It needs no running daemon and no data folder. It takes either key. `xinu export key` prints either
  one in the form of the program `age`, for whoever wants to open the file without Xinu Bot.

### Format, version 1

`<Name of the product> <space> <date>.tar.age`: an age file (X25519) around a tar archive. Both are open formats with
programs of their own, so nothing of ours is needed to open it. The archive is written as a stream into the seal, so no
plain archive ever lies on a disk.

| In the archive | What it holds |
|---|---|
| `Start Here.html` | What this is, of which day, the list of chats, and what was left out, in plain words |
| `Chats/<title>.html` | Each talk of the space, also archived ones: messages, pictures in their place, cards as they ended |
| `What I Know.html` | The facts of the space with their dates, and what replaced what |
| `Notes/` | The files of `home/` that belong to the space, as they are now, without their history |
| `Files/<date> <name>` | What was sent, received or made in the space |
| `data.json` | The same once more for programs, with `version: 1` |
| `inventory.json` | Each file of the archive with size and SHA-256, and `leftOut`. It stands last |

- A page holds no script and loads nothing from outside: every text is escaped, and a policy in its head forbids both.
- A name in the archive is made from what the owner called it, without path marks, control characters or marks that turn
  the direction of writing; two equal names get a number.
- `Start Here.html` and the pages follow `docs/design/DESIGN.md`, light and dark, and can be printed.

### Rules

| # | Rule |
|---|---|
| E1 | **Only the owner.** The route asks for a device that may approve and for its signature. No tool, no routine and no bot has a way to it, and `exports/` lies in no folder that a tool reaches. |
| E2 | **A list decides.** Every table and folder is "in", with the way its space is found, or "out", with the reason. A new one that is in neither turns `export.tables` red, as with the sets. |
| E3 | **One space.** A row goes along when its own space is the chosen one **and** its labels name no other. What names another space is left out and counted. A fact about the owner that belongs to all spaces goes along when it was learnt in this space or typed by the owner there; any other is counted as `not_known_of_which`. A fact whose origin is not known goes into the export of Personal and is counted so in every other, so that the exports of all spaces together hold every fact (R-533). |
| E3a | **A chat that is private to one device** goes along only when that device signs; for any other it is counted as `private_chats`. |
| E4 | **Never in it:** a vault value or envelope, a key, a cookie, a sign-in, a grant, a setting, the log, vectors, caches, earlier versions of files, what a model was sent, and what is forgotten or purged. Where a message has a stand-in for a vault item, the export has the words of the stand-in. What was forgotten is looked for by its words too, in names of files, cards, subjects of facts, handles, titles and paths, and a message that stays out leaves none of its files behind. The bytes of a file are not opened for that. |
| E5 | **It says what is missing.** The preview, `Start Here.html` and `inventory.json` carry the same `leftOut`, with counts. A file that is lost or damaged is named in its message as lost, and does not stop the export. |
| E6 | **One moment.** It is made from the same cleaned copy of the database as a set, by the same worker, with the same limits on pauses. One export at a time; a backup and an export wait for each other. |
| E7 | **A purge during it.** Each purge and each forget of anything while an export is `making` throws away what is written and starts it again from a new copy, three times at most; then it is `failed / purged` and says so. One that is `ready` and not yet saved is deleted and made again in the same way. The signature covers that, for 24 hours. |
| E8 | **A purge after it.** The host has no hold on a saved file. The card of a purge says "An export of <date> may still have this" when one of that space was saved after the thing came. |
| E9 | **A kill.** What lies in `exports/` at a start is deleted. An export that was `making` begins again by itself within its 24 hours; one that was `ready` too. Nothing half-made is ever offered. |
| E10 | **A full disk.** Before it starts it needs the size of the preview, half as much again and the floor that a backup keeps free, else `disk_full` with the number that is missing. When the disk fills up on the way, the part is deleted and nothing else has suffered. The device looks at its own space before it fetches, and deletes a part that it could not finish. |
| E11 | **It goes away.** The host deletes its copy when the device has said `saved`, after 24 hours, on `DELETE`, or when the device that signed is revoked. |
| E12 | **After a restore** nothing is exported before the owner has resumed, and with a missing ledger not before rule S2 is met. The answer is `conflict` with the reason. |
| E13 | **Opening.** The export key and the recovery key both open it. The key is checked by its own check first: "One character is wrong". Then against the file: "This key belongs to another export", or for a recovery key "This export was made with an earlier recovery key". Each part is checked as it is read, and the inventory at the end. It writes into a new folder beside the chosen one and gives it its name only when all is right, so a wrong key, a changed byte, a file cut short, a full disk or Ctrl-C leaves nothing behind. What a killed process had to leave is deleted by the next opening beside it. It refuses a path that leads out, a link and anything but plain files and folders, and marks files as downloaded, so that macOS asks before it opens a program. |

### Tests to write first

| Test | Proves |
|---|---|
| `export.contents` (whole daemon, **gate**) | Two spaces that were both used, a vault item in each, a forgotten and a purged fact: the export of one opens in an empty folder without a daemon, holds each message, file, fact and note of that space, and not one canary of the other space, of the vault, of a key, a cookie, a grant, the log, a vector or a forgotten thing, neither in its pages nor in `data.json`; `leftOut` counts exactly those |
| `export.tables` | Each table and folder is in or out |
| `export.signed`, `export.never_by_bot` | No signature, one for another space or another key, one used twice, a revoked device, a device without an approval key: refused. No tool reaches a route or the folder |
| `export.key` | The shared vectors in both languages; a typing error, the key of another export and a later recovery key each get their own sentence; the key is in no request, log, event, table or argument |
| `export.two_keys` | One export opened with the export key and with the recovery key, by our program and, through `xinu export key`, by the plain library for age; a new recovery key does not open it; with no recovery key there is one lock; a signature over other locks than those asked for, or over an old recovery key's, is refused; the lock of the backups opens no export, and the lock of the exports opens no set |
| `export.every_fact` | Facts learnt in each space, typed by hand, of all spaces and of unknown origin: the exports of all spaces together hold every one that is not forgotten, and none holds one of another space |
| `export.damaged` | A byte changed at every place of a small file, a file cut at every length, a part exchanged with one of another export: nothing is left in the folder |
| `export.purge_during`, `export.purge_after` | E7 with a purge at each step, and E8, with the real purger |
| `export.kills` | Killed at each step of the making, the fetching and the opening |
| `export.disk_full` | Full at the start, in the middle and at the device; a backup that night still works |
| `export.after_restore` | E12 |
| `export.hostile` | Names with paths, marks of direction and 300 characters; HTML and scripts in messages and titles; an archive made by somebody else with links and paths that lead out |
| `export.other_programs` | The `tar` of the system and the plain library for age open it, without a line of ours |
| `export.large` | 200,000 rows and 1 GB: time, memory, longest pause of the daemon |
| `ExportUITests` | On the phone and the Mac: the preview, the key once, the signature, the card, the save, and each failure in one sentence |

### What it does not do

It sends the export nowhere by itself, makes none on a schedule, and restores nothing. A share with somebody else is the
owner's own act with the file and the key.

## For other lanes

| Lane | What this lane saw |
|---|---|
| L36, L37, L38 | Rows of trackers, people and wiki pages go into `data.json` of an export and have no page of their own there yet |
| L11 | `bots` held the main thread for 470 ms in one go at the start of a daemon with 200,000 messages and 2,000 files (2026-12-24, on a loaded Mac). It is not the backup's work, and nothing answers meanwhile |
