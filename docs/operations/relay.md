# What whoever runs a relay can see

For the owner. A relay passes bytes between your devices and your Mac when they cannot reach each other directly. There
are two: the free one of iroh's maker, and your own, which runs at Railway if you set one up (`relay/README.md`). The rule
behind this page is R-357 in `docs/plan/08-rulings.md`.

## In one paragraph

Railway, and whoever runs any other relay, can see that your Mac and your devices connect, when and for how long, from
which internet addresses, and how much they send each other. From the addresses they can guess roughly where a device is
and which network it uses, and from the times and amounts when you are active and that something large was sent. They
cannot see what: not your messages, files, notices, names or pairing code, because all of it is sealed on one device and
opened only on the other. They cannot pretend to be your Mac or change anything on the way, because your devices check
your Mac's key themselves. They can stop passing bytes; then the other relay takes over, unless you chose one relay only.

## Everything that is open to them

| What | Why it is open |
|---|---|
| The internet address of each side, the times, the sizes and the number of the packets | No relay can work without them |
| The public link key of your Mac and of each device: long numbers that stay the same and hold no name | The relay has to know where a packet goes. A key shows that it is the same device as yesterday, not whose it is |
| While you pair, one more public key, made from the code | The code cannot be worked out from it |
| The name of the protocol, `xinu/1` | It stands in the first packet of a connection. It shows that the two ends are Xinu Bot |
| At your own relay: the list of the keys that may use it, signed by your Mac, and how much was sent this month | So that it serves nobody else, and stops at your limit |
| At your own relay, for at most 30 days: which keys belong to devices that you removed | So that such a device can still hear that it was removed, and move next to nothing else |
| At your own relay, in memory for a day: the internet addresses from which your devices and your Mac came | So that a crowd of strangers cannot keep you out. They are written nowhere |

The free relay sees the same but for the last three rows, when it is the one in use. With a direct way both see that your devices
are there and next to nothing of what they send. Notices to a locked phone go through Apple, not through a relay.

## How we know

`sh relay/test/sealed.sh` runs the real daemon, the real library that seals, and the relay as Railway runs it, and puts
somebody in front of the relay who writes down every byte. A phone pairs, chats, sends and fetches a file and gets a
notice, each with a word that nobody writes by chance.

- **Nothing can be read.** Those words, the pairing code and the secret keys are looked for as they are, as UTF-16, hex and
  Base64, inside anything that could be compressed, and in the first packets of each connection, which whoever carries
  them can open. The same search finds each of them in front of the daemon, so it does find what is there. What passed
  cannot be made smaller either, as readable text could.
- **A relay that lies gets nowhere.** It changes bytes, says packets twice and again later, and puts another host in the
  place of yours. Changed bytes are sent again, a repeated message counts once, and the false host gets no byte.

It needs a Mac with Swift. The library is the one of the spike E22 until the apps carry their own.
