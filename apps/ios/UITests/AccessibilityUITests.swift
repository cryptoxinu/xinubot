import XCTest

/// The system looks at each screen for what assistive technology cannot use: missing names, small targets, weak contrast,
/// cut text and text that does not grow.
final class AccessibilityUITests: DemoCase {
  override func setUp() async throws { continueAfterFailure = true }

  /// Sizes that stop growing on purpose, because the screen has no more room: the band and the bar of the signing sheet.
  private static let capped = [
    "Approve", "Deny", "Your signature", "Read to the end to go on.",
  ]

  /// The part of the screen that no bar of glass lies over. What slides under one is measured together with the glass.
  private var clear: ClosedRange<CGFloat> {
    let above = [element("signing.close"), app.navigationBars.firstMatch]
    let below = ["composer.text", "signing.scroll", "signing.approve"].map(element)
    let top = above.first(where: \.exists)?.frame.maxY ?? 0
    return top...(below.filter(\.exists).map(\.frame.minY).min() ?? app.frame.maxY)
  }

  /// A screen comes in with a movement, and half-clear words have no contrast yet. So it has to stand still first.
  private func audit(_ screen: String, with part: String) throws {
    comesToRest(part)
    // The look at growing text moves everything, so contrast is measured before it.
    try audit(screen, for: .contrast)
    try audit(screen, for: .all.subtracting(.contrast))
  }

  private func audit(_ screen: String, for types: XCUIAccessibilityAuditType) throws {
    let clear = clear
    try app.performAccessibilityAudit(for: types) { issue in
      guard let element = issue.element else { return true }
      let frame = element.frame
      guard clear.contains(frame.minY), clear.contains(frame.maxY) else { return true }
      // The letter in a face and the mark of a list are decoration that VoiceOver passes over.
      if element.label.count == 1 { return true }
      switch issue.auditType {
      case .contrast where !element.isEnabled: return true
      case .dynamicType where Self.capped.contains(element.label): return true
      // The list and the row of an approval show the beginning. The rest is one tap away.
      case .textClipped where element.label.count > 40: return true
      default:
        XCTFail("\(screen): \(issue.compactDescription): \(element.label.prefix(60)) \(frame)")
        return true
      }
    }
  }

  func testBotsAndTalk() throws {
    start("talks", ["XINU_FACTS": "0"])
    try audit("bots", with: "bot.sage")
    open("sage")
    try audit("talk", with: "composer.text")
  }

  func testSigning() throws {
    start("card.approval", ["XINU_FACTS": "0"])
    open("sage")
    review()
    try audit("signing", with: "signing.approve")
    tap("signing.scroll")
    tap("signing.choice.always")
    try audit("signing for longer", with: "signing.covers.tainted")
  }

  func testDraft() throws {
    start("card.draft", ["XINU_FACTS": "0"])
    open("sage")
    tap("action.edit")
    try audit("draft", with: "draft.text")
  }

  func testPairing() throws {
    start("unpaired", ["XINU_FACTS": "0"])
    try audit("welcome", with: "welcome.pair")
    tap("welcome.pair")
    tap("demo.code")
    try audit("digits", with: "pairing.digits")
  }
}
