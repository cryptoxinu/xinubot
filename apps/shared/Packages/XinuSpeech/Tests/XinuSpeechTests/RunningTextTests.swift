import Foundation
import Testing
import XinuProtocol

@testable import XinuSpeech

/// What is read of an answer while it is still written.
@Suite struct RunningTextTests {
  @Test(arguments: [
    ("The boat leaves at noon. It is", false, "The boat leaves at noon."),
    // Whether the sentence ends there is not certain before something follows.
    ("The boat leaves at noon.", true, ""),
    ("First line\nSecond", false, "First line\n"),
    (
      "If you want to catch the early boat tomorrow, then", true,
      "If you want to catch the early boat tomorrow,"
    ),
    ("If you want to catch the early boat tomorrow, then", false, ""),
    ("The price for the two of you is then 4,", true, ""),
    ("| Who | When |\n", false, ""),
    ("Take the `one that", true, ""),
    ("Ask Dr. Novak", true, ""),
    ("", true, ""),
  ])
  func onlyWhatStaysIsRead(running: String, isFirst: Bool, settled: String) {
    #expect(PlainSpeech.settled(running, isFirst: isFirst) == settled)
  }

  private static let texts = [
    "Yes. The boat leaves at noon, and the harbour is ten minutes away. Take the blue folder!",
    "# Your day\n\nDr. Novak moved the call. It is at 3.30 now.\n\n- Milk\n- Bread. Not the dark one.\n\nThat is all.",
    "Your code is 482913. Do not show it.\n\n| Who | When |\n|---|---|\n| Ana | Friday. |\n\nThe rest is **bold**, [here](https://example.com/a). Done.",
    "It said \"come at noon. Bring money.\" and nothing else. I would not.",
    "```\nlet a = 1. And more.\n```\nThat was the code. See `a. b`. End.",
  ]

  /// However it is cut into pieces, the same words are read, each once and in their order.
  @Test(arguments: texts, [1, 7, 40])
  func readAlongItIsTheSameTextAsReadAfterwards(text: String, step: Int) {
    var reader = Self.reader()
    var words: [String] = []
    func read(_ now: ReplyReader.Now) {
      words += reader.take(now).flatMap { $0.text.split(separator: " ").map(String.init) }
    }
    for end in stride(from: step, to: text.count, by: step) {
      read(Self.now(running: String(text.prefix(end))))
    }
    read(Self.now(stored: text))
    var after = Self.reader()
    let whole = after.take(Self.now(stored: text))
      .flatMap { $0.text.split(separator: " ").map(String.init) }
    #expect(!whole.isEmpty)
    #expect(words == whole)
  }

  @Test func theFirstSentenceIsReadBeforeTheAnswerIsThere() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "At noon")).isEmpty)
    #expect(reader.take(Self.now(running: "At noon. From")).map(\.text) == ["At noon."])
    #expect(reader.take(Self.now(running: "At noon. From pier")).isEmpty)
    #expect(
      reader.take(Self.now(stored: "At noon. From pier two.")).map(\.text) == ["From pier two."])
  }

  @Test func whatIsWrittenAnewIsReadAnew() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "At noon. From")).map(\.text) == ["At noon."])
    #expect(reader.take(Self.now(running: "At one. From", restarts: 1)).map(\.text) == ["At one."])
  }

  @Test func theWordsOfAnotherRunAreNotTheAnswer() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "Good morning. Your", run: "run_b")).isEmpty)
  }

  // MARK: One question and its answer

  private static func message(
    _ id: String, _ role: MessageRecord.Role, _ text: String, run: RunId?, at: Millis
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "thr_a", role: role, source: .owner,
      blocks: [.text(TextBlock(text: text, inputKind: role == .owner ? .spoken : nil))],
      deviceId: role == .owner ? "dev_a" : nil, clientOpId: role == .owner ? "op_a" : nil,
      runId: run, origin: role == .owner ? .owner : .agent, beside: nil, createdAt: at)
  }
  private static let asked = message("m1", .owner, "When?", run: nil, at: 1)

  private static func reader() -> ReplyReader {
    var reader = ReplyReader(device: "dev_a")
    _ = reader.take(ReplyReader.Now(messages: [], cards: [], runs: [:], isLive: true, at: Date()))
    return reader
  }
  private static func now(
    running: String, restarts: Int = 0, run: RunId = "run_a"
  ) -> ReplyReader.Now {
    ReplyReader.Now(
      messages: [asked], cards: [], runs: ["op_a": "run_a"], isLive: true,
      at: Date(timeIntervalSince1970: 0),
      running: ReplyReader.Running(
        run: run, messageId: "m2", blocks: [0: running], restarts: restarts))
  }
  private static func now(stored: String) -> ReplyReader.Now {
    ReplyReader.Now(
      messages: [asked, message("m2", .bot, stored, run: "run_a", at: 2)], cards: [],
      runs: ["op_a": "run_a"], isLive: true, at: Date(timeIntervalSince1970: 0),
      running: ReplyReader.Running(run: "run_a", messageId: nil, blocks: [:], restarts: 0))
  }
}
