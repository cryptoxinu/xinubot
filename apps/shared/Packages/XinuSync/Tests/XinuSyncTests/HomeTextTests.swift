import Foundation
import Testing
import XinuProtocol
import XinuSync

/// One value of a file changes, and every other line stays as the owner wrote it.
@Suite struct HomeTextTests {
  private let file = """
    # Mine.
    name: Poppy
    model:
      primary: openai/gpt-5.2
      # The quick one.
      background: openai/gpt-5.2-mini
    archived: false

    # What it may use.
    spaces: [personal]

    """
  private let values: JSONObject = [
    "name": .string("Poppy"),
    "model": .object([
      "primary": .string("openai/gpt-5.2"), "background": .string("openai/gpt-5.2-mini"),
    ]), "archived": .bool(false), "spaces": .array([.string("personal")]),
  ]

  private func with(_ path: [String], _ value: JSONValue?) -> String {
    PlainData.with(path, value, in: file, values: values)
  }

  @Test func oneLineChangesAndTheRemarksStay() {
    #expect(
      with(["model", "primary"], .string("anthropic/claude-opus-5.6"))
        == file.replacing(
          "primary: openai/gpt-5.2\n", with: "primary: 'anthropic/claude-opus-5.6'\n"))
    #expect(with(["archived"], .bool(true)) == file.replacing("false", with: "true"))
    #expect(with(["name"], .string("Poppy")) == file, "the same value is the same file")
  }

  @Test func aNewNameGoesToItsPlace() {
    #expect(
      with(["model", "fallback"], .string("m"))
        == file.replacing("-mini\n", with: "-mini\n  fallback: m\n"))
    #expect(with(["attention", "most"], .string("row")) == file + "attention:\n  most: row\n")
  }

  @Test func aNameThatIsTakenAwayLeavesNoEmptyOne() {
    #expect(with(["archived"], nil) == file.replacing("archived: false\n", with: ""))
    let one = "model:\n  primary: a\nname: b\n"
    let values: JSONObject = ["model": .object(["primary": .string("a")]), "name": .string("b")]
    #expect(PlainData.with(["model", "primary"], nil, in: one, values: values) == "name: b\n")
  }

  @Test func whatStandsOnOneLineIsWrittenAnewWithAllItHolds() {
    let one = "look: { shape: bloom, colour: honey }\n"
    let values: JSONObject = [
      "look": .object(["shape": .string("bloom"), "colour": .string("honey")])
    ]
    #expect(
      PlainData.with(["look", "colour"], .string("mint"), in: one, values: values)
        == "look:\n  colour: mint\n  shape: bloom\n")
  }

  @Test func aListOfGroupsIsWrittenAsPeopleWriteIt() {
    let rows = JSONValue.array([
      .object([
        "voice": .string("work-team"), "audience": .string("colleague"), "channel": .string("*"),
        "space": .string("work"),
      ])
    ])
    let kinds = JSONValue.array([
      .object(["slug": .string("friend"), "words": .array([.string("pal"), .string("old mate")])])
    ])
    var text = PlainData.with(["map"], rows, in: "map:\n- a: b\n- c: d\n# end\n", values: [:])
    #expect(
      text
        == "map:\n  - { space: work, channel: '*', audience: colleague, voice: work-team }\n# end\n"
    )
    text = PlainData.with(["audiences"], kinds, in: "", values: [:])
    #expect(text == "audiences:\n  - slug: friend\n    words: [pal, old mate]\n")
  }

  /// A word that would be read as something else gets quotes.
  @Test(arguments: [
    ("true", "'true'"), ("no", "no"), ("5", "'5'"), ("", "''"), ("a: b", "'a: b'"),
    ("it's", #""it's""#), ("two\nlines", #""two\nlines""#), (" x", "' x'"), ("# x", "'# x'"),
    ("Hi {first},", "'Hi {first},'"),
  ])
  func wordsAreNeverMisread(_ word: String, _ written: String) {
    #expect(PlainData.with(["a"], .string(word), in: "", values: [:]) == "a: \(written)\n")
  }

  @Test func aTextWithAHeadComesApartAndTogether() {
    let card = "---\nname: To friends\n---\nWarm.\n---\nAnd quick.\n"
    let text = HeadedText(card)
    #expect(text.head == "name: To friends\n")
    #expect(text.body == "Warm.\n---\nAnd quick.\n")
    #expect(text.text == card)
    #expect(HeadedText("--- no head\n").head == nil)
    #expect(HeadedText("---\nnever closed\n").text == "---\nnever closed\n")
  }
}
