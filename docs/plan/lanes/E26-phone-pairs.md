# E26. The phone as the one that pairs

| | |
|---|---|
| Phase | 4, before L92f |
| Size | M |
| Needs | L92j; a real iPhone; two Matter test devices, one on Wi-Fi and one on Thread; a border router |
| Unblocks | L92f, or drops it |
| Branch, code, result | `spikes/E26/`, `spike-results/E26.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A new Matter device speaks only Bluetooth until somebody gives it the home's Wi-Fi or Thread network. The host
uses no Bluetooth (R-465), so until this slice he adds a new device to Apple Home first. This spike finds out
whether our iPhone app can do that first step itself, with Apple's own frameworks and the entitlements a build of
ours can get, and hand the device to the host.

The builder reads Apple's current documentation of the framework for adding Matter devices and of the Thread
credentials first, and writes down each interface with the system version it was read for.

## Questions

| # | Question | Pass |
|---|---|---|
| Q1 | Which entitlements does the flow need, and does a build signed for registered devices, and one for TestFlight, get them? | Both builds run the flow |
| Q2 | Can the app's extension take a new device in over Bluetooth and give it the Wi-Fi network without our app ever holding the Wi-Fi password? | Yes |
| Q3 | For a Thread device: does the system give the device the home's Thread network when the border router is Apple's, and when it is another maker's? | Yes for at least Apple's |
| Q4 | Can the device end on the host's fabric with no key of that fabric on the phone: by the phone opening a pairing window for the host, or by the host signing the device's certificate over the link? | One of the two works; which one is in the result |
| Q5 | Can the same step add the device to Apple Home too, so that he does it once? | Yes or no; a no is said to him |
| Q6 | With the read permission of HomeKit on the iPhone: can the app list the names and rooms of his Apple Home to name what was shared (read only)? What does the question to him say? | Yes or no. A yes is a change request to R-466, not a part of L92f |
| Q7 | How long does one device take, from the scan to its tile? | At most 60 seconds |

Two noes among Q1, Q2 and Q4, and L92f is not built: its row becomes `dropped`, and R-488's words for a
Bluetooth-only device stay.
