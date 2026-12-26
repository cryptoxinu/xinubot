import Look
import Testing

@testable import PermissionGuide

/// The page beside the pictures of it in `Pictures`.
@Suite("guide.pictures") @MainActor struct PictureTests {
  private func expectAlike(_ guide: GuideModel, isStopped: Bool = false, _ name: String) {
    let problems = LookPicture.check(
      GuidePage(guide, isStopped: isStopped, start: {}, stop: {}), name, width: Size.macSheet)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test func theFirstEvening() async {
    let guide = FakeMac().guide([])
    await guide.open()
    expectAlike(guide, "first")
  }

  /// One of each: given, off, refused, asked, by hand.
  @Test func halfway() async {
    let mac = FakeMac()
    for id in ["notifications", "login", "reminders", "contacts"] { mac.set(id, .granted) }
    mac.set("calendars", .denied)
    mac.set("full_disk", .missing)
    mac.now.withLock { $0.on = ["apple.reminders"] }
    let guide = mac.guide([
      "apple.calendar", "apple.reminders", "apple.contacts", "apple.messages",
    ])
    await guide.open()
    expectAlike(guide, "halfway")
  }

  @Test func aStartIsNeeded() async {
    let mac = FakeMac()
    for id in ["notifications", "login"] { mac.set(id, .granted) }
    for id in ["accessibility", "screen"] { mac.set(id, .missing) }
    mac.answer.withLock { $0 = nil }
    let guide = mac.guide(["desktop"])
    await guide.open()
    for id in ["accessibility", "screen"] {
      await guide.press(id)
      await mac.minute(guide)
    }
    expectAlike(guide, "restart")
    expectAlike(guide, isStopped: true, "stopped")
  }
}
