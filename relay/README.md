# The owner's relay

A small container that passes sealed bytes between the apps and the host when they cannot reach each other directly.
It holds the stock `iroh-relay` program, pinned by version and digest, and a door of about 250 lines in front of it.
Rules: `docs/plan/08-rulings.md`, R-353 to R-356.

**What it knows.** The public keys of the hosts, from a setting. The public keys of their devices, in memory only and
sent again by each host. It has no secret, no volume and no data of the owner. Anyone may read this folder and the
image. **What it can do to you.** Stop passing bytes. It cannot read them and cannot pretend to be a host or a device,
because the apps and the host check each other's keys through it.

**What it writes.** One line at its start. The stock program's own log is off, because it can name keys and addresses.
The platform in front of it keeps its own request log, with the addresses of callers; that is not ours to switch off.

## Settings

| Name | Meaning |
|---|---|
| `HOST_KEYS` | The link keys of the hosts it serves, 64 hexadecimal digits each, a comma between. Public keys, not secrets. `xinu link key` prints one |
| `PORT` | 8080 |
| `RELAY_URL` | Only with a name of your own: `https://` and the name. Else `RAILWAY_PUBLIC_DOMAIN` is used, which the platform sets |

## Put it on Railway

You need a paid plan and the Railway command line, signed in (`railway login`). In a clean checkout of a released tag:

```sh
cd relay
railway init --name xinu-relay
railway add --service relay --variables "PORT=8080" --variables "HOST_KEYS=<the key that 'xinu link key' prints>"
railway domain --service relay --port 8080          # prints https://<name>
railway up --service relay --path-as-root . --ci
curl -sS -o /dev/null -w '%{http_code}\n' https://<name>/healthz      # 200
```

Then, at the host or in either app: Settings, Connection, "Our relay", enter `https://<name>/`. The host connects, sends
its list of devices, and the app shows "Our relay" with a green mark after both ends have used it once.

`railway.json` holds the health check, one copy, restart at each exit, 1 processor and 256 MB. **Set an e-mail alert for
usage, not a hard limit,** if other projects share the workspace: the hard limit takes all of them offline.

## Change something

- **A second host:** `railway variable set --service relay "HOST_KEYS=<first>,<second>"`. This restarts the relay.
- **A new or a lost phone:** nothing. The host tells the relay within a second.
- **A new version:** change `VERSION` and both digests in the `Dockerfile` in a reviewed change, then `railway up` as above.
  Take a release that is at least seven days old, unless it repairs a published fault.
- **Each deploy or restart** cuts the connections that pass through the relay. The apps go over to the free relay by
  themselves within about 10 seconds and come back later. No message is lost or doubled.
- **Remove it:** choose "iroh's free relay only" in the app first, then delete the project.

## Try it on your own machine

`node --test relay/test/door/*.test.ts` needs nothing else. To run it whole, put the `iroh-relay` program of the pinned
release somewhere and start:

```sh
RELAY_BIN=<path> RELAY_URL=http://127.0.0.1:8080 HOST_KEYS=<key> node relay/src/main.ts
```
