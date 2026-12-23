# L53. Everything on: the list and the "Permissions" guide

| | |
|---|---|
| Phase | 2 |
| Size | M |
| Needs | L06, L08, L09b |
| Unblocks | nothing; every later lane adds its rows here |
| Branch | `lane/L53-everything-on` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner's one choice "Full access" (R-163) really turns everything on. Code keeps the list of what "everything" is,
so that the sheet can say it in words and no tool is forgotten; and one screen in Xinu Host walks the owner through
what macOS insists on asking itself, in a fixed order, with a check beside each row. There is no second switch.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-118, R-122, R-153, R-154, R-163, R-195, R-196
- `04-security.md` SEC-059, SEC-060, SEC-195, SEC-244 to SEC-246; ST-99, ST-127
- `07-contracts.md` sections 2 (`policy_items`, the key `full_access`), 4 (`GET /setup`, `GET /policy`,
  `POST /policy/pending`, `POST /policy/confirm`), 8 (`system.permissions`, `system.permission_request`), 11 (the rows
  on "Permissions")
- `06-verification.md` section 3 (the rows on set-up)
- "Interfaces" of L06 (the sheet of full access, `policy_items`), L08 (the switches, permission health, the list
  "Dates", the supervisor's restart), L09b (the screen "Set up")

## In scope

- `everything.json`, its two lists, its build check and the port that gives the sheet its rows.
- The screen "Permissions" in Xinu Host: rows, order, buttons, checks, the one restart.
- The row `permissions` of "Set up" in both apps, and the notice "New since you chose full access".
- The order in which the iPhone app asks for its own permissions.

## Out of scope

| Do not add | Owner |
|---|---|
| The choice "Full access" or "Ask first", its sheet, its signature, reach, the kinds of recipient | L06, L09a, L09b (R-163) |
| A namespace's own code and its own check function | The lane of that namespace; it registers both here |
| The "Apps" screen, an app's home, Acrobat's script file | L50a |
| Any way to give a system permission without the system's dialog; a profile; a change to the system's privacy store | nobody |

## Interfaces

**File** `daemon/src/access/everything.json` (in the signed build; never edited at run time):

```ts
interface EverythingList {
  version: number;                                   // rises with every change of `on`
  on: OnRow[];                                       // what full access turns on
  never: { what: string; rule: string }[];           // what it does not, with the rule that says so
}
type OnRow =
  | { kind: 'tool'; tool: string; operations: string[]; reach: 'own' | 'others'; lane: string }
  | { kind: 'namespace'; namespace: string; machines: 'host' | 'node' | 'both'; permissions: PermissionId[]; lane: string }
  | { kind: 'app'; bundleId: string; lane: string }
  | { kind: 'default'; key: string; value: JsonValue; lane: string };    // such as the first choice "By itself"

type PermissionId = 'notifications' | 'login_item' | 'accessibility' | 'screen_recording' | 'input_monitoring'
  | `automation:${string}` | 'folders' | 'calendars' | 'reminders' | 'contacts' | 'full_disk'
  | `app_step:${string}`;

interface AccessList {                               // port, provided by this lane
  list(): EverythingList;
  wordsFor(row: OnRow): string;                      // fixed text from the build, never a model's
  newSince(version: number): OnRow[];
}
```

The item `full_access` of L06 gains `listVersion`. A row of `on` takes effect only through L06's ordinary evaluation:
this lane decides nothing about an action.

**Helper, Swift** (in `apps/mac/Packages/Permissions`):

```swift
struct PermissionRow { let id: String; let title: String; let why: String; let order: Int
  let needsRestart: Bool; let manual: Bool }                       // manual: set by hand in System Settings
protocol PermissionProbe { func state() async -> PermissionState }   // granted, denied, notAsked, needsRestart, unknown
enum PermissionRegistry { static func register(_ row: PermissionRow, probe: PermissionProbe, request: @escaping () async -> Void) }
```

`system.permissions` returns every row with its state; `system.permission_request` (`id`) is accepted only from the
"Permissions" window of Xinu Host on that Mac, never from the daemon.

**Route** `GET /setup` gains the row `permissions` after `access`: `done` when every row a namespace in force needs is
`granted` on the host; `next` otherwise, with the count that is missing. A paired Mac shows its own count on the
"Apps" screen and in its own Xinu Host.

**Card** `notice` of the kind `access_new`: the new rows in words, "Turn on" (one signature for the new `listVersion`)
and "Not now".

**Module** `access`: provides `AccessList`; requires `policy`, `toolRegistry`, the helper client.

## Behaviour

### The list
1. `pnpm check` fails when a registered tool operation, a helper namespace or an app of the route table is in neither
   `on` nor `never`, and when a row names something that does not exist.
2. The sheet of full access shows "What this turns on", grouped as tools, this Mac, your other Macs and apps, from
   `wordsFor`; and "What stays off" from `never`. The text is fixed in the build.
3. The signature covers `listVersion`. With a lower version in force, rows that came later behave as under "Ask
   first", and one `access_new` notice is raised for each new version, never one for each row.
4. Under "Ask first" the list changes nothing; each thing keeps its own switch.
5. A `default` row sets only the first choice a sheet offers. It changes no stored setting.

### The "Permissions" screen
6. It is one window of Xinu Host on each Mac, opened from "Set up", from the menu-bar item and by the row of a
   failed permission health check.
7. Rows stand in the order of R-196, point 5. Only rows that a namespace installed on this Mac needs are shown.
8. Each row has a title, one sentence on what it is for, a state and one button. The button raises the system's own
   dialog or opens the right pane of System Settings, and nothing else does (SEC-059).
9. After the button the row polls its probe once a second for at most 60 seconds, then on the window's return to the
   front. No probe runs while the window is closed, except the daily health check of L08.
10. Accessibility and Screen Recording come before one restart of the helper, which the screen offers once, after
    both. The supervisor of L08 restarts it; runs wait and resume.
11. **Automation.** For each app on the "Apps" list the row starts that app hidden, sends one harmless Apple event
    so that the system asks, and quits the app if the guide started it. An app that is not installed has no row.
12. **Folders.** The row opens the system's panel; the owner picks. Nothing is asked for a folder the owner did not
    pick.
13. **Full Disk Access** is last, is marked as set by hand, and shows where to click. It is asked for only when a
    namespace that needs it (L23) is installed.
14. A row that the system reports as denied says how to change it in System Settings. It is never asked twice by
    our own code.
15. Where the system asks again from time to time, as it does for screen recording, the row shows the next date
    from the list "Dates" (R-122).
16. A row whose state cannot be read says "unknown" and counts as missing.
17. The screen holds no "grant all" button: the system would stack its dialogs and the owner could not tell them
    apart.
18. The pass is measured: taps on our own controls and time from the first button to the last check.

### The iPhone
19. The app asks for notifications when the first card could be pushed, for Face ID at the first signature, for the
    camera at pairing, for the local network at the first connection, and for the microphone and speech at the first
    use of voice. It asks for nothing at launch.

## Files

```
daemon/src/access/{index,list,words}.ts   daemon/src/access/everything.json   daemon/test/access/
tools/src/everything-check.ts
apps/mac/Packages/Permissions/Sources/{Registry,Rows,Probes,GuideModel}.swift   apps/mac/XinuHost/PermissionsWindow.swift
apps/shared/Packages/XinuFeatures/Sources/Setup/PermissionsRow.swift
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `everything.complete` | unit, in `pnpm check` | A fixture tool, namespace and app missing from both lists each fail the check; an unknown row fails |
| `everything.words_fixed` | unit | Every row has words from the build; a row name with markup is shown as text |
| `access.version` | integration | With `listVersion` 3 signed and the list at 4: the new rows ask as under "Ask first"; one notice; one signature turns them on (ST-127) |
| `access.never` | integration | Each row of `never` under full access: still asked, blocked or the owner's own act, as its rule says |
| `guide.order` | unit, Swift | Rows in the order of R-196 for five sets of installed namespaces |
| `guide.no_prompt_before_button` | UI, Mac | Opening the window and every probe raise no system dialog; only a button does |
| `guide.restart_once` | UI, Mac | One restart is offered after Accessibility and Screen Recording, and a run in progress resumes |
| `guide.denied`, `guide.unknown` | unit | A denied row explains and does not ask again; an unreadable state counts as missing |
| `setup.row` | integration | `GET /setup` shows `permissions` as `next` with the count, then `done` |
| `phone.asks_at_use` | UI, iPhone | No system dialog at first launch; each appears at its first use |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area access`, `swift test` for `Permissions`, UI tests | Local and pull request | All green |
| `pnpm check` | Pull request | Green, with `everything.complete` in it |
| With the owner, on the host, a fresh user account | Local | At most 8 minutes and 14 taps on our own controls; every row's check true; no dialog before its button |
| The same on a second Mac | Local | At most 5 minutes and 9 taps |
| Idle cost | Local | With the window closed: 0 probes beside L08's daily health check |
| `pnpm test:area policy` with ST-99 and ST-127 | Pull request | Green |

## Security requirements

| Id | How |
|---|---|
| SEC-059 | Rule 8, rule 17, `guide.no_prompt_before_button`; `system.permission_request` is taken only from the local window. |
| SEC-195 | This lane changes no evaluation: a row is on only through L06. |
| SEC-244 | Rule 1: nothing is on that the list does not name, and nothing is left out of both lists. |
| SEC-245 | Rules 2 and 3: fixed words; the signature names the list's version; later rows wait for a new signature. |
| SEC-246 | `never` is tested row by row under full access (`access.never`). |

## Audit notes

1. Add a tool in a branch and try to have it on under an older signed version.
2. Call `system.permission_request` from the daemon, from a node and from a second local process.
3. Look for a row whose words come from anything but the build.
4. Deny a permission, grant it by hand, revoke it while a run uses it.

## Defaults for open points

| Point | Default |
|---|---|
| A permission the system removed after an update | The row returns to "missing" and the health check raises one notice |
| Input Monitoring | A row only if E4's engine needs it |
| An app installed after the pass | Its Automation row appears; the menu-bar item shows the count |
