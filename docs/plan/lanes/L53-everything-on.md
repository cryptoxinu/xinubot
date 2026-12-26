# L53. Everything on: the manifest and the "Permissions" guide

| | |
|---|---|
| Phase | 2, before L42b: the choice "Full access" is offered only once this lane is merged |
| Size | M |
| Needs | L06, L08, L09b |
| Unblocks | L42b; every later lane adds its rows here |
| Branch | `lane/L53-everything-on` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner's one choice "Full access" (R-163) turns on exactly what its sheet showed, and stays that even when a later
version brings more. One window in Xinu Host walks the owner through what macOS insists on asking itself, in a fixed
order, with a check beside each row. There is no second switch.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-118, R-122, R-153, R-154, R-163, R-196, R-265
- `04-security.md` SEC-059, SEC-195, SEC-244 to SEC-246; ST-99, ST-127
- `07-contracts.md` sections 2 (`policy_items`), 4 (`GET /setup`), 8 (`system.health`), and section 13 (the names of
  this lane and of L42)
- `06-verification.md` section 3 (the row on "Permissions")
- "Interfaces" of L06 (`policy_items`, signed settings checked at every use), L08 (the switches, `system.health` with
  `namespaces[]`, the list "Dates", the supervisor's restart, the local Stop), L09b (the screen "Set up"), L42b (the
  item `full_access` and its sheet)

## In scope

- The manifest of what full access turns on, its build check, the kept old manifests, and the port the sheet reads.
- The check at every use that an operation is in the signed manifest.
- The window "Permissions" in Xinu Host, the row `permissions` of "Set up", the notice for a newer manifest.

## Out of scope

| Do not add | Owner |
|---|---|
| The choice "Full access" or "Ask first", its sheet, its signature, reach, the kinds of recipient | L42b (R-163) |
| A namespace's own code and probe | The lane of that namespace; it registers both here |
| Any way to give a system permission without the system's dialog; a request for one from the daemon | nobody |

## Interfaces

**Files** `daemon/src/access/manifests/<digest>.json`, in the signed build, never edited: the present manifest and
every one a release has shipped before.

```ts
interface Manifest { id: number;                       // rises by one; never used again
  on: OnRow[]; never: { what: string; rule: string }[] }
type OnRow =                                           // rowId is fixed for good; a row that changes gets a new one
  | { rowId: string; kind: 'operation'; tool: string; operation: string; reach: 'own' | 'others'; effect: string; lane: string }
  | { rowId: string; kind: 'namespace'; namespace: string; machines: 'host' | 'node' | 'both'; lane: string }
  | { rowId: string; kind: 'default'; key: string; value: JsonValue; lane: string };
interface AccessManifest {                             // port
  current(): { digest: string; manifest: Manifest };
  byDigest(d: string): Manifest | undefined;
  covers(signedDigest: string, tool: string, operation: string, reach: string): boolean;   // called at every use
  wordsFor(row: OnRow): string;                        // fixed text of the build
  added(fromDigest: string): OnRow[] }                 // what the present manifest has that the signed one has not
```

The item `full_access` of L42b carries `manifest`, the digest the owner saw. This lane decides nothing about an
action: `covers` is one more condition in L06's evaluation of full access.

**Helper, Swift** (`apps/mac/Packages/Permissions`): `PermissionRow` (`id`, `title`, `why`, `order`, `needsRestart`,
`manual`), `PermissionProbe`, `PermissionRegistry.register(row, probe, request)`. A request is a call inside Xinu
Host from its own window. It is not an operation of the helper channel, so nothing outside the app can make one. The
daemon reads states from `system.health`, as it does today.

**Route** `GET /setup` gains the row `permissions`: `done` when every row that a namespace in force needs is granted
on the host; otherwise `next` with the count.

**Notice** of the kind `access_new`: the added rows in words, "Turn on" (one signature of the same choice, for the
present digest) and "Not now".

**Module** `access`: provides `AccessManifest`; requires `policy`, `toolRegistry`.

## Behaviour

### The manifest
1. `pnpm check` fails when a registered tool operation or helper namespace is in neither `on` nor `never`; when a
   row names something that does not exist; when two rows cover the same operation; when a manifest that was shipped
   differs from its file; and when an `id` is used twice.
2. A row is one operation with its reach and effect as registered. If either changes, or the operation takes on a
   new target, the row gets a new `rowId`: it is then a new row.
3. The sheet of full access shows "What this turns on" and "What stays off" from the present manifest, in words
   fixed in the build. The signature names its digest.
4. At every use under full access, `covers` looks the operation up in the manifest of the signed digest. What is not
   there behaves as under "Ask first". A digest the build does not hold covers nothing.
5. A newer manifest raises one `access_new` notice with only the added rows. Signing it replaces the digest. Going
   back to an older build keeps what that build's manifest and the signature both hold.
6. A `default` row sets only the first choice a sheet offers.
7. A switch that is off at the Mac, a revoked device or node, a setting "always ask" or "block", and a hard block
   hold whatever the manifest says.

### The "Permissions" window
8. One window of Xinu Host on each Mac, opened from "Set up", from the menu-bar item and from a failed health check.
9. Rows stand in the order of R-196, point 5. Only rows that an installed namespace needs are shown.
10. Each row has a title, one sentence on what it is for, a state and one button. Only the button raises the
    system's dialog or opens the right pane of System Settings (SEC-059).
11. After a button the row reads its probe once a second for at most 60 seconds, and again when the window comes to
    the front. No probe raises a dialog. With the window closed only L08's health check reads states.
12. A restart of the helper is offered once after the rows that need one, and the screen says how many it took. The
    supervisor of L08 restarts it; runs wait and resume.
13. Full Disk Access is last, is marked as set by hand, and is shown only when an installed namespace needs it.
14. A row the system reports as denied says where to change it and is not asked again by our code. A state that
    cannot be read is "unknown" and counts as missing.
15. There is no "grant all" button.
16. **Stop.** The local Stop of Xinu Host works while the window is open and during an offered restart, without the
    daemon. It ends all work, a restart included, and nothing starts again by itself. It takes no permission back.
    The window names the three stops apart: of a run, of a job, of everything.
17. The iPhone app asks for each of its own permissions at first use and for none at launch.

## Files

```
daemon/src/access/{index,manifest,covers,words}.ts   daemon/src/access/manifests/   daemon/test/access/
tools/src/manifest-check.ts
apps/mac/Packages/Permissions/Sources/{Registry,Rows,Probes,GuideModel}.swift   apps/mac/XinuHost/PermissionsWindow.swift
apps/shared/Packages/XinuFeatures/Sources/Setup/PermissionsRow.swift
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `manifest.complete` | unit, in `pnpm check` | A missing operation, an unknown row, an overlap, a changed shipped manifest and a reused `id` each fail |
| `manifest.snapshot` | integration | Signed at manifest n; in n+1 an operation became wider, one is new and one changed its reach: each asks as under "Ask first" until n+1 is signed; one notice with only the difference (ST-127) |
| `manifest.rollback` | integration | An older build with a newer signed digest covers nothing it does not hold |
| `manifest.local_wins` | integration | Each case of rule 7 holds under full access |
| `manifest.never` | integration | Each row of `never` under full access is still asked, blocked or the owner's own act |
| `guide.order` | unit, Swift | Rows in the order of R-196 for five sets of installed namespaces |
| `guide.only_the_button` (`GuideWindowTests`, on GitHub's Mac) | UI, Mac | Opening the window and every probe raise no dialog; nothing on the helper channel can raise one |
| `guide.denied`, `guide.unknown` | unit | A denied row is not asked again; an unreadable state counts as missing |
| `guide.stop_in_restart` | UI, Mac | Stop during the offered restart leaves everything stopped, a node job included |
| `guide.old_press` | unit, Swift | The minute begins with the press; a refusal, the end of the minute and five minutes before a new start each end it; an answer that comes later turns nothing on |
| `access.never` | integration | The real tools of bots and of the house under full access: each row of `never` that has a tool here asks |
| `setup.row` | integration | `GET /setup` shows `permissions` as `next` with the count, then `done` |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area access`, `swift test` for `Permissions`, UI tests | Local and pull request | All green |
| `pnpm check` | Pull request | Green, with `manifest.complete` in it |
| With the owner, on the host: the rows of Phases 1 and 2 (notifications, start at login, the folders, Full Disk Access only if installed) | Local | At most 8 minutes and 14 taps on our own controls; every check true; no dialog before its button. System dialogs, rows of later lanes and restarts are counted and reported apart |
| Idle cost | Local | With the window closed: 0 probes beside L08's health check |
| `pnpm test:area policy` with ST-99 and ST-127 | Pull request | Green |

## Security requirements

| Id | How |
|---|---|
| SEC-059 | Rules 10, 11 and 15; a request is no operation of the channel; `guide.only_the_button`. |
| SEC-195 | This lane adds one condition to L06's evaluation and removes none. |
| SEC-244 | Rules 1 and 2; `manifest.complete`. |
| SEC-245 | Rules 3 to 5; `manifest.snapshot`, `manifest.rollback`. |
| SEC-246 | Rules 7 and 16; `manifest.local_wins`, `manifest.never`, `guide.stop_in_restart`. |

## Audit notes

1. Widen an operation without a new `rowId` and see whether the check or the snapshot test catches it.
2. Raise a system dialog from the daemon, a node, a second local process, a probe.
3. Sign n, install n+1, go back to n, forward to n+2.
4. Deny a permission, grant it by hand, take it away while a run uses it.

## Defaults for open points

| Point | Default |
|---|---|
| A permission the system took away after an update | The row returns to "missing" and the health check raises one notice |
| Input Monitoring | A row, in the order after Screen Recording, only if the desktop engine of E4 needs it |
| Rows of a namespace that a later lane installs | They appear with that lane; its gate counts their taps |
