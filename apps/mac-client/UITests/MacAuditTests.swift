import AppKit
import XCTest

/// The system looks at the pages of the window for what assistive technology cannot use: missing names, weak contrast,
/// things that do nothing or that nothing holds.
@MainActor
final class MacAuditTests: MacCase {
  private struct Page {
    let scene: String
    let place: String
    var layer = ""
    /// Something that is there once the page is.
    let part: String
  }

  private static let pages = [
    Page(scene: "scene.mac.talk", place: "bot.poppy", part: "composer.text"),
    Page(scene: "scene.mac.work", place: "bot.poppy", layer: "computer", part: "panel.close"),
    Page(scene: "scene.mac.work", place: "bot.mara", layer: "sign", part: "signing.approve"),
    Page(scene: "scene.mac.draft", place: "bot.post", layer: "card", part: "panel.close"),
    Page(scene: "scene.mac.choice", place: "bot.poppy", part: "composer.text"),
    Page(scene: "scene.mac.work", place: "inbox", part: "header.sidebar"),
    Page(scene: "scene.mac.work", place: "you", part: "header.sidebar"),
    Page(scene: "scene.house", place: "rooms", part: "tile.Hall light"),
  ]
  /// Pages of rows and tables. One look at them is enough, as their colours are those of the others.
  private static let lists = [
    Page(scene: "scene.mac.work", place: "vault", part: "header.sidebar"),
    Page(scene: "scene.mac.work", place: "models", part: "header.sidebar"),
    Page(scene: "scene.mac.trip", place: "bot.atlas", layer: "comparison", part: "panel.close"),
    Page(scene: "scene.mac.trip", place: "can-do.atlas", part: "header.sidebar"),
    Page(scene: "scene.connections", place: "connections", part: "header.sidebar"),
  ]
  /// The least that words need, as in `LookTests`, which holds every colour of the app to it.
  private static let least = 4.5
  private static let fade: CGFloat = 80

  /// The machine that runs this has a screen with one pixel for each point. A line of a small letter is thinner than
  /// that and drawn paler than it is, so colours are measured where the lines are as wide as a pixel. They are the same
  /// at every size.
  private static let large = "2"

  func testInLight() throws {
    try audit(["XINU_DARK": "0"], for: .all.subtracting(.contrast))
  }

  func testTheLists() throws {
    try audit(["XINU_DARK": "0"], Self.lists, for: .all.subtracting(.contrast))
    try audit(["XINU_DARK": "0", "XINU_TEXT": Self.large], Self.lists, for: .contrast)
  }

  func testWithLargeLetters() throws { try audit(["XINU_DARK": "0", "XINU_TEXT": Self.large]) }

  func testInDark() throws {
    try audit(["XINU_DARK": "1", "XINU_TEXT": Self.large], for: .contrast)
  }

  func testWithMoreContrast() throws {
    for dark in ["0", "1"] {
      try audit(
        ["XINU_DARK": dark, "XINU_CONTRAST": "1", "XINU_TEXT": Self.large], for: .contrast)
    }
  }

  private func audit(
    _ look: [String: String], _ pages: [Page] = pages, for types: XCUIAccessibilityAuditType = .all
  ) throws {
    for page in pages {
      try start(page.scene, at: page.place, page.layer, look)
      let name = "\(page.place) \(page.layer) \(look.sorted { $0.key < $1.key }.map(\.value))"
      guard element(page.part).waitForExistence(timeout: Self.patience) else {
        XCTFail("\(name): there is no \(page.part)")
        continue
      }
      // A page comes in with a movement, and half-clear words have no contrast yet.
      Thread.sleep(forTimeInterval: 1.5)
      let field = ["composer.text", "rooms.talk"].map(element).first(where: \.exists)?.frame
      try app.performAccessibilityAudit(for: types) { issue in
        guard let element = issue.element, !self.isFine(issue, element, field: field) else {
          return true
        }
        XCTFail(
          "\(name): \(issue.compactDescription): \(element.elementType.rawValue) "
            + "“\(Self.words(element).prefix(60))” \(element.identifier) \(element.frame)")
        return true
      }
      app.terminate()
    }
  }

  private static func words(_ element: XCUIElement) -> String {
    element.label.isEmpty ? element.value as? String ?? "" : element.label
  }

  /// What the system names although nobody misses anything there.
  private func isFine(
    _ issue: XCUIAccessibilityAuditIssue, _ element: XCUIElement, field: CGRect?
  ) -> Bool {
    let kind = element.elementType
    let isNameless = element.label.isEmpty && element.identifier.isEmpty
    switch issue.auditType {
    case .contrast:
      // What cannot be used now is drawn paler on purpose, and a letter alone is a mark that VoiceOver passes over.
      if !element.isEnabled || Self.words(element).count == 1 { return true }
      // What slides under the field at the foot fades out above it.
      if let field, element.frame.minY < field.minY,
        element.frame.intersects(field.union(field.offsetBy(dx: 0, dy: -Self.fade)))
      {
        return true
      }
      return isReadable(element)
    // The shop that may be paid is an address, and that is its name.
    case .sufficientElementDescription where element.identifier == "vault.part": return true
    // Nothing is read there: a fade that is hidden from VoiceOver, or the box in which a list lays out its rows.
    case .sufficientElementDescription, .elementDetection:
      return isNameless && [.other, .group].contains(kind)
    // The box of the whole window. What lies under a decision is out of it as long as the decision is open.
    case .parentChild: return isNameless && kind == .group
    default: return isNameless && kind == .other
    }
  }

  /// The system takes the picture beside the words for a part of them, and the soft edge of a thin letter for its
  /// colour. So its doubt is looked into: the ground is what most of the element has, and against it stands the pixel
  /// that is farthest from it.
  private func isReadable(_ element: XCUIElement) -> Bool {
    let shot = element.screenshot()
    guard let picture = NSBitmapImageRep(data: shot.pngRepresentation) else { return false }
    var counts: [[Int]: Int] = [:]
    for x in 0..<picture.pixelsWide {
      for y in 0..<picture.pixelsHigh {
        guard let colour = picture.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
        let parts = [colour.redComponent, colour.greenComponent, colour.blueComponent]
        counts[parts.map { Int(($0 * 255).rounded()) }, default: 0] += 1
      }
    }
    guard let ground = counts.max(by: { $0.value < $1.value })?.key else { return false }
    let most = counts.keys.map { Self.contrast($0, ground) }.max() ?? 1
    print("contrast \(most) at \(element.frame) “\(Self.words(element).prefix(40))”")
    if most >= Self.least { return true }
    let kept = XCTAttachment(screenshot: shot)
    kept.lifetime = .keepAlways
    add(kept)
    return false
  }

  private static func contrast(_ one: [Int], _ other: [Int]) -> Double {
    func light(_ colour: [Int]) -> Double {
      zip(colour, [0.2126, 0.7152, 0.0722]).map { part, share in
        let value = Double(part) / 255
        return share * (value <= 0.040_45 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4))
      }.reduce(0, +)
    }
    let (a, b) = (light(one) + 0.05, light(other) + 0.05)
    return max(a, b) / min(a, b)
  }
}
