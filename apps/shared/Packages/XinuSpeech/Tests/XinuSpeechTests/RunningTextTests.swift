import Foundation
import Testing
import XinuProtocol

@testable import XinuSpeech

/// What is read of an answer while it is still written.
@Suite struct RunningTextTests {
  @Test(arguments: [
    ("First line\nSecond", "First line\n"),
    ("The boat leaves at noon. It is late.\n", "The boat leaves at noon. It is late.\n"),
    // An open line can still become the head of a table, however many sentences stand in it.
    ("The boat leaves at noon. It is", ""),
    ("Col A.", ""),
    ("Col A. ", ""),
    ("Col A. | Col B", ""),
    ("If you want to catch the early boat tomorrow, then", ""),
    // The first rows of a table look like words until the line of dashes is there.
    ("| Who | When |\n", ""),
    ("Col A. | Col B\n", ""),
    ("Col A. | Col B\n---|---\n", ""),
    ("Col A. | Col B\n---|---\nAna. | Friday\nThat", ""),
    ("All is well.\nCol A. | Col B\n---|---\nAna", "All is well.\n"),
    ("", ""),
  ])
  func onlyWhatStaysIsRead(running: String, settled: String) {
    #expect(PlainSpeech.settled(running) == settled)
  }

  private static let texts = [
    "Yes. The boat leaves at noon, and the harbour is ten minutes away. Take the blue folder!",
    "# Your day\n\nDr. Novak moved the call. It is at 3.30 now.\n\n- Milk\n- Bread. Not the dark one.\n\nThat is all.",
    "Your code is 482913. Do not show it.\n\n| Who | When |\n|---|---|\n| Ana | Friday. |\n\nThe rest is **bold**, [here](https://example.com/a). Done.",
    "It said \"come at noon. Bring money.\" and nothing else. I would not.",
    "```\nlet a = 1. And more.\n```\nThat was the code. See `a. b`. End.",
    // Tables without a sign at the beginning, and one with a sentence in its first cell.
    "Here it is.\n\nWho | When\n---|---\nAna. Late | Friday. Noon\nBen | Monday\n\nThat is all. Good night.",
    "Ana has paid. Ben | 40\n---|---\nCleo paid. Late | 20\n\nThat is all.",
    "When you have found the two of them at last, Ana | Ben\n---|---\n1 | 2\n\nDone.",
    "1. Take the early boat. Then walk.\n2. Buy bread.\n\nIt is 'quiet there. Really' and warm. Go.",
  ]

  /// Of a table no cell is spoken, neither while it comes piece by piece nor once it is there, also when no sign stands at
  /// its beginning and the first cell is a sentence.
  @Test(arguments: [1, 3, 11])
  func noCellIsReadWhileATableIsWrittenOrAfterwards(step: Int) {
    let text =
      "Here it is.\n\nPerson. Name | Weekday. Time\n---|---\nAnaline. Late | Friday. Noon\n\nThat is all. Go."
    var reader = Self.reader()
    var said: [String] = []
    for end in stride(from: step, to: text.count, by: step) {
      said += reader.take(Self.now(running: String(text.prefix(end)))).map(\.text)
    }
    said += reader.take(Self.now(stored: text)).map(\.text)
    var after = Self.reader()
    let whole = after.take(Self.now(stored: text)).map(\.text)
    #expect(whole == ["Here it is.", PlainSpeech.table, "That is all.", "Go."])
    #expect(said == whole)
  }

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

  /// The table begins the answer, so nothing was read before its first cell.
  @Test(arguments: [1, 5])
  func aSentenceInTheFirstCellIsNotRead(step: Int) {
    let text = "Col A. | Col B\n---|---\nAna paid. | 40"
    #expect(PlainSpeech.sentences(text) == [PlainSpeech.table])
    var reader = Self.reader()
    for end in stride(from: step, to: text.count, by: step) {
      #expect(reader.take(Self.now(running: String(text.prefix(end)))).isEmpty)
    }
    #expect(reader.take(Self.now(stored: text)).map(\.text) == [PlainSpeech.table])
  }

  @Test func aLineIsReadBeforeTheAnswerIsThere() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "At noon. From")).isEmpty)
    #expect(reader.take(Self.now(running: "At noon.\nFrom")).map(\.text) == ["At noon."])
    #expect(reader.take(Self.now(running: "At noon.\nFrom pier")).isEmpty)
    #expect(
      reader.take(Self.now(stored: "At noon.\nFrom pier two.")).map(\.text) == ["From pier two."])
  }

  @Test func whatIsWrittenAnewIsReadAnew() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "At noon.\nFrom")).map(\.text) == ["At noon."])
    #expect(reader.take(Self.now(running: "At one.\nFrom", restarts: 1)).map(\.text) == ["At one."])
  }

  @Test func theWordsOfAnotherRunAreNotTheAnswer() {
    var reader = Self.reader()
    #expect(reader.take(Self.now(running: "Good morning.\nYour", run: "run_b")).isEmpty)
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
