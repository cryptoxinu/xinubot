import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

/// The page where the owner points at a thing, before the tap and after it, in light and dark and at the largest letters.
@MainActor @Suite struct PointPictureTests {
  /// A desktop with one window, as wide as that of the bot's Mac.
  private let screen = Image(size: CGSize(width: 1440, height: 900), opaque: true) { context in
    context.fill(
      Path(CGRect(x: 0, y: 0, width: 1440, height: 900)),
      with: .color(Color(red: 0.24, green: 0.42, blue: 0.6)))
    context.fill(
      Path(roundedRect: CGRect(x: 300, y: 160, width: 840, height: 560), cornerRadius: 20),
      with: .color(.white))
    context.draw(
      Text(verbatim: "Send").font(.system(size: 28)).foregroundStyle(.black),
      at: CGPoint(x: 1040, y: 660))
  }

  @Test(arguments: [nil, CGPoint(x: 1040.0 / 1440, y: 660.0 / 900)])
  func thePage(place: CGPoint?) async throws {
    let isPhone = Size.target == Size.touch
    for isLargest in isPhone ? [false, true] : [false] {
      let size = isPhone ? CGSize(width: 393, height: 760) : CGSize(width: 720, height: 640)
      for scheme in [ColorScheme.light, .dark] {
        let picture = Pointing(
          image: screen, size: CGSize(width: 1440, height: 900), place: place)
        let page = PointSheet(picture) { _ in }.frame(width: size.width, height: size.height)
          .environment(\.glassIsSolid, true).environment(\.colorScheme, scheme)
          .environment(\.locale, Locale(identifier: "en_GB"))
          .dynamicTypeSize(isLargest ? .accessibility5 : .large)
        let image = try #require(await WindowPicture.settled(page, scheme, once: { true }))
        #expect(!CardHarness.isOneColour(image))
        let name = [
          isPhone ? "phone" : "mac", place == nil ? "empty" : "marked",
          isLargest ? "largest" : "usual", scheme == .dark ? "dark.png" : "light.png",
        ].joined(separator: "-")
        Testing.Attachment.record(image, named: "point-\(name)", as: .png)
        try save(image, file: name)
      }
    }
  }

  private func save(_ image: CGImage, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/point")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = try #require(
      CGImageDestinationCreateWithURL(
        folder.appending(path: file) as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}
