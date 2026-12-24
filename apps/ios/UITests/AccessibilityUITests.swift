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

  /// A screen comes in with a movement, and half-clear words have no contrast yet. So it has to stand still first.
  private func audit(
    _ screen: String, with part: String, without left: XCUIAccessibilityAuditType = []
  ) throws {
    comesToRest(part)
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
    try audit("bots", with: "bot.poppy")
    open("poppy")
    try audit("talk", with: "composer.text")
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
    try audit("signing", with: "signing.approve", without: left)
    choose("always")
    try audit("signing for longer", with: "signing.limits", without: left)
    tap("signing.limits")
    try audit("its limits", with: "signing.covers.tainted", without: left)
  }

  /// Pages with little on them show every word at the largest letters. The audit names whole words on these pages too, so
  /// the height of a text is measured against what its words need.
  func testEmptyPagesWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    for (scene, place, words) in [
      ("empty", "", "Bots that you make on your Mac show up here."),
      ("scene.quiet", "inbox", "Your bots will ask here when something does."),
    ] {
      start(scene, ["XINU_FACTS": "0", "XINU_OPEN": place])
      let text = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words))
        .firstMatch
      XCTAssertTrue(text.waitForExistence(timeout: Self.patience), "no “\(words)”")
      let needed = Self.height(of: words, width: text.frame.width)
      XCTAssertGreaterThan(text.frame.height, needed * 0.9, "“\(words)” is cut")
    }
  }

  func testThePickedAnswerWithTheLargestLetters() throws {
    app.launchArguments = Self.largestText
    start("scene.heard", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    see("answered.0")
    try app.performAccessibilityAudit(for: .textClipped) { issue in
      if issue.element?.label == "Friday at 19:00" { XCTFail("the picked answer is cut") }
      return true
    }
  }

  private static func height(of words: String, width: CGFloat) -> CGFloat {
    let font = UIFont.preferredFont(
      forTextStyle: .body,
      compatibleWith: UITraitCollection(
        preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge))
    let room = CGSize(width: width + 1, height: .greatestFiniteMagnitude)
    return (words as NSString).boundingRect(
      with: room, options: .usesLineFragmentOrigin, attributes: [.font: font], context: nil
    ).height
  }

  func testVault() throws {
    start("talks", ["XINU_FACTS": "0", "XINU_OPEN": "vault"])
    let shop = "vault.item.itm_01JZ0000000000000000000001"
    try audit("vault", with: shop)
    tap(shop)
    try audit("something in the vault", with: "vault.choice.1")
    tap("vault.show")
    try audit("a value", with: "show.value.password")
  }

  func testDraft() throws {
    start("card.draft", ["XINU_FACTS": "0"])
    open("poppy")
    tap("action.edit")
    try audit("draft", with: "draft.text")
  }

  func testPairing() throws {
    start("unpaired", ["XINU_FACTS": "0"])
    try audit("welcome", with: "welcome.pair")
    tap("welcome.pair")
    reads("demo.code")
    try audit("digits", with: "pairing.digits")
  }
}
