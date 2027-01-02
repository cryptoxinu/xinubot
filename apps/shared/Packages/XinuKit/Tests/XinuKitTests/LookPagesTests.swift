import Foundation
import ImageIO
import Look
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuProtocol

@testable import XinuKit

/// The pictures for the measure of the model's own look (R-408): `evals/live/look/draw.ts` writes the pages, and
/// `XINU_LOOK_PAGES=<folder> swift test --filter LookPagesTests` lays a picture of each beside them, as wide as a page on
/// the phone, light, with the time that each took. The host draws them on the Mac, so the Mac draws them here.
@MainActor @Suite struct LookPagesTests {
  private nonisolated static let folder =
    ProcessInfo.processInfo.environment["XINU_LOOK_PAGES"].map { URL(filePath: $0) }

  @Test(
    .enabled(
      if: folder != nil,
      "needs the pages of a model; runs by hand: XINU_LOOK_PAGES=<folder> swift test"
    ))
  func eachPageIsDrawn() throws {
    let folder = try #require(Self.folder)
    let views = try JSONDecoder().decode(
      [KitView].self, from: Data(contentsOf: folder.appending(path: "pages.json")))
    let clock = ContinuousClock()
    var times: [String: Double] = [:]
    for view in views {
      let start = clock.now
      let png = try #require(Self.picture(of: view), "\(view.id) was not drawn")
      times[view.id] = (clock.now - start) / .milliseconds(1)
      try png.write(to: folder.appending(path: "\(view.id).png"))
    }
    #expect(times.count == views.count && !views.isEmpty)
    try JSONEncoder().encode(times).write(to: folder.appending(path: "times.json"))
  }

  private static func picture(of view: KitView) -> Data? {
    let page = KitPage(KitModel(view), bot: .app) { _ in }
      .drawnStill(at: Drawn.clock.stamp("2027-03-11T09:41").date ?? .now)
    let renderer = ImageRenderer(
      content: page.padding(Space.page).frame(width: 393).fixedSize(
        horizontal: false, vertical: true
      )
      .background(Tint.canvas)
      .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
      .environment(\.colorScheme, .light).environment(\.locale, Locale(identifier: "en_GB"))
      .environment(\.timeZone, .gmt))
    renderer.scale = 2
    let data = NSMutableData()
    guard let image = renderer.whole,
      let file = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(file, image, nil)
    return CGImageDestinationFinalize(file) ? data as Data : nil
  }
}
