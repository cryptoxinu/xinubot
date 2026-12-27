import Foundation
import Look
import Testing
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuSync

@testable import XinuFeatures

/// A talk of the invented daemon with a microphone that hears what the test says.
@MainActor
private final class Booth {
  let demo: Demo
  let workspace: Workspace
  let model: ThreadModel
  let input = FakeSpeechInput()
  let output = FakeSpeechOutput()
  let audio = FakeAudio()
  let voice: Voice
  private var works: [Task<Void, Never>] = []

  init() async throws {
    (demo, workspace) = try await open()
    var found: ThreadId?
    for await content in workspace.store.observeRoster() {
      found = content.threads.first { $0.thread.bot == "poppy" }?.id
      if found != nil { break }
    }
    let model = ThreadModel(try #require(found), workspace: workspace)
    self.model = model
    let defaults = try #require(UserDefaults(suiteName: "voice-\(UUID().uuidString)"))
    voice = Voice(
      TalkGear(
        input: input, output: output, voices: output, audio: audio, microphone: audio,
        openSettings: {}),
      TalkSettings(device: workspace.deviceId, defaults: defaults), workspace.deviceId)
    works.append(Task { await model.follow() })
    try await eventually("loaded") { model.isLoaded && model.content.thread != nil }
    voice.open(model)
    voice.hear()
  }

  func leave() {
    voice.close(model)
    for work in works { work.cancel() }
  }

  /// One whole turn: the button, the words, the button.
  func say(_ words: String) async throws {
    voice.talk.toggle()
    try await eventually("it listens") { self.voice.talk.state == .listening }
    input.hears(words)
    try await eventually("it is heard") { self.voice.talk.heard.stable == words }
    voice.talk.toggle()
    try await eventually("the turn is over") { !self.voice.talk.state.isHearing }
  }

  func said() async -> [MessageRecord] {
    let id = model.id
    return await demo.daemon.messages.filter { $0.threadId == id && $0.role == .owner }
  }

  func reply(_ words: String) -> Bool {
    model.content.messages.contains { message in
      message.role == .bot
        && message.blocks.contains {
          if case .text(let text) = $0 { text.text == words } else { false }
        }
    }
  }
}

@MainActor @Suite struct SamePathTests {
  @Test func aSpokenMessageDiffersFromATypedOneOnlyInItsKind() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    booth.model.text = "The boat at noon"
    await booth.model.send()
    try await eventually("typed") { await booth.said().count == before + 1 }
    try await eventually("answered") { booth.model.content.run?.isActive != true }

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

  @Test func whatWasTypedStaysInFrontAlsoWhenItChangesMeanwhile() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.model.text = "For Friday:"
    booth.voice.talk.toggle()
    try await eventually("it listens") { booth.voice.talk.state == .listening }
    booth.input.hears("two tickets")
    try await eventually("in the field") { booth.model.text == "For Friday: two tickets" }
    booth.model.text = "For Friday: three tickets"
    booth.input.hears("two tickets by the window")
    try await eventually("both") {
      booth.model.text == "For Friday: three tickets by the window"
    }
    booth.voice.talk.cancel()
    #expect(booth.model.text == "For Friday: three tickets", "only words of this turn go")
  }

  @Test func whatGoesWhenTheButtonIsLetGoIsOneMessage() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    booth.voice.settings.values.sendOnRelease = true
    let before = await booth.said().count
    try await booth.say("The boat at noon")
    #expect(booth.voice.talk.isLeaving)
    #expect(TalkPrompt.now(booth.voice) == .leaving)
    try await eventually("it went") { await booth.said().count == before + 1 }
    #expect(booth.model.text.isEmpty && booth.voice.sends == 1)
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
  /// What the real microphone hears never comes this far: `BannedApiTests` keeps sound in the package for speech.
  @Test func aWholeTurnByVoiceSendsNothingButText() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.demo.daemon.seen.count
    try await booth.say("The boat at noon")
    await booth.model.send()
    try await eventually("answered") {
      booth.voice.hear()
      return booth.reply("Noted: The boat at noon")
    }
    try await eventually("read") { !booth.output.said.isEmpty }
    let seen = await booth.demo.daemon.seen.dropFirst(before)
    #expect(seen.contains { $0.method == "POST" && $0.path.hasSuffix("/messages") })
    for request in seen where !request.body.isEmpty {
      let body = String(decoding: request.body, as: UTF8.self)
      #expect((try? JSONDecoder().decode(JSONValue.self, from: request.body)) != nil)
      #expect(!body.lowercased().contains("audio"), "\(request.method) \(request.path)")
    }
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
    try await eventually("in the field") { booth.model.text == "half a sen" }
    booth.voice.close(booth.model)
    try await eventually("the microphone is free") { !booth.audio.isListening && !booth.input.isOn }
    #expect(booth.model.text == "half a sen")
    #expect(booth.voice.field == nil)
  }

  @Test func onlyTheEndOfASentenceIsWorthALook() {
    #expect(!Voice.endsSentence("It", "It is"))
    #expect(Voice.endsSentence("It is", "It is. A"))
    #expect(Voice.endsSentence("It is.", "It is. A"))
    #expect(!Voice.endsSentence("It is. A", "It is. A boat"))
    #expect(Voice.endsSentence("It is", nil))
    #expect(!Voice.endsSentence(nil, nil))
  }
}

@MainActor @Suite struct TalkCommandTests {
  @Test func aWishIsTakenOnceAndGrowsOld() {
    let (command, now) = (TalkCommand(), Date(timeIntervalSince1970: 1_800_000_000))
    command.start(at: now)
    #expect(command.take(at: now.addingTimeInterval(60))?.onlyStarts == true)
    #expect(command.take(at: now.addingTimeInterval(60)) == nil)
    command.startOrStop(at: now)
    #expect(command.take(at: now.addingTimeInterval(TalkCommand.holds)) == nil)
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
