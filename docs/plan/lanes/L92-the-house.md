# L92. The house

| | |
|---|---|
| Phase | L92a: 2. L92b, L92c, L92d: 3. L92h: 4. L92e, L92f: 5. L92g: 6 |
| Size | L92a: L. L92b: L. L92c: M. L92d: M. L92e: M. L92f: M. L92g: M. L92h: S |
| Needs | L92a: E24, E25, L07, L09b, L11, L35a, L36a, L90a. L92b: L92a, L19b, L91a. L92c: L92a, L81a. L92d: L92a, L16. L92e: L92a, L25a. L92f: L92a, E26. L92g: L92a, L30. L92h: L92d, L41a, L82a |
| Unblocks | L92a: every other slice. Nothing outside this lane waits on it |
| Branch | `lane/L92a-house`, `lane/L92b-house-rules`, `lane/L92c-house-guarded`, `lane/L92d-house-helped`, `lane/L92e-house-outside`, `lane/L92f-house-phone-pairs`, `lane/L92g-house-elsewhere`, `lane/L92h-house-built` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner's server finds the devices of his home, he switches them from tiles on the iPhone and the Mac and by a
sentence in the chat, and he makes automations by talking that run as code with no model. A new device is
offered when it appears. For a device with no direct way the bot leads him to one, down to the maker's key or a
connector of its own. A tap reaches the lamp in under a third of a second at home, a quiet house costs nothing, a
lock never moves on words from outside, and every value on the screen says how old it is.

## Slices

Each slice is built, gated, audited and merged alone.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L92a, the house and its tiles | 2 | E24, E25, L07, L09b, L11, L35a, L36a, L90a | 1 to 34 | group A | table A | "Gate, L92a" |
| L92b, rules | 3 | L92a, L19b, L91a | 35 to 52 | group B | table B | "Gate, L92b" |
| L92c, guarded things | 3 | L92a, L81a | 53 to 63 | group C | table C | "Gate, L92c" |
| L92d, the helped way | 3 | L92a, L16 | 64 to 74 | group D | table D | "Gate, L92d" |
| L92e, outside the app | 5 | L92a, L25a | 75 to 80 | group E | table E | "Gate, L92e" |
| L92f, the phone pairs | 5 | L92a, E26 | 81 to 85 | group F | table F | "Gate, L92f" |
| L92g, a house elsewhere | 6 | L92a, L30 | 86 to 90 | group G | table G | "Gate, L92g" |
| L92h, a built connector | 4 | L92d, L41a, L82a | 91 to 95 | group H | table H | "Gate, L92h" |

Until L92b is merged the tool's `rule` answers `unsupported` with the kind `not_built`. Until L92c is merged a
part with a `guarded` act is shown with its state and its `safer` acts work, and every `guarded` act answers
`house_refused` with the words "Not built yet: I can show the lock and lock it, not unlock it." L92f is built only
on a yes of E26; otherwise its row in the tracker becomes `dropped`.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` section 29 (R-460 to R-489), all of it; R-101, R-165, R-166, R-167, R-326, R-432, R-437, R-445;
  for L92c also R-316; for L92g R-240 to R-243
- `CHANGES.md`, entries 400 to 419, with the texts of entry 406 under "Entry 406"
- `07-contracts.md` section 13.22; section 8 (the helper's channel); section 13.2; section 13.21 (the rows
  `Attention.offer` and `registerFinder`)
- `06-verification.md` section 4.31; the rows K53 to K58 of section 4.19
- `04-security.md` section 3.31 and the tests ST-300 to ST-317; SEC-074, SEC-075, SEC-407
- `docs/design/DESIGN.md` section 16, and `docs/design/smart-home.html` for the slice's screens
- `spike-results/E24.md` and `E25.md`; for L92f `E26.md`
- "Interfaces" of L08 (the helper's processes, the channel, the sealed manifest), of L36 (`ConnectionDescriptor`,
  `registerConnection`, `reportFailure`, the secure form), of L06 (`registerFacts`, `registerSubjectRule`, `Risk`,
  `OwnerAuthority`), of L05 (`TurnHandlers`), of L07 (`send_card`, the registry of card kinds), of L90 (`XinuKit`),
  of L09 (the sheet for a signed body). For L92b: of L19 (`Automation`, `Trigger`, `registerJob`, `fire`, `Holds`,
  `Automations.propose`, `CostLine`), of L91 (`Attention.offer`, `registerFinder`, `registerTodayPart`) and of L90
  (`registerViewSource`). For L92c: of L81 (`ChoiceControl`). For L92g: of L30 (`node.capabilities`). For L92h:
  of L41 (`System`, `Use`, the request pipe) and of L82 (`vault.release`)

## In scope

- **L92a.** The module `house` and the process `xinu-house` with `LocalDialer`; the helper's `system.network_mark`
  and `house.start`; the mark and its sheet; finding from `signs.json`; the drivers `matter`, `hue` and `fake`;
  pairing by code, by button and with nothing; the tables of section 13.22; `GET /house` and its routes;
  `house.changed`; the card `house`; the tool `house` with `find`, `read`, `act`, `scene`, `explain`, `name`,
  `room`, `group`; the command grammar and its turn handler; state with age; `KitTile`, `KitPartSheet`, Rooms on
  iPhone and Mac with the strip on Home; the descriptors for Connections; the bench.
- **L92b.** The runner `house` and the trigger `house` on L19; `checkRule`, `sentence`, `replay`, `overlaps`; the
  rule card with its pills; presence from the phone; the sun; the six cases of trouble; History and the handler
  for "why"; the finder `house_repeat`; the view source `house`; the part "House" of Today (what failed, what is
  held).
- **L92c.** The risk `house_guarded` as a floor; `house_act` and `house_choice`; the check of the authority in
  `xinu-house`; the three-way control and the limits on a part's sheet; the rule for a lock; the drivers `shelly`
  and `hass`.
- **L92d.** `makers.json` and the code that answers from it; the steps of the helped way as cards; `signIn:
  'button'`; described connectors with `checkDescription` and the interpreter in `xinu-house` and in `xinud`;
  the approval of a description.
- **L92e.** The intents, the control, the two widgets.
- **L92f.** The phone takes a new device in over Bluetooth, as E26 found it possible.
- **L92g.** `xinu-house` on a paired node at home.
- **L92h.** A system of L41 as the driver `built`, with `Use` of kind `device`.

## Out of scope

| Do not add | Owner |
|---|---|
| A scheduler, a timer or a queue of the house's own for rules | L19; the house registers a job and a trigger |
| A model request in the path of a tap, a rule's run, a state change, finding, or "why" | nobody (R-460) |
| A model that reads the log for habits | nobody (R-484) |
| A store for keys | The helper's Keychain by name; the vault for what he typed (L80 to L82) |
| A screen of settings for a device; a form | nobody (R-474) |
| A bot's view with a tile that acts | nobody; a view reads the source `house` |
| A camera's picture, clip or sound, in any form | not built (R-485) |
| Bluetooth, Zigbee, Z-Wave or Thread radios at the host | not built (R-465) |
| Installing or running Home Assistant; a HomeKit helper | not built (R-461); E27 on his word |
| A port scan or any request to a device that did not announce itself | nobody (SEC-432) |
| Accounts for family or guests | later, its own design (R-489) |
| The widget target itself, the sheet for signed bodies, the push sender | L25c or this lane's slice e for the target; L09a; L09b |

## Interfaces

The names are those of `07-contracts.md`, section 13.22. A change here is a change request.

```ts
// L92a, in xinu-house (local drivers) and in xinud (a cloud driver)
interface HouseDriver { name: string;
  find?(signs: Sign[]): Candidate[];                     // pure: turns what was heard into candidates
  pair(c: Candidate, proof: PairProof): Promise<Paired>; unpair(device: DeviceId): Promise<void>;
  parts(device: DeviceId): Part[];
  act(part: PartId, ability: Ability, value: Value, o: { authority?: SignedAuthority; signal: AbortSignal }): Promise<ActResult>;
  read(part: PartId): Promise<State[]>;                  // only by rule 21
  watch(device: DeviceId, tell: (s: State) => void, reach: (r: Reach) => void): () => void }
type Ability = 'power' | 'level' | 'colour' | 'white' | 'target' | 'mode' | 'lock' | 'cover' | 'sensor' | 'media'
  | 'vacuum' | 'energy' | 'camera';
type Class = 'open' | 'safer' | 'guarded';
interface State { part: PartId; ability: Ability; value: Value; at: number; source: 'told' | 'read' | 'set' | 'assumed' }
type ActResult = { result: 'confirmed' | 'sent' | 'no_answer' | 'refused'; at: number };
function classOf(kind: Kind, ability: Ability, value: Value, limits: Limits): Class;      // the table of R-476
function registerDriver(d: HouseDriver): void;           // in the process's `wire`; a name twice is an error
interface LocalDialer { connect(addr: string, port: number, o: DialOpts): Promise<Socket>;      // refuses by rule 5
  udp(group: 'mdns' | 'ssdp' | { device: DeviceId }): DatagramSocket }
// xinud
interface House { snapshot(): HouseView;                 // GET /house
  act(t: Tx, a: { parts: PartId[]; ability: Ability; value: Value; cause: Cause; tTap?: number; signed?: OwnerSigned }): Promise<ActOutcome[]>;
  resolve(words: string): { parts: PartId[] } | { ask: PartId[] } | null;                   // R-470
  onState(fn: (s: State, before: State | null, cause: Cause) => void): void }               // L92b's triggers
interface HouseCommands { read(text: string, h: HouseView, language: string): Command | null }   // null: a word left over
// L92b
function checkRule(r: HouseRule, h: HouseView): Fault[];
function sentence(r: HouseRule, h: HouseView, language: string): Span[];                    // text and pills
function replay(r: HouseRule, days: number): { looked: number; runs: number[] };
function overlaps(r: HouseRule, others: Automation[]): Overlap[];
```

- **Tables** (one migration a slice): those of section 13.22, each marked content there. `house_state` and
  `house_log` are registered with `Purger` by part and by the house.
- **Events:** `house.changed`; ids only.
- **Routes, card, tool, signed bodies, error codes:** as section 13.22 has them.
- **Helper:** `system.network_mark`, `house.start`, `house.stop`, `house.state`. The helper starts the child from
  the sealed manifest with its own responsibility kept, and hands each side one end of a socket pair.
- **Shared packages, both apps:** `KitTile`, `KitPartSheet`, `RoomsModel`, `HouseCommands`; from L92b
  `RuleSentence` and `Presence`; from L92e the intents.
- **Modules** (R-101): `house` (L92a), not core; requires `policy`, `cards`, `connections`, `purge`,
  `turnHandlers`; provides `house`. `houseRules` (L92b), not core; requires `house`, `automations`, `fire`,
  `attention`, `finders`.
- **New signed bodies:** `house_network` (L92a), `house_act` and `house_choice` (L92c), each with its case in
  `proto/vectors/`.

## Behaviour

### L92a, the house and its tiles

1. **No house, no process.** `xinu-house` runs only while a local device exists or a search is open. `house.start`
   is called by `xinud` then and at no other time. The helper starts it inside the sandbox profile that E25
   proved (R-462, point 8): its own files and `house/` to read, `house/` to write, the network, and nothing else.
2. **The mark first.** Before `house_network` is stored for the present mark, `house.start` is not called, and
   every route and tool operation that would need the network answers `house_not_home`. The app then shows the
   sheet of R-464 once.
3. **A changed mark.** The helper tells `xinud` of a new mark inside 5 seconds; `xinud` calls `house.stop`, sets
   every local device to `reach: no_answer` with the reason `away`, and holds nothing in a queue.
4. **Another installation.** `house.start` answers `not_this_installation` where the operator's registry does not
   name this installation for local work. The module then offers only cloud drivers and says the words of R-488.
5. **`LocalDialer`.** It connects only to an address inside the prefixes of the confirmed mark, to a link-local
   address of that interface, or to the two multicast groups. Anything else throws `house_refused` and writes one
   line to the process's log. No other socket call exists under `daemon/src/house/local/`; `pnpm check:seams`
   refuses one.
6. **Finding.** The process browses the types of `signs.json` and listens for SSDP; it sends one SSDP search for
   the root device when a search opens. It makes one read of a candidate's documented description, to the address
   and port announced. It never connects to anything else.
7. **Candidates.** A candidate has a stable key from what the device says about itself (its announced id, not
   its address). One device is one candidate, however many signs it gives. A device that is paired is not a
   candidate. "Not mine" is kept by key.
8. **Text from the network** is cut to 64 characters, stripped of control characters and stored with the label
   `untrusted`.
9. **A new device.** A candidate first seen later than an hour after the first pairing is offered to
   `Attention.offer` with `kind: 'house_new'`, `asked: false`, no clock. Three in an hour are one item. Until L91a
   is merged the item is a row in `GET /house` and nothing else.
10. **Pairing by code.** `POST /house/pair` takes the code in its body, hands it to the process in memory, and
    writes it nowhere: not to `ops`, not to the audit log, not to a card. The Matter driver commissions over IP as
    one more controller, reads the parts, and subscribes. A wrong or old code answers with the words of R-488.
11. **Pairing by button.** The card says "Press the button on the bridge", the driver asks the bridge every 2
    seconds for 30 seconds, and the key goes from the process to the helper by `secret_store` under
    `connector.<account id>`.
12. **One account a bridge.** Each bridge, each hub and the Matter fabric is one row of `accounts` with a
    descriptor registered with L36: `group: 'other'`, `signIn` `code`, `key` or `none`, `proof` (the count of
    devices and one name), `health` (reach), `forget` (rule 14).
13. **After a pairing** the engine writes one card `house` with the sentence "Added: [name], in [room]" whose two
    parts are pills. The room is the bridge's own, else a room whose name occurs in the device's name, else none.
14. **Removal.** `DELETE /house/devices/{id}` takes our controller off the device (for Matter, by removing our
    fabric), deletes the keys, and removes the rows in one transaction once the device answered or 10 seconds
    passed. For a device that did not answer the card adds the line of R-466.
15. **The model.** A driver maps a device onto parts and abilities of the closed list and drops what does not fit.
    `kind` is worked out from the device's own type. A thing with no known type is `other`.
16. **Classes.** `classOf` is the table of R-476 and nothing else. `house_parts.class_floor` holds what the device
    or he raised (a plug that heats). No request, tool parameter or name sets a class.
17. **A tap.** `POST /house/act` checks the class. `open` and `safer`: the act goes to the process at once, the log
    row is written with the cause `you:<device>` and the phone's `tTap`, and the answer comes when the device
    confirmed or after 3 seconds. `guarded`: without `house_act` the answer is `house_refused`; before L92c always.
18. **A value, never a toggle.** Every request names the value wanted. The process sets it; a second equal
    request changes nothing.
19. **Assumed.** When the process answers `sent` and no report came, the state is `assumed`. A report or the
    answer `confirmed` makes it `set`. After 3 seconds without either, the state goes back to what was last
    `told` or `set`, and the answer is `house_no_answer`.
20. **Told.** A driver subscribes to every part that can tell. `xinud` writes a value only when it changed, and
    for a meter and a temperature as R-471 says. Each write emits `house.changed` with the part's id.
21. **Reads.** `read` is called when `GET /house` is asked for a part that cannot tell and whose value is older
    than 60 seconds, and, from L92b, for a waiting rule at most every 5 minutes. There is no other caller and no
    timer.
22. **Not answering.** After a failed act, or two missed keep-alives of a subscription, the device is
    `no_answer` with the time. A sensor that sleeps is `sleeping` until twice its report interval. The last
    value stays with its `at`.
23. **The process ends.** The helper restarts it after 1, 2, 4 and up to 60 seconds. After 5 seconds `GET /house`
    says `reconnecting`. On its return the drivers resume from stored sessions; no device is paired again.
24. **The tool.** `house.act` and `house.scene` are `external_effect`; their facts hold the parts, kinds and
    classes from the rows. A part id that is not in the house is `invalid_argument`. An act on more than 8 parts,
    or on a part his own message did not name, makes the card of R-475 first unless the mode is `run_everything`.
25. **Everything.** "Everything" and "all" resolve to the parts of class `open` that are on (or off, for "on"),
    without parts marked `leave_alone` and without anything `guarded`. The answer names what was left out.
26. **The grammar.** `HouseCommands.read` accounts for every word or returns null. It reads the owner's own typed
    or spoken words only, and never a block labelled `untrusted`. The handler `house`, of order 20 in
    `TurnHandlers`, acts on a non-null answer with 0 model requests and writes the card `house`.
27. **Names.** `resolve` follows R-470. Two parts that fit give `ask`, drawn as two chips with their rooms; the
    pick is written to `house_names`. An alias is at most 40 characters.
28. **Undo.** The card `house` of an act carries the states before it. "Undo" sets them back as one act with
    the cause `you`, for 10 minutes and never for a `guarded` part.
29. **Rooms.** The app draws the page from `GET /house` and `house.changed`; it never asks on a timer. The
    sentence at the top is made by code: the count of parts that are on, a lock's state where there is one,
    and the inside temperature where one sensor gives it.
30. **Tiles.** As `DESIGN.md`, section 16: the four looks, the tap, the hold. While a tile is `assumed` it has
    the ring. A tile of a part that is `no_answer` does not act on a tap: it says "[Name] did not answer."
31. **Offline.** With no way to the host a tap is not put in the outbox. The tile says "Not sent: no way to the
    server." and stays as it was.
32. **Speed.** In the path of rule 17 there is no model request, no process start, no file sync beyond the
    store's own commit, and no new dial while the page is open. The log keeps `t_tap`, `t_in`, `t_out`, `t_ack`.
33. **Budget.** The process stays under 150 MB resident with the fake house of 40 devices and under 0.5 percent
    of one core over a still hour. `xinud`'s own part adds at most 10 MB.
34. **Purge.** "Remove the house" removes every device by rule 14, then every table of the house, the keys and
    `home/house/`, and ends the process.

### L92b, rules

35. **One engine.** A rule is `automation.json` with `job: { runner: 'house', params: HouseRule }` and
    `tools: []`. The runner is registered with `registerJob`. It reads the house, sets values through
    `House.act` with the cause `rule:<occurrence>`, and makes no model request.
36. **Triggers.** For a `HouseWhen` the module calls `fire` itself, in the transaction that writes the state or
    presence row, with the key `h:<part or presence>:<value>:<the log row's id>`. A sun trigger is a `TriggerSource`
    with `nextAt` and no poll. Time, calendar, tracker and bot triggers are L19's own.
37. **Made by talking.** `house.rule` takes a typed rule and a name. `checkRule` runs first; a fault goes back to
    the model once with the schema of the faulty part. Then `Automations.propose`.
38. **The sentence.** The card shows `sentence(rule)` and never the model's words. Every pill edits one field
    through `PATCH` of the automation, which makes a new version with no model request.
39. **Free or signed.** A rule whose acts are all `open` or `safer` is installed with `Authority` `free` when he
    taps "Turn it on". A rule with a `guarded` act is signed as an `AutomationRef`.
40. **The cost line** is `{ form: 'code', modelRunsPerMonthMax: 0 }` with the words "Runs as code. No model." A
    rule that waits on a part that cannot tell adds "asks [name] every 5 minutes".
41. **Replay.** Before the card is shown, `replay(rule, 7)` runs the rule's trigger and conditions over
    `house_log` and `house_presence`. The card says the count and up to 4 times; with fewer days of log, the
    days; with none, "I have nothing to test it on yet."
42. **Try it now.** Runs the acts once with the cause `you`, and the card gets "Put back".
43. **Overlap.** `overlaps` names each enabled rule that sets a part of this one; the card says it in one line a
    rule. At run time the later firing wins inside 2 seconds, and the log names both.
44. **Loops.** An act with the cause `rule:x` does not fire a state trigger of rule x. A chain deeper than 3, or
    6 firings of one rule in 60 seconds, calls `Holds.add(rule, 'failures')` and offers one item to
    `Attention.offer`.
45. **A restart.** Firings are L19's occurrences. The runner skips an occurrence older than `window` (300
    seconds by default) with the result `missed` and the line of R-482. `then.after` is a `once` occurrence made
    in the transaction of the first run.
46. **No answer.** An act is tried for 10 seconds and twice more. The run goes on. Nothing is queued. A failed
    `safer` act offers an item with a clock of now and the words "[Name] did not lock."
47. **His hand.** A state row with a cause other than the rule, for a part the rule set less than `then.after`
    ago, cancels that part's later step. A rule that keeps a value does not set it again before its next
    trigger, at most 2 hours.
48. **Held.** While the process is away or the mark is not home, every rule with a local part has the hold
    `account:<driver row>`, set and ended by this module alone.
49. **Presence.** The phone watches one region itself and posts `home` or `away` with its time. The daemon
    stores the word and the time. "Last leaves" fires when the last paired phone of the installation is away.
50. **The sun.** Rise and set are worked out by code from two numbers rounded to a tenth of a degree and the
    house's zone. No request leaves for it.
51. **Why.** The handler `house_why`, of order 21, reads "why did/is [part] [state]" by the grammar, finds the
    newest log row that made that state, and answers with its cause in the words of R-483, with 0 model requests.
52. **Habits.** The finder `house_repeat` reads `house_log` rows of the cause `you` and `switch` when one is
    written; three equal acts as R-484 says make one candidate of kind `repeat` with a staged rule.

### L92c, guarded things

53. **The floor.** `Risk` gains `house_guarded`. The tool's facts set it for every act whose class is `guarded`.
    The unattended gate refuses it. No mode, grant or mandate removes it.
54. **His tap.** A tile, a widget or a control posts `house_act` signed with Face ID or Touch ID: the part, the
    ability, the value, a time and a nonce. It is good for 30 seconds and one use.
55. **The last hop.** `xinud` passes the signed authority with the act, and `xinu-house` checks key, epoch,
    expiry, part, ability and value before it sends anything, with the approval keys the helper gives it. A
    `guarded` act without it is refused in the process whatever `xinud` says.
56. **A bot, attended.** With the part on "Ask me" the act is an approval card he signs. With "Always", and no
    block labelled `untrusted` in the run, it runs. With such a block it is the signed approval again, and the
    card names the sources.
57. **Never.** A part on "Never" refuses bots and rules with the words of R-488.
58. **The choice.** `ChoiceControl` on the part's sheet. Narrowing is a tap; widening posts `house_choice`.
59. **Limits.** A target inside the limits is `open`; outside it is `guarded`. The limits are pills in one
    sentence on the sheet; widening them is signed.
60. **A rule and a lock.** As R-478, point 4. The runner checks the presence row itself: signed by an enrolled
    device, at most 120 seconds old, not used by an earlier unlock. Otherwise it offers a notice with the signed
    approval.
61. **Confirmed or said.** A `guarded` act shows nothing as done before the device reports it. After 10 seconds
    the words are "The lock did not confirm. Check the door."
62. **Never in a set.** `checkRule` and the scene's check refuse an unlock, an opening or a disarming in a scene,
    in "everything" and in a group act.
63. **`shelly` and `hass`.** Two more drivers of the interface of L92a. `hass` runs in `xinud` when the address is
    public and in the process when it is in the home; its token is a secret entry of its connection.

### L92d, the helped way

64. **The list first.** "Can you reach / I have a [maker] [thing]" is answered from `makers.json` by code: the
    route, his step, and the plain sentence of its row.
65. **What the house shows.** If a sign of that maker is among the candidates, the answer says so and offers it.
66. **One step a message.** The steps of a route are cards; each waits for the device where it can tell (a
    pairing mode seen, a button pressed) and for his tap where it cannot.
67. **Keys.** A key is asked for by `secret_form` and stored as a secret entry of the connection. No step asks
    for it in the chat.
68. **`signIn: 'button'`** is added to L36's flow by this slice's descriptor through `ownStep`.
69. **A description.** For a maker with a documented HTTP interface and no row, the bot writes a file as R-468,
    `checkDescription` checks it, and `house.describe` tries one read. The approval carries the risk
    `install_extension` and lists the requests in words made by code.
70. **The interpreter** fills only typed slots, follows no redirect off the base, reads at most 256 KB, and for a
    device asks `LocalDialer` with that device's id.
71. **The first act is his.** A paired described device shows "Try it" until one act of his was confirmed.
72. **Unofficial.** A row marked `unofficial` is never taken by itself; the bot says the sentence of R-467 and
    builds nothing before L92h and his word.
73. **None.** With no route the answer is the row's plain sentence and what would open one. No tile is made.
74. **An old row.** A row whose `checked` is older than 12 months makes the bot read the maker's page through
    L16 before it relies on it, and the answer says the row's age.

### L92e, outside the app

75. The intents send the same request as a tile. They keep no state of their own beyond the last snapshot.
76. A control and a widget tile of class `open` act on a locked phone; a `guarded` one requires authentication.
77. A widget shows names and states from the last snapshot with its time when it is older than 15 minutes.
78. From a cold start a control acts inside 1.5 seconds on mobile data or says "No way to the server".
79. The widget's tiles are the parts with the most acts of his own in 14 days, worked out by code.
80. A scene made in Shortcuts cannot hold a `guarded` act: the intent refuses it.

### L92f, the phone pairs

81. Built as E26's result file says, and only what it proved.
82. The phone takes a new device in over Bluetooth with the system's own flow, gives it the home's Wi-Fi or
    Thread network as the system offers it, and opens a pairing window for the host.
83. The host then joins as one more controller over IP, as rule 10.
84. No key of the fabric is on the phone. The phone holds nothing of a device after the hand-over.
85. With the host away from the home the flow says the words of R-487 and does not start.

### L92g, a house elsewhere

86. A paired node offers the namespace `house`: the channel of `xinu-house`, started by that node's helper.
87. The mark and its sheet are the node's network's. The fabric's keys are in the node's Keychain.
88. `xinud` uses one channel at a time; the node's wins while it is connected.
89. A lost node holds the rules with a local part (rule 48) and says "The bridge at home does not answer."
90. The node gets signed authorities passed on and checks them as rule 55; it gets no rule and no log.

### L92h, a built connector

91. A system of L41 with `house: { driver: true }` registers as the driver `built` for the devices it names.
92. Its `Use` of kind `device` goes from the request pipe through `xinud` to `xinu-house` for that device alone.
93. An act is a step of the system with a deadline of 5 seconds; its tile says "slower route" on its sheet.
94. A password of his is a vault item released by L82a to the one origin the system declared.
95. It is `open` or `safer` only; a built connector never carries a `guarded` act.

## Files

- **Group A.** `daemon/src/house/` (`module.ts`, `model.ts`, `classes.ts`, `names.ts`, `routes.ts`, `tool.ts`,
  `handler.ts`, `state.ts`, `mark.ts`, `signs.json`); `daemon/src/house/local/` (`main.ts`, `dialer.ts`,
  `finder.ts`, `drivers/matter.ts`, `drivers/hue.ts`, `drivers/fake.ts`); `proto/house/`; `shared/grammar/house.*.json`;
  `apps/shared/XinuKit/` (`KitTile`, `KitPartSheet`, `RoomsModel`, `HouseCommands`); the Rooms screens of both
  apps; `apps/host/` for the child and the mark; `fakes/house/`; tests beside each.
- **Group B.** `daemon/src/house/rules/` (`runner.ts`, `triggers.ts`, `check.ts`, `sentence.ts`, `replay.ts`,
  `overlap.ts`, `why.ts`, `repeat.ts`, `sun.ts`, `presence.ts`); `RuleSentence` and `Presence` in the shared
  packages.
- **Group C.** `daemon/src/house/guard.ts`; `daemon/src/house/local/authority.ts`, `drivers/shelly.ts`,
  `drivers/hass.ts`; the choice and limits on `KitPartSheet`.
- **Group D.** `daemon/src/house/makers.json`, `helped.ts`, `describe/` (`check.ts`, `run.ts`).
- **Group E.** `apps/shared/HouseIntents/`, the widget and control targets.
- **Group F.** `apps/ios/HousePairing/`. **Group G.** the node's namespace. **Group H.** `daemon/src/house/built.ts`.

## Tests to write first

**Table A (L92a).**

| Test | Level | Proves |
|---|---|---|
| `house.model`, `house.find`, `house.pair`, `house.state`, `house.away` | integration | Section 4.31 |
| `house.matter.conformance` | integration | The library against its own simulated devices |
| `house.bench`, `house.idle` | integration | R-473, rule 33 |
| `house.commands` | unit, both languages of code | The 200 sentences; TypeScript and Swift give the same answer for each |
| `house.dialer.refuses` | unit | Rule 5, every notation of an address |
| `house.code.no_trace` | integration | ST-305 |
| `house.names.untrusted` | integration | ST-304 |
| `house.second_installation` | integration, macOS | ST-314 |
| `rooms.snapshots` | UI | Every state of `smart-home.html`, light and dark, largest text |

**Table B (L92b).** `house.rules`, `house.replay`, `house.trouble`, `house.why` (integration);
`house.sentence.round_trip` (unit; ST-309); `house.presence.small` (integration; ST-313); `house.repeat` (unit).

**Table C (L92c).** `house.guard` (integration; ST-306 to ST-308); `house.authority.last_hop` (integration: the
process refuses what `xinud` sends unsigned); `house.limits` (unit).

**Table D (L92d).** `house.helped` (integration); `house.describe.check` (unit; ST-311); `house.steps.page_orders`
(integration; ST-317).

**Table E to H.** `house.outside` (UI; ST-316); `house.phone_pairs` (device, as E26 names it); `house.node`
(integration on two machines); `house.built` (integration).

## Gate

**Gate, L92a.** `pnpm check`; the suites of table A; ST-300 to ST-305, ST-312, ST-314, ST-315; K53 and K54;
`house.bench` at or under 300 and 700 ms; `house.idle` inside its figures; the snapshots equal on iPhone and Mac.

**Gate, L92b.** Table B; ST-309, ST-310, ST-313; K55 and K58; the still day of section 4.16 with a house of 40
devices and three rules: 0 model requests.

**Gate, L92c.** Table C; ST-306 to ST-308; K56 on every model allowed for unattended work.

**Gate, L92d.** Table D; ST-311, ST-317; K57.

**Gate, L92e to L92h.** Their tables; ST-316 for L92e.

## Security requirements

- SEC-430: rule 5 and the seam check. SEC-431: rules 2 and 3. SEC-432: rule 6. SEC-433: rules 8 and 26.
- SEC-434: rules 10, 11 and 67. SEC-435: rule 16. SEC-436: rules 54 and 55. SEC-437: rules 26, 53 and 56.
- SEC-438: rule 60. SEC-439: rule 38. SEC-440: rule 44 and the limits of R-478. SEC-441: rules 69 and 70.
- SEC-442: rule 72 and 94. SEC-443: rule 15 drops a camera's stream. SEC-444: rules 49 and 50.
- SEC-445: rule 4. SEC-446: rules 17 and 34. SEC-447: rules 76 and 80.

## Audit notes

1. Find a socket that is not `LocalDialer`'s, and an address it should refuse and does not.
2. Make the house act from text: a device's name, a mail, a page, a calendar entry, a rule's name.
3. Reach a lock without a signature: through a scene, "everything", a group, a rule, the process's channel.
4. Find a pairing code or a key outside the Keychain.
5. Find a timer that asks a device, and a model request in a tap or a rule.
6. Make a tile show a state the device never reported.
7. Start the process from a second installation.

## Defaults for open points

| Point | Default |
|---|---|
| The order of rooms and tiles | As paired; he drags to change |
| A tile's icon | By kind; he may pick another of the set on the part's sheet |
| The bot of Rooms' composer | The primary bot |
| The strip on Home | The six parts he acted on most in 14 days |
| A driver's retry inside one act | Its library's own, inside the deadline |
| The language of the grammar | The app's language, then English |
