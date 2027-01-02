import Foundation
import Testing
import XinuProtocol

@testable import XinuSpeech

@MainActor
@Suite struct SaidSettingsTests {
  private struct Grammar: Decodable {
    struct Setting: Decodable {
      let speakReplies: String?
      let sendOnRelease: Bool?
      let speechRate: String?
    }
    let phrases: [String: Setting]
  }

  private static func grammar() throws -> Grammar {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    return try JSONDecoder().decode(
      Grammar.self,
      from: Data(contentsOf: root.appending(path: "shared/grammar/talk.en.json")))
  }

  @Test func theAppHasTheWordsOfTheTable() throws {
    let phrases = try Self.grammar().phrases
    #expect(Set(phrases.keys) == Set(SaidSetting.phrases.keys) && phrases.count >= 7)
    for (words, wanted) in phrases {
      #expect(Said.plain(words) == words)
      var expected: SaidSetting?
      if let when = wanted.speakReplies.flatMap(TalkValues.SpeakReplies.init) {
        expected = .speakReplies(when)
      }
      if let isOn = wanted.sendOnRelease { expected = .sendOnRelease(isOn) }
      if let rate = wanted.speechRate { expected = rate == "slower" ? .slower : .faster }
      #expect(SaidSetting(words) == expected, "\(words)")
      #expect(SaidSetting(words.capitalized + ".") == expected, "\(words)")
      #expect(SaidSetting("Please \(words) tomorrow") == nil, "\(words)")
    }
  }

  @Test func aSettingThatIsSaidIsNotSent() async throws {
    let bench = try await Bench { $0.sendOnRelease = true }
    defer { bench.end() }
    try await bench.says("Speak slower.")
    #expect(bench.field.set == [.slower] && bench.field.text.isEmpty)
    #expect(bench.talk.state == .idle && !bench.talk.isLeaving && bench.field.sent.isEmpty)
    try await bench.says("Speak slower than last time, he said")
    // This one is a message: it waits until its Undo has run out.
    #expect(bench.field.set == [.slower] && bench.talk.isLeaving)
    #expect(bench.field.kept == "Speak slower than last time, he said")
  }

  @Test func besideOtherWordsItIsAMessage() async throws {
    let bench = try await Bench("Tell him to")
    defer { bench.end() }
    try await bench.says("speak slower")
    #expect(bench.field.set.isEmpty && bench.field.text == "Tell him to speak slower")
  }

  @Test func theRateHasTwoEnds() {
    var values = TalkValues()
    for _ in 0..<20 { values.set(.faster) }
    #expect(values.rate == TalkValues.fastest)
    for _ in 0..<20 { values.set(.slower) }
    #expect(values.rate == TalkValues.slowest)
  }

  @Test func theyStayOnTheDeviceAndEndWithThePairing() throws {
    let defaults = try scratch()
    #expect(TalkSettings(device: "dev_a", defaults: defaults).values == TalkValues())
    let settings = TalkSettings(device: "dev_a", defaults: defaults)
    settings.values.set(.speakReplies(.always))
    settings.values.pick("two", for: "sage")
    let again = TalkSettings(device: "dev_a", defaults: defaults)
    #expect(again.values == settings.values && again.values.hasAsked)
    #expect(again.values.voice(of: "sage") == "two" && again.values.voice(of: "scout") == nil)
    #expect(TalkSettings(device: "dev_b", defaults: defaults).values == TalkValues())
  }

  @Test func nothingOfThemStaysWhenThePairingIsOver() throws {
    let defaults = try scratch()
    TalkSettings(device: "dev_a", defaults: defaults).values.set(.speakReplies(.always))
    TalkSettings.forget(in: defaults)
    #expect(TalkSettings(device: "dev_a", defaults: defaults).values == TalkValues())
    #expect(defaults.data(forKey: "talking") == nil)
  }

  /// They lie outside the protected store.
  @Test func noWordOfTheOwnerIsWrittenDown() throws {
    let defaults = try scratch()
    let settings = TalkSettings(device: "dev_a", defaults: defaults)
    let ears = SoundDevice(id: "00-11-22-33-44-55", name: "Quokka's ears")
    settings.values.pick("two", for: "quokka")
    settings.values.say(isWorn: true, ears)
    settings.values.set(.speakReplies(.always))
    let kept = try #require(defaults.data(forKey: "talking"))
    let text = String(decoding: kept, as: UTF8.self).lowercased()
    #expect(text.contains("always") && !text.contains("quokka") && !text.contains("22-33"))
    let again = TalkSettings(device: "dev_a", defaults: defaults).values
    #expect(again.wears(ears) == true && again.voice(of: "quokka") == "two")
  }

  @Test func whatAnotherVersionWroteIsReadAsFarAsItGoes() throws {
    let kept = Data(#"{"sendOnRelease":true,"speakReplies":"later","rate":9,"new":1}"#.utf8)
    let values = try JSONDecoder().decode(TalkValues.self, from: kept)
    #expect(values.sendOnRelease && values.speakReplies == .headphones)
    #expect(values.rate == TalkValues.fastest)
  }
}

@Suite struct VoiceChoiceTests {
  private static let here = Locale(identifier: "en_US")
  private static let all = [
    SystemVoice(id: "a", name: "Ava", language: "en-US", quality: .premium),
    SystemVoice(id: "b", name: "Ben", language: "en-US", quality: .premium),
    SystemVoice(id: "c", name: "Cy", language: "en-US", quality: .plain),
    SystemVoice(id: "d", name: "Dot", language: "en-US", quality: .premium, isOdd: true),
    SystemVoice(id: "e", name: "Eli", language: "en-GB", quality: .premium),
    SystemVoice(id: "f", name: "Flo", language: "de-DE", quality: .plain),
  ]

  private static func voice(_ bot: Slug, _ locale: Locale = here, _ picked: String? = nil)
    -> String?
  { VoiceChoice.voice(for: bot, in: locale, picked: picked, among: all)?.id }

  @Test func eachBotKeepsAGoodVoiceOfItsOwn() {
    let bots = ["sage", "scout", "chef", "coach", "clerk", "guide", "tutor", "pilot"]
    let voices = bots.map { Self.voice($0) }
    #expect(Set(voices) == ["a", "b"])
    #expect(bots.map { Self.voice($0) } == voices)
    // The same on every device and in every version.
    #expect(VoiceChoice.number(of: "a") == 0xaf63_dc4c_8601_ec8c)
  }

  @Test func theOwnerPicksAndAVoiceThatIsGoneIsReplaced() {
    #expect(Self.voice("sage", Self.here, "c") == "c")
    #expect(["a", "b"].contains(Self.voice("sage", Self.here, "gone")))
  }

  @Test func theLanguageDecidesFirst() {
    #expect(Self.voice("sage", Locale(identifier: "de_AT")) == "f")
    #expect(Self.voice("sage", Locale(identifier: "en_GB")) == "e")
    #expect(Self.voice("sage", Locale(identifier: "ja_JP")) == nil)
  }

  @Test func anOddVoiceIsTheLastWayOut() {
    let odd = [SystemVoice(id: "x", name: "Bells", language: "en-US", quality: .plain, isOdd: true)]
    #expect(VoiceChoice.offered(in: Self.here, among: odd).map(\.id) == ["x"])
    #expect(!VoiceChoice.offered(in: Self.here, among: Self.all).map(\.id).contains("d"))
  }

  /// No bot sounds like a real person, also when it is the owner and there is no other voice.
  @Test func theVoiceOfAPersonIsNeverOffered() {
    let copy = SystemVoice(
      id: "me", name: "Me", language: "en-US", quality: .premium, isSomebody: true)
    #expect(!VoiceChoice.offered(in: Self.here, among: Self.all + [copy]).contains(copy))
    #expect(VoiceChoice.offered(in: Self.here, among: [copy]).isEmpty)
    for picked in [nil, "me"] {
      #expect(VoiceChoice.voice(for: "sage", in: Self.here, picked: picked, among: [copy]) == nil)
    }
  }
}
