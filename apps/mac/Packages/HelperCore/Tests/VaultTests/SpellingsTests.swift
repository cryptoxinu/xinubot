import Foundation
import Testing

@testable import HelperCore

private let value = "Heron#Mast 77&<b>'\"x/é"
private func each(_ write: (UInt8) -> String) -> String { value.utf8.map(write).joined() }
private func hex(_ byte: UInt8) -> String { String(format: "%02x", byte) }

/// `scrub.after_use`: in which forms a value is found in a text that a run is about to read.
@Suite struct SpellingsTests {
  private func without(_ text: String, _ value: String = value) -> String {
    var bytes = Array(text.utf8)
    for hit in Spellings(bytes: Array(value.utf8)).ranges(in: bytes).reversed() {
      bytes.replaceSubrange(hit, with: Array("*".utf8))
    }
    return String(decoding: bytes, as: UTF8.self)
  }

  /// As programs, pages and addresses write a sign that means something to them.
  @Test(arguments: [
    "Heron#Mast 77\\u0026\\u003cb\\u003e\\u0027\\u0022x\\/\\u00e9",
    "Heron#Mast\\u002077&<b>'\\\"x/é",
    "Heron&#35;Mast&#x20;77&amp;&lt;b&gt;&#x27;&#34;x&#x2F;&#233;",
    "Heron&num;Mast&nbsp;77&amp;&lt;b&gt;&apos;&quot;x&sol;&#xe9;",
    "Heron%23Mast+77%26%3Cb%3E%27%22x%2F%C3%A9",
    "Heron#Mast\\n77&<b>'\\\"x/é",
    "Heron\\u{23}Mast 77\\x26<b>\\'\\\"x/\\xc3\\xa9",
    "Heron#Mast 77\\\\u0026<b>'\\\\\\\"x/é",
    each { "%" + hex($0) }, each { "\\x" + hex($0) },
    each { "&#\($0 < 0x80 ? $0 : 35);" }
      .replacing("&#35;&#35;", with: "é"),
  ])
  func signsOfAProgramAreReadFirst(_ spelled: String) {
    #expect(without("before \(spelled) after") == "before * after")
  }

  @Test func base64IsFoundInLinesInBothAlphabetsAndInsideMore() {
    let alone = Data(value.utf8).base64EncodedString()
    let lines = alone.enumerated().map { $0 > 0 && $0 % 8 == 0 ? "\n\($1)" : "\($1)" }.joined()
    let url = alone.replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
    for spelled in [alone, lines, lines.replacing("\n", with: "\\n"), url] {
      #expect(without("before \(spelled), after") == "before *, after")
    }
    // The value alone goes; what stood beside it says nothing of it.
    for before in ["sam:", "sam1:", "sam12:"] {
      let more = Data((before + value + " and more").utf8).base64EncodedString()
      let left = without(more)
      #expect(left.contains("*"))
      let parts = left.split(separator: "*").map(String.init)
      #expect(parts.count == 2 && parts.map(\.count).reduce(0, +) < more.count - 28)
    }
  }

  @Test func hexIsFoundWithAnythingBetween() {
    let pairs = value.utf8.map(hex)
    for spelled in [
      pairs.joined(), pairs.joined().uppercased(), pairs.joined(separator: " "),
      pairs.joined(separator: ":"), pairs.joined(separator: "\n"),
      pairs.map { "0x\($0)" }.joined(separator: ", "),
    ] {
      #expect(without("[\(spelled)]").replacing("0x", with: "") == "[*]")
    }
  }

  /// A value in which such signs stand themselves.
  @Test func aValueThatLooksWrittenThatWay() {
    let value = "a%41&amp;\\n9z"
    let json = "a%41\\u0026amp;\\\\n9z"
    #expect(without("<\(value)> <\(json)>", value) == "<*> <*>")
  }

  @Test func aShortOneCountsAsAWordAlone() {
    #expect(
      without("your code 4711, not 14711 or 47110", "4711") == "your code *, not 14711 or 47110")
    #expect(without("&#52;711 and NDcxMQ==", "4711") == "* and *")
  }

  @Test func whatHoldsNothingStaysAsItIs() {
    for text in ["", "Heron & Mast &amp; %zz \\u12 &#; \\", "100% of 0x41, aGVsbG8gd29ybGQ="] {
      #expect(without(text) == text)
    }
  }
}
