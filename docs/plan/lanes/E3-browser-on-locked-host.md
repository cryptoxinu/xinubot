# E3. Visible Chrome on the locked host

| | |
|---|---|
| Phase | 0 (part of the Phase 0 gate) |
| Size | M (the churn run takes 24 hours of elapsed time) |
| Needs | L00 |
| Unblocks | L17 (browser service) |
| Branch, code, result | `spike/E3-browser-on-locked-host`, `spikes/E3/`, `docs/plan/spike-results/E3.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Prove on the real host that a visible Google Chrome, driven over a pipe, renders and can be controlled while the Mac is
locked with its lid closed, and that a page can reach the network only through our proxy. Measure memory and leaks, so
that the tab limits and the browser memory limit rest on numbers.

## What needs the owner

Agree on these before the first host step.

- Go-ahead for each host step: copying the spike, loading its LaunchAgent, publishing one Tailscale Serve port, the
  24-hour run.
- Locking the Mac, closing the lid, and opening the live view on the phone on mobile data.
- Starting one packet capture on the development Mac, which asks for the administrator password.
- A yes or no to one planned reboot of the host, agreed with anyone else who uses it and shared with E6.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Do pages render, and can they be driven, while the host is locked with the lid closed? | `drive` in every state |
| Q2 | Does the pipe leave no listening or debugging socket? | `sockets` |
| Q3 | Can a page reach the network by any route other than the proxy? | `egress` |
| Q4 | Does memory return to baseline, and does anything stay behind? | `tab_memory`, `churn` |
| Q5 | Do two spaces stay apart, each with its own profile and its own Chrome? | `profiles` |
| Q6 | Which tab limits and which memory limit fit the host? | The measurements |
| Q7 | Can one tab be watched and controlled from the phone? | `live_view` |
| Q8 | How does a page open in an empty context beside a space's profile, with none of its cookies? | `empty_context` |
| Q9 | Can the identity a site shows be read before anything else on it? | `identity` |
| Q11 | Do pages render, and can they be driven and captured, in the bot's own standard account while another account is at the screen, then locked, then after a restart and its login? A visible Chrome included. Unknown: reports conflict and Apple's pages do not settle it | `drive` in those states |
| Q10 | Does a five-second check catch a Chrome update that breaks the control? | `update_check` |
| Q11 | Does all of this hold when Chrome runs in the installation's own standard account (R-260), signed in behind the lock, while another account is at the screen? Four parts: the pages render and can be driven; a screenshot and a live-view frame are not blank; the profile and the Chrome program are reached by that account alone; the same after a restart and that account's sign-in | `other_session` |

macOS refuses synthetic input to native apps while it is locked. Browser control goes through CDP (the Chrome DevTools
Protocol) and should not need the screen, but this is unproven. If it fails, the browser rungs of the web ladder do not
work unattended.

## Read first

- `08-rulings.md`: R-061, R-062, R-063, R-073, R-092, R-121
- `07-contracts.md`: section 7, `BrowserService`; section 11, the rows on tabs, pinned tabs, the live-view session and
  the browser memory limit; section 12, row `profiles/<space>/`
- `03-decisions.md`: D14, D15, D29
- `02-architecture.md`: section 3.3
- `04-security.md`: sections 1.2 and 7.3; SEC-064, SEC-065, SEC-066, SEC-070, SEC-071, SEC-072, SEC-074, SEC-075,
  SEC-148, SEC-174; tests ST-23, ST-24, ST-60
- `06-verification.md`: section 4.7, "Browser life cycle and limits" and "Egress"
- `05-build-plan.md`: section 5, row E3
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands

## In scope

- Chrome started through the automation library over a pipe, with one new profile folder and one instance for each of
  two spaces, `work` and `personal`.
- A small test proxy as the only route, and the proof that no page gets round it.
- The state matrix, tab memory, 24 hours of churn, failures, and the live view on the phone.
- The empty context, the identity check on a fixture site, and the check at the first launch of a new Chrome version.

## Out of scope

- The product's proxy, address checks and egress log (L16). Tab leases, watchdog, action classes and challenge cards
  (L17).
- Any real sign-in (L17 for Tier 0, L18a for stored credentials). Any search or model call.

## Interfaces

**Taken from the contracts.** The shape of `BrowserService.snapshot` and `act`: an action names a reference from one
snapshot, and an old reference answers `stale_reference`.

**Handed on to L17** (and the egress findings to L16):

- the launch flags and preferences, each with its reason, including those that turn QUIC off, limit WebRTC to the proxy
  and send loopback addresses to the proxy;
- every default flag of the library that weakens security or stores cookies under a fixed key, with what to do about it;
- the rendering settings needed on a locked screen; proposed tab limits; a proposed memory limit; the drive test;
- how the empty context is made and what it costs, how an identity is read, and the five-second check as a script.

**Result file**, one page: pass or fail for Q1 to Q10, versions, flags, the proposed limits, the proposed text for D14,
and facts for L17. Raw readings of the host (load, disk, memory series, timings) stay in the private research folder.

## Behaviour

1. Build and rehearse everything on a development Mac. Go to the host only step by step, with the owner's go-ahead.
2. Use TypeScript and Playwright (start from 1.66.1, pinned) with `launchPersistentContext`, `channel: 'chrome'`,
   `headless: false` and `chromiumSandbox: true`. Each profile is new, empty, mode 0700 and inside the spike's own data
   folder. Check Chrome's signature against its vendor before each launch.
3. Record the full command line. `--remote-debugging-pipe` must be present and `--remote-debugging-port` absent.
4. **Test proxy.** It listens on loopback, resolves names itself, refuses private and loopback addresses, needs a random
   credential made for each launch, and logs host and byte count. One allow-list entry maps the reserved name
   `fixture.test` to the local fixture server. Chrome sends everything to it, loopback addresses included.
5. **Egress.** A hostile fixture page tries each route in the table of tests to reach a listener that is not behind the
   proxy. A packet capture on the development Mac, taken outside Chrome, must show traffic from this Chrome to the proxy
   only. On the host, repeat with the listener and per-process socket lists. Then stop the proxy: nothing may load.
6. **Sockets.** Collect the process ids of this Chrome and its children only, and list their sockets with `lsof` at
   start, every minute in the churn run and before exit.
7. Run from a temporary LaunchAgent in the owner's login session, because that is how the app will start `xinud`. A
   shell opened over SSH is not the same session. Hold an idle-sleep assertion with `caffeinate -i` only while the spike
   runs. Change no power setting.
8. Fixture pages: text and links, a long list, a form, a canvas, an animation with a frame counter, timers, a video, a
   page that opens pop-ups, a mock challenge.
9. **State matrix.** Unlocked with the lid open; locked with the lid open; locked with the lid closed; locked for over
   60 minutes; locked while other jobs load the machine; the bot's account behind another one at the screen, and that one
   locked. In each, the drive test opens every fixture and three ordinary
   public pages, takes a snapshot, clicks, types, scrolls, submits the fixture form and takes a screenshot.
10. **Snapshots.** Use `page.ariaSnapshot({ mode: 'ai' })` and `page.getByRef()`. Act on a current reference, then on
    one from an older snapshot after the page changed. The second must fail cleanly and touch nothing.
11. **Throttling.** Record visibility state, frames per second and timer drift while locked, with the library's
    defaults, without the three flags that disable background throttling, and with all three set.
12. **Profiles.** Run both instances at once. A cookie set in one is absent from the other. Tabs are counted over both.
13. **Tab memory.** From one blank tab, open tabs up to the total limit of contracts section 11, split over both
    instances, in four steps. Wait 60 seconds at each step and measure. Close them, wait 5 minutes and measure again.
    Repeat 3 times with fixtures and 3 times with public pages.
14. **Churn.** For 24 hours, locked and under the host's usual load: once a minute open between one tab and the total
    limit, snapshot, act, take a screenshot and close. Use fixtures, plus at most one public page every 10 minutes.
    Sample memory, process count, open files and disk every minute. Then close Chrome and look for leftovers.
15. **Failures.** Kill one renderer, then Chrome. Record what the library reports and the time to a working tab. A page
    is reopened only by its address, and the fixture form must not be submitted a second time.
16. **Live view.** Stream one fixture tab as JPEG frames over a WebSocket. The server listens on `127.0.0.1` and is
    published with Tailscale Serve on an unused HTTPS port. The viewer types a random code into a form; the code is
    never in the address and dies with the control session. Test tap, scroll and text input from the phone on mobile
    data while the host is locked.
17. **Reboot**, only if the owner agreed: record what runs before login (expected: nothing) and whether both profiles
    open cleanly after it. The builder never reboots the host.
18. **Limits.** Touch no other browser, profile, assistant, account or job. Never kill by name; use recorded process
    ids. Read `tailscale serve status` first, leave its entries unchanged and never enable public access.
19. **No evasion.** No stealth package, changed user agent, hidden automation flag, fingerprint change or challenge
    solver. If a public page shows a challenge, record it and leave.
20. Stop if free disk drops below 10 GB, this Chrome passes 4 GB, or the owner reports trouble for other work on the
    host. Spending is 0 dollars.
21. **Empty context.** Try two ways in turn: a new browser context over the same pipe beside the persistent profile,
    then a second Chrome with a temporary profile that is deleted at the end. Set a cookie, local storage, a service
    worker and a cached page for one fixture site in the space's profile. The empty context must show none of them, use
    the proxy with a credential of its own, and leave nothing on disk when it closes. Its tabs count towards the limits.
    Take the first way that passes, and record the memory of both.
22. **Identity.** A fixture site signs in two invented people and shows the name in one place. With the profile signed
    in as the first, read only that place, by a selector or an address of the site, before any other text of the site
    reaches the caller. Then sign in as the second: the check must stop with both names and return no page text. A site
    that shows no name answers "not known", which is not a match.
23. **Chrome's update.** Keep the version seen last. At the first launch of another version open a blank page, load one
    fixture, take a snapshot, act on a reference and close, all within 5 seconds. Pass: the version is stored. Fail or
    too slow: this browser stays off, with one sentence that names the version. Test with two installed channels, with a
    planted failure, and with Chrome replaced on disk while it runs: record what the running instance does and when the
    new version is seen.

### Measurements

| Measurement | Unit |
|---|---|
| Drive test for each state | passed steps / total |
| Snapshot, action and screenshot time for each state | ms, median and 95th percentile |
| Blank or stale screenshots | count |
| Baseline of one and of two instances; added memory per tab | MB, summed over the processes |
| Memory 5 minutes after closing tabs; growth over 24 hours | MB and % of baseline |
| Peak process count; processes and tabs left over | count |
| Frames per second and timer drift for each throttling setting | fps; ms |
| Live view: frame rate, delay, input round trip | fps; ms |
| Egress attempts that reached the listener or left outside the proxy | count for each route |
| Empty context: time to open; added memory, each way | ms; MB |
| Five-second check: time to pass | ms, median of 5 |
| Load and free disk during each run | private evidence only |

## Files

```
spikes/E3/package.json  pnpm-lock.yaml      scripts: test, drive, egress, sockets, memory, churn, live, context
spikes/E3/src/{launch,proxy,fixtures,listener,sockets,sample,live-view,context,identity,update-check}.ts
spikes/E3/test/{proxy,sockets,refs}.test.ts
spikes/E3/launchd/                          the temporary LaunchAgent, without private paths
docs/plan/spike-results/E3.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `proxy.refuses` | integration | Private, loopback and redirected addresses are refused; so is a client without the credential |
| `listener.sees` | integration | A planted direct request reaches the listener, so an empty log means something |
| `sockets.finds` | integration | The check notices a planted debugging port |
| `refs.stale` | integration | An old reference fails and changes nothing |
| `drive` | host | Every step passes in every state |
| `egress` | dev Mac, host | Direct address, name look-up, fetch, redirect, WebSocket, worker, WebRTC, QUIC, prefetch and download reach nothing except by the proxy; with the proxy stopped nothing loads |
| `profiles` | host | No cookie is shared between the two instances |
| `tab_memory`, `churn` | host | Memory returns to the band; no tab and no process stays |
| `restart` | host | After a kill, pages reopen by address only and the form was submitted once |
| `empty_context` | dev Mac, host | Rule 21: no cookie, storage, worker or cached page of the space; nothing left on disk; the proxy is the only route |
| `identity` | dev Mac | The right person passes; another person, and no name, stop before any page text is returned |
| `update_check` | dev Mac | A good version passes within 5 seconds; a planted failure and a hang switch the browser off and name the version |
| `live_view` | host, phone | One tab is seen and controlled on mobile data while the host is locked |
| `other_session` | host, with an administrator once | Q11: `drive`, one screenshot and `live_view` again with Chrome in the installation's account and another account at the screen, then locked, then after a restart. Chrome belongs to root or to that account (SEC-017), and a third account can read neither the profile nor a frame. Each part has a yes or a no; a no is a row of `04-security.md`, section 5.1, and the browser stays off in that state |

## Gate

The criteria are fixed now. The 15 percent, 2 frames and 1 second figures are this brief's working limits; raw numbers
go to the designer, who may change them for L17.

| # | Command | Passes when |
|---|---|---|
| 1 | `pnpm --dir spikes/E3 test` | All pass on the development Mac |
| 2 | `pnpm --dir spikes/E3 drive --state <state>` | Every step passes locked with the lid closed, after 60 minutes and under load included |
| 3 | `pnpm --dir spikes/E3 sockets` | No listening TCP socket and no debugging socket at any sample |
| 4 | `pnpm --dir spikes/E3 egress` | 0 arrivals at the listener on every route, 0 packets outside the proxy, and nothing loads with the proxy stopped |
| 5 | `pnpm --dir spikes/E3 memory` | Within 15 percent of baseline 5 minutes after closing the tabs |
| 6 | `pnpm --dir spikes/E3 churn` | The same band after 24 hours; no tab or process left; no stale reference acted on anything |
| 7 | `pnpm --dir spikes/E3 live` | At least 2 frames a second and input under 1 second |
| 8 | `pnpm --dir spikes/E3 context` | `empty_context`, `identity` and `update_check` pass |
| 9 | `pnpm check:secrets && pnpm check:leaks` | No hit, the result file included |

The profile and restart tests run inside commands 2 and 6 and must pass with them.

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md` and contracts section 11.

| Outcome | What the plan does |
|---|---|
| Lines 1 to 6 pass | D14 stands, with the flags found. The tab limits stay, or drop if the full number strains the host. The memory limit replaces the interim value |
| The pipe transport does not hold | A change request. There is no fallback to a debugging port |
| Rendering fails while locked | Test headless mode of the same Chrome once and report it. The designer rules on D14; until then browser work waits for an unlocked session and L17 does not open |
| Any route bypasses the proxy | L17 does not open until a setting closes it and line 4 passes in full. The route joins ST-60 |
| Memory does not return, or processes stay | The designer rules on lower limits or a scheduled restart of Chrome for L17 |
| The snapshot call fails | L17 writes its own accessibility snapshot over CDP behind `BrowserService` |
| No way gives an empty context | Public browsing waits: the ladder ends at the page reader until the designer rules |
| Only the live view fails | L17 opens. The owner solves challenges at the Mac until the designer rules on the live view |
| Latency spikes under load | The risk row in `05-build-plan.md`, section 8: admission control, then another always-on Mac |

### Clean-up

Unload and delete the LaunchAgent, remove only the added Serve entry, close this Chrome, and delete both profiles and
the spike folder on the host. Show the owner the lists from before and after. Delete `spikes/E3/` once L17 has taken the
drive test and the hostile page.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-064 | Pipe only; `sockets` at launch and through the churn run |
| SEC-065 | Two profiles, two instances, mode 0700, never the owner's |
| SEC-070 | No evasion of any kind; challenges are left alone |
| SEC-071 | The live view shows one tab, over the owner's own connection, for one timed session |
| SEC-072 | Chrome's signature is checked before each launch; rule 23 |
| SEC-074, SEC-075 | The test proxy and `egress`. The product's proxy is L16's |
| SEC-174 | Rules 21 and 22, on fixture sites only |
| SEC-148 | `restart`: old references refused, pages reopened by address, no second submit |

## Audit notes

Spikes are not audited. The designer checks first: whether the listener and socket checks were shown to notice a planted
fault; whether the host runs came from the LaunchAgent; whether memory counts both instances; whether the result file
holds any reading of the host.

## Defaults for open points

| Point | Default |
|---|---|
| Proposed memory limit | The 95th percentile with the full number of public-page tabs, plus a quarter, rounded up to half a gigabyte. Above 4 GB, propose fewer tabs instead |
| Screencast | CDP screencast frames; quality 60 |
| Public pages | Three large, ordinary sites without a login, named in the private evidence only |
| No reboot agreed | Record the reboot row as "not tested"; it does not gate |
| Way to limit WebRTC | A launch flag or a profile preference, whichever the current documentation supports; record which one |
