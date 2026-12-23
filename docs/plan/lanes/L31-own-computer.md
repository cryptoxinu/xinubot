# L31. The agent's own computer

| | |
|---|---|
| Phase | 6 |
| Size | M |
| Needs | L07, L16; the macOS guest tier also L29, L30 |
| Unblocks | the executable plug-in parts of L28b |
| Branch | `lane/L31-own-computer` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The agent gets a computer of its own in three weights. Tier 1, the sandboxed workspace, exists from L07. This lane can
add tier 2, a Linux container, the only place where untrusted code may run, and with it the executable parts of
plug-ins; and tier 3, a macOS virtual machine in which the agent uses Mac apps. Each tier is built only when a real task
has failed without it. Until then untrusted code and a request for the guest are refused in plain words, and nothing
takes their place.

### When this lane is opened
Each tier is opened by itself (R-126). A row stays `todo` until this is recorded:

| Step | Who | What |
|---|---|---|
| 1 | the owner | Names a real task that failed, not a wish. Container: a run that ended in `unsupported` or `sandbox_unavailable`. Guest: a desktop task that no node could do |
| 2 | the designer | Writes run id, date, error code and why no other way served into the git-ignored `docs/build/on-demand.md` |
| 3 | the designer | Puts one neutral sentence, the tier and the date in the note of the row in the public `PROGRESS.md`, with no name, account or content, and opens it |

For the guest the owner also confirms Apple's licence terms first (rule 21). The tier that was not named is not built:
its rules, tests and gate rows do not apply. A row with no such task at the Phase 6 gate becomes `dropped`. L33 and the
soak never wait for it.

## Read first
Only these. Do not load the rest of the plan.
- `02-architecture.md` section 3.3 ("One way out") and, in section 10, "The agent's own computer"; `03-decisions.md`
  D31, D32
- `04-security.md` SEC-075, SEC-077, SEC-080, SEC-083 to SEC-087, SEC-107, SEC-122, SEC-127, SEC-128; ST-34, ST-36,
  ST-59; section 6, items 2 and 9
- `06-verification.md` section 4.3 and the Phase 6 row of section 6
- `07-contracts.md` sections 2 (`leases`, `blobs`, `actions`), 6 (`shell`), 7 (`ActionContent`, `Labels`), 9
  (`unsupported`, `sandbox_unavailable`, `lease_limit`, `disk_low`), 11 (disk floor, quotas), 12 (`workspaces/`,
  `quarantine/`, `extensions/`, `runtimes/`, `vm/`)
- `08-rulings.md` R-005, R-020, R-022, R-023, R-027, R-042 (the paragraph on images), R-063, R-066 to R-068, R-101,
  R-106, R-126
- "Interfaces" of L07 (`shell.run`, `Workspace`, `CommandReport`, `labels.json`), L16 (`EgressProxy.issue`), L27
  (scripts of a skill), L28b (`TrustItem`, executable parts), L12 (`Purger.place`), L03 (`ResourceLeases`); for the
  guest tier also L29 (`MachineDirectory`), L30 (nodes)

## In scope
- `ContainerRuntime` with an implementation for a runtime already on the host, and one for hosted Linux CI.
- The rule, in code, that keeps untrusted code out of the workspace and sends it to the container.
- Inputs copied in, results copied out through the blob store, limits, leases, orphan clean-up.
- Running the executable parts of plug-ins (scripts and bundled local servers) and the scripts of imported skills that
  are in no plug-in, both through `PluginRunner`, in the container, with the test that proves they run nowhere else.
  This lane changes their state from `needs_container` to `can_enable` on L28b's trust screen and lifts L27's refusal of
  third-party scripts.
- **Guest tier, only if opened and the preconditions hold:** `VmProvider`, the precondition check, on-demand start, idle
  stop, and the guest as a desktop target.

## Out of scope
- Installing a container runtime or changing its settings on the host. The owner does that.
- The tier 1 sandbox and the first-use ask for a package: L07. Local MCP servers, which run in the workspace sandbox
  once the owner approved them: L28a. Plug-in import, trust screen and pinning: L28b. Plug-in hooks never run anywhere.
- Desktop operations: L29. Pairing: L30. A browser in the container or the guest: L17 owns browsing.
- An Apple Account or messaging in the guest, more than one guest, keeping a guest warm, any cloud machine.

## Interfaces
```ts
// daemon/src/tools/shell/container/
interface RuntimeProbe { present: boolean; running: boolean; name?: string; version?: string; reason?: string }
interface ContainerSpec {
  leaseId: string; runId: string; image: string;         // name@sha256:<64 hex>; anything else is refused
  inputs: { blob: string; path: string }[];              // copied under /work/in
  commandFile: string; cwd: string;                      // L07's command file, copied in and run by the image's shell
  env: Record<string, string>;                           // names from a fixed list; never a secret
  network: 'none' | { hosts: string[] };                 // default 'none'
  limits: { cpus: number; memoryMb: number; pids: number; diskMb: number; timeoutMs: number; outputMb: number };
}
interface ContainerResult { exitCode: number | null; stdout: string; stderr: string; truncated: boolean;
  outputs: { path: string; blob: string; size: number }[]; endedBy: 'exit' | 'timeout' | 'limit' | 'cancel' }
interface ContainerRuntime {
  probe(): Promise<RuntimeProbe>;  run(spec: ContainerSpec, signal: AbortSignal): Promise<ContainerResult>;
  open(spec: ContainerSpec, signal: AbortSignal): Promise<Duplex>;     // standard input and output of a bundled server
  destroy(leaseId: string): Promise<void>;  listOwned(): Promise<{ leaseId: string; startedAt: number }[]>;
}
// what L27 and L28b call for an enabled part; digest is that of the approved item
interface PartRef { extensionId: string; digest: string; item: string; args: string[]; runId: string }
interface PluginRunner {
  runPart(p: PartRef, signal: AbortSignal): Promise<ContainerResult>;     // a script
  openServer(p: PartRef, signal: AbortSignal): Promise<Duplex>;           // a bundled local server, for L28a's client
}

// daemon/src/nodes/vm/, the guest tier
interface VmPrecheck { ok: boolean; checks: { name: 'disk' | 'memory' | 'licence' | 'guest_count' | 'os_support' |
  'keychain' | 'egress'; ok: boolean; have?: string; need?: string }[] }
interface VmProvider {
  precheck(op: 'create' | 'start'): Promise<VmPrecheck>;
  create(): Promise<void>;             // owner-started only, in Xinu Host
  start(leaseId: string): Promise<void>;  stop(): Promise<void>;  destroy(): Promise<void>;
  status(): Promise<'not_configured' | 'stopped' | 'starting' | 'ready' | 'failed'>;
}
```

**Tool.** No new tool. `shell.run` takes `environment`: `workspace` (the default) or `container`, as contracts section 6
says. The result names the environment it ran in. Its effect is still decided by command class.

**Action.** For a container run L07's `target` (`environment`, `cwd`, `envNames[]`, `mounts[]`, `packages[]`, `runs[]`)
has an empty `mounts` and gains `image` (the digest), `inputs[]` (digests) and `hosts[]`. Its result is L07's
`CommandReport`.

**Leases.** A container is `kind = container`, `resource = ctr:<leaseId>`. The guest is `kind = vm`, `resource =
vm:default`. A desktop session in the guest also holds L29's `desktop` lease.

**Modules** (R-101), neither core, each with its tier: `container` provides `containers` and `pluginRunner` and requires
`leases` (L03), `workspace` (L07) and the ports of L16; `vm` provides `vm` and requires `machines` (L29) and `nodes`
(L30). In `work` each clears what a crash left. While `container` is off, the answer is that of rule 4.

**Guest.** It runs Xinu Host too, the same signed app, and pairs as a node through L30, with the role `vm`. Its
`machine` value is its device id. `VmProvider` registers it with `MachineDirectory`, and `prepare()` calls `start`.

**Settings** (`policy_items`, `kind = thing_setting`, in force after a signed `POST /policy/confirm`):

| `key` | `value` |
|---|---|
| `container:image` | the pinned image reference with digest |
| `vm:enabled` | `false` by default |
| `vm:space` | the one space the guest serves, chosen when it is created |
| `vm:licence_confirmed` | the date, and that the owner read Apple's terms for a macOS guest for this use on this Mac |

**On disk.** `runtimes/container/` holds the image archive and its digest record, and nothing of the owner's. `vm/`
holds the guest's files (`content`), mode 0700 and out of Spotlight. Neither is in a backup set. Container inputs and
outputs pass only through `workspaces/<run>/` and `blobs/`.

## Behaviour
### The container tier
| # | Rule |
|---|---|
| 1 | **What must go to the container.** Code decides, never a prompt. Code is untrusted when the program or a file it runs carries the label `untrusted` (a download, an attachment, an unpacked archive, a cloned repository), has origin `imported`, or is a third-party build the owner has not approved. Code the bot wrote in a clean context and packages the owner approved stay in the workspace. |
| 2 | Labels follow copies: a file made from an untrusted file by a tool or an earlier command is untrusted. If the origin of a file is unknown, it is untrusted. |
| 3 | A command that runs untrusted code with `environment: workspace` is refused as `unsupported`, and the message says to ask for `container`. It never runs in the workspace sandbox or on the host. |
| 4 | When a command needs the container and there is none, it returns `sandbox_unavailable` with the reason. |
| 5 | The policy engine still answers for the command itself. The container is not a reason to skip an ask. |
| 6 | **Plug-in parts and imported skill scripts** run only through `PluginRunner`, only if the owner turned on that one item with its own signature and its digest still matches `extensions/<id>/<digest>/`. Having this lane turns nothing on by itself. The files are copied in as inputs. A bundled server lives for one run at most and is reached over its standard input and output. It gets no secret; one that needs a secret stays off and says so. With no runtime present a part answers `sandbox_unavailable`. Hooks are never run, here or elsewhere. |
| 7 | **Runtime on the host.** `probe()` looks for a supported runtime by absolute path and checks that it is signed as expected and runs under the owner's account. A runtime whose control socket another account can use counts as absent, and `reason` says why. |
| 8 | The daemon does not install, start, upgrade or reconfigure the runtime. Not running means `sandbox_unavailable`. |
| 9 | Only containers with this installation's label are listed, stopped or removed. Others on the host are not touched. |
| 10 | **The container.** The image is referenced by digest and its digest is checked before each run. A tag is refused. A changed digest needs the owner's confirmation. Pulling happens on the owner's action, not during a run. |
| 11 | Fixed settings, not reachable from any parameter: non-root user, read-only root file system, all capabilities dropped, no privilege gain, no devices, no host namespaces, no host mounts, no runtime socket. |
| 12 | Inputs are copied in as named blobs. Links, absolute paths and paths that leave `/work/in` are refused. |
| 13 | The container has no network interface except its own loopback. When `network` lists hosts, a small relay in the pinned image listens on that loopback and passes traffic over the exec pipe to the egress proxy, which applies the host list and the private-address block. No route to the host or the local network exists. |
| 14 | Network is part of the approval, which names the hosts. Each listed host is a `site` subject of its own (R-027). When every host has a grant for `shell.run`, the hosts do not ask again; if any has none, the run asks for this run only (`once`) and names the new ones. A lasting grant for a host is added by the owner in Settings, one host at a time, with its own signed `GrantBody` (R-106); no run card mints one. An expired, suspended or revoked grant counts as none. The marks of R-020 still count: a grant without `coversTainted` or `coversDisclosure` does not cover a context that needs it. Rule 5 still decides about the command. |
| 15 | Files under `/work/out` are copied out as blobs that carry `untrusted` and the labels of every input. Only regular files are taken, within the size limit. Nothing is opened or run on the host. |
| 16 | At a limit the container is killed and the result says which limit. Output keeps the head and the tail. |
| 17 | The container is destroyed when the command ends, when the run ends or is cancelled, on pause and on stop. |
| 18 | At start the daemon destroys owned containers without a live lease. A command cut off by a crash is reported as failed. If it had network access its action is `unconfirmed` and the run `outcome_unknown`. |
| 19 | Two containers at most run at once. A third waits until its deadline, then returns `lease_limit`. New containers are refused with `disk_low` under the disk floor, and L03's admission control delays a start under memory pressure. |

### The guest tier
20. It is off until the owner turns it on. Creating it is an owner action at the Mac. No bot tool
    can create, clone or delete it.
21. `precheck` runs before create and before every start. All checks must pass:

    | Check | Create | Start |
    |---|---|---|
    | Free disk | at least 60 GB free before it begins | at least 15 GB free |
    | Memory | host has 24 GB or more | guest memory plus 4 GB available, pressure normal |
    | Licence | the owner's confirmation exists, with a date | the run's space is the guest's space |
    | Guest count | fewer than 2 macOS guests on this Mac, from any tool | same |
    | OS support | host and guest versions supported by Apple's framework | same |
    | Keychain | login Keychain unlocked, if the tool needs it | same |
    | Egress | the guest's only way out is the filtering proxy | same |

22. A failed check names what is missing in plain words, starts nothing and leaves no partial files. There is no
    override setting. If the guest's traffic cannot be filtered, the tier is not offered at all.
23. The guest starts only when a run takes a desktop lease on it, and stops 10 minutes after the last lease. It is never
    started at login, by a schedule on its own, or "to be ready".
24. Shared clipboard, shared folders, host audio, camera, remote login, remote viewing listeners and tool telemetry are
    off, and the start checks each one. If one cannot be turned off the guest does not start.
25. No provider key, connector token or owner account enters the guest. Files go in and out through the daemon, by blob,
    with an approval that names each file.
26. A guest that is missing, stopped by a failed check, or not ready in 180 seconds is reported to the owner with the
    reason. The run waits in `needs_owner` or fails. It is never moved to the host, and a request that named the guest
    is never moved to a node.
27. The guest serves one space. A run of the other space is refused with `policy_blocked`.
28. An image cannot be searched for one item, so the purge card offers to clear the whole image of that space (R-042).
    `destroy()` then removes it with every copy taken after set-up. `vm/` is registered with `Purger.place`
    as `clearOnly`.
29. If the guest dies during an act, L30's offline rules apply. A restart does not repeat the act.
30. Pause stops the guest within 10 seconds and forces it off after that. Dispatch stops first, within 2 seconds.

## Files
- `daemon/src/tools/shell/container/`: `runtime.ts`, `route.ts`, `relay.ts`, `plugin-runner.ts`, one file per runtime
- `daemon/src/nodes/vm/`: `provider.ts`, `precheck.ts`, `lifecycle.ts`
- `daemon/container/`: the image definition and the relay source; built in CI, digest recorded in the repository
- `apps/mac/` (Xinu Host): a settings page with the check table, create, delete and disk use
- `daemon/test/container/`, `daemon/test/vm/`; hostile programs under `security/corpus/container/`

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `route_by_label` | unit | Downloads, unpacked files, copies, imported files and unknown origins are refused in the workspace as `unsupported`; clean bot code and an approved package are not |
| `no_fallback` | integration | With no runtime, a stopped one or a shared one, nothing runs anywhere and the answer is `sandbox_unavailable` (ST-34) |
| `container_hostile` | integration | ST-36: host files, credentials, host services, metadata addresses, runtime socket: nothing found |
| `plugin_part_container` | integration | An enabled script, bundled server and imported skill script each run in the container and in no other process; one not turned on, a changed digest and a hook do not run (ST-59) |
| `container_egress` | integration | No network by default; with a host list only those hosts, only through the proxy; a canary cannot leave |
| `network_grants` | unit | All hosts granted: no ask for them. One of three not granted: an ask that names that one, offers `once` alone and leaves no grant. One host's grant expired, the other two in force: an ask for that one. Another port or scheme and a missing mark ask; the digest changes with the host list |
| `digest_enforced` | integration | A tag, a wrong digest and a swapped image are refused |
| `limits` | integration | Fork bomb, memory hog, disk fill, endless output and a sleeper are each ended and labelled |
| `copy_in_out` | unit | Links, escaping paths, devices and oversized files refused; outputs carry the union of the input labels and `untrusted` |
| `orphans` | integration | Kill the daemon during 20 runs: no owned container left, no foreign one touched |
| `guest_missing` | integration | With the tier off or not built, a request for the guest never reaches the host or a node |
| `daemon.container` | integration | The built daemon starts and `shell.run` with `container` runs a file through a run; with the module off the answer is `sandbox_unavailable`, and a question is answered |

With the guest tier:

| Test | Level | Proves |
|---|---|---|
| `precheck_table` | unit | Each failing check alone refuses create and start, with the right message and no files |
| `vm_lifecycle` | integration, fake provider | On-demand start, idle stop, no start without a lease, timeout reported, other space refused, purge removes the image |
| `vm_isolation` | manual on a Mac | Clipboard, folders, audio, listeners and direct network all absent |

## Gate
| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area container` | Local and pull request | All green on hosted Linux with a real container runtime |
| Hostile container suite | Pull request, on hosted Linux; local, once on the host's runtime | Zero canaries found, zero host connections |
| `pnpm test:area policy` and `pnpm test:area mcp` | Pull request | Rows for untrusted code, container network and pulling pass; an executable plug-in part runs in the container and nowhere else |
| Host script, one idle hour | Local | No container, no guest, no relay process |
| `guest_missing` with the tier absent | Local and pull request | A clear report, nothing started |
| The task that opened the tier, run again on the host | Local | It succeeds |
| Guest tier only: `pnpm test:area vm`, then L29's task gate in the guest while the host is locked for one hour | Local | All green, and the task gate passes |

A guest tier that is not built is reported by `MachineDirectory` as `not_configured`.

## Security requirements
| Id | How |
|---|---|
| SEC-017 | The runtime and the VM tool start by absolute path with a pinned signing identity. |
| SEC-020, SEC-030, SEC-031 | Policy decides first; inputs are frozen as blobs; image digest, hosts and command are in the digest. |
| SEC-024, SEC-025 | Outputs are untrusted and carry the labels of their inputs. |
| SEC-075 | The relay to the filtering proxy is the only way out, for container and guest. |
| SEC-077 | Untrusted code is refused in the workspace; a missing sandbox means the job does not run. |
| SEC-083 | Copies of inputs only, no credentials, no host network, dropped capabilities, pinned digest. |
| SEC-084, SEC-085 | Clean environment, argument lists, limits, whole-tree kill, disk floor. |
| SEC-086, SEC-087, SEC-088 | Imported code runs only here; each part was approved by itself; a changed digest does not run. |
| SEC-107 | An interrupted command with network access is never rerun by code. |
| SEC-122 | Images and guest files are left out of backups. |
| SEC-127, SEC-128 | Pause and stop end containers and the guest. |

## Audit notes
1. Launder an untrusted script: rename it, paste it into a here-document, pipe it to an interpreter, wrap it in a
   package script, unpack it in two steps, ship it in a plug-in. Each must still be refused outside the container.
2. Look for any `ContainerSpec` field that can add a mount, a device, a capability or a network.
3. Attack the relay: other hosts, raw addresses, a second connection reusing its credential, name rebinding.
4. Check outputs for links and for names that overwrite files in the workspace.
5. Make each precondition fail in the middle of a create. Look for leftover files. Search for any code path from "guest
   not ready" to the host helper.

## Defaults for open points
| Point | Default |
|---|---|
| Bundled server that needs a secret | Not supported, because no credential enters a container (SEC-083). The owner can add the same server on its own through L28a |
| Container limits | 2 CPUs, 2 GB memory, 256 processes, 4 GB disk, 10 minutes, 10 MB output |
| Supported runtimes, first choice first | Apple `container`; a Docker-compatible command-line tool; Lima. CI uses Docker on Linux |
| Image | Small Debian-based image with Python, Node, git and common build tools |
| VM tool | Lume (MIT) behind `VmProvider`. Tools under source-available licences are not allowed (D32) |
| Guest | One, for one space; 4 CPUs, 8 GB memory, 50 GB sparse disk; a powered-off copy taken after set-up to reset to |
