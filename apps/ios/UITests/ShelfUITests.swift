import XCTest

/// Where talks stand, a question beside the work of a bot, and another bot that is called in: in the running app. What
/// each of them does is tested without a window (`TalkShelfTests`).
final class ShelfUITests: DemoCase {
  private static let boats = "thread.thr_01JZ0000000000000000000081"
  private static let menu = "thread.thr_01JZ0000000000000000000082"
  private static let tent = "thread.thr_01JZ0000000000000000000083"
  private static let paint = "thread.thr_01JZ0000000000000000000085"

  func testTalksStandInTheirPlaces() {
    start("scene.shelf", ["XINU_OPEN": "bot.poppy"])
    goDown(to: Self.menu)
    goDown(to: "talks.away")
    seeText("Asleep until")
    picture("shelf")
    tap("talks.away")
    goDown(to: Self.paint)
    tap(Self.paint)
    see("thread.bring_back")
    XCTAssertFalse(element("composer.text").exists)
    picture("put-away")
    tap("thread.bring_back")
    see("composer.text")
  }

  func testATalkIsPutToSleepAndWokenFromItsMenu() {
    start("scene.shelf", ["XINU_OPEN": "bot.poppy"])
    goDown(to: Self.menu)
    tap(Self.menu)
    tap("thread.menu")
    tapInMenu("Let it sleep…")
    see("sleep.day")
    picture("sleep")
    tap("sleep.7")
    tap("sleep.save")
    see("thread.asleep")
    picture("asleep")
    tap("thread.menu")
    tapInMenu("Wake it")
    isGone("thread.asleep")
  }

  func testAQuestionBesideTheWorkAndABotThatIsCalledIn() {
    start("scene.shelf", ["XINU_OPEN": Self.boats])
    see("aside.atlas")
    see("message.asked")
    picture("beside")
    tap("composer.beside")
    send("Is it warm there?")
    seeText("Yes, there is still time.")
    see("composer.stop")
    write("@at")
    tap("composer.call.atlas")
    picture("called")
    tap("aside.stop")
    isGone("aside.atlas")
  }
}
