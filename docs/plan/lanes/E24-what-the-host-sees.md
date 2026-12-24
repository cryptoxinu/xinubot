# E24. What the host sees at home

| | |
|---|---|
| Phase | 1, at any time; before L92j |
| Size | S |
| Needs | The owner's go-ahead, and the host standing in his home network |
| Unblocks | L92j: which driver is added before it opens, and the words of his first screen. L92a and L92i do not wait for it |
| Branch, code, result | `spikes/E24/`, `spike-results/E24.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Section 29 of the rulings ships four drivers and expects that Matter reaches most of what he owns. This spike
finds out, by listening only, what his home really holds: how many devices announce themselves, by which signs,
which of them are ready for Matter, whether a Thread border router and a Home Assistant are there. Its answer
says which driver comes next and how much of his house the first evening will show. L92a builds `matter`
against simulated devices meanwhile and does not wait.

**Run on 2026-12-24.** The result is `spike-results/E24.md`: `matter` alone is the driver of the first slice.

## Rules of the spike

1. **Listening only.** The program browses the Bonjour types of R-465 and listens for SSDP announcements for 15
   minutes. It may send the standard browse queries of Bonjour and one SSDP search for the root device. It opens
   no connection to any device, reads no description, tries no login and writes nothing to anything.
2. **Only at home.** It runs after the owner has said, on the day, that the host stands in his home network. On
   any other network it is not started.
3. **Nothing personal is kept.** Names, addresses, hardware addresses and serial numbers are held in memory for
   the count and written nowhere. The result file holds counts by sign, by kind and by maker family, and yes or
   no for the questions below.
4. It is a command-line tool run from Terminal on the host by the owner or with him, so macOS allows it the local
   network without a question (Apple's note TN3179). It installs nothing and leaves nothing behind.

## Questions

| # | Question | Decides |
|---|---|---|
| Q1 | How many devices announce themselves, by sign? | Whether finding by listening is enough |
| Q2 | How many are Matter devices already on some controller (`_matter._tcp`), and how many accessories of Apple Home (`_hap._tcp`) say they are paired? | How much is shared by a pairing code, and how long his first evening is (20 seconds a device) |
| Q3 | Is there a bridge that `hue` reaches, and how many relays that `shelly` reaches? | Whether `shelly` is moved forward from L92d |
| Q4 | Is a Thread border router announced (`_meshcop._udp`)? | Whether devices on Thread can be reached at all |
| Q5 | Is a Home Assistant announced? | Whether `hass` is moved forward from L92d |
| Q6 | Which maker families appear that the list of R-463 gives only a cloud or no route? | What the helped way must do first, and what is said to him before he starts |
| Q7 | How many accessories of Apple Home are of kinds that have no Matter (by their announced category)? | Whether E27 is worth asking him about |

## Pass

The result file answers Q1 to Q7 with counts. There is no fail: an empty house is an answer. If more than a third
of what announces itself has no route in L92a, the designer names the driver that is added before L92j opens.
