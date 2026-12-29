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

  func testWhatWasDoneWithoutAskingStandsInAList() {
    start("scene.day", ["XINU_OPEN": "today"])
    tap("today.activity")
    see("activity.\(Self.waits)")
    seeText("Mail to Ben Castell")
    picture("done-for-you")
  }

  /// One that has not come yet has no card. A tap opens the reminder itself.
  func testAReminderThatHasNotComeCanBeRemoved() {
    start("scene.day", ["XINU_OPEN": "today"])
    tap("today.rem:poppy/r-bins")
    tap("reminder.remove")
    isGone("today.rem:poppy/r-bins")
    see("today.\(Self.dentist)")
  }

  /// "Nine" could be two times. The Mac says which one it took, and the other is one tap away.
  func testAnotherTimeIsSaidInWords() {
    start("scene.day", ["XINU_OPEN": "today"])
    tap("today.rem:poppy/r-bins")
    tap("reminder.other_time")
    let field = see("reminder.words")
    field.tap()
    field.typeText("whenever it suits")
    tap("reminder.save")
    see("reminder.problem")
    picture("reminder-not-understood")
    let all = String(repeating: XCUIKeyboardKey.delete.rawValue, count: 17)
    field.typeText(all + "tomorrow at nine")
    tap("reminder.save")
    see("reminder.heard")
    picture("reminder-two-times")
    tap("reminder.other")
    seeText("It comes tomorrow at 21:00.")
  }

  func testTheHoursOfTheOwnersDay() {
    start("scene.day")
    tap("roster.you")
    goDown(to: "you.day_hours")
    tap("you.day_hours")
    see("day_hours.morning")
    see("day_hours.evening")
    picture("day-hours")
  }

  func testAQuietDay() {
    start("scene.still", ["XINU_OPEN": "today"])
    see("today.quiet")
    seeText("Nothing needs you")
    picture("today-quiet")
  }

  private static let dentist = "crd_01JZ0000000000000000000091"
  private static let waits = "act_01JZ0000000000000000000095"
  private static let findings = "crd_01JZ0000000000000000000092"
}
