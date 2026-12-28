import SwiftUI
import Testing

@testable import Look

@MainActor @Suite struct PillTests {
  /// The ground of a pale pill, beside its words, on a page of this colour.
  private func ground(on page: Color, overWords: Bool) throws -> [UInt8] {
    let pill = Pill("Ask", .pale, id: "ask") {}
    let view = Group {
      if overWords { pill.overWords() } else { pill }
    }
    let renderer = ImageRenderer(content: view.padding(20).background(page))
    renderer.scale = 1
    let image = try #require(renderer.whole)
    let bytes = try #require(image.dataProvider?.data as Data?)
    // Well inside its left edge, and before the first letter.
    let start = image.height / 2 * image.bytesPerRow + 28 * image.bitsPerPixel / 8
    return Array(bytes[start..<(start + 4)])
  }

  @Test func whatPassesBelowAPillIsNotSeenThroughIt() throws {
    #expect(try ground(on: .red, overWords: true) == ground(on: .blue, overWords: true))
    #expect(try ground(on: .red, overWords: false) != ground(on: .blue, overWords: false))
  }
}
