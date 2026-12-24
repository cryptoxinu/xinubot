# E22. The connection without a VPN

| | |
|---|---|
| Phase | 1, before L88 |
| Size | M |
| Needs | nothing |
| Unblocks | L88; E7's phone tests run over its code |
| Branch, code, result | `spikes/E22/`, `relay/`, this file |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find a way from the owner's phone and Mac to the host that needs no VPN app, works from any network, is sealed from end to end
and costs nothing or a few dollars a month; build it, break it and measure it; then change the plan.

**The owner decided the way** while the spike ran: iroh, built into the apps and the host, with two relays to choose from,
one of their own on Railway and the maker's free public ones. What was left to settle is in the questions.

## Verdict

**Yes.** iroh 1.7 with two relays holds each of the six points, on the machines that could be tried. It is a change of the plan:
D22, R-350 to R-362, SEC-350 to SEC-356, lane L88. What only a real phone, another network than the one used here, and the real
host can show is listed below and is asked of E7 and L88a's gate. Nothing found speaks against the way; if a phone figure fails, the
relay still carries everything, more slowly.

## Questions

| # | Question | Answer |
|---|---|---|
| Q1 | One setting in both apps and at the host, showing the way in use? | Yes. The connection itself reports it: direct, or the relay's address (R-353) |
| Q2 | Can a flip cut the owner off? | No. The new way is dialled and must answer a signed greeting while the old one works. Towards a dead relay nothing changed |
| Q3 | Does the other relay take over by itself, with nothing lost? | Yes: 1.8 and 4.4 s when a relay stops, 7.7 s when it goes silent. 0 lost, doubled or out of order in every run |
| Q4 | Can our relay be a small container that holds nothing and admits only our devices? | Yes: `relay/`, about 86 MB of memory, the list of keys in memory only (R-356) |
| Q5 | Does the free relay, open to everybody, help an attacker? | No. A stranger is refused by key at the host. 6,450 a minute cost a paired phone 1 ms a request |
| Q6 | What does each relay see? | Addresses, keys, times and sizes. Of a planted text: nothing, at both |

## Method

- Both ends ran on one development Mac: the host's side joins streams to a stand-in for the daemon (signed requests, a
  WebSocket, files), the client is the Swift package an app would use. The same package was built for the iPhone and run in
  the simulator.
- **The network** was a phone's hotspot, so a carrier's shared address, with another VPN's interface up. "Relay only" was
  forced by closing UDP to the program with a sandbox profile. The Mac was busy with other builds throughout (load 60 to 780),
  so slow single figures are not the way's fault, and good ones are safe.
- **Our relay** was the container's code on this Mac: the stock relay behind our door. To put it behind a front that ends TLS, as
  Railway's does, it was reached through a throwaway public tunnel of another maker. Nothing was put on Railway.
- **The free relay** was a second stock relay, open to all, for tests that break or capture it, and the maker's own public relay
  for small tests of speed and steadiness.
- Text and keys were invented. No account was made, nothing was bought, no setting of a machine was changed.

## Figures

### Speed

| Way | Connect | First answer | Later answers, median | WebSocket, there and back | 25 MB down, up |
|---|---|---|---|---|---|
| Direct, one Mac | 3 to 5 ms | 12 to 21 ms | 0.9 to 2.2 ms | 0.3 to 0.8 ms | 18 to 37, 30 to 37 MB/s |
| Our relay behind a front that ends TLS, both ends on one hotspot | 0.7 to 2.6 s | 1.1 to 3.6 s | 196 to 217 ms | 180 ms | 1 MB: 3.5 s, 5.3 s |
| The maker's relay, both ends on one hotspot | 0.4 to 0.9 s | 0.6 to 1.25 s | 152 ms | 149 ms | not finished in 2 minutes; stopped to save the hotspot's data |
| iPhone simulator, direct | | 18 to 60 ms | 2.4 ms | | whole |

Through a relay every byte crossed the hotspot four times here. A host on a fixed line will be faster; how much is asked of E7.

The last step, from `xinu-link` to the daemon: a Unix socket gave 58 to 67 MB/s down and 76 up, loopback TCP 18 to 21 and 36.

### When something fails

| What was done | Result |
|---|---|
| Relay stopped | noticed after 1.0 s, working after 1.8 and 4.4 s; 0 lost, 0 doubled |
| Relay frozen, not hung up | 12.2 and 12.3 s at first; 7.7 s twice with the rule "in doubt" of R-355; 2 repeats were known by their id |
| Both relays gone for 14 s, a direct way open | 167 messages, 0 lost, longest silence 1.4 s |
| Both relays gone for 14 s, no direct way | working 3 s after one returned; 0 lost |
| The setting changed: ours to free, back | 19 ms; 4 and 62 ms |
| The setting changed to a dead relay | stays on the old way and says so; works when the relay is back |
| The app suspended for 40 s | connected 5 ms after it woke, caught up after 0.4 s; 0 lost |
| `xinu-link`'s own place on a relay after that returned | back within 16 s by the library's own pause; a fresh endpoint is faster |

### Steadiness

| Run | Our relay behind a front | The maker's relay |
|---|---|---|
| 6 minutes, load above 300 | one loss of 8 s, 10 slow sends | the same loss at the same moment, 10 slow sends |
| 25 minutes, one message about every 4 s: 358 and 375 sent | 0 lost, doubled or out of order; an answer took 239 ms at the median, 660 ms at the 95th percentile; 1 slow send (1.8 s) and the freeze below | 0 lost, doubled or out of order; 115 ms and 391 ms; the freeze below |

The one loss hit both at once, so its cause was this Mac or its network. In the second run
both ends froze for 283 s in minute 20: the external disk they ran from stopped answering, and every other reader of it hung for
the same minutes. Both connected again about a second after it came back and sent what was waiting once. Hours, on real networks, are E7's.

### Cost at rest

| | |
|---|---|
| Phone side, in front, no traffic of ours, 10 minutes | 0.36 s of processor through a relay, 0.18 s direct; 5 MB of memory; 0.7 MB sent through a relay (it goes on looking for a direct way), 0.04 MB direct |
| `xinu-link`, two relays, 15 minutes with two clients | 2.5 s of processor, 8 MB of memory; 37 to 43 MB after files or a flood |
| Our relay, 15 minutes | about 2 s of processor, 86 MB of memory |
| The app grows by | 11.9 MB on the phone, 5.2 MB to fetch |

### Attack and capture

| What was tried | Result |
|---|---|
| Every byte in and out of our relay (110,031 bytes), of the free relay's stand-in (130,968), masking undone, searched for a planted text as text, UTF-16, hex and Base64 | 0 and 0 finds. Controls: the host's key found 191 and 230 times, so the capture was read rightly; the text found 964 times before the daemon |
| A stand-in for the host with another key | refused in the handshake after 68 ms; none of our bytes sent |
| A relay that changes bytes | changed pieces were thrown away and sent again; the text arrived whole, 3 of 3 |
| 1,506 strangers in 14 s through an open door | all refused, the daemon saw 0; a paired device 2.1 to 3.3 ms at the median, 7.6 to 14.7 at worst |
| A stranger at our relay | refused by the relay |
| A phone revoked during a stream | closed after 0.13 s; refused at our relay; admitted again within 1 s when put back |

**The test that proves no relay is trusted** is ST-230 with ST-227 and ST-231: a relay under our control captures, changes and
claims, and gets nothing.

## What a relay and the network see

| Who | Sees | Does not see |
|---|---|---|
| Our relay's program | the link keys that talk, times, sizes; the front's address | content, routes, names, the callers' addresses, which the door drops |
| Railway | the callers' addresses in its request log, times, sizes | the same as above, and which key is whose |
| The maker's free relay | addresses of both ends, link keys, times, sizes. The maker says it keeps no record | content, routes, names |
| The mobile network, a hotel | our addresses, the relay's name, times, sizes | all else |
| A name service | nothing: it is not used (R-358) | |

Publishing addresses at a name service was on by default in the library and was switched off: the connection was made each time from the
key and the relay's address alone.

## The three ways a relay can admit devices

| `iroh-relay` setting | A new phone | A lost phone | Taken |
|---|---|---|---|
| `allowlist`, keys in the configuration | new configuration and restart | the same | no |
| `shared_token`, one secret in every device | the secret travels in the pairing | a new secret for all devices | no |
| `http`, the relay asks a door for each key | known within a second | refused at its next dial, and cut by the host at once | **yes** |

One relay serves both installations of a host. It sees two lists and nothing that says they belong to one Mac but the address.

## Our relay on Railway, or at home behind a tunnel

| | Railway | On the host behind a tunnel | Fly.io, for comparison |
|---|---|---|---|
| Cost a month | on a plan already paid: about $0.85 of memory and processor at rest, and $0.05 for each GB passed. Alone: $5 with $5 of use in it | 0 | about $4.20 with an address of its own |
| When the host's network is down | still there; the app can say "your Mac is quiet" | gone with the host | still there |
| Idle sockets | stay open | closed after a time the maker does not state | stay open |
| Help for direct ways (UDP) | none; the maker's relay gives it | none | yes |
| Duties | an update when a release repairs a fault; the bill; an alert instead of a hard limit | the tunnel's account, a domain, its updates | as Railway |

A direct way needs a hint about each side's outer address, which our relay cannot give on a platform without UDP. The host is
always on the maker's relay too, and that gives it.

## The other ways

| Way | In one line |
|---|---|
| Tailscale's library in our app (TailscaleKit) | Works without its app, but each person needs an account there and a sign-in that runs out; no release, built with Go |
| Tailscale Funnel | A public address with limits it does not publish, in beta |
| Cloudflare Tunnel | An account and a domain; ends the encryption at the maker unless we seal inside; closes idle sockets |

## What the library does that a builder must know

1. A call to connect does not end when its Swift task is cancelled. A task group waits for it: 26 seconds were lost to this.
2. A key that is not on the relay it is dialled through fails after 30 s, not at once.
3. After a loss it waits up to 16 s between its own attempts. A fresh endpoint starts at once.
4. One endpoint with two relays picks one as its home. Two endpoints with one key keep a place on both.
5. Received bytes are no sign of life: probes for a direct way go on when a relay is dead.
6. The Swift package 2.0.0 has no switch for asking the router for a port, none for "relay only", and none for the idle time.
7. A dial by key and relay becomes direct by itself when UDP is open. This happened here through the maker's relay.
8. The archive holds no privacy manifest and uses calls that Apple wants declared (file times), so our app's manifest does.

## Risks of depending on it

- **Who.** One company, open source under MIT or Apache 2.0; version 1.0 on 2026-06-15, 1.7.0 on 2026-12-10; a minor release about
  every four weeks; repairs for the newest minor only; a major version supported for a year after the next.
- **Faults of 2026 in what a phone or host would run:** GHSA-58v7-prvq-5462, one packet ends a listening program (repaired in
  `noq-proto` 1.6.0, so in 2.0.0 of the Swift package and not in 1.2.0); GHSA-6c8f-xpqm-ff3v in the relay before 1.6.0;
  GHSA-rqw2-29g8-jwxw; GHSA-2gf7-pq49-93p2 up to 1.4.1; GHSA-7cq4 up to 1.0.3. Hence SEC-352 and SEC-356.
- **The free relays** are "suitable for development and hobby use only", with no promise, and the maker advises against them for
  sensitive data. They are the second way, and what they pass is sealed.

## What only a real phone or the host can show

| Open | Where |
|---|---|
| How often it is direct between two real networks, and how fast; the relay's speed with the host on a fixed line | E7, rule 17 |
| Wi-Fi to mobile data during an answer; one night suspended; battery | E7, rules 15 and 17 |
| A guest network with a sign-in page, one that lets only port 443 out, one with IPv6 only | E7, rule 17 |
| When iOS asks for "Local Network" | E7, rule 17 |
| Direct ways with the host's firewall on, behind the lock, from the sandbox | E6, rule 14; L88a's gate |
| The container built and run on Railway: here its code ran, the image was not built | L88b's gate |

## Sources, read on 2026-12-23

- iroh: https://www.iroh.computer/blog/v1, https://docs.iroh.computer/about/release-policy,
  https://docs.iroh.computer/iroh-services/relays/public, https://github.com/n0-computer/iroh-ffi/releases/tag/v2.0.0
- Railway: https://docs.railway.com/config-as-code/reference, https://docs.railway.com/deployments/healthchecks,
  https://docs.railway.com/pricing/cost-control, https://docs.railway.com/networking/public-networking/specs-and-limits
- Apple: https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy; TN2277 on suspended
  apps and sockets; the page on encryption export rules

What a maker says of itself is marked as such above. Everything under "Figures" was measured here.
