import XCTest

/// The system looks at each screen for what assistive technology cannot use: missing names, small targets, weak contrast,
/// cut text and text that does not grow.
final class AccessibilityUITests: DemoCase {
  override func setUp() async throws { continueAfterFailure = true }

  /// Sizes that stop growing on purpose, because the screen has no more room: the foot of the signing sheet and the pill
  /// under the bots.
  private static let capped = [
    "Do this once", "Not now", "3 need you", "Read to the end to go on.",
  ]

  /// The part of the screen that no bar of glass lies over. What slides under one is measured together with the glass.
  private var clear: ClosedRange<CGFloat> {
    let above = [element("header.back"), element("roster.you")]
    let below = ["composer.text", "signing.scroll", "signing.approve"].map(element)
    let top = above.first(where: \.exists)?.frame.maxY ?? 0
    return top...(below.filter(\.exists).map(\.frame.minY).min() ?? app.frame.maxY)
  }

  private func audit(_ screen: String, without left: XCUIAccessibilityAuditType = []) throws {
    // The look at growing text moves everything, so contrast is measured before it.
    try audit(screen, for: .contrast)
    try audit(screen, for: .all.subtracting(.contrast).subtracting(left))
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
      // The list of bots and the row of an approval show the beginning. The rest is one tap away.
      case .textClipped where element.label.count > 40 || element.identifier.hasPrefix("bot."):
        return true
      default:
        XCTFail("\(screen): \(issue.compactDescription): \(element.label.prefix(60)) \(frame)")
        return true
      }
    }
  }

  func testBotsAndTalk() throws {
    start("talks", ["XINU_FACTS": "0"])
    see("bot.poppy")
    try audit("bots")
    open("poppy")
    try audit("talk")
  }

  /// The system draws a sheet of part of the height a little smaller, and the audit then takes its letters for too small.
  /// So their growth is looked at where the sheet has the whole height. Cut words are not looked at here: the audit
  /// measures while the sheet still grows with its text, and names other words each time.
  func testSigning() throws { try signing(without: [.dynamicType, .textClipped]) }

  func testSigningWithLargeLetters() throws {
    app.launchArguments = Self.largeText
    try signing(without: .textClipped)
  }

  private func signing(without left: XCUIAccessibilityAuditType) throws {
    start("card.approval", ["XINU_FACTS": "0"])
    open("poppy")
    review()
    try audit("signing", without: left)
    choose("always")
    see("signing.covers.tainted")
    // The new part comes in with a movement, and half-clear words have no contrast yet.
    _ = element("signing.approve").wait(for: \.isHittable, toEqual: false, timeout: 1)
    try audit("signing for longer", without: left)
  }

  func testDraft() throws {
    start("card.draft", ["XINU_FACTS": "0"])
    open("poppy")
    tap("action.edit")
    see("draft.text")
    try audit("draft")
  }

  func testPairing() throws {
    start("unpaired", ["XINU_FACTS": "0"])
    see("welcome.pair")
    try audit("welcome")
    tap("welcome.pair")
    tap("demo.code")
    see("pairing.digits")
    try audit("digits")
  }
}
