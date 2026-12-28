# From the design to the Swift packages

What changes in `apps/shared/Packages/XinuCards` and `XinuFeatures` so that both apps look as `DESIGN.md` says, what
is new, what goes, and the order for two builders. It was written against the branch `t3/iphone-shared-ui` as it
stood at `34135a1`; a type that has moved since keeps its row by name.

Section numbers such as "D7" point into `DESIGN.md`.

## 1. What stays as it is

- The split: `XinuCards/Look` holds every colour, letter, corner, movement, glass and button; no view outside it has a
  literal. `LookTests.onlyTheLookNamesLiterals` stays and gains the new folder `Look/Avatar` in its list of drawings.
- `CardModule`, `CardPart`, `Surface`, `Catalog`, `Stage`, `CardHarness`: untouched. The new look is a change of
  `Look` and of the views that lay parts out.
- `SigningModel`, `ActionWords`, `GrantWords`, `OwnerWords`, `XinuSecurity`, `XinuVerify`: untouched. Only the view
  `SigningSheet` changes.
- `Markdown`, `MarkedText` (with its look-alike check), `LinkSheet`: untouched in logic.
- `Words`: its strings change where this file says so, nowhere else.

## 2. Tokens: `Look/DesignTokens.swift`

| Now | Becomes | Note |
|---|---|---|
| `Space` hair 2, xs 4, s 8, m 12, l 16, xl 24, xxl 40 | adds `turn` 16, `page` 20, `composer` 26, `chatSide` 12, `tight` 6, `card` 14 | `xl` 24 stays for Mac panels (D4) |
| `Corner.small` 10 | `Corner.tile` 11, `Corner.tileSmall` 9, `Corner.face` 12 | |
| `Corner.bubble` 20 | 19 | |
| `Corner.card` 22 | 22, and `menu` 18, `warning` 18, `screen` 14, `sheet` 38, `panel` 16, `macSheet` 28, `macRow` 12 | A pill takes `.capsule`, no token |
| `Size.touch` 44 | stays; adds `pointer` 24 | |
| `Size.faceSmall` 26, `faceRow` 52, `faceLarge` 88 | `Size.Avatar`: `inline` 20, `header` 28, `inbox` 32, `notice` 38, `headerLive` 36, `row` 48, `sheet` 52, `pin` 72, `page` 96, `maker` 184; Mac `macRow` 36, `macPin` 52 | D7 |
| `Size.reading` 680 | `Size.column` 760 | The Mac chat column (D10) |
| `Size.cardButton` 24, `pageButton` 32 | `Size.pill` 36, `pillSmall` 32, `pillLarge` 52; Mac 32 and 44 | The label no longer sets the height |
| `Size.dot` 10 | goes | No state dots (D1 rule 3) |
| none | `Size.bubbleShare` 0.85, `ownerShare` 0.71, `linkCard` 222, `document` 300, `sidebar` 280, `panel` 452, `panelWide` 600, `macSheet` 560, `list` 372 | |
| `Letters.*` (27 names) | 11 roles of D3: `hero`, `title`, `heading`, `lead`, `note`, `message`, `second`, `small`, `tiny`, `digits`, `address`; each with `.medium` and `.semibold` where D3 names them | `Letters.seal` (serif) goes: the sheet uses `title`. `Letters.working` goes with the dots. Mac sizes come from `Compat`, as D3 lists them |
| `Tint.accent` teal | goes | Nothing is tinted. `sheetLook()` loses its `tint` |
| `Tint.bubble` teal, `onBubble` | `Tint.ink`, `Tint.onInk` for the owner; `Tint.bubble` is ink 6% for the bot | The owner's bubble is ink |
| `Tint.canvas` | `#FFFFFF` and `#101010` | |
| `Tint.card`, `well`, `hairline`, `quiet` | `Tint.raised`, `fillSoft`, `hairline` (ink 12%), `text2` (ink 66%) | `quiet` was a grey of its own; `text2` is ink with opacity |
| none | `Tint.side`, `fill`, `faint`, `scrim`, `asleep`, `paper`, `dangerSoft` | D2 |
| `Tint.good`, `warn` | go from the app's own states | A state is a pose and a word. `good` stays only for drawings of pages |
| `Tint.bad` | `Tint.danger` `#C8242F` and `#FF6B6B` | |
| `Tint.seal` `#5B2DC4` and `#B79CFF` | `#5B3DF5` and `#A99BFF`; `onSeal` white and `#14102B` | Used by `SealMark` and the two words beside it, nothing else |
| `Tint.sealPage`, `sealPaper` | go | The sheet is `raised` |
| `Tint.onFace`, `camera`, `idle`, `aside` | `Tint.eye` white; `camera` stays; `idle` becomes `fill`; `aside` goes | |
| `Motion.quick` snappy 0.22, `settle` smooth 0.35 | `press`, `quick`, `move`, `settle`, `sheet`, `pop` as timing curves of D6; `Motion.unless(_:_:)` stays | |
| `Fade.waiting` 0.6 | 0.62 | A message not yet sent. Its words keep a contrast of 4.5 |
| `Fade.changedLine`, `Fade.seal` | `changedLine` stays; `seal` goes with the band | |
| `Mark.seal` = `checkmark.seal.fill` | goes; `SealMark` is drawn (D8) | No SF Symbol stands for the app |
| none | `Shadow.float`, `card`, `pop`, `sheet` as view modifiers (line plus shadow, D2) | |

## 3. The views of `Look`

| Now | Becomes |
|---|---|
| `BotFace` (slug, name, symbol, rgb) | `BotLook` (slug, name, `shape: AvatarShape`, `colour: AvatarColour`). Read from `BotRecord.look` keys `shape` and `colour` by name. A hex colour maps to the nearest of the twelve by hue; a missing look is picked from the slug (`Colours.standing` grows to shape and colour). `symbol`, `letter`, `isReserved` and `Colours.readable` go: a bot has no symbol to abuse, and no colour of the twelve is near `seal` |
| `Face` (gradient circle with symbol or letter) | `Avatar(look, state:, size:)`, section 4 |
| `BotTitle` (face, name, line; a header of a turn) | goes from the talk: a turn has no head. Its use in the toolbar becomes `NamePill` |
| `Bubble` | `Bubble(_:from:)` with `.owner` and `.bot`; radius 19, padding 9 and 16, at most 71% and 85% |
| `Ground` cases `well, card, block, bubble, notice, aside, paper, signed` | `card` (`raised` + `Shadow.card`, 22), `bubble`, `ownerBubble`, `tile`, `field` (`fillSoft`), `marked` (`bubble`, 14), `warning` (`dangerSoft`, 18), `panel` (`side`, 16). `paper` and `signed` go |
| `Floating` cases `button, pill, title, field, panel` | stay, all untinted; `panel` goes (the key notice becomes a banner). One `GlassEffectContainer` for each bar. A fallback of `raised` + `Shadow.float` when the system gives no glass |
| `MainButton`, `QuietButton`, `ButtonPlace` (`line`, `card`, `page`) | `Pill(_:kind:size:)` with kinds `main` (ink), `pale` (fill) and sizes `small`, `regular`, `large`; `WordButton` (grey word; `.danger`). `MainButton`/`QuietButton` stay as thin names for one release so that modules compile, then go |
| `QuietMenu` | stays, drawn as `WordButton` with the `Menu` look of D9 |
| `ChoiceRow` | `ChoiceRow(key:text:state:)` with the lettered key and the states open, picked, passed over |
| `IconLabel` | `RoundButton(symbol:name:)`: 44 round on glass (30 on the Mac), always with a name for VoiceOver and `.help` |
| `SendLabel` | `ComposerButton(state:)`: mic, send, stop |
| `ButtonRow` (layout) | stays; at the largest text sizes it stacks with the main pill on top |
| `entryLook()` | `field` ground, radius half the height |
| `sheetLook()` | drag indicator, corner 38, no tint |

## 4. New in `Look`

| View or type | What it is | In D |
|---|---|---|
| `Avatar/AvatarShape.swift` | `enum AvatarShape: String, CaseIterable` with the 16 shapes: for each a `Path` in the 100 box, the eye point, the eye scale and the step. `Path` helpers `roundedPolygon(_:radius:)` (with `addArc(tangent1End:tangent2End:radius:)`) and `ring(count:ringRadius:radius:centre:turn:)` | 7 |
| `Avatar/AvatarColour.swift` | `enum AvatarColour: String, CaseIterable`, 12 values, `ink` with its dark body and eyes; `nearest(to rgb:)` | 7 |
| `Avatar/AvatarState.swift` | `enum AvatarState { idle, heard, working, waiting, needs, done, asleep }` with the word VoiceOver says | 7 |
| `Avatar/Avatar.swift` | The view: body, eyes, pose. `TimelineView(.animation(paused:))` drives the cycles from one clock; a pose is a pure function `Pose(state, step, time)` of body turn, body scale, offset and eye offset and height, so that tests ask for a pose at a time. Paused under Reduce Motion, Low Power Mode, below 72 for `idle` and `waiting`, and off screen | 7 |
| `SealMark` | The rosette with its check, drawn as a `Shape`. `internal` to `XinuFeatures/Signing` and the approval card: put it in `XinuFeatures`, not in `XinuCards`, so that no card module can import it | 8, 11 |
| `NamePill`, `TitlePill` | The header's pills; `NamePill` grows a line while a run is active | 9 |
| `HeaderBar` | Lays out back, pill and right buttons at 7 under the status bar in a `safeAreaInset(edge: .top)` with the glass container; on the Mac the same parts at 30 | 9, 10 |
| `ProgressLine` | Avatar at 28 and one line | 9 |
| `FootLine` | The line under a message with one action | 9 |
| `Tile`, `EmojiTile`, `VaultFace` | 40 and 32 tiles; the drawn faces of vault items (`letter(Character, site colour)`, `card`, `paper`, `code`, `form`) | 9 |
| `PageCard` | The two-across card with icon, state mark, title and line | 9 |
| `Sentence`, `InlinePill` | A flow layout of words and pills (a `Layout` that wraps); pills open a `Menu` | 9 |
| `ThreePills` | Always, Ask me, Never | 9 |
| `StepRow`, `PlaceRow`, `ComparisonRow`, `Tag` | Rows of steps, of places being checked, and of a comparison | 9 |
| `LinkCard`, `LinkCardRow` | The sideways row of previews | 9 |
| `PagePreview` | A document's first page on `paper` | 9 |
| `ReactionBadge` | Hangs on a bubble's lower edge | 9 |
| `NeedPill` | "3 need you" with stacked avatars | 9 |
| `Banner` | The glass pill under the header | 9 |
| `Hero` | Avatar, title, one line: the head of a page and every empty state | 10 |
| `FlowFade` | The canvas fade behind the roster's pill, where the system's edge effect does not reach | 5 |

## 5. `XinuFeatures`, file by file

| File and types | Change |
|---|---|
| `Shell/AppView.swift`: `WorkspaceView` (`NavigationSplitView`) | iPhone: a `NavigationStack` whose root is the roster, bars hidden, `HeaderBar` instead of the toolbar. Mac: the split view keeps its sidebar at 280 with `Sidebar` (new) and gains the panel beside the chat. The key notice (`floating(.panel)`) becomes a `Banner` |
| `Shell/AppView.swift`: `Cover`, `LockScreen` | `Hero` with the first pinned bot's avatar asleep; one `Pill` "Unlock" |
| `Shell/AppView.swift`: `StageLayer`, `OpenedCard` | Stay; sheets take `sheetLook()` |
| `Shell/Steps.swift`: `Steps`, `StepMark`, `StepTitle` | The pairing steps lose their marks: three screens, each a `Hero` or the camera, one `Pill` large at the bottom |
| `Pairing/PairingScreen.swift`: `WelcomeScreen`, `PairingScreen` | As screens 1a to 1c: name and line; camera full height with the hint in a dark glass block; the number in `Letters.digits` with "They match" as the pill and "No" as a word |
| `Roster/RosterModel.swift`: `Entry`, `Section` | `Entry` gains `state: AvatarState`, `isPinned`, and `line` with its rank (`plain`, `unread`, `needs`). The model gains `pinned: [Entry]` (at most three shown large) and `needsCount`, which is the count of the inbox and of nothing else. Sections by space go: one list, the hidden ones behind search |
| `Roster/RosterScreen.swift` | A `ScrollView` with the pinned grid, the rows, `NeedPill` over a `FlowFade`, and the roster's `HeaderBar` (You, search, new). No `List`, no title, no section heads. Swipe actions pin and hide |
| `Roster/BotRow.swift` | Avatar 48 with its state, name, time, one line. The line coloured with the bot's colour (`foregroundStyle(entry.face.colour)`) goes: the line is `text2`, `ink` or `ink` semibold |
| new `Roster/Sidebar.swift` | The Mac's form of the roster: pins three across, rows, the foot with `NeedPill` and three `RoundButton`s without glass |
| `Thread/ThreadScreen.swift` | The toolbar (`BotTitle` in `.principal`, the menu) becomes `HeaderBar` with `NamePill`. The talk is top-anchored (`defaultScrollAnchor(.top)` until the content is taller than the screen, then `.bottom`). Insets: 12 at the sides, the first item under the header, the last above the composer. On the Mac the content is a column of `Size.column` |
| `Thread/Timeline.swift`: `TimelineRow`, `Timeline` | Gains the spacing rule: 8 within a sender, 16 on a change, the date stamp. `startsTurn` no longer draws a head |
| `Thread/MessageViews.swift`: `OwnerBubble`, `BotWords` | `Bubble(.owner)`; the bot's words go into `Bubble(.bot)` (today they stand bare). Markdown inside: paragraphs 7 apart, list numbers in `text2` |
| `…`: `TurnHead`, `BotTitle` use | go |
| `…`: `LiveWords` | The growing answer is a `Bubble(.bot)` that fills; before its first word, `ProgressLine` |
| `…`: `WorkingLine` | `ProgressLine`. `WorkingLine.words(run)` stays as the source of the step's words; the task's name for the header comes from the run's title |
| `…`: `WaitingMessage` | The owner's bubble at `Fade.waiting`, and a `FootLine` "Waiting to send" / "Send again · Delete" |
| `…`: `SystemLine`, `MomentLine`, `PeerNote` | The event line and the date stamp of D9; a peer bot's note is a `Bubble(.bot)` with the other bot's avatar at 20 before its first line |
| `…`: `AttachmentView` | Picture, `PagePreview` with file row, or voice note |
| `Thread/Composer.swift` | Plus (44, glass), field (glass, grows to six lines), `ComposerButton`. Stop is the square in the field. "Ask in a new thread" becomes a `Banner` above the field |
| `Thread/LinkBanner.swift` | `Banner` |
| `Cards/ApprovalModule.swift`: `ApprovalRow` | The card of screen 6a: `SealMark` and "Needs you", time left, the question, the place, the picture of the page when the run has one, what it is paid with, "Not now" and a `Pill` that names the act and opens the sheet |
| `Cards/QuestionModule.swift` | `ChoiceRow`s with keys; after the answer the picked one stays marked |
| `Cards/PlainCards.swift`: `TextModule`, `TableModule`, `ProgressModule`, `StepLine` | A bubble; the table of D9 with "All rows"; a card with the task, "Step 3 of 5" and `StepRow`s. The bar is 4 high in `ink` |
| `Cards/FileModule.swift`: `FileRow` | `PagePreview` over the row when a first page can be drawn; otherwise the row with the file tile |
| `Cards/DraftModule.swift`: `DraftView`, `DraftEditor`, `DraftHead`, `DraftNotes` | The card of screen 3g: a small tile and "Mail", the recipient, the text in a `marked` ground, "Edit" as a word and "Send" as the pill that opens the sheet. The editor is a sheet with the text and one pill |
| `Cards/EngineCards.swift`: `ChallengeModule`, `SignInModule`, `ProposalModule`, `NoticeModule`, `AtTheMac` | Cards with one sentence and one pill. A notice is an event line unless it needs an answer |
| `Cards/TripModule.swift` | Segments as rows of D9 with a hairline between; times in `second` tabular |
| `Cards/Parts.swift`: `NoteLine`, `FieldLine`, `DiffView` | `NoteLine` is `small` `text2`; `FieldLine` is a fact row (label 74 wide in `text2`, value); `DiffView` keeps its lines, on `fillSoft` and `dangerSoft` |
| `Signing/SigningSheet.swift`: `SigningSheet`, `OwnerContent`, `DecisionContent`, `SignedField`, `Panel`, `GrantPanel`, `SheetWarning`, `SigningBar` | One column on `raised`: head (`SealMark`, "Xinu Bot", time left), the question in `title`, the place in `lead`, `SignedField`s as fact rows, then `SigningBar`: one large `Pill` with the Face ID or Touch ID glyph, the "Always …" line, "Not now". `GrantPanel` moves to a second step pushed inside the same sheet, which repeats the act above the grant and has its own pill; `SigningModel` still signs both with one Face ID (`alwaysSignsBothWithOneFace` stays green). The rule that the pill is disabled until the end was on screen stays. `SheetWarning` becomes the look-alike form of D11.8, without a signing pill. On the Mac the sheet is 560 wide at the composer's place |
| `Signing/SealBand.swift`: `SealBand`, `Guilloche` | go |
| `Testing/Samples.swift` | Gains the looks, states and talks that the snapshot list of section 8 names. The red bot of every sample is called Poppy |

## 6. New screens (none exists today)

Each is a `Surface` or a pushed view, built once in `XinuFeatures` for both apps unless marked.

| Screen | Folder | Built from |
|---|---|---|
| Needs you | `Inbox/` | Blocks with avatar, question, line, actions; "Not now" by swipe with an undo line; `Hero` when empty; "Earlier" |
| A bot's page | `Bot/` | `Hero`, six `PageCard`s |
| Voice | `Bot/` | It is the chat: a card with three samples, suggestion chips. A card module, no screen |
| Making a bot | `Bot/NewBotPage`, `Bot/Maker` | The starters as rows and "Make your own"; avatar at 184, shape row, colour grid; then name and one sentence with suggestions, and where it works |
| What a bot can do, and its note | `Bot/CanDo` | Two groups, never merged; the note with versions and results; a composer bound to the task. Rules: the lane of branch `t3/taught-tasks` |
| The run card and the comparison | `Cards/TaskRunModule`, `Cards/ComparisonModule` | `PlaceRow`, `ComparisonRow`; on the Mac the comparison also as a `Surface` in the wide panel |
| Vault: list, item, shown value | `Vault/` (lane L81) | `VaultFace`, rows, the big card, `Sentence`, `ThreePills`, the count-down bar |
| Routines, Ideas | `Routines/` | Rows with `EmojiTile` |
| Memory | `Memory/` | Sentences with their source; correct by saying it; "Forget" |
| Models | `Models/` | `Sentence` three times, bars by bot |
| Without asking | `Mandates/`, `Signing/MandateContent` | One block for each piece of work: avatar, what it is for, its permissions on a `fillSoft` ground, each with a way to take it off, and "Stop". On the signing sheet each permission is such a ground of facts, and the number of the day is a pill |
| You | `You/` | A sheet of `PageCard`s |
| Connections; This Mac; This phone | `You/` | Rows with faces; `Hero` with the state and three choices in words |
| The computer: card, full screen, take over | `Computer/` (L17) | The live picture, `StepRow`s, dark glass controls; on the Mac the panel of 452 |
| The panel beside the chat (Mac) | `Shell/Panel.swift` | One at a time: computer or comparison |
| Lock screen notice, Live Activity, the small widget | the app targets | `Avatar` in its still pose (the view must work without `TimelineView` there) |

## 7. What the views need from the models

- **A bot's state.** One function `AvatarState(for bot:, in workspace:)`: `needs` if the inbox holds an open card of
  this bot that waits for the owner; else `working` if a run is active (and `waiting` if that run waits for something
  else or the owner holds its computer); `heard` from the owner's send until the run's first event; `done` for 3.4
  seconds after a run ended well; `asleep` if the bot is paused or the Mac cannot be reached; else `idle`.
- **One count.** `needsCount` is the number of open inbox cards that wait for the owner. The roster's pill, the Mac's
  pill, the card on "You", the widget and the app's badge all read this one value.
- **Pinned** bots and their order: owner state that syncs (`OwnerState`).
- **A link's picture** and site icon come from the host with the message; the phone loads nothing from the web by
  itself. Without a picture the card shows the site's letter tile.
- **A run's title** (the task) apart from its step's words.

## 8. Order for two builders

Builder A has the iPhone, builder B the Mac. Step 0 is shared and lands first; after it the two work in different
files.

| Step | A (iPhone) | B (Mac) |
|---|---|---|
| 0 | `DesignTokens` (colour, type, space, corners, motion, shadows); `Avatar/*` with its tests; `BotLook` | `Pill`, `WordButton`, `RoundButton`, `Ground`, `Floating`, `Bubble`, `ChoiceRow`, `Tile`, `PageCard`, `Sentence`, `ThreePills`, rows, `Banner`, `Hero`; `LookTests` green. The old button names kept as aliases |
| 1 | `RosterModel` (state, pinned, the count); `Timeline` spacing; `MessageViews`; `Composer`; `ThreadScreen` with `HeaderBar` | `Sidebar`; the Mac window in `WorkspaceView`: column, header at Mac sizes, composer in the column |
| 2 | `RosterScreen`, `BotRow`, `NeedPill`; `Inbox` | The panel beside the chat with the computer; hover, focus ring, keys; names on hover |
| 3 | `SigningSheet` and the approval card; delete `SealBand`; the look-alike sheet | The sheet at 560 over the scrim with Touch ID; list and item for the vault |
| 4 | Card modules restyled (`Cards/*`); link cards, `PagePreview`, tables | The comparison in the wide panel; "What a bot can do" as list and note |
| 5 | Bot page, maker, vault screens, taught-task screens, Memory, Routines, Ideas, Models, You | Checks the same screens at Mac sizes; the Settings window keeps only what has no place in the main window |
| 6 | Notification, Live Activity, the small widget; largest text pass | Smallest window (900 by 600) pass |
| 7 | Both: remove the aliases, `Tint.accent`, `Letters.seal`, `Mark`, unused `Ground` cases; the snapshot set of section 9 complete | |

Rules for both: a new literal goes into `Look`, never into a feature; a view that exists for one platform lives in a
file of its own; nobody edits `Avatar/*` after step 0 without the other knowing, because every snapshot contains it.

## 9. Tests

**Unit tests** (`XinuCardsTests/LookTests`, added):

- Each of the 16 shapes: the path is not empty, its bounds lie within -6 to 106, and both eye centres lie inside it.
- A shape with a step looks the same after one step (compare the path's bounds and a few sampled points).
- The 12 colours: none has a hue between 235° and 290°; `ink` has its dark value; `nearest(to:)` maps each colour to
  itself.
- `Pose(state, step, time)`: every state at time 0 equals its still pose; `asleep` never moves; the pose is the same
  for the same time.
- `BotLook`: a look of names is read; a hex colour is mapped; a missing look is stable for a slug.
- Contrast: `ink` and `text2` on `canvas`, `side`, `raised`, `bubble`, `fill` in both modes are at least 4.5 to 1;
  `danger` on `canvas`, `raised`, `dangerSoft`; `seal` on `canvas`, `raised`.
- The seal is alone: the words `Tint.seal` and `SealMark` occur only under `XinuFeatures/Sources/Signing` and in
  `ApprovalModule` (a test over the source files, as the test of literals does it today).
- `needsCount` equals the number of rows the inbox shows, for every sample.

**Snapshot tests.** There is no snapshot set-up yet. Use a maintained package for image comparison if one is
acceptable in this repository, else `ImageRenderer` with a small comparer of our own; decide once, in step 0.
Every picture is taken with movement off (still poses), glass replaced by its solid fallback, and fixed dates. Each
case in light and dark; the cases marked * also at the largest accessibility text size, and ** also at 320 wide.

| Group | Cases |
|---|---|
| Avatars | The 16 by 12 sheet; the 7 states for `egg`, `spark`, `bloom`, `tent`; sizes 20, 28, 48, 72, 96; eyes with Increase Contrast |
| Chat | Text and list *; link cards; document; table; voice, picture and reaction; a choice open and picked; long answer **; long bot name in the header * **; empty chat |
| Work | Heard; working with the header line; the steps sheet; done with a result card; stopped |
| Computer | The card in the chat; full screen watching; taken over |
| Approval | The card; the sheet for payment *, the "Always" step *, sign-in, mail with attachment *, the look-alike sheet *; expired |
| Needs you | Three waiting and one swiped *; empty; "Earlier" |
| Roster | A normal morning * **; nothing waits; a row swiped; one bot only; long names |
| A bot | Its page *; voice in chat; maker, both screens *; what it can do; the note of a task * |
| Taught task | Teaching with "Undo"; the run card with each state of a place, among them "Code not accepted" and "Not checked"; the result with comparison * **; the correction |
| Vault | The list *; the card's page with each of the three pills picked; a login's page; the shown value; the chip and its menu |
| The rest | Routines; Ideas; Memory and correcting; Models *; You *; Connections; This Mac in three states; pairing, three screens |
| Edges | Offline banner; an error with "Try again"; no bots yet; the Mac asleep |
| Outside | Notice with and without preview; Live Activity; the small widget |
| Mac | Windows M1 to M8 at 1280 by 800, and M1, M2, M4 and M7 at 900 by 600 |

**By hand, once for each release:** VoiceOver through the roster, a chat, a signed sheet and a comparison; Reduce
Motion and Low Power Mode with a working bot; the look-alike sheet with a real pair of addresses.

## 10. The kit: package `XinuKit`

Section 15 of `DESIGN.md` and `screens-made-by-bots.html`. A new package beside `XinuCards`, used by both apps and
by the widget extension. It imports `Look` and nothing of `XinuFeatures`, so it cannot reach `SealMark`, the signing
sheet or a key.

| File or type | What it is |
|---|---|
| `Model/View.swift` | `struct KitView: Codable, Sendable` as the daemon sends it after its check: `id`, `rev`, `title`, `bot`, `lead`, `blocks`, `actions`, `sources`, `state`. Generated from the schema in the protocol package, never written by hand |
| `Model/Block.swift` | `enum Block` with the twelve blocks, the seven controls and the four layouts. An unknown case decodes to `.unknown(kind:)` and is drawn as the "part is wrong" note |
| `Rules/Compose.swift` | Pure functions: `lead(of:)`, `card(from:)`, `widget(from:size:)`, `columns(from:)`, `cut(_:to:)` with its "n more" line, `onColour(for:)`. No view code |
| `Rules/Derive.swift` | The values the code works out: counts, sums, shares, booked hours, free from, nights and days of a range, dots, progress. The same functions run in the daemon's check (TypeScript) against shared test vectors |
| `Draw/*Block.swift` | One file a block. `ChartBlock` on Swift Charts (`Chart`, `chartXSelection`, `AXChartDescriptor`); `MapBlock` on MapKit (`Map`, `Marker`, `MapPolyline`), with no user location; `CalendarBlock`, `TimelineBlock`, `BoardBlock` (`draggable`, `dropDestination`), `DrawingBlock` on `Canvas` with an accessibility child for each part |
| `Draw/Controls.swift` | `ChoiceControl`, `SliderControl`, `StepperControl`, `PickerControl`, `FieldControl`, `KitButton`, `TimerControl` (a local notification and, where the system gives it, a Live Activity) |
| `Draw/QuietAction.swift` | The ink word with its sign; the table of signs lives here and nowhere else |
| `Place/KitCard.swift`, `KitPage.swift`, `KitPanel.swift`, `KitWindow.swift` | The five places. `KitCard` is a card module of `XinuCards` for the kind `view` |
| `Place/KitWidget.swift` | Small and medium, from `widget(from:size:)`, for views the owner put on the Home Screen. The file in the app group holds the lead only while previews are on for the device; else the title and the look's names. Content is `privacySensitive()`, so a locked phone shows title and avatar only. A tick is an `AppIntent`. Drawn and tested here; the widget target ships it with the other widgets |
| `State/ViewState.swift` | `waiting`, `fresh`, `old(since:why:)`, `empty`, `partWrong([BlockID])`, `waitingToSend`; one look each |
| `Act/Tap.swift` | `enum Tap { local, record, step, ask }`. `local` changes `@State` of the view and nothing else; the other three go out through one protocol the app implements, so that the package itself has no network code |
| `Free/FreePage.swift` | Lane L90c only: the web view and the app's own page in it. It is created in this one file, and a test over the sources refuses `WKWebView` anywhere else in the repository. `FreeLeash.swift` ends the worker and holds the line with "Start again"; `FreeFields.swift` holds the line above the page, the app's fields, links and the bar above the keys |

Rules for the builders: no literal of a size or a colour outside `Look`; no block reads a colour from the view; a
block gets the bot's colour from the environment. A view that fails to decode is never a crash and never an empty
card: it is the note of "A part is wrong".

**Tests** (added to section 9): every function of `Compose` and `Derive` against the shared vectors, among them
each contradiction that the first drawings had (a range of seven nights booked as six, a count that differs between
phone and Mac, a dot that does not match its day, a cut without its line, a form over a row that exists). Snapshot
group "Kit": the thirteen sections of `screens-made-by-bots.html`, each as card, page and Mac page, light and dark;
the largest text for Today, the tracker and the comparison; the five states; both widgets; 320 wide for the trip and
the comparison. Contrast: for each of the twelve avatar colours, what stands on it and each of the four tints with
`ink` on it, in both modes.
