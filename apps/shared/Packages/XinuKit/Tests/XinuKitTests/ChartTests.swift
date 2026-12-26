import CoreGraphics
import Testing
import XinuProtocol

@testable import XinuKit

/// Lines and bars that are told apart without their colour.
@MainActor @Suite struct ChartTests {
  private func words(_ kind: String, _ count: Int) throws -> ChartWords {
    let series = (0..<count).map { "{\"name\":\"Fund \($0)\",\"values\":[1,\($0 + 2),3]}" }
    let view = try TrustTests.view(
      "{\"type\":\"chart\",\"id\":\"c\",\"kind\":\"\(kind)\",\"x\":[\"a\",\"b\",\"c\"],\"series\":[\(series.joined(separator: ","))]}"
    )
    guard case .chart(let chart)? = view.block("c") else { throw CancellationError() }
    return ChartWords(chart, Drawn.clock)
  }

  @Test func fiveSeriesLookLikeFive() throws {
    let lines = try words("line", 5)
    #expect(lines.hasEndNames)
    for (place, look) in lines.looks.enumerated() {
      #expect(!lines.looks[(place + 1)...].contains(look), "line \(place)")
      // The rest without colour too: by its gaps. The first two are as light and as dark as they are drawn.
      let others = lines.looks[max(place + 1, 2)...]
      #expect(!others.contains { $0.dash == look.dash }, "line \(place)")
    }
    let bars = try words("bars", 5)
    #expect(!bars.hasEndNames)
    #expect(Set(bars.looks.map(\.tone)).count == 5)
    // Two lines stay as they are drawn: one loud, one quiet.
    #expect(try !words("line", 2).hasEndNames)
  }

  @Test(arguments: [
    [CGFloat]([10, 12, 11, 90, 91]), [0, 0, 0, 0, 0], [100, 100, 100], [50], [95, 5, 96, 97],
  ])
  func namesAtTheEndsDoNotTouch(ends: [CGFloat]) {
    let places = EndNames.places(ends, height: 14, low: 0, high: 100)
    let order = places.sorted()
    for (above, below) in zip(order, order.dropFirst()) { #expect(below - above >= 13.99) }
    #expect(order[0] >= 7 && order[order.count - 1] <= 93)
    // The upper line has the upper name.
    for (a, b) in zip(ends.indices, ends.indices.dropFirst()) where ends[a] < ends[b] {
      #expect(places[a] < places[b])
    }
  }
}
