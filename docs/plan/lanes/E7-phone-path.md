# E7. The phone path

| | |
|---|---|
| Phase | 0 (part of the Phase 0 gate) |
| Size | M |
| Needs | L00, E22 |
| Unblocks | L09a, L09b (phone app); informs L02 (gateway) |
| Branch, code, result | `spike/E7-phone-path`, `spikes/E7/`, `docs/plan/spike-results/E7.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Build the smallest phone app and server that pair, talk over the link of E22 (R-350, no other app on the phone), survive dropped connections and
deliver an encrypted push. Bring the app to the phone by both distribution routes. Prove each link on a real phone on
mobile data.

## What needs the owner

- An Apple Developer Program membership, an app record, and the owner as an internal tester.
- Their phone registered for the registered-device build, and the signing identity on their own Mac.
- An App Store Connect key and a distribution identity, entered by the owner as secrets in the protected `testflight`
  environment.
- A push key, stored in the Keychain of the development Mac. It never goes to the hosted runner.
- The phone for two days, with no other network app needed, and about an hour of help, once on a guest Wi-Fi with a sign-in
  page.
- Approval of each push. This includes merging the workflow and the test app to `main`, because the protected
  environment accepts no other branch.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Is any message or event lost or doubled when connections drop? | `disconnects` |
| Q2 | Is the inbox right within two seconds of reconnecting, without push? | `reconnect` |
| Q3 | Does every push that arrives decrypt? How long does one take? | `push` |
| Q4 | Does pairing refuse everything it should? | `pairing`, `requests` |
| Q5 | Does an approval work only with Face ID and only once? | `approval` |
| Q6 | Does a build from each distribution route install, pair and sync, and can its expiry be read? | `routes` |
| Q7 | Does the phone's own notice fire when the host is silent, and only then? | `quiet` |
| Q8 | Does the link hold on a real phone: direct at home, through a relay elsewhere, over a change from Wi-Fi to mobile data; and can the app tell "this phone is offline" from "the host is silent"? | `link` |
| Q9 | How are the dates read that can stop the phone path, and by whom? | `dates` |

iOS suspends apps and closes their sockets, so the design relies on a cursor. If a message can be lost or doubled here,
no later lane can repair it. Push is a hint; its delay is recorded and never gated.

## Read first

- `08-rulings.md`: R-010, R-011, R-016, R-080, R-081, R-090, R-092, R-111, R-122, R-350 to R-359
- `lanes/E22-connection-without-vpn.md`, "What only a real phone can show"; `spikes/E22/README.md`
- `07-contracts.md`: section 2, `devices`, `push_tokens`, `events`, `messages`, `client_ops`; section 3, first two
  paragraphs; section 4, the routes named below; section 7, `SignedAuthority`, `ApprovalBody`, `ActionContent`; section
  11, the rows on pairing and nonces, approval expiry, and "Quiet-host notice on the phone"
- `03-decisions.md`: D22, D23
- `02-architecture.md`: sections 3.4, 4.3 and 15 ("The phone build")
- `04-security.md`: SEC-001 to SEC-004, SEC-008 to SEC-011, SEC-032, SEC-033, SEC-118, SEC-133 to SEC-136; tests ST-01,
  ST-05, ST-06
- `06-verification.md`: section 4.2; section 3, rows "Inbox after reconnecting" and "Push latency"
- `05-build-plan.md`: section 3, "Phone builds"; section 5, row E7
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands

## In scope

- A small server on a development Mac and a small app: one thread, a composer, an inbox list, a test panel and a
  notification extension.
- Pairing, signed requests, resume by cursor, 200 forced disconnects, encrypted push, one approval key, the quiet-host
  notice, the link on real networks, and the dates of rule 18.
- Both routes to the phone: a TestFlight upload from hosted CI, and a build signed for a registered device on the
  owner's Mac.

## Out of scope

- The product's gateway (L02), app (L09a), push sender, extension and `testflight.yml` (L09b), and shared signing
  vectors (L01).
- Purge, grants, Live Activities, widgets, re-pairing after a restore (L34). Any use of the host.

## Interfaces

**Routes used**, under `/v1` and named as in contracts section 4: `POST /pair/complete`, `GET /pair/status`,
`POST /hello`, `GET /snapshot`, `GET /sync`, `WS /stream`, `POST /threads/{id}/messages`, `GET /inbox`,
`POST /push/register`, `POST /actions/{id}/decision`.

**Push registration:** `{kind: alert, token, environment, topic, pushKey}`.

**Push message.** The alert text is generic. The encrypted body sits in one custom field, with `mutable-content: 1`.
Default scheme: P-256 key agreement with a fresh sender key, HKDF-SHA256, then AES-256-GCM, with the event id as
authenticated data. Platform cryptography only.

**Handed on:**

- To L02: anything in the routes, the first WebSocket frame or the pairing states that did not fit.
- To L09a: the disconnect test, the key classes, the content of the QR code.
- To L08: how the dates of rule 18 are read, and by whom.
- To L09b: the push scheme with one synthetic test vector, the runner image and Xcode version, the signing and upload
  steps for each route, how the expiry of each kind of build is read, what the extension can do with the pending notice,
  and the figures of rule 17, which L88 holds its own against.

**Result file**, one page: pass or fail for Q1 to Q8, the table of Q9, the disconnect counts, median and worst push
delay as aggregates, the test vector, image and SDK versions, the proposed text for D22 and D23, and facts for the lanes
above. No phone model, network name, team id, bundle id, push token or key.

## Behaviour

1. **Server.** TypeScript with SQLite on a development Mac, on a Unix socket, with the host's side of
   `spikes/E22/link` in front of it and the maker's free relay (R-350). No port, no forward and no public tunnel. The app uses the
   same package. The library is `IrohLib` 2.0.0 or later.
2. **App.** SwiftUI, iOS 27, Swift 6, GRDB. Generate the project from a spec.
3. **Pairing.** The QR code holds the host's link key and its relay, a one-time code of 128 random bits and the SHA-256 of the daemon's
   identity public key. The code lasts five minutes, works once and is held in memory only. The phone makes its device
   key and its approval key in the Secure Enclave and claims the code with both public keys. Both screens show six
   digits, and the owner answers on both: the phone sends its answer to `/pair/complete`, the Mac takes its own.
   `/pair/status` answers `pairing_pending` until both said yes, and no key is active before that. The phone accepts the
   server only if its key matches the QR code and it signs a fresh challenge at `/hello`.
4. **Signed requests.** Sign method, path, body digest, time and nonce. The server refuses a clock difference above 60
   seconds and a nonce used in the last five minutes. The server's first WebSocket frame is `{challenge}`, and the
   client answers `{epoch, after, signature}`.
5. **Resume.** The server emits numbered events at random intervals. The phone stores the last applied `seq` in the same
   transaction as the event. A client without a cursor takes a snapshot, whose `seq` is the last event it includes, and
   reads the events after it. Each message has a `clientOpId` and stays in the outbox until acknowledged. The server
   writes the message, its events and the stored response in one transaction, and a repeat returns that response.
6. **200 forced disconnects** on the real phone, 100 on Wi-Fi and 100 on mobile data. In each group cut the connection
   from the server, from the app, in the middle of a frame, and after the commit but before the acknowledgement, at
   least 20 each. In each group at least 5 cuts use flight mode and 5 suspend the app for over 5 minutes. At the end
   compare both databases by `seq` and `clientOpId`.
7. **Reconnect.** With push switched off, change the inbox while the phone is away. Measure from the moment the app is
   open with a network path to the moment thread and inbox are right.
8. **Push.** Send from the server straight to Apple's push service with a provider token (ES256, renewed every 20 to 60
   minutes). The phone's push key is separate from its other keys and sits in a Keychain group shared with the
   extension, readable after first unlock. On any failure the generic text stays.
9. **Push states**, 20 each on mobile data: app open, app suspended, app closed by iOS, phone locked. Add 5 with a wrong
   key, 5 near the 4 KB limit, and 5 after a phone restart before first unlock. Test the sandbox service with a
   development build and the production service with a build from each route.
10. **Approval.** The approval key needs Face ID for the currently enrolled face. The phone signs an `ApprovalBody` over
    the digest of an `ActionContent`; both sides build the canonical JSON themselves. The server consumes it once. It
    refuses a changed digest, a second use, an expired one, another epoch and a signature by the device key. A push
    offers Deny only; approving needs the app open.
11. **Quiet-host notice.** The server sends `nextExpectedAt` with each snapshot and page of events. The app schedules a
    local notification for the earlier of 26 hours after the last contact and 30 minutes after `nextExpectedAt`, and
    replaces it on every contact. Test with 5 minutes in place of both, with a next delivery that moves earlier and one
    that moves later, then once with the full interval. While the app is suspended only a push can make contact, so test
    whether the extension can replace the pending notice.
12. **Route 1, TestFlight.** Run by manual dispatch on `main`, in the `testflight` environment, on the hosted macOS
    image L00 recorded, with the Xcode version chosen explicitly. Actions are pinned to a commit and permissions are
    read-only. Import signing material into a temporary keychain and delete it in a step that always runs. Mark the
    build for internal testing only. Print no secret, team id or bundle id.
13. **Route 2, registered device.** Archive and sign on the owner's own Mac for the registered phone and install it. Its
    signing profile lists device ids, so neither the profile nor the build ever reaches hosted CI or the repository.
14. With the build from each route, repeat pairing, 20 cuts and the suspended push state. Record how the app or the
    daemon can read the expiry date of that build: from the signing profile inside it, or from the upload date and the
    stated lifetime.
15. **Mobile data.** With Wi-Fi off, record the time from opening the app to synced after 1 minute, 1 hour and one night
    suspended, whether the way was direct or through a relay, and battery use over one day.
16. Messages are synthetic and no model is called. Spending is 0 dollars beyond the membership; standard runners only.
    The workflow never runs on a pull request, never uses `pull_request_target` and has no schedule.
17. **The link on real networks.** On the home Wi-Fi, mobile data, a guest Wi-Fi with a sign-in page and one that lets only
    port 443 out; each also with a VPN of another maker on. For each: direct or relay; time to the first answer after 1 minute and one
    night suspended; a file of 25 MB both ways. Walk out of the Wi-Fi while an answer streams, 20 times, and back. When does iOS ask
    for "Local Network", and what changes after a no? Tell "this phone is offline" from "the host is silent", and count how
    often that is wrong.
18. **Dates.** For each of these record where the date is found, which program can read it without new rights, and what
    happens on the day: the expiry of each kind of phone build; the signing profile of a Mac app; the developer
    membership; the bill of the relay's platform. A date no program can read is typed in by the owner once a year.

### Measurements

| Measurement | Unit |
|---|---|
| Events and messages: sent, lost, doubled, out of order | count for each network and kind of cut |
| Reconnect to right thread and inbox | ms, median, 95th percentile and worst |
| Push, send to shown, for each state | seconds, median and worst; delivered / sent. Recorded, not gated |
| Push opened by the extension; time used | count; ms |
| Refusal tests | refused / total |
| Offline and silent told apart, wrongly reported | count / tried |
| Notice: fired on time; replaced by the app, by the extension | yes or no; error in seconds |
| Hosted build: job time; upload to installable | minutes |
| Each route: installs, pairs, syncs, expiry readable, lifetime | yes or no; days |
| Direct or relay, first answer, 25 MB each way, for each network of rule 17; battery used in a day | count; ms; s; % |
| Changes from Wi-Fi to mobile data and back: silence, lost, doubled | s, median and worst; count |

## Files

```
spikes/E7/server/                 package.json, pnpm-lock.yaml, src/, test/
spikes/E7/app/project.yml         spec; Sources/{App,Extension,Sync,Seal}/, Tests/
spikes/E7/run.sh                  one entry point: disconnects, compare, push, reconnect
.github/workflows/testflight.yml  filled in for the spike, back to L00's stub at the end
docs/plan/spike-results/E7.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `compare.finds` | unit | The comparison notices a planted lost, doubled and swapped event |
| `seal.vector` | unit | A body sealed in TypeScript opens in Swift; a changed byte, wrong key or wrong event id fails |
| `canonical.same` | unit | Both languages give the same digest for one `ActionContent` with non-Latin text |
| `pairing` | integration | Refused: a request signed after only one of the two answers, a used code, one after five minutes, one after a restart, a normal route while pending, a second server with another identity key |
| `requests` | integration | Refused: a replay, a changed body, an old clock, a reused nonce, an unpaired key |
| `disconnects` | phone | 200 cuts, nothing lost or doubled |
| `reconnect` | phone | Thread and inbox right in time, with push off |
| `push` | phone | Every push that arrives is opened; the generic text stays on failure; nothing private is in clear text |
| `approval` | phone | Face ID each time; every bad signature refused; one use |
| `quiet`, `link` | phone | The notice fires on silence, at the earlier time, and not while the app has contact; rule 17 |
| `dates` | dev Mac, phone | Every row of rule 18 has an answer |
| `routes` | phone | Both builds install, pair and sync, with a known expiry |

## Gate

The criteria are fixed now.

| Command | Passes when |
|---|---|
| `pnpm --dir spikes/E7/server test` | Pairing, request, seal and digest tests pass |
| `spikes/E7/run.sh disconnects && spikes/E7/run.sh compare` | 0 lost and 0 doubled in 200 forced disconnects |
| `spikes/E7/run.sh reconnect` | Thread and inbox are right within two seconds of reconnecting, in every measured case, with push off |
| `spikes/E7/run.sh push` | Every delivered push in the open, suspended, closed and locked states is decrypted. The delay is recorded and not gated. The state before first unlock is reported apart |
| `spikes/E7/run.sh routes` | A build from each route installed, paired and synced, and its expiry date was read |
| `pnpm check:workflows && pnpm check:secrets && pnpm check:leaks` | No finding, the result file included |

Every refusal test must be refused, the quiet-host notice must fire on silence and stay quiet while the app has contact,
and Q8 and Q9 must have an answer.

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md`.

| Outcome | What the plan does |
|---|---|
| Everything passes | D22 and D23 stand. L09a and L09b take the scheme, the steps and the disconnect test |
| Anything is lost or doubled | Fix it in the spike and run all 200 again. No pass with an exception. L09a does not open |
| The inbox is late | The designer rules on the snapshot or the sync route before L02 opens |
| Encrypted push fails | Generic text only; the app fetches the content when it is opened |
| Push is slow or drops | Nothing changes: push is a hint. The figure goes to L09b |
| TestFlight fails | L09b ships the registered-device build only and `testflight.yml` stays a stub |
| The registered-device build fails | L09b is blocked until it works, because continued use rests on it. TestFlight carries the betas meanwhile |
| Expiry cannot be read for a route | L09b records the date when the build is made |
| The extension cannot replace the notice | The designer rules on the interval, since the notice would fire for an owner who only reads pushes |
| No network reaches the host directly | Nothing changes for text; the relay's figures become the promise, and L88b comes before large files |
| The app cannot tell offline from silent | One banner says "Your Mac cannot be reached from here" |
| A date cannot be read | The owner types it in, and L08 lists it |
| A route or first frame does not fit | A change request before L02 opens |

### Clean-up

Unpair, delete the app, expire the TestFlight build, remove the server database and the Keychain items.
Put the stub back in `testflight.yml`. The owner decides whether the app record, registered phone, secrets and push key
stay for L09b. Keep the disconnect test and the seal code until L09a and L09b have ported them, then delete
`spikes/E7/`.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-001, SEC-002 | Two Secure Enclave keys; approving needs Face ID |
| SEC-003, SEC-004 | `pairing`: five minutes, one use, memory only, six digits confirmed on both screens |
| SEC-008, SEC-009, SEC-350 | A private socket and no port; both link keys pinned; every other route signed; clock and nonce limits |
| SEC-010 | The phone refuses a server with another identity key and sends it nothing private |
| SEC-032, SEC-033 | `approval`: bound to digest, epoch and expiry, used once |
| SEC-118 | No name, recipient, code or usable approval in clear text |
| SEC-133 to SEC-136 | The protected environment, manual dispatch on `main`, pinned actions, least permissions, no self-hosted runner |

## Audit notes

Spikes are not audited. The designer checks first: whether cuts after the commit and before the acknowledgement are in
the count; whether the reconnect runs had push off; whether a missing push was counted as missing and not as a failure
to decrypt; whether logs or the result file hold a device id.

## Defaults for open points

| Point | Default |
|---|---|
| Runner image and Xcode | What L00 recorded in `dependencies.md`. The default macOS label has no iOS 27 SDK |
| Signing for route 2 | An ad hoc distribution profile, which lasts a year |
| Upload tool for route 1 | Apple's own command-line tool in the chosen Xcode |
| Push topic | The app's bundle id, read from a git-ignored local file or an environment secret |
