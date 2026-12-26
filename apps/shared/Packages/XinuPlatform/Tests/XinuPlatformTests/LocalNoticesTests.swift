import Foundation
import Testing
import UserNotifications

@testable import XinuPlatform

/// A tap on a notice of this device leads where the notice said, on the phone and on the Mac.
@Test func aNoticeCarriesItsPlace() throws {
  let place = try #require(URL(string: "xinubot://mac"))
  let content = LocalNotices.content(
    of: Notice(
      id: "own.quiet-host", title: "Xinu Bot", body: "Open the app to see it",
      category: "reminder", level: .timeSensitive, url: place))
  #expect(content.title == "Xinu Bot" && content.body == "Open the app to see it")
  #expect(content.categoryIdentifier == "reminder")
  #expect(content.interruptionLevel == .timeSensitive)
  #expect(LocalNotices.address(in: content) == place)
  let plain = LocalNotices.content(of: Notice(id: "one", title: "", body: ""))
  #expect(LocalNotices.address(in: plain) == nil && plain.interruptionLevel == .active)
}

/// "Deny" on a notice names the action, and one that the owner sleeps through makes no sound.
@Test func aNoticeCarriesItsActionItsTalkAndItsSound() {
  let content = LocalNotices.content(
    of: Notice(
      id: "crd_1", title: "", body: "", group: "thr_1", actionId: "act_1", comesOverApp: true))
  #expect(LocalNotices.actionId(in: content) == "act_1" && content.threadIdentifier == "thr_1")
  #expect(LocalNotices.comesOverApp(content) && content.sound != nil)
  let quiet = LocalNotices.content(of: Notice(id: "two", title: "", body: "", level: .passive))
  #expect(LocalNotices.actionId(in: quiet) == nil && !LocalNotices.comesOverApp(quiet))
  #expect(quiet.sound == nil)
}

/// Whoever only puts a notice away asked for nothing.
@Test func theSystemsNamesBecomeTheAppsOwn() {
  #expect(LocalNotices.action(named: UNNotificationDefaultActionIdentifier) == NoticeReply.open)
  #expect(LocalNotices.action(named: UNNotificationDismissActionIdentifier) == nil)
  #expect(LocalNotices.action(named: "deny") == "deny")
}
