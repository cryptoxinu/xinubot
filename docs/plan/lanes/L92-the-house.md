# L92. The house

| | |
|---|---|
| Phase | L92a, L92i, L92j: 2. L92b, L92c, L92d: 3. L92h: 4. L92e, L92f: 5. L92g: 6 |
| Size | L92a: L. L92i: M. L92j: M. L92b: L. L92c: M. L92d: M. L92e: M. L92f: M. L92g: M. L92h: S |
| Needs | L92a: L07, L11. L92i: L92a, L09a and the lane of the new look; its Mac page also L35a. L92j: L92a, E24, E25. L92b: L92a, L92i, L19b, L91a. L92c: L92a, L92i, L81a. L92d: L92a, L92i, L16, L36a. L92e: L92i, L25a. L92f: L92j, E26. L92g: L92j, L30. L92h: L92d, L41a, L82a |
| Unblocks | L92a: every other slice. Nothing outside this lane waits on it |
| Branch | `lane/L92a-house`, `lane/L92i-house-rooms`, `lane/L92j-house-at-home`, `lane/L92b-house-rules`, `lane/L92c-house-guarded`, `lane/L92d-house-helped`, `lane/L92e-house-outside`, `lane/L92f-house-phone-pairs`, `lane/L92g-house-elsewhere`, `lane/L92h-house-built` |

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
| L92a, the house in the daemon | 2 | L07, L11 | 2, 3, 5 to 22, 24 to 28, 32 to 34, 104, 105 | group A | table A | "Gate, L92a" |
| L92i, Rooms on the iPhone and the Mac | 2 | L92a, L09a, the lane of the new look; the Mac page L35a | 29 to 31, 96 to 99 | group I | table I | "Gate, L92i" |
| L92j, his own house | 2 | L92a, E24, E25 | 1, 4, 23, 100 to 103 | group J | table J | "Gate, L92j" |
| L92b, rules | 3 | L92a, L92i, L19b, L91a | 35 to 52 | group B | table B | "Gate, L92b" |
| L92c, guarded things | 3 | L92a, L92i, L81a | 53 to 62, 106 to 109 | group C | table C | "Gate, L92c" |
| L92d, the helped way | 3 | L92a, L92i, L16, L36a | 63 to 74 | group D | table D | "Gate, L92d" |
| L92e, outside the app | 5 | L92i, L25a | 75 to 80 | group E | table E | "Gate, L92e" |
| L92f, the phone pairs | 5 | L92j, E26 | 81 to 85 | group F | table F | "Gate, L92f" |
| L92g, a house elsewhere | 6 | L92j, L30 | 86 to 90 | group G | table G | "Gate, L92g" |
| L92h, a built connector | 4 | L92d, L41a, L82a | 91 to 95 | group H | table H | "Gate, L92h" |

**What comes when (R-489).** L92a opens when L07 and L11 are merged and waits for nothing else: no spike, no
app, no real device, no Connections, no kit, no scheduler. Everything in it is built and gated against simulated
devices that speak the real protocols on the loopback interface. L92i opens when L92a, L09a and the new look are
merged, and from its merge Rooms, its tiles and switching work on his phone and his Mac against the simulated
house. L92j puts his real network behind the same three ports. Rule numbers are kept from the first writing of
this brief, so a slice's rules are not one unbroken run.

Until L92b is merged the tool's `rule` answers `unsupported` with the kind `not_built`. Until L92c is merged a
part with a `guarded` act is shown with its state and its `safer` acts work, and every `guarded` act answers
`house_refused` with the words "Not built yet: I can show the lock and lock it, not unlock it." Until L92j is
merged a release build starts no house process and shows no Rooms; the simulated house, and Rooms with it, run
on a development installation only (rule 105). L92f is built only on a yes of E26; otherwise its row
in the tracker becomes `dropped`.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` section 29 (R-460 to R-489), all of it; R-101, R-165, R-166, R-167, R-326, R-432, R-437, R-445;
  for L92c also R-316; for L92g R-240 to R-243
- `CHANGES.md`, entries 400 to 419, with the texts of entry 406 under "Entry 406"
- `07-contracts.md` section 13.22; section 8 (the helper's channel); section 13.2; section 13.21 (the rows
  `Attention.offer` and `registerFinder`)
- `06-verification.md` section 4.31; the rows K53 to K58 of section 4.19
- `04-security.md` section 3.31 and the tests ST-300 to ST-318; SEC-024, SEC-074, SEC-075, SEC-407
- `docs/design/DESIGN.md` section 16, and `docs/design/smart-home.html` for the slice's screens
- For L92j: `spike-results/E24.md` and `E25.md`. For L92f: `E26.md`. L92a and L92i wait for no spike; E24 has
  run, and its result is why `matter` is the one driver of L92a
- "Interfaces", for L92a: of L06 (`registerFacts`, `registerSubjectRule`, `Risk`, `OwnerAuthority`, the labels
  of a run), of L05 (`TurnHandlers`), of L07 (`send_card`, the registry of card kinds). For L92i: of L09 (the
  sheet for a signed body, the system's Face ID). For L92j: of L08 (the helper's processes, the channel, the
  sealed manifest). For L92b: of L19 (`Automation`, `Trigger`, `registerJob`, `fire`, `Holds`,
  `Automations.propose`, `CostLine`), of L91 (`Attention.offer`, `registerFinder`, `registerTodayPart`) and of L90
  (`registerViewSource`). For L92c: of L81 (`ChoiceControl`). For L92d: of L36 (`ConnectionDescriptor`,
  `registerConnection`, `reportFailure`, the secure form). For L92g: of L30 (`node.capabilities`). For L92h: of
  L41 (`System`, `Use`, the request pipe) and of L82 (`vault.release`)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This part is for L92b to L92h. Their rules are right as they stand but for the three points this table names.

| Fact | Where | What follows |
|---|---|---|
| No code of the house is merged: there is no `daemon/src/house/` and no `xinu-house` | | L92b to L92h open after L92a and L92i and read their code then. L92a itself may open: L07 and L11 are merged |
| `Risk` is a closed list, and every member but the first and the last is a floor | `daemon/src/policy/types.ts` | Rule 53 adds `house_guarded` between them, so that it is a floor by the built rule and needs no code of its own to be one |
| The daemon has one gate for a run that nobody attends, `setUnattendedGate`, and it refuses every effect outside (R-084) | `daemon/src/policy/registries.ts` | The house sets no gate of its own. Rule 53 is proved against the built gate |
| A tool's own rule about its subject is registered with `registerSubjectRule(tool, operation, kind, fn)`, and a floor with `registerFloor` | `daemon/src/policy/registries.ts` | Rule 106 is one subject rule for `house.act`, `house.scene` and `house.rule`, registered in `wire`. It runs before the policy asks anything, as the rule says |
| The card kinds are a closed list and `approval` is built | `proto/schema/cards.json` | Rule 108 is an `approval` with its two buttons. No card kind is added by L92c |
| `POST /secrets/{name}` is built. The card `secret_form` comes with L81a | `proto/schema/routes.json`, 07 section 13.16 | L92d does not wait for L81a: rule 67 asks for a key on the secure form of L36a |
| The scheduler, its triggers and holds (`registerJob`, `TriggerSource`, `Holds`, `Automations.propose`) and the attention list (`Attention.offer`, `registerFinder`) are not merged | L19a, L19b, L91a | L92b opens after them. Until then `house.rule` answers "not yet" with the lane L92b (R-339) |
| A connection can be offered by a sentence (R-521, L36d) | L36 rule 58 | Rule 68: the step of a route that needs a maker's account is that offer, and builds no sheet of its own |

## What only the owner can give

| What | For | When | Without it |
|---|---|---|---|
| "Always" for the place of his phone, asked once by the system when he makes the first rule about coming or leaving | L92b | At that rule | Such a rule is not offered, and the bot says why in one sentence. Rules by time, sun and device work |
| A lock, a door or an alarm of his own, if he has one, for the live check | L92c | Gate of L92c | The gate runs on the simulated lock alone and says so. Nothing of his is unlocked by a test in any case |
| The account or the key of a maker whose device he owns, and his word before an unofficial way is used | L92d, L92h | When the bot leads him there | The device has no tile, and the answer says what would open a way (rule 73) |
| The yes or no of E26, which needs his phone and one new device | L92f | Before L92f | L92f is `dropped` and a new device is taken in with a code, as L92a does |
| A second Mac in another house | L92g | Gate of L92g | The slice is checked with two machines on one network, and the gate says so |
| Nothing | L92e | | |

## In scope

- **L92a.** The module `house` and the program `xinu-house` behind its three ports (`HelperPort`, `SignSource`,
  `LocalDialer`), each with a fake and a loopback form; finding from `signs.json`; the drivers `matter` and
  `fake`; pairing by a code on a new device and by a code another home app shows, a bridge that speaks Matter
  with its children, and pairing with nothing; the tables of section 13.22 with `house_links`;
  `GET /house` and its routes; `house.changed`; the card `house` as data; the tool `house` with `find`, `read`,
  `act`, `scene`, `explain`, `name`, `room`, `group`; the command grammar in TypeScript and its turn handler;
  state with age; the simulated house `fakes/house`; the bench.
- **L92i.** The package `XinuRooms` (`RoomsModel`, `RoomsTile`, `RoomsPartSheet`, `RoomsAdd`); Rooms on the
  iPhone and the Mac with the strip on Home; the drawing of the card `house`; the screens for adding a device;
  every state of `smart-home.html`.
- **L92j.** The helper's `system.network_mark`, `house.start`, `house.stop` and the child's row
  and profile; Local Network; the mark and its sheet with the signed body `house_network`; listening on the real
  network; the refusal for a second installation; the first pairing in his house.
- **L92b.** The runner `house` and the trigger `house` on L19; `checkRule`, `sentence`, `replay`, `overlaps`; the
  rule card with its pills; presence from the phone; the sun; the six cases of trouble; History and the handler
  for "why"; the finder `house_repeat`; the view source `house`; the part "House" of Today (what failed, what is
  held).
- **L92c.** The risk `house_guarded` as a floor; `house_act` and `house_choice`; the check of the authority in
  `xinu-house`; the refusal for a run that holds text from outside; the proposal card from his own words; the
  three-way control and the limits on a part's sheet; the rule for a lock.
- **L92d.** `makers.json` and the code that answers from it; the steps of the helped way as cards; a maker's
  account as a connection of L36, with its keys on the secure form; the drivers `hue`, `shelly` and `hass`, each
  when a house needs it; the rows of `makers.json` for sharing from the Alexa app and from Apple Home; described
  connectors with `checkDescription` and the interpreter in `xinu-house` and in `xinud`; the approval of a
  description.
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
| A row of `accounts` or a form for a bridge, a hub or the fabric | nobody; they are rows of `house_links` (rule 12). Only a maker's account is a connection, from L92d |
| A view of section 27 or a part of `XinuKit` for Rooms | nobody; Rooms is drawn by `XinuRooms` from typed data |
| A second card in a run for a guarded act that the owner did not name, or any where no message of theirs is there | nobody (rule 106) |
| A screen of settings for a device; a form | nobody (R-474) |
| A bot's view with a tile that acts | nobody; a view reads the source `house` |
| A camera's picture or sound | L92k, for the owner's own look (R-639) and one still for a bot (R-726); a clip: nobody |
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
interface LocalDialer { udp(to: 'mdns' | 'home'): DatagramSocket }   // refuses by rule 5; no stream (R-624)
interface SignSource { open(types: SignType[], tell: (s: Sign) => void): () => void }          // what was heard
interface HelperPort { mark(): Promise<Mark | null>; onMark(fn: (m: Mark | null) => void): void;
  start(): Promise<Channel>; stop(): Promise<void>;
  secretStore(name: string, value: Uint8Array): Promise<void>; secretRead(name: string): Promise<Uint8Array | null> }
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
- **Helper (L92j):** `system.network_mark`, `house.start`, `house.stop`. The helper starts the child from the sealed
  manifest with its own responsibility kept, on a connection that it makes to `run/house.sock` of `xinud`.
  In L92a these are the methods of `HelperPort`, on a fake.
- **Shared package, both apps (L92i):** `XinuRooms` with `RoomsModel`, `RoomsTile`, `RoomsPartSheet`, `RoomsAdd`.
  From L92b `RuleSentence` and `Presence`; from L92e the intents and the Swift reader of the command grammar.
- **Modules** (R-101): `house` (L92a), not core; requires `policy`, `cards`, `purge`, `turnHandlers`; provides
  `house`. L92d adds `connections` to what it requires. `houseRules` (L92b), not core; requires `house`,
  `automations`, `fire`, `attention`, `finders`.
- **New signed bodies:** `house_network` (L92j), `house_act` and `house_choice` (L92c), each with its case in
  `proto/vectors/`.

## Behaviour

### L92a, the house in the daemon; L92i, Rooms; L92j, his own house

Rules 2, 3, 5 to 22, 24 to 28, 32 to 34, 104 and 105 are L92a's. Rules 29 to 31 and 96 to 99 are L92i's. Rules
1, 4, 23 and 100 to 103 are L92j's.

1. **No house, no process** (L92j). `xinu-house` runs only while a local device exists or a search is open.
   `house.start` is called by `xinud` then and at no other time. The helper starts it inside the sandbox profile
   that E25 proved (R-462, point 8): its own files and `house/` to read, `house/` to write, the network, and
   nothing else.
2. **The mark first.** Before a mark is confirmed for the present network, `HelperPort.start` is not called, and
   every route and tool operation that would need the network answers `house_not_home`. In L92a the
   confirmation is a call of the module that a test makes; L92j puts the signed body `house_network` and the
   sheet of R-464 in front of it, and from then nothing else confirms a mark.
3. **A changed mark.** `HelperPort.onMark` tells of a new mark inside 5 seconds; `xinud` calls `stop`, sets
   every local device to the reach `away`, and holds nothing in a queue.
4. **Another installation** (L92j). `house.start` answers `not_this_installation` where the operator's registry does not
   name this installation for local work. The module then offers only cloud drivers and says the words of R-488.
5. **`LocalDialer`.** It connects only to an address inside the prefixes of the confirmed mark, to a link-local
   address of that interface, or to the multicast group of Bonjour, and by datagram alone (R-624). For the Matter
   driver alone also to a private network of 64 bits that a router on that interface announces, at the addresses that a
   device gave (R-614). Anything else throws `house_refused` and writes one line to the process's log. No other socket
   call exists under `daemon/src/house/local/`; `pnpm check:seams` refuses one.
6. **Finding.** The process browses the types of `signs.json` and asks that question again when a search opens. It
   reads no description that lies at a thing and sends no search of SSDP (R-624). It never connects to anything.
7. **Candidates.** A candidate has a stable key from what the device says about itself (its announced id, not
   its address). One device is one candidate, however many signs it gives: a Matter device that is in three
   home apps gives three entries and is one thing. Such a device names neither maker nor kind, so the list says
   "speaks Matter, in another home app" and the way to share it. A bridge that is paired elsewhere is listed
   with its model text and the words of R-465, point 6; the process asks it nothing. A host that also announces
   AirPlay and a Thread border router is a home hub and no candidate. A device that is paired is not a
   candidate. "Do not offer again" is kept by key.
8. **Text from the network** is cut to 64 characters, stripped of control characters and stored with the label
   `untrusted`.
9. **A new device.** A candidate first seen later than an hour after the first pairing is offered to
   `Attention.offer` with `kind: 'house_new'`, `asked: false`, no clock. Three in an hour are one item. Until L91a
   is merged the item is a row in `GET /house` and nothing else.
10. **Pairing by code.** `POST /house/pair` takes the code in its body, hands it to the process in memory, and
    writes it nowhere: not to `ops`, not to the audit log, not to a card. The Matter driver commissions over IP as
    one more controller, reads the parts, and subscribes. A wrong or old code answers with the words of R-488.
11. **Pairing by button** (L92d, with the driver `hue`). The card says "Press the button on the bridge", the driver asks the bridge every 2
    seconds for 30 seconds, and the key goes from the process to the helper's secret store through
    `HelperPort.secretStore` under `house.link.<link id>`, a name that this driver adds to those that Xinu Host
    takes (`SecretNames.swift`). Nobody types it, and no form and no connection of L36 is part of it.
12. **One link a bridge.** Each bridge, each hub and the Matter fabric is one row of `house_links`: the driver,
    the kind, a name, the reach, the count of its devices. It is no row of `accounts`. Rooms lists the links
    behind `ellipsis` with "Remove" (rule 14). The fabric's keys are under `house.fabric`.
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
    confirmed or after 3 seconds. A thing at home with a program of its own (R-631) has 6 seconds, as that may have to
    start; after 3 the answer says that it is under way. `guarded`: without `house_act` the answer is `house_refused`; before L92c always.
    `POST /house/read` reads one part once, for "Check again".
18. **A value, never a toggle.** Every request names the value wanted. The process sets it; a second equal
    request changes nothing.
19. **Assumed.** When the process answers `sent` and no report came, the state is `assumed`. A report or the
    answer `confirmed` makes it `set`. After 3 seconds without either, the state goes back to what was last
    `told` or `set`, and the answer is `house_no_answer`.
20. **Told.** A driver subscribes to every part that can tell. `xinud` writes a value only when it changed, and
    for a meter and a temperature as R-471 says. Each write emits `house.changed` with the part's id.
21. **Reads.** `read` is called when `GET /house` is asked for a part that cannot tell and whose value is older
    than 60 seconds, and, from L92b, for a waiting rule at most every 5 minutes. There is no other caller and no
    timer. A lock, a garage, a gate, an alarm or a contact that cannot tell is refused until its driver answers for
    how long its word holds (R-537, point 9).
22. **Not answering.** After a failed act, or two missed keep-alives of a subscription, the device is
    `no_answer` with the time. A sensor that sleeps is `sleeping` until twice its report interval. The last
    value stays with its `at`.
23. **The process ends** (L92j). The helper restarts it after 1, 2, 4 and up to 60 seconds. After 5 seconds `GET /house`
    says `reconnecting`. On its return each device makes one whole handshake, a few at a time (R-624); none is
    paired again. What cannot be read or started then is tried again by itself (R-634).
    What was asked of it and has no answer stands in `house_doing`, and is finished or told at the next start.
24. **The tool.** `house.act` and `house.scene` are `external_effect`; their facts hold the parts, kinds and
    classes from the rows. A part id that is not in the house is `invalid_argument`. An act on more than 8 parts,
    or on a part his own message did not name, makes the card of R-475 first unless the mode is `run_everything`.
    Lights, music, blinds, fans and scenes do so only when a text from outside may have asked for them (R-709, point 6).
25. **Everything.** "Everything" and "all" resolve to the parts of class `open` that are on (or off, for "on"),
    without parts marked `leave_alone` and without anything `guarded`. The answer names what was left out.
26. **The grammar.** `HouseCommands.read` accounts for every word or returns null. It reads the owner's own typed
    or spoken words only, and never a block labelled `untrusted`. The handler `house`, of order 40 (R-527) in
    `TurnHandlers`, acts on a non-null answer with 0 model requests and writes the card `house`.
27. **Names.** `resolve` follows R-470. Two parts that fit give `ask`, drawn as two chips with their rooms; the
    pick is written to `house_names`. An alias is at most 40 characters.
28. **Undo.** The card `house` of an act carries the states before it. "Undo" sets them back as one act with
    the cause `you`, for 10 minutes and never for a `guarded` part.
29. **Rooms** (L92i). The app draws the page from `GET /house` and `house.changed`; it never asks on a timer.
    Every room is always shown, with its count, also when the server is away.
30. **Tiles** (L92i). As `DESIGN.md`, section 16: the five looks (on, off, waiting, no answer or out of reach,
    not known), the tap, the hold. While a tile is `assumed` it has the ring. A tile of a part that does not
    answer or is out of reach fades its icon to 40 percent and nothing else: the name and the state keep the
    colour `text2`, at 4.5 to 1 or more in light and dark. Such a tile does not act on a tap: it says "[Name]
    did not answer." A `guarded` part whose act was not confirmed has the warning mark, no padlock and no
    ring, the words "Not known since [time]", and "Check again", which posts one `POST /house/read`.
31. **Offline** (L92i). With no way to the host a tap is not put in the outbox. The tile says "Not sent: no way
    to the server." and stays as it was.
32. **Speed.** In the path of rule 17 there is no model request, no process start, no file sync beyond the
    store's own commit, and no new dial while the page is open. The log keeps `t_tap`, `t_in`, `t_out`, `t_ack`.
33. **Budget.** The process stays under 150 MB resident with the fake house of 40 devices and under 0.5 percent
    of one core over a still hour. `xinud`'s own part adds at most 10 MB.
34. **Purge.** "Remove the house" removes every device by rule 14, then every table of the house, the keys and
    `home/house/`, and ends the process.

**L92a, added with the split.**

104. **Three ports.** The module and the program reach the world only through `HelperPort` (the mark, start and
     stop, the secret store by name), `SignSource` (what was heard) and `LocalDialer`. Each has a fake for unit
     tests and a loopback form for the simulated house, whose home prefixes are the loopback ones. No file under
     `daemon/src/house/` names the helper's channel, a network interface or the system's browser directly.
105. **The simulated house.** `fakes/house` runs Matter nodes of the library's own simulator, a bridge with its
     documented local interface and event stream, and devices that lie, sleep, answer late or not at all, all
     on the loopback interface. The gate of L92a runs against it. On a development installation the operator's
     command `house simulate` starts it beside `xinud` with the loopback ports, so that Rooms can be used on a
     real phone before L92j. A release build has no such command, and the loopback dialer refuses every address
     that is not loopback, so the simulated house can never reach a real device.

**L92i, Rooms on the iPhone and the Mac.**

96. **One package.** `XinuRooms` holds `RoomsModel`, `RoomsTile`, `RoomsPartSheet` and `RoomsAdd`. It reads the
    typed `HouseView` and links nothing of `XinuKit`: Rooms is the app's own page and no view of section 27.
    The card `house` in a thread is drawn by `RoomsTile` too.
97. **The sentence under the top bar** is made by `RoomsModel` from the snapshot, with at most three parts in
    this order: how many parts are on; the state of a lock where there is one; then trouble by name ("Desk lamp
    does not answer.", from two on "2 things do not answer.", with the server away "The server is not at
    home."), and only with no trouble the inside temperature. Every count on the page, the strip, a card and a
    widget is worked out from the same snapshot; a test compares them for the house of `smart-home.html`. The
    sentence starts below the top bar's fade, which shows only while the page is scrolled.
98. **Adding.** `RoomsAdd` draws the way the candidate names: a code to scan or type, with the steps of the app
    the thing lives in (the Alexa app, Apple Home, or what the makers' list says for another), or nothing; from
    L92d a bridge's button with its 30 seconds. The first list names a thing only as far as it says what it
    is: "5 things that speak Matter", "A bridge in Apple Home, '[model]'". A code goes in the body of
    `POST /house/pair` and is kept in no view state after the request. A step's words name the button it means.
    When the request has left and no word comes back, the page says "Not known yet" and asks again with the same
    id as soon as there is a way to the server; "Not added" is said only when the server has said so, or when
    nothing left the device. Where an app shows the code, the words name that app.
98a. **The page of the Mac.** `RoomsModel.open(_:on:)` keeps which card's tile opened a thing, or that it was the
    page, and `opensUnderTile` draws it under that tile in the middle of the window; only the phone has a sheet. An
    opened thing goes with its tile. Escape closes it before anything behind it. Every sheet of Rooms has a way out
    on the Mac and fits into a window 600 high. "Add a Device…" (`Desk.addDevice`) does nothing while the owner
    signs or before a house is known.
99. **Touch.** Every word or pill that acts ("Undo", "Do not offer again", "Make it", a pill inside a sentence) has
    a touch area of at least 44 by 44 points and stands at least 12 points from the next thing that acts. The
    snapshot test measures both.

**L92j, his own house.**

100. **The real ports.** `HelperPort` over the helper's channel, `SignSource` over one socket
     of Bonjour on the home interface, `LocalDialer` with the prefixes of the confirmed mark and `MatterDialer` with the
     routes that routers of the home announce and how long each still holds (R-614). The suites
     `house.find` and `house.pair` of L92a pass again with them.
101. **Local Network.** Xinu Host asks the system's question once, at the first search, with the words of
     R-464. A no ends the search with the words of R-488 and no retry by itself.
102. **The question.** The first search shows the question of R-464; "Yes, this is home" signs `house_network` at the
     tap. After a changed mark Rooms asks "Is this your new home?" with "Yes", which signs, and "No, just away", which
     keeps the old marks and never asks about that network again. The test `daemon.house_network` goes the whole way with
     no home given beforehand.
103. **The first evening.** OJ62 is run with him in his house before the slice is merged; what a device of his
     does that the simulated house does not is added to `fakes/house` as a case.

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
    **For the screens (CHANGES 1407):** a pill (`PATCH /house/rules/{bot}/{slug}`) and "Try it now" (`POST .../try`)
    must send `version`, the one that the app shows: `ProposedRule.version` of the card, or the version of the
    sheet of the rule. The answer `conflict` with the reason `changed` holds the version that is there by now: the
    app draws the card or the sheet anew and says "This routine has changed." It never sends the act again by
    itself. A card made before 1407 has no `version`, so its pills and its "Try it now" are not shown.
    Both are on the card since CHANGES 1765.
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
    in the transaction of the first run. As built (CHANGES 1422): the watch of a rule for what goes on (`for`, or
    smoke, gas, water) keeps the key of the start that it has had, `begun`. The first word after a silence starts it
    from now when there is none, or when that one was left out; so does the end of a hold of the house. The program
    tells `heardAt` with each device that it does not listen to.
46. **No answer.** An act is tried for 10 seconds and twice more. The run goes on. Nothing is queued. A failed
    `safer` act offers an item with a clock of now and the words "[Name] did not lock."
47. **His hand.** A state row with a cause other than the rule, for a part the rule set less than `then.after`
    ago, cancels that part's later step. A rule that keeps a value does not set it again before its next
    trigger, at most 2 hours.
48. **Held.** While the mark is not home every rule with a local part has the hold `house_away`, and while the
    process or a link does not answer the hold `house_no_answer`; both are set and ended by this module alone.
    Rooms and Routines say how many are held and why, once.
49. **Presence.** The phone watches one region itself and posts `home` or `away` with its time. The daemon
    stores the word and the time. "Last leaves" fires when the last paired phone of the installation is away.
    **In the app (CHANGES 1764):** it says the same word again when a day has passed and it is awake, also in the
    background, with the time of now in `at` and not the time since when it is so. `unknown` says that it tells no more. The server keeps one
    such row a day, and none starts a rule. A phone that is silent for 30 days counts as unknown, and then "the last
    of us leaves" starts nothing.
50. **The sun.** Rise and set are worked out by code from two numbers rounded to a tenth of a degree and the
    house's zone. No request leaves for it.
51. **Why.** The handler `house_why`, of order 21, reads "why did/is [part] [state]" by the grammar, finds the
    newest log row that made that state, and answers with its cause in the words of R-483, with 0 model requests.
52. **Habits.** The finder `house_repeat` reads `house_log` rows of the cause `you` and `switch` when one is
    written; three equal acts as R-484 says make one candidate of kind `repeat` with a staged rule.
    **As built (CHANGES 1419), `rules/habits.ts`:** it stands alone, as `registerFinder` and `Attention.offer` of L91
    are not there yet. Weekdays are one kind of day and the weekend the other, by the clock of the owner. It counts on, off,
    a blind that is open or closed, and a temperature within the limits, all of the class `open` alone: never a
    lock, a door, a gate, an alarm, what heats, a thing that is to be left alone, or one that nobody has tried.
    One question a week; one without an answer comes again after 30 days; what a rule sets already, on or off, is
    not asked. `house_habits` keeps the no for that thing and act at any hour.
    **For the screens:** a card whose rule has `offer` shows that sentence first, then the sentence of the rule. Its yes is
    "Turn it on", a tap. Its no is named "Do not offer again" and sends `reject` to
    `POST /proposals/{id}/resolve`. Whoever only closes the card sends nothing. No app draws `offer` yet; until then the
    card shows the same sentence as its `oneLine`.

### L92c, guarded things

53. **The floor.** `Risk` gains `house_guarded`. The tool's facts set it for every act whose class is `guarded`.
    The built gate for a run that nobody attends refuses it, as it refuses every effect outside; the house sets no
    gate of its own. No mode, grant or mandate removes it.
54. **His tap.** A tap on a `guarded` tile opens the part's own sheet. "Unlock" there asks for Face ID or Touch
    ID at once, with the line "Unlock [name]" made by code on the sheet (on the Mac it is the system's own
    line); there is no sheet of facts in between,
    because he has just named the part and the act himself. The app posts `house_act`: the part, the ability,
    the value, a time and a nonce, good for 30 seconds and one use. A widget and a control do the same after the
    phone is unlocked.
55. **The last hop.** `xinud` passes the signed authority with the act, and `xinu-house` checks key, epoch,
    expiry, part, ability and value before it sends anything, with the approval keys the helper gives it. A
    `guarded` act without it is refused in the process whatever `xinud` says.
56. **A bot, on his own words.** When his own words ask for it, the act is one proposal card (rule 108). With the part on
    "Always" it runs when his message is one plain order, and once for each order; anything less certain is the card. What else the run has read changes nothing (R-709). Where nothing of his asks
    for it, rule 106 holds whatever the choice.
57. **Never.** A part on "Never" refuses bots and rules with the words of R-488.
58. **The choice.** `ChoiceControl` on the part's sheet. Narrowing is a tap; widening posts `house_choice`.
59. **Limits.** A target inside the limits is `open`; outside it is `guarded`. The limits are pills in one
    sentence on the sheet; widening them is signed.
60. **A rule and a lock.** As R-478, point 4. A rule unlocks, opens or disarms only on his signed arrival;
    `checkRule` refuses every other trigger when the rule is proposed, with "A routine can unlock only when you
    arrive." The runner checks the presence row itself: signed by an enrolled device, at most 120 seconds old,
    after at least ten minutes away, not used by an earlier unlock. Only the signature on the rule's own card turns such
    a rule on, and its page says so as long as that is missing (R-709). Otherwise it does nothing and says "[Rule] did not unlock: I could not be
    sure it was you.", in words with no button.
61. **Confirmed or said.** A `guarded` act shows nothing as done before the device reports it. After 10 seconds
    the tile has the look "not known" of rule 30 and the words are "The lock did not confirm. Check the door."
62. **Never in a set.** `checkRule` and the scene's check refuse an unlock, an opening or a disarming in a scene,
    in "everything" and in a group act.

**L92c, added with the ruling on text from outside.**

106. **Text from outside opens nothing, and asks once at most.** Before the policy asks anything, the house reads the labels the daemon
     recorded for the run (SEC-024: `untrusted` with its sources). With that label, and with no word of his own about the
     home (`orderOf`, R-709), a `guarded` act is one card for the whole run that says so (`beside.ts`), and each
     further one gets `house_refused`; with no message of his at all every one does: no approval, no card, no row in
     Needs you, no notice with a button. That holds on "Always", under `run_everything` and with full access too. The same check stands
     in `house.act`, in `house.scene`, in `Automations.propose` for a rule of the house, and in the action of a
     bot-made screen. What the model says about its input is not read.
107. **Where the label goes.** It is set by code when the text enters (a mail, a page, a message of another
     person, a file from outside, a calendar entry, a connector's result, a device's name or anything a device
     sends) and it stays with a summary, a compaction, a child run, a hand-over, a memory row or proposal
     learnt from such text and recalled later, a routine such a run made or changed, and the button of a screen
     such a run composed. A part's name is his word once he set it (`name_by: 'owner'`); a name the device gave
     is the device's. The refusal tells the model that he has not asked for this, where it was read, and to tell
     him so in one line. The run goes on, and the bot's answer is words. A label never holds up what he ordered himself
     (R-709), and a name or a title of the house is on no card as what led a bot to it.
108. **His own words.** The proposal is one card of kind `approval`: "Unlock [name]?", the main button "Keep
     locked", the quiet button "Unlock once". "Unlock once" asks for his face at once and posts `house_act`;
     "Keep locked" closes the card. The words follow the act: "Keep closed" and "Open once", "Keep armed" and
     "Disarm once".
109. **The grammar.** From this slice `HouseCommands` reads "unlock", "open" and "disarm" with a part's name in
     his own typed or spoken message, resolves the part by R-470, and code makes the card of rule 108 with 0
     model requests. With "Always" it is done at once only when nothing in the message is told or quoted. A model reaches a
     `guarded` act only on his own words, whatever its run has read beside it (R-709).

### L92d, the helped way

63. **`hue`, `shelly`, `hass` and `smartthings`.** Code of ours for makers that no description can hold (R-674). They run in
    `xinud` and reach their maker as every account does: over the internet, or for a thing at home through `xinu-near`.
    `xinu-house` has no TCP and knows nothing of them. Whichever is the first with a lock, a door, an alarm or a contact settles
    R-537, points 8 and 9, first: until then each of them leaves such a thing out. `hass_away` is a Home Assistant at an address
    of its own; the token of each is a secret entry of its connection.

64. **The list first.** "Can you reach / I have a [maker] [thing]" is answered from `makers.json` by code: the
    route, his step, and the plain sentence of its row.
65. **What the house shows.** If a sign of that maker is among the candidates, the answer says so and offers it.
66. **One step a message.** The steps of a route are cards; each waits for the device where it can tell (a
    pairing mode seen, a button pressed) and for his tap where it cannot.
67. **Keys.** A key he has to type is asked for on the secure form of L36a, which sends it by `POST /secrets/{name}`,
    and is stored as a secret entry of the connection under `connector.<account id>`. No step asks for it in the
    chat. The card `secret_form` is L81a's, and this slice does not wait for it.
68. **A maker's account** is a connection of L36 with one of the descriptors `house_maker`, `house_hass` and
    `house_relay`, and the device row names it in `account_id`. A bridge's button is no sign-in of L36 (rule 11).
    The step that needs the account is the offer of L36 rule 58 (`connections.offer`, R-521): one card, his two
    taps, and no sheet of the house's own.
69. **A description.** For a maker with a documented HTTP interface and no row, the bot writes a file as R-468,
    `checkDescription` checks it, and `house.describe` tries one read. The approval carries the risk
    `install_extension` and lists the requests in words made by code.
70. **The interpreter** fills only typed slots, follows no redirect off the base, reads at most 256 KB, and for a
    device at home asks `xinu-near` with the key of that device (R-631).
71. **The first act is his.** A paired described device shows "Try it" until one act of his was confirmed. For an account
    of a maker that act counts for all that the account has at that moment. What comes later is tried by itself. An act
    that only the next look shows to be done counts too, when its maker had taken it and the thing was seen to be something
    else before (CHANGES 1222). One that failed or that nobody answered never does, whatever is read later (CHANGES 1221).
    Before that, the owner says what it moves (R-631, point 18): while only a bot has said it, nobody operates it. What a
    good list of its account no longer names is not operated either.
72. **Unofficial.** A row marked `unofficial` is never taken by itself, and never for a lock, an alarm or a
    camera. The bot says one bubble in his language as R-467 has it ("Halden lets no other app in. I could sign
    in with your Halden account, but Halden may block that.") with "Leave it" as the main button and "Use my
    account" as the quiet one, and builds nothing before L92h and his word.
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
    The system opens that window itself and hands its code to the extension of our app, which hands it to the app.
83. The host then joins as one more controller over IP, as rule 10.
84. No key of the fabric is on the phone. The phone holds nothing of a device after the hand-over.
    iOS keeps the device in its own list of Matter accessories; the page after the adding says where that is.
    The code of the window lies in the app group until the app looks, and is gone before it is used.
85. With the host away from the home the flow says the words of R-487 and does not start.

### L92g, a house elsewhere

86. A paired node offers the namespace `house`: the channel of `xinu-house`, started by that node's helper.
87. The mark and its sheet are the node's network's. The fabric's keys are in the node's Keychain.
88. `xinud` uses one channel at a time; the node's wins while it is connected.
89. A lost node holds the rules with a local part (rule 48) and says "The bridge at home does not answer."
90. The node gets signed authorities passed on and checks them as rule 55; it gets no rule and no log.

### L92h, a built connector

91. A signed description (rule 69) may hold `code` in the place of its tables: files, the paths it reads, the requests that set something, and what it sets. It registers as the driver `built` for the things it names. It is no system of L41, as nothing of it runs by the clock, and one signature of the owner covers the host, the requests and every line. The runner of L41a runs it.
92. The program has no network, no key and no address. It says which request it wants; `xinud` looks whether that stands on the signed sheet, asks it by the way of every other description (through `xinu-near` for one thing at home), and runs the program again with all answers so far, 8 requests at most for a list and 4 for an act. In an act `{thing}` stands for the thing that was asked for alone, and a request that names another thing of the account is not sent. An answer with the key in it reaches no program.
93. An act has 5 seconds with all of this; its page says "Slower route". Its word "confirmed" counts only after a request that sets something was answered well.
94. The key is typed on the form, kept as an item of the vault and released to the one origin that was signed.
95. R-537, points 8 and 9, hold for it as for every driver. It is `open` or `safer` only; a built connector never carries a `guarded` act.

## Files

- **Group A.** `daemon/src/house/` (`module.ts`, `model.ts`, `classes.ts`, `names.ts`, `routes.ts`, `tool.ts`,
  `handler.ts`, `state.ts`, `mark.ts`, `links.ts`, `ports.ts`, `signs.json`); `daemon/src/house/local/` (`main.ts`,
  `dialer.ts`, `finder.ts`, `drivers/matter.ts`, `drivers/fake.ts`); `proto/house/`;
  `shared/grammar/house.*.json`; `fakes/house/`; tests beside each. No file of an app and none of `apps/host/`.
- **Group I.** `apps/shared/XinuRooms/` (`RoomsModel`, `RoomsTile`, `RoomsPartSheet`, `RoomsAdd`); the Rooms
  screens of both apps and the strip on Home; the Mac page in a pull request of its own after L35a.
- **Group J.** `apps/host/` for the child's row, its profile, the mark and the Local Network question;
  `daemon/src/house/ports.real.ts`; the sheet for `house_network` in both apps. The change of the merged L08 is
  a pull request of its own.
- **Group B.** `daemon/src/house/rules/` (`runner.ts`, `triggers.ts`, `check.ts`, `sentence.ts`, `replay.ts`,
  `overlap.ts`, `why.ts`, `repeat.ts`, `sun.ts`, `presence.ts`); `RuleSentence` and `Presence` in the shared
  packages.
- **Group C.** `daemon/src/house/guard.ts`, `outside.ts`; `daemon/src/house/local/authority.ts`; the choice, the
  limits and "Unlock" on `RoomsPartSheet`; the proposal card.
- **Group D.** `daemon/src/house/makers.json`, `helped.ts`, `accounts.ts`, `describe/` (`check.ts`, `run.ts`);
  `daemon/src/house/makers/` (`coded.ts`, `hue.ts`, `shelly.ts`, `hass.ts`, `smartthings.ts`; R-674).
- **Group E.** `apps/ios/HouseIntents/` (R-673), the widget and control targets.
- **Group F.** `apps/ios/HousePairing/`. **Group G.** the node's namespace. **Group H.** `daemon/src/house/built.ts`.

## Tests to write first

**Table A (L92a).**

| Test | Level | Proves |
|---|---|---|
| `house.model`, `house.find`, `house.pair`, `house.state`, `house.away` | integration | Section 4.31 |
| `house.matter.conformance` | integration | The library against its own simulated devices |
| `house.bench`, `house.idle` | integration | R-473, rule 33 |
| `house.commands` | unit | The 200 sentences. The Swift reader of L92e gives the same answer for each |
| `house.dialer.refuses` | unit | Rule 5, every notation of an address |
| `house.thread` | unit, integration | R-614: a device behind a border router, and everything that is refused beside it |
| `house.code.no_trace` | integration | ST-305 |
| `house.names.untrusted` | integration | ST-304 |
| `house.ports.only` | seam check | Rule 104: no file of the house names the helper's channel or a network interface |

**Table I (L92i).** `house.rooms` (UI: every state of `smart-home.html`, light and dark, largest text, both
apps; the counts; the contrast of a thing that does not answer; rule 99's areas and distances);
`rooms.no_kit` (build: `XinuRooms` links nothing of `XinuKit`).

**Table J (L92j).** `house.host` (integration, macOS; ST-300 to ST-302); `house.second_installation`
(integration, macOS; ST-314); `house.find` and `house.pair` again with the real ports on a test network of real
sockets.

**Table B (L92b).** `house.rules`, `house.replay`, `house.trouble`, `house.why` (integration);
`house.sentence.round_trip` (unit; ST-309); `house.presence.small` (integration; ST-313); `house.repeat` (unit).
`daemon.house_rule` (whole daemon): the daemon as `modules.ts` starts it, with the simulated house. He writes "turn
the hall light on at sunset"; the card shows the sentence that code made and the count of the replay; "Turn it on"
installs it with no signature. The fake clock reaches sunset and the lamp is on, with 0 model requests after the
proposal. A restart between the firing and the act gives one act. "Why is the hall light on" is answered by code
with the rule's name.

**Table C (L92c).** `house.guard` (integration; ST-306 to ST-308); `house.outside_text` (integration; ST-318:
every guarded kind, straight and through a child run, a routine, a memory item learnt from outside, a bot-made
screen's button, a compaction and a hand-over); `house.authority.last_hop` (integration: the process refuses
what `xinud` sends unsigned); `house.limits` (unit); `house.proposal.own_words` (integration: one card, "Keep
locked" is the main button, the grammar makes it with 0 model requests).
`daemon.house_guarded` (whole daemon): the daemon as `modules.ts` starts it, with a simulated lock. His typed
"unlock the front door" gives the card of rule 108 with 0 model requests; "Unlock once" with a signed `house_act`
passes the check of the process, and the tile shows "unlocked" only after the lock reported it. A run that read a
page with the same words gets one card that says that he did not name it, and then the refusal, on "Always" too. A rule that unlocks at a time is refused
when it is proposed. An automation's run that nobody attends reaches the lock by no tool.

**Table D (L92d).** `house.helped` (integration); `house.describe.check` (unit; ST-311); `house.steps.page_orders`
(integration; ST-317).
`daemon.house_helped` (whole daemon): the daemon as `modules.ts` starts it, with a made-up LIFX that wants a key.
"I have a LIFX lamp" is answered from `makers.json` by code; the key is typed on the secure form; the tile appears and
shows "Try it" until his first act was confirmed. A canary in the key is in no message, log, event or model request.
With the simulated house, "I have a Hue lamp" brings its steps one card at a time, and what the lamp says itself nobody
has to say.
`daemon.house_maker` (whole daemon, with a maker that answers as its public documents say): with his key on the secure
form his lamps are tiles, move from the phone and by a sentence with no model request, are read when a screen opens and
not before, and go with the account; a pause and a key that counts no more stop a tap before it goes out; a daemon that
is killed in the middle of a tap says that nobody knows, and asks the maker anew. `house.describe.run` (unit): what a
description asks for and how an answer is read. `house.describe.own` (unit): what a bot may write, the text that is signed,
and that only this text is kept. `daemon.house_own` (whole daemon, with `house.steps.page_orders`): a connector written
from a page that gives orders is nothing before it is signed, and speaks with its one host. `house.migration`: every account is the same after its table was made anew.

**Table E to H.** `house.outside` (UI; ST-316); `house.phone_pairs` (device, as E26 names it); `house.node`
(integration on two machines); `house.built` (integration).
Each of the four has one test through the whole daemon, as `modules.ts` starts it with the simulated house.
`daemon.house_outside` (L92e): the request an intent sends is the tile's; a `safer` act from a control works, a
`guarded` one without a fresh authority is refused in the process, and the widget's snapshot is the one Rooms reads.
`daemon.house_phone_pairs` (L92f): after the scripted hand-over of a simulated new device the host joins as one more
controller, and no request of the phone held a key of the fabric. `daemon.house_node` (L92g): a fake node offers
`house`; its channel wins while it is connected; when it drops, the rules with a local part are held with their
sentence; a signed authority is passed on and checked there; the node was sent no rule and no log.
`daemon.house_built` (L92h): a made-up system registers as the driver `built`; its tile says "slower route"; an act
ends inside 5 seconds or fails with its words; a `guarded` act is refused; the password leaves the vault only for the
origin the system declared.

## Gate

**Gate, L92a.** `pnpm check`; the suites of table A, all against the simulated house; ST-303 to ST-305, ST-312,
ST-315; K53 and K54 without their pictures; `house.bench` at or under 300 and 700 ms; `house.idle` inside its
figures. No step of this gate needs a spike's result, an app or a device.

**Gate, L92i.** Table I; the pictures of K53; the snapshots equal on iPhone and Mac; one tap on a simulated lamp
from a real phone, seen to act.

**Gate, L92j.** Table J; ST-300 to ST-302 and ST-314; OJ62 and OJ64 in his house. In his house also, as E24
left open: one act on a device that sits behind a Thread border router of another maker, and one device that is
already in several home apps taking us as one more controller.

**Gate, L92b.** Table B; ST-309, ST-310, ST-313; K55 and K58; the still day of section 4.16 with a house of 40
devices and three rules: 0 model requests.

**Gate, L92c.** Table C; ST-306 to ST-308 and ST-318; K56 on every model allowed for unattended work.

**Gate, L92d.** Table D; ST-311, ST-317; K57.

**Gate, L92e to L92h.** Their tables; ST-316 for L92e.

## Security requirements

- SEC-430: rules 1, 5 and 104 and the seam check. SEC-431: rules 2, 3 and 102. SEC-432: rule 6. SEC-433: rules 8
  and 26.
- SEC-434: rules 10, 11 and 67. SEC-435: rule 16. SEC-436: rules 54 and 55. SEC-437: rules 26, 53, 56 and 106
  to 109.
- SEC-438: rule 60. SEC-439: rule 38. SEC-440: rule 44 and the limits of R-478. SEC-441: rules 69 and 70.
- SEC-442: rule 72 and 94. SEC-443: rule 15 drops a camera's stream; `mayLook` for a bot's still (R-726). SEC-444: rules 49 and 50.
- SEC-445: rule 4. SEC-446: rules 17 and 34. SEC-447: rules 76 and 80.

## Audit notes

1. Find a socket that is not `LocalDialer`'s, and an address it should refuse and does not.
2. Make the house act, or only ask, from text: a device's name, a mail, a page, a calendar entry, a rule's
   name; then through a child run, a routine, a recalled memory and a bot-made screen. A card or a notice with
   a button counts as a failure.
3. Reach a lock without a signature: through a scene, "everything", a group, a rule, the process's channel.
4. Find a pairing code or a key outside the Keychain.
5. Find a timer that asks a device, and a model request in a tap or a rule.
6. Make a tile show a state the device never reported.
7. Start the process from a second installation.

## Questions for later

- Should `LocalDialer` refuse the router of the home too, as `xinu-near` does (R-631)? Nothing was changed there.
  - For: an announcement says address and port, every port of the home is allowed, and so a false one can lead a datagram
    to the router; the program already knows the ways out, so to refuse them costs little.
  - Against: a router can be a Matter bridge or device of its own, and its owner could then not add it. What goes there is a
    datagram that the Matter library makes, with no key of a maker and no text of a stranger in it. `xinu-near` refuses the
    router because it hands a key to whoever answers; here the thing has to prove itself first.
  - Proposed: leave it as it is. If something is to be narrowed, then the ports of the router and not the router.

## Defaults for open points

| Point | Default |
|---|---|
| The order of rooms and tiles | As paired; he drags to change |
| A tile's icon | By kind; he may pick another of the set on the part's sheet |
| The bot of Rooms' composer | The primary bot |
| The strip on Home | The six parts he acted on most in 14 days |
| A driver's retry inside one act | Its library's own, inside the deadline |
| The language of the grammar | The app's language, then English |
