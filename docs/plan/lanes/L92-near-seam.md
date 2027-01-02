# L92d and L92j: the seam of `xinu-near`

CHANGES 1192, R-631. `xinu-near` speaks to one device at home over HTTP or pinned TLS, for one connector that the owner has signed
(rules 69 to 71). `xinu-house` has no TCP (R-624) and keeps the keys of the house, so it is not the one. L92d builds the
program, the protocol and the simulated host; L92j builds the half of Xinu Host. Both build against this page.

**One process for one device.** Its port is fixed at launch, and it gets the key of that device alone.
Another device, or the same one at another port, is another process. At most four run at once. The program is
`daemon/src/house/near/main.ts`, the side of `xinud` is `daemon/src/house/nears.ts`. L92d defines the methods in
`proto/schema/helper.json`.

## Xinu Host, asked by `xinud`

| Method | Parameters | What it does |
|---|---|---|
| `near.start` | `slot` 1 to 4, `word` as in `house.start`, `port` 1 to 65535, a whole number, `mark` as in `NetworkMark` | Ends what runs in that slot, waits for its end, checks the signature, connects to `run/near<slot>.sock`, says the word and starts the program with that connection. Answers `ok` |
| `near.connect` | `slot`, `word` of this start, increasing request `id`, numeric IPv4 `address`, `interface`, `by` | After ready, Xinu Host checks the destination, connects on the selected interface and passes the connected socket. Returns `connected` or a refusal in `state`. |
| `near.finish` | `slot`, `word`, `id` | Shuts down both copies of this request’s socket. An earlier request cannot end a later one. |
| `near.stop` | `slot` | SIGTERM, after 2 s SIGKILL. `ok` too when nothing runs. The program has nothing to write down |

- `mark` is the network for which `xinud` asks. Xinu Host compares it with the one of this moment directly before the launch:
  another one, or none known, is `conflict`, and nothing starts. It compares again at each change of the network and before each
  line on descriptor 4. In another one it says `{"waysOut":null}` and ends the program; while none is known it says `null` and lets
  it live. `xinud` keeps each process and each address that it has heard to the mark they belong to.
- Errors as with `house.start`: `unsupported` (not in this build; said before anything in that slot is ended, and `near.stop`
  answers `ok` there), `conflict` (stopped, or the old one lives on), `tool_failed` (signature, door, start). Xinu Host starts none by itself and none a second time.
- It ends all four with the daemon, and records each like `xinu-house`, so that Stop finds it.
- It learns the numeric endpoint and interface. It receives no device name or key. None of the parameters goes into a log but the slot.

## How it is started

- `sandbox-exec -p <profile> <node> --disable-sigusr1 <xinu-near.mjs> --port <port>`, folder `/`, only `NODE_CHANNEL_FD=4` in the environment,
  no standard input. What it writes to standard error goes to the log as that of `xinu-house` does.
- Descriptor 3: the connection to `xinud`. Descriptor 4 carries Node JSON IPC. Xinu Host sends the routers as
  `{"waysOut": ["192.0.2.1", "fe80::1%en0"]}`, or `{"waysOut": null}` for "not known". It comes first after the start and again
  with each change, exactly as for `xinu-house`. An empty list means that there is no router.
- For each connection Xinu Host sends one `net.Socket` by `SCM_RIGHTS` on descriptor 4 with its request id. The daemon
  sends the question on descriptor 3 only after the host accepts the connection. Either can arrive first. The program
  uses the socket once for that id. A check before a speaker command and the command each need their own socket.
- **Nothing that the program writes to descriptor 4 is answered.** The store of the keys of the house does not hang on it.
- It ends by itself, with 0, when either descriptor closes or at SIGTERM.

## The profile

The sandbox has no outbound network permission. Only the daemon asks Xinu Host for a connection, after checking
the address under the owner's rules. Xinu Host compares it with all local interface addresses, including mapped
addresses, and checks the routers, subnet and home mark. It checks both ends after connecting and on network
changes. A change that invalidates the connection, a replacement request, the deadline or completion shuts it down.
Only one connection is active per slot, with at most 32 starts per second. A child cannot ask for a reconnect.

Text for `/usr/bin/sandbox-exec -p`. `NODE` and `PROGRAM` are real paths.

```
(version 1)
(deny default)
(allow process-exec (literal NODE))
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.proc") (sysctl-name-prefix "net."))
(allow sysctl-read (sysctl-name "net.routetable.0.0.3.0"))
(deny process-info*)
(allow process-info* (target self))
(allow signal (target self))
(deny iokit-get-properties)
(allow file-read* (literal "/") (literal NODE) (literal PROGRAM) (literal "/private/etc/localtime")
  (literal "/private/etc/ssl/openssl.cnf") (subpath "/private/var/db/timezone") (subpath "/usr/lib") (subpath "/System/Library")
  (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld"))
(allow file-read-metadata (path-ancestors NODE) (path-ancestors PROGRAM)
  (path-ancestors "/private/etc/ssl/openssl.cnf") (path-ancestors "/private/var/db/timezone")
  (literal "/etc") (literal "/var") (literal "/tmp"))
(allow file-read* file-write-data (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow system-socket)
```

No service of the system, so no name is looked up and no key of the Keychain is asked for; no datagram, no listening, no file but
its own, no child.

## Descriptor 3, between `xinud` and the program

One JSON object a line, one request at a time.

- From the program, once: `{"event":"ready"}`, after the first line on descriptor 4. Without one it never comes, and `xinud` gives
  the start up after 10 s.
- `{"id":1,"op":"send","address":"…","interface":"en0","method":"GET","path":"/…","headers":[["name","value"]],"body":null}`.
  `body` is base64 or null. `ms`, a number up to 10 000, may stand beside them: so long at most, from the dial to the last byte.
  `xinud` gives a question 3 000, so that a second one has room. `by` has to stand there: the end of that time by the clock of this
  Mac, in milliseconds since 1970. Xinu Host checks it before the dial and again right before the first byte, and writes
  nothing from then on, also when the Mac has slept and no timer has run (CHANGES 1238). The address is the one that `xinu-house` hears the device announce now (its new question `where`,
  which L92d adds). `interface` is the one on which it was heard.
- `{"id":1,"status":200,"type":"application/json","body":"…"}`, or `{"id":1,"failed":"<why>"}` with one of `ways_unknown`, `router`,
  `this_mac`, `not_home`, `stranger`, `no_answer`, `redirect`, `too_large`, `not_http`. The status is one from 100 to 599 and the type has 200
  characters at most. `xinud` ends a program that says anything else, or a line of more than 512 KB.
- `"cert":{"name":"…","pin":null}` may stand in a request (R-674): then the same connection speaks TLS, and nothing of the request
  goes out before the device has shown a certificate that calls itself `name`. `pin` is the SHA-256 of the certificate of the first
  time, in small hex letters; with it only that one counts. Whatever does not fit is `{"failed":"stranger"}`. The answer has the
  print of the certificate beside it, as `"seal"`. No authority is asked: a bridge signs for itself.

`--simulated` is for the simulated house of a development build. A release is built without what it does.

Before sending, the program refuses an address that is not on the network of that interface, that is one of the ways out, for
which the ways out are not known, or that is one of this Mac's, whose list it asks the system for each time. It judges the
address of the open connection by the same rules, and the connection's own end must have an address of that interface, so that it
has not left through a VPN with the same numbers. It writes the first byte only then. No name is looked up, no redirect is
followed, 256 KB and 10 s are the most, and `Host` is written by the program.

The socket budget begins after `ready` and is capped by the caller’s remaining time. A cold start has its own limit. Right before the line `xinud` asks once more whether that time is over, whether the server
stands in the same network since the tap, whether the address was heard in the last 2 s, and whether it is one that has the
key. For an old or an unknown one it asks `where` again and writes nothing.

`xinud` asks for `near.stop` 60 s after the last answer, at once when the server leaves the home, the account is paused or the
connector goes, and for the longest idle one when a fifth device is asked for. For a start it gives 10 s in all, from `near.start`
to `ready`. When it gives a start up it asks for `near.stop` at once, and again when the start has ended.

## Off until three proofs are there

`near.start` answers `unsupported`, and `xinud` offers no connector for a device at home and says why, until the sitting of E25
has verified all three. `spikes/E25/near-sitting.sh` checks the profile and interface list. The prompt and positive handover require the real host:

1. macOS asks no second question "Local Network" for this program.
2. The profile refuses every direct connection. The host hands the program the connected socket of the chosen device.
3. Inside the profile it can list the addresses of this Mac: every one of IPv4 that is there outside of it.

## What remains

- Without TLS the key and the answer go over the home network unprotected, and another program there can pose as the device. The
  sheet says so before the owner signs. With TLS that is so only in the half minute in which the button is pressed.
- What a program writes about itself goes to the log of the daemon, 256 KB of each at most, and one line says that there was more.
- A router can have an address that is no way out, such as one for guests. Such a one is not in `waysOut`.
