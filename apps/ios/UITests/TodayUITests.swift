import XCTest

/// The day on one screen, in the running app. What its answers do is tested without a window (`TodayTests`).
final class TodayUITests: DemoCase {
  func testTheDayOpensFromTheBotsAndShowsWhatWasHeldBack() {
    start("scene.day")
    seeText("Call the dentist back")
    tap("strip.today")
    see("today.\(Self.dentist)")
    see("today.rem:poppy/r-bins")
    picture("today")
    tap("today.held_back")
    see("held.\(Self.findings)")
    picture("held-back")
  }

  /// One that has not come yet has no card. A tap opens the reminder itself.
  func testAReminderThatHasNotComeCanBeRemoved() {
    start("scene.day", ["XINU_OPEN": "today"])
    tap("today.rem:poppy/r-bins")
    tap("reminder.remove")
    isGone("today.rem:poppy/r-bins")
    see("today.\(Self.dentist)")
  }

  func testAQuietDay() {
    start("scene.still", ["XINU_OPEN": "today"])
    see("today.quiet")
    seeText("Nothing needs you")
    picture("today-quiet")
  }

  private static let dentist = "crd_01JZ0000000000000000000091"
  private static let findings = "crd_01JZ0000000000000000000092"
}
