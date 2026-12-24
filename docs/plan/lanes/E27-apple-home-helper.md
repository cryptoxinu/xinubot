# E27. Apple Home through a helper on the host

| | |
|---|---|
| Phase | On the owner's word only; not before L92j |
| Size | M |
| Needs | L92j; the owner's Apple Account signed in at the host, by him |
| Unblocks | A change request for one more driver, or nothing |
| Branch, code, result | `spikes/E27/`, `spike-results/E27.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

R-461 does not take HomeKit as the base. Some accessories speak nothing else, and E24 counts them. If that count
matters to him, this spike finds out whether a small helper app on the host can reach his Apple Home reliably
enough to be a fifth driver. It is opened only after he has read what it costs: his Apple Account signed in at
the server Mac, with his Home on it.

## Questions

| # | Question | Pass |
|---|---|---|
| Q1 | Does a Mac Catalyst helper with the HomeKit entitlement run on the host from a build signed for registered devices, and from TestFlight? A build with Developer ID does not get it | One of the two runs |
| Q2 | Does it list the accessories, read state and act behind the lock, with the lid closed, for 72 hours? | 0 failed acts of 500; state changes arrive inside 2 seconds |
| Q3 | Does it come back by itself after a restart of the Mac once the account is signed in, and after the helper is ended? | Yes, inside 60 seconds |
| Q4 | Memory of the helper after 72 hours | At most 120 MB |
| Q5 | What does a second account of the Mac see of this Home? | Nothing |
| Q6 | What does his Apple Account on the host open beyond Home, and can each of those be switched off there? | A list, for him to read before he decides |

Any no among Q1 to Q3, and no driver is proposed. The helper would talk to `xinud` as a node does and would hold
no key of ours.
