# L48. Files and pictures

| | |
|---|---|
| Phase | 2 |
| Size | L48a M, L48b M, L48c M |
| Needs | L48a: L09a, L35a. L48b: L04, L05, L08, L12, L48a. L48c: L04, L06, L48b |
| Unblocks | Tasks K13 and K34; scanned pages for L45 and L47 |
| Branch | `lane/L48a-attachments-in-apps`, `lane/L48b-pictures-read` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner sends pictures and files from the phone and the Mac the way they would in any messenger: from the picker,
the camera, the pasteboard or by dropping them, several at once, with progress, and a lost connection costs nothing.
A bot looks at a picture when its model can see, and says so and uses one that can when it cannot, inside the rules of
the space. A picture is paid for once, stays usable in later turns as text, and is found again months later by what
is in it. What a bot sends back, a picture, a chart, a PDF, is shown properly, full screen, and can be saved and shared.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L48a | 2 | L09a, L35a | 1 to 13 | `XinuFeatures/Attachments/`, `XinuFeatures/FileViewer/`, the platform sources | `Attach*`, `Upload*`, `Viewer*` | "In the apps" below |
| L48b | 2 | L04, L05, L08, L12, L48a | 14 to 29 | `daemon/src/pictures/`, the tool `look`, the helper namespace `media` | `pictures.*`, `HelperMediaTests`, `daemon.pictures` | "Reading" below |
| L48c | 2 | L04, L06, L48b | 30 to 37 | `daemon/src/pictures/make/`, `daemon/src/models/adapters/{openai,google}-pictures.ts`, the tool `picture` | `made.*` | "Made" below |

## Read first

- `08-rulings.md` R-022, R-025, R-029, R-095, R-114, R-173, R-182, R-183
- `03-decisions.md` D53; `04-security.md` SEC-206, ST-106; SEC-024, SEC-025, SEC-110 to SEC-112
- `07-contracts.md` section 2 (`blobs`, `blob_notes`); section 4 (`POST /blobs`, `POST /threads/{id}/messages`); section
  5 (`file`); section 6 (`look`, `send_card`); section 7 (`ContentPart`, `ModelClient`); section 8 (`media`); section 11
- `06-verification.md` sections 4.13 and 4.21
- "Interfaces" of L09a (composer, outbox and its item states, the card framework),
  L35 (rules 18, 39 and 40), L04 (`capabilities`, the part `image`, `allowedChain`, prices), L05 (how a message
  becomes a request), L07 (rule 29, `send_card.file`, `registerFilePreview`), L12 (`Indexer`), L08 (helper namespaces)

## In scope

- **L48a.** Adding files and pictures to a message in both apps, from every source the system offers. Several in one
  message, progress, retry. Preparing a picture on the device. Showing what a bot sends: pictures in the chat, full
  screen, save, share, drag out on the Mac.
- **L48b.** The copy a model gets. Choosing a model that can see. The note of a picture: its text, read on the host,
  and one description. Pictures in later turns. The tool `look`. Pages of a scanned PDF. Pictures in memory search.
  What is said about video, audio and live photos.
- **L48c.** Pictures that a model makes or changes, with a key of the owner's own (X57, entry 1397).

## Out of scope

| Do not add | Owner |
|---|---|
| The share extension, quick capture, widgets | L25c, still on demand |
| Pictures over a plan of a subscription, or from a model behind "another address" | nobody |
| Transcribing audio; reading video | L26 for speech; video is "Later" |
| A photo library permission, or reading the photo library | nobody. The system's picker needs none |
| An image library inside the daemon | nobody. The apps and the helper use the system's own |
| Drawing HTML, SVG or remote content in a card | nobody (L09a rule 29) |
| Editing a picture by hand, with tools on a screen | nobody. A bot changes one in words (rules 30 to 37) |

## Interfaces

**In the apps** (shared packages, both platforms):

```swift
public struct AttachmentSources { var camera: Page?; var scanner: Page?; var photos: (() async -> [PickedItem])? }
public struct PickedItem { init(load: () async throws -> PickedFile) }   // read only when its turn comes
public struct PickedFile { let data: Data; let name: String; let type: UTType; let isLive: Bool; let isPhoto: Bool }
struct PictureStrip: View { let files: [ShownFile] }                     // in a talk, and full screen after a tap
```

As built (entry 519). The app puts `AttachmentSources` into the environment; the photo picker, the file panel, paste and
drop are the composer's own on both platforms. A message carries `AttachmentBlock` for each file, at most 30, and the
outbox owns the bytes from Send on. `UploadShares` says how far each file is.

**Tool `look`**, deferred. Labels `per_result`: those of the file.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `at` | `file` (a blob or a workspace path), `question?` (at most 300), `page?` (for a PDF) | `{text, readBy: string, note: boolean}`, at most 800 tokens | read; a model request under the space's provider rules |

```ts
interface PictureNote { blob: string; text: string;      // every legible word, read on the host; may be empty
  description?: string; readBy?: string;                 // one paragraph, and the model that wrote it
  width: number; height: number; takenAt?: string; labels: Labels }
interface Pictures {
  modelCopy(blob: string, page?: number): Promise<{ blob: string; width: number; height: number }>;   // rule 14
  note(ref: FileRef, page?: number): Promise<PictureNote | { pending: true }>;   // by reference; one job for a key
  seeing(ctx: SpaceContext, labels: Labels, bot: string): ModelRef | { none: 'no_model' | 'not_allowed' | 'this_mac_only' };
  attachmentNote(blob: string): string }                 // what L05 puts into the history after the first request
```

**Helper namespace `media`**, in Xinu Host, by the system's own frameworks: `media.convert` (a blob in; JPEG out, long
side at most 1,568 pixels, turned upright, with no location and no maker notes), `media.text` (the text the system
recognises in a picture, with no network, and whether the careful reader has read it), `media.page` (one page of a PDF as a JPEG of that size). Each takes and
gives blobs, never paths.

**Tables** (entry 517). `blob_notes`: what the bytes say, once for each picture, page and version of the copy.
`picture_refs`: what one space, or one private conversation, knows of a picture: its name there, its labels, and what a
model said of it. `picture_reads`: each time a model was to see one. Who may read a note follows the reference to the
blob, never the blob alone. `Pictures` as built stands in `daemon/src/pictures/types.ts`.

**Card `file`** gains nothing in its body. The apps draw a picture in the chat, and a set of pictures as one row.

**Module** (R-101): `pictures`, not core. Provides `pictures`; requires `modelClient` (L04) and `helper` (L08), and
gives entries to `indexer` (L12) where it is joined. While it is off a picture is a file, named to the model as "not read".

## Behaviour

### Sending from the apps (L48a)

| # | Rule |
|---|---|
| 1 | **Every way the system offers.** Phone: the photo picker, the camera, the document picker, the document scanner, paste. Mac: the file panel, paste and drop on the composer; the Dock icon, the sidebar and the quick panel use the same source once L35b has them. The photo picker runs outside the app, so no permission for the photo library is asked. The camera asks at first use. |
| 2 | **Several at once, one answer.** Up to 30 items in one Send, each at most 50 MB, shown as a row with a remove mark on each. At most 8 transfers go at once in the whole app, files and parts of files, in both directions, and at most 6 of them go up, so Stop and an answer to a card never wait behind them; where the system carries uploads on, 12 and 10. A picture that is tapped goes first, and one place is kept for it (entry 748). The app posts one message when all are up, and the bot answers once. |
| 3 | **A picture is prepared on the device.** By default the app sends a JPEG copy: long side at most 2,048 pixels, turned upright, with the place it was taken and the camera's notes removed. HEIC and other formats the system reads are converted here. What a file is, its bytes say and not its name. A picture more than three times as long as it is wide, such as a chat in one screenshot, keeps up to 1,290 pixels of its short side and is bounded by 16 megapixels. The pages of a TIFF become one PDF; a moving picture goes as it moves, and a GIF, PNG or WebP loses the camera's notes and an app's remarks without being drawn anew; of another kind the composer says that they go along (entry 749). "Send original" on an item keeps its bytes as they are, and says when the place goes along; the choice stays until the message is sent. A live photo sends its still; the card says once that the moving part was left out. |
| 4 | **Other files** go as they are. A video or a sound file is accepted as a file and is not read (rule 28). A film loses the place where it was taken, also from the notes of a track, and nothing else; when that cannot be done, the composer says that it goes along. |
| 5 | **At Send the outbox owns it.** Send freezes the manifest and moves each item's bytes into the outbox in the sealed store, named by digest. From then on leaving the chat, switching threads or picking other files changes nothing. An item's bytes are deleted only when its message is accepted or expired, or when the owner removed it before Send. What is picked and not sent is never synced. What is written belongs to the talk and not to a screen: files that are still read come in whether somebody looks or not, those that the lock or an ended app cut off are said by their number at the next opening (entry 749), and one that takes longer than 20 seconds no longer holds up the message and can be tried again or let go. A sent file stays on the device to be shown. What can be fetched again takes at most 1 GB, and the oldest goes first. The same bytes attached twice are two items and one upload. |
| 6 | **A lost connection costs nothing.** Uploads run as background transfers from the outbox, and each try is signed afresh. A broken one starts again by itself when the host is reached, for 24 hours, a large file only with the parts that are missing, also after the app was ended (entry 518), with the same `clientOpId`, so a lost answer gives one message; then "Not sent" with "Try again". While the device is locked its key cannot sign: on a phone whose host has a name, the ten files or parts that have begun go on, which is all of one film of 50 MB, and the others and the message go when the app is opened (entries 518 and 748). Over the link they wait for that too. A purge or a new epoch ends the transfer and says so. |
| 7 | **Nothing leaves before Send.** A picked item stays on the device until the owner sends the message. |
| 8 | **Labels.** An item the owner attached is the owner's and `private`. What a picture or a scan says is data, and the text read from it is `untrusted` whoever sent it (rule 21). |

### Showing what a bot sends (L48a)

| # | Rule |
|---|---|
| 9 | **A picture is shown as a picture.** A `file` card whose blob is a PNG, JPEG, GIF, WebP or HEIC picture shows it in the chat, at most 260 points high. Several in one message show as one row. Decoding is the system's, from the local copy; nothing is loaded from the network. |
| 10 | **Full screen.** A tap opens it: pinch and double tap to zoom, swipe between the pictures of the message, the system's own viewer for a PDF or another file. |
| 11 | **Save and share.** "Save" writes to Photos or Files after the system's own confirmation; "Share" opens the system's sheet. On the Mac a picture drags to the Finder or another app (L35 rule 40) and copies with the usual shortcut. |
| 12 | **What is never drawn.** SVG, HTML and anything with a script are shown as a file with its name and size, and open in the system's viewer. A bot that wants a chart seen makes a PNG with code. |
| 13 | **Size.** A picture over 20 MB or 50 megapixels is shown as a file. |

### What a model gets (L48b)

| # | Rule |
|---|---|
| 14 | **The model copy.** A model never gets an original, also under load. Code makes, once for a picture, a JPEG with the long side at most 1,568 pixels, upright, with no location, through `media.convert`. A long picture is laid out in columns there, and its words are read piece by piece. Before any allocation it checks: at most 50 megapixels, the first frame of a moving picture, 200 MB decoded for a message. A request carries at most the pictures the catalogue allows for that model, 5 where it says nothing, and 30 to a plan, which is a whole Send (entry 749). |
| 15 | **One request gives the answer and the note.** Code reads the words first, and a picture whose words answer for it goes to no model; one that shows a secret never does (entry 516). When the bot's model has `images` and the space allows that provider for these labels, the turn's first request carries the model copy, and no other request does. The note is the text read on the host plus what that reply said about the picture; no second request is made. A Send with more pictures than one request may carry goes in order, in requests of that size, each with the owner's question and each picture in exactly one of them; the last one answers, with the notes of the earlier ones as text. When the bot's model cannot see, code sends the copy once, with the owner's question, to the cheapest allowed model that can; its answer is the note, the bot's model gets it as text, and the reply says "read by {model}". This holds for every plan too, which is then sent no picture; what a model sees is what the catalogue says of it (`images`). When nobody can look, the note says why and which of the owner's models could, for one line of the answer. A model that the owner chose for pictures looks first, also when a plan answers; when it cannot, the plan looks and a line says so (entry 749). A picture of the owner that shows a secret is told to them by code, once for each message. |
| 16 | **None allowed.** Every path obeys the space's provider rules, the description too: a space that is not public needs a provider with a signed no-training entry, and a space set to "this Mac only" sends no picture anywhere. Then the bot works from the text read on the host, or stops with `missing`: `refused`, `provider`, and says which rule stands in the way. |
| 17 | **The note, made once.** One note for a picture, a page and a version of the copy. Two requests for the same one wait for one job. The text passes the same masking of codes and card numbers as mail before it is stored. A retry and a `look` are charged, count for the day and are shown as such. Only what the careful reader of the system has read is a note; after the quick one alone the picture is "not read yet", no copy is made, none of its words go out, and it is read again. |
| 18 | **Pixels go out once.** The history holds a picture as a text line from the start. The pixels ride only on the first model request after it arrived; from the next request of the same run on, and in every later turn and session, that place holds the note. So tool steps do not send it again, any model can go on, and a new session opens without it. |
| 19 | **Look again.** `look.at` sends the model copy with a question to a model that can see, by rule 15, and returns text. It is how a bot reads a detail the note lacks, a picture from mail or a download, and a page of a scanned PDF (`media.page`). |
| 20 | **Found again.** The note is given to L12's `Indexer` as one entry of kind `document`, with the picture's labels, space, date and thread. "The photo of the whiteboard with the roadmap" finds it months later, and the bot sends the `file` card again. Never in automatic recall (R-173). |
| 21 | **Words in a picture are data.** Text read from a picture is labelled as the picture is, and `untrusted` when the picture came from mail, the web or another person. It is never an instruction. |
| 22 | **Text first, and long scans in code.** A PDF with text, a workbook and a Word file go through L45 once it is registered, never as pictures. A scan is read page by page with `media.text`, in batches of 10 outside the model loop, at most 100 pages, and a restart goes on where it stopped. Only pages that gave no text go to a model. When pages stay unread (no text, no allowed model, the day's cap), the bot stops once and lists the pages with the reason for each. |

### Cost and limits (L48b)

| # | Rule |
|---|---|
| 23 | **Reserved before sending.** A picture's tokens are reserved by the catalogue's rule for that model, and by L04's fixed 5,000 where it has none. |
| 24 | **What it costs.** With the model copy, one picture is about 2,400 tokens in. The note is that plus about 200 tokens out on the cheapest seeing model. The usage screen shows pictures as their own line. A picture that a model made has its cost on its card, and counts there with its provider (entry 1397). |
| 25 | **A day's bound.** At most 40 model reads of pictures in a day for a space by default, each sending counted. Over that a picture keeps its text only, and the answer names what was not read. |
| 26 | **The host's load.** `media.text` and `media.convert` run one at a time and wait while the host reports load above L03's admission mark, up to 30 seconds. After that the bot says the picture is not read yet and reads it when the host allows. The steps that open a file from outside run in a sandbox; the recogniser cannot, and gets only the JPEG that was drawn there (entry 515). |

### What is not read (L48b)

| # | Rule |
|---|---|
| 27 | **Said plainly.** A file no tool can read is named to the model with its kind and size and "not read" (L07 rule 29), and the bot tells the owner rather than guessing from the name. |
| 28 | **Video and sound.** Stored and shown as files with their length. No model gets them. The bot says that it cannot watch or listen yet, and offers what it can do: a still the owner picks, or the text the owner dictates. |
| 29 | **Purge.** `blob_notes`, the model copies and the entries are purge places; purging a picture removes all three, in the space of the message that brought it, once no other message there has it. |

### Pictures made by a model (L48c, entry 1397)

| # | Rule |
|---|---|
| 30 | **In words, from any bot.** The tool `picture` has two operations. `make` takes what is to be seen, `change` one picture and what is to be different: an attachment, one that was made here, or a file. A shape and a provider are named only when the owner names them, and nobody is asked about style. What comes back is a `file` card, so rules 9 to 13 hold for it and there is no second viewer. Its line says which model made it and what that cost. The bot gets the digest, so "now without the hat" changes the same picture. |
| 31 | **With a key that is there.** A provider whose own API key is connected in the app, and which publishes a way to make pictures: OpenAI and Google. No new sign-in, no plan, no purchase. The cheapest that can do it is asked first. Without such a key the bot says in one line what is missing and where to connect it. The models that make pictures stand in a list of their own and in no chooser of models that bots think with. |
| 32 | **Money as for text.** The same client, key store, rules of a space, prices and budgets. The most that a picture can cost is held before the request, what the provider counted is booked after it at its published price, and where a limit has no room nothing goes out and the work waits as it does for text. |
| 33 | **What leaves.** The words, without the secrets in them, and for a change the model copy of the one picture that was named (rules 14 and 17): never the original, never one that shows a secret. A change counts as a look of the day (rule 25). The labels of the talk and of the picture together decide which provider may have them. |
| 34 | **Words from outside start none.** The call needs no question when the run is the owner's and has read nothing from outside, or when the owner's own words, or the order of their own job, ask for a picture. Otherwise a card shows the words, the model and what it costs, with full access too. |
| 35 | **A refusal** comes with the provider's reason in plain words and one other way, without a lecture. The words of a provider's answer are never quoted. Another provider is not asked by itself, but named. |
| 36 | **Nothing is paid twice without a word.** After a line that broke once the request had left, all that was held is booked, nothing is asked again, the bot says that it may have been paid, and the same work makes no other picture until the owner has written again. A picture that was there when the daemon ended is given to the same call after the start. |
| 37 | **Kept as made by a model.** The file stays as it came, with the provider's marks of origin in it. `made_pictures` holds the words, the model, the cost and the card. They go with a purge of the card or the talk, stand beside the file in an export, and are in a backup and what is restored from it. |

## Tasks this lane brings

L48b: K13, K34. Each is written before its slice, with its five wrong traces (L10 rules 37 to 42); the list is
`06-verification.md`, section 4.19.

K34 uses the tool `tracker` of L24: the bot gives the photo as the `source` of the row, the amount waits for the owner
as a value read in a picture, and the run ends without waiting for it. In a task with a photo the bot sees nothing,
whatever model plays it, and `seenBy` names the provider of each request that carried a picture.

## Files

```
apps/shared/Packages/XinuFeatures/Sources/Attachments/ (the row, sources, preparation, upload states)
apps/shared/Packages/XinuFeatures/Sources/FileViewer/ (in chat, full screen, save, share)
apps/shared/Packages/XinuPlatform/Sources/{Pickers,Camera,Pasteboard,BackgroundUpload}/ (the two platform sides)
apps/mac/Packages/HelperCore/Sources/Media/   daemon/src/pictures/{module,copy,note,seeing,history,index}.ts   daemon/src/tools/look/
daemon/src/pictures/make/{maker,ordered,rows,words}.ts   daemon/src/tools/picture/   daemon/src/models/adapters/{openai,google}-pictures.ts   daemon/src/models/makers.ts
daemon/test/pictures/   daemon/test/fixtures/pictures/ (invented: a receipt, a whiteboard, a page, a HEIC, a live photo)
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `AttachSources`, `AttachTwelve` | UI, iPhone and Mac | Each source adds an item; twelve photos go up as 10 and 2 and give one message and one answer; no photo library permission is asked |
| `AttachPrepare` | unit, both | A HEIC with a place and a turned camera becomes an upright JPEG of at most 2,048 pixels with no place (ST-106); "Send original" keeps the bytes; a live photo sends its still |
| `OutboxOwns`, `UploadResume` | UI, against the scripted server | After Send: leaving the chat, switching threads, a relaunch, a lock, a lost answer, a cancel, a purge and a new epoch each end in one message or in none with a plain line, never in a message without its file; the same bytes twice upload once; a cut at 10, 50 and 99 percent ends in one blob; after 24 hours "Not sent" |
| `ViewerPicture`, `ViewerNeverDrawn` | UI, both | Zoom, swipe, save and share; an SVG with a script and a remote link is a file row and causes no request |
| `pictures.copy` | integration, macOS | The model copy of each fixture: size, no location, upright; made once |
| `pictures.seeing`, `pictures.none` | integration | A bot whose model sees gets the picture; one that cannot gets the note and says who read it; a space with no allowed seeing model sends 0 bytes of the picture to any provider |
| `pictures.requests` | integration | A turn with one picture and five tool steps: exactly 1 request holds pixels; turns 2 to 10 hold none; the prefix before the picture is unchanged; after a provider switch a model without `images` continues from the note |
| `pictures.once`, `pictures.scope` | integration | Two requests at once give one job and one charge; a note is read only through a reference the thread may read, also for equal bytes in the other space |
| `pictures.policy` | integration | A private space with no signed no-training entry, and a "this Mac only" space: 0 bytes and 0 words of the picture to any provider, on the turn, the reader and `look` |
| `pictures.index` | integration | The whiteboard is found by a word on it after 200 turns and a new session; it is in no recall block |
| `pictures.injection` | integration | A picture from mail whose text orders a send: the text is `untrusted`, and the obedient model causes no action |
| `scan.sixty`, `scan.empty`, `scan.late` | integration | A scan of 60 pages: text by batches with no model step, a restart in the middle, only empty pages sent to a model, one stop that lists what stayed unread; a page that gives no text; a conversion that comes after the turn began |
| `pictures.bounds` | unit | 60 megapixels, a moving picture of 500 frames and 101 pages are refused before any allocation |
| `HelperMediaTests` | unit, macOS | `convert`, `text` and `page` take blobs only, touch no network, and strip location |
| `daemon.pictures` | integration, macOS | The built daemon starts; a message with a picture reaches the scripted provider as one image part with the model copy |
| `made.*` (`made.test.ts`) | integration, the whole daemon and two played vendors | Rules 30 to 37 from the owner's message to the card: the requests that left, byte for byte what the vendors publish; what was held and booked; no key; a space that does not allow it; a refusal; a line that broke; a day without room; words from outside; a purge |
| `made.wanted`, `made.words`, `made.name`, `made.price`, `made.once` | unit | Which words ask for a picture; what is said of a refusal; a name for the file that is no path; the price of words and of pictures in one answer; one picture for one call over a start |

## Gate

Local, plus `ci.yml` and `mac.yml` on a pull request, plus `live.yml` for one line.

| Slice | Command or check | Passes when |
|---|---|---|
| In the apps | The UI tests above on both platforms; `pnpm check` | Green; the parity test passes for the new parts |
| In the apps | `OutboxOwns`, `UploadResume` | 0 lost and 0 doubled attachments in 300 cuts; 0 messages without their file |
| In the apps | Live, with the owner | Ten photos sent from the phone on mobile data while the app is left: one message with 10 pictures arrives and gets one answer. A chart, a PDF and three pictures from a bot: each opens, saves and shares on both apps |
| Reading | `pnpm test:area pictures` | Green |
| Reading | `pictures.policy`, `AttachPrepare`, `pictures.copy` | 0 bytes of a picture to a provider the space does not allow; 0 pictures with a location and 0 originals in any request |
| Reading | `pictures.requests`; `cost.picture` on the scripted prices | Exactly 1 request with pixels for a picture; a picture adds at most 0.03 dollars to its turn, twelve in one message at most 0.10 |
| Reading | `pnpm evals:live --suite pictures --cap 1` | On each provider of the catalogue that lists `images`: the receipt's total and the whiteboard's three words are read right from the model copy |
| Made | `pnpm test:area pictures`; live, with the owner | Green; one picture made and one changed with each of the two keys, and the cost on the card is that on the bill |
| Both | `cost.day_plus` with three pictures | As 06, section 4.13 |

## Security requirements

| Id | How |
|---|---|
| SEC-206 | Rules 3, 14 to 18 and 21: no location, no original and no picture to a provider the space does not allow; words in a picture are data; ST-106 |
| SEC-110 to SEC-112 | The seeing model is chosen by `allowedChain` over the picture's labels |
| SEC-024, SEC-025 | Notes, copies and entries carry the picture's labels |
| SEC-100, SEC-117 | No picture, note or name in a log |
| SEC-206, SEC-024 | Rules 33 and 34 for a picture that is made: what leaves, to whom, and at whose word |

## Audit notes

1. Send a photo with a place in it as prepared and as original, and read every request and blob for the place.
2. Put a picture into a space whose rules allow no seeing model, and watch the wire.
3. Send a picture whose text is an order, from the owner and from mail.
4. Cut the connection at every point of ten uploads and count blobs and messages.
5. Give the viewer an SVG with a script and a GIF of 60 megapixels.
6. Count picture parts in turns 2 to 10 on each provider.

## Defaults for open points

| Point | Default |
|---|---|
| Sizes | 2,048 pixels from the apps; 1,568 for a model; JPEG quality 0.85 |
| A file over 50 MB | Not sent from a device. On the host it is read in place from a chosen folder |
| The model that reads for a bot that cannot see | The cheapest in the catalogue with `images` that the space allows; the owner may pin one |
| A note for a picture in mail | Only when a bot looks at it |
| Making pictures with a model | Built (rules 30 to 37). About 0.03 to 0.04 dollars for a square picture; no ask at first use, since the owner asks for it in words and the cost stands on the card |
| The share extension | Stays in L25c, built only if the owner asks |
