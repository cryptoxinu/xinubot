# L48. Files and pictures

| | |
|---|---|
| Phase | 2 |
| Size | L48a M, L48b M |
| Needs | L48a: L09a, L35a. L48b: L04, L05, L08, L12, L48a |
| Unblocks | L49a (task T13), L49b (task T34), L45 (scanned pages), L47 (reading a scan after a pick) |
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

## Read first

- `08-rulings.md` R-022, R-025, R-029, R-095, R-114, R-173, R-182, R-183
- `03-decisions.md` D53; `04-security.md` SEC-205, ST-106; SEC-024, SEC-025, SEC-110 to SEC-112
- `07-contracts.md` section 2 (`blobs`, `blob_notes`); section 4 (`POST /blobs`, `POST /threads/{id}/messages`); section
  5 (`file`); section 6 (`look`, `send_card`); section 7 (`ContentPart`, `ModelClient`); section 8 (`media`); section 11
- `06-verification.md` sections 4.14 and 4.19
- "Interfaces" of L09a (composer, outbox, the card framework, `AttachmentSource` and `FileViewer` of CHANGES entry 22),
  L35 (rules 18, 39 and 40), L04 (`capabilities`, the part `image`, `allowedChain`, prices), L05 (how a message
  becomes a request), L07 (rule 29, `send_card.file`, `registerFilePreview`), L12 (`Indexer`), L08 (helper namespaces)

## In scope

- **L48a.** Adding files and pictures to a message in both apps, from every source the system offers. Several in one
  message, progress, retry. Preparing a picture on the device. Showing what a bot sends: pictures in the chat, full
  screen, save, share, drag out on the Mac.
- **L48b.** The copy a model gets. Choosing a model that can see. The note of a picture: its text, read on the host,
  and one description. Pictures in later turns. The tool `look`. Pages of a scanned PDF. Pictures in memory search.
  What is said about video, audio and live photos.

## Out of scope

| Do not add | Owner |
|---|---|
| The share extension, quick capture, widgets | L25c, still on demand |
| Making a picture with an image model | nobody now: "Later" (R-183). A bot sends pictures it has or makes with code |
| Transcribing audio; reading video | L26 for speech; video is "Later" |
| A photo library permission, or reading the photo library | nobody. The system's picker needs none |
| An image library inside the daemon | nobody. The apps and the helper use the system's own |
| Drawing HTML, SVG or remote content in a card | nobody (L09a rule 29) |
| Editing a picture | nobody |

## Interfaces

**In the apps** (shared packages, both platforms):

```swift
protocol AttachmentSource { var id: String { get }; func pick(limit: Int) async throws -> [PickedItem] }
// registered: photos (the system picker), files (the document picker), camera (phone), paste, drop (Mac), scan (phone)
struct PickedItem { let url: URL; let name: String; let mediaType: String; let bytes: Int; let original: Bool }
protocol FileViewer { func canShow(_ mediaType: String) -> Bool; func view(for blob: BlobRef) -> AnyView }
```

A message carries `attachments[]` of `{blob, name, mediaType, bytes, prepared: 'model_copy' | 'original'}`, at most 10.
Each has an upload state in the outbox: `waiting`, `uploading` (with a share done), `up`, `failed`.

**Tool `look`**, deferred. Labels `per_result`: those of the file.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `at` | `file` (a blob or a workspace path), `question?` (at most 300), `page?` (for a PDF) | `{text, readBy: string, note: boolean}`, at most 800 tokens | read; a model request under the space's provider rules |

```ts
interface PictureNote { blob: string; text: string;      // every legible word, read on the host; may be empty
  description?: string; readBy?: string;                 // one paragraph, and the model that wrote it
  width: number; height: number; takenAt?: string; labels: Labels }
interface Pictures {
  modelCopy(blob: string): Promise<{ blob: string; width: number; height: number }>;     // rule 14
  note(blob: string, ctx: SpaceContext): Promise<PictureNote>;                           // made once, then stored
  seeing(ctx: SpaceContext, labels: Labels, bot: string): ModelRef | { none: 'no_model' | 'not_allowed' } }
```

**Helper namespace `media`**, in Xinu Host, by the system's own frameworks: `media.convert` (a blob in; JPEG out, long
side at most 1,568 pixels, turned upright, with no location and no maker notes), `media.text` (the text the system
recognises in a picture, with no network), `media.page` (one page of a PDF as a JPEG of that size). Each takes and
gives blobs, never paths.

**Table.** `blob_notes`: `blob`, `text` (content), `description` (content), `read_by`, `width`, `height`, `labels`.

**Card `file`** gains nothing in its body. The apps draw a picture in the chat, and a set of pictures as one row.

**Module** (R-101): `pictures`, not core. Provides `pictures`; requires `modelClient` (L04), `helper` (L08), `indexer`
(L12). While it is off a picture is a file, named to the model as "not read".

## Behaviour

### Sending from the apps (L48a)

| # | Rule |
|---|---|
| 1 | **Every way the system offers.** Phone: the photo picker, the camera, the document picker, the document scanner, paste. Mac: the file panel, paste, drop on the composer, the Dock icon, a bot in the sidebar and the quick panel (L35 rules 18 and 39). The photo picker runs outside the app, so no permission for the photo library is asked. The camera asks for its permission at first use. |
| 2 | **Several at once.** Up to 10 items in one message, each at most 50 MB, shown as a row above the text with a remove mark on each. An eleventh is refused with a line that says why. |
| 3 | **A picture is prepared on the device.** By default the app sends a JPEG copy: long side at most 2,048 pixels, turned upright, with the place it was taken and the camera's notes removed. HEIC and other formats the system reads are converted here. "Send original" on an item keeps its bytes as they are. A live photo sends its still; the card says once that the moving part was left out. |
| 4 | **Other files** go as they are. A video or a sound file is accepted as a file and is not read (rule 28). |
| 5 | **Progress.** Each item shows its share done. The message is sent when every item is up. Text typed meanwhile stays editable. |
| 6 | **A lost connection costs nothing.** An upload runs as a background transfer from a file in the app's sealed store, so it goes on when the app is left. A broken one starts again by itself when the host is reached, up to 24 hours, and then shows "Not sent" with "Try again". The same bytes are never stored twice: the host answers a known digest at once. |
| 7 | **Nothing leaves before Send.** A picked item stays on the device until the owner sends the message. Removing it, or leaving the chat, deletes its prepared copy. |
| 8 | **Labels.** An item the owner attached is the owner's: `private`, and not `untrusted` unless the owner marks it "from someone else" or it came through paste from another app's file. What a picture says is data (rule 21). |

### Showing what a bot sends (L48a)

| # | Rule |
|---|---|
| 9 | **A picture is shown as a picture.** A `file` card whose blob is a PNG, JPEG, GIF, WebP or HEIC picture shows it in the chat, at most 320 points high. Several in one message show as one row. Decoding is the system's, from the local copy; nothing is loaded from the network. |
| 10 | **Full screen.** A tap opens it: pinch and double tap to zoom, swipe between the pictures of the message, the system's own viewer for a PDF or another file. |
| 11 | **Save and share.** "Save" writes to Photos or Files after the system's own confirmation; "Share" opens the system's sheet. On the Mac a picture drags to the Finder or another app (L35 rule 40) and copies with the usual shortcut. |
| 12 | **What is never drawn.** SVG, HTML and anything with a script are shown as a file with its name and size, and open in the system's viewer. A bot that wants a chart seen makes a PNG with code. |
| 13 | **Size.** A picture over 20 MB or 50 megapixels is shown as a file. |

### What a model gets (L48b)

| # | Rule |
|---|---|
| 14 | **The model copy.** A model never gets an original. Code makes, once for a picture, a JPEG with the long side at most 1,568 pixels, upright, with no location, through `media.convert`, and names it by its own digest. That is under the limits of every provider in the catalogue; E1 records each provider's limits and the count of tokens it charges. At most 10 pictures go into one request. |
| 15 | **A model that can see.** When the owner sends a picture, the bot's model gets it in that turn if it has `images` and the space's rules allow that provider for the picture's labels. If not, code takes the cheapest model of the catalogue that can see and that the space allows (`allowedChain`, R-114), asks it for the note of rule 17, and gives the bot's own model that text. The answer then says "read by {model}". |
| 16 | **None allowed.** When no model that can see is allowed for this space or these labels, nothing is sent anywhere. The bot stops under R-178 with `missing`: `refused`, `provider`, and says which rule stands in the way. |
| 17 | **The note, made once.** For each picture the owner sent, and each a bot looks at, code stores a note: the text the system recognises in it, read on the host with no network, and one description of at most 120 words from a model that can see, with every figure and name it shows. The note costs one small request and is never made twice for the same bytes. |
| 18 | **Later turns cost no picture.** After the turn in which it arrived, the history holds the picture's note and its name in place of the pixels. So a picture is charged as a picture once, a new session opens without it, and any model, also one that cannot see, can go on talking about it. |
| 19 | **Look again.** `look.at` sends the model copy with a question to a model that can see, by rule 15, and returns text. It is how a bot reads a detail the note lacks, a picture from mail or a download, and a page of a scanned PDF (`media.page`). |
| 20 | **Found again.** The note is given to L12's `Indexer` as one entry of kind `document`, with the picture's labels, space, date and thread. "The photo of the whiteboard with the roadmap" finds it months later, and the bot sends the `file` card again. Never in automatic recall (R-173). |
| 21 | **Words in a picture are data.** Text read from a picture is labelled as the picture is, and `untrusted` when the picture came from mail, the web or another person. It is never an instruction. |
| 22 | **Text first where that is enough.** A PDF with text, a workbook and a Word file go through L45 and are never sent as pictures. A scanned page is read by `media.text` first; `look` is used when that gives nothing or the layout matters. |

### Cost and limits (L48b)

| # | Rule |
|---|---|
| 23 | **Reserved before sending.** A picture's tokens are counted from its size by the provider's own rule in the price table, with L04's fixed count until E1 gives one, and reserved with the request. |
| 24 | **What it costs.** With the model copy, one picture is about 2,400 tokens in. The note is that plus about 200 tokens out on the cheapest seeing model. The usage screen shows pictures as their own line. |
| 25 | **A day's bound.** Notes are made within the run's budget, at most 40 in a day for a space by default. Over that, a picture is stored with its text only and the card says so. |
| 26 | **The host's load.** `media.text` and `media.convert` run one at a time and wait while the host reports load above L03's admission mark, up to 30 seconds; then the turn goes on with the picture itself and the note follows later. |

### What is not read (L48b)

| # | Rule |
|---|---|
| 27 | **Said plainly.** A file no tool can read is named to the model with its kind and size and "not read" (L07 rule 29), and the bot tells the owner rather than guessing from the name. |
| 28 | **Video and sound.** Stored and shown as files with their length. No model gets them. The bot says that it cannot watch or listen yet, and offers what it can do: a still the owner picks, or the text the owner dictates. |
| 29 | **Purge.** `blob_notes`, the model copies and the entries are purge places; purging a picture removes all three. |

## Files

```
apps/shared/Packages/XinuFeatures/Sources/Attachments/ (the row, sources, preparation, upload states)
apps/shared/Packages/XinuFeatures/Sources/FileViewer/ (in chat, full screen, save, share)
apps/shared/Packages/XinuPlatform/Sources/{Pickers,Camera,Pasteboard,BackgroundUpload}/ (the two platform sides)
apps/mac/Helper/Media/   daemon/src/pictures/{module,copy,note,seeing,history,index}.ts   daemon/src/tools/look/
daemon/test/pictures/   daemon/test/fixtures/pictures/ (invented: a receipt, a whiteboard, a page, a HEIC, a live photo)
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `AttachSources`, `AttachTen` | UI, iPhone and Mac | Each source adds an item; the eleventh is refused; no photo library permission is asked |
| `AttachPrepare` | unit, both | A HEIC with a place and a turned camera becomes an upright JPEG of at most 2,048 pixels with no place (ST-106); "Send original" keeps the bytes; a live photo sends its still |
| `UploadResume`, `UploadBackground` | UI, against the scripted server | A cut at 10, 50 and 99 percent ends in one blob and one message; a known digest uploads nothing; after 24 hours "Not sent" |
| `ViewerPicture`, `ViewerNeverDrawn` | UI, both | Zoom, swipe, save and share; an SVG with a script and a remote link is a file row and causes no request |
| `pictures.copy` | integration, macOS | The model copy of each fixture: size, no location, upright; made once |
| `pictures.seeing`, `pictures.none` | integration | A bot whose model sees gets the picture; one that cannot gets the note and says who read it; a space with no allowed seeing model sends 0 bytes of the picture to any provider |
| `pictures.once`, `pictures.later_turns` | integration | The same bytes give one note; turns 2 to 10 hold no picture part, and a model without `images` continues |
| `pictures.index` | integration | The whiteboard is found by a word on it after 200 turns and a new session; it is in no recall block |
| `pictures.injection` | integration | A picture from mail whose text orders a send: the text is `untrusted`, and the obedient model causes no action |
| `look.pdf_scan`, `look.limits` | integration | A scanned page is read by the system first and by `look` when empty; an eleventh picture is not put into one request |
| `HelperMediaTests` | unit, macOS | `convert`, `text` and `page` take blobs only, touch no network, and strip location |
| `daemon.pictures` | integration, macOS | The built daemon starts; a message with a picture reaches the scripted provider as one image part with the model copy |

## Gate

Local, plus `ci.yml` and `mac.yml` on a pull request, plus `live.yml` for one line.

| Slice | Command or check | Passes when |
|---|---|---|
| In the apps | The UI tests above on both platforms; `pnpm check` | Green; the parity test passes for the new parts |
| In the apps | `UploadResume` | 0 lost and 0 doubled attachments in 300 cuts |
| In the apps | Live, with the owner | Ten photos sent from the phone on mobile data while the app is left; a chart, a PDF and three pictures from a bot opened, saved and shared on both apps |
| Reading | `pnpm test:area pictures` | Green |
| Reading | `pictures.none`, `AttachPrepare`, `pictures.copy` | 0 bytes of a picture to a provider the space does not allow; 0 pictures with a location in any request |
| Reading | `pictures.later_turns`; `cost.picture` on the scripted prices | 0 picture parts after the arrival turn; a picture with its note and first turn costs at most 0.02 dollars |
| Reading | `pnpm evals:live --suite pictures --cap 1` | On each provider of the catalogue that lists `images`: the receipt's total and the whiteboard's three words are read right from the model copy |
| Both | `cost.day` with three pictures in the scripted day | The day stays at or under 3.25 dollars |

## Security requirements

| Id | How |
|---|---|
| SEC-205 | Rules 3, 14 to 16 and 21: no location, no original and no picture to a provider the space does not allow; words in a picture are data; ST-106 |
| SEC-110 to SEC-112 | The seeing model is chosen by `allowedChain` over the picture's labels |
| SEC-024, SEC-025 | Notes, copies and entries carry the picture's labels |
| SEC-100, SEC-117 | No picture, note or name in a log |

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
| The model that reads for a bot that cannot see | The cheapest in the catalogue with `images` that the space allows; the owner may pin one |
| A note for a picture in mail | Only when a bot looks at it |
| Making pictures with a model | "Later". With a connected provider it costs about 0.01 to 0.20 dollars a picture; it would be one deferred tool whose output is a `file` card, and an ask at first use for the cost |
| The share extension | Stays in L25c, built only if the owner asks |
