import XCTest

/// "What it knows": from "You", from a bot and from a message.
final class MemoryUITests: DemoCase {
  private func memory(_ scenario: String = "talks", trouble: String = "", dark: Bool = false) {
    start(scenario, trouble: trouble, ["XINU_OPEN": "memory", "XINU_DARK": dark ? "1" : "0"])
    see("memory")
  }

  private func openThing(_ words: String, _ line: UInt = #line) {
    let row = app.descendants(matching: .any).matching(identifier: "memory.thing")
      .matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    XCTAssertTrue(comes(row), "no “\(words)”", line: line)
    row.tap()
  }

  func testAThingIsForgottenAndComesBack() {
    memory()
    openThing("Orla Quist")
    see("memory.correct")
    picture("memory-open")
    let before = app.buttons.matching(identifier: "memory.bring_back").count
    tap("memory.forget")
    let all = app.buttons.matching(identifier: "memory.bring_back")
    let more = expectation(
      for: NSPredicate(format: "count == %d", before + 1), evaluatedWith: all)
    wait(for: [more], timeout: Self.patience)
    picture("memory-forgotten")
    all.firstMatch.tap()
    let less = expectation(for: NSPredicate(format: "count == %d", before), evaluatedWith: all)
    wait(for: [less], timeout: Self.patience)
  }

  func testAWrongThingIsPutRight() {
    memory()
    openThing("Allergic to peanuts")
    tap("memory.correct")
    let text = see("correct.text")
    text.tap()
    text.typeText(" and cashews")
    picture("memory-correct")
    tap("correct.save")
    isGone("correct.text")
    openThing("and cashews")
    picture("memory-corrected")
  }

  func testASearchLeadsToTheTalk() {
    memory()
    let field = see("memory.search")
    field.tap()
    field.typeText("peanuts")
    see("memory.said")
    picture("memory-search")
    tap("memory.said")
    see("composer.text")
  }

  func testItIsReadWithoutTheMac() {
    memory(trouble: "goes-away", dark: true)
    see("memory.offline")
    picture("memory-offline-dark")
  }

  func testSomethingIsWrittenDownByHand() {
    memory()
    tap("memory.add")
    tap("add.text")
    app.typeText("Never plan anything on Thursday evenings")
    picture("memory-add")
    tap("add.save")
    isGone("add.text")
    openThing("Never plan anything on Thursday evenings")
  }

  func testMemoryWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    memory()
    comesToRest("memory.ways")
    let page = app.frame
    for link in ["ways", "profile", "standing", "voices", "people", "wiki"] {
      let frame = see("memory.\(link)").frame
      XCTAssertFalse(frame.isEmpty, link)
      XCTAssertGreaterThanOrEqual(frame.minX, page.minX, link)
      XCTAssertLessThanOrEqual(frame.maxX, page.maxX, link)
    }
    openThing("Allergic to peanuts")
    picture("memory-largest")
  }

  func testMemoryFromTheRight() {
    app.launchArguments = [
      "-AppleTextDirection", "YES", "-NSForceRightToLeftWritingDirection", "YES",
    ]
    memory()
    openThing("Orla Quist")
    picture("memory-rtl")
  }

  func testNothingIsKnownYet() {
    memory("empty")
    seeText("Nothing yet")
    picture("memory-empty")
  }

  func testABotLeadsToWhatItKnows() {
    start("talks", ["XINU_OPEN": "bot.atlas"])
    see("bot.memory")
    picture("bot-with-memory")
    tap("bot.memory")
    seeText("knows about you in")
    picture("memory-of-a-bot")
  }

  func testYouLeadsToWhatAllKnow() {
    start("talks", ["XINU_OPEN": "you"])
    see("you.memory")
    picture("you-with-memory")
    tap("you.memory")
    see("memory")
  }

  func testAMessageIsForgotten() {
    start("talks", ["XINU_OPEN": "atlas"])
    see("composer.text")
    see("message.owner").press(forDuration: 1.2)
    let forget = app.buttons.matching(
      NSPredicate(format: "label BEGINSWITH %@", "Forget this")
    ).firstMatch
    XCTAssertTrue(comes(forget))
    picture("message-menu")
    forget.tap()
    seeText("No bot finds this message again")
    picture("message-forgotten")
  }
}
