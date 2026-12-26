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
| 15 | **Lost and in doubt** are as in R-355, point 2. Requests in flight are made again with the same `clientOpId`, the stream goes on from its cursor. |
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
| b | `link.nothing_readable`, `link.lying_relay` | integration, macOS | R-357, SEC-349; ST-230 and ST-227 at our own relay with the real library. `sh relay/test/sealed.sh`; in no workflow until part 2 of L88a brings the library into `xinu-link`, which then takes the place of the spike's program |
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

## L88a, second part: what waits for the library

The first part (2026-12-24) built everything around the library behind `LinkCarrier` (`XinuLink/Sources/LinkCore`) and
proved it with a carrier in memory and one on a port of the same Mac. From 2026-12-28 on:

1. **One file is written anew:** `XinuLink/Sources/LinkReal/RealCarrier.swift`, with the package pinned by digest in
   `XinuLink/Package.swift`. `isBuilt` becomes true and `freeRelays` gets the maker's list. With that Xinu Host starts
   `xinu-link`, gives the daemon no port, and puts the link into the code. `spikes/E22/link/Sources/XinuLink/Iroh.swift`
   has the calls. What the file must do beyond them:
   - ALPN `xinu/1`; the key that was dialled is the key that answers, or the connection is dropped.
   - `LinkClose.notListed(word:)` travels as the reason of the close, and `StreamEnd` as the code of a stream.
   - A relay that answers without the host is `LinkError.away`, no answer is `noAnswer`. The library says the first only
     after 30 seconds, so `isOnRelay` and the time of one way (5 s) must decide it.
   - A fresh endpoint after a loss, for the library waits up to 16 seconds between its own attempts. A dial does not end
     when its task is cancelled; `limited` lets go of it.
   - Its log goes nowhere, or only into the count of `xinu-link` (rule 12).
2. **Entries:** `dependencies.md`, both build workflows, `check:vulns`, the privacy manifest for the library, and the
   answer to the export question (R-359.3), which `apps/ios/project.yml` still gives as "no".

| To be measured or shown | Where |
|---|---|
| ST-230, `link.nothing_readable`, with both controls | a relay on loopback |
| ST-232: strangers cost a listed device at most 20 ms | the real handshake |
| `link.files`, `link.killed`, `link.logs`, a crash report included, with the real carrier | this Mac |
| What the sandbox must allow for names, routes, certificates and the change of a network, and no more | this Mac |
| Memory of `xinu-link`: 15 MB idle, 60 MB with files | this Mac |
| Pair, chat, approve, a 25 MB file on mobile data; first frame within 2 s in front and 5 s cold | a real phone and the host |
| 200 cuts as in E7, with none lost or doubled | the same |
| A network with a sign-in page: that the system reports it (`NWPath.requiresConnection` is an assumption) | the same |
| The question about the local network, on the phone and for `xinu-link` on the host | the same |
| Two real networks, and the figures that E22 left "to be measured on the host" | the same |
| **Pace:** memory at 50 MB with the windows of the library, whether a slow reader slows the writer, and a small request beside a large upload on a slow line | loopback with a limit, then the phone |
| **The reason of a close** under loss: a revoked phone that does not hear it says "quiet" and keeps what it holds | the real carrier with loss |
| **The end of the handshake:** the phone may believe it is in before the host has judged it | the real carrier |
| **`claimed` before the handshake:** a direct caller names no key, so a listed phone could wait behind silent strangers (64 at once, 5 s each) | the real handshake |
| **`isOnRelay` and `places()`** after sleep, a change of network, and a relay that is silent without hanging up | this Mac and the host |
| **How long a dead connection stays on the host:** after 16 of one key the next is refused | the host |
| **A second endpoint with the same key on the same relay:** a doubted connection stays until the new one answers, and the relay may push the older one out. What is under way on it is then lost sooner | the real relay |
| **Closing an endpoint during a dial**, 200 times: threads, sockets and memory | this Mac |
| **The sandbox** with real names, routes, certificates and a change of network, and whether datagrams need a rule like the one for connections | this Mac |

**Owed beyond the library**, so that nobody takes it for done:

- **Release gate, change 1253.** A carrier in the binary alone gives exit 77, both on `--check` and at startup.
  Xinu Host shows the link as blocked and keeps the daemon on its sockets. The build without the library stays at 69.
  There is no selective address filter yet. The launcher cannot settle this with a list of addresses at start.
  Interfaces change while the program runs, and both the carrier and the HTTPS client choose destinations themselves.
  - Before enabling the carrier, put all IP sockets behind one independently enforced boundary. One design is a separate
    broker with a private channel to the sandboxed link. Deny the link direct IP access. Require the carrier's transport
    to use the broker for relay connections, discovery, direct traffic and retries. Move the HTTPS teller there too,
    keeping certificate and hostname checks. If the binding cannot delegate those operations, integration stays blocked.
  - Require an OS enforcement point at delivery that rejects local destinations even during interface changes. Cover
    TCP and each UDP destination, including existing flows, on every interface. Treat mapped IPv4 as IPv4, refuse
    unspecified and loopback destinations independently of the sandbox, and stop traffic while policy is unavailable.
    A DNS answer or a snapshot from `getifaddrs` alone cannot give this guarantee.
  - Gate release on evidence for the supported Mac versions. With synthetic interfaces and scripted transports show
    local addresses refused across a network change, unrelated LAN and internet peers still reachable, relay failover,
    direct IPv6 datagrams and the two daemon sockets preserved. Verify the packaged boundary covers both clients.
    The startup and launcher tests cover only the refusal to run.
- **`::ffff:0.0.0.0`** is another name for this Mac. The sandbox of `xinu-link` refuses connections to it by the address of
  this side (`LinkSandboxTests`). Datagrams stay open: the same rule would take the direct way over IPv6 with it. **This is
  settled with the real library before `RealCarrier.isBuilt` becomes true**, and shown by a test.
- **TCP over IPv6 stays shut in that sandbox** (changes 1183, 1184), and no relay is lost by it. The library of the pinned version,
  iroh-ffi 2.0.0 with iroh-relay 1.7.0, goes to the next address, of the other family, as soon as one is refused
  (`iroh-relay/src/client/tls.rs`, `dial_happy_eyeballs`), and after 250 ms beside one that is silent. No setting is needed, and
  the binding has none. Its questions to a name server go over datagrams first, and it checks certificates with the roots it
  carries, without a connection. `sh relay/test/family.sh` shows it on Linux with the real library and our relay. `URLSession`,
  which brings the list of keys to our relay, took IPv4 within 13 ms on a Mac under that rule. A home with
  IPv6 alone and no NAT64 has no relay: Xinu Host says so, and that direct ways still lead there.
- **A further Mac** (rule 23, R-519, change 834): the daemon, Xinu Host and `xinu-link` are built, with a scripted Mac at the
  other end over the memory network; the app's side is L35a's. Only the real library shows: finding the Mac on the local
  network without a relay and without an address, with what the sandbox must open for it; a call through a free relay on
  which the host does not stand, since that is a second endpoint with the host's key; and a real relay in between. With
  "Our relay only" `own.only` in the list of `link_admit` keeps the free relay out, and our relay is told the new Mac's
  key beside those of the devices (`OurRelayTests`).
- **A dead line in front within 5 s** (rule 15, L88b). Until then a line on which nothing is asked can be dead for up to 50 s
  while the app says "live". Nothing that was written is lost.
- **Another relay** when the one that was chosen closes: L88b moves it. Until then this Mac cannot be reached from outside.
