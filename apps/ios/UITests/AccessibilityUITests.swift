import XCTest

/// The system looks at each screen for what assistive technology cannot use: missing names, small targets, weak contrast,
/// cut text and text that does not grow.
final class AccessibilityUITests: DemoCase {
  override func setUp() async throws { continueAfterFailure = true }

  /// Sizes that stop growing on purpose, because the screen has no more room: the foot of the signing sheet and the pill
  /// under the bots.
  private static let capped = [
    "Do this once", "Pay 18.40 EUR", "Not now", "3 need you", "Read to the end to go on.",
  ]

  private static let item = "something in the vault"
  private static let addresses = ["sam@example.com", "market.example"]

  /// The part of the screen that no bar of glass lies over. What slides under one is measured together with the glass.
  private var clear: ClosedRange<CGFloat> {
    let above = [element("header.back"), element("roster.you")]
    let below = ["composer.text", "signing.scroll", "signing.approve"].map(element)
    // Over the button at the foot of a page the words fade out.
    let foot = ["rules.allow", "allow.sign", "file.save", "memory.add"].map(element)
    let top = above.first(where: \.exists)?.frame.maxY ?? 0
    let ends =
      below.filter(\.exists).map(\.frame.minY) + foot.filter(\.exists).map { $0.frame.minY - 44 }
    return top...(ends.min() ?? app.frame.maxY)
  }

  /// A screen comes in with a movement, and half-clear words have no contrast yet. So it has to stand still first. `bars`
  /// are the controls that lie on a bar of glass themselves: each has to be there, and is judged where it lies.
  private func audit(
    _ screen: String, with part: String, bars: [String] = [],
    without left: XCUIAccessibilityAuditType = [],
    small: ((_ label: String, _ height: CGFloat) -> Void)? = nil
  ) throws {
    comesToRest(part)
    // The look at growing text moves everything, so contrast is measured before it.
    try audit(screen, for: .contrast, bars: bars)
    try audit(screen, for: .all.subtracting(.contrast).subtracting(left), bars: bars, small: small)
  }

  private func audit(
    _ screen: String, for types: XCUIAccessibilityAuditType, bars: [String],
    small: ((_ label: String, _ height: CGFloat) -> Void)? = nil
  ) throws {
    let clear = clear
    let controls = bars.map { id in
      let control = see(id)
      return (id: id, label: control.label, frame: control.frame.insetBy(dx: -1, dy: -1))
    }
    let pill = element("allow.bot").exists ? element("allow.bot").frame : nil
    let seen = types.contains(.contrast) ? app.screenshot() : nil
    try app.performAccessibilityAudit(for: types) { issue in
      guard let element = issue.element else { return true }
      let frame = element.frame
      let isOnBar = controls.contains {
        $0.id == element.identifier || $0.label == element.label && $0.frame.contains(frame)
      }
      if isOnBar {
        // A bar keeps its height: its words stop growing on purpose, and a long name shows its beginning.
        if [.dynamicType, .textClipped].contains(issue.auditType) { return true }
      } else {
        guard clear.contains(frame.minY), clear.contains(frame.maxY) else { return true }
      }
      // The letter in a face and the mark of a list are decoration that VoiceOver passes over.
      if element.label.count == 1 { return true }
      let hasFace = element.identifier == "allow.bot" || frame == pill
      switch issue.auditType {
      case .contrast where !element.isEnabled: return true
      // The audit can mistake the face in a pill or glass behind the words for lettering.
      case .contrast where (isOnBar || hasFace) && (seen?.contrast(in: frame) ?? 0) >= 4.5:
        return true
      // Its words are ink on grey. What is measured there is the face of the bot beside them.
      case .contrast where screen == Self.item && element.label == "Poppy": return true
      case .dynamicType where Self.capped.contains(element.label): return true
      // The list of bots and the row of an approval show the beginning. The rest is one tap away.
      case .textClipped where element.label.count > 40 || element.identifier.hasPrefix("bot."):
        return true
      // The second line of a thing in the vault goes on where it is opened, and an address breaks in its pill.
      case .textClipped where Self.addresses.contains(element.label): return true
      // An address is what it is.
      case .sufficientElementDescription where Self.addresses.contains(element.label): return true
      case .dynamicType where small != nil:
        small?(element.label, frame.height)
        return true
      default:
        XCTFail("\(screen): \(issue.compactDescription): \(element.label.prefix(60)) \(frame)")
        return true
      }
    }
  }

  func testBotsAndTalk() throws {
    start("talks", ["XINU_FACTS": "0"])
    try audit(
      "bots", with: "bot.poppy", bars: ["roster.you", "roster.search", "roster.new_bot"])
    open("poppy")
    var small: [String: CGFloat] = [:]
    let bars = ["header.back", "thread.title", "thread.menu", "composer.add", "composer.text"]
    try audit("talk", with: "composer.text", bars: bars) { small[$0] = $1 }
    guard !small.isEmpty else { return }
    // The audit changes the letters and looks a moment later. A busy computer has not drawn the whole talk anew by then,
    // and the audit names all of it. So what it names is measured in a talk that began with large letters.
    app.launchArguments = Self.largeText
    start("talks", ["XINU_FACTS": "0"])
    open("poppy")
    comesToRest("composer.text")
    for (label, height) in small {
      let large = text(like: label)
      // The talk is longer than the screen now. First back to its beginning, then to its end.
      for _ in 0..<6 where !large.exists { app.swipeDown() }
      for _ in 0..<6 where !large.exists { app.swipeUp() }
      guard large.exists else {
        XCTFail("talk: with large letters there is no “\(label.prefix(60))”")
        continue
      }
      let grown = large.frame.height
      XCTContext.runActivity(named: "“\(label.prefix(30))” is \(height), then \(grown) high") { _ in
      }
      XCTAssertGreaterThan(grown, height * 1.25, "talk: “\(label.prefix(60))” does not grow")
    }
  }

  /// The numbers may have changed since: a talk says the time, and how long an answer still counts.
  private func text(like label: String) -> XCUIElement {
    let pattern = NSRegularExpression.escapedPattern(for: label)
      .replacingOccurrences(of: "[0-9]+", with: "[0-9]+", options: .regularExpression)
    return app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", pattern)).firstMatch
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
    try audit(
      "signing", with: "signing.approve",
      bars: ["signing.approve", "signing.choice.always", "signing.deny"], without: left)
    choose("always")
    let foot = ["signing.approve", "signing.back"]
    try audit("signing for longer", with: "signing.limits", bars: foot, without: left)
    tap("signing.limits")
    try audit("its limits", with: "signing.covers.tainted", bars: foot, without: left)
  }

  func testMemory() throws {
    start("talks", ["XINU_FACTS": "0", "XINU_OPEN": "memory"])
    tap("memory.thing")
    try audit("memory", with: "memory.search")
  }

  /// The pages on which the owner changes something: each with a part that is there when it is loaded.
  private static let ofRules = [
    ("suggestions", "suggestion.prp_1"), ("rules.mara", "rules.mode"),
    ("rule.floor.money", "rule.all"),
    ("allow", "allow.whom"), ("access.mara", "access.rules"), ("edit.mara", "bot.edit.text"),
  ]
  private static let ofTexts = [
    ("voices", "voices.audiences"), ("voice.personal-friend", "file.text"),
    ("people", "people.search"),
    ("file.owner/STANDING.md", "file.text"), ("history.owner/STANDING.md", "history"),
  ]
  private static let ofTheMac = [
    ("models", "models.numbers"), ("limits", "limits.routines"), ("log", "log.entry"),
    ("memory", "memory.search"),
    ("mandates", "mandates.change.man_01JZ0000000000000000000001"),
    ("from_phone", "health_days.on"),
  ]

  func testEditorsOfRules() throws { try editors(Self.ofRules) }
  func testEditorsOfTexts() throws { try editors(Self.ofTexts) }
  func testEditorsOfTheMac() throws { try editors(Self.ofTheMac) }
  func testEditorsOfRulesWithLargeLetters() throws { try editors(Self.ofRules, areLarge: true) }
  func testEditorsOfTextsWithLargeLetters() throws { try editors(Self.ofTexts, areLarge: true) }
  func testEditorsOfTheMacWithLargeLetters() throws { try editors(Self.ofTheMac, areLarge: true) }

  private func editors(_ pages: [(String, String)], areLarge: Bool = false) throws {
    if areLarge { app.launchArguments = Self.largeText }
    let left: XCUIAccessibilityAuditType = areLarge ? .textClipped : [.dynamicType, .textClipped]
    for (place, part) in pages {
      start("scene.suggestions", ["XINU_FACTS": "0", "XINU_OPEN": place])
      comesToRest(part)
      picture("audit-\(place.replacingOccurrences(of: "/", with: "-"))")
      try audit(place, with: part, without: left)
    }
  }

  func testShelf() throws { try shelf(without: [.dynamicType, .textClipped]) }

  func testShelfWithLargeLetters() throws {
    app.launchArguments = Self.largeText
    try shelf(without: .textClipped)
  }

  private func shelf(without left: XCUIAccessibilityAuditType) throws {
    start("scene.shelf", ["XINU_FACTS": "0", "XINU_OPEN": "bot.poppy"])
    goDown(to: "talks.away")
    try audit("shelf", with: "talks.away", without: left)
    start(
      "scene.shelf",
      ["XINU_FACTS": "0", "XINU_OPEN": "thread.thr_01JZ0000000000000000000081"])
    try audit("beside", with: "aside.atlas", without: left)
  }

  /// Pages with little on them show every word at the largest letters. The audit names whole words on these pages too, so
  /// the height of a text is measured against what its words need.
  func testEmptyPagesWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    for (scene, place, words) in [
      ("empty", "", "Make the first one with the plus at the top."),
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

  /// Growing letters move these pages: a row leaves the list, a name stands above its button and not beside it. The audit
  /// takes what went for text that does not grow. So growth is measured with the largest letters below.
  func testVault() throws {
    start("talks", ["XINU_FACTS": "0", "XINU_OPEN": "vault"])
    try audit("vault", with: Self.shop, without: .dynamicType)
    tap(Self.shop)
    try audit(Self.item, with: "vault.choice.1", without: .dynamicType)
    tap("vault.show")
    try audit("a value", with: "show.value.password", without: .dynamicType)
  }

  func testTheVaultGrowsWithTheLetters() {
    let usual = heightsInTheVault()
    app.launchArguments = Self.largestText
    for (words, height) in heightsInTheVault() {
      XCTAssertGreaterThan(height, (usual[words] ?? 0) * 1.5, "“\(words)” does not grow")
    }
  }

  private func heightsInTheVault() -> [String: CGFloat] {
    start("talks", ["XINU_FACTS": "0", "XINU_OPEN": "vault"])
    var heights = ["the row": see(Self.shop).frame.height]
    func measure(_ words: String) {
      let text = app.staticTexts[words].firstMatch
      XCTAssertTrue(comes(text), "no “\(words)”")
      heights[words] = text.frame.height
    }
    tap(Self.shop)
    for words in ["Northern Market", "market.example"] { measure(words) }
    let place = see("vault.place")
    heights["the pill of a place"] = place.frame.height
    XCTAssertLessThanOrEqual(place.frame.maxX, app.frame.maxX)
    // A listener hears a field and what stands in it as one.
    let user = see("vault.field.user")
    XCTAssertEqual([user.label, user.value as? String], ["User name", "sam@example.com"])
    tap("vault.show")
    for words in ["Password", "Only you can see this."] { measure(words) }
    return heights
  }

  private static let shop = "vault.item.itm_01JZ0000000000000000000001"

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
