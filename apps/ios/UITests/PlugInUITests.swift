import XCTest

/// A plug-in from the page "You" to the switch of one of its skills (L28b, rule 36).
final class PlugInUITests: DemoCase {
  func testInstallingAndTurningOneSkillOn() {
    start("scene.plug_ins")
    tap("roster.you")
    goDown(to: "you.plug_ins")
    tap("you.plug_ins")
    comesToRest("plug_ins.garden-helper")
    picture("plug-ins")
    tap("plug_ins.garden-helper")
    see("plug_in.promise")
    XCTAssertFalse(app.switches.firstMatch.exists, "nothing can be on before the signature")
    comesToRest("plug_in.sign")
    picture("plug-in-waits")
    tap("plug_in.sign")
    see("signing.sheet")
    seeText("Install the plug-in")
    picture("plug-in-sheet")
    approve()
    seeText("Nothing is on")
    let one = see("plug_in.skill.watering")
    XCTAssertEqual(one.value as? String, "0")
    picture("plug-in-installed")
    one.switches.firstMatch.exists ? one.switches.firstMatch.tap() : one.tap()
    see("signing.sheet")
    approve()
    seeText("1 of 3 skills on")
    picture("plug-in-on")
  }

  func testAServerOfItBecomesAConnection() {
    start("scene.plug_ins.programs")
    tap("roster.you")
    goDown(to: "you.plug_ins")
    tap("you.plug_ins")
    tap("plug_ins.garden-helper")
    goDown(to: "plug_in.add.beds")
    picture("plug-in-programs")
    tap("plug_in.add.beds")
    app.buttons["For Work"].firstMatch.tap()
    see("signing.sheet")
    picture("plug-in-program-added")
  }

  func testAnUpdateAndTheWayOut() {
    start("scene.plug_ins.update", ["XINU_DARK": "1"])
    tap("roster.you")
    goDown(to: "you.plug_ins")
    tap("you.plug_ins")
    tap("plug_ins.garden-helper")
    see("plug_in.update")
    comesToRest("plug_in.sign")
    picture("plug-in-update-dark")
    goDown(to: "plug_in.remove")
    picture("plug-in-end-dark")
    tap("plug_in.remove")
    app.buttons["Remove it"].firstMatch.tap()
    seeText("No plug-ins yet")
  }

  func testALinkAsksForItsVersion() {
    start("scene.plug_ins.none")
    tap("roster.you")
    goDown(to: "you.plug_ins")
    tap("you.plug_ins")
    seeText("No plug-ins yet")
    picture("plug-ins-none")
    tap("plug_ins.add")
    let link = see("plug_in_add.link")
    link.tap()
    link.typeText("github.com/example/garden")
    XCTAssertFalse(see("plug_in_add.fetch").isEnabled)
    let version = see("plug_in_add.version")
    version.tap()
    version.typeText("v1.0.0")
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
    goDown(to: "you.plug_ins")
    tap("you.plug_ins")
    comesToRest("plug_ins.garden-helper")
    picture("plug-ins-largest")
    tap("plug_ins.garden-helper")
    see("plug_in.promise")
    picture("plug-in-largest")
  }
}
