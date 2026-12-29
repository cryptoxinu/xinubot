import XCTest

/// A plug-in from the page "You" to one thing in it that is turned on (L28b, rule 36).
final class PlugInUITests: DemoCase {
  func testInstallingAndTurningOneSkillOn() {
    start("scene.plug_ins")
    tap("roster.you")
    reach("you.plug_ins")
    comesToRest("plug_ins.garden-helper")
    picture("plug-ins")
    tap("plug_ins.garden-helper")
    see("plug_in.promise")
    XCTAssertFalse(
      app.descendants(matching: .any)["plug_in.skill.watering"].firstMatch.exists,
      "nothing can be turned on before the signature")
    comesToRest("plug_in.sign")
    picture("plug-in-waits")
    tap("plug_in.sign")
    see("signing.sheet")
    seeText("Install the plug-in")
    picture("plug-in-sheet")
    approve()
    see("plug_in.all")
    picture("plug-in-installed")
    goDown(to: "plug_in.skill.watering")
    tap("plug_in.skill.watering")
    app.buttons["On"].firstMatch.tap()
    see("signing.sheet")
    approve()
    seeText("1 of 3 on")
    picture("plug-in-on")
  }

  func testAServerOfItBecomesAConnection() {
    start("scene.plug_ins.programs")
    tap("roster.you")
    reach("you.plug_ins")
    tap("plug_ins.garden-helper")
    goDown(to: "plug_in.add.beds")
    comesToRest("plug_in.add.beds")
    picture("plug-in-programs")
    tap("plug_in.add.beds")
    app.buttons["For Work"].firstMatch.tap()
    see("signing.sheet")
    picture("plug-in-program-added")
  }

  func testAnUpdateAndTheWayOut() {
    start("scene.plug_ins.update", ["XINU_DARK": "1"])
    tap("roster.you")
    reach("you.plug_ins")
    tap("plug_ins.garden-helper")
    see("plug_in.update")
    comesToRest("plug_in.sign")
    picture("plug-in-update-dark")
    goDown(to: "plug_in.remove")
    picture("plug-in-end-dark")
    tap("plug_in.remove")
    seeText("Water the beds")
    XCTAssertTrue(app.buttons["Remove it and disconnect Seeds"].firstMatch.exists)
    picture("plug-in-remove-dark")
    app.buttons["Remove it"].firstMatch.tap()
    seeText("No plug-ins yet")
  }

  func testALinkIsAllThatIsAsked() {
    start("scene.plug_ins.none")
    tap("roster.you")
    reach("you.plug_ins")
    seeText("No plug-ins yet")
    picture("plug-ins-none")
    tap("plug_ins.add")
    let link = see("plug_in_add.link")
    XCTAssertFalse(see("plug_in_add.fetch").isEnabled)
    link.tap()
    link.typeText("github.com/example/garden")
    XCTAssertFalse(
      app.textFields["plug_in_add.version"].exists, "a version is asked of nobody")
    picture("plug-in-add")
    tap("plug_in_add.fetch")
    see("plug_in_add.done")
    tap("plug_in_add.look")
    see("plug_in.promise")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    start("scene.plug_ins")
    tap("roster.you")
    reach("you.plug_ins")
    comesToRest("plug_ins.garden-helper")
    picture("plug-ins-largest")
    tap("plug_ins.garden-helper")
    see("plug_in.promise")
    picture("plug-in-largest")
  }
}
