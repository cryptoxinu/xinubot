import Foundation
import SwiftUI
import Testing

@testable import XinuCards

@Suite struct MarkdownTests {
  @Test func readsBlocks() {
    let text = """
      # Trip

      Two *days*
      in Porto.

      - Bread
        - Rye
      1. First
      - [x] Paid

      > Quoted

      ```swift
      let a = "| no table |"
      ```
      ---
      | Name | Price |
      |---|--:|
      | Milk \\| oat | 2 |
      """
    #expect(
      Markdown.blocks(text) == [
        .heading(1, "Trip"), .paragraph("Two *days*\nin Porto."),
        .item(level: 0, marker: .bullet, "Bread"), .item(level: 1, marker: .bullet, "Rye"),
        .item(level: 0, marker: .number(1), "First"),
        .item(level: 0, marker: .box(true), "Paid"), .quote("Quoted"),
        .code("let a = \"| no table |\""), .rule,
        .table([["Name", "Price"], ["Milk | oat", "2"]]),
      ])
  }

  @Test func halfWrittenTextNeverFails() {
    let text = "## Plan\n\n1. **Bold and `code` with [a link](https://example.com)\n```\nx = 1"
    for end in text.indices { _ = Markdown.blocks(String(text[...end])).count }
    #expect(Markdown.blocks("```\nx") == [.code("x")])
  }

  /// A new word at the end leaves every earlier block as it was, so it is not drawn again.
  @Test func onlyTheLastBlockChanges() {
    let start = "# One\n\nTwo\n\n- three\n\nfour"
    #expect(Markdown.blocks(start).dropLast() == Markdown.blocks(start + " five").dropLast())
  }

  @Test func noPictureNoHtmlNoOtherScheme() {
    let picture = Markdown.inline("See ![cat](https://example.com/cat.png?id=1)")
    #expect(picture.runs.allSatisfy { $0.imageURL == nil && $0.link == nil })
    #expect(String(picture.characters) == "See cat")
    #expect(String(Markdown.inline("<img src=x>hi").characters).contains("<img src=x>"))
    for target in ["xinubot://thread/1", "javascript:alert(1)", "tel:1", "file:///etc/hosts"] {
      #expect(Markdown.inline("[a](\(target))").runs.allSatisfy { $0.link == nil })
    }
    #expect(
      Markdown.inline("[a](https://example.com)").runs.contains { $0.link != nil })
  }
}

@Suite struct MarkedTextTests {
  @Test(arguments: [
    "\u{202E}", "\u{200B}", "\u{2066}", "\u{FEFF}", "\u{00AD}", "\u{E0041}", "\u{7}",
    "\u{FE00}", "\u{FE0D}", "\u{FE0E}", "\u{FE0F}",
  ])
  func hiddenCharactersBecomeMarks(character: String) {
    let pieces = MarkedText.pieces("pay\(character)me")
    #expect(pieces.count == 3)
    #expect(String(MarkedText.attributed("pay\(character)me").characters).contains("["))
  }

  @Test func repeatedSelectorsAreVisible() {
    #expect(MarkedText.legible("☀️\u{FE0F}\u{FE00}") == "☀️[hidden U+FE0F][hidden U+FE00]")
    #expect(MarkedText.hasMarks("a\u{FE00}b\u{FE00}"))
  }

  @Test(arguments: ["Grüße, 你好 👨‍👩‍👧 ❤️ 🏴󠁧󠁢󠁥󠁮󠁧󠁿", "line\nline\ttab", "☀️ 👩🏽‍💻 1️⃣ 🏳️‍🌈"])
  func ordinaryTextHasNone(text: String) {
    #expect(MarkedText.pieces(text) == [.plain(text)])
  }

  @Test func addressesSayWhatTheyAre() throws {
    func link(_ text: String) throws -> WebLink { WebLink(try #require(URL(string: text))) }
    #expect(try link("https://example.com/a?b=c").warnings.isEmpty)
    #expect(try link("http://example.com").warnings == [.notEncrypted])
    // The first letter is Cyrillic.
    let mixed = try link("https://xn--pple-43d.com")
    #expect(mixed.host == "аpple.com" && mixed.warnings == [.mixedScripts])
    #expect(try link("https://xn--e1awd7f.com").warnings == [.otherScript])
    #expect(try link("https://bank.example@evil.example/").warnings == [.userPart])
    #expect(try link("https://example.com/%E2%80%AEgpj").warnings == [.hiddenCharacters])
    #expect(Domain.decoded("xn--mnchen-3ya.example") == "münchen.example")
    #expect(try link("https://münchen.example").warnings.isEmpty)
  }
}

@MainActor @Suite struct TableTests {
  /// A row can be longer than the titles. What stands there is heard, and read in the largest type, like the rest.
  @Test func aValueBeyondTheTitlesIsNotLost() {
    let rows = [["Name", ""], ["Tea", "2", "Refunded"], ["Milk"]]
    let table = TableGrid(rows: rows, limit: nil)
    #expect(table.label(rows[1], 1) == "Name: Tea, Column 2: 2, Column 3: Refunded")
    #expect(table.titled(rows[1]).map(\.value) == rows[1])
    #expect(table.label(rows[2], 2) == "Name: Milk")
    #expect(table.label(rows[0], 0) == "Name, ")
  }

  @Test func onlyNumbersStandToTheRight() {
    let table = TableGrid(
      rows: [["Name", "Price", "When", "Left"], ["Tea", "€2", "2 May", ""], ["Milk", "1.10"]],
      limit: nil)
    #expect(table.numeric == [1])
    #expect(TableGrid(rows: [["2024", "2025"]], limit: nil).numeric.isEmpty)
  }

  /// A long table that is drawn asks each cell once whether it is a number, and not again for every other cell.
  @Test func everyCellIsLookedAtOnce() {
    let rows = [["Name", "Price"]] + (1...40).map { ["Tea \($0)", "\($0)"] }
    var looks = 0
    let table = TableGrid(rows: rows, limit: nil) { cell in
      looks += 1
      return TableGrid.isNumber(cell)
    }
    let picture = ImageRenderer(
      content: table.frame(width: 393).fixedSize(horizontal: false, vertical: true))
    #expect(picture.cgImage != nil)
    #expect(looks == 80)
  }
}
