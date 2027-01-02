import XCTest

/// The owner looks at a bot's computer, takes it with one tap and gives it back.
final class ComputerUITests: DemoCase {
  func testItIsTakenAndGivenBack() {
    start("scene.computer")
    open("poppy")
    tap("thread.computer")
    see("computer.picture")
    seeText("Choosing 19:00 for four")
    seeText("www.trattoria.example")
    picture("computer-watching")
    tap("computer.take_over")
    see("computer.in_control")
    picture("computer-taken")
    element("computer.picture").tap()
    tap("computer.keyboard")
    see("computer.key.Tab")
    // On a slow Mac the keyboard can still be away when the field is there, and typing needs it.
    let field = see("computer.type")
    field.tap()
    field.typeText("Sam")
    picture("computer-typing")
    tap("computer.keyboard")
    tap("computer.hand_back")
    isGone("computer.in_control")
    see("computer.take_over")
    tap("computer.close")
    see("thread.computer")
  }

  func testTheListLeadsToEach() {
    start("scene.computer")
    tap("roster.you")
    app.swipeUp()
    tap("you.computers")
    see("computers.cmp_browser_personal")
    seeText("Poppy: Booking the table")
    picture("computers")
    tap("computers.cmp_browser_work")
    see("computer.wake")
    tap("computer.wake")
    see("computer.take_over")
  }

  func testTheCardLeadsThere() {
    start("scene.computer.help")
    open("poppy")
    tap("action.open")
    see("computer.picture")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    start("scene.computer")
    open("poppy")
    tap("thread.computer")
    comesToRest("computer.picture")
    picture("computer-largest")
    tap("computer.take_over")
    comesToRest("computer.hand_back")
    picture("computer-taken-largest")
  }
}
