# E25. The house process on the host

| | |
|---|---|
| Phase | 1, before L92j |
| Size | M |
| Needs | L08; a development Mac; the host for Q1 to Q4, with the owner's go-ahead |
| Unblocks | L92j. L92a and L92i do not wait for it |
| Branch, code, result | `spikes/E25/`, `spike-results/E25.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

R-462 puts everything that touches the home network into one child of Xinu Host's helper, and R-461 rests the
`matter` driver on one library. This spike proves on real machines that macOS lets such a child work the way the
rule needs, and measures on the host what the library costs, before L92j puts the real network behind the
ports of L92a. L92a itself is built meanwhile against the library's simulated devices and holds the same
figures in its own gate. No real device is paired: the
devices are the library's own simulated ones, on the development Mac.

## Questions

| # | Question | Pass |
|---|---|---|
| Q1 | A Node child started by the signed helper with responsibility kept: whom does macOS name in the question "Local Network", and when does it ask? | Xinu Host, once, at the child's first local packet |
| Q2 | Does the grant hold behind the lock, with the lid closed, after a restart with the account signed in, and after an update of the app with the same signing identity? | Yes to all four; a no is reported with the exact case |
| Q3 | What happens in a second account of the same Mac that never started the child? | No question appears there, and its own child would be refused by the system until asked |
| Q4 | Can the helper read what R-464 needs for the mark (the default router's hardware address, the subnet, the on-link prefixes, the kind of link) with no permission for location, and does a VPN leave it unchanged? | Yes |
| Q5 | The library as a controller, pinned version: commission over IP, subscribe, set and read, for a light, a plug, a lock, a thermostat, a blind and a bridge with 12 children | Each works against the simulated device; what does not is listed |
| Q6 | Memory and processor of the process with 10, 25, 40 and 80 simulated nodes, after an hour, still and under 10 acts a second | At most 150 MB at 25 nodes among 40 devices and 0.5 percent of a core when still; the curve is in the result |
| Q7 | Sessions after sleep of the Mac, after a change of the device's address, after the device restarts | Back inside 30 seconds with no new pairing |
| Q8 | The time of one act: from the line on the channel to the device's confirmation, on the local network | A median of at most 60 ms for a device on Ethernet or Wi-Fi |
| Q9 | Does the host route to a device on Thread through a border router that is in the house (only if E24 found one; read the routing table, send nothing to the device)? | Yes or no; a no moves Thread devices to "through the maker's bridge" in R-463 |
| Q10 | The same child inside the sandbox profile of R-462, point 8: is the question still asked for Xinu Host, does the local network work, and does every try of ST-33 fail from inside it (the Messages store, the screen, an Apple event, a Keychain item, a child process)? | Yes to all three, with the profile in the result |

## What a no changes

- Q10: a profile under which the network works and nothing else does is a condition of L92j. If kept
  responsibility and the profile do not hold together, the arrangement below is tried with the same profile.
- Q1 or Q2: the process is started by launchd as an agent of its own with the app's bundle identifier named in
  its property list, and the spike repeats Q1 to Q3 for that arrangement. If that fails too, L92j does not open
  and the designer is asked.
- Q6: the driver `matter` holds a limit of nodes that is told to him, or runs in a process of its own.
- Q5: a kind that fails is reached through its maker's bridge or `hass`, and R-463 says so.

The result file holds figures and yes or no. No name of a network, an account or a device.
