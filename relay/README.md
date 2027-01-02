# The owner's relay

A small container that passes sealed bytes between the apps and the host when they cannot reach each other directly.
It holds the stock `iroh-relay` program, pinned by version and digest, and a door of about 700 lines in front of it.
Rules: `docs/plan/08-rulings.md`, R-353 to R-356 and R-585.

**What it knows.** The public keys of the hosts, from a setting. In memory only: the public keys of their devices and how
much it sent this month, both given again by each host after a restart. It has no secret, no volume and no data of the
owner. Anyone may read this folder and the image. **What it can do to you.** Stop passing bytes. It cannot read them and cannot pretend to be a host or a device,
because the apps and the host check each other's keys through it. All that it can see: `docs/operations/relay.md`. The proof, on a Mac:
`sh relay/test/sealed.sh`.

**What it writes.** One line at its start. The stock program's own log is off, because it can name keys and addresses.
The platform in front of it keeps its own request log, with the addresses of callers; that is not ours to switch off.

## Settings

| Name | Meaning |
|---|---|
| `HOST_KEYS` | The link keys of the hosts it serves, 64 hexadecimal digits each, a comma between. Public keys, not secrets. The apps show yours: "This Mac", "Connection", "Add your own relay" |
| `MONTH_GB` | The most it sends in a month, by UTC. 40 unless you say otherwise: at most 2 dollars at 0.05 a GB. At the limit it ends every connection until the month is over, and the apps use the free relay |
| `PORT` | 8080 |
| `RELAY_URL` | Only with a name of your own: `https://` and the name. Else `RAILWAY_PUBLIC_DOMAIN` is used, which the platform sets |

## What it costs

Memory (10 dollars a GB and month) and what it sends (0.05 dollars a GB) are all that counts. At rest that is under a dollar a
month. What comes in, waiting connections and builds are free there. Strangers cost next to nothing: they get few answers and no
place (`src/strangers.ts`). An hour of the live picture at the rate that the apps ask for over a relay is 0.45 GB, 2 cents.

## Put it on Railway

You need a paid plan and the Railway command line, signed in (`railway login`). In a clean checkout of a released tag, with
the key of your Mac, which either app shows and copies ("This Mac", "Connection", "Add your own relay"):

```sh
node relay/deploy.mjs <the key of your Mac>
```

It makes the project `xinu-relay`, sets the limits, puts the relay there, and ends well only when the limits hold and
`/healthz` answers. The last line is the address. Your other projects are not touched. When it stops, it says where; start it again.

What it does, step by step, if you would rather do it by hand, from an empty folder of its own:

```sh
relay=<path of this folder>
railway init --name xinu-relay
railway add --service relay --variables "PORT=8080" --variables "HOST_KEYS=<the key of your Mac>"
railway status --json | node $relay/settings.mjs | railway environment edit --message limits --json
railway domain --service relay --port 8080          # prints https://<name>
railway up $relay --service relay --path-as-root --ci
railway status --json | node $relay/settings.mjs --check
curl -sS -o /dev/null -w '%{http_code}\n' https://<name>/healthz      # 200
```

**Do not leave out the two lines with `settings.mjs`.** Railway no longer reads a `railway.json` of a new service and says nothing
about it. Without the limits a fault or an attack could use, and bill, all that the plan allows. With them it is one copy, a
quarter of a processor and 96 MB, a health check, and a restart at each exit.

**Only Railway, as it is.** The door tells callers apart by the header `x-real-ip`, which Railway's own front sets and nobody outside can.
Without such a front whoever calls could write any address there and get around the limits for strangers.

Then on the same page of the app, enter `https://<name>/`. The host connects and sends its list of devices, and the page says "Both ends have used it" once that is so.

**Set an e-mail alert for usage, not a hard limit,** if other projects share the workspace: the hard limit takes all of them
offline.

## Change something

- **A second host:** `node relay/deploy.mjs <first>,<second>`: always the whole list. This restarts the relay.
- **A new or a lost phone:** nothing. The host tells the relay within a second, and what a removed device has open there is cut or ends
  within 10 seconds. For at most 30 days it may still come to hear that it was removed, with 64 KB a day and no more.
- **A Mac that was restored** has a new key. Put it into `HOST_KEYS` in place of the old one, as above.
- **A new version:** change `VERSION` and both digests in the `Dockerfile` in a reviewed change, then `node relay/deploy.mjs` without a key.
  Take a release that is at least seven days old, unless it repairs a published fault.
- **Each deploy or restart** cuts the connections that pass through the relay. Whoever is on it goes over to the free relay by
  itself within about 10 seconds, unless "Our relay only" is chosen; then it connects again when the relay is back. No message is lost or doubled.
- **Remove it:** "Stop using it" on that page first, then `railway delete --project xinu-relay`.

## Try it

`node --test relay/test/door/*.test.ts` needs nothing else. `sh relay/test/image.sh` needs Docker: it builds the image and tries it
with the real program. `sh relay/test/family.sh` needs Linux and `sudo`: it shows with the real library that a relay is reached
over IPv4 at once where the system refuses IPv6. A relay that runs somewhere is tried with a host key made for that, never with the real one:

```sh
HOST_SEED=<64 digits> node relay/test/support/try.ts --key                          # for HOST_KEYS
HOST_SEED=<the same> node relay/test/support/try.ts https://<name> https://<name>/ 100    # megabytes to pass
```
