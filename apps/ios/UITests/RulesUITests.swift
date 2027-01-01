import XCTest

/// The owner's rules in the running app.
final class RulesUITests: DemoCase {
  func testTheRulesOfABotAreChangedThere() {
    start("scene.quiet", ["XINU_OPEN": "access.mara"])
    tap("access.rules")
    see("rules.mode")
    picture("rules-bot")
    tap("rules.mode")
    app.buttons["only looks things up"].firstMatch.tap()
    see("signing.approve")
    picture("rules-sheet")
  }

  func testTheUsagePageOpensTheRuleThatAskedMost() {
    start("talks", ["XINU_OPEN": "models"])
    tap("models.rule")
    see("rule.mode.ask")
    see("rules.mode")
    picture("rule-mode")
  }

  func testTheAmountsOfTheDaysStandInNumbersToo() {
    start("talks", ["XINU_OPEN": "models"])
    see("models.numbers")
    // It lies at the lower edge of the screen, where a touch belongs to the system.
    app.swipeUp()
    reach("models.numbers")
    see("models.days")
    picture("models-days")
  }

  func testTheLogIsSearched() {
    start("talks", ["XINU_OPEN": "mac"])
    // What the Mac says of itself comes in above the cards and moves them down.
    see("mac.parts")
    comesToRest("mac.log")
    tap("mac.log")
    see("log.entry")
    tap("log.words")
    app.typeText("nothing like this\n")
    see("log.empty")
    picture("log-empty")
  }

  func testAFloorRuleSaysWhyThereIsNothingToChoose() {
    start("talks", ["XINU_OPEN": "rule.floor.money"])
    see("rule.floor.money")
    picture("rule-floor")
    tap("rule.all")
    see("rules.always")
    picture("rules-all")
  }

  func testAPermissionForASiteIsAskedFor() {
    start("talks", ["XINU_OPEN": "allow"])
    tap("allow.whom")
    app.buttons["open a site"].firstMatch.tap()
    tap("allow.site")
    app.typeText("shop.example")
    see("allow.reach")
    picture("allow-site")
    tap("allow.sign")
    see("signing.approve")
  }

  func testLessOfAPieceOfWorkHoldsAtOnceAndMoreIsSigned() {
    let work = "man_01JZ0000000000000000000001"
    start("scene.suggestions", ["XINU_OPEN": "mandates"])
    tap("mandates.change.\(work)")
    see("mandates.edit.\(work)")
    picture("mandate-edit")
    tap("mandates.edit.away")
    app.buttons["a day"].firstMatch.tap()
    tap("mandates.edit.keep")
    // It is the list again, and nothing had to be signed.
    tap("mandates.change.\(work)")
    tap("mandates.edit.away")
    app.buttons["7 days"].firstMatch.tap()
    tap("mandates.edit.keep")
    see("signing.approve")
    picture("mandate-more")
  }
}
