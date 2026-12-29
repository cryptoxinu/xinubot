import XCTest

/// Rule 31 of L35: what VoiceOver finds on each page of the window, in which order, and how large it is.
@MainActor
final class MacAccessTests: MacCase {
  /// Each thing that does something has a name, and is at least 24 by 24 points large, at the usual and at the largest
  /// letters. A link inside a sentence is as high as its line.
  private func walk(_ scene: String, _ pages: [String]) throws {
    try start(scene, at: "you")
    try see("header.sidebar")
    var faults: Set<String> = []
    for size in [1, 2] {
      for page in pages {
        try go("\(page)@\(size)")
        let parts = try reach()
        let acts = parts.filter(\.acts)
        // A decision is yes or no, and nothing else in the window can be used beside it.
        if acts.count < (page.hasSuffix("+sign") ? 2 : 3) {
          faults.insert("\(page) at \(size): only \(acts) can be used")
        }
        for part in acts where part.words.isEmpty { faults.insert("\(page): no name: \(part)") }
        for part in acts where part.kind != .link && !part.isWritten && part.isSmall {
          faults.insert("\(page) at \(size): too small: \(part)")
        }
        for part in parts where part.kind == .image && part.words.isEmpty {
          faults.insert("\(page): a picture without words: \(part)")
        }
        for part in parts where part.kind == .other && part.isLeaf && !part.words.isEmpty {
          faults.insert("\(page): words without a role: \(part)")
        }
      }
    }
    XCTAssert(faults.isEmpty, "\(faults.count)\n\(faults.sorted().joined(separator: "\n"))")
  }

  func testTheTalksAndWhatIsBesideThem() throws {
    try walk(
      "scene.mac.work",
      [
        "bot.poppy", "bot.poppy+computer", "bot.poppy+computer.full", "bot.poppy+search",
        "bot.mara+sign", "bot.ledger+sign", "inbox", "vault", "page.poppy", "access.poppy",
        "memory", "ways", "new_bot",
      ])
  }

  func testThePagesOfTheOwner() throws {
    try walk(
      "scene.mac.work",
      [
        "you", "mac", "device", "connection", "relay", "models", "limits", "access", "waiting",
        "folder", "setup",
      ])
  }

  func testATrip() throws {
    try walk("scene.mac.trip", ["bot.atlas", "bot.atlas+comparison", "can-do.atlas"])
  }

  func testACardBesideItsTalk() throws {
    try walk("scene.mac.draft", ["bot.post", "bot.post+card"])
  }

  func testAChoice() throws { try walk("scene.mac.choice", ["bot.poppy"]) }
  func testAnUpdate() throws { try walk("scene.mac.update", ["update", "update+sign"]) }

  func testTheRooms() throws {
    try walk("scene.house", ["rooms", "rooms+held.Big lamp", "bot.poppy"])
  }

  func testTheConnections() throws { try walk("scene.connections", ["connections"]) }

  // MARK: The order

  private func order(_ ids: [String], _ line: UInt = #line) throws {
    let found = try reach().map(\.id)
    let places = ids.map { found.firstIndex(of: $0) ?? -1 }
    XCTAssert(
      !places.contains(-1) && places == places.sorted(), "\(ids) at \(places)", line: line)
  }

  private func parts(_ names: [String], _ line: UInt = #line) throws {
    let found = try reach().map(\.words)
    for name in names { XCTAssert(found.contains(name), "no part \(name)", line: line) }
  }

  /// Sidebar, talk, panel, and each of the three has a name. A window of the usual size has room for two of them.
  func testTheWindowIsReadFromTheSidebarToThePanel() throws {
    try start("scene.mac.work", at: "bot.poppy")
    try see("roster.search")
    try order(["roster.search", "header.sidebar", "composer.text"])
    try parts(["Bots", "Talk"])
    try go("bot.poppy+computer")
    try see("panel.close")
    try order(["header.sidebar", "composer.text", "panel.close"])
    try parts(["Talk", "Panel"])
  }

  /// Also where the sidebar floats over the rest.
  func testAFloatingSidebarIsReadFirst() throws {
    try start("scene.mac.work", at: "bot.poppy", "sidebar", ["XINU_TEXT": "2"])
    try see("roster.search")
    try order(["roster.search", "header.sidebar", "composer.text"])
  }

  // MARK: What something lies over

  /// Behind a decision to sign nothing is read, and no key arrives there.
  func testNothingBehindADecisionIsRead() throws {
    try start("scene.mac.work", at: "bot.mara", "search,sign")
    try see("signing.approve")
    for id in ["roster.search", "roster.settings", "header.sidebar", "composer.text"] {
      isGone(id)
    }
    app.typeKey("x", modifierFlags: [])
    escape()
    XCTAssertEqual(try see("roster.search.text").value as? String ?? "", "")
  }

  // MARK: The keyboard and pointer

  func testTheComputerShortcutOpensTheWorkingBotsComputer() throws {
    try start("scene.mac.work", at: "bot.poppy")
    try see("header.computer")
    app.typeKey("i", modifierFlags: [.option, .command])
    try see("computer.stop")
    app.typeKey("i", modifierFlags: [.option, .command])
    isGone("computer.panel")
    try see("header.computer").click()
    try see("computer.stop")
  }

  func testAnArchivedBotComesBackFromSidebarSearch() throws {
    try start("scene.quiet", at: "page.mara")
    try see("bot.change").click()
    try see("bot.edit.archive").click()
    try see("bot.edit.archive.yes").click()
    try see("bot.edit.back")
    try go("bot.poppy")
    isGone("bot.mara")
    try see("roster.search").click()
    let search = try see("roster.search.text")
    search.click()
    search.typeText("mara")
    let bringBack = try see("archived.mara.back")
    XCTAssertFalse(app.staticTexts["Nothing matches"].exists)
    bringBack.click()
    isGone("archived.mara")
    try see("bot.mara")
  }

  /// A field takes the click anywhere in its frame, and not on its one line alone.
  func testAFieldTakesClicksAroundItsWords() throws {
    try start("scene.mac.work", at: "bot.poppy", "search")
    func click(above id: String, by gap: CGFloat) throws {
      let field = try see(id)
      field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
        .withOffset(CGVector(dx: 0, dy: -gap)).click()
    }
    try see("roster.search.text")
    try click(above: "composer.text", by: 5)
    app.typeKey("h", modifierFlags: [])
    try wait("the composer has the letter") { try see("composer.text").value as? String == "h" }
    try go("folder")
    try click(above: "folder.path", by: 8)
    app.typeKey("h", modifierFlags: [])
    try wait("the field has the letter") { try see("folder.path").value as? String == "h" }
  }

  /// Whoever writes about a card that lies beside the talk puts it away without leaving the field.
  func testEscapeInTheFieldPutsTheCardAway() throws {
    try start("scene.mac.draft", at: "bot.post", "card")
    try see("panel.close")
    let composer = try see("composer.text")
    app.typeKey("h", modifierFlags: [])
    try wait("the composer has the letter") { composer.value as? String == "h" }
    escape()
    isGone("panel.close")
    XCTAssertEqual(try see("composer.text").value as? String, "h")
  }

  /// The letters pick only when the card has the keyboard. In the composer they are text.
  func testALetterPicksOnceTheCardHasTheKeyboard() throws {
    try start("scene.mac.choice", at: "bot.poppy")
    let composer = try see("composer.text")
    app.typeKey("b", modifierFlags: [])
    try wait("the composer has the letter") { composer.value as? String == "b" }
    // Between the edge of the card and the keys of its rows.
    let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'action.'"))
    XCTAssert(rows.count > 2, "\(rows.count) rows")
    rows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
      .withOffset(CGVector(dx: -8, dy: 0)).click()
    XCTAssertGreaterThan(rows.count, 2, "clicking beside an option must not answer the question")
    app.typeKey("b", modifierFlags: [])
    // The demo closes the question without a word of what was picked.
    try wait("the question is answered") { rows.count == 0 }
    try see("card.question")
    XCTAssertEqual(rows.count, 0)
    XCTAssertEqual(composer.value as? String, "b")
  }
}
