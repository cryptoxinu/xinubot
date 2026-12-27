import Foundation
import Testing

@testable import XinuSpeech

@Suite struct SentenceStreamTests {
  /// Whatever the lumps are in which it comes, each sentence is there once.
  @Test func eachSentenceOnceWhileTheTextGrows() {
    let text = """
      # Your day

      Dr. Novak moved the call. It is at 3.30 now! Bring **the blue folder**, and [the plan](https://example.com/a).

      - Milk
      - Bread. Not the dark one.

      ```
      let secret = 1. And more.
      ```

      | Who | When |
      |---|---|
      | Ana | Friday. Late. |
      | Ben | Monday |

      That is all.
      """
    let expected = [
      "Your day", "Dr. Novak moved the call.", "It is at 3.30 now!",
      "Bring the blue folder, and the plan.", "Milk", "Bread.", "Not the dark one.",
      "Code is on screen.", "A table with 2 rows is on screen.", "That is all.",
    ]
    for lump in [1, 2, 3, 7, 50, text.count] {
      var stream = SentenceStream()
      var said: [String] = []
      for end in stride(from: lump, to: text.count, by: lump) {
        said += stream.take(String(text.prefix(end)), isWhole: false)
      }
      said += stream.take(text, isWhole: true)
      #expect(said == expected, "in lumps of \(lump)")
    }
  }

  @Test func aBlockThatReplacesTheWordsSaysNothingTwice() {
    var stream = SentenceStream()
    #expect(stream.take("First. Second. Thi", isWhole: false) == ["First.", "Second."])
    #expect(
      stream.take("First of all. Second. Third.", isWhole: true) == ["Third."])
    #expect(stream.take("First of all. Second. Third.", isWhole: true).isEmpty)
  }

  @Test func theSameSentenceTwiceIsSaidTwiceWhenItIsThereTwice() {
    var stream = SentenceStream()
    #expect(stream.take("No. No. Yes.", isWhole: true) == ["No.", "No.", "Yes."])
  }

  @Test func noIsAnAnswerAndBeforeANumberItIsNone() {
    var stream = SentenceStream()
    #expect(
      stream.take("No. Take bus No. 5 instead.", isWhole: true) == [
        "No.", "Take bus No. 5 instead.",
      ])
  }

  @Test(arguments: [
    ("See https://example.com/very/long?a=1 now.", ["See a link now."]),
    ("1. Pack\n2) Go", ["Pack", "Go"]),
    ("- [ ] Water the plants", ["Water the plants"]),
    ("> He said *no*.", ["He said no."]),
    ("---\nNext", ["Next"]),
    ("A snake_case_name stays.", ["A snake_case_name stays."]),
    ("![A map](x.png)", ["A map"]),
    ("Ask J. Smith. Or not.", ["Ask J. Smith.", "Or not."]),
    ("今日は晴れです。明日は雨です。", ["今日は晴れです。", "明日は雨です。"]),
    ("", []),
  ])
  func marksAreNotRead(markdown: String, says: [String]) {
    #expect(PlainSpeech.sentences(markdown, isWhole: true) == says)
  }

  @Test(arguments: [
    "Your code is 482913.", "Use the code 482 913 now.", "The password: AB12CD9",
    "Here is your PIN. 4829.",
  ])
  func aCodeForSigningInStaysSilent(text: String) {
    let said = PlainSpeech.sentences(text, isWhole: true).joined(separator: " ")
    #expect(said.contains(PlainSpeech.secret) && !said.contains("4829") && !said.contains("AB12"))
  }

  @Test func aYearIsNoCode() {
    #expect(PlainSpeech.sentences("It opened in 1998.", isWhole: true) == ["It opened in 1998."])
  }
}
