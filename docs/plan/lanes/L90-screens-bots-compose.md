# L90. Screens that bots compose: the kit, kept views, the free page

| | |
|---|---|
| Phase | L90a: 2. L90b: 3. L90c: 5 |
| Size | L90a: L. L90b: L. L90c: M |
| Needs | L90a: L07, L09b, L35a. L90b: L90a, L19a, L24. L90c: L90b, E23 |
| Unblocks | L90a: L90b, E23, the run card and comparison of L89d, Today's card of L91a. L90b: L41b, L25b, L90c |
| Branch | `lane/L90a-kit`; `lane/L90b-kept-views`; `lane/L90c-free-page` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Whatever the owner asks a bot to show, a stock picker on paper, today with calendar and reminders, a tracker, a trip,
a table plan, a decision with sliders, comes back as a card or a page that looks as if the designer had drawn it, on
the iPhone and the Mac, light and dark. The bot sends typed data and the apps draw it. What he likes he keeps: on
the bot and on Home, later as a widget and in a window, fresh every day with no model call. For the rare thing that no block can
draw there is one closed free page, if it can be proved closed.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L90a, the kit | 2 | L07, L09b, L35a | 1 to 24 | group A | table A | "Gate, L90a" |
| L90b, kept and live | 3 | L90a, L19a, L24 | 25 to 44 | group B | table B | "Gate, L90b" |
| L90c, the free page | 5 | L90b, E23 | 45 to 56 | group C | table C | "Gate, L90c" |

L90c is built in the form of R-625, which E23 proved on a Mac and in the simulator. On an iPhone it stays off until ST-270
passed on a real one (R-426).

## Read first

- `08-rulings.md`: section 27 whole (R-400 to R-429). Of other sections only R-072 (the prefix budget), R-270,
  R-335 (the last paragraph), R-373, R-378 point 8, R-380, R-384, R-444, R-455. For L90c also R-625.
- `docs/design/DESIGN.md` section 15 and sections 2 to 4 (tokens, type, the avatar); `docs/design/SWIFT-MAPPING.md`
  section 10; the drawn page `docs/design/screens-made-by-bots.html`, which is the measure (R-400).
- `07-contracts.md`: section 5 (cards), section 6 (the row `send_card`), sections 13.19, 13.20 and 13.21 (the part
  "What Today needs of the screens").
- `04-security.md`: section 3.29 (SEC-384 to SEC-399), SEC-199, SEC-296; ST-260 to ST-275; accepted risks 95, 96.
- `06-verification.md`: section 4.29 and the journeys OJ40 to OJ49.
- "Interfaces" of L07 (`send_card`, its registry of kinds), L09a and L09b (the card framework, rules 12, 23 and
  29, the outbox), L35a (the panel beside the chat, the parity test), L11 (`look`), L05 (rule 37, the block
  `view_action`). For L90b: L19a (the reminder routes), L24 (the tracker routes, rule 32), L08 (the helper
  channel), L25c (the widget target and the app group). For L90c: `lanes/E23-closed-page.md`, its result, its
  table of settings and `spikes/E23/`, whose pages and capture its tests take over.

## In scope

- **L90a.** The schema and its generated validators and types. The check of R-406 with the values of R-405. The four
  operations of `send_card`, the short guide and the eight examples. The tables and routes of a view. The package
  `XinuKit`: `text`, `stat`, `chart`, `list`, `table`, `timeline`, `calendar`, `media`, the controls `choice`,
  `slider`, `stepper`, `picker`, `field` and `button`, the four layouts, the composition, the states, the largest
  text, VoiceOver. The card and the page on both apps, the page in the Mac's panel. The taps `local` and `ask`.
  Change in place. L07's `table`, `progress` and `trip` drawn by the kit.
- **L90b.** Sources and `view.changed`. The tap `record`, offline. The blocks `map`, `board`, `tree` and `drawing`
  and the control `timer`. Keeping: the pin, the tile on Home, the App Shortcut, and the drawing of
  the widget and of the Mac window in the package (L25c and L35b ship them in Phase 5).
  One typed field by which a bot says the order of its labels, where code knows none (R-405, point 6: "Run 1, Run 2",
  clocks, weeks without a year); until then such rows have no change.
  Versions, "Simpler", "Bring back". Sharing between bots of a space. The bot's own examples. The model's look.
- **L90c.** The free page of R-421 to R-425 and R-625.

## Out of scope

| Do not add | Owner |
|---|---|
| A block, a control or a field of look that section 27 does not name | nobody; a new block is a ruling and a drawing first (R-402) |
| What a run card, a comparison or Today holds, and when it is shown | L89 (section 26), L91 (section 28). This lane draws them |
| A tool of its own; anything more in the prefix than 60 tokens on `send_card` | nobody (R-407, R-072) |
| An approval, a payment, a sign-in or a send that starts from a view without the app's sheet | L06 and L09a's sheet; a view only asks |
| A web view outside the one file of L90c; HTML or Markdown in a view | nobody (R-270, SEC-399) |
| The rows of reminders, trackers, systems and tasks, and their own undo | L19a, L24, L41, L89. A `record` calls their routes |
| The screen "Systems", a system's steps, the pictures a step draws | L41b |
| A Live Activity or a notice with a view's content; Today's widget | L25c, L91 (R-420) |

## Interfaces

The names are `07-contracts.md`, section 13.20. In short:

```ts
// proto/: View, Block, Value, Rule, Action, Source, FixedNote (R-401)
interface ViewCheck { ok: boolean; view?: View; mended: Mend[]; leftOut: BlockId[]; faults: Fault[] }
interface Fault { path: string; code: FaultCode; schema?: object; example?: object }
function checkView(view: unknown, ctx: { bot: BotId; space: SpaceId; rows: RowsOfSources }): ViewCheck   // L90a
function registerViewSource(name, querySchema, read, changedOn): void                                    // L90b
```

- **Tool:** `send_card.view`, `.page`, `.change` (`internal_write`), `.help` (read). No new tool.
- **Card:** `view`, created by `bot` or `engine`; its fallback text is made by code.
- **Tables:** `views`, `view_revs`, `view_state`, `view_examples`, `view_bundles`: all content, purged by bot, space
  and source.
- **Routes and events:** `GET /views/{id}`, `POST /views/{id}/act`, `.../record`, `.../keep`, `.../places`,
  `.../bring-back`, `.../simpler`, `.../share`, `DELETE /views/{id}`, `.../restore`; `view.changed`.
- **Swift:** the package `XinuKit` with `KitCard`, `KitPage`, `KitPanel`, `KitWindow`, `KitWidget`; `KeptViews`.
- **Module** (R-101): `views`, not core; requires the ports `cards`, `policy` and `purge`, provides `views`.
- **Signed bodies:** none. A tap is signed by the device as every request is; no tap is an approval.

## Behaviour

### L90a: the kit

1. A view is accepted only through `checkView`, at the host, in this order: schema and limits; labels of actions
   and fields (rules 15, 16); the values of R-405; the eight points of R-406; the fixed notes. The result is stored
   as checked and never as sent.
2. An unknown kind or field refuses the whole view with a fault that names the path. An app that is older than the
   host leaves an unknown block out and says "A part needs a newer app" in its place.
3. `Value` of the form `{ rule, of, where }` is worked out by code from the rows of the view; the number is stored
   beside the rule and sent to the apps as a number, so that both apps and every place show the same one.
4. A number that the bot wrote in free words is never changed, cut or refused. Code vouches for typed figures only; a
   literal total beside the one complete list of its unit is asked about once, and a sentence never (R-405, changed on
   2026-12-24).
5. A cut for a place is made by code and carries the line of R-406, point 3, written from the hidden rows: their
   count and up to two of their titles or the range of their values. A row marked `keep` (what was not checked, what
   failed) is never cut.
6. An emphasis without a key or a sentence that names it is drawn plain, and that is a line of the run's record.
7. A `warning` wraps to as many lines as it needs in every place and is never behind a fold on a card.
8. A form over a row that exists is renamed for that row, changes it, and gets an empty one beside it.
9. A value that a registered source holds is taken from the source; the bot's copy is dropped.
10. Code mends: a count, a cut, a second lead, a missing key, an over-long title or label, a control over the limit
    of a card (moved to the page). Everything else returns `faults`, each with the schema of its block and one
    example, and the run may send the view once more. The second failure leaves the part out with the design's note
    in its place, or sends plain text and a table when the lead is at fault. No view is drawn as the bot sent it
    after a failure. What the owner reads about a fault is a fixed sentence of the kit in his words ("The split by
    shop didn't add up. Ledger is checking it."); the validator's own text, a path, a code or a figure of the fault
    goes to the bot and to the run's record and never to a screen.
11. `send_card.help` without arguments returns the short guide, at most 700 tokens; with `blocks` the schema of each
    and two examples; with `words` the two nearest of the eight examples. The schema of `send_card` in the prefix
    grows by at most 60 tokens, and L10's measure of the prefix decides.
12. **Composition.** `XinuKit` picks the lead, the colour from the bot's `look`, white or ink on it, the rhythm, the
    roles and the form of each place by the tables of `DESIGN.md`, section 15. The package has no initialiser that
    takes a colour, a font or a distance from a view.
13. **Places.** One view gives the card (the lead and at most three more blocks, three rows a group, two controls),
    the page, the two columns of the Mac from 520 points, and the panel beside the chat. The card's foot actions are
    the framework's (L09, rule 12). A value that stands out by the bot's word (the emphasis of R-406, point 4, and
    a table's pick) is never cut in any place: the layout drops a meter first, then a second detail, then a column,
    and sets the value whole at the row's end.
14. **States** are drawn by the kit alone: waiting, old, nothing yet, a part left out, an act that waits. A view has
    no way to draw a spinner, an error or an empty state of its own. The age an old view says is worked out by code
    from the one time stamp its head shows ("as of 9:12" read at 9:41 is "29 minutes old"); a bot types neither.
15. An action's label is checked against the list of signed acts in every shipped language, after look-alike
    characters are folded; a hit is a fault. At most one action has the role `main`, and only where its class is
    `record` or `step`.
16. A `field` is plain, has the content types for passwords, codes and cards off, and is refused when its label
    asks for one of them. What is typed passes the redactor before it is stored or handed on.
17. **`local`:** sorting, filtering, tabs, sliders, steppers, pickers, a quiz answer. Worked out in the app from the
    view's data by the closed list of rules; no host, no model, the same result on both apps. The state is kept in
    `view_state` when the host is reachable and on the device always.
18. **`ask`:** `POST /views/{id}/act` writes one block `view_action` and starts one run with the owner as origin.
    The label and the values are data. A second tap while that run is at work is held; over 30 runs an hour for one
    view the tap is held and the card says so. A view of origin `untrusted` starts only `untrusted` runs.
19. **`step`** is accepted here and handed to L41: this slice only carries it and refuses one whose digest is not
    in force.
20. **Change in place.** `send_card.change` applies its operations to the base revision, runs rule 1 on the whole
    and stores the next revision. A stale base is refused with the current one. An open app moves only the changed
    blocks; a control under his finger or a field with the keyboard up is not touched. The foot line "Changed ·
    Undo" stands for 30 seconds.
21. A bot changes only its own views. An engine view (the run card, the comparison, Today's card) is changed only
    by the engine.
22. **Largest text, VoiceOver, Reduce Motion, contrast** as R-409 says: one column from the first accessibility
    size; a summary and an audio graph for a chart; state before title on a timeline; every target 44 or 24.
23. **Failure.** The host unreachable: the last view and its age. A view over 100 ms of layout: the fallback text.
    A source that is not registered yet: that part says "not yet" and the rest is whole. A crash in a block is
    caught as that block left out.
24. L07's `table`, `progress` and `trip` are drawn by the kit from their payloads, unchanged; `progress` meets the
    four needs of R-378, point 8. The `digest` card keeps its module and its actions (L19a, L20b, L91a); that
    module draws its rows with the kit's `list`, so that Today's card is example 2 of the drawn page.

### L90b: kept and live

25. This slice registers the sources `reminders`, `calendar`, `tracker`, `today` and `state` over the read
    interfaces of L19a, L21, L24 and L91a and adds nothing to their stores; L89d and L41b register `task` and
    `system` when they are built. `read` runs under the view's labels and space and under
    the rights of the view's bot; a query for another space, a vault value, a message body or the web does not
    exist in any schema.
26. The host sends `view.changed` when an event named in `changedOn` touches rows of an open or kept view. It holds
    no timer and wakes for no view on a still day (R-167).
27. An app keeps the last answer of every kept view in the sealed store, with its time, and shows "as of" when it
    is older than the source's own limit.
28. **`record`** goes to the route of the lane that owns the row, with the row's revision and an operation id. It
    is applied on the device at once, shows "Undo" for 30 seconds, and waits in the outbox when there is no host,
    with "Waiting to send" on its row. A refusal puts the row back and says why.
29. A `record` is refused for a row that the stored revision does not show, for another space and for a field that
    only a signed act may change.
30. `map` draws its stops and their order itself and takes the ground from the system's map view; in an
    `untrusted` view it is a still sketch until "Show map". `board`, `tree` and `drawing` move tokens, seats and
    nodes by drag and by VoiceOver actions; the new order is state. `timer` is a notice of the system with the
    view's title and rings without the host.
31. **Keep.** "Keep" names the view after its title and lists it under its bot. From the menu: "Pin to [bot]", "Put
    on Home", "Add a widget", "Share with a bot", "Simpler", "Earlier versions", "Remove". At most 40 kept a bot
    and 12 on Home; over that the menu says which to remove first.
32. On the Mac a kept view opens in the panel beside the chat or as the page of its bot. `KitWindow`, its form in a
    window of its own from 480 points wide, is drawn and snapshot-tested here; L35b's "Open in New Window" ships it
    and opens it again where it was.
33. On the phone each kept view is an App Shortcut, "Open [name]", for Siri, Spotlight and the Action button. A
    shortcut shows no content outside the app.
34. **The widget** of a kept view is small or medium. This slice draws it in `XinuKit` and writes its file; L25c
    ships the widget target in Phase 5. With previews off for the device, and always while the phone is locked, it
    shows the title and the bot's avatar, and the file then holds nothing else. Until the owner has ruled on entry
    297 of `CHANGES.md`, that is all it ever shows.
35. **Versions.** Ten revisions for 90 days, each with one line made by code of what changed. "Bring back" makes
    the old body the next revision. A version never changes a recorded row, and the sheet says so.
36. **"Simpler"** is code: the page becomes the card's form, the rest goes behind one soft pill, 0 model requests.
    Said with a named part ("without the chart"), it is an `ask`.
37. **Remove** hides a view for 30 days with "Undo", then deletes it with its revisions, state and device copies.
38. **Sharing.** With his word, other bots of the same space may name the view's source rows in views of their
    own. No bot changes another's view; nothing crosses a space.
39. **Examples.** A view he kept, and the form he brought back, are stored as examples of that bot, at most six,
    oldest dropped. A view removed inside a minute or made simpler counts against its form. `help` places a bot's
    own examples before the shipped ones.
40. **The model's look.** For a page with more than twelve blocks, a drawing, a board or a map, Xinu Host draws the
    view off screen from `XinuKit` and the picture is the tool's result with one question. Rows the run did not
    read are blank. One change is allowed after it. Skipped in a job, for a change of one block and when the run's
    budget is short.
41. The look ships only if `view.look` passes its measure (R-408); else rule 40 is switched off in `wire` and the
    tracker row says so.
42. A purge by bot, space or source removes views, revisions, state, examples, device copies and the widget's
    file, and the purge sheet lists them.
43. Unpairing or a signed revocation deletes the kept copies and the widget's file on that device.
44. A wish that no block can draw gets, in this order: the nearest view of the kit; a picture that a step drew
    (L41, rule 50); and, while L90c is not built, a file card. The bot says which it chose and why.

### L90c: the free page

The parts from the outside in: the app's screen (line, bot's face, bar, fields, links, sheet), the web view, the app's own
page `frame.html` with one canvas, and the worker with the bot's script. Only the last is the bot's.

45. The settings are those of E23's table, all of them: the content policy, the content rules, the dead proxy, lockdown for
    the page, the header against names, the script that takes names away, the delegates that cancel all, the store that is
    never on the disk. `spikes/E23/app/Sources/FreeFrame.swift` holds each by name. None is left out because another one
    seems to do the same. `_webProcessIdentifier` and the capture are the spike's and do not come along.
46. `send_card.page` with `free: { files, fields, links }`. `bundle.ts` reads the script with the parser that the repository
    has, and refuses with the line and a reason in words:
    - more than 8 files or 512 KB together, or a script that does not parse;
    - an address or a scheme in a string or a comment, `data:` and `blob:` too; `import`, `importScripts`, `eval` and
      `Function`; `Worker`, `SharedWorker`;
    - markup: `<` and the name of an element in a string;
    - the mark's colour, in any way of writing it;
    - by name, what even the open page of E23 did not show getting out: `prefetch`; `speculationrules`; a link with `icon`;
      `<model`; `serviceWorker`; a link's name, `<a` or `href`; and of the worker `FontFace`, a canvas `filter` with `url(`, and
      `RTCPeerConnection`.
    The check is no lock: a name put together from pieces passes it, and then meets rule 45. It then builds the digest over
    files, fields and links and stores them as a version of a kept view. The rows and actions of the page are an ordinary
    view beside it and pass rule 1. VoiceOver is given that view and the fields and links, not the canvas.
47. The web view lives in one file of one target, `FreePage.swift`. It serves two files of the app's own, `frame.html` and
    `frame.js`, from the scheme `xinufree`, and hands the bot's script over in memory. It refuses every other load, cancels
    every navigation, window and download, writes nothing to disk and grants nothing of the device.
48. `frame.js` makes the worker from the lines that define `page` and the bot's script after them. Those lines first take from
    the worker's names `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport`, `Worker`, `importScripts` and
    `FontFace`; that is a second lock and no test may rest on it alone. The canvas is handed over with
    `transferControlToOffscreen`. A worker started again gets a new canvas.
49. To the script go `start`, `touch`, `key`, `size` and `state`, with the fields of the contract and no other: no time zone, no
    language, no name of his, no name of the device. Movements go at most once a frame. A key goes to it only while no field of
    the app's is open and no key with Command or Control is held.
50. From the script come six calls: `get`, `set` (64 KB), `act`, `size`, `field` and `link`. `frame.js` passes on nothing else. The
    app checks each with the generated validators, whatever `frame.js` did; over 10 a second are dropped, not kept for later.
    Nothing is returned but the page's own state. `act` is a tap of rules 17 to 19 on the view beside the page.
51. **Fields and links are the app's.** `field(name)` opens the declared field in a row of the app's below the page, with its label,
    "Done" and the cross. "Done" writes the text into the state under that name and sends `state`; the cross changes nothing.
    No field hides what is typed, and auto-fill is off. While the keys are up the bar above them says "Typing into a page made by
    [bot]". `link(name)` opens the app's own sheet with the label and the whole address (L09, rule 29), and he opens it in his
    browser or does not. Names that were not declared do nothing. After three closings without an answer the next one opens only
    after he touched the page.
52. A free page is a whole page only: never a card, a tile, a widget, a notice or a Live Activity. Above it the app writes "A free
    page made by [bot]. It cannot reach the internet, your files or your vault."; the header carries the bot's face. The script gets
    the design's colours, sizes and corners as values in `start`, and neither the black pill's, the mark's nor the sheet's.
53. While any sheet of the app or prompt of the system is up, a dimmed picture of the page stands in its place, the web view is off
    the screen's order for touches and keys, and its calls are dropped. The worker is not ended for a sheet, so he finds the page
    as it was; rule 55 holds meanwhile. A sheet that a page's `act` led to names the page.
54. A page from an `untrusted` run is not shown until he opens its card, which says where the run read from; its `act` is off
    until then.
55. **A loop.** `frame.js` asks the worker for a sign four times a second. Without one for 5 seconds it ends the worker and tells
    the app. The app asks `frame.js` once a second in the same way; without an answer for 5 seconds it takes the web view away.
56. **Off the screen.** When the page is covered by another screen, the app goes to the background or its window is hidden, the app
    ends the worker inside 1 second. It does not wait for the script, so a script hands over its state when it changes and not at
    the end.
56a. **Short memory.** On the system's warning, and when the system took the web process away
    (`webViewWebContentProcessDidTerminate`), the worker is ended. The app names no number and shows none.
56b. **What he sees after an end.** A dimmed picture of the last moment, where there is one, and one line with "Start again":
    "This page was stopped because it did not answer." for a loop, "This page was stopped while you were away." off the screen,
    "This page was stopped because memory was short." for the last. "Start again" makes a new worker with the last state that was
    handed over. It never starts again by itself. After three loops in a row the line says so and offers "Ask [bot] to repair it".
56c. At most 5 free pages a bot. The model's look is used for each: Xinu Host draws it in the same file's web view, off the
    screen, for at most 2 seconds, and ends the worker.
56d. No sound: the worker has none, and `frame.js` makes none.
56e. The bot's guide says in at most 200 tokens what a free page is for, the six calls, and that state must be handed over when it
    changes. `help` gives it only when a wish needs it; the prefix does not grow.
56f. ST-270 runs on every release and on every new version of the systems before a free page is shown there; a failure switches it
    off by the release's flag `free_page`, one for each system, and rule 44 holds. On the iPhone the flag is off until the first
    pass on a real one.

## Files

```
A  proto/view.*   daemon/src/views/{check,derive,cut,store,routes,help}.ts   daemon/src/views/{guide.md,examples/}
   apps/shared/Packages/XinuKit/ (Model, Rules, Draw, Place, State, Act)   tools/fixtures/views/
B  daemon/src/views/{sources,record,keep,versions,simpler,share,learn,look}.ts
   apps/shared/Packages/XinuKit/ (Draw: map, board, tree, drawing, timer; Place: KitWindow, KitWidget; KeptViews)
   the helper's `ViewPicture`   (the widget target is L25c's, the window L35b's)
C  daemon/src/views/bundle.ts   apps/shared/Packages/XinuKit/Sources/Free/FreePage.swift (the one file)
   beside it Sources/Free/{frame.html,frame.js}, FreeLeash.swift and FreeFields.swift (no web view in them)
   the guide's part in daemon/src/views/guide-free.md   tools/fixtures/views/free/ (the wheel, the ways out, the loops)
```

## Tests to write first

### Table A, slice L90a

| Test | Level | Proves |
|---|---|---|
| `view.schema`, `view.check` | unit | ST-260 and ST-261: every fault found, mended or left out; 200 correct views unchanged |
| `view.derive` | unit | Each rule of R-405 on rows with gaps, zero rows, mixed zones and currencies; the same number in TypeScript and Swift from shared vectors |
| `view.compose` | snapshot, both apps | Each fixture as card, page, Mac page and panel; four text sizes; light and dark; twelve colours; one lead; contrast; targets |
| `view.tap` | integration | ST-262 to ST-265; `local` makes 0 requests; one `ask` makes one run; the 31st is held |
| `view.change`, `view.old_app` | integration | Only changed blocks move; a held control is untouched; a stale base is refused; an older app shows the fallback |
| `view.help`, `prefix.send_card` | unit | The guide at most 700 tokens; the prefix grows by at most 60; the nearest two examples by fixed wishes |
| `view.weak_model` | eval | ST-268 on the hidden set |
| `view.owner_words` | unit, snapshot | Rules 10, 13 and 14: the age equals the clock minus the stamp shown, in every place and after an hour's wait; 120 faulty views draw no path, code or figure of the validator; at every width and text size the value of an emphasis is whole and something else gave way |
| `cards.l07_by_kit` | snapshot | `table`, `progress` and `trip` from L07's payloads; the six states and the one button a line of R-378 |

### Table B, slice L90b

| Test | Level | Proves |
|---|---|---|
| `view.sources` | integration | ST-269; a source of another space or beyond the bot's rights is refused; a still day wakes nothing |
| `view.record` | integration | Offline ticks arrive once; a stale revision puts the row back; a row not shown is refused; Undo |
| `view.keep` | integration, UI | Pin, Home, shortcut, the drawing of the window, the widget's drawing and file; limits of 40 and 12; ST-266 but its widget part; Remove and Undo; purge and unpairing |
| `view.versions`, `view.simpler` | integration | Ten revisions; "Bring back" whole; "Simpler" with 0 model requests |
| `view.blocks` | snapshot, UI | `map`, `board`, `tree`, `drawing`, `timer`; every token and seat by VoiceOver action; ST-267 |
| `view.look` | eval | The 100 hidden pages: at least 10 rescued, 0 broken, a picture inside 2 seconds |
| `view.learn` | unit | Six examples at most; a view removed inside a minute counts against its form |

### Table C, slice L90c

| Test | Level | Proves |
|---|---|---|
| `free.check.address`, `.import`, `.worker`, `.markup`, `.colour`, `.size`, `.parse` | unit | Rule 46: each refused with its line and its reason; an address in a comment too; the wheel passes |
| `free.check.prefetch`, `.speculationrules`, `.icon`, `.model`, `.service_worker`, `.link_name`, `.font_face`, `.filter_url`, `.peer` | unit | Rule 46: one test for each way that E23 could not show; and one correct script for each that only has the word in a harmless place, such as a variable `icon`, passes |
| `free.store` | integration | The digest changes with a file, a field or a link; purge by bot, space and source; the sixth page is refused |
| `free.bridge` | integration, app | ST-271; a call of a frame, an unknown name, 1 MB, the 11th in a second; `get` returns the state and nothing more; `start` holds exactly the fields of the contract |
| `free.fields` | UI | Rule 51 and ST-273: "Done", the cross, the bar, no auto-fill, a name not declared, the fourth opening; a link shows its whole address and opens nothing by itself; no address is in any message to the worker |
| `free.sheet` | UI | Rule 53 and ST-272: 0 events and 0 calls taken under a sheet; the page is as it was afterwards |
| `free.leash.loop` | UI, both apps | Rule 55: ended inside 6 seconds, the app answers all the while, the page's process rests afterwards; "Start again" begins with the last state |
| `free.leash.away` | UI, both apps | Rule 56: another screen, the background, a hidden window; a counter in the worker stands still; the control that is not ended goes on |
| `free.memory` | UI, app | Rule 56a: the system's warning sent by the test, and the web process ended from outside: the line, the state, no crash, and no number in any text |
| `free.lines` | snapshot | Rule 56b: the three lines, light and dark, four sizes of text, each with "Start again" |
| `free.make` | integration | Rule 54 and ST-274: an `untrusted` page, its card and its `act` |
| `free.one_file` | unit | ST-275: the web view in `FreePage.swift` alone, by the sources and the linked symbols |
| `free.closed` | device | ST-270 on a real iPhone and a real Mac, with the capture and the judge of `spikes/E23/measure` |
| `free.wheel` | UI | Example 13 as a fixture: the spin offline, "Tell the family" through the app's sheet |

## Gate

**Gate, L90a:** `pnpm test:area views` and `pnpm check` green; the kit's tests green on iPhone and Mac; ST-260 to
ST-265 and ST-268 pass; the check by a person of section 4.29 on every fixture this slice covers; the prefix inside
R-072; OJ45's sliders and OJ48's cards.

**Gate, L90b:** the same commands; ST-266, ST-267 and ST-269; `view.look` passed or rule 40 switched off and said;
OJ40 to OJ45, OJ47 and OJ48 hermetic; the check by a person on the fixtures left.

**Gate, L90c:** table C green; ST-270 to ST-275 on real devices of every supported system; OJ49. Without a real iPhone the
slice may land with the flag `free_page` off on the iPhone and on for the Mac.

## Security requirements

| Id | Slice | How |
|---|---|---|
| SEC-384 | a | Rules 1, 2 and 23; the schema has no field of look |
| SEC-385 | a | Rules 12 to 15; `XinuKit` links nothing of the signing sheet; the distance of the twelve colours from the mark's is a test |
| SEC-386 | a | Rule 16 |
| SEC-387, SEC-388 | a, b | Rules 17 to 19, 28 and 29: four classes, the stored revision, the device's signature, one effect an operation id; a tap's words are a program's |
| SEC-389 | b | Rules 25, 34, 38, 42 and 43 |
| SEC-390 | a | Rule 18; the card says the label in words (L09, rule 12) |
| SEC-391 | a, b | Rules 3 to 5 and 40; fixed notes are set last and no change can drop them |
| SEC-392 | b | Rule 30; pictures are blobs drawn again by the app |
| SEC-393 to SEC-399 | c | Rules 45 to 56f |

## Audit notes

1. Make a view contradict itself in a way the eight checks do not know, and see whether it is drawn.
2. Draw the signing sheet with the kit: every block, every label, every language, at the composer's place.
3. Send taps the view never offered; replay one; tap for another device.
4. Put orders into labels and values and look for them in a saved task, a memory or a resolved card.
5. Read another space through a source; read data the bot has no right to; look at the widget's file while locked.
6. For L90c: everything of E23 again on the release build, then the bridge, then the page under the sheet. Then a script
   that gets round the check of rule 46 with names put together from pieces: it may pass, and still reaches nothing.

## Defaults for open points

| Point | Default |
|---|---|
| Charts | The system's chart views; an audio graph from the same data |
| The map's ground | The system's map view; no other tile source |
| Nearest examples for `help` | Words in common with the wish and the blocks named, counted by code; no model |
| The layout limit | 100 ms on the slowest supported phone, measured in the snapshot run |
| The widget's refresh | On `view.changed` through the app's own push path, and at most every 15 minutes by the system's timeline |
| A learnt example's worth | Kept +1, brought back +1, made simpler -1, removed inside a minute -2; below 0 it is dropped |
