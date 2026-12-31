import Foundation
import Testing

@testable import XinuSpeech

@Suite struct SentenceStreamTests {
  @Test func aTextBecomesSentences() {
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
    #expect(
      PlainSpeech.sentences(text) == [
        "Your day", "Dr. Novak moved the call.", "It is at 3.30 now!",
        "Bring the blue folder, and the plan.", "Milk", "Bread.", "Not the dark one.",
        PlainSpeech.code, PlainSpeech.table, "That is all.",
      ])
  }

  @Test(arguments: [
    ("1. Pack\n2) Go", ["Pack", "Go"]),
    ("Ana has paid. Ben | 40\n---|---\nCleo | 20", ["Ana has paid.", PlainSpeech.table]),
    ("- [ ] Water the plants", ["Water the plants"]),
    ("---\nNext", ["Next"]),
    ("A snake_case_name stays.", ["A snake_case_name stays."]),
    ("![A map](x.png)", ["A map"]),
    ("It's the dogs' bowl, isn't it?", ["It's the dogs' bowl, isn't it?"]),
    ("See [the plan (new)](https://example.com/a_(b)) now.", ["See the plan (new) now."]),
    ("Ask J. Smith. Or not.", ["Ask J. Smith.", "Or not."]),
    ("No. Take bus No. 5 instead.", ["No.", "Take bus No. 5 instead."]),
    ("今日は晴れです。明日は雨です。", ["今日は晴れです。", "明日は雨です。"]),
    ("Meet at 10:45 on the 2nd, 100km away.", ["Meet at 10:45 on the 2nd, 100km away."]),
    ("", []),
  ])
  func marksAreNotRead(markdown: String, says: [String]) {
    #expect(PlainSpeech.sentences(markdown) == says)
  }

  /// Codes, long numbers, code, tables, quoted words and addresses are named, in whatever language they stand.
  @Test(arguments: [
    ("Your code is 482913.", "4829", PlainSpeech.code),
    ("Use the code 482 913 now.", "913", PlainSpeech.code),
    ("Dein Kennwort lautet AB12CD9.", "AB12", PlainSpeech.code),
    ("Tu código: 48-29-13", "48", PlainSpeech.code),
    ("你的验证码是482913。", "4829", PlainSpeech.code),
    ("رمزك هو ٤٨٢٩١٣", "٤٨٢٩", PlainSpeech.code),
    ("Voici votre code. 4829.", "4829", PlainSpeech.code),
    ("48\u{200B}29 13", "29", PlainSpeech.code),
    ("4, 8, 2, 9", "8", PlainSpeech.code),
    ("Call +1 (212) 555-0101.", "0101", PlainSpeech.code),
    ("Type `open sesame` there.", "sesame", PlainSpeech.code),
    ("Type `open sesame there.", "sesame", PlainSpeech.code),
    ("~~~\nopen sesame\n~~~", "sesame", PlainSpeech.code),
    ("```\nopen sesame", "sesame", PlainSpeech.code),
    ("Look:\n\n    open sesame\n", "sesame", PlainSpeech.code),
    ("<pre>\nopen sesame\n</pre>", "sesame", PlainSpeech.code),
    ("| Ana | Friday |", "Friday", PlainSpeech.table),
    ("Who | When\n--- | ---\nAna | Friday", "Friday", PlainSpeech.table),
    ("<table><tr><td>Friday</td></tr></table>", "Friday", PlainSpeech.table),
    ("> He said no.\nAnd left.", "left", PlainSpeech.quote),
    ("He wrote “I am late” to you.", "late", PlainSpeech.quote),
    ("He wrote \"I am\nvery late\" to you.", "late", PlainSpeech.quote),
    ("Er schrieb „Ich komme später“ an dich.", "später", PlainSpeech.quote),
    ("Il a écrit « je suis en retard » hier.", "retard", PlainSpeech.quote),
    ("彼は「遅れます」と書いた。", "遅れ", PlainSpeech.quote),
    ("See https://example.com/very/long?a=1 now.", "example", PlainSpeech.address),
    ("See example.com/very for it.", "example", PlainSpeech.address),
    ("Write to someone@example.com today.", "someone", PlainSpeech.address),
    ("It is in ~/Documents/taxes now.", "taxes", PlainSpeech.address),
  ])
  func whatIsForTheEyesIsNamedAndNotRead(text: String, hidden: String, says: String) {
    let said = PlainSpeech.sentences(text)
    #expect(said.contains(says), "\(said)")
    #expect(!said.joined(separator: " ").contains(hidden), "\(said)")
  }
}
