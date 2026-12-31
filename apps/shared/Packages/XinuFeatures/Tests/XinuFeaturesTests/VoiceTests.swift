import Foundation
import Look
import Testing
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct SamePathTests {
  @Test func aSpokenMessageDiffersFromATypedOneOnlyInItsKind() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    booth.model.text = "The boat at noon"
    await booth.model.send()
    try await eventually("typed") { await booth.said().count == before + 1 }
    // The talk has a card that waits for the owner, so one task of it is always open.
    try await eventually("answered") { booth.reply("Noted: The boat at noon") }

    try await booth.say("The boat at noon")
    #expect(booth.model.text == "The boat at noon", "it waits in the field")
    #expect(await booth.said().count == before + 1, "nothing goes by itself")
    await booth.model.send()
    try await eventually("spoken") { await booth.said().count == before + 2 }

    let blocks = await booth.said().suffix(2).map(\.blocks)
    func text(_ kind: TextBlock.InputKind) -> [MessageBlock] {
      [.text(TextBlock(text: "The boat at noon", inputKind: kind))]
    }
    #expect(blocks == [text(.typed), text(.spoken)])
    #expect(!booth.model.composer.isSpoken, "the next words are typed again")
  }

  @Test func theWordsOfATurnStandBehindWhatIsInTheFieldWhenItEnds() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    booth.model.text = "For Friday:"
    booth.voice.talk.toggle()
    try await eventually("it listens") { booth.voice.talk.state == .listening }
    booth.input.hears("two tickets")
    try await eventually("it is kept") { try await booth.aside() == "two tickets" }
    #expect(booth.model.text == "For Friday:")
    booth.model.text = "For Friday by train:"
    booth.voice.talk.toggle()
    try await eventually("both") { booth.model.text == "For Friday by train: two tickets" }
    #expect(!booth.voice.talk.isLeaving, "the owner sends what they wrote themselves")
    try await eventually("they are nowhere else") { try await booth.aside().isEmpty }

    booth.voice.talk.toggle()
    try await eventually("it listens") { booth.voice.talk.state == .listening }
    booth.input.hears("and back")
    try await eventually("it is kept") { try await booth.aside() == "and back" }
    booth.voice.talk.cancel()
    try await eventually("it is gone") { try await booth.aside().isEmpty }
    #expect(booth.model.text == "For Friday by train: two tickets")
    #expect(await booth.said().count == before)
  }

  /// The words of a turn that ends under the lock belong to what is secret, so they wait in the field for it.
  @Test func aTurnDoesNotGoByItselfUnderTheLock() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    booth.model.composer.isLocked = true
    booth.voice.settings.values.sendOnRelease = true
    try await booth.say("The Wi-Fi is")
    #expect(!booth.voice.talk.isLeaving)
    #expect(booth.model.text == "The Wi-Fi is" && booth.voice.sends == 0)
    #expect(await booth.voice.field?.send("The Wi-Fi is", heard: .button) == false)
    #expect(await booth.said().count == before)
  }

  /// The owner opens the lock while a turn is about to go by itself.
  @Test func theLockHoldsATurnThatWasAboutToGo() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    try await booth.say("The Wi-Fi is")
    #expect(booth.voice.talk.isLeaving)
    booth.model.composer.isLocked = true
    try await eventually("it waits in the field") { booth.model.text == "The Wi-Fi is" }
    #expect(!booth.voice.talk.isLeaving && booth.voice.sends == 0)
    #expect(await booth.said().count == before)
  }

  @Test func whatGoesWhenTheButtonIsLetGoIsOneMessage() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    try await booth.say("The boat at noon")
    #expect(booth.voice.talk.isLeaving)
    #expect(TalkPrompt.now(booth.voice) == .leaving("The boat at noon"))
    #expect(booth.model.text.isEmpty, "other devices see the field")
    try await eventually("it went") { await booth.said().count == before + 1 }
    #expect(
      await booth.said().last?.blocks == [
        .text(TextBlock(text: "The boat at noon", inputKind: .spoken, heard: .button))
      ])
    try await eventually("it is over") { booth.voice.sends == 1 }
    #expect(booth.model.text.isEmpty)
    #expect(try await booth.aside().isEmpty)
    // The record of the message does not say which run came of it, so the answer of the daemon has to.
    let run = await booth.said().last?.runId
    try await eventually("its run is known") { await booth.run() == run && run != nil }
  }

  @Test func whatIsTypedBeforeItGoesEndsTheSendingByItself() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    try await booth.say("The boat at noon")
    #expect(booth.voice.talk.isLeaving)
    booth.model.text = "Ask Ana first."
    try await eventually("both are in the field") {
      booth.model.text == "Ask Ana first. The boat at noon"
    }
    #expect(!booth.voice.talk.isLeaving && booth.voice.sends == 0)
    #expect(await booth.said().count == before)
  }

  /// The app ended while somebody spoke.
  @Test func whatACrashLeftComesBackIntoTheFieldAndIsNotSent() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    booth.voice.close(booth.model)
    booth.model.text = "For Friday:"
    try await booth.workspace.store.type(
      UnsentText(text: "two tickets", ranges: [], attachments: []),
      in: Dictated.place(for: booth.model.id))
    #expect(try await booth.workspace.store.leftOvers().isEmpty, "it is no talk of its own")
    booth.voice.open(booth.model)
    try await eventually("they are back") { booth.model.text == "For Friday: two tickets" }
    try await eventually("and nowhere else") { try await booth.aside().isEmpty }
    #expect(await booth.said().count == before)
  }
}

@MainActor @Suite struct SpokenStopTests {
  @Test func aStopWordGoesAtOnceAndLeavesTheFieldAlone() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.text = "wait"
    await booth.model.send()
    try await eventually("it works") { booth.model.content.run?.state == .running }
    booth.model.text = "And later"
    try await booth.say("Stop")
    try await eventually("it ended") { booth.model.content.run?.isActive != true }
    #expect(booth.model.text == "And later")
    #expect(!booth.model.composer.isSpoken, "these words were typed")
  }

  @Test func aSentenceWithTheWordInItWaitsInTheField() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.text = "wait"
    await booth.model.send()
    try await eventually("it works") { booth.model.content.run?.state == .running }
    try await booth.say("Stop at the bakery")
    #expect(booth.model.text == "Stop at the bakery")
    #expect(booth.model.content.run?.isActive == true)
  }

  @Test func withoutAConnectionNothingWaitsToStop() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.text = "wait"
    await booth.model.send()
    try await eventually("it works") { booth.model.content.run?.state == .running }
    await booth.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the line is gone") { !booth.workspace.link.isLive }
    try await booth.say("Stop")
    try await eventually("it is said") { booth.voice.talk.note == .notStopped }
    #expect(booth.model.text.isEmpty)
    #expect(try await booth.workspace.store.outbox().isEmpty)
  }
}

@MainActor @Suite struct OfflineSpokenTests {
  @Test func whatWasSaidWithoutAConnectionGoesOnceWhenItIsBack() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    await booth.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the line is gone") { !booth.workspace.link.isLive }
    try await booth.say("The boat at noon")
    #expect(booth.model.text == "The boat at noon", "listening needs no connection")
    await booth.model.send()
    try await eventually("it waits") { try await booth.workspace.store.outbox().count == 1 }
    #expect(await booth.said().count == before)
    await booth.demo.daemon.turn { $0.unreachable = nil }
    try await eventually("it went") { await booth.said().count == before + 1 }
    try await eventually("nothing waits") { try await booth.workspace.store.outbox().isEmpty }
    let went = await booth.said().dropFirst(before).map(\.blocks)
    #expect(went == [[.text(TextBlock(text: "The boat at noon", inputKind: .spoken))]])
  }
}

@MainActor @Suite struct NoAudioLeavesTests {
  /// What the real microphone hears never comes this far: `BannedApiTests` keeps sound in the package for speech. Here
  /// a spoken turn asks the daemon for nothing that a typed one does not, and all that differs is one word.
  @Test func aWholeTurnByVoiceSendsWhatATypedOneSends() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let words = "The boat at noon"
    var turns: [[Request]] = []
    for isSpoken in [false, true] {
      let before = await booth.demo.daemon.seen.count
      if isSpoken { try await booth.say(words) } else { booth.model.text = words }
      let unsent = "/state/unsent:\(booth.model.id)"
      try await eventually("the other devices have it") {
        await booth.demo.daemon.seen.dropFirst(before).contains {
          $0.method == "PUT" && $0.path == unsent
        }
      }
      let replies = booth.replies(words)
      await booth.model.send()
      try await eventually("answered") {
        booth.voice.hear()
        return booth.replies(words) == replies + 1
      }
      if isSpoken { try await eventually("read") { !booth.output.said.isEmpty } }
      turns.append(
        try await booth.demo.daemon.seen.dropFirst(before).filter { !$0.body.isEmpty }.map {
          Request(
            method: $0.method, path: $0.path,
            body: try JSONDecoder().decode(JSONValue.self, from: $0.body))
        })
    }
    let (typed, spoken) = (turns[0], turns[1])
    let known = typed.reduce(into: Set<String>()) { $0.formUnion($1.places) }
    for request in spoken {
      #expect(request.places.isSubset(of: known), "\(request.places.subtracting(known))")
    }
    let sent = [typed, spoken].map { turn in
      turn.filter { $0.path.hasSuffix("/messages") }.compactMap(\.blocks)
    }
    let wanted = try Self.fixture()
    #expect(sent[1] == [wanted])
    #expect(sent[0] == [Self.typed(wanted)])
  }

  private struct Request {
    let method: String
    let path: String
    let body: JSONValue

    /// Each place in the body that has a value.
    var places: Set<String> {
      var all: Set<String> = []
      func walk(_ value: JSONValue, _ place: String) {
        switch value {
        case .object(let fields): for (key, value) in fields { walk(value, "\(place).\(key)") }
        case .array(let values): for value in values { walk(value, "\(place)[]") }
        default: all.insert(place)
        }
      }
      walk(body, "\(method) \(path) ")
      return all
    }

    var blocks: JSONValue? {
      if case .object(let fields) = body { fields["blocks"] } else { nil }
    }
  }

  /// `daemon/test/runtime/spoken.test.ts` gives the same to the real daemon.
  private static func fixture() throws -> JSONValue? {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appending(path: "proto/fixtures/spoken-message.json"))
    guard case .object(let fields) = try JSONDecoder().decode(JSONValue.self, from: data) else {
      return nil
    }
    return fields["blocks"]
  }

  private static func typed(_ blocks: JSONValue?) -> JSONValue? {
    guard case .array(let all)? = blocks else { return nil }
    return .array(
      all.map { block in
        guard case .object(var fields) = block else { return block }
        fields["inputKind"] = .string(TextBlock.InputKind.typed.rawValue)
        return .object(fields)
      })
  }
}

@MainActor @Suite struct SaidToTheDeviceTests {
  @Test(arguments: [true, false])
  func aSettingIsSetAndGoesToNoBot(isTyped: Bool) async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    if isTyped {
      booth.model.text = "Read your answers aloud."
      #expect(booth.voice.take(typed: booth.model.composer))
    } else {
      try await booth.say("Read your answers aloud.")
    }
    #expect(booth.voice.settings.values.speakReplies == .always)
    #expect(booth.model.text.isEmpty)
    #expect(booth.voice.told?.words == "Answers are read aloud when you speak")
    booth.voice.undo()
    #expect(booth.voice.settings.values == TalkValues())
    #expect(await booth.said().count == before)
  }

  @Test func aLongerSentenceAndAPastedOneAreMessages() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let composer = booth.model.composer
    composer.text = "Speak slower when you call the office"
    #expect(!booth.voice.take(typed: composer))
    composer.text = "speak slower"
    composer.edited(
      TextChange(
        range: NSRange(location: 0, length: 0), replacement: "speak slower", isPasted: true))
    #expect(!booth.voice.take(typed: composer))
    #expect(booth.voice.settings.values == TalkValues())
  }
}

@MainActor @Suite struct ReadAloudTests {
  @Test func onlyTheReplyToASpokenMessageIsReadAndAskedAboutOnce() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.text = "typed"
    await booth.model.send()
    try await eventually("answered") { booth.reply("Noted: typed") }
    booth.voice.hear()
    #expect(booth.output.said.isEmpty && !booth.voice.asksToRead)

    try await booth.say("spoken")
    await booth.model.send()
    try await eventually("answered") {
      booth.voice.hear()
      return booth.reply("Noted: spoken")
    }
    booth.voice.hear()
    try await eventually("read") { booth.output.said == ["Noted: spoken"] }
    #expect(booth.output.sentences.first?.voice == booth.voice.voice(of: "poppy")?.id)
    #expect(booth.voice.asksToRead)
    booth.voice.reads(.off)
    #expect(!booth.voice.asksToRead && booth.voice.settings.values.hasAsked)
  }

  /// The first answer waits for the word of the owner and is read then. A loudspeaker stays silent.
  @Test(arguments: [true, false])
  func overBluetoothTheOwnerSaysOnceWhetherTheyWearIt(isWorn: Bool) async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let device = SoundDevice(id: "aa", name: "Ears")
    booth.audio.plays(over: .unsure(device))
    booth.voice.reads(.headphones)
    try await booth.say("spoken")
    await booth.model.send()
    try await eventually("it asks") {
      booth.voice.hear()
      return booth.reply("Noted: spoken") && booth.voice.asksWorn == device
    }
    #expect(TalkPrompt.now(booth.voice) == .worn(device))
    #expect(booth.output.said.isEmpty, "others could hear it")
    booth.voice.says(isWorn: isWorn, device)
    #expect(booth.voice.asksWorn == nil)
    if isWorn {
      try await eventually("it is read") { booth.output.said == ["Noted: spoken"] }
    }
    #expect(booth.voice.talk.unsaid == nil, "and is not asked again")
    #expect(isWorn || booth.output.said.isEmpty)
  }

  @Test func aTalkThatLeavesTheScreenIsQuiet() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.talk.toggle()
    try await eventually("it listens") { booth.audio.isListening }
    booth.input.hears("half a sen")
    try await eventually("it is kept") { try await booth.aside() == "half a sen" }
    #expect(booth.model.text.isEmpty)
    booth.voice.close(booth.model)
    try await eventually("the microphone is free") { !booth.audio.isListening && !booth.input.isOn }
    #expect(booth.model.text == "half a sen")
    #expect(booth.voice.field == nil)
  }
}

/// A live talk goes the way of every other message. An approval waits in the talk of the booth, so the bot counts as at work
/// there from the beginning, and a talk that hears the owner is not always in their turn.
@MainActor @Suite struct LiveVoiceTests {
  private func begin(_ booth: Booth) async throws -> LiveTalk {
    let live = try #require(booth.voice.live)
    booth.voice.toggleLive()
    try await eventually("it listens") { live.isHearing }
    return live
  }

  @Test func whatIsSaidIsAnOrdinarySpokenMessageAndItsAnswerIsHeard() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    let live = try await begin(booth)
    booth.room.hears("The boat", " at noon")
    try await eventually("it is shown") { live.said == "The boat at noon" }
    #expect(booth.model.text.isEmpty, "other devices see the field")
    try await eventually("it went") { await booth.said().count == before + 1 }
    #expect(
      await booth.said().last?.blocks == [
        .text(TextBlock(text: "The boat at noon", inputKind: .spoken, heard: .worn))
      ])
    try await eventually("it is read") {
      booth.voice.hear()
      return booth.aloud.said.joined(separator: " ").contains("Noted: The boat at noon")
    }
    #expect(live.firstWord != nil && booth.output.said.isEmpty)
    #expect(!booth.voice.asksToRead, "whoever talks live has said that they want to hear it")
    booth.voice.toggleLive()
    try await eventually("it is over") { !live.isOn }
    try await eventually("the microphone is free") {
      !booth.room.isOn && booth.audio.speaksInCall == nil
    }
  }

  @Test func afterTheEndTheWorkGoesOnInSilence() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.reads(.always)
    let live = try await begin(booth)
    booth.room.hears("The boat at noon")
    try await eventually("it is heard") { live.said == "The boat at noon" }
    booth.voice.toggleLive()
    try await eventually("it is over") { !live.isOn }
    try await eventually("it is answered") { booth.reply("Noted: The boat at noon") }
    booth.voice.hear()
    #expect(booth.aloud.said.isEmpty && booth.output.said.isEmpty)
    // The next turn by the button is read as the owner has it.
    try await booth.say("And back")
    await booth.model.send()
    try await eventually("it is read") {
      booth.voice.hear()
      return booth.output.said.joined(separator: " ").contains("Noted: And back")
    }
  }

  @Test func aPageOverTheTalkHoldsItAndLeavingEndsIt() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let live = try await begin(booth)
    booth.voice.cover(booth.model)
    #expect(live.state == .held(.covered) && booth.voice.field != nil)
    booth.voice.open(booth.model)
    try await eventually("it goes on") { live.isHearing }
    booth.room.hears("half a sen")
    try await eventually("it is heard") { !live.said.isEmpty }
    booth.voice.close(booth.model)
    #expect(!live.isOn && booth.voice.field == nil)
    try await eventually("it is in the field") { booth.model.text == "half a sen" }
  }

  @Test func theLockTakesNoLiveTalk() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.composer.isLocked = true
    booth.voice.toggleLive()
    #expect(booth.voice.live?.isOn == false && booth.room.starts == 0)
  }

  @Test func theSystemStartsItAndTheMenuEndsIt() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let command = TalkCommand()
    command.startLive()
    booth.voice.follow(command)
    try await eventually("it listens") { booth.voice.live?.isHearing == true }
    command.startLive()
    booth.voice.follow(command)
    command.start()
    booth.voice.follow(command)
    #expect(booth.voice.live?.isHearing == true && !booth.voice.talk.state.isHearing)
    command.startOrStopLive()
    booth.voice.follow(command)
    try await eventually("it is over") { booth.voice.live?.isOn == false }
  }

  @Test func theSignNamesWhoeverSaysMost() {
    let sign = EarSign()
    #expect(sign.first == nil)
    sign.set(.live, true)
    #expect(sign.first == .live)
    sign.set(.live, false)
    #expect(sign.first == nil)
  }
}

@MainActor @Suite struct TalkCommandTests {
  @Test func aWishIsTakenOnceAndGrowsOld() {
    let (command, now) = (TalkCommand(), Date(timeIntervalSince1970: 1_800_000_000))
    command.start(at: now)
    #expect(command.take(at: now.addingTimeInterval(60))?.onlyStarts == true)
    #expect(command.take(at: now.addingTimeInterval(60)) == nil)
    command.start(at: now)
    #expect(command.take(at: now.addingTimeInterval(TalkCommand.holds)) == nil)
    command.startOrStop(at: now)
    #expect(command.take(at: now.addingTimeInterval(1))?.onlyStarts == false)
    // From the menu it is for the talk that is there, and starts nothing in the one that comes next.
    command.startOrStop(at: now)
    #expect(command.take(at: now.addingTimeInterval(TalkCommand.holdsMenu)) == nil)
    #expect(command.wish == nil)
  }

  @Test func theMenuStopsAndTheSystemOnlyStarts() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let command = TalkCommand()
    command.start()
    booth.voice.follow(command)
    try await eventually("it listens") { booth.voice.talk.state == .listening }
    command.start()
    booth.voice.follow(command)
    #expect(booth.voice.talk.state == .listening)
    booth.input.hears("the boat")
    try await eventually("it is heard") { booth.voice.talk.heard.stable == "the boat" }
    command.startOrStop()
    booth.voice.follow(command)
    try await eventually("it stopped") { booth.voice.talk.state == .review("the boat") }
  }
}

@MainActor @Suite struct TalkLanguageTests {
  private func message(_ text: String, _ kind: TextBlock.InputKind = .typed) -> MessageRecord {
    MessageRecord(
      id: "msg_\(UUID().uuidString)", threadId: "thr_1", role: .owner, source: .owner,
      blocks: [.text(TextBlock(text: text, inputKind: kind))], origin: .owner, createdAt: 1)
  }
  private let german = [
    "Wann fährt morgen der erste Zug nach Hamburg?", "Ich brauche noch zwei Plätze am Fenster.",
    "Bitte schreib mir, sobald du etwas gefunden hast.",
  ]

  @Test func threeMessagesInAnotherLanguageOfferIt() {
    let english = Locale(identifier: "en-US")
    #expect(TalkLanguage.other(than: english, in: german.map { message($0) }) == "de")
    let own = Locale(identifier: "de-DE")
    #expect(TalkLanguage.other(than: own, in: german.map { message($0) }) == nil)
    #expect(TalkLanguage.other(than: english, in: german.prefix(2).map { message($0) }) == nil)
    #expect(
      TalkLanguage.other(than: english, in: german.map { message($0, .pasted) }) == nil)
    let mixed = german.map { message($0) } + [message("Please book the early train for me.")]
    #expect(TalkLanguage.other(than: english, in: mixed) == nil)
  }
}
