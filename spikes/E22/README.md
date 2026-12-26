# E22. The connection without a VPN

The result and the decision: `docs/plan/lanes/E22-connection-without-vpn.md`. This folder is what produced the figures. Our relay
grew out of it and lives in `relay/`. L88 takes over `Way`, `Http`, `Iroh` and `Dual`.

| File | What it is |
|---|---|
| `daemon.mjs` | A stand-in for `xinud`: signed requests, one WebSocket, messages known by their id, a file of 25 MB. On a port or a Unix socket |
| `tap.mjs` | Stands before a relay, undoes the WebSocket masking and searches every byte for a planted text |
| `tamper.mjs` | A relay's operator who changes bytes |
| `link/Sources/XinuLink/Way.swift` | One byte stream, over iroh, TCP or a Unix socket |
| `link/Sources/XinuLink/Http.swift` | HTTP/1.1 and WebSocket on such a stream, with signed requests |
| `link/Sources/XinuLink/Iroh.swift` | Endpoints, the list of keys, and joining a stream to the daemon |
| `link/Sources/XinuLink/Dual.swift` | Two ways side by side: going over, coming back, the switch |
| `link/Sources/xlink/` | The command that runs all of it: `host`, `duo` (a host on two relays), `pipe` (a port of this Mac for a client that knows nothing of iroh), `soak`, `once`, `bench`, `idle`, `plant`, `watch`, `flood` |

## Run it again

Keep build output outside the repository.

```
swift build -c release --package-path spikes/E22/link --scratch-path "$BUILD"
X="$BUILD/release/xlink"
node spikes/E22/daemon.mjs 47999 &
ID=$("$X" id --key phone.key); echo "$ID" > allow
"$X" host --key host.key --allow allow --to 47999 --relay none &      # prints its key and its addresses
"$X" bench --key phone.key --host <its key> --direct <its address>
```

With a relay: start `relay/src/main.ts` as `relay/README.md` says, give `--relay <address>` to both sides and `--dial <address>` to the
client. `duo --own <address> --free <address>` and `soak --own ... --free ... --choice auto --flip 8:free,16:own` are the runs with
two relays. To keep a client from going directly, start it under a sandbox profile that denies UDP to all but the resolver.

The Swift package fetches the maker's ready archive by checksum. Version 2.0.0 is needed: the versions before it can be ended by
one packet.
