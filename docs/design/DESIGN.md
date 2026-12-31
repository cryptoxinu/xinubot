# Xinu Bot: the look

The rules for every screen of the iPhone app and the Mac app. `screens.html` in this folder shows them drawn: open it
in a browser, phones at 393 points and Mac windows at 1280, light and dark. Where the page and this file disagree,
this file is right and the page has a fault.

What a bot puts on a screen when words are not enough is section 15, **the kit**, drawn in
`screens-made-by-bots.html`.

The smart home is section 16, **the house**, drawn in `smart-home.html`.

All sizes are points. "Ink" is the one text colour; "canvas" is the ground behind everything.

## 1. Six rules

1. **White canvas, black ink, and one colour: the bot.** A screen has no accent colour. The only strong colour on it is
   the avatar of a bot. In dark mode the canvas is near black and the ink near white, and nothing else changes.
2. **Controls float.** The header and the composer are glass shapes over the content. There is no bar with a line
   under it and no tab bar.
3. **The avatar says the state.** There are no typing dots, no spinners and no status badges. A bot that works turns;
   a bot that needs the owner leans in.
4. **One black pill.** A screen or a card has one main action, a black pill (white in dark mode). Everything else is a
   grey word or a pale pill. One that is switched off is paler, and its words can still be read.
5. **Say it, don't set it.** A choice is a sentence with the parts you can tap, a card that says its state, or a talk
   with the bot. A screen never is a list of labels with switches.
6. **Only the app can let the owner sign.** A signed decision is made on a sheet that the system draws where the
   composer was. Nothing a bot sends can stand there or carry the app's mark (section 11).

## 2. Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `canvas` | `#FFFFFF` | `#101010` | Behind everything |
| `side` | `#F5F5F5` | `#181818` | Mac sidebar, panels beside the chat |
| `raised` | `#FFFFFF` | `#1F1F1F` | Cards, sheets, menus |
| `glass` | white 92% | `#2C2C2C` 92% | Only where the system's glass is not available (section 5) |
| `ink` | `#1C1C1C` | `#F5F5F5` | Text, icons, the main pill, the owner's bubble |
| `onInk` | `#FFFFFF` | `#1C1C1C` | Text on ink |
| `text2` | ink 66% | ink 64% | Second-rank text. The only other text colour |
| `faint` | ink 36% | ink 34% | Never text: chevrons, grabbers, empty rings |
| `bubble` | ink 6% | ink 10% | The bot's bubble, a marked line |
| `fill` | ink 8% | ink 12% | Pale pills, a selected row, a picked cell |
| `fillSoft` | ink 4.5% | ink 7% | Search field, icon tiles, hover on the Mac |
| `hairline` | ink 12% | ink 15% | Lines, 0.5 thick |
| `danger` | `#C8242F` | `#FF6B6B` | A stopped act, "Stop", "Delete for good" |
| `dangerSoft` | danger 9% | danger 13% | The ground of a warning |
| `good` | `#00854A` | `#3DDC97` | Only inside drawings of a page. Not a state colour of the app |
| `seal` | `#5B3DF5` | `#A99BFF` | The app's mark and its two words beside a signed decision. Nothing else |
| `onSeal` | `#FFFFFF` | `#14102B` | The check inside the mark |
| `scrim` | black 38% | black 60% | Behind a sheet |
| `asleep` | ink 20% | ink 22% | The body of a bot that is asleep |
| `paper` | `#F4F4F2` | `#F4F4F2` | The preview of a document's first page. Stays light in dark mode |

- Text is `ink` or `text2` and nothing else. Both pass 4.5 to 1 on `canvas`, `side`, `raised`, `bubble` and `fill` in
  both modes (lowest: `text2` on `fill`, light, 5.1 to 1). `danger` passes 4.5 to 1 on `canvas`, `raised` and
  `dangerSoft`. `seal` passes on `canvas` and `raised`.
- With Increase Contrast switched on, `text2` becomes ink 78%, `hairline` ink 30%, and glass becomes `raised` with a
  hairline.
- No gradient, no tint on a ground, no coloured button. Colour comes from avatars, from pictures of pages and files,
  and from the face of a vault item.

**Shadows.** A shadow is always paired with a 0.5 line, so that an edge reads on white.

| Token | Light | Dark |
|---|---|---|
| `float` (header and composer shapes, without glass) | line ink 10%; y 2 blur 6 ink 5%; y 10 blur 24 spread -6 ink 13% | line white 14%; y 2 blur 6 black 30%; y 10 blur 24 spread -6 black 50% |
| `card` | line ink 13%; y 2 blur 8 ink 3.5% | line white 14%, no shadow |
| `pop` (menus, the Mac sheet) | line ink 10%; blur 4 black 7%; y 12 blur 32 spread -4 black 16% | line white 16%; y 12 blur 32 spread -4 black 60% |
| `sheet` | line ink 10%; y -8 blur 40 spread -8 ink 22% | line white 14%; y -8 blur 40 spread -8 black 60% |

## 3. Type

The system font (SF Pro; SF Mono for an address that must be read letter by letter). Three weights: regular 400,
medium 500, semibold 600. No bold, no capitals for labels, no letter-spacing except on the two largest sizes.

| Role | iPhone size/line | Weight | SwiftUI style | Used for |
|---|---|---|---|---|
| `hero` | 34/40, -0.4 | semibold | `.largeTitle` | The app's name on Welcome, a new bot's name |
| `title` | 28/34, -0.4 | semibold | `.title` | A page's title, a sheet's question, a bot's name on its page |
| `heading` | 22/28 | semibold | `.title2` | An item's name, a memory being corrected |
| `lead` | 19/25 | semibold or medium | `.title3` | The place on a sheet, an inbox item, a sentence with pills (medium) |
| `note` | 17/25 | regular | `.body` | A taught task read as a note; the big pill's label (medium) |
| `message` | 16/21 | regular; medium for names | `.callout` | Bubbles, cards, row titles, the composer |
| `second` | 15/20 | regular; medium on pills and words | `.subheadline` | The line of a row, facts on a sheet, pill labels |
| `small` | 13/18 | regular | `.footnote` | Date stamps, sources, the line under a message, captions |
| `tiny` | 12/16 | semibold | `.caption` | A tag, the letter of a choice |
| `digits` | 54/60, +3 | semibold, tabular | `.largeTitle`, scaled | The pairing number; a shown secret at 44/54 |
| `address` | 19/26 | semibold, mono | `.title3.monospaced()` | The two addresses of a look-alike warning |

- Every size is a text style, so it grows with the system's text size. Nothing is a fixed point size except the
  letters inside an avatar-sized drawing.
- Numbers that stand in columns use tabular figures.
- Mac sizes: `message` 15/22, row title 14/19, `second` 13/17, `small` 12/16, smallest 11; `title` 26/32, sheet
  question 24/29, `lead` 17 to 19. Weights as on iPhone.

## 4. Space, corners, lines

- **Space:** 2, 4, 6, 8, 10, 12, 14, 16, 20, 26. Inside a card 16 (14 where a picture fills it). A page's text starts
  20 from the edge; cards 16; bubbles 12; the composer 26.
- **Corners:** a bubble 19; a card, a link card, a tile 22; a pill or a field is half its height; an icon tile 11
  (small 9); a vault face 12; a picture of a screen 14; a menu 18; a warning box 18; a sheet 38 at the top; a Mac
  panel 16; the Mac sheet 28; a Mac row 12. Corners are continuous (`.rect(cornerRadius:)` default style).
- **Lines:** 0.5, `hairline`. A line separates rows inside one card or one sheet. Rows of a page have no lines
  between them; space separates them.

## 5. Materials

- The round header buttons, the name pill, the composer and its plus button, the "needs you" pill's glass neighbours,
  the banner and the Mac's header controls are **the system's glass**: `glassEffect(.regular.interactive(), in:)` for
  what can be tapped, `.regular` for the field, grouped in a `GlassEffectContainer` per bar so that they merge and
  part as one. No tint.
- Content scrolls under them. The system's scroll edge effect softens it (`scrollEdgeEffectStyle(.soft, for:)` top
  and bottom). At rest nothing stands under the header or inside the 86 points above the bottom edge: the first item
  of a chat starts 136 from the top, and a list's last row can scroll clear of the composer or the pill.
- Cards, sheets and menus are **not glass**: `raised` with the `card`, `sheet` or `pop` shadow. Text on them has a
  solid ground.
- **Reduce Transparency, Increase Contrast:** the system makes its glass solid. Our own fallback for the same shapes
  is `raised` with the `float` shadow.

## 6. Motion

| Token | Duration | Curve | Used for |
|---|---|---|---|
| `press` | 100 ms | `cubic-bezier(.2, 0, 0, 1)` | A pressed pill or row |
| `quick` | 150 ms | `cubic-bezier(.2, 0, 0, 1)` | Hover, a picked cell, a changed word |
| `move` | 200 ms | `cubic-bezier(.2, 0, 0, 1)` | A pose changing, a bubble arriving (rises 8, fades in) |
| `settle` | 300 ms | `cubic-bezier(.22, 1, .36, 1)` | The header pill growing its line, a card opening, a row leaving |
| `sheet` | 500 ms | `cubic-bezier(.32, .72, 0, 1)` | A sheet rising, a panel sliding in on the Mac |
| `pop` | 300 ms | `cubic-bezier(.1, 1.25, 0, 1)` | A reaction landing, a pin dropping. The only overshoot |

In SwiftUI: `.timingCurve(...)` with these values, kept in one place. With Reduce Motion on, every change is a fade
of 150 ms or happens at once, and avatars hold still (section 7).

## 7. Avatars

A bot is **one solid shape in one colour with two leaning white eyes**. No face parts beyond the eyes, no outline, no
gradient, no shadow, no symbol and no letter. The owner picks a shape and a colour when making a bot (16 x 12 = 192
looks); both are stored in the bot's `look` as names (`shape: "egg"`, `colour: "tomato"`). The owner's own picture may
stand instead (below).

### Shapes

All are drawn in a box of 100 by 100 and scaled. "Eyes" is the centre between the two eyes. "Step" is the angle after
which the shape looks the same; shapes with a step turn like a gear when working, the others rock.
`poly(points, r)` is a polygon whose corners are arcs of radius `r` (`Path.addArc(tangent1End:tangent2End:radius:)`).
`ring(n, R, r, c)` is a circle of radius `c` at the centre joined with `n` circles of radius `r` on a ring of radius
`R`.

| Name | Geometry | Eyes | Step |
|---|---|---|---|
| `egg` | `M50 5C73 5 89 33 89 58C89 80 72 95 50 95C28 95 11 80 11 58C11 33 27 5 50 5Z` | 50, 54 | |
| `pebble` | circle, centre 50 50, radius 45 | 50, 48 | |
| `block` | rounded rectangle 8, 8, 84 by 84, radius 27 | 50, 48 | 90° |
| `hex` | `poly([50,3],[91,26.5],[91,73.5],[50,97],[9,73.5],[9,26.5]; 14)` | 50, 49 | 60° |
| `spark` | `poly([50,0],[69,31],[100,50],[69,69],[50,100],[31,69],[0,50],[31,31]; 13)`, eyes at 92% | 50, 50 | 90° |
| `puff` | circles (30,61; 23), (70,61; 23), (50,38; 25) joined with a rounded rectangle 30, 58, 40 by 26, radius 8 | 50, 54 | |
| `drop` | `M50 4C58 17 86 46 86 64C86 83 70 96 50 96C30 96 14 83 14 64C14 46 42 17 50 4Z` | 50, 63 | |
| `tent` | `poly([50,-6],[106,92],[-6,92]; 16)`, eyes at 95% | 50, 60 | |
| `bean` | `M34 9C54 1 84 14 89 42C94 70 77 95 51 95C29 95 9 82 11 60C12 48 23 45 24 35C25 26 23 14 34 9Z` | 55, 52 | |
| `bloom` | `ring(6, 27, 19, 27)` | 50, 50 | 60° |
| `dome` | `M8 60C8 33 27 11 50 11C73 11 92 33 92 60V74C92 82 86 89 78 89H22C14 89 8 82 8 74Z` | 50, 51 | |
| `gem` | `poly([50,2],[96,50],[50,98],[4,50]; 18)`, eyes at 88% | 50, 50 | 90° |
| `clover` | circles (33,33; 25), (67,33; 25), (33,67; 25), (67,67; 25), (50,50; 24) joined | 50, 50 | 90° |
| `capsule` | rounded rectangle 21, 5, 58 by 90, radius 29 | 50, 40 | |
| `petal` | `M50 6H78C87 6 94 13 94 22V50C94 74 74 94 50 94H22C13 94 6 87 6 78V50C6 26 26 6 50 6Z` | 50, 50 | |
| `burst` | `ring(8, 33, 15, 35)`, turned 22.5° | 50, 50 | 45° |

Joined shapes are one filled path with the non-zero rule, so overlaps never cut holes.

### Eyes

Two pills, each 9 wide and 21 high with radius 4.5, their centres 9.5 left and right of the eye point, each turned
10° clockwise. White. Scaled with the shape's eye scale where the table names one.

### Colours

| Name | Value | Name | Value |
|---|---|---|---|
| `tomato` | `#F23A3A` | `sky` | `#1A8CFF` |
| `tangerine` | `#FF6A13` | `pink` | `#F0379A` |
| `honey` | `#F5A30A` | `berry` | `#C2255C` |
| `lime` | `#8CC21F` | `cocoa` | `#9A6A3C` |
| `leaf` | `#17B95B` | `slate` | `#6E7480` |
| `teal` | `#0FB5A6` | `ink` | `#1C1C1C`; in dark mode the body is `#ECECEC` and the eyes `#1C1C1C` |

- The same values in light and dark, except `ink`.
- No violet: nothing between hue 235° and 290°, which belongs to the app's mark.
- A colour that a bot's file gives as a number is replaced by the nearest of the twelve by hue. A bot without a look
  gets a shape and a colour from its slug, always the same.
- With Increase Contrast on, the eyes are `#1C1C1C` on `tangerine`, `honey`, `lime`, `leaf` and `teal`, where white
  has less than 3 to 1.

### States

Seven poses. Three parts move: the whole avatar, the body alone, and the pair of eyes. Offsets are in the 100 box.

| State | When | Motion | Still pose (Reduce Motion) |
|---|---|---|---|
| `idle` | Nothing happens | Body breathes: turns -2° to +2° and grows to 1.035, 4.2 s, ease in and out. Eyes glance right (3.5, -1) and left (-3, 0) once in 7 s. Blink (height to 12%) once in 5.2 s | Upright, eyes centred |
| `heard` | From the owner's send until the first word or step | One nod: down 5 with the body 5% wider and flatter, up 3, back; 2.4 s per cycle. Eyes up 2 and 12% taller | Eyes up 2, 12% taller |
| `working` | A run is going | With a step: the body turns by one step in 1.15 s, holding the first 22%, curve `cubic-bezier(.7, 0, .3, 1)`. Without: it rocks -9° to +9° in 0.85 s each way. Eyes look down 5, 80% tall, and scan 4 left to 4 right in 1.7 s | Body turned 9°, eyes down 5 |
| `waiting` | The bot waits for something that is not the owner's answer, or the owner has taken over its computer | Body sways -3° to +3° in 3.2 s each way. Eyes up and right (5, -4). Blink once in 3.4 s | Eyes up and right |
| `needs` | A question or a signed decision waits for the owner | Body leans -8°. Every 2.4 s a hop: up 10, down, up 4, down. Eyes up (1, -5), 15% taller | Leaning -8°, eyes up |
| `done` | For 3.4 s after a result, then `idle` | Grows to 1.14, back through 0.96 to 1 in 0.6 s. Eyes up 2, 40% tall: a smile | Eyes up 2, 40% tall |
| `asleep` | Paused, switched off or the Mac is unreachable | None. Body in `asleep` grey, eyes down 3, 14% tall | The same |

**The owner's picture** fills a circle of 90 in the same box, with a `hairline` edge, so that a white photo ends on white
and a black one on black. It is not cut to the shape and has no eyes. It lifts, hops and grows with the avatar, and never
turns or leans. A ring in the bot's colour says the state (`ink` with Increase Contrast): 6 wide on the same circle of
90, for which the picture shrinks to 70.

| State | The picture |
|---|---|
| `idle` | No ring |
| `heard` | A thin whole ring, 3.6 |
| `working` | Four pieces with gaps of 26°, turning by a quarter as the shapes with a step do |
| `waiting` | Four short pieces with gaps of 66°, swaying |
| `needs` | A whole ring, and a dot of radius 10 at its top right with 3 free around it |
| `done` | A whole ring |
| `asleep` | No ring; the picture grey, at 55% |

Up to 85 points the small copy of 256 pixels is loaded, above that the large one. While neither is there, the drawn face
stands. Where the owner can change it, a round `raised` mark of 28 with a camera lies at its lower right, and at its lower
left the other face the bot can have, for one tap back. In a widget of one colour the drawn face stands.

- A pose changes to another in 200 ms.
- **Where it moves.** `working`, `needs`, `heard` and `done` move wherever the avatar is shown. `idle` and `waiting`
  move only at 72 points and larger and in the chat header; in a list they hold their still pose. (The page moves
  every avatar so that each pose can be seen; the app follows this rule.) Nothing moves in a widget, in a
  notification, with Reduce Motion or in Low Power Mode; a Live Activity shows the still pose of the state.
- **Sizes:** 18 to 24 inside a line of text or a card's corner; 28 in the header pill and beside a line of progress;
  32 in the inbox; 36 in the growing header pill and a Mac row; 48 in a roster row; 52 in a Mac pin and on a sheet;
  72 pinned; 88 to 96 as the head of a page; 184 while making a bot.
- **VoiceOver:** the avatar itself is hidden. The state is a word in the label of the row or the header: "Mara, needs
  you: Pay 18.40 EUR?", "Scout, working: Comparing four heat pumps", "Sprout, asleep".
- A state is never shown by colour alone: the line beside the avatar says it, in `ink` semibold when the owner is
  needed.

## 8. Icons

SF Symbols, regular weight, in `ink`. 22 in a round header button on iPhone, 17 on the Mac, 21 in a tile, 15 to 17
beside text. The page draws its own strokes in their place; these are the names to use.

| For | Symbol | For | Symbol |
|---|---|---|---|
| Back | `chevron.left` | Forward in a row | `chevron.right` |
| More | `ellipsis` | Open a sentence pill | `chevron.down` |
| Add, attach | `plus` | Close | `xmark` |
| Search | `magnifyingglass` | You | `person` |
| Dictate, once it does | `mic` | Send | `arrow.up` |
| Stop | `stop.fill` | Play, pause | `play.fill`, `pause.fill` |
| Computer | `display` | Take over | `cursorarrow` |
| Keyboard | `keyboard` | Full screen | `arrow.up.left.and.arrow.down.right` |
| Sidebar | `sidebar.left` | Your Mac | `macmini` |
| Vault | `lock` | Login, may use | `key` |
| Card | `creditcard` | Paper, file | `doc.text` |
| Face ID, Touch ID | `faceid`, `touchid` | Copy | `doc.on.doc` |
| Needs you | `tray` | Routines | `repeat` |
| Ideas | `lightbulb` | Memory | `book` |
| Can do | `bolt` | Voice | `waveform` |
| Models | `cpu` | Settings | `slider.horizontal.3` |
| Connections | `link` | Health | `heart` |
| Calendar | `calendar` | Mail | `envelope` |
| Note, comparison | `note.text` | Earlier, used | `clock` |
| Web | `globe` | Open outside | `arrow.up.right` |
| Photo, camera | `photo`, `camera` | Attachment | `paperclip` |
| Pin, hide | `pin`, `eye.slash` | Edit, remove | `pencil`, `trash` |
| Scan the code | `qrcode.viewfinder` | Home | `house` |
| Offline | `wifi.slash` | Warning | `exclamationmark.triangle` |
| Done | `checkmark` | Make | `wand.and.stars` |
| Export | `shippingbox` | Update | `arrow.down.circle` |

**The app's mark** is not an SF Symbol: a rosette of eight lobes (on a 24 grid, a circle of radius 8.7 joined with
eight circles of radius 3.5 on a ring of radius 8.1, turned 22.5°) in `seal`, with a check of stroke 2 in `onSeal`.
It stands beside "Xinu Bot" on a signed sheet and beside "Needs you" on the card that points to one. A bot has no
symbols at all, so it has nothing to imitate it with.

**The app's icon** is a bot and not the mark: the egg in `tomato`, 11.6 times its box, turned 20° and cut by the lower
left corner of a white tile, its eyes at 1.5. In dark mode the system's own dark ground stands behind it, and the tinted
one is white on black. No violet and no rosette, so that the mark keeps its one meaning. The drawings are in `app-icon`.

## 9. Parts, iPhone

Every part that can be tapped has a target of at least 44 by 44, also where it is drawn smaller (a 36 pill, a 34
button inside the composer).

### Header

- 7 below the status bar, 16 from the sides, 8 between its parts.
- **Round button:** 44, glass, icon 22.
- **Name pill:** 44 high, padding 8 left and 16 right, avatar 28, name `message` medium, cut with "…" at the end. A tap
  opens the bot's page.
- **While the bot works** the pill grows to 52 high: avatar 36, name 15/19 medium, and under it one line 13/17 in
  `text2` that names the task ("Booking the table"). It grows and shrinks with `settle`.
- **Title pill** (a page that is not a chat): 44 high, padding 18, the title in `message` medium.
- The roster's header: "You" at the left, search and "new bot" at the right. No title.

### Composer

- 26 from the sides and from the bottom edge, 8 between plus and field.
- **Plus:** 44 round, glass. Opens camera, photos, files.
- **Field:** at least 44 high, radius 22, glass, text 18 from its left edge, placeholder "Ask <name>" in `text2`, one
  line with "…". It grows to six lines, then scrolls.
- **Button in the field:** 34 round. Empty: `mic` on `fill`. With text: `arrow.up` on `ink`. While the bot works: a
  square of 13 with radius 3.5 on `ink`, which stops the run; the field stays open for the next message.

### The talk

- Starts under the date, at the top. A short talk leaves the lower part of the screen empty.
- 12 from the sides. 8 between two things of one sender, 16 when the sender changes.
- **Date stamp:** `small`, `text2`, centred, 14 above and 12 below.
- **Bot bubble:** `bubble` ground, radius 19, padding 9 and 16, `message`, at most 85% of the width (334 of 393).
  Paragraphs 7 apart. A numbered list has its numbers in `text2` and hangs 24.
- **Owner bubble:** `ink` ground, `onInk` text, at most 71% (278), at the right.
- Bubbles have no tail, no name and no time. Bold is semibold. Links are underlined `ink`.
- **Reaction:** 26 high, at least 34 wide, radius 13, `raised` with the `card` shadow. It hangs on the bubble's lower
  edge, 18 below it and 14 from the side, outside the text; the bubble keeps 18 clear below.
- **Event line** (a routine ran, a file was saved): `small`, `text2`, centred, icon 15.
- **Line of progress:** the bot's avatar at 28 in `working`, then one line in `second`, `text2`, 16 below the last
  thing. It stands where the answer will appear and says the step ("Choosing 19:00 for four"). The header names the
  task, this line the step, a computer card the site. Each fact stands once.
- **Line under a message:** `small`, `text2`, 6 below the bubble, 16 in; one action in `ink` medium ("Undo"). Used
  when a message changed something: a thing learnt, a thing saved.
- **Card:** 85% wide, radius 22, `raised`, `card` shadow, padding 16. One black pill at most, at the lower right; a
  grey word left of it.
- **Pills:** 36 high, radius 18, `second` medium, padding 16; small 32; large 52 and full width with `note` medium.
  Main: `ink` with `onInk`. Pale: `fill` with `ink`. **Grey word:** `second` medium, `text2`; `danger` for "Stop".
- **A choice** (A, B, C): rows at least 44 high; a key of 26 with radius 7, `fillSoft` and a hairline, its letter in
  `tiny` `text2`; the option in `message`. Picked: the key is `ink` with the letter in `canvas`, its text medium, the
  others `text2`. On the Mac the keys A, B, C on the keyboard pick.
- **Link cards:** a row that scrolls sideways and runs to the screen's edge. Each 222 wide, radius 22: the page's own
  picture 118 high, then 12 to 14 padding, title `second` medium on one line, two lines of description in 14/19
  `text2`, and the site with its icon (18, radius 5) in `small`. 10 between cards. The drawings on the page stand in
  for the pictures that pages bring; the app shows the page's own.
- **Document:** 300 wide, `bubble` ground, radius 22: the first page on `paper`, 196 high, and under it a row with
  the file's tile (34 by 40, radius 8, its kind in letters), name and size.
- **Table:** in a card. `second` at 14/19, head in `small` `text2`, hairlines between rows, numbers tabular and at
  the right, the sum semibold. Six rows in the talk, then "All 14 rows".
- **Picture:** radius 19, at most 260 high. **Voice note:** a play button of 30 and bars 2.5 wide.
- **Steps:** rows 12 apart, a mark of 22: `checkmark` and `text2` when done; the avatar at 22 in `working` and `ink`
  medium now; an empty ring of 9 and `text2` to come.
- **The bot's computer:** a card with a tile, "<Name>'s computer" and the site; the live picture, 16 to 10, radius
  14; a pale pill "Open", 44 high and full width.
- **A saved secret** in the owner's bubble: a chip 24 high with radius 8, `onInk` at 17% (in dark `ink` at 12%), icon
  and "Visa ending 1111 · Saved". A tap opens a menu of two lines.
- **Menu:** 268 wide, radius 18, `raised`, `pop` shadow, rows with padding 9 and 12; a second line in `small`.

### A taught task

Both cards of a taught task are views of the kit (section 15): the run is a list with states, the result a table.
What follows says how those two look.

- **Places being checked:** one card. Head: the task's name semibold, what was asked in `small`, and a small pale
  quiet action "Open" for the computer. Then a bar of the bot's colour for how many places are done and one row for
  each place, at least 44 high: a mark of 24 (done: a check on the bot's colour; looking: the bot's own face; next: a
  hollow dot; needs the owner: `person` on `ink`; not checked: the warning sign in `danger`), the place in `message` medium, and its state in words in `small`:
  "Done · 14 fares", "Looking", "Next", and "Needs you: sign in" in `ink` semibold with a small black pill.
  A row says "with your code" only when the page itself confirmed the code. When it did not, the row ends as
  "Code not accepted" and, if a price without the code was read, says so: "Code not accepted · 3 cars at the open
  price". A place that could not be read at all ends as "Not checked" with the reason in a few words.
- **The result** is a message: the pick in one semibold sentence, then the reason. Under it a card of **comparison
  rows**. The card's head names the task it ran and what was asked ("Trip search · Lisbon, 12 to 19 March"), so that it
  still says what it is when it is opened later. The rows are grouped under a `small` `text2` label: at the left the
  option in `second` medium (with the tag "Pick": 20 high, radius 10, `ink`, `tiny`) and under it source and time seen
  in `small`; at the right the total in `second` semibold, tabular, and under it what comes on top ("+ 96 EUR fees"). A
  hairline between rows. Below the rows one `small` line for what could not be checked or where a code was not accepted,
  and "All 14 rows". A price that was read without the code never carries the code's name. Codes are shown as two dots
  and two digits.
- **What a bot can do:** a page with the bot's pill in the header and the title "What <name> can do". Two groups that
  are never mixed: "You taught it" (a task: the owner's own words, run when he asks) and "It picked up" (a habit the bot
  worked out, which the owner can correct or forget as in Memory). A row is a small picture, the name semibold, how
  often it was used in `small` at the right, and one sentence in `second` `text2`. One black pill at the bottom: "Teach
  <name> something", which opens the chat.
- **One of them** reads as a note: title, one line of where it came from, then the task in `note` with numbered
  steps. A line added last stands on `bubble` with radius 14 and "Added today". Under "Earlier" the versions, each
  with its time and what changed; a tap shows it with "Bring back". Under "Results" the last runs, each one line
  with what was asked and when; a tap opens that comparison again. The composer at the bottom says "Tell <name> what
  to change". There is no edit mode and no "Save".

### Lists and pages

- A page starts 120 below the top (112 under a title pill). Title in `title`, 20 in; a line under it in `second`
  `text2`.
- **Row:** at least 60 high, padding 10 and 20, 14 after the picture; title `message` medium on one line, a line in
  `second` `text2`, the end in `second` `text2`. No line between rows.
- **Group label:** `second` semibold, 18 above; a note at its right in `small`.
- **Search:** 44 high, radius 22, `fillSoft`.
- **Roster row:** at least 68 high, avatar 48, name `message` medium, time `small` at the right, one line in
  `second`: `text2`; `ink` when unread; `ink` semibold when the owner is needed. A swipe to the left shows two round
  `fill` buttons, pin and hide.
- **Pinned bots:** three across, avatar 72, name 13/17 medium, one line 12/15 on one line.
- **"3 need you":** an `ink` pill, 52 high, centred, 26 from the bottom, with up to three avatars of 32 that overlap
  by 10. The canvas fades in behind it over 132. It is not shown when nothing waits. The number is the number of
  things in "Needs you", and the same on every screen.
- **Needs you:** one block for each thing: avatar 32, name medium, time left in `small`; the question in `lead`
  semibold; one line; its actions at the right. A hairline between blocks. A swipe to the left answers "Not now" and
  leaves one grey line with "Undo". Where putting the card away would end something, there is no swipe, only the button
  that says so.
- **Cards of a page** (a bot's page, "You"): two across, 10 apart, 16 from the sides; radius 22, `raised`, `card`
  shadow, at least 108 high, padding 14 and 16; an icon of 22 at the top left and a state mark at the top right;
  the title `message` semibold 14 under the icon, at the same height in every card; a line of 14/18 `text2` on two
  lines.
- **A sentence with pills:** `lead` medium with lines 44 to 46 apart; the parts that can be changed are pills 34
  high, radius 17, `fill`, 17 medium, with `chevron.down` at 16. A bot's pill carries its avatar at 24.
- **Three pills** (Always, Ask me, Never): 44 high, equal widths, 8 apart; the picked one `ink`.
- **Voice samples:** a play button of 32 (`ink` when picked), the name `second` semibold, the sample in `second`
  `text2`, a check at the right.
- **Suggestion:** 38 high, radius 19, `fill`, `second`.
- **Shape and colour:** shape cells of 64 with radius 20 (`fill` when picked) and the avatar at 44; colour dots of 36,
  the picked one with a ring of 2 in `ink` at a distance of 3.
- **Banner** (offline, reconnecting): centred under the header, 36 high, radius 18, glass, 14 medium.
- **A vault item's face:** 44 (32 on the Mac), drawn by the app. A login: the site's first letter, white semibold 20,
  on the site's colour, darkened until white has 4.5 to 1. A card: a small card with a chip. A paper: a cover. A
  code: a keypad. The item's page shows a card at 236 by 149 with radius 16, its name, the last four digits and the
  date.

### Sheets

- The system's sheet, with its grabber (36 by 5) and the `scrim` behind it. Radius 38 at the top. Padding 20, and 34
  at the bottom so that the home bar lies inside the sheet. A sheet as high as its content; a long one scrolls and
  its buttons stay at the bottom.
- Signed sheets: section 11.

### Outside the app

- **Notification:** by default a generic line, with no bot's name, avatar or words. With previews switched on for this
  device: the avatar at 38 in the still pose of the state, the bot's name, and one line that says what waits.
- **Live Activity:** the avatar at 44, the task, the step, and a bar 4 high. In the Dynamic Island the avatar and the
  step. On a locked phone without previews it shows the generic line, with no name and no words.
- **Widget:** small only: the bots that need the owner, or "Nothing needs you" with the first pinned bot. Names and
  the kind of thing that waits, never content. Radius as the system gives it.
- **A kept view on the Home Screen** (section 15) is a second kind of widget, small or medium, and only for a view
  the owner put there himself. It shows its title and the bot's avatar. Its lead appears only with previews
  switched on for this device, and never while the phone is locked. Today as a widget shows counts and no words. No
  widget of a view shows a draft or an approval.

### Largest text and long names

- A name is one line and is cut at the end; the bot's page and VoiceOver have the whole of it. In the header the pill
  takes the width between the buttons.
- From the first accessibility size on: a roster row puts the time under the name and lets the line wrap to two; the
  pinned grid becomes two across, then rows; cards of a page become one across; the buttons of a card stack, the
  main one on top; bubbles take the full width; the header pill and the round buttons are 56 high and the field 64.
- A sheet scrolls and keeps its main pill in view. From the first accessibility size on its buttons come after the
  words and scroll with them, so that they never cover a word.
- Avatars grow with the text up to 1.5 times and no further.

## 10. Screens and windows

### iPhone

- **Home is the roster.** No tab bar. "You" (top left) opens a sheet of cards: Needs you, Without asking, Vault,
  Routines, Ideas, Models, Connections, Your Mac, This phone.
- **Where the rest lives:** people and voices in "Memory" (a bot's page, or "…" in the chat); standing rules and what
  bots may do in a bot's page under "May use", and for items in "Vault"; tasks and automations in "Routines"; trackers
  on the bot that keeps them and in search; the log of what was done, and health, in "Your Mac"; usage in "Models". A
  bot's space is said on its page and is a filter in search.
- **Chat:** back, the name pill, "…". "…" holds: What it can do, Memory, Routines, Model, Search in this chat, Mute.
- **A bot's page** (tap on the name): the avatar at 96, the name, one sentence of what it does, six cards: Memory,
  Routines, Can do, Voice, Computer, May use.
- **The computer, full screen:** black, the header in dark glass, the live picture, the steps under it, "Take over"
  and "Stop". Taken over: the picture is enlarged and follows the finger, the bot waits, "Hand back".
- **Welcome and pairing:** three screens, two taps: the name, the camera on the code, the same number on both
  devices.
- **Making a bot:** shape and colour with the avatar at 184, then name and job in one sentence.
- **Models:** three sentences with pills, then what the month has cost for each bot as a bar.
- **Your Mac:** the avatar of the first bot as the head, "Everything works" or what does not, then how the phone
  reaches the Mac as three choices in words: Automatic, Our relay only, iroh's free relay only.
- **Empty, offline, error:** an avatar, a title, one line and at most one pill. Never an icon in a grey circle.

### Mac

- One window, at least 900 by 600; drawn here at 1280 by 800.
- **Sidebar, 280 wide,** on `side`. Top row 52 high: search and new bot (round, 30, icon 17). The pinned bots, three
  across: avatar 52, name 11.5 medium in `text2`; the open one on `fill` with its name in `ink`; one that waits for
  the owner has a dot of 6 before its name and the name in `ink` semibold. Then a row for each bot: at least 52 high,
  radius 12, avatar 36, name 14 medium, time 11, one line 13. At the foot: the `ink` pill "3 need you" (32 high) and
  three icons for Vault, Routines and Settings, each with its name on hover (`.help`).
- **Chat:** a column of at most 760, centred, with at least 24 at the sides; the composer in the same column, 16
  from the bottom. The header floats: sidebar button, the name pill (30 high, avatar 20, the task beside the name
  while working), and at the right the computer button and "…". The computer button takes the bot's colour while
  the computer is in use.
- Bubbles 15/22 with padding 8 and 14; 3 between things of one sender and 14 on a change; cards 460 wide; link cards
  232 with a picture of 88 and no description; pills 32 high, large 44; the field 36 high with a button of 28.
- **A panel beside the chat,** on `side`, radius 16, 8 from the window's edge: 452 wide for the bot's computer (the
  live picture, the steps, "Take over", "Stop"), 600 for a comparison (the pick, then every row as a table with
  Price, Fees, Total and Seen). One panel at a time. Full screen for taking over is black as on iPhone.
- **No column of threads** and one count, not one for each bot. A bot's other talks open from its name and from
  search. A bot that waits shows it by its dot and bold name.
- **List and item** (Vault, What a bot can do): a list of 372 and the item on a `side` panel with padding 34 and 40.
- **The signed sheet:** 560 wide, radius 28, `raised`, `pop` shadow, 16 above the window's lower edge in the chat's
  column, with the `scrim` over the whole window. It never covers the message it belongs to.
- Pointer targets at least 24 by 24. Hover puts `fillSoft` under a row. The system's focus ring. Escape puts the
  signed sheet away without an answer, as a swipe does on the phone: "Not now" answers the question, and a key pressed
  by mistake answers nothing. Return does not sign.
- **Text size:** macOS gives apps no text size, so "View" has "Bigger" (Command +), "Smaller" (Command -) and "Usual
  Size" (Command 0), in eight steps from 0.9 to 2, kept on each Mac. Letters, rows, cards, tables and panels grow by
  that one factor, and the window then lays itself out as a smaller one does.
- **Too narrow for two:** large letters in a small window leave room for one thing. The panel then lies over the talk
  until it is closed, a list shows its picked item in its own place with "Back", and the sums of a comparison stand
  under each other. Nothing is ever cut off at the edge of the window.

## 11. Signed decisions

These rules keep what a bot sends apart from what the app asks. They come before every other rule here.

1. **The card in the chat only points.** It has the app's mark and "Needs you" in `seal`, the question, the place,
   what it is about, and a black pill that names the act. Its pill opens the sheet; it signs nothing.
2. **The sheet is the system's,** drawn by the app's own code from the signed request, in a view that shows no
   Markdown and nothing a bot wrote except as plain, marked text ("Asked by Mara, for 'Order the usual.'").
3. **Its place is its own:** it rises where the composer was. No card, message or picture can be drawn over the
   composer or the home bar.
4. **Its head is its own:** the app's mark and "Xinu Bot" in `seal`, and the time left. `seal` and the mark appear
   nowhere else in the app, and no avatar colour is near it.
5. **The question names the act** ("Pay 18.40 EUR?"), and under it **the place** in `lead` semibold: the domain
   without "https://". Then what, with what, and who asked.
   For a purchase the signed target carries the sum as `total` ("18.40 EUR": one number, a space, the currency) and
   the card as `card`. The checkout (L83) gives both, read by code from the shop's last page, never by the bot. Without
   a plain sum the question is "Pay at this shop?" and the pill "Pay once".
6. **One black pill** with the Face ID or Touch ID glyph, and on it the act: "Pay 18.40 EUR", "Sign in once", "Send
   mail". Under it "Not now" as a grey word. Nothing is signed without the system's own Face ID or Touch ID prompt.
7. **"Always" is a line, then a step.** The line says what it would cover: "Always at shop.example, up to 100 EUR". It
   opens a second step of the same sheet. The step repeats the act (this purchase, its sum and its card) and then says
   exactly who, what, where and up to how much, with its own pill ("Allow, and pay 18.40 EUR") and "Change the limits"
   as a line of its own. One Face ID signs both, and every word that is signed is on screen before it. "Always" is never
   offered for a look-alike, for a new recipient or where the rules give no standing permission.
8. **A look-alike site** gets a warning in place of the sheet, with no way to sign: a warning sign and "Xinu Bot
   stopped this" in `danger`, "This is not <name>", both addresses in `address` one above the other with the differing
   letter marked, one line of what happened, and the black pill "Do not go on". Under it one grey line, "Go on, the
   site is right": it shows the whole address and leads back to the ordinary sheet, for this once. That is logged, and the sheet
   offers no "Always".
9. **Mail:** every recipient, the subject, the whole text and each attachment are on the sheet before the pill.
   **What stands open and what is folded.** Open are the title, two or three sentences on what becomes possible, every
   risk that comes with it, and how to take it back. The exact text that is signed stands letter by letter under
   "Technical details", with digests, numbers of runs and whole paths. Where the text has no such sentences, as with a
   change of a rule file, it stays open. The sheet for full access fits one and a half phone screens before anything is
   unfolded.
10. A request that ran out says so in "Needs you" and offers "Ask again". It never signs late.
11. **One act needs no sheet:** the owner's own "Unlock" on a lock's own sheet in Rooms (section 16). He has just
    named the thing and the act himself, so that pill asks for Face ID or Touch ID at once. No bot and no text from
    outside can open that sheet or press that pill.
12. **An open app signs what its owner has just ordered.** The owner opened the app with their face or finger, and ordered
    this very act in their own words. Then the app in front signs it once, with that look and without a sheet (R-703, R-708).
    The card shows what became of it. If the recipients changed, a copy may have gone already, an address looks like
    another, the app is closed or behind, or the signature fails, the card stays with its pill and the sheet comes as always.
    An app that was opened with the PIN signs nothing by itself.

## 12. Words

- Short and plain. A button says what it does: "Pay 18.40 EUR", never "Confirm" or "OK".
- A screen does not explain itself. If a line of grey text explains a control, change the control.
- No word of the plan or the code on a screen: no "run", "grant", "origin", "skill", "token", "gateway".
- A bot speaks in the first person in its bubbles. The app speaks without "I" and without "we".
- A share has no space before its sign: "60%". One formatter (`Percent`) writes them all.
- On the phone a Mac is "your Mac", never "this Mac": a sentence that both apps show says "your Mac" too.
- Sums with their currency after the number. Times as the system's region writes them.
- A state is always also a word, for VoiceOver and for print: "Done", "Looking", "Needs you".
- One word for one thing, on the phone and on the Mac. A button is named after what it really does:

| Word | Means | Not for |
|---|---|---|
| Not now | Later. What was asked is not done, nothing that counts changes, and it can be asked or begun again | Anything that ends something, a page that the owner opened himself |
| Cancel | Leaves a page that the owner opened. Nothing is done | An answer to a question of a bot |
| Back | One step back on the same sheet; the question still waits | Leaving |
| Decline | Refuses a suggestion; it is not made | Something that counts already |
| Do not offer again | What was found is never suggested again, such as a device of a neighbour | An ordinary suggestion |
| Do not go on | Leaves an act that Xinu Bot stopped, such as one at a look-alike address | An ordinary question |
| End it | A permission that rests is over; only a new one brings it back | Work that is under way |
| End the job, Stop | Work ends or halts; what is done stays done | Permissions |
| Take back | A permission of a bot | Accounts, devices |
| Remove | An account, a sign-in, a connected service, a device | Permissions, what bots know |
| Delete for good | What was read or remembered; nothing brings it back | What can be connected or signed again |
| Try again | The same step once more, after it failed | A step that would do something else |

- The title and the buttons speak of the same thing: a title that asks "Let it go on?" has the buttons "Let it go on" and
  "End it".
- Red is for what one tap cannot bring back: deleted, stopped, removed. A refusal is not red, and neither is
  what the owner can simply allow or turn on again.
- What a device or a service has not confirmed yet is said as under way: "Removing…", then "Removed".
- Words for programmers (exact names, kinds of values, digests) stand under "Technical details". Never there: a line that says
  what a bot may do, to what, how often or at what cost.

## 13. Access

- **Text size:** every text is a text style; every layout in section 9 has its form for the largest sizes.
  The Mac has a size of its own (section 10).
- **VoiceOver:** a row is one element with name, state, line and time. The header pill is a button "Mara, open its
  page". A card reads its question first and its actions as actions. The signed sheet starts with "Xinu Bot asks:"
  and reads the act, the place and the facts before the pill. A comparison row reads option, total, what comes on
  top, source and time, and "picked" where it is the pick.
- **Reduce Motion, Reduce Transparency, Increase Contrast:** sections 5, 6 and 7.
- **Targets:** 44 by 44 for a finger, 24 by 24 for a pointer. This holds for every word and every pill that
  acts, whatever its drawn size: "Undo", "Do not offer again", "Make it", "Check again", a pill inside a sentence. Two
  that stand side by side are at least 12 apart, and 20 where one of them is a plain word. A sentence with pills
  has its lines 46 apart and its pills 34 high, so the areas of two lines never meet. A row of actions is at
  least 44 high.
- **Contrast:** 4.5 to 1 for all text, 3 to 1 for icons and the outline of a control.
- **Colour:** never the only sign. The bot's colour never carries meaning.

## 14. Do and don't

| Do | Don't |
|---|---|
| Let the avatar and one line say what a bot does | Typing dots, spinners, progress rings, status badges |
| One black pill, grey words for the rest | Two filled buttons side by side; a coloured button |
| In a view of the kit: a quiet action in ink with its sign | A grey word under a card that reads as a caption |
| Let the kit count, sum and cut, and say what a cut leaves out | A number typed by a bot beside the rows it was counted from |
| Say a setting as a sentence with pills, or ask in chat | Grey capital labels over rows of switches |
| Put a state into words on a card | A grid of icons in grey circles |
| Give a thing a face: an avatar, a drawn card, a letter tile, the page's own picture | A grey tile with a generic icon as the picture of an item |
| Start a talk at the top, under the date | Hang a short talk above the composer |
| Keep 8 inside a turn and 16 between turns | Cards that touch bubbles |
| Float controls on glass over the content | A bar with a line; a tab bar; a title in the middle |
| Show the app's mark only beside a signed decision | The mark or its colour as decoration |
| Name the act and the place on a signed sheet | "Allow", "Approve", "Continue" |
| Cut a long name at the end and keep the whole of it one tap away | Shrink text to make it fit |

## 15. Screens made by bots: the kit

A bot never draws. It sends a **view**: typed data that names blocks and fills them. The apps draw the view, so
every result looks like the rest of this file. A bot can say what is there, what leads and what a tap asks for. It
cannot say a size, a colour, a font, a distance or a place on the screen, and the schema has no field for any of them.

### Where a view stands

| Place | What it is | Width |
|---|---|---|
| Card | In the talk, in the card frame of section 9: head with the title semibold and one `small` `text2` word at the right (a time or a count) | 334 |
| Page | Its own screen. The header pill carries the bot's face and the view's title; `pin` and `ellipsis` at the right; the composer says "Tell <name> what to change" | 353 inside 20 |
| Mac page | Two columns, 520 and the rest, 48 apart; the lead and the largest block left, lists and controls right | 1280 window |
| Panel | Beside the talk on the Mac, where the bot's computer also stands | 600 |
| Window | A kept view alone, without the sidebar and the talk | from 480 |
| Widget | Only for a view the owner put on the Home Screen himself. With previews on for this device: small, the title and the lead; medium, the lead and the first list, three rows. With previews off, and always while the phone is locked: the bot's avatar at 60 and the title, nothing else | system |

The bot sends one view. The kit makes every place from it: a card takes the lead and at most three more blocks, and
a list or table in a card shows three rows of each group and then says what it leaves out.

### Twelve blocks

| Block | The bot sends | Drawn as |
|---|---|---|
| `text` | Up to 600 characters, plain or with bold | `second` in `text2`, bold in `ink` |
| `stat` | A label, a value, a unit, a change, a note; a goal makes it a meter; `until` makes it a countdown | Label `small`, value `heading`; as the lead `hero`, as a single count `digits`. Meter: a bar 6 high or a ring; the change with a small triangle in `good` or `danger` |
| `chart` | Kind (line, area, bars), up to 5 series of numbers with their dates or names, a goal, which points stand out | Axis, steps, labels and their places are worked out by the kit. Grid in `hairline`, labels `tiny` in `text2` at the right and below. The first series in the bot's colour, a comparison in `faint`. A finger reads one point in a small raised label. Under the chart a key whenever two tones are in it |
| `list` | Rows: a lead (tick, number, state, time, emoji, letters, picture, avatar), a title, a detail, an end (value, tag, small chart, one small pill) | Rows 52 high, 44 in a card; title `message` medium, detail `small`. Ticked rows turn `text2` |
| `table` | Columns with a kind (text, number, money, time), rows, groups, the row that is the pick, the column that is the total | Mac: a table, numbers tabular and right, the total semibold. Phone: each row as a list row with the total at the right and the other cells in the detail |
| `timeline` | Events with a time, a title, a detail, a state, an action; legs between them | A rail. Done: a check on the bot's colour and the rail in that colour. Now: the bot's own face at 22. Next: a hollow dot. A leg is a dotted rail with one `small` line |
| `calendar` | Kind (week, month, day) and events or values by day | Week: seven or more columns, the chosen day on an `ink` disc, one dot under a day that has rows. Month: cells of 38 whose tint (16, 30, 44, 58% of the bot's colour) is the value. Day: hour lines and blocks; one block may lead, tinted; a line for now |
| `board` | Lanes with a letter or a name, tokens in them | Lanes divided by hairlines; tokens are raised pills that can be dragged. A token in flight is lifted and turned 3°; its old place stays as a dashed outline |
| `media` | Pictures of the owner's or made by a step; kind (one, row, before and after, clip) | Radius 19. A caption on a dark pill in the corner. Before and after: one frame, a white line with a round handle |
| `map` | Stops with names and states, the order they are visited in | The system's map with a route in the bot's colour and a white casing, named pins, a halo on the one that is now. Never a map drawn by the bot |
| `tree` | Nodes and who follows whom; kind (cup, family, chain) | Boxes of radius 12 joined by rounded lines; the path that is decided in the bot's colour; one box may lead |
| `drawing` | Shapes from a closed set: room, wall, door, table, seat, plate, label, each with a place on a grid of 100 | Strokes in `ink` at 1.5, fills only from the bot's tints and `fill`. Every seat or part that can be touched is at least 44. Labels in `small`, never smaller |

### Seven controls

| Control | What it is | Drawn as |
|---|---|---|
| `choice` | One or several of a few: chips, a segment, lettered answers, a quiz that knows its answer | Chips 36 high with an outline, chosen ones on `fill` with a check. A kept wish shows a check, a broken one a cross on `dangerSoft` |
| `slider` | A value on a scale, with words for where it stands | Track 4 high in `ink` up to a white thumb of 24; label left, the value in words right |
| `stepper` | A small whole number | Minus, number, plus; each side 40 |
| `picker` | One of many, or a date | An inline pill in a sentence (section 9) opening the system's menu |
| `field` | One line or a few of text | The field of section 9. Never masked; a label that asks for a password, a code or a card number is refused |
| `button` | An act | See "Actions" below |
| `timer` | A countdown the device runs | A ring of 52 in the bot's colour with pause inside, the time in `title`, what it is for in `small`. It rings as a notice of the system |

### Four layouts

`section` (a heading in `second` semibold with one count or one quiet action at its right), `columns` (two or three
stats side by side; on the Mac two columns of blocks), `tabs` (the words of section 9, one in `ink`) and `strip`
(a row that scrolls sideways and shows the edge of the next item).

### Composition, kept by code

- **One lead.** A view has exactly one lead: the first stat, picture, map or drawing. If the bot marks none the kit
  picks the first block that can lead; if it marks two the first wins.
- **One colour.** The bot's own, from its look. On it stands white where that reads at 3 to 1, else `ink`; text never
  stands on the full colour except in a mark of 24 or less. Tints are mixed by the kit. `good` and `danger` appear
  only as the sign of a change and as a warning. `seal` never appears.
- **Rhythm.** 16 between blocks on a card, 20 on a page, 22 on the Mac; 6 between a heading and its block.
- **Limits.** 40 blocks and 256 KB a view; 8 controls a view and 2 on a card; 200 rows a list, 12 columns a table (a
  place shows as many as fit and names the rest), 60 events, 8 lanes and 60 tokens, 25 stops, 64 nodes, 200 shapes, 12
  pictures, 400 points a series (more are thinned by the kit). What is over a limit is cut, and the cut is said.
- **Text.** Every text has a role of section 3. A title is one line and is cut at the end; a warning, a sentence
  that explains an emphasis and a "not checked" line always wrap and are never cut. The value an emphasis
  stands on is never cut either: a meter, a second detail or a column gives way first.

### What the code works out, never the bot

A model that fills a view contradicts itself the way a tired person does. So everything that can be counted is
counted from the rows of the view, and the bot can only name the rule:

| The bot says | The kit shows |
|---|---|
| "count of rows that are due" | "Due today 2", the same number wherever it stands |
| "sum of this column", "share of the sum" | The total, the bar and "26% of it" |
| "booked hours", "free from" | Worked out from the day's blocks |
| A date range | The nights, the days of a strip and "day 1 of 8" from the two dates |
| Nothing | The dot under a day that has rows; "2 of 5 done" and its bar; "14 rows" |

Five more checks run before a view is shown:

1. **A cut says what it leaves out:** "2 more: the dentist at 15:30, the print at 18:00", "6 more: one on points,
   five fares to 421 EUR". The line is `small` medium in `ink` with `chevron.right`.
2. **An emphasis has its key.** Bars at full colour, a tinted block, a tag: each needs a key under the chart or a
   sentence in the view that says what it means, or the emphasis is dropped.
3. **A warning is never cut.**
4. **A form that would write a row that exists says so:** its heading becomes "Today's entry", its pill "Save the
   change", and "Add another" starts an empty one.
5. **One source.** The same thing in two views (a time, a price, a name) comes from the same row; a view may not
   carry its own copy.

A view that fails is mended by the kit where the answer is certain (a count, a cut, a second lead). Where it is not,
the bot gets one chance to repair it. After that the part is left out and the view says so (below), or the answer
falls back to plain text. The rules in full are `docs/plan/08-rulings.md`, R-400 to R-429.

### Actions

- **The black pill:** at most one in a view, for the one thing that changes something of the owner's ("Save the
  change", "Ask Nordwind for a date"). Many views have none. A bot cannot label a pill with a signed act ("Pay",
  "Approve", "Allow", "Confirm", "Sign in", "Send to"); "Sign in" on a run card is the app's own action and its
  words are written by code.
- **The soft pill** (`fill`): opening and looking ("Open", "The whole day", "Find one").
- **A quiet action** is `second` medium in `ink` with a sign, never a grey word: a small symbol before it where the
  act has one (`pin` Keep, `arrow.uturn.backward` Undo, Put back, Bring back, Reset; `plus` Add; `repeat` Shuffle,
  Try now, Search again; `doc.on.doc` Copy; `display` Open the computer) and `chevron.right` after it where it leads
  somewhere (Tomorrow, Costs, Sources). "Stop" is the one word in `danger`. In a card's foot the quiet action
  stands left and the pill right. Its target is 44 high.

A tap can do four things and no fifth: change the view's own state (sort, filter, a slider, a tab, a quiz answer;
no model, works offline); record a fact of the owner's (a tick, a tracker row; written at once with "Undo", kept
in the outbox when offline and marked "Waiting to send"); start a step that the view declared; or ask the bot.
Anything that leaves the house or needs a decision is asked by the app on the sheet of section 11, never inside
the view.

### States

| State | Look |
|---|---|
| Waiting | The frame at its final size at once. Bars of `fill` where text will be, one block where the chart will be, and the bot's avatar at 24, working, with one `small` line ("Reading today's prices"). No spinner |
| Old | The head says "as of 9:12". One `small` line with `wifi.slash`: how old, why, and "Try now" ("29 minutes old. Can't reach your Mac."). The age is made by the kit from the time the head shows. Numbers stay in `ink` |
| Nothing yet | The bot's avatar at 44, "Nothing here yet" semibold, one `small` line that says how to start, one soft pill |
| A part is wrong | The part is left out. In its place a note on `fillSoft`, radius 14, with the warning sign: what is missing, in the owner's words, and that the bot is checking it ("The split by shop didn't add up. Ledger is checking it."). Never the validator's text or a figure of the fault |
| Offline act | The row stays as the owner left it, with `wifi.slash` and "Waiting to send" |

### Sizes and largest text

Card, page, Mac, panel and widget are made by the kit from the same view. From the first accessibility size on a
view is one column: stats stack, a week strip gives way to the date in words, a table is always rows, a chart keeps
its height and drops every second label, a tick is 40. Nothing is cut that is not a title.

### Access

A chart reads as one element with a summary the kit writes ("Line chart. Your five, from 10,000 on 1 December to
10,412 today. The market, 10,180.") and its points as an audio graph. A meter reads its value and its goal. A
timeline reads state before title ("Done. 7:10. Larkwing LW 482 to Lisbon"). A token and a seat have the actions
"Move up", "Move down", "Swap with". A drawing reads its parts in the order of the list beside it. Colour never
carries a meaning alone: every tint has a number, a mark or a key.

### Keeping

"Keep" in a card's foot pins the view to the bot. The menu behind `ellipsis` on a page: Pin to <name>, Put on Home,
Add a widget, Share with a bot, Simpler, Earlier versions, Remove (`danger`). On Home kept views stand as a strip
of tiles 150 by 132 between the pinned bots and the rows: the bot's avatar at 22 and the title in `small` semibold,
then the lead in `heading` and one `small` line. "Earlier versions" is a sheet with one row a version and "Bring
back"; it says that entries are the same in every version.

### The free page

For the rare idea that is not made of blocks, a bot may write a page of its own. The app shows it in a frame that
the page cannot touch:

- Above it one line in `small` with `wand.and.stars`: "**A free page made by <name>.** It cannot reach the
  internet, your files or your vault."
- The page itself in a panel of radius 22 on `fillSoft` with a hairline: one canvas that the bot's script draws on. It gets
  the colours, sizes and corners of this file as values. It does not get the black pill, the app's mark, `seal`, a bot's
  avatar or the look of a sheet. A text field it asks for is the app's own field, in a row below the panel with its
  label; a link it asks for is the app's sheet with the whole address.
- When the app has stopped it: the last picture, dimmed, and in the middle one line in `body`, "This page was stopped because
  it did not answer.", with "Start again" as a soft pill below.
- A free page is always a whole page: never in a card, a widget, a notice or on the lock screen.
- When it asks for an act, the sheet of section 11 rises over it; a dimmed picture stands in the page's place, and
  the sheet says "from its page". While the owner types into it, a bar above the keys says "Typing into a page made by <name>"
  with the bot's avatar at 22.

## 16. The house

The owner's devices at home. The screen is called **Rooms**. It is drawn by the app from one answer of the server,
it is the same on iPhone and Mac, and a bot draws none of it. How it works is section 29 of the rulings (R-460 to
R-489); the words for every fault are R-488.

### Where it stands

| Place | What it is |
|---|---|
| Home, iPhone | A strip between the pinned bots and the rows, as soon as one device exists: a card of radius 22 with "Rooms" semibold and one `small` line at the right ("5 on · door locked"), then four discs of 44 with their names in 11.5 medium and a fifth with `chevron.right` and "All rooms". The four are the things he switched most in 14 days. A tap on a disc switches; a tap on the card's head opens Rooms |
| Rooms, iPhone | Its own screen. The header pill says "Rooms"; `plus` and `ellipsis` at the right. One sentence in `heading` that says what is so and names a thing in trouble ("5 things are on. The front door is locked. Desk lamp does not answer."). It starts 128 from the top of the screen, clear of the top bar; the fade under the top bar is drawn only while the page is scrolled. Then the three words Rooms, Routines and History as tabs, then each room: its name in 15 semibold, the count that is on at the right in `small` `text2`, and its tiles two across, 8 apart. At the end one `small` line: "13 things in 6 rooms". Where the page goes on, the next room shows half behind the composer. The composer says "Tell <name> what to do at home", where the name is the bot that keeps the house |
| Rooms, Mac | A fourth mark at the foot of the sidebar, `square.split.2x2`, before Vault, on `fill` while open. The page has padding 40, the sentence in 24, and tiles four across, 10 apart. Rooms that fit share a line: a room takes as many columns as it has tiles. Command R opens it, and "Add a Device…" in the menu File opens it with the page for a new device |
| Scenes | Under the sentence, one small pale pill for each scene, 12 apart. A tap sets it, and one line below says what came of it: "Evening is set.", or by name what did not do it. "Rooms and scenes" in `ellipsis` opens a sheet with every scene, group and room. A row opens in its place: what is in it as pills that a tap takes out, "Add a thing", its name, and for a room its place. A change goes out at once. "Save how it is now" makes a scene of the lights, plugs and blinds as they are. |
| Outside the app | A widget with four tiles, or eight on the medium one, of what is used most: the icon in its disc, the name, and "On", "Off" or "No answer". A tap switches; a tap beside a tile opens Rooms. A door, a lock and an alarm say "Look in Rooms". The time stands below when the house was read more than 15 minutes ago, and what went wrong with the last tap stands there for a short while. Controls: a light or plug as a switch, a lock that only locks, a scene as a button. |
| In the talk | A card `house`: what was done in semibold, the tiles it touched on `fillSoft` with radius 18, one `text2` sentence for what was left out and why, and "Undo" with `arrow.uturn.backward` |

### The tile

At least 76 high, radius 22, on `raised` with the `card` shadow, padding 10 and 12. A disc of 40 with the icon of its
kind at 21, then the name in 15 medium (14 on the Mac) and one line of state in 13 `text2`. The name stands on one
line where it fits and on two where it does not; it is never cut. A tile has five looks and no others:

| Look | Drawn as |
|---|---|
| On | The disc is `ink`, the icon `onInk`. The state says "On" and the level ("On · 62%") |
| Off, closed, locked | The disc is `fillSoft`, the icon `ink`. The state is one word |
| Waiting | The new value at once, with a ring of 1.5 in `faint`, 2.5 from the disc, until the device confirms. After 3 seconds without an answer the tile goes back and says "Did not answer". A lock says "Unlocking" with the ring for at most 10 seconds and then takes the look "Not known" |
| Not answering | Only the icon fades, to 40%. The name stays `ink` and the state `text2`, at least 4.5 to 1 in light and dark, with `wifi.slash` before it and since when: "No answer since 14:02". The sentence at the top names the thing: "Desk lamp does not answer." With the server away from home the state is "Out of reach" and the reason stands once, above the rooms. The last value is not shown as if it were true |
| Not known | A lock, a garage door or an alarm that did not report after a signed act: `exclamationmark.triangle` in `danger` on the `fillSoft` disc and "Not known since 19:10". No padlock and no ring. The sentence says "The lock did not confirm. Check the door." and under it stands the soft pill "Check again", which asks the lock once |

- A lamp that has a colour shows it as a dot of 8 with a hairline before its state. It is the only colour on the
  page and it is never a ground, a ring or an icon.
- A tap sets. A hold (a long click on the Mac) opens the thing. A lock, a garage door and an alarm never move on a
  tap alone: the tap opens the thing's own sheet (below).
- A thing he marked "leave alone" says so in its state ("On · leave alone") and is left out of "everything".
- No switch, no slider and no percentage bar on a tile. No badge, no battery sign, no maker's name or mark.

### A thing, held

A sheet as high as its content (section 9). The name in `title`, the room under it in `text2`.

- **Level:** one bar 128 wide and 264 high, radius 38, on `fill`; the part that is on in `ink` with the number in 22
  semibold `onInk` at its foot. The finger moves it from anywhere on the bar. No knob and no track.
- **Whites and colours:** one row of five whites and, for a lamp that has colours, one row of six, each a circle of
  40. The picked one has a ring of 2 in `ink`, 3 away. Never a wheel.
- **Temperature:** the number he sets in 64 semibold between `minus` and `plus` in circles of 52 on `fill`. What is
  measured stands beside the room ("Bedroom · 21.5° now"). What bots may do is a sentence with two pills: "Bots may
  set it between 16° and 25°".
- **A speaker:** the title that plays in 17 medium and who it is by under it in `text2`, then the bar for the volume,
  then "Pause" or "Play" in black with "Next" and "Radio" beside it on `fill`. Under "Plays together with" stands one
  small pill for each other room: a tap brings it in or lets it go, and one that plays along has `checkmark`. Last a
  sentence with one pill: "By itself, never louder than 50%". What a speaker cannot do is not drawn. Its tile says what plays and
  with whom ("“Blue Morning” · with Kitchen"). No picture of an album.
- **A lock:** a disc of 96 with the lock at 40, "Locked since 18:05, by hand at the door", the black pill "Unlock",
  and under "Bots and routines may unlock it" the three-way choice Always, Ask me, Never. It starts at "Ask me".
  "Unlock" asks for Face ID or Touch ID at once. No sheet of section 11 comes between and no table repeats what
  he has just done. While the system asks, the line under the disc reads "Unlock Front door" in 13 semibold,
  made by code, and the pill is `faint`. What is signed names the door and the act.
- Under every thing one `text2` line that says why it is as it is ("On since 18:42, by Evening") and the word
  "History" with `chevron.right`. No list of options: the rest is said in the talk.
- **Mac:** the same thing as a popover 232 wide, radius 24, `pop` shadow, under its tile; the bar 96 by 160. It stands
  under the tile that was touched, on the page and on a card in the talk alike. Escape or a click beside it closes
  it, and nothing else with it. For a lock the system's own Touch ID line names the door and the act: "Xinu Bot
  wants to unlock Front door".

### A lock, asked for in words

- **The owner asks to unlock the front door.** When a signature is needed, the card says “Unlock the front door?”
  with the room and how long the door has been locked. The black button says “Unlock” and asks for Face ID.
  “Not now” sits beside it. A fresh, clear order can be signed once even with Never. The card mentions that
  choice and leaves it in place. For heating beyond the limits the black button names the temperature, “Set 28°”.
- **The bot suggests it.** “Keep locked” stays black and “Unlock once” asks for Face ID. When a page or a mail
  may have prompted the suggestion, the card says so. Neither a suggestion nor a routine can override Never.

### Routines and History

- **A new routine** is a card in the talk: "New routine: <name>" with "not on yet" at the right, the rule as one
  sentence with pills (section 9) that code wrote from the rule itself, what it never touches in `small`, a
  hairline, how often it would have run last week, with the times (with less than a week of log, the days it
  looked at), and "Change" beside the black pill "Turn it on". No line about how or where it runs.
- **Routines:** a card of radius 22 for each: the name in 16 semibold and at the right a control, a pill 32 high
  on `fill` with "On" or "Off" and `chevron.down` (a tap turns the routine off or on; "Held" stands there as a
  plain word), the
  sentence in 15, and "Ran today at 18:42" or "Runs tonight at 23:00" in `small` with the time in `ink` medium. A
  habit that code has counted is offered once, at the foot, on `fillSoft`: one sentence, "Do not offer again" and the soft pill
  "Make it".
- **History:** groups by day. A row is the time in 15 `text2` with tabular figures, 42 wide, then what happened in
  15 medium and who or what did it in 13 `text2` ("You, on the iPhone", "By hand, at the door", "Evening ran"). No
  icons and no colour in a row. On the Mac, Routines and History stand side by side, 48 apart.

### Adding

- A device the server has not seen before is one card in the talk and never a notice: an icon tile of its kind, "A
  new plug is here. Add it?", what the device calls itself as a quotation in `text2`, "Do not offer again" and the black pill
  "Add".
- **A code** is read by the camera on a screen of its own: a finder of radius 30, four corners, "Point at the code"
  and the word "Type the eleven digits". On the Mac it is typed on a plain sheet. A code and a maker's key are
  never typed into the composer; the field for them is 52 high, radius 16, on `fillSoft`, in the mono face. No
  sheet of the Mac can be pulled down, so this one and "What is connected" have "Close", and Escape does the same.
- **A thing that lives in another home app** is shared from there with a code that app shows. The bot gives that
  app's own steps as a numbered list in one bubble, the last step in the words of the button, and under it the
  black pill "Scan the code" ("Type the code" on the Mac).
- **A bridge's button:** a sheet with "Press the button on the bridge", a ring of 132 with the seconds left in 34,
  and "Not now". It comes with the first driver that pairs by a button.
- **Added** is a sentence with two pills, the name and the room, then its tile, then one bubble that says where it
  is: "It is in Rooms, under Living room." A plug takes the icon of what he says it runs. No form.
- **No way in** is one bubble in his words ("Halden lets no other app in. I could sign in with your Halden account,
  but Halden may block that."), the black pill "Leave it" and the plain word "Use my account". It is never offered
  for a lock, an alarm or a camera.
- **The first time:** the question "Is the server Mac at your home right now?" stands in "Add a device" in place of the
  list, on one card with what code knows and no name of any network. The black pill "Yes, this is home" asks for the
  face at the tap; there is no second sheet. "No, it is somewhere else" is a plain word. What was heard is one sentence ("I can hear 6 things at home."), then rows
  with an icon tile and no more than each thing says of itself, then under "Share each from the app it lives in"
  one row for each app with its steps and `chevron.right`, and one black pill "Scan a code" ("Type its code" on
  the Mac).

### The server away from home

Every room, every tile and the three words stay where they are. A thing that cannot be reached has the pale icon and
the state "Out of reach"; the reason stands once, in the sentence ("The server is not at home. Radiators still
answer."). Above the rooms one card asks, once: "The server has been on another network since Monday. Is this your
new home?" with the plain word "No, just away" and the black pill "Yes", which is signed at the tap. After a no the
card goes, and the pale pill "This is my home" stays. When the network cannot be known again, the card says that a yes
counts until the connection breaks and that the question comes again then. A routine that needs a
thing at home is held, and History says so in two lines: "Evening did not run", "Held: the server is not at home."

### Outside the app

- **Widget:** small, four things (158 by 158); medium, eight (338 by 158). Padding 12 on every side, the disc at 36
  and the name in 11 medium with room for two lines, so a second line never touches the edge. Names and states, no
  history. A tap on a lamp switches it; a tap on a lock opens the app at its sheet.
- **Control Centre and the Lock Screen:** one control for a thing or a routine, with the system's shape. Only a
  thing that is on is lit. A routine is never lit: it says when it ran ("Ran at 18:42"). A lock says "Face ID
  first".
- A notice about the house follows section 9: generic unless previews are on for this device.

### Icons by kind

Drawn by us in the page, SF Symbols in the apps. No maker's mark and no picture of a product, anywhere.

| Kind | Symbol | Kind | Symbol |
|---|---|---|---|
| Light | `lightbulb` | Lamp | `lamp.table` |
| Light strip | `light.strip.2` | Plug | `powerplug` |
| Lock | `lock`, `lock.open` | Heating | `thermometer.medium` |
| Speaker | `hifispeaker` | Vacuum | `robotic.vacuum` |
| Garage door | `door.garage.closed` | Blind | `blinds.horizontal.closed` |
| Sensor | `sensor` | Bridge | `wifi.router` |
| Sunset, sunrise | `sunset`, `sunrise` | Rooms | `square.split.2x2` |
| Undo | `arrow.uturn.backward` | Less, more | `minus`, `plus` |
| No answer | `wifi.slash` | Not known | `exclamationmark.triangle` |

### Largest text and access

From the first accessibility size on, tiles are one across and the Home strip becomes two rows of two. A tile reads
its name, its state and its room ("Big lamp. On, 62 percent. Living room.") and has the actions "Switch" and "Open";
a level is an adjustable element in steps of 10. A colour is read by its name. "Not answering", "Out of reach" and
"Not known" are said in words and never by paleness or by a mark alone.
