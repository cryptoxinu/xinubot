import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

private let both = [WakeName(bot: "xinu", name: "Xinu"), WakeName(bot: "mara", name: "Mara")]

@MainActor
private final class Light { var isOn = false }

/// A Mac with a room in which the test speaks. Each number is a word.
@MainActor
private final class Study {
  let source = FakeMeetingSource()
  let writer: FakeNameWriter
  let reader = FakeCallReader()
  let audio: FakeAudio
  let sign = EarSign()
  let options = WakeOptions(defaults: nil)
  let desk: WakeDesk
  private(set) var calls: [WakeCall] = []
  /// On for as long as the system may not put the app to rest.
  let light = Light()
  /// What becomes of a call.
  var opens = true

  init(_ audio: FakeAudio = FakeAudio(), _ availability: SpeechAvailability = .ready) {
    writer = FakeNameWriter(
      [9_001: "Xinu", 9_002: "read me", 9_003: "the news", 9_004: "Mara"], availability)
    self.audio = audio
    let (light, options, sign) = (light, options, sign)
    desk = WakeDesk(
      gear: WakeGear(
        source: source, writer: writer, reader: reader, microphone: audio, openSettings: {},
        staysAwake: { light.isOn = $0 }),
      options: options, sign: sign, clock: QuickClock(times: 10),
      locale: { Locale(identifier: "en_US") })
    desk.onCall = { [weak self] call in
      guard let self else { return false }
      self.calls.append(call)
      return self.opens
    }
    desk.start()
  }

  func says(_ words: Int16...) {
    for word in words { for _ in 0..<3 { source.hears(word, for: 0.2, until: Date()) } }
  }
  func isQuiet(_ seconds: Double = 3) {
    for _ in 0..<Int(seconds * 5) { source.hears(0, for: 0.2, until: Date()) }
  }

  func listens() async throws {
    try await eventually("it listens") { self.desk.state == .listening && self.source.isOn }
  }
}

@MainActor @Suite(.timeLimit(.minutes(5))) struct WakeTests {
  @Test func nobodyListensUntilTheOwnerSwitchesItOn() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.again()
    try await Task.sleep(for: .milliseconds(50))
    #expect(study.desk.state == .off && study.source.starts.isEmpty && study.sign.first == nil)
    study.desk.set("mara", true)
    try await study.listens()
    #expect(study.sign.first == .wake && study.light.isOn)
    #expect(study.desk.has("mara") && !study.desk.has("xinu"))
    study.desk.set(all: false)
    try await eventually("the microphone is free") { !study.source.isOn }
    #expect(study.desk.state == .off && study.sign.first == nil && !study.light.isOn)
  }

  @Test func aCallOpensTheTalkWithWhatWasSaid() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    study.isQuiet(1)
    study.says(9_001)
    try await eventually("the sign says that it heard") { study.sign.first == .called }
    study.says(9_002, 9_003)
    try await eventually("it is written") { study.writer.heard >= 9 }
    study.isQuiet()
    try await eventually("the talk opens") {
      study.calls == [WakeCall(bot: "xinu", words: "read me the news")]
    }
    #expect(!study.source.isOn, "the talk has the microphone to itself")
    study.sign.set(.live, true)
    try await eventually("it rests") { study.desk.state == .waiting(.busy) }
    study.sign.set(.live, false)
    try await study.listens()
    #expect(study.desk.lost == nil && study.source.starts.count == 2)
    #expect(study.reader.asked == ["Xinu: read me the news"])
  }

  /// Somebody speaks about a bot, or a film does.
  @Test func wordsThatAskForNothingAreNoMessage() async throws {
    let study = Study()
    study.reader.answers(false)
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    study.says(9_001)
    try await eventually("heard") { study.sign.first == .called }
    study.says(9_003)
    try await eventually("it is written") { study.writer.heard >= 6 }
    study.isQuiet()
    try await eventually("they are handed over") {
      study.calls == [WakeCall(bot: "xinu", words: "the news", asks: false)]
    }
    // No talk takes the microphone, so it listens for the names again.
    try await study.listens()
  }

  @Test func onlyTheNamesThatAreSwitchedOnWake() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.set("mara", true)
    try await study.listens()
    study.says(9_001)
    study.isQuiet()
    try await eventually("it is written") { study.writer.writes == 1 && !study.writer.isWriting }
    #expect(study.writer.names == ["Mara"])
    study.says(9_004)
    study.isQuiet()
    try await eventually("she is called") { study.calls == [WakeCall(bot: "mara")] }
  }

  @Test func wordsThatLedNowhereAreShown() async throws {
    let study = Study()
    study.opens = false
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    study.says(9_001)
    try await eventually("heard") { study.sign.first == .called }
    study.says(9_002)
    try await eventually("it is written") { study.writer.heard >= 6 }
    study.isQuiet()
    try await eventually("they are there") { study.desk.lost == "read me" }
    try await study.listens()
  }

  @Test func aMeetingATalkASleepAndALockHaveTheMicrophoneToThemselves() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    let holds: [((Bool) -> Void, WakeDesk.Why)] = [
      ({ study.sign.set(.meeting, $0) }, .busy), ({ study.sign.isTalking = $0 }, .busy),
      ({ study.desk.hold(.asleep, $0) }, .away), ({ study.desk.hold(.locked, $0) }, .away),
      ({ study.desk.hold(.otherAccount, $0) }, .away),
    ]
    for (hold, why) in holds {
      hold(true)
      try await eventually("it rests") {
        study.desk.state == .waiting(why) && !study.source.isOn
      }
      #expect(!study.sign.ears.contains(.wake) && !study.light.isOn)
      hold(false)
      try await study.listens()
    }
  }

  @Test func itAsksForTheMicrophoneAndTakesANo() async throws {
    let study = Study(FakeAudio(permission: .notAsked, allows: false))
    study.desk.know(both)
    #expect(study.audio.permission == .notAsked, "nobody is asked before it is switched on")
    study.desk.set(all: true)
    try await eventually("refused") { study.desk.state == .stuck(.refused) }
    #expect(study.source.starts.isEmpty && !study.light.isOn)
  }

  @Test func aMacThatCannotWriteItDownSaysSo() async throws {
    let study = Study(FakeAudio(), .unsupportedLocale)
    study.desk.know(both)
    study.desk.set(all: true)
    try await eventually("said") { study.desk.state == .stuck(.unsupported) }
    study.writer.becomes(.ready)
    study.desk.again()
    try await study.listens()
  }

  @Test func soundThatBreaksOffIsTriedAnew() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    study.source.breaksOff()
    try await eventually("it began again") {
      study.source.starts.count == 2 && study.desk.state == .listening
    }
  }

  @Test func theEndOfThePairingForgetsTheNames() async throws {
    let study = Study()
    study.desk.know(both)
    study.desk.set(all: true)
    try await study.listens()
    study.desk.forget()
    try await eventually("nobody listens") { !study.source.isOn }
    #expect(!study.desk.isOn && study.desk.state == .off)
    study.desk.set(all: true)
    #expect(study.desk.state == .waiting(.noNames))
  }

  @Test func whatLiesOpenOnTheMacNamesNoBot() throws {
    let name = "wake-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let options = WakeOptions(defaults: defaults)
    options.set("mara", true, of: ["mara", "xinu"])
    let kept = try #require(defaults.data(forKey: "wake"))
    #expect(!String(decoding: kept, as: UTF8.self).contains("mara"))
    let again = WakeOptions(defaults: defaults)
    #expect(again.has("mara") && !again.has("xinu"))
    again.set(all: true)
    again.set("mara", false, of: ["mara", "xinu"])
    #expect(!again.has("mara") && again.has("xinu") && again.isOn)
  }
}

/// From the name to the talk.
@MainActor @Suite(.serialized) struct CalledTalkTests {
  @Test func aCalledBotAnswersToWhatWasSaid() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let command = TalkCommand()
    command.startLive(in: "thr_other", saying: "not here")
    booth.voice.follow(command)
    #expect(booth.voice.live?.isOn == false && command.wish != nil, "it waits for its own talk")
    command.startLive(in: booth.model.id, saying: "when does the boat go")
    booth.voice.follow(command)
    try await eventually("it goes as a message of the owner") {
      await booth.said().last?.blocks.contains {
        if case .text(let text) = $0 { text.text == "when does the boat go" } else { false }
      } == true
    }
    #expect(booth.voice.live?.isOn == true && command.wish == nil)
    #expect(
      await booth.said().last?.blocks == [
        .text(TextBlock(text: "when does the boat go", inputKind: .spoken, heard: .name))
      ])
  }

  @Test func wordsThatAskForNothingStandInTheFieldAndNobodyListens() async throws {
    let booth = try await Booth()
    defer { booth.leave() }
    let before = await booth.said().count
    let command = TalkCommand()
    command.write("is late again", in: booth.model.id)
    booth.voice.follow(command)
    #expect(booth.model.text == "is late again" && booth.voice.live?.isOn == false)
    #expect(await booth.said().count == before && booth.room.starts == 0)
  }

  @Test func theMacOpensTheTalkOfTheBotAlsoWhenTheAppHadClosedItself() async throws {
    let session = TestSession()
    let demo = try await Demo(
      .scene("mac.work"), session: session, biometry: .touchID, pace: .milliseconds(1))
    await demo.client.start()
    let around = MacAround(
      client: demo.client, desk: Desk(),
      options: MacOptions(
        defaults: nil, login: LoginWay(state: { .off }, turn: { _ in }, showSettings: {})))
    around.turn(to: WindowSession(demo.client))
    try await eventually("the names are there") { !around.names.isEmpty }
    let bot = try #require(around.names.first)
    session.send(.locked)
    try await eventually("locked") {
      if case .open = WindowSession(demo.client) { false } else { true }
    }
    around.turn(to: WindowSession(demo.client))
    #expect(around.open == nil && around.names.contains(bot), "a name opens it again")
    defer { _ = TalkCommand.shared.take(in: around.desk.openTalk) }
    #expect(await around.talk(with: WakeCall(bot: bot.bot, words: "good morning")))
    let talk = try #require(around.desk.openTalk)
    #expect(around.open?.roster.threads[talk]?.thread.bot == bot.bot)
    #expect(TalkCommand.shared.wish?.thread == talk)
    #expect(TalkCommand.shared.wish?.words == "good morning")
    #expect(await !around.talk(with: WakeCall(bot: "nobody")))
  }

  @Test func aCallWaitsForAnAppThatIsStillOpening() async throws {
    let session = TestSession()
    let demo = try await Demo(
      .scene("mac.work"), session: session, biometry: .touchID, pace: .milliseconds(1))
    let client = demo.client
    let opening = Task { await client.opens(within: .seconds(60)) }
    await client.start()
    guard case .open(let workspace) = client.phase else { throw CancellationError() }
    #expect(await opening.value === workspace)
    session.send(.locked)
    try await eventually("locked") {
      if case .open = WindowSession(client) { false } else { true }
    }
    #expect(await client.opens(within: .milliseconds(20)) == nil, "nobody waits for ever")
  }
}
