import XCTest

/// Walks through every screen once, keeps a picture of each and lets the system look for what assistive technology
/// cannot use.
final class ScreensUITests: DemoCase {
  private var isDark = false
  private var size = ""

  private func shot(_ name: String) {
    picture("\(isDark ? "dark" : "light")\(size)-\(name)")
  }

  private func begin(
    _ scenario: String, trouble: String = "", pace: Int = 40, _ more: [String: String] = [:]
  ) {
    app.launchArguments = size.isEmpty ? [] : Self.largestText
    start(
      scenario, trouble: trouble, pace: pace,
      ["XINU_FACTS": "0", "XINU_DARK": isDark ? "1" : "0"].merging(more) { $1 })
  }

  private func talks() {
    begin("talks")
    see("bot.poppy")
    shot("bots")
    open("poppy")
    shot("approval")
    tap("action.review")
    see("signing.sheet")
    shot("signing")
    choose("always")
    shot("signing-always")
    pullDown("signing.sheet")
    back()
    open("post")
    shot("draft")
    tap("action.edit")
    see("draft.text")
    shot("draft-edit")
    tap("card.done")
    back()
  }

  private func reading() {
    begin("talks", pace: 300)
    see("bot.poppy")
    for bot in ["atlas", "ledger", "scout"] {
      open(bot)
      shot(bot)
      back()
    }
    open("ledger")
    write("Which train should I take?")
    shot("typing")
    tap("composer.send")
    see("composer.stop")
    seeText("Take the")
    shot("streaming")
  }

  private func edges() {
    begin("unpaired")
    see("welcome.pair")
    shot("welcome")
    tap("welcome.pair")
    see("pairing.scan")
    shot("pairing-scan")
    reads("demo.code")
    see("pairing.digits")
    shot("pairing-digits")
    app.terminate()
    begin("talks", ["XINU_OWNER": "no"])
    see("lock.unlock")
    shot("lock")
    app.terminate()
    begin("talks", trouble: "no-internet,other-face")
    see("link.banner")
    shot("no-internet")
    app.terminate()
    begin("talks", trouble: "no-way")
    banner("Not connected")
    tap("link.banner")
    see("link.sheet")
    shot("no-way")
    app.terminate()
    begin("empty")
    see("roster")
    shot("empty")
  }

  /// Full access before it is signed, its sheet, and what the owner can say about people when it holds.
  private func access() {
    begin("talks", ["XINU_OPEN": "access"])
    see("access.on")
    shot("access-asks")
    tap("access.on")
    see("signing.sheet")
    shot("access-sheet")
    approve()
    see("access.off")
    seeText("Bots work without asking")
    shot("access-full")
    app.terminate()
    begin("talks", ["XINU_OPEN": "access.poppy"])
    see("access.own")
    shot("access-bot")
  }

  private func house() {
    begin("scene.house")
    comesToRest("strip.rooms")
    shot("house-strip")
    app.terminate()
    begin("scene.house", ["XINU_OPEN": "rooms"])
    comesToRest("rooms.sentence")
    shot("house-rooms")
    see("tile.Hall light").press(forDuration: 0.8)
    comesToRest("part.level")
    shot("house-lamp")
    pullDown("part")
    tap("rooms.add")
    comesToRest("add.sentence")
    shot("house-add")
    app.terminate()
    begin("scene.house.lost", ["XINU_OPEN": "rooms"])
    comesToRest("rooms.sentence")
    shot("house-lock-not-known")
  }

  private func shelf() {
    begin("scene.shelf", ["XINU_OPEN": "bot.poppy"])
    goDown(to: "talks.away")
    shot("shelf")
    begin("scene.shelf", ["XINU_OPEN": "thread.thr_01JZ0000000000000000000081"])
    see("aside.atlas")
    shot("beside")
    begin("scene.shelf", ["XINU_OPEN": "talk.sleep"])
    see("sleep.day")
    shot("sleep")
  }

  private func back() { tap("header.back") }

  func testTalksLight() { talks() }
  func testTalksDark() {
    isDark = true
    talks()
  }
  func testTalksLargest() {
    size = "-largest"
    talks()
  }
  func testHouseLight() { house() }
  func testHouseDark() {
    isDark = true
    house()
  }
  func testHouseLargest() {
    size = "-largest"
    house()
  }
  func testShelfLight() { shelf() }
  func testShelfDark() {
    isDark = true
    shelf()
  }
  func testShelfLargest() {
    size = "-largest"
    shelf()
  }
  func testReadingLight() { reading() }
  func testReadingDark() {
    isDark = true
    reading()
  }
  func testAccessLight() { access() }
  func testAccessDark() {
    isDark = true
    access()
  }
  func testAccessLargest() {
    size = "-largest"
    access()
  }
  func testEdgesLight() { edges() }
  func testEdgesDark() {
    isDark = true
    edges()
  }
}
