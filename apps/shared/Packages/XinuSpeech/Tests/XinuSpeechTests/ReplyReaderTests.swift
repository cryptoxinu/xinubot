import Foundation
import Testing
import XinuProtocol

@testable import XinuSpeech

@Suite struct ReplyReaderTests {
  private static func message(
    _ id: String, _ role: MessageRecord.Role, _ text: String, _ kind: TextBlock.InputKind? = nil,
    device: String? = nil, source: MessageRecord.Source = .owner, beside: Bool? = nil, at: Millis
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "thr_a", role: role, source: source,
      blocks: [.text(TextBlock(text: text, inputKind: kind))], deviceId: device,
      origin: role == .owner ? .owner : .agent, beside: beside, createdAt: at)
  }
  private static let before = message("m1", .bot, "Said before.", at: 1)
  private static let spoken = message("m2", .owner, "And now?", .spoken, device: "dev_a", at: 2)
  private static let reply = message("m3", .bot, "It rains.", at: 3)

  private static func now(
    _ messages: [MessageRecord], cards: [CardRecord] = [],
    live: (id: MessageId, text: String)? = nil,
    isLive: Bool = true, at: TimeInterval = 0
  ) -> ReplyReader.Now {
    ReplyReader.Now(
      messages: messages, cards: cards, live: live, isLive: isLive,
      at: Date(timeIntervalSince1970: at))
  }

  /// The same talk on two devices: only the one that heard the question reads the answer.
  @Test func onlyTheDeviceThatHeardItReads() {
    for (device, says) in [("dev_a", ["It rains."]), ("dev_b", [])] {
      var reader = ReplyReader(device: device)
      #expect(reader.take(Self.now([Self.before])).isEmpty)
      #expect(reader.take(Self.now([Self.before, Self.spoken])).isEmpty)
      let said = reader.take(Self.now([Self.before, Self.spoken, Self.reply])).map(\.text)
      #expect(said == says)
      #expect(reader.take(Self.now([Self.before, Self.spoken, Self.reply])).isEmpty)
      #expect(reader.hasSpoken == (device == "dev_a"))
    }
  }

  @Test func whatIsTypedIsAnsweredInSilence() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([Self.before]))
    let typed = Self.message("m2", .owner, "And now?", .typed, device: "dev_a", at: 2)
    #expect(reader.take(Self.now([Self.before, typed, Self.reply])).isEmpty)
  }

  @Test func whatWasThereWhenTheTalkOpenedIsNotRead() {
    var reader = ReplyReader(device: "dev_a")
    #expect(reader.take(Self.now([Self.before, Self.spoken, Self.reply])).isEmpty)
    // An older page comes in above.
    let old = Self.message("m0", .owner, "Long ago", .spoken, device: "dev_a", at: 0)
    #expect(reader.take(Self.now([old, Self.before, Self.spoken, Self.reply])).isEmpty)
  }

  @Test func theWordsAndTheirMessageAreOneReply() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let asked = [Self.spoken]
    #expect(
      reader.take(Self.now(asked, live: ("m3", "It rains. Take an"))).map(\.text) == ["It rains."])
    let whole = Self.message("m3", .bot, "It rains. Take an umbrella.", at: 3)
    #expect(
      reader.take(Self.now(asked + [whole], live: ("m3", "It rains. Take an umb"))).map(\.text)
        == ["Take an umbrella."])
  }

  @Test func workThatBeganByItselfIsNotRead() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let own = Self.message("m4", .bot, "The nightly report.", source: .automation, at: 4)
    let aside = Self.message("m5", .bot, "Beside the work.", beside: true, at: 5)
    #expect(reader.take(Self.now([Self.spoken, own, aside])).isEmpty)
  }

  @Test(arguments: [(59.0, ["It rains."]), (61.0, [])])
  func aReplyAfterALongGapIsNotRead(gap: TimeInterval, says: [String]) {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    _ = reader.take(Self.now([Self.spoken], isLive: false, at: 100))
    #expect(reader.take(Self.now([Self.spoken, Self.reply], at: 100 + gap)).map(\.text) == says)
  }

  @Test func aCardIsNamedOnce() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let card = CardRecord(
      id: "crd_a", threadId: "thr_a", runId: "run_a", state: .open, createdBy: .engine,
      body: .question(QuestionCard(prompt: "Which day?", allowFreeText: true)))
    #expect(
      reader.take(Self.now([Self.spoken], cards: [card])).map(\.text)
        == ["There is a question.", "Which day?"])
    #expect(reader.take(Self.now([Self.spoken], cards: [card])).isEmpty)
  }
}

@Suite struct CardSilenceTests {
  private struct Fixture: Decodable {
    let type: String
    let value: JSONValue
  }

  private static func words(in value: JSONValue) -> [String] {
    switch value {
    case .string(let words): [words]
    case .array(let all): all.flatMap(words(in:))
    case .object(let all): all.values.flatMap(words(in:))
    default: []
    }
  }

  /// Nothing that stands on a card is said, for every kind that the protocol has an example of.
  @Test func nothingOnACardIsSaid() throws {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let all = try JSONDecoder().decode(
      [Fixture].self, from: Data(contentsOf: root.appending(path: "proto/fixtures/types.json")))
    var kinds: Set<String> = []
    for fixture in all where fixture.type == "CardRecord" {
      let card = try JSONDecoder().decode(
        CardRecord.self, from: JSONEncoder().encode(fixture.value))
      kinds.insert(card.kind)
      let said = CardLine.words(card).joined(separator: " ")
      var prompt = ""
      if case .question(let question) = card.body { prompt = question.prompt }
      // Short names of kinds and states are words of the language, and no word of the owner's.
      for words in Self.words(in: fixture.value) where words.count > 8 && words != prompt {
        #expect(!said.localizedCaseInsensitiveContains(words), "\(card.kind) says \(words)")
      }
    }
    #expect(kinds.count >= 14, "examples of \(kinds.sorted())")
  }

  @Test func eachKindOfItsOwnHasItsSentence() {
    func says(_ body: CardRecord.Body) -> [String] {
      CardLine.words(
        CardRecord(id: "crd_a", threadId: "thr_a", state: .open, createdBy: .bot, body: body))
    }
    #expect(says(.unknown("later", .null)) == ["There is something to check."])
    #expect(
      says(
        .question(QuestionCard(prompt: "Which one?", options: ["Ana’s 4242"], allowFreeText: true)))
        == ["There is a question.", "Which one?"])
  }
}
