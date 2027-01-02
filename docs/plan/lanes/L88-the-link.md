# L88. The link: from anywhere to the host, without a VPN

| | |
|---|---|
| Phase | 1 (both slices) |
| Size | L88a: M. L88b: M |
| Needs | L88a: E22, L02, L08, L09a. L88b: L88a |
| Unblocks | L09b (its gate on mobile data), the Phase 1 gate; L35a, L30, L54 and L70a use it |
| Branch | `lane/L88a-the-link`, `lane/L88b-two-relays` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner opens the phone app on any network and it is connected to their own host, with nothing else installed and
nothing opened on the router. No program on the way can read or fake a word. A relay may fail, and another takes over
by itself; the owner can choose which one, from either app or at the host, and never cuts themselves off.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L88a, the link with the free relay | 1 | E22, L02, L08, L09a | 1 to 12, 23 | first list | rows a | "Gate, L88a" |
| L88b, our relay, the switch, going over by itself | 1 | L88a | 13 to 22 | second list | rows b | "Gate, L88b" |

## Read first

- `08-rulings.md` R-350 to R-362 (this lane), R-331, R-343 point 1
- `07-contracts.md` section 13.18; section 4, the first routes; section 2, `devices`
- `04-security.md` section 3.26; SEC-010, SEC-013, SEC-129; ST-227, ST-230 to ST-236; accepted risks 88 and 89
- `06-verification.md` section 4.27, OJ5 to OJ10
- `lanes/E22-connection-without-vpn.md`: "Figures", "What the library does that a builder must know"; `spikes/E22/`
- `relay/README.md`
- "Interfaces" of L02 (`Listener`, pairing, `/hello`), L08 (the supervisor, `system.*`, Health, the menu), L09a
  (`Transport`, pairing, the link states)

## In scope

- **L88a.** The package `XinuLink`; the program `xinu-link` and its start by the helper; the socket; admission by key;
  pairing through the link; the link states in the app; "Isolate"; the library in both build workflows.
- **L88b.** Two ways side by side; going over and coming back; the setting, its routes and its page; the list of keys to the
  relay; the relay's folder brought to a release; the row "Add your own relay"; the date of its bill.

## Out of scope

| Do not add | Owner |
|---|---|
| A name service, publishing of addresses, a second maker's carrier | nobody (R-358, R-362) |
| Content, routes or names known to `xinu-link` or the relay | nobody (SEC-352, SEC-354) |
| Webhooks over the link | L19b, on loopback (R-351) |
| The door for an administrator after a restart | L85a |
| Putting the relay on a platform, or an account there | the owner, by `relay/README.md` |
| The second installation's link | L70a starts it with this lane's program |

## Interfaces

All names are in `07-contracts.md`, section 13.18.

```swift
// apps/shared/Packages/XinuLink
public final class LinkTransport: Transport { }      // what L09a dials through; HTTP and WebSocket on streams
public enum LinkState { case direct, own, free, none(Reason) }    // Reason: offline, signInPage, unreachable
```

`xinu-link` is a Swift command in Xinu Host's bundle on the same package, so every program of a release has one library
version. It reads its key and its settings from a pipe and never from a file, an argument or the environment.

New signed bodies with a case in `proto/vectors/`: `PairingBody` with `linkPub`; the relay's key list; the temporary link key
worked out from a code.

## Behaviour

### L88a

| Rule | |
|---|---|
| 1 | **First task: the library.** `IrohLib` exactly 2.0.0 or a newer release that is seven days old (2.0.0 is on 2026-12-28), its archive by digest, in `dependencies.md`, both build workflows and `check:vulns`. A build with 1.2.0 or older fails (R-350). |
| 2 | **`xinu-link`** is started by the helper after the daemon answers on its socket, in the command sandbox: network, that one socket, nothing else. Its own restart limit; its death costs the link and never the daemon. It is ready within 2 seconds. A socket that the daemon cannot make costs the link too and never the start (707). |
| 3 | **Admission.** It holds the whole list from `LinkAdmission`. A caller that is not on it is closed after the handshake, before a stream is taken. At most 200 such handshakes a second and 64 at once; above that they wait and listed callers do not. |
| 4 | **A stream is one connection.** Each admitted stream is joined to one new connection of the socket, bytes both ways, with a half close passed on. No request is read. |
| 5 | **Revoked.** When a key leaves the list its connections are closed within a second, whatever they are doing. |
| 6 | **The app dials** the key of the QR code and no other, both ways of R-355 at first with the free relay alone. A HTTP request and a WebSocket are one stream each. An upload and a download run at the pace of the slower side and hold at most 1 MB in memory. |
| 7 | **Pairing** uses the temporary key of R-352, point 3. It is listed only while a code is open and reaches the pairing routes only: the daemon learns from `xinu-link` on a second socket of the same folder that a connection came with it. |
| 8 | **On opening the app** the link is dialled afresh when the old one does not answer within a second. Nothing is kept up while the app is suspended, and no background mode is asked for. |
| 9 | **The states** are what the connection itself reports: direct, or through which relay; offline from the system's own network report; the sign-in page likewise. The sentences are R-359, point 5. |
| 10 | **"Local Network"** is asked for with the purpose text of R-359. A no changes the way and nothing else. |
| 11 | **"Isolate"** in Xinu Host's menu ends `xinu-link` and keeps it off, over restarts too, until it is switched on there (SEC-129). |
| 12 | **Logs** hold counts and states. No address, key, path or size, also when the library itself would write one. |
| 23 | **A further Mac is dialled by the host** (R-519). An offer that a device with an approval key posted to `/devices/enrol` carries `link`: the new Mac's link key and where it can be dialled. While that offer is open, and for the pairing routes only, the key is on the list of rule 3 as the temporary key of rule 7 is, and `xinu-link` dials it once. With the choice "Our relay only" it dials on the local network and through our relay and never through the free one; when it cannot reach the Mac the enrolment answers `unreachable`, and the approving device says the one thing to do. A key from an offer that was not signed by an approving device is never dialled. After the match the Mac dials the host as every device does, and its temporary entry is gone. |

### L88b

| Rule | |
|---|---|
| 13 | **Two endpoints, one key.** The host has one endpoint on each relay, always, whatever the setting says. An endpoint whose relay has been silent for 20 seconds is made anew. |
| 14 | **At first connecting** the free relay is dialled under "Automatic", and ours 2.5 seconds later (779). "Only" dials the one. After a loss both at once. The first that answers a signed `/hello` is used. |
| 15 | **Lost and in doubt** are as in R-355, point 2. Requests in flight are made again with the same `clientOpId`, the stream goes on from its cursor, and a file from its last byte (R-717). |
| 16 | **Coming back** to the free relay, under "Automatic", is tried at opening and every 5 minutes, on the side, and never in the middle of a file. |
| 17 | **The switch** is R-354: dial, signed `/hello`, save over the new way, `link.changed`, let go. Any failure before the saving changes nothing. The daemon cannot see by which way a request came, so it takes a choice only when Xinu Host says that this Mac is on that relay as well (781). From the host, `xinu-link` first dials its own key through the new relay from a third endpoint. |
| 18 | **The page "Connection"**, under "This Mac", in both apps and in the host's menu: the three choices by their names of R-353, the way in use now, our relay's address, what the month costs, and one line of what a relay can see. The views are shared, so L35a shows the same page. |
| 19 | **The key list** goes to our relay as in R-356, with the time, the relay's own address and the month's figure signed; the answer is the relay's own figure (R-363). A refusal is one line in Health and is tried again after a minute; one for the time says that the clock of the Mac is wrong. Removed devices are on it apart, until they have heard of it (R-585). A relay that is no longer used gets a last, empty list. |
| 20 | **The free relay** the host is on is in `LinkView`, which every device reads over the signed way; when it is gone for 10 minutes the host moves (R-358). |
| 21 | **The relay's folder** exists from E22 (`relay/`). This slice builds its image in `ci.yml` without publishing it, runs its tests, and adds its version to `check:vulns`. |
| 22 | **"Add your own relay"** is a page behind "Connection", never needed: it says what it costs, opens the steps, shows the host's key for `HOST_KEYS`, also while a relay is in use, since a restored host has a new one, takes the address with the approval key, and is done when both ends have used it once. The lane that builds the page "Set up" adds a row after `pair` that opens it. The owner enters the day of the bill, which joins "Dates". |

## Files

```
L88a  apps/shared/Packages/XinuLink/{Package.swift,Sources,Tests}   apps/mac/Tools/xinu-link/
      apps/mac/Packages/Helper/Sources/Link/   daemon/src/gateway/link.ts (LinkAdmission, the second socket)
      proto/vectors/   daemon/test/link/
L88b  the same package and tool   daemon/src/link/{choice,relays}.ts   daemon/src/gateway/routes/link.ts
      apps/shared/Packages/*/Sources/Connection/   relay/   .github/workflows/ci.yml (the image)
```

## Tests to write first

The relay in a test is the stock program on this machine, pinned as in `relay/Dockerfile`; no test uses the maker's
relays.

| Slice | Test | Level | Proves |
|---|---|---|---|
| a | `link.pinned`, `link.false_host` | integration, Swift | Rules 3 and 6; ST-231, ST-227 |
| a | `link.nothing_readable` | integration | ST-230 with its two controls |
| a | `link.strangers` | integration | Rule 3; ST-232, the packets of the published faults included |
| a | `link.revoked`, `link.code_key` | integration | Rules 5 and 7; ST-233 |
| a | `link.offered_mac` | integration | Rule 23: an offer signed by an approving device is dialled once and reaches the pairing routes only; an unsigned one and an expired one are never dialled; with "Our relay only" no packet goes to the free relay; an unreachable Mac gives `unreachable` and no listed key stays |
| a | `link.sandbox`, `link.killed` | integration, macOS | Rule 2: no file of the owner opens; back within 2 seconds |
| a | `link.files` | integration | Rule 6: 25 MB and 50 MB each way, whole, under 50 MB of memory |
| a | `link.logs` | integration | Rule 12, against planted addresses and keys |
| b | `link.nothing_readable`, `link.lying_relay` | integration, macOS | R-357, SEC-349; ST-230 and ST-227 at our own relay with the real library. `sh relay/test/sealed.sh`, by hand on a Mac for each new version of the library or the relay. The program of the spike carries the bytes there, with the version that the apps have (`deps.vulns`) |
| b | `link.relay_fails` | soak | Rules 13 to 16; ST-234, 20 rounds with random moments |
| b | `link.switch`, `link.late_device` | integration, UI | Rules 17 and 18; ST-235 |
| b | `relay.door` | integration | Rule 19; ST-236 |
| b | `relay.removed`, `relay.clock`, `relay.left`, `relay.teller` | integration, Swift | Rule 19 at the host, R-585 |
| b | `link.sick`, `link.only` | integration, Swift | Rules 14 and 15: a relay that loses large packets or answers no request is left, and "only" holds from the first call on |
| b | `link.back_to_own` | integration | Rule 16: a file in flight is not cut |
| b | `journey.OJ5` to `journey.OJ10` | journey | The hermetic parts of section 4.27 |

## Gate

**Gate, L88a**

| Passes when |
|---|
| `pnpm test:area link`, `pnpm check` and `mac.yml` are green |
| ST-230: 0 finds at the relay; ST-232: a paired device slower by at most 20 ms |
| On the real phone with no other network app, Wi-Fi off: pair, chat, approve, and a file of 25 MB; from app in front to the first frame at most 2 seconds, 5 after a cold start; 200 cuts of E7 with 0 lost and 0 doubled |
| On the host: the figures of E22 that say "to be measured on the host" are filled in |

**Gate, L88b**

| Passes when |
|---|
| `pnpm test:area link` and `node --test relay/test/door/*.test.ts` are green; the image builds and answers `/healthz` |
| ST-234 within the times of R-355, ST-235 and ST-236 |
| With the owner's relay in place: from the phone on mobile data each change of the setting, the relay stopped from its platform and started again, with a conversation going on: 0 lost, 0 doubled, no tap needed under "Automatic" |

## Security requirements

| Id | How |
|---|---|
| SEC-350 | Rules 3, 6 and 7 |
| SEC-351, SEC-352 | Rules 2 to 5 and 12 |
| SEC-353 | Rule 20; `link.nothing_readable` |
| SEC-354 | Rules 19 and 21 |
| SEC-355 | Rules 14 to 17 |
| SEC-356 | Rules 1 and 21 |
| SEC-010, SEC-013, SEC-129 | Rules 2, 4 and 11 |

## Audit notes

1. Get one byte to the daemon with a key that is not listed: during the start, before the first list, while a list is
   changed, after the code ended.
2. Reach a route that is no pairing route with the code's key.
3. Make the phone say "Our relay" while another way carries the bytes.
4. Stop a relay at each step of rule 17.
5. Read the library's own log lines, a crash report included, for an address.
6. Offer the relay a list for another relay, and an old one after its restart.

## Defaults for open points

| Point | Default |
|---|---|
| Times | The table of 13.18 |
| The free relay at set-up | The one of the maker's list that answers first |
| The library asks the home router for a way to its port | Left on: the package has no switch for it. If a later version has one, off when a direct way exists without it |
| The memory of `xinu-link` | At most 60 MB while files pass, 15 MB when idle |

## The library, and what is shown where

Since 2026-12-28 `XinuLink/Sources/LinkReal` holds the carrier over the real library (R-716, R-717, changes 2100 to 2106).
`RealCarrier.isBuilt` stays off until the release gate below is met. When enabled, Xinu Host starts `xinu-link`,
gives the daemon no port and puts the link into the pairing code.

**How it does what rules 1 to 23 ask**

- ALPN `xinu/1`. The key that answers is compared with the one that was dialled, beside the library's own check.
- The library says the reason of a close as a sentence with a number in it. `IrohConnection.meaning` reads the number, and
  what it does not know is a loss, never "removed".
- `away` (a relay answers, the host is not on it) is decided by `isOnRelay` and the 5 seconds of one way, since the library says it
  after 30 seconds only.
- A call of the library does not end when nobody waits for it any more. `limited` lets go of it, and a stream wakes whoever waits
  and tells the other side as soon as its half is free.
- Its log is never switched on. A test looks at all that the program writes.
- On one Mac the tests of `xinu-link` use a relay. The direct tests run outside the sandbox.

**Checks for a GitHub Mac runner.** The real relay tests require the carrier enabled and the maker's relay on that machine.
These are pass criteria. A skipped test gives no evidence.

| What | Passes when | Test |
|---|---|---|
| Files of 25 MiB each way through a relay, and the memory of `xinu-link` | whole, peak footprint below 60 MiB | `link.files` in `link.real_relay` |
| A relay goes silent in the foreground | a request completes on the replacement within 5 seconds | `RealRelayTests.foregroundLoss` |
| A relay ends, falls silent, or returns after both are gone | answers in under 15, 20 and 40 seconds respectively | `link.relay_fails` |
| `xinu-link` killed | the same transport answers in under 20 seconds with a new process | `link.killed` in `link.real_relay` |
| A removed phone and an unlisted phone | only the removed phone receives the daemon's word | `link.revoked`, `link.real` |
| A new Mac is dialled by the host and gets the pairing door | answered | `link.offered_mac` |
| Direct: files, small requests beside them, a socket; the wrong key; a finished stream whose sender leaves at once | whole; refused; whole | `link.real` |
| 50 abandoned calls | open descriptor count returns to within four of the baseline | `link.real` |
| Bonjour discovery | the right key finds an address and another key finds none. A known issue on a runner without a local network leaves discovery unproven | `link.near` |
| Local TCP connections to the addresses in the test | refused inside the sandbox, allowed in the control | `LinkSandboxTests.noOtherProgramOfThisMacIsReached` |
| Starting the enabled program outside the sandbox | exits with 77 | `ProcessTests.wrongOrders` |

**Owed beyond the library (release gate, change 1253).** The startup check covers IPv4 loopback at one instant.
On each supported macOS version, verify both the carrier and the relay list client across a network change.
R-716 requires the system to refuse unicast to this Mac. It gives up direct IPv6 and accepts delivery of subnet
broadcasts because any peer on that subnet can send them. Record IPv4 direct traffic, TCP relay traffic, DNS,
Bonjour discovery and IPv6 refusal separately. A simulated path notification cannot establish a physical handover.
`--check` reports carrier availability (0 or 69). The startup check alone can return 77 (change 2101).
Keep the switch off until these requirements have been shown together.

**To be shown on the host and a real phone**, allowing about 40 minutes of active work plus the hour idle in row 12.
The phone has no other network app. Each row is done once, unless it says more.

| | Do | Passes when |
|---|---|---|
| 1 | Install Xinu Host and the app of the same build. Open the page "Connection" at the host | "On" within 10 seconds |
| 2 | Pair on the home Wi-Fi. Say yes to "Local Network" on both | The page says "Direct" within 10 seconds |
| 3 | Switch the phone's Wi-Fi off. Send a message, approve something, open a view | Each is there; the page says "Direct" or names a relay |
| 4 | On mobile data: leave the app for a minute and open it, 5 times. End it and open it, 5 times | New text within 2 seconds; within 5 after a cold start |
| 5 | On mobile data: send a file of 25 MB and open one of 25 MB. Turn Wi-Fi on in the middle of each, and off again | Both whole; neither starts anew |
| 6 | While a long answer is written: Wi-Fi off and on, 10 times | No word is missing or double; "live" again within 5 seconds each time |
| 7 | `E7`: 200 cuts by its script | 0 lost, 0 double |
| 8 | Switch the router's internet off, stay on the Wi-Fi, close and open the app | A message arrives without internet, within 5 seconds |
| 9 | A network with a sign-in page (a phone's or a café's) | The sentence about signing in; after that it goes on by itself |
| 10 | Put the host to sleep for 10 minutes and wake it | The phone is live within 15 seconds |
| 11 | Remove a second device while its app is open on mobile data | It says so within 5 seconds, and is empty |
| 12 | Leave everything alone for an hour; look at `xinu-link` in Activity Monitor | At most 15 MB idle, 60 MB in row 5; no more connections than devices |
| 13 | With our relay (`relay/README.md`): each of the three choices, then stop the relay at Railway and start it, with a talk going on | 0 lost, 0 double, no tap under "Automatic" |

Row 2 also settles when macOS asks its question for `xinu-link`, and row 9 whether the system reports such a page to the app.

**What remains, and where it is said**

- An app on the same Mac as Xinu Host has no direct way and goes over a relay (R-716, point 4). Without the internet it does
  not reach the host. A socket of the daemon for it would close that.
- A stream that is stuck in both directions keeps its place until the other side acts or the connection ends: at most 64 on one
  connection.
- **The host needs IPv4.** The sandbox restricts both IPv6 TCP and IPv6 UDP. On an IPv6-only network the host
  cannot rely on either a direct path or a relay. The IPv4 fallback of the relay library was checked separately
  (change 1184).
