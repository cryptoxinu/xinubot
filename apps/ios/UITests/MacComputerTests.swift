import XCTest

/// The bot's own Mac in the view, in each state that the daemon tells of (L60b).
final class MacComputerTests: DemoCase {
  private let row = "computers.cmp_mac_personal"

  private func look(_ kind: String) {
    start("scene.computer.mac.\(kind)")
    tap("roster.you")
    app.swipeUp()
    tap("you.computers")
    tap(row)
  }

  func testItIsOff() {
    look("off")
    seeText("Asleep")
    picture("own-mac-off")
    tap("computer.wake")
    see("computer.take_over")
  }

  func testItStarts() {
    look("starting")
    seeText("Up to 60 seconds.")
    isGone("computer.wake")
    picture("own-mac-starting")
  }

  func testItIsAwake() {
    look("awake")
    see("computer.picture")
    see("computer.take_over")
    picture("own-mac-awake")
  }

  func testTheMacIsBusy() {
    look("busy")
    seeText("Your Mac has other large work to do right now.")
    see("computer.wake")
    picture("own-mac-busy")
  }

  func testItFailed() {
    look("failed")
    seeText("It did not start, or it stopped by itself.")
    picture("own-mac-failed")
    tap("computer.wake")
    see("computer.take_over")
  }

  func testItCannotBeShownYet() {
    look("no_view")
    seeText("Xinu Bot on your Mac cannot show this computer yet.")
    see("computer.wake")
    picture("own-mac-no-view")
  }
}
