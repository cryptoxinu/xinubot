import Foundation
import Testing
import XinuProtocol

@testable import XinuSpeech

@Suite struct ReplyReaderTests {
  private static func message(
    _ id: String, _ role: MessageRecord.Role, _ blocks: [String],
    _ kind: TextBlock.InputKind? = nil,
    device: String? = nil, source: MessageRecord.Source = .owner, beside: Bool? = nil,
    run: RunId? = nil, op: ClientOpId? = nil, at: Millis
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "thr_a", role: role, source: source,
      blocks: blocks.map { .text(TextBlock(text: $0, inputKind: kind)) }, deviceId: device,
      clientOpId: op, runId: run, origin: role == .owner ? .owner : .agent, beside: beside,
      createdAt: at)
  }
  private static let before = message("m1", .bot, ["Said before."], run: "run_0", at: 1)
  private static let spoken = message(
    "m2", .owner, ["And now?"], .spoken, device: "dev_a", op: "op_a", at: 2)
  private static let reply = message("m3", .bot, ["It rains."], run: "run_a", at: 3)

  private static func now(
    _ messages: [MessageRecord], cards: [CardRecord] = [],
    runs: [ClientOpId: RunId] = ["op_a": "run_a"],
    waiting: [ClientOpId: Date] = [:], isLive: Bool = true, at: TimeInterval = 0
  ) -> ReplyReader.Now {
    ReplyReader.Now(
      messages: messages, cards: cards, runs: runs, waiting: waiting, isLive: isLive,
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
    }
  }

  /// The owner writes something in the same talk on another device before the answer is here.
  @Test func aQuestionOnAnotherDeviceDoesNotSilenceTheAnswerHere() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([Self.before]))
    let other = Self.message(
      "m4", .owner, ["And tomorrow?"], .typed, device: "dev_b", run: "run_b", op: "op_b", at: 3)
    let theirs = Self.message("m5", .bot, ["Sun."], run: "run_b", at: 5)
    _ = reader.take(Self.now([Self.before, Self.spoken, other]))
    #expect(
      reader.take(Self.now([Self.before, Self.spoken, other, Self.reply, theirs])).map(\.text)
        == ["It rains."])
  }

  /// It comes as one running text, and is stored in parts of which none is too long.
  @Test func aVeryLongAnswerIsNotReadTwice() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let first = (1...2_000).map { "This is one of them, number \($0)." }.joined(separator: "\n")
    let second = "Here the next part begins."
    var now = Self.now([Self.spoken])
    now.running = ReplyReader.Running(
      run: "run_a", messageId: "m3", blocks: [0: "\(first)\n\(second)\nAnd"], restarts: 0)
    #expect(reader.take(now).last?.text == second)
    let whole = Self.message(
      "m3", .bot, [first, "\(second)\nAnd this is new."], run: "run_a", at: 3)
    #expect(reader.take(Self.now([Self.spoken, whole])).map(\.text) == ["And this is new."])
  }

  @Test func whatIsTypedIsAnsweredInSilence() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([Self.before]))
    let typed = Self.message(
      "m2", .owner, ["And now?"], .typed, device: "dev_a", op: "op_a", at: 2)
    #expect(reader.take(Self.now([Self.before, typed, Self.reply])).isEmpty)
  }

  @Test func whatWasThereWhenTheTalkOpenedIsNotRead() {
    var reader = ReplyReader(device: "dev_a")
    #expect(reader.take(Self.now([Self.before, Self.spoken, Self.reply])).isEmpty)
    // An older page comes in above.
    let old = Self.message("m0", .owner, ["Long ago"], .spoken, device: "dev_a", at: 0)
    #expect(reader.take(Self.now([old, Self.before, Self.spoken, Self.reply])).isEmpty)
  }

  @Test func eachBlockIsReadOnceWhenItIsStored() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    func grown(_ blocks: [String]) -> [String] {
      let whole = Self.message("m3", .bot, blocks, run: "run_a", at: 3)
      return reader.take(Self.now([Self.spoken, whole])).map(\.text)
    }
    #expect(grown(["It rains. It rains."]) == ["It rains.", "It rains."])
    #expect(grown(["It rains. It rains."]).isEmpty)
    #expect(grown(["It rains. It rains.", "Take an umbrella."]) == ["Take an umbrella."])
    // A block that was put right later is not read again.
    #expect(grown(["It pours.", "Take an umbrella."]).isEmpty)
  }

  @Test func workThatBeganByItselfIsNotRead() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let own = Self.message(
      "m4", .bot, ["The nightly report."], source: .automation, run: "run_a", at: 4)
    let aside = Self.message("m5", .bot, ["Beside the work."], beside: true, run: "run_a", at: 5)
    #expect(reader.take(Self.now([Self.spoken, own, aside])).isEmpty)
  }

  /// Somebody else's run in the same talk says something first, with a message and with a card.
  @Test func onlyTheRunOfTheSpokenMessageIsFollowed() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let other = Self.message("m4", .bot, ["For somebody else."], run: "run_b", at: 3)
    let unnamed = Self.message("m5", .bot, ["Nobody knows of what."], at: 3)
    func card(_ id: String, _ run: RunId) -> CardRecord {
      CardRecord(
        id: id, threadId: "thr_a", runId: run, state: .open, createdBy: .engine,
        body: .question(QuestionCard(prompt: "Which day?", allowFreeText: true)))
    }
    #expect(
      reader.take(Self.now([Self.spoken, other, unnamed], cards: [card("crd_b", "run_b")])).isEmpty)
    // Which run it is comes only with the answer of the daemon, and nothing is lost until then.
    #expect(reader.take(Self.now([Self.spoken, other, Self.reply], runs: [:])).isEmpty)
    #expect(
      reader.take(Self.now([Self.spoken, other, Self.reply], cards: [card("crd_a", "run_a")]))
        .map(\.text) == ["It rains.", "There is a question.", "Which day?"])
  }

  @Test(arguments: [(59.0, ["It rains."]), (61.0, [])])
  func aReplyAfterALongGapIsNotRead(gap: TimeInterval, says: [String]) {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    _ = reader.take(Self.now([Self.spoken], isLive: false, at: 100))
    #expect(reader.take(Self.now([Self.spoken, Self.reply], at: 100 + gap)).map(\.text) == says)
  }

  /// Nothing changes in the talk while the line is gone, and the clock runs all the same.
  @Test func theClockRunsAlsoWhenNothingChanges() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    _ = reader.take(Self.now([Self.spoken], at: 0))
    for second in [100.0, 130, 159] {
      #expect(reader.take(Self.now([Self.spoken], isLive: false, at: second)).isEmpty)
    }
    #expect(reader.take(Self.now([Self.spoken], at: 161)).isEmpty)
    #expect(reader.take(Self.now([Self.spoken, Self.reply], at: 162)).isEmpty)
  }

  @Test(arguments: [(59.0, ["It rains."]), (61.0, [])])
  func aMessageThatWaitedLongIsAnsweredInSilence(wait: TimeInterval, says: [String]) {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let written = ["op_a": Date(timeIntervalSince1970: 100)]
    #expect(reader.take(Self.now([], waiting: written, isLive: false, at: 100)).isEmpty)
    #expect(reader.take(Self.now([Self.spoken], at: 100 + wait)).isEmpty)
    #expect(
      reader.take(Self.now([Self.spoken, Self.reply], at: 101 + wait)).map(\.text) == says)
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

  @Test func whatIsNotReadIsNamedOnceInAReply() {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(Self.now([]))
    let text = "Use 482913. Or 551177.\n\n| A | B |\n|---|---|\n| 1 | 2 |"
    let long = Self.message("m3", .bot, [text, "Then 990011. Done."], run: "run_a", at: 3)
    #expect(
      reader.take(Self.now([Self.spoken, long])).map(\.text)
        == [PlainSpeech.code, PlainSpeech.table, "Done."])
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
