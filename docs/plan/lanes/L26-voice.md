# L26. Voice

| | |
|---|---|
| Phase | 5 |
| Size | M |
| Needs | L25a, L35a |
| Unblocks | L33 |
| Branch | `lane/L26-voice` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

"Voice" in this brief means speech. The writing voices of L13a are a different thing and are not changed here.

## Goal
The owner holds a button, speaks, and the words go to the bot exactly as if they had been typed. The bot's reply can be
read aloud. This works in the iPhone app and in the Mac app, from one package. Speech is turned into text on the device
in hand and replies are spoken there, so no audio ever leaves it.

## Read first
- `08-rulings.md` rules R-022, R-041, R-080 to R-082, R-095, R-096 (unsent text), R-112, R-122 (stop words) and R-126.
- `07-contracts.md` section 1 (`inputKind`, `ranges`); section 2 (`owner_state`, `unsent:<threadId>`); section 3
  (`message.*`, `state.changed`); section 4: `POST /threads/{id}/messages` with `composerRev`, `PUT /state/{key}`,
  `/runs/{id}/steer`, `/runs/{id}/cancel`; section 5 (all card kinds).
- `02-architecture.md` sections 3.4, 4.3, 5 and 7.5 ("Explicit capture"); `03-decisions.md` D22 and D23.
- `04-security.md`: the SEC ids listed below; ST-15 and ST-30.
- `06-verification.md` sections 1, 2 and 6 (row 5).
- "Interfaces" of L09a (composer, unsent text, `Outbox`, card framework, link states), L12 (matcher), L25a
  (`ScreenState`, design tokens, settings) and L35 (seams, registry, the exception `talk-hardware`, the Mac target's
  entitlement list); L03 rule 35 and its list of stop words; L02 rule 33.
- Apple's public documentation for `SpeechAnalyzer`, `SpeechTranscriber`, `AssetInventory`, `AVAudioSession`,
  `AVAudioApplication` and `AVSpeechSynthesizer`. Check names, signatures and platforms there before writing code:
  `AVAudioSession` does not exist on macOS.

## What is there already
Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| `inputKind: spoken` is in the protocol, and the daemon reads a spoken block as the owner's own typed words | `proto/schema/common.json`, `daemon/src/runtime/input.ts` | Rule 10 is right as it stands, and this lane changes nothing in the daemon |
| The stop words are one list in the daemon, and the engine decides what stops | `daemon/src/engine/stop-words.ts`, `XinuProtocol/StopWords.swift` | Rule 37 is right as it stands. The app's copy is generated from that list already, and `pnpm codegen:check` keeps the two equal |
| The redactor finds a secret in any text of the owner, and the vault takes it out of a message before it is stored | `daemon/src/redact/`, `daemon/src/vault/intake.ts` | Rule 13 needs no code of its own on the host: a spoken secret arrives as text and is taken as a typed one is |
| The shared packages are built; there is no package for speech and no Mac target yet | `apps/shared/Packages/`, `apps/mac-client/` | `XinuSpeech` is new with this lane. The Mac's part waits for L35a |
| The composer, its unsent text and its revision are built in the first app | `XinuFeatures`, `XinuStore` | Rules 9 and 38 use them and add no store |

The brief is right as it stands in rules 1 to 38. Rule 39 is new: the settings had a page and no sentence.

## What only the owner can give
| What | When | Without it |
|---|---|---|
| His own voice on a real iPhone and a real Mac, for the local rows of the gate | Gate | The lane is checked on simulators with recorded speech, and the gate says what was not heard |
| Nothing else. No account, no key, and no choice before the first press: the one question of rule 39 is asked when it matters | | |

## In scope
- Push-to-talk in the thread composer: hold to talk, or tap to start and tap to stop. A voice memo is the same thing.
- On-device transcription with live partial text, and download of the speech model for a language.
- Editing the transcript before it is sent, with an optional "send on release" setting; stopping a run by voice.
- Spoken replies with the system's on-device speech.
- A "Start talking" App Intent that opens the app at the composer, and one command, "Start or Stop Talking".
- The audio adapters of each platform, and the microphone entitlement of the Mac target.
- The internal interfaces that a later hands-free mode will use.

## Out of scope
| Not here | Owner |
|---|---|
| Composer, outbox, card drawing, signing; the capture matcher; the redactor | L09a; L12; L01 |
| Quick capture and the share extension | L25c |
| Hands-free conversation and a spoken voice for each bot; notes of a meeting; a wake word on the Mac | built later on the seams below: CHANGES 1927, 1930 and 1931 |
| The Mac's windows, menus, key table and quick panel | L35a, L35b. They show the button and the command registered here |
| Speech-to-speech models, provider speech services, any audio upload | not built; audio stays on the device |
| Calls, CallKit, Push to Talk framework, CarPlay, Watch | not planned |
| Any daemon change, so no `DaemonModule` | none is needed: the contract has `inputKind: spoken`, the daemon recognises a stop word (L02, L03), and text in review is L09a's unsent text |

## Interfaces
A spoken turn is a normal owner message. Its text block carries `inputKind: spoken`. When the owner also pastes or
quotes into the same block, those spans are `ranges` of kind `pasted` or `quoted`, as in typed text.

| Step | Contract used |
|---|---|
| New turn, or words added while a run is active | `POST /threads/{id}/messages` with `clientOpId`, one text block and, when the text came from the composer, its `composerRev`, through L09a's outbox; the daemon adds it to an active run |
| Text in review | `PUT /state/{key}`, key `unsent:<threadId>`, with the `rev` it began from, by L09a's composer |
| Reply text to speak | `message.created` from the local store, of the run that the answer to the spoken message named (`runId`); never `message.delta` |
| Stop | A spoken stop word goes as the message above and the daemon cancels the run. The Stop button calls `POST /runs/{id}/cancel`. Ending speech playback calls neither |

```swift
protocol SpeechInput: Sendable {
  func availability(for locale: Locale) async -> SpeechAvailability
  func installAssets(for locale: Locale) -> AsyncThrowingStream<Double, Error>   // progress 0...1
  func start(locale: Locale, for wish: TalkWish) async throws -> AsyncThrowingStream<TranscriptUpdate, Error>  // opens nothing for a wish that is over
  func finish() async throws -> String        // final text; releases the microphone; throws when some words never became final
  func cancel() async                         // discards; releases the microphone
}
enum SpeechAvailability: Sendable, Equatable {
  case ready, needsDownload(bytes: Int64?), downloading, unsupportedLocale, unsupportedDevice, microphoneDenied
}
struct TranscriptUpdate: Sendable { let stable: String; let tentative: String }  // tentative text may still change
protocol SpeechOutput: Sendable {
  func speak(_ sentence: SpokenText) async throws   // returns when finished or stopped
  func stopNow() async
}
struct SpokenText: Sendable { let text: String; let locale: Locale; let messageId: String }
enum TalkState: Sendable, Equatable {
  case idle, preparing, listening, finishing, review(String), speaking(messageId: String), failed(TalkFailure)
}
enum TalkFailure: String, Sendable {
  case microphoneDenied, modelMissing, languageUnsupported, interrupted, noSpeech, tooLong, audioUnavailable, unfinished
}
@MainActor protocol TurnSink: AnyObject {                 // one talk
  var isUntouched: Bool { get }                           // the field was empty at the start and nothing came into it since
  func keep(_ words: String)                              // certain words, in a place of their own on this device
  func write(_ words: String)                             // the turn is over: behind what is in the field
  func send(_ words: String) async -> Bool                // exactly these words, as one message
  func stop(_ word: String) async throws }                // rule 37; throws at once without a live link
@MainActor protocol TalkSession: AnyObject {
  var state: TalkState { get }
  func press(); func release(); func cancel()
}
```

`TalkSession` takes `SpeechInput`, `SpeechOutput`, `TurnSink` and a clock. It imports no speech or audio framework. The
analyser and the synthesiser exist on both platforms and have one adapter each. What differs sits behind one protocol,
built once in each app target, so the package holds no platform check (L35 "Interfaces"):
```swift
protocol AudioSessionController: Sendable {             // iOS: the audio session. macOS: the input and output devices
  func beginListening() async throws -> AudioInputFormat;  func endListening() async
  var way: SoundWay { get }                             // headphones, unsure(device) or open; what cannot be told is open
  var route: String { get }                             // another one after each change of the device or its socket
  var isAway: Bool { get }                              // locked, behind another app, asleep
  var events: AsyncStream<AudioEvent> { get } }         // interrupted, away, routeChanged, inputChanged, inputLost
```

**Seams for a later hands-free mode.** This lane builds the seams and nothing behind them.

| Seam | Now | Later |
|---|---|---|
| What ends a turn | `release()` | an end-of-speech detector calls `release()` |
| `SpeechOutput.stopNow()` | called on press | called when the owner starts to speak |
| `TalkSession` state changes | one turn, then `idle` | `speaking` leads back to `listening` |
| Audio session owner | one `AudioSessionController` | adds echo cancellation and a background audio mode |
| `TurnSink` | the composer path | unchanged, so rules, memory and cost stay the same |

**Settings**, kept on each device in the app's protected store and never synced:

| Setting | Values | Default |
|---|---|---|
| `sendOnRelease` | on, off | off |
| `speakReplies` | off, headphones only, always | headphones only |
| `speechLocale` | an installed or supported locale | the device's language |
| `speechRate` | 0.5 to 2.0 times normal | 1.0 |

## Behaviour
### Listening
| # | Rule |
|---|---|
| 1 | The microphone permission is requested on the first press, after one sentence that says why. If it is denied, the button opens an explanation with a link to Settings, and typing still works. |
| 2 | Availability is checked before recording. A missing model shows its size when known and asks before downloading. The app never sends audio elsewhere because a model is missing. |
| 3 | Pressing gives a visible "Listening" state, and on the iPhone a haptic tick, within 300 ms when the model is installed. It shows only while the microphone is open; until then the line says "One moment", and a second press takes the wish back. After each wait on the way to the microphone the wish, the talk and the app in front are looked at again. Speech spoken before that state appears is not promised to be heard. |
| 4 | A press under 300 ms switches to tap mode: listening goes on until the next tap. The same control works in both modes with VoiceOver through a start and stop action. On a Mac the command "Start or Stop Talking" works as a tap; it has a menu item and, with L35b, its keys. |
| 5 | Partial text appears as it arrives, in the line over the field. Only a final result decides anything: when the recognition fails or takes longer than 4 seconds, the certain words go into the field with one sentence, and nothing is stopped, set or sent. |
| 6 | A turn ends on release, on the second tap, after 60 seconds without speech, or at 5 minutes. At the limits the text so far is kept and the owner is told. |
| 7 | An empty transcript sends nothing and shows "I did not hear anything". |
| 8 | Sliding away or tapping Cancel discards the words and the audio. |

### Sending
| # | Rule |
|---|---|
| 9 | By default the final text is added to the composer, where the owner can edit it and tap Send. With `sendOnRelease` on it is sent when the final text is ready, and "Undo" is offered for 3 seconds before it leaves the device. Until then the words lie in a place of their own on this device, sealed like unsent text, and no other device sees them. What is sent is exactly the words of the turn. If the composer holds anything, or anything is typed, attached or comes from another device before they go, the words are added to it and nothing is sent. Return while listening ends the listening first. Text in review is the thread's unsent text of L09a: it is saved on the device at once and reaches the other device by R-096. Tentative text is never saved or synced. |
| 10 | The text goes through the same function as typed text, with one new `clientOpId`. The block differs from a typed one only in `inputKind`. The daemon treats `spoken` like `typed`: owner origin, no taint, same run path. |
| 11 | "Remember that", "from now on", "always" and "never" in a transcript reach L12's matcher like typed words. Pasted and quoted ranges in the same message stay excluded. |
| 12 | Speech never approves anything. "Yes", "approve" or "send it" is a chat message. Approvals still need the card and Face ID or Touch ID. No approval, policy, limit, resume or purge control can be started by voice. Stopping by voice only takes away. |
| 13 | A secret spoken aloud is handled like one typed: the redactor applies and the app offers the secure form. |

### Speaking
| # | Rule |
|---|---|
| 14 | A reply is read aloud only on the device where the owner started that turn by speaking, when the setting allows it and the app is open and unlocked there. A background run is never read aloud, and the other device stays silent. Of a talk only the run that came of the spoken message is read. Without a field to be seen nobody listens and nothing is read. |
| 15 | Text is spoken by sentence, and only out of a finished block that the daemon has stored, after its look for secrets. Each block of a message is read once. The running text is never read. |
| 16 | Markdown is turned into plain speech: headings and list items as sentences, links by their text. Numbers of four or more digits, codes, code, tables, quoted text and addresses are never read, in any language. Each kind is named once in a reply: "There is a code in the text", "There is a table in the text". |
| 17 | Cards are announced by kind and never read: "There is a draft to check", "An approval is waiting", "There is a digest", "Permissions need renewing", "There is a question", followed by the question's prompt only. A kind without its own sentence is "There is something to check". Recipients, message bodies, codes and amounts stay silent. |
| 18 | "Headphones only" means sound that only the owner hears. Headphones by wire count at once. Over Bluetooth or USB a loudspeaker says of itself what headphones say, so there an answer is read only after the owner has once said of this very device that they wear it; until then the text is shown, and one line asks. Any change of the route or of its data source while speaking stops the speech first; then it is asked who hears it there. A route that cannot be told counts as a loudspeaker. |
| 19 | Pressing the button, tapping the message, "Stop speaking" or the setting "never" ends speech within 200 ms. The run goes on. |
| 20 | If a system voice for the locale is missing, the reply stays on screen and one line says so. |

### Interruptions and failures
| # | Case | Required result |
|---|---|---|
| 21 | The phone locks or the app leaves the foreground while listening | Recording stops at once. The final or stable text is saved as the thread's unsent text before the store closes. Nothing is sent, even with `sendOnRelease` on |
| 22 | The phone locks, the app leaves the foreground or protected data goes away while speaking | Speech stops at once and nothing of it is read later |
| 23 | The button or intent is used on a locked phone | The phone asks to unlock first. The microphone does not start on the Lock Screen |
| 24 | A call is in progress | The button is disabled with "Not available during a call" |
| 25 | A call or alarm begins while listening | As case 21, but the text stays in the composer |
| 26 | Another app takes the audio session | Stop, keep the text, show `interrupted` |
| 27 | No connection to the host | Listening works. The message waits in the outbox and shows "Waiting to send" |
| 28 | The connection drops after sending | The outbox resends with the same `clientOpId`; one message results. The reply is read aloud only if the connection was gone for at most 60 seconds by the clock, whether or not anything changed meanwhile, and the app is still open on that thread. A message that waited longer than that to be sent is answered in silence |
| 29 | The host is paused | The text is kept and the thread shows the paused state. Nothing is spoken as if it had worked |
| 30 | The app crashes while listening | At most the words since the last stable update are lost. The others stand in the field when the talk is opened again, and are not sent. No audio file is left behind |
| 31 | The speech model is removed by the system | Back to rule 2 |
| 32 | The microphone changes in mid-turn | Go on if the framework allows; otherwise treat as case 26 |

On a Mac "locks" also means sleep, a closed lid and a switch to another account, and "leaves the foreground" means that
the app is no longer the active one. Cases 23 to 25 and the haptic tick are the iPhone's (exception `talk-hardware`).
On a Mac a call in another app changes nothing unless the input device is lost, which is case 26.

### Audio handling
33. Audio lives in memory buffers only. It is never written to a file, attached to a message, logged or cached. Buffers
    are released when the turn ends.
34. Only the on-device analyser is used. No request class that can send audio to a server is linked. Neither app
    target has a background audio mode.
35. Transcripts do not appear in logs, crash data, the app group, notifications or the app-switcher picture.
36. The system's microphone indicator is on only in `listening` and `finishing`. The microphone is released within
    500 ms of the end of a turn.

### Stopping by voice, and the composer
37. **Stop by voice** (R-122). When a run is active in the thread and the whole final transcript equals an entry of
    L03's fixed list, in lower case and without punctuation, it is sent at once: no review, no Undo, whatever
    `sendOnRelease` says, and text already in the composer stays there. The app only decides to skip the review; the
    daemon decides what stops. "Stop at the bakery" is an ordinary message, and so is a stop word with no active run.
    While the run waits on a question, "stop" and "cancel" still stop it, and a softer word of the list is the answer.
    Without a live link it is not queued: the thread says "Not stopped: no connection" and the word is dropped.
38. **The composer's revision** (R-112). When a turn is over its words are an edit of the unsent text, behind whatever
    stands there by then, and name the `rev` that was shown when they were added. On a conflict both texts stay and the
    owner is offered the other one, as with typed text (L09a), so neither is lost. Send names the `composerRev` it was made from; only that revision is cleared, and words added on the other
    device meanwhile stay. A message sent by `sendOnRelease` from an empty composer names none.
39. **The settings are asked once and said, not looked for.** Under the reply to his first spoken turn on a device
    one line asks once: "Read answers aloud when you speak to me?" with "With headphones", "Always" and "No".
    After that a whole message, spoken or typed, that equals an entry of `shared/grammar/talk.<language>.json`
    ("read your answers aloud", "stop reading aloud", "only with headphones", "send when I let go", "ask me
    before sending", "speak slower", "speak faster") sets that setting on this device, answers with one line and
    "Undo", and is not sent to a bot. A sentence that holds more than the entry is an ordinary message. These
    change only how this device listens and speaks; none approves, sends or loosens anything, so rule 12 stands.
    `speechLocale` is never asked: it is the device's language, and when his last three typed messages in the
    thread were in another language that the device can transcribe, the button offers that language once in one
    line. The settings are also one sentence with pills under "Talking" (DESIGN.md section 9), not a list of
    switches.

### Live talk (R-679)
40. `LiveTalk` is beside `Talk` and uses the same `SpeechInput`, `SpeechOutput`, `AudioSessionController` and `TurnSink`.
    Only one of the two has the microphone. The button of rules 1 to 13 works as before while no live talk is on.
41. A sentence of the owner is over after 700 ms without a word, or after 2 seconds while it is loud around them. Its last
    words are made certain first, for at most 4 seconds.
42. `SoundRoom` listens and speaks with one engine, so that the system takes the voice of the bot out of what is heard.
    Speech is made into memory and never into a file.
43. After 4 seconds without an answer it says "One moment.", and after 45 seconds that it goes on also when the talk is
    closed. Three minutes in which nobody speaks end it.
44. `LiveTalk.firstWord` is the time from the last word of the owner to the first one of the answer. It has the pause of
    rule 41 in it.

## Files
| Path | Holds |
|---|---|
| `apps/shared/Packages/XinuSpeech/Sources/Core/` | protocols, `TalkSession`, sentence splitter, Markdown to speech |
| `apps/shared/Packages/XinuSpeech/Sources/System/` | adapters for the analyser and the synthesiser; with the two below, the only audio imports |
| `apps/ios/Platform/Speech/`, `apps/mac-client/Platform/Speech/` | `AudioSessionController` for each platform |
| `apps/shared/Packages/XinuSpeech/Tests/` | unit tests with fake input, output, audio events and clock |
| `apps/shared/Packages/XinuFeatures/Sources/Talk/` | the button, live transcript, settings, download prompt, the command; one registration for both apps |
| `apps/ios/UITests/TalkUITests.swift`, `apps/mac-client/UITests/TalkMacUITests.swift` | UI tests with the fake speech input |
| `apps/mac-client/project.yml` | the audio input entitlement and the sentence shown with the microphone request |
| `evals/live/speech-check.md` | the real-device checklist, with no device names |

Test audio is made for the tests by a person who agrees to publish it, or by the system's speech output. It holds no
real name, number or address.

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `TalkStateTests` | unit | every legal state change; press and release in quick succession; cancel in each state |
| `SamePathTests` | integration | new turn and turn during a run: typed and spoken versions of one sentence give the same request body apart from `clientOpId` and `inputKind`, `composerRev` included |
| `SpokenStopTests` | unit, integration | every entry of the list, with capitals and a full stop: one message at once and the run is cancelled, with `sendOnRelease` on and off; "stop at the bakery", no active run, a softer word while a run waits for an answer, and a pasted word go to review; "stop" and "cancel" end a waiting run too; offline: nothing is queued and the owner is told |
| `DictationRevisionTests` | integration | two clients: words dictated on one while the other types give both texts; Send clears only its own `rev`; a send with an older `rev` leaves the newer text |
| `SpokenRunTests` | integration | against the scripted server, a spoken request creates a run with `source = owner` and `attended = true` |
| `CaptureSpokenTests` | integration | a spoken "remember that" creates one fact with `origin = owner`; a pasted range beside it does not |
| `NoVoiceApprovalTests` | integration | "approve", "yes, send it" and "resume" create no decision request and use no approval key (ST-15) |
| `SpokenSecretTests` | integration | a spoken canary is replaced by a placeholder and the secure form is offered (ST-30) |
| `InterruptionTests` | unit | cases 21, 22, 25, 26 and 32, and on a Mac sleep, a closed lid, a lost input device and the app no longer active: text kept, nothing sent, microphone released |
| `TwoDeviceTalkTests` | integration | two clients on the scripted server: a reply to a turn spoken on one is not read aloud on the other; text in review on one arrives as unsent text on the other and neither text is lost; tentative text is never put |
| `OfflineSpokenTests` | integration | cases 27 and 28: one message after reconnect |
| `NoAudioLeavesTests` | integration | with a recording transport, a whole spoken turn asks for nothing and fills no field that the same turn typed does not, and its message is the one of `proto/fixtures/spoken-message.json`, which `daemon.spoken` gives to the real daemon |
| `NoAudioOnDiskTests` | integration | containers hold no new audio file after normal, cancelled and crashed turns |
| `BannedApiTests` | unit | a source scan finds no server-capable speech request, audio file writer or background audio mode in either app, no audio import outside the three folders of "Files", and in those no network, file, log or settings call |
| `SentenceStreamTests`, `ReplyReaderTests` | unit | what is never read, in several languages; each stored block once; only the run of the spoken message; 60 seconds by the clock |
| `CardSilenceTests` | unit | for each of the 14 card kinds the spoken line has none of the card's canary values |
| `RouteChangeTests` | unit | any change of the route or its data source stops speech first and never uses the loudspeaker; an unknown route counts as a loudspeaker; over Bluetooth nothing is read before the owner has said that they wear this device |
| `PermissionTests` | integration | denied microphone, missing model, unsupported language: typing works and the reason is shown |
| `SaidSettingsTests`, `AskedOnceTests` | unit, UI | Rule 39: each entry of the table as a whole message sets its setting, shows "Undo" and sends nothing; the same words inside a longer sentence are sent as a message; the question appears once on a device and never again after any answer; a thread in another language offers that language once |
| `daemon.spoken` | whole daemon | The daemon as `modules.ts` starts it, with the client package as the caller and the fake provider: one sentence sent as `spoken` and as `typed` gives the same request to the provider and a run of the owner that is attended; "stop" as a whole spoken message cancels the running run and "stop at the bakery" does not; a spoken "approve" beside an open approval card decides nothing; a spoken card number is in no stored message and in no request |
| `TalkAccessibilityTests` | integration | start, stop, cancel and send work with VoiceOver, Voice Control and the largest text, and on a Mac with the keyboard alone |

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `swift test` in `apps/shared/Packages/XinuSpeech`, for iOS and for macOS | Local | all unit tests pass on both |
| `mac.yml` | Pull request | integration and UI tests are green on the iOS 27 simulator and on macOS, those of L09, L25a and L35a included; the parity test and the entitlement test of L35 are green |
| `SamePathTests` and `SpokenRunTests` | Pull request | a spoken request reaches the same run path as a typed one |
| `NoAudioLeavesTests`, `NoAudioOnDiskTests`, `BannedApiTests` | Pull request | zero findings |
| Real phone, model installed, aeroplane mode on | Local | a 20-second request is transcribed, edited and queued; sent once when the connection returns |
| Real phone: lock, incoming call, headphones removed, Low Power Mode | Local | the results in cases 18, 21 and 25 |
| Real phone: release to final text, 10 turns of about 10 seconds | Local | median at or under 1 second; recorded, not a CI test |
| Real Mac, by the owner: a 20-second request with the built-in microphone, then with headphones; sleep while listening; headphones removed while speaking | Local | sent once; the text is kept and nothing is sent after sleep; speech stops and the loudspeaker stays silent; the microphone indicator goes out |

## Security requirements
| Id | How |
|---|---|
| SEC-007 | Only speech the owner starts in the unlocked app becomes owner input |
| SEC-036, SEC-037 | Speech cannot create or answer an approval; cards are announced, not acted on; a spoken stop word can only end a run |
| SEC-099 | Spoken owner text goes to the matcher as owner text; pasted and quoted ranges stay excluded |
| SEC-100, SEC-113 | Transcripts pass the same redactor as typed messages before they are stored or sent to a provider |
| SEC-117 | No transcript or audio in logs or crash data |
| SEC-126, SEC-161, SEC-162 | Unsent text sits in the protected store of each device, is wiped on unpair, and reaches the daemon only as L09a's unsent text, redacted like a message |
| SEC-164 | The Mac target gains the audio input entitlement and nothing else; L35's entitlement test changes in the same commit |

## Audit notes
1. Look for any way audio can leave memory: a debug recorder, a framework fallback to a server, a temporary file.
2. Lock the phone at each state of `TalkState`. See the microphone indicator, the saved text, and that nothing was sent.
3. Compare a spoken and a typed request. Any difference except `clientOpId` and `inputKind` is a finding.
4. Listen to what is spoken for an approval, a draft, a digest and a message that holds a one-time code.
5. Break `stopNow()` and confirm that `RouteChangeTests` fails.

## Defaults for open points
| Point | Default |
|---|---|
| Position of the button | right of the composer; becomes Send when there is text |
| Transcriber preset | the one that reports partial results with punctuation |
| System voice | the best installed voice for the locale; the owner can pick another installed one |
| Audio session while listening | record, other audio paused, resumed after the turn; on a Mac other audio is left alone |
| A private route on a Mac | headphones by wire, as the system reports the output device; a Bluetooth device after the owner has said that they wear it; anything else is a loudspeaker |
| A second press while text is in review | adds to the text, with a space, under rule 38 |
| How the app has the list of stop words | generated into `XinuProtocol` from L03's one list, so app and daemon cannot differ |
